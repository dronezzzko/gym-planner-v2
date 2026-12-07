import path from 'node:path';
import { fillMissingTemplates, loadCatalog } from '../catalog/sync.mjs';
import { loadLinks } from '../catalog/links.mjs';
import { resolveEntries } from '../catalog/resolve.mjs';
import { liveBodies } from '../load/history.mjs';
import { ENGINE_VERSION, decide } from '../progress/decide.mjs';
import { dueState, reentryDue } from '../progress/recalculate.mjs';
import { WRITTEN_STATUSES, journalSummary, readJournal, recoverJournal } from '../store/journal.mjs';
import { readPlan } from '../store/plan-store.mjs';
import { listVersions, planFileLabel, readVersion, runDirOf, RUNS_DIR } from '../store/versions.mjs';
import {
  BODY_WEIGHT_TREND, WORKOUT_CACHE_SCHEMA, loadBodyWeights, loadWorkoutCache, syncBodyWeight, syncWorkouts,
} from '../sync/cache.mjs';
import { questionId, reconcile } from '../sync/reconcile.mjs';
import { EngineError, fail } from '../util/errors.mjs';
import { readJson, writeJsonAtomic } from '../util/fsx.mjs';
import { day as dayOf, parseInstant } from '../util/time.mjs';
import { writeAccount } from './_hevy.mjs';
import { LIST_CAPS, capList, pausedFromError, pausedResult } from './_output.mjs';

/**
 * `recalc-sync --plan <id> [--as-of D]` (DESIGN.md 5.2, 5.3 "reconcile report", 11.4 step 3; [SYN 2.1, 2.2, 2.3,
 * 2.8]): GET requests only. With an open journal it stops at phase 0: the report carries `pendingApply` and the
 * `pending` question, and no run folder is written (the open run's folder holds its apply record). Otherwise, in Hevy
 * mode: the account, the body measurements, the shared workout cache, the history templates the catalog lacks, every
 * routine of the account (paged, then each active plan routine missing from the pages by id) and the plan folder; then
 * the pure `reconcile` with the progression's `decide` for the exactly-once repairs. A local-only plan reads nothing
 * from Hevy and reports `LOCAL_ONLY_PLAN`.
 *
 * Once the sync has finished it always writes `runs/<run>/reconcile.json` (the whole report, machine fields included,
 * plus the head it was built from and the account's routine ids for C20) and prints the report without its machine
 * fields, each routine's items cut to their kind, key and class, and its workout rows capped at `LIST_CAPS.workouts`
 * (they grow with the workouts logged since the last run; `truncated.workouts` counts the rows left out, which the run
 * folder keeps for the preview; R-02-016). A paused read writes no run folder (5.1).
 * `nothingNew` holds only when the report's own does and no temporary state is due at `runAt` (`dueState`).
 * `--as-of D` evaluates the run at `D` 00:00 UTC instead of now (the due state, the re-entry gap and the body-weight
 * window); the sync itself always reads Hevy as it is now.
 * @param {{plan: string, 'as-of'?: string}} flags
 * @param {import('./_context.mjs').CommandContext} ctx
 */
export async function run(flags, ctx) {
  const { paths } = ctx;
  const planId = flags.plan;
  const head = readPlan(paths, planId);
  const runAt = flags['as-of'] === undefined ? ctx.nowIso() : `${ctx.asOf(flags['as-of'])}T00:00:00.000Z`;
  const journal = readJournal(paths, planId);
  if (journal !== null) return openJournalResult(ctx, head, journal);

  const runId = runIdFor(head);
  const local = head.hevy?.mode === 'local-only';
  const synced = local ? localState(ctx, runAt) : await hevyState(ctx, head, runAt);
  if (synced.paused) return synced.paused;

  const taxonomy = ctx.taxonomy();
  const db = ctx.database();
  const R = ctx.rules();
  const catalog = local ? null : loadCatalog(paths);
  const links = loadLinks(paths);
  const resolution = resolveEntries(db, catalog, links, taxonomy);
  const report = reconcile(head, synced.cache, synced.reads, {
    runId,
    rules: R,
    versions: versionIndex(paths, planId, head),
    decide,
    engineVersion: ENGINE_VERSION,
    folderDeleted: synced.folderDeleted,
    ...(catalog ? { catalog } : {}),
    db,
    taxonomy,
    links,
  });
  if (local) report.info = [{ code: 'LOCAL_ONLY_PLAN', params: {} }, ...report.info];

  const noNewExposure = report.workouts.every((w) => !Array.isArray(w.exposures) || w.exposures.length === 0);
  const full = {
    ...report,
    nothingNew: report.nothingNew === true && !dueState(head, { runAt }),
    pendingApply: null,
    reentryDue: noNewExposure ? reentryDue(head, { runAt, db, rules: R, resolution }) : null,
    sync: synced.sync,
    mode: local ? 'local-only' : 'hevy',
    verification: head.header?.verification ?? null,
    bodyWeight: synced.bodyWeight,
    checkin: { ask: checkinTopics(head, synced.bodyWeight), painHolds: painHoldRegions(head) },
    runAt,
    head: { version: head.header.version, contentHash: head.header.contentHash },
    accountRoutineIds: synced.accountRoutineIds,
  };
  writeJsonAtomic(path.join(runDirOf(paths, planId, runId), RECONCILE_FILE), full);
  const truncated = {};
  return { data: printable(full, truncated), truncated };
}

