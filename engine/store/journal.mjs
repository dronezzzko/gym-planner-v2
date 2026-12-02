import fs from 'node:fs';
import path from 'node:path';
import { canonRoutine, writeDiffs } from '../sync/canonical.mjs';
import { SKEW_MS } from '../sync/classify.mjs';
import { contentHash } from '../util/canonical.mjs';
import { EngineError, fail } from '../util/errors.mjs';
import { readJson, writeJsonAtomic } from '../util/fsx.mjs';
import { parseInstant } from '../util/time.mjs';
import { JOURNAL_FILE, planDirOf, planFileLabel, runDirOf } from './versions.mjs';

/**
 * The write-ahead journal of an apply ([SYN 2.6, 4.4]; DESIGN.md 7.5) and phase 0 recovery ([SYN 2.1]).
 * `plans/<plan-id>/journal.json` exists only while an apply is open: it is written before the first request and
 * rewritten atomically after every response, so every id Hevy returns is on disk before the next write.
 *
 * @typedef {'pending' | 'verified' | 'mismatch' | 'changed-during-run' | 'failed' | 'written' | 'not-written'
 *   | 'unknown'} EntryStatus
 * @typedef {object} JournalEntry
 * @property {number} index position in the run's write plan
 * @property {'POST' | 'PUT'} op
 * @property {string} kind `template`, `folder`, `create`, `content`, `label`, `unretire`, `reuse` or `retire`
 * @property {string | null} session
 * @property {string | null} routineId the routine a PUT writes (the created routine's id lives in `newId`)
 * @property {string | null} entryId the database entry of a custom template
 * @property {'POST' | 'PUT'} method
 * @property {string} path the endpoint template, such as `/v1/routines/{id}`
 * @property {string} title
 * @property {object} body the request body as it will be (or was) sent
 * @property {{folder?: boolean, templates?: Record<string, string>} | null} fill the parts of `body` taken from earlier
 *   entries of the same apply: the new folder's id, and per exercise index the entry id of a template created here
 * @property {object | null} desired the canonical routine the write should leave (`canonRoutine(body)`, [SYN 4.1])
 * @property {(string | null)[]} trackKeys the slot key of each exercise of `body`, in order (baselines)
 * @property {string | null} preUpdatedAt the routine's `updated_at` as the preview read it (PUT)
 * @property {string | null} preHash `routineHash` of the routine as the preview read it (PUT)
 * @property {object | null} pushed the note lines `runtime.pushed` records for this routine once written
 * @property {EntryStatus} status
 * @property {string | null} sentAt when the request was sent (an entry with `sentAt` and no outcome may have
 *   reached Hevy)
 * @property {boolean} [answered] Hevy answered the request with a 2xx, so the object exists: a POST whose id is still
 *   unknown is looked up, never sent again, and a lookup that misses it leaves it `unknown` (DESIGN.md 7.5 step 5)
 * @property {string | number | null} newId the id Hevy returned (folder, routine or template)
 * @property {object | null} readBack the canonical read-back, with `trackKeys`
 * @property {string[]} fields the read-back fields that differed (mismatch, unknown)
 * @property {{code: string, message: string} | null} error why a write failed or stopped
 * @property {string | null} at when the entry reached its status
 * @typedef {object} Journal
 * @property {'journal/1'} schema
 * @property {string} planId
 * @property {string} runId
 * @property {string} token the token the apply was confirmed with (the resume command repeats it)
 * @property {number | null} fromVersion
 * @property {number} toVersion
 * @property {string} startedAt
 * @property {object} staged the next plan file as the preview staged it
 * @property {string} [committedHash] the content hash of the plan the commit writes when it differs from the staged
 *   one (the routines left unwritten took the form of [SYN 2.7]), recorded before `plan.json` is replaced, so a resume
 *   after a crash between that replace and the journal's deletion recognises the committed head
 * @property {JournalEntry[]} entries
 * @typedef {{index: number, op: string, kind: string, session: string | null, routineId: string | null,
 *   status: EntryStatus | 'deleted', previous: EntryStatus, id: string | number | null, fields: string[],
 *   readBack: object | null}} RecoveredEntry
 * @typedef {{runId: string | null, fromVersion: number | null, toVersion: number | null, entries: RecoveredEntry[],
 *   counts: Record<string, number>, allWritten: boolean, question: 'pending' | null}} RecoveryReport
 */

