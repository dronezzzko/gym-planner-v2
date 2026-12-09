import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { redact } from './hevy/key.mjs';
import { ENGINE_VERSION } from './progress/decide.mjs';
import { PLAN_ID_PATTERN, RUN_ID_PATTERN } from './store/versions.mjs';
import { parseArgs } from './util/args.mjs';
import { asciiJson } from './util/canonical.mjs';
import { EngineError, fail } from './util/errors.mjs';
import { statePaths } from './util/fsx.mjs';
import { parseInstant } from './util/time.mjs';
import { createContext, envKeyTexts } from './commands/_context.mjs';
import { refuseBaseUrlOutsideTestMode, testBaseUrl } from './commands/_hevy.mjs';
import { LIST_CAPS, STDOUT_MAX_BYTES, pausedFromError } from './commands/_output.mjs';

/**
 * The CLI (DESIGN.md 4.19 and section 5): `node engine/cli.mjs <subcommand> [--flag value ...]`. `main` checks the
 * environment, parses the flags of `FLAG_SPEC`, loads `engine/commands/<subcommand>.mjs`, runs it and prints exactly one
 * ASCII JSON document on stdout, redacted, then returns the exit code of section 5.1. It has no top-level side effect:
 * only `cli.mjs` calls `main`.
 *
 * Order of the checks, each before anything later runs: `statePaths(env)` (STATE_DIR_INVALID); in test mode the test
 * clock `GYM_PLANNER_NOW` (TEST_CLOCK_INVALID); outside test mode a set `HEVY_BASE_URL` (BASE_URL_REFUSED); the flags
 * (USAGE); in test mode the base URL of `REQUEST_SUBCOMMANDS` (TEST_MODE_REAL_HOST, BASE_URL_REFUSED); then the command.
 * `ctx.hevy()` checks the base URL again before it reads the key, for every command that opens a client.
 *
 * Output (5.1): `{ok: true, command, engine, data, warnings, truncated}`, exit 0; or `{ok: false, command, engine,
 * error: {code, message, details?}}` with the error's exit code; or, for a result that reports a failed check with
 * its data, `{ok: false, command, engine, data, warnings, truncated, error}` with that error's exit code. `command`
 * is null when the first argument is not a subcommand. Every string of the document, object keys included, is
 * redacted with every key the run saw (`HEVY_API_KEY` and any key `ctx.loadKey()` found) and has the repository and
 * state-folder paths made relative, and the serialised text is redacted again (4.2, 7.7). A non-EngineError is a bug:
 * `INTERNAL`, exit 70, no stack.
 *
 * COMMAND MODULE CONTRACT (stable; one file per subcommand of 5.2, `engine/commands/<subcommand>.mjs`):
 *
 *   export async function run(flags, ctx) { return result; }
 *
 *   - `flags`: the parsed flags of `FLAG_SPEC[<subcommand>]`, keyed without `--`: a string value, or `true` for a
 *     boolean flag that is present; absent flags are absent. Path flags have `\` already read as `/` but are not
 *     resolved: use `ctx.input(flags.x)` or `ctx.readInput(flags.x, {schema})`. Values match the flag's pattern;
 *     cross-flag rules other than `EXCLUSIVE_FLAGS` and every content check are the command's.
 *   - `ctx`: the CommandContext of `engine/commands/_context.mjs` (environment, state paths, test mode, the command's
 *     fixed instant `now()`/`nowIso()`/`today()`/`asOf()` and the Hevy client's real-time `clock()`, input files,
 *     `loadKey()`, `hevy({allowWrites})`, `wipeInbox()`, memoised `taxonomy()`/`database()`/`rules()`, `caps`). Every
 *     stamp a command records and every rule input reads `now()`; only the Hevy client and apply's send times read
 *     `clock()`. A command never reads `process.env`, `Date.now()` or `process.cwd()`, never builds a Hevy client
 *     itself, never writes to stdout or stderr and never exits.
 *   - `result` (CliResult): `{data: object, warnings?: object[], truncated?: Record<string, number>,
 *     failure?: {code: string, message: string, details?: object}}`. `data` is the 5.2/5.3 shape (plain JSON);
 *     `warnings` items are `{code, message, ...}` (`_output.mjs` `warning`); `truncated` counts the items each capped
 *     or paged list left out (`_output.mjs` `capList`, `pageOf`, `LIST_CAPS`), so that no output grows with the
 *     history or the plan's age and every stdout document stays under `STDOUT_MAX_BYTES` (R-02-016; held by
 *     test/unit/cli-output-bound.test.mjs on a large synthetic history). `failure` marks a check that failed while the
 *     data is still printed (db-validate: `VALIDATION_FAILED`, exit 1); its exit is `exitCodeFor(code)`.
 *   - Errors: throw an `EngineError` (`fail(code, message, details, exit?)`) with a code of 5.1; any other throw is
 *     `INTERNAL` (exit 70). A read subcommand (every one but `apply`) that lets `READ_BUDGET_WAIT` escape gets the
 *     paused result `{data: {continue: true, waitSec, reason?}}`, exit 0 (5.1 "Paused reads"); a command that has
 *     partial data to report returns `pausedResult(fields, waitSec, reason)` itself.
 *   - Hevy: `ctx.hevy()` is read-only; only `apply` may call `ctx.hevy({allowWrites: true})`, and only after
 *     `verifyRun` (4.17) accepted the token and `--confirm` was given.
 */

