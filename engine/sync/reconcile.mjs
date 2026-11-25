import { cToKg } from '../load/grid.mjs';
import { readSideType } from '../load/history.mjs';
import { snapRest } from '../plan/time.mjs';
import { mergeNote, normText, userOwnedLabels } from '../notes/merge.mjs';
import { canonicalJson, sha256Hex } from '../util/canonical.mjs';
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
 * exercise-note merge of this run's lines into Hevy's notes with its questions (`mergeNotes`, [SYN 2.3.8]). Pure: no
 * clock, no I/O, no random source; inputs are never modified.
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
 *   session: string | null, routineId: string | null, sessions: string[], items: string[]}} Question
 *   AskUserQuestion-ready [SYN 2.3.10]: the recommended option first; `sessions` are the routines it touches and
 *   `items` the ids of the items it decides
 * @typedef {{decisionId: string, trackId: string, result: 'superseded' | 'not-rule-based' | 'unverifiable' | 'kept'
 *   | 'corrected' | 'repaired', reason: {code: string, params: object}, workouts: string[], basis?: string[],
 *   from?: object, to?: object, outcome?: object, stateAfter?: object}} Repair
 *   `repaired` is the silent state repair of a decision whose re-decided outcome is unchanged
 */

export const REPORT_SCHEMA = 'reconcile-report/1';

/**
 * The order questions are asked in [SYN 2.3.10]; `baseline` is the re-baseline question of a routine without one, and
 * `set-type` asks about set types the plan file cannot hold (an adopted failure or drop set, or a warm-up set after a
 * working set), next to the other questions about the routine's layout.
 */
export const QUESTION_ORDER = Object.freeze([
  'pending',
  'deleted',
  'baseline',
  'folder',
  'validator',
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
  deleted: 'Session',
  baseline: 'Baseline',
  folder: 'Folder',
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
  putPlanTypes: { id: 'use-plan', label: 'Put plan\'s back', description: 'The plan\'s set types go back into Hevy; the exercise stays in the plan.' },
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
});

