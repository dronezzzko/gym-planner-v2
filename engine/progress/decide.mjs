import { ceilG, easierG, effectiveC, floorG, harderG, isOnGrid, kgToC, scaleLoad, toC, tolG, upG } from '../load/grid.mjs';
import { lowerMedian } from '../load/estimate.mjs';
import { readSideType, rirFromRpe } from '../load/history.mjs';
import { parseInstant } from '../util/time.mjs';
import { makeProposal, makeQuestion, option, rankStall } from './proposals.mjs';

/**
 * Per-track progression of progression-and-versions.md ([PRO]): the method of a slot (2.3), track creation (T1, T2),
 * the top of the range (2.2), and `decide`, one pure decision per track per run over its open exposures (2.4 to
 * 2.11, 2.23): exposure evaluation, effort, double, linear and top-set decisions, bodyweight, reps-only, duration and
 * carry types, counters, stalls, placeholders, calibration and ceilings, with the proposals and questions they open.
 * Loads are integers in C (hundredths of the track's unit); nothing here reads a clock.
 *
 * @typedef {import('../rules/load.mjs').Rules} Rules
 * @typedef {import('../load/grid.mjs').Grid} Grid
 * @typedef {import('./proposals.mjs').Proposal} Proposal
 * @typedef {import('./proposals.mjs').Question} Question
 */

/**
 * The fields of a DecideContext that `decide` reads ([PRO 2.4] to [PRO 2.15]); the designs leave the shape open.
 * @typedef {object} DecideContext
 * @property {string} [runId]
 * @property {string} [runAt] the run's instant; ceiling ages are measured to it
 * @property {number} [version] the plan version this run builds (`openedIn`, `stateSince`)
 * @property {string[]} [goals] profile goals (a lean goal needs one more exposure for a stall)
 * @property {string} [level] experience (`sets.max` for set-count options)
 * @property {'compound' | 'isolation' | 'smallIsolation' | null} [repClass] the entry's rep class (C18 limit of
 *   `top(L)`); without it the entry's `repsCap` is the cap, which V3 keeps inside its class
 * @property {number | null} [bodyweightC] body weight in C of the track's unit (bodyweight types)
 * @property {{sessionsFelt?: string, recovery?: string}} [checkin]
 * @property {object | null} [entry] the database entry (caps, range alternatives, swaps, defaults)
 * @property {number | null} [durationCapSec] the entry's cap when no entry is given
 * @property {number | null} [distanceCapM] the entry's cap when no entry is given
 * @property {string[]} [evidenceOnly] workout ids or exposure keys that are evidence only (an overlay in force at the
 *   workout, a prescription in force that differs from the head's) [PRO 2.4 step 5]
 * @property {boolean} [pinned] the track is pinned by an adopted edit in this run: every exposure is evidence only
 * @property {string[]} [realSets] workout ids whose probable typos the user confirmed as real ("It was real")
 * @property {'REAL_REPS' | 'TICKED' | null} [tickedAnswer] the answer to this track's TICKED_DEFAULTS question
 * @property {Record<string, string>} [workoutTimes] start times of earlier workouts by id (the stall span)
 * @property {boolean} [pairTotal] two-implement loads are logged as the pair's total
 * @property {object} [swaps] option candidates the run resolved: `{same, finer, harder, easier, loaded}` each
 *   `{entryId, templateId, method?}` or null (null: no candidate both passes the pool and is absent from every session
 *   that holds the track), absent when unknown; `loaded` is a same-stimulus exercise whose load can pass the track's
 *   ceiling, offered by PROGRESS_BEYOND when `harder` is null; `method` is the progression method the exercise gets
 *   when swapped in, which the swap option's effect carries (D-071, Stage 6 finding P1F-03)
 * @property {object} [ranking] plan-level inputs of the stall ranking: `stalledShare`, `volumeLow`, `trackAgeWeeks`,
 *   `easyWeekAllowed` (false while a plan easy week or one covering the track is active, or one ended within
 *   `easyWeek.minGapDays`: the stall's own EASY_WEEK is then listed blocked, `RECENT_EASY_WEEK`, Stage 6 finding
 *   P2F-03) and `keepExercise` (the exercise is one the user loves or a strength goal's main lift: before
 *   `progression.stall.variationAfterWeeks` a swap away from it is never recommended, Stage 6 finding P2F-04)
 * @property {object} [setCount] set-count checks the run made: `{plus: blockedBy | null, minus: blockedBy | null}`
 * @property {number | null} [baseDistanceM] a carry's base distance; else half the cap on the step
 * @property {number | null} [baseDurationSec] a carry's base duration; else half the cap on the step
 * @property {number | null} [typoRef] the load in force when the exposures were performed (C), the typo band's `ref`
 *   [PRO 2.4] step 2; without it the track's load (else its last anchor). A run that discounts the load before the
 *   decision (re-entry) passes the load in force, so the band never excludes real sets at the old load (E12)
 * @property {boolean} [reserved] a slot of the track works around a reported injury (a reported region's caution or
 *   the injury reserve, C2): a stall's range change only moves to a range at or above the current one at the same or a
 *   lighter load (§6 Injuries "lower the loads"; Stage 6 finding P3-04)
 * @property {number} [rpeStreak] consecutive earlier exposures of the track without a logged RPE (the top set's on a
 *   top-set track) [PRO 2.9], edge case 17
 * @property {{floor: number, double: [number, number] | null} | null} [medical] DESIGN.md 8.12 `medicalPrescription`
 *   under a medical conservative reason (Stage 6 P6-01): no range a stall's or a minimum load's `CHANGE_REP_RANGE`, a
 *   coarse step's lower range or a jump's reachable range carries starts below `floor` (the low end of
 *   `rx.doubleCompound.beginner`), and `SWITCH_TO_DOUBLE` takes `double`, the generator's double range for the entry
 *   under the rule (else the beginner row); absent or null without a medical reason
 */

export const ENGINE_VERSION = '1.0.0';

const MS_PER_DAY = 86_400_000;
const BP_ONE = 10_000;
const LOAD_KIND = new Map([
  ['weight_reps', 'external'],
  ['short_distance_weight', 'external'],
  ['weight_duration', 'external'],
  ['bodyweight_weighted', 'added'],
  ['bodyweight_assisted', 'assistance'],
]);
const LINEAR_LOADED = new Set(['weight_reps', 'bodyweight_weighted']);
const CARRY_TYPES = new Set(['short_distance_weight', 'weight_duration']);
const METHODS = new Set(['linear', 'top_backoff', 'double', 'duration', 'carry']);
const CONFIDENCE = new Set(['high', 'medium', 'low']);
const WEEK_ONE_KINDS = new Set(['calibrate', 'find_working_weight']);
const REP_CLASSES = new Set(['compound', 'isolation', 'smallIsolation']);
const WORKING = new Set(['normal', 'failure']);
const STALL_EVENTS = new Set(['LOAD_DOWN', 'LINEAR_RESET']);
const STREAK_MARK = 'NO_PROGRESS_SINCE';
// Marks kept with the reduction events in `counters.loadDowns` (an array whose element shape [PRO 4.1] leaves open),
// as the streak start is: when the current ceiling was set, and when a track created after the plan's first apply got
// its load. The track shape has no field for either ([PRO 2.15]).
const CEILING_MARK = 'CEILING_SET';
const LOAD_SET_MARK = 'LOAD_SET';
// A load at which the range did not hold: a double-progression LOAD_DOWN for two exposures below the range at a load
// the block never held. A COARSE_STEP whose jump goes there reads it (`failedJump`, [PRO 2.12]); kept with the other
// marks, since the track shape has no field for it.
const RANGE_NOT_HELD_MARK = 'RANGE_NOT_HELD';
// The block of a stall's EASY_WEEK while an easy week is in force or ended within `easyWeek.minGapDays` [PRO 2.12].
const RECENT_EASY_WEEK = 'RECENT_EASY_WEEK';
// The mark of a ceiling that a pain hold's end set at the pre-hold load [PRO 2.14] (D-096 (2)): below it each step up
// closes `progression.painBuildBackShareBp` of the remaining gap instead of `progression.buildBackSteps` grid steps.
// Kept with the other marks, since the track shape has no field for it, with the ceiling it was set for (`load`): a
// ceiling that anything else set or moved since is not a pain build-back's.
const PAIN_BUILD_BACK_MARK = 'PAIN_BUILD_BACK';
const RPE_SUGGEST_AFTER = 2;
const SNOOZE_BY_LOAD = new Set(['COARSE_STEP', 'PROGRESS_BEYOND', 'AT_MINIMUM_LOAD']);
const GOAL_STRENGTH = 'strength';
const GOAL_LEAN = 'lean';
const TOP_SET_TYPE = 'weight_reps';
const TOO_HARD = 'too_hard';
const RECOVERY_POOR = 'poor';

// ---------------------------------------------------------------------------------------------------------------
// Methods and tracks

/**
 * The progression method of a slot [PRO 2.3], shared with the generator [GEN 2.7], first rule that applies: duration
 * types `duration`; loaded carries `carry`; unloaded `reps_only` and the performance focus's second exposure
 * (`perf: "volume"`) `double`; a beginner's loaded main lift `linear`, a main lift being a database-main entry or,
 * whatever its database role, a compound anchor lift (`anchor`: the slot is one of its session's knee, hip, push or
 * pull anchors and the entry's movement pattern is a compound one; D-091, BRIEF §6 "beginners get ... linear
 * progression"); an intermediate or advanced lifter's database-main `weight_reps` lift (barbell, Smith machine,
 * machine or free weight) when the goals include strength or the slot is the performance focus's heavy exposure
 * `top_backoff`; everything else `double`. Pure; the order of the goals does not matter.
 *
 * "Loaded" is a `weight_reps` or `bodyweight_weighted` lift with a load step in the user's kit (D-102 (b)): one whose
 * grid (`grid`, the grid its track gets) holds a single load, such as a `bodyweight_weighted` entry whose added-load
 * kit is body weight alone ([0], D-067) or one implement, has no load to add a step to, so it is not loaded and keeps
 * rep progression (`double`) rather than a fixed linear rep target. Without a `grid` the type alone decides.
 * @param {{level: string, goals: string[], entry: object, perf: 'heavy' | 'volume' | null, strengthMain: boolean,
 *   templateType: string, anchor?: boolean, grid?: Grid | null}} x `anchor`: the caller's slot is a compound anchor
 *   lift (D-091); `grid`: the grid the slot's track gets in the user's kit (null for load class none), absent when
 *   the caller does not know it
 * @param {Rules} _R
 * @returns {'linear' | 'top_backoff' | 'double' | 'duration' | 'carry'}
 */
export function methodFor(x, _R) {
  const entry = isObject(x?.entry) ? x.entry : null;
  const type = readSideType(x?.templateType ?? entry?.hevy?.type ?? null);
  if (type === 'duration') return 'duration';
  if (CARRY_TYPES.has(type)) return 'carry';
  if (type === 'reps_only' || x?.perf === 'volume') return 'double';
  const main = entry?.role === 'main';
  const loaded = LINEAR_LOADED.has(type) && (x?.grid === undefined || hasLoadStep(x.grid));
  if (x?.level === 'beginner' && (main || x?.anchor === true) && loaded) return 'linear';
  const trained = x?.level === 'intermediate' || x?.level === 'advanced';
  const goals = Array.isArray(x?.goals) ? x.goals : [];
  if (trained && main && type === TOP_SET_TYPE && (goals.includes(GOAL_STRENGTH) || x?.perf === 'heavy')) return 'top_backoff';
  return 'double';
}

// Whether a track's grid has a load step (D-102 (b), D-067): a linear grid without a top or with its top above its
// lowest load, a list of two loads or more. A grid of one load (body weight alone, no assistance only, one implement)
// has none, and neither has no grid (load class none). A value that is not a grid's shape says nothing, so the type
// decides as without one.
function hasLoadStep(grid) {
  if (grid === null) return false;
  if (!isObject(grid)) return true;
  if (grid.kind === 'linear') return !(Number.isInteger(grid.max) && Number.isInteger(grid.base) && grid.max <= grid.base);
  if (grid.kind === 'list') return new Set(arrayOf(grid.loads)).size > 1;
  return true;
}

/**
 * A new track [PRO 2.3] T1 or T2 ([PRO 4.1] shape): with a load from the strength module (any confidence) it is
 * `PROGRESSING` at that load (T1); without one a loaded exercise is `CALIBRATING` with an empty load (T2), while
 * unloaded, duration and carry-free tracks start `PROGRESSING`. A double track shows `[lo, top(load)]` (`[lo, hi]`
 * with an empty load), never past C18's limit; linear tracks keep `[R, R]`, top sets their own range, and the back-off
 * load follows the top load by the e1RM relation (`backoffLoad`, [PRO 2.9]). A start whose `noteInstruction` is a
 * `calibrate` or `find_working_weight` instruction ([STR K3], DESIGN.md 4.6) gives the track `weekOne`, a copy of it,
 * which `decide` removes at the track's first exposure; any other start gives no `weekOne` field.
 * @param {object} x
 * @param {string} x.trackId
 * @param {string[]} x.slots
 * @param {object} x.rx the prescription: `{sets, repRange, target?, effort, topSet?, backoff?, durationSec?,
 *   distanceM?}`; `repRange` is the base range
 * @param {object | null} x.start the StartingLoadResult [STR 4.2]; `start.start.weightKg` (or `display.value` in the
 *   track's unit) is the load
 * @param {Grid | null} x.grid
 * @param {object | null} x.entry the database entry (null for an exercise outside the database)
 * @param {'kg' | 'lb'} x.unit
 * @param {string} x.method
 * @param {string} [x.templateId] when neither the start result nor the entry names it
 * @param {string} [x.templateType] when the entry does not give it
 * @param {number} [x.version] the plan version creating it (`stateSince`), default 1
 * @param {string | null} [x.repClass]
 * @param {number | null} [x.bodyweightC]
 * @param {boolean} [x.lowerBody] for a linear track: whether `stepsLowerBody` applies
 * @param {string} [x.loadSetAt] when the load was set, for a track created after the plan's first apply (a swap or a
 *   restructure): a never-performed track measures its gap from it [PRO 2.15]
 * @param {Rules} R
 * @returns {object} a Track
 * @throws {TypeError} without a track id, a method or a prescription
 */