export const JOURNAL_SCHEMA = 'journal/1';

/**
 * The file a confirmed apply leaves in its run folder before its first request (`runs/<run-id>/apply-started.json`):
 * the run's writes may be in Hevy even when its journal is gone, so a later apply of the run looks every POST up
 * before sending it (review CSR-01).
 */
export const APPLY_MARKER_FILE = 'apply-started.json';

/** Statuses after which an entry needs nothing more: its write is done, was refused, or was skipped. */
export const FINAL_STATUSES = Object.freeze(['verified', 'mismatch', 'changed-during-run', 'failed']);
/** Statuses that mean Hevy holds the write. */
export const WRITTEN_STATUSES = Object.freeze(['verified', 'mismatch', 'written']);

/**
 * The hash a journal entry pins as `preHash`: the content hash of a canonical routine without the parts that are not
 * routine content (`updatedAt`, which is compared on its own as an instant, the slot keys a baseline carries, and the
 * list of rounded inputs). The preview computes it from its GET of the routine; the apply's fresh GET must give the
 * same hash, else the routine changed during the run ([SYN 2.6]).
 * @param {object} routine an NRoutine, or a routine as Hevy returns it
 * @returns {string} `sha256:<hex>`
 */
export function routineHash(routine) {
  const canon = isObject(routine) && Array.isArray(routine.exercises) && isObject(routine.note) ? routine : canonRoutine(routine);
  return contentHash({
    title: canon.title ?? null,
    folderId: canon.folderId ?? null,
    note: canon.note ?? null,
    exercises: (Array.isArray(canon.exercises) ? canon.exercises : []).map((e) => ({ ...e, trackKey: undefined })),
  });
}

/**
 * @param {{plans: string}} paths
 * @param {string} planId
 * @returns {string} `plans/<plan-id>/journal.json`
 */
export function journalFileOf(paths, planId) {
  return path.join(planDirOf(paths, planId), JOURNAL_FILE);
}

/**
 * The open journal of a plan, or null when no apply is open. A journal that cannot be read is still an open apply:
 * it is returned as `{damaged: true}` so nothing new starts over it.
 * @param {{plans: string}} paths
 * @param {string} planId
 * @returns {Journal | {damaged: true, runId: null, entries: []} | null}
 */
export function readJournal(paths, planId) {
  const file = journalFileOf(paths, planId);
  if (!fs.existsSync(file)) return null;
  try {
    const value = readJson(file);
    if (isObject(value) && Array.isArray(value.entries)) return value;
  } catch (error) {
    if (!(error instanceof EngineError)) throw error;
  }
  return { damaged: true, runId: null, entries: [] };
}

/**
 * Atomically writes the journal (DESIGN.md 7.5 step 4).
 * @param {{plans: string}} paths
 * @param {string} planId
 * @param {Journal} journal
 */
export function writeJournal(paths, planId, journal) {
  writeJsonAtomic(journalFileOf(paths, planId), journal);
}

/**
 * Deletes the journal (the commit that ends the apply, or a discard).
 * @param {{plans: string}} paths
 * @param {string} planId
 * @returns {boolean} whether a journal was deleted
 */
export function deleteJournal(paths, planId) {
  try {
    fs.unlinkSync(journalFileOf(paths, planId));
    return true;
  } catch (error) {
    if (error?.code === 'ENOENT') return false;
    throw error;
  }
}

/**
 * Whether a confirmed apply of the run was begun: its marker is in the run folder.
 * @param {{plans: string}} paths
 * @param {string} planId
 * @param {string} runId
 * @returns {boolean}
 */
export function applyStarted(paths, planId, runId) {
  return fs.existsSync(path.join(runDirOf(paths, planId, runId), APPLY_MARKER_FILE));
}

/**
 * Leaves the marker of a begun apply in the run folder (`APPLY_MARKER_FILE`), before the apply's first request.
 * @param {{plans: string}} paths
 * @param {string} planId
 * @param {string} runId
 * @param {string} at when the apply began
 */
