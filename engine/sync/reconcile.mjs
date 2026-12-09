import { cToKg, easierG, scaleLoad } from '../load/grid.mjs';
import { readSideType } from '../load/history.mjs';
import { deriveProfileFlags, isMedical } from '../plan/select.mjs';
import { onGridEasier } from '../progress/decide.mjs';
import { coversTrack } from '../progress/overlays.mjs';
import { snapRest } from '../plan/time.mjs';
import { decisionFor } from '../plan/validate.mjs';
import { vectorFor } from '../plan/volume.mjs';
import { mergeNote, normText, noteWritten, userOwnedLabels } from '../notes/merge.mjs';
import { canonicalJson, sha256Hex } from '../util/canonical.mjs';
import { EngineError } from '../util/errors.mjs';
import { parseInstant } from '../util/time.mjs';
import { VALUE_FIELDS, align, assignKeys, diffItems, sameValue } from './align.mjs';
import { canonRoutine } from './canonical.mjs';
import { candidateLists, changeDirection, classify, coincident, variantsOf } from './classify.mjs';
import { exposureForSlot, matchWorkout, plannedRoutine, transitions, versionAt, versionNumbered, workingSets } from './match.mjs';

/**
 * Phase 2 and phase 3 of the reconciliation design [SYN 2.3, 2.4] (DESIGN.md 4.13): the reconcile report built from
 * the plan, the shared workout cache and this run's routine reads (transitions, matching, classified drift per
 * routine, questions, observations and the run's ledger bookkeeping), the exactly-once repairs of consumed decisions
 * through the injected progression `decide`, and the rebase of the plan on the user's answers; and phase 4's
 * exercise-note merge of this run's lines into Hevy's notes with its questions (`mergeNotes`, [SYN 2.3.8]) and the
 * `validator` and `injury-check` questions from the validator's findings (`validatorQuestions`, [SYN 2.3.10, 2.5 step
 * 2]). Pure: no clock, no I/O, no random source; inputs are never modified.
 *
 * @typedef {import('./canonical.mjs').NRoutine} NRoutine
 * @typedef {import('./match.mjs').Transition} Transition
 * @typedef {import('./match.mjs').Exposure} Exposure
 * @typedef {import('./classify.mjs').ClassifiedItem} ClassifiedItem
 * @typedef {{status: 'present', routine: object} | {status: 'deleted', routine: null}} RoutineRead
 *   the client's `getRoutine` result (DESIGN.md 4.3); `routine` is Hevy's GET body
 * @typedef {Map<number, object> | Record<string, object>} PlanVersionIndex plans by version number (`history/`)
 * @typedef {{id: string, label: string, description: string}} QuestionOption
 * @typedef {{id: string, kind: string, header: string, text: string, options: QuestionOption[], recommended: string,
 *   session: string | null, routineId: string | null, sessions: string[], items: string[], questionId?: string,
 *   itemKeys?: string[], slot?: string, slots?: string[], codes?: string[], findings?: {code: string, scope: object}[],
 *   regions?: string[]}} Question
 *   AskUserQuestion-ready [SYN 2.3.10]: the recommended option first; `sessions` are the routines it touches and
 *   `items` the ids of the items it decides. A `validator` or `injury-check` question (`validatorQuestions`) also
 *   carries what recalculation's `answered` applies (DESIGN.md 4.15): `questionId` (its id), `itemKeys`, the slots it
 *   touches, the listed codes with each finding's code and scope, and for an injury check the regions it names
 * @typedef {{decisionId: string, trackId: string, result: 'superseded' | 'not-rule-based' | 'unverifiable' | 'kept'
 *   | 'corrected' | 'repaired', reason: {code: string, params: object}, workouts: string[], basis?: string[],
 *   from?: object, to?: object, outcome?: object, stateAfter?: object}} Repair
 *   `repaired` is the silent state repair of a decision whose re-decided outcome is unchanged
 */

export const REPORT_SCHEMA = 'reconcile-report/1';

/**
 * The order questions are asked in [SYN 2.3.10] (DESIGN.md 5.3); `baseline` is the re-baseline question of a routine
 * without one, `injury-check` goes with `validator`, and `set-type` asks about sets the plan file cannot hold (a
 * failure or drop set retyped, added or brought by an exercise swapped in or added, a warm-up set after a working set,
 * or a warm-up on an assisted or timed exercise), next to the other questions about the routine's layout.
 */
export const QUESTION_ORDER = Object.freeze([
  'pending',
  'deleted',
  'baseline',
  'folder',
  'validator',
  'injury-check',
  'stale',
  'removal',
  'set-type',
  'value',
  'range-cleared',
  'note-line',
  'note-cleared',
  'note-safety',
  'session-note',
]);

const HEADERS = Object.freeze({
  pending: 'Update',
  deleted: 'Session',
  baseline: 'Baseline',
  folder: 'Folder',
  validator: 'Plan check',
  'injury-check': 'Injury',
  stale: 'Old layout',
  removal: 'Removed',
  'set-type': 'Set types',
  value: 'Values',
  'range-cleared': 'Rep ranges',
  'note-line': 'Note line',
  'note-cleared': 'Note',
  'note-safety': 'Safety line',
  'session-note': 'Session note',
});

const NOT_NOW = Object.freeze({ id: 'not-now', label: 'Not now', description: 'Nothing changes for this session this time, and you are asked again next time.' });
const OPTIONS = Object.freeze({
  recreate: { id: 'recreate', label: 'Recreate it', description: 'The plan creates this session again in Hevy. Hevy cannot delete what is created, so this is permanent.' },
  retireDeleted: { id: 'retire', label: 'Retire session', description: 'The session leaves the plan; its history is kept.' },
  usePlanVersion: { id: 'use-plan', label: 'Use plan version', description: 'The plan writes its own version of this session to Hevy.' },
  keepHevyVersion: { id: 'keep-hevy', label: 'Keep Hevy\'s version', description: 'The session as Hevy holds it becomes the plan\'s: your changes are kept as your targets.' },
  putPlanTypes: { id: 'use-plan', label: 'Put plan\'s back', description: 'The plan\'s set types go back into Hevy: a set you retyped is a plan set again, and a set the plan cannot keep that you added is left out; the exercise stays in the plan.' },
  keepUnmanaged: { id: 'keep-unmanaged', label: 'Keep mine unmanaged', description: 'Your sets stay exactly as they are, and the plan stops managing this exercise.' },
  resendNote: { id: 'resend', label: 'Re-send plan note', description: 'The plan\'s session note is written again; a note you changed in the app is replaced.' },
  skipSession: { id: 'skip', label: 'Skip session', description: 'This session is not updated this time, and you are asked again next time.' },
  pasteNote: { id: 'paste', label: 'Paste my note', description: 'Paste the session note from the app; your own lines are kept after the plan\'s. Shared links show notes.' },
  myRoutines: { id: 'my-routines', label: 'Use My Routines', description: 'The session is created in Hevy\'s "My Routines" instead of the plan folder.' },
  newFolder: { id: 'new-folder', label: 'New plan folder', description: 'A new folder is created for the plan. Hevy cannot delete folders, so this is permanent.' },
  reapply: { id: 'reapply', label: 'Re-apply plan', description: 'The plan\'s latest layout goes back into Hevy.' },
  keepLayout: { id: 'keep-hevy', label: 'Keep Hevy\'s layout', description: 'The layout the workout saved becomes the plan\'s.' },
  putBack: { id: 'put-back', label: 'Put them back', description: 'The removed exercises and sets go back into the session.' },
  keepOut: { id: 'keep-out', label: 'Keep them out', description: 'They leave the plan; their history is kept.' },
  retireRemoved: { id: 'retire', label: 'Retire session', description: 'Nothing the plan manages is left in this session, so it leaves the plan; you delete the routine in the app.' },
  keepNumbers: { id: 'keep-hevy', label: 'Keep Hevy\'s numbers', description: 'The numbers now in Hevy become your targets.' },
  planNumbers: { id: 'use-plan', label: 'Use plan numbers', description: 'The plan\'s targets go back into Hevy.' },
  restoreRanges: { id: 'restore', label: 'Restore ranges', description: 'Rep ranges go back on these sets, now and whenever this happens again.' },
  fixedReps: { id: 'adopt', label: 'Keep fixed reps', description: 'The sets keep fixed reps, now and whenever this happens again.' },
  putPlanBack: { id: 'use-plan', label: 'Put plan\'s back', description: 'The plan\'s version goes back into Hevy.' },
  keepChange: { id: 'keep-change', label: 'Keep my change', description: 'Your change stays, and the plan keeps managing the exercise with it.' },
  dropIt: { id: 'drop', label: 'Drop it', description: 'The exercise leaves this session; its history is kept.' },
  doesntBother: { id: 'doesnt-bother', label: 'Doesn\'t bother it', description: 'You confirm the exercise does not bother these problem areas, and the plan keeps it.' },
});

// The validator's codes by the option class of [SYN 2.3.10] (DESIGN.md section 9 "At recalculation"): the safety
// checks C2, C3 and C19, C17's safety condition, and the decision rules on how the user trains that "Keep my change"
// may keep; every other blocking code cannot be kept. INJURY_NOT_CLEARED becomes the slot's `injury-check` question.
const SAFETY_CODES = new Set(['INJURY_EXCLUDED', 'INJURY_NOT_CLEARED', 'INJURY_CAUTION_MISSING', 'INJURY_RESERVE_MISSING', 'CAUTION_UNKNOWN', 'HEALTH_EXCLUDED', 'HEALTH_EFFORT', 'EFFORT']);
// The medical prescription (D-052; DESIGN.md 8.12 `medicalPrescription`) is a safety rule whatever the code that
// carries it: the validator names each problem it raises `medical_*` in the finding's `params.problems` (C18's
// `REP_SCHEME`: `medical_top_set`, `medical_strength_reps`, `medical_below_floor`; validate.mjs `medicalRepProblems`),
// with the floor in `params.medicalFloor`. Its effort side is C3's `HEALTH_EFFORT` and C19's `EFFORT`, safety codes
// already.
const MEDICAL_PROBLEM_PREFIX = 'medical_';
// Who keeps the lifter moderate under a medical reason (`medicalReason`), in the plain words the questions give: the
// answers or the age group, never a condition (the questions are chat text, never written to Hevy: D-012).
const MEDICAL_WHO = Object.freeze({
  health: 'Your health answers keep',
  minor: 'For a lifter under 18 the plan keeps',
  older: 'For a lifter 65 or over who is new or coming back to training, the plan keeps',
});
const HEAVY_CODES = new Set(['SUPERSET_HEAVY']);
const KEEPABLE_CODES = new Set(['REST_OUTSIDE_RANGE', 'SUPERSET_COMPETING', 'SUPERSET_DECLINED']);
// The decision codes "Keep my change" may keep only while an accepted decision can relax the finding, as the
// validator's `decisionFor` says, recording the finding's amount as its `value`: C5's CAP_TOO_SHORT while the session's
// estimate stays within the user's cap itself (or an accepted CAP_OVERRIDE), past only the margin the planner keeps for
// its own estimate (DESIGN.md section 9 `decisionCovers`; Stage 6 finding P2-04). Past the cap itself it cannot be kept.
const WITHIN_LIMIT_CODES = new Set(['CAP_TOO_SHORT']);
// `decisionFor` records the day the user took the decision; the question needs only whether a decision can relax the
// finding and the value it records, and the progression records the run's day when it applies the answer.
const PROBE = Object.freeze({ choice: 'keep', at: '1970-01-01' });
const INJURY_CODE = 'INJURY_NOT_CLEARED';
const CLASS_RANK = Object.freeze({ safety: 0, other: 1, heavy: 2, keepable: 3 });
const REST_CODES = new Set(['REST_OUTSIDE_RANGE', 'REST_OFF_GRID']);
const SUPERSET_PREFIX = 'SUPERSET_';
// Findings that never become a reconciliation question: the note step's (C14, C26), and the checks that fail the
// preview or hold back a routine on their own ([SYN 2.5 step 2]: C20; C25 and C27 hold by construction).
const NOT_ASKED_CODES = new Set([
  'NOTE_OVER_BUDGET', 'NOTE_LAYOUT', 'NOTE_MARKUP', 'NOTE_RENDER_FAILED', 'NOTE_AT_CAP', 'ROUTINE_NOTE_OVER_BUDGET',
  'ROUTINE_NOTE_MARKUP', 'ROUTINE_NOTE_RENDER_FAILED', 'TITLE_MARKUP', 'PLAN_NAME_MARKUP', 'PLAN_NAME_PERSONAL',
  'PHRASE_PERSONAL', 'SWAP_NONE', 'STOP_LINE_MISSING', 'FREE_ACCOUNT_LIMIT', 'SESSIONS_EXCEED_DAYS',
  'CUSTOM_SESSIONS_EXCEED_DAYS', 'CONSERVATIVE_MISMATCH',
]);
const INJURY_KEY = 'INJURY_CHECK:';
const SLOT_EDIT_KINDS = new Set(['swap', 'add', 'rest', 'superset', 'move', 'unmanage']);
const TRACK_EDIT_KINDS = new Set(['sets', 'range', 'values']);
// The validator's codes whose checks read a track's load (validate.mjs): C15's `LOAD_NOT_ROUND`, C23's
// `PROGRESSION_INVARIANT` (a double-progression range's top comes from the load) and `RX_RENDER_FAILED` (the render
// scales the load). They are the only findings an adopted edit of weights alone can cause: C5's session time and C13's
// set total (`time.mjs` times ranges, sets, ramp sets and rests), the counts, rests, pairs, rep schemes, effort, safety
// and volume checks never read a load (Stage 6 finding p9 C-01). A load-reading check missing here leaves its finding
// without a cause, so the preview fails loudly (2.5 step 2) instead of reverting a weight for a reason it cannot cause.
const LOAD_CODES = new Set(['LOAD_NOT_ROUND', 'PROGRESSION_INVARIANT', 'RX_RENDER_FAILED']);
const WEIGHT_FIELD = 'weightKg';
const LOW_VOLUME_CODES = new Set(['VOLUME_BELOW_FLOOR', 'MUSCLE_ZERO']);

const SAFETY_LINE = Object.freeze({ restore: 'restore-line', notNow: 'not-now' });
const STOP_LABEL = 'STOP';
const CALM_TRANSITIONS = new Set(['SAME', 'PRE_PLAN', 'DELETED_IGNORED', 'DELETED_UNSEEN']);
const CALM_STATES = new Set(['unchanged', 'touched', 'unexplained-update']);
const READABLE_CLASSES = new Set(['edit', 'ambiguous', 'display', 'note', 'unmanaged']);
const SET_STRUCTURE_KINDS = new Set(['setAdded', 'setRemoved', 'setType']);
const ADOPTABLE_CLASSES = new Set(['edit', 'mirror', 'stale']);
const TIMED_TYPES = new Set(['duration', 'weight_duration', 'short_distance_weight']);
// The plannable read-side types of the taxonomy design (TAX 4.1 `plannableTypes`); any other type is never planned.
const PLANNABLE_TYPES = new Set(['weight_reps', 'reps_only', 'bodyweight_weighted', 'bodyweight_assisted', 'duration', 'short_distance_weight', 'weight_duration']);
// The read-side types a slot or track may record (plan.schema.json `readSideType`).
const STORABLE_TYPES = new Set([...PLANNABLE_TYPES, 'distance_duration']);
const ASSISTANCE_TYPES = new Set(['bodyweight_assisted']);
// The read-side types whose load is an external weight (grid.mjs's `external` load kind): an overlay scales it without
// the body weight, so the rebase can render it as `renderTrack` does (`overlayLoad`).
const EXTERNAL_LOAD_TYPES = new Set(['weight_reps', 'short_distance_weight', 'weight_duration']);
const BP_ONE = 10_000;
const PLAN_SET_TYPES = new Set(['warmup', 'normal']);
// The set types that take a set to failure, or past it: never kept when the profile keeps every set short of failure
// (a medical reason, D-052; DESIGN.md C3 `HEALTH_EFFORT`, C19). A drop set goes on past the point where the set before
// it ended, so it counts as one.
const FAILURE_SET_TYPES = new Set(['failure', 'dropset']);
const NO_WARMUP_TYPES = new Set([...ASSISTANCE_TYPES, ...TIMED_TYPES, 'distance_duration']);
// The pattern kinds whose straight sets rest in the isolation class of `rest.ranges` (DESIGN.md C16).
const ISOLATION_REST_KINDS = new Set(['isolation', 'trunk', 'carry']);
const RUN_NUMBER = /^run-(\d+)$/;
const SLOT_INDEX = /^([A-Z])(\d{1,3})$/;
const TRACK_ID = /^tr-(.+)-([1-9]\d*)$/;
const C_PER_UNIT = 100;
const PERCENT = 100;
const REPS_MIN = 1;
const REPS_MAX = 30;
const ZERO_OBSERVATIONS = Object.freeze({ rangedUpdated: 0, rangedKept: 0, fixedUpdated: 0, fixedKept: 0 });

// ---------------------------------------------------------------------------------------------------------------
// Phase 2: the reconcile report

/**
 * The reconcile report [SYN 2.3, 4.5]: every non-trivial workout transition with what it matched (2.3.2, 2.3.3), every
 * active routine's state, `unexplained` flag and classified items (2.3.5 to 2.3.7), the managed notes Hevy changed
 * (classification only; `mergeNotes` merges this run's lines in phase 4), the questions in asking order (2.3.10:
 * `deleted`, `baseline`, `folder`, `stale`, `removal`, `set-type`, `value`, `range-cleared`; the validator questions
 * belong to phase 4, and `mergeNotes` raises the note and session-note questions), the observations for H-APP-9,
 * information codes and `nothingNew` (2.8, as far as reconciliation can tell: every transition calm or a new workout
 * without an exposure, every routine `unchanged`, `touched` or `unexplained-update`, no question, no open exposure and
 * no active session pending a write, `runtime.sync.pendingWrites` [SYN 2.7]; the command layer adds the journal and the
 * progression's due state).
 *
 * A routine without a baseline is compared with the session's prescription instead (`routines[].reference`): its items
 * are what keeping Hevy's version would adopt, and only the `baseline` question is raised for it. The template type of
 * an exercise swapped in or added in the app comes from `ctx.catalog`, then `ctx.db`, then the plan's own slots and
 * tracks of that template; it is never guessed from the sets.
 *
 * Machine fields for the rebase (the command layer keeps them in the run folder and leaves them out of stdout):
 * `routines[].current` (`C`), `routines[].reference`, `params` (the rules values the rebase needs) and `runtime` (the
 * run's ledger entries, exposure changes and re-attached bases, the decisions whose basis a workout change touched,
 * the performed exercises a second matching pass may give new slots, the exposures logged under an older, different
 * prescription, the skips, and the recent plan workouts with their start and end times, this run's and earlier
 * ones, for the time-cap signal).
 * @param {object} plan the head plan (DESIGN.md 6c)
 * @param {object} cache the shared WorkoutCache (DESIGN.md 6d)
 * @param {Map<string, RoutineRead> | Record<string, RoutineRead>} reads every active plan routine's read, by id
 * @param {{runId: string, rules: {version: string, get(key: string): any}, versions: PlanVersionIndex,
 *   decide?: Function, engineVersion?: string, folderDeleted?: boolean, catalog?: {templates: object[]},
 *   db?: {byTemplate: Map<string, string>, entries?: Map<string, object>}, taxonomy?: object,
 *   links?: {overrides?: Record<string, {pattern?: string}>}}} ctx optional: `decide` and
 *   `engineVersion` (the report's `repairs` then hold 2.3.9's results; else they are empty and `rebase` needs the
 *   result of `repairs` whenever `runtime.touched` is not empty), `folderDeleted` (the plan folder's read was a JSON
 *   404, so a recreation asks `folder`), `catalog` and `db` (template types and entry ids of exercises swapped in or
 *   added in the app; the command layer passes both, since without them a template the plan does not hold has no
 *   known type and is planned without a load, flagged `typeUnknown`), and `taxonomy` with `db` and `links` (the
 *   movement pattern's kind of each superset member, from its entry or its anatomy override, for C16's rest class in
 *   the split rule of an app ungroup: a member whose class one of them would give, and that is neither a strength nor
 *   a carry or timed track, gets a rest on the grid inside both the compound and the isolation range without it, and
 *   where those share none `rebase` refuses to split it)
 * @returns {object} the ReconcileReport
 * @throws {import('../util/errors.mjs').EngineError} PLAN_VERSION_MISSING when a version needed for matching is gone
 * @throws {TypeError} when an active routine has no read, or a read has a status other than present or deleted
 */
export function reconcile(plan, cache, reads, ctx) {
  const rules = ctx?.rules;
  const runId = ctx?.runId ?? null;
  const versions = ctx?.versions ?? new Map();
  const rt = isObject(plan?.runtime) ? plan.runtime : {};
  const trans = transitions(cache, isObject(rt.ledger) ? rt.ledger : {}, rt.activeFrom);
  const matches = matchNew(plan, trans, versions, { rules, runId }, () => true);
  const book = bookkeeping(plan, trans, matches, { rules, runId, versions });
  const env = {
    plan,
    cache,
    rules,
    ctx,
    versions,
    runId,
    newIds: new Set(trans.filter((t) => t.kind === 'NEW').map((t) => t.id)),
    changedIds: new Set(trans.filter((t) => t.kind === 'NEW' || t.kind === 'AMENDED').map((t) => t.id)),
    unseen: trans.filter((t) => t.kind === 'DELETED_UNSEEN'),
    policy: isObject(rt.sync?.policy) ? rt.sync.policy : { rangeClearedByAuto: null },
    failureRuledOut: medicalReason(plan?.profile),
  };

  const routines = [];
  const questions = [];
  const autoRange = [];
  const deletedSessions = [];
  const earlierPending = [];
  for (const session of activeSessions(plan)) {
    const binding = plan.hevy?.bindings?.[session.key];
    if (!isObject(binding) || (binding.status !== 'active' && binding.status !== 'deleted')) continue;
    const read = readOf(reads, binding.routineId);
    const result = reconcileRoutine(session, binding, read, env);
    routines.push(result.entry);
    questions.push(...result.questions);
    autoRange.push(...result.autoRange);
    earlierPending.push(...result.pending);
    if (result.entry.state === 'deleted') deletedSessions.push(result.entry);
  }
  if (ctx?.folderDeleted === true && deletedSessions.length > 0) questions.push(folderQuestion(deletedSessions));
  if (autoRange.length > 0) questions.push(rangeQuestion(autoRange));
  questions.sort((a, b) => QUESTION_ORDER.indexOf(a.kind) - QUESTION_ORDER.indexOf(b.kind));

  const workouts = workoutLines(plan, trans, matches, book);
  const observations = { ...ZERO_OBSERVATIONS };
  for (const r of routines) for (const k of Object.keys(observations)) observations[k] += r.observations[k];
  const merged = mergedExposures(rt.exposures, book.view);
  const pendingWrites = pendingWritesOf(plan);
  const nothingNew = trans.every((t) => CALM_TRANSITIONS.has(t.kind) || (t.kind === 'NEW' && matches.get(t.id).result.exposures.length === 0))
    && routines.every((r) => CALM_STATES.has(r.state))
    && questions.length === 0
    && !Object.values(merged).some((e) => isObject(e) && e.decisionId === null)
    && pendingWrites.length === 0;
  const info = infoLines(plan, trans, routines, nothingNew, ctx, pendingWrites);
  const repairList = typeof ctx?.decide === 'function' ? redecide(plan, book, ctx.decide, ctx) : [];

  const report = {
    schema: REPORT_SCHEMA,
    planId: plan?.planId ?? null,
    runId,
    nothingNew,
    workouts,
    routines,
    repairs: repairList,
    questions,
    observations,
    info,
    params: paramsOf(rules),
    runtime: runtimeOf(plan, trans, matches, book, versions, earlierPending, { cache, rules }),
  };
  if (ctx?.folderDeleted === true) report.folderDeleted = true;
  return report;
}

/**
 * Stable question ids [SYN 2.3.10]: `"q-"` plus the first 12 hex digits of the SHA-256 of the canonical
 * `{kind, routineId, itemKeys, hash}`, where `hash` is the SHA-256 of the canonical `current` (Hevy's routine state the
 * question is about, or null). The id stays the same while Hevy's state is unchanged; phase 4 uses the same rule for
 * its questions.
 * @param {{kind: string, routineId?: string | null, itemKeys?: string[], current?: any}} x
 * @returns {string}
 */
export function questionId(x) {
  const hash = x.current === null || x.current === undefined ? null : sha256Hex(canonicalJson(x.current));
  return `q-${sha256Hex(canonicalJson({ kind: x.kind, routineId: x.routineId ?? null, itemKeys: x.itemKeys ?? [], hash })).slice(0, 12)}`;
}

// ---------------------------------------------------------------------------------------------------------------
// Exactly once [SYN 2.3.9]

/**
 * The exactly-once repairs of [SYN 2.3.9]. For each amended or deleted matched workout (and a workout live again
 * after the ledger recorded it deleted), the stored exposures are re-matched against the version the ledger names:
 * an exposure that is gone is detached (remembered in the ledger's `detached` map), one that is back re-attaches to
 * the decision it belonged to (never re-opened), and every decision so touched is examined in sorted id order:
 * `superseded` when a newer decision exists for its track, `not-rule-based` when no rule made it, `unverifiable` when
 * other rules or another engine made it; otherwise `decide` runs again from its stored `stateBefore`, attached basis
 * and context, and the result is `repaired` (same outcome: the state is repaired silently), `corrected` (easier, by
 * load for the template type, then rep target, then set count: applied) or `kept` (harder: reported, the next session
 * decides).
 * @param {object} plan the head plan
 * @param {Transition[]} trans `transitions(...)` of this run
 * @param {Function} decide the progression design's pure `decide(stateBefore, exposures, context, rules)`
 * @param {{runId: string, rules: {version: string}, versions: PlanVersionIndex, engineVersion: string}} ctx
 * @returns {Repair[]} in decision id order
 * @throws {import('../util/errors.mjs').EngineError} PLAN_VERSION_MISSING when the version a workout was matched with
 *   is gone
 * @throws {TypeError} without `decide` or `ctx.engineVersion`
 */
export function repairs(plan, trans, decide, ctx) {
  if (typeof decide !== 'function') throw new TypeError('repairs needs the progression decide function.');
  const ledger = isObject(plan?.runtime?.ledger) ? plan.runtime.ledger : {};
  const reattaching = (t) => Object.keys(ledger[t.id]?.detached ?? {}).length > 0;
  const matches = matchNew(plan, arrayOf(trans), ctx?.versions, { rules: ctx?.rules, runId: ctx?.runId }, reattaching);
  const book = bookkeeping(plan, arrayOf(trans), matches, ctx);
  return redecide(plan, book, decide, ctx);
}

function matchNew(plan, trans, versions, matchCtx, wanted) {
  const matches = new Map();
  for (const t of trans) {
    if (t.kind !== 'NEW' || !wanted(t)) continue;
    const version = versionAt(plan, versions, t.workout.startTime);
    matches.set(t.id, { version, result: matchWorkout(t.workout, version, matchCtx) });
  }
  return matches;
}

function bookkeeping(plan, trans, matches, ctx) {
  const rt = isObject(plan?.runtime) ? plan.runtime : {};
  const stored = isObject(rt.exposures) ? rt.exposures : {};
  const ledgerIn = isObject(rt.ledger) ? rt.ledger : {};
  const view = new Map();
  const get = (k) => (view.has(k) ? view.get(k) : Object.hasOwn(stored, k) ? stored[k] : null);
  const ledger = {};
  const touched = new Set();
  const affected = new Map();
  const fresh = new Map();
  const basisAdd = new Map();
  const attach = (d, k) => {
    touched.add(d);
    if (!basisAdd.has(d)) basisAdd.set(d, new Set());
    basisAdd.get(d).add(k);
  };
  for (const t of trans) {
    const L = Object.hasOwn(ledgerIn, t.id) && isObject(ledgerIn[t.id]) ? ledgerIn[t.id] : null;
    if (t.kind === 'NEW' && matches.has(t.id)) {
      const { version, result } = matches.get(t.id);
      const detached = { ...(L?.detached ?? {}) };
      const keys = [];
      for (const e of result.exposures) {
        const k = exposureKey(e);
        const d = detached[k] ?? null;
        if (d !== null) {
          delete detached[k];
          attach(d, k);
          affected.set(t.id, 'NEW');
        }
        view.set(k, { ...structuredClone(e), decisionId: d });
        keys.push(k);
      }
      ledger[t.id] = {
        status: keys.length > 0 ? 'matched' : 'ignored',
        fingerprint: t.fingerprint,
        routineId: t.workout.routineId ?? null,
        startTime: t.workout.startTime,
        matchedVersion: keys.length > 0 ? version?.header?.version ?? null : null,
        exposureKeys: keys,
        detached,
      };
    } else if (t.kind === 'AMENDED' && L !== null) {
      affected.set(t.id, 'AMENDED');
      const version = Number.isInteger(L.matchedVersion)
        ? versionNumbered(plan, ctx?.versions, L.matchedVersion)
        : versionAt(plan, ctx?.versions, t.workout.startTime);
      const matched = matchWorkout(t.workout, version, { rules: ctx?.rules, runId: ctx?.runId });
      const later = laterSlotExposures(plan, version, t.workout, L, matched, ctx);
      const result = later.length === 0 ? matched : withLaterExposures(plan, version, matched, later);
      fresh.set(t.id, { version, result });
      const freshByKey = new Map(result.exposures.map((e) => [exposureKey(e), e]));
      const detached = { ...(L.detached ?? {}) };
      for (const k of arrayOf(L.exposureKeys)) {
        const d = get(k)?.decisionId ?? null;
        if (d !== null) touched.add(d);
        if (!freshByKey.has(k)) {
          if (d !== null) detached[k] = d;
          view.set(k, null);
        }
      }
      for (const [k, e] of freshByKey) {
        const prev = get(k);
        const d = (prev ? prev.decisionId ?? null : null) ?? detached[k] ?? null;
        view.set(k, { ...structuredClone(e), decisionId: d });
        if (d !== null) {
          delete detached[k];
          attach(d, k);
        }
      }
      ledger[t.id] = {
        ...structuredClone(L),
        fingerprint: t.fingerprint,
        routineId: t.workout.routineId ?? null,
        startTime: t.workout.startTime,
        exposureKeys: [...freshByKey.keys()],
        detached,
      };
    } else if (t.kind === 'DELETED_AFTER_MATCH' && L !== null) {
      affected.set(t.id, 'DELETED');
      const detached = { ...(L.detached ?? {}) };
      for (const k of arrayOf(L.exposureKeys)) {
        const d = get(k)?.decisionId ?? null;
        if (d !== null) {
          touched.add(d);
          detached[k] = d;
        }
        view.set(k, null);
      }
      ledger[t.id] = { ...structuredClone(L), status: 'deleted', exposureKeys: [], detached };
    } else if (t.kind === 'DELETED_IGNORED' && L !== null) {
      ledger[t.id] = { ...structuredClone(L), status: 'deleted' };
    }
  }
  return { ledger, view, get, touched, affected, fresh, basisAdd };
}