export { ENGINE_VERSION, LIST_CAPS, STDOUT_MAX_BYTES };

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const SLOT_KEY = /^[A-Z][0-9]{1,3}$/;
const VERSION_NUMBER = /^[1-9][0-9]{0,8}$/;
const TOKEN = /^[0-9a-f]{16}$/;
const TRACK_ID = /^tr-.+-[1-9][0-9]*$/;
const LANGUAGE_TAG = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/;
const TAXONOMY_ID = /^[a-z][a-z0-9_]*$/;
const CHECK_LIST = /^V(?:[1-9]|1[0-2])(?::V(?:[1-9]|1[0-2]))*$/;

const plan = { type: 'string', required: true, pattern: PLAN_ID_PATTERN };
const run = { type: 'string', required: true, pattern: RUN_ID_PATTERN };
const asOf = { type: 'string', pattern: DAY };
const page = { type: 'string', pattern: VERSION_NUMBER };

/**
 * The flags of every subcommand of DESIGN.md 5.2, in the `parseArgs` form (4.1).
 * @type {Readonly<import('./util/args.mjs').FlagSpec>}
 */
export const FLAG_SPEC = Object.freeze({
  doctor: {},
  'key-file': {},
  'key-store': { replace: 'boolean' },
  connect: {},
  'catalog-sync': { force: 'boolean' },
  'history-sync': { full: 'boolean' },
  'history-summary': { 'as-of': asOf },
  'taxonomy-terms': { kind: { type: 'string', required: true, values: ['tags', 'muscles', 'patterns', 'items', 'focus'] } },
  'exercise-search': {
    q: { type: 'string', required: true },
    pattern: { type: 'string', pattern: TAXONOMY_ID },
    muscle: { type: 'string', pattern: TAXONOMY_ID },
    class: { type: 'string', pattern: TAXONOMY_ID },
    templates: 'boolean',
  },
  'plan-new': {
    profile: { type: 'path', required: true },
    'on-clash': { type: 'string', values: ['replace', 'version'] },
    plan: { type: 'string', pattern: PLAN_ID_PATTERN },
  },
  'plan-generate': { plan, profile: 'path', phrasebook: 'path', 'as-of': asOf },
  'plan-evaluate': { plan, edits: { type: 'path', required: true } },
  shortlist: {
    plan,
    slot: { type: 'string', required: true, pattern: SLOT_KEY },
    reason: { type: 'string', values: ['pain', 'equipment', 'dislike', 'other'] },
  },
  phrases: { plan, lang: { type: 'string', pattern: LANGUAGE_TAG } },
  'plan-preview': { plan, 'local-only': 'boolean', 'folder-clash': { type: 'string', values: ['same-name'] } },
  'plans-list': { page },
  'plan-show': { plan, version: { type: 'string', pattern: VERSION_NUMBER }, handover: 'boolean', profile: 'boolean' },
  versions: { plan, all: 'boolean', page },
  'recalc-sync': { plan, 'as-of': asOf },
  'recalc-preview': { plan, run, answers: { type: 'path', required: true }, phrasebook: 'path' },
  'rollback-preview': {
    plan,
    to: { type: 'string', required: true, pattern: VERSION_NUMBER },
    scope: { type: 'string', values: ['all', 'structure', 'loads'] },
    track: { type: 'string', pattern: TRACK_ID },
  },
  apply: { plan, run, token: { type: 'string', required: true, pattern: TOKEN }, confirm: 'boolean', discard: 'boolean' },
  export: { plan },
  'db-validate': { catalog: 'path', library: 'path', checks: { type: 'string', pattern: CHECK_LIST } },
});

/** Every subcommand of DESIGN.md 5.2, in its table's order. */
export const SUBCOMMANDS = Object.freeze(Object.keys(FLAG_SPEC));

/** The one subcommand that may write to Hevy (5.2); every other one is read-only towards Hevy. */
export const WRITE_SUBCOMMANDS = Object.freeze(['apply']);

