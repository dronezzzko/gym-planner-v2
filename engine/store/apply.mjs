import fs from 'node:fs';
import path from 'node:path';
import { loadCatalog } from '../catalog/sync.mjs';
import { loadLinks, saveLinks } from '../catalog/links.mjs';
import { normType, resolveEntries } from '../catalog/resolve.mjs';
import { loadDatabase, loadTaxonomy } from '../db/load.mjs';
import { RUN_MAX_AGE_HOURS, tokenInputOf, verifyRun } from '../guard/token.mjs';
import { stampMatches, validatePlan } from '../plan/validate.mjs';
import { ALWAYS_SHOWN } from '../progress/proposals.mjs';
import { refitPlan } from '../progress/recalculate.mjs';
import { canonRoutine, writeDiffs } from '../sync/canonical.mjs';
import { SKEW_MS } from '../sync/classify.mjs';
import { canonicalJson, contentHash } from '../util/canonical.mjs';
import { EngineError, fail } from '../util/errors.mjs';
import { readJson, withLock, writeJsonAtomic, writeTextAtomic } from '../util/fsx.mjs';
import { parseInstant } from '../util/time.mjs';
import {
  FINAL_STATUSES,
  JOURNAL_SCHEMA,
  WRITTEN_STATUSES,
  applyCommand,
  applyStarted,
  classifyEntry,
  deleteJournal,
  findCustomTemplates,
  findFolders,
  findRoutines,
  journalOpen,
  journalSummary,
  markApplyStarted,
  preState,
  readJournal,
  routineHash,
  writeJournal,
} from './journal.mjs';
import { renderPlanMarkdown } from './markdown.mjs';
import { commitPlan, findNameClash, pruneRuns } from './plan-store.mjs';
import {
  JOURNAL_FILE,
  PHRASEBOOK_FILE,
  PLAN_FILE,
  PLAN_MARKDOWN_FILE,
  PREVIEW_FILE,
  RUN_ID_PATTERN,
  RUNS_DIR,
  WRITEPLAN_FILE,
  applyDiff,
  contentHashOf,
  diffPrescriptions,
  planDirOf,
  planFileLabel,
  pointerOf,
  prescriptionOf,
  readHeadOrNull,
  readVersion,
  runDirOf,
  uncoveredPaths,
} from './versions.mjs';
import { CUSTOM_TEMPLATE_PREFIX, isTemplatePlaceholder, readRunPhrasebook, requestDigest, requestPath } from './writeplan.mjs';

/**
 * The only apply path (DESIGN.md 4.14, 5.2 `apply`, 7.5; [SYN 2.6, 2.7]): a dry run by default; with `confirm`, the
 * token check, the re-validation of the staged plan, the journal, every write with its pre-write check, id recording
 * and read-back, and the commit. Recovery of an interrupted apply ([SYN 2.1]) is the same command run again.
 *
 * @typedef {object} ApplyContext
 * @property {{plans: string, cache: string, root?: string}} paths `statePaths(env)`
 * @property {string} planId
 * @property {string} runId
 * @property {string} token the token the preview printed
 * @property {boolean} confirm `--confirm`: without it nothing is written to Hevy or committed
 * @property {boolean} [discard] `--discard`: deletes this run's open journal when nothing of it was written
 * @property {import('../hevy/client.mjs').HevyClient | ((opts: {allowWrites: boolean}) =>
 *   import('../hevy/client.mjs').HevyClient) | null} client a client, or a factory that `applyRun` calls only after
 *   the token check (with `allowWrites: true` for a confirmed apply, so no write-enabled client exists before it,
 *   DESIGN.md 4.19); a local-only or write-free run needs none
 * @property {number} nowMs the command's instant (epoch ms): the 24-hour check, the journal's start and every stamp
 *   the commit records (`appliedAt`, `activeFrom`, `verification.at`, `sync.lastRunAt`)
 * @property {() => number} [now] the real-time clock during the run (journal send and settle times, which the POST
 *   recovery search matches against Hevy's `created_at`); default `nowMs`
 * @property {object} rules the Rules object
 * @property {{db?: object, taxonomy?: object, resolution?: object, catalog?: object | null, links?: object,
 *   phrasebook?: object | null, account?: {isPro: boolean} | null}} [inputs] the current inputs the staged plan is
 *   re-validated against; what is missing is loaded from the state folders (taxonomy, database, cached catalog, links,
 *   `.cache/hevy/user.json`) and the run folder (`runs/<run-id>/phrasebook.json`, the phrasebook the preview stamped
 *   the staged plan with, pinned by the hash preview.json records)
 */

const WRITE_FREE_STOPS = new Set([
  'WRITE_BUDGET_WAIT',
  'READ_BUDGET_WAIT',
  'HEVY_RATE_LIMITED',
  'HEVY_KEY_INVALID',
  'HEVY_NO_KEY',
  'WRITE_GUARD',
  'ENDPOINT_NOT_ALLOWED',
  'NON_FINITE_NUMBER',
  'TEST_MODE_REAL_HOST',
  'BASE_URL_REFUSED',
]);
const REFUSALS = new Set([
  'HEVY_REQUEST_REJECTED',
  'HEVY_FORBIDDEN',
  'HEVY_ROUTINE_LIMIT',
  'HEVY_CUSTOM_EXERCISE_LIMIT',
  'HEVY_ROUTINE_NOT_FOUND',
  'HEVY_NOT_FOUND',
  'HEVY_ENDPOINT_CHANGED',
]);
const UNSURE = new Set(['HEVY_SERVER_ERROR', 'HEVY_UNREACHABLE']);
const ROUTINE_KINDS = new Set(['create', 'content', 'label', 'unretire', 'reuse', 'retire']);
const SESSION_WRITES = new Set(['create', 'content', 'label', 'unretire', 'reuse']);
const UNWRITTEN = new Set(['changed-during-run', 'failed']);
// The changelog kinds of a progression decision's rx change ([PRO 2.16] step 6; recalculate.mjs itemsForDecision).
const DECISION_ITEM_KINDS = new Set(['LOAD_UP', 'REPS_UP', 'REBASED', 'LOAD_DOWN', 'LINEAR_RESET', 'TOP_SET_AUTOREG', 'CALIBRATED', 'RULES_UPDATE']);
const DECISION_CEILING_RULE = 'progression.ceiling';
const RUN_REFIT_RULE = 'progression.refit';
const TRACK_PROPOSAL_KINDS = new Set(['STALL', 'COARSE_STEP', 'PROGRESS_BEYOND', 'AT_MINIMUM_LOAD', 'SKIP']);
const PLAN_SET_PROPOSALS = new Set(['VOLUME_UP', 'VOLUME_DOWN']);
const USER_CACHE = ['hevy', 'user.json'];
const WRITEPLAN_SCHEMA = 'writeplan/1';
const CREATED_TEMPLATE_RULE = 'apply.customTemplate';
const HOUR_MS = 3_600_000;
// What `newJournal` takes from the preview, which an open journal must hold as it was derived (`pinnedJournal`).
const PINNED_HEADER = ['schema', 'planId', 'runId', 'token', 'fromVersion', 'toVersion', 'mode', 'staged', 'manual'];
const PINNED_ENTRY = ['index', 'op', 'kind', 'session', 'routineId', 'entryId', 'consent', 'method', 'path', 'title', 'fill', 'trackKeys', 'preUpdatedAt', 'preHash', 'pushed'];
// What an apply learns from Hevy, the only part of an entry taken from the journal file.
const LEARNED_ENTRY = ['existingIds', 'status', 'sentAt', 'answered', 'newId', 'readBack', 'fields', 'error', 'at'];
const ENTRY_STATUSES = new Set(['pending', 'verified', 'mismatch', 'changed-during-run', 'failed', 'written', 'not-written', 'unknown']);
// The client errors that mean Hevy could not be asked at all, which a resume reports as they are.
const CLIENT_UNUSABLE = new Set(['HEVY_NO_KEY', 'HEVY_KEY_INVALID', 'TEST_MODE_REAL_HOST', 'BASE_URL_REFUSED', 'ENDPOINT_NOT_ALLOWED']);
const NOTHING_GONE = new Set();
// The POSTs a resume looks up in Hevy before sending, whatever the journal records of them (review CSR-01). A custom
// template's lookup is the listing of custom templates `runEntry` makes before every send.
const LOOKED_UP = new Set(['folder', 'create']);

/**
 * Applies a previewed run (DESIGN.md 4.14). Without `confirm` it is a dry run: after the same checks a confirmed
 * apply makes before its journal (the token, the stamp against the current inputs, the validator, the
 * no-silent-change check), it writes `runs/<run-id>/writeplan.json` with every request `--confirm` would send
 * (method, path, full body; a build's routine POSTs name the folder id they take from the folder POST) and returns
 * their digest; nothing reaches Hevy or the plan. With `confirm` it writes the journal first, then sends each write
 * in order: a PUT only after a fresh GET shows the routine as the preview read it (else `changed-during-run`,
 * skipped), every returned id recorded in the journal before the next write, a POST that answered without an id never
 * sent again but looked up, a write whose outcome a timeout or 5xx left open read back before anything else, and
 * every written routine read back and compared with what was sent (`verified` or `mismatch`); a write Hevy confirmed
 * whose read-back failed is read back again on the resume, never re-classified. A 400, 403 or 404 ends that entry
 * with nothing written. A custom exercise is created only when the account has no custom template of that exact title;
 * one of the same type is used instead, and any other same-title template fails the entry, so nothing is bound to a
 * template of another type. The re-validation passes what the preview recorded (4.12): `userOwned` at recalc and
 * rollback; the head's `pushed`, `written` and the routines held back (`held`) there and at a build that replaces a
 * plan in place; a build's draft loads as `draft.loads`. When every entry is settled the staged version is committed
 * ([SYN 2.7]) with the new Hevy ids (a consented custom exercise's slots and tracks take the id of the template created
 * for it in place of `custom:<entryId>`), the read-back of each written routine as its baseline and the verification; a
 * resolved routine that got no entry takes the state the preview acknowledged as its baseline with this run's
 * generated lines; a held or skipped routine, and one whose entry ended `changed-during-run` or `failed`, keeps its
 * `pushed` record. For those last ones the commit is `partial`: `withholdDecisions` lets their own tracks' decisions
 * wait (the re-fit of each decision's `stateBefore`, its exposures open) and the result is validated with those
 * sessions held and stamped when it passes. `runtime.sync.pendingWrites` lists the held and unwritten sessions.
 * Otherwise the journal stays open and the same command resumes it, even after the 24-hour limit once part of it is
 * in Hevy, without writing anything twice. A resume, a dry run and a discard first check the open journal against the preview the token
 * verified and take from it only what the apply learned from Hevy (`pinnedJournal`), so every request is the preview's;
 * before a resume sends anything, each id the journal learned is read back from Hevy and must name what its request
 * made (`confirmLearned`), and a journal of which Hevy holds nothing gets the checks of a first apply (the 24 hours,
 * the stamp, the validator). A resume looks up every folder and routine POST still open before sending it, from the
 * preview's instant on, whatever the journal records of it, and takes a single hit as written (two or more stop it,
 * unknown); the first confirmed apply leaves `runs/<run-id>/apply-started.json` before its first request, so an apply
 * of a run whose journal is gone looks its POSTs up the same way instead of starting over (review CSR-01). The staged
 * plan is re-checked with the phrasebook the preview kept in the run folder, which the commit installs as the plan's.
 * @param {ApplyContext} ctx
 * @returns {Promise<object>} dry run: `{dryRun: true, writePlan, wouldWrite, localCommit}`; confirmed: `{applied:
 *   true, version, verification, writes, retired, partial}`; discard: `{discarded}`
 * @throws {EngineError} PLAN_NOT_FOUND, RUN_NOT_FOUND, PLAN_NAME_CLASH (a first version named like another local
 *   plan; exit 2); PLAN_HASH_MISMATCH (also a head changed outside the planner while a journal is open), PLAN_LOCKED
 *   (exit 3);
 *   TOKEN_MISMATCH (also an open journal of the run that no longer matches its preview, `details.reason: "journal"`),
 *   RUN_SUPERSEDED, RUN_STALE, QUESTIONS_OPEN, VALIDATION_STAMP_MISSING, VALIDATION_FAILED, WRITE_GUARD,
 *   JOURNAL_OPEN, JOURNAL_NOT_DISCARDABLE (exit 5; nothing written); PARTIAL_APPLY, WRITE_BUDGET_WAIT (exit 6: the
 *   journal is open); SILENT_CHANGE, INTERNAL (exit 70); the loaders' DB_INVALID, TAXONOMY_INVALID
 */
