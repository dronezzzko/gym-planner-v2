import path from 'node:path';
import { loadDatabase, loadSchema, loadTaxonomy } from '../db/load.mjs';
import { loadKey, wipeStaleInbox } from '../hevy/key.mjs';
import { loadRules } from '../rules/load.mjs';
import { fail } from '../util/errors.mjs';
import { readJson, resolveInput } from '../util/fsx.mjs';
import { validateJson } from '../util/json-schema.mjs';
import { isoDay, parseInstant } from '../util/time.mjs';
import { openHevyClient } from './_hevy.mjs';
import { LIST_CAPS, warning } from './_output.mjs';

/**
 * The context `main` gives every command module (DESIGN.md 4.19). Commands reach the environment, the state folders,
 * the clock, input files, the key and Hevy only through it: never `process.env`, `Date.now`, `process.cwd()` or a
 * client of their own.
 *
 * @typedef {object} CommandContext
 * @property {string} command the subcommand being run
 * @property {Readonly<Record<string, string | undefined>>} env the process environment (read only what DESIGN names)
 * @property {string} cwd the working directory (informational: the engine never resolves anything against it)
 * @property {Readonly<import('../util/fsx.mjs').StatePaths>} paths `statePaths(env)`
 * @property {boolean} testMode `paths.testMode`
 * @property {() => number} now the command's instant in epoch ms, the same for the whole command (`GYM_PLANNER_NOW`
 *   exactly in test mode): every stamp the command records and every rule input reads it
 * @property {() => number} clock the real-time clock in epoch ms (in test mode shifted to start at `GYM_PLANNER_NOW`),
 *   only for the Hevy client's budget waits, deadlines and retries and apply's send and journal times
 * @property {() => string} nowIso `now()` as an ISO instant (`...Z`, milliseconds kept)
 * @property {() => string} today `now()`'s UTC day, `YYYY-MM-DD`
 * @property {(value?: string | true) => string} asOf an `--as-of` value checked as a real calendar day, or today
 * @property {(relPath: string, opts?: {allowCache?: boolean}) => string} input `resolveInput`: the absolute path of a
 *   path flag, which must lie inside `plans/` (or `.cache/` with `allowCache`)
 * @property {(relPath: string, opts?: {schema?: string, allowCache?: boolean}) => any} readInput reads an input file;
 *   with `schema` (`answers`, `edits`, `profile`, `phrasebook`, ...: `schemas/<name>.schema.json`) it must pass it
 * @property {(opts?: {env?: Record<string, string | undefined>}) => import('../hevy/key.mjs').LoadedKey} loadKey
 *   `loadKey(opts.env ?? env, paths)`; every key it finds is redacted from the output
 * @property {(opts?: {allowWrites?: boolean, deadlineMs?: number}) => import('../hevy/client.mjs').HevyClient} hevy
 *   the Hevy client (`_hevy.mjs` `openHevyClient`): base URL, then key, then client
 * @property {() => {removed: boolean, warning: object | null}} wipeInbox `wipeStaleInbox`; a failure becomes a
 *   `KEY_INBOX_NOT_REMOVED` warning instead of failing the command
 * @property {() => object} taxonomy `loadTaxonomy(paths)`, loaded once per run
 * @property {() => object} database `loadDatabase(paths, taxonomy())`, loaded once per run
 * @property {() => object} rules `loadRules(paths)`, loaded once per run
 * @property {Readonly<Record<string, number>>} caps the stdout list caps (`_output.mjs` `LIST_CAPS`)
 * @property {() => string[]} secrets every key text to redact from the output (used by `main`)
 */