/**
 * The subcommands that always send requests (5.2): in test mode their base URL is checked before the command module
 * runs, whatever it does first. The others that may send requests (previews, recalc-sync, apply) check it in
 * `ctx.hevy()`, since a local-only plan sends none.
 */
export const REQUEST_SUBCOMMANDS = Object.freeze(['connect', 'catalog-sync', 'history-sync']);

/** Flags of one subcommand that cannot be given together (USAGE). */
export const EXCLUSIVE_FLAGS = Object.freeze({ apply: [['confirm', 'discard']] });

const TEST_CLOCK_VARIABLE = 'GYM_PLANNER_NOW';
const TEST_CLOCK_FORMAT = /^\d{4}-\d{2}-\d{2}[Tt ]\d{2}:\d{2}(?::\d{2}(?:[.,]\d+)?)?(?:[Zz]|[+-]\d{2}(?::?\d{2})?)$/;
const INTERNAL_EXIT = 70;
const VALID_EXITS = new Set([1, 2, 3, 4, 5, 6, INTERNAL_EXIT]);
const INTERNAL_MESSAGE_MAX = 300;
const COMMANDS_DIR = new URL('./commands/', import.meta.url);
const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/**
 * Runs one CLI call. Given a valid `io` it never rejects: every failure becomes the error document.
 * @param {string[]} argv the arguments after the script path
 * @param {{env: Record<string, string | undefined>, cwd: string, stdout: {write(s: string): void}, now: () => number}} io
 * @returns {Promise<number>} the exit code
 */
export async function main(argv, io) {
  const args = Array.isArray(argv) ? argv : [];
  const command = typeof args[0] === 'string' && Object.hasOwn(FLAG_SPEC, args[0]) ? args[0] : null;
  const out = { secrets: envKeyTexts(io?.env), scrub: [REPO_ROOT] };
  let document;
  let exit;
  try {
    const env = io?.env ?? {};
    const paths = statePaths(env);
    if (paths.testMode) out.scrub.push(path.dirname(paths.plans));
    const { instant, clock } = commandClock(env, paths.testMode, io.now);
    refuseBaseUrlOutsideTestMode(env, paths.testMode);
    const { sub, flags } = parseArgs(args, FLAG_SPEC);
    checkExclusive(sub, flags);
    if (paths.testMode && REQUEST_SUBCOMMANDS.includes(sub)) testBaseUrl(env);
    const ctx = createContext({ command: sub, env, cwd: io.cwd, now: () => instant, clock, paths });
    out.context = ctx;
    const result = await runCommand(sub, flags, ctx);
    ({ document, exit } = resultDocument(sub, result));
  } catch (error) {
    ({ document, exit } = errorDocument(command, error));
  }
  if (out.context) out.secrets = out.context.secrets();
  let text;
  try {
    text = serialise(document, out);
  } catch (error) {
    ({ document, exit } = errorDocument(command, error));
    text = serialise(document, out);
  }
  io.stdout.write(`${text}\n`);
  return exit;
}

async function runCommand(sub, flags, ctx) {
  const module = await loadCommand(sub);
  try {
    return await module.run(flags, ctx);
  } catch (error) {
    if (!WRITE_SUBCOMMANDS.includes(sub) && error instanceof EngineError && error.code === 'READ_BUDGET_WAIT') {
      return pausedFromError(error);
    }
    throw error;
  }
}

async function loadCommand(sub) {
  const url = new URL(`${sub}.mjs`, COMMANDS_DIR);
  if (!fs.existsSync(fileURLToPath(url))) {
    fail('INTERNAL', `The ${sub} command is missing from this build of the planner (engine/commands/${sub}.mjs).`, { command: sub });
  }
  const module = await import(url.href);
  if (typeof module.run !== 'function') {
    fail('INTERNAL', `engine/commands/${sub}.mjs does not export a run function.`, { command: sub });
  }
  return module;
}

/**
 * The command's instant, which every record and rule of the command reads (`ctx.now`), and the clock of its Hevy
 * client's budget waits, deadlines and apply's send times (`ctx.clock`), which advances in real time (DESIGN.md 4.19).
 * In test mode `GYM_PLANNER_NOW` is the instant exactly and the clock starts there.
 * @returns {{instant: number, clock: () => number}}
 */
