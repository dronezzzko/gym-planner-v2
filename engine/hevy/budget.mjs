import fs from 'node:fs';
import path from 'node:path';
import { writeJsonAtomic } from '../util/fsx.mjs';
import {
  BUDGET_WINDOW_MS,
  MIN_GAP_MS,
  RATE_LIMIT_WAIT_MS,
  REQUEST_BUDGET,
  REQUEST_KINDS,
  WRITE_LIMITS,
} from './config.mjs';

/**
 * @typedef {'get' | 'put_routine' | 'post_routine' | 'post_folder' | 'post_template'} RequestKind
 * @typedef {'rate-limited' | 'window' | 'kind' | 'gap'} WaitReason `window`: the 600 requests of every kind;
 *   `kind`: the write kind's own limit; `gap`: MIN_GAP_MS after the last request
 * @typedef {{ok: true, at: number} | {ok: false, waitMs: number, reason: WaitReason}} Admission
 */

/**
 * The request budget of DESIGN.md 7.3: sliding 5-minute windows over every request (600) and per write kind
 * (20 routine PUTs, 40 routine POSTs, 20 folder POSTs, 20 template POSTs), MIN_GAP_MS between requests, and the wait
 * after a 429. A budget opened on the state folders keeps its state in `request-budget.json` and re-reads it on every
 * call, so every process and every budget open on the same folder counts the same requests.
 * @typedef {object} RequestBudget
 * @property {(kind: RequestKind) => Admission} admit records a request of `kind` at the budget's current time when
 *   it may be sent now; otherwise says how long to wait and why, and records nothing
 * @property {() => {repeat: boolean, until: number}} noteRateLimited records a 429: the first one sets
 *   `rateLimitedUntil` to now plus 5 minutes (a wait already running is kept, never restarted); `repeat` is true when
 *   the 429 answers the one more try after such a wait, which then starts a new wait for later runs
 * @property {() => void} noteAnswered records an answer other than a 429: a wait that has passed is cleared
 */

const SCHEMA = 'request-budget/1';
const BUDGET_FILE = ['hevy', 'request-budget.json'];
const ABSENT_CODES = new Set(['ENOENT', 'ENOTDIR']);
const BYTE_ORDER_MARK = 0xfeff;

/**
 * The request budget persisted in `<paths.cache>/hevy/request-budget.json` (DESIGN.md 6d): `{schema:
 * "request-budget/1", requests: [{kind, at}], rateLimitedUntil}`, pruned to the last 5 minutes on every write. A
 * missing file is an empty budget; an unreadable or malformed one is treated as empty and replaced at the next write,
 * since it only ever holds the last 5 minutes.
 * @param {{cache: string}} paths the state folders (`statePaths`)
 * @param {() => number} now epoch milliseconds; the client's clock
 * @returns {RequestBudget}
 */
export function openRequestBudget(paths, now) {
  if (typeof paths?.cache !== 'string' || paths.cache === '') throw new TypeError('openRequestBudget needs the state paths');
  const file = path.join(paths.cache, ...BUDGET_FILE);
  return createBudget({ load: () => readBudgetFile(file), save: (state) => writeJsonAtomic(file, state) }, now);
}

/**
 * The same budget kept in memory, for a client created without one: it paces and counts that client's requests only.
 * @param {() => number} now
 * @returns {RequestBudget}
 */
export function memoryRequestBudget(now) {
  let stored = emptyState();
  return createBudget(
    {
      load: () => structuredClone(stored),
      save: (state) => {
        stored = structuredClone(state);
      },
    },
    now,
  );
}

function createBudget(store, now) {
  if (typeof now !== 'function') throw new TypeError('a request budget needs a clock function');
  const current = (t) => normalized(store.load(), t);

  return Object.freeze({
    admit(kind) {
      if (!REQUEST_KINDS.includes(kind)) throw new TypeError(`request budget: unknown request kind ${String(kind)}`);
      const t = now();
      const state = current(t);
      const due = dueTime(state, kind, t);
      if (due.at > t) return { ok: false, waitMs: due.at - t, reason: due.reason };
      state.requests.push({ kind, at: t });
      store.save(state);
      return { ok: true, at: t };
    },
    noteRateLimited() {
      const t = now();
      const state = current(t);
      const prior = state.rateLimitedUntil;
      if (prior !== null && prior > t) return { repeat: false, until: prior };
      state.rateLimitedUntil = t + RATE_LIMIT_WAIT_MS;
      store.save(state);
      return { repeat: prior !== null, until: state.rateLimitedUntil };
    },
    noteAnswered() {
      const t = now();
      const state = current(t);
      if (state.rateLimitedUntil === null || state.rateLimitedUntil > t) return;
      state.rateLimitedUntil = null;
      store.save(state);
    },
  });
}

function dueTime(state, kind, t) {
  const candidates = [];
  if (state.rateLimitedUntil !== null) candidates.push({ at: state.rateLimitedUntil, reason: 'rate-limited' });
  candidates.push({ at: windowDue(state.requests, REQUEST_BUDGET), reason: 'window' });
  if (kind !== 'get') {
    candidates.push({ at: windowDue(state.requests.filter((r) => r.kind === kind), WRITE_LIMITS[kind]), reason: 'kind' });
  }
  if (state.requests.length > 0) {
    const last = Math.max(...state.requests.map((r) => r.at));
    candidates.push({ at: Math.min(last, t) + MIN_GAP_MS, reason: 'gap' });
  }
  let due = { at: t, reason: 'gap' };
  for (const candidate of candidates) if (candidate.at > due.at) due = candidate;
  return due;
}

function windowDue(records, limit) {
  if (records.length < limit) return Number.NEGATIVE_INFINITY;
  const times = records.map((r) => r.at).sort((a, b) => a - b);
  return times[records.length - limit] + BUDGET_WINDOW_MS;
}

function normalized(raw, t) {
  const requests = Array.isArray(raw?.requests)
    ? raw.requests
        .filter((r) => REQUEST_KINDS.includes(r?.kind) && Number.isFinite(r?.at))
        .filter((r) => r.at > t - BUDGET_WINDOW_MS && r.at <= t + BUDGET_WINDOW_MS)
        .map((r) => ({ kind: r.kind, at: r.at }))
        .sort((a, b) => a.at - b.at)
    : [];
  const until = Number.isFinite(raw?.rateLimitedUntil) ? raw.rateLimitedUntil : null;
  const live = until !== null && until > t - BUDGET_WINDOW_MS && until <= t + RATE_LIMIT_WAIT_MS ? until : null;
  return { schema: SCHEMA, requests, rateLimitedUntil: live };
}

function emptyState() {
  return { schema: SCHEMA, requests: [], rateLimitedUntil: null };
}

function readBudgetFile(file) {
  let text;
  try {
    text = fs.readFileSync(file, 'utf8');
  } catch (error) {
    if (ABSENT_CODES.has(error?.code)) return emptyState();
    throw error;
  }
  try {
    const value = JSON.parse(text.charCodeAt(0) === BYTE_ORDER_MARK ? text.slice(1) : text);
    return value?.schema === SCHEMA ? value : emptyState();
  } catch {
    return emptyState();
  }
}