export function markApplyStarted(paths, planId, runId, at) {
  writeJsonAtomic(path.join(runDirOf(paths, planId, runId), APPLY_MARKER_FILE), { schema: 'apply-started/1', planId, runId, startedAt: at });
}

/**
 * The `pendingApply` record of an open journal (DESIGN.md 5.2 `doctor`, `plans-list`, previews): the counts of written
 * and remaining entries and the command that resumes it.
 * @param {string} planId
 * @param {Journal | {damaged: true}} journal
 * @returns {{runId: string | null, written: number, remaining: number, command: string | null, damaged?: true}}
 */
export function journalSummary(planId, journal) {
  if (!isObject(journal) || journal.damaged === true) {
    return { runId: null, written: 0, remaining: 0, command: null, damaged: true, file: planFileLabel(planId, JOURNAL_FILE) };
  }
  const entries = Array.isArray(journal.entries) ? journal.entries : [];
  const written = entries.filter((e) => WRITTEN_STATUSES.includes(e?.status) || e?.answered === true).length;
  const remaining = entries.filter((e) => !FINAL_STATUSES.includes(e?.status)).length;
  const command =
    typeof journal.runId === 'string' && typeof journal.token === 'string'
      ? applyCommand(planId, journal.runId, journal.token)
      : null;
  return { runId: journal.runId ?? null, written, remaining, command };
}

/**
 * The command that confirms (or resumes) a run, in the D-001 form; with `--discard`, the one that discards its open
 * journal.
 * @param {string} planId
 * @param {string} runId
 * @param {string} token
 * @param {'--confirm' | '--discard'} [flag]
 * @returns {string}
 */
export function applyCommand(planId, runId, token, flag = '--confirm') {
  return `node engine/cli.mjs apply --plan ${planId} --run ${runId} --token ${token} ${flag}`;
}

/**
 * Phase 0 [SYN 2.1]: reads Hevy once for every entry whose outcome is not settled and classifies it, without
 * writing anything. A routine entry with a known routine is read by id; a POST without an id is looked up (a routine
 * by its folder, exact title and a `created_at` after `sentAt`, H-RT-3; a folder by exact title and `created_at`; a
 * custom template by exact title among the custom templates). The result `X` is then `written` when the write's
 * desired form matches it (and, for a PUT, its `updated_at` moved past the pre-write one), `not-written` when it is
 * still the pre-write state (`preUpdatedAt` and `preHash`, or no object for a POST Hevy never answered), `deleted` for
 * a routine Hevy no longer has, else `unknown`, which is never resolved silently. An entry already `written` (Hevy
 * answered 2xx, or an earlier read showed the write) stays `written` with its read-back and the fields that differ
 * from what was sent: the write happened, so the read-back is its baseline [SYN 2.6]. So does a POST Hevy answered
 * without an id (`answered`) that the lookup finds; one the lookup misses stays `unknown`, never `not-written`, so it is
 * never sent again (DESIGN.md 7.5 step 5). Entries already verified, mismatched, skipped or refused are not read.
 * @param {import('../hevy/client.mjs').HevyClient} client
 * @param {Journal} journal
 * @returns {Promise<RecoveryReport>}
 */
export async function recoverJournal(client, journal) {
  const entries = Array.isArray(journal?.entries) ? journal.entries : [];
  const out = [];
  for (const entry of entries) {
    const previous = entry?.status ?? 'pending';
    const base = {
      index: Number.isInteger(entry?.index) ? entry.index : out.length,
      op: entry?.op ?? null,
      kind: entry?.kind ?? null,
      session: entry?.session ?? null,
      routineId: entry?.routineId ?? (typeof entry?.newId === 'string' ? entry.newId : null),
      previous,
    };
    if (FINAL_STATUSES.includes(previous)) {
      out.push({ ...base, status: previous, id: entry.newId ?? entry.routineId ?? null, fields: entry.fields ?? [], readBack: entry.readBack ?? null });
      continue;
    }
    const found = await classifyEntry(client, entry, journal);
    out.push({ ...base, routineId: base.routineId ?? (typeof found.id === 'string' ? found.id : null), ...found });
  }
  const counts = {};
  for (const e of out) counts[e.status] = (counts[e.status] ?? 0) + 1;
  const allWritten = out.every((e) => WRITTEN_STATUSES.includes(e.status));
  return {
    runId: journal?.runId ?? null,
    fromVersion: journal?.fromVersion ?? null,
    toVersion: journal?.toVersion ?? null,
    entries: out,
    counts,
    allWritten,
    question: allWritten ? null : 'pending',
  };
}

