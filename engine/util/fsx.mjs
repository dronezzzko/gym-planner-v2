import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { fail } from './errors.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const STATE_DIR_VARIABLE = 'GYM_PLANNER_STATE_DIR';
const STATE_FOLDERS = new Set(['plans', '.cache', '.secrets', '.tmp']);
const NOT_FOUND_CODES = new Set(['ENOENT', 'ENOTDIR', 'EISDIR']);
const RENAME_RETRY_CODES = new Set(['EPERM', 'EBUSY']);
const RENAME_RETRIES = 5;
const RENAME_RETRY_DELAY_MS = 50;
const TEMP_NAME_ATTEMPTS = 100;
const DEFAULT_FILE_MODE = 0o666;
const LOCK_FILE = '.lock';
const TAKEOVER_SUFFIX = '.takeover';
const PROBE_SUFFIX = '.probe';
const LOCK_STALE_MS = 10 * 60 * 1000;
const LOCK_ATTEMPTS = 3;
const ATOMIC_FS_METHODS = [
  'mkdirSync',
  'statSync',
  'openSync',
  'fchmodSync',
  'writeFileSync',
  'fsyncSync',
  'closeSync',
  'renameSync',
  'unlinkSync',
];

let sequence = 0;

/**
 * @typedef {object} StatePaths
 * @property {string} root the repository root (found from this file, never the working directory)
 * @property {string} plans
 * @property {string} inbox `plans/_inbox`
 * @property {string} cache the `.cache` folder (Hevy caches live in its `hevy/` subfolder)
 * @property {string} secrets
 * @property {string} tmp
 * @property {boolean} testMode true exactly when `GYM_PLANNER_STATE_DIR` relocated the state folders; the one
 *   definition of test mode (sections 4.2, 4.3 and 7.5)
 */

/**
 * @typedef {object} AtomicWriteOptions
 * @property {number} [mode] permission bits for the file (ignored on Windows); default: the replaced file's bits
 * @property {Partial<typeof fs>} [fs] replaces any of the synchronous `node:fs` methods the write uses (tests)
 * @property {string} [platform] defaults to `process.platform`; `win32` enables the rename retry
 * @property {(ms: number) => void} [sleep] synchronous wait between rename retries
 */

/**
 * The state folders. `GYM_PLANNER_STATE_DIR` (tests only) relocates `plans`, `.cache`, `.secrets` and `.tmp` into
 * that folder (a relative value resolves against the repository root) and sets `testMode`; `root` always stays the
 * repository. Set means present: a value that is blank, or that names the repository itself, is refused, so test
 * mode never runs on the real plans, cache or key.
 * @param {Record<string, string | undefined | null>} env
 * @returns {Readonly<StatePaths>}
 * @throws {import('./errors.mjs').EngineError} STATE_DIR_INVALID
 */
export function statePaths(env) {
  if (env === null || typeof env !== 'object') throw new TypeError('statePaths needs the environment object');
  const value = env[STATE_DIR_VARIABLE];
  const testMode = value !== undefined && value !== null;
  const base = testMode ? relocatedStateDir(value) : REPO_ROOT;
  const plans = path.join(base, 'plans');
  return Object.freeze({
    root: REPO_ROOT,
    plans,
    inbox: path.join(plans, '_inbox'),
    cache: path.join(base, '.cache'),
    secrets: path.join(base, '.secrets'),
    tmp: path.join(base, '.tmp'),
    testMode,
  });
}

/**
 * Resolves an input path from a flag. `\` is read as `/`; a relative path resolves against the folder that holds
 * `paths.plans` (the repository root, or the test state folder), never the working directory. The file must lie
 * inside `paths.plans`, or inside `paths.cache` when `opts.allowCache` is set (`db-validate --catalog/--library`),
 * both as written and after following symbolic links.
 * @param {string} relPath
 * @param {StatePaths} paths
 * @param {{allowCache?: boolean}} [opts]
 * @returns {string} the absolute path
 * @throws {import('./errors.mjs').EngineError} INPUT_OUTSIDE_PLANS
 */
