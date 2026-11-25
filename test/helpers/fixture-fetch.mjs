import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Serves the recorded Hevy exchanges of `test/fixtures/hevy/` to the client tests through an injected `fetchImpl`
 * (docs/DESIGN.md 13.1). A request is matched on method, path and query (README "Format"); date-time query values
 * (`since`, `start_date`, `end_date`) match when they name the same instant. No request ever leaves the process.
 */

export const FIXTURES_DIR = fileURLToPath(new URL('../fixtures/hevy/', import.meta.url));

/** A loopback base URL for test-mode clients; nothing listens there, the injected fetch answers instead. */
export const FIXTURE_BASE_URL = 'http://127.0.0.1:47321';

/** A synthetic key (never a real one). */
export const TEST_KEY = '3f9c2a7e-5b1d-4c8e-9a6f-0e2d4b7c1a95';

export const JSON_TYPE = 'application/json; charset=utf-8';
export const HTML_TYPE = 'text/html; charset=utf-8';

const realFetch = globalThis.fetch;

const LIST_KEYS = Object.freeze({
  '/v1/workouts': 'workouts',
  '/v1/workouts/events': 'events',
  '/v1/routines': 'routines',
  '/v1/routine_folders': 'routine_folders',
  '/v1/exercise_templates': 'exercise_templates',
  '/v1/body_measurements': 'body_measurements',
});
const PAGE_MAX = Object.freeze({
  '/v1/workouts': 10,
  '/v1/workouts/events': 10,
  '/v1/routines': 10,
  '/v1/routine_folders': 10,
  '/v1/exercise_templates': 100,
  '/v1/body_measurements': 10,
});
const PAGING_PARAMS = new Set(['page', 'pageSize']);
const DATE_PARAMS = new Set(['since', 'start_date', 'end_date']);
const NULL_BODY_STATUSES = new Set([101, 103, 204, 205, 304]);
const INVALID_KEY_FIXTURE = 'errors/invalid-api-key.json';
// Far above what any test needs (the budget tests send about 600 requests), so a client stuck in a retry or wait loop
// fails its test at once instead of hanging the run.
const MAX_SLEEPS = 20_000;
const MAX_CALLS = 2_000;

/**
 * @typedef {{status: number, headers?: Record<string, string>, body?: any}} ResponseSpec a recorded response: a string
 *   body is sent verbatim with the given headers; an object or array body is sent as JSON
 * @typedef {{error: 'network' | 'timeout' | 'abort' | Error}} FailureSpec the fetch promise rejects instead
 * @typedef {{never: true}} NeverSpec the server never answers (`NEVER_ANSWERS`)
 * @typedef {{method: string, url: string, origin: string, path: string, query: Record<string, string>,
 *   headers: Record<string, string>, bodyText: string, body: any, redirect: string | undefined,
 *   signal: AbortSignal | null, at?: number}} FetchCall
 * @typedef {{method?: string, path: string | RegExp | ((path: string) => boolean), query?: Record<string, string>,
 *   times?: number, response?: ResponseSpec | FailureSpec | NeverSpec,
 *   respond?: (call: FetchCall) => ResponseSpec | FailureSpec | NeverSpec | Promise<ResponseSpec | FailureSpec | NeverSpec>}} Route
 */

/**
 * A route answer for a server that never answers. As with `fetch`, the request then ends only when its `signal`
 * aborts, and the fetch rejects with `signal.reason`. A request without a signal would wait forever, so it is
 * rejected at once with an error that says so.
 * @type {NeverSpec}
 */
export const NEVER_ANSWERS = Object.freeze({ never: true });

/**
 * One recorded exchange, deep-copied.
 * @param {string} relPath relative to `test/fixtures/hevy/`, for example `errors/routine-not-found.json`
 * @returns {{request: {method: string, path: string, query: Record<string, string>}, response: ResponseSpec}}
 */
export function loadExchange(relPath) {
  return JSON.parse(readFileSync(path.join(FIXTURES_DIR, relPath), 'utf8'));
}