export function createTrack(x, R) {
  if (!isObject(x) || typeof x.trackId !== 'string' || !isObject(x.rx)) throw new TypeError('createTrack needs {trackId, rx, ...}');
  if (!METHODS.has(x.method)) throw new TypeError(`createTrack: unknown method ${JSON.stringify(x.method)}`);
  const entry = isObject(x.entry) ? x.entry : null;
  const start = isObject(x.start) ? x.start : null;
  const unit = x.unit === 'lb' ? 'lb' : 'kg';
  const templateType = readSideType(x.templateType ?? entry?.hevy?.type ?? null) ?? 'weight_reps';
  const templateId = firstString(start?.templateId, entry?.hevy?.templateId, x.templateId) ?? templateOfTrackId(x.trackId);
  const grid = isObject(x.grid) ? structuredClone(x.grid) : null;
  const baseRange = rangeOf(x.rx.repRange);
  const effort = effortOf(x.rx.effort);
  const sets = positiveInt(x.rx.sets) ?? 1;
  const kind = LOAD_KIND.get(templateType) ?? null;
  const load = kind === null || grid === null ? null : startLoadC(start, unit, grid, templateType, R);
  const repsCap = Math.min(positiveInt(entry?.repsCap) ?? positiveInt(x.repsCap) ?? R.get('loadReps.maxReps'), R.get('loadReps.smallIsolationMaxReps'));
  const needsLoad = kind !== null && grid !== null;
  const confidence = load === null ? null : CONFIDENCE.has(start?.start?.confidence) ? start.start.confidence : 'low';
  const track = {
    trackId: x.trackId,
    slots: Array.isArray(x.slots) ? [...new Set(x.slots)] : [],
    entryId: typeof entry?.id === 'string' ? entry.id : null,
    templateId,
    templateType,
    unit,
    method: x.method,
    role: entry?.role === 'main' ? 'main' : 'accessory',
    unilateral: entry?.unilateral === true,
    confidence,
    state: load === null && needsLoad ? 'CALIBRATING' : 'PROGRESSING',
    stateSince: Number.isInteger(x.version) && x.version >= 0 ? x.version : 1,
    base: { sets, repRange: baseRange, effort: { ...effort } },
    rx: { load, sets, repRange: null, target: null, effort: { ...effort }, topSet: null, backoff: null },
    grid,
    repsCap,
    ceiling: null,
    reentryAt: null,
    counters: zeroCounters(),
    blockBest: null,
    e1rmRecent: [],
    lastAnchor: null,
    lastExposureAt: null,
    pending: null,
    snooze: null,
    remediesTried: [],
  };
  if (typeof x.loadSetAt === 'string' && Number.isFinite(instant(x.loadSetAt))) setMark(track, LOAD_SET_MARK, x.loadSetAt);
  const weekOne = start?.start?.noteInstruction;
  if (isObject(weekOne) && WEEK_ONE_KINDS.has(weekOne.kind)) track.weekOne = structuredClone(weekOne);
  if (x.method === 'linear') track.linearSteps = linearStepsFor(x.lowerBody, R);
  if (kind === 'added' || kind === 'assistance') track.bodyweight = finiteOrNull(x.bodyweightC);
  if (x.method === 'top_backoff') {
    const topRange = rangeOf(x.rx.topSet?.repRange) ?? baseRange;
    const target = positiveInt(x.rx.topSet?.target) ?? positiveInt(x.rx.target) ?? topRange?.[0] ?? null;
    track.rx.topSet = topRange ? { repRange: [...topRange], target } : null;
    if (isObject(x.rx.backoff)) {
      const bo = x.rx.backoff;
      track.rx.backoff = {
        sets: positiveInt(bo.sets) ?? 1,
        repRange: rangeOf(bo.repRange) ?? (topRange ? [...topRange] : [1, 1]),
        load: null,
      };
    }
  }
  if (x.method === 'duration' || (x.method === 'carry' && templateType === 'weight_duration')) {
    track.rx.durationSec = positiveInt(x.rx.durationSec) ?? positiveInt(start?.start?.durationSeconds) ?? null;
  }
  if (x.method === 'carry' && templateType !== 'weight_duration') {
    track.rx.distanceM = positiveInt(x.rx.distanceM) ?? positiveInt(start?.start?.distanceMeters) ?? null;
  }
  const tctx = { repClass: x.repClass ?? null, bodyweightC: track.bodyweight ?? null };
  track.rx.repRange = shownRange(track, load, tctx, R);
  if (track.rx.repRange !== null) {
    const wanted = x.method === 'top_backoff' ? track.rx.topSet?.target : positiveInt(x.rx.target);
    track.rx.target = clamp(wanted ?? track.rx.repRange[0], track.rx.repRange[0], track.rx.repRange[1]);
    if (track.rx.topSet) track.rx.topSet.target = track.rx.target;
  }
  refreshBackoff(track, R, { entry });
  return track;
}

/**
 * The top of the range at a load [PRO 2.2] for a double track with base range `[lo, hi]`, target effort `rirMin` and
 * `cap = min(repsCap, the C18 limit of the rep class)`: `reps_only` gives `{cap, NO_HEAVIER_LOAD}`; an empty load
 * `{hi}`; no harder load `{cap, NO_HEAVIER_LOAD}` (`NO_ASSISTANCE_LEFT` at zero assistance); an unknown effective load
 * `{hi}`; otherwise `need = ceil((E(harder(L)) × (30 + lo + r) − E(L) × (30 + r)) / E(L))`, `{cap, JUMP_TOO_LARGE}`
 * when it passes the cap, else `{max(hi, need)}`. Linear tracks give `R` and top sets `hi` (never widened, [PRO
 * 2.9]); duration and carry tracks have no reps (`top: null`).
 * @param {object} track
 * @param {number | null} loadC
 * @param {{bodyweightC?: number | null, repClass?: string | null}} ctx
 * @param {Rules} R
 * @returns {{top: number | null, coarse: string | null}}
 */
export function topOfRange(track, loadC, ctx, R) {
  const base = rangeOf(track?.base?.repRange) ?? rangeOf(track?.rx?.repRange);
  if (base === null) return { top: null, coarse: null };
  const [lo, hi] = base;
  if (track.method !== 'double') return { top: hi, coarse: null };
  const type = readSideType(track.templateType);
  const cap = capFor(track, ctx?.repClass ?? null, R);
  if (type === 'reps_only') return { top: cap, coarse: 'NO_HEAVIER_LOAD' };
  if (loadC === null || loadC === undefined) return { top: hi, coarse: null };
  const lctx = { type, grid: isObject(track.grid) ? track.grid : null, bodyweightC: bodyweightOf(ctx, track) };
  if (lctx.grid === null || !LOAD_KIND.has(type)) return { top: cap, coarse: 'NO_HEAVIER_LOAD' };
  const harder = harderG(loadC, lctx);
  if (harder === null) return { top: cap, coarse: LOAD_KIND.get(type) === 'assistance' ? 'NO_ASSISTANCE_LEFT' : 'NO_HEAVIER_LOAD' };
  const eL = effectiveC(loadC, lctx);
  const eH = effectiveC(harder, lctx);
  if (eL === null || eH === null || eL <= 0) return { top: hi, coarse: null };
  const D = R.get('strengthModel.epleyDivisor');
  const r = widenRir(track, R);
  const need = ceilDiv(eH * (D + lo + r) - eL * (D + r), eL);
  if (need > cap) return { top: cap, coarse: 'JUMP_TOO_LARGE' };
  return { top: Math.max(hi, need), coarse: null };
}

// ---------------------------------------------------------------------------------------------------------------
// decide

/**
 * One decision for one track over its open exposures [PRO 2.4] to [PRO 2.11], [PRO 2.23]: pure and replayable, it
 * reads no clock, never changes its inputs and records the rules and engine versions [PRO 2.20]. Every exposure given
 * is consumed, usable or not; the first one ends the track's week one, so `stateAfter` has no `weekOne`.
 * @param {object} stateBefore the Track [PRO 4.1]
 * @param {object[]} exposures the track's open exposures ([SYN 2.3.3]; any order)
 * @param {DecideContext} context
 * @param {Rules} R
 * @returns {{outcome: object, stateAfter: object, rule: string, reason: {code: string, params: object},
 *   proposals: Proposal[], questions: Question[], observations: object[], withdrawn: string[], events: object[],
 *   rulesVersion: string, engineVersion: string}}
 */
