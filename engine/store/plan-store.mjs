import fs from 'node:fs';
import path from 'node:path';
import { canonicalJson, sha256Hex } from '../util/canonical.mjs';
import { EngineError, fail } from '../util/errors.mjs';
import { writeJsonAtomic, writeTextAtomic } from '../util/fsx.mjs';
import { deleteJournal, journalSummary, readJournal } from './journal.mjs';
import { renderManualEntry, renderPlanMarkdown } from './markdown.mjs';
import {
  HISTORY_DIR,
  MANUAL_ENTRY_FILE,
  PLAN_FILE,
  PLAN_ID_PATTERN,
  PHRASEBOOK_FILE,
  PLAN_MARKDOWN_FILE,
  RUN_ID_PATTERN,
  RUNS_DIR,
  applyDiff,
  contentHashOf,
  diffPrescriptions,
  historyName,
  planDirOf,
  planFileLabel,
  prescriptionOf,
  readHeadOrNull,
  uncoveredPaths,
} from './versions.mjs';

/**
 * The plan folder (DESIGN.md section 3, 4.14): reading the head, listing plans, plan ids and name clashes (8.15), and
 * the commit of a new version ([PRO 2.17]; [SYN 2.7]). The caller holds the plan's lock (`withLock`) around a commit.
 */

/** Run folders kept per plan (DESIGN.md 7.3 "runs kept": bounded disk use). */
export const RUNS_KEPT = 20;

const ID_MAX = 40;
const HASH_ID_DIGITS = 8;
const DEVICE_NAMES = new Set(['con', 'prn', 'aux', 'nul', ...Array.from({ length: 9 }, (_, i) => `com${i + 1}`), ...Array.from({ length: 9 }, (_, i) => `lpt${i + 1}`)]);
const NOT_FOUND = new Set(['ENOENT', 'ENOTDIR']);
const RENAME_RETRY_CODES = new Set(['EPERM', 'EBUSY']);
const RENAME_RETRIES = 5;
let tempSequence = 0;

/**
 * The head of a plan, verified against `header.contentHash` ([PRO 2.17]).
 * @param {{plans: string}} paths
 * @param {string} planId
 * @returns {object} the Plan
 * @throws {import('../util/errors.mjs').EngineError} PLAN_NOT_FOUND (exit 2), PLAN_HASH_MISMATCH (exit 3, naming the
 *   file; also for a damaged file)
 */
export function readPlan(paths, planId) {
  const head = readHeadOrNull(paths, planId);
  if (head === null) fail('PLAN_NOT_FOUND', `There is no saved plan with the id ${planId}.`, { planId });
  return head;
}

/**
 * Every saved plan of the state folder (a plan folder with a `plan.json`), sorted by id. The inbox, the links file and
 * plans still being built are not listed. A plan whose head fails its check is listed with `problem`.
 * @param {{plans: string}} paths
 * @returns {{planId: string, name: string, version: number, mode: string, lastRunAt?: string, sessions: number,
 *   verification: string, pendingApply?: object, problem?: {code: string, message: string}}[]}
 */
export function listPlans(paths) {
  const rows = [];
  for (const planId of planIds(paths)) {
    let head;
    try {
      head = readHeadOrNull(paths, planId);
    } catch (error) {
      if (!(error instanceof EngineError)) throw error;
      rows.push({ planId, problem: { code: error.code, message: error.message } });
      continue;
    }
    if (head === null) continue;
    const row = {
      planId,
      name: head.name,
      version: head.header.version,
      mode: head.hevy?.mode ?? 'hevy',
      sessions: listOf(head.prescription.sessions).filter((s) => s?.status !== 'retired').length,
      verification: head.header.verification ?? null,
    };
    const lastRunAt = head.runtime?.sync?.lastRunAt;
    if (typeof lastRunAt === 'string') row.lastRunAt = lastRunAt;
    const journal = readJournal(paths, planId);
    if (journal !== null) row.pendingApply = journalSummary(planId, journal);
    rows.push(row);
  }
  return rows;
}

/**
 * A plan id for a name (DESIGN.md 4.14, 8.15; R-11-104): the NFC name lower-cased, every run of characters outside
 * `[a-z0-9]` replaced by `-`, trimmed of `-` and cut to 40 (and trimmed of a `-` the cut leaves); an empty slug
 * becomes `plan-` plus the first 8 hex digits of SHA-256 of the NFC name; a Windows device name gets `-plan`; then
 * `-2`, `-3` on a collision with an existing id, compared case-insensitively. Always matches
 * `^[a-z0-9][a-z0-9-]{0,39}$`.
 * @param {string} name
 * @param {string[]} existing ids already in use
 * @returns {string}
 */