export function resolveInput(relPath, paths, opts = {}) {
  const allowCache = opts.allowCache === true;
  if (typeof relPath !== 'string' || relPath.includes('\0')) outsideInputFolders(allowCache);
  const roots = allowCache ? [paths.plans, paths.cache] : [paths.plans];
  const resolved = path.resolve(path.dirname(paths.plans), relPath.replace(/\\/g, '/'));
  if (!roots.some((root) => isInside(root, resolved))) outsideInputFolders(allowCache);
  const real = realpathOfNearest(resolved);
  if (!roots.some((root) => isInside(realpathOfNearest(root), real))) outsideInputFolders(allowCache);
  return resolved;
}

/**
 * Reads a UTF-8 JSON file; a leading byte-order mark is dropped and CRLF is normalised to LF before parsing.
 * @param {string} absPath
 * @returns {any}
 * @throws {import('./errors.mjs').EngineError} INPUT_NOT_FOUND, INPUT_INVALID_JSON
 */
export function readJson(absPath) {
  let text;
  try {
    text = fs.readFileSync(absPath, 'utf8');
  } catch (error) {
    if (NOT_FOUND_CODES.has(error?.code)) {
      const file = displayPath(absPath);
      const message = error.code === 'EISDIR' ? `${file} is a folder, not a file.` : `The file ${file} does not exist.`;
      fail('INPUT_NOT_FOUND', message, { file });
    }
    throw error;
  }
  const normalized = normalizeText(text);
  try {
    return JSON.parse(normalized);
  } catch (error) {
    const file = displayPath(absPath);
    const where = jsonErrorLocation(error, normalized);
    const suffix = where === null ? '' : ` (line ${where.line}, column ${where.column})`;
    return fail('INPUT_INVALID_JSON', `The file ${file} is not valid JSON${suffix}.`, { file, ...where });
  }
}

/**
 * Atomically replaces a file with 2-space JSON and a trailing newline (UTF-8, no BOM, LF).
 * @param {string} absPath
 * @param {any} value
 * @param {AtomicWriteOptions} [opts]
 */
export function writeJsonAtomic(absPath, value, opts = {}) {
  const json = JSON.stringify(value, null, 2);
  if (json === undefined) throw new TypeError('writeJsonAtomic: the value has no JSON form');
  writeAtomic(absPath, `${json}\n`, opts);
}

/**
 * Atomically replaces a file with text (UTF-8 without BOM, CRLF written as LF).
 * @param {string} absPath
 * @param {string} text
 * @param {AtomicWriteOptions} [opts]
 */
export function writeTextAtomic(absPath, text, opts = {}) {
  if (typeof text !== 'string') throw new TypeError('writeTextAtomic expects a string');
  writeAtomic(absPath, normalizeText(text), opts);
}

/**
 * Runs `fn` holding `<dir>/.lock`, created with `wx`. A lock file last modified at least 10 minutes ago is stale. One
 * command at a time takes a stale lock over, holding `<dir>/.lock.takeover` (also `wx`, and stale after 10 minutes
 * too): it checks the lock again, moves it aside under a name of its own, deletes it if it is still stale there and
 * otherwise puts it back and refuses. The lock is removed afterwards only if it is still this call's. A lock's age is
 * the modification time of a probe file the call creates beside it (and deletes at once) minus the lock's own: both
 * times come from the file system that stamps them, so neither the process clock nor a command's injected clock
 * decides staleness (section 4.1: the utilities never read the clock).
 * @template T
 * @param {string} dir
 * @param {() => Promise<T> | T} fn
 * @returns {Promise<T>}
 * @throws {import('./errors.mjs').EngineError} PLAN_LOCKED
 */
export async function withLock(dir, fn) {
  const lockPath = path.join(dir, LOCK_FILE);
  const token = acquireLock(lockPath);
  try {
    return await fn();
  } finally {
    releaseLock(lockPath, token);
  }
}

function relocatedStateDir(value) {
  const trimmed = typeof value === 'string' ? value.trim() : '';
  if (trimmed === '') stateDirInvalid('blank');
  const base = path.resolve(REPO_ROOT, trimmed);
  if (sameDirectory(base, REPO_ROOT)) stateDirInvalid('repository');
  return base;
}

function sameDirectory(one, other) {
  if (path.resolve(one) === path.resolve(other)) return true;
  try {
    const a = fs.statSync(one, { bigint: true });
    const b = fs.statSync(other, { bigint: true });
    return a.ino !== 0n && a.dev === b.dev && a.ino === b.ino;
  } catch {
    return false;
  }
}