// The exposures a second matching pass gave slots created after the version the ledger names [SYN 2.3.3 step 6]. An
// amended workout is matched against that version, which lacks those slots, so each one the workout fed is matched
// again against the head: the exposure follows the edit (and stays with its decision) instead of being detached, as
// long as the version's own match still leaves that template to the second pass (`pendingOf`: unplanned, substituted,
// or, for a workout done as a session, given another slot by exercise).
function laterSlotExposures(plan, version, w, L, result, ctx) {
  const left = new Set([...result.unplanned, ...result.substituted.map((s) => s.by)]);
  if (result.session !== null) {
    for (const e of result.exposures) if (e.matchedBy === 'exercise') left.add(templateOfSlot(version, e.slotKey));
  }
  const out = [];
  const taken = new Set();
  for (const k of arrayOf(L.exposureKeys)) {
    const slotKey = k.slice(k.lastIndexOf('@') + 1);
    if (slotOf(version, slotKey) !== null) continue;
    const slot = slotOf(plan, slotKey);
    if (slot === null || !left.has(slot.templateId) || taken.has(slot.templateId)) continue;
    const exposure = exposureForSlot(w, plan, slotKey, { rules: ctx?.rules });
    if (exposure === null) continue;
    taken.add(slot.templateId);
    out.push(exposure);
  }
  return out;
}

// The version's match with the exposures of `laterSlotExposures` added. A template a later slot takes is that slot's
// alone: the exposure the version's match gave another slot by exercise is dropped, so the workout keeps one exposure
// per template and the sets the second pass moved to the kept swap never return to the other slot (Stage 6 finding
// P4F-03).
function withLaterExposures(plan, version, result, later) {
  const templates = new Set(later.map((e) => slotOf(plan, e.slotKey)?.templateId));
  const kept = result.exposures.filter((e) => e.matchedBy !== 'exercise' || !templates.has(templateOfSlot(version, e.slotKey)));
  return { ...result, exposures: [...kept, ...later], unplanned: result.unplanned.filter((tpl) => !templates.has(tpl)) };
}

function slotOf(version, slotKey) {
  for (const s of arrayOf(version?.prescription?.sessions)) {
    const slot = arrayOf(s?.slots).find((x) => x?.key === slotKey);
    if (slot) return slot;
  }
  return null;
}

function redecide(plan, book, decide, ctx) {
  const engineVersion = ctx?.engineVersion;
  if (typeof engineVersion !== 'string' || engineVersion === '') {
    throw new TypeError('repairs needs ctx.engineVersion, the engine version decisions are checked against.');
  }
  const decisions = isObject(plan?.runtime?.decisions) ? plan.runtime.decisions : {};
  const rulesVersion = ctx?.rules?.version ?? null;
  const out = [];
  for (const id of [...book.touched].sort()) {
    const D = decisions[id];
    if (!isObject(D)) continue;
    const keys = [...new Set([...arrayOf(D.basis), ...(book.basisAdd.get(id) ?? [])])];
    const workouts = [...new Set(keys.map(workoutOf).filter((w) => book.affected.has(w)))].sort();
    const base = { decisionId: id, trackId: D.trackId, workouts, reason: { code: 'WORKOUT_CHANGED', params: { workouts } } };
    if (latestDecision(decisions, D.trackId) !== id) {
      out.push({ ...base, result: 'superseded' });
      continue;
    }
    if (D.source !== 'rule') {
      out.push({ ...base, result: 'not-rule-based' });
      continue;
    }
    if (D.rulesVersion !== rulesVersion || D.engineVersion !== engineVersion) {
      out.push({ ...base, result: 'unverifiable' });
      continue;
    }
    const attached = keys
      .map((k) => book.get(k))
      .filter((e) => isObject(e) && e.decisionId === id)
      .sort(compareExposures);
    const c = decide(structuredClone(D.stateBefore), structuredClone(attached), structuredClone(D.context ?? {}), ctx.rules);
    const before = outcomeView(D.outcome);
    const after = outcomeView(c?.outcome);
    const entry = { ...base, basis: attached.map(exposureKey), from: before, to: after, outcome: structuredClone(c?.outcome ?? null) };
    if (canonicalJson(c?.outcome ?? null) === canonicalJson(D.outcome ?? null)) {
      out.push({ ...entry, result: 'repaired', stateAfter: structuredClone(c?.stateAfter ?? D.stateAfter) });
    } else if (easierOutcome(c?.outcome, D.outcome, D.stateBefore?.templateType)) {
      out.push({ ...entry, result: 'corrected', stateAfter: structuredClone(c?.stateAfter ?? null) });
    } else {
      out.push({ ...entry, result: 'kept' });
    }
  }
  return out;
}

function latestDecision(decisions, trackId) {
  let best = null;
  let bestRun = -1;
  for (const [id, D] of Object.entries(decisions)) {
    if (!isObject(D) || D.trackId !== trackId) continue;
    const run = runNumber(D.runId ?? id.slice(0, id.indexOf('/')));
    if (run > bestRun || (run === bestRun && (best === null || id > best))) {
      best = id;
      bestRun = run;
    }
  }
  return best;
}

function easierOutcome(a, b, templateType) {
  const la = numberOrNull(a?.load);
  const lb = numberOrNull(b?.load);
  if (la !== null && lb !== null && la !== lb) return ASSISTANCE_TYPES.has(templateType ?? '') ? la > lb : la < lb;
  const ta = numberOrNull(a?.target);
  const tb = numberOrNull(b?.target);
  if (ta !== null && tb !== null && ta !== tb) return ta < tb;
  const sa = numberOrNull(a?.sets);
  const sb = numberOrNull(b?.sets);
  if (sa !== null && sb !== null && sa !== sb) return sa < sb;
  return false;
}

function outcomeView(outcome) {
  if (!isObject(outcome)) return null;
  const view = {};
  for (const k of ['kind', 'load', 'target', 'sets', 'repRange']) if (outcome[k] !== undefined) view[k] = structuredClone(outcome[k]);
  return view;
}

// ---------------------------------------------------------------------------------------------------------------
// One routine

function reconcileRoutine(session, binding, read, env) {
  const { plan, cache, rules, newIds, unseen, policy } = env;
  const routineId = binding.routineId;
  const base = { session: session.key, routineId };
  if (read === undefined && binding.status !== 'deleted') {
    throw new TypeError(`reconcile needs a read of routine ${routineId} (session ${session.key}).`);
  }
  if (read === undefined || read?.status === 'deleted') {
    const entry = quietEntry(base, 'deleted', null);
    return { entry, questions: [deletedQuestion(entry)], autoRange: [], pending: [] };
  }
  if (read?.status !== 'present' || !isObject(read.routine)) {
    throw new TypeError(`The read of routine ${routineId} has status ${read?.status}; only present and deleted reach reconcile.`);
  }
  const C = canonRoutine(read.routine);
  const B = plan.runtime?.pushed?.[session.key]?.baseline ?? null;
  const slots = slotInfoFor(plan, session, rules);
  if (!isObject(B)) return withoutBaseline(session, base, C, read.routine, slots, env);

  const items = diffItems(B, C);
  const routineIds = [routineId, ...arrayOf(binding.routineIdHistory)];
  const { Kall, K } = candidateLists(cache, { routineIds, newIds, baselineAt: B.updatedAt, currentAt: C.updatedAt });
  const baselineMs = parseInstant(B.updatedAt);
  const unseenDeletion = unseen.some((t) => !(baselineMs >= parseInstant(t.deletedAt)));
  const classified = classify(items, { B, C, K, Kall, unseenDeletion, policy, rules, slots });
  annotateNewExercises(classified, read.routine, env);

  const changed = parseInstant(C.updatedAt) > baselineMs;
  const anyCoincident = Kall.some((w) => coincident(w, C));
  let state = 'drifted';
  if (classified.length === 0) state = !changed ? 'unchanged' : anyCoincident ? 'touched' : 'unexplained-update';
  else if (classified.every((x) => x.class === 'auto')) state = 'auto-only';
  const unexplained = changed && !anyCoincident && !classified.some((x) => READABLE_CLASSES.has(x.class));
  const counts = {};
  for (const x of classified) counts[x.class] = (counts[x.class] ?? 0) + 1;
  const sourceOf = (cls) => classified.find((x) => x.class === cls && x.source !== undefined)?.source ?? null;

  const entry = {
    ...base,
    state,
    unexplained,
    mirror: sourceOf('mirror'),
    stale: sourceOf('stale'),
    counts,
    items: classified,
    notes: noteLines(plan, session, B, C, classified),
    routineNote: C.note?.readable === true ? 'readable' : 'unreadable',
    observations: changed ? observe(B, C, K, classified) : { ...ZERO_OBSERVATIONS },
    current: C,
  };
  if (classified.some((x) => x.kind === 'superset' && x.class === 'edit')) entry.splitRests = splitRests(plan, session, env);
  const questions = [];
  const stale = classified.filter((x) => x.class === 'stale');
  if (stale.length > 0) questions.push(staleQuestion(entry, stale));
  const left = managedLeft(B, C, slots, classified);
  const removals = classified.filter((x) => x.class === 'mirror' && (x.kind === 'removed' || x.kind === 'setRemoved'));
  if (left === 0) {
    removals.push(...classified.filter((x) => (x.class === 'edit' && x.kind === 'removed') || ((x.class === 'edit' || x.class === 'mirror') && x.kind === 'swap' && !plannableNew(x, C))));
  }
  if (removals.length > 0) questions.push(removalQuestion(entry, removals, left > 0));
  const typeItems = unheldSetTypes(B, C, slots, classified);
  if (typeItems.length > 0) questions.push(setTypeQuestion(entry, typeItems, left, { B, C, slots, titles: rawTitles(read.routine), ruledOut: env.failureRuledOut }));
  const retypedBack = retypedSets(typeItems);
  const ambiguous = classified.filter((x) => x.class === 'ambiguous' && !retypedBack.has(setKey(x)));
  for (const key of [...new Set(ambiguous.map((x) => x.key))]) {
    questions.push(valueQuestion(entry, ambiguous.filter((x) => x.key === key), B, slots));
  }
  const autoRange = classified.filter((x) => x.class === 'auto-range').map((x) => ({ entry, item: x }));
  return { entry, questions, autoRange, pending: earlierPending(env, Kall, classified) };
}

// The split rule's rest of each managed superset member of the head, for an app edit that ungroups it [SYN 2.4 step
// 4; DESIGN.md 6c, C16]: the member's rest served only the pair (0 s for the first, the round rest for the last), so
// it becomes the plan's straight-set rest, snapped into its class's `rest.ranges` on `rest.grid` as the re-fit snaps
// the plan's own rests (clamped into the range, put on the grid, clamped again): 0 s and a round rest below the range
// become the range's low end. The class is C16's one rule (`restClassOf`). A member whose class an input left out of
// `ctx` hides gets the rest snapped into the part of the ranges that compound and isolation share, so C16 passes it
// whichever its class is; where they share no rest on the grid it gets null, which the rebase refuses to write,
// since any other rest could be a plan rest that C16 rejects.
function splitRests(plan, session, env) {
  const rules = env.rules;
  const ranges = rules.get('rest.ranges');
  const out = {};
  for (const slot of arrayOf(session.slots)) {
    if (!Number.isInteger(slot?.supersetGroup) || slot.managed === false) continue;
    const track = plan.prescription?.tracks?.[slot.trackId];
    if (!isObject(track)) continue;
    const rest = Number.isInteger(slot.restSeconds) ? slot.restSeconds : 0;
    const cls = restClassOf(track, slot, env);
    if (cls === null) {
      out[slot.key] = eitherClassRest(rest, ranges, rules);
      continue;
    }
    const range = rangeOf(ranges, cls);
    if (range !== null) out[slot.key] = snapInto(rest, range, rules);
  }
  return out;
}

// C16's straight-set rest class, read from the plan file (DESIGN.md section 9) as the validator reads it:
// heavyStrength for a top_backoff track and a linear track whose base range is [R, R] with R =
// `rx.linear.repsStrength`; isolation for a carry or duration track and for an entry (outside the database, its
// anatomy override, 8.11) whose pattern kind is isolation, trunk or carry; compound otherwise, an exercise outside the
// database without an override included. Null when the class depends on an input `ctx` lacks: the taxonomy for a
// pattern's kind, the database for an entry, the links for an override.
function restClassOf(track, slot, env) {
  if (track.method === 'top_backoff') return 'heavyStrength';
  if (track.method === 'linear') {
    const base = arrayOf(track.base?.repRange);
    if (base.length === 2 && base[0] === base[1] && base[0] === env.rules.get('rx.linear')?.repsStrength) return 'heavyStrength';
  }
  if (track.method === 'carry' || track.method === 'duration') return 'isolation';
  const pattern = memberPattern(env.ctx, slot);
  if (pattern === undefined) return null;
  if (pattern === null) return 'compound';
  const taxonomy = env.ctx?.taxonomy;
  if (!isObject(taxonomy)) return null;
  const found = typeof taxonomy.pattern === 'function' ? taxonomy.pattern(pattern) : arrayOf(taxonomy.patterns).find((p) => p?.id === pattern);
  return ISOLATION_REST_KINDS.has(found?.kind) ? 'isolation' : 'compound';
}

// A member's movement pattern: its database entry's, else (an exercise outside the database) its anatomy override's
// (DESIGN.md 8.11); null when it has neither, undefined when the database or the links that would give it are missing.
function memberPattern(ctx, slot) {
  if (typeof slot.entryId === 'string') {
    const entries = ctx?.db?.entries;
    if (!(entries instanceof Map)) return undefined;
    const entry = entries.get(slot.entryId);
    if (isObject(entry)) return typeof entry.movementPattern === 'string' ? entry.movementPattern : null;
  }
  const links = ctx?.links;
  if (!isObject(links)) return undefined;
  const overrides = isObject(links.overrides) ? links.overrides : {};
  const override = typeof slot.templateId === 'string' && Object.hasOwn(overrides, slot.templateId) ? overrides[slot.templateId] : null;
  return typeof override?.pattern === 'string' ? override.pattern : null;
}

function rangeOf(ranges, cls) {
  return Array.isArray(ranges?.[cls]) && ranges[cls].length === 2 ? ranges[cls] : null;
}

function snapInto(rest, range, rules) {
  return clamp(snapRest(clamp(rest, range[0], range[1]), rules), range[0], range[1]);
}

// The split rest of a member whose class is unknown, compound or isolation (a strength, carry or timed track has its
// class from the plan file): the rest snapped into the range both classes share, or null when it holds no grid rest.
function eitherClassRest(rest, ranges, rules) {
  const compound = rangeOf(ranges, 'compound');
  const isolation = rangeOf(ranges, 'isolation');
  if (compound === null || isolation === null) return null;
  const shared = [Math.max(compound[0], isolation[0]), Math.min(compound[1], isolation[1])];
  if (shared[0] > shared[1]) return null;
  const value = snapInto(rest, shared, rules);
  return snapRest(value, rules) === value ? value : null;
}

// A routine without a baseline (an older plan file, or `pushed` lost): re-baseline mode [SYN 5]. Hevy's routine is
// compared with the session's prescription, never with a baseline, so nothing is automatic: every difference is what
// "Keep Hevy's version" would adopt (display reps on ranged sets aside), and only the `baseline` question is asked.
function withoutBaseline(session, base, C, raw, slots, env) {
  const P = plannedRoutine(env.plan, session, { rules: env.rules });
  const classified = classify(diffItems(P, C), { B: P, C, K: [], Kall: [], unseenDeletion: false, policy: env.policy, rules: env.rules, slots });
  for (const x of classified) if (x.class === 'ambiguous' || x.class === 'auto' || x.class === 'auto-range') x.class = 'edit';
  annotateNewExercises(classified, raw, env);
  const counts = {};
  for (const x of classified) counts[x.class] = (counts[x.class] ?? 0) + 1;
  const entry = { ...quietEntry(base, 'no-baseline', C), counts, items: classified, reference: P };
  if (classified.some((x) => x.kind === 'superset' && x.class === 'edit')) entry.splitRests = splitRests(env.plan, session, env);
  const keepable = managedLeft(P, C, slots, classified) > 0 && unheldSetTypes(P, C, slots, classified).length === 0;
  return { entry, questions: [baselineQuestion(entry, keepable)], autoRange: [], pending: [] };
}

// The managed exercises the routine keeps when every structural change of `C` is adopted: exercises still keyed to a
// managed baseline slot, swaps of a managed slot to an exercise the plan can manage, and additions it can manage.
function managedLeft(B, C, slots, classified) {
  const bx = arrayOf(B.exercises);
  const cx = arrayOf(C.exercises);
  const al = align(bx, cx);
  const bIndex = new Map(al.refKeys.map((k, i) => [k, i]));
  const managed = (i) => {
    const key = bx[i]?.trackKey ?? null;
    return key !== null && Object.hasOwn(slots, key) && slots[key].managed !== false;
  };
  const itemAt = (kind, key) => classified.find((x) => x.kind === kind && x.key === key);
  let n = al.matched.filter((j) => managed(bIndex.get(al.otherKeys[j]))).length;
  n += al.swaps.filter(([i]) => managed(i) && plannableNew(itemAt('swap', al.refKeys[i]), C)).length;
  n += al.added.filter((j) => plannableNew(itemAt('added', al.otherKeys[j]), C)).length;
  return n;
}

// Whether an exercise swapped in or added in the app can become a managed slot: its template type is plannable, or,
// when no input gives the type, its sets carry reps or a duration the plan can prescribe without a load (newSlot).
function plannableNew(x, C) {
  if (!isObject(x)) return false;
  const type = plannedNewType(x, C);
  return type !== null && PLANNABLE_TYPES.has(type);
}

// The type a slot made for an exercise swapped in or added would be planned with: the one reconciliation found, else
// the load-free reading of its sets (newSlot).
function plannedNewType(x, C) {
  const type = x.kind === 'swap' ? x.toType : x.templateType;
  return typeof type === 'string' ? type : unloadedType(arrayOf(C.exercises)[x.cIndex]?.sets);
}

// The items whose sets the plan file cannot hold (DESIGN.md 16.4 #27, 5.3): a slot stores ramp sets before its working
// sets and no per-set type, so a failure or drop set, or a warm-up after a working set, would be written back as a
// normal set (or moved to the front) at the next write instead of being kept. On a managed exercise of `B` these are
// the adoptable `setType` and `setAdded` items that leave such a set in its final list, whether retyped in place or
// added, in the editor or by "Update Routine" (`unheldSetItems`); on an exercise swapped in or added that the plan
// would manage, its `swap` or `added` item when any of its sets is such a set.
function unheldSetTypes(B, C, slots, classified) {
  const bx = arrayOf(B.exercises);
  const cx = arrayOf(C.exercises);
  const al = align(bx, cx);
  const cIndex = new Map(al.otherKeys.map((k, j) => [k, j]));
  const bIndex = new Map(al.refKeys.map((k, i) => [k, i]));
  const slotOfKey = (key) => {
    const slotKey = bx[bIndex.get(key)]?.trackKey ?? null;
    return slotKey !== null && Object.hasOwn(slots, slotKey) && slots[slotKey].managed !== false ? slots[slotKey] : null;
  };
  const held = new Set();
  const byKey = new Map();
  for (const x of classified) {
    if (!ADOPTABLE_CLASSES.has(x.class)) continue;
    if (x.kind === 'swap' || x.kind === 'added') {
      if (plannableNew(x, C) && !holdsSetTypes(arrayOf(cx[x.cIndex]?.sets), plannedNewType(x, C))) held.add(x);
    } else if ((x.kind === 'setType' || x.kind === 'setAdded') && slotOfKey(x.key) !== null) {
      if (!byKey.has(x.key)) byKey.set(x.key, []);
      byKey.get(x.key).push(x);
    }
  }
  for (const [key, list] of byKey) {
    const sets = { b: arrayOf(bx[bIndex.get(key)]?.sets), c: arrayOf(cx[cIndex.get(key)]?.sets) };
    for (const x of unheldSetItems(sets.b, sets.c, list, holdsWarmups(slotOfKey(key).templateType))) held.add(x);
  }
  return classified.filter((x) => held.has(x));
}

// The `setType` and `setAdded` items of one exercise that are not adopted, so that its final list holds: not adopting
// a `setType` item gives the set back its baseline type and not adopting a `setAdded` item leaves the set out (finalSets).
// An item is held back when its own set cannot be held (a failure or drop set, a warm-up the exercise's type cannot
// carry, or a warm-up after a working set); and when a warm-up the list keeps (the baseline's own, or one given back)
// comes after a working set, so is every item that made a working set of a set before it, until nothing changes.
function unheldSetItems(bs, cs, items, warmupsHeld) {
  const at = new Map(items.map((x) => [x.set, x]));
  const held = new Set();
  let grew = true;
  const hold = (x) => {
    if (x === null || held.has(x)) return;
    held.add(x);
    grew = true;
  };
  while (grew) {
    grew = false;
    const working = [];
    cs.forEach((s, j) => {
      const x = at.get(j) ?? null;
      const back = x !== null && held.has(x);
      if (back && x.kind === 'setAdded') return;
      const type = back ? bs[j]?.type ?? null : s?.type ?? null;
      const own = back ? null : x;
      if (!PLAN_SET_TYPES.has(type) || (type === 'warmup' && !warmupsHeld)) hold(own);
      else if (type !== 'warmup') working.push(own);
      else if (working.length > 0 && own !== null) hold(own);
      else working.forEach(hold);
    });
  }
  return items.filter((x) => held.has(x));
}

// The sets whose type change the set-type question holds back, as `setKey`s: "Put plan's back" gives such a set back
// whole, so a value or range typed on it is not adopted either, and no `value` question asks about it.
function retypedSets(typeItems) {
  return new Set(typeItems.filter((x) => x.kind === 'setType').map(setKey));
}

function setKey(x) {
  return Number.isInteger(x?.set) ? `${x.key}|${x.set}` : null;
}

// Whether the plan file can hold a routine's sets for an exercise of a type: only warm-up and normal sets, every
// warm-up before the first working set, and warm-ups only where the type allows them (`holdsWarmups`).
function holdsSetTypes(sets, templateType) {
  return holdableSets(sets, templateType).length === arrayOf(sets).length;
}

// The sets of `sets` the plan file can hold, in order: the normal sets, and the warm-ups before the first of them
// when the exercise's type allows warm-ups. A failure or drop set, or a later warm-up, is left out.
function holdableSets(sets, templateType) {
  const warmups = holdsWarmups(templateType);
  let working = false;
  return arrayOf(sets).filter((s) => {
    const type = s?.type ?? null;
    if (type === 'normal') working = true;
    return type === 'normal' || (type === 'warmup' && warmups && !working);
  });
}

// A slot's ramp sets are written as a share of the working load (DESIGN.md 8.5, `rampLoads`), so an assisted
// exercise cannot carry one (a share of the assistance is a harder set than the working sets), and the validator
// allows no warm-up on a timed exercise (C18 `REP_SCHEME` `mixed_sets`).
function holdsWarmups(templateType) {
  return !NO_WARMUP_TYPES.has(templateType ?? '');
}

// Performed exercises of workouts an earlier run processed that a slot created in this run may receive [SYN 2.3.3
// step 6]. When a routine whose swap or addition was asked about is skipped, its workout is still recorded in the
// ledger, so a later run that keeps the exercise would otherwise never give it its own sets. Only the routine's
// workouts since the baseline (`Kall`) count, and only the templates it swapped in or added that such a workout has
// no exposure of yet, or whose exposure another slot took by exercise and no decision has consumed (Stage 6 finding
// P4F-03; `pendingOf`).
function earlierPending(env, Kall, classified) {
  const templates = new Set(classified
    .filter((x) => ADOPTABLE_CLASSES.has(x.class) && (x.kind === 'swap' || x.kind === 'added'))
    .map((x) => (x.kind === 'swap' ? x.to : x.templateId))
    .filter((tpl) => typeof tpl === 'string'));
  if (templates.size === 0) return [];
  const { plan, cache, versions, rules, runId, changedIds } = env;
  const ledger = isObject(plan.runtime?.ledger) ? plan.runtime.ledger : {};
  const out = [];
  for (const w of Kall) {
    const entry = cache?.workouts?.[w.id];
    const L = Object.hasOwn(ledger, w.id) ? ledger[w.id] : null;
    if (changedIds.has(w.id) || !isObject(entry?.body) || isObject(entry.deleted) || !isObject(L) || (L.status !== 'matched' && L.status !== 'ignored')) continue;
    const body = entry.body;
    const version = Number.isInteger(L.matchedVersion) ? versionNumbered(plan, versions, L.matchedVersion) : versionAt(plan, versions, body.startTime);
    const result = matchWorkout(body, version, { rules, runId });
    for (const p of pendingOf(plan, body, version, result)) {
      if (!templates.has(p.templateId)) continue;
      // An exercise another slot took by exercise is the kept swap's or addition's only while no decision consumed it
      // (I1: exposures never move between decisions).
      if (typeof p.exposure === 'string' ? openExposure(plan, p.exposure) : !hasExposureOf(plan, w.id, p.templateId)) out.push(p);
    }
  }
  return out;
}

function hasExposureOf(plan, workoutId, templateId) {
  const tracks = plan.prescription?.tracks ?? {};
  return Object.values(isObject(plan.runtime?.exposures) ? plan.runtime.exposures : {})
    .some((e) => isObject(e) && e.workoutId === workoutId && (tracks[e.trackId]?.templateId ?? slotOf(plan, e.slotKey)?.templateId) === templateId);
}

function quietEntry(base, state, current) {
  return {
    ...base,
    state,
    unexplained: false,
    mirror: null,
    stale: null,
    counts: {},
    items: [],
    notes: [],
    routineNote: current?.note?.readable === true ? 'readable' : 'unreadable',
    observations: { ...ZERO_OBSERVATIONS },
    current,
  };
}

function slotInfoFor(plan, session, rules) {
  const out = {};
  for (const slot of arrayOf(session.slots)) {
    const track = plan.prescription?.tracks?.[slot.trackId] ?? null;
    out[slot.key] = {
      managed: slot.managed !== false && isObject(track) && track.state !== 'RETIRED',
      templateType: slot.templateType ?? track?.templateType ?? null,
      stepKg: stepKgOf(track, rules),
    };
  }
  return out;
}

function stepKgOf(track, rules) {
  const grid = track?.grid;
  if (!isObject(grid)) return null;
  let stepC = null;
  if (grid.kind === 'linear' && typeof grid.step === 'number' && grid.step > 0) stepC = grid.step;
  if (grid.kind === 'list' && Array.isArray(grid.loads)) {
    const loads = grid.loads.filter((x) => typeof x === 'number').sort((a, b) => a - b);
    for (let i = 1; i < loads.length; i += 1) {
      const gap = loads[i] - loads[i - 1];
      if (gap > 0 && (stepC === null || gap < stepC)) stepC = gap;
    }
  }
  if (stepC === null) return null;
  return grid.unit === 'lb' ? cToKg(stepC, 'lb', rules) : stepC / C_PER_UNIT;
}

function annotateNewExercises(classified, raw, env) {
  const titles = rawTitles(raw);
  for (const x of classified) {
    if (x.kind !== 'swap' && x.kind !== 'added') continue;
    const template = x.kind === 'swap' ? x.to : x.templateId;
    const facts = templateFacts(env, template);
    const title = titles[x.cIndex] ?? null;
    if (x.kind === 'swap') {
      x.toTitle = title;
      if (facts.templateType !== null) x.toType = facts.templateType;
      if (facts.entryId !== null) x.toEntryId = facts.entryId;
    } else {
      x.title = title;
      if (facts.templateType !== null) x.templateType = facts.templateType;
      if (facts.entryId !== null) x.entryId = facts.entryId;
    }
  }
}

