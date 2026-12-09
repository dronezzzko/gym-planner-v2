import { EngineError, fail } from '../util/errors.mjs';
import { parseInstant } from '../util/time.mjs';
import { memoryRequestBudget } from './budget.mjs';
import {
  COMMAND_DEADLINE_MS,
  ENDPOINTS,
  EVENTS_LIST,
  HEVY_HOSTNAME,
  HEVY_ORIGIN,
  LISTS,
  LOOPBACK_HOSTNAMES,
  READ_RETRY_DELAYS_MS,
  TIMEOUT_MS,
  WRITE_LIMITS,
  WRITE_WAIT_MAX_MS,
} from './config.mjs';
import { hevyError, translateHttpError } from './errors.mjs';
import { redact } from './key.mjs';
import { checkRequestBody } from './payload.mjs';

/**
 * @typedef {import('./budget.mjs').RequestBudget} RequestBudget
 * @typedef {'workouts' | 'routines' | 'routine_folders' | 'exercise_templates' | 'body_measurements'} ListName
 * @typedef {{onPage?: (items: object[], page: number, pageCount: number | null) => void | Promise<void>,
 *   startPage?: number}} PageOptions
 */

/**
 * @typedef {object} HevyClient
 * @property {() => Promise<{weightUnit: 'kg' | 'lbs', distanceUnit: string, isPro: boolean}>} getUserInfo
 * @property {(resource: ListName, opts?: PageOptions) => Promise<{items: object[], complete: boolean,
 *   nextPage: number | null, waitSec?: number}>} listAll
 * @property {() => Promise<number>} getWorkoutCount
 * @property {(since: string | null, opts?: PageOptions) => Promise<{events: object[], pages: number,
 *   complete: boolean, nextPage: number | null, waitSec?: number}>} getWorkoutEvents
 * @property {(id: string) => Promise<object | null>} getWorkout
 * @property {(id: string) => Promise<{status: 'present' | 'deleted', routine: object | null}>} getRoutine
 * @property {(id: number) => Promise<{status: 'present' | 'deleted', folder: object | null}>} getFolder
 * @property {(id: string) => Promise<object | null>} getTemplate
 * @property {(templateId: string, opts?: {startDate?: string, endDate?: string}) => Promise<object[]>}
 *   getExerciseHistory each date is `YYYY-MM-DD` (a UTC day: a start from its first millisecond, an end through its
 *   last) or an ISO 8601 date-time (no offset = UTC); sent as `start_date` and `end_date` in the full UTC form
 *   `YYYY-MM-DDTHH:MM:SS.mmmZ` (H-RD-5), and no date parameter when neither is given; any other value is a
 *   `TypeError` and nothing is sent
 * @property {(body: {routine_folder: {title: string}}) => Promise<{id: number | null, raw: any}>} createFolder
 * @property {(body: {routine: object}) => Promise<{id: string | null, raw: any}>} createRoutine
 * @property {(id: string, body: {routine: object}) => Promise<{routine: object | null, raw: any}>} updateRoutine
 * @property {(body: {exercise: object}) => Promise<{rawId: any, raw: any}>} createCustomTemplate
 */

const ALLOWED_ENDPOINTS = new Set(Object.values(ENDPOINTS));
const VISIBLE_ASCII = /^[\x21-\x7e]+$/;
const KEY_CHARACTER_PROBLEMS = Object.freeze([
  ['line-break', /[\n\r\u0085\p{Zl}\p{Zp}]/u],
  ['space', /[\t\p{Zs}]/u],
  ['invisible', /[\p{Cc}\p{Cf}]/u],
]);
const DIGITS = /^\d+$/;
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const FULL_DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const MS_PER_DAY = 86_400_000;
const MAX_ID_CHARS = 256;
const COPY_DEPTH = 8;
const WITHHELD_ERROR =
  'The Hevy client stopped on an error whose text could not be shown without the API key, so the text was withheld.';
const READ_ATTEMPTS = READ_RETRY_DELAYS_MS.length + 1;
const READ_BACKOFF_TOTAL_MS = READ_RETRY_DELAYS_MS.reduce((sum, ms) => sum + ms, 0);
const BASE_URL_REFUSED_MESSAGE = 'HEVY_BASE_URL is for the test suite only; unset it to use Hevy';
const WRITE_KIND_LABEL = Object.freeze({
  put_routine: 'routine updates',
  post_routine: 'new routines',
  post_folder: 'new folders',
  post_template: 'new custom exercises',
});