function stateDirInvalid(reason) {
  const problem = reason === 'blank' ? 'is set but blank' : 'names the repository itself';
  fail(
    'STATE_DIR_INVALID',
    `${STATE_DIR_VARIABLE} ${problem}. It is for the test suite only, which points it at a temporary folder; ` +
      'unset it to use your own plans.',
    { variable: STATE_DIR_VARIABLE, reason },
  );
}

function outsideInputFolders(allowCache) {
  const where = allowCache ? 'the plans or .cache folder' : 'the plans folder';
  fail('INPUT_OUTSIDE_PLANS', `Input files must lie inside ${where}, for example plans/_inbox/profile.json.`);
}

function isInside(dir, target) {
  const relative = path.relative(dir, target);
  return (
    relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
  );
}

function realpathOrNull(target) {
  try {
    return fs.realpathSync(target);
  } catch {
    return null;
  }
}

function realpathOfNearest(target) {
  const missing = [];
  for (let current = target; ; current = path.dirname(current)) {
    const real = realpathOrNull(current);
    if (real !== null) return path.join(real, ...missing.reverse());
    if (path.dirname(current) === current) return target;
    missing.push(path.basename(current));
  }
}

function normalizeText(text) {
  return (text.charCodeAt(0) === 0xfeff ? text.slice(1) : text).replace(/\r\n/g, '\n');
}

function toSlashes(relative) {
  return relative.split(path.sep).join('/');
}

function displayPath(absPath) {
  const resolved = path.resolve(String(absPath));
  if (isInside(REPO_ROOT, resolved)) return toSlashes(path.relative(REPO_ROOT, resolved));
  const parts = resolved.split(path.sep);
  const stateIndex = parts.findLastIndex((part) => STATE_FOLDERS.has(part));
  return stateIndex >= 0 ? parts.slice(stateIndex).join('/') : path.basename(resolved);
}

function jsonErrorLocation(error, text) {
  const match = /at position (\d+)/.exec(String(error?.message));
  if (match === null) return null;
  const before = text.slice(0, Math.min(Number(match[1]), text.length));
  return { line: before.split('\n').length, column: before.length - before.lastIndexOf('\n') };
}

function fsWithOverrides(injected) {
  if (injected === undefined || injected === null) return fs;
  const io = {};
  for (const name of ATOMIC_FS_METHODS) {
    io[name] = typeof injected[name] === 'function' ? injected[name].bind(injected) : fs[name].bind(fs);
  }
  return io;
}

function sleepSync(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
}

function existingMode(io, target) {
  try {
    return io.statSync(target).mode & 0o777;
  } catch {
    return undefined;
  }
}

function openTemp(io, target, mode) {
  const dir = path.dirname(target);
  const name = path.basename(target);
  for (let attempt = 1; ; attempt += 1) {
    sequence += 1;
    const tempPath = path.join(dir, `.${name}.${process.pid}.${sequence}.tmp`);
    try {
      return { tempPath, fd: io.openSync(tempPath, 'wx', mode ?? DEFAULT_FILE_MODE) };
    } catch (error) {
      if (error?.code !== 'EEXIST' || attempt >= TEMP_NAME_ATTEMPTS) throw error;
    }
  }
}

function renameWithRetry(io, from, to, platform, sleep) {
  for (let retry = 0; ; retry += 1) {
    try {
      io.renameSync(from, to);
      return;
    } catch (error) {
      if (platform !== 'win32' || retry >= RENAME_RETRIES || !RENAME_RETRY_CODES.has(error?.code)) throw error;
      sleep(RENAME_RETRY_DELAY_MS);
    }
  }
}

function removeQuietly(io, target) {
  try {
    io.unlinkSync(target);
  } catch {
    // Already gone, or unremovable: neither changes the outcome the caller sees.
  }
}

function writeAtomic(absPath, text, opts) {
  const io = fsWithOverrides(opts.fs);
  const platform = opts.platform ?? process.platform;
  const sleep = opts.sleep ?? sleepSync;
  const target = path.resolve(absPath);
  io.mkdirSync(path.dirname(target), { recursive: true });
  const mode = platform === 'win32' ? undefined : (opts.mode ?? existingMode(io, target));
  const { tempPath, fd } = openTemp(io, target, mode);
  let renamed = false;
  try {
    try {
      if (mode !== undefined) io.fchmodSync(fd, mode);
      io.writeFileSync(fd, text, 'utf8');
      io.fsyncSync(fd);
    } finally {
      io.closeSync(fd);
    }
    renameWithRetry(io, tempPath, target, platform, sleep);
    renamed = true;
  } finally {
    if (!renamed) removeQuietly(io, tempPath);
  }
}