// The read-side type (D-015) and database entry of a template: the synced catalog's type first, then the database
// entry's, then any slot or track of that template in the head or an indexed version (one template has one type and
// at most one entry; the plan's entry only when no database is given, which would know better). Unknown stays null:
// the sets of an exercise never decide its type, since an assisted exercise logs a positive weight and reps exactly
// as a loaded one does.
function templateFacts(env, templateId) {
  const ctx = env?.ctx;
  let templateType = null;
  let entryId = null;
  const template = arrayOf(ctx?.catalog?.templates).find((t) => t?.id === templateId);
  if (typeof template?.type === 'string') templateType = readSideType(template.type);
  const byTemplate = ctx?.db?.byTemplate;
  const hasDb = byTemplate instanceof Map;
  if (hasDb && typeof byTemplate.get(templateId) === 'string') entryId = byTemplate.get(templateId);
  if (templateType === null && entryId !== null) {
    const entry = ctx?.db?.entries instanceof Map ? ctx.db.entries.get(entryId) : null;
    if (typeof entry?.hevy?.type === 'string') templateType = readSideType(entry.hevy.type);
  }
  for (const version of [env?.plan, ...versionList(env?.versions)]) {
    if (templateType !== null && (entryId !== null || hasDb)) break;
    for (const holder of [...arrayOf(version?.prescription?.sessions).flatMap((s) => arrayOf(s?.slots)), ...Object.values(version?.prescription?.tracks ?? {})]) {
      if (!isObject(holder) || holder.templateId !== templateId) continue;
      if (templateType === null && typeof holder.templateType === 'string') templateType = readSideType(holder.templateType);
      if (entryId === null && !hasDb && typeof holder.entryId === 'string') entryId = holder.entryId;
    }
  }
  return { templateType, entryId };
}

function versionList(versions) {
  if (versions instanceof Map) return [...versions.keys()].sort((a, b) => Number(b) - Number(a)).map((k) => versions.get(k));
  if (isObject(versions)) return Object.keys(versions).sort((a, b) => Number(b) - Number(a)).map((k) => versions[k]);
  return [];
}

function rawTitles(raw) {
  let routine = raw;
  if (!Object.hasOwn(raw, 'exercises') && Object.hasOwn(raw, 'routine')) {
    if (isObject(raw.routine)) routine = raw.routine;
    else if (Array.isArray(raw.routine) && raw.routine.length === 1 && isObject(raw.routine[0])) routine = raw.routine[0];
  }
  const list = arrayOf(routine.exercises);
  const indexOf = (e) => {
    const v = isObject(e) ? e.index : null;
    const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v.trim()) : NaN;
    return Number.isFinite(n) ? n : null;
  };
  const indexes = list.map(indexOf);
  const ordered = list.length > 0 && indexes.every((i) => i !== null)
    ? list.map((e, p) => ({ e, i: indexes[p], p })).sort((a, b) => a.i - b.i || a.p - b.p).map((x) => x.e)
    : list;
  return ordered.map((e) => (typeof e?.title === 'string' ? e.title.normalize('NFC').trim() : null));
}

function noteLines(plan, session, B, C, classified) {
  const out = [];
  const pushed = plan.runtime?.pushed?.[session.key] ?? {};
  for (const x of classified) {
    if (x.kind !== 'exerciseNote' || x.class !== 'note') continue;
    const slotKey = B.exercises[x.bIndex]?.trackKey ?? null;
    const slot = arrayOf(session.slots).find((s) => s.key === slotKey);
    if (!slot || slot.noteMode === 'user') continue;
    const last = isObject(pushed.generatedLines?.[slotKey]) ? pushed.generatedLines[slotKey] : {};
    const current = C.exercises[x.cIndex]?.note ?? null;
    const merged = mergeNote({ last, current, next: last, refreshable: [], safetyLabels: [] });
    const cur = normText(current);
    const stored = new Set(Object.values(last).filter((l) => typeof l === 'string').map((l) => normText(l)));
    out.push({
      slot: slotKey,
      key: x.key,
      cleared: cur === null && stored.size > 0,
      userOwned: userOwnedLabels(last, current),
      edited: merged.edited,
      deleted: merged.deleted,
      userLines: cur === null ? 0 : cur.split('\n').filter((l) => !stored.has(l)).length,
    });
  }
  return out;
}

function observe(B, C, K, classified) {
  const counts = { ...ZERO_OBSERVATIONS };
  const sources = new Set(classified.filter((x) => x.class === 'auto' && typeof x.source === 'string').map((x) => x.source));
  for (const w of K) if (coincident(w, C)) sources.add(w.id);
  const bx = arrayOf(B.exercises);
  const cx = arrayOf(C.exercises);
  const al = align(bx, cx);
  const bIndex = new Map(al.refKeys.map((k, i) => [k, i]));
  for (const w of K) {
    if (!sources.has(w.id)) continue;
    const variant = variantsOf(w)[0];
    const keys = assignKeys(cx, arrayOf(variant?.exercises));
    cx.forEach((cEx, j) => {
      const i = bIndex.get(al.otherKeys[j]);
      if (i === undefined || (bx[i]?.trackKey ?? null) === null) return;
      const vi = keys.otherKeys.indexOf(keys.refKeys[j]);
      if (vi < 0) return;
      const bEx = bx[i];
      if (!valuesDiffer(bEx.sets, variant.exercises[vi]?.sets)) return;
      const ranged = arrayOf(bEx.sets).some((s) => (s?.repRange ?? null) !== null);
      const updated = valuesDiffer(bEx.sets, cEx.sets);
      counts[`${ranged ? 'ranged' : 'fixed'}${updated ? 'Updated' : 'Kept'}`] += 1;
    });
  }
  return counts;
}

function valuesDiffer(a, b) {
  const x = arrayOf(a);
  const y = arrayOf(b);
  if (x.length !== y.length) return true;
  return x.some((s, j) => VALUE_FIELDS.some((f) => !sameValue(f, s?.[f], y[j]?.[f])));
}

// ---------------------------------------------------------------------------------------------------------------
// Questions [SYN 2.3.10]

function makeQuestion(kind, x) {
  return {
    id: questionId({ kind, routineId: x.routineId ?? null, itemKeys: x.items, current: x.current ?? null }),
    kind,
    header: HEADERS[kind],
    text: x.text,
    options: x.options.map((o) => ({ ...o })),
    recommended: x.options[0].id,
    session: x.session ?? null,
    routineId: x.routineId ?? null,
    sessions: x.sessions ?? (x.session ? [x.session] : []),
    items: x.items,
  };
}

function deletedQuestion(entry) {
  const options = [OPTIONS.recreate, OPTIONS.retireDeleted, NOT_NOW];
  return makeQuestion('deleted', {
    session: entry.session,
    routineId: entry.routineId,
    items: [],
    current: null,
    text: `Session ${entry.session}'s routine is no longer in Hevy; it was probably deleted in the app.`,
    options,
  });
}

// "Keep Hevy's version" is offered only when the routine as Hevy holds it can be the plan's: it keeps a managed
// exercise (C6) and has no set type the plan file cannot hold.
function baselineQuestion(entry, keepable) {
  const differences = entry.items.filter((x) => x.class === 'edit').length;
  return makeQuestion('baseline', {
    session: entry.session,
    routineId: entry.routineId,
    items: [],
    current: entry.current,
    text: `The plan has no record of what it last wrote to session ${entry.session}, so it cannot tell your changes from Hevy's automatic ones. Hevy's routine differs from the plan in ${differences} place(s). Which version should the plan keep?`,
    options: keepable ? [OPTIONS.usePlanVersion, OPTIONS.keepHevyVersion, NOT_NOW] : [OPTIONS.usePlanVersion, NOT_NOW],
  });
}

function folderQuestion(deleted) {
  return makeQuestion('folder', {
    session: null,
    routineId: null,
    sessions: deleted.map((e) => e.session),
    items: deleted.map((e) => e.routineId),
    current: null,
    text: 'The plan\'s folder is no longer in Hevy. Where should a recreated session go?',
    options: [OPTIONS.myRoutines, OPTIONS.newFolder, NOT_NOW],
  });
}

function staleQuestion(entry, items) {
  return makeQuestion('stale', {
    session: entry.session,
    routineId: entry.routineId,
    items: items.map((x) => x.id),
    current: entry.current,
    text: `A workout that started before the plan's last update saved its older layout over session ${entry.session}.`,
    options: [OPTIONS.reapply, OPTIONS.keepLayout],
  });
}

// One question lists every removal of a routine: those "Update Routine" made (always asked: skipping something once
// is weak evidence of wanting it gone) and, when keeping the changes would leave the session without a managed
// exercise (C6, C26), the removals and unmanageable swaps made in the editor, which "Retire session" then answers.
function removalQuestion(entry, items, managedKept) {
  const exercises = items.filter((x) => x.kind === 'removed' || x.kind === 'swap').length;
  const sets = items.length - exercises;
  const byWorkout = items.some((x) => x.class === 'mirror');
  const text = byWorkout
    ? `A workout used Update Routine and removed ${exercises} exercise(s) and ${sets} set(s) from session ${entry.session}, which you skipped that day.`
    : `You removed ${exercises} exercise(s) from session ${entry.session} in the app, which leaves it with no exercise the plan manages.`;
  return makeQuestion('removal', {
    session: entry.session,
    routineId: entry.routineId,
    items: items.map((x) => x.id),
    current: entry.current,
    text: managedKept || byWorkout ? text : `${text} Put them back, or retire the session?`,
    options: [OPTIONS.putBack, managedKept ? OPTIONS.keepOut : OPTIONS.retireRemoved],
  });
}

// "Put plan's back" first, as for a validator rule an adopted edit fails; "Not now" replaces "Keep mine unmanaged"
// when that would leave the session without a managed exercise (C6, C26). An exercise swapped in or added stays
// adopted either way: "Put plan's back" keeps only the sets the plan can hold, "Keep mine unmanaged" makes it the
// user's. When the profile keeps every set short of failure (a medical reason, `medicalReason`: D-052) and a failure or
// drop set is among them, the question takes the safety class of [SYN 2.3.10] (sets taken to failure, C3 and C19),
// since a safety rule is never kept against the plan: "Put plan's back" first, then "Drop it" (the exercises with such
// a set leave the session, `droppedKeys`; every other set listed goes back to the plan's), or "Not now" when that would
// leave the session without a managed exercise, and the text gives the reason (`MEDICAL_WHO`). The text names every
// set the plan cannot keep, by its exercise as Hevy shows it and its number.
function setTypeQuestion(entry, items, managedKept, facts) {
  const found = unheldSets(items, facts);
  const listed = found.map((f) => `${f.title ?? 'an exercise'}${f.origin === null ? '' : ` (${f.origin})`}: ${f.sets.map((s) => `set ${s.index + 1} is ${s.words}`).join(', ')}`).join('; ');
  const base = { session: entry.session, routineId: entry.routineId, items: items.map((x) => x.id), current: entry.current };
  const dropKeys = facts.ruledOut === null ? new Set() : droppedKeys(items, facts.C);
  const unsafe = found.filter((f) => dropKeys.has(f.key));
  if (unsafe.length > 0) {
    const drop = managedKept - unsafe.length > 0;
    const those = unsafe.length === 1 ? 'that exercise' : 'those exercises';
    const why = `${MEDICAL_WHO[facts.ruledOut] ?? MEDICAL_WHO.health} every set short of failure, so a failure or drop set cannot stay.`;
    const ask = drop
      ? `Should the plan's sets go back, or should ${those} leave the session?`
      : `Should the plan's sets go back? The session needs at least one exercise the plan manages, so ${those} cannot leave it.`;
    const others = found.length > unsafe.length ? ' Every other set listed goes back to the plan\'s.' : '';
    const dropIt = {
      ...OPTIONS.dropIt,
      description: unsafe.length === 1
        ? `The exercise with the failure or drop set leaves this session; its history is kept.${others}`
        : `The exercises with a failure or drop set leave this session; their history is kept.${others}`,
    };
    return makeQuestion('set-type', {
      ...base,
      text: `Session ${entry.session} has sets the plan cannot keep. ${listed}. ${why} ${ask}`,
      options: [OPTIONS.putPlanTypes, drop ? dropIt : NOT_NOW],
    });
  }
  const unmanage = managedKept - found.length > 0;
  const one = found.length === 1;
  const ask = unmanage
    ? `Should the plan's set types go back, or should the plan stop managing ${one ? 'that exercise' : 'those exercises'}?`
    : `Should the plan's set types go back? The session needs at least one exercise the plan manages, so it cannot let go of ${one ? 'it' : 'them'}.`;
  return makeQuestion('set-type', {
    ...base,
    text: `Session ${entry.session} has sets the plan cannot keep. ${listed}. ${ask}`,
    options: [OPTIONS.putPlanTypes, unmanage ? OPTIONS.keepUnmanaged : NOT_NOW],
  });
}

// The sets the set-type question is about, per exercise in `C`'s order: its key, its title in Hevy (null when the read
// gives none), its origin (`swapped in`, `added` or null) and each set the plan cannot keep with its index in `C`, its
// type and what is wrong with it. On a kept exercise these are the sets of the question's `setType` and `setAdded`
// items; on an exercise swapped in or added, the sets of it that the plan cannot hold (`holdableSets`).
function unheldSets(items, { B, C, slots, titles }) {
  const cx = arrayOf(C.exercises);
  const byKey = new Map();
  const at = (x, origin, templateType) => {
    if (!byKey.has(x.key)) byKey.set(x.key, { key: x.key, cIndex: x.cIndex, title: titles[x.cIndex] ?? null, origin, templateType, indexes: new Set() });
    return byKey.get(x.key);
  };
  for (const x of items) {
    if (x.kind === 'swap' || x.kind === 'added') {
      const f = at(x, x.kind === 'swap' ? 'swapped in' : 'added', plannedNewType(x, C));
      const sets = arrayOf(cx[x.cIndex]?.sets);
      const kept = new Set(holdableSets(sets, f.templateType));
      sets.forEach((s, j) => { if (!kept.has(s)) f.indexes.add(j); });
    } else if (Number.isInteger(x.set)) {
      const slotKey = arrayOf(B.exercises)[x.bIndex]?.trackKey ?? null;
      at(x, null, slots[slotKey]?.templateType ?? null).indexes.add(x.set);
    }
  }
  return [...byKey.values()].sort((a, b) => a.cIndex - b.cIndex).map((f) => ({
    key: f.key,
    title: f.title,
    origin: f.origin,
    sets: [...f.indexes].sort((a, b) => a - b).map((j) => {
      const type = arrayOf(cx[f.cIndex]?.sets)[j]?.type ?? null;
      return { index: j, type, words: unheldSetWords(type, f.templateType) };
    }),
  }));
}

function unheldSetWords(type, templateType) {
  if (type === 'failure') return 'a failure set';
  if (type === 'dropset') return 'a drop set';
  if (type === 'warmup' && !holdsWarmups(templateType)) {
    return ASSISTANCE_TYPES.has(templateType ?? '') ? 'a warm-up, which an assisted exercise cannot have' : 'a warm-up, which a timed exercise cannot have';
  }
  if (type === 'warmup') return 'a warm-up after a working set';
  if (type === 'normal') return 'a working set before a warm-up';
  return 'a set type the plan cannot hold';
}

// The keys of the exercises the set-type question's "Drop it" takes out of the session: those with a failure or drop
// set among the question's sets (`unheldSets`: the set of a `setType` or `setAdded` item, any set of an exercise
// swapped in or added, since the plan holds neither type).
function droppedKeys(items, C) {
  const cx = arrayOf(C?.exercises);
  const out = new Set();
  for (const x of items) {
    const sets = arrayOf(cx[x.cIndex]?.sets);
    let types = [];
    if (x.kind === 'swap' || x.kind === 'added') types = sets.map((s) => s?.type ?? null);
    else if (Number.isInteger(x.set)) types = [sets[x.set]?.type ?? null];
    if (types.some((t) => FAILURE_SET_TYPES.has(t))) out.add(x.key);
  }
  return out;
}

// The medical reason that keeps the lifter moderate (D-052; DESIGN.md 8.12 `medicalPrescription`), as the validator
// reads it (`medical` and `reserveHeld`: C3, C18, C19), derived from the profile's answers (`deriveProfileFlags`),
// never from its stored fields: every set short of failure, and no heavy low-rep sets. 'health' when the health answers
// raise a flag (pregnancy and recent surgery are screen answers that raise it), 'minor' for a lifter under 18 without
// one, 'older' for an older beginner without either, null without a medical reason. It names the reason the question
// gives (`MEDICAL_WHO`).
function medicalReason(profile) {
  const flags = deriveProfileFlags(isObject(profile) ? profile : {});
  const reasons = flags.conservative.reasons;
  if (!isMedical(reasons)) return null;
  if (flags.health.flag === true || reasons.includes('health_flag')) return 'health';
  if (reasons.includes('minor')) return 'minor';
  if (reasons.includes('older_beginner')) return 'older';
  return 'health';
}

function valueQuestion(entry, items, B, slots) {
  const bIndex = items[0].bIndex;
  const slotKey = B.exercises[bIndex]?.trackKey ?? null;
  const templateType = slots[slotKey]?.templateType ?? null;
  const keepFirst = items.every((x) => {
    const reasons = arrayOf(x.reasons);
    if (reasons.includes('possible-typo') || reasons.includes('value-cleared')) return false;
    return arrayOf(x.residual).every((f) => {
      const d = changeDirection(templateType, f, x.from?.[f] ?? null, x.to?.[f] ?? null);
      return d === 'easier' || d === 'same';
    });
  });
  return makeQuestion('value', {
    session: entry.session,
    routineId: entry.routineId,
    items: items.map((x) => x.id),
    current: entry.current,
    text: `Session ${entry.session} has numbers in Hevy for one exercise that no workout explains: ${items.length} set(s) changed.`,
    options: keepFirst ? [OPTIONS.keepNumbers, OPTIONS.planNumbers] : [OPTIONS.planNumbers, OPTIONS.keepNumbers],
  });
}

