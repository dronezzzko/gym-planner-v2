import path from 'node:path';
import { openRequestBudget } from '../hevy/budget.mjs';
import { createHevyClient } from '../hevy/client.mjs';
import { HEVY_HOSTNAME, LOOPBACK_HOSTNAMES } from '../hevy/config.mjs';
import { hevyError } from '../hevy/errors.mjs';
import { EngineError, fail } from '../util/errors.mjs';
import { readJson, writeJsonAtomic } from '../util/fsx.mjs';
import { parseInstant } from '../util/time.mjs';

/**
 * The command layer's side of the Hevy client (DESIGN.md 4.19 "Base URL and clock", 7.5 step 1): the base-URL rules,
 * which run before the key is read, the one way a command gets a client, and the account cache `user.json` (6d).
 */

export const BASE_URL_VARIABLE = 'HEVY_BASE_URL';

const ACCOUNT_FILE = ['hevy', 'user.json'];
const ACCOUNT_SCHEMA = 'user/1';
const WEIGHT_UNITS = new Set(['kg', 'lbs']);
const REAL_HOST_TEXT = /hevyapp\.com/i;
const WRITE_SUBCOMMAND = 'apply';

/**
 * Outside test mode a set `HEVY_BASE_URL` (any value, a blank one included) is refused before anything runs, so the
 * user's key goes only to api.hevyapp.com and a fake can never receive it or feed ids into the real `plans/` folder
 * (R-10-018). In test mode the variable is read by `testBaseUrl` when a command sends requests.
 * @param {Record<string, string | undefined>} env
 * @param {boolean} testMode `statePaths(env).testMode`
 * @throws {EngineError} BASE_URL_REFUSED (exit 3)
 */
export function refuseBaseUrlOutsideTestMode(env, testMode) {
  if (testMode || env?.[BASE_URL_VARIABLE] === undefined || env?.[BASE_URL_VARIABLE] === null) return;
  fail(
    'BASE_URL_REFUSED',
    'HEVY_BASE_URL is for the test suite only; unset it to use Hevy. Nothing was read or sent.',
    { testMode: false },
  );
}

/**
 * The base URL of a test-mode client, by the client's rule (DESIGN.md 4.3): it must be `http://127.0.0.1:<port>` or
 * `http://localhost:<port>` without credentials, path, query or hash. Checked before the key is read, so no key file is
 * read for a request that could not be sent.
 * @param {Record<string, string | undefined>} env
 * @returns {string} the URL's origin
 * @throws {EngineError} TEST_MODE_REAL_HOST (missing, or the real host in any spelling), BASE_URL_REFUSED (anything
 *   else that is not a bare loopback http URL), both exit 3
 */
export function testBaseUrl(env) {
  const value = env?.[BASE_URL_VARIABLE];
  if (typeof value !== 'string' || value.trim() === '') testModeRealHost();
  let url = null;
  try {
    url = new URL(value.trim());
  } catch {
    url = null;
  }
  if (url === null) {
    if (REAL_HOST_TEXT.test(value)) testModeRealHost();
    loopbackOnly();
  }
  if (url.hostname.replace(/\.$/, '') === HEVY_HOSTNAME) testModeRealHost();
  const bare = url.username === '' && url.password === '' && url.pathname === '/' && url.search === '' && url.hash === '';
  if (!bare || url.protocol !== 'http:' || !LOOPBACK_HOSTNAMES.includes(url.hostname)) loopbackOnly();
  return url.origin;
}

/**
 * The only way a command gets a Hevy client. In this order: the base URL (test mode: `testBaseUrl`; outside it the
 * real API, `HEVY_BASE_URL` having been refused already), then the key through `ctx.loadKey()` (so it is redacted from
 * every output), then the client with the real-time `ctx.clock` (so budget waits, deadlines and retries advance; the
 * command's records read the fixed `ctx.now`) and the shared request budget. The client is read-only
 * unless `allowWrites` is set, which only `apply` may ask for, and only after `verifyRun` accepted its token.
 * @param {import('./_context.mjs').CommandContext} ctx
 * @param {{allowWrites?: boolean, deadlineMs?: number}} [opts] `deadlineMs`: the network phase's length (default the
 *   client's 90 s), counted from this call, so call it when the network phase starts
 * @returns {import('../hevy/client.mjs').HevyClient}
 * @throws {EngineError} TEST_MODE_REAL_HOST, BASE_URL_REFUSED, HEVY_NO_KEY (`details: {localOnlyAvailable: true,
 *   keyProblem}`, `keyProblem` being `loadKey`'s `problem`), HEVY_KEY_INVALID (a key with characters no key has)
 * @throws {TypeError} `allowWrites` asked for by another subcommand than `apply` (a bug)
 */