const KEY_VARIABLE = 'HEVY_API_KEY';
const DAY_FORMAT = /^\d{4}-\d{2}-\d{2}$/;
const MATCHING_QUOTES = /^(["'])(.*)\1$/s;
const MAX_SCHEMA_ERRORS = LIST_CAPS.errors;

/**
 * @param {{command: string, env: Record<string, string | undefined>, cwd?: string, now: () => number,
 *   clock?: () => number, paths: import('../util/fsx.mjs').StatePaths}} x `now` returns the command's instant;
 *   `clock` defaults to `now`
 * @returns {CommandContext}
 */
export function createContext(x) {
  const { command, env, paths, now } = x;
  if (typeof now !== 'function') throw new TypeError('createContext needs the command instant (now)');
  const clock = typeof x.clock === 'function' ? x.clock : now;
  const keys = new Set(envKeyTexts(env));
  const memo = new Map();
  const once = (name, load) => {
    if (!memo.has(name)) memo.set(name, load());
    return memo.get(name);
  };
  const ctx = {
    command,
    env,
    cwd: typeof x.cwd === 'string' ? x.cwd : '',
    paths,
    testMode: paths.testMode === true,
    now,
    clock,
    nowIso: () => new Date(now()).toISOString(),
    today: () => isoDay(Math.floor(now() / 86_400_000)),
    asOf: (value) => (value === undefined || value === true ? ctx.today() : checkedDay(value)),
    input: (relPath, opts = {}) => resolveInput(relPath, paths, { allowCache: opts?.allowCache === true }),
    readInput: (relPath, opts = {}) => readInputFile(ctx, relPath, opts),
    loadKey: (opts = {}) => {
      const loaded = loadKey(opts?.env ?? env, paths);
      if (typeof loaded.key === 'string' && loaded.key !== '') keys.add(loaded.key);
      return loaded;
    },
    hevy: (opts = {}) => openHevyClient(ctx, opts),
    wipeInbox: () => wipeInbox(paths),
    taxonomy: () => once('taxonomy', () => loadTaxonomy(paths)),
    database: () => once('database', () => loadDatabase(paths, ctx.taxonomy())),
    rules: () => once('rules', () => loadRules(paths)),
    caps: LIST_CAPS,
    secrets: () => [...keys].sort((a, b) => b.length - a.length),
  };
  return Object.freeze(ctx);
}

/**
 * The repository-relative (or state-relative) label of an input file, `/`-separated, for messages.
 * @param {import('../util/fsx.mjs').StatePaths} paths
 * @param {string} absPath
 * @returns {string}
 */
export function inputLabel(paths, absPath) {
  return path.relative(path.dirname(paths.plans), absPath).split(path.sep).join('/');
}

function readInputFile(ctx, relPath, opts) {
  const file = ctx.input(relPath, { allowCache: opts?.allowCache === true });
  const value = readJson(file);
  if (typeof opts?.schema === 'string') {
    const errors = validateJson(loadSchema(opts.schema), value, { rootPath: '$' });
    if (errors.length > 0) {
      const label = inputLabel(ctx.paths, file);
      const first = errors[0];
      fail(
        'INPUT_SCHEMA',
        `${label} does not match its format (${opts.schema}.schema.json): ${first.path} ${first.message}` +
          `${errors.length > 1 ? ` (and ${errors.length - 1} more)` : ''}.`,
        { file: label, schema: opts.schema, count: errors.length, errors: errors.slice(0, MAX_SCHEMA_ERRORS) },
      );
    }
  }
  return value;
}

function checkedDay(value) {
  if (typeof value === 'string' && DAY_FORMAT.test(value) && Number.isFinite(parseInstant(value))) return value;
  return fail('USAGE', '--as-of must be a calendar day written YYYY-MM-DD.', { flag: '--as-of' });
}

function wipeInbox(paths) {
  try {
    return { removed: wipeStaleInbox(paths).removed, warning: null };
  } catch {
    return {
      removed: false,
      warning: warning(
        'KEY_INBOX_NOT_REMOVED',
        'A pasted key was left in .tmp/key-inbox.txt by an earlier session and could not be deleted; delete that file by hand.',
      ),
    };
  }
}

/**
 * The texts of `HEVY_API_KEY` to redact: the trimmed value and, inside one pair of matching quotes, the quoted text.
 * @param {Record<string, string | undefined> | null | undefined} env
 * @returns {string[]}
 */
export function envKeyTexts(env) {
  const raw = env?.[KEY_VARIABLE];
  if (typeof raw !== 'string') return [];
  const trimmed = raw.trim();
  if (trimmed === '') return [];
  const out = [trimmed];
  const unquoted = MATCHING_QUOTES.exec(trimmed);
  if (unquoted !== null && unquoted[2].trim() !== '') out.push(unquoted[2].trim());
  return out;
}