/**
 * The recorded response of one exchange.
 * @param {string} relPath
 * @returns {ResponseSpec}
 */
export function fixtureResponse(relPath) {
  return loadExchange(relPath).response;
}

/**
 * The response body of one exchange.
 * @param {string} relPath
 * @returns {any}
 */
export function fixtureBody(relPath) {
  return loadExchange(relPath).response.body;
}

/**
 * Every exchange of one scenario folder (not recursive), in file-name order.
 * @param {string} name for example `user-kg` or `routine-states/a-planner-written`
 */
export function loadScenario(name) {
  const dir = path.join(FIXTURES_DIR, name);
  return readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
    .map((entry) => entry.name)
    .sort()
    .map((file) => ({ file: `${name}/${file}`, ...loadExchange(`${name}/${file}`) }));
}

/** @param {number} status @param {any} body @returns {ResponseSpec} */
export function jsonResponse(status, body) {
  return { status, headers: { 'content-type': JSON_TYPE }, body };
}

/** @param {number} status @param {string} text @param {string | null} [contentType] @returns {ResponseSpec} */
export function textResponse(status, text, contentType = HTML_TYPE) {
  return contentType === null ? { status, headers: {}, body: text } : { status, headers: { 'content-type': contentType }, body: text };
}

/**
 * Express's default error page, as Hevy answers an unknown route (`errors/unknown-route.json`).
 * @param {string} message for example `Cannot GET /v1/pinned_notes`
 */
export function expressPage(message) {
  return `<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<title>Error</title>\n</head>\n<body>\n<pre>${message}</pre>\n</body>\n</html>\n`;
}

/**
 * A test clock: `sleep` records each wait and moves the clock forward by it, so retries and waits cost no real time.
 * More than `MAX_SLEEPS` (20,000) sleeps means the client under test is looping: `sleep` then throws.
 * @param {number} startMs epoch milliseconds
 */
export function createTestClock(startMs) {
  let t = startMs;
  const sleeps = [];
  return {
    now: () => t,
    sleep: async (ms) => {
      if (sleeps.length >= MAX_SLEEPS) throw new Error(`test clock: more than ${MAX_SLEEPS} sleeps, the client under test is looping`);
      sleeps.push(ms);
      if (typeof ms === 'number' && Number.isFinite(ms) && ms > 0) t += ms;
    },
    advance(ms) {
      t += ms;
    },
    set(ms) {
      if (ms < t) throw new RangeError('the test clock never moves backwards');
      t = ms;
    },
    sleeps,
  };
}

function headerObject(headers) {
  const out = {};
  for (const [name, value] of new Headers(headers ?? {}).entries()) out[name.toLowerCase()] = value;
  return out;
}

/**
 * The request's headers as `fetch` reads them, names in lower case. Headers `fetch` refuses (a value holding a NUL, CR
 * or LF, or an invalid name) are kept as given, and `refused` is the TypeError `fetch` rejects such a request with, so
 * the attempt is recorded although nothing would leave the process.
 */
function readHeaders(headers) {
  try {
    return { headers: headerObject(headers), refused: null };
  } catch (error) {
    const entries = Array.isArray(headers) ? headers : Object.entries(headers ?? {});
    return { headers: Object.fromEntries(entries.map(([name, value]) => [String(name).toLowerCase(), String(value)])), refused: error };
  }
}

function bodyTextOf(body) {
  if (body === undefined || body === null) return '';
  if (typeof body === 'string') return body;
  if (body instanceof URLSearchParams) return body.toString();
  if (body instanceof ArrayBuffer) return Buffer.from(body).toString('utf8');
  if (ArrayBuffer.isView(body)) return Buffer.from(body.buffer, body.byteOffset, body.byteLength).toString('utf8');
  return String(body);
}