/**
 * The phase-0 outcome of one entry (see `recoverJournal`); reads only. With `lookupFrom` (a resume, review CSR-01), a
 * folder or routine POST is looked up whatever its record says of `sentAt`, among the objects created from that
 * instant on rather than from `sentAt`, so a journal that records less than happened cannot hide a POST Hevy holds;
 * a single hit is `written`, its content compared at the read-back. A routine POST recorded as unsent whose folder no
 * entry or plan names could not have been sent, and is `not-written` unread. `known` leaves out the objects Hevy held
 * before the run, which no POST of it made.
 * @param {import('../hevy/client.mjs').HevyClient} client
 * @param {JournalEntry} entry
 * @param {Journal} journal
 * @param {{lookupFrom?: number, known?: Lookup['known']}} [opts] `lookupFrom`: epoch ms, the preview's `createdAt` less
 *   the skew (not a finite number: the lookup is made with no creation-time bound)
 * @returns {Promise<{status: 'written' | 'not-written' | 'unknown' | 'deleted', id: string | number | null,
 *   fields: string[], readBack: object | null}>}
 */
export async function classifyEntry(client, entry, journal, opts = {}) {
  const none = { id: null, fields: [], readBack: null };
  const from = isObject(opts) && Object.hasOwn(opts, 'lookupFrom') ? Number(opts.lookupFrom) : null;
  const lookup = { from: from ?? undefined, known: opts?.known };
  if (entry.kind === 'folder') return classifyFolder(client, entry, none, lookup);
  if (entry.kind === 'template') return classifyTemplate(client, entry, none);
  const routineId = typeof entry.routineId === 'string' ? entry.routineId : typeof entry.newId === 'string' ? entry.newId : null;
  let raw = null;
  if (routineId !== null) {
    const read = await client.getRoutine(routineId);
    if (read?.status === 'deleted') return { ...none, id: routineId, status: 'deleted' };
    raw = read?.routine ?? null;
  } else {
    if (neverSent(entry) && (from === null || postFolderOf(entry, journal) === undefined)) return { ...none, status: 'not-written' };
    const hits = await findRoutines(client, entry, journal, lookup);
    if (hits === null || hits.length !== 1) return missed(entry, hits, none);
    raw = hits[0];
  }
  if (!isObject(raw)) return { ...none, id: routineId, status: entry.status === 'written' ? 'written' : 'unknown' };
  const X = canonRoutine(raw, { trackKeys: Array.isArray(entry.trackKeys) ? entry.trackKeys : [] });
  const id = routineId ?? idText(raw.id);
  const desired = isObject(entry.desired) ? entry.desired : isObject(entry.body) ? canonRoutine(entry.body) : null;
  const diffs = desired === null ? [{ path: 'desired' }] : writeDiffs(desired, X, null);
  const moved = !isPut(entry) || later(X.updatedAt, entry.preUpdatedAt);
  const fields = diffs.map((d) => d.path);
  if (!moved) fields.push('updated_at');
  if (entry.status === 'written' || entry.answered === true || (from !== null && routineId === null)) return { id, fields, readBack: X, status: 'written' };
  if (isPut(entry) && preState(entry, X)) return { id, fields: [], readBack: X, status: 'not-written' };
  if (fields.length === 0) return { id, fields: [], readBack: X, status: 'written' };
  return { id, fields, readBack: X, status: 'unknown' };
}

/**
 * Whether a canonical routine is exactly the pre-write state a PUT entry pinned.
 * @param {JournalEntry} entry
 * @param {object} X canonical routine
 * @returns {boolean}
 */