export function newPlanId(name, existing) {
  const nfc = String(name ?? '').normalize('NFC');
  let base = trimDashes(trimDashes(nfc.toLowerCase().replace(/[^a-z0-9]+/g, '-')).slice(0, ID_MAX));
  if (base === '') base = `plan-${sha256Hex(nfc).slice(0, HASH_ID_DIGITS)}`;
  else if (DEVICE_NAMES.has(base)) base = `${base}-plan`;
  const taken = new Set(listOf(existing).filter((id) => typeof id === 'string').map((id) => id.toLowerCase()));
  if (!taken.has(base)) return base;
  for (let n = 2; ; n += 1) {
    const suffix = `-${n}`;
    const id = `${trimDashes(base.slice(0, ID_MAX - suffix.length))}${suffix}`;
    if (!taken.has(id)) return id;
  }
}

/**
 * A plan or folder that already carries a name (DESIGN.md 8.15; R-07-167): names compared NFC, trimmed and
 * case-insensitively; local plans first, then (in Hevy mode) the account's routine folders.
 * @param {{plans: string}} paths
 * @param {string} name
 * @param {{id: number, title: string}[]} [folders] the account's folders; absent in local-only mode
 * @param {{planId?: string, folderId?: number | null}} [self] the plan asking and its own folder, which do not clash
 *   with it
 * @returns {{planId?: string, folderId?: number, name: string} | null}
 */
export function findNameClash(paths, name, folders, self = {}) {
  const want = normName(name);
  if (want === '') return null;
  for (const row of listPlans(paths)) {
    if (row.planId === self?.planId || typeof row.name !== 'string') continue;
    if (normName(row.name) === want) return { planId: row.planId, name: row.name };
  }
  for (const folder of listOf(folders)) {
    if (folder === null || typeof folder !== 'object' || typeof folder.title !== 'string') continue;
    if (self?.folderId !== undefined && self.folderId !== null && folder.id === self.folderId) continue;
    if (normName(folder.title) === want) return { folderId: folder.id, name: folder.title };
  }
  return null;
}

/**
 * Commits the next version of a plan ([PRO 2.17]; [SYN 2.7]): checks that it follows the head (version, parent
 * version and parent hash), that its content hash is its prescription's, and the no-silent-change invariant against
 * the head with `applyDiff` reproducing it; then installs the phrasebook the version was validated with as the plan's
 * (`phrasebook.json`, removed for a version without one) when `opts` gives it, copies the head byte for byte to
 * `history/v<NNNN>.json`, replaces `plan.json` atomically, rewrites `plan.md` (with the head as the version it replaced,
 * which its changelog is told against) and `hevy-entry.md` for a local-only plan, deletes the journal and keeps the last 20 run folders. Nothing is written when a check fails. The caller
 * holds the plan lock.
 * @param {{plans: string}} paths
 * @param {string} planId
 * @param {object} next the next plan file
 * @param {{markdown?: import('./markdown.mjs').MarkdownContext, runId?: string, phrasebook?: object | null}} [opts]
 *   `markdown` gives the readable files their exact titles and metrics; `runId` is a run folder never pruned;
 *   `phrasebook`, when given, becomes the plan's (null: the plan has none); absent, the plan's is left as it is
 * @returns {{version: number}}
 * @throws {import('../util/errors.mjs').EngineError} SILENT_CHANGE (exit 70: an unexplained prescription change),
 *   INTERNAL (exit 70: a version that does not follow the head), PLAN_HASH_MISMATCH (the head fails its check)
 */