export async function applyRun(ctx) {
  const c = contextOf(ctx);
  const dir = planDirOf(c.paths, c.planId);
  if (!isDirectory(dir)) fail('PLAN_NOT_FOUND', `There is no plan with the id ${c.planId}.`, { planId: c.planId });
  if (!isFile(path.join(runDirOf(c.paths, c.planId, c.runId), PREVIEW_FILE))) {
    fail('RUN_NOT_FOUND', `Plan ${c.planId} has no preview ${c.runId}. Run the preview again and use the command it prints.`, { planId: c.planId, runId: c.runId });
  }
  return withLock(dir, () => applyLocked(c));
}

/**
 * Reads a run folder for `verifyRun` (DESIGN.md 4.17): the token inputs are recomputed from the stored preview with
 * the folder's own plan and run ids (`tokenInputOf`), so an edited or copied folder never matches the printed token.
 * @param {{plans: string}} paths
 * @param {string} planId
 * @param {string} runId
 * @param {object | null} [journal] the plan's open journal when already read
 * @returns {import('../guard/token.mjs').RunFolder & {preview: object | null, dir: string}}
 * @throws {EngineError} PLAN_NOT_FOUND, RUN_NOT_FOUND
 */
export function loadRun(paths, planId, runId, journal = undefined) {
  const dir = runDirOf(paths, planId, runId);
  let preview = null;
  try {
    preview = readJson(path.join(dir, PREVIEW_FILE));
  } catch (error) {
    if (!(error instanceof EngineError)) throw error;
    if (error.code === 'INPUT_NOT_FOUND') fail('RUN_NOT_FOUND', `Plan ${planId} has no preview ${runId}.`, { planId, runId });
  }
  const tokenInput = tokenInputOf({ ...(isObject(preview) ? preview : {}), planId, runId });
  const open = journal === undefined ? readJournal(paths, planId) : journal;
  const isOpen = isObject(open) && open.runId === runId;
  const createdAt = isObject(preview) && typeof preview.createdAt === 'string' ? preview.createdAt : null;
  return {
    ...tokenInput,
    tokenInput,
    createdAt,
    createdAtMs: parseInstant(createdAt),
    journalOpen: isOpen,
    journal: isOpen ? open : null,
    preview: isObject(preview) ? preview : null,
    dir,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// The locked apply

async function applyLocked(c) {
  const head = readHeadOrNull(c.paths, c.planId);
  const found = readJournal(c.paths, c.planId);
  if (found !== null && found.runId !== c.runId) journalOpen(c.planId, found, c.runId);
  const run = loadRun(c.paths, c.planId, c.runId, found);
  if (c.discard && found === null) return { discarded: false, reason: 'no open apply for this run' };
  verifyRun(run, c.token, head, c.nowMs, c.R);
  if (found !== null && found.token !== c.token) tokenMismatch(c);
  const preview = usablePreview(c, run.preview);
  const journal = found === null ? null : pinnedJournal(c, preview, found);
  c.lookup = { lookupFrom: parseInstant(preview.createdAt) - SKEW_MS, known: knownIds(head, preview) };
  if (c.discard) return discardRun(c, journal);
  c.runPhrasebook = runPhrasebook(c, preview);
  if (listOf(preview.questions).length > 0) {
    fail('QUESTIONS_OPEN', 'This preview still has open questions, so it cannot be applied. Answer them and run the preview again.', { runId: c.runId, questions: preview.questions.length }, 5);
  }
  if (preview.token === null || preview.token === undefined) tokenMismatch(c);

  const committed = journal !== null && head !== null && head.header.version === journal.toVersion;
  const startedFrom = journal?.staged?.header?.parentHash ?? null;
  if (journal !== null && !committed && ((head?.header?.version ?? null) !== (journal.fromVersion ?? null) || (head?.header?.contentHash ?? null) !== startedFrom)) {
    fail(
      'PLAN_HASH_MISMATCH',
      `${planFileLabel(c.planId, PLAN_FILE)} changed outside the planner while the apply of ${c.runId} was open, so ` +
        'nothing was sent. Restore the version the apply started from, or discard the apply when nothing was written.',
      { file: planFileLabel(c.planId, PLAN_FILE), reason: 'journal-head', runId: c.runId },
    );
  }
  let inputs = null;
  if (journal === null) {
    inputs = currentInputs(c, preview);
    recheck(c, preview, head, inputs);
  } else if (!committed && unsent(journal)) {
    inputs = asFirstApply(c, run, head, preview);
  }
  if (!c.confirm) return dryRun(c, preview, committed ? { ...journal, entries: [] } : journal);
  if (committed) return finishCommitted(c, journal, head);

  let gone = NOTHING_GONE;
  if (journal !== null) {
    const learned = await confirmLearned(c, preview, journal);
    if (learned.stop !== null) throw learned.stop;
    gone = learned.gone;
    if (!learned.inHevy && inputs === null) inputs = asFirstApply(c, run, head, preview);
  }
  const jr = journal ?? newJournal(c, preview);
  const needsClient = jr.entries.some((e) => !FINAL_STATUSES.includes(e.status));
  const client = needsClient ? clientOf(c, true) : null;
  if (needsClient && client === null) {
    fail('WRITE_GUARD', 'This apply writes to Hevy but no Hevy client was given, so nothing was sent.', { runId: c.runId }, 5);
  }
  const begun = applyStarted(c.paths, c.planId, c.runId);
  if (needsClient && !begun) markApplyStarted(c.paths, c.planId, c.runId, isoOf(c.nowMs));
  if (journal === null) writeJournal(c.paths, c.planId, jr);
  const stop = await executeEntries(c, jr, client, journal !== null || begun, gone);
  if (stop !== null) throw stop;

  const next = committedPlan(c, jr, head, preview, () => {
    inputs ??= currentInputs(c, preview);
    return inputs;
  });
  saveTemplateLinks(c, jr);
  if (next.header.contentHash !== jr.staged?.header?.contentHash) {
    jr.committedHash = next.header.contentHash;
    writeJournal(c.paths, c.planId, jr);
  }
  commitPlan(c.paths, c.planId, next, { markdown: markdownContext(c, inputs ?? safeInputs(c, preview)), runId: c.runId, phrasebook: phrasebookOf(c) });
  return appliedResult(jr, next);
}

function finishCommitted(c, journal, head) {
  const committed = [journal.staged?.header?.contentHash, journal.committedHash].filter((h) => typeof h === 'string');
  if (!committed.includes(head.header.contentHash)) {
    fail('INTERNAL', `The plan's head is version ${head.header.version} but not the version the open apply staged; nothing was changed. This is a bug in the planner.`);
  }
  const dir = planDirOf(c.paths, c.planId);
  writeTextAtomic(path.join(dir, PLAN_MARKDOWN_FILE), renderPlanMarkdown(head, { ...markdownContext(c, safeInputs(c, null)), parent: parentOrNull(c, head) }));
  deleteJournal(c.paths, c.planId);
  pruneRuns(path.join(dir, RUNS_DIR), c.runId);
  return appliedResult(journal, head);
}

// ---------------------------------------------------------------------------------------------------------------
// Checks before the journal

/**
 * The validator context `apply` re-validates a staged plan with (DESIGN.md 4.12, 4.14): the current inputs, the
 * preview's instant as `runAt`, and what the preview recorded in its run folder: `userOwned` (recalc and rollback);
 * the head's `pushed`, the merge's `written` and the routines held back (`held`) at recalc, at rollback and at a build
 * that replaces a plan in place; in every mode the run's week-one note instructions (`draftLoads`: a build's
 * `draft.loads`, a recalculation's tracks' `weekOne` by slot) as the plan's `draft.loads`, so the re-validation measures
 * the notes the payload carries. `extraHeld` adds the sessions the commit leaves unwritten.
 * @returns {{plan: object, vctx: object}} the plan to validate and its context
 */
function validationOf(c, preview, head, inputs, staged = preview.staged, extraHeld = []) {
  const mode = ['build', 'recalc', 'rollback'].includes(preview.validationMode) ? preview.validationMode : 'build';
  const vctx = {
    profile: staged.profile,
    db: inputs.db,
    rules: c.R,
    taxonomy: inputs.taxonomy,
    resolution: inputs.resolution,
    phrasebook: inputs.phrasebook ?? null,
    mode,
    runAt: preview.createdAt,
  };
  if (inputs.catalog) vctx.catalog = inputs.catalog;
  if (inputs.links) vctx.links = inputs.links;
  if (preview.mode !== 'local-only' && isObject(inputs.account)) vctx.account = { isPro: inputs.account.isPro === true };
  if (Number.isInteger(preview.retiredCount)) vctx.retiredCount = preview.retiredCount;
  const replace = mode === 'build' && head !== null && (preview.kind === 'replace' || preview.source === 'rebuild');
  if (mode !== 'build' || replace) {
    vctx.pushed = head?.runtime?.pushed ?? {};
    if (isObject(preview.written)) vctx.written = preview.written;
  }
  if (mode !== 'build') vctx.userOwned = isObject(preview.userOwned) ? preview.userOwned : {};
  const held = [...new Set([...(mode !== 'build' || replace ? stringList(preview.held) : []), ...extraHeld])].sort(compare);
  if (held.length > 0) vctx.held = held;
  if (preview.refreshNotes === true) vctx.refreshNotes = true;
  const loads = listOf(preview.draftLoads).filter(isObject);
  const plan = loads.length > 0 ? { ...staged, draft: { loads } } : staged;
  return { plan, vctx };
}

function recheck(c, preview, head, inputs) {
  const staged = preview.staged;
  const { plan, vctx } = validationOf(c, preview, head, inputs);
  if (!stampMatches(staged, vctx)) {
    fail(
      'VALIDATION_STAMP_MISSING',
      "The plan's validation no longer matches it and the current profile, rules, exercise database and catalog, so " +
        'nothing was written. Run the preview again.',
      { runId: c.runId },
      5,
    );
  }
  const result = validatePlan(plan, vctx);
  if (result.passed !== true) {
    fail('VALIDATION_FAILED', 'The plan no longer passes the validator against the current inputs, so nothing was written. Run the preview again.', {
      runId: c.runId,
      blocking: listOf(result.blocking).slice(0, 40),
    }, 5);
  }
  if (head === null) {
    const clash = findNameClash(c.paths, staged.name, [], { planId: c.planId });
    if (clash !== null) {
      fail('PLAN_NAME_CLASH', `Another local plan (${clash.planId}) is already named "${clash.name}", so nothing was written. Rename this plan or replace that one.`, {
        planId: c.planId,
        clash,
      });
    }
  }
  if (head !== null) {
    const before = prescriptionOf(head);
    const after = prescriptionOf(staged);
    const ops = diffPrescriptions(before, after);
    const uncovered = uncoveredPaths(ops, staged.changelog);
    if (uncovered.length > 0) {
      fail('SILENT_CHANGE', `The staged version changes the plan in a way its changelog does not explain (${uncovered.slice(0, 5).join(', ')}); nothing was written.`, {
        runId: c.runId,
        paths: uncovered,
      });
    }
    if (canonicalJson(applyDiff(before, ops)) !== canonicalJson(after)) {
      fail('INTERNAL', 'The version diff does not reproduce the staged plan; nothing was written. This is a bug in the planner.');
    }
  }
}

function usablePreview(c, preview) {
  const ok =
    isObject(preview) &&
    preview.planId === c.planId &&
    preview.runId === c.runId &&
    isObject(preview.staged) &&
    preview.staged.planId === c.planId &&
    isObject(preview.staged.header) &&
    Array.isArray(preview.entries) &&
    Array.isArray(preview.requests) &&
    preview.entries.length === preview.requests.length &&
    preview.requests.every((r) => isObject(r) && typeof r.method === 'string' && typeof r.path === 'string' && isObject(r.body));
  if (!ok) fail('INTERNAL', `The run folder of ${c.runId} is incomplete, although its token matches; nothing was written. Run the preview again.`);
  return preview;
}

function tokenMismatch(c) {
  return fail('TOKEN_MISMATCH', 'The token does not match this preview, so nothing was written. Run the preview again and use the token it prints.', { runId: c.runId });
}

// ---------------------------------------------------------------------------------------------------------------
// Dry run and discard

// On a resume, the entries `--confirm` may still send: not settled, and neither written nor answered by Hevy, whose
// outcome a resume reads back instead (DESIGN.md 5.3, 7.5 steps 4 and 5).
function dryRun(c, preview, journal) {
  const mayBeSent = (e) => !FINAL_STATUSES.includes(e.status) && !WRITTEN_STATUSES.includes(e.status) && e.answered !== true;
  const requests = journal === null
    ? preview.requests
    : journal.entries.filter(mayBeSent).map((e) => ({ method: e.method, path: e.path, routineId: e.routineId, title: e.title, body: e.body, fill: e.fill }));
  const doc = {
    schema: WRITEPLAN_SCHEMA,
    planId: c.planId,
    runId: c.runId,
    createdAt: preview.createdAt,
    resumes: journal !== null,
    requests: requests.map((r) => {
      const out = { method: r.method, path: requestPath(r), body: r.body };
      const fills = fillNotes(r.fill);
      if (fills.length > 0) out.fills = fills;
      return out;
    }),
  };
  writeJsonAtomic(path.join(runDirOf(c.paths, c.planId, c.runId), WRITEPLAN_FILE), doc);
  const staged = preview.staged;
  return {
    dryRun: true,
    writePlan: planFileLabel(c.planId, RUNS_DIR, c.runId, WRITEPLAN_FILE),
    wouldWrite: requests.map((r) => requestDigest(r)),
    localCommit: {
      file: planFileLabel(c.planId, PLAN_FILE),
      fromVersion: preview.fromVersion ?? null,
      version: staged.header.version,
      kind: staged.header.kind,
      source: staged.header.source,
      contentHash: staged.header.contentHash,
    },
  };
}

function fillNotes(fill) {
  const out = [];
  if (fill?.folder) out.push('routine.folder_id: the id POST /v1/routine_folders returns');
  for (const [i, entryId] of Object.entries(fill?.templates ?? {})) {
    out.push(`routine.exercises[${i}].exercise_template_id: the id of the custom exercise created for ${entryId}`);
  }
  return out;
}

// A folder or routine POST the journal records as unsent is looked up too, from the preview's instant on (review
// CSR-01): one Hevy holds keeps the journal. Its finding is recorded only on the first open entry, the one entry an
// apply can have begun, so the kept journal still holds up on the resume (`checkLearned`).
async function discardRun(c, journal) {
  const client = clientOf(c, false);
  let held = false;
  if (client !== null) {
    const first = journal.entries.find((e) => !FINAL_STATUSES.includes(e.status));
    for (const e of journal.entries) {
      if (FINAL_STATUSES.includes(e.status) || WRITTEN_STATUSES.includes(e.status) || e.answered === true) continue;
      const recordedUnsent = e.sentAt === null && e.status !== 'unknown';
      const lookup = e.op === 'POST' && LOOKED_UP.has(e.kind);
      if (recordedUnsent && !lookup) continue;
      try {
        const found = await classifyEntry(client, e, journal, lookup ? c.lookup : {});
        if (recordedUnsent) {
          if (found.status === 'not-written' || found.fields.includes('lookup')) continue;
          if (e === first && found.status === 'written') {
            e.status = 'written';
            e.newId = found.id;
          }
          held = true;
          break;
        }
        if (found.status === 'not-written') {
          e.status = 'not-written';
          e.sentAt = null;
        } else if (found.status === 'written') {
          e.status = 'written';
        } else if (found.status === 'deleted') {
          e.status = 'not-written';
          e.sentAt = null;
        }
      } catch (error) {
        if (!(error instanceof EngineError)) throw error;
      }
    }
  }
  const settled = (e) => {
    if (WRITTEN_STATUSES.includes(e.status) || e.status === 'unknown') return false;
    return FINAL_STATUSES.includes(e.status) || (e.sentAt === null && e.answered !== true);
  };
  if (held || !journal.entries.every(settled)) {
    writeJournal(c.paths, c.planId, journal);
    const summary = journalSummary(c.planId, journal);
    fail(
      'JOURNAL_NOT_DISCARDABLE',
      'Part of this update may already be in Hevy, so it cannot be discarded. Finish it instead' +
        `${summary.command ? `: ${summary.command}` : '.'}`,
      { planId: c.planId, ...summary },
    );
  }
  deleteJournal(c.paths, c.planId);
  return { discarded: true, runId: c.runId };
}

// ---------------------------------------------------------------------------------------------------------------
// The journal and the writes

function newJournal(c, preview) {
  return {
    schema: JOURNAL_SCHEMA,
    planId: c.planId,
    runId: c.runId,
    token: c.token,
    fromVersion: preview.fromVersion ?? null,
    toVersion: preview.staged.header.version,
    startedAt: isoOf(c.nowMs),
    mode: preview.mode ?? 'hevy',
    staged: structuredClone(preview.staged),
    manual: isObject(preview.manual) ? structuredClone(preview.manual) : null,
    entries: preview.entries.map((entry, index) => {
      const r = preview.requests[index];
      const routine = ROUTINE_KINDS.has(entry.kind);
      const trackKeys = listOf(r.trackKeys);
      return {
        index,
        op: entry.op,
        kind: entry.kind,
        session: entry.session ?? null,
        routineId: entry.routineId ?? r.routineId ?? null,
        entryId: entry.entryId ?? r.entryId ?? null,
        consent: entry.consent === true,
        method: r.method,
        path: r.path,
        title: r.title ?? entry.title ?? null,
        body: structuredClone(r.body),
        fill: isObject(r.fill) ? structuredClone(r.fill) : null,
        desired: routine ? desiredOf(r.body, trackKeys) : null,
        trackKeys: [...trackKeys],
        preUpdatedAt: r.preUpdatedAt ?? null,
        preHash: r.preHash ?? null,
        pushed: isObject(r.pushed) ? structuredClone(r.pushed) : null,
        existingIds: [],
        status: 'pending',
        sentAt: null,
        answered: false,
        newId: null,
        readBack: null,
        fields: [],
        error: null,
        at: null,
      };
    }),
  };
}

/**
 * The open journal of this run as a resume, a dry run or a discard uses it (DESIGN.md 4.17, 7.5): rebuilt by
 * `newJournal` from the preview `verifyRun` accepted, with only what the apply learned from Hevy taken from the file
 * (`LEARNED_ENTRY`, the start and the committed hash). The file must hold everything else as `newJournal` derived it
 * (`PINNED_HEADER`, `PINNED_ENTRY`, the same entries, and each body as previewed or as its fill completed it with the
 * ids recorded for earlier entries); its start must lie within the run's 24 hours, as a confirmed apply's does; and
 * what it learned must be what an apply can have learned (`checkLearned`). Otherwise the file was edited or planted
 * outside the planner, and nothing is sent: no body, endpoint or target of a request comes from the file. The ids it
 * learned are checked against Hevy before a resume sends anything (`confirmLearned`).
 * @throws {EngineError} TOKEN_MISMATCH (exit 5, `details.reason: "journal"`)
 */
function pinnedJournal(c, preview, found) {
  const edited = (field) =>
    fail(
      'TOKEN_MISMATCH',
      `${planFileLabel(c.planId, JOURNAL_FILE)}, the record of the open apply of ${c.runId}, no longer matches the preview ` +
        'the apply was confirmed with: it was changed outside the planner, so nothing was sent. Restore the file as the ' +
        'planner wrote it, then run the same command again.',
      { runId: c.runId, reason: 'journal', file: planFileLabel(c.planId, JOURNAL_FILE), field },
    );
  const startedMs = parseInstant(found.startedAt);
  const createdMs = parseInstant(preview.createdAt);
  if (!(startedMs - createdMs <= RUN_MAX_AGE_HOURS * HOUR_MS) || !(startedMs >= createdMs - SKEW_MS)) edited('startedAt');
  const expected = newJournal({ ...c, nowMs: startedMs }, preview);
  for (const key of PINNED_HEADER) if (!sameJson(found[key], expected[key])) edited(key);
  if (!Array.isArray(found.entries) || found.entries.length !== expected.entries.length) edited('entries');
  const jr = { ...expected, startedAt: found.startedAt };
  if (typeof found.committedHash === 'string') jr.committedHash = found.committedHash;
  jr.entries = expected.entries.map((want, i) => {
    const got = found.entries[i];
    if (!isObject(got)) edited(`entries/${i}`);
    for (const key of PINNED_ENTRY) if (!sameJson(got[key], want[key])) edited(`entries/${i}/${key}`);
    const e = { ...want };
    for (const key of LEARNED_ENTRY) if (Object.hasOwn(got, key)) e[key] = got[key];
    return e;
  });
  checkLearned(jr, expected, createdMs, edited);
  jr.entries.forEach((e, i) => {
    const sent = found.entries[i].body;
    if (sameJson(sent, e.body)) return;
    if (isObject(e.fill)) fillBody(e, jr);
    if (!sameJson(sent, e.body)) edited(`entries/${i}/body`);
  });
  return jr;
}

// What an apply records as it goes (DESIGN.md 7.5 steps 2 to 5), as only it can have recorded it: a known status, no
// send before the preview, a new id only on a POST (a folder's a number, a routine's or template's a text; a PUT names
// at most its own routine), and the order of the writes: one at a time, each settled before the next is begun, so
// every entry after the first unsettled one is still as the journal began it (a write reset to unsent would be sent
// twice).
function checkLearned(jr, expected, createdMs, edited) {
  let open = false;
  jr.entries.forEach((e, i) => {
    if (open && LEARNED_ENTRY.some((key) => !sameJson(e[key], expected.entries[i][key]))) edited(`entries/${i}`);
    if (!ENTRY_STATUSES.has(e.status)) edited(`entries/${i}/status`);
    if (e.sentAt !== null && !(parseInstant(e.sentAt) >= createdMs - SKEW_MS)) edited(`entries/${i}/sentAt`);
    if (!learnedIdFits(e)) edited(`entries/${i}/newId`);
    if (!FINAL_STATUSES.includes(e.status)) open = true;
  });
}

function learnedIdFits(e) {
  if (e.newId === null) return true;
  if (e.op === 'PUT') return e.newId === e.routineId;
  if (e.kind === 'folder') return Number.isSafeInteger(e.newId);
  return typeof e.newId === 'string' && e.newId !== '';
}

// Nothing of the journal may have reached Hevy: no entry was sent, answered, given an id or found written.
function unsent(journal) {
  return journal.entries.every((e) => e.sentAt === null && e.answered !== true && e.newId === null && !WRITTEN_STATUSES.includes(e.status) && e.status !== 'unknown');
}

/**
 * An open journal of which Hevy holds nothing is no more than the preview it began from (DESIGN.md 4.17: the
 * exemption from `RUN_STALE` and `RUN_SUPERSEDED` serves an apply part of which is in Hevy). It gets the checks a first
 * apply makes before its journal: `verifyRun` without the exemption, the stamp, the validator and the
 * no-silent-change check. A refusal names the discard that lets a new preview start, since the open journal holds
 * the plan until it is finished or discarded.
 * @returns {object} the current inputs the re-check used
 */
function asFirstApply(c, run, head, preview) {
  try {
    verifyRun({ ...run, journalOpen: false }, c.token, head, c.nowMs, c.R);
    const inputs = currentInputs(c, preview);
    recheck(c, preview, head, inputs);
    return inputs;
  } catch (error) {
    if (!(error instanceof EngineError)) throw error;
    const discard = applyCommand(c.planId, c.runId, c.token, '--discard');
    throw new EngineError(
      error.code,
      `${error.message} Nothing of the open apply of ${c.runId} reached Hevy; discard it first with: ${discard}`,
      { ...(error.details ?? {}), discard },
      error.exit,
    );
  }
}

/**
 * What an open journal learned from Hevy, checked against Hevy before a resume sends anything or commits it (DESIGN.md
 * 4.17, 7.5; review CSR-01). Each id a POST recorded must name what that request made: a folder with the previewed
 * title, a routine with the previewed title, each created no earlier than the preview, and a custom exercise of the
 * previewed title and type (the template a fresh apply would take over); a PUT recorded as written must have moved
 * its routine from the state the preview read. An id that names something else refuses the resume; one Hevy no longer
 * has (deleted in the app since) is `gone`, and no request takes it (`fillBody`). Hevy holds part of the apply
 * (`inHevy`) when a sent entry's record holds up (a folder or routine POST's id counts as sent: only a send or a lookup
 * gives one), or when the first unsettled entry, recorded as sent, is written or unknown in Hevy (a POST looked up from
 * the preview's instant on); otherwise the journal gets the checks of a first apply (`asFirstApply`). Reads only, with
 * a client that cannot write; a read that fails stops the resume (`PARTIAL_APPLY`, the journal as it was).
 * @returns {Promise<{gone: Set<number>, inHevy: boolean, stop: EngineError | null}>}
 * @throws {EngineError} TOKEN_MISMATCH (exit 5, `details.reason: "journal"`); WRITE_GUARD without a client; the
 *   client's codes for a Hevy it cannot use at all (no key, a refused base URL)
 */
async function confirmLearned(c, preview, jr) {
  const since = parseInstant(preview.createdAt) - SKEW_MS;
  const checked = jr.entries.filter((e) => (e.op === 'POST' ? e.newId !== null : WRITTEN_STATUSES.includes(e.status)));
  const first = jr.entries.find((e) => !FINAL_STATUSES.includes(e.status));
  const claimed = first !== undefined && !WRITTEN_STATUSES.includes(first.status) && (first.sentAt !== null || first.answered === true || first.status === 'unknown');
  const gone = new Set();
  if (checked.length === 0 && !claimed) return { gone, inHevy: false, stop: null };
  const client = clientOf(c, false);
  if (client === null) fail('WRITE_GUARD', 'This apply must check its record against Hevy before it goes on, but no Hevy client was given, so nothing was sent.', { runId: c.runId }, 5);
  let inHevy = false;
  let contradicted = null;
  try {
    for (const e of checked) {
      const state = await learnedState(client, e, since);
      if (state === 'other') {
        contradicted = e;
        break;
      }
      if (state === 'gone') gone.add(e.index);
      if (e.sentAt !== null || e.answered === true || (e.op === 'POST' && LOOKED_UP.has(e.kind))) inHevy = true;
    }
    if (contradicted === null && !inHevy && claimed) {
      const found = await classifyEntry(client, structuredClone(first), jr, c.lookup);
      inHevy = found.status === 'written' || found.status === 'unknown';
    }
  } catch (error) {
    if (!(error instanceof EngineError)) throw error;
    if (CLIENT_UNUSABLE.has(error.code)) throw error;
    return { gone, inHevy, stop: stopped(c, jr, error) };
  }
  if (contradicted !== null) learnedContradicted(c, contradicted);
  return { gone, inHevy, stop: null };
}

async function learnedState(client, e, since) {
  if (e.kind === 'folder') {
    const read = await client.getFolder(e.newId);
    if (read?.status !== 'present' || !isObject(read.folder)) return 'gone';
    return sameTitle(read.folder.title, e.body?.routine_folder?.title) && createdSince(read.folder.created_at, since) ? 'ok' : 'other';
  }
  if (e.kind === 'template') {
    const template = await client.getTemplate(e.newId);
    if (!isObject(template)) return 'gone';
    const same = template.is_custom === true && sameTitle(template.title, e.body?.exercise?.title);
    return same && normType(template.type) === normType(e.body?.exercise?.exercise_type) ? 'ok' : 'other';
  }
  const read = await client.getRoutine(e.op === 'PUT' ? e.routineId : e.newId);
  if (read?.status !== 'present' || !isObject(read.routine)) return 'gone';
  const X = canonRoutine(read.routine, { trackKeys: e.trackKeys });
  if (e.op === 'PUT') return preState(e, X) ? 'other' : 'ok';
  return X.title === canonRoutine(e.body ?? {}).title && createdSince(read.routine.created_at, since) ? 'ok' : 'other';
}

function learnedContradicted(c, e) {
  const file = planFileLabel(c.planId, JOURNAL_FILE);
  const details = { runId: c.runId, reason: 'journal', file, field: `entries/${e.index}/${e.op === 'PUT' ? 'status' : 'newId'}` };
  if (e.op === 'PUT') {
    fail(
      'TOKEN_MISMATCH',
      `${file} records the update of "${e.title}" as written, but Hevy still holds that routine exactly as the preview ` +
        'read it: the file was changed outside the planner, so nothing was sent. Restore the file as the planner wrote ' +
        'it, then run the same command again.',
      details,
    );
  }
  const what = e.kind === 'folder' ? 'folder' : e.kind === 'template' ? 'custom exercise' : 'routine';
  const title = e.kind === 'folder' ? e.body?.routine_folder?.title : e.kind === 'template' ? e.body?.exercise?.title : e.body?.routine?.title;
  fail(
    'TOKEN_MISMATCH',
    `${file} records ${what} ${e.newId} as the one this apply made for "${title ?? e.title}", but Hevy holds it with ` +
      'another title, type or creation time, so nothing was sent. Either the file was changed outside the planner, or ' +
      `the ${what} was renamed in the Hevy app since: rename it back to "${title ?? e.title}" or restore the file as ` +
      'the planner wrote it, then run the same command again.',
    { ...details, id: e.newId },
  );
}

function sameTitle(a, b) {
  return typeof a === 'string' && typeof b === 'string' && a.normalize('NFC').trim() === b.normalize('NFC').trim();
}

// As the POST lookups read it (journal.mjs): a missing creation time does not rule an object out.
function createdSince(at, since) {
  const t = parseInstant(at);
  return !Number.isFinite(t) || !Number.isFinite(since) || t >= since;
}

function sameJson(a, b) {
  return canonicalJson(a ?? null) === canonicalJson(b ?? null);
}

async function executeEntries(c, jr, client, resumed, gone) {
  for (const e of jr.entries) {
    if (FINAL_STATUSES.includes(e.status)) continue;
    const stop = await runEntry(c, jr, e, client, resumed, gone);
    if (stop !== null) return stop;
  }
  return null;
}

// `resumed`: a confirmed apply of this run began before (an open journal, or the run folder's marker without one), so
// every folder and routine POST still open is looked up before it is sent, from the preview's instant on (review
// CSR-01): a journal that records less than happened, or none at all, never sends a POST Hevy already holds.
async function runEntry(c, jr, e, client, resumed, gone) {
  const save = () => writeJournal(c.paths, c.planId, jr);
  if (e.status === 'written' && writtenTarget(e) !== null) return finishWritten(c, jr, e, client, null);
  const lookup = resumed && e.op === 'POST' && LOOKED_UP.has(e.kind);
  if (lookup || e.sentAt !== null || ['unknown', 'written', 'not-written'].includes(e.status)) {
    const recordedUnsent = e.status === 'pending' && e.sentAt === null && e.answered !== true;
    if (lookup) fillBody(e, jr, gone);
    let found;
    try {
      found = await classifyEntry(client, e, jr, lookup ? c.lookup : {});
    } catch (error) {
      return stopped(c, jr, error);
    }
    if (found.status === 'written') {
      if (e.newId === null && found.id !== null) e.newId = found.id;
      e.status = 'written';
      save();
      return finishWritten(c, jr, e, client, ROUTINE_KINDS.has(e.kind) ? found.readBack : null);
    }
    if (found.status === 'deleted') return settle(c, jr, e, 'failed', { error: hevyRefusal('HEVY_ROUTINE_NOT_FOUND', 'This routine no longer exists in Hevy.') });
    if (found.status === 'unknown') {
      if (resumed && e.op === 'PUT') return settle(c, jr, e, 'changed-during-run', { fields: found.fields });
      if (recordedUnsent && found.fields.includes('lookup')) return stopped(c, jr, lookupUnread(e));
      e.status = 'unknown';
      e.fields = found.fields;
      e.at = isoOf(c.now());
      save();
      return stopped(c, jr, null);
    }
    if (!recordedUnsent) {
      e.status = 'pending';
      e.sentAt = null;
      save();
    }
  }
  if (!fillBody(e, jr, gone)) {
    return settle(c, jr, e, 'failed', { error: { code: 'DEPENDENCY_FAILED', message: 'An earlier write this one needs (the folder or a custom exercise) did not happen or is no longer in Hevy, so it was not sent.' } });
  }
  if (e.op === 'PUT') {
    let read;
    try {
      read = await client.getRoutine(e.routineId);
    } catch (error) {
      return stopped(c, jr, error);
    }
    if (read?.status === 'deleted') return settle(c, jr, e, 'failed', { error: hevyRefusal('HEVY_ROUTINE_NOT_FOUND', 'This routine no longer exists in Hevy.') });
    const X = canonRoutine(read.routine, { trackKeys: e.trackKeys });
    if (!preState(e, X)) return settle(c, jr, e, 'changed-during-run', { fields: changedFields(e, X) });
  }
  if (e.kind === 'template') {
    let custom;
    try {
      custom = await customTemplates(client);
    } catch (error) {
      return stopped(c, jr, error);
    }
    const title = String(e.body?.exercise?.title ?? e.title ?? '').normalize('NFC').trim();
    const same = custom.filter((t) => typeof t.title === 'string' && t.title.normalize('NFC').trim() === title);
    if (same.length === 1 && normType(same[0].type) === normType(e.body?.exercise?.exercise_type)) {
      e.newId = String(same[0].id);
      return settle(c, jr, e, 'verified', {});
    }
    if (same.length > 0) return settle(c, jr, e, 'failed', { error: templateClash(title, same.length) });
    e.existingIds = custom.map((t) => t.id);
  }
  e.sentAt = isoOf(c.now());
  save();
  let response;
  try {
    response = await send(client, e);
  } catch (error) {
    const code = error instanceof EngineError ? error.code : null;
    if (code !== null && WRITE_FREE_STOPS.has(code)) {
      e.sentAt = null;
      save();
      return stopped(c, jr, error);
    }
    if (code !== null && REFUSALS.has(code)) {
      e.sentAt = null;
      return settle(c, jr, e, 'failed', { error: { code, message: error.message } });
    }
    if (code !== null && UNSURE.has(code)) return settleUnsure(c, jr, e, client, error);
    save();
    throw error;
  }
  e.answered = true;
  save();
  let id;
  try {
    id = await createdId(client, e, response, jr);
  } catch (error) {
    e.status = 'unknown';
    e.fields = ['id'];
    e.at = isoOf(c.now());
    save();
    return stopped(c, jr, error);
  }
  if (id === null) {
    e.status = 'unknown';
    e.fields = ['id'];
    e.at = isoOf(c.now());
    save();
    return stopped(c, jr, null);
  }
  e.newId = e.op === 'PUT' ? null : id;
  e.status = 'written';
  e.at = isoOf(c.now());
  save();
  return finishWritten(c, jr, e, client, null);
}

// The folders and routines Hevy held for the plan before this run, which no POST of the run can have made, so a lookup
// never takes one for it: the head's folder and routines, bound or retired, and the same-name folders the preview's
// folder-clash answer saw.
function knownIds(head, preview) {
  const folders = new Set();
  const routines = new Set();
  const add = (set, id) => {
    if ((typeof id === 'string' && id !== '') || Number.isSafeInteger(id)) set.add(String(id));
  };
  add(folders, head?.hevy?.folderId);
  for (const id of listOf(preview.folderClash?.folderIds)) add(folders, id);
  for (const b of Object.values(isObject(head?.hevy?.bindings) ? head.hevy.bindings : {})) {
    add(routines, b?.routineId);
    for (const id of listOf(b?.routineIdHistory)) add(routines, id);
  }
  for (const id of Object.keys(isObject(head?.hevy?.retired) ? head.hevy.retired : {})) add(routines, id);
  return { folders, routines };
}

// A lookup whose list could not be read whole learns nothing, so an entry recorded as unsent stays as it was.
function lookupUnread(e) {
  const what = e.kind === 'folder' ? 'folders' : 'routines';
  return new EngineError(
    'READ_BUDGET_WAIT',
    `Hevy's list of ${what} could not be read whole, so the planner could not check whether "${e.title}" is already there; nothing was sent.`,
    { title: e.title },
  );
}

async function settleUnsure(c, jr, e, client, cause) {
  let found;
  try {
    found = await classifyEntry(client, e, jr);
  } catch (error) {
    e.status = 'unknown';
    writeJournal(c.paths, c.planId, jr);
    return stopped(c, jr, error);
  }
  if (found.status === 'written') {
    if (e.newId === null && found.id !== null && e.op !== 'PUT') e.newId = found.id;
    e.status = 'written';
    writeJournal(c.paths, c.planId, jr);
    return finishWritten(c, jr, e, client, ROUTINE_KINDS.has(e.kind) ? found.readBack : null);
  }
  e.status = found.status === 'not-written' ? 'not-written' : 'unknown';
  e.fields = found.fields;
  e.at = isoOf(c.now());
  if (e.status === 'not-written' && e.op === 'PUT') e.sentAt = null;
  writeJournal(c.paths, c.planId, jr);
  return stopped(c, jr, cause);
}

function writtenTarget(e) {
  if (e.op === 'PUT') return typeof e.routineId === 'string' && e.routineId !== '' ? e.routineId : null;
  return e.newId === null || e.newId === undefined ? null : String(e.newId);
}

async function finishWritten(c, jr, e, client, readBack) {
  if (!ROUTINE_KINDS.has(e.kind)) return settle(c, jr, e, 'verified', {});
  let X = readBack;
  if (X === null) {
    let read;
    try {
      read = await client.getRoutine(writtenTarget(e));
    } catch (error) {
      return stopped(c, jr, error);
    }
    if (read?.status === 'deleted' || !isObject(read?.routine)) return settle(c, jr, e, 'mismatch', { fields: ['deleted'] });
    X = canonRoutine(read.routine, { trackKeys: e.trackKeys });
  }
  const fields = writeDiffs(e.desired, X, null).map((d) => d.path);
  if (e.op === 'PUT' && !later(X.updatedAt, e.preUpdatedAt)) fields.push('updated_at');
  e.readBack = baselineOf(X);
  return settle(c, jr, e, fields.length === 0 ? 'verified' : 'mismatch', { fields });
}

function settle(c, jr, e, status, extra) {
  e.status = status;
  if (extra.fields) e.fields = extra.fields;
  if (extra.error) e.error = extra.error;
  e.at = isoOf(c.now());
  writeJournal(c.paths, c.planId, jr);
  return null;
}

function stopped(c, jr, error) {
  const summary = journalSummary(c.planId, jr);
  if (error instanceof EngineError && error.code === 'WRITE_BUDGET_WAIT') {
    return new EngineError(error.code, `${error.message} ${summary.command ?? ''}`.trim(), { ...(error.details ?? {}), ...summary });
  }
  const cause = error instanceof EngineError ? { code: error.code, message: error.message } : null;
  if (error !== null && !(error instanceof EngineError)) throw error;
  return new EngineError(
    'PARTIAL_APPLY',
    `The update stopped part-way (${summary.written} written, ${summary.remaining} still to do)` +
      `${cause ? `: ${cause.message}` : ': Hevy did not confirm one write, so nothing more was sent.'} ` +
      `Nothing is lost: run the same command again to finish${summary.command ? `: ${summary.command}` : '.'}`,
    { ...summary, cause },
  );
}

// The parts of a body taken from earlier entries (DESIGN.md 7.5 step 4): the folder id and the custom template ids
// this apply recorded, never one `confirmLearned` found gone from Hevy.
function fillBody(e, jr, gone = NOTHING_GONE) {
  if (isObject(e.fill)) {
    if (e.fill.folder === true) {
      const folder = jr.entries.find((x) => x.kind === 'folder');
      const usable = folder !== undefined && WRITTEN_STATUSES.includes(folder.status) && !gone.has(folder.index);
      const id = folder !== undefined ? (usable ? folder.newId : null) : (jr.staged?.hevy?.folderId ?? null);
      if (id === null || id === undefined || !Number.isFinite(Number(id))) return false;
      e.body.routine.folder_id = Number(id);
    }
    for (const [i, entryId] of Object.entries(e.fill.templates ?? {})) {
      const made = jr.entries.find((x) => x.kind === 'template' && x.entryId === entryId);
      const id = made !== undefined && gone.has(made.index) ? null : (made?.newId ?? jr.staged?.hevy?.customTemplates?.[entryId] ?? null);
      const exercise = e.body.routine.exercises?.[Number(i)];
      if (id === null || id === undefined || !isObject(exercise)) return false;
      exercise.exercise_template_id = String(id);
    }
    e.desired = desiredOf(e.body, e.trackKeys);
  }
  return !listOf(e.body?.routine?.exercises).some((x) => isTemplatePlaceholder(x?.exercise_template_id));
}

function templateClash(title, count) {
  const one = count === 1;
  return {
    code: 'CUSTOM_TEMPLATE_CLASH',
    message:
      `Your Hevy account already has ${one ? `a custom exercise titled "${title}" of another exercise type` : `${count} custom exercises titled exactly "${title}"`}, ` +
      `so the planner neither used ${one ? 'it' : 'one of them'} nor created another, and the routines that need this exercise were not written. ` +
      `Rename or delete ${one ? 'it' : 'them'} in the Hevy app, then run the preview again.`,
  };
}

function send(client, e) {
  if (e.kind === 'folder') return client.createFolder(e.body);
  if (e.kind === 'template') return client.createCustomTemplate(e.body);
  if (e.kind === 'create') return client.createRoutine(e.body);
  return client.updateRoutine(e.routineId, e.body);
}

async function createdId(client, e, response, jr) {
  if (e.op === 'PUT') return e.routineId;
  if (e.kind === 'template') {
    const hits = await findCustomTemplates(client, e);
    return Array.isArray(hits) && hits.length === 1 ? String(hits[0].id) : null;
  }
  if (response?.id !== null && response?.id !== undefined) return response.id;
  const hits = e.kind === 'folder' ? await findFolders(client, e) : await findRoutines(client, e, jr);
  return Array.isArray(hits) && hits.length === 1 ? hits[0].id : null;
}

async function customTemplates(client) {
  const listed = await client.listAll('exercise_templates');
  if (!isObject(listed) || listed.complete !== true) {
    throw new EngineError('READ_BUDGET_WAIT', 'The exercise list could not be read whole before the custom exercise was created; nothing was sent.', { waitSec: listed?.waitSec ?? 0 });
  }
  return listOf(listed.items).filter((t) => isObject(t) && t.is_custom === true);
}

function changedFields(e, X) {
  const fields = [];
  if (parseInstant(X.updatedAt) !== parseInstant(e.preUpdatedAt)) fields.push('updated_at');
  if (routineHash(X) !== e.preHash) fields.push('content');
  return fields;
}

// ---------------------------------------------------------------------------------------------------------------
// The commit

// [SYN 2.6] step 3, 2.7: the staged plan with the routines this apply left unwritten (an entry that ended
// `changed-during-run` or `failed`) in the form a routine the run does not write commits: `withholdDecisions` lets only
// those routines' own tracks' decisions wait, and the result is validated with the re-check's context, those sessions
// added to `held`, and stamped when it passes. Should it fail, or the inputs no longer load, the plan is still
// committed, since its writes are done, with the staged stamp, which then no longer matches; the next run validates its
// candidate before any write.
function withheldPlan(c, jr, head, preview, unwritten, inputsOf) {
  const staged = structuredClone(jr.staged);
  if (unwritten.length === 0 || head === null) return staged;
  try {
    const inputs = inputsOf();
    const account = preview.mode !== 'local-only' && isObject(inputs.account) ? { isPro: inputs.account.isPro === true } : null;
    const { plan, tracks } = withholdDecisions(staged, head, {
      sessions: unwritten,
      runId: c.runId,
      db: inputs.db,
      rules: c.R,
      resolution: inputs.resolution,
      taxonomy: inputs.taxonomy,
      phrasebook: inputs.phrasebook ?? null,
      account,
      catalog: inputs.catalog ?? null,
      runAt: preview.createdAt,
      adoptedSlots: stringList(preview.adoptedSlots),
    });
    if (tracks.length === 0) return staged;
    const { plan: toCheck, vctx } = validationOf(c, preview, head, inputs, plan, unwritten);
    const result = validatePlan(toCheck, vctx);
    if (result.passed === true && isObject(result.stamp)) plan.validation = result.stamp;
    return plan;
  } catch (error) {
    if (error instanceof EngineError) return staged;
    throw error;
  }
}

// DESIGN.md 4.11 `buildPool`, section 9 C1: a consented custom exercise's slots and tracks hold `custom:<entryId>`
// until the apply creates its template, so the commit gives every slot and track of the plan that holds it the id of
// the template this apply created or took over, the id the workout matcher and the validator compare with Hevy's.
// Where a head exists, the slots whose placeholder the head held too (no item of the run explains the change) get one
// CORRECTION item per entry. The plan is then validated as `withheldPlan` validates it, with the resolution a catalog
// sync gives once it lists those templates (each entry linked to its template, [TAX T4] step 2, the `links.entries`
// the commit saves), and stamped when it passes; should it fail, it is committed with the stamp it had, as there.
function withCreatedTemplates(c, jr, head, preview, plan, unwritten, inputsOf) {
  const created = createdTemplatesOf(jr);
  const byPlaceholder = new Map(Object.entries(created).map(([entryId, id]) => [`${CUSTOM_TEMPLATE_PREFIX}${entryId}`, { entryId, id }]));
  if (byPlaceholder.size === 0 || !isObject(plan.prescription)) return plan;
  const P = plan.prescription;
  const filled = [];
  for (const s of listOf(P.sessions)) {
    for (const slot of listOf(s?.slots)) {
      const made = byPlaceholder.get(slot?.templateId);
      if (made === undefined) continue;
      filled.push({ ...made, placeholder: slot.templateId, slot: slot.key, trackId: slot.trackId, path: pointerOf(['sessions', s.key, 'slots', slot.key, 'templateId']) });
      slot.templateId = made.id;
    }
  }
  let tracks = 0;
  for (const track of Object.values(isObject(P.tracks) ? P.tracks : {})) {
    const made = byPlaceholder.get(track?.templateId);
    if (made === undefined) continue;
    track.templateId = made.id;
    tracks += 1;
  }
  if (filled.length === 0 && tracks === 0) return plan;
  if (head !== null) explainFilledTemplates(plan, head, filled);
  plan.header.contentHash = contentHashOf(prescriptionOf(plan));
  try {
    const inputs = inputsOf();
    const linked = { ...inputs, resolution: resolutionWith(inputs.resolution, created) };
    const { plan: toCheck, vctx } = validationOf(c, preview, head, linked, plan, unwritten);
    const result = validatePlan(toCheck, vctx);
    if (result.passed === true && isObject(result.stamp)) plan.validation = result.stamp;
  } catch (error) {
    if (!(error instanceof EngineError)) throw error;
  }
  return plan;
}

function explainFilledTemplates(plan, head, filled) {
  const changelog = listOf(plan.changelog);
  const uncovered = new Set(uncoveredPaths(diffPrescriptions(prescriptionOf(head), prescriptionOf(plan)), changelog));
  const byEntry = new Map();
  for (const f of filled) {
    if (!uncovered.has(f.path)) continue;
    if (!byEntry.has(f.entryId)) byEntry.set(f.entryId, []);
    byEntry.get(f.entryId).push(f);
  }
  if (byEntry.size === 0) return;
  const items = [...changelog];
  for (const [entryId, list] of [...byEntry.entries()].sort(([a], [b]) => compare(a, b))) {
    const trackIds = [...new Set(list.map((f) => f.trackId).filter((id) => typeof id === 'string'))];
    items.push({
      id: `c${items.length + 1}`,
      kind: 'CORRECTION',
      scope: { entryId, ...(trackIds.length === 1 ? { trackId: trackIds[0] } : {}), slots: list.map((f) => f.slot) },
      paths: list.map((f) => f.path),
      from: null,
      to: null,
      reason: { code: 'CUSTOM_TEMPLATE_CREATED', params: { entryId } },
      rule: CREATED_TEMPLATE_RULE,
      auto: true,
    });
  }
  plan.changelog = items;
}

function resolutionWith(resolution, created) {
  if (!isObject(resolution?.entries)) return resolution;
  const out = structuredClone(resolution);
  for (const [entryId, id] of Object.entries(created)) {
    out.entries[entryId] = { status: 'available', via: 'user_link', templateId: id, reason: null, titleDrift: null, candidates: [], keptBy: null };
    if (isObject(out.templateToEntry)) out.templateToEntry[id] = entryId;
  }
  return out;
}

// The custom templates this apply created, or took over from the account (one of the same title and type), by entry.
function createdTemplatesOf(jr) {
  const out = {};
  for (const e of jr.entries) {
    if (e.kind === 'template' && WRITTEN_STATUSES.includes(e.status) && e.newId !== null && typeof e.entryId === 'string') out[e.entryId] = String(e.newId);
  }
  return out;
}

function unwrittenSessions(jr) {
  const out = jr.entries.filter((e) => SESSION_WRITES.has(e.kind) && UNWRITTEN.has(e.status) && typeof e.session === 'string').map((e) => e.session);
  return [...new Set(out)].sort(compare);
}

// [SYN 2.7] "Pending writes": the active sessions this commit leaves unwritten, the routines the preview held back and
// those whose entry ended `changed-during-run` or `failed`, in session order; every commit replaces the list.
function setPendingWrites(next, preview, unwritten) {
  if (!isObject(next.runtime?.sync)) return;
  const pending = new Set([...stringList(preview.held), ...unwritten]);
  const list = listOf(next.prescription?.sessions).filter((s) => isObject(s) && s.status !== 'retired' && pending.has(s.key)).map((s) => s.key);
  if (list.length > 0) next.runtime.sync.pendingWrites = list;
  else delete next.runtime.sync.pendingWrites;
}

// A retire or reuse that found its routine gone from Hevy (404): the binding of the session that routine was leaving
// the plan with is marked `deleted`. A routine left in Hevy by a retire or reuse that was refused or skipped otherwise
// keeps its active binding, so the next run's `planWrites` retires or reuses it ([PRO 2.18]).
function markLeavingDeleted(hevy, e, activeKeys) {
  if (e.kind !== 'retire' && e.kind !== 'reuse') return;
  for (const [key, b] of Object.entries(hevy.bindings)) {
    if (isObject(b) && b.status === 'active' && b.routineId === e.routineId && !activeKeys.has(key)) hevy.bindings[key] = { ...b, status: 'deleted' };
  }
}

// [SYN 2.7]: a resolved routine that got no write entry takes Hevy's state as the preview acknowledged it as its
// baseline, with this run's generated lines and their inputs (DESIGN.md 10.5); its routine note, payload and
// verification stay, since nothing was sent.
function acknowledge(next, jr, preview, at, runId) {
  const pushed = next.runtime.pushed;
  const held = new Set(stringList(preview.held));
  const writes = new Set(jr.entries.filter((e) => e.kind !== 'retire' && typeof e.session === 'string').map((e) => e.session));
  const active = new Set(listOf(next.prescription?.sessions).filter((s) => isObject(s) && s.status !== 'retired').map((s) => s.key));
  for (const [key, ack] of Object.entries(isObject(preview.acknowledged) ? preview.acknowledged : {})) {
    if (!isObject(ack) || !isObject(ack.baseline) || !active.has(key) || held.has(key) || writes.has(key)) continue;
    const old = isObject(pushed[key]) ? pushed[key] : null;
    const base = old ?? {
      runId,
      payloadHash: contentHash(ack.baseline),
      routineNote: '',
      routineNoteLines: [],
      verification: { status: 'unknown', fields: [], routineNote: 'not_readable', at },
    };
    pushed[key] = {
      ...structuredClone(base),
      baseline: baselineOf(structuredClone(ack.baseline)),
      generatedLines: isObject(ack.generatedLines) ? structuredClone(ack.generatedLines) : structuredClone(old?.generatedLines ?? {}),
      generatedInputs: isObject(ack.generatedInputs) ? structuredClone(ack.generatedInputs) : structuredClone(old?.generatedInputs ?? {}),
    };
  }
}

function committedPlan(c, jr, head, preview, inputsOf) {
  const unwritten = unwrittenSessions(jr);
  const next = withCreatedTemplates(c, jr, head, preview, withheldPlan(c, jr, head, preview, unwritten, inputsOf), unwritten, inputsOf);
  const at = isoOf(c.nowMs);
  next.hevy = isObject(next.hevy) ? next.hevy : { mode: 'hevy', folderId: null, folderTitle: null, bindings: {}, retired: {}, customTemplates: {} };
  const hevy = next.hevy;
  hevy.bindings = isObject(hevy.bindings) ? hevy.bindings : {};
  hevy.retired = isObject(hevy.retired) ? hevy.retired : {};
  hevy.customTemplates = isObject(hevy.customTemplates) ? hevy.customTemplates : {};
  next.runtime = isObject(next.runtime) ? next.runtime : {};
  next.runtime.pushed = isObject(next.runtime.pushed) ? next.runtime.pushed : {};
  const pushed = next.runtime.pushed;
  const version = next.header.version;
  const activeKeys = new Set(listOf(next.prescription?.sessions).filter((s) => isObject(s) && s.status !== 'retired').map((s) => s.key));
  for (const e of jr.entries) {
    const written = WRITTEN_STATUSES.includes(e.status);
    if (e.kind === 'folder') {
      if (written && e.newId !== null) {
        hevy.folderId = Number(e.newId);
        hevy.folderTitle = e.body?.routine_folder?.title ?? hevy.folderTitle ?? null;
      }
      continue;
    }
    if (e.kind === 'template') {
      if (written && e.newId !== null) hevy.customTemplates[e.entryId] = String(e.newId);
      continue;
    }
    if (!written) {
      if (e.status === 'failed' && e.error?.code === 'HEVY_ROUTINE_NOT_FOUND') markLeavingDeleted(hevy, e, activeKeys);
      continue;
    }
    const routineId = e.kind === 'create' ? String(e.newId) : e.routineId;
    const record = pushedRecord(e, c.runId, at);
    if (e.kind === 'retire') {
      const b = isObject(hevy.bindings[e.session]) ? hevy.bindings[e.session] : { routineIdHistory: [] };
      hevy.bindings[e.session] = { routineId, routineIdHistory: listOf(b.routineIdHistory).filter((id) => id !== routineId), status: 'retired' };
      hevy.retired[routineId] = { formerKey: e.session, title: e.title, retiredIn: version };
      const old = isObject(pushed[e.session]) ? pushed[e.session] : {};
      pushed[e.session] = {
        ...record,
        generatedLines: isObject(old.generatedLines) ? old.generatedLines : record.generatedLines,
        generatedInputs: isObject(old.generatedInputs) ? old.generatedInputs : record.generatedInputs,
      };
      continue;
    }
    const before = hevy.bindings[e.session];
    const history = new Set(listOf(before?.routineIdHistory));
    if (typeof before?.routineId === 'string' && before.routineId !== routineId) history.add(before.routineId);
    if (e.kind === 'reuse' || e.kind === 'unretire') {
      delete hevy.retired[routineId];
      for (const [key, b] of Object.entries(hevy.bindings)) {
        if (key !== e.session && b?.routineId === routineId) {
          delete hevy.bindings[key];
          delete pushed[key];
        }
      }
    }
    history.delete(routineId);
    hevy.bindings[e.session] = { routineId, routineIdHistory: [...history], status: 'active' };
    pushed[e.session] = record;
  }
  if (jr.mode === 'local-only' && isObject(jr.manual)) {
    for (const [key, m] of Object.entries(jr.manual)) {
      pushed[key] = {
        runId: c.runId,
        payloadHash: contentHash(m.body),
        baseline: baselineOf(canonRoutine(m.body, { trackKeys: listOf(m.trackKeys) })),
        routineNote: m.pushed?.routineNote ?? '',
        routineNoteLines: listOf(m.pushed?.routineNoteLines),
        generatedLines: isObject(m.pushed?.generatedLines) ? m.pushed.generatedLines : {},
        generatedInputs: isObject(m.pushed?.generatedInputs) ? m.pushed.generatedInputs : {},
        verification: { status: 'unknown', fields: [], routineNote: 'not_readable', at },
      };
    }
  }
  acknowledge(next, jr, preview, at, c.runId);
  next.header.appliedAt = at;
  next.header.verification = verificationOf(next, jr);
  if (head === null) next.runtime.activeFrom = at;
  if (isObject(next.runtime.sync)) next.runtime.sync.lastRunAt = at;
  setPendingWrites(next, preview, unwritten);
  return next;
}

// ---------------------------------------------------------------------------------------------------------------
// The routines a run does not write [SYN 2.7]

/**
 * [SYN 2.7]'s form of the routines a run does not write (DESIGN.md 4.14): the run's mandatory consequences stay in
 * their slots and tracks, and only their own tracks' progression decisions wait. For every track this run decided
 * (`runtime.decisions["<runId>/<trackId>"]`) whose active slots, at least one, all lie in `x.sessions`, the track
 * becomes the re-fit of its decision's `stateBefore` (the track as the run's steps before the decision left it,
 * [PRO 2.16] steps 1 to 5) by `refitPlan` (mode `recalc`, under `plan.profile` against the head's stamp, so nothing
 * changes while that stamp matches the inputs, and from the head's profile, so its `REFIT` item names the run's cause
 * as the run's re-fit does, [PRO 2.22] step 4); the decision is removed and the exposures it consumed are open again;
 * the decision's changelog items, those of an option accepted (or a decline given) on one of the track's own
 * proposals ([PRO 2.12]'s `STALL`, `COARSE_STEP`, `PROGRESS_BEYOND`, `AT_MINIMUM_LOAD`, `SKIP`) and the track's share
 * of a `VOLUME_UP` or `VOLUME_DOWN` set change are dropped, and its re-fit's `REFIT` item is recomputed, while the
 * items of the steps before the decision stay; those proposals are as the head holds them (an accepted one is open
 * again, so its option waits with the decision), and a proposal or question the decision raised is not made. The
 * proposals [PRO 2.13] always shows first (`PAIN`, `REENTRY`, `SAFETY_SWAP`, `PROFILE_RESTRUCTURE`) keep this run's
 * outcome. A track that a slot outside `x.sessions` also references keeps its decision, and so does one whose waiting
 * option changed more than the track (a slot's scheme, a swap, a dropped exercise or a new layout), which the plan
 * cannot undo without the steps before it, and one that an option of those first proposals changed after its decision
 * (PAIN's `KEEP_REDUCED` at [PRO 2.16] step 9), whose kept outcome its `stateBefore` does not hold.
 * `header.contentHash` is recomputed; the stamp is left for the caller. A run
 * without progression decisions (a rollback, a build) leaves the plan unchanged, and so does a result that the
 * changelog would no longer explain (the no-silent-change check of [PRO 2.17]). Pure.
 * @param {object} plan the candidate (a Plan with this run's decisions)
 * @param {object} head the head plan
 * @param {{sessions: string[], runId: string, db: object, rules: object, resolution: object, taxonomy: object,
 *   phrasebook?: object | null, account?: {isPro: boolean} | null, catalog?: object | null, runAt?: string,
 *   adoptedSlots?: string[], pinned?: string[]}} x the re-fit's inputs; `phrasebook`, `account` and `catalog`
 *   complete the context the head's stamp was made with, and `adoptedSlots` and `pinned` (default: this run's
 *   `user-edit` decisions) are left alone by the re-fit as in the run
 * @returns {{plan: object, tracks: string[]}} the plan in that form and the tracks it changed
 * @throws {TypeError} without the plan, the head or the inputs
 */
export function withholdDecisions(plan, head, x) {
  if (!isObject(plan) || !isObject(plan.prescription) || !isObject(plan.header)) throw new TypeError('withholdDecisions needs the plan');
  if (!isObject(head) || !isObject(head.prescription)) throw new TypeError('withholdDecisions needs the head plan');
  if (!isObject(x)) throw new TypeError('withholdDecisions needs {sessions, runId, db, rules, resolution, taxonomy}');
  const out = structuredClone(plan);
  const sessions = new Set(stringList(x.sessions));
  const runId = x.runId;
  const decisions = isObject(out.runtime?.decisions) ? out.runtime.decisions : null;
  if (sessions.size === 0 || typeof runId !== 'string' || decisions === null) return { plan: out, tracks: [] };
  const P = out.prescription;
  const changelog = listOf(out.changelog);
  const withheld = [];
  for (const [trackId, keys] of trackSessions(P)) {
    const decision = decisions[`${runId}/${trackId}`];
    if (!isObject(decision) || !isObject(decision.stateBefore) || !isObject(P.tracks?.[trackId])) continue;
    if (![...keys].every((key) => sessions.has(key))) continue;
    const waiting = changelog.filter((item) => waitsWith(item, trackId, decision));
    if (waiting.some((item) => listOf(item.paths).some((p) => typeof p === 'string' && !onTrack(p, trackId)))) continue;
    if (changelog.some((item) => keepsOutcomeOn(item, trackId))) continue;
    withheld.push({ trackId, decision, waiting: new Set(waiting) });
  }
  if (withheld.length === 0) return { plan: out, tracks: [] };

  const pinned = new Set(stringList(x.pinned));
  for (const d of Object.values(decisions)) if (isObject(d) && d.runId === runId && d.source === 'user-edit' && typeof d.trackId === 'string') pinned.add(d.trackId);
  const removed = new Set();
  const refitItems = new Map();
  for (const { trackId, decision, waiting } of withheld) {
    const id = `${runId}/${trackId}`;
    P.tracks[trackId] = structuredClone(decision.stateBefore);
    delete decisions[id];
    for (const e of Object.values(isObject(out.runtime.exposures) ? out.runtime.exposures : {})) if (isObject(e) && e.decisionId === id) e.decisionId = null;
    restoreTrackProposals(out, head, trackId, decision.stateBefore);
    dropRaisedQuestions(out, head, trackId);
    for (const item of changelog) {
      if (waiting.has(item)) removed.add(item);
      else if (isRunRefit(item, trackId)) {
        removed.add(item);
        if (!refitItems.has(trackId)) refitItems.set(trackId, item);
      }
    }
  }

  const refit = refitPlan({ ...out, profile: isObject(head.profile) ? head.profile : out.profile }, {
    profile: out.profile,
    db: x.db,
    rules: x.rules,
    resolution: x.resolution,
    taxonomy: x.taxonomy,
    stamp: isObject(head.validation) ? head.validation : null,
    mode: 'recalc',
    runAt: typeof x.runAt === 'string' ? x.runAt : undefined,
    phrasebook: isObject(x.phrasebook) ? x.phrasebook : null,
    account: isObject(x.account) ? x.account : undefined,
    catalog: isObject(x.catalog) ? x.catalog : undefined,
    adoptedSlots: stringList(x.adoptedSlots),
    pinned: [...pinned].sort(compare),
  });
  const fresh = new Map();
  for (const { trackId } of withheld) {
    const track = refit.plan?.prescription?.tracks?.[trackId];
    if (isObject(track)) P.tracks[trackId] = structuredClone(track);
    const old = refitItems.get(trackId) ?? null;
    const slotPaths = old === null ? [] : listOf(old.paths).filter((p) => typeof p === 'string' && !onTrack(p, trackId));
    const items = listOf(refit.changelog).filter((item) => item?.kind === 'REFIT' && item.scope?.trackId === trackId)
      .map((item) => ({ ...structuredClone(item), paths: [...new Set([...listOf(item.paths), ...slotPaths])] }));
    if (items.length === 0 && slotPaths.length > 0) {
      items.push({ ...structuredClone(old), paths: [...new Set(slotPaths)], from: null, to: null });
    }
    fresh.set(trackId, items);
  }
  const placed = new Set();
  const next = [];
  for (const item of changelog) {
    if (!removed.has(item)) {
      next.push(item);
      continue;
    }
    const trackId = item.scope?.trackId;
    if (refitItems.get(trackId) === item && !placed.has(trackId)) {
      next.push(...(fresh.get(trackId) ?? []));
      placed.add(trackId);
    }
  }
  for (const { trackId } of withheld) if (!placed.has(trackId)) next.push(...(fresh.get(trackId) ?? []));
  out.changelog = next.map((item, i) => ({ ...item, id: `c${i + 1}` }));
  out.header.contentHash = contentHashOf(prescriptionOf(out));

  const before = new Set(uncoveredPaths(diffPrescriptions(prescriptionOf(head), prescriptionOf(plan)), plan.changelog));
  const after = uncoveredPaths(diffPrescriptions(prescriptionOf(head), prescriptionOf(out)), out.changelog);
  if (after.some((p) => !before.has(p))) return { plan: structuredClone(plan), tracks: [] };
  return { plan: out, tracks: withheld.map((w) => w.trackId).sort(compare) };
}

// The changelog items that wait with a track's decision: the decision's own (2.16 step 6: its rx change, a cleared
// ceiling, a proposal it opened), an option accepted on one of the track's own proposals, and the track's share of a
// plan proposal's set change (VOLUME_UP, VOLUME_DOWN).
function waitsWith(item, trackId, decision) {
  if (!isObject(item) || item.scope?.trackId !== trackId) return false;
  if (item.kind === 'PROPOSAL_OPENED') return true;
  if (item.kind === 'CEILING_CLEARED') return item.auto === true && item.rule === DECISION_CEILING_RULE;
  if (item.auto === true && DECISION_ITEM_KINDS.has(item.kind)) {
    const paths = listOf(item.paths);
    return paths.length > 0 && paths.every((p) => typeof p === 'string' && onTrack(p, trackId)) && item.reason?.code === decision.reason?.code;
  }
  const proposalKind = proposalKindOf(item.reason?.code);
  return item.auto !== true && typeof item.reason?.params?.proposalId === 'string' && (TRACK_PROPOSAL_KINDS.has(proposalKind) || PLAN_SET_PROPOSALS.has(proposalKind));
}

// An option accepted this run on one of the proposals [PRO 2.13] always shows first that changed the track: applied at
// [PRO 2.16] step 9, after the decision (PAIN's KEEP_REDUCED, T16), so the decision's `stateBefore` does not hold the
// outcome that DESIGN.md 4.14 keeps.
function keepsOutcomeOn(item, trackId) {
  if (!isObject(item) || item.auto === true || typeof item.reason?.params?.proposalId !== 'string') return false;
  const code = item.reason.code;
  if (typeof code !== 'string' || !ALWAYS_SHOWN.some((kind) => code.startsWith(`${kind}_`))) return false;
  return item.scope?.trackId === trackId || listOf(item.paths).some((p) => typeof p === 'string' && onTrack(p, trackId));
}

function isRunRefit(item, trackId) {
  return isObject(item) && item.kind === 'REFIT' && item.rule === RUN_REFIT_RULE && item.scope?.trackId === trackId;
}

function proposalKindOf(code) {
  if (typeof code !== 'string') return null;
  return [...TRACK_PROPOSAL_KINDS, ...PLAN_SET_PROPOSALS].find((kind) => code.startsWith(`${kind}_`)) ?? null;
}

function onTrack(pointer, trackId) {
  return pointer === `/tracks/${trackId}` || pointer.startsWith(`/tracks/${trackId}/`);
}

// The track's own proposals as the head holds them: a declined one, and the open one its `stateBefore` waits on.
function restoreTrackProposals(out, head, trackId, stateBefore) {
  const stored = isObject(out.runtime.proposals) ? out.runtime.proposals : {};
  for (const [id, p] of Object.entries(stored)) if (p?.scope?.trackId === trackId && TRACK_PROPOSAL_KINDS.has(p.kind)) delete stored[id];
  for (const [id, p] of Object.entries(isObject(head.runtime?.proposals) ? head.runtime.proposals : {})) {
    if (p?.scope?.trackId !== trackId || !TRACK_PROPOSAL_KINDS.has(p.kind)) continue;
    if (p.status === 'declined' || (p.status === 'open' && stateBefore.pending === id)) stored[id] = structuredClone(p);
  }
  out.runtime.proposals = Object.fromEntries(Object.keys(stored).sort(compare).map((id) => [id, stored[id]]));
}

function dropRaisedQuestions(out, head, trackId) {
  const stored = out.runtime.questions;
  if (!isObject(stored)) return;
  const before = isObject(head.runtime?.questions) ? head.runtime.questions : {};
  for (const [id, q] of Object.entries(stored)) if (q?.scope?.trackId === trackId && !Object.hasOwn(before, id)) delete stored[id];
}

function trackSessions(prescription) {
  const out = new Map();
  for (const s of listOf(prescription?.sessions)) {
    if (!isObject(s) || s.status === 'retired') continue;
    for (const slot of listOf(s.slots)) {
      if (typeof slot?.trackId !== 'string') continue;
      if (!out.has(slot.trackId)) out.set(slot.trackId, new Set());
      out.get(slot.trackId).add(s.key);
    }
  }
  return new Map([...out.entries()].sort(([a], [b]) => compare(a, b)));
}

function pushedRecord(e, runId, at) {
  const p = isObject(e.pushed) ? e.pushed : {};
  return {
    runId,
    payloadHash: contentHash(e.body),
    baseline: baselineOf(e.readBack ?? e.desired),
    routineNote: typeof p.routineNote === 'string' ? p.routineNote : '',
    routineNoteLines: listOf(p.routineNoteLines),
    generatedLines: isObject(p.generatedLines) ? p.generatedLines : {},
    generatedInputs: isObject(p.generatedInputs) ? p.generatedInputs : {},
    verification: {
      status: e.status === 'verified' ? 'verified' : e.status === 'mismatch' ? 'mismatch' : 'unknown',
      fields: listOf(e.fields),
      routineNote: routineNoteStatus(e),
      at,
    },
  };
}

function routineNoteStatus(e) {
  const back = e.readBack?.note;
  if (back?.readable !== true) return 'not_readable';
  return listOf(e.fields).includes('routineNote') ? 'mismatch' : 'verified';
}

function verificationOf(next, jr) {
  if (jr.mode === 'local-only' || next.hevy?.mode === 'local-only') return 'not_written';
  const routineEntries = jr.entries.filter((e) => ROUTINE_KINDS.has(e.kind));
  if (routineEntries.some((e) => e.status === 'failed' || e.status === 'changed-during-run' || e.status === 'mismatch')) return 'unverified';
  const active = listOf(next.prescription?.sessions).filter((s) => s?.status !== 'retired').map((s) => s.key);
  if (active.some((key) => ['mismatch', 'unknown'].includes(next.runtime.pushed?.[key]?.verification?.status))) return 'unverified';
  return routineEntries.some((e) => WRITTEN_STATUSES.includes(e.status)) ? 'verified' : 'not_written';
}

function appliedResult(jr, next) {
  const writes = jr.entries.map((e) => {
    const out = { op: e.op, kind: e.kind, title: e.title ?? null, status: e.status };
    const id = e.newId ?? e.routineId ?? null;
    if (id !== null) out.id = id;
    if (ROUTINE_KINDS.has(e.kind)) out.routineNote = routineNoteStatus(e);
    if (e.error) out.error = e.error;
    if (listOf(e.fields).length > 0) out.fields = e.fields;
    return out;
  });
  return {
    applied: true,
    version: next.header.version,
    verification: next.header.verification,
    writes,
    retired: jr.entries.filter((e) => e.kind === 'retire' && WRITTEN_STATUSES.includes(e.status)).map((e) => e.title),
    partial: jr.entries.some((e) => e.status === 'failed' || e.status === 'changed-during-run'),
  };
}

function saveTemplateLinks(c, jr) {
  const made = jr.entries.filter((e) => e.kind === 'template' && WRITTEN_STATUSES.includes(e.status) && e.newId !== null);
  if (made.length === 0) return;
  const links = loadLinks(c.paths);
  for (const e of made) links.entries[e.entryId] = String(e.newId);
  saveLinks(c.paths, links);
}

// ---------------------------------------------------------------------------------------------------------------
// Inputs and helpers

function currentInputs(c, preview) {
  const given = isObject(c.inputs) ? c.inputs : {};
  const local = preview.mode === 'local-only';
  const taxonomy = given.taxonomy ?? loadTaxonomy(c.paths);
  const db = given.db ?? loadDatabase(c.paths, taxonomy);
  const catalog = Object.hasOwn(given, 'catalog') ? given.catalog : local ? null : loadCatalog(c.paths);
  const links = given.links ?? loadLinks(c.paths);
  const resolution = given.resolution ?? resolveEntries(db, catalog ?? null, links, taxonomy);
  const phrasebook = phrasebookOf(c);
  const account = Object.hasOwn(given, 'account') ? given.account : local ? null : (cachedAccount(c) ?? preview.account ?? null);
  return { taxonomy, db, catalog, links, resolution, phrasebook, account };
}

function safeInputs(c, preview) {
  try {
    return currentInputs(c, preview ?? { mode: 'hevy' });
  } catch (error) {
    if (error instanceof EngineError || error instanceof TypeError) return {};
    throw error;
  }
}

function markdownContext(c, inputs) {
  const x = isObject(inputs) ? inputs : {};
  return { db: x.db, taxonomy: x.taxonomy, R: c.R, catalog: x.catalog ?? null, resolution: x.resolution, links: x.links, phrasebook: x.phrasebook ?? null };
}

// The version a committed head replaced, which plan.md's changelog is told against (DESIGN.md 6c); null for a first
// version or a snapshot that is missing or fails its check, since only the readable twin's detail depends on it.
function parentOrNull(c, head) {
  const v = head?.header?.parentVersion;
  if (!Number.isInteger(v)) return null;
  try {
    return readVersion(c.paths, c.planId, v);
  } catch (error) {
    if (error instanceof EngineError) return null;
    throw error;
  }
}

// The phrasebook the staged plan is re-checked with and the commit installs: the given input, else the run's.
function phrasebookOf(c) {
  return isObject(c.inputs) && Object.hasOwn(c.inputs, 'phrasebook') ? c.inputs.phrasebook : c.runPhrasebook;
}

/**
 * The phrasebook the preview kept in the run folder (`readRunPhrasebook`), checked against the content hash
 * preview.json recorded for it, which the token covers (DESIGN.md 4.17): a copy edited, planted or removed after the
 * preview never re-checks or commits a plan.
 * @throws {EngineError} TOKEN_MISMATCH (exit 5, `details.reason: "phrasebook"`)
 */
function runPhrasebook(c, preview) {
  const recorded = typeof preview.phrasebookHash === 'string' ? preview.phrasebookHash : null;
  let found = null;
  try {
    found = readRunPhrasebook(c.paths, c.planId, c.runId);
  } catch (error) {
    if (!(error instanceof EngineError)) throw error;
  }
  if (found !== null && found.hash === recorded) return found.phrasebook;
  const file = planFileLabel(c.planId, RUNS_DIR, c.runId, PHRASEBOOK_FILE);
  return fail(
    'TOKEN_MISMATCH',
    `${file} is not the phrasebook this preview was made with: it changed after the preview, so nothing was written. Run the preview again and use the token it prints.`,
    { runId: c.runId, reason: 'phrasebook', file },
  );
}

function cachedAccount(c) {
  if (typeof c.paths.cache !== 'string') return null;
  try {
    const user = readJson(path.join(c.paths.cache, ...USER_CACHE));
    return isObject(user) && typeof user.isPro === 'boolean' ? { isPro: user.isPro } : null;
  } catch (error) {
    if (error instanceof EngineError) return null;
    throw error;
  }
}

function clientOf(c, allowWrites) {
  if (typeof c.client === 'function') return c.client({ allowWrites });
  return isObject(c.client) ? c.client : null;
}

function contextOf(ctx) {
  if (!isObject(ctx)) throw new TypeError('applyRun needs its context');
  if (!isObject(ctx.paths) || typeof ctx.paths.plans !== 'string') throw new TypeError('applyRun needs the state paths');
  planDirOf(ctx.paths, ctx.planId);
  if (typeof ctx.runId !== 'string' || !RUN_ID_PATTERN.test(ctx.runId)) {
    fail('RUN_NOT_FOUND', `Plan ${ctx.planId} has no run ${JSON.stringify(String(ctx.runId))}.`, { planId: ctx.planId, runId: String(ctx.runId) });
  }
  if (typeof ctx.nowMs !== 'number' || !Number.isFinite(ctx.nowMs)) throw new TypeError('applyRun needs the clock (nowMs)');
  const R = ctx.rules;
  if (!isObject(R) || typeof R.get !== 'function') throw new TypeError('applyRun needs the Rules object');
  if (ctx.confirm === true && ctx.discard === true) fail('USAGE', 'apply takes --confirm or --discard, not both.');
  const nowMs = ctx.nowMs;
  return {
    paths: ctx.paths,
    planId: ctx.planId,
    runId: ctx.runId,
    token: ctx.token,
    confirm: ctx.confirm === true,
    discard: ctx.discard === true,
    client: ctx.client ?? null,
    nowMs,
    now: typeof ctx.now === 'function' ? ctx.now : () => nowMs,
    R,
    inputs: isObject(ctx.inputs) ? ctx.inputs : null,
    runPhrasebook: null,
  };
}

function desiredOf(body, trackKeys) {
  return baselineOf(canonRoutine(body, { trackKeys }));
}

function baselineOf(X) {
  if (!isObject(X)) return null;
  const { nonIntegral: _dropped, ...rest } = X;
  return rest;
}

function hevyRefusal(code, message) {
  return { code, message };
}

function later(a, b) {
  if (typeof b !== 'string') return true;
  const x = parseInstant(a);
  const y = parseInstant(b);
  return Number.isFinite(x) && Number.isFinite(y) && x > y;
}

function isoOf(ms) {
  return new Date(ms).toISOString();
}

function isDirectory(file) {
  try {
    return fs.statSync(file).isDirectory();
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return false;
    throw error;
  }
}

function isFile(file) {
  try {
    return fs.statSync(file).isFile();
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return false;
    throw error;
  }
}

function listOf(value) {
  return Array.isArray(value) ? value : [];
}

function stringList(value) {
  return listOf(value).filter((v) => typeof v === 'string' && v !== '');
}

function compare(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