export function preState(entry, X) {
  if (typeof entry.preHash !== 'string' || typeof entry.preUpdatedAt !== 'string') return false;
  return sameInstant(X.updatedAt, entry.preUpdatedAt) && routineHash(X) === entry.preHash;
}

/**
 * @typedef {object} Lookup how a POST lookup searches
 * @property {number} [from] epoch ms: the earliest creation time to accept, in place of `sentAt` less the skew (not a
 *   finite number: any)
 * @property {{folders?: Set<string>, routines?: Set<string>}} [known] the ids of folders and routines Hevy held before
 *   the run, which are never a hit
 */

/**
 * The routines a POST entry's request may have created: exact title, the folder the request was sent with, and a
 * `created_at` no earlier than `sentAt` less the timestamp skew margin, or than `lookup.from` when given. Null when the
 * list could not be read whole.
 * @param {import('../hevy/client.mjs').HevyClient} client
 * @param {JournalEntry} entry
 * @param {Journal} [journal]
 * @param {Lookup} [lookup]
 * @returns {Promise<object[] | null>}
 */
export async function findRoutines(client, entry, journal, lookup = {}) {
  const listed = await client.listAll('routines');
  if (!isObject(listed) || listed.complete !== true || !Array.isArray(listed.items)) return null;
  const want = canonRoutine(entry.body ?? {});
  const folderId = sentFolderOf(entry, want, journal);
  const since = lookup.from !== undefined ? lookup.from : parseInstant(entry.sentAt) - SKEW_MS;
  const known = lookup.known?.routines;
  return listed.items.filter((r) => {
    if (!isObject(r) || known?.has(String(r.id))) return false;
    const c = canonRoutine(r);
    const created = parseInstant(r.created_at);
    return c.title === want.title && (folderId === undefined || c.folderId === folderId) && (!Number.isFinite(since) || !Number.isFinite(created) || created >= since);
  });
}

// The folder a routine POST was sent with: its body's `folder_id`, since `apply` writes a folder fill into the body
// before it records `sentAt`, and null there is Hevy's default folder, My Routines (H-RT-1; a recreation answered "Use My
// Routines", DESIGN.md 7.4). Only a body whose folder fill is still to be made, which was never sent, takes the plan's
// folder from the journal; undefined (no folder known) matches every folder.
function sentFolderOf(entry, want, journal) {
  const routine = isObject(entry.body?.routine) ? entry.body.routine : null;
  const unfilled = entry.fill?.folder === true && want.folderId === null;
  if (routine !== null && Object.hasOwn(routine, 'folder_id') && !unfilled) return want.folderId;
  return folderOfJournal(journal) ?? undefined;
}

function postFolderOf(entry, journal) {
  return sentFolderOf(entry, canonRoutine(entry.body ?? {}), journal);
}

async function classifyFolder(client, entry, none, lookup) {
  if (entry.newId !== null && entry.newId !== undefined) return { ...none, id: entry.newId, status: 'written' };
  if (neverSent(entry) && lookup.from === undefined) return { ...none, status: 'not-written' };
  const hits = await findFolders(client, entry, lookup);
  if (hits === null || hits.length !== 1) return missed(entry, hits, none);
  return { ...none, id: hits[0].id, status: 'written' };
}

// A POST that was never sent, and Hevy never answered, wrote nothing.
function neverSent(entry) {
  return entry.answered !== true && (entry.sentAt === null || entry.sentAt === undefined);
}

// The outcome of a POST lookup without exactly one hit: no hit means nothing was written, unless Hevy answered the
// POST with a 2xx (`answered`), whose object exists although the lookup missed it, so the entry stays `unknown` with
// its id missing and is never sent again (DESIGN.md 7.5 step 5).
function missed(entry, hits, none) {
  if (hits === null) return { ...none, status: 'unknown', fields: ['lookup'] };
  if (hits.length > 1) return { ...none, status: 'unknown', fields: ['ambiguous'] };
  return entry.answered === true ? { ...none, status: 'unknown', fields: ['id'] } : { ...none, status: 'not-written' };
}