export function commitPlan(paths, planId, next, opts = {}) {
  const dir = planDirOf(paths, planId);
  if (next === null || typeof next !== 'object' || !isObject(next.header) || !isObject(next.prescription)) {
    throw new TypeError('commitPlan needs the next plan file');
  }
  if (next.planId !== planId) internal(`the version to commit belongs to plan ${String(next.planId)}, not ${planId}`);
  const head = readHeadOrNull(paths, planId);
  const h = next.header;
  const headVersion = head ? head.header.version : 0;
  if (h.version !== headVersion + 1) internal(`version ${String(h.version)} does not follow the head's version ${headVersion}`);
  if ((h.parentVersion ?? null) !== (head ? headVersion : null)) internal(`its parent version ${String(h.parentVersion)} is not the head's version`);
  if ((h.parentHash ?? null) !== (head ? head.header.contentHash : null)) internal("its parent hash is not the head's content hash");
  const nextPart = prescriptionOf(next);
  if (h.contentHash !== contentHashOf(nextPart)) internal('its content hash is not the hash of its prescription');
  if (head) {
    const headPart = prescriptionOf(head);
    const ops = diffPrescriptions(headPart, nextPart);
    const uncovered = uncoveredPaths(ops, next.changelog);
    if (uncovered.length > 0) {
      fail('SILENT_CHANGE', `Version ${h.version} changes the plan in a way its changelog does not explain (${uncovered.slice(0, 5).join(', ')}), so it was not saved.`, {
        planId,
        version: h.version,
        paths: uncovered,
      });
    }
    if (canonicalJson(applyDiff(headPart, ops)) !== canonicalJson(nextPart)) internal('the version diff does not reproduce it');
  }

  if (opts !== null && typeof opts === 'object' && Object.hasOwn(opts, 'phrasebook')) installPhrasebook(path.join(dir, PHRASEBOOK_FILE), opts.phrasebook);
  const planFile = path.join(dir, PLAN_FILE);
  if (head) copyHistory(planFile, path.join(dir, HISTORY_DIR, historyName(headVersion)), planFileLabel(planId, HISTORY_DIR, historyName(headVersion)));
  writeJsonAtomic(planFile, next);
  const ctx = isObject(opts?.markdown) ? opts.markdown : {};
  writeTextAtomic(path.join(dir, PLAN_MARKDOWN_FILE), renderPlanMarkdown(next, { ...ctx, parent: head }));
  if (next.hevy?.mode === 'local-only') writeTextAtomic(path.join(dir, MANUAL_ENTRY_FILE), renderManualEntry(next, ctx));
  deleteJournal(paths, planId);
  pruneRuns(path.join(dir, RUNS_DIR), typeof opts?.runId === 'string' ? opts.runId : null);
  return { version: h.version };
}

// Written before plan.json, so a resume after a crash between the two commits a head whose phrasebook is in place.
function installPhrasebook(file, phrasebook) {
  if (isObject(phrasebook)) writeJsonAtomic(file, phrasebook);
  else fs.rmSync(file, { force: true });
}

/**
 * Deletes the run folders beyond the newest 20 (by run number), never `keep`.
 * @param {string} runsDir
 * @param {string | null} keep
 * @returns {string[]} the run ids deleted
 */
export function pruneRuns(runsDir, keep = null) {
  const runs = listNames(runsDir)
    .filter((name) => RUN_ID_PATTERN.test(name) && isDirectory(path.join(runsDir, name)))
    .sort((a, b) => Number(a.slice(4)) - Number(b.slice(4)) || (a < b ? -1 : a > b ? 1 : 0));
  const doomed = runs.slice(0, Math.max(0, runs.length - RUNS_KEPT)).filter((name) => name !== keep);
  for (const name of doomed) fs.rmSync(path.join(runsDir, name), { recursive: true, force: true });
  return doomed;
}

// ---------------------------------------------------------------------------------------------------------------
// Helpers

function planIds(paths) {
  if (typeof paths?.plans !== 'string' || paths.plans === '') throw new TypeError('listing plans needs the state paths');
  return listNames(paths.plans)
    .filter((name) => PLAN_ID_PATTERN.test(name) && isDirectory(path.join(paths.plans, name)))
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function copyHistory(from, to, label) {
  const bytes = fs.readFileSync(from);
  if (fs.existsSync(to)) {
    if (Buffer.compare(fs.readFileSync(to), bytes) === 0) return;
    internal(`${label} already exists with other content, and history files are never edited`);
  }
  fs.mkdirSync(path.dirname(to), { recursive: true });
  tempSequence += 1;
  const temp = path.join(path.dirname(to), `.${path.basename(to)}.${process.pid}.${tempSequence}.tmp`);
  const fd = fs.openSync(temp, 'wx');
  let renamed = false;
  try {
    try {
      fs.writeFileSync(fd, bytes);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    for (let retry = 0; ; retry += 1) {
      try {
        fs.renameSync(temp, to);
        renamed = true;
        break;
      } catch (error) {
        if (process.platform !== 'win32' || retry >= RENAME_RETRIES || !RENAME_RETRY_CODES.has(error?.code)) throw error;
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50);
      }
    }
  } finally {
    if (!renamed) fs.rmSync(temp, { force: true });
  }
}

function internal(why) {
  return fail('INTERNAL', `The plan version was not saved: ${why}. This is a bug in the planner.`);
}

function normName(name) {
  return typeof name === 'string' ? name.normalize('NFC').trim().toLowerCase() : '';
}

function trimDashes(text) {
  return text.replace(/^-+|-+$/g, '');
}

function listNames(dir) {
  try {
    return fs.readdirSync(dir);
  } catch (error) {
    if (NOT_FOUND.has(error?.code)) return [];
    throw error;
  }
}

function isDirectory(file) {
  try {
    return fs.statSync(file).isDirectory();
  } catch (error) {
    if (NOT_FOUND.has(error?.code)) return false;
    throw error;
  }
}

function listOf(value) {
  return Array.isArray(value) ? value : [];
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
