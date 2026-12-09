import { spawn } from 'node:child_process';
import path from 'node:path';
import { REPO_ROOT, STATE_DIR_VARIABLE } from './temp-state.mjs';

export const CLI_RELATIVE_PATH = 'engine/cli.mjs';
export const CLI_PATH = path.join(REPO_ROOT, 'engine', 'cli.mjs');
export const DEFAULT_TIMEOUT_MS = 120_000;

const WINDOWS_SYSTEM_VARIABLES = new Set(['SYSTEMROOT', 'WINDIR', 'COMSPEC']);
const MANAGED_VARIABLES = new Set([STATE_DIR_VARIABLE, 'HEVY_BASE_URL', 'HEVY_API_KEY']);
const LOOPBACK_HOSTS = new Set(['127.0.0.1', 'localhost']);

/**
 * The fake's URL, refused unless it is `http://127.0.0.1:<port>` or `http://localhost:<port>` (DESIGN 4.3), so a
 * child can never be pointed at Hevy or any other host.
 * @param {{url: string} | string} fake
 */
function loopbackUrl(fake) {
  const url = typeof fake === 'string' ? fake : fake?.url;
  let parsed = null;
  try {
    parsed = typeof url === 'string' ? new URL(url) : null;
  } catch {
    parsed = null;
  }
  if (parsed === null || parsed.protocol !== 'http:' || !LOOPBACK_HOSTS.has(parsed.hostname) || parsed.port === '') {
    throw new TypeError('fake must be the started fake or its URL: http://127.0.0.1:<port> or http://localhost:<port>');
  }
  return url;
}

/**
 * @typedef {{
 *   state?: {dir: string} | null,
 *   fake?: {url: string} | string | null,
 *   key?: string | null,
 *   env?: Record<string, string | null | undefined>,
 *   noStateDir?: boolean,
 * }} ChildEnvOptions
 * @typedef {ChildEnvOptions & {cwd?: string, timeoutMs?: number, input?: string}} RunCliOptions
 * @typedef {{code: number | null, signal: string | null, timedOut: boolean, stdout: string, stderr: string,
 *   json: any, args: string[]}} CliRun
 */

/**
 * The child environment, built from scratch: the temporary state folder, the fake's base URL and the test key only
 * (plus `TZ=UTC` and, on Windows, the system variables Node needs to start). Nothing else of this process's
 * environment reaches the engine, so a developer's real `HEVY_API_KEY` never does. `GYM_PLANNER_STATE_DIR`,
 * `HEVY_BASE_URL` and `HEVY_API_KEY` come only from `state`, `fake` and `key`; `env` may not name them.
 * `noStateDir: true` runs the engine outside test mode, where it would read the repository's real key file and
 * could reach Hevy, so it requires the loopback fake and a non-blank test key (an environment key wins over the file).
 * @param {ChildEnvOptions} [opts]
 * @returns {Record<string, string>}
 */
export function buildChildEnv(opts = {}) {
  for (const name of Object.keys(opts.env ?? {})) {
    if (MANAGED_VARIABLES.has(name.toUpperCase())) {
      throw new TypeError(`runCli: ${name} comes only from the state, fake and key options, never from env`);
    }
  }
  const url = opts.fake === undefined || opts.fake === null ? null : loopbackUrl(opts.fake);
  const key = typeof opts.key === 'string' ? opts.key : null;
  const env = {};
  if (process.platform === 'win32') {
    for (const [name, value] of Object.entries(process.env)) {
      if (WINDOWS_SYSTEM_VARIABLES.has(name.toUpperCase()) && value !== undefined) env[name] = value;
    }
  }
  env.TZ = 'UTC';
  if (opts.noStateDir === true) {
    if (url === null || key === null || key.trim() === '') {
      throw new TypeError(
        'noStateDir: true runs the engine outside test mode; it needs fake (the loopback fake) and a non-blank test key',
      );
    }
  } else {
    if (!opts.state || typeof opts.state.dir !== 'string' || opts.state.dir === '') {
      throw new TypeError(
        'runCli needs a temporary state (makeTempState()); pass noStateDir: true only for the BASE_URL_REFUSED test',
      );
    }
    env[STATE_DIR_VARIABLE] = opts.state.dir;
  }
  if (url !== null) env.HEVY_BASE_URL = url;
  if (key !== null) env.HEVY_API_KEY = key;
  for (const [name, value] of Object.entries(opts.env ?? {})) {
    if (value === undefined || value === null) delete env[name];
    else env[name] = String(value);
  }
  return env;
}

function parseStdout(stdout) {
  try {
    return JSON.parse(stdout);
  } catch {
    return null;
  }
}

/**
 * Runs `node engine/cli.mjs <args>` as a child process, the way the skills do: from the repository root with the
 * relative script path (or with the absolute path when `cwd` is another folder), no shell, the environment of
 * `buildChildEnv`. Resolves when the process exits; `json` is stdout parsed as one JSON document, or null.
 * @param {string[]} args subcommand and flags, e.g. ['plan-new', '--profile', 'plans/_inbox/profile.json']
 * @param {RunCliOptions} [opts]
 * @returns {Promise<CliRun>}
 */
export function runCli(args, opts = {}) {
  if (!Array.isArray(args) || args.some((arg) => typeof arg !== 'string')) {
    throw new TypeError('runCli takes an array of string arguments');
  }
  const env = buildChildEnv(opts);
  const cwd = path.resolve(opts.cwd ?? REPO_ROOT);
  const script = cwd === REPO_ROOT ? CLI_RELATIVE_PATH : CLI_PATH;
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [script, ...args], {
      cwd,
      env,
      stdio: [opts.input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const stdout = [];
    const stderr = [];
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, timeoutMs);
    child.stdout.on('data', (chunk) => stdout.push(chunk));
    child.stderr.on('data', (chunk) => stderr.push(chunk));
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      const out = Buffer.concat(stdout).toString('utf8');
      resolve({
        code,
        signal,
        timedOut,
        stdout: out,
        stderr: Buffer.concat(stderr).toString('utf8'),
        json: parseStdout(out),
        args: [...args],
      });
    });
    if (opts.input !== undefined) child.stdin.end(opts.input, 'utf8');
  });
}