const SAFETY_LINE = Object.freeze({ restore: 'restore-line', notNow: 'not-now' });
const CALM_TRANSITIONS = new Set(['SAME', 'PRE_PLAN', 'DELETED_IGNORED', 'DELETED_UNSEEN']);
const CALM_STATES = new Set(['unchanged', 'touched', 'unexplained-update']);
const READABLE_CLASSES = new Set(['edit', 'ambiguous', 'display', 'note', 'unmanaged']);
const SET_STRUCTURE_KINDS = new Set(['setAdded', 'setRemoved', 'setType']);
const ADOPTABLE_CLASSES = new Set(['edit', 'mirror', 'stale']);
const TIMED_TYPES = new Set(['duration', 'weight_duration', 'short_distance_weight']);
// The plannable read-side types of the taxonomy design (TAX 4.1 `plannableTypes`); any other type is never planned.
const PLANNABLE_TYPES = new Set(['weight_reps', 'reps_only', 'bodyweight_weighted', 'bodyweight_assisted', 'duration', 'short_distance_weight', 'weight_duration']);
const ASSISTANCE_TYPES = new Set(['bodyweight_assisted']);
const PLAN_SET_TYPES = new Set(['warmup', 'normal']);
const RUN_NUMBER = /^run-(\d+)$/;
const SLOT_INDEX = /^([A-Z])(\d{1,3})$/;
const TRACK_ID = /^tr-(.+)-([1-9]\d*)$/;
const C_PER_UNIT = 100;
const PERCENT = 100;
const BP_ONE = 10_000;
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
 * information codes and `nothingNew` (2.8, as far as reconciliation can tell: the command layer adds the journal and
 * the progression's due state).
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
 * prescription, the skips and the plan workouts).
 * @param {object} plan the head plan (DESIGN.md 6c)
 * @param {object} cache the shared WorkoutCache (DESIGN.md 6d)
 * @param {Map<string, RoutineRead> | Record<string, RoutineRead>} reads every active plan routine's read, by id
 * @param {{runId: string, rules: {version: string, get(key: string): any}, versions: PlanVersionIndex,
 *   decide?: Function, engineVersion?: string, folderDeleted?: boolean, catalog?: {templates: object[]},
 *   db?: {byTemplate: Map<string, string>, entries?: Map<string, object>}}} ctx optional: `decide` and
 *   `engineVersion` (the report's `repairs` then hold 2.3.9's results; else they are empty and `rebase` needs the
 *   result of `repairs` whenever `runtime.touched` is not empty), `folderDeleted` (the plan folder's read was a JSON
 *   404, so a recreation asks `folder`), `catalog` and `db` (template types and entry ids of exercises swapped in or
 *   added in the app; the command layer passes both, since without them a template the plan does not hold has no
 *   known type and is planned without a load, flagged `typeUnknown`)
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
  const nothingNew = trans.every((t) => CALM_TRANSITIONS.has(t.kind) || (t.kind === 'NEW' && matches.get(t.id).result.exposures.length === 0))
    && routines.every((r) => CALM_STATES.has(r.state))
    && questions.length === 0
    && !Object.values(merged).some((e) => isObject(e) && e.decisionId === null);
  const info = infoLines(plan, trans, routines, nothingNew, ctx);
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
    runtime: runtimeOf(plan, trans, matches, book, versions, earlierPending),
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
      const result = later.length === 0 ? matched : withLaterExposures(plan, matched, later);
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
// long as the version's own match still leaves that template to the second pass.
function laterSlotExposures(plan, version, w, L, result, ctx) {
  const left = new Set([...result.unplanned, ...result.substituted.map((s) => s.by)]);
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

function withLaterExposures(plan, result, later) {
  const templates = new Set(later.map((e) => slotOf(plan, e.slotKey)?.templateId));
  return { ...result, exposures: [...result.exposures, ...later], unplanned: result.unplanned.filter((tpl) => !templates.has(tpl)) };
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
  if (classified.some((x) => x.kind === 'superset' && x.class === 'edit')) entry.splitRests = splitRests(plan, session, rules);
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
  if (typeItems.length > 0) questions.push(setTypeQuestion(entry, typeItems, left));
  const ambiguous = classified.filter((x) => x.class === 'ambiguous');
  for (const key of [...new Set(ambiguous.map((x) => x.key))]) {
    questions.push(valueQuestion(entry, ambiguous.filter((x) => x.key === key), B, slots));
  }
  const autoRange = classified.filter((x) => x.class === 'auto-range').map((x) => ({ entry, item: x }));
  return { entry, questions, autoRange, pending: earlierPending(env, Kall, classified) };
}

// The plan's straight-set rest of each managed superset member, for the split rule of [SYN 2.4] step 4: a member the
// user's edit takes out of its pair, other than the pair's last, had a rest that served only the pair (0 s for the
// first). The rest is on Hevy's grid inside the range of its class (DESIGN.md C16). Reconciliation knows the track's
// method, not its movement category, so the rest lies inside the range of every class the method allows (a top set
// with back-off sets, or a linear track at strength reps: heavyStrength; any other: compound or isolation): the
// category's default rest when one lies there, else the grid value nearest the middle of the shared range.
function splitRests(plan, session, rules) {
  const out = {};
  const ranges = rules.get('rest.ranges');
  const strengthReps = rules.get('rx.linear').repsStrength;
  const defaults = {
    heavyStrength: rules.get('rx.topBackoff').restSec[0],
    compound: rules.get('rx.doubleCompound').restSec[0],
    isolation: rules.get('rx.doubleIsolation').restSec[0],
  };
  for (const slot of arrayOf(session.slots)) {
    if (!Number.isInteger(slot?.supersetGroup) || slot.managed === false) continue;
    const track = plan.prescription?.tracks?.[slot.trackId];
    const strength = track?.method === 'top_backoff' || (track?.method === 'linear' && arrayOf(track?.base?.repRange)[0] === strengthReps);
    const classes = (strength ? ['heavyStrength'] : ['compound', 'isolation']).filter((c) => Array.isArray(ranges?.[c]));
    if (classes.length === 0) continue;
    const lo = Math.max(...classes.map((c) => ranges[c][0]));
    const hi = Math.min(...classes.map((c) => ranges[c][1]));
    const inside = (v) => v >= lo && v <= hi;
    const tries = [...classes.map((c) => defaults[c]), (lo + hi) / 2, lo, hi].filter((v) => typeof v === 'number').map((v) => snapRest(v, rules));
    const [clo, chi] = ranges[classes[0]];
    out[slot.key] = lo <= hi && tries.some(inside) ? tries.find(inside) : Math.min(Math.max(snapRest(defaults[classes[0]] ?? clo, rules), clo), chi);
  }
  return out;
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
  if (classified.some((x) => x.kind === 'superset' && x.class === 'edit')) entry.splitRests = splitRests(env.plan, session, env.rules);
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
  const type = x.kind === 'swap' ? x.toType : x.templateType;
  if (typeof type === 'string') return PLANNABLE_TYPES.has(type);
  return unloadedType(arrayOf(C.exercises)[x.cIndex]?.sets) !== null;
}

// Set-type items on managed exercises whose resulting set types the plan file cannot hold: a slot stores ramp sets
// before its working sets and no per-set type, so a failure or drop set, or a warm-up after a working set, would be
// written back as normal sets (or moved to the front) at the next write instead of being kept.
function unheldSetTypes(B, C, slots, classified) {
  const bx = arrayOf(B.exercises);
  const cx = arrayOf(C.exercises);
  const al = align(bx, cx);
  const cIndex = new Map();
  al.otherKeys.forEach((k, j) => cIndex.set(k, j));
  const bIndex = new Map(al.refKeys.map((k, i) => [k, i]));
  const out = [];
  for (const x of classified) {
    if (x.kind !== 'setType' || !ADOPTABLE_CLASSES.has(x.class)) continue;
    const slotKey = bx[bIndex.get(x.key)]?.trackKey ?? null;
    if (slotKey === null || !Object.hasOwn(slots, slotKey) || slots[slotKey].managed === false) continue;
    if (!holdsSetTypes(arrayOf(cx[cIndex.get(x.key)]?.sets))) out.push(x);
  }
  return out;
}

function holdsSetTypes(sets) {
  let working = false;
  for (const s of sets) {
    const type = s?.type ?? null;
    if (!PLAN_SET_TYPES.has(type)) return false;
    if (type === 'warmup' && working) return false;
    if (type !== 'warmup') working = true;
  }
  return true;
}

// Performed exercises of workouts an earlier run processed that a slot created in this run may receive [SYN 2.3.3
// step 6]. When a routine whose swap or addition was asked about is skipped, its workout is still recorded in the
// ledger, so a later run that keeps the exercise would otherwise never give it its own sets. Only the routine's
// workouts since the baseline (`Kall`) count, and only the templates it swapped in or added that such a workout has
// no exposure of yet.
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
      if (templates.has(p.templateId) && !hasExposureOf(plan, w.id, p.templateId)) out.push(p);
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
// when that would leave the session without a managed exercise (C6, C26).
function setTypeQuestion(entry, items, managedKept) {
  const exercises = new Set(items.map((x) => x.key)).size;
  const unmanage = managedKept - exercises > 0;
  const ask = unmanage
    ? 'Should the plan\'s sets go back, or should the plan stop managing those exercises?'
    : 'Should the plan\'s sets go back? The session needs at least one exercise the plan manages, so it cannot let go of them.';
  return makeQuestion('set-type', {
    session: entry.session,
    routineId: entry.routineId,
    items: items.map((x) => x.id),
    current: entry.current,
    text: `Session ${entry.session} has set types the plan cannot keep on ${exercises} exercise(s) (a failure or drop set, or a warm-up after a working set). ${ask}`,
    options: [OPTIONS.putPlanTypes, unmanage ? OPTIONS.keepUnmanaged : NOT_NOW],
  });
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

function infoLines(plan, trans, routines, nothingNew, ctx) {
  const info = [];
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

function runtimeOf(plan, trans, matches, book, versions, earlier) {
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
  const workouts = [];
  let lastWorkoutAt = null;
  for (const t of trans) {
    const match = matches.get(t.id) ?? book.fresh.get(t.id) ?? null;
    if (match === null) continue;
    if (laterThan(t.workout.startTime, lastWorkoutAt)) lastWorkoutAt = t.workout.startTime;
    const { result, version } = match;
    pending.push(...pendingOf(plan, t.workout, version, result));
    if (t.kind === 'NEW' && result.session !== null) {
      workouts.push({ id: t.id, startTime: t.workout.startTime, endTime: t.workout.endTime ?? null, routineId: t.workout.routineId ?? null });
      if (result.skipped.length > 0) skipped.push({ workoutId: t.id, startTime: t.workout.startTime, slots: [...result.skipped] });
    }
  }
  const seen = new Set(pending.map((p) => `${p.workoutId}|${p.templateId}`));
  for (const p of arrayOf(earlier)) {
    const key = `${p.workoutId}|${p.templateId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    pending.push(p);
  }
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

// The performed exercises a workout's match left to the second pass (unplanned, or substituted for a planned one)
// that no exposure of the workout covers, with their working sets [SYN 2.3.3 step 6].
function pendingOf(plan, w, version, result) {
  const covered = new Set(result.exposures.map((e) => templateOfSlot(version, e.slotKey) ?? templateOfSlot(plan, e.slotKey)));
  const leftover = [...new Set([...result.unplanned, ...result.substituted.map((s) => s.by)])].filter((tpl) => typeof tpl === 'string' && !covered.has(tpl));
  const out = [];
  for (const template of leftover) {
    const performed = arrayOf(w.exercises).filter((e) => e?.templateId === template);
    if (performed.length === 0) continue;
    const first = workingSets(performed[0], null);
    if (first.sets.length === 0 && first.dropped === 0) continue;
    out.push({
      workoutId: w.id,
      startTime: w.startTime,
      templateId: template,
      version: version?.header?.version ?? null,
      sets: first.sets,
      extras: performed.slice(1).flatMap((e) => workingSets(e, null).sets),
      droppedSets: first.dropped,
    });
  }
  return out;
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
 * `adopted` with `needsTargets: true` (and `replaces` for a swap) so the progression gives it targets from history;
 * an adopted removal retires its track. Adopted values (V5, or "Keep Hevy's numbers") become the track's targets and
 * pin it; adopted set structure, ranges, rest (`restSource: "user"`), supersets and the title are taken over; every
 * other value stays the plan's. Deleted routines are recreated, retired or skipped by their answer. A routine with an
 * unanswered question is left out: nothing of it changes and its tracks' open exposures are not decided this run. The
 * run's ledger bookkeeping and the repairs are applied for every routine, and the second matching pass gives new
 * slots this run's unplanned or substituted sets (and those of the routine's earlier workouts that no exposure took).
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
 * @throws {TypeError} when the report is not one `reconcile` built (its `params` are missing), or when a decision the
 *   report lists in `runtime.touched` has no repair (neither the report nor `options.repairs` holds 2.3.9's result)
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
  const unanswered = (list) => list.filter((q) => !chosen.has(q.id)).map((q) => q.id);
  const skip = (ids) => ({ ...base, status: 'skipped', questions: ids });

  if (rr.state === 'deleted') {
    const answer = answerOf('deleted');
    if (answer === 'retire') {
      retireSession(ctx, rr.session, { routineDeleted: true });
      return { ...base, status: 'retired' };
    }
    if (answer === 'recreate') {
      const folder = answerOf('folder');
      if (folder === null || folder === 'not-now') return skip(unanswered(mine.filter((q) => q.kind === 'folder')));
      return { ...base, status: 'recreate', folder: folder === undefined ? 'plan' : folder };
    }
    return skip(unanswered(mine.filter((q) => q.kind === 'deleted')));
  }
  if (rr.state === 'no-baseline') {
    const answer = answerOf('baseline');
    if (answer === 'use-plan') return { ...base, status: 'resolved', layout: 'plan', acknowledge: null, folderId: null, unexplained: false };
    const session = out.prescription.sessions.find((s) => s.key === rr.session);
    if (answer === 'keep-hevy' && isObject(session) && isObject(rr.reference) && isObject(rr.current)) {
      return { ...applyRoutine(ctx, session, rr.reference, rr, { answerOf, questionOf }), layout: 'current' };
    }
    return skip(unanswered(mine));
  }
  const relevant = mine.filter((q) => q.kind !== 'folder');
  const open = unanswered(relevant);
  if (open.length > 0) return skip(open);
  const later = relevant.filter((q) => chosen.get(q.id) === NOT_NOW.id).map((q) => q.id);
  if (later.length > 0) return skip(later);
  if (answerOf('removal') === 'retire') {
    retireSession(ctx, rr.session, { routineDeleted: false });
    return { ...base, status: 'retired' };
  }
  const session = out.prescription.sessions.find((s) => s.key === rr.session);
  const B = ctx.plan.runtime?.pushed?.[rr.session]?.baseline;
  if (!isObject(session) || !isObject(B) || !isObject(rr.current)) return { ...base, status: 'resolved', layout: 'current', acknowledge: null, folderId: null, unexplained: rr.unexplained === true };
  return applyRoutine(ctx, session, B, rr, { answerOf, questionOf });
}

function retireSession(ctx, key, { routineDeleted }) {
  const session = ctx.out.prescription.sessions.find((s) => s.key === key);
  if (!isObject(session)) return;
  session.status = 'retired';
  if (routineDeleted && isObject(ctx.out.hevy?.bindings?.[key])) ctx.out.hevy.bindings[key].status = 'retired';
  const trackIds = [...new Set(arrayOf(session.slots).map((s) => s.trackId))];
  for (const trackId of trackIds) retireIfUnused(ctx, trackId, null);
  ctx.adopted.push({
    kind: 'retire-session',
    scope: { session: key },
    paths: ['/sessions', ...trackIds.map((id) => `/tracks/${id}`)],
    from: { status: 'active' },
    to: { status: 'retired' },
    reason: { code: routineDeleted ? 'ROUTINE_DELETED' : 'SESSION_EMPTIED', params: { session: key } },
  });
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
  const heldBack = new Set(arrayOf(questionOf('set-type')?.items));
  const unmanage = new Set(answerOf('set-type') === OPTIONS.keepUnmanaged.id ? items.filter((x) => heldBack.has(x.id)).map((x) => x.key) : []);
  const rangeQ = ctx.questions.find((q) => q.kind === 'range-cleared');
  const rangeAnswer = rangeQ ? ctx.chosen.get(rangeQ.id) : undefined;
  const valueAnswer = new Map();
  for (const q of ctx.questions.filter((x) => x.kind === 'value' && x.session === rr.session)) {
    for (const id of arrayOf(q.items)) valueAnswer.set(id, ctx.chosen.get(q.id));
  }
  const adopts = (x) => {
    if (x === undefined) return false;
    if (askedRemoval.has(x.id)) return removal === OPTIONS.keepOut.id;
    if (heldBack.has(x.id)) return false;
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
    entries = bx.map((_, i) => ({ type: 'kept', b: i, c: cOfB.get(i) ?? null }));
  } else {
    cx.forEach((_, j) => {
      if (swapOfC.has(j)) {
        const i = swapOfC.get(j);
        entries.push(adopts(itemOf('swap', al.refKeys[i])) ? { type: 'swap', b: i, c: j } : { type: 'kept', b: i, c: null });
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
  const unplanned = [];
  for (const entry of entries) {
    if (entry.type === 'kept') {
      const key = keyOfB(entry.b);
      if (key === null || !oldSlots.has(key) || used.has(key)) continue;
      used.add(key);
      placed.push({ slot: structuredClone(oldSlots.get(key)), entry });
      continue;
    }
    const replaced = entry.type === 'swap' ? oldSlots.get(keyOfB(entry.b) ?? '') ?? null : null;
    if (entry.type === 'swap' && (replaced === null || replaced.managed === false)) continue;
    const item = entry.type === 'swap' ? itemOf('swap', al.refKeys[entry.b]) : itemOf('added', al.otherKeys[entry.c]);
    const created = newSlot(ctx, session, cx[entry.c], item, replaced, nextKey);
    if (created === null) continue;
    if (replaced !== null) {
      used.add(replaced.key);
      retired.push(replaced);
    }
    if (created.slot === null) unplanned.push(created);
    else placed.push({ slot: created.slot, entry, created });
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

  for (const p of placed) {
    if (p.entry === null || p.created || !unmanage.has(al.refKeys[p.entry.b])) continue;
    p.slot.managed = false;
    retired.push({ ...p.slot, unmanaged: true });
    ctx.adopted.push({
      kind: 'unmanage',
      scope: { session: session.key, slot: p.slot.key, trackId: p.slot.trackId },
      paths: ['/sessions', `/tracks/${p.slot.trackId}`],
      from: { managed: true },
      to: { managed: false },
      reason: { code: 'APP_SET_TYPES', params: { items: items.filter((x) => heldBack.has(x.id) && x.key === al.refKeys[p.entry.b]).map((x) => x.id) } },
    });
  }
  session.slots = placed.map((p) => p.slot);
  for (const slot of retired) retireIfUnused(ctx, slot.trackId, slot.unmanaged ? null : slot.key);
  for (const u of unplanned) ctx.adopted.push(u.adopted);
  const replacedKeys = new Set([...placed.map((p) => p.created?.replaces), ...unplanned.map((u) => u.replaces)].filter((k) => typeof k === 'string'));
  for (const slot of retired.filter((s) => !s.unmanaged && !replacedKeys.has(s.key))) {
    ctx.adopted.push({
      kind: 'remove',
      scope: { session: session.key, slot: slot.key, trackId: slot.trackId },
      paths: ['/sessions', `/tracks/${slot.trackId}`],
      from: { slot: slot.key, templateId: slot.templateId },
      to: null,
      reason: { code: 'APP_REMOVAL', params: { class: itemOf('removed', refKeyOf(slot.key))?.class ?? null } },
    });
  }
  for (const p of placed.filter((x) => x.created)) {
    ctx.adopted.push(p.created.adopted);
    ctx.adoptedSlots.push(p.slot.key);
    ctx.newSlots.push({ session: session.key, slotKey: p.slot.key, trackId: p.slot.trackId, templateId: p.slot.templateId });
  }
  const after = session.slots.map((s) => s.key);
  const keptOrder = after.filter((k) => before.includes(k));
  if (keptOrder.join(',') !== before.filter((k) => after.includes(k)).join(',')) {
    ctx.adopted.push({ kind: 'move', scope: { session: session.key }, paths: ['/sessions'], from: before, to: after, reason: { code: 'APP_REORDER', params: {} } });
  }
  const managedCount = session.slots.filter((s) => s.managed !== false).length;
  const managedBefore = arrayOf(ctx.plan.prescription.sessions.find((s) => s.key === session.key)?.slots).filter((s) => s.managed !== false).length;
  if (managedCount !== managedBefore && managedCount > 0) session.agreedCount = managedCount;

  for (const p of placed) {
    if (p.entry === null || p.entry.type !== 'kept' || p.created || p.slot.managed === false) continue;
    adoptSlotFields(ctx, session, p, { bx, cx, al, items, adopts, itemOf, reapply, params });
  }
  const layoutChanged = after.join(',') !== before.join(',') || items.some((x) => x.kind === 'superset' && adopts(x));
  if (layoutChanged && !reapply) {
    const groupsBefore = Object.fromEntries(arrayOf(ctx.plan.prescription.sessions.find((s) => s.key === session.key)?.slots).map((s) => [s.key, s.supersetGroup ?? null]));
    regroupSupersets(session, placed, bx, cx);
    const groupsAfter = Object.fromEntries(session.slots.map((s) => [s.key, s.supersetGroup ?? null]));
    const changedSlots = session.slots.filter((s) => Object.hasOwn(groupsBefore, s.key) && groupsBefore[s.key] !== groupsAfter[s.key]).map((s) => s.key);
    if (changedSlots.length > 0) {
      ctx.adopted.push({
        kind: 'superset',
        scope: { session: session.key, slots: changedSlots },
        paths: ['/sessions'],
        from: Object.fromEntries(changedSlots.map((k) => [k, groupsBefore[k]])),
        to: Object.fromEntries(changedSlots.map((k) => [k, groupsAfter[k]])),
        reason: { code: 'APP_SUPERSET', params: {} },
      });
    }
    const restChanged = new Set(items.filter((x) => x.kind === 'rest' && adopts(x)).map((x) => keyOfB(refPos.get(x.key))));
    splitPairRests(ctx, session, groupsBefore, restChanged, rr.splitRests);
  }

  const titleItem = itemOf('title');
  if (adopts(titleItem) && typeof C.title === 'string' && C.title !== '') {
    ctx.adopted.push({ kind: 'title', scope: { session: session.key }, paths: ['/sessions'], from: session.title, to: C.title, reason: { code: 'APP_RENAME', params: {} } });
    session.title = C.title;
  }
  const folderItem = itemOf('folder');
  const folderId = adopts(folderItem) ? C.folderId ?? null : null;
  if (adopts(folderItem)) {
    ctx.adopted.push({ kind: 'folder', scope: { session: session.key }, paths: [], from: B.folderId ?? null, to: folderId, reason: { code: 'APP_FOLDER', params: {} } });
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

// The split rule of [SYN 2.4] step 4: a former superset member that now stands alone, other than the last member of
// its former pair, and whose rest the same edit did not change, gets the plan's straight-set rest (`restSource`
// `plan`), never its pair rest (0 s for the first member) for C16 to ask about; the last member's round rest stays
// its straight-set rest, and a rest the user changed in the edit is theirs.
function splitPairRests(ctx, session, groupsBefore, restChanged, rests) {
  const head = ctx.plan.prescription.sessions.find((s) => s.key === session.key);
  const lastOf = new Map();
  for (const s of arrayOf(head?.slots)) if (Number.isInteger(s?.supersetGroup)) lastOf.set(s.supersetGroup, s.key);
  for (const slot of session.slots) {
    const group = groupsBefore[slot.key];
    if (!Number.isInteger(group) || Number.isInteger(slot.supersetGroup) || slot.managed === false) continue;
    if (lastOf.get(group) === slot.key || restChanged.has(slot.key) || !Number.isInteger(rests?.[slot.key])) continue;
    const from = { restSeconds: slot.restSeconds, restSource: slot.restSource };
    slot.restSeconds = rests[slot.key];
    slot.restSource = 'plan';
    ctx.adopted.push({
      kind: 'rest',
      scope: { session: session.key, slot: slot.key, trackId: slot.trackId },
      paths: ['/sessions'],
      from,
      to: { restSeconds: slot.restSeconds, restSource: 'plan' },
      reason: { code: 'APP_SUPERSET_SPLIT', params: { group } },
    });
  }
}

function adoptSlotFields(ctx, session, p, env) {
  const { bx, cx, al, adopts, itemOf, reapply, params } = env;
  const { out } = ctx;
  const slot = p.slot;
  const track = out.prescription.tracks[slot.trackId];
  if (!isObject(track)) return;
  const bi = p.entry.b;
  const key = al.refKeys[bi];
  const cEx = p.entry.c === null ? null : cx[p.entry.c];
  const bEx = bx[bi];
  const scope = { session: session.key, slot: slot.key, trackId: track.trackId };
  const trackPaths = ['/sessions', `/tracks/${track.trackId}/rx`, `/tracks/${track.trackId}/base`];

  const rest = itemOf('rest', key);
  if (cEx !== null && adopts(rest)) {
    const seconds = Math.round(cEx.restSeconds ?? 0);
    ctx.adopted.push({ kind: 'rest', scope, paths: ['/sessions'], from: { restSeconds: slot.restSeconds, restSource: slot.restSource }, to: { restSeconds: seconds, restSource: 'user' }, reason: { code: 'APP_REST', params: { rest: cEx.restSeconds ?? 0 } } });
    slot.restSeconds = seconds;
    slot.restSource = 'user';
  }

  const sets = finalSets(bEx, cEx, reapply, (s) => adopts(itemOf('setRemoved', key, s)), (s) => adopts(itemOf('setType', key, s)));
  const structure = !reapply && cEx !== null
    && env.items.some((x) => SET_STRUCTURE_KINDS.has(x.kind) && x.key === key && adopts(x));
  const rangeItems = cEx === null ? [] : env.items.filter((x) => x.kind === 'repRange' && x.key === key && adopts(x));
  const valueItems = cEx === null ? [] : env.items.filter((x) => x.kind === 'value' && x.key === key && adopts(x));
  if (!structure && rangeItems.length === 0 && valueItems.length === 0) return;
  const before = rxView(track);
  const warmBefore = structuredClone(slot.warmups);

  if (structure) {
    const working = Math.max(1, sets.filter((s) => s.type !== 'warmup').length);
    if (track.method === 'top_backoff' && isObject(track.rx.backoff)) track.rx.backoff.sets = Math.max(1, working - 1);
    else {
      track.rx.sets = working;
      track.base.sets = working;
    }
  }
  if (rangeItems.length > 0) {
    const first = rangeItems.map((x) => arrayOf(cEx.sets)[x.set]).find((s) => isObject(s) && s.type !== 'warmup') ?? null;
    const range = rangeFromSet(first);
    if (range !== null) {
      if (track.method === 'top_backoff' && isObject(track.rx.topSet)) track.rx.topSet.repRange = [...range];
      if (Array.isArray(track.base.repRange) || track.base.repRange === null) track.base.repRange = [...range];
      track.rx.repRange = [...range];
      if (typeof track.rx.target === 'number') track.rx.target = clamp(track.rx.target, range[0], range[1]);
      if (isObject(track.rx.topSet)) track.rx.topSet.target = clamp(track.rx.topSet.target, range[0], range[1]);
    }
  }
  const pinnedValues = valueItems.length > 0 && applyValues(track, sets, valueItems, params, ctx.nextVersion);
  if (structure || valueItems.some((x) => sets[x.set]?.type === 'warmup')) {
    slot.warmups = adoptWarmups(slot.warmups, sets, valueItems, track, params);
  }
  if (pinnedValues) ctx.pinned.add(track.trackId);
  const after = rxView(track);
  const kinds = [structure ? 'sets' : null, rangeItems.length > 0 ? 'range' : null, valueItems.length > 0 ? 'values' : null].filter(Boolean);
  ctx.adopted.push({
    kind: kinds.join('+'),
    scope,
    paths: trackPaths,
    from: { ...before, warmups: warmBefore },
    to: { ...after, warmups: structuredClone(slot.warmups) },
    reason: { code: 'APP_EDIT', params: { items: [...valueItems, ...rangeItems].map((x) => x.id), classes: [...new Set([...valueItems, ...rangeItems].map((x) => x.class))].sort() } },
  });
}

// The exercise's sets after the rebase: `C`'s, with a set type the user's change is not adopted for back at the
// baseline's type and removed sets put back unless their removal is adopted; the baseline's on "Re-apply plan".
function finalSets(bEx, cEx, reapply, removedAdopted, typeAdopted) {
  const bs = arrayOf(bEx?.sets);
  if (reapply || cEx === null) return bs.map((s) => structuredClone(s));
  const out = arrayOf(cEx.sets).map((s) => structuredClone(s));
  for (let s = 0; s < Math.min(out.length, bs.length); s += 1) {
    if ((out[s]?.type ?? null) !== (bs[s]?.type ?? null) && !typeAdopted(s)) out[s] = { ...out[s], type: bs[s]?.type ?? null };
  }
  for (let s = out.length; s < bs.length; s += 1) if (!removedAdopted(s)) out.push(structuredClone(bs[s]));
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

function applyValues(track, sets, valueItems, params, nextVersion) {
  const assisted = ASSISTANCE_TYPES.has(track.templateType ?? '');
  const adopted = adoptedValues(valueItems);
  const workingIdx = sets.flatMap((s, j) => (s.type === 'warmup' ? [] : [j]));
  const planKg = toKg(track.rx.load, track.unit, params);
  let changed = false;
  const weightsAt = (indexes, planValue) => indexes.map((j) => (adopted.get(j) && Object.hasOwn(adopted.get(j), 'weightKg') ? adopted.get(j).weightKg : planValue));
  const easiest = (list) => {
    const numbers = list.filter((v) => typeof v === 'number');
    if (numbers.length === 0) return null;
    return assisted ? Math.max(...numbers) : Math.min(...numbers);
  };
  const anyWeight = workingIdx.some((j) => adopted.get(j) && Object.hasOwn(adopted.get(j), 'weightKg'));
  if (anyWeight) {
    if (track.method === 'top_backoff' && isObject(track.rx.backoff)) {
      const [top, ...backoff] = workingIdx;
      const topKg = weightsAt([top], planKg)[0];
      track.rx.load = toC(topKg, track.unit, params);
      const backKg = easiest(weightsAt(backoff, toKg(track.rx.backoff.load, track.unit, params)));
      if (backoff.length > 0) {
        track.rx.backoff.load = toC(backKg, track.unit, params);
        if (track.rx.load !== null && track.rx.load > 0 && track.rx.backoff.load !== null) {
          track.rx.backoff.bp = clamp(Math.round((track.rx.backoff.load / track.rx.load) * BP_ONE), 0, BP_ONE);
        }
      }
    } else {
      track.rx.load = toC(easiest(weightsAt(workingIdx, planKg)), track.unit, params);
    }
    if (track.rx.load === null && track.state !== 'CALIBRATING') {
      track.state = 'CALIBRATING';
      track.stateSince = nextVersion;
    }
    changed = true;
  }
  const fixed = workingIdx.filter((j) => (sets[j]?.repRange ?? null) === null);
  const reps = fixed.map((j) => adopted.get(j)?.reps).filter((r) => Number.isInteger(r) && r >= REPS_MIN);
  if (reps.length > 0) {
    const r = Math.min(...reps);
    const range = Array.isArray(track.rx.repRange) ? track.rx.repRange : null;
    if (range === null || range[0] === range[1]) {
      track.rx.repRange = [r, r];
      track.base.repRange = [r, r];
      track.rx.target = r;
    } else {
      track.rx.target = clamp(r, range[0], range[1]);
    }
    changed = true;
  }
  const seconds = workingIdx.map((j) => adopted.get(j)?.durationSeconds).filter((v) => Number.isInteger(v) && v > 0);
  if (seconds.length > 0) {
    track.rx.durationSec = Math.min(...seconds);
    changed = true;
  }
  const metres = workingIdx.map((j) => adopted.get(j)?.distanceMeters).filter((v) => Number.isInteger(v) && v > 0);
  if (metres.length > 0) {
    track.rx.distanceM = Math.min(...metres);
    changed = true;
  }
  return changed || [...adopted.keys()].length > 0;
}

// The value fields each adopted item takes over, by set index: the residual of V4 and V5 (never the automatic or
// display fields, which are the plan's).
function adoptedValues(valueItems) {
  const adopted = new Map();
  for (const x of valueItems) {
    const fields = arrayOf(x.residual).length > 0
      ? x.residual
      : arrayOf(x.fields).filter((f) => !arrayOf(x.displayFields).includes(f) && !arrayOf(x.autoFields).includes(f));
    const at = adopted.get(x.set) ?? {};
    for (const f of fields) at[f] = x.to?.[f] ?? null;
    adopted.set(x.set, at);
  }
  return adopted;
}

// Ramp sets from the final set list: an existing ramp set keeps its reps and load percentage unless a value of it
// was adopted; a new one takes the routine's values, else the rules' default ramp step at its position.
function adoptWarmups(current, sets, valueItems, track, params) {
  const adopted = adoptedValues(valueItems);
  const workKg = toKg(track.rx.load, track.unit, params);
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

// A new slot and calibrating track for an exercise swapped in or added in the app [SYN 2.4 step 2]. Its type is the
// one reconciliation found (catalog, database or plan); without one, the exercise is planned without a load
// (`reps_only`, or `duration` for timed sets), so no load is ever moved in a direction its type would reverse, and the
// adoption is flagged `typeUnknown`. An exercise of an unplannable type, or one with neither reps nor a duration,
// stays the user's: no slot (`slot: null`), copied unchanged from Hevy (an unmanaged exercise, DESIGN.md 8.11).
function newSlot(ctx, session, cEx, item, replaced, nextKey) {
  const { out, params, nextVersion } = ctx;
  const templateId = cEx?.templateId ?? null;
  if (typeof templateId !== 'string' || templateId === '') return null;
  const declared = item?.kind === 'swap' ? item.toType : item?.templateType;
  const known = typeof declared === 'string';
  const templateType = known ? declared : unloadedType(cEx.sets);
  const working = arrayOf(cEx.sets).filter((s) => s?.type !== 'warmup');
  const title = (item?.kind === 'swap' ? item.toTitle : item?.title) ?? null;
  const reason = { code: replaced ? 'APP_SWAP' : 'APP_ADDITION', params: { class: item?.class ?? null, source: item?.source ?? null } };
  if (templateType === null || !PLANNABLE_TYPES.has(templateType)) {
    return {
      slot: null,
      replaces: replaced?.key ?? null,
      adopted: {
        kind: replaced ? 'swap' : 'add',
        scope: replaced ? { session: session.key, slot: replaced.key, trackId: replaced.trackId } : { session: session.key, templateId },
        paths: ['/sessions', ...(replaced ? [`/tracks/${replaced.trackId}`] : [])],
        from: replaced ? { slot: replaced.key, templateId: replaced.templateId, entryId: replaced.entryId } : null,
        to: { templateId, title, templateType: known ? declared : null, managed: false },
        reason: { ...reason, params: { ...reason.params, unmanaged: true } },
        unmanaged: true,
        ...(known ? {} : { typeUnknown: true }),
      },
    };
  }
  const key = nextKey();
  const entryId = item?.kind === 'swap' ? item.toEntryId ?? null : item?.entryId ?? null;
  const oldTrack = replaced ? out.prescription.tracks[replaced.trackId] ?? null : null;
  const timed = TIMED_TYPES.has(templateType);
  const firstRange = rangeFromSet(working.find((s) => isObject(s?.repRange)) ?? null);
  const fixedReps = working.map((s) => s?.reps).filter((r) => Number.isInteger(r) && r >= REPS_MIN);
  let repRange = null;
  if (!timed) {
    repRange = firstRange
      ?? (Array.isArray(oldTrack?.base?.repRange) ? [...oldTrack.base.repRange] : null)
      ?? (fixedReps.length > 0 ? [Math.min(...fixedReps), Math.max(...fixedReps)] : null)
      ?? [...params.addedRange];
  }
  const method = timed ? (templateType === 'duration' ? 'duration' : 'carry') : repRange !== null && repRange[0] === repRange[1] ? 'linear' : 'double';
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
    state: 'CALIBRATING',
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
    managed: true,
    noteMode: 'generated',
    origin: { slotType: 'adopted' },
    scheme: method,
    warmups: [],
    restSeconds: Math.round(cEx.restSeconds ?? 0),
    restSource: 'user',
    supersetGroup: null,
    cautionIds: [],
    extraRir: 0,
    alternatives: [],
    because: 'adopted',
    clearedRegions: [],
  };
  const adopted = {
    kind: replaced ? 'swap' : 'add',
    scope: { session: session.key, slot: key, trackId },
    paths: ['/sessions', `/tracks/${trackId}`, ...(replaced ? [`/tracks/${replaced.trackId}`] : [])],
    from: replaced ? { slot: replaced.key, templateId: replaced.templateId, entryId: replaced.entryId } : null,
    to: { slot: key, templateId, entryId, title, templateType },
    reason,
    needsTargets: true,
    prefill: working.map((s) => ({
      weightKg: s?.weightKg ?? null,
      reps: s?.reps ?? null,
      durationSeconds: s?.durationSeconds ?? null,
      distanceMeters: s?.distanceMeters ?? null,
    })),
  };
  if (replaced) {
    adopted.swapped = true;
    adopted.replaces = replaced.key;
  } else {
    adopted.added = true;
  }
  if (!known) adopted.typeUnknown = true;
  return { slot, adopted, replaces: replaced?.key ?? null };
}

// The load-free reading of an exercise whose type no input gives: reps (or a rep range) on a working set give
// `reps_only`, otherwise a positive duration gives `duration`; anything else cannot be planned without its type.
function unloadedType(sets) {
  const working = arrayOf(sets).filter((s) => isObject(s) && s.type !== 'warmup');
  if (working.some((s) => (Number.isInteger(s.reps) && s.reps > 0) || isObject(s.repRange))) return 'reps_only';
  if (working.some((s) => typeof s.durationSeconds === 'number' && s.durationSeconds > 0)) return 'duration';
  return null;
}

function regroupSupersets(session, placed, bx, cx) {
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

function secondPass(out, newSlots, pending) {
  const rt = out.runtime;
  for (const created of newSlots) {
    for (const p of pending) {
      if (p.templateId !== created.templateId) continue;
      const key = `${p.workoutId}@${created.slotKey}`;
      const taken = Object.values(rt.exposures).some((e) => isObject(e) && e.workoutId === p.workoutId && out.prescription.tracks[e.trackId]?.templateId === created.templateId);
      if (taken || Object.hasOwn(rt.exposures, key)) continue;
      rt.exposures[key] = {
        workoutId: p.workoutId,
        slotKey: created.slotKey,
        trackId: created.trackId,
        matchedBy: 'exercise',
        startTime: p.startTime,
        sets: structuredClone(p.sets),
        extras: structuredClone(arrayOf(p.extras)),
        droppedSets: p.droppedSets ?? 0,
        possiblePlaceholder: false,
        decisionId: null,
      };
      const L = rt.ledger[p.workoutId];
      if (isObject(L)) {
        L.exposureKeys = [...new Set([...arrayOf(L.exposureKeys), key])];
        if (L.status === 'ignored') {
          L.status = 'matched';
          L.matchedVersion = Number.isInteger(p.version) ? p.version : L.matchedVersion ?? null;
        }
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
 * touched. A merged note above `notes.hardCapChars` keeps Hevy's text, apart from the STOP line added where the note
 * step put it or removed from a note it left, and stores the lines of its intact labels unchanged. Everywhere else the
 * commit stores, per label, this run's line, whether or not the merge wrote it (E11f, E11i to k).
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
 *   string[]>>, writes?: string[], answers?: object, rules: {get(key: string): any}}} x `lines[session][slot]`: the
 *   note step's lines of every managed slot of each routine it rendered, as they will be written (DO, HOW, PROGRESS,
 *   SWAP, and STOP on the slot `placeStopLine` names; a slot in the user's mode has only the STOP line when it carries
 *   it); a routine `lines` does not name is not merged and keeps its stored lines;
 *   `refreshable[session][slot]`: HOW or SWAP where a trigger of DESIGN.md 10.6 renders it again (DO and PROGRESS are
 *   always refreshable, `notes.refreshableLabels`); `writes`: the sessions this run writes (`needWrite`, 2.5 step 5);
 *   `answers`: the `answers/1` file
 * @returns {{sessions: Record<string, {status: 'merged' | 'skipped', notes: Record<string, {note: string | null,
 *   status: string, hardCap: boolean}>, generatedLines: Record<string, Record<string, string>>,
 *   noteModes: Record<string, 'user'>, userRoutineLines: string[] | null, questions: string[]}>,
 *   questions: Question[]}} `notes[slot].note` is the exercise note to write (null leaves it empty), `generatedLines`
 *   what the commit stores for a merged routine; `questions` are in asking order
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

function mergeSessionNotes(plan, session, rr, status, rebased, x, env, written) {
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
    let m;
    if (userMode && normText(current) === null && Object.keys(last).length > 0) {
      m = userModeCleared(last, next, answers, env);
    } else {
      m = mergeNote({ last, current: inHevy || !fresh ? current : null, next, refreshable: userMode ? [] : refreshable, safetyLabels: env.safetyLabels, answers, routineCleared });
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
    const tooLong = typeof m.note === 'string' && typeof env.hardCap === 'number' && m.note.length > env.hardCap && normText(current) !== null;
    if (tooLong) {
      const capped = cappedNote(current, last, next, env.safetyLabels);
      result.notes[slot.key] = { note: capped.note, status: 'hard-cap', hardCap: true };
      result.generatedLines[slot.key] = capped.lines;
      continue;
    }
    result.notes[slot.key] = { note: m.note ?? null, status: m.status, hardCap: false };
    result.generatedLines[slot.key] = next;
  }

  if (rr.unexplained === true && written) {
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

// The hard cap (2.3.8): Hevy's text stays, our safety lines follow the note step (added after our last intact line,
// or removed from a note they left), and the commit keeps the stored line of every label still intact in Hevy.
function cappedNote(current, last, next, safetyLabels) {
  const lines = (normText(current) ?? '').split('\n');
  const intact = (label) => typeof last[label] === 'string' && lines.includes(normText(last[label]));
  for (const label of safetyLabels) {
    const at = typeof last[label] === 'string' ? lines.indexOf(normText(last[label])) : -1;
    if (next[label] === undefined && at >= 0) lines.splice(at, 1);
    if (next[label] !== undefined && at < 0 && !lines.includes(next[label])) {
      const ours = lines.map((line, i) => (Object.values(last).some((l) => normText(l) === line) ? i : -1)).filter((i) => i >= 0);
      lines.splice(ours.length > 0 ? ours[ours.length - 1] + 1 : lines.length, 0, next[label]);
    }
  }
  const kept = {};
  for (const label of new Set([...Object.keys(last), ...Object.keys(next)])) {
    if (!safetyLabels.includes(label) && intact(label)) kept[label] = last[label];
    else if (next[label] !== undefined) kept[label] = next[label];
  }
  return { note: normText(lines.join('\n')), lines: kept };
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
// Small helpers

function rxView(track) {
  const rx = track?.rx ?? {};
  return {
    load: rx.load ?? null,
    sets: rx.sets ?? null,
    repRange: structuredClone(rx.repRange ?? null),
    target: rx.target ?? null,
    backoff: isObject(rx.backoff) ? { sets: rx.backoff.sets, load: rx.backoff.load, bp: rx.backoff.bp } : null,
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