/** A request that may not start yet: within the deadline (or, for a write, within 60 s) the wait is not over. */
class WaitNeeded extends Error {
  constructor(waitSec, reason) {
    super(`wait ${waitSec} s (${reason})`);
    this.waitSec = waitSec;
    this.reason = reason;
  }
}

/**
 * The only module that talks to Hevy (DESIGN.md 4.3 and 7). Every request is checked against the method-and-path
 * allow-list (7.1) and the request budget (7.3: MIN_GAP_MS, 600 per 5 minutes, the per-kind write limits, a 429's
 * 5-minute wait), carries a 30-second `AbortSignal.timeout`, never follows a redirect, and sends the key only in the
 * `api-key` header. Reads are retried after a network error, a timeout or a 5xx (1, 2 and 4 s); a 429 on a read waits
 * out its window (inline before the deadline, else `READ_BUDGET_WAIT` for re-runs to carry it) and then tries once
 * more. Writes need `allowWrites`, pass the request-body allow-list, and are sent exactly once: they are never retried
 * (7.5). No request starts at or after the deadline (`deadlineMs` after creation): a paged read then returns
 * `complete: false` with the page to resume from, any other read throws `READ_BUDGET_WAIT` and a write
 * `WRITE_BUDGET_WAIT`. A read retry due at or after the deadline stops the read the same way, so the next run makes
 * it, unless one network phase could not hold all four attempts at the pace of the request's slowest one (a request
 * that keeps timing out): that failure stands, so a Hevy that never answers ends in `HEVY_UNREACHABLE` instead of
 * re-running without end. The client prints nothing.
 *
 * The key is checked before any request, and the headers are built and `fetch` is called inside the client's own
 * error handling: what `fetch` throws is never passed on (its text can quote header values). Every error that leaves
 * the client, at creation or from a method, passes through `redact`: its message, stack, details, cause and its other
 * own properties; an error that cannot be changed in place (a read-only message, a getter, a frozen object) is
 * replaced by a redacted copy.
 *
 * `baseUrl` other than `https://api.hevyapp.com` is honoured only with `testMode` (set exactly when
 * `GYM_PLANNER_STATE_DIR` is, `statePaths(env).testMode`) and only as an `http://127.0.0.1:<port>` or
 * `http://localhost:<port>` URL; test mode refuses the real host altogether.
 *
 * @param {object} opts
 * @param {string | null} opts.key from `loadKey`
 * @param {string} [opts.baseUrl] `HEVY_BASE_URL` when set; defaults to `https://api.hevyapp.com`
 * @param {boolean} opts.testMode
 * @param {boolean} [opts.allowWrites] only `apply --confirm` sets it, after `verifyRun` accepted the token
 * @param {typeof fetch} [opts.fetchImpl] defaults to the global `fetch`
 * @param {(ms: number) => Promise<void>} [opts.sleep] an injected sleep must advance the injected `now` by `ms`
 * @param {() => number} [opts.now] epoch milliseconds; defaults to `Date.now`
 * @param {RequestBudget} [opts.budget] `openRequestBudget(paths, now)`; without it the client keeps an in-memory one
 * @param {number} [opts.deadlineMs] length of the network phase from creation; defaults to 90,000
 * @returns {HevyClient}
 * @throws {EngineError} at creation: BASE_URL_REFUSED, TEST_MODE_REAL_HOST, HEVY_NO_KEY, HEVY_KEY_INVALID (a key
 *   with characters no key has, anything but visible ASCII: the message names them, such as a line break, and never
 *   quotes the key; nothing is sent). From the methods: the `HEVY_*` codes of 7.6, WRITE_GUARD (a write
 *   without `allowWrites`, an id that is not one path segment, or a body outside the allow-list), ENDPOINT_NOT_ALLOWED
 *   (a read outside the allow-list), READ_BUDGET_WAIT (exit 4, `details.waitSec`), WRITE_BUDGET_WAIT (exit 6,
 *   `details.waitSec`), NON_FINITE_NUMBER (a write body)
 */
export function createHevyClient(opts) {
  const options = opts ?? {};
  try {
    return openClient(options);
  } catch (error) {
    throw scrubbed(error, typeof options.key === 'string' ? options.key.trim() : null);
  }
}