function parsedBody(text) {
  if (text === '') return null;
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

function sameInstant(a, b) {
  const x = Date.parse(a);
  const y = Date.parse(b);
  return Number.isFinite(x) && Number.isFinite(y) && x === y;
}

function queryValueMatches(name, expected, actual) {
  if (expected === actual) return true;
  return DATE_PARAMS.has(name) && typeof actual === 'string' && sameInstant(expected, actual);
}

/**
 * True when the request's query holds exactly the expected parameters.
 * @param {Record<string, string>} expected
 * @param {Record<string, string>} actual
 * @param {Set<string>} [ignore] parameter names left out of the comparison
 */
export function queryMatches(expected, actual, ignore = new Set()) {
  const want = Object.keys(expected).filter((name) => !ignore.has(name));
  const have = Object.keys(actual).filter((name) => !ignore.has(name));
  if (want.length !== have.length) return false;
  return want.every((name) => Object.hasOwn(actual, name) && queryValueMatches(name, expected[name], actual[name]));
}

function pathMatches(pattern, value) {
  if (typeof pattern === 'string') return pattern === value;
  if (pattern instanceof RegExp) return pattern.test(value);
  if (typeof pattern === 'function') return pattern(value) === true;
  return false;
}

function abortable(promise, signal) {
  if (!signal) return promise;
  if (signal.aborted) return Promise.reject(signal.reason);
  return new Promise((resolve, reject) => {
    const onAbort = () => reject(signal.reason);
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        resolve(value);
      },
      (error) => {
        signal.removeEventListener('abort', onAbort);
        reject(error);
      },
    );
  });
}

function failure(spec) {
  if (spec.error instanceof Error) return spec.error;
  if (spec.error === 'timeout') return new DOMException('The operation was aborted due to timeout', 'TimeoutError');
  if (spec.error === 'abort') return new DOMException('This operation was aborted', 'AbortError');
  const cause = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:47321'), { code: 'ECONNREFUSED' });
  return new TypeError('fetch failed', { cause });
}

/**
 * Builds a WHATWG Response from a recorded response.
 * @param {ResponseSpec} spec
 * @returns {Response}
 */
export function toResponse(spec) {
  const headers = { ...(spec.headers ?? {}) };
  let text;
  if (spec.body === undefined || spec.body === null) text = '';
  else if (typeof spec.body === 'string') text = spec.body;
  else {
    text = JSON.stringify(spec.body);
    if (!Object.keys(headers).some((name) => name.toLowerCase() === 'content-type')) headers['content-type'] = JSON_TYPE;
  }
  const body = text === '' || NULL_BODY_STATUSES.has(spec.status) ? null : text;
  return new Response(body, { status: spec.status, headers });
}

function pagingParam(value, fallback) {
  if (value === undefined) return fallback;
  return /^[0-9]+$/.test(value) ? Number(value) : NaN;
}

/**
 * Re-pages a list recorded at another page size: the recorded pages 1 to page_count are joined in page order and
 * served at the requested size, with the live page-size maxima (H-RD-2, H-RD-6, H-RD-7, H-RD-8).
 */
function repaged(exchanges, call) {
  const listKey = LIST_KEYS[call.path];
  if (call.method !== 'GET' || listKey === undefined) return null;
  const pages = exchanges.filter(
    (x) => x.request.method === 'GET' && x.request.path === call.path && x.response.status === 200
      && queryMatches(x.request.query, call.query, PAGING_PARAMS),
  );
  if (pages.length === 0) return null;
  const byPage = new Map(pages.map((x) => [Number(x.request.query.page ?? 1), x.response.body]));
  const pageCount = byPage.get(1)?.page_count;
  if (!Number.isInteger(pageCount)) return null;
  const items = [];
  for (let p = 1; p <= pageCount; p += 1) {
    if (!byPage.has(p)) return null;
    items.push(...byPage.get(p)[listKey]);
  }
  const max = PAGE_MAX[call.path];
  const page = pagingParam(call.query.page, 1);
  const pageSize = pagingParam(call.query.pageSize, max);
  if (!Number.isInteger(pageSize) || pageSize < 1) return jsonResponse(400, { error: 'pageSize must be an integer greater than or equal to 1' });
  if (pageSize > max) return jsonResponse(400, { error: `pageSize must be less than or equal to ${max}` });
  if (!Number.isInteger(page) || page < 1) return jsonResponse(400, { error: 'page must be an integer greater than or equal to 1' });
  return jsonResponse(200, {
    page,
    page_count: Math.ceil(items.length / pageSize),
    [listKey]: items.slice((page - 1) * pageSize, page * pageSize),
  });
}