export function decide(stateBefore, exposures, context, R) {
  if (!isObject(stateBefore) || !isObject(stateBefore.rx)) throw new TypeError('decide needs the track (stateBefore)');
  const ctx = isObject(context) ? context : {};
  const track = structuredClone(stateBefore);
  const env = environment(track, ctx, R);
  const list = (Array.isArray(exposures) ? exposures.filter(isObject) : []).sort(compareExposures);
  const out = { proposals: [], questions: [], observations: [], withdrawn: [], events: [] };
  const before = { load: track.rx.load, pending: track.pending, state: track.state };

  if (list.length > 0) {
    track.lastExposureAt = laterInstant(track.lastExposureAt, list.at(-1).startTime);
    delete track.weekOne;
    track.counters.skipStreak = 0;
    if (track.state === 'SKIP_REVIEW') withdraw(track, out, env);
  }
  clearStaleCeiling(track, env, out);

  const evidenceAll = track.state === 'PAIN_HOLD' || track.state === 'RETIRED' || ctx.pinned === true;
  const evidence = new Set(strings(ctx.evidenceOnly));
  const evaluated = list.map((x) => evaluate(x, env));
  for (const e of evaluated) {
    e.listed = evidence.has(e.workoutId) || evidence.has(e.key);
    e.evidenceOnly = evidenceAll || e.listed;
    if (e.anchor !== null && !e.incomplete) track.lastAnchor = e.anchor;
  }
  typoQuestions(evaluated.filter((e) => !e.evidenceOnly), env, out);
  rpeObservation(list, env, out);
  const usable = evaluated.filter((e) => !e.incomplete && !e.evidenceOnly);

  let action;
  if (evidenceAll) {
    action = hold(track.state === 'PAIN_HOLD' ? 'PAIN_HOLD' : 'EVIDENCE_ONLY', 'progression.evidenceOnly');
    // A pain hold changes no load, but an empty one has none to keep: the lifter's own logged weight is its working
    // weight, rendered under the reduction (Stage 6 finding p3-advanced/final/N10).
    if (track.state === 'PAIN_HOLD' && calibrateEmpty(action, [], evaluated, env)) {
      track.rx.load = action.load;
      setTarget(track, action.target);
    }
  } else {
    placeholders(usable, env, out);
    action = methodDecision(usable, env);
  }
  if (!evidenceAll) {
    const walk = improvementWalk(usable, env);
    applyAction(action, usable, evaluated, env, out);
    noteRangeNotHeld(action, usable, env);
    adjustCounters(action, walk, env);
    proposalsAfter(action, walk, usable, env, out, before);
    calibration(action, usable, evaluated, env, out);
  }
  finishInvariants(track, env, stateBefore);
  const reasonParams = { ...(action.params ?? {}), basis: list.map(exposureKey) };
  return {
    outcome: outcomeOf(action, track),
    stateAfter: track,
    rule: action.rule,
    reason: { code: action.reason, params: reasonParams },
    proposals: out.proposals,
    questions: out.questions,
    observations: out.observations,
    withdrawn: out.withdrawn,
    events: out.events,
    rulesVersion: R.version,
    engineVersion: ENGINE_VERSION,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// The decision environment and exposure evaluation [PRO 2.4] to [PRO 2.6]

function environment(track, ctx, R) {
  const type = readSideType(track.templateType);
  const kind = LOAD_KIND.get(type) ?? null;
  const grid = isObject(track.grid) ? track.grid : null;
  const bodyweightC = bodyweightOf(ctx, track);
  const base = rangeOf(track.base?.repRange) ?? rangeOf(track.rx?.repRange);
  const method = track.method;
  const topSetMode = method === 'top_backoff';
  const n = topSetMode ? 1 : positiveInt(track.rx.sets) ?? positiveInt(track.base?.sets) ?? 1;
  let measure = 'reps';
  if (method === 'duration') measure = 'seconds';
  else if (method === 'carry') measure = type === 'weight_duration' ? 'seconds' : 'metres';
  const typoRef = kind === null || grid === null ? null : (finiteOrNull(ctx.typoRef) ?? track.rx.load ?? track.lastAnchor ?? null);
  const skipTypo = typoRef === null || (track.lastExposureAt === null && track.confidence === 'low');
  return {
    track,
    ctx,
    R,
    type,
    kind,
    grid,
    lctx: { type, grid, bodyweightC },
    assisted: kind === 'assistance',
    tol: grid ? tolG(grid) : 0,
    lo: base?.[0] ?? null,
    hi: base?.[1] ?? null,
    n,
    measure,
    topSetMode,
    typoRef: skipTypo ? null : typoRef,
    realSets: new Set(strings(ctx.realSets)),
    version: Number.isInteger(ctx.version) && ctx.version >= 1 ? ctx.version : Math.max(1, track.stateSince ?? 1),
    D: R.get('strengthModel.epleyDivisor'),
    checkin: isObject(ctx.checkin) ? ctx.checkin : {},
  };
}

function evaluate(x, env) {
  const { R } = env;
  const raw = [...arrayOf(x.sets), ...arrayOf(x.extras)];
  const sets = [];
  raw.forEach((s, index) => {
    if (!isObject(s) || !WORKING.has(s.type)) return;
    const reps = Number.isInteger(s.reps) && s.reps > 0 ? s.reps : null;
    const seconds = positiveNumber(s.durationSeconds);
    const metres = positiveNumber(s.distanceMeters);
    const measure = env.measure === 'reps' ? reps : env.measure === 'seconds' ? seconds : metres;
    if (measure === null) return;
    let load = null;
    if (env.kind !== null) {
      if (s.weightKg === null || s.weightKg === undefined) {
        if (env.kind !== 'added') return;
        load = 0;
      } else if (typeof s.weightKg === 'number' && Number.isFinite(s.weightKg)) {
        load = trackC(s.weightKg, env);
      } else {
        return;
      }
    }
    sets.push({ index, load, reps, measure, rir: knownRir(s, R), type: s.type });
  });
  const typo = [];
  let kept = sets;
  if (env.typoRef !== null && !env.realSets.has(x.workoutId)) {
    kept = [];
    for (const s of sets) (isTypo(s.load, env) ? typo : kept).push(s);
  }
  let anchor = null;
  let group = kept;
  if (env.kind !== null && kept.length > 0) {
    if (env.topSetMode) {
      anchor = hardestOf(kept.map((s) => s.load), env.assisted);
      group = [kept.find((s) => s.load === anchor)];
    } else {
      anchor = mostFrequent(kept.map((s) => s.load), env.assisted);
      group = kept.filter((s) => within(s.load, anchor, env.tol));
    }
  } else if (env.topSetMode && kept.length > 0) {
    group = [kept[0]];
  }
  const paired = env.track.unilateral && !env.topSetMode && group.length > env.n ? pairUp(group, env.n) : group;
  const S = paired.slice(0, env.n);
  const minUsable = Math.max(1, Math.ceil(env.n * env.R.get('progression.minUsableShare')));
  const e = {
    exposure: x,
    workoutId: x.workoutId,
    key: exposureKey(x),
    startTime: x.startTime,
    ms: instant(x.startTime),
    anchor,
    S,
    partial: S.length < env.n,
    incomplete: S.length < minUsable,
    typo,
    placeholder: x.possiblePlaceholder === true && env.track.method === 'double' && env.ctx.tickedAnswer !== 'REAL_REPS',
    total: S.reduce((sum, s) => sum + s.measure, 0),
    weakest: S.length > 0 ? Math.min(...S.map((s) => s.measure)) : null,
    harder: false,
    cls: null,
  };
  if (!e.incomplete && env.measure === 'reps') {
    e.harder = isHarder(S, env);
    e.cls = classify(e, env);
  }
  return e;
}

function classify(e, env) {
  const t = topAt(env, e.anchor).top;
  const below = e.S.filter((s) => s.reps < env.lo).length;
  if (below * 2 > e.S.length) return 'BELOW';
  if (!e.partial && t !== null && e.S.every((s) => s.reps >= t)) return e.harder ? 'TOP_HARD' : 'TOP';
  return 'IN_RANGE';
}

// [PRO 2.5]: logged effort decides when any set has it; otherwise the "too hard" check-in or a large rep drop-off,
// which gates only targets of at least `minTargetRir`. Effort can only hold a load increase.
function isHarder(S, env) {
  const rirMin = env.track.rx.effort?.rirMin ?? 0;
  const known = S.map((s) => s.rir).filter((r) => r !== null);
  if (known.length > 0) return Math.min(...known) < rirMin;
  if (env.checkin.sessionsFelt === TOO_HARD) return true;
  const drop = env.R.get('effort.dropoffHard');
  if (S.length < 2 || rirMin < drop.minTargetRir) return false;
  const first = S[0].reps;
  const fall = first - S.at(-1).reps;
  return fall >= drop.minDropReps && fall * BP_ONE >= drop.minDropBp * first;
}

/**
 * Reps in reserve of a logged set read as [PRO 2.5] reads it: a failure set is 0 even with an RPE; otherwise the RPE
 * table of the rules file (`floor(10 − RPE)`, RPE 6 as 4); null when unknown.
 * @param {{type?: string, rpe?: number | null}} set
 * @param {Rules} R
 * @returns {number | null}
 */
export function knownRir(set, R) {
  if (set?.type === 'failure') {
    const table = R.get('effort.rpeToRir');
    return Number.isFinite(table?.failure) ? table.failure : 0;
  }
  return rirFromRpe(set?.rpe, R);
}

/**
 * An exposure's estimated one-rep maximum in C on the shared relation [PRO 2.13]: the best evaluated set at the
 * anchor, `floor(A × (30 + reps + rir) / 30)` with the set's known RIR or `rirMin`.
 * @param {{load: number, reps: number, rir: number | null}[]} sets
 * @param {number | null} anchor
 * @param {number} rirMin
 * @param {Rules} R
 * @returns {number | null}
 */
export function e1rmOf(sets, anchor, rirMin, R) {
  if (anchor === null || anchor === undefined || !Array.isArray(sets) || sets.length === 0) return null;
  const D = R.get('strengthModel.epleyDivisor');
  let best = null;
  for (const s of sets) {
    if (!Number.isInteger(s.reps)) continue;
    const value = Math.floor((anchor * (D + s.reps + (s.rir ?? rirMin))) / D);
    if (best === null || value > best) best = value;
  }
  return best;
}

/**
 * The evaluation of one exposure for a track [PRO 2.4] and [PRO 2.6], for plan signals: its anchor, the evaluated
 * sets, whether it is incomplete or partial, and its class (`BELOW`, `TOP`, `TOP_HARD` or `IN_RANGE`).
 * @param {object} track
 * @param {object} exposure
 * @param {DecideContext} ctx
 * @param {Rules} R
 * @returns {{anchor: number | null, sets: object[], incomplete: boolean, partial: boolean, cls: string | null,
 *   e1rm: number | null}}
 */
export function evaluateExposure(track, exposure, ctx, R) {
  const env = environment(structuredClone(track), isObject(ctx) ? ctx : {}, R);
  env.typoRef = null;
  const e = evaluate(exposure, env);
  const e1rm = env.measure === 'reps' && !e.incomplete ? e1rmOf(e.S.map((s) => ({ ...s, load: e.anchor })), e.anchor, track.rx?.effort?.rirMin ?? 0, R) : null;
  return { anchor: e.anchor, sets: e.S, incomplete: e.incomplete, partial: e.partial, cls: e.cls, e1rm, total: e.total };
}

function isTypo(load, env) {
  if (load === null) return false;
  const band = env.R.get('progression.typoBand');
  const ref = env.typoRef;
  const eRef = effectiveC(ref, env.lctx);
  const eSet = effectiveC(load, env.lctx);
  if (eRef !== null && eSet !== null) {
    let up2 = ref;
    for (let k = 0; k < band.upSteps && up2 !== null; k += 1) up2 = harderG(up2, env.lctx);
    const eUp2 = up2 === null ? null : effectiveC(up2, env.lctx);
    const upper = Math.max(eUp2 ?? -Infinity, (eRef * band.upBp) / BP_ONE);
    return eSet > upper || eSet < (eRef * band.downBp) / BP_ONE;
  }
  const up2 = env.grid ? upG(env.grid, ref, band.upSteps) : null;
  const upper = Math.max(up2 ?? -Infinity, (ref * band.upBp) / BP_ONE);
  return load > upper || load < (ref * band.downBp) / BP_ONE;
}

function typoQuestions(evaluated, env, out) {
  for (const e of evaluated) {
    if (e.typo.length === 0) continue;
    out.questions.push(makeQuestion({
      kind: 'PROBABLE_TYPO',
      scope: { trackId: env.track.trackId, workoutId: e.workoutId },
      trigger: { workoutId: e.workoutId, sets: e.typo.map((s) => s.index) },
      options: ['TYPO', 'IT_WAS_REAL'],
      default: 'TYPO',
    }));
  }
}

// [PRO 2.11] placeholders: a streak of exposures ticked without typing asks TICKED_DEFAULTS once per streak.
function placeholders(usable, env, out) {
  if (env.track.method !== 'double') {
    env.track.counters.placeholderStreak = 0;
    return;
  }
  const c = env.track.counters;
  const askAt = env.R.get('progression.tickedAskAfter');
  let asked = false;
  for (const e of usable) {
    const was = c.placeholderStreak;
    c.placeholderStreak = e.placeholder ? was + 1 : 0;
    if (!asked && e.placeholder && was < askAt && c.placeholderStreak >= askAt) {
      asked = true;
      out.questions.push(makeQuestion({
        kind: 'TICKED_DEFAULTS',
        scope: { trackId: env.track.trackId },
        trigger: { workoutId: e.workoutId },
        options: ['REAL_REPS', 'TICKED'],
        default: 'REAL_REPS',
      }));
    }
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Method decisions

function methodDecision(usable, env) {
  switch (env.track.method) {
    case 'linear':
      return decideLinear(usable, env);
    case 'top_backoff':
      return decideTopSet(usable, env);
    case 'duration':
      return decideDuration(usable, env);
    case 'carry':
      return decideCarry(usable, env);
    default:
      return decideDouble(usable, env);
  }
}

// [PRO 2.7] the period decision, also run on the top set alone (n = 1, top = hi) when it has no known RIR [PRO 2.9].
function decideDouble(E, env) {
  const { track, R, tol, lo, assisted } = env;
  const L = track.rx.load;
  const T = targetOf(track);
  const c = track.counters;
  if (E.length === 0) return hold('NO_USABLE_EXPOSURE', 'progression.double.hold');
  let tb = trailing(E, (x) => x.cls === 'BELOW');
  if (tb === E.length) tb += c.belowStreak;
  if (tb >= R.get('progression.belowToReduce')) {
    const A = E.at(-1).anchor;
    const to = reduced(A, R.get('progression.loadDownBp'), env);
    if (to === null) {
      return {
        ...hold('AT_MINIMUM_LOAD', 'progression.double.atMinimum'),
        belowStreak: tb,
        open: [{ kind: 'AT_MINIMUM_LOAD', reason: 'BELOW_AT_LIGHTEST', trigger: { load: A }, params: { load: A } }],
      };
    }
    return { kind: 'LOAD_DOWN', reason: 'BELOW_RANGE_TWICE', rule: 'progression.double.loadDown', load: to, target: targetAfterFailedStep(A, to, E.at(-1), env), from: A, belowStreak: 0, lighterStreak: 0, at: E.at(-1), params: { below: tb } };
  }
  const NB = E.filter((x) => x.cls !== 'BELOW');
  if (NB.length === 0) return { ...hold('BELOW_ONCE', 'progression.double.hold'), belowStreak: tb };
  let lighterStreak = 0;
  if (L !== null && NB.every((x) => easierBy(x.anchor, L, tol, assisted))) {
    let tl = trailing(E, (x) => easierBy(x.anchor, L, tol, assisted));
    if (tl === E.length) tl += c.lighterStreak;
    if (tl < R.get('progression.lighterToFollow')) return { ...hold('LIGHTER_ONCE', 'progression.double.hold'), belowStreak: tb, lighterStreak: tl };
    lighterStreak = 0;
  }
  const refA = hardestOf(NB.map((x) => x.anchor), assisted);
  const G = NB.filter((x) => within(x.anchor, refA, tol));
  const g = G.at(-1);
  const after = E.slice(E.indexOf(g) + 1);
  if (after.some((x) => x.cls === 'BELOW' && atLeastAsHard(x.anchor, refA, tol, assisted))) {
    return { ...hold('CONTRADICTED', 'progression.double.hold'), belowStreak: tb, lighterStreak };
  }
  const atL = within(refA, L, tol);
  const topRef = topAt(env, refA);
  let Tp = atL ? T : lo;
  let up = null;
  let lastHard = false;
  for (const x of G) {
    if (x.cls === 'TOP') {
      up = x;
      lastHard = false;
    } else if (x.cls === 'TOP_HARD') {
      up = null;
      lastHard = true;
    } else {
      lastHard = false;
      if (!x.partial && !x.placeholder && x.weakest >= Tp) Tp = Math.min(topRef.top, x.weakest + 1);
    }
  }
  const counters = { belowStreak: tb, lighterStreak };
  const rebaseReason = L === null ? 'CALIBRATED' : harderBy(refA, L, tol, assisted) ? 'USER_WENT_HEAVIER' : 'USER_WENT_LIGHTER_TWICE';
  if (up) {
    const proposalKind = topRef.coarse === 'JUMP_TOO_LARGE' ? 'COARSE_STEP' : 'PROGRESS_BEYOND';
    const to = topRef.coarse ? null : loadUpTo(refA, R.get('progression.loadUpSteps'), env);
    if (topRef.coarse || to === null) {
      const code = topRef.coarse ?? 'NO_HEAVIER_LOAD';
      const open = [{ kind: proposalKind, reason: code, trigger: { load: refA }, params: { load: refA, top: topRef.top } }];
      if (!atL) {
        return { kind: 'REBASED', reason: rebaseReason, rule: 'progression.double.rebased', load: refA, target: topRef.top, from: L, ...counters, open, params: { coarse: code } };
      }
      // Stage 6 findings P4F-04 and P4F-03: at a ceiling or a coarse step the load holds, and the rep target is what
      // every set reached, the top, as a re-based load at the top gets above: a target left at the range's floor (8,
      // set by the step up to this load) told the local plan "8" for a lift done at 15 on every set.
      if (T === null || T < topRef.top) {
        return { kind: 'REPS_UP', reason: 'ALL_SETS_AT_TOP', rule: 'progression.double.coarse', target: topRef.top, ...counters, open, params: { coarse: code, top: topRef.top } };
      }
      return { ...hold(code, 'progression.double.coarse'), ...counters, open };
    }
    const result = { kind: 'LOAD_UP', reason: 'ALL_SETS_AT_TOP', rule: 'progression.double.loadUp', load: to, target: lo, from: refA, belowStreak: 0, lighterStreak: 0, params: { top: topRef.top, sets: env.n, heavier: !atL && L !== null } };
    if (assisted && to === 0) {
      result.open = [{ kind: 'PROGRESS_BEYOND', reason: 'NO_ASSISTANCE_LEFT', trigger: { load: 0 }, params: { load: 0 } }];
    }
    return result;
  }
  if (!atL) return { kind: 'REBASED', reason: rebaseReason, rule: 'progression.double.rebased', load: refA, target: Tp, from: L, ...counters };
  if (Tp !== T) return { kind: 'REPS_UP', reason: 'TARGET_MET', rule: 'progression.double.repsUp', target: Tp, ...counters };
  return { ...hold(lastHard ? 'CONSOLIDATE' : 'REPEAT', 'progression.double.hold'), ...counters };
}

// [PRO 2.8] linear progression: success, fail or neutral per exposure; two trailing fails reset the load.
function decideLinear(E, env) {
  const { track, R, tol, assisted } = env;
  const L = track.rx.load;
  const reps = env.lo;
  const c = track.counters;
  const lin = R.get('progression.linear');
  if (E.length === 0) return hold('NO_USABLE_EXPOSURE', 'progression.linear.hold');
  for (const x of E) {
    const fail = x.S.some((s) => s.reps < reps);
    x.lin = fail ? 'fail' : !x.partial && !x.harder && x.S.every((s) => s.reps >= reps) ? 'success' : 'neutral';
  }
  let tf = trailing(E, (x) => x.lin === 'fail');
  if (tf === E.length) tf += c.failStreak;
  if (tf >= lin.failsToReset) {
    const A = E.at(-1).anchor;
    const to = reduced(A, lin.resetBp, env);
    if (to === null) {
      return {
        ...hold('AT_MINIMUM_LOAD', 'progression.linear.atMinimum'),
        failStreak: tf,
        open: [{ kind: 'AT_MINIMUM_LOAD', reason: 'BELOW_AT_LIGHTEST', trigger: { load: A }, params: { load: A } }],
      };
    }
    const resets = c.resets + 1;
    const result = { kind: 'LINEAR_RESET', reason: 'FAILED_TWICE', rule: 'progression.linear.reset', load: to, target: reps, from: A, failStreak: 0, lighterStreak: 0, resets, at: E.at(-1), params: { resets } };
    if (resets >= lin.resetsToStall) {
      result.open = [{ kind: 'STALL', reason: 'LINEAR_EXHAUSTED', trigger: { since: E.at(-1).workoutId }, params: { resets } }];
    }
    return result;
  }
  const NB = E.filter((x) => x.lin !== 'fail');
  if (L !== null && NB.length > 0 && NB.every((x) => easierBy(x.anchor, L, tol, assisted))) {
    let tl = trailing(E, (x) => easierBy(x.anchor, L, tol, assisted));
    if (tl === E.length) tl += c.lighterStreak;
    if (tl < R.get('progression.lighterToFollow')) return { ...hold('LIGHTER_ONCE', 'progression.linear.hold'), failStreak: tf, lighterStreak: tl };
  }
  const successes = E.filter((x) => x.lin === 'success');
  if (successes.length === 0) return { ...hold(tf > 0 ? 'FAILED_ONCE' : 'REPEAT', 'progression.linear.hold'), failStreak: tf, lighterStreak: 0 };
  const refA = hardestOf(successes.map((x) => x.anchor), assisted);
  const lastAtRef = [...E].reverse().find((x) => x.lin === 'success' && within(x.anchor, refA, tol));
  const after = E.slice(E.indexOf(lastAtRef) + 1);
  if (after.some((x) => x.lin === 'fail' && atLeastAsHard(x.anchor, refA, tol, assisted))) {
    return { ...hold('CONTRADICTED', 'progression.linear.hold'), failStreak: tf, lighterStreak: 0 };
  }
  const steps = positiveInt(track.linearSteps) ?? linearStepsFor(null, R);
  const to = loadUpTo(refA, steps, env);
  if (to === null) {
    return { ...hold('NO_HEAVIER_LOAD', 'progression.linear.hold'), failStreak: 0, lighterStreak: 0, open: [{ kind: 'PROGRESS_BEYOND', reason: 'NO_HEAVIER_LOAD', trigger: { load: refA }, params: { load: refA } }] };
  }
  return { kind: 'LOAD_UP_LINEAR', reason: refA === L || L === null ? 'ALL_SETS_DONE' : 'ALL_SETS_DONE_HEAVIER', rule: 'progression.linear.loadUp', load: to, target: reps, from: refA, failStreak: 0, lighterStreak: 0, params: { steps } };
}

// [PRO 2.9] top set plus back-off: RPE autoregulation when the latest top set has a known RIR, else [PRO 2.7] on the
// top set alone.
function decideTopSet(E, env) {
  const { track, R } = env;
  if (E.length === 0) return hold('NO_USABLE_EXPOSURE', 'progression.topSet.hold');
  const latest = E.at(-1);
  const latestRir = latest.S[0]?.rir ?? null;
  if (latestRir === null || latest.anchor === null) return decideDouble(E, env);
  const ts = R.get('progression.topSet');
  const D = env.D;
  const recent = [...arrayOf(track.e1rmRecent)];
  for (const x of E) {
    const top = x.S[0];
    if (top?.rir === null || top?.rir === undefined || x.anchor === null) continue;
    recent.push(Math.floor((x.anchor * (D + top.reps + top.rir)) / D));
  }
  const kept = recent.slice(-ts.e1rmWindow);
  const eRef = lowerMedian(kept);
  const T = targetOf(track);
  const { rirMin, rirMax } = track.rx.effort;
  const raw = Math.floor((eRef * 2 * D) / (2 * D + 2 * T + rirMin + rirMax));
  let next = floorG(env.grid, raw) ?? lowestLoad(env.grid);
  let low = latest.anchor;
  for (let k = 0; k < ts.clampDownSteps; k += 1) low = easierG(low, env.lctx) ?? low;
  let high = latest.anchor;
  for (let k = 0; k < ts.clampUpSteps; k += 1) high = harderG(high, env.lctx) ?? high;
  next = clampLoad(next, low, high, env.assisted);
  return { kind: 'TOP_SET_AUTOREG', reason: 'RPE_AUTOREG', rule: 'progression.topSet.autoreg', load: next, e1rmRecent: kept, from: latest.anchor, params: { eRef, raw } };
}

// [PRO 2.10] duration: every set at the prescribed time adds the step up to the database cap, then PROGRESS_BEYOND;
// never reduced automatically.
function decideDuration(E, env) {
  const { track, R } = env;
  const prescribed = positiveInt(track.rx.durationSec);
  if (E.length === 0 || prescribed === null) return hold('NO_USABLE_EXPOSURE', 'progression.duration.hold');
  const cap = capOf(env, 'durationCapSec');
  const latest = E.at(-1);
  if (latest.partial || !latest.S.every((s) => s.measure >= prescribed)) return hold('REPEAT', 'progression.duration.hold');
  if (cap !== null && prescribed >= cap) {
    return { ...hold('AT_DURATION_CAP', 'progression.duration.cap'), open: [{ kind: 'PROGRESS_BEYOND', reason: 'AT_DURATION_CAP', trigger: { durationSec: prescribed }, params: { cap } }] };
  }
  const step = R.get('progression.durationStepSec');
  const next = cap === null ? prescribed + step : Math.min(cap, prescribed + step);
  return { kind: 'DURATION_UP', reason: 'ALL_SETS_AT_TIME', rule: 'progression.duration.up', durationSec: next, params: { from: prescribed, step } };
}

// [PRO 2.23] carries: distance (or time) first, then one grid step of load at the database cap, back to the base
// distance; two consecutive fails drop the load as [PRO 2.7], the distance unchanged.
function decideCarry(E, env) {
  const { track, R, tol, assisted } = env;
  const byTime = env.measure === 'seconds';
  const field = byTime ? 'durationSec' : 'distanceM';
  const prescribed = positiveInt(track.rx[field]);
  const L = track.rx.load;
  const c = track.counters;
  if (E.length === 0 || prescribed === null) return hold('NO_USABLE_EXPOSURE', 'progression.carry.hold');
  for (const x of E) {
    const lighter = L !== null && easierBy(x.anchor, L, tol, assisted);
    const short = x.S.some((s) => s.measure < prescribed);
    x.carry = lighter || short ? 'fail' : !x.partial ? 'success' : 'neutral';
  }
  let tf = trailing(E, (x) => x.carry === 'fail');
  if (tf === E.length) tf += c.failStreak;
  if (tf >= R.get('progression.belowToReduce')) {
    const A = E.at(-1).anchor ?? L;
    const to = reduced(A, R.get('progression.loadDownBp'), env);
    if (to === null) {
      return { ...hold('AT_MINIMUM_LOAD', 'progression.carry.atMinimum'), failStreak: tf, open: [{ kind: 'AT_MINIMUM_LOAD', reason: 'SHORT_AT_LIGHTEST', trigger: { load: A }, params: { load: A } }] };
    }
    return { kind: 'LOAD_DOWN', reason: 'SHORT_TWICE', rule: 'progression.carry.loadDown', load: to, from: A, failStreak: 0, at: E.at(-1), params: { fails: tf } };
  }
  const latest = E.at(-1);
  if (latest.carry !== 'success') return { ...hold(tf > 0 ? 'SHORT_ONCE' : 'REPEAT', 'progression.carry.hold'), failStreak: tf };
  if (L === null && latest.anchor !== null) {
    return { kind: 'REBASED', reason: 'CALIBRATED', rule: 'progression.carry.rebased', load: latest.anchor, from: null, failStreak: 0 };
  }
  const carry = R.get('progression.carry');
  const step = byTime ? carry.durationStepSec : carry.distanceStepM;
  const cap = capOf(env, byTime ? 'durationCapSec' : 'distanceCapM');
  if (cap === null || prescribed < cap) {
    const next = cap === null ? prescribed + step : Math.min(cap, prescribed + step);
    return { kind: byTime ? 'DURATION_UP' : 'DISTANCE_UP', reason: 'ALL_SETS_DONE', rule: 'progression.carry.up', [field]: next, failStreak: 0, params: { from: prescribed, step } };
  }
  const to = L === null ? null : loadUpTo(L, R.get('progression.loadUpSteps'), env);
  if (to === null) {
    return { ...hold('NO_HEAVIER_LOAD', 'progression.carry.cap'), failStreak: 0, open: [{ kind: 'PROGRESS_BEYOND', reason: 'NO_HEAVIER_LOAD', trigger: { load: L }, params: { load: L, cap } }] };
  }
  const baseValue = carryBase(env, byTime, cap, step);
  return { kind: 'LOAD_UP', reason: 'AT_CAP', rule: 'progression.carry.loadUp', load: to, from: L, [field]: baseValue, failStreak: 0, params: { cap, base: baseValue } };
}

function carryBase(env, byTime, cap, step) {
  const given = positiveInt(byTime ? env.ctx.baseDurationSec : env.ctx.baseDistanceM);
  if (given !== null) return Math.min(given, cap);
  return Math.max(step, Math.floor(cap / 2 / step) * step);
}

// ---------------------------------------------------------------------------------------------------------------
// Applying the action; counters [PRO 2.11]

function applyAction(action, usable, evaluated, env, out) {
  const { track } = env;
  const rx = track.rx;
  const c = track.counters;
  if (action.belowStreak !== undefined) c.belowStreak = action.belowStreak;
  if (action.lighterStreak !== undefined) c.lighterStreak = action.lighterStreak;
  if (action.failStreak !== undefined) c.failStreak = action.failStreak;
  if (action.resets !== undefined) c.resets = action.resets;
  const L = rx.load;
  if (action.load !== undefined && action.load !== null) {
    const snapped = snapLoad(action.load, env);
    action.load = snapped;
    rx.load = snapped;
  }
  if (rx.load === null && L === null && calibrateEmpty(action, usable, evaluated, env)) rx.load = action.load;
  if (action.target !== undefined && action.target !== null) setTarget(track, action.target);
  if (action.durationSec !== undefined) rx.durationSec = action.durationSec;
  if (action.distanceM !== undefined) rx.distanceM = action.distanceM;
  if (action.e1rmRecent !== undefined) track.e1rmRecent = action.e1rmRecent;
  if (rx.load !== L && track.state === 'CALIBRATING' && rx.load !== null) setState(track, 'PROGRESSING', env);
  if (STALL_EVENTS.has(action.kind)) recordReduction(action, evaluated, env);
  else ageReductions(evaluated.length, env);
  if (track.ceiling !== null && rx.load !== null && !harderBy(track.ceiling, rx.load, env.tol, env.assisted)) {
    clearCeiling(track);
    out.events.push({ kind: 'CEILING_CLEARED', reason: 'REACHED', load: rx.load });
  }
  const sn = isObject(track.snooze) ? track.snooze : null;
  if (sn && rx.load !== L) {
    for (const k of Object.keys(sn)) if (SNOOZE_BY_LOAD.has(k) && sn[k]?.load !== rx.load) delete sn[k];
    track.snooze = Object.keys(sn).length > 0 ? sn : null;
  }
}

// T3 [PRO 2.11] calibration of an empty load: a HOLD becomes `REBASED` (`CALIBRATED`) at the anchor of the latest usable
// exposure with a load, target `lo`. Without one, the latest exposure that is evidence only but complete and loaded
// gives the working weight instead (Stage 6 finding p3-advanced/final/N10: a find-a-weight track logged once in the run
// that reported pain, or logged only under an easy week or a pain reduction, never got a weight, and its note kept
// saying "find a weight"): an empty load has no prescription for the overlay or the hold to protect, and the weight
// the lifter chose is the evidence there is. One logged under an overlay or an older prescription (`ctx.evidenceOnly`)
// is brought to the base effort through the shared relation from its median set with that set's logged RIR, the same
// reps at `rirMin` (`atBaseEffort`; an unknown RIR counts as `rirMin`, as everywhere, so the load is the one logged), and
// the overlay then renders on top of that base. True when it calibrated; `action` is changed in place.
function calibrateEmpty(action, usable, evaluated, env) {
  if (action.kind !== 'HOLD' || env.kind === null || env.grid === null || env.track.rx.load !== null) return false;
  const fresh = usable.filter((e) => e.anchor !== null).at(-1) ?? null;
  const evidence = fresh === null ? evaluated.filter((e) => e.evidenceOnly && !e.incomplete && e.anchor !== null && e.S.length > 0).at(-1) ?? null : null;
  if (fresh === null && evidence === null) return false;
  action.kind = 'REBASED';
  action.calibratedHold = action.reason;
  action.reason = 'CALIBRATED';
  action.rule = 'progression.calibrate';
  action.load = fresh !== null ? snapLoad(fresh.anchor, env) : evidence.listed ? atBaseEffort(evidence, env) : snapLoad(evidence.anchor, env);
  action.target = env.lo;
  if (evidence !== null) action.params = { ...(action.params ?? {}), evidenceOnly: evidence.workoutId };
  return true;
}

// An exposure's load brought to the track's base effort [PRO 2.2]: the anchor's e1RM from the median evaluated set
// (`e1rm = A × (D + reps + rir) / D` with that set's logged RIR) at the same reps and `rirMin`, one expression floored
// once onto the grid. An external load only, and only with a logged RIR: otherwise the anchor on the grid (an added or
// assisted load moves with body weight, and an unknown RIR is `rirMin`, which gives the anchor itself).
function atBaseEffort(e, env) {
  const A = snapLoad(e.anchor, env);
  if (env.kind !== 'external') return A;
  const rirMin = env.track.rx.effort?.rirMin ?? 0;
  const sorted = [...e.S].sort((a, b) => a.reps - b.reps);
  const mid = sorted[Math.floor((sorted.length - 1) / 2)];
  if (!Number.isInteger(mid?.rir) || !Number.isInteger(mid?.reps) || mid.rir === rirMin) return A;
  const raw = Math.floor((e.anchor * (env.D + mid.reps + mid.rir)) / (env.D + mid.reps + rirMin));
  return floorG(env.grid, raw) ?? lowestLoad(env.grid);
}

// The improvement walk over usable exposures that are neither partial nor placeholders [PRO 2.11].
function improvementWalk(usable, env) {
  const { track } = env;
  const c = track.counters;
  let improved = false;
  let walked = 0;
  for (const e of usable) {
    if (e.partial || e.placeholder) continue;
    walked += 1;
    const best = track.blockBest;
    const better = e.cls !== 'BELOW' && e.carry !== 'fail'
      && (best === null
        || harderBy(e.anchor, best.load, env.tol, env.assisted)
        || (within(e.anchor, best.load, env.tol) && e.total > best.sum));
    if (better) {
      track.blockBest = { load: e.anchor, sum: e.total };
      c.noProgress = 0;
      setStreakStart(track, null, null);
      improved = true;
    } else {
      c.noProgress += 1;
      if (c.noProgressSince === null) setStreakStart(track, e.workoutId, e.startTime);
    }
  }
  const sn = isObject(track.snooze) && isObject(track.snooze.STALL) ? track.snooze.STALL : null;
  if (sn) {
    sn.exposuresLeft = Math.max(0, (sn.exposuresLeft ?? 0) - walked);
    if (sn.exposuresLeft === 0) {
      delete track.snooze.STALL;
      if (Object.keys(track.snooze).length === 0) track.snooze = null;
    }
  }
  return { improved, walked };
}

// [PRO 2.11]: a harder load (LOAD_UP, LOAD_UP_LINEAR, an upward REBASED) and a longer hold or carry (DURATION_UP,
// DISTANCE_UP: every set reached the prescribed time or distance) are progress: the no-progress streak ends and the block
// best stays. A lifter who holds exactly the prescribed time, which is all the note asks, never beats the block best's
// total seconds, so without this a hold would stall in the very run that raises its time (Stage 6 finding P5F-01).
function adjustCounters(action, walk, env) {
  const { track } = env;
  const c = track.counters;
  const up = action.kind === 'LOAD_UP' || action.kind === 'LOAD_UP_LINEAR'
    || (action.kind === 'REBASED' && (action.from === null || action.from === undefined || harderBy(action.load, action.from, env.tol, env.assisted)));
  const down = action.kind === 'LOAD_DOWN' || action.kind === 'LINEAR_RESET'
    || (action.kind === 'REBASED' && action.from !== null && action.from !== undefined && !up);
  const longer = action.kind === 'DURATION_UP' || action.kind === 'DISTANCE_UP';
  if (up || longer) {
    c.noProgress = 0;
    setStreakStart(track, null, null);
  }
  if (down) newBlock(track);
  action.loadDirection = up ? 'up' : down ? 'down' : null;
  walk.loadChanged = up || down;
  walk.progressed = up || longer;
}

/**
 * Starts a new block [PRO 2.11]: block best, the no-progress streak and the below, lighter and fail streaks are
 * cleared; resets, skips, placeholders and calibration runs are kept.
 * @param {object} track changed in place
 * @returns {object} the track
 */
export function newBlock(track) {
  const c = track.counters;
  track.blockBest = null;
  c.noProgress = 0;
  c.belowStreak = 0;
  c.lighterStreak = 0;
  c.failStreak = 0;
  setStreakStart(track, null, null);
  return track;
}

function setStreakStart(track, workoutId, at) {
  const c = track.counters;
  c.noProgressSince = workoutId;
  const events = arrayOf(c.loadDowns).filter((e) => e?.kind !== STREAK_MARK);
  if (workoutId !== null) events.push({ kind: STREAK_MARK, workoutId, at: at ?? null });
  c.loadDowns = events;
}

function recordReduction(action, evaluated, env) {
  const c = env.track.counters;
  const at = action.at ?? evaluated.at(-1);
  const index = at ? evaluated.indexOf(at) : evaluated.length - 1;
  const after = index < 0 ? 0 : evaluated.length - 1 - index;
  ageReductions(evaluated.length, env);
  c.loadDowns = [...arrayOf(c.loadDowns), { kind: action.kind, workoutId: at?.workoutId ?? null, at: at?.startTime ?? null, exposuresSince: after }];
}

// [PRO 2.12] COARSE_STEP's evidence that a load did not hold the range. An exposure that holds the range (not BELOW,
// not partial) at the marked load or a harder one ends the mark. A LOAD_DOWN for two exposures below the range
// (BELOW_RANGE_TWICE) from a load the block never held (its best is lighter, or there is none) records that load, the
// range floor, the reps the lifter reached there (the weakest set of the last exposure at that load, brought to the
// target's minimum RIR with the set's known RIR; the last one only, so the mark does not depend on how the workouts
// were split into runs) and the block's best before the step, which newBlock is about to clear. A drop from a load
// the block held is a dip, not a failed step, and records nothing. One mark per track: the latest.
function noteRangeNotHeld(action, usable, env) {
  const { track, tol, assisted } = env;
  const mark = rangeNotHeldMark(track);
  if (mark && usable.some((e) => e.cls !== null && e.cls !== 'BELOW' && !e.partial && atLeastAsHard(e.anchor, mark.load, tol, assisted))) {
    dropMark(track, RANGE_NOT_HELD_MARK);
  }
  if (action.kind !== 'LOAD_DOWN' || action.reason !== 'BELOW_RANGE_TWICE' || env.lo === null) return;
  const A = action.from;
  const best = track.blockBest;
  if (A === null || A === undefined || (best !== null && !easierBy(best.load, A, tol, assisted))) return;
  const rirMin = track.rx.effort?.rirMin ?? 0;
  const failed = usable.filter((e) => e.cls === 'BELOW' && within(e.anchor, A, tol) && e.S.length > 0).at(-1) ?? null;
  const reps = failed === null ? null : Math.min(...failed.S.map((s) => s.reps + (s.rir ?? rirMin) - rirMin));
  const last = failed ?? usable.at(-1) ?? null;
  track.counters.loadDowns = [
    ...arrayOf(track.counters.loadDowns).filter((e) => e?.kind !== RANGE_NOT_HELD_MARK),
    {
      kind: RANGE_NOT_HELD_MARK,
      load: A,
      lo: env.lo,
      reps: reps === null ? null : Math.max(0, reps),
      at: last?.startTime ?? null,
      workoutId: last?.workoutId ?? null,
      best: best === null ? null : { load: best.load, sum: best.sum },
    },
  ];
}

function rangeNotHeldMark(track) {
  const mark = arrayOf(track?.counters?.loadDowns).find((e) => e?.kind === RANGE_NOT_HELD_MARK);
  return isObject(mark) && Number.isFinite(mark.load) && Number.isInteger(mark.lo) ? mark : null;
}

function ageReductions(count, env) {
  const c = env.track.counters;
  const window = env.R.get('progression.stall').repeatedReductions[1];
  c.loadDowns = arrayOf(c.loadDowns)
    .map((e) => (STALL_EVENTS.has(e?.kind) ? { ...e, exposuresSince: (e.exposuresSince ?? 0) + count } : e))
    .filter((e) => !STALL_EVENTS.has(e?.kind) || e.exposuresSince < window);
}

// ---------------------------------------------------------------------------------------------------------------
// Proposals: withdrawal (T10), opening (T6, T20), stalls [PRO 2.11, 2.12]

function proposalsAfter(action, walk, usable, env, out, before) {
  const { track, R } = env;
  const opened = [];
  for (const spec of arrayOf(action.open)) {
    if (isSnoozed(track, spec, env)) continue;
    opened.push(buildTrackProposal(spec, action, usable, env));
  }
  if (before.state === 'STALLED' && track.pending !== null) {
    const same = opened.some((p) => p.proposalId === track.pending);
    if (!same && (walk.improved || walk.loadChanged || walk.progressed)) withdraw(track, out, env);
  }
  if (track.state === 'STALLED' && track.pending !== null) {
    const same = opened.find((p) => p.proposalId === track.pending);
    if (same) out.proposals.push(same);
    return;
  }
  if (opened.length > 0) {
    openProposal(track, opened[0], out, env);
    return;
  }
  if (track.state !== 'PROGRESSING') return;
  const stall = R.get('progression.stall');
  const reductions = arrayOf(track.counters.loadDowns).filter((e) => STALL_EVENTS.has(e?.kind) && e.exposuresSince < stall.repeatedReductions[1]);
  if (STALL_EVENTS.has(action.kind) && reductions.length >= stall.repeatedReductions[0]) {
    const since = reductions[0].workoutId;
    const p = buildTrackProposal({ kind: 'STALL', reason: 'REPEATED_REDUCTIONS', trigger: { since }, params: { reductions: reductions.length } }, action, usable, env);
    if (!isSnoozed(track, { kind: 'STALL' }, env)) openProposal(track, p, out, env);
    return;
  }
  const lean = arrayOf(env.ctx.goals).includes(GOAL_LEAN);
  const needed = lean ? stall.exposuresLean : stall.exposures;
  const c = track.counters;
  if (c.noProgress < needed || c.noProgressSince === null || isSnoozed(track, { kind: 'STALL' }, env)) return;
  // The streak's last exposure is the last one this run counted (the improvement walk's: usable, neither partial nor a
  // placeholder). A run that counted none added nothing to the streak, so it opens no stall: its exposures are
  // evidence only (an easy week, an adopted edit), and measuring the span to them, or to `lastExposureAt`, which they
  // move, would reach the 14 days through workouts that are not part of the streak (Stage 6 finding P2F-01: the four
  // easy-week sessions alone opened a squat stall).
  const counted = usable.filter((e) => !e.partial && !e.placeholder && Number.isFinite(e.ms));
  if (counted.length === 0) return;
  const sinceMs = streakStartMs(track, usable, env);
  const lastMs = Math.max(...counted.map((e) => e.ms));
  if (sinceMs === null || !Number.isFinite(lastMs)) return;
  // Whole UTC calendar days between the two workouts' dates [STR 2.0], as `engine/load/history.mjs` numbers them, not a
  // floor of the elapsed time: same-weekday sessions two weeks apart span 14 days whatever the clock time of each
  // (Stage 6 P1F-01).
  const spanDays = utcDayNumber(lastMs) - utcDayNumber(sinceMs);
  if (spanDays < stall.minSpanDays) return;
  const p = buildTrackProposal({ kind: 'STALL', reason: 'NO_PROGRESS', trigger: { since: c.noProgressSince }, params: { exposures: c.noProgress, spanDays } }, action, usable, env);
  openProposal(track, p, out, env);
}

function streakStartMs(track, usable, env) {
  const id = track.counters.noProgressSince;
  const inRun = usable.find((e) => e.workoutId === id);
  if (inRun) return inRun.ms;
  const times = isObject(env.ctx.workoutTimes) ? env.ctx.workoutTimes : null;
  if (times && typeof times[id] === 'string' && Number.isFinite(instant(times[id]))) return instant(times[id]);
  const mark = arrayOf(track.counters.loadDowns).find((e) => e?.kind === STREAK_MARK && e.workoutId === id);
  if (mark && Number.isFinite(instant(mark.at))) return instant(mark.at);
  return null;
}

function openProposal(track, proposal, out, env) {
  out.proposals.push(proposal);
  track.pending = proposal.proposalId;
  setState(track, 'STALLED', env);
}

function withdraw(track, out, env) {
  if (track.pending !== null) out.withdrawn.push(track.pending);
  track.pending = null;
  setState(track, 'PROGRESSING', env);
}

function isSnoozed(track, spec, env) {
  const sn = isObject(track.snooze) ? track.snooze[spec.kind] : null;
  if (!isObject(sn)) return false;
  if (SNOOZE_BY_LOAD.has(spec.kind)) return sn.load === (spec.trigger?.load ?? track.rx.load);
  if (spec.kind === 'STALL') return (sn.exposuresLeft ?? 0) > 0;
  if (spec.kind === 'SKIP') return Number.isFinite(instant(sn.until)) && instant(env.ctx.runAt) < instant(sn.until);
  return false;
}

/**
 * A track proposal with its options and recommendation [PRO 2.12]. Options the run cannot check here stay listed;
 * `recalculate` re-checks them with the plan.
 * @param {{kind: string, reason: string, trigger?: object, params?: object}} spec
 */
function buildTrackProposal(spec, action, usable, env) {
  const { track, R, ctx } = env;
  const scope = { trackId: track.trackId };
  const options = [];
  const sets = positiveInt(track.rx.sets) ?? 1;
  const setsMin = R.get('sets.min');
  const setsMax = R.get('sets.max')[ctx.level === 'beginner' ? 'beginner' : 'other'];
  const setOption = (direction) => {
    const n = sets + direction;
    const checked = isObject(ctx.setCount) ? (direction > 0 ? ctx.setCount.plus : ctx.setCount.minus) : null;
    let blocked = checked ?? null;
    if (direction < 0 && n < setsMin) blocked = 'SETS_MIN';
    if (direction > 0 && n > setsMax) blocked = 'SETS_MAX';
    return option('SET_COUNT', { sets: n, direction }, blocked);
  };
  // A swap option names its target (D-071): the exercise and the progression method it gets when swapped in, so the
  // skill can say a method change before the user chooses (Stage 6 finding P1F-03).
  const swapOption = (direction) => {
    const known = isObject(ctx.swaps) && Object.hasOwn(ctx.swaps, direction);
    const target = known ? ctx.swaps[direction] : null;
    if (known && target === null) return option('SWAP_VARIATION', { direction }, 'NO_ELIGIBLE_SWAP');
    if (!target) return option('SWAP_VARIATION', { direction });
    const effect = { direction, entryId: target.entryId ?? null, templateId: target.templateId ?? null };
    if (typeof target.method === 'string') effect.method = target.method;
    return option('SWAP_VARIATION', effect);
  };
  let recommended = null;
  let params = spec.params ?? {};
  if (spec.kind === 'STALL') {
    const harderCount = usable.filter((e) => e.harder).length;
    const fatigue = spec.reason === 'REPEATED_REDUCTIONS'
      || harderCount >= R.get('progression.stallRanking').fatigueHardExposures
      || env.checkin.recovery === RECOVERY_POOR;
    const ranking = isObject(ctx.ranking) ? ctx.ranking : {};
    const easyWeekAllowed = ranking.easyWeekAllowed !== false;
    const range = rangeChangeEffect(track, usable, env);
    if (range) options.push(option('CHANGE_REP_RANGE', range));
    options.push(swapOption('same'));
    options.push(setOption(fatigue ? -1 : 1));
    // [PRO 2.13] `easyWeek.minGapDays`: within that many days of an easy week, or while one is in force, a second easy
    // week is not the answer (a set cut is, and a question about other causes); the option stays listed, blocked
    // (Stage 6 finding P2F-03: a second easy week was offered three days after the first ended).
    options.push(option('EASY_WEEK', { scope: 'track' }, easyWeekAllowed ? null : RECENT_EASY_WEEK));
    if (track.method === 'linear') {
      const sw = switchToDoubleEffect(track, env);
      options.push(sw ? option('SWITCH_TO_DOUBLE', withShownRange(track, sw, env, 'double')) : option('SWITCH_TO_DOUBLE', {}, 'NO_DOUBLE_RANGE'));
    }
    const top = track.rx.repRange?.[1] ?? null;
    const cap = capFor(track, ctx.repClass ?? null, R);
    recommended = rankStall({
      reason: spec.reason,
      options,
      fatigue,
      stalledShare: Number.isFinite(ranking.stalledShare) ? ranking.stalledShare : null,
      easyWeekAllowed,
      nearCap: track.method === 'double' && top !== null && cap - top <= R.get('progression.stallRanking').nearCapReps,
      oldTrack: Number.isFinite(ranking.trackAgeWeeks) && ranking.trackAgeWeeks >= R.get('progression.stall').variationAfterWeeks,
      lowVolume: ranking.volumeLow === true,
      recoveryPoor: env.checkin.recovery === RECOVERY_POOR,
      remediesTried: strings(track.remediesTried),
      keepExercise: ranking.keepExercise === true,
    }, R);
  } else if (spec.kind === 'COARSE_STEP') {
    // In order: a finer-step variation, one more set, then, after a failed earlier step to the jump's load, a lower
    // range at that load when the reps the lifter reached there fit it, and last the jump itself, blocked (JUMP_FAILED)
    // while that failure stands; the first option that passes is recommended (makeProposal). Stage 6 finding P9-02:
    // the step is too coarse because the shared relation puts the reps the lifter can do at the jump's load below the
    // range's floor, so the jump as written (target lo) would fall below the range and the down rule would take it
    // back. The jump therefore carries a range the lifter can reach there (`reachableAtJump`) and the reps expected
    // there (`expectedReps`); when even the rules' hypertrophy floor is out of reach the jump stays as written, with
    // `expectedReps` for the skill to state, and the down rule protects.
    const from = spec.trigger?.load ?? track.rx.load;
    const jump = track.rx.load === null || from === null || from === undefined ? null : harderG(from, env.lctx);
    const failed = jump === null ? null : failedJump(track, from, jump, usable, env);
    options.push(swapOption('finer'));
    options.push(setOption(1));
    const lower = failed === null ? null : lowerRangeAtJump(track, jump, failed.reps, env);
    if (lower) options.push(option('CHANGE_REP_RANGE', withShownRange(track, lower, env)));
    const expected = jump === null ? null : expectedAtJump(from, jump, usable, env);
    if (jump === null) options.push(option('TAKE_THE_JUMP', {}, 'NO_HEAVIER_LOAD'));
    else if (failed && !failed.improved) options.push(option('TAKE_THE_JUMP', { load: jump, target: env.lo }, 'JUMP_FAILED'));
    else if (expected !== null && env.lo !== null && expected < env.lo) {
      const reach = reachableAtJump(track, jump, expected, env);
      options.push(reach
        ? option('TAKE_THE_JUMP', withShownRange(track, { load: jump, target: reach.target, repRange: reach.repRange, expectedReps: expected }, env))
        : option('TAKE_THE_JUMP', { load: jump, target: env.lo, expectedReps: expected }));
    } else options.push(option('TAKE_THE_JUMP', { load: jump, target: env.lo }));
    if (failed) params = { ...params, jumpFailed: failed };
  } else if (spec.kind === 'PROGRESS_BEYOND') {
    // A harder variation, else (Stage 6 findings P3-11 and P4-02) a same-stimulus exercise whose load can go past this
    // ceiling (`ctx.swaps.loaded`: a loaded one for a reps-only or timed track, one on other equipment for a loaded
    // track), so a track at its ceiling without a harder swap is not left with a swap that cannot be made.
    const loadedInstead = isObject(ctx.swaps) && Object.hasOwn(ctx.swaps, 'harder') && ctx.swaps.harder === null
      && Object.hasOwn(ctx.swaps, 'loaded') && ctx.swaps.loaded !== null;
    options.push(swapOption(loadedInstead ? 'loaded' : 'harder'));
    // Stage 6 finding p4-pounds/coach/P4-02: a lever within the equipment. A linear track at its heaviest load holds
    // its fixed reps there for good, while the double progression's lever at the heaviest load is reps, up to the
    // rep-class cap ([PRO 2.2]: with no heavier load the top of the range rises to the cap). SWITCH_TO_DOUBLE keeps the
    // exercise and the load and lets the reps rise, before one more set, which adds time.
    if (track.method === 'linear') {
      const sw = switchToDoubleEffect(track, env);
      options.push(sw ? option('SWITCH_TO_DOUBLE', withShownRange(track, sw, env, 'double')) : option('SWITCH_TO_DOUBLE', {}, 'NO_DOUBLE_RANGE'));
    }
    options.push(setOption(1));
    recommended = 'SWAP_VARIATION';
  } else if (spec.kind === 'AT_MINIMUM_LOAD') {
    options.push(swapOption('easier'));
    const lower = lowerRangeEffect(track, env, spec.trigger?.load);
    if (lower) options.push(option('CHANGE_REP_RANGE', withShownRange(track, lower, env)));
    recommended = 'SWAP_VARIATION';
  } else {
    options.push(option('SWAP_VARIATION', {}));
  }
  const trigger = spec.trigger ?? { since: track.counters.noProgressSince };
  const proposal = makeProposal({
    kind: spec.kind,
    scope,
    trigger,
    reason: { code: spec.reason, params },
    options,
    recommended,
    openedIn: env.version,
  });
  // The stall ranking has already taken the first passing option where one may be recommended; its choice stands, so
  // a swap away from a lift the user keeps (`keepExercise`) is not recommended as the only passing option either
  // (Stage 6 finding P2F-04), as `recalculate` re-ranks it once the options are priced.
  if (spec.kind === 'STALL') proposal.recommended = recommended;
  return proposal;
}

// [PRO 2.12] re-anchoring on a range change: from the latest usable exposure, with rMed the median reps of its
// evaluated sets and rir that set's known RIR or rirMin, new load = floor(A × (30 + rMed + rir) / (30 + lo' + 1 +
// rirMin)) on the grid, target lo'. One integer expression, floored once.
// On a track that works around a reported injury (`ctx.reserved`) only a range at or above the current one (neither
// end lower) whose re-anchored load is no heavier is offered (§6 Injuries: "lower the loads"; Stage 6 finding P3-04):
// a lower range would re-anchor to a heavier load on the exercise the injury reserve protects.
// The effect carries the range the lifter is given at its load (`withShownRange`, Stage 6 finding N7). An alternative
// that keeps the load changes nothing the lifter does when its shown range moves by less than the coarse step widened
// the current one (the shown top less the base top, 0 on a fine grid): the lifter's reps stay inside both ranges and the
// next load step stays as far away (12-26 at 7.5 kg becoming 10-24 at 7.5 kg, a target below what the lifter already
// does; Stage 6 finding p3-advanced/final/N7). Such an alternative, the same load and the same shown range included
// (D-071), is not offered as the answer to the stall.
function rangeChangeEffect(track, usable, env) {
  const L = track.rx.load;
  const now = rangeOf(track.rx.repRange);
  let effect = null;
  nextAlternative(track, env, (alt, base) => {
    if (sameRange(alt, base) || !fromFloor(alt, env)) return false;
    if (env.ctx.reserved === true && (alt[0] < base[0] || alt[1] < base[1])) return false;
    const anchored = reanchor(track, alt, usable, env);
    if (anchored === null) return false;
    const e = withShownRange(track, anchored, env);
    if (env.ctx.reserved === true && L !== null && e.load !== null && harderBy(e.load, L, env.tol, env.assisted)) return false;
    if (now !== null && (e.load ?? null) === (L ?? null) && !movesRange(e.repRange, now, base)) return false;
    effect = e;
    return true;
  });
  return effect;
}

// Whether a range option at the current load changes the range the lifter works in: its shown range differs from the
// current shown range `now`, by at least the widening a coarse step gave `now` over the base range (`now`'s top less
// the base top; 0 on a fine grid, where any other range is a change).
function movesRange(shown, now, base) {
  const range = rangeOf(shown);
  if (range === null || sameRange(range, now)) return false;
  const widening = Math.max(0, now[1] - base[1]);
  const shift = Math.max(Math.abs(range[0] - now[0]), Math.abs(range[1] - now[1]));
  return shift >= widening;
}

// Stage 6 findings N7 and P1R-04 (DESIGN.md 5.3: an option carries its own prescription from the next session on): a
// range option's `repRange` is the range the lifter is given from the next session on, the shown range at the option's
// load under the base range it sets ([PRO 2.3] invariants: on a double track `[lo', top(load)]`, which a coarse step
// widens; the base range elsewhere), and `baseRange` is that base range, which taking the option sets. The load is the
// option's own, else the track's.
function withShownRange(track, effect, env, method = track.method) {
  const base = rangeOf(effect?.repRange);
  if (base === null) return effect;
  const load = effect.load !== undefined ? effect.load : track.rx.load;
  const at = { ...track, method, base: { ...track.base, repRange: base } };
  const shown = shownRange(at, load ?? null, { repClass: env.ctx.repClass ?? null, bodyweightC: env.lctx.bodyweightC }, env.R) ?? base;
  return { ...effect, repRange: [...shown], baseRange: [...base] };
}

// AT_MINIMUM_LOAD's lower range [PRO 2.12]: the lifter fell below the range at the lightest load (`at`, the load the
// proposal opened at, else the track's), so the range moves down at that load; nothing is re-anchored and no rep count
// is assumed at the load (Stage 6 finding P2F-02). A track without a grid has no load (null).
function lowerRangeEffect(track, env, at = null) {
  const base = rangeOf(track.base.repRange);
  const next = nextAlternative(track, env, (alt) => base !== null && alt[0] < base[0] && fromFloor(alt, env));
  if (!next) return null;
  const load = env.grid === null ? null : (Number.isFinite(at) ? at : (track.rx.load ?? null));
  return { repRange: [...next], load, target: next[0] };
}

// [PRO 2.12] COARSE_STEP: the earlier step that did not hold the range at the jump's load. The track's RANGE_NOT_HELD
// mark applies when the jump goes to that load or a harder one and the range floor is at least the mark's. `improved`:
// the lifter has since done more at the load the jump starts from than their best before that step, either at a
// harder load or with every set of an exposure at that load above the old best's average per set (so one extra rep
// is not enough). Null when no failure applies. The result is the proposal's `jumpFailed` reason param.
function failedJump(track, from, jump, usable, env) {
  const { tol, assisted } = env;
  const mark = rangeNotHeldMark(track);
  if (mark === null || env.lo === null || env.lo < mark.lo || !atLeastAsHard(jump, mark.load, tol, assisted)) return null;
  const best = isObject(mark.best) && Number.isFinite(mark.best.load) && Number.isInteger(mark.best.sum) ? mark.best : null;
  let improved = false;
  if (best !== null) {
    improved = harderBy(from, best.load, tol, assisted)
      || (within(from, best.load, tol) && usable.some((e) => e.cls !== 'BELOW' && !e.partial && !e.placeholder
        && within(e.anchor, from, tol) && Number.isInteger(e.weakest) && e.weakest * env.n > best.sum));
  }
  return { load: mark.load, lo: mark.lo, reps: Number.isInteger(mark.reps) ? mark.reps : null, at: mark.at ?? null, improved };
}

// [PRO 2.12] COARSE_STEP's lower range at the jump's load: the database's range alternative with a lower floor that the
// reps reached at that load already meet (the highest such floor, ties to the first listed), within the cap; the load
// is the jump's and the target the new floor. Null when none fits or nothing was reached there, and on a track that
// works around a reported injury (`ctx.reserved`), where no range change moves to a lower range at a heavier load (§6
// Injuries "lower the loads", as `rangeChangeEffect`).
function lowerRangeAtJump(track, jump, reps, env) {
  const base = rangeOf(track.base?.repRange);
  if (!Number.isInteger(reps) || base === null || env.ctx.reserved === true) return null;
  const limit = capFor(track, env.ctx.repClass ?? null, env.R);
  const fits = arrayOf(env.ctx.entry?.coaching?.rangeAlternatives).map(rangeOf)
    .filter((alt) => alt !== null && alt[0] < base[0] && alt[0] <= reps && alt[1] <= Math.max(limit, base[1]) && fromFloor(alt, env));
  if (fits.length === 0) return null;
  const pick = fits.reduce((a, b) => (b[0] > a[0] ? b : a));
  return { repRange: [...pick], load: jump, target: pick[0] };
}

// Stage 6 finding P9-02: the reps the shared relation expects at `to` at the target's harder end (rirMin) from an
// exposure at `from` (its weakest evaluated set, with that set's known RIR, else rirMin): floor(D x (e1RM / to - 1) -
// rirMin), e1RM = from x (D + reps + rir) / D. Null for a load that is not an external weight (added and assisted loads
// move with body weight), an empty load or no set.
function expectedReps(from, to, sets, env) {
  if (env.kind !== 'external' || !(from > 0) || !(to > 0) || !Array.isArray(sets) || sets.length === 0) return null;
  const rirMin = env.track.rx.effort?.rirMin ?? 0;
  const weakest = sets.reduce((a, b) => (b.reps + (b.rir ?? rirMin) < a.reps + (a.rir ?? rirMin) ? b : a));
  const e1rm = (from * (env.D + weakest.reps + (weakest.rir ?? rirMin))) / env.D;
  return Math.max(0, Math.floor(env.D * (e1rm / to - 1) - rirMin + 1e-9));
}

// The reps expected at the jump's load from the latest exposure at the top of the range at `from` (TOP or TOP_HARD,
// complete, at that load); null without one.
function expectedAtJump(from, jump, usable, env) {
  const top = [...usable].reverse().find((e) => (e.cls === 'TOP' || e.cls === 'TOP_HARD') && !e.partial && within(e.anchor, from, env.tol));
  return top ? expectedReps(from, jump, top.S, env) : null;
}

// P9-02: a range the lifter can reach at the jump's load, `expected` reps there: the database's range alternative with
// a lower floor that `expected` meets (lowerRangeAtJump), else from max(the rules' hypertrophy floor, or the track's own
// floor when that is lower, `expected`) up to the current floor, at least two reps wide and within the cap
// (loadReps.hypertrophyReps; §6: mostly 5 to 15 reps, up to 30 for small isolation). The target is the new floor.
// Null when even the floor is out of reach there.
function reachableAtJump(track, jump, expected, env) {
  const fromDb = lowerRangeAtJump(track, jump, expected, env);
  if (fromDb) return fromDb;
  const floor = Math.max(repFloor(env) ?? 0, Math.min(env.R.get('loadReps.hypertrophyReps')[0], env.lo));
  if (expected < floor) return null;
  const limit = capFor(track, env.ctx.repClass ?? null, env.R);
  const lo2 = expected;
  const hi2 = Math.min(limit, Math.max(env.lo, lo2 + 2));
  if (hi2 - lo2 < 2) return null;
  return { repRange: [lo2, hi2], load: jump, target: lo2 };
}

// P9-02: two exposures below the range after a step up from the block's best load (the jump kept the block, so its best
// is the load the lifter held and how many reps they did there) send the load back to that load: the rep target there
// comes from those reps, the best's reps per set, within [lo, top(to)], rather than lo, which could sit ten or more
// reps short of failure on a light dumbbell (§6: hypertrophy sets end 0 to 3 reps from failure). Any other drop (a dip
// at a load the block held, or a drop to a load the block has no record at) restarts at lo.
function targetAfterFailedStep(A, to, last, env) {
  const { track, lo } = env;
  const best = track.blockBest;
  if (lo === null || A === null || A === undefined || best === null || !Number.isInteger(best.sum)) return lo;
  if (!easierBy(best.load, A, env.tol, env.assisted) || !within(best.load, to, env.tol)) return lo;
  const perSet = Math.floor(best.sum / env.n);
  return perSet <= lo ? lo : Math.min(topAt(env, to).top, perSet);
}

// Stage 6 finding P2F-02: the re-anchoring reads what the lifter did, never an assumption. Its evidence is the latest
// usable exposure of the run that the improvement walk counts (neither partial nor a placeholder), else the latest
// usable one at all, with its evaluated sets `S`: on a top-set track the top set alone (n = 1, `evaluate`), so the
// top set's own reps, never the back-off sets' or the range's floor. A track without a grid or with an empty load has no
// load to re-anchor (load null, as before). A loaded track with no such exposure gets null: no range option is offered,
// because assuming the new range's floor at the current load (`lo′` reps at `rx.load`) put a 4-rep top set at 67.5 kg
// into 8-12 at 65 kg, about two reps beyond what the lifter can do there.
function reanchor(track, range, usable, env) {
  const [lo2, hi2] = range;
  const rirMin = track.rx.effort.rirMin;
  if (env.grid === null || track.rx.load === null || track.rx.load === undefined) return { repRange: [lo2, hi2], load: null, target: lo2 };
  const anchored = [...usable].reverse().filter((e) => e.anchor !== null && e.S.length > 0);
  const latest = anchored.find((e) => !e.partial && !e.placeholder) ?? anchored[0] ?? null;
  if (latest === null) return null;
  const A = latest.anchor;
  const sorted = [...latest.S].sort((a, b) => a.reps - b.reps);
  const mid = sorted[Math.floor((sorted.length - 1) / 2)];
  const rMed = mid.reps;
  const rir = mid.rir ?? rirMin;
  const buffer = env.R.get('progression.rangeChangeBufferReps');
  const raw = Math.floor((A * (env.D + rMed + rir)) / (env.D + lo2 + buffer + rirMin));
  const load = env.assisted ? (ceilG(env.grid, raw) ?? highestLoad(env.grid)) : (floorG(env.grid, raw) ?? lowestLoad(env.grid));
  return { repRange: [lo2, hi2], load, target: lo2 };
}

function nextAlternative(track, env, accept) {
  const alternatives = arrayOf(env.ctx.entry?.coaching?.rangeAlternatives).map(rangeOf).filter(Boolean);
  const base = rangeOf(track.base.repRange);
  if (alternatives.length === 0 || base === null) return null;
  const limit = capFor(track, env.ctx.repClass ?? null, env.R);
  const ok = (alt) => alt[1] <= Math.max(limit, base[1]) && accept(alt, base);
  const at = alternatives.findIndex((alt) => sameRange(alt, base));
  const order = at < 0 ? alternatives : [...alternatives.slice(at + 1), ...alternatives.slice(0, at)];
  return order.find(ok) ?? null;
}

// DESIGN.md 8.12 `medicalPrescription` (`ctx.medical`, Stage 6 P6-01): the lowest count a range may start at under a
// medical conservative reason, or null without one.
function repFloor(env) {
  const floor = env.ctx.medical?.floor;
  return Number.isInteger(floor) ? floor : null;
}

// Whether a range starts at the medical floor or higher (always, without a medical reason).
function fromFloor(range, env) {
  const floor = repFloor(env);
  return floor === null || range[0] >= floor;
}

function switchToDoubleEffect(track, env) {
  if (repFloor(env) !== null) {
    const range = rangeOf(env.ctx.medical.double) ?? rangeOf(env.R.get('rx.doubleCompound').beginner);
    return range ? { method: 'double', repRange: range, load: track.rx.load, target: range[0] } : null;
  }
  const defaults = env.ctx.entry?.coaching?.defaults;
  const goals = arrayOf(env.ctx.goals);
  const pick = goals.includes(GOAL_STRENGTH) ? (defaults?.strength ?? defaults?.hypertrophy) : (defaults?.hypertrophy ?? defaults?.strength);
  const range = rangeOf(pick?.repRange) ?? rangeOf(env.R.get('rx.doubleCompound')[env.ctx.level === 'beginner' ? 'beginner' : 'other']);
  if (!range) return null;
  return { method: 'double', repRange: range, load: track.rx.load, target: range[0] };
}

// ---------------------------------------------------------------------------------------------------------------
// Calibration (T3, T4) and the invariants of [PRO 2.3]

function calibration(action, usable, evaluated, env, out) {
  const { track, R } = env;
  if (track.state !== 'CALIBRATING' || track.rx.load !== null || evaluated.length === 0) return;
  if (usable.some((e) => e.anchor !== null)) return;
  const c = track.counters;
  const askAt = R.get('progression.calibrationAskAfterRuns');
  const was = c.calibrationRuns;
  c.calibrationRuns = was + 1;
  action.reason = action.reason === 'NO_USABLE_EXPOSURE' ? 'NO_USABLE_LOAD' : action.reason;
  if (was < askAt && c.calibrationRuns >= askAt) {
    out.questions.push(makeQuestion({
      kind: 'FIND_WORKING_WEIGHT',
      scope: { trackId: track.trackId },
      trigger: { workoutId: evaluated.at(-1).workoutId, runs: c.calibrationRuns },
      options: ['KEEP_CALIBRATING', 'ENTER_A_WEIGHT'],
      default: 'KEEP_CALIBRATING',
    }));
  }
}

function finishInvariants(track, env, before) {
  const rx = track.rx;
  if (rx.load !== null && env.grid !== null) rx.load = snapLoad(rx.load, env);
  rx.repRange = shownRange(track, rx.load, { repClass: env.ctx.repClass ?? null, bodyweightC: env.lctx.bodyweightC }, env.R);
  if (rx.repRange !== null) {
    const t = Number.isInteger(rx.target) ? rx.target : rx.repRange[0];
    setTarget(track, clamp(t, rx.repRange[0], rx.repRange[1]));
  }
  refreshBackoff(track, env.R, { entry: env.ctx.entry ?? null, before });
}

// [PRO 2.15]: every ceiling lives `reentry.ceilingMaxDays` days from when it was set (a re-entry ceiling from
// `reentryAt`); one with no known start is kept.
function clearStaleCeiling(track, env, out) {
  if (track.ceiling === null) return;
  const from = instant(ceilingSince(track));
  const to = instant(env.ctx.runAt);
  if (!Number.isFinite(from) || !Number.isFinite(to)) return;
  if ((to - from) / MS_PER_DAY > env.R.get('reentry.ceilingMaxDays')) {
    clearCeiling(track);
    out.events.push({ kind: 'CEILING_CLEARED', reason: 'STALE', load: track.rx.load });
  }
}

/**
 * Sets a track's ceiling [PRO 2.14, 2.15]: the higher of its existing ceiling and `load`, so a second break or hold
 * never lowers the pre-gap load the build-back aims at, and records `at` as when it was set (its age counts from
 * there). The ceiling a pain hold's end sets (`opts.pain`) is a pain build-back's (D-096 (2): each step up below it
 * closes `progression.painBuildBackShareBp` of the remaining gap, half by default, `loadUpTo`) when it is that
 * hold's pre-hold load or an earlier hold's; one an earlier re-entry set above it keeps the re-entry rule. A
 * re-entry's ceiling (no `opts.pain`) always takes the re-entry rule, `progression.buildBackSteps` grid steps at a
 * time (one by default, the slower of the two; §1 safety first). Changes the track in place.
 * @param {object} track
 * @param {number} load in C
 * @param {string} at
 * @param {{pain?: boolean}} [opts] `pain`: the end of a pain hold sets it
 * @returns {object} the track
 */
export function setCeiling(track, load, at, opts = {}) {
  if (load === null || load === undefined) return track;
  const assisted = LOAD_KIND.get(readSideType(track.templateType)) === 'assistance';
  const before = track.ceiling ?? null;
  const kept = before !== null && harderBy(before, load, 0, assisted);
  track.ceiling = before !== null && !harderBy(load, before, 0, assisted) ? before : load;
  const wasPain = kept && painBuildBack(track, before);
  setMark(track, CEILING_MARK, at);
  if (opts?.pain === true && (!kept || wasPain)) markPainBuildBack(track, at);
  else dropMark(track, PAIN_BUILD_BACK_MARK);
  return track;
}

/**
 * Whether a track's ceiling is a pain build-back's (D-096 (2), [PRO 2.14]): set by the end of a pain hold at the
 * pre-hold load (its mark records that ceiling), and neither cleared, moved nor taken over by a re-entry since.
 * @param {object} track
 * @param {number | null} [ceiling] the ceiling to check, the track's own by default
 * @returns {boolean}
 */
export function painBuildBack(track, ceiling = track?.ceiling ?? null) {
  if (ceiling === null || ceiling === undefined) return false;
  return arrayOf(track?.counters?.loadDowns).some((e) => e?.kind === PAIN_BUILD_BACK_MARK && e.load === ceiling);
}

/**
 * Records that a track's current ceiling is a pain build-back's (D-096 (2), [PRO 2.14]): `setCeiling` at a pain hold's
 * end, and a caller that moves a pain build-back's ceiling (a re-fit's range change, which moves the load and the
 * ceiling by the same relation) so it stays one. `at` defaults to when the mark was first set. Changes the track in
 * place.
 * @param {object} track
 * @param {string} [at]
 * @returns {object} the track
 */
export function markPainBuildBack(track, at) {
  if (!isObject(track?.counters) || track.ceiling === null || track.ceiling === undefined) return track;
  const old = arrayOf(track.counters.loadDowns).find((e) => e?.kind === PAIN_BUILD_BACK_MARK);
  const when = typeof at === 'string' ? at : (old?.at ?? null);
  track.counters.loadDowns = [...arrayOf(track.counters.loadDowns).filter((e) => e?.kind !== PAIN_BUILD_BACK_MARK), { kind: PAIN_BUILD_BACK_MARK, at: when, load: track.ceiling }];
  return track;
}

/**
 * When the track's ceiling was set: its recorded mark, else `reentryAt` (a re-entry ceiling's age counts from it,
 * [PRO 2.15]); null when neither is known.
 * @param {object} track
 * @returns {string | null}
 */
export function ceilingSince(track) {
  const mark = markOf(track, CEILING_MARK);
  if (mark !== null) return mark;
  return typeof track?.reentryAt === 'string' && Number.isFinite(instant(track.reentryAt)) ? track.reentryAt : null;
}

/**
 * When a track created after the plan's first apply got its load (`createTrack`'s `loadSetAt`), or null: where a
 * never-performed track's gap starts [PRO 2.15].
 * @param {object} track
 * @returns {string | null}
 */
export function loadSetSince(track) {
  return markOf(track, LOAD_SET_MARK);
}

/**
 * Records when a track that was never performed got its load (a track a restructure brings in), as `createTrack`'s
 * `loadSetAt` does. Changes the track in place.
 * @param {object} track
 * @param {string} at
 * @returns {object} the track
 */
export function recordLoadSet(track, at) {
  if (typeof at === 'string' && Number.isFinite(instant(at)) && isObject(track?.counters)) setMark(track, LOAD_SET_MARK, at);
  return track;
}

/**
 * Consecutive exposures at the end of `exposures` (any order) without a logged RPE: on a top-set track the top set's
 * (the heaviest working set, the first by index on ties), otherwise every working set's [PRO 2.9], edge case 17.
 * Exposures with no working set are passed over.
 * @param {object} track
 * @param {object[]} exposures
 * @returns {number}
 */
export function rpeStreakOf(track, exposures) {
  let streak = 0;
  for (const x of arrayOf(exposures).filter(isObject).sort(compareExposures)) {
    const missing = withoutRpe(track, x);
    if (missing !== null) streak = missing ? streak + 1 : 0;
  }
  return streak;
}

// [PRO 2.9] and edge case 17: once consecutive exposures without RPE reach RPE_SUGGEST_AFTER, counted on from the
// track's earlier exposures (`ctx.rpeStreak`), an observation suggests turning on RPE tracking (H-APP-6); once per
// streak.
function rpeObservation(list, env, out) {
  if (env.measure !== 'reps') return;
  const prior = Number.isInteger(env.ctx.rpeStreak) && env.ctx.rpeStreak >= 0 ? env.ctx.rpeStreak : 0;
  let streak = prior;
  for (const x of list) {
    const missing = withoutRpe(env.track, x);
    if (missing === null) continue;
    streak = missing ? streak + 1 : 0;
    if (streak === RPE_SUGGEST_AFTER) {
      out.observations.push({ code: 'SUGGEST_RPE_TRACKING', params: { trackId: env.track.trackId } });
      return;
    }
  }
}

function withoutRpe(track, x) {
  const sets = [...arrayOf(x?.sets), ...arrayOf(x?.extras)]
    .filter((s) => isObject(s) && WORKING.has(s.type) && Number.isInteger(s.reps) && s.reps > 0);
  if (sets.length === 0) return null;
  const hasRpe = (s) => typeof s.rpe === 'number' && Number.isFinite(s.rpe);
  if (track.method !== 'top_backoff') return !sets.some(hasRpe);
  let top = sets[0];
  for (const s of sets) if ((s.weightKg ?? -Infinity) > (top.weightKg ?? -Infinity)) top = s;
  return !hasRpe(top);
}

/**
 * Clears a track's ceiling, when it was set and whether it was a pain build-back's. Changes the track in place.
 * @param {object} track
 * @returns {object} the track
 */
export function clearCeiling(track) {
  track.ceiling = null;
  dropMark(track, CEILING_MARK);
  dropMark(track, PAIN_BUILD_BACK_MARK);
  return track;
}

function markOf(track, kind) {
  const mark = arrayOf(track?.counters?.loadDowns).find((e) => e?.kind === kind);
  return typeof mark?.at === 'string' && Number.isFinite(instant(mark.at)) ? mark.at : null;
}

function setMark(track, kind, at) {
  track.counters.loadDowns = [...arrayOf(track.counters.loadDowns).filter((e) => e?.kind !== kind), { kind, at }];
}

function dropMark(track, kind) {
  if (!isObject(track.counters)) return;
  track.counters.loadDowns = arrayOf(track.counters.loadDowns).filter((e) => e?.kind !== kind);
}

/**
 * The shown range of a track at a load [PRO 2.3] invariants: `[lo, top(load)]` on double tracks, the base range on
 * linear and top-set tracks, null for duration and carries.
 * @param {object} track
 * @param {number | null} load
 * @param {{repClass?: string | null, bodyweightC?: number | null}} ctx
 * @param {Rules} R
 * @returns {[number, number] | null}
 */
export function shownRange(track, load, ctx, R) {
  const base = rangeOf(track.base?.repRange);
  if (base === null) return null;
  if (track.method === 'double') return [base[0], topOfRange(track, load, ctx, R).top];
  return [base[0], base[1]];
}

function setTarget(track, target) {
  track.rx.target = target;
  if (isObject(track.rx.topSet)) track.rx.topSet.target = target;
}

function targetOf(track) {
  return positiveInt(track.rx.topSet?.target) ?? positiveInt(track.rx.target) ?? rangeOf(track.base?.repRange)?.[0] ?? null;
}

/**
 * The back-off effort [PRO 2.9]: `rx.topBackoff.backoffRir` with the same conservative, injury and health additions as
 * the top set (the generator's 2.7). The track stores only the top set's effort, so the additions are read from it
 * against `rx.topBackoff.topRir` narrowed by the entry's strength default, as the generator narrows it: the upper bound
 * above its base is the conservative and injury reserve (the health minimum does not reach it), and the lower bound is
 * never below the top set's, which carries the health and heavy-compound minimums; both ends at most `effort.rirCap`.
 * @param {{rirMin: number, rirMax: number}} topEffort the top set's effort (an overlay's rendered one under an overlay)
 * @param {Rules} R
 * @param {object | null} [entry] the database entry, for its strength default
 * @returns {{rirMin: number, rirMax: number}}
 */
export function backoffEffort(topEffort, R, entry = null) {
  const tb = R.get('rx.topBackoff');
  const cap = R.get('effort.rirCap');
  const top = effortOf(topEffort);
  const [, topHi] = narrowed(tb.topRir, entry?.coaching?.defaults?.strength?.rir);
  const add = Math.max(0, top.rirMax - topHi);
  const rirMin = Math.min(cap, Math.max(tb.backoffRir[0] + add, top.rirMin));
  return { rirMin, rirMax: Math.min(cap, Math.max(tb.backoffRir[1] + add, rirMin)) };
}

/**
 * The back-off load of a top-set track [PRO 2.9]: the top load `L` moved by the shared relation from the top set's
 * target `T` at the middle of its effort to the middle of the back-off range at the middle of the back-off effort,
 * `floor(L × (2D + 2T + rirMin + rirMax) / (2D + bLo + bHi + bRirMin + bRirMax))` floored once, then on the grid in the
 * easier direction and never above `L` (other load types scale the effective load, [PRO 2.2]).
 * @param {object} track
 * @param {Rules} R
 * @param {{load?: number | null, target?: number | null, effort?: {rirMin: number, rirMax: number}, entry?: object |
 *   null}} [at] the top set to start from (an overlay's render); the track's own by default
 * @returns {number | null} null without back-off sets, with an empty load or without a grid
 */
export function backoffLoad(track, R, at = {}) {
  const rx = track?.rx;
  const range = rangeOf(rx?.backoff?.repRange);
  const L = at.load === undefined ? rx?.load ?? null : at.load;
  const T = positiveInt(at.target) ?? (isObject(rx) ? targetOf(track) : null);
  if (range === null || L === null || T === null || !isObject(track.grid)) return null;
  const top = effortOf(at.effort ?? rx.effort);
  const back = backoffEffort(top, R, at.entry ?? null);
  const twoD = 2 * R.get('strengthModel.epleyDivisor');
  const num = twoD + 2 * T + top.rirMin + top.rirMax;
  const den = twoD + range[0] + range[1] + back.rirMin + back.rirMax;
  const type = readSideType(track.templateType);
  const kind = LOAD_KIND.get(type) ?? 'external';
  if (kind === 'external') return Math.min(L, floorG(track.grid, Math.floor((L * num) / den)) ?? lowestLoad(track.grid));
  const lctx = { type, grid: track.grid, bodyweightC: finiteOrNull(track.bodyweight) };
  const scaled = scaleLoad(L, Math.min(BP_ONE, (num * BP_ONE) / den), 'easier', lctx);
  return scaled ?? (kind === 'assistance' ? highestLoad(track.grid) : lowestLoad(track.grid));
}

/**
 * Brings a top-set track's back-off load in line with its top set [PRO 2.9]: computed again when the top load, the
 * top-set target or effort or the back-off range differ from `before`, or when the stored load is not a valid one
 * (empty with a top load, set without one, off the grid or harder than the top load); otherwise kept, so a back-off
 * load the user set in the app stays until the top set moves. Without `before` it is always computed.
 * @param {object} track changed in place
 * @param {Rules} R
 * @param {{entry?: object | null, before?: object | null}} [opts]
 */
export function refreshBackoff(track, R, opts = {}) {
  const bo = track?.rx?.backoff;
  if (!isObject(bo)) return;
  const before = isObject(opts.before?.rx) ? opts.before.rx : null;
  const same = before !== null
    && before.load === track.rx.load
    && targetOf(opts.before) === targetOf(track)
    && sameEffort(before.effort, track.rx.effort)
    && sameRange(before.backoff?.repRange, bo.repRange);
  if (same && validBackoff(track)) return;
  bo.load = backoffLoad(track, R, { entry: opts.entry ?? null });
}

function validBackoff(track) {
  const L = track.rx.load;
  const b = track.rx.backoff.load;
  if (L === null || !isObject(track.grid)) return b === null;
  if (!Number.isInteger(b) || !isOnGrid(track.grid, b)) return false;
  return !harderLoad(track, b, L);
}

function setState(track, state, env) {
  if (track.state === state) return;
  track.state = state;
  track.stateSince = env.version;
}

// ---------------------------------------------------------------------------------------------------------------
// Loads on the grid

/**
 * The real next step of a track [PRO 4.8] `next`: what a top-of-range (or successful linear, or top-set) exposure at
 * the current load would give, `{allSetsAt, load, restartAt}` with loads in C, including the build-back under a
 * ceiling; null when the load is empty, the track has no load, or no heavier load exists. On a double track whose
 * smallest step is too coarse (`JUMP_TOO_LARGE`, [PRO 2.2]) a heavier load exists, but the top opens `COARSE_STEP`
 * instead of loading up, so the next step is that proposal's `TAKE_THE_JUMP` (one grid step, restart at `lo`, [PRO
 * 2.12]), marked `coarse: 'JUMP_TOO_LARGE'`: the lifter is asked before it is taken.
 * When the shared relation puts the reps at the jump below the range's floor, the restart is the floor of the range the
 * jump carries there (Stage 6 finding P9-02; `ctx.entry` gives the database's range alternatives), which under
 * `ctx.medical` never starts below its floor (DESIGN.md 8.12 `medicalPrescription`). In a local-only plan
 * (`ctx.localOnly`, `hevy.mode` "local-only") recalculate-plan reads no logged sets, so the proposal never opens and the
 * lifter takes the jump alone: the restart is then the shown range's floor, the range the set rows hold, and the down
 * rule (two sessions below it) is the protection (Stage 6 finding p7-local-only/final/FR-02).
 * While the load is empty (week one's find-your-working-weight, or a local-only plan, whose load recalculate-plan never
 * fills from logged sets) there is no next load, but the grid still tells the step (R-08-012, R-08-013): `load` is null
 * and `step` is `{min, max}` in C, the load a step up adds from any grid load with that many loads above it (the same
 * number of grid loads as with a load: `progression.loadUpSteps`, or the linear steps); `min` equals `max` on an evenly
 * spaced grid (a linear grid; a list such as 2.5 kg dumbbells), and they differ on an uneven list (kettlebells 4, 6, 8,
 * 12 kg: 2 to 4 kg). Whether that step is coarse depends on the load the lifter finds, so it carries no `coarse`; null
 * when the grid has a single load, which no step leaves.
 * @param {object} track
 * @param {Rules} R
 * @param {{bodyweightC?: number | null, repClass?: string | null, entry?: object | null,
 *   medical?: {floor: number, double: [number, number] | null} | null, localOnly?: boolean}} [ctx]
 * @returns {{allSetsAt: number | null, load: number, restartAt: number | null, coarse?: 'JUMP_TOO_LARGE'}
 *   | {allSetsAt: number | null, load: null, restartAt: number | null, step: {min: number, max: number}} | null}
 */
export function nextStep(track, R, ctx = {}) {
  const env = environment(structuredClone(track), isObject(ctx) ? ctx : {}, R);
  const L = track.rx?.load ?? null;
  if (env.grid === null || env.kind === null) return null;
  const range = rangeOf(track.rx.repRange);
  const reps = !(track.method === 'carry' || track.method === 'duration' || range === null);
  if (L === null) {
    const steps = track.method === 'linear' ? (positiveInt(track.linearSteps) ?? linearStepsFor(null, R)) : R.get('progression.loadUpSteps');
    const step = gridStepRange(env.grid, steps);
    if (step === null) return null;
    return reps ? { allSetsAt: range[1], load: null, restartAt: range[0], step } : { allSetsAt: null, load: null, restartAt: null, step };
  }
  if (track.method === 'double' && range !== null) {
    const { coarse } = topOfRange(track, L, ctx, R);
    if (coarse === 'JUMP_TOO_LARGE') {
      const jump = harderG(L, env.lctx);
      if (jump === null) return null;
      // As COARSE_STEP's TAKE_THE_JUMP (P9-02): at the top, all sets at top(L) at the target's harder end, the reps
      // expected at the jump; below the floor, the jump restarts at the floor of the range reached there.
      // A local-only plan (`ctx.localOnly`) never opens the proposal, so the lifter takes the jump alone with the set rows
      // they have: it restarts at the shown range's floor, with the down rule as its protection, never at the floor
      // of a range only an accepted TAKE_THE_JUMP would write (Stage 6 finding p7-local-only/final/FR-02).
      const expected = ctx?.localOnly === true ? null : expectedReps(L, jump, [{ reps: range[1], rir: null }], env);
      const reach = expected !== null && env.lo !== null && expected < env.lo ? reachableAtJump(track, jump, expected, env) : null;
      return { allSetsAt: range[1], load: jump, restartAt: reach ? reach.target : range[0], coarse };
    }
    if (coarse !== null) return null;
  }
  const steps = track.method === 'linear' ? (positiveInt(track.linearSteps) ?? linearStepsFor(null, R)) : R.get('progression.loadUpSteps');
  const load = loadUpTo(L, steps, env);
  if (load === null) return null;
  if (!reps) return { allSetsAt: null, load, restartAt: null };
  return { allSetsAt: range[1], load, restartAt: range[0] };
}

// `nextStep`'s step for an empty load: the loads `steps` grid loads apart (as `loadUpTo` moves, at least one), from
// every grid load that has that many loads above it, as {min, max} in C; with fewer loads in the grid than that, the
// whole span. The size is the same whichever way is harder (more load, or less assistance). Null for a grid of one load
// or a grid whose shape cannot be read.
function gridStepRange(grid, steps) {
  const k = Number.isFinite(steps) ? Math.max(1, Math.ceil(steps)) : 1;
  if (grid.kind === 'linear') {
    if (!Number.isInteger(grid.step) || grid.step <= 0 || !Number.isInteger(grid.base)) return null;
    const count = Number.isInteger(grid.max) ? Math.floor((grid.max - grid.base) / grid.step) + 1 : Infinity;
    const span = Math.min(k, count - 1);
    return span >= 1 ? { min: span * grid.step, max: span * grid.step } : null;
  }
  if (grid.kind !== 'list' || !Array.isArray(grid.loads) || !grid.loads.every(Number.isInteger)) return null;
  const loads = [...new Set(grid.loads)].sort((a, b) => a - b);
  const span = Math.min(k, loads.length - 1);
  if (span < 1) return null;
  let min = Infinity;
  let max = 0;
  for (let i = 0; i + span < loads.length; i += 1) {
    const size = loads[i + span] - loads[i];
    min = Math.min(min, size);
    max = Math.max(max, size);
  }
  return { min, max };
}

/**
 * Scales a track's load by `bp` on its grid [PRO 2.2] (`scaleLoad` with the track's type, body weight and grid); when
 * no grid load lies in the easier direction, the easiest load of the grid.
 * @param {object} track
 * @param {number} bp
 * @param {'easier' | 'nearest'} mode
 * @param {Rules} R
 * @param {{bodyweightC?: number | null}} [ctx]
 * @returns {number | null} null for an empty load or a track without a grid
 */
export function scaleTrackLoad(track, bp, mode, R, ctx = {}) {
  const env = environment(structuredClone(track), isObject(ctx) ? ctx : {}, R);
  const L = track.rx?.load ?? null;
  if (L === null || env.grid === null || env.kind === null) return null;
  const scaled = scaleLoad(L, bp, mode, env.lctx);
  if (scaled !== null) return scaled;
  return env.assisted ? highestLoad(env.grid) : lowestLoad(env.grid);
}

/**
 * Puts a load back on a track's grid in the easier direction (loads down, assistance up), or keeps it when it is on
 * the grid; the easiest grid load when none lies that way [PRO 2.22] re-fit, C15.
 * @param {object} track
 * @param {number | null} load
 * @returns {number | null}
 */
export function onGridEasier(track, load) {
  if (load === null || load === undefined || !isObject(track.grid)) return load ?? null;
  if (isOnGrid(track.grid, load)) return load;
  const assisted = LOAD_KIND.get(readSideType(track.templateType)) === 'assistance';
  const v = assisted ? ceilG(track.grid, load) : floorG(track.grid, load);
  return v ?? (assisted ? highestLoad(track.grid) : lowestLoad(track.grid));
}

/**
 * Whether load `a` is harder than load `b` for the track's type (less assistance is harder) by more than `tol`.
 * @param {object} track
 * @param {number | null} a
 * @param {number | null} b
 * @param {number} [tol]
 * @returns {boolean}
 */
export function harderLoad(track, a, b, tol = 0) {
  return harderBy(a, b, tol, LOAD_KIND.get(readSideType(track.templateType)) === 'assistance');
}

function topAt(env, load) {
  const { track, R } = env;
  if (track.method === 'double') return topOfRange(track, load, { repClass: env.ctx.repClass ?? null, bodyweightC: env.lctx.bodyweightC }, R);
  const hiTop = { top: env.hi, coarse: null };
  if (load !== null && env.kind !== null && env.grid !== null && harderG(load, env.lctx) === null) hiTop.coarse = 'NO_HEAVIER_LOAD';
  return hiTop;
}

// LOAD_UP by `steps` grid loads; while below a ceiling the build-back moves `progression.buildBackSteps`, capped at
// the ceiling and never less than one step [PRO 2.14, 2.15]; below a pain build-back's ceiling it closes
// `progression.painBuildBackShareBp` of the remaining gap instead (`painStepUp`, D-096 (2): half).
function loadUpTo(from, steps, env) {
  const { track, R } = env;
  if (from === null || env.grid === null) return null;
  const ceiling = track.ceiling;
  const below = ceiling !== null && harderBy(ceiling, from, env.tol, env.assisted);
  if (below && painBuildBack(track)) return painStepUp(from, ceiling, env);
  const k = below ? R.get('progression.buildBackSteps') : steps;
  let to = from;
  for (let i = 0; i < Math.max(1, k); i += 1) {
    const next = harderG(to, env.lctx);
    if (next === null) break;
    to = next;
    if (below && !harderBy(ceiling, to, env.tol, env.assisted)) break;
  }
  if (to === from) return null;
  if (below && harderBy(to, ceiling, env.tol, env.assisted)) {
    const capped = snapEasier(ceiling, env);
    to = capped !== null && harderBy(capped, from, env.tol, env.assisted) ? capped : harderG(from, env.lctx);
  }
  return to;
}

// D-096 (2), [PRO 2.14]: a step up below a pain build-back's ceiling `C` from `A` closes the share
// `progression.painBuildBackShareBp` (`s` bp; the owner's 5000, half) of the remaining gap: the grid load at or below
// `A + (C - A) × s / 10000` in the easier direction (down for loads and added loads, up for assistance), at least one
// grid step, never above `C` (10000 goes straight back to `C`). A ceiling off the grid (only a changed grid leaves one)
// caps at the grid load on its easier side; with none between `A` and it, the one step is taken, as the re-entry
// build-back takes it. Null when no harder grid load exists.
function painStepUp(from, ceiling, env) {
  const step = harderG(from, env.lctx);
  if (step === null) return null;
  const share = env.R.get('progression.painBuildBackShareBp');
  const part = snapEasier(from + ((ceiling - from) * share) / BP_ONE, env);
  let to = part !== null && harderBy(part, from, 0, env.assisted) ? part : step;
  if (harderBy(to, ceiling, 0, env.assisted)) {
    const capped = snapEasier(ceiling, env);
    to = capped !== null && harderBy(capped, from, 0, env.assisted) ? capped : step;
  }
  return to;
}

// [PRO 2.7] down: the easier of `scale(A, bp, easier)` and one grid load easier, so at least the fraction and at least
// one step; null when no easier load exists.
function reduced(A, bp, env) {
  if (A === null || A === undefined || env.grid === null || env.kind === null) return null;
  const scaled = scaleLoad(A, bp, 'easier', env.lctx);
  const step = easierG(A, env.lctx);
  const candidates = [scaled, step].filter((v) => v !== null && harderBy(A, v, 0, env.assisted));
  if (candidates.length === 0) return null;
  return candidates.reduce((a, b) => (harderBy(a, b, 0, env.assisted) ? b : a));
}

function snapLoad(c, env) {
  const g = env.grid;
  if (c === null || g === null || isOnGrid(g, c)) return c;
  const lower = floorG(g, c);
  const upper = ceilG(g, c);
  const near = [lower, upper].filter((v) => v !== null && Math.abs(v - c) <= env.tol);
  if (near.length > 0) {
    return near.reduce((a, b) => {
      const da = Math.abs(a - c);
      const db = Math.abs(b - c);
      if (da !== db) return da < db ? a : b;
      return harderBy(a, b, 0, env.assisted) ? b : a;
    });
  }
  return snapEasier(c, env) ?? (env.assisted ? lower : upper);
}

function snapEasier(c, env) {
  return env.assisted ? ceilG(env.grid, c) : floorG(env.grid, c);
}

function clampLoad(value, low, high, assisted) {
  if (assisted) return Math.max(Math.min(value, low), high);
  return Math.min(Math.max(value, low), high);
}

function lowestLoad(grid) {
  if (!isObject(grid)) return null;
  return grid.kind === 'list' ? grid.loads[0] : grid.base;
}

function highestLoad(grid) {
  if (!isObject(grid)) return null;
  return grid.kind === 'list' ? grid.loads.at(-1) : (grid.max ?? null);
}

function trackC(kg, env) {
  const c = kgToC(kg, env.track.unit, env.R);
  return env.ctx.pairTotal === true ? Math.round(c / 2) : c;
}

function startLoadC(start, unit, grid, type, R) {
  const inner = isObject(start?.start) ? start.start : null;
  if (inner === null) return null;
  const display = isObject(inner.display) ? inner.display : null;
  let c = null;
  if (display && display.unit === unit && typeof display.value === 'number' && Number.isFinite(display.value)) c = toC(display.value);
  else if (typeof inner.weightKg === 'number' && Number.isFinite(inner.weightKg)) c = kgToC(inner.weightKg, unit, R);
  if (c === null) return null;
  if (isOnGrid(grid, c)) return c;
  const assisted = LOAD_KIND.get(type) === 'assistance';
  const tol = tolG(grid);
  const near = [floorG(grid, c), ceilG(grid, c)].filter((v) => v !== null && Math.abs(v - c) <= tol);
  if (near.length > 0) return near.sort((a, b) => Math.abs(a - c) - Math.abs(b - c) || (assisted ? b - a : a - b))[0];
  return (assisted ? ceilG(grid, c) : floorG(grid, c)) ?? (assisted ? highestLoad(grid) : lowestLoad(grid));
}

// ---------------------------------------------------------------------------------------------------------------
// Comparisons and small helpers

function harderBy(a, b, tol, assisted) {
  if (a === null || a === undefined || b === null || b === undefined) return false;
  return assisted ? b - a > tol : a - b > tol;
}

function easierBy(a, b, tol, assisted) {
  return harderBy(b, a, tol, assisted);
}

function atLeastAsHard(a, b, tol, assisted) {
  if (a === null || a === undefined || b === null || b === undefined) return a === b || (a ?? null) === (b ?? null);
  return assisted ? a <= b + tol : a >= b - tol;
}

function within(a, b, tol) {
  const an = a === null || a === undefined;
  const bn = b === null || b === undefined;
  if (an || bn) return an && bn;
  return Math.abs(a - b) <= tol;
}

function hardestOf(loads, assisted) {
  const known = loads.filter((v) => v !== null && v !== undefined);
  if (known.length === 0) return null;
  return assisted ? Math.min(...known) : Math.max(...known);
}

function mostFrequent(loads, assisted) {
  const counts = new Map();
  for (const v of loads) counts.set(v, (counts.get(v) ?? 0) + 1);
  let best = null;
  let bestCount = 0;
  for (const [v, count] of counts) {
    if (count > bestCount || (count === bestCount && harderBy(v, best, 0, assisted))) {
      best = v;
      bestCount = count;
    }
  }
  return best;
}

function pairUp(group, n) {
  const out = [];
  let i = 0;
  for (; i + 1 < group.length && out.length < n; i += 2) {
    out.push(group[i + 1].measure < group[i].measure ? group[i + 1] : group[i]);
  }
  if (out.length < n && i < group.length) out.push(group[i]);
  return out;
}

function trailing(list, test) {
  let n = 0;
  for (let i = list.length - 1; i >= 0 && test(list[i]); i -= 1) n += 1;
  return n;
}

function hold(reason, rule) {
  return { kind: 'HOLD', reason, rule };
}

function outcomeOf(action, track) {
  const rx = track.rx;
  const out = { kind: action.kind, load: rx.load, sets: rx.sets };
  if (Number.isInteger(rx.target)) out.target = rx.target;
  if (Array.isArray(rx.repRange)) out.repRange = [...rx.repRange];
  if (Number.isInteger(rx.durationSec)) out.durationSec = rx.durationSec;
  if (Number.isInteger(rx.distanceM)) out.distanceM = rx.distanceM;
  return out;
}

/**
 * The cap on a track's range top [PRO 2.2]: `min(repsCap, the C18 limit of the rep class)`, the stall ranking's "near
 * the cap" reference [PRO 2.12].
 * @param {object} track
 * @param {'compound' | 'isolation' | 'smallIsolation' | null} repClass
 * @param {Rules} R
 * @returns {number}
 */
export function rangeCap(track, repClass, R) {
  return capFor(track, repClass, R);
}

function capFor(track, repClass, R) {
  const repsCap = positiveInt(track.repsCap) ?? R.get('loadReps.maxReps');
  const small = R.get('loadReps.smallIsolationMaxReps');
  if (!REP_CLASSES.has(repClass)) return Math.min(repsCap, small);
  const limit = repClass === 'smallIsolation' ? small : R.get('loadReps.maxReps');
  const byClass = R.get('progression.repsCap')?.[repClass];
  return Math.min(repsCap, limit, Number.isFinite(byClass) ? byClass : limit);
}

function widenRir(track, R) {
  const which = R.get('progression.widenRir');
  const effort = track.rx?.effort ?? track.base?.effort ?? {};
  return which === 'rirMax' ? (effort.rirMax ?? 0) : (effort.rirMin ?? 0);
}

function linearStepsFor(lowerBody, R) {
  const lin = R.get('progression.linear');
  if (lowerBody === true) return lin.stepsLowerBody;
  if (lowerBody === false) return lin.stepsOther;
  return Math.min(lin.stepsLowerBody, lin.stepsOther);
}

function capOf(env, field) {
  const fromEntry = env.ctx.entry?.[field];
  const value = Number.isFinite(env.ctx[field]) ? env.ctx[field] : fromEntry;
  return Number.isFinite(value) && value > 0 ? value : null;
}

function bodyweightOf(ctx, track) {
  const fromCtx = finiteOrNull(ctx?.bodyweightC);
  if (fromCtx !== null && fromCtx > 0) return fromCtx;
  const own = finiteOrNull(track?.bodyweight);
  return own !== null && own > 0 ? own : null;
}

/**
 * Orders exposures by start time, then workout id [PRO 2.7].
 * @param {{startTime: string, workoutId: string}} a
 * @param {{startTime: string, workoutId: string}} b
 * @returns {number}
 */
export function compareExposures(a, b) {
  const d = instant(a.startTime) - instant(b.startTime);
  if (d !== 0 && Number.isFinite(d)) return d;
  return a.workoutId < b.workoutId ? -1 : a.workoutId > b.workoutId ? 1 : 0;
}

/**
 * The exposure key `<workoutId>@<slotKey>` [SYN 2.0].
 * @param {{workoutId: string, slotKey: string}} x
 * @returns {string}
 */
export function exposureKey(x) {
  return `${x.workoutId}@${x.slotKey}`;
}

function laterInstant(a, b) {
  if (typeof a !== 'string' || !Number.isFinite(instant(a))) return b ?? null;
  if (typeof b !== 'string' || !Number.isFinite(instant(b))) return a;
  return instant(b) > instant(a) ? b : a;
}

function instant(iso) {
  return typeof iso === 'string' ? parseInstant(iso) : NaN;
}

// The UTC calendar day number of an instant in ms [STR 2.0]; day 0 is 1970-01-01.
function utcDayNumber(ms) {
  return Math.floor(ms / MS_PER_DAY);
}

function zeroCounters() {
  return {
    belowStreak: 0, lighterStreak: 0, failStreak: 0, resets: 0, noProgress: 0, noProgressSince: null, placeholderStreak: 0,
    skipStreak: 0, calibrationRuns: 0, loadDowns: [],
  };
}

function rangeOf(value) {
  if (Array.isArray(value) && value.length === 2 && value.every((v) => Number.isInteger(v) && v >= 1) && value[0] <= value[1]) {
    return [value[0], value[1]];
  }
  if (isObject(value) && Number.isInteger(value.start) && Number.isInteger(value.end) && value.start >= 1 && value.start <= value.end) {
    return [value.start, value.end];
  }
  return null;
}

function effortOf(value) {
  if (isObject(value) && Number.isInteger(value.rirMin) && Number.isInteger(value.rirMax)) return { rirMin: value.rirMin, rirMax: value.rirMax };
  if (Array.isArray(value) && value.length === 2 && value.every(Number.isInteger)) return { rirMin: value[0], rirMax: value[1] };
  return { rirMin: 1, rirMax: 2 };
}

function sameRange(a, b) {
  return Array.isArray(a) && Array.isArray(b) && a[0] === b[0] && a[1] === b[1];
}

function sameEffort(a, b) {
  return isObject(a) && isObject(b) && a.rirMin === b.rirMin && a.rirMax === b.rirMax;
}

function narrowed(range, limits) {
  if (!Array.isArray(limits) || limits.length !== 2) return [range[0], range[1]];
  const lo = Math.max(range[0], limits[0]);
  const hi = Math.min(range[1], limits[1]);
  return lo <= hi ? [lo, hi] : [range[0], range[1]];
}

function templateOfTrackId(trackId) {
  const m = /^tr-(.+)-[1-9][0-9]*$/.exec(trackId);
  return m ? m[1] : trackId;
}

function ceilDiv(num, den) {
  const q = Math.trunc(num / den);
  return q * den < num ? q + 1 : q;
}

function clamp(v, lo, hi) {
  return Math.min(Math.max(v, lo), hi);
}

function positiveInt(v) {
  return Number.isInteger(v) && v >= 1 ? v : null;
}

function positiveNumber(v) {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null;
}

function finiteOrNull(v) {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function firstString(...values) {
  return values.find((v) => typeof v === 'string' && v.length > 0) ?? null;
}

function arrayOf(v) {
  return Array.isArray(v) ? v : [];
}

function strings(v) {
  return arrayOf(v).filter((s) => typeof s === 'string');
}

function isObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}