/** The run folder's reconcile report (DESIGN.md section 3 `runs/<run-id>/`). */
export const RECONCILE_FILE = 'reconcile.json';

const RUN_DIGITS = 4;
const MS_PER_DAY = 86_400_000;
const MACHINE_FIELDS = ['params', 'runtime', 'head', 'accountRoutineIds', 'runAt'];
const ROUTINE_FIELDS = ['session', 'routineId', 'state', 'unexplained', 'mirror', 'stale', 'counts', 'notes', 'routineNote', 'observations'];
const FINISH = Object.freeze({
  id: 'finish',
  label: 'Finish update',
  description: 'The interrupted save is finished: what is still missing is written, and nothing is written twice.',
});
const DISCARD = Object.freeze({
  id: 'discard',
  label: 'Discard it',
  description: 'The interrupted save is dropped; nothing of it reached Hevy, and the plan stays as it was.',
});
const ALWAYS_ASKED = ['pain', 'recovery', 'sessionsFelt', 'swaps', 'profileChanges'];

/**
 * The run id of the next run of a plan: `run-` and the head's `runtime.runCounter` plus one, four digits at least
 * ([SYN 2.7]: never from a clock).
 * @param {object} head
 * @returns {string}
 */
export function runIdFor(head) {
  const counter = Number.isInteger(head?.runtime?.runCounter) ? head.runtime.runCounter : 0;
  return `run-${String(counter + 1).padStart(RUN_DIGITS, '0')}`;
}

/**
 * The reconcile report of a run, as `recalc-sync` wrote it.
 * @param {{plans: string}} paths
 * @param {string} planId
 * @param {string} runId
 * @returns {object}
 * @throws {EngineError} RUN_NOT_FOUND when the run has no report (or an unreadable one)
 */
export function readReport(paths, planId, runId) {
  const file = path.join(runDirOf(paths, planId, runId), RECONCILE_FILE);
  let report;
  try {
    report = readJson(file);
  } catch (error) {
    if (!(error instanceof EngineError)) throw error;
    report = null;
  }
  if (!isObject(report) || report.planId !== planId || report.runId !== runId || !isObject(report.params) || !isObject(report.head)) {
    fail(
      'RUN_NOT_FOUND',
      `Plan ${planId} has no finished sync for ${runId} (${planFileLabel(planId, RUNS_DIR, runId, RECONCILE_FILE)}). Run recalc-sync --plan ${planId} first.`,
      { planId, runId },
    );
  }
  return report;
}

/**
 * Every committed snapshot of the plan by version number (the matching of [SYN 2.3.3] walks them); a snapshot that
 * is missing or fails its check is left out, so `reconcile` reports PLAN_VERSION_MISSING only if it needs it.
 * @param {{plans: string}} paths
 * @param {string} planId
 * @param {object} head
 * @returns {Map<number, object>}
 */
export function versionIndex(paths, planId, head) {
  const out = new Map();
  for (const row of listVersions(paths, planId)) {
    if (row.problem || row.version === head.header.version) continue;
    try {
      out.set(row.version, readVersion(paths, planId, row.version));
    } catch (error) {
      if (!(error instanceof EngineError)) throw error;
    }
  }
  return out;
}

/**
 * An empty workout cache: a local-only plan compares nothing with Hevy.
 * @returns {object}
 */
export function emptyWorkoutCache() {
  return { schema: WORKOUT_CACHE_SCHEMA, since: null, lastFullPullAt: null, knownIds: [], workouts: {} };
}

// ---------------------------------------------------------------------------------------------------------------
// Phase 0 [SYN 2.1]