/**
 * A `fetch` replacement that answers from the recorded exchanges.
 *
 * Order: `routes` (explicit test answers, first match, each used `times` times), then the key check (a request whose
 * `api-key` header is not `key` gets the recorded 401 `InvalidApiKey`), then the exchanges of `scenarios` (first
 * scenario first), then, for list endpoints, a re-paged answer. Anything else is a miss: it is recorded in `misses`
 * and answered with Express's HTML 404, so a test can assert that every request was one it expected. A list request
 * without `page` matches as page 1, the API's default (H-RD-2); `calls` keep the query exactly as sent. As with
 * `fetch`, a request whose `signal` aborts before its answer is ready rejects with `signal.reason`, and a request
 * with a header `fetch` refuses (a NUL, CR or LF in a value) rejects with `fetch`'s TypeError unanswered; it is still
 * in `calls`, so `calls` holds every attempt to send.
 *
 * @param {{scenarios?: string[], routes?: Route[], key?: string | null, repage?: boolean, now?: () => number,
 *   onRequest?: (call: FetchCall) => void | Promise<void>}} [opts]
 */
export function createFixtureFetch(opts = {}) {
  const exchanges = (opts.scenarios ?? []).flatMap((name) => loadScenario(name));
  const routes = (opts.routes ?? []).map((route) => ({
    method: (route.method ?? 'GET').toUpperCase(),
    path: route.path,
    query: route.query,
    remaining: route.times ?? Infinity,
    response: route.response,
    respond: route.respond,
  }));
  const key = opts.key === undefined ? TEST_KEY : opts.key;
  const repage = opts.repage ?? true;
  const calls = [];
  const misses = [];

  async function answer(call) {
    const query = LIST_KEYS[call.path] !== undefined && call.query.page === undefined ? { ...call.query, page: '1' } : call.query;
    for (const route of routes) {
      if (route.remaining <= 0) continue;
      if (route.method !== '*' && route.method !== call.method) continue;
      if (!pathMatches(route.path, call.path)) continue;
      if (route.query !== undefined && !queryMatches(route.query, query)) continue;
      route.remaining -= 1;
      return route.respond ? route.respond(call) : route.response;
    }
    if (key !== null && call.headers['api-key'] !== key) return fixtureResponse(INVALID_KEY_FIXTURE);
    const exact = exchanges.find(
      (x) => x.request.method === call.method && x.request.path === call.path && queryMatches(x.request.query, query),
    );
    if (exact) return exact.response;
    const rebuilt = repage ? repaged(exchanges, call) : null;
    if (rebuilt) return rebuilt;
    misses.push(call);
    return textResponse(404, expressPage(`Cannot ${call.method} ${call.path}`));
  }

  async function settle(call) {
    const spec = await answer(call);
    if (spec?.never !== true) return spec;
    if (!call.signal) {
      throw new Error(`fixture-fetch: ${call.method} ${call.path} never answers and the request has no AbortSignal, so it would wait forever`);
    }
    return new Promise(() => {});
  }

  async function fixtureFetch(input, init = {}) {
    const isRequest = typeof Request !== 'undefined' && input instanceof Request;
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const parsed = new URL(url);
    const method = String(init.method ?? (isRequest ? input.method : 'GET')).toUpperCase();
    const bodyText = init.body !== undefined || !isRequest ? bodyTextOf(init.body) : await input.clone().text();
    const sent = readHeaders(init.headers ?? (isRequest ? input.headers : undefined));
    const call = {
      method,
      url: parsed.href,
      origin: parsed.origin,
      path: parsed.pathname,
      query: Object.fromEntries(parsed.searchParams),
      headers: sent.headers,
      bodyText,
      body: parsedBody(bodyText),
      redirect: init.redirect ?? (isRequest ? input.redirect : undefined),
      signal: init.signal ?? (isRequest ? input.signal : null),
    };
    if (opts.now) call.at = opts.now();
    if (calls.length >= MAX_CALLS) throw new Error(`fixture-fetch: more than ${MAX_CALLS} requests, the client under test is looping`);
    calls.push(call);
    if (sent.refused) throw sent.refused;
    if (opts.onRequest) await opts.onRequest(call);
    if (call.signal?.aborted) throw call.signal.reason;
    const spec = await abortable(settle(call), call.signal);
    if (spec && Object.hasOwn(spec, 'error')) throw failure(spec);
    return toResponse(spec);
  }

  return {
    fetch: fixtureFetch,
    calls,
    misses,
    exchanges,
    /** @param {string} method @param {string | RegExp} p */
    callsTo(method, p) {
      return calls.filter((call) => call.method === method.toUpperCase() && pathMatches(p, call.path));
    },
  };
}