function rangeQuestion(list) {
  const sessions = [...new Set(list.map((x) => x.entry.session))];
  const currents = sessions.map((s) => list.find((x) => x.entry.session === s).entry.current);
  return makeQuestion('range-cleared', {
    session: null,
    routineId: null,
    sessions,
    items: list.map((x) => `${x.entry.session}:${x.item.id}`),
    current: currents,
    text: 'Hevy replaced the rep ranges of some sets with fixed reps when it copied your last workout. Restore the ranges? Your answer applies to every later run too.',
    options: [OPTIONS.restoreRanges, OPTIONS.fixedReps],
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Report pieces

function workoutLines(plan, trans, matches, book) {
  const out = [];
  for (const t of trans) {
    if (t.kind === 'SAME' || t.kind === 'PRE_PLAN') continue;
    const line = { id: t.id, transition: t.kind, session: null, exposures: [], substituted: [], skipped: [], unplanned: [] };
    const match = matches.get(t.id) ?? book.fresh.get(t.id) ?? null;
    if (match !== null) {
      line.session = match.result.session;
      line.exposures = match.result.exposures.map((e) => e.slotKey);
      line.substituted = structuredClone(match.result.substituted);
      line.skipped = [...match.result.skipped];
      line.unplanned = [...match.result.unplanned];
    } else {
      line.session = sessionOfRoutineId(plan, plan.runtime?.ledger?.[t.id]?.routineId ?? null);
    }
    if (t.anomaly !== undefined) line.anomaly = t.anomaly;
    out.push(line);
  }
  return out;
}

function infoLines(plan, trans, routines, nothingNew, ctx, pendingWrites) {
  const info = [];
  if (pendingWrites.length > 0) info.push({ code: 'PENDING_WRITES', params: { sessions: [...pendingWrites] } });
  for (const r of routines) {
    const auto = r.items.filter((x) => x.class === 'auto');
    if (auto.length > 0) info.push({ code: 'AUTO_RESTORED', params: { session: r.session, count: auto.length, source: auto.find((x) => x.source)?.source ?? null } });
    const display = r.items.filter((x) => x.class === 'display');
    if (display.length > 0) info.push({ code: 'DISPLAY_REPS', params: { session: r.session, count: display.length } });
    if (r.state === 'unexplained-update') info.push({ code: 'UNEXPLAINED_UPDATE', params: { session: r.session } });
  }
  for (const t of trans) if (t.anomaly !== undefined) info.push({ code: 'WORKOUT_UNDELETED', params: { workoutId: t.id } });
  const unseen = trans.filter((t) => t.kind === 'DELETED_UNSEEN').length;
  if (unseen > 0) info.push({ code: 'UNSEEN_DELETION', params: { count: unseen } });
  if (ctx?.folderDeleted === true) info.push({ code: 'FOLDER_DELETED', params: {} });
  if (nothingNew) info.push({ code: 'NOTHING_NEW', params: { lastWorkoutAt: latestProcessed(plan) } });
  return info;
}

// The active sessions the last commit left unwritten [SYN 2.7]; absent means none.
function pendingWritesOf(plan) {
  const active = new Set(activeSessions(plan).map((s) => s.key));
  return [...new Set(arrayOf(plan?.runtime?.sync?.pendingWrites))].filter((key) => typeof key === 'string' && active.has(key));
}

function latestProcessed(plan) {
  let best = plan?.runtime?.sync?.lastWorkoutAt ?? null;
  for (const L of Object.values(plan?.runtime?.ledger ?? {})) {
    if (isObject(L) && L.status !== 'deleted' && laterThan(L.startTime, best)) best = L.startTime;
  }
  return best;
}

function paramsOf(rules) {
  const conservative = rules.get('rx.doubleCompound')?.rirBeginner;
  return {
    lbPerKg: rules.get('startingLoad.lbPerKg'),
    warmupRamp: structuredClone(rules.get('warmup.ramp')?.default ?? []),
    effort: Array.isArray(conservative) ? { rirMin: conservative[0], rirMax: conservative[1] } : null,
    addedRange: structuredClone(rules.get('rx.doubleIsolation')?.reps ?? null),
    maxReps: rules.get('loadReps.maxReps'),
    smallIsolationMaxReps: rules.get('loadReps.smallIsolationMaxReps'),
  };
}

function checkParams(params) {
  const ok = typeof params?.lbPerKg === 'number' && params.lbPerKg > 0
    && Array.isArray(params.warmupRamp)
    && isObject(params.effort) && Number.isInteger(params.effort.rirMin) && Number.isInteger(params.effort.rirMax)
    && Array.isArray(params.addedRange) && params.addedRange.length === 2
    && Number.isInteger(params.maxReps) && Number.isInteger(params.smallIsolationMaxReps);
  if (!ok) throw new TypeError('rebase needs the report reconcile built (its params are missing or incomplete).');
  return params;
}

function runtimeOf(plan, trans, matches, book, versions, earlier, { cache, rules }) {
  const exposures = {};
  for (const k of [...book.view.keys()].sort()) exposures[k] = book.view.get(k) === null ? null : structuredClone(book.view.get(k));
  const basis = {};
  const decisions = isObject(plan?.runtime?.decisions) ? plan.runtime.decisions : {};
  for (const id of [...book.basisAdd.keys()].sort()) {
    const keys = [...new Set([...arrayOf(decisions[id]?.basis), ...book.basisAdd.get(id)])];
    if (keys.length !== arrayOf(decisions[id]?.basis).length) basis[id] = keys;
  }
  const pending = [];
  const skipped = [];
  let lastWorkoutAt = null;
  for (const t of trans) {
    const match = matches.get(t.id) ?? book.fresh.get(t.id) ?? null;
    if (match === null) continue;
    if (laterThan(t.workout.startTime, lastWorkoutAt)) lastWorkoutAt = t.workout.startTime;
    const { result, version } = match;
    pending.push(...pendingOf(plan, t.workout, version, result));
    if (t.kind === 'NEW' && result.session !== null && result.skipped.length > 0) {
      skipped.push({ workoutId: t.id, startTime: t.workout.startTime, slots: [...result.skipped] });
    }
  }
  const seen = new Set(pending.map((p) => `${p.workoutId}|${p.templateId}`));
  for (const p of arrayOf(earlier)) {
    const key = `${p.workoutId}|${p.templateId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    pending.push(p);
  }
  const ledger = { ...(isObject(plan?.runtime?.ledger) ? plan.runtime.ledger : {}), ...book.ledger };
  const workouts = recentPlanWorkouts(plan, cache, ledger, new Set(pending.map((p) => p.workoutId)), rules.get('signals.timeCap')?.lastSessions);
  return {
    ledger: structuredClone(book.ledger),
    exposures,
    basis,
    touched: [...book.touched].filter((id) => isObject(decisions[id])).sort(),
    pending,
    evidenceOnly: evidenceOnly(plan, book, matches, versions),
    skipped,
    workouts,
    lastWorkoutAt,
  };
}

// The recent plan workouts of [PRO 2.13]'s time-cap signal (DESIGN.md 4.13 `Rebased.workouts`), from the cache,
// since only reconciliation reads it and the ledger keeps no end time: every live workout since the plan's first
// apply that came from one of the plan's routines (a binding's current or earlier id, or a retired routine), that the
// ledger records as matched, or whose sets wait for this run's second matching pass, newest first. The list runs to
// the `lastSessions`-th workout of a plan routine, which the signal always counts, so it holds every workout among
// the last `lastSessions` plan sessions whichever of the others the signal counts as one by their overlap.
function recentPlanWorkouts(plan, cache, ledger, pendingIds, lastSessions) {
  const routines = new Set(Object.keys(isObject(plan?.hevy?.retired) ? plan.hevy.retired : {}));
  for (const b of Object.values(plan?.hevy?.bindings ?? {})) {
    if (typeof b?.routineId === 'string') routines.add(b.routineId);
    for (const id of arrayOf(b?.routineIdHistory)) routines.add(id);
  }
  const fromMs = parseInstant(plan?.runtime?.activeFrom);
  const found = [];
  for (const [id, entry] of Object.entries(isObject(cache?.workouts) ? cache.workouts : {})) {
    if (!isObject(entry) || (entry.deleted !== null && entry.deleted !== undefined) || !isObject(entry.body)) continue;
    const body = entry.body;
    const ms = parseInstant(body.startTime);
    if (!Number.isFinite(ms) || !(ms >= fromMs)) continue;
    const routineId = typeof body.routineId === 'string' ? body.routineId : null;
    const byRoutine = routineId !== null && routines.has(routineId);
    const matched = Object.hasOwn(ledger, id) && ledger[id]?.status === 'matched';
    if (!byRoutine && !matched && !pendingIds.has(id)) continue;
    found.push({ ms, byRoutine, workout: { id, startTime: body.startTime, endTime: body.endTime ?? null, routineId } });
  }
  found.sort((a, b) => b.ms - a.ms || (a.workout.id < b.workout.id ? -1 : a.workout.id > b.workout.id ? 1 : 0));
  const limit = Number.isInteger(lastSessions) && lastSessions > 0 ? lastSessions : Infinity;
  const out = [];
  let counted = 0;
  for (const x of found) {
    if (counted >= limit) break;
    out.push(x.workout);
    if (x.byRoutine) counted += 1;
  }
  return out;
}

// The performed exercises a workout's match left to the second pass [SYN 2.3.3 step 6], each with the session the
// workout was done as (`session`: matched by routine, else null): those no exposure of the workout covers (unplanned,
// or substituted for a planned one), with their working sets; and, for a workout done as a session, every exercise the
// match gave by exercise to a slot (`exposure`, that exposure's key): one the user swapped in or added there, which
// the session itself did not plan at that place, so its sets are the session's own new slot's when this run keeps the
// swap or addition (Stage 6 finding P4F-03: the incline press swapped into C fed A's incline press, and C's kept swap
// started with no exposure).
function pendingOf(plan, w, version, result) {
  const templateOf = (e) => templateOfSlot(version, e.slotKey) ?? templateOfSlot(plan, e.slotKey);
  const covered = new Set(result.exposures.map(templateOf));
  const leftover = [...new Set([...result.unplanned, ...result.substituted.map((s) => s.by)])].filter((tpl) => typeof tpl === 'string' && !covered.has(tpl));
  const session = typeof result.session === 'string' ? result.session : null;
  const base = { workoutId: w.id, startTime: w.startTime, version: version?.header?.version ?? null, session };
  const out = [];
  for (const template of leftover) {
    const performed = arrayOf(w.exercises).filter((e) => e?.templateId === template);
    if (performed.length === 0) continue;
    const first = workingSets(performed[0], null);
    if (first.sets.length === 0 && first.dropped === 0) continue;
    out.push({
      ...base,
      templateId: template,
      sets: first.sets,
      extras: performed.slice(1).flatMap((e) => workingSets(e, null).sets),
      droppedSets: first.dropped,
    });
  }
  if (session === null) return out;
  for (const e of result.exposures) {
    // Only the version's own match (step 4): an exposure an amended workout's re-match gave a slot created after the
    // version (`withLaterExposures`) is already the second pass's.
    const template = templateOfSlot(version, e.slotKey);
    if (e.matchedBy !== 'exercise' || typeof template !== 'string') continue;
    out.push({
      ...base,
      templateId: template,
      exposure: exposureKey(e),
      sets: structuredClone(arrayOf(e.sets)),
      extras: structuredClone(arrayOf(e.extras)),
      droppedSets: e.droppedSets ?? 0,
    });
  }
  return out;
}

// Whether the plan's exposure `key` is stored and open (no decision consumed it).
function openExposure(plan, key) {
  const e = plan?.runtime?.exposures?.[key];
  return isObject(e) && (e.decisionId ?? null) === null;
}

// Exposures matched under an older version whose track's prescription differs from the head's count as evidence
// only. A slot the older version did not have (one a second matching pass created later) was never prescribed there,
// so its exposures are not.
function evidenceOnly(plan, book, matches, versions) {
  const keys = new Set();
  const differs = (version, trackId) => version !== plan
    && isObject(version?.prescription?.tracks?.[trackId])
    && canonicalJson(version.prescription.tracks[trackId].rx ?? null) !== canonicalJson(plan.prescription?.tracks?.[trackId]?.rx ?? null);
  for (const source of [matches, book.fresh]) {
    for (const { version, result } of source.values()) {
      for (const e of result.exposures) if (differs(version, e.trackId)) keys.add(exposureKey(e));
    }
  }
  const stored = isObject(plan.runtime?.exposures) ? plan.runtime.exposures : {};
  for (const [k, e] of Object.entries(stored)) {
    if (!isObject(e) || e.decisionId !== null || book.view.has(k)) continue;
    const n = plan.runtime?.ledger?.[e.workoutId]?.matchedVersion;
    const version = Number.isInteger(n) ? peekVersion(plan, versions, n) : null;
    if (version !== null && differs(version, e.trackId)) keys.add(k);
  }
  return [...keys].sort();
}

function peekVersion(plan, versions, n) {
  if (plan?.header?.version === n) return plan;
  if (versions instanceof Map) return versions.get(n) ?? versions.get(String(n)) ?? null;
  return isObject(versions) && isObject(versions[String(n)]) ? versions[String(n)] : null;
}

function templateOfSlot(version, slotKey) {
  return slotOf(version, slotKey)?.templateId ?? null;
}

function mergedExposures(stored, view) {
  const out = { ...(isObject(stored) ? stored : {}) };
  for (const [k, e] of view) {
    if (e === null) delete out[k];
    else out[k] = e;
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Phase 3: rebase [SYN 2.4]

/**
 * The plan rebased on the user's answers [SYN 2.4]. Every routine whose questions are all answered (a routine without
 * questions included) is resolved: its layout comes from Hevy (`C`), or from the baseline when `stale` is answered
 * "Re-apply plan"; "Put them back" re-inserts each removed exercise after its nearest preceding baseline neighbour and
 * re-appends removed sets; exercises keyed to the baseline keep their slots and tracks; an exercise swapped in or
 * added in the app becomes a new slot (the next free index of its session) and a new calibrating track, listed in
 * `adopted` with `needsTargets: true` (and `replaces` for a swap) so the progression gives it targets from history,
 * or, when the plan cannot manage it (an unplannable type, or a swap of the user's own exercise), an unmanaged slot
 * with a retired stand-in track (`unmanaged: true`), copied from Hevy into every write; an adopted removal retires
 * its track. Adopted values (V5, or "Keep Hevy's numbers") become the track's targets and pin it (DESIGN.md 16.4 #27:
 * the easiest adopted value of the working sets); an adopted set count, range or value applies only to the slots it
 * was made on, so the slots of a track that other sessions' slots share and that the user edited differently move to a
 * track of their own (`finishTrackEdits`, `splitOff`: the track's state copied, no pending proposal, its overlays
 * extended, its open exposures moved, the adopted item naming the new track and `splitFrom`); an edit made while an
 * overlay of the head covers the track is read against the routine as we wrote it under the overlay and applied to
 * the track as a difference (a set count, and a load kept no heavier than the user set it under the overlay; Stage 6
 * finding p2-intermediate week 7), never the overlay's rendering taken as the base; the `set-type` question's "Put plan's back" adopts none of the sets
 * the plan cannot hold (a retyped set gets its baseline type back, an added one is left out, an exercise swapped in or
 * added keeps only the sets the plan can hold) and "Keep mine unmanaged" makes the exercise the user's, while the
 * safety form's "Drop it" takes each exercise with a failure or drop set out of the session (an adopted `remove` with
 * reason `SET_TYPES_DROPPED`, its track retired, for a slot of the head; an exercise swapped in or added is not
 * adopted) and gives the question's other sets back as "Put plan's back" does; adopted set
 * structure, ranges, rest (`restSource: "user"`), supersets (`supersetSource: "user"` on a pair the user formed or
 * whose partners changed, `plan` outside pairs) and the title are taken over, and an ungrouped pair's members whose
 * rest the edit left get the split rule's plan rest (`report.routines[].splitRests`); every other value stays the
 * plan's. Deleted routines are recreated, retired or skipped by their answer. A routine with an unanswered question,
 * or one answered "Not now", is left out (`skipped`, listing those questions): nothing of it changes and its tracks'
 * open exposures are not decided this run. The run's ledger bookkeeping and the repairs are applied for every
 * routine, and the second matching pass gives new managed slots this run's unplanned or substituted sets (and those
 * of the routine's earlier workouts that no exposure took).
 *
 * Every `adopted` item names the paths it changes [PRO 2.17; DESIGN.md 4.14]: the session's keyed paths
 * (`/sessions/<key>/slots/<slotKey>` for an added, removed, swapped or changed slot, `/sessions/<key>/slots` for a
 * reorder or regrouping, `/sessions/<key>/title`, `/status` and `/agreedCount`, the tracks it changes) and their
 * index form (`/sessions/<i>/...`), never `/sessions` alone; and `items`, the ids of the diff items it adopts (2.3.5),
 * which `validatorQuestions` groups a value's findings by.
 *
 * A repair changes a track only where the re-decision differs from the decision it repairs and nothing has changed
 * that field since (a three-way merge of the decision's recorded state, the re-decided state and the head's track), so
 * an edit adopted after the decision, a re-fit or a rollback is never reverted; the `stateAfter` handed on with a
 * correction is the rebased track.
 * @param {object} plan the head plan the report was built from
 * @param {object} report `reconcile(...)`
 * @param {object} answers the `answers/1` file (DESIGN.md 5.4); reconciliation answers are read from `reconcile`
 * @param {{repairs?: Repair[]}} [options] `repairs`: the result of `repairs(...)` for this run, when `reconcile` ran
 *   without `ctx.decide` (it then replaces the report's empty list)
 * @returns {{planId: string | null, runId: string | null, plan: object, exposures: Exposure[], pinned: string[],
 *   adopted: object[], adoptedSlots: string[], repairs: Repair[], skipped: object[], evidenceOnly: string[],
 *   workouts: object[], questions: object[], routines: object[], policy: object}} the input of the progression's
 *   `recalculate` (`rebased`), plus `routines` (per session: `resolved`, `skipped`, `recreate` or `retired`, with the
 *   state to acknowledge as the baseline of a routine the run does not write) for the write planning
 * @throws {TypeError} when the report is not one `reconcile` built (its `params` are missing), when a decision the
 *   report lists in `runtime.touched` has no repair (neither the report nor `options.repairs` holds 2.3.9's result),
 *   or when an adopted ungroup leaves a member a plan rest that `reconcile` could not compute (its `splitRests` entry
 *   is null: C16's class needed the taxonomy, database or links, and no rest lies in both classes' ranges)
 */
export function rebase(plan, report, answers, options = {}) {
  const out = structuredClone(plan);
  out.runtime = isObject(out.runtime) ? out.runtime : {};
  const rt = out.runtime;
  for (const field of ['ledger', 'exposures', 'decisions']) if (!isObject(rt[field])) rt[field] = {};
  if (!isObject(rt.sync)) rt.sync = { policy: { rangeClearedByAuto: null }, observations: { ...ZERO_OBSERVATIONS }, lastRunAt: null, lastWorkoutAt: null };
  if (!isObject(rt.sync.policy)) rt.sync.policy = { rangeClearedByAuto: null };
  const params = checkParams(report?.params);
  const repairInput = repairsFor(plan, report, options);
  const chosen = answerMap(report, answers);
  const questions = arrayOf(report?.questions);
  const ctx = {
    plan,
    out,
    params,
    chosen,
    questions,
    nextVersion: (plan?.header?.version ?? 0) + 1,
    adopted: [],
    pinned: new Set(),
    adoptedSlots: [],
    newSlots: [],
    trackEdits: new Map(),
  };

  applyRuntime(out, report?.runtime);
  applyRepairs(out, repairInput, report?.runId ?? null);

  const statuses = [];
  const frozen = new Set();
  for (const rr of arrayOf(report?.routines)) {
    const status = resolveRoutine(rr, ctx);
    statuses.push(status);
    if (status.status === 'skipped') {
      const session = out.prescription.sessions.find((s) => s.key === rr.session);
      for (const slot of arrayOf(session?.slots)) frozen.add(slot.trackId);
    }
  }
  finishTrackEdits(ctx);

  const rangeQ = questions.find((q) => q.kind === 'range-cleared');
  const rangeAnswer = rangeQ ? chosen.get(rangeQ.id) : undefined;
  if (rangeAnswer === 'restore' || rangeAnswer === 'adopt') rt.sync.policy = { ...rt.sync.policy, rangeClearedByAuto: rangeAnswer };
  for (const status of statuses) {
    if (status.status !== 'resolved') continue;
    const rr = arrayOf(report.routines).find((r) => r.session === status.session);
    const observations = { ...ZERO_OBSERVATIONS, ...(isObject(rt.sync.observations) ? rt.sync.observations : {}) };
    for (const k of Object.keys(ZERO_OBSERVATIONS)) observations[k] += rr?.observations?.[k] ?? 0;
    rt.sync.observations = observations;
  }
  if (laterThan(report?.runtime?.lastWorkoutAt ?? null, rt.sync.lastWorkoutAt ?? null)) rt.sync.lastWorkoutAt = report.runtime.lastWorkoutAt;

  secondPass(out, ctx.newSlots, arrayOf(report?.runtime?.pending));

  const repairList = repairInput.map((r) => {
    const copy = structuredClone(r);
    if (copy.result === 'corrected' && isObject(out.prescription.tracks[copy.trackId])) {
      copy.stateAfter = structuredClone(out.prescription.tracks[copy.trackId]);
    }
    return copy;
  });
  const exposures = Object.values(rt.exposures)
    .filter((e) => isObject(e) && e.decisionId === null && isObject(out.prescription.tracks[e.trackId]) && !frozen.has(e.trackId))
    .map((e) => structuredClone(e))
    .sort(compareExposures);
  const open = new Set(exposures.map(exposureKey));
  return {
    planId: plan?.planId ?? null,
    runId: report?.runId ?? null,
    plan: out,
    exposures,
    pinned: [...ctx.pinned].sort(),
    adopted: ctx.adopted,
    adoptedSlots: [...ctx.adoptedSlots],
    repairs: repairList,
    skipped: structuredClone(arrayOf(report?.runtime?.skipped)),
    evidenceOnly: arrayOf(report?.runtime?.evidenceOnly).filter((k) => open.has(k)),
    workouts: structuredClone(arrayOf(report?.runtime?.workouts)),
    questions: [],
    routines: statuses,
    policy: structuredClone(rt.sync.policy),
  };
}

function answerMap(report, answers) {
  const chosen = new Map();
  if (!isObject(answers)) return chosen;
  if (typeof answers.runId === 'string' && typeof report?.runId === 'string' && answers.runId !== report.runId) return chosen;
  const given = { ...(isObject(answers.answers) ? answers.answers : {}), ...(isObject(answers.reconcile) ? answers.reconcile : {}) };
  for (const q of arrayOf(report?.questions)) {
    const a = given[q.id];
    if (typeof a === 'string' && arrayOf(q.options).some((o) => o.id === a)) chosen.set(q.id, a);
  }
  return chosen;
}

function applyRuntime(out, runtime) {
  if (!isObject(runtime)) return;
  const rt = out.runtime;
  for (const [id, L] of Object.entries(runtime.ledger ?? {})) rt.ledger[id] = structuredClone(L);
  for (const [k, e] of Object.entries(runtime.exposures ?? {})) {
    if (e === null) delete rt.exposures[k];
    else rt.exposures[k] = structuredClone(e);
  }
  for (const [id, keys] of Object.entries(runtime.basis ?? {})) {
    if (isObject(rt.decisions[id])) rt.decisions[id].basis = [...new Set([...arrayOf(rt.decisions[id].basis), ...arrayOf(keys)])];
  }
}

// The repairs to apply: the caller's `repairs(...)` result, else the report's. Every decision a workout change touched
// must have its repair entry, or a correction to an easier load would be skipped without a trace.
function repairsFor(plan, report, options) {
  const given = Array.isArray(options?.repairs) ? options.repairs : arrayOf(report?.repairs);
  const decisions = isObject(plan?.runtime?.decisions) ? plan.runtime.decisions : {};
  const covered = new Set(given.filter(isObject).map((r) => r.decisionId));
  const missing = arrayOf(report?.runtime?.touched).filter((id) => isObject(decisions[id]) && !covered.has(id));
  if (missing.length > 0) {
    throw new TypeError(`rebase needs the repairs of decisions ${missing.join(', ')}: run reconcile with ctx.decide and ctx.engineVersion, or pass the result of repairs() as options.repairs.`);
  }
  return given.filter(isObject);
}

function applyRepairs(out, list, runId) {
  for (const r of list) {
    const D = out.runtime.decisions?.[r?.decisionId];
    if (!isObject(D) || !['corrected', 'repaired', 'kept'].includes(r.result)) continue;
    D.repairs = [...arrayOf(D.repairs), {
      runId: runId ?? D.runId,
      result: r.result,
      from: structuredClone(r.from ?? null),
      to: structuredClone(r.to ?? null),
      reason: `${r.result}: ${arrayOf(r.workouts).join(', ') || 'workout changed'}`,
    }];
    if (r.result === 'kept') continue;
    if (Array.isArray(r.basis)) D.basis = [...r.basis];
    if (r.result === 'corrected' && isObject(r.outcome)) D.outcome = structuredClone(r.outcome);
    if (!isObject(r.stateAfter)) continue;
    const decided = structuredClone(D.stateAfter ?? null);
    D.stateAfter = structuredClone(r.stateAfter);
    const current = out.prescription.tracks?.[D.trackId];
    if (!isObject(current)) continue;
    out.prescription.tracks[D.trackId] = mergeRepair(decided, r.stateAfter, current);
  }
}

// A repair as a change to the head's track: a field (recursively, through objects; arrays and values whole) takes the
// re-decided value only where the head still holds what the repaired decision gave it, and keeps the head's value
// where something changed it since (an edit adopted after the decision, a re-fit, a rollback).
function mergeRepair(decided, redecided, current) {
  if (isObject(decided) && isObject(redecided) && isObject(current)) {
    const out = structuredClone(current);
    for (const k of Object.keys(redecided)) {
      if (!Object.hasOwn(current, k)) {
        if (!Object.hasOwn(decided, k)) out[k] = structuredClone(redecided[k]);
        continue;
      }
      out[k] = mergeRepair(decided[k], redecided[k], current[k]);
    }
    return out;
  }
  return canonicalJson(current ?? null) === canonicalJson(decided ?? null) ? structuredClone(redecided ?? null) : structuredClone(current ?? null);
}

function resolveRoutine(rr, ctx) {
  const { chosen, questions, out } = ctx;
  const base = { session: rr.session, routineId: rr.routineId };
  const mine = questions.filter((q) => arrayOf(q.sessions).includes(rr.session));
  const questionOf = (kind) => mine.find((x) => x.kind === kind);
  const answerOf = (kind) => {
    const q = questionOf(kind);
    return q === undefined ? undefined : chosen.get(q.id) ?? null;
  };
  // The questions a skipped routine waits on [DESIGN.md 4.13 Rebased]: those left unanswered or answered "Not now".
  const waiting = (list) => list.filter((q) => !chosen.has(q.id) || chosen.get(q.id) === NOT_NOW.id).map((q) => q.id);
  const skip = (ids) => ({ ...base, status: 'skipped', questions: ids });

  if (rr.state === 'deleted') {
    const answer = answerOf('deleted');
    if (answer === 'retire') {
      retireSession(ctx, rr.session, { routineDeleted: true, items: [] });
      return { ...base, status: 'retired' };
    }
    if (answer === 'recreate') {
      const folder = answerOf('folder');
      if (folder === null || folder === NOT_NOW.id) return skip(waiting(mine.filter((q) => q.kind === 'folder')));
      return { ...base, status: 'recreate', folder: folder === undefined ? 'plan' : folder };
    }
    return skip(waiting(mine.filter((q) => q.kind === 'deleted')));
  }
  if (rr.state === 'no-baseline') {
    const answer = answerOf('baseline');
    if (answer === 'use-plan') return { ...base, status: 'resolved', layout: 'plan', acknowledge: null, folderId: null, unexplained: false };
    const session = out.prescription.sessions.find((s) => s.key === rr.session);
    if (answer === 'keep-hevy' && isObject(session) && isObject(rr.reference) && isObject(rr.current)) {
      return { ...applyRoutine(ctx, session, rr.reference, rr, { answerOf, questionOf }), layout: 'current' };
    }
    return skip(waiting(mine));
  }
  const relevant = mine.filter((q) => q.kind !== 'folder');
  const open = waiting(relevant);
  if (open.length > 0) return skip(open);
  if (answerOf('removal') === 'retire') {
    retireSession(ctx, rr.session, { routineDeleted: false, items: arrayOf(questionOf('removal')?.items) });
    return { ...base, status: 'retired' };
  }
  const session = out.prescription.sessions.find((s) => s.key === rr.session);
  const B = ctx.plan.runtime?.pushed?.[rr.session]?.baseline;
  if (!isObject(session) || !isObject(B) || !isObject(rr.current)) return { ...base, status: 'resolved', layout: 'current', acknowledge: null, folderId: null, unexplained: rr.unexplained === true };
  return applyRoutine(ctx, session, B, rr, { answerOf, questionOf });
}

function retireSession(ctx, key, { routineDeleted, items }) {
  const session = ctx.out.prescription.sessions.find((s) => s.key === key);
  if (!isObject(session)) return;
  session.status = 'retired';
  if (routineDeleted && isObject(ctx.out.hevy?.bindings?.[key])) ctx.out.hevy.bindings[key].status = 'retired';
  const trackIds = [...new Set(arrayOf(session.slots).map((s) => s.trackId))];
  for (const trackId of trackIds) retireIfUnused(ctx, trackId, null);
  ctx.adopted.push({
    kind: 'retire-session',
    scope: { session: key },
    paths: [...sessionPaths(ctx, key, '/status'), ...trackIds.map((id) => `/tracks/${id}`)],
    from: { status: 'active' },
    to: { status: 'retired' },
    reason: { code: routineDeleted ? 'ROUTINE_DELETED' : 'SESSION_EMPTIED', params: { session: key } },
    items: [...items],
  });
}

// The changelog paths of an adopted edit [PRO 2.17; DESIGN.md 4.14]: the session's keyed paths
// (`/sessions/<key>/...`, which the store's diff uses) and their index form (`/sessions/<i>/...`, which a diff over the
// session list uses), never `/sessions` alone, which would cover every session change of the run. Sessions keep their
// order in the rebase.
function sessionPaths(ctx, sessionKey, tail) {
  const i = ctx.out.prescription.sessions.findIndex((s) => s.key === sessionKey);
  return [`/sessions/${sessionKey}${tail}`, ...(i < 0 ? [] : [`/sessions/${i}${tail}`])];
}

// A slot's paths: keyed, and indexed by its place in the rebased session (in the head's for a slot that left it). An
// edit that changes which slots a session holds, or their order, also names the session's slot list in index form,
// since every slot after the change moves to another index.
function slotPaths(ctx, session, slotKey, { list = false } = {}) {
  const i = ctx.out.prescription.sessions.indexOf(session);
  let j = arrayOf(session.slots).findIndex((s) => s?.key === slotKey);
  if (j < 0) j = arrayOf(ctx.plan.prescription.sessions.find((s) => s.key === session.key)?.slots).findIndex((s) => s?.key === slotKey);
  const out = [`/sessions/${session.key}/slots/${slotKey}`];
  if (i >= 0 && list) out.push(`/sessions/${i}/slots`);
  else if (i >= 0 && j >= 0) out.push(`/sessions/${i}/slots/${j}`);
  return out;
}

function applyRoutine(ctx, session, B, rr, { answerOf, questionOf }) {
  const { out, params } = ctx;
  const C = rr.current;
  const items = arrayOf(rr.items);
  const bx = arrayOf(B.exercises);
  const cx = arrayOf(C.exercises);
  const al = align(bx, cx);
  const reapply = answerOf('stale') === 'reapply';
  const removal = answerOf('removal');
  const askedRemoval = new Set(arrayOf(questionOf('removal')?.items));
  // The set-type question's items: on a kept exercise, the set changes it holds back, which "Put plan's back" does not
  // adopt (nor a value or range typed on a set it gives back its type); on an exercise swapped in or added, which
  // stays adopted, its answer decides whether the new slot keeps only the sets the plan can hold or is the user's.
  // Its safety form's "Drop it" takes the exercises with a failure or drop set out of the session (`droppedKeys`: a
  // kept one's slot is retired, one swapped in or added is not adopted, and the slot it replaced is retired); its
  // other sets are held back as on "Put plan's back".
  const typeQ = questionOf('set-type');
  const heldBack = new Set(arrayOf(typeQ?.items));
  const keepUnmanaged = answerOf('set-type') === OPTIONS.keepUnmanaged.id;
  const dropped = answerOf('set-type') === OPTIONS.dropIt.id ? droppedKeys(items.filter((x) => heldBack.has(x.id)), C) : new Set();
  const questioned = (x) => heldBack.has(x.id) && SET_STRUCTURE_KINDS.has(x.kind);
  const retypedBack = retypedSets(items.filter(questioned));
  const heldSet = (x) => questioned(x) || retypedBack.has(setKey(x));
  const unmanage = new Set(keepUnmanaged ? items.filter(questioned).map((x) => x.key) : []);
  const rangeQ = ctx.questions.find((q) => q.kind === 'range-cleared');
  const rangeAnswer = rangeQ ? ctx.chosen.get(rangeQ.id) : undefined;
  const valueAnswer = new Map();
  for (const q of ctx.questions.filter((x) => x.kind === 'value' && x.session === rr.session)) {
    for (const id of arrayOf(q.items)) valueAnswer.set(id, ctx.chosen.get(q.id));
  }
  const adopts = (x) => {
    if (x === undefined) return false;
    if (askedRemoval.has(x.id)) return removal === OPTIONS.keepOut.id;
    if (heldSet(x)) return false;
    switch (x.class) {
      case 'edit':
        return true;
      case 'auto-range':
        return rangeAnswer === 'adopt';
      case 'ambiguous':
        return valueAnswer.get(x.id) === 'keep-hevy';
      case 'mirror':
        return x.kind === 'removed' || x.kind === 'setRemoved' ? removal === 'keep-out' : true;
      case 'stale':
        return answerOf('stale') === 'keep-hevy';
      default:
        return false;
    }
  };
  const itemOf = (kind, key, set) => items.find((x) => x.kind === kind && x.key === key && (set === undefined || x.set === set));

  const refPos = new Map(al.refKeys.map((k, i) => [k, i]));
  const swapOfC = new Map(al.swaps.map(([i, j]) => [j, i]));
  const addedSet = new Set(al.added);
  const cOfB = new Map();
  al.otherKeys.forEach((k, j) => {
    if (refPos.has(k)) cOfB.set(refPos.get(k), j);
  });
  let entries = [];
  if (reapply) {
    entries = bx.map((_, i) => ({ type: 'kept', b: i, c: cOfB.get(i) ?? null })).filter((e) => !dropped.has(al.refKeys[e.b]));
  } else {
    cx.forEach((_, j) => {
      if (dropped.has(swapOfC.has(j) ? al.refKeys[swapOfC.get(j)] : al.otherKeys[j])) return;
      if (swapOfC.has(j)) {
        const i = swapOfC.get(j);
        const swap = itemOf('swap', al.refKeys[i]);
        // U1: the user's own exercise swapped for another is kept as Hevy has it, the new one the user's too.
        if (swap?.class === 'unmanaged') entries.push({ type: 'swap', b: i, c: j });
        else entries.push(adopts(swap) ? { type: 'swap', b: i, c: j } : { type: 'kept', b: i, c: null });
      } else if (addedSet.has(j)) {
        if (adopts(itemOf('added', al.otherKeys[j]))) entries.push({ type: 'added', c: j });
      } else if (refPos.has(al.otherKeys[j])) {
        entries.push({ type: 'kept', b: refPos.get(al.otherKeys[j]), c: j });
      }
    });
    for (const i of al.removed) {
      const gone = itemOf('removed', al.refKeys[i]);
      if (adopts(gone) || gone?.class === 'unmanaged') continue;
      let at = 0;
      for (let p = 0; p < entries.length; p += 1) if (entries[p].type === 'kept' && entries[p].b < i) at = p + 1;
      entries.splice(at, 0, { type: 'kept', b: i, c: null });
    }
  }

  const oldSlots = new Map(arrayOf(session.slots).map((s) => [s.key, s]));
  const baselineKeys = new Set(bx.map((e) => e?.trackKey).filter((k) => typeof k === 'string'));
  const { keyOf: keyOfB, claimed } = unmanagedKeys(bx, session, baselineKeys);
  const refKeyOf = (slotKey) => {
    const i = bx.findIndex((_, b) => keyOfB(b) === slotKey);
    return i < 0 ? null : al.refKeys[i];
  };
  const nextKey = slotKeyAllocator(ctx.plan, session.key);
  const placed = [];
  const used = new Set();
  const retired = [];
  for (const entry of entries) {
    if (entry.type === 'kept') {
      const key = keyOfB(entry.b);
      if (key === null || !oldSlots.has(key) || used.has(key)) continue;
      used.add(key);
      placed.push({ slot: structuredClone(oldSlots.get(key)), entry });
      continue;
    }
    const replaced = entry.type === 'swap' ? oldSlots.get(keyOfB(entry.b) ?? '') ?? null : null;
    if (entry.type === 'swap' && replaced === null) continue;
    const item = entry.type === 'swap' ? itemOf('swap', al.refKeys[entry.b]) : itemOf('added', al.otherKeys[entry.c]);
    const created = newSlot(ctx, session, cx[entry.c], item, replaced, nextKey, { unmanage: isObject(item) && heldBack.has(item.id) && keepUnmanaged });
    if (created === null) continue;
    if (replaced !== null) {
      used.add(replaced.key);
      retired.push(replaced);
    }
    placed.push({ slot: created.slot, entry, created });
  }
  const before = arrayOf(session.slots).map((s) => s.key);
  for (const slot of arrayOf(session.slots)) {
    if (used.has(slot.key)) continue;
    if (baselineKeys.has(slot.key) || claimed.has(slot.key)) {
      retired.push(slot);
      continue;
    }
    // A slot Hevy's routine cannot name (no baseline exercise maps to it) keeps its place after the slot before it.
    const earlier = before.slice(0, before.indexOf(slot.key)).reverse();
    const at = earlier.map((k) => placed.findIndex((p) => p.slot.key === k)).find((i) => i >= 0);
    placed.splice(at === undefined ? 0 : at + 1, 0, { slot: structuredClone(slot), entry: null });
  }
  session.slots = placed.map((p) => p.slot);
  const after = session.slots.map((s) => s.key);
  const listChanged = after.join(',') !== before.join(',');
  const countPaths = sessionPaths(ctx, session.key, '/agreedCount');

  for (const p of placed) {
    if (p.entry === null || p.created || !unmanage.has(al.refKeys[p.entry.b])) continue;
    p.slot.managed = false;
    retired.push({ ...p.slot, unmanaged: true });
    const typeItems = items.filter((x) => questioned(x) && x.key === al.refKeys[p.entry.b]).map((x) => x.id);
    ctx.adopted.push({
      kind: 'unmanage',
      scope: { session: session.key, slot: p.slot.key, trackId: p.slot.trackId },
      paths: [...slotPaths(ctx, session, p.slot.key), ...countPaths, `/tracks/${p.slot.trackId}`],
      from: { managed: true },
      to: { managed: false },
      reason: { code: 'APP_SET_TYPES', params: { items: typeItems } },
      items: typeItems,
    });
  }
  for (const slot of retired) retireIfUnused(ctx, slot.trackId, slot.unmanaged ? null : slot.key);
  const replacedKeys = new Set(placed.map((p) => p.created?.replaces).filter((k) => typeof k === 'string'));
  for (const slot of retired.filter((s) => !s.unmanaged && !replacedKeys.has(s.key))) {
    const refKey = refKeyOf(slot.key);
    if (dropped.has(refKey)) {
      const dropItems = items.filter((x) => heldBack.has(x.id) && x.key === refKey).map((x) => x.id);
      ctx.adopted.push({
        kind: 'remove',
        scope: { session: session.key, slot: slot.key, trackId: slot.trackId },
        paths: [...slotPaths(ctx, session, slot.key, { list: true }), ...countPaths, `/tracks/${slot.trackId}`],
        from: { slot: slot.key, templateId: slot.templateId },
        to: null,
        reason: { code: 'SET_TYPES_DROPPED', params: { questionId: typeQ.id, items: dropItems } },
        items: dropItems,
      });
      continue;
    }
    const gone = itemOf('removed', refKey);
    ctx.adopted.push({
      kind: 'remove',
      scope: { session: session.key, slot: slot.key, trackId: slot.trackId },
      paths: [...slotPaths(ctx, session, slot.key, { list: true }), ...countPaths, `/tracks/${slot.trackId}`],
      from: { slot: slot.key, templateId: slot.templateId },
      to: null,
      reason: { code: 'APP_REMOVAL', params: { class: gone?.class ?? null } },
      items: gone ? [gone.id] : [],
    });
  }
  for (const p of placed.filter((x) => x.created)) {
    const extra = p.created.replaces === null ? [] : [`/sessions/${session.key}/slots/${p.created.replaces}`];
    p.created.adopted.paths = [...slotPaths(ctx, session, p.slot.key, { list: true }), ...extra, ...countPaths, ...p.created.adopted.paths];
    ctx.adopted.push(p.created.adopted);
    ctx.adoptedSlots.push(p.slot.key);
    if (p.slot.managed !== false) ctx.newSlots.push({ session: session.key, slotKey: p.slot.key, trackId: p.slot.trackId, templateId: p.slot.templateId });
  }
  const keptOrder = after.filter((k) => before.includes(k));
  if (keptOrder.join(',') !== before.filter((k) => after.includes(k)).join(',')) {
    ctx.adopted.push({
      kind: 'move',
      scope: { session: session.key },
      paths: sessionPaths(ctx, session.key, '/slots'),
      from: before,
      to: after,
      reason: { code: 'APP_REORDER', params: {} },
      items: items.filter((x) => x.kind === 'moved' && adopts(x)).map((x) => x.id),
    });
  }
  const managedCount = session.slots.filter((s) => s.managed !== false).length;
  const managedBefore = arrayOf(ctx.plan.prescription.sessions.find((s) => s.key === session.key)?.slots).filter((s) => s.managed !== false).length;
  if (managedCount !== managedBefore && managedCount > 0) session.agreedCount = managedCount;

  for (const p of placed) {
    if (p.entry === null || p.entry.type !== 'kept' || p.created || p.slot.managed === false) continue;
    adoptSlotFields(ctx, session, p, { bx, cx, al, items, adopts, itemOf, reapply, params });
  }
  const supersetItems = items.filter((x) => x.kind === 'superset' && adopts(x));
  const layoutChanged = listChanged || supersetItems.length > 0;
  if (layoutChanged && !reapply) {
    const headSlots = arrayOf(ctx.plan.prescription.sessions.find((s) => s.key === session.key)?.slots);
    const groupsBefore = Object.fromEntries(headSlots.map((s) => [s.key, s.supersetGroup ?? null]));
    const sourcesBefore = Object.fromEntries(headSlots.map((s) => [s.key, s.supersetSource ?? 'plan']));
    regroupSupersets(session, placed, bx, cx, headSlots);
    const changedSlots = session.slots
      .filter((s) => Object.hasOwn(groupsBefore, s.key) && (groupsBefore[s.key] !== (s.supersetGroup ?? null) || sourcesBefore[s.key] !== s.supersetSource))
      .map((s) => s.key);
    if (changedSlots.length > 0) {
      ctx.adopted.push({
        kind: 'superset',
        scope: { session: session.key, slots: changedSlots },
        paths: sessionPaths(ctx, session.key, '/slots'),
        from: Object.fromEntries(changedSlots.map((k) => [k, groupsBefore[k]])),
        to: Object.fromEntries(changedSlots.map((k) => [k, session.slots.find((s) => s.key === k).supersetGroup ?? null])),
        reason: { code: 'APP_SUPERSET', params: {} },
        items: supersetItems.map((x) => x.id),
      });
    }
    const restChanged = new Set(items.filter((x) => x.kind === 'rest' && adopts(x)).map((x) => keyOfB(refPos.get(x.key))));
    const supersetOf = (slotKey) => supersetItems.filter((x) => keyOfB(refPos.get(x.key)) === slotKey).map((x) => x.id);
    splitPairRests(ctx, session, groupsBefore, restChanged, rr.splitRests, supersetOf);
  }

  const titleItem = itemOf('title');
  if (adopts(titleItem) && typeof C.title === 'string' && C.title !== '') {
    ctx.adopted.push({ kind: 'title', scope: { session: session.key }, paths: sessionPaths(ctx, session.key, '/title'), from: session.title, to: C.title, reason: { code: 'APP_RENAME', params: {} }, items: [titleItem.id] });
    session.title = C.title;
  }
  const folderItem = itemOf('folder');
  const folderId = adopts(folderItem) ? C.folderId ?? null : null;
  if (adopts(folderItem)) {
    ctx.adopted.push({ kind: 'folder', scope: { session: session.key }, paths: [], from: B.folderId ?? null, to: folderId, reason: { code: 'APP_FOLDER', params: {} }, items: [folderItem.id] });
  }
  return {
    session: session.key,
    routineId: rr.routineId,
    status: 'resolved',
    layout: reapply ? 'baseline' : 'current',
    acknowledge: acknowledged(C, placed),
    folderId,
    unexplained: rr.unexplained === true,
  };
}

// The split rule of [SYN 2.4] step 4 (DESIGN.md 6c): every former superset member that now stands alone, the last one
// included, and whose rest the same edit did not change, gets the plan's straight-set rest (its rest snapped into its
// class's range, `splitRests`, with `restSource` `plan`), never its pair rest (0 s for the first member, the round rest
// for the last) for C16 to ask about; a rest the user changed in the same edit is theirs. A member whose split rest is
// null (`splitRests`: its class unknown, and no rest that either class passes) is refused rather than given a guess.
function splitPairRests(ctx, session, groupsBefore, restChanged, rests, supersetOf) {
  for (const slot of session.slots) {
    const group = groupsBefore[slot.key];
    if (!Number.isInteger(group) || Number.isInteger(slot.supersetGroup) || slot.managed === false) continue;
    if (restChanged.has(slot.key) || !isObject(rests) || !Object.hasOwn(rests, slot.key)) continue;
    if (!Number.isInteger(rests[slot.key])) {
      throw new TypeError(`rebase: slot ${slot.key} of session ${session.key} leaves its superset, and its plan rest needs C16's rest class, which reconcile could not read (no taxonomy, database or links in its ctx) while no rest lies in both the compound and the isolation range`);
    }
    const from = { restSeconds: slot.restSeconds, restSource: slot.restSource };
    slot.restSeconds = rests[slot.key];
    slot.restSource = 'plan';
    if (from.restSeconds === slot.restSeconds && from.restSource === slot.restSource) continue;
    ctx.adopted.push({
      kind: 'rest',
      scope: { session: session.key, slot: slot.key, trackId: slot.trackId },
      paths: slotPaths(ctx, session, slot.key),
      from,
      to: { restSeconds: slot.restSeconds, restSource: 'plan' },
      reason: { code: 'APP_SUPERSET_SPLIT', params: { group } },
      items: supersetOf(slot.key),
    });
  }
}

function adoptSlotFields(ctx, session, p, env) {
  const { bx, cx, al, adopts, itemOf, reapply } = env;
  const { out } = ctx;
  const slot = p.slot;
  const track = out.prescription.tracks[slot.trackId];
  if (!isObject(track)) return;
  const bi = p.entry.b;
  const key = al.refKeys[bi];
  const cEx = p.entry.c === null ? null : cx[p.entry.c];
  const bEx = bx[bi];
  const scope = { session: session.key, slot: slot.key, trackId: track.trackId };
  const trackPaths = [...slotPaths(ctx, session, slot.key), `/tracks/${track.trackId}/rx`, `/tracks/${track.trackId}/base`];

  const rest = itemOf('rest', key);
  if (cEx !== null && adopts(rest)) {
    const seconds = Math.round(cEx.restSeconds ?? 0);
    ctx.adopted.push({
      kind: 'rest',
      scope,
      paths: slotPaths(ctx, session, slot.key),
      from: { restSeconds: slot.restSeconds, restSource: slot.restSource },
      to: { restSeconds: seconds, restSource: 'user' },
      reason: { code: 'APP_REST', params: { rest: cEx.restSeconds ?? 0 } },
      items: [rest.id],
    });
    slot.restSeconds = seconds;
    slot.restSource = 'user';
  }

  const sets = finalSets(bEx, cEx, reapply, {
    removed: (s) => adopts(itemOf('setRemoved', key, s)),
    retyped: (s) => adopts(itemOf('setType', key, s)),
    added: (s) => adopts(itemOf('setAdded', key, s)),
  });
  const structureItems = reapply || cEx === null ? [] : env.items.filter((x) => SET_STRUCTURE_KINDS.has(x.kind) && x.key === key && adopts(x));
  const structure = structureItems.length > 0;
  const rangeItems = cEx === null ? [] : env.items.filter((x) => x.kind === 'repRange' && x.key === key && adopts(x));
  const valueItems = cEx === null ? [] : env.items.filter((x) => x.kind === 'value' && x.key === key && adopts(x));
  if (!structure && rangeItems.length === 0 && valueItems.length === 0) return;
  let edit = ctx.trackEdits.get(track.trackId);
  if (edit === undefined) {
    edit = { before: rxView(track), parts: [] };
    ctx.trackEdits.set(track.trackId, edit);
  }

  // The set count, ranges, values and ramp sets wait for every routine of the run (`finishTrackEdits`), which gives
  // the slots of one track that end the run prescribed differently their own tracks; the from and to are set there.
  const kinds = [structure ? 'sets' : null, rangeItems.length > 0 ? 'range' : null, valueItems.length > 0 ? 'values' : null].filter(Boolean);
  const record = {
    kind: kinds.join('+'),
    scope,
    paths: trackPaths,
    from: null,
    to: null,
    reason: { code: 'APP_EDIT', params: { items: [...valueItems, ...rangeItems].map((x) => x.id), classes: [...new Set([...valueItems, ...rangeItems].map((x) => x.class))].sort() } },
    items: [...structureItems, ...rangeItems, ...valueItems].map((x) => x.id),
  };
  ctx.adopted.push(record);
  edit.parts.push({ slot, sets, valueItems, rangeItems, cEx, structure, record, warmBefore: structuredClone(slot.warmups), written: baselineHeld(bEx) });
}

// What the baseline `B` (the routine as we last wrote it) holds for an exercise: its working-set count and the weight
// of its first working set (kg, or null), against which an edit made under an overlay is read (`finishTrackEdits`).
function baselineHeld(bEx) {
  const working = arrayOf(bEx?.sets).filter((s) => s?.type !== 'warmup');
  const kg = working[0]?.weightKg;
  return { sets: working.length, workKg: typeof kg === 'number' && Number.isFinite(kg) ? kg : null };
}

// The track-level edits adopted this run [SYN 2.4 step 3; T17], applied once every routine is resolved. An edit
// applies to the slots the user made it on (Stage 6 finding P2 N2; DESIGN.md 6c: slots share a track only while they
// prescribe the exercise the same way, and a slot holds no set count of its own): the active slots of a track are
// grouped by how the run leaves them, a slot the user left alone as the track was, an edited one by the set count and
// ranges its adopted edits give it (`trackGroups`), and each group of edited slots that the track's other slots do
// not share moves to a track of its own (`splitOff`), so an edit made in one session never changes another session's
// prescription. Within a group, adopted set counts and ranges are applied in routine order, and adopted values become
// the track's or its ramp sets' targets and pin it for this run: slots of several sessions that the user edited alike
// share one load (DESIGN.md 16.4 #27), so the track takes the easiest value the user set in any of them and no session
// is written heavier than the user set it there. Ramp sets are then taken against the track's final load. Each slot's
// adopted item shows the track as this run's first adopted edit found it and the track it leaves the slot on; when an
// adopted heavier load restarted the rep target (`applyValues`, Stage 6 finding FR-02), each item of the group also
// names that restart as `reason.params.targetRestart` `{from, to}`, so the change is told as the planner's, not the
// user's.
//
// An edit made under an overlay is an edit of the overlay's rendering, not of the base (Stage 6 finding p2-intermediate
// week 7: an Update Routine taking an easy week's 2 working sets of Squat to 3 gave the base 3 sets instead of 5). When
// an overlay of the head covers the track and scales what Hevy holds (`overlayScale`), the user's change is read
// against what we wrote (`B`) and applied to the track as the run found it: the set count as a difference
// (`adoptSetCount`), the working and back-off loads as a difference kept no harder than the user set it under the
// overlay (`overlayLoad`), and a ramp set's share against the working weight the routine shows (`adoptWarmups`). Rep
// ranges, fixed reps, seconds and metres are never scaled by an overlay, so they are taken as the user wrote them.
function finishTrackEdits(ctx) {
  for (const [trackId, edit] of ctx.trackEdits) {
    const scale = overlayScale(ctx.plan, trackId);
    for (const { track, parts } of trackGroups(ctx, trackId, edit, scale)) {
      const found = { sets: track.rx.sets, load: track.rx.load, backoff: isObject(track.rx.backoff) ? track.rx.backoff.load : null };
      for (const p of parts) {
        if (p.structure) adoptSetCount(track, p.sets, scale?.sets ? { found: found.sets, written: p.written.sets } : null);
        if (p.rangeItems.length > 0) adoptRanges(track, p.sets, p.rangeItems, p.cEx);
      }
      const valued = parts.filter((p) => p.valueItems.length > 0);
      const under = scale?.load ? { ...scale, found } : null;
      const values = valued.length > 0 ? applyValues(track, valued, ctx.params, ctx.nextVersion, under) : { changed: false, targetRestart: null };
      const workingValues = values.changed;
      if (values.targetRestart !== null) for (const p of parts) p.record.reason.params.targetRestart = { ...values.targetRestart };
      let warmupValues = false;
      for (const p of parts) {
        const ramp = p.valueItems.some((x) => p.sets[x.set]?.type === 'warmup');
        const shownKg = under !== null && p.written.workKg !== null && toC(p.written.workKg, track.unit, ctx.params) !== found.load ? shownWorkKg(track, p) : null;
        if (p.structure || ramp) p.slot.warmups = adoptWarmups(p.slot.warmups, p.sets, p.valueItems, track, ctx.params, shownKg);
        warmupValues ||= ramp;
      }
      if (workingValues || warmupValues) ctx.pinned.add(track.trackId);
      const after = rxView(track);
      for (const p of parts) {
        p.record.from = { ...structuredClone(edit.before), warmups: p.warmBefore };
        p.record.to = { ...structuredClone(after), warmups: structuredClone(p.slot.warmups) };
      }
    }
  }
}

// The groups of `finishTrackEdits` for one edited track, each `{track, parts}`: the active slots that hold the track
// are keyed by how the run leaves their prescription (a slot no adopted edit touched by the track as it is; an edited
// one by the set count, ranges and back-off its set-count and range edits give a copy of the track, values aside, so
// slots the user edited alike stay together and share the easiest value). The group of untouched slots keeps the
// track; when every slot was edited, the group of the first slot in session order keeps it. Every other group of
// edited slots moves to a new track (`splitOff`).
function trackGroups(ctx, trackId, edit, scale) {
  const track = ctx.out.prescription.tracks[trackId];
  const partsOf = new Map();
  for (const p of edit.parts) partsOf.set(p.slot.key, [...(partsOf.get(p.slot.key) ?? []), p]);
  const holders = activeSessions(ctx.out).flatMap((s) => arrayOf(s.slots)).filter((slot) => isObject(slot) && slot.trackId === trackId).map((slot) => slot.key);
  for (const k of partsOf.keys()) if (!holders.includes(k)) holders.push(k);
  const keyOf = (slotKey) => {
    const own = partsOf.get(slotKey);
    if (own === undefined) return 'untouched';
    const shaped = structuredClone(track);
    for (const p of own) {
      if (p.structure) adoptSetCount(shaped, p.sets, scale?.sets ? { found: track.rx.sets, written: p.written.sets } : null);
      if (p.rangeItems.length > 0) adoptRanges(shaped, p.sets, p.rangeItems, p.cEx);
    }
    const view = rxView(shaped);
    return `edited:${canonicalJson({ sets: view.sets, repRange: view.repRange, base: shaped.base?.repRange ?? null, topSet: view.topSet?.repRange ?? null, backoff: view.backoff === null ? null : { sets: view.backoff.sets, repRange: view.backoff.repRange } })}`;
  };
  const groups = new Map();
  for (const slotKey of holders) {
    const key = keyOf(slotKey);
    groups.set(key, [...(groups.get(key) ?? []), slotKey]);
  }
  const stays = groups.has('untouched') ? 'untouched' : groups.keys().next().value;
  const out = [];
  for (const [key, slots] of groups) {
    if (key === 'untouched') continue;
    const parts = slots.flatMap((k) => partsOf.get(k) ?? []);
    out.push({ track: key === stays ? track : splitOff(ctx, trackId, slots, parts), parts });
  }
  return out;
}

// Moves the slots `keys` (edited alike this run) off the track `trackId`, which the track's other active slots keep,
// onto a new track [SYN 2.4 step 3; DESIGN.md 6c]: a copy of the track as the run found it (its progression state,
// counters and history), with no pending proposal, which stays with the track's id, as the progression's own layout
// split does, and covered by every overlay that covers the track, so a pain reduction or an easy week still renders it
// lighter. The slots' open exposures go with them, and the track keeps its other slots (it is retired as a stand-in
// when only unmanaged slots hold it, `retireIfUnused`). Each moved slot's adopted record names the new track, its
// paths cover the new track, the old track's slot list and the overlays extended, and it records `splitFrom`, the
// head's track its slot left. Returns the new track.
function splitOff(ctx, trackId, keys, parts) {
  const { out } = ctx;
  const p = out.prescription;
  const old = p.tracks[trackId];
  const moved = new Set(keys);
  const id = nextTrackId(out, old.templateId);
  p.tracks[id] = { ...structuredClone(old), trackId: id, slots: arrayOf(old.slots).filter((k) => moved.has(k)).concat(keys.filter((k) => !arrayOf(old.slots).includes(k))), pending: null };
  old.slots = arrayOf(old.slots).filter((k) => !moved.has(k));
  for (const session of activeSessions(out)) {
    for (const slot of arrayOf(session.slots)) if (isObject(slot) && moved.has(slot.key) && slot.trackId === trackId) slot.trackId = id;
  }
  const overlays = [];
  for (const [oid, o] of Object.entries(p.overlays ?? {})) {
    if (!isObject(o) || !isObject(o.scope) || !arrayOf(o.scope.tracks).includes(trackId)) continue;
    o.scope = { ...o.scope, tracks: [...new Set([...arrayOf(o.scope.tracks), id])].sort() };
    overlays.push(`/overlays/${oid}`);
  }
  for (const e of Object.values(out.runtime?.exposures ?? {})) {
    if (isObject(e) && moved.has(e.slotKey) && e.trackId === trackId && e.decisionId === null) e.trackId = id;
  }
  retireIfUnused(ctx, trackId, null);
  for (const part of parts) {
    const r = part.record;
    r.scope = { ...r.scope, trackId: id };
    r.paths = [...r.paths.filter((x) => !x.startsWith(`/tracks/${trackId}/`)), `/tracks/${id}`, `/tracks/${trackId}/slots`, ...overlays];
    r.splitFrom = trackId;
  }
  return p.tracks[id];
}

// An adopted set count [SYN 2.4 step 3]: `rx.sets` and `base.sets` count every working set, a top set's back-off sets
// included, and a `top_backoff` track keeps `rx.backoff.sets` = `rx.sets` − 1, with no back-off for a lone top set,
// as the generator lays it out (assemble.mjs; [PRO 2.9]). The count is the routine's working sets; under an overlay
// that scales set counts (`under`: `{found, written}`, the track's count as the run found it and the count `B`
// holds) it is the user's change applied to the track as a difference, `found + routine − written`, so a set added to
// an easy week's 2 sets of a 4-set track gives 5, and one removed gives 3, never the overlay's count as the base.
function adoptSetCount(track, sets, under = null) {
  const routine = sets.filter((s) => s.type !== 'warmup').length;
  const difference = under !== null && Number.isInteger(under.found) && Number.isInteger(under.written);
  const working = Math.max(1, difference ? under.found + routine - under.written : routine);
  track.rx.sets = working;
  track.base.sets = working;
  if (track.method !== 'top_backoff' || !isObject(track.rx.backoff)) return;
  if (working > 1) track.rx.backoff.sets = working - 1;
  else track.rx.backoff = null;
}

// Adopted rep ranges [SYN 2.4 step 3], mapped onto the track as its values are (DESIGN.md 16.4 #27): on a
// `top_backoff` track the top set's range becomes the top set's, shown and base range, and the first adopted back-off
// range the back-off sets'; on any other track the first adopted working-set range becomes the track's.
function adoptRanges(track, sets, rangeItems, cEx) {
  const working = sets.flatMap((s, j) => (s?.type === 'warmup' ? [] : [j]));
  const rangeAt = (indexes) => {
    const j = indexes.find((i) => rangeItems.some((x) => x.set === i));
    return j === undefined ? null : rangeFromSet(arrayOf(cEx.sets)[j]);
  };
  const split = track.method === 'top_backoff' && isObject(track.rx.backoff);
  const range = rangeAt(split ? working.slice(0, 1) : working);
  if (range !== null) {
    if (track.method === 'top_backoff' && isObject(track.rx.topSet)) track.rx.topSet.repRange = [...range];
    if (Array.isArray(track.base.repRange) || track.base.repRange === null) track.base.repRange = [...range];
    track.rx.repRange = [...range];
    if (typeof track.rx.target === 'number') track.rx.target = clamp(track.rx.target, range[0], range[1]);
    if (isObject(track.rx.topSet)) track.rx.topSet.target = clamp(track.rx.topSet.target, range[0], range[1]);
  }
  const backoffRange = split ? rangeAt(working.slice(1)) : null;
  if (backoffRange !== null) track.rx.backoff.repRange = [...backoffRange];
}

// The exercise's sets after the rebase: `C`'s, with a set type the user's change is not adopted for back at the
// baseline's type, an added set left out unless its addition is adopted (a set the set-type question holds back), and
// removed sets put back unless their removal is adopted; the baseline's on "Re-apply plan". Added sets come after the
// baseline's length, so every other set keeps its index in `C`.
function finalSets(bEx, cEx, reapply, adopted) {
  const bs = arrayOf(bEx?.sets);
  if (reapply || cEx === null) return bs.map((s) => structuredClone(s));
  const out = arrayOf(cEx.sets).map((s) => structuredClone(s)).filter((_, s) => s < bs.length || adopted.added(s));
  for (let s = 0; s < Math.min(out.length, bs.length); s += 1) {
    if ((out[s]?.type ?? null) !== (bs[s]?.type ?? null) && !adopted.retyped(s)) out[s] = { ...out[s], type: bs[s]?.type ?? null };
  }
  for (let s = out.length; s < bs.length; s += 1) if (!adopted.removed(s)) out.push(structuredClone(bs[s]));
  return out;
}

// The rep range of a routine set as the user wrote it, a fixed target r as [r, r]. Never clamped: a range outside
// C18's limits is the validator's question (DESIGN.md 8.1 change 71), so it must reach the validator as written.
function rangeFromSet(set) {
  if (!isObject(set)) return null;
  if (isObject(set.repRange) && Number.isInteger(set.repRange.start)) {
    const lo = set.repRange.start;
    return [lo, Number.isInteger(set.repRange.end) ? set.repRange.end : lo];
  }
  if (Number.isInteger(set.reps) && set.reps >= REPS_MIN) return [set.reps, set.reps];
  return null;
}

// The track's one value from the adopted values of its working sets in every slot of `parts` (`{sets, valueItems}`
// per slot, DESIGN.md 16.4 #27): the easiest adopted weight (the lowest; the most assistance for
// `bodyweight_assisted`), for a `top_backoff` track the easiest of the top sets' own adopted weights as the top load
// and the easiest adopted back-off weight as the back-off load, and the lowest adopted fixed reps (a back-off set's
// for the back-off range), duration or distance. Only adopted values count, so a value typed on one set applies to
// every working set (E6) and a set the user left alone never holds the track at the plan's value. A weight the user
// cleared (kept on `value-cleared`) counts only where no adopted weight is a number: the load becomes empty and the
// track calibrates.
//
// A heavier load (less assistance for `bodyweight_assisted`) adopted with the reps left to the plan restarts the rep
// target at the range's floor (`restartTarget`; Stage 6 finding FR-02): the target the lifter aimed for at the old load
// is not reachable at the new one (§9: reset the rep target toward the bottom of the range), just as the progression
// restarts at the floor when the lifter logs a heavier load (decide's REBASED). An easier load, fixed reps the user
// adopted, a back-off load alone and a track with no load before keep their targets. Returns whether an adopted value
// became the track's (`changed`) and the restart (`targetRestart`, `{from, to}`, or null).
//
// Under an overlay that scales loads (`under`: `overlayScale`'s view with `found`, the track's loads as the run found
// it), an adopted weight on a set whose written weight (`B`'s, the item's `from`) is not the track's own load is read
// as a change of the overlay's rendering and becomes the load `overlayLoad` maps it to; every other weight is taken as
// written.
function applyValues(track, parts, params, nextVersion, under = null) {
  const assisted = ASSISTANCE_TYPES.has(track.templateType ?? '');
  const top = track.method === 'top_backoff' && isObject(track.rx.backoff);
  const loadBefore = track.rx.load;
  const weights = { main: [], backoff: [] };
  const reps = { main: [], backoff: [] };
  const seconds = [];
  const metres = [];
  const loadOf = (kg) => (typeof kg === 'number' && Number.isFinite(kg) ? toC(kg, track.unit, params) : null);
  for (const { sets, valueItems } of parts) {
    const adopted = adoptedValues(valueItems);
    const written = writtenWeights(valueItems);
    sets.flatMap((s, j) => (s.type === 'warmup' ? [] : [j])).forEach((j, n) => {
      const own = adopted.get(j);
      if (own === undefined) return;
      const role = top && n > 0 ? 'backoff' : 'main';
      if (Object.hasOwn(own, 'weightKg')) {
        const chosen = loadOf(own.weightKg);
        weights[role].push(under === null ? chosen : overlayLoad(track, chosen, loadOf(written.get(j)), under.found[role === 'main' ? 'load' : 'backoff'], under, role));
      }
      if ((sets[j]?.repRange ?? null) === null && Number.isInteger(own.reps) && own.reps >= REPS_MIN) reps[role].push(own.reps);
      if (Number.isInteger(own.durationSeconds) && own.durationSeconds > 0) seconds.push(own.durationSeconds);
      if (Number.isInteger(own.distanceMeters) && own.distanceMeters > 0) metres.push(own.distanceMeters);
    });
  }
  let changed = false;
  const easiestLoad = (values) => {
    if (values.length === 0) return undefined;
    const numbers = values.filter((v) => typeof v === 'number' && Number.isFinite(v));
    if (numbers.length === 0) return null;
    return assisted ? Math.max(...numbers) : Math.min(...numbers);
  };
  const setLoad = (holder, c) => {
    if (c === undefined) return false;
    holder.load = c;
    changed = true;
    return true;
  };
  const loadSet = setLoad(track.rx, easiestLoad(weights.main));
  if (top) setLoad(track.rx.backoff, easiestLoad(weights.backoff));
  if (loadSet && track.rx.load === null) {
    if (top) track.rx.backoff.load = null;
    if (track.state !== 'CALIBRATING') {
      track.state = 'CALIBRATING';
      track.stateSince = nextVersion;
    }
  }
  if (reps.main.length > 0) {
    const r = Math.min(...reps.main);
    const range = Array.isArray(track.rx.repRange) ? track.rx.repRange : null;
    if (range === null || range[0] === range[1]) {
      track.rx.repRange = [r, r];
      track.base.repRange = [r, r];
      track.rx.target = r;
      if (track.method === 'top_backoff' && isObject(track.rx.topSet)) track.rx.topSet.repRange = [r, r];
    } else {
      track.rx.target = clamp(r, range[0], range[1]);
    }
    if (isObject(track.rx.topSet)) track.rx.topSet.target = track.rx.target;
    changed = true;
  }
  if (reps.backoff.length > 0) {
    const r = Math.min(...reps.backoff);
    const range = track.rx.backoff.repRange;
    if (!Array.isArray(range) || range[0] === range[1]) track.rx.backoff.repRange = [r, r];
    changed = true;
  }
  if (seconds.length > 0) {
    track.rx.durationSec = Math.min(...seconds);
    changed = true;
  }
  if (metres.length > 0) {
    track.rx.distanceM = Math.min(...metres);
    changed = true;
  }
  const heavier = loadSet && reps.main.length === 0 && harderLoad(loadBefore, track.rx.load, assisted);
  return { changed, targetRestart: heavier ? restartTarget(track) : null };
}

// Whether the load `to` is harder than `from` (both in the track's C units): heavier, or for an assisted exercise less
// assistance. A load from or to null has no direction.
function harderLoad(from, to, assisted) {
  if (typeof from !== 'number' || typeof to !== 'number' || from === to) return false;
  return (to > from) !== assisted;
}

// Stage 6 finding FR-02: the rep target restarted at the range's floor at an adopted heavier load, as decide's REBASED
// restarts it (`lo`, the base range's floor, else the shown range's), kept inside the shown range; a top set's target
// moves with it (decide's `setTarget`). Returns `{from, to}`, or null when the track has no range with room below its
// target (a fixed target, a timed or carried track).
function restartTarget(track) {
  const shown = rangePair(track.rx.repRange);
  const base = rangePair(track.base?.repRange) ?? shown;
  if (shown === null || base === null) return null;
  const from = Number.isInteger(track.rx.topSet?.target) ? track.rx.topSet.target : track.rx.target;
  const to = clamp(base[0], shown[0], shown[1]);
  if (!Number.isInteger(from) || from <= to) return null;
  track.rx.target = to;
  if (isObject(track.rx.topSet)) track.rx.topSet.target = to;
  return { from, to };
}

function rangePair(range) {
  return Array.isArray(range) && range.length === 2 && Number.isInteger(range[0]) && Number.isInteger(range[1]) ? range : null;
}

// The weight `B` held (kg, the value items' `from`) on each set an adopted value item changed, by set index.
function writtenWeights(valueItems) {
  const out = new Map();
  for (const x of valueItems) if (isObject(x.from) && Object.hasOwn(x.from, WEIGHT_FIELD)) out.set(x.set, x.from[WEIGHT_FIELD]);
  return out;
}

// The covering overlays of a head track as they scale what Hevy holds (`renderTrack`, [PRO 2.14]): `sets` when the
// smallest `setsBp` scales set counts or an overlay takes sets off (`setsLess`, the reactive set cut `VOLUME_DOWN`),
// `load` when the smallest `loadBp` scales loads, with that `loadBp` and the rounding mode the rendering uses (`easier`
// under a pain reduction, else `nearest`); null when no overlay covers it.
function overlayScale(plan, trackId) {
  const list = Object.values(plan?.prescription?.overlays ?? {}).filter((o) => coversTrack(o, trackId) && isObject(o.effects));
  if (list.length === 0) return null;
  const setsBp = Math.min(...list.map((o) => o.effects.setsBp).filter(Number.isFinite));
  const loadBp = Math.min(...list.map((o) => o.effects.loadBp).filter(Number.isFinite));
  const setsLess = Math.max(0, ...list.map((o) => o.effects.setsLess).filter(Number.isInteger));
  return {
    sets: setsBp < BP_ONE || setsLess > 0,
    load: loadBp < BP_ONE,
    loadBp: Math.max(0, Math.min(BP_ONE, loadBp)),
    mode: list.some((o) => o.kind === 'PAIN_REDUCTION') ? 'easier' : 'nearest',
  };
}

// The load an adopted weight gives the track under an overlay that scales loads ([SYN 2.4] step 3; `finishTrackEdits`):
// `chosen` is the user's weight and `written` the weight `B` held on that set, both in the track's C, and `found` the
// track's load for the set's role (the working or top load, or the back-off load) as the run found it. A set whose
// written weight is the track's own (the overlay did not change it, or was not yet written) takes `chosen` as it is.
// Otherwise the user's change is applied to the track as a difference, `found + chosen − written`, put on the grid in
// the easier direction, so a weight raised one step under an easy week raises the base one step and never lowers it.
// Safety first (BRIEF §1; DESIGN.md 16.4 #27: never a heavier set than one the user chose): for an external load the
// working load then steps easier until the overlay renders it (`scaleLoad`, as `renderTrack` does) no harder than
// `chosen`; a body-weight load's rendering needs a body weight the rebase does not have, so an easier one is taken
// as the user set it (the overlay renders it easier still) and only a harder one as a difference, which the overlay
// scales down. A back-off load is never rendered from the track's (the overlay derives it from the top set), so it
// is the difference. Falls back to `chosen` when no grid load lies that way.
function overlayLoad(track, chosen, written, found, under, role) {
  if (typeof chosen !== 'number' || typeof written !== 'number' || typeof found !== 'number' || written === found) return chosen;
  const assisted = ASSISTANCE_TYPES.has(track.templateType ?? '');
  const type = readSideType(track.templateType);
  const external = EXTERNAL_LOAD_TYPES.has(type);
  if (role === 'main' && !external && !harderLoad(written, chosen, assisted)) return chosen;
  let load = onGridEasier(track, Math.max(0, found + chosen - written));
  if (role === 'main' && external && isObject(track.grid)) {
    const lctx = { type, grid: track.grid, bodyweightC: null };
    while (typeof load === 'number') {
      const shown = scaleLoad(load, under.loadBp, under.mode, lctx);
      if (shown !== null && !harderLoad(chosen, shown, assisted)) break;
      load = easierG(load, lctx);
    }
  }
  return typeof load === 'number' ? load : chosen;
}

// The working weight (kg) a slot's routine shows after the run under an overlay that scales loads: the easiest weight
// adopted on its working sets (the top set's on a `top_backoff` track), else the one `B` held. Ramp sets the user set
// beside it are shares of it (`adoptWarmups`).
function shownWorkKg(track, part) {
  const top = track.method === 'top_backoff' && isObject(track.rx.backoff);
  const adopted = adoptedValues(part.valueItems);
  const kgs = [];
  part.sets.flatMap((s, j) => (s?.type === 'warmup' ? [] : [j])).forEach((j, n) => {
    const kg = adopted.get(j)?.[WEIGHT_FIELD];
    if ((!top || n === 0) && typeof kg === 'number' && Number.isFinite(kg) && kg > 0) kgs.push(kg);
  });
  if (kgs.length === 0) return part.written.workKg;
  return ASSISTANCE_TYPES.has(track.templateType ?? '') ? Math.max(...kgs) : Math.min(...kgs);
}

// The value fields each adopted item takes over, by set index: the residual of V4 and V5 (never the automatic or
// display fields, which are the plan's).
function adoptedValues(valueItems) {
  const adopted = new Map();
  for (const x of valueItems) {
    const at = adopted.get(x.set) ?? {};
    for (const f of adoptedFields(x)) at[f] = x.to?.[f] ?? null;
    adopted.set(x.set, at);
  }
  return adopted;
}

// The value fields an adopted value item takes over (`adoptedValues`).
function adoptedFields(x) {
  return arrayOf(x.residual).length > 0
    ? x.residual
    : arrayOf(x.fields).filter((f) => !arrayOf(x.displayFields).includes(f) && !arrayOf(x.autoFields).includes(f));
}

// Ramp sets from the final set list: an existing ramp set keeps its reps and load percentage unless a value of it
// was adopted; a new one takes the routine's values, else the rules' default ramp step at its position. A weight is a
// share of the working weight beside it: the track's load, or under an overlay that scales loads the working weight
// the routine shows (`shownKg`, `shownWorkKg`), since that is the weight the user set it against.
function adoptWarmups(current, sets, valueItems, track, params, shownKg = null) {
  const adopted = adoptedValues(valueItems);
  const workKg = typeof shownKg === 'number' && shownKg > 0 ? shownKg : toKg(track.rx.load, track.unit, params);
  const ramp = arrayOf(params.warmupRamp);
  const out = [];
  sets.map((s, j) => ({ s, j })).filter(({ s }) => s.type === 'warmup').forEach(({ s, j }, k) => {
    const prev = arrayOf(current)[k] ?? null;
    const step = ramp[Math.min(k, ramp.length - 1)] ?? null;
    const own = adopted.get(j) ?? {};
    let reps = prev?.reps ?? null;
    let pct = prev?.loadPct ?? null;
    if (prev === null || Object.hasOwn(own, 'reps')) {
      const value = Object.hasOwn(own, 'reps') ? own.reps : s.reps;
      const start = s.repRange?.start;
      reps = Number.isInteger(value) && value >= 1 ? value : Number.isInteger(start) && start >= 1 ? start : reps ?? step?.[0] ?? null;
    }
    if (prev === null || Object.hasOwn(own, 'weightKg')) {
      const kg = Object.hasOwn(own, 'weightKg') ? own.weightKg : s.weightKg;
      const fromSet = typeof kg === 'number' && kg > 0 && typeof workKg === 'number' && workKg > 0 ? Math.round((kg / workKg) * PERCENT) : null;
      pct = fromSet !== null && fromSet > 0 && fromSet <= PERCENT ? fromSet : pct ?? step?.[1] ?? null;
    }
    if (Number.isInteger(reps) && reps >= 1 && typeof pct === 'number' && pct > 0 && pct <= PERCENT) out.push({ reps, loadPct: pct });
  });
  return out;
}

// A new slot and track for an exercise swapped in or added in the app [SYN 2.4 step 2]. Its type is the one
// reconciliation found (catalog, database or plan); without one, the exercise is planned without a load (`reps_only`,
// or `duration` for timed sets), so no load is ever moved in a direction its type would reverse, and the adoption is
// flagged `typeUnknown`. A plannable exercise gets a managed slot and a calibrating stand-in track, whose targets the
// progression gives it (`needsTargets`); its set count, warm-up sets and range come from Hevy's sets [SYN 2.4 step 3],
// leaving out the sets the plan cannot hold (DESIGN.md 16.4 #27: the set-type question's "Put plan's back"). An
// exercise of an unplannable type, one with neither reps nor a duration, one swapped in for an exercise that was
// already the user's (U1: kept as Hevy has it), and one the set-type question's "Keep mine unmanaged" leaves to the
// user (`opts.unmanage`) stay the user's: an unmanaged slot (DESIGN.md 8.11), copied unchanged from Hevy into every
// write and never prescribed, with a retired stand-in track for the time and volume its sets count toward; its slot
// records a type the plan file can hold. A swapped-in exercise's slot keeps the replaced slot's anchor (`originOf`).
function newSlot(ctx, session, cEx, item, replaced, nextKey, opts = {}) {
  const { out, params, nextVersion } = ctx;
  const templateId = cEx?.templateId ?? null;
  if (typeof templateId !== 'string' || templateId === '') return null;
  const declared = item?.kind === 'swap' ? item.toType : item?.templateType;
  const known = typeof declared === 'string';
  const planned = known ? declared : unloadedType(cEx.sets);
  const plannable = replaced?.managed !== false && planned !== null && PLANNABLE_TYPES.has(planned);
  const managed = plannable && opts.unmanage !== true;
  const templateType = managed ? planned : storableType(declared, cEx.sets);
  const taken = managed ? holdableSets(cEx.sets, templateType) : arrayOf(cEx.sets);
  const working = taken.filter((s) => s?.type !== 'warmup');
  const title = (item?.kind === 'swap' ? item.toTitle : item?.title) ?? null;
  const why = managed ? {} : plannable ? { unmanaged: true, setTypes: true } : { unmanaged: true };
  const reason = { code: replaced ? 'APP_SWAP' : 'APP_ADDITION', params: { class: item?.class ?? null, source: item?.source ?? null, ...why } };
  const key = nextKey();
  const entryId = item?.kind === 'swap' ? item.toEntryId ?? null : item?.entryId ?? null;
  const oldTrack = replaced ? out.prescription.tracks[replaced.trackId] ?? null : null;
  const timed = TIMED_TYPES.has(templateType) || templateType === 'distance_duration';
  const firstRange = rangeFromSet(working.find((s) => isObject(s?.repRange)) ?? null);
  const fixedReps = working.map((s) => s?.reps).filter((r) => Number.isInteger(r) && r >= REPS_MIN);
  let repRange = null;
  if (!timed) {
    repRange = firstRange
      ?? (Array.isArray(oldTrack?.base?.repRange) ? [...oldTrack.base.repRange] : null)
      ?? (fixedReps.length > 0 ? [Math.min(...fixedReps), Math.max(...fixedReps)] : null)
      ?? [...params.addedRange];
  }
  const method = timed ? (templateType === 'duration' || templateType === 'distance_duration' ? 'duration' : 'carry') : repRange !== null && repRange[0] === repRange[1] ? 'linear' : 'double';
  const effort = isObject(oldTrack?.base?.effort) ? structuredClone(oldTrack.base.effort) : { ...params.effort };
  const sets = Math.max(1, working.length);
  const unit = oldTrack?.unit ?? (out.profile?.units?.weight === 'lb' ? 'lb' : 'kg');
  const trackId = nextTrackId(out, templateId);
  const hi = repRange === null ? 0 : repRange[1];
  const repsCap = hi > params.maxReps ? Math.min(params.smallIsolationMaxReps, hi) : params.maxReps;
  const rx = { load: null, sets, repRange: repRange === null ? null : [...repRange], target: repRange === null ? null : repRange[0], effort: { ...effort }, topSet: null, backoff: null };
  if (timed) {
    const duration = working.map((s) => s?.durationSeconds).find((v) => Number.isInteger(v) && v > 0) ?? null;
    const distance = working.map((s) => s?.distanceMeters).find((v) => Number.isInteger(v) && v > 0) ?? null;
    rx.durationSec = duration;
    rx.distanceM = distance;
  }
  out.prescription.tracks[trackId] = {
    trackId,
    slots: [key],
    entryId,
    templateId,
    templateType,
    unit,
    method,
    role: 'accessory',
    unilateral: false,
    confidence: null,
    state: managed ? 'CALIBRATING' : 'RETIRED',
    stateSince: nextVersion,
    base: { sets, repRange: repRange === null ? null : [...repRange], effort: { ...effort } },
    rx,
    grid: null,
    repsCap: clamp(repsCap, REPS_MIN, REPS_MAX),
    ceiling: null,
    reentryAt: null,
    counters: {
      belowStreak: 0,
      lighterStreak: 0,
      failStreak: 0,
      resets: 0,
      noProgress: 0,
      noProgressSince: null,
      placeholderStreak: 0,
      skipStreak: 0,
      calibrationRuns: 0,
      loadDowns: [],
    },
    blockBest: null,
    e1rmRecent: [],
    lastAnchor: null,
    lastExposureAt: null,
    pending: null,
    snooze: null,
    remediesTried: [],
  };
  const slot = {
    key,
    entryId,
    templateId,
    templateType,
    trackId,
    managed,
    noteMode: managed ? 'generated' : 'user',
    origin: originOf(replaced),
    scheme: method,
    warmups: adoptWarmups([], taken, [], out.prescription.tracks[trackId], params),
    restSeconds: Math.round(cEx.restSeconds ?? 0),
    restSource: 'user',
    supersetGroup: null,
    supersetSource: 'plan',
    cautionIds: [],
    extraRir: 0,
    alternatives: [],
    because: 'adopted',
    clearedRegions: [],
  };
  const adopted = {
    kind: replaced ? 'swap' : 'add',
    scope: { session: session.key, slot: key, trackId },
    paths: [`/tracks/${trackId}`, ...(replaced ? [`/tracks/${replaced.trackId}`] : [])],
    from: replaced ? { slot: replaced.key, templateId: replaced.templateId, entryId: replaced.entryId } : null,
    to: { slot: key, templateId, entryId, title, templateType, ...(managed ? {} : { managed: false }) },
    reason,
    needsTargets: true,
    prefill: working.map((s) => ({
      weightKg: s?.weightKg ?? null,
      reps: s?.reps ?? null,
      durationSeconds: s?.durationSeconds ?? null,
      distanceMeters: s?.distanceMeters ?? null,
    })),
    items: typeof item?.id === 'string' ? [item.id] : [],
  };
  if (replaced) {
    adopted.swapped = true;
    adopted.replaces = replaced.key;
  } else {
    adopted.added = true;
  }
  if (!known) adopted.typeUnknown = true;
  if (!managed) adopted.unmanaged = true;
  return { slot, adopted, replaces: replaced?.key ?? null };
}

// The origin of a slot swapped in or added in the app (plan.schema.json `origin`). An exercise swapped in takes the
// place of the slot it replaced, so a knee, hip, push or pull anchor that slot fills (`slotType` anchor) stays with the
// new slot, as an exercise the engine swaps in keeps its slot's origin: a later swap-in into it then reads that anchor
// (D-091, recalculate.mjs `anchorOf`), so a beginner's anchor lift stays linear. Any other swap and every addition is
// `adopted`.
function originOf(replaced) {
  const origin = replaced?.origin;
  if (isObject(origin) && origin.slotType === 'anchor' && typeof origin.anchor === 'string') return { slotType: 'anchor', anchor: origin.anchor };
  return { slotType: 'adopted' };
}

// The read-side type an unmanaged slot records (plan.schema.json `readSideType`): the template's own type when the plan
// file can hold it, else the load-free reading of the sets (a distance gives `distance_duration`).
function storableType(declared, sets) {
  if (typeof declared === 'string' && STORABLE_TYPES.has(declared)) return declared;
  const loadFree = unloadedType(sets);
  if (loadFree !== null) return loadFree;
  const distance = arrayOf(sets).some((s) => isObject(s) && s.type !== 'warmup' && typeof s.distanceMeters === 'number' && s.distanceMeters > 0);
  return distance ? 'distance_duration' : 'duration';
}

// The load-free reading of an exercise whose type no input gives: reps (or a rep range) on a working set give
// `reps_only`, otherwise a positive duration gives `duration`; anything else cannot be planned without its type.
function unloadedType(sets) {
  const working = arrayOf(sets).filter((s) => isObject(s) && s.type !== 'warmup');
  if (working.some((s) => (Number.isInteger(s.reps) && s.reps > 0) || isObject(s.repRange))) return 'reps_only';
  if (working.some((s) => typeof s.durationSeconds === 'number' && s.durationSeconds > 0)) return 'duration';
  return null;
}

// The pairs after an adopted layout: Hevy's grouping, numbered 0, 1, ... in order of appearance, with each slot's
// `supersetSource` [SYN 2.4 step 4; DESIGN.md 6c]: a pair whose members are exactly those of a pair of the head (a
// swapped-in exercise standing for the slot it replaced, so it takes that slot's partners and source) keeps that
// pair's source; any other pair is one the user formed or whose partners the user changed (`user`); a slot outside
// every pair is `plan`.
function regroupSupersets(session, placed, bx, cx, headSlots) {
  const labels = new Map();
  const raw = placed.map((p) => {
    if (p.created) return p.entry.c === null ? null : labelOf('c', cx[p.entry.c]?.supersetId);
    if (p.entry === null) return labelOf('s', p.slot.supersetGroup);
    if (p.entry.c !== null) return labelOf('c', cx[p.entry.c]?.supersetId);
    return labelOf('b', bx[p.entry.b]?.supersetId);
  });
  const size = new Map();
  for (const label of raw) if (label !== null) size.set(label, (size.get(label) ?? 0) + 1);
  placed.forEach((p, i) => {
    const label = raw[i];
    if (label === null || size.get(label) < 2) {
      p.slot.supersetGroup = null;
      return;
    }
    if (!labels.has(label)) labels.set(label, labels.size);
    p.slot.supersetGroup = labels.get(label);
  });
  const headPairs = new Map();
  for (const s of arrayOf(headSlots)) {
    if (!Number.isInteger(s?.supersetGroup)) continue;
    if (!headPairs.has(s.supersetGroup)) headPairs.set(s.supersetGroup, { keys: [], source: s.supersetSource ?? 'plan' });
    headPairs.get(s.supersetGroup).keys.push(s.key);
  }
  const sourceOf = new Map([...headPairs.values()].map((g) => [[...g.keys].sort().join(','), g.source]));
  const pairs = new Map();
  for (const p of placed) {
    if (!Number.isInteger(p.slot.supersetGroup)) {
      p.slot.supersetSource = 'plan';
      continue;
    }
    if (!pairs.has(p.slot.supersetGroup)) pairs.set(p.slot.supersetGroup, []);
    pairs.get(p.slot.supersetGroup).push(p);
  }
  for (const members of pairs.values()) {
    const id = members.map((p) => p.created?.replaces ?? p.slot.key).sort().join(',');
    const source = sourceOf.get(id) ?? 'user';
    for (const p of members) p.slot.supersetSource = source;
  }
  session.slots = placed.map((p) => p.slot);
}

function labelOf(prefix, id) {
  return id === null || id === undefined ? null : `${prefix}${id}`;
}

function acknowledged(C, placed) {
  const copy = structuredClone(C);
  const slotOfC = new Map();
  for (const p of placed) {
    if (p.entry !== null && p.entry.c !== null && p.entry.c !== undefined) slotOfC.set(p.entry.c, p.slot.managed === false ? null : p.slot.key);
  }
  copy.exercises = arrayOf(copy.exercises).map((e, j) => ({ ...e, trackKey: slotOfC.get(j) ?? null }));
  delete copy.nonIntegral;
  return copy;
}

// The second matching pass [SYN 2.3.3 step 6, E7]: the managed slots this run created from kept swaps and additions
// (`newSlots`, in routine order) receive the sets `pendingOf` left to it, each workout's exercise once. A kept swap or
// addition receives the sets the user did with it in its own session: an exercise of a workout done as a session goes
// to that session's new slot of its template first, and only an exercise no exposure covers goes to another session's
// (the first in routine order). An exercise the first pass gave another slot by exercise (`exposure`) moves to its
// session's new slot while that exposure is open, so the workout keeps one exposure per template and the kept swap's
// track, not the other slot's, counts it (Stage 6 finding P4F-03); one a decision consumed stays with it (I1).
function secondPass(out, newSlots, pending) {
  const rt = out.runtime;
  for (const p of pending) {
    const claimed = typeof p.exposure === 'string';
    const fits = newSlots.filter((c) => c.templateId === p.templateId && (!claimed || c.session === p.session));
    const created = fits.find((c) => c.session === p.session) ?? fits[0];
    if (created === undefined) continue;
    const key = `${p.workoutId}@${created.slotKey}`;
    if (Object.hasOwn(rt.exposures, key)) continue;
    let source = p;
    if (claimed) {
      const held = rt.exposures[p.exposure];
      if (!isObject(held) || held.workoutId !== p.workoutId || (held.decisionId ?? null) !== null) continue;
      source = held;
      delete rt.exposures[p.exposure];
    } else {
      const taken = Object.values(rt.exposures).some((e) => isObject(e) && e.workoutId === p.workoutId && out.prescription.tracks[e.trackId]?.templateId === created.templateId);
      if (taken) continue;
    }
    rt.exposures[key] = {
      workoutId: p.workoutId,
      slotKey: created.slotKey,
      trackId: created.trackId,
      matchedBy: 'exercise',
      startTime: source.startTime ?? p.startTime,
      sets: structuredClone(arrayOf(source.sets)),
      extras: structuredClone(arrayOf(source.extras)),
      droppedSets: source.droppedSets ?? 0,
      possiblePlaceholder: false,
      decisionId: null,
    };
    const L = rt.ledger[p.workoutId];
    if (isObject(L)) {
      L.exposureKeys = [...new Set([...arrayOf(L.exposureKeys).filter((k) => !claimed || k !== p.exposure), key])];
      if (L.status === 'ignored') {
        L.status = 'matched';
        L.matchedVersion = Number.isInteger(p.version) ? p.version : L.matchedVersion ?? null;
      }
    }
  }
}

function retireIfUnused(ctx, trackId, slotKey) {
  const track = ctx.out.prescription.tracks?.[trackId];
  if (!isObject(track)) return;
  if (slotKey !== null) track.slots = arrayOf(track.slots).filter((k) => k !== slotKey);
  const stillUsed = ctx.out.prescription.sessions.some((s) => s.status === 'active' && arrayOf(s.slots).some((x) => x.trackId === trackId && x.managed !== false));
  if (stillUsed || track.state === 'RETIRED') return;
  track.state = 'RETIRED';
  track.stateSince = ctx.nextVersion;
  track.pending = null;
}

function slotKeyAllocator(plan, sessionKey) {
  let max = -1;
  const see = (key) => {
    const m = SLOT_INDEX.exec(String(key));
    if (m && m[1] === sessionKey) max = Math.max(max, Number(m[2]));
  };
  for (const s of arrayOf(plan.prescription?.sessions)) for (const slot of arrayOf(s.slots)) see(slot.key);
  for (const track of Object.values(plan.prescription?.tracks ?? {})) for (const key of arrayOf(track?.slots)) see(key);
  for (const k of Object.keys(plan.runtime?.exposures ?? {})) see(k.slice(k.lastIndexOf('@') + 1));
  for (const L of Object.values(plan.runtime?.ledger ?? {})) {
    for (const k of [...arrayOf(L?.exposureKeys), ...Object.keys(L?.detached ?? {})]) see(k.slice(k.lastIndexOf('@') + 1));
  }
  for (const pushed of Object.values(plan.runtime?.pushed ?? {})) {
    for (const key of Object.keys(pushed?.generatedLines ?? {})) see(key);
    for (const e of arrayOf(pushed?.baseline?.exercises)) if (typeof e?.trackKey === 'string') see(e.trackKey);
  }
  return () => {
    max += 1;
    return `${sessionKey}${max}`;
  };
}

function nextTrackId(out, templateId) {
  let n = 0;
  const see = (id) => {
    const m = TRACK_ID.exec(String(id));
    if (m && m[1] === templateId) n = Math.max(n, Number(m[2]));
  };
  for (const id of Object.keys(out.prescription?.tracks ?? {})) see(id);
  for (const D of Object.values(out.runtime?.decisions ?? {})) see(D?.trackId);
  return `tr-${templateId}-${n + 1}`;
}

// Slot keys for the baseline's exercises: their `trackKey`, or, for an exercise stored with a null key (an unmanaged
// exercise, [SYN 4.1]), the session's unmanaged slot of that template that no baseline key names, in order.
function unmanagedKeys(bx, session, baselineKeys) {
  const loose = arrayOf(session.slots).filter((s) => s?.managed === false && !baselineKeys.has(s.key));
  const claimed = new Set();
  const byIndex = new Map();
  bx.forEach((e, i) => {
    if (typeof e?.trackKey === 'string') return;
    const slot = loose.find((s) => !claimed.has(s.key) && s.templateId === e?.templateId);
    if (!slot) return;
    claimed.add(slot.key);
    byIndex.set(i, slot.key);
  });
  return { keyOf: (i) => (typeof bx[i]?.trackKey === 'string' ? bx[i].trackKey : byIndex.get(i) ?? null), claimed };
}

// ---------------------------------------------------------------------------------------------------------------
// Phase 4: the exercise-note merge [SYN 2.3.8]

/**
 * The note merge of phase 4 [SYN 2.3.8, 2.5 steps 3 and 6; DESIGN.md 4.13, 10.5]: this run's note-step lines merged
 * into Hevy's current note of every managed exercise of each routine the run settles (rebase status `resolved` or
 * `recreate`), through DESIGN.md 4.18's `mergeNote`, whose questions (`note-line`, `note-cleared`, `note-safety`) get
 * routine-scoped ids of 2.3.10 (`questionId` over the kind, the routine, `<slot>:<label question>` and `C`); and the
 * `session-note` question for an `unexplained` routine this run writes. The render is the note step's (DESIGN.md
 * 10.1, 10.6: the preview renders every managed note and places the STOP line); this function decides only what is
 * written and what the commit stores.
 *
 * Per managed slot: `last` is the stored lines (`runtime.pushed[<session>].generatedLines`); for a slot swapped in
 * this run (in the app, or by the progression's own swap) the replaced slot's lines with every label refreshable, and
 * for an addition none. Hevy's note is the one `C` holds for the slot (mapped by the rebase's acknowledged state, or
 * by the prescription for a routine written in the plan's version); an exercise `C` lacks (put back, or a recreated
 * routine) is merged against the baseline's note, so the user's lines in it survive. A note in the user's mode merges
 * only its safety lines (the STOP line placed after the user's text, or taken away); an unmanaged exercise is never
 * touched (the payload builder removes our intact STOP line from its note, 2.5 step 4). A note whose refresh the hard
 * cap skips (`written[session][slot].capped`, DESIGN.md 4.18 `NoteWritten`, the measure the preview records and the
 * validator gets; measured here the same way when `written` does not name the note) is sent as Hevy holds it: nothing
 * of ours is added to it or changed in it, our intact STOP line is removed only when `placeStopLine` moved it to
 * another note, no question is raised for it, the commit keeps the stored line of every label still intact in Hevy
 * and stores this run's line only for a label the user edited or deleted, and `skipped` lists the labels whose new
 * lines were not written (the preview warning `NOTE_REFRESH_SKIPPED`, DESIGN.md 5.3). Everywhere else the commit
 * stores, per label, this run's line, whether or not the merge wrote it (E11f, E11i to k).
 *
 * A routine with an open note question, a safety line answered "Not now" or `session-note` answered "Skip session" is
 * skipped (`status: "skipped"`): nothing of it is written, its stored lines stay. "Leave it empty" sets the slot's
 * note mode to the user's (`noteModes`); the note step then renders the routine again with that mode, so the STOP
 * line can move to another note, and calls this function once more. "Paste my note" (its text in the answers file's
 * `freeText` under the question id) keeps the pasted lines that are not a pushed routine-note line as the session's
 * `userRoutineLines` (DESIGN.md 10.3).
 * @param {object} plan the candidate plan: its final sessions and slots, and the head's `runtime.pushed`
 * @param {object} report this run's `reconcile(...)`
 * @param {object} rebased this run's `rebase(...)`
 * @param {{lines: Record<string, Record<string, Record<string, string>>>, refreshable?: Record<string, Record<string,
 *   string[]>>, writes?: string[], answers?: object, rules: {get(key: string): any},
 *   written?: Record<string, Record<string, {capped: boolean, hasStop: boolean, withStop: number}>> | Map<string,
 *   Map<string, object>>}} x `lines[session][slot]`: the
 *   note step's lines of every managed slot of each routine it rendered, as they will be written (DO, HOW, PROGRESS,
 *   SWAP, and STOP on the slot `placeStopLine` names; a slot in the user's mode has only the STOP line when it carries
 *   it); a routine `lines` does not name is not merged and keeps its stored lines;
 *   `refreshable[session][slot]`: HOW or SWAP where a trigger of DESIGN.md 10.6 renders it again (DO and PROGRESS are
 *   always refreshable, `notes.refreshableLabels`); `writes`: the sessions this run writes (`needWrite`, 2.5 step 5);
 *   `answers`: the `answers/1` file; `written`: the preview's `NoteWritten` of every managed note (4.18 `noteWritten`)
 * @returns {{sessions: Record<string, {status: 'merged' | 'skipped', notes: Record<string, {note: string | null,
 *   status: string, hardCap: boolean, skipped?: string[]}>, generatedLines: Record<string, Record<string, string>>,
 *   noteModes: Record<string, 'user'>, userRoutineLines: string[] | null, questions: string[]}>,
 *   questions: Question[]}} `notes[slot].note` is the exercise note to write (null leaves it empty; `hardCap` with
 *   `skipped` for a note the cap sends as Hevy holds it), `generatedLines` what the commit stores for a merged routine;
 *   `questions` are in asking order
 * @throws {TypeError} when `x.lines` or the rules are missing, or a managed slot in the generated mode of a routine
 *   `lines` names has no lines
 */
export function mergeNotes(plan, report, rebased, x) {
  if (!isObject(x?.lines) || typeof x?.rules?.get !== 'function') throw new TypeError('mergeNotes needs {lines, rules} from the note step.');
  const R = x.rules;
  const env = {
    refreshableLabels: arrayOf(R.get('notes.refreshableLabels')),
    safetyLabels: arrayOf(R.get('notes.safetyLabels')),
    hardCap: R.get('notes.hardCapChars'),
    given: givenAnswers(x.answers),
    freeText: isObject(x.answers?.freeText) ? x.answers.freeText : {},
  };
  const writes = new Set(arrayOf(x.writes));
  const sessions = {};
  const questions = [];
  for (const status of arrayOf(rebased?.routines)) {
    if (status?.status !== 'resolved' && status?.status !== 'recreate') continue;
    const session = arrayOf(plan?.prescription?.sessions).find((s) => s?.key === status.session && s.status !== 'retired');
    const rr = arrayOf(report?.routines).find((r) => r.session === status.session);
    if (!isObject(session) || !isObject(rr) || !isObject(x.lines[session.key])) continue;
    const merged = mergeSessionNotes(plan, session, rr, status, rebased, x, env, writes.has(session.key));
    sessions[session.key] = merged.result;
    questions.push(...merged.questions);
  }
  questions.sort((a, b) => QUESTION_ORDER.indexOf(a.kind) - QUESTION_ORDER.indexOf(b.kind));
  return { sessions, questions };
}

function givenAnswers(answers) {
  if (!isObject(answers)) return {};
  return { ...(isObject(answers.answers) ? answers.answers : {}), ...(isObject(answers.reconcile) ? answers.reconcile : {}) };
}

function mergeSessionNotes(plan, session, rr, status, rebased, x, env, writing) {
  const key = session.key;
  const pushed = plan.runtime?.pushed?.[key] ?? {};
  const stored = isObject(pushed.generatedLines) ? pushed.generatedLines : {};
  const C = status.status === 'recreate' ? null : (isObject(rr.current) ? rr.current : null);
  const routineId = rr.routineId ?? null;
  const hevyNote = hevyNotes(plan, session, C, status, x.rules);
  const baselineNote = new Map(arrayOf(pushed.baseline?.exercises).filter((e) => typeof e?.trackKey === 'string').map((e) => [e.trackKey, e.note ?? null]));
  const created = new Set(arrayOf(rebased?.adoptedSlots));
  const replacedOf = replacedSlots(plan, rebased, key);
  const scoped = (slotKey, local) => questionId({ kind: local.split(':')[0], routineId, itemKeys: [`${slotKey}:${local}`], current: C });
  const result = { status: 'merged', notes: {}, generatedLines: {}, noteModes: {}, userRoutineLines: null, questions: [] };
  const asked = [];
  let skip = false;

  const managed = arrayOf(session.slots).filter((s) => isObject(s) && s.managed !== false);
  const kept = managed.filter((s) => s.noteMode !== 'user' && !created.has(s.key) && !replacedOf.has(s.key) && hevyNote.has(s.key) && Object.keys(linesRecord(stored[s.key])).length > 0);
  const routineCleared = kept.length > 0 && kept.every((s) => normText(hevyNote.get(s.key)) === null);
  const sessionStop = managed.map((s) => linesRecord(x.lines?.[key]?.[s.key])[STOP_LABEL]).find((line) => typeof line === 'string') ?? null;

  for (const slot of managed) {
    if (slot.noteMode !== 'user' && !isObject(x.lines?.[key]?.[slot.key])) {
      throw new TypeError(`mergeNotes needs the note step's lines of slot ${slot.key} (session ${key}); without them the merge would drop the plan's lines from its note.`);
    }
    const next = linesRecord(x.lines?.[key]?.[slot.key]);
    const replaced = replacedOf.get(slot.key) ?? null;
    const fresh = created.has(slot.key) || replaced !== null;
    const inHevy = hevyNote.has(slot.key) || (replaced !== null && hevyNote.has(replaced));
    const current = hevyNote.has(slot.key) ? hevyNote.get(slot.key) : replaced !== null && hevyNote.has(replaced) ? hevyNote.get(replaced) : baselineNote.get(slot.key) ?? null;
    let last = fresh ? linesRecord(replaced !== null ? stored[replaced] : null) : linesRecord(stored[slot.key]);
    if (fresh && normText(current) === null) last = {};
    const userMode = slot.noteMode === 'user';
    if (userMode) last = Object.fromEntries(Object.entries(last).filter(([label]) => env.safetyLabels.includes(label)));
    const refreshable = fresh ? Object.keys(next) : [...new Set([...env.refreshableLabels, ...arrayOf(x.refreshable?.[key]?.[slot.key])])];
    const locals = ['note-cleared', ...new Set([...Object.keys(last), ...Object.keys(next)].flatMap((label) => [`note-line:${label}`, `note-safety:${label}`]))];
    const answers = {};
    for (const local of locals) {
      const a = env.given[scoped(slot.key, local)];
      if (typeof a === 'string') answers[local] = a;
    }
    const merging = inHevy || !fresh ? current : null;
    const slotRefreshable = userMode ? [] : refreshable;
    const sendCapped = () => {
      const sent = cappedNote(merging, last, next, slotRefreshable, env.safetyLabels);
      result.notes[slot.key] = { note: sent.note, status: 'hard-cap', hardCap: true, skipped: sent.skipped };
      result.generatedLines[slot.key] = sent.lines;
    };
    const measure = writtenOf(x.written, key, slot.key);
    const capped = normText(merging) !== null && (measure !== null
      ? measure.capped === true
      : measuredCap({ last, current: merging, next, refreshable: slotRefreshable, answers, userMode, stop: sessionStop }, env, x.rules));
    if (capped) {
      sendCapped();
      continue;
    }
    let m;
    if (userMode && normText(current) === null && Object.keys(last).length > 0) {
      m = userModeCleared(last, next, answers, env);
    } else {
      m = mergeNote({ last, current: merging, next, refreshable: slotRefreshable, safetyLabels: env.safetyLabels, answers, routineCleared });
    }
    for (const q of m.questions) asked.push(noteQuestion(q, slot.key, session.key, routineId, C, scoped));
    if (m.status === 'asked') {
      skip = true;
      continue;
    }
    if (m.status === 'cleared') {
      if (m.questions.length > 0) {
        skip = true;
        continue;
      }
      result.noteModes[slot.key] = 'user';
      result.notes[slot.key] = { note: null, status: 'cleared', hardCap: false };
      result.generatedLines[slot.key] = next;
      continue;
    }
    // Only lines that put the STOP line where it takes the note over the cap, which `placeStopLine` given `written`
    // never does, can bring a note not capped by its measure past the cap: nothing over the cap is ever sent.
    if (typeof m.note === 'string' && typeof env.hardCap === 'number' && m.note.length > env.hardCap && normText(merging) !== null) {
      sendCapped();
      continue;
    }
    result.notes[slot.key] = { note: m.note ?? null, status: m.status, hardCap: false };
    result.generatedLines[slot.key] = next;
  }

  if (rr.unexplained === true && writing) {
    const q = sessionNoteQuestion(session.key, routineId, C);
    const answer = env.given[q.id];
    const pasted = typeof env.freeText[q.id] === 'string' ? env.freeText[q.id] : null;
    if (answer === OPTIONS.skipSession.id) skip = true;
    else if (answer === OPTIONS.pasteNote.id && pasted !== null) result.userRoutineLines = pastedLines(pasted, pushed);
    else if (answer !== OPTIONS.resendNote.id) {
      asked.push(q);
      skip = true;
    }
  }
  result.questions = asked.map((q) => q.id);
  if (skip) return { result: { status: 'skipped', notes: {}, generatedLines: {}, noteModes: {}, userRoutineLines: null, questions: result.questions }, questions: asked };
  return { result, questions: asked };
}

// Hevy's note of each managed slot of the routine: through the rebase's acknowledged state (`C` with slot keys), or,
// for a routine written in the plan's own version, by aligning `C` with the prescription.
function hevyNotes(plan, session, C, status, rules) {
  const out = new Map();
  if (!isObject(C)) return out;
  const cx = arrayOf(C.exercises);
  const ack = arrayOf(status?.acknowledge?.exercises);
  if (ack.length === cx.length && ack.length > 0) {
    ack.forEach((e, j) => {
      if (typeof e?.trackKey === 'string' && !out.has(e.trackKey)) out.set(e.trackKey, cx[j]?.note ?? null);
    });
    return out;
  }
  const planned = arrayOf(plannedRoutine(plan, session, { rules }).exercises);
  const { refKeys, otherKeys } = assignKeys(planned, cx);
  otherKeys.forEach((k, j) => {
    const i = refKeys.indexOf(k);
    const slotKey = i < 0 ? null : planned[i].trackKey;
    if (typeof slotKey === 'string' && !out.has(slotKey)) out.set(slotKey, cx[j]?.note ?? null);
  });
  return out;
}

// Slots that replace another in this run: an app swap the rebase adopted (`replaces`), or the progression's own swap
// (its `SWAP` changelog item names the old slot and the new one).
function replacedSlots(plan, rebased, sessionKey) {
  const out = new Map();
  for (const a of arrayOf(rebased?.adopted)) {
    if (a?.scope?.session === sessionKey && typeof a.replaces === 'string' && typeof a.scope.slot === 'string' && a.unmanaged !== true) out.set(a.scope.slot, a.replaces);
  }
  for (const c of arrayOf(plan?.changelog)) {
    if (c?.kind === 'SWAP' && c.scope?.session === sessionKey && typeof c.scope.newSlot === 'string' && typeof c.scope.slot === 'string') out.set(c.scope.newSlot, c.scope.slot);
  }
  return out;
}

// A note in the user's mode that the user emptied while it carried our safety line: the line was deleted with it, so
// `note-safety` asks ("Restore line", "Not now"); with no safety line in `next` there is nothing of ours to write.
function userModeCleared(last, next, answers, env) {
  const missing = Object.keys(last).filter((label) => env.safetyLabels.includes(label) && next[label] !== undefined);
  const written = Object.values(next);
  if (missing.length === 0) return { status: written.length > 0 ? 'refreshed' : 'unchanged', note: written.length > 0 ? written.join('\n') : null, questions: [] };
  if (missing.some((label) => answers[`note-safety:${label}`] === SAFETY_LINE.notNow)) return { status: 'asked', note: null, questions: [] };
  const open = missing.filter((label) => answers[`note-safety:${label}`] !== SAFETY_LINE.restore);
  if (open.length > 0) return { status: 'asked', note: null, questions: open.map((label) => safetyLineQuestion(label, next[label])) };
  return { status: 'refreshed', note: missing.map((label) => next[label]).join('\n'), questions: [] };
}

// The `note-safety` question of DESIGN.md 4.18's merge, for the one case the merge cannot see as a deleted line (a
// note in the user's mode that is now empty); the same option ids, so one answer form serves both.
function safetyLineQuestion(label, planned) {
  return {
    id: `note-safety:${label}`,
    kind: 'note-safety',
    header: HEADERS['note-safety'],
    label,
    text: `The ${label} line (the pain rule) is missing from this exercise's note. It stays on one exercise of every session for your safety.`,
    planned,
    options: [
      { id: SAFETY_LINE.restore, label: 'Restore line', description: 'The pain-rule line is written again where it fits.' },
      { id: SAFETY_LINE.notNow, label: 'Not now', description: 'This session is not updated this time, and you are asked again next time.' },
    ],
    recommended: SAFETY_LINE.restore,
  };
}

// A note whose refresh the hard cap skips [SYN 2.3.8; DESIGN.md 4.18, C14]: Hevy's text is sent as it is, apart from our
// intact safety line, which leaves the note when the note step placed it on another one (it is never added here). The
// commit keeps the stored line of every label still intact in Hevy, stores this run's line for a label whose line is
// the user's (edited or deleted in the app), and stores nothing for a label that moved away or that this run would have
// added; `skipped` lists, in the note step's order, the labels whose new lines were not written.
function cappedNote(current, last, next, refreshable, safetyLabels) {
  const lines = (normText(current) ?? '').split('\n');
  const removed = new Set();
  for (const label of safetyLabels) {
    if (next[label] !== undefined || typeof last[label] !== 'string') continue;
    const at = lines.indexOf(normText(last[label]));
    if (at >= 0) {
      lines.splice(at, 1);
      removed.add(label);
    }
  }
  const present = new Set(lines);
  const kept = {};
  const skipped = [];
  for (const label of new Set([...Object.keys(next), ...Object.keys(last)])) {
    if (removed.has(label)) continue;
    const stored = typeof last[label] === 'string' ? normText(last[label]) : null;
    const line = typeof next[label] === 'string' ? normText(next[label]) : null;
    if (stored !== null && present.has(stored)) {
      kept[label] = last[label];
      if (line !== null && line !== stored && (refreshable.includes(label) || safetyLabels.includes(label))) skipped.push(label);
    } else if (stored !== null) {
      if (line !== null) kept[label] = next[label];
    } else if (line !== null && present.has(line)) {
      kept[label] = next[label];
    } else if (line !== null) {
      skipped.push(label);
    }
  }
  return { note: normText(lines.join('\n')), lines: kept, skipped };
}

// The preview's `NoteWritten` of one note (DESIGN.md 4.18), from a Record or a Map by session and slot; null when absent.
function writtenOf(written, sessionKey, slotKey) {
  const forSession = written instanceof Map ? written.get(sessionKey) : isObject(written) ? written[sessionKey] : undefined;
  const w = forSession instanceof Map ? forSession.get(slotKey) : isObject(forSession) ? forSession[slotKey] : undefined;
  return isObject(w) && typeof w.capped === 'boolean' ? w : null;
}

// `NoteWritten.capped` for a note the caller gave no measure of: 4.18's `noteWritten` on this run's lines without the
// STOP line (our intact copy kept where it is, none added), with the session's STOP line as written; without any STOP
// line, the merge of this run's lines alone against `notes.hardCapChars`.
function measuredCap(n, env, rules) {
  const stop = typeof n.next[STOP_LABEL] === 'string' ? n.next[STOP_LABEL] : n.stop ?? (typeof n.last[STOP_LABEL] === 'string' ? n.last[STOP_LABEL] : null);
  if (stop === null) {
    const m = mergeNote({ last: n.last, current: n.current, next: n.next, refreshable: n.refreshable, safetyLabels: env.safetyLabels, answers: n.answers });
    return typeof m.note === 'string' && typeof env.hardCap === 'number' && m.note.length > env.hardCap;
  }
  const without = Object.fromEntries(Object.entries(n.next).filter(([label]) => label !== STOP_LABEL));
  const next = n.userMode ? null : { without, with: { ...n.next, [STOP_LABEL]: stop } };
  return noteWritten({ last: n.last, current: n.current, next, stop, refreshable: n.refreshable, safetyLabels: env.safetyLabels, answers: n.answers }, rules).capped;
}

function noteQuestion(q, slotKey, sessionKey, routineId, C, scoped) {
  return {
    id: scoped(slotKey, q.id),
    kind: q.kind,
    header: q.header ?? HEADERS[q.kind],
    text: q.text,
    options: arrayOf(q.options).map((o) => ({ ...o })),
    recommended: q.recommended ?? q.options?.[0]?.id ?? null,
    session: sessionKey,
    routineId,
    sessions: [sessionKey],
    items: [`${slotKey}:${q.id}`],
    slot: slotKey,
    ...(q.label !== undefined ? { label: q.label } : {}),
    ...(q.yours !== undefined ? { yours: q.yours } : {}),
    ...(q.planned !== undefined ? { planned: q.planned } : {}),
  };
}

function sessionNoteQuestion(sessionKey, routineId, C) {
  return makeQuestion('session-note', {
    session: sessionKey,
    routineId,
    items: ['session-note'],
    current: C,
    text: `Session ${sessionKey}'s routine changed in Hevy in a way the plan cannot read, most likely its session note. Writing the session now replaces that note.`,
    options: [OPTIONS.resendNote, OPTIONS.skipSession, OPTIONS.pasteNote],
  });
}

// The user's lines of a pasted routine note: every line that is not one of the pushed routine-note lines.
function pastedLines(text, pushed) {
  const ours = new Set(arrayOf(pushed?.routineNoteLines).map((l) => normText(typeof l === 'string' ? l : null)).filter((l) => l !== null));
  return (normText(text) ?? '').split('\n').filter((line) => line !== '' && !ours.has(line));
}

function linesRecord(value) {
  if (!isObject(value)) return {};
  return Object.fromEntries(Object.entries(value).filter(([, line]) => typeof line === 'string'));
}

// ---------------------------------------------------------------------------------------------------------------
// Phase 4: the validator's questions [SYN 2.3.10, 2.5 step 2]

/**
 * The phase-4 `validator` and `injury-check` questions [SYN 2.3.10, 2.5 step 2; DESIGN.md 4.13, section 9 "At
 * recalculation", 8.11] from the validator's findings on the candidate. A blocking finding (a `block`, or a `decision`
 * no accepted decision relaxes) is asked about when this run's adopted app edits cause it (an adopted edit of
 * `rebased.adopted` on its slot, pair or track, a reorder that changed a neighbour of a slot it names, an adopted set
 * count, range or values of a track that one of its slots holds, whichever session the edit was made in (6c: a track
 * that slots of several sessions share holds one prescription; after the rebase that is so only for slots the user
 * edited alike, since `finishTrackEdits` moves the slots of an edit the track's other slots do not share to a track of
 * their own, Stage 6 finding P2 N2), for a session-wide finding any adopted edit of its
 * session's slots or of a track the session holds, and for a finding of the whole week (a muscle's weekly sets, a
 * group, a balance) an adopted set count, swap or addition that can move it: a raised count or an addition only past a
 * ceiling, a lowered count only under a floor or to zero, and with `x.volume` only an exercise that credits the
 * muscle; an adopted edit of weights alone, a load or an assistance, causes only a finding whose check reads the load,
 * `LOAD_CODES`, never C5's time: Stage 6 finding p9 C-01), or when it is about a value the user set in an earlier run
 * that no diff item of this run raised: a rest with `restSource` `user` (C16) or a pair with `supersetSource` `user`
 * (C17). Any other finding is not this function's (the note step's C14 and C26, C20, or the head's own values, which
 * the progression's re-fit already handles).
 *
 * One question per value, listing every code it fails: the findings an adopted edit causes are grouped by the diff
 * items that cause them (`itemKeys` those items' ids), one question per routine those items are in, so a finding an
 * edit causes in another session is asked in the edit's routine and names that session; the findings of an earlier
 * value are grouped by their scope (`itemKeys` the sorted `code + ":" + canonical(scope)` strings). Its options follow
 * the strictest class among its codes: a safety code (C2, C3, C19), or a finding of the medical prescription whatever
 * its code (D-052: a `medical_*` problem, C18's `REP_SCHEME` on heavy low reps under a medical reason), "Put plan's
 * back" then "Drop it", its text giving the medical reason in plain words (`medicalReason`, the candidate's
 * `profile'`; C3's and C19's health side in the same words, `healthText`); any other code that cannot be kept "Put
 * plan's back" then "Keep mine unmanaged" ("Drop it" when the exercise is already unmanaged); C17's `SUPERSET_HEAVY`
 * "Put plan's back" then "Keep my change"; only
 * `REST_OUTSIDE_RANGE`, `SUPERSET_COMPETING`, `SUPERSET_DECLINED` and C5's `CAP_TOO_SHORT` while the session's estimate stays within the
 * user's cap itself (or an accepted `CAP_OVERRIDE`; past only the margin the plan keeps for its own estimate, as the
 * validator's `decisionFor` reads it; Stage 6 finding P2-04) "Keep my change" then "Put plan's back", except that "Put
 * plan's back" comes first for `SUPERSET_DECLINED` when this run's check-in declined supersets
 * (`x.profileChanges.supersets` `no`, else the candidate's `profile.supersets` `no` where the head's, `rebased.plan`,
 * is not); `CAP_TOO_SHORT` past the cap itself cannot be kept. A question that offers "Keep my change" lists each
 * finding that measures an amount with the `value` its accepted decision records (`decisionFor`: C5's estimate in
 * seconds), and its text gives C5's numbers (the estimate, the time the plan allows, the cap). For the last managed
 * exercise of a session "Not now" replaces "Drop it" and "Keep mine unmanaged". A slot outside the database that is not cleared for every reported region (C2's
 * `INJURY_NOT_CLEARED`) gets one `injury-check` naming those regions, `itemKeys` the one string `"INJURY_CHECK:" +
 * canonical({regions, slot})`: "Doesn't bother it", "Put plan's back" when this run's app swap replaced a plan exercise
 * there, and "Drop it" (or "Not now"). Ids follow 2.3.10's rule over the session's routine and `C` (`questionId`).
 * A finding of a track (`{trackId}`, as C18's) is the question's about the slots of that track in the session of the
 * adopted edit that causes it, and the text names the exercise (`nameOf`): the title Hevy gave an exercise swapped in
 * or added this run, else the slot's database entry or its template in the synced catalog, read from `x.volume`. The
 * text says what the user did (`subjectOf`): each exercise changed, by name, the superset formed or split, the new
 * exercise order; "superset" only for an adopted pairing (Stage 6 finding p9 C-02). `x.price`, the caller's trial of
 * 2.22 step 5, prices "Put plan's back" on an earlier value: when it says the session would then be reshaped to fit,
 * the question and the option say so (progression design edge case 79).
 * Pure: inputs are never modified.
 * @param {object} plan the candidate the validator checked (its `profile'` and final sessions)
 * @param {object} report this run's `reconcile(...)`
 * @param {object} rebased this run's `rebase(...)`
 * @param {object[] | {findings: object[]}} findings `validatePlan`'s findings (section 9's
 *   `{code, severity, scope, params, accepted}`), or its result
 * @param {{price?: (value: {session: string, slots: string[], codes: string[], findings: {code: string, scope:
 *   object}[], kind: 'rest' | 'pair'}) => boolean | {reshaped: boolean} | null, profileChanges?: object, volume?:
 *   {db: object, taxonomy: object, rules: object, resolution?: object, links?: object, catalog?: object}}} [x]
 *   `volume`: the context of 4.9's `vectorFor`, as the validator counts the week with it; its `db`, `resolution` and
 *   `catalog` also name a plan exercise in a question's text
 * @returns {Question[]} in asking order: `validator`, then `injury-check`, each by session and slot
 */
export function validatorQuestions(plan, report, rebased, findings, x = {}) {
  const list = (Array.isArray(findings) ? findings : arrayOf(findings?.findings)).filter(askedFinding);
  const sessions = activeSessions(plan);
  const adopted = arrayOf(rebased?.adopted).filter(isObject);
  const env = {
    plan,
    report,
    adopted,
    price: typeof x?.price === 'function' ? x.price : null,
    declinedNow: isObject(x?.profileChanges) && Object.hasOwn(x.profileChanges, 'supersets')
      ? x.profileChanges.supersets === 'no'
      : plan?.profile?.supersets === 'no' && rebased?.plan?.profile?.supersets !== 'no',
    medical: medicalReason(plan?.profile),
    names: isObject(x?.volume) ? x.volume : null,
  };
  const causes = { plan, sessions, adopted, volume: isObject(x?.volume) ? x.volume : null, items: reportItems(report) };
  const values = new Map();
  const checks = new Map();
  for (const f of list) {
    if (f.code === INJURY_CODE) {
      const session = findingSession(f, sessions, adopted);
      const slot = arrayOf(session?.slots).find((s) => s?.key === f.scope.slot);
      if (!isObject(slot)) continue;
      const key = `${session.key}|${slot.key}`;
      const at = checks.get(key) ?? { session, slot, regions: new Set() };
      for (const region of notClearedRegions(f, slot, plan)) at.regions.add(region);
      checks.set(key, at);
      continue;
    }
    for (const value of findingValues(f, causes)) {
      const at = values.get(value.key) ?? { ...value, findings: [], slots: new Set() };
      at.findings.push(f);
      for (const k of value.slots) at.slots.add(k);
      values.set(value.key, at);
    }
  }
  const questions = [
    ...[...values.values()].map((v) => validatorQuestion(v, env)),
    ...[...checks.values()].filter((c) => c.regions.size > 0).map((c) => injuryQuestion(c, env)),
  ];
  const sessionIndex = (key) => sessions.findIndex((s) => s.key === key);
  const slotIndex = (q) => Math.min(...arrayOf(q.slots).map((k) => arrayOf(sessions[sessionIndex(q.session)]?.slots).findIndex((s) => s?.key === k)).filter((i) => i >= 0), Infinity);
  return questions.sort((a, b) => QUESTION_ORDER.indexOf(a.kind) - QUESTION_ORDER.indexOf(b.kind)
    || sessionIndex(a.session) - sessionIndex(b.session)
    || slotIndex(a) - slotIndex(b)
    || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

function askedFinding(f) {
  if (!isObject(f) || typeof f.code !== 'string' || !isObject(f.scope) || NOT_ASKED_CODES.has(f.code)) return false;
  return f.severity === 'block' || (f.severity === 'decision' && f.accepted !== true);
}

// The session a finding is about: its scope's session, else (a track-scoped finding) the session of an adopted edit of
// that track, else the first active session holding it.
function findingSession(f, sessions, adopted) {
  const byKey = (key) => sessions.find((s) => s.key === key) ?? null;
  if (typeof f.scope.session === 'string') return byKey(f.scope.session);
  if (typeof f.scope.trackId !== 'string') return null;
  const source = adopted.find((a) => a.scope?.trackId === f.scope.trackId && typeof a.scope?.session === 'string');
  if (source) return byKey(source.scope.session);
  return sessions.find((s) => arrayOf(s.slots).some((slot) => slot?.trackId === f.scope.trackId)) ?? null;
}

// The values a finding is about: the adopted edits of this run that cause it, one value per session they were made in
// (its slots are the finding's own in that session, else the edits'), or an earlier value of the user's; none when it
// is neither.
function findingValues(f, c) {
  const sources = c.adopted.filter((a) => typeof a.scope?.session === 'string' && editCauses(a, f, c));
  if (sources.length > 0) {
    return c.sessions.filter((s) => sources.some((a) => a.scope.session === s.key)).map((session) => {
      const own = sources.filter((a) => a.scope.session === session.key);
      const itemKeys = [...new Set(own.flatMap(sourceItems))].sort();
      const named = f.scope.session === session.key || (typeof f.scope.session !== 'string' && typeof f.scope.trackId === 'string');
      const slots = named ? findingSlots(f.scope, session) : null;
      return { key: `adopted|${session.key}|${itemKeys.join('|')}`, session, slots: slots?.length > 0 ? slots : own.flatMap(editSlots), earlier: null, sources: own };
    });
  }
  const session = findingSession(f, c.sessions, c.adopted);
  const slots = session === null ? null : findingSlots(f.scope, session);
  if (slots === null) return [];
  const slotOfKey = (k) => arrayOf(session.slots).find((s) => s?.key === k) ?? null;
  if (REST_CODES.has(f.code) && slots.length === 1 && slotOfKey(slots[0])?.restSource === 'user') {
    return [{ key: `earlier|${session.key}|${canonicalJson(f.scope)}`, session, slots, earlier: 'rest', sources: [] }];
  }
  if (f.code.startsWith(SUPERSET_PREFIX) && slots.length >= 2 && slots.every((k) => slotOfKey(k)?.supersetSource === 'user')) {
    return [{ key: `earlier|${session.key}|${canonicalJson(f.scope)}`, session, slots, earlier: 'pair', sources: [] }];
  }
  return [];
}

// The slots a finding's scope names: its slot, its pair's slots, or the session's slots of its track; null for a
// finding of the whole session.
function findingSlots(scope, session) {
  if (typeof scope.slot === 'string') return [scope.slot];
  if (Array.isArray(scope.slots)) return scope.slots.filter((k) => typeof k === 'string');
  if (typeof scope.trackId === 'string') return arrayOf(session.slots).filter((s) => s?.trackId === scope.trackId).map((s) => s.key);
  return null;
}

// Whether an adopted edit causes a finding: an edit of a kind its code can come from (`kindCauses`) on a slot, pair or
// track it names, or a set count, range or values of a track one of its slots holds, made in whichever session (6c;
// slots edited alike in several sessions keep one track, `finishTrackEdits`);
// for a finding of a whole session, any such edit of its slots or of a track it holds; for a finding of the week,
// `weekCauses`. An edit of weights alone (`weightsOnly`) causes only a finding whose check reads the load
// (`LOAD_CODES`): never C5's time, so a weight the user set is not put back for another edit's minutes (p9 C-01).
function editCauses(a, f, c) {
  const scope = f.scope;
  if (!LOAD_CODES.has(f.code) && weightsOnly(a, c.items)) return false;
  if (typeof scope.session !== 'string' && typeof scope.trackId !== 'string') return weekCauses(a, f, c);
  if (!kindCauses(a.kind, f)) return false;
  const trackEdit = isTrackEdit(a.kind) && typeof a.scope.trackId === 'string';
  if (typeof scope.session !== 'string') {
    if (a.scope.trackId === scope.trackId) return true;
    const session = c.sessions.find((s) => s.key === a.scope.session);
    return session !== undefined && touchesSlots(a, findingSlots(scope, session));
  }
  const session = c.sessions.find((s) => s.key === scope.session);
  if (session === undefined) return false;
  const slots = findingSlots(scope, session);
  const held = (k) => arrayOf(session.slots).some((s) => s?.trackId === a.scope.trackId && (k === null || s.key === k));
  if (slots === null) return a.scope.session === session.key || (trackEdit && held(null));
  return (a.scope.session === session.key && touchesSlots(a, slots))
    || (trackEdit && slots.some(held))
    || (typeof scope.trackId === 'string' && a.scope.trackId === scope.trackId);
}

// Which adopted edits can cause a code: a rest only through an adopted rest or the rest of an exercise swapped in or
// added; a pair through an adopted pairing, a swapped-in or added member, a member's rest or a reorder; any other
// slot or track code through the exercise swapped in or added, its adopted sets, range or values, or an unmanaged
// slot; a finding of the whole session through any adopted edit of its slots.
function kindCauses(kind, f) {
  const scoped = typeof f.scope.slot === 'string' || Array.isArray(f.scope.slots) || typeof f.scope.trackId === 'string';
  if (!scoped) return isTrackEdit(kind) || SLOT_EDIT_KINDS.has(kind);
  if (REST_CODES.has(f.code)) return kind === 'rest' || kind === 'swap' || kind === 'add';
  if (f.code.startsWith(SUPERSET_PREFIX)) return kind === 'superset' || kind === 'swap' || kind === 'add' || kind === 'rest' || kind === 'move';
  return isTrackEdit(kind) || kind === 'swap' || kind === 'add' || kind === 'unmanage';
}

// A finding of the week (`{muscle}`, `{group}`, `{check}`, `{muscle, pair}`, `{entryId}` or `{}`) through an edit that
// changes the sets the week holds: a set count, an exercise swapped in or added. A raised count or an addition can only
// take a muscle past its ceiling, and a lowered count only under its floor or to zero; `COVERAGE_GAP` only through an
// edit in one of its sessions; with `volume`, a muscle's finding only through an exercise that credits it (4.9
// `vectorFor`: the one swapped in or added, the one it replaced, or the edited track's).
function weekCauses(a, f, c) {
  const sets = String(a.kind).split('+').includes('sets');
  if (!sets && a.kind !== 'swap' && a.kind !== 'add') return false;
  const delta = sets ? setDelta(a) : null;
  if (f.code === 'VOLUME_ABOVE_CEILING' && delta !== null && delta <= 0) return false;
  if (LOW_VOLUME_CODES.has(f.code) && (a.kind === 'add' || (delta !== null && delta >= 0))) return false;
  if (Array.isArray(f.scope.pair) && !f.scope.pair.includes(a.scope.session)) return false;
  if (typeof f.scope.muscle !== 'string' || c.volume === null) return true;
  const exercises = a.kind === 'swap' || a.kind === 'add' ? [a.to, a.from].filter(isObject) : [c.plan?.prescription?.tracks?.[a.scope.trackId]].filter(isObject);
  return exercises.length === 0 || exercises.some((x) => credits(x, f.scope.muscle, c.volume));
}

function setDelta(a) {
  const from = a.from?.sets;
  const to = a.to?.sets;
  return typeof from === 'number' && typeof to === 'number' ? to - from : null;
}

// An exercise whose anatomy cannot be read counts as crediting the muscle, so its edit is still asked about.
function credits(x, muscle, volume) {
  try {
    const vector = vectorFor({ entryId: typeof x.entryId === 'string' ? x.entryId : null, templateId: typeof x.templateId === 'string' ? x.templateId : '' }, volume);
    return (vector.w?.[muscle] ?? 0) > 0;
  } catch (error) {
    if (error instanceof EngineError) return true;
    throw error;
  }
}

function isTrackEdit(kind) {
  return String(kind).split('+').some((p) => TRACK_EDIT_KINDS.has(p));
}

// Whether an adopted edit changes weights alone: a `values` edit (no set count or range with it) each of whose diff
// items, read from the report by the routine of its session, takes over the weight field only (`adoptedFields`: a load,
// or the assistance of a `bodyweight_assisted` exercise). An item the report does not hold counts as more than weight.
function weightsOnly(a, items) {
  if (a.kind !== 'values') return false;
  const own = items.get(a.scope?.session);
  const ids = arrayOf(a.items);
  return own !== undefined && ids.length > 0 && ids.every((id) => {
    const x = own.get(id);
    const fields = isObject(x) && x.kind === 'value' ? adoptedFields(x) : [];
    return fields.length > 0 && fields.every((f) => f === WEIGHT_FIELD);
  });
}

// The report's classified diff items by session, each by id (ids are unique within a routine).
function reportItems(report) {
  const out = new Map();
  for (const rr of arrayOf(report?.routines)) {
    if (!isObject(rr) || typeof rr.session !== 'string') continue;
    const own = out.get(rr.session) ?? new Map();
    for (const x of arrayOf(rr.items)) if (isObject(x) && typeof x.id === 'string') own.set(x.id, x);
    out.set(rr.session, own);
  }
  return out;
}

function touchesSlots(a, slots) {
  return slots !== null && editSlots(a).some((k) => slots.includes(k));
}

// The slots an adopted edit names: its slot or pair, and for a reorder each slot whose neighbour before or after it
// changed (the reorder's scope is its session).
function editSlots(a) {
  const named = [a.scope?.slot, ...arrayOf(a.scope?.slots)];
  if (a.kind === 'move') {
    const from = arrayOf(a.from);
    const to = arrayOf(a.to);
    const around = (list, k) => { const i = list.indexOf(k); return `${list[i - 1] ?? ''}|${list[i + 1] ?? ''}`; };
    named.push(...to.filter((k) => from.includes(k) && around(from, k) !== around(to, k)));
  }
  return named.filter((k) => typeof k === 'string');
}

function sourceItems(a) {
  const items = arrayOf(a.items).filter((id) => typeof id === 'string');
  return items.length > 0 ? items : [`${a.kind}:${canonicalJson(a.scope ?? {})}`];
}

function notClearedRegions(f, slot, plan) {
  const named = arrayOf(f.params?.regions).filter((r) => typeof r === 'string');
  if (named.length > 0) return named;
  const cleared = new Set(arrayOf(slot.clearedRegions));
  return arrayOf(plan?.profile?.injuries).map((i) => i?.region).filter((r) => typeof r === 'string' && !cleared.has(r));
}

function validatorQuestion(v, env) {
  const { session } = v;
  const found = uniqueFindings(v.findings);
  const listed = found.map(({ code, scope }) => ({ code, scope }));
  const codes = [...new Set(listed.map((f) => f.code))].sort();
  const slots = [...v.slots].sort();
  const itemKeys = v.earlier === null ? [...new Set(v.sources.flatMap(sourceItems))].sort() : listed.map((f) => `${f.code}:${canonicalJson(f.scope)}`).sort();
  const { routineId, current } = routineOf(env, session.key);
  const id = questionId({ kind: 'validator', routineId, itemKeys, current });
  const rank = Math.min(...found.map(findingClass));
  const managed = arrayOf(session.slots).filter((s) => isObject(s) && s.managed !== false).map((s) => s.key);
  const last = managed.length > 0 && managed.filter((k) => !slots.includes(k)).length === 0;
  const allUnmanaged = slots.length > 0 && slots.every((k) => !managed.includes(k));
  const priced = v.earlier !== null && env.price !== null ? env.price({ session: session.key, slots, codes, findings: listed, kind: v.earlier }) : null;
  const reshaped = priced === true || (isObject(priced) && priced.reshaped === true);
  const putBack = { ...OPTIONS.putPlanBack, description: putBackText(v, reshaped) };
  const keep = { ...OPTIONS.keepChange, description: keepText(found, env.declinedNow) };
  const giveUp = last ? NOT_NOW : allUnmanaged || rank === CLASS_RANK.safety ? OPTIONS.dropIt : OPTIONS.keepUnmanaged;
  let options;
  if (rank === CLASS_RANK.safety || rank === CLASS_RANK.other) options = [putBack, giveUp];
  else if (rank === CLASS_RANK.heavy) options = [putBack, keep];
  else options = codes.includes('SUPERSET_DECLINED') && env.declinedNow ? [putBack, keep] : [keep, putBack];
  const subject = subjectOf(v, slots, env);
  const text = `In session ${session.key}, ${subject.text} ${subject.plural ? 'do' : 'does'} not pass the plan's checks: ${reasonText(found, session.key, env.medical)}.${reshaped ? ' Putting the plan\'s version back would make the session too long, so the plan would reshape it to fit.' : ''}`;
  // "Keep my change" records an accepted decision for every listed finding; one that measures an amount carries the
  // value the validator's `decisionFor` records for it (C5: the session's estimate), so the decision relaxes exactly
  // this finding and nothing longer.
  const kept = options.includes(keep) ? found.map(keptFinding) : listed;
  return {
    ...makeQuestion('validator', { session: session.key, routineId, items: itemKeys, current, text, options }),
    id,
    questionId: id,
    itemKeys,
    ...(slots.length === 1 ? { slot: slots[0] } : {}),
    slots,
    codes,
    findings: kept,
  };
}

function injuryQuestion(c, env) {
  const { session, slot } = c;
  const regions = [...c.regions].sort();
  const itemKeys = [`${INJURY_KEY}${canonicalJson({ regions, slot: slot.key })}`];
  const { routineId, current } = routineOf(env, session.key);
  const id = questionId({ kind: 'injury-check', routineId, itemKeys, current });
  const managed = arrayOf(session.slots).filter((s) => isObject(s) && s.managed !== false).map((s) => s.key);
  const last = slot.managed !== false && managed.length === 1 && managed[0] === slot.key;
  const swappedIn = env.adopted.some((a) => a.scope?.session === session.key && a.scope?.slot === slot.key && typeof a.replaces === 'string');
  const options = [OPTIONS.doesntBother, ...(swappedIn ? [OPTIONS.putPlanBack] : []), last ? NOT_NOW : OPTIONS.dropIt];
  const name = nameOf(env, session.key, slot.key) ?? 'an exercise';
  const text = `In session ${session.key}, ${name} is not in the planner's exercise database, so the plan cannot check it against the problem areas you reported (${regions.map((r) => r.replace(/_/g, ' ')).join(' and ')}). Does it bother them?`;
  return {
    ...makeQuestion('injury-check', { session: session.key, routineId, items: itemKeys, current, text, options }),
    id,
    questionId: id,
    itemKeys,
    slot: slot.key,
    slots: [slot.key],
    codes: [INJURY_CODE],
    findings: [{ code: INJURY_CODE, scope: { session: session.key, slot: slot.key } }],
    regions,
  };
}

// A finding's option class [SYN 2.3.10]: by its code, apart from a finding of the medical prescription, which is of
// the safety class whatever its code (`medicalFinding`, D-052), and a code of `WITHIN_LIMIT_CODES`, which "Keep my
// change" may keep only while an accepted decision can relax the finding (`keptDecision`), and cannot be kept otherwise.
function findingClass(f) {
  if (SAFETY_CODES.has(f.code) || medicalFinding(f)) return CLASS_RANK.safety;
  if (HEAVY_CODES.has(f.code)) return CLASS_RANK.heavy;
  if (KEEPABLE_CODES.has(f.code)) return CLASS_RANK.keepable;
  if (WITHIN_LIMIT_CODES.has(f.code) && keptDecision(f) !== null) return CLASS_RANK.keepable;
  return CLASS_RANK.other;
}

// Whether a finding carries the medical prescription (D-052): a problem the validator names `medical_*`.
function medicalFinding(f) {
  return arrayOf(f.params?.problems).some((p) => typeof p === 'string' && p.startsWith(MEDICAL_PROBLEM_PREFIX));
}

// The accepted decision "Keep my change" would record for a finding, as the validator's `decisionFor` gives it (its day
// aside); null when no accepted decision can relax it (a block, or CAP_TOO_SHORT past the cap itself).
function keptDecision(f) {
  return decisionFor({ code: f.code, severity: f.severity, scope: f.scope, params: f.params }, PROBE);
}

// A listed finding as a question offering "Keep my change" lists it: `{code, scope}`, with the `value` its accepted
// decision records when it measures an amount.
function keptFinding(f) {
  const out = { code: f.code, scope: structuredClone(f.scope) };
  const decision = f.severity === 'decision' ? keptDecision(f) : null;
  if (decision !== null && Number.isFinite(decision.value)) out.value = decision.value;
  return out;
}

// The question's findings, one per code and scope, sorted by that key, each with the severity and params of its first
// occurrence (the class and the decision's value read them; the question lists only code, scope and value).
function uniqueFindings(list) {
  const seen = new Map();
  for (const f of list) {
    const key = `${f.code}:${canonicalJson(f.scope)}`;
    if (!seen.has(key)) seen.set(key, { code: f.code, scope: structuredClone(f.scope), severity: f.severity, params: isObject(f.params) ? structuredClone(f.params) : {} });
  }
  return [...seen.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([, f]) => f);
}

function routineOf(env, sessionKey) {
  const rr = arrayOf(env.report?.routines).find((r) => r?.session === sessionKey);
  const routineId = rr?.routineId ?? env.plan?.hevy?.bindings?.[sessionKey]?.routineId ?? null;
  return { routineId, current: isObject(rr?.current) ? rr.current : null };
}

// The exercise of a slot as a question names it: the title Hevy gave an exercise this run swapped in or added in the
// app; else the slot's database entry as the validator names it (its live title in Hevy, its resolved or custom title,
// else its name), else its template's title in the synced catalog, from `env.names` (`x.volume`); null when none is
// known.
function nameOf(env, sessionKey, slotKey) {
  const a = env.adopted.find((x) => x.scope?.session === sessionKey && x.scope?.slot === slotKey && typeof x.to?.title === 'string');
  if (a) return a.to.title;
  const session = activeSessions(env.plan).find((s) => s.key === sessionKey);
  const slot = arrayOf(session?.slots).find((s) => isObject(s) && s.key === slotKey);
  if (!isObject(slot) || env.names === null) return null;
  const track = env.plan?.prescription?.tracks?.[slot.trackId];
  const entryId = typeof slot.entryId === 'string' ? slot.entryId : typeof track?.entryId === 'string' ? track.entryId : null;
  const entries = env.names.db?.entries;
  const entry = entryId === null ? null : entries instanceof Map ? entries.get(entryId) : arrayOf(entries).find((e) => e?.id === entryId);
  if (isObject(entry)) {
    const live = env.names.resolution?.entries?.[entry.id]?.titleDrift?.live;
    if (typeof live === 'string' && live !== '') return live;
    if (entry.hevy?.status === 'resolved' && typeof entry.hevy.title === 'string') return entry.hevy.title;
    if (typeof entry.hevy?.customTitle === 'string') return entry.hevy.customTitle;
    if (typeof entry.name === 'string') return entry.name;
  }
  const templateId = typeof slot.templateId === 'string' ? slot.templateId : track?.templateId;
  const template = arrayOf(env.names.catalog?.templates).find((t) => isObject(t) && t.id === templateId);
  return typeof template?.title === 'string' && template.title !== '' ? template.title : null;
}

// What a validator question says the user did, with the verb's number (`plural`): a value set in an earlier run (the
// rest, the pair); else this run's adopted edits in the session: the superset formed or split in the app (an adopted
// `superset` edit, or a rest its split rule gave), the new exercise order (a reorder), and the exercises changed,
// each named once (`nameOf`; the slots of one track are one exercise) or, when one has no known name, counted. Only an
// adopted pairing is called a superset (Stage 6 finding p9 C-02): edits of two exercises are named as such.
function subjectOf(v, slots, env) {
  const key = v.session.key;
  if (v.earlier === 'rest') return { text: `the rest you set earlier for ${nameOf(env, key, slots[0]) ?? 'an exercise'}`, plural: false };
  if (v.earlier === 'pair') return { text: 'the superset you formed in the app earlier', plural: false };
  const splitRest = (a) => a.kind === 'rest' && a.reason?.code === 'APP_SUPERSET_SPLIT';
  const pairing = v.sources.filter((a) => a.kind === 'superset' || splitRest(a));
  const parts = [];
  if (pairing.length > 0) {
    const formed = pairing.some((a) => a.kind === 'superset' && isObject(a.to) && Object.values(a.to).some((group) => group !== null));
    parts.push({ text: formed ? 'the superset you formed' : 'the superset you split', plural: false });
  }
  if (v.sources.some((a) => a.kind === 'move')) parts.push({ text: 'your new exercise order', plural: false });
  const edited = [...new Set(v.sources.filter((a) => a.kind !== 'move' && !pairing.includes(a)).flatMap(editSlots))];
  const exercises = edited.length > 0 || parts.length > 0 ? edited : slots;
  if (exercises.length > 0 || parts.length === 0) parts.push(exercisesPhrase(exercises, v.session, env));
  return { text: `${listText(parts.map((p) => p.text))} in the app`, plural: parts.length > 1 || parts[0].plural };
}

// The exercises of a session's slots as a question names them, in session order: one exercise per track (a slot
// without a track is its own), "your change to" one, "your changes to" several by name, or by number when one of them
// has no known name.
function exercisesPhrase(slotKeys, session, env) {
  const all = arrayOf(session.slots);
  const at = (k) => { const i = all.findIndex((s) => s?.key === k); return i < 0 ? Infinity : i; };
  const ordered = [...slotKeys].sort((a, b) => at(a) - at(b) || (a < b ? -1 : a > b ? 1 : 0));
  const byExercise = new Map();
  for (const k of ordered) {
    const trackId = all.find((s) => s?.key === k)?.trackId;
    const id = typeof trackId === 'string' ? `track:${trackId}` : `slot:${k}`;
    if (!byExercise.has(id)) byExercise.set(id, k);
  }
  const names = [...byExercise.values()].map((k) => nameOf(env, session.key, k));
  if (names.length <= 1) return { text: `your change to ${names[0] ?? 'an exercise'}`, plural: false };
  if (names.some((n) => n === null)) return { text: `your changes to ${names.length} exercises`, plural: true };
  return { text: `your changes to ${listText([...new Set(names)])}`, plural: true };
}

// "a", "a and b", "a, b and c".
function listText(parts) {
  return parts.length <= 1 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`;
}

function putBackText(v, reshaped) {
  const kinds = new Set(v.sources.map((a) => a.kind));
  let text = 'The plan\'s version goes back into Hevy.';
  if (v.earlier === 'rest') text = 'The plan\'s rest for this exercise is used again.';
  else if (v.earlier === 'pair') text = 'The superset is split, and each exercise gets the plan\'s rest.';
  else if (kinds.has('add') && !kinds.has('swap')) text = 'The exercise you added leaves this session.';
  else if (kinds.has('swap')) text = 'The plan\'s exercise goes back in its place.';
  return reshaped ? `${text} The session would then be reshaped to fit its time.` : text;
}

function keepText(findings, declinedNow) {
  const codes = new Set(findings.map((f) => f.code));
  const times = findings.filter((f) => f.code === 'CAP_TOO_SHORT');
  const time = times.length === 0 ? '' : ` ${times.map((f) => `Session ${f.scope.session} keeps its estimate of ${minutesOf(f.params.estimatedSec)} minutes, within your ${minutesOf(f.params.capMin * 60)}-minute limit.`).join(' ')}`;
  if (!codes.has('SUPERSET_DECLINED')) return `${OPTIONS.keepChange.description}${time}`;
  return declinedNow
    ? `Only this superset stays as you made it; supersets stay off everywhere else in the plan.${time}`
    : `This superset stays, and the plan allows supersets again where they fit.${time}`;
}

// Seconds as minutes to one decimal ("57.5", "60").
function minutesOf(sec) {
  return String(Math.round((sec / 60) * 10) / 10);
}

// C5's reason with the session's numbers [SYN 2.3.10]: past the margin the plan keeps under the user's cap, the
// estimate, the time the plan allows and the cap; past the cap itself, the estimate and the cap.
function timeReason(f, elsewhere) {
  const p = isObject(f.params) ? f.params : {};
  const where = elsewhere === null ? 'the session' : `session ${elsewhere}, which has the same exercise,`;
  if (![p.estimatedSec, p.budgetSec, p.capMin].every((n) => typeof n === 'number' && Number.isFinite(n))) {
    return elsewhere === null ? 'the session no longer fits its time' : `session ${elsewhere}, which has the same exercise, no longer fits its time`;
  }
  const estimate = minutesOf(p.estimatedSec);
  const cap = minutesOf(p.capMin * 60);
  if (keptDecision(f) === null) return `${where} would take about ${estimate} minutes, past your ${cap}-minute limit`;
  return `${where} would take about ${estimate} minutes, within your ${cap}-minute limit but past the ${minutesOf(p.budgetSec)} minutes the plan allows so that a slow set or a busy machine does not push it over`;
}

// The medical prescription's reason (D-052), as the set-type question gives its own: who keeps the lifter moderate
// (`MEDICAL_WHO`, by `medicalReason`; the health answers when no reason is known), and the rule each `medical_*`
// problem breaks, the rep floor from the finding's `medicalFloor`.
function medicalText(params, reason) {
  const floor = Number.isInteger(params?.medicalFloor) ? params.medicalFloor : null;
  const rules = [...new Set(arrayOf(params?.problems).filter((p) => typeof p === 'string' && p.startsWith(MEDICAL_PROBLEM_PREFIX)).map((p) => {
    if (p === 'medical_top_set') return 'no heavy top set';
    if (p === 'medical_strength_reps') return 'no strength-range reps';
    return floor === null ? 'no low-rep ranges' : `every rep range starts at ${floor} reps or more`;
  }))];
  return `${whoText(reason)} every exercise at moderate weights (${rules.join(', ')}), so heavy low-rep sets cannot stay`;
}

// The health side of the safety class (C3, C19) in the same words (Stage 6 finding s1 F4: never "your injury or
// health answers" for a lifter whose age, not a health answer, keeps the plan moderate): C3's `HEALTH_EFFORT`, every
// set at least the finding's `minimum` reps short of failure; C19's `EFFORT` refusing failure (`failure_not_allowed`)
// under a medical reason, every set short of failure; C3's `HEALTH_EXCLUDED` (a health flag or a lifter under 18 only,
// validate.mjs `healthLimited`), the high-skill and high-fatigue exercises kept out. Null for any other finding.
function healthText(code, params, reason) {
  if (code === 'HEALTH_EFFORT') {
    const minimum = Number.isInteger(params?.minimum) && params.minimum > 0 ? params.minimum : null;
    return `${whoText(reason)} every set ${minimum === null ? '' : `at least ${minimum} reps `}short of failure`;
  }
  if (code === 'EFFORT' && reason !== null && arrayOf(params?.problems).includes('failure_not_allowed')) return `${whoText(reason)} every set short of failure`;
  if (code === 'HEALTH_EXCLUDED') return `${whoText(reason === 'minor' ? 'minor' : 'health')} high-skill and high-fatigue exercises out`;
  return null;
}

// Who keeps the lifter moderate (`MEDICAL_WHO`), as the middle of a sentence; the health answers without a reason.
function whoText(reason) {
  const who = MEDICAL_WHO[reason] ?? MEDICAL_WHO.health;
  return `${who.charAt(0).toLowerCase()}${who.slice(1)}`;
}

// Each listed finding's reason, the question's own session first; another session, or a muscle, is named. A finding
// of the medical prescription gives its reason (`medicalText`), and one of the health side of the safety class its
// own (`healthText`), by the candidate's medical reason `medical`.
function reasonText(findings, sessionKey, medical = null) {
  const away = (f) => typeof f.scope.session === 'string' && f.scope.session !== sessionKey;
  const reasons = [...findings.filter((f) => !away(f)), ...findings.filter(away)].map(({ code, scope, severity, params }) => {
    const elsewhere = typeof scope.session === 'string' && scope.session !== sessionKey ? scope.session : null;
    const muscle = typeof scope.muscle === 'string' ? scope.muscle.replace(/_/g, ' ') : null;
    if (code === 'REST_OUTSIDE_RANGE') return 'the rest is outside the plan\'s range for this kind of exercise';
    if (code === 'REST_OFF_GRID') return 'the rest is not one Hevy\'s timer offers';
    if (code === 'SUPERSET_COMPETING') return 'the superset\'s exercises work the same muscles or joints';
    if (code === 'SUPERSET_HEAVY') return 'the safety rules keep one of its exercises out of supersets';
    if (code === 'SUPERSET_DECLINED') return 'your answers say no supersets';
    if (code.startsWith(SUPERSET_PREFIX)) return 'the superset cannot stay laid out as it is';
    if (medicalFinding({ params })) return medicalText(params, medical);
    const health = healthText(code, params, medical);
    if (health !== null) return health;
    if (code === 'EFFORT') return 'its effort target is outside what the plan allows for this exercise';
    if (SAFETY_CODES.has(code)) return 'it conflicts with your injury or health answers';
    if (code === 'CAP_TOO_SHORT') return timeReason({ code, scope, severity, params }, elsewhere);
    if (code === 'SESSION_TIME_UNKNOWN') return elsewhere === null ? 'the session no longer fits its time' : `session ${elsewhere}, which has the same exercise, no longer fits its time`;
    if (code === 'VOLUME_ABOVE_CEILING' && muscle !== null) return `${muscle} get more sets a week than the plan's ceiling`;
    if (code === 'VOLUME_BELOW_FLOOR' && muscle !== null) return `${muscle} get fewer sets a week than the plan's floor`;
    if (code === 'MUSCLE_ZERO' && muscle !== null) return `${muscle} get no working sets in the week`;
    return 'the plan cannot keep it as it is';
  });
  return [...new Set(reasons)].join('; ');
}

// ---------------------------------------------------------------------------------------------------------------
// Small helpers

function rxView(track) {
  const rx = track?.rx ?? {};
  return {
    load: rx.load ?? null,
    sets: rx.sets ?? null,
    repRange: structuredClone(rx.repRange ?? null),
    target: rx.target ?? null,
    topSet: isObject(rx.topSet) ? structuredClone(rx.topSet) : null,
    backoff: isObject(rx.backoff) ? { sets: rx.backoff.sets, repRange: structuredClone(rx.backoff.repRange ?? null), load: rx.backoff.load } : null,
    durationSec: rx.durationSec ?? null,
    distanceM: rx.distanceM ?? null,
  };
}

function toKg(c, unit, params) {
  if (typeof c !== 'number') return null;
  return unit === 'lb' ? c / C_PER_UNIT / params.lbPerKg : c / C_PER_UNIT;
}

function toC(kg, unit, params) {
  if (typeof kg !== 'number' || !Number.isFinite(kg)) return null;
  const value = unit === 'lb' ? Math.round(kg * params.lbPerKg * C_PER_UNIT) : Math.round(kg * C_PER_UNIT);
  return Math.max(0, value === 0 ? 0 : value);
}

function compareExposures(a, b) {
  const d = parseInstant(a.startTime) - parseInstant(b.startTime);
  if (Number.isFinite(d) && d !== 0) return d;
  if (a.workoutId !== b.workoutId) return a.workoutId < b.workoutId ? -1 : 1;
  return a.slotKey < b.slotKey ? -1 : a.slotKey > b.slotKey ? 1 : 0;
}

function exposureKey(e) {
  return `${e.workoutId}@${e.slotKey}`;
}

function workoutOf(key) {
  return key.slice(0, key.lastIndexOf('@'));
}

function runNumber(runId) {
  const m = RUN_NUMBER.exec(String(runId));
  return m ? Number(m[1]) : -1;
}

function activeSessions(plan) {
  return arrayOf(plan?.prescription?.sessions).filter((s) => isObject(s) && s.status !== 'retired');
}

function sessionOfRoutineId(plan, routineId) {
  if (routineId === null) return null;
  for (const [key, b] of Object.entries(plan?.hevy?.bindings ?? {})) {
    if (b?.routineId === routineId || arrayOf(b?.routineIdHistory).includes(routineId)) return key;
  }
  return null;
}

function readOf(reads, routineId) {
  if (reads instanceof Map) return reads.has(routineId) ? reads.get(routineId) : undefined;
  if (isObject(reads) && Object.hasOwn(reads, routineId)) return reads[routineId];
  return undefined;
}

function laterThan(a, b) {
  const ta = parseInstant(a);
  if (!Number.isFinite(ta)) return false;
  const tb = parseInstant(b);
  return !Number.isFinite(tb) || ta > tb;
}

function numberOrNull(v) {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function clamp(v, lo, hi) {
  return Math.min(Math.max(v, lo), hi);
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function arrayOf(value) {
  return Array.isArray(value) ? value : [];
}
