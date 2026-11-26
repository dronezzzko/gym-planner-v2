import { timingSafeEqual } from 'node:crypto';
import { canonicalJson, contentHash, sha256Hex } from '../util/canonical.mjs';
import { fail } from '../util/errors.mjs';
import { parseInstant } from '../util/time.mjs';

/**
 * The preview token (DESIGN.md 4.17): it ties a confirmed apply to the exact previewed change. A preview writes its
 * run folder (`plans/<plan-id>/runs/<run-id>/preview.json`) and prints the token of that content; `apply --confirm`
 * recomputes the token from the run folder as it reads it and refuses a mismatch, a head that moved and a run older
 * than 24 hours, except that a run whose journal is open may always be resumed.
 *
 * @typedef {{op: 'POST' | 'PUT', kind: string, session?: string, routineId?: string, title?: string,
 *   consent?: boolean, entryId?: string}} WritePlanEntry
 * @typedef {{planId: string, runId: string, fromVersion: number | null, headHash: string | null,
 *   entries: WritePlanEntry[], payloadHashes: string[], localCommitHash: string}} TokenInput
 * @typedef {object} RunFolder the run folder as `loadRun` (engine/store/apply.mjs) reads it: the seven token inputs at
 *   the top level, recomputed from the stored content (`tokenInputOf`) and repeated as `tokenInput`; the preview time
 *   as `createdAt` (ISO) and `createdAtMs`; `journalOpen` when `journal.json` belongs to this run, with that journal
 *   as `journal` (else null)
 * @property {string} planId
 * @property {string} runId
 * @property {number | null} fromVersion
 * @property {string | null} headHash
 * @property {WritePlanEntry[]} entries
 * @property {string[]} payloadHashes
 * @property {string} localCommitHash
 * @property {TokenInput} [tokenInput]
 * @property {string} createdAt
 * @property {number} [createdAtMs]
 * @property {boolean} journalOpen
 * @property {object | null} [journal]
 */

/** A preview reflects Hevy's state of the day (DESIGN.md 7.3 "run age"); an engineering constant, not a rules key. */
export const RUN_MAX_AGE_HOURS = 24;

const HOUR_MS = 3_600_000;
const TOKEN_DIGITS = 16;
const TOKEN_PATTERN = /^[0-9a-f]{16}$/;
const TOKEN_FIELDS = ['planId', 'runId', 'fromVersion', 'headHash', 'entries', 'payloadHashes', 'localCommitHash'];

/**
 * The first 16 hex digits of `sha256(canonicalJson(x))` over the seven inputs (DESIGN.md 4.17).
 * @param {TokenInput} x
 * @returns {string} 16 lowercase hex digits
 * @throws {import('../util/errors.mjs').EngineError} NON_FINITE_NUMBER for NaN or Infinity anywhere in `x`
 */
export function previewToken(x) {
  const input = {};
  for (const name of TOKEN_FIELDS) input[name] = x?.[name];
  return sha256Hex(canonicalJson(input)).slice(0, TOKEN_DIGITS);
}

/**
 * The token inputs of a stored preview (the `preview/1` content of a run folder): `payloadHashes` are the content
 * hashes of the request bodies in order, and `localCommitHash` is the content hash of everything else the apply reads
 * from the folder (the staged plan, the note lines it will store, the pre-write states, the user-owned note labels,
 * the account facts and the preview time), so editing any byte of the run folder other than the printed token
 * changes the token.
 * @param {any} preview the parsed `preview.json` (any shape: a damaged file gives a token no preview printed)
 * @returns {TokenInput}
 */
export function tokenInputOf(preview) {
  const p = isObject(preview) ? preview : {};
  const requests = Array.isArray(p.requests) ? p.requests : [];
  const rest = { ...p, token: undefined, entries: undefined };
  if (Array.isArray(p.requests)) rest.requests = p.requests.map((r) => (isObject(r) ? { ...r, body: undefined } : r));
  return {
    planId: p.planId ?? null,
    runId: p.runId ?? null,
    fromVersion: p.fromVersion ?? null,
    headHash: p.headHash ?? null,
    entries: Array.isArray(p.entries) ? p.entries : [],
    payloadHashes: requests.map((r) => contentHash(isObject(r) ? (r.body ?? null) : null)),
    localCommitHash: contentHash(rest),
  };
}