/**
 * Replaces the global `fetch` with a stub that refuses every request, so a client that ignored its injected
 * `fetchImpl` could never reach a real host. Returns the refused attempts and a restore function.
 */
export function blockNetwork() {
  const attempts = [];
  const previous = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = String(typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url);
    attempts.push(url);
    throw new TypeError(`network access is blocked in the client tests (${URL.canParse(url) ? new URL(url).origin : 'unparsable URL'})`);
  };
  return {
    attempts,
    restore() {
      globalThis.fetch = previous;
    },
  };
}

/**
 * Removes `HEVY_API_KEY`, `HEVY_BASE_URL` and `GYM_PLANNER_STATE_DIR` from this process's environment, so a value in
 * the developer's shell can never reach the client under test; `restore()` puts them back.
 */
export function scrubHevyEnv() {
  const names = ['HEVY_API_KEY', 'HEVY_BASE_URL', 'GYM_PLANNER_STATE_DIR'];
  const saved = Object.fromEntries(names.map((name) => [name, process.env[name]]));
  for (const name of names) delete process.env[name];
  return {
    restore() {
      for (const name of names) {
        if (saved[name] === undefined) delete process.env[name];
        else process.env[name] = saved[name];
      }
    },
  };
}

/**
 * A `fetch` that reaches only the local fake on 127.0.0.1 or localhost (the real `fetch` captured when this module
 * loaded); any other host throws before a connection is made. `calls` records each request's method, URL, headers,
 * redirect mode and `signal`, including a request the real `fetch` then refuses for a header value it cannot send.
 */
export function loopbackFetch() {
  const calls = [];
  async function fetchLoopback(input, init = {}) {
    const isRequest = typeof Request !== 'undefined' && input instanceof Request;
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url);
    if (calls.length >= MAX_CALLS) throw new Error(`loopbackFetch: more than ${MAX_CALLS} requests, the client under test is looping`);
    calls.push({
      method: String(init.method ?? (isRequest ? input.method : 'GET')).toUpperCase(),
      url: url.href,
      headers: readHeaders(init.headers ?? (isRequest ? input.headers : undefined)).headers,
      redirect: init.redirect ?? (isRequest ? input.redirect : undefined),
      signal: init.signal ?? (isRequest ? input.signal : null),
    });
    if (url.protocol !== 'http:' || (url.hostname !== '127.0.0.1' && url.hostname !== 'localhost')) {
      throw new TypeError(`loopbackFetch refused ${url.origin}: only the local fake may be reached`);
    }
    return realFetch(isRequest ? input : url, init);
  }
  return { fetch: fetchLoopback, calls };
}