function commandClock(env, testMode, realNow) {
  if (typeof realNow !== 'function') throw new TypeError('main needs io.now');
  const value = env[TEST_CLOCK_VARIABLE];
  if (!testMode || value === undefined || value === null) return { instant: realNow(), clock: realNow };
  const target = typeof value === 'string' && TEST_CLOCK_FORMAT.test(value.trim()) ? parseInstant(value.trim()) : NaN;
  if (!Number.isFinite(target)) {
    fail(
      'TEST_CLOCK_INVALID',
      'GYM_PLANNER_NOW must be an ISO 8601 instant with Z or an offset, such as 2026-11-26T09:00:00Z; nothing was run.',
      { variable: TEST_CLOCK_VARIABLE },
    );
  }
  const startedAt = realNow();
  return { instant: target, clock: () => target + (realNow() - startedAt) };
}

function checkExclusive(sub, flags) {
  for (const group of EXCLUSIVE_FLAGS[sub] ?? []) {
    const given = group.filter((name) => Object.hasOwn(flags, name));
    if (given.length > 1) {
      fail('USAGE', `${sub} takes ${group.map((n) => `--${n}`).join(' or ')}, not both.`, {
        subcommand: sub,
        flags: given.map((n) => `--${n}`),
      });
    }
  }
}

function resultDocument(sub, result) {
  if (result === null || typeof result !== 'object' || result.data === null || typeof result.data !== 'object') {
    fail('INTERNAL', `The ${sub} command returned no result.`, { command: sub });
  }
  const warnings = Array.isArray(result.warnings) ? result.warnings : [];
  const truncated = result.truncated !== null && typeof result.truncated === 'object' ? result.truncated : {};
  const failure = result.failure;
  if (failure === undefined || failure === null) {
    return { document: { ok: true, command: sub, engine: ENGINE_VERSION, data: result.data, warnings, truncated }, exit: 0 };
  }
  if (typeof failure.code !== 'string' || typeof failure.message !== 'string') {
    fail('INTERNAL', `The ${sub} command reported a failure without a code and message.`, { command: sub });
  }
  const failed = new EngineError(failure.code, failure.message, failure.details ?? null, failure.exit);
  return {
    document: { ok: false, command: sub, engine: ENGINE_VERSION, data: result.data, warnings, truncated, error: errorBody(failed) },
    exit: failed.exit,
  };
}

function errorDocument(command, error) {
  if (error instanceof EngineError) {
    return {
      document: { ok: false, command, engine: ENGINE_VERSION, error: errorBody(error) },
      exit: VALID_EXITS.has(error.exit) ? error.exit : INTERNAL_EXIT,
    };
  }
  const name = typeof error?.name === 'string' && error.name !== '' ? error.name : 'Error';
  const text = typeof error?.message === 'string' ? error.message.replace(/\s+/g, ' ').trim() : '';
  const message = `Internal error (a bug in the planner), nothing more was done: ${name}${text === '' ? '' : `: ${text}`}`;
  return {
    document: {
      ok: false,
      command,
      engine: ENGINE_VERSION,
      error: { code: 'INTERNAL', message: message.length > INTERNAL_MESSAGE_MAX ? `${message.slice(0, INTERNAL_MESSAGE_MAX - 1)}…` : message },
    },
    exit: INTERNAL_EXIT,
  };
}

function errorBody(error) {
  const body = { code: error.code, message: error.message };
  if (error.details !== null && error.details !== undefined) body.details = error.details;
  return body;
}

// Redaction runs on every string before serialising, then once more on the text: a key holding quotes, backslashes,
// control or non-ASCII characters is escaped by JSON, so the serialised text alone would not show it (4.19).
function serialise(document, out) {
  const plain = JSON.parse(JSON.stringify(document));
  const clean = (text) => cleanText(text, out);
  const text = asciiJson(deepMap(plain, clean));
  return out.secrets.reduce((acc, key) => redact(acc, key), text);
}

function cleanText(text, out) {
  let value = text;
  for (const key of out.secrets) value = redact(value, key);
  for (const root of [...out.scrub].sort((a, b) => b.length - a.length)) value = relativeTo(value, root);
  return value;
}

function relativeTo(text, root) {
  let value = text;
  for (const form of new Set([root, root.split(path.sep).join('/')])) {
    if (form === '' || !value.includes(form)) continue;
    const pattern = new RegExp(`${escapeRegExp(form)}(?:[\\\\/]|(?![A-Za-z0-9._-]))`, 'g');
    value = value.replace(pattern, (match) => (match.length > form.length ? '' : '.'));
  }
  return value;
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function deepMap(value, fn) {
  if (typeof value === 'string') return fn(value);
  if (Array.isArray(value)) return value.map((item) => deepMap(item, fn));
  if (value !== null && typeof value === 'object') {
    const outObj = {};
    for (const [key, item] of Object.entries(value)) outObj[fn(key)] = deepMap(item, fn);
    return outObj;
  }
  return value;
}