/**
 * Checks a run folder against the token the user gives `apply` (DESIGN.md 4.17, 5.2). The token is recomputed from
 * the run folder's inputs, so an edited folder or a mistyped or foreign token never matches. A run whose journal is
 * open is exempt from the head and age checks: its writes were confirmed when the apply started, the journal pins
 * their payloads, and the resume checks every remaining entry against Hevy before writing (R-07-152). The journal is
 * itself checked against this run's preview before it is used (engine/store/apply.mjs `pinnedJournal`), so the
 * exemption covers only a journal that holds this preview's writes and started within its 24 hours; and `applyRun`
 * calls this check again without the exemption for a journal of which Hevy holds nothing (`asFirstApply`), since
 * such a journal has nothing to finish.
 * @param {RunFolder} run
 * @param {string} token the `--token` flag
 * @param {object | null} head the current head plan, or null before the first version
 * @param {number} nowMs the command's clock (epoch milliseconds)
 * @param {import('../rules/load.mjs').Rules} [_R] the rules (the run age is an engineering constant, not a rules key)
 * @throws {import('../util/errors.mjs').EngineError} TOKEN_MISMATCH (exit 5), RUN_SUPERSEDED (exit 5), RUN_STALE
 *   (exit 5)
 */
export function verifyRun(run, token, head, nowMs, _R) {
  const input = {};
  for (const name of TOKEN_FIELDS) input[name] = run?.[name] ?? (name === 'entries' || name === 'payloadHashes' ? [] : null);
  let expected = null;
  try {
    expected = previewToken(input);
  } catch {
    expected = null;
  }
  if (expected === null || !sameToken(token, expected)) {
    fail(
      'TOKEN_MISMATCH',
      'The token does not match this preview: the run folder changed after the preview, or the token belongs to ' +
        'another preview. Nothing was written; run the preview again and use the token it prints.',
      { runId: typeof run?.runId === 'string' ? run.runId : null },
    );
  }
  if (run.journalOpen === true) return;
  const headVersion = Number.isInteger(head?.header?.version) ? head.header.version : null;
  const headHash = typeof head?.header?.contentHash === 'string' ? head.header.contentHash : null;
  if (headVersion !== (run.fromVersion ?? null) || headHash !== (run.headHash ?? null)) {
    fail(
      'RUN_SUPERSEDED',
      'The plan changed since this preview (a newer version was saved), so the previewed change no longer applies. ' +
        'Nothing was written; run the preview again.',
      { runId: run.runId, previewedVersion: run.fromVersion ?? null, headVersion },
    );
  }
  const createdMs = Number.isFinite(run.createdAtMs) ? run.createdAtMs : parseInstant(run.createdAt);
  if (typeof nowMs !== 'number' || !Number.isFinite(nowMs)) throw new TypeError('verifyRun needs the clock as epoch milliseconds');
  if (!Number.isFinite(createdMs) || nowMs - createdMs > RUN_MAX_AGE_HOURS * HOUR_MS) {
    fail(
      'RUN_STALE',
      `This preview is more than ${RUN_MAX_AGE_HOURS} hours old, so Hevy may have changed since. Nothing was ` +
        'written; run the preview again.',
      { runId: run.runId, createdAt: typeof run.createdAt === 'string' ? run.createdAt : null, maxAgeHours: RUN_MAX_AGE_HOURS },
    );
  }
}

function sameToken(given, expected) {
  if (typeof given !== 'string' || !TOKEN_PATTERN.test(given)) return false;
  return timingSafeEqual(Buffer.from(given, 'utf8'), Buffer.from(expected, 'utf8'));
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