/**
 * The folders a folder POST may have created: exact title and a `created_at` no earlier than `sentAt` less the skew,
 * or than `lookup.from` when given.
 * @param {import('../hevy/client.mjs').HevyClient} client
 * @param {JournalEntry} entry
 * @param {Lookup} [lookup]
 * @returns {Promise<object[] | null>} null when the list could not be read whole
 */
export async function findFolders(client, entry, lookup = {}) {
  const listed = await client.listAll('routine_folders');
  if (!isObject(listed) || listed.complete !== true || !Array.isArray(listed.items)) return null;
  const title = titleOf(entry.body?.routine_folder?.title ?? entry.title);
  const since = lookup.from !== undefined ? lookup.from : parseInstant(entry.sentAt) - SKEW_MS;
  const known = lookup.known?.folders;
  return listed.items.filter((f) => {
    if (!isObject(f) || titleOf(f.title) !== title || known?.has(String(f.id))) return false;
    const created = parseInstant(f.created_at);
    return !Number.isFinite(since) || !Number.isFinite(created) || created >= since;
  });
}

async function classifyTemplate(client, entry, none) {
  if (entry.newId !== null && entry.newId !== undefined) return { ...none, id: entry.newId, status: 'written' };
  if (neverSent(entry)) return { ...none, status: 'not-written' };
  const hits = await findCustomTemplates(client, entry);
  if (hits === null || hits.length !== 1) return missed(entry, hits, none);
  return { ...none, id: hits[0].id, status: 'written' };
}

/**
 * The custom templates with a template POST entry's exact title (H-EX-6: the create response's id is not trusted),
 * leaving out the ids the entry recorded as existing before it was sent.
 * @param {import('../hevy/client.mjs').HevyClient} client
 * @param {JournalEntry} entry
 * @returns {Promise<object[] | null>} null when the list could not be read whole
 */
export async function findCustomTemplates(client, entry) {
  const listed = await client.listAll('exercise_templates');
  if (!isObject(listed) || listed.complete !== true || !Array.isArray(listed.items)) return null;
  const title = titleOf(entry.body?.exercise?.title ?? entry.title);
  const before = new Set(Array.isArray(entry.existingIds) ? entry.existingIds : []);
  return listed.items.filter((t) => isObject(t) && t.is_custom === true && titleOf(t.title) === title && !before.has(t.id));
}

function folderOfJournal(journal) {
  const folder = (Array.isArray(journal?.entries) ? journal.entries : []).find((e) => e?.kind === 'folder' && e.newId !== null && e.newId !== undefined);
  if (folder) return Number(folder.newId);
  const id = journal?.staged?.hevy?.folderId;
  return Number.isFinite(id) ? id : null;
}

function isPut(entry) {
  return entry.method === 'PUT' || entry.op === 'PUT';
}

function later(a, b) {
  if (typeof b !== 'string') return true;
  const x = parseInstant(a);
  const y = parseInstant(b);
  return Number.isFinite(x) && Number.isFinite(y) && x > y;
}

function sameInstant(a, b) {
  const x = parseInstant(a);
  const y = parseInstant(b);
  return Number.isFinite(x) && Number.isFinite(y) && x === y;
}

function titleOf(value) {
  return typeof value === 'string' ? value.normalize('NFC').trim() : null;
}

function idText(value) {
  if (typeof value === 'string' && value !== '') return value;
  return Number.isSafeInteger(value) ? String(value) : null;
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/**
 * Refuses to start or resume when a journal exists for another run (DESIGN.md 4.14 `JOURNAL_OPEN`).
 * @param {string} planId
 * @param {object} journal
 * @param {string} [runId] the run asking
 * @returns {never}
 */
export function journalOpen(planId, journal, runId) {
  const summary = journalSummary(planId, journal);
  const which = summary.runId === null ? 'an earlier apply' : `the apply of ${summary.runId}`;
  return fail(
    'JOURNAL_OPEN',
    `${which[0].toUpperCase()}${which.slice(1)} is still open (${summary.written} written, ${summary.remaining} remaining), ` +
      `so nothing new was started${runId ? ` for ${runId}` : ''}. Finish it first${summary.command ? ` with: ${summary.command}` : ''}, ` +
      'or discard it when nothing was written yet.',
    { planId, ...summary },
  );
}