function tryCreateLock(lockPath, body) {
  try {
    fs.writeFileSync(lockPath, body, { encoding: 'utf8', flag: 'wx' });
    return true;
  } catch (error) {
    if (error?.code === 'EEXIST') return false;
    throw error;
  }
}

function lockAgeMs(file) {
  let modifiedMs;
  try {
    modifiedMs = Math.floor(fs.statSync(file).mtimeMs);
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
  return fileSystemNowMs(path.dirname(file)) - modifiedMs;
}

function fileSystemNowMs(dir) {
  for (let attempt = 1; ; attempt += 1) {
    const probe = path.join(dir, `${LOCK_FILE}.${nextToken()}${PROBE_SUFFIX}`);
    let fd;
    try {
      fd = fs.openSync(probe, 'wx');
    } catch (error) {
      if (error?.code !== 'EEXIST' || attempt >= TEMP_NAME_ATTEMPTS) throw error;
      continue;
    }
    try {
      return Math.floor(fs.fstatSync(fd).mtimeMs);
    } finally {
      fs.closeSync(fd);
      removeQuietly(fs, probe);
    }
  }
}

function planLocked(ageMs) {
  const clearsInSec = Math.max(0, Math.ceil((LOCK_STALE_MS - (Number.isFinite(ageMs) ? ageMs : 0)) / 1000));
  fail(
    'PLAN_LOCKED',
    'Another engine command is working on this plan right now. Wait for it to finish, then run the command ' +
      'again; a lock left behind by an interrupted command clears itself after 10 minutes.',
    { clearsInSec },
  );
}

function nextToken() {
  sequence += 1;
  return `${process.pid}-${sequence}`;
}

function acquireLock(lockPath) {
  fs.mkdirSync(path.dirname(lockPath), { recursive: true });
  const token = nextToken();
  const body = `${JSON.stringify({ token, pid: process.pid })}\n`;
  let ageMs = null;
  for (let attempt = 0; attempt < LOCK_ATTEMPTS; attempt += 1) {
    if (tryCreateLock(lockPath, body)) return token;
    ageMs = lockAgeMs(lockPath);
    if (ageMs !== null && ageMs < LOCK_STALE_MS) planLocked(ageMs);
    if (ageMs !== null) takeOverStaleLock(lockPath, token, body);
  }
  return planLocked(ageMs);
}

function takeOverStaleLock(lockPath, token, body) {
  const guard = `${lockPath}${TAKEOVER_SUFFIX}`;
  if (!tryCreateLock(guard, body)) {
    removeIfStale(guard);
    return;
  }
  try {
    removeIfStale(lockPath);
  } finally {
    releaseLock(guard, token);
  }
}

function removeIfStale(file) {
  const ageMs = lockAgeMs(file);
  if (ageMs === null) return;
  if (ageMs < LOCK_STALE_MS) planLocked(ageMs);
  const aside = `${file}.${nextToken()}.stale`;
  try {
    renameWithRetry(fs, file, aside, process.platform, sleepSync);
  } catch (error) {
    if (error?.code === 'ENOENT') return;
    throw error;
  }
  const asideAgeMs = lockAgeMs(aside);
  if (asideAgeMs === null || asideAgeMs >= LOCK_STALE_MS) {
    removeQuietly(fs, aside);
    return;
  }
  putBack(aside, file);
  planLocked(asideAgeMs);
}

function putBack(aside, file) {
  try {
    fs.linkSync(aside, file);
  } catch (error) {
    if (error?.code === 'ENOENT') return;
    // EEXIST: a command took the free lock meanwhile and keeps it. Anything else: a file system without hard links.
    if (error?.code !== 'EEXIST') {
      renameWithRetry(fs, aside, file, process.platform, sleepSync);
      return;
    }
  }
  removeQuietly(fs, aside);
}

function releaseLock(lockPath, token) {
  try {
    if (JSON.parse(fs.readFileSync(lockPath, 'utf8'))?.token === token) fs.unlinkSync(lockPath);
  } catch {
    // The lock was taken over as stale or removed by hand: nothing of this call's is left to release.
  }
}