async function openJournalResult(ctx, head, journal) {
  const planId = head.planId;
  const summary = journalSummary(planId, journal);
  let discardable = null;
  if (journal.damaged !== true && head.hevy?.mode !== 'local-only') {
    const recovery = await recoverJournal(ctx.hevy(), journal);
    discardable = recovery.entries.every((e) => !WRITTEN_STATUSES.includes(e.status) && e.status !== 'unknown');
  }
  const options = discardable === true ? [FINISH, DISCARD] : [FINISH];
  const question = {
    id: questionId({ kind: 'pending', routineId: null, itemKeys: [String(summary.runId)], current: null }),
    kind: 'pending',
    header: 'Update',
    text: `An earlier save of this plan stopped before it finished (${summary.written} written, ${summary.remaining} remaining). It is finished or dropped before anything new is planned.`,
    options: options.map((o) => ({ ...o })),
    recommended: FINISH.id,
    session: null,
    routineId: null,
    sessions: [],
    items: [],
    command: summary.command,
  };
  return {
    data: {
      schema: 'reconcile-report/1',
      planId,
      runId: null,
      nothingNew: false,
      pendingApply: summary,
      reentryDue: null,
      sync: null,
      mode: head.hevy?.mode === 'local-only' ? 'local-only' : 'hevy',
      workouts: [],
      routines: [],
      repairs: [],
      questions: [question],
      observations: { rangedUpdated: 0, rangedKept: 0, fixedUpdated: 0, fixedKept: 0 },
      info: [{ code: 'APPLY_OPEN', params: { runId: summary.runId } }],
      verification: head.header?.verification ?? null,
      bodyWeight: null,
      checkin: { ask: [], painHolds: [] },
    },
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Phase 1 [SYN 2.2]

function localState(ctx, runAt) {
  return {
    paused: null,
    cache: emptyWorkoutCache(),
    reads: new Map(),
    folderDeleted: false,
    sync: null,
    bodyWeight: storedBodyWeight(ctx.paths, runAt),
    accountRoutineIds: null,
  };
}

async function hevyState(ctx, head, runAt) {
  const { paths } = ctx;
  const client = ctx.hevy();
  const paused = (waitSec, reason) => ({ paused: pausedResult({ runId: null, complete: false }, waitSec, reason) });
  try {
    const account = await client.getUserInfo();
    writeAccount(paths, account, ctx.now());
    const bodyWeight = await syncBodyWeight(client, paths, { nowMs: ctx.now() });
    if (bodyWeight.complete !== true) return paused(bodyWeight.waitSec ?? 0);
    const sync = await syncWorkouts(client, paths, { nowMs: ctx.now() });
    if (sync.complete !== true) return paused(sync.waitSec ?? 0);
    const cache = loadWorkoutCache(paths);
    await fillMissingTemplates(client, paths, historyTemplateIds(cache), { nowMs: ctx.now() });
    const listed = await client.listAll('routines');
    if (listed.complete !== true) return paused(listed.waitSec ?? 0);
    const byId = routinesById(listed.items);
    const reads = new Map();
    for (const binding of activeBindings(head)) {
      if (binding.status !== 'active') continue;
      const id = binding.routineId;
      reads.set(id, byId.has(id) ? { status: 'present', routine: byId.get(id) } : await client.getRoutine(id));
    }
    let folderDeleted = false;
    if (Number.isFinite(head.hevy?.folderId)) folderDeleted = (await client.getFolder(head.hevy.folderId)).status === 'deleted';
    return {
      paused: null,
      cache,
      reads,
      folderDeleted,
      sync: {
        since: sync.since,
        nextSince: sync.nextSince,
        eventPages: sync.eventPages,
        events: sync.events,
        count: { remote: sync.countCheck.remote, expected: sync.countCheck.known },
        fullPull: sync.fullPull,
        feedUnsettled: sync.feedUnsettled,
        workouts: sync.workouts,
        new: sync.newIds.length,
        amended: sync.amendedIds.length,
        deleted: sync.deletedIds.length,
      },
      bodyWeight: bodyWeightOf(bodyWeight.latest, sameDay(runAt, ctx.nowIso()) ? bodyWeight.trendCovered : trendCovered(loadBodyWeights(paths).entries, runAt)),
      accountRoutineIds: [...byId.keys()].sort(),
    };
  } catch (error) {
    if (error instanceof EngineError && error.code === 'READ_BUDGET_WAIT') return { paused: pausedFromError(error, { runId: null, complete: false }) };
    throw error;
  }
}

function activeBindings(head) {
  const out = [];
  for (const s of Array.isArray(head?.prescription?.sessions) ? head.prescription.sessions : []) {
    if (!isObject(s) || s.status === 'retired') continue;
    const b = head.hevy?.bindings?.[s.key];
    if (isObject(b) && typeof b.routineId === 'string') out.push(b);
  }
  return out;
}

// Pages can repeat an id while the list moves; the later `updated_at` wins [SYN 2.2 step 5].
function routinesById(items) {
  const out = new Map();
  for (const r of Array.isArray(items) ? items : []) {
    if (!isObject(r) || typeof r.id !== 'string') continue;
    const had = out.get(r.id);
    if (had === undefined || !(parseInstant(had.updated_at) > parseInstant(r.updated_at))) out.set(r.id, r);
  }
  return out;
}

function historyTemplateIds(cache) {
  const ids = new Set();
  for (const body of liveBodies(cache)) {
    for (const exercise of Array.isArray(body.exercises) ? body.exercises : []) {
      if (typeof exercise?.templateId === 'string' && exercise.templateId !== '') ids.add(exercise.templateId);
    }
  }
  return ids;
}

// ---------------------------------------------------------------------------------------------------------------
// The report's command fields (DESIGN.md 5.3)

function storedBodyWeight(paths, runAt) {
  let entries = [];
  try {
    entries = loadBodyWeights(paths).entries;
  } catch (error) {
    if (!(error instanceof EngineError)) throw error;
  }
  return bodyWeightOf(entries.at(-1) ?? null, trendCovered(entries, runAt));
}

function bodyWeightOf(latest, covered) {
  return { ...(isObject(latest) && typeof latest.date === 'string' ? { latestDate: latest.date } : {}), trendCovered: covered === true };
}

// R-09-045: at least two measurements dated within the window before `runAt` lie at least the span apart.
function trendCovered(entries, runAt) {
  const today = dayOf(runAt);
  const days = (Array.isArray(entries) ? entries : [])
    .map((e) => dayOf(`${e?.date}T00:00:00Z`))
    .filter((d) => Number.isFinite(d) && d <= today && d > today - BODY_WEIGHT_TREND.windowDays);
  if (days.length < BODY_WEIGHT_TREND.minMeasurements) return false;
  return Math.max(...days) - Math.min(...days) >= BODY_WEIGHT_TREND.minSpanDays;
}

function sameDay(a, b) {
  return Math.floor(parseInstant(a) / MS_PER_DAY) === Math.floor(parseInstant(b) / MS_PER_DAY);
}

// 11.4 step 5: the check-in topics; the body-weight trend only for a lean goal the measurements do not cover.
function checkinTopics(head, bodyWeight) {
  const ask = [...ALWAYS_ASKED];
  const goals = Array.isArray(head?.profile?.goals) ? head.profile.goals : [];
  if (goals.includes('lean') && bodyWeight?.trendCovered !== true) ask.push('bodyWeightTrend');
  return ask;
}

// The regions of active pain holds, always followed up at the check-in (11.4 step 5); local text, never sent to Hevy.
function painHoldRegions(head) {
  const out = new Set();
  for (const o of Object.values(head?.prescription?.overlays ?? {})) {
    const region = o?.kind === 'PAIN_REDUCTION' ? o.reason?.params?.region : null;
    if (typeof region === 'string' && region !== '') out.add(region);
  }
  return [...out].sort();
}

// Stdout (5.2): no machine field, no routine as Hevy holds it; the workout rows capped (R-02-016), a routine's items
// cut to kind, key and class and a repair to its outcome (its stored track states stay in the run folder).
function printable(full, truncated) {
  const out = {};
  for (const [k, v] of Object.entries(full)) if (!MACHINE_FIELDS.includes(k)) out[k] = v;
  out.workouts = capList(Array.isArray(full.workouts) ? full.workouts : [], LIST_CAPS.workouts, 'workouts', truncated);
  out.routines = (Array.isArray(full.routines) ? full.routines : []).map((r) => {
    const row = {};
    for (const k of ROUTINE_FIELDS) if (r[k] !== undefined) row[k] = r[k];
    row.items = (Array.isArray(r.items) ? r.items : []).map((x) => ({ kind: x.kind, key: x.key, class: x.class }));
    return row;
  });
  out.repairs = (Array.isArray(full.repairs) ? full.repairs : []).map((x) => ({
    decisionId: x.decisionId,
    trackId: x.trackId,
    result: x.result,
    reason: x.reason,
    workouts: x.workouts,
  }));
  return out;
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