function openClient(options) {
  const testMode = options.testMode === true;
  const origin = checkedOrigin(options.baseUrl, testMode);
  const key = checkedKey(options.key);
  const allowWrites = options.allowWrites === true;
  const fetchImpl = functionOption(options.fetchImpl, globalThis.fetch, 'fetchImpl');
  const sleep = functionOption(options.sleep, defaultSleep, 'sleep');
  const now = functionOption(options.now, Date.now, 'now');
  const budget = options.budget ?? memoryRequestBudget(now);
  if (typeof budget?.admit !== 'function') throw new TypeError('createHevyClient: budget must come from openRequestBudget');
  const phaseMs = deadlineLength(options.deadlineMs);
  const deadline = now() + phaseMs;

  async function send(endpoint, { id, query, body } = {}) {
    if (!ALLOWED_ENDPOINTS.has(endpoint)) throw new TypeError('the Hevy client was asked for an endpoint outside its allow-list');
    const write = endpoint.method !== 'GET';
    if (write && !allowWrites) writeGuard(endpoint);
    const url = urlFor(endpoint, id, query);
    let bodyText;
    if (write) {
      checkRequestBody(endpoint.kind, body, { method: endpoint.method, path: endpoint.template });
      bodyText = JSON.stringify(body);
    }
    for (let failures = 0, slowestMs = 0; ; ) {
      await admit(endpoint.kind, write);
      const sentAt = now();
      const answer = await exchange(url, endpoint.method, bodyText);
      slowestMs = Math.max(slowestMs, now() - sentAt);
      if (answer === null) {
        if (!write && (await backOff(failures, slowestMs))) {
          failures += 1;
          continue;
        }
        throw hevyError('HEVY_UNREACHABLE', where(endpoint, null));
      }
      if (answer.status === 429) {
        const { repeat } = budget.noteRateLimited();
        if (write || repeat) throw hevyError('HEVY_RATE_LIMITED', where(endpoint, 429), { still: !write });
        continue;
      }
      budget.noteAnswered();
      if (!write && answer.status >= 500 && answer.status <= 599 && (await backOff(failures, slowestMs))) {
        failures += 1;
        continue;
      }
      return answer;
    }
  }

  async function admit(kind, write) {
    for (;;) {
      const t = now();
      if (t >= deadline) throw new WaitNeeded(0, 'deadline');
      const admission = budget.admit(kind);
      if (admission.ok) return;
      const waitMs = admission.waitMs;
      if ((write && waitMs > WRITE_WAIT_MAX_MS) || t + waitMs >= deadline) {
        if (admission.reason === 'gap') throw new WaitNeeded(0, 'deadline');
        throw new WaitNeeded(Math.ceil(waitMs / 1000), admission.reason);
      }
      await sleep(waitMs);
    }
  }

  async function backOff(failures, slowestMs) {
    if (failures >= READ_RETRY_DELAYS_MS.length) return false;
    const delay = READ_RETRY_DELAYS_MS[failures];
    if (now() + delay >= deadline) {
      // Each run restarts the retries, so attempts too slow for one phase to hold them all would be deferred forever.
      if (READ_ATTEMPTS * slowestMs + READ_BACKOFF_TOTAL_MS <= phaseMs) throw new WaitNeeded(0, 'deadline');
      return false;
    }
    await sleep(delay);
    return true;
  }

  async function exchange(url, method, bodyText) {
    try {
      const headers = { accept: 'application/json', 'api-key': key };
      if (bodyText !== undefined) headers['content-type'] = 'application/json';
      const response = await fetchImpl(url, {
        method,
        headers,
        body: bodyText,
        redirect: 'manual',
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
      const text = await response.text();
      const status = response.type === 'opaqueredirect' ? 0 : response.status;
      return { status, contentType: response.headers?.get?.('content-type') ?? null, text: typeof text === 'string' ? text : '' };
    } catch {
      return null;
    }
  }

  function urlFor(endpoint, id, query) {
    const segment = endpoint.template.includes('{id}') ? idSegment(id, endpoint) : null;
    const pathname = segment === null ? endpoint.template : endpoint.template.replace('{id}', () => segment);
    const params = new URLSearchParams(query ?? {}).toString();
    let url = null;
    try {
      url = new URL(`${origin}${pathname}${params === '' ? '' : `?${params}`}`);
    } catch {
      url = null;
    }
    if (url === null || url.origin !== origin || url.pathname !== pathname || url.hash !== '' || url.username !== '' || url.password !== '') {
      refuseRequest(endpoint, 'it would not name exactly one Hevy endpoint');
    }
    if (testMode && url.hostname === HEVY_HOSTNAME) testModeRealHost();
    return url.href;
  }

  async function call(endpoint, args) {
    try {
      return await send(endpoint, args);
    } catch (error) {
      if (error instanceof WaitNeeded) throw endpoint.method === 'GET' ? readWait(error) : writeWait(error, endpoint);
      throw error;
    }
  }

  async function readPages(list, query, opts) {
    const options = opts ?? {};
    const startPage = options.startPage ?? 1;
    if (!Number.isSafeInteger(startPage) || startPage < 1) throw new TypeError('startPage must be a positive integer');
    if (options.onPage !== undefined && typeof options.onPage !== 'function') throw new TypeError('onPage must be a function');
    const items = [];
    let pageCount = null;
    let pagesRead = 0;
    for (let page = startPage; ; page += 1) {
      let answer;
      try {
        answer = await send(list.endpoint, { query: { ...query, page: String(page), pageSize: String(list.pageSize) } });
      } catch (error) {
        if (error instanceof WaitNeeded) {
          return { items, complete: false, nextPage: page, pageCount, pagesRead, waitSec: error.waitSec };
        }
        throw error;
      }
      if (isNotFound(answer, list.endpoint)) break;
      const body = objectBody(answer, list.endpoint);
      const entries = body[list.key] === null ? [] : body[list.key];
      if (!Array.isArray(entries)) throw changed(list.endpoint, answer.status);
      pagesRead += 1;
      const count = countOf(body.page_count);
      if (count !== null) pageCount = count;
      if (entries.length === 0) break;
      items.push(...entries);
      if (options.onPage !== undefined) await options.onPage(entries, page, count);
      if (count !== null ? page >= count : entries.length < list.pageSize) break;
    }
    return { items, complete: true, nextPage: null, pageCount, pagesRead };
  }

  function failureOf(answer, endpoint) {
    return translateHttpError(
      { status: answer.status, contentType: answer.contentType, bodyText: answer.text },
      { method: endpoint.method, pathTemplate: endpoint.template, key },
    );
  }

  function isNotFound(answer, endpoint) {
    if (answer.status !== 404) return false;
    const code = failureOf(answer, endpoint).code;
    return code === 'HEVY_NOT_FOUND' || code === 'HEVY_ROUTINE_NOT_FOUND';
  }

  function objectBody(answer, endpoint) {
    if (!isSuccess(answer)) throw failureOf(answer, endpoint);
    const parsed = parseJson(answer.text);
    if (!parsed.ok || !isObject(parsed.value)) throw changed(endpoint, answer.status);
    return parsed.value;
  }

  function writeResult(answer, endpoint) {
    if (!isSuccess(answer)) throw failureOf(answer, endpoint);
    const parsed = parseJson(answer.text);
    return parsed.ok ? parsed.value : null;
  }

  async function getUserInfo() {
    const endpoint = ENDPOINTS.userInfo;
    const body = objectBody(await call(endpoint), endpoint);
    const data = isObject(body.data) ? body.data : 'weight_unit' in body || 'is_pro' in body ? body : null;
    if (data === null) throw changed(endpoint, 200);
    return {
      weightUnit: ['lbs', 'lb'].includes(String(data.weight_unit).toLowerCase()) ? 'lbs' : 'kg',
      distanceUnit: typeof data.distance_unit === 'string' && data.distance_unit !== '' ? data.distance_unit : 'kilometers',
      isPro: data.is_pro === true || data.is_pro === 'true',
    };
  }

  async function listAll(resource, opts) {
    if (typeof resource !== 'string' || !Object.hasOwn(LISTS, resource)) {
      fail('ENDPOINT_NOT_ALLOWED', 'The planner may not read that list from Hevy; nothing was sent.', { resource: String(resource) });
    }
    const result = await readPages(LISTS[resource], {}, opts);
    if (result.complete) return { items: result.items, complete: true, nextPage: null };
    return { items: result.items, complete: false, nextPage: result.nextPage, waitSec: result.waitSec };
  }

  async function getWorkoutCount() {
    const endpoint = ENDPOINTS.workoutCount;
    const count = countOf(objectBody(await call(endpoint), endpoint).workout_count);
    if (count === null) throw changed(endpoint, 200);
    return count;
  }

  async function getWorkoutEvents(since, opts) {
    const query = {};
    if (since !== undefined && since !== null) query.since = textParam(since, 'since');
    const result = await readPages(EVENTS_LIST, query, opts);
    const out = { events: result.items, pages: result.pageCount ?? result.pagesRead, complete: result.complete, nextPage: result.nextPage };
    if (!result.complete) out.waitSec = result.waitSec;
    return out;
  }

  async function getWorkout(id) {
    const endpoint = ENDPOINTS.workout;
    const answer = await call(endpoint, { id });
    if (isNotFound(answer, endpoint)) return null;
    return unwrapped(objectBody(answer, endpoint), 'workout');
  }

  async function getRoutine(id) {
    const endpoint = ENDPOINTS.routine;
    const deleted = { status: 'deleted', routine: null };
    const answer = await call(endpoint, { id });
    if (isNotFound(answer, endpoint)) return deleted;
    if (!isSuccess(answer)) throw failureOf(answer, endpoint);
    const parsed = parseJson(answer.text);
    if (!parsed.ok && parsed.empty) return deleted;
    if (!parsed.ok || !isObject(parsed.value)) throw changed(endpoint, answer.status);
    const value = parsed.value.routine;
    if (value === undefined || value === null || (Array.isArray(value) && value.length === 0)) return deleted;
    const routine = Array.isArray(value)
      ? value.length === 1
        ? value[0]
        : value.find((item) => isObject(item) && String(item.id) === String(id))
      : value;
    if (!isObject(routine)) throw changed(endpoint, answer.status);
    return { status: 'present', routine };
  }

  async function getFolder(id) {
    const endpoint = ENDPOINTS.routineFolder;
    const answer = await call(endpoint, { id });
    if (isNotFound(answer, endpoint)) return { status: 'deleted', folder: null };
    return { status: 'present', folder: unwrapped(objectBody(answer, endpoint), 'routine_folder') };
  }

  async function getTemplate(id) {
    const endpoint = ENDPOINTS.exerciseTemplate;
    const answer = await call(endpoint, { id });
    if (isNotFound(answer, endpoint)) return null;
    return unwrapped(objectBody(answer, endpoint), 'exercise_template');
  }

  async function getExerciseHistory(templateId, opts) {
    const endpoint = ENDPOINTS.exerciseHistory;
    const query = {};
    if (opts?.startDate !== undefined && opts?.startDate !== null) query.start_date = dateTimeParam(opts.startDate, 'startDate', false);
    if (opts?.endDate !== undefined && opts?.endDate !== null) query.end_date = dateTimeParam(opts.endDate, 'endDate', true);
    const answer = await call(endpoint, { id: templateId, query });
    if (isNotFound(answer, endpoint)) return [];
    if (!isSuccess(answer)) throw failureOf(answer, endpoint);
    const parsed = parseJson(answer.text);
    if (parsed.ok && Array.isArray(parsed.value)) return parsed.value;
    if (!parsed.ok || !isObject(parsed.value)) throw changed(endpoint, answer.status);
    const history = parsed.value.exercise_history;
    if (history === null) return [];
    if (!Array.isArray(history)) throw changed(endpoint, answer.status);
    return history;
  }

  async function createFolder(body) {
    const endpoint = ENDPOINTS.createRoutineFolder;
    const raw = writeResult(await call(endpoint, { body }), endpoint);
    const folder = isObject(raw?.routine_folder) ? raw.routine_folder : raw;
    return { id: folderIdOf(folder?.id), raw };
  }

  async function createRoutine(body) {
    const endpoint = ENDPOINTS.createRoutine;
    const raw = writeResult(await call(endpoint, { body }), endpoint);
    return { id: routineIdOf(singleRoutine(raw?.routine)?.id), raw };
  }

  async function updateRoutine(id, body) {
    const endpoint = ENDPOINTS.updateRoutine;
    const raw = writeResult(await call(endpoint, { id, body }), endpoint);
    return { routine: singleRoutine(raw?.routine), raw };
  }

  async function createCustomTemplate(body) {
    const endpoint = ENDPOINTS.createExerciseTemplate;
    const raw = writeResult(await call(endpoint, { body }), endpoint);
    const rawId = isObject(raw) ? (raw.id ?? (isObject(raw.exercise_template) ? raw.exercise_template.id : undefined) ?? null) : null;
    return { rawId, raw };
  }

  const guarded = (fn) => async (...args) => {
    try {
      return await fn(...args);
    } catch (error) {
      throw scrubbed(error, key);
    }
  };

  return Object.freeze({
    getUserInfo: guarded(getUserInfo),
    listAll: guarded(listAll),
    getWorkoutCount: guarded(getWorkoutCount),
    getWorkoutEvents: guarded(getWorkoutEvents),
    getWorkout: guarded(getWorkout),
    getRoutine: guarded(getRoutine),
    getFolder: guarded(getFolder),
    getTemplate: guarded(getTemplate),
    getExerciseHistory: guarded(getExerciseHistory),
    createFolder: guarded(createFolder),
    createRoutine: guarded(createRoutine),
    updateRoutine: guarded(updateRoutine),
    createCustomTemplate: guarded(createCustomTemplate),
  });
}

function checkedOrigin(baseUrl, testMode) {
  if (baseUrl === undefined || baseUrl === null) {
    if (testMode) testModeRealHost();
    return HEVY_ORIGIN;
  }
  let url = null;
  try {
    url = new URL(String(baseUrl));
  } catch {
    url = null;
  }
  const bare = url !== null && url.username === '' && url.password === '' && url.pathname === '/' && url.search === '' && url.hash === '';
  if (testMode) {
    if (url !== null && url.hostname === HEVY_HOSTNAME) testModeRealHost();
    if (!bare || url.protocol !== 'http:' || !LOOPBACK_HOSTNAMES.includes(url.hostname)) {
      fail(
        'BASE_URL_REFUSED',
        'In the test suite HEVY_BASE_URL must be a loopback address (http://127.0.0.1:<port> or http://localhost:<port>); nothing was sent.',
        { testMode: true },
      );
    }
    return url.origin;
  }
  if (bare && url.origin === HEVY_ORIGIN) return HEVY_ORIGIN;
  return fail('BASE_URL_REFUSED', BASE_URL_REFUSED_MESSAGE, { testMode: false });
}

function checkedKey(value) {
  const key = typeof value === 'string' ? value.trim() : '';
  if (key === '') throw hevyError('HEVY_NO_KEY');
  if (!VISIBLE_ASCII.test(key)) throw hevyError('HEVY_KEY_INVALID', {}, { malformedKey: keyProblems(key) });
  return key;
}

function keyProblems(key) {
  const found = new Set();
  for (const char of key) {
    if (VISIBLE_ASCII.test(char)) continue;
    const problem = KEY_CHARACTER_PROBLEMS.find(([, pattern]) => pattern.test(char));
    found.add(problem === undefined ? 'special' : problem[0]);
  }
  return [...found];
}

function testModeRealHost() {
  fail(
    'TEST_MODE_REAL_HOST',
    'GYM_PLANNER_STATE_DIR is set, so this is a test run, and a test run never contacts api.hevyapp.com: point ' +
      'HEVY_BASE_URL at the local fake instead. Nothing was sent.',
  );
}

function writeGuard(endpoint) {
  fail(
    'WRITE_GUARD',
    'Writing to Hevy is switched off for this command, so nothing was sent. Only apply with --confirm writes to Hevy.',
    { method: endpoint.method, path: endpoint.template },
  );
}

function refuseRequest(endpoint, why) {
  fail(
    endpoint.method === 'GET' ? 'ENDPOINT_NOT_ALLOWED' : 'WRITE_GUARD',
    `The planner refused to call ${endpoint.method} ${endpoint.template}: ${why}. Nothing was sent.`,
    { method: endpoint.method, path: endpoint.template },
  );
}

function idSegment(id, endpoint) {
  let text = null;
  if (typeof id === 'string') text = id;
  else if (Number.isSafeInteger(id) && id >= 0) text = String(id);
  if (text === null || text === '' || text === '.' || text === '..' || text.length > MAX_ID_CHARS) {
    refuseRequest(endpoint, 'the id is not one path segment');
  }
  try {
    return encodeURIComponent(text);
  } catch {
    return refuseRequest(endpoint, 'the id is not one path segment');
  }
}

function readWait(wait) {
  const message =
    wait.reason === 'deadline'
      ? 'The planner paused before the command ran out of time. Run the same command again to continue.'
      : wait.reason === 'rate-limited'
        ? `Hevy is limiting requests right now, so the planner paused. Run the same command again ${inAbout(wait.waitSec)} to continue.`
        : `The planner paused to stay within Hevy's request limits. Run the same command again ${inAbout(wait.waitSec)} to continue.`;
  return new EngineError('READ_BUDGET_WAIT', message, { waitSec: wait.waitSec, reason: wait.reason });
}

function writeWait(wait, endpoint) {
  const again = `Run the same command again ${inAbout(wait.waitSec)} to continue.`;
  let message;
  if (wait.reason === 'deadline') {
    message = 'The planner paused before the command ran out of time; nothing more was sent to Hevy. Run the same command again to continue.';
  } else if (wait.reason === 'kind') {
    message = `Hevy allows ${WRITE_LIMITS[endpoint.kind]} ${WRITE_KIND_LABEL[endpoint.kind]} per 5 minutes, so the planner paused; nothing more was sent. ${again}`;
  } else if (wait.reason === 'rate-limited') {
    message = `Hevy is limiting requests right now, so nothing more was sent. ${again}`;
  } else {
    message = `The planner paused to stay within Hevy's request limits; nothing more was sent. ${again}`;
  }
  return new EngineError('WRITE_BUDGET_WAIT', message, {
    waitSec: wait.waitSec,
    reason: wait.reason,
    kind: endpoint.kind,
    method: endpoint.method,
    path: endpoint.template,
  });
}

function inAbout(waitSec) {
  if (waitSec <= 0) return 'now';
  if (waitSec === 1) return 'in about 1 second';
  if (waitSec < 120) return `in about ${waitSec} seconds`;
  return `in about ${Math.ceil(waitSec / 60)} minutes`;
}

function where(endpoint, status) {
  return { method: endpoint.method, pathTemplate: endpoint.template, status };
}

function changed(endpoint, status) {
  return hevyError('HEVY_ENDPOINT_CHANGED', where(endpoint, status));
}

function isSuccess(answer) {
  return answer.status >= 200 && answer.status <= 299;
}

function parseJson(text) {
  if (text.trim() === '') return { ok: false, empty: true };
  try {
    return { ok: true, value: JSON.parse(text) };
  } catch {
    return { ok: false, empty: false };
  }
}

function unwrapped(body, wrapper) {
  return body.id === undefined && isObject(body[wrapper]) ? body[wrapper] : body;
}

function singleRoutine(value) {
  if (isObject(value)) return value;
  return Array.isArray(value) && value.length === 1 && isObject(value[0]) ? value[0] : null;
}

function countOf(value) {
  if (typeof value === 'number') return Number.isSafeInteger(value) && value >= 0 ? value : null;
  if (typeof value === 'string' && DIGITS.test(value)) {
    const n = Number(value);
    return Number.isSafeInteger(n) ? n : null;
  }
  return null;
}

function folderIdOf(value) {
  return countOf(value);
}

function routineIdOf(value) {
  if (typeof value === 'string' && value !== '') return value;
  return Number.isSafeInteger(value) ? String(value) : null;
}

function textParam(value, name) {
  if (typeof value !== 'string' || value.trim() === '') throw new TypeError(`${name} must be a non-empty string`);
  return value;
}

// H-RD-5: Hevy takes these as full ISO 8601 date-times, and the form checked live is UTC with milliseconds, so every
// accepted date is sent in exactly that form. A bare calendar day is a UTC day (STR 2.0); as an end it covers the
// whole day, so a range of days includes its last day.
function dateTimeParam(value, name, isEnd) {
  const ms = parseInstant(value);
  const wholeDay = isEnd && typeof value === 'string' && DATE_ONLY.test(value);
  const text = Number.isFinite(ms) ? new Date(wholeDay ? ms + MS_PER_DAY - 1 : ms).toISOString() : '';
  if (!FULL_DATE_TIME.test(text)) {
    throw new TypeError(`${name} must be a date (YYYY-MM-DD) or an ISO 8601 date-time between the years 0000 and 9999`);
  }
  return text;
}

function functionOption(value, fallback, name) {
  if (value === undefined || value === null) {
    if (typeof fallback !== 'function') throw new TypeError(`createHevyClient: no ${name} is available`);
    return fallback;
  }
  if (typeof value !== 'function') throw new TypeError(`createHevyClient: ${name} must be a function`);
  return value;
}

function deadlineLength(value) {
  if (value === undefined || value === null) return COMMAND_DEADLINE_MS;
  if (typeof value !== 'number' || Number.isNaN(value) || value <= 0) throw new TypeError('createHevyClient: deadlineMs must be a positive number');
  return value;
}

function defaultSleep(ms) {
  return new Promise((resolve) => {
    setTimeout(resolve, Math.max(0, ms));
  });
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function scrubbed(error, key) {
  if (typeof key !== 'string' || key === '') return error;
  try {
    const clean = cleaned(error, key, new Map());
    if (!carriesKey(clean, key, new Set())) return clean;
  } catch {
    // Reading or changing the error failed (a getter that throws, a proxy, a frozen object): it is replaced below.
  }
  return replacement(error, key);
}

// Errors are redacted in place, so callers keep the error they threw; other objects are copied when they change.
function cleaned(value, key, seen) {
  if (typeof value === 'string') return redact(value, key);
  if (value === null || typeof value !== 'object') return value;
  if (seen.has(value)) return seen.get(value);
  seen.set(value, value);
  let result = value;
  if (isErrorLike(value)) {
    for (const name of surfaceOf(value)) {
      const before = value[name];
      const after = cleaned(before, key, seen);
      if (after !== before) setProperty(value, name, after);
    }
  } else {
    const pairs = Array.isArray(value) ? [...value.entries()] : Object.entries(value);
    const clean = pairs.map(([name, item]) => [typeof name === 'string' ? redact(name, key) : name, cleaned(item, key, seen)]);
    if (clean.some(([name, item], i) => name !== pairs[i][0] || item !== pairs[i][1])) {
      result = Array.isArray(value) ? clean.map(([, item]) => item) : Object.fromEntries(clean);
    }
  }
  seen.set(value, result);
  return result;
}

function carriesKey(value, key, seen) {
  if (typeof value === 'string') return redact(value, key) !== value;
  if (typeof value === 'symbol') return carriesKey(value.description ?? '', key, seen);
  if (value === null || typeof value !== 'object' || seen.has(value)) return false;
  seen.add(value);
  for (const name of surfaceOf(value)) {
    if (carriesKey(name, key, seen) || carriesKey(value[name], key, seen)) return true;
  }
  return false;
}

function surfaceOf(value) {
  if (!isErrorLike(value)) return Object.keys(value);
  return new Set([...Reflect.ownKeys(value), 'message', 'name', 'stack', 'cause']);
}

function isErrorLike(value) {
  return value instanceof Error || Object.prototype.toString.call(value) === '[object Error]';
}

function setProperty(object, name, value) {
  try {
    object[name] = value;
    return;
  } catch {
    // A read-only or getter-only property is redefined; when that fails too, the error is replaced.
  }
  Object.defineProperty(object, name, { value, writable: true, configurable: true });
}

function replacement(error, key) {
  try {
    const message = redact(textOf(error, 'message'), key);
    if (error instanceof EngineError) {
      return new EngineError(redact(String(error.code), key), message, plainCopy(error.details, key, 0), error.exit);
    }
    const copy = new Error(message === '' ? WITHHELD_ERROR : message);
    const name = redact(textOf(error, 'name'), key);
    if (name !== '') copy.name = name;
    return copy;
  } catch {
    return new Error(WITHHELD_ERROR);
  }
}

function textOf(value, name) {
  const text = value !== null && typeof value === 'object' ? value[name] : undefined;
  return typeof text === 'string' ? text : '';
}

function plainCopy(value, key, depth) {
  if (typeof value === 'string') return redact(value, key);
  if (typeof value === 'symbol' || typeof value === 'function') return null;
  if (value === null || typeof value !== 'object') return value;
  if (depth >= COPY_DEPTH) return null;
  if (Array.isArray(value)) return value.map((item) => plainCopy(item, key, depth + 1));
  return Object.fromEntries(Object.entries(value).map(([name, item]) => [redact(name, key), plainCopy(item, key, depth + 1)]));
}