export function openHevyClient(ctx, opts = {}) {
  const allowWrites = opts?.allowWrites === true;
  if (allowWrites && ctx?.command !== WRITE_SUBCOMMAND) {
    throw new TypeError(`only ${WRITE_SUBCOMMAND} may open a write-enabled Hevy client, not ${String(ctx?.command)}`);
  }
  const baseUrl = ctx.testMode ? testBaseUrl(ctx.env) : undefined;
  const loaded = ctx.loadKey();
  if (loaded.key === null) {
    const error = hevyError('HEVY_NO_KEY');
    throw new EngineError(error.code, error.message, { ...error.details, keyProblem: loaded.problem });
  }
  const options = {
    key: loaded.key,
    testMode: ctx.testMode,
    allowWrites,
    now: ctx.clock,
    budget: openRequestBudget(ctx.paths, ctx.clock),
  };
  if (baseUrl !== undefined) options.baseUrl = baseUrl;
  if (opts?.deadlineMs !== undefined) options.deadlineMs = opts.deadlineMs;
  return createHevyClient(options);
}

/**
 * The account facts `connect` cached in `.cache/hevy/user.json` (DESIGN.md 6d), read without a request.
 * @param {{cache: string}} paths
 * @returns {{fetchedAt: string, weightUnit: 'kg' | 'lbs', distanceUnit: string, isPro: boolean} | null} null when
 *   there is none or it cannot be used
 */
export function readAccount(paths) {
  let stored;
  try {
    stored = readJson(accountFile(paths));
  } catch (error) {
    if (error instanceof EngineError) return null;
    throw error;
  }
  if (stored === null || typeof stored !== 'object' || stored.schema !== ACCOUNT_SCHEMA) return null;
  if (!WEIGHT_UNITS.has(stored.weightUnit) || typeof stored.isPro !== 'boolean') return null;
  if (typeof stored.fetchedAt !== 'string' || !Number.isFinite(parseInstant(stored.fetchedAt))) return null;
  return {
    fetchedAt: stored.fetchedAt,
    weightUnit: stored.weightUnit,
    distanceUnit: typeof stored.distanceUnit === 'string' ? stored.distanceUnit : 'kilometers',
    isPro: stored.isPro,
  };
}

/**
 * Caches the account facts of `getUserInfo` (never a user name, name, URL or id).
 * @param {{cache: string}} paths
 * @param {{weightUnit: 'kg' | 'lbs', distanceUnit: string, isPro: boolean}} account
 * @param {number} nowMs the command's clock
 */
export function writeAccount(paths, account, nowMs) {
  writeJsonAtomic(accountFile(paths), {
    schema: ACCOUNT_SCHEMA,
    fetchedAt: new Date(nowMs).toISOString(),
    weightUnit: account.weightUnit,
    distanceUnit: account.distanceUnit,
    isPro: account.isPro === true,
  });
}

function accountFile(paths) {
  if (typeof paths?.cache !== 'string' || paths.cache === '') throw new TypeError('the account cache needs the state paths');
  return path.join(paths.cache, ...ACCOUNT_FILE);
}

function testModeRealHost() {
  fail(
    'TEST_MODE_REAL_HOST',
    'GYM_PLANNER_STATE_DIR is set, so this is a test run, and a test run never contacts api.hevyapp.com: point ' +
      'HEVY_BASE_URL at the local fake instead. Nothing was read or sent.',
  );
}

function loopbackOnly() {
  fail(
    'BASE_URL_REFUSED',
    'In the test suite HEVY_BASE_URL must be a loopback address (http://127.0.0.1:<port> or http://localhost:<port>); ' +
      'nothing was read or sent.',
    { testMode: true },
  );
}
