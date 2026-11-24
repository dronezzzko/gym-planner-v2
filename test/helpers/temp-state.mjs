import { createHash } from 'node:crypto';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const REPO_ROOT = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
export const STATE_DIR_VARIABLE = 'GYM_PLANNER_STATE_DIR';

const SCRUBBED_VARIABLES = [STATE_DIR_VARIABLE, 'HEVY_API_KEY', 'HEVY_BASE_URL'];
const INBOX_NAME = /^[A-Za-z0-9._-]+$/;
const active = [];
let savedEnvironment = null;

function applyProcessEnvironment() {
  const top = active[active.length - 1];
  for (const name of SCRUBBED_VARIABLES) delete process.env[name];
  if (top) {
    process.env[STATE_DIR_VARIABLE] = top.dir;
    return;
  }
  for (const [name, value] of Object.entries(savedEnvironment ?? {})) {
    if (value !== undefined) process.env[name] = value;
  }
  savedEnvironment = null;
}

function isInside(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function listFilesUnder(root, dir) {
  if (!existsSync(dir)) return [];
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFilesUnder(root, full));
    else out.push(path.relative(root, full).split(path.sep).join('/'));
  }
  return out.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

/**
 * @typedef {{root: string, plans: string, inbox: string, cache: string, secrets: string, tmp: string}} StatePaths
 * @typedef {{
 *   dir: string,
 *   env: {GYM_PLANNER_STATE_DIR: string},
 *   paths: StatePaths,
 *   resolve(relPath: string): string,
 *   writeFile(relPath: string, value: any): string,
 *   writeInbox(name: string, value: any): string,
 *   writeKeyFile(key: string): string,
 *   readJson(relPath: string): any,
 *   readText(relPath: string): string,
 *   exists(relPath: string): boolean,
 *   listFiles(relDir?: string): string[],
 *   fileHashes(relDir?: string): Record<string, string>,
 *   cleanup(): void,
 * }} TempState
 */

/**
 * A fresh temporary state folder (`plans/`, `.cache/`, `.secrets/`, `.tmp/` relocated by `GYM_PLANNER_STATE_DIR`),
 * so no test reads or writes the repository's real state. By default it also sets `GYM_PLANNER_STATE_DIR` in this
 * process and removes `HEVY_API_KEY` and `HEVY_BASE_URL` from it until `cleanup()`.
 * @param {{label?: string, setProcessEnv?: boolean}} [opts]
 * @returns {TempState}
 */
export function makeTempState(opts = {}) {
  const label = String(opts.label ?? 'test').toLowerCase().replace(/[^a-z0-9-]+/g, '-').slice(0, 40) || 'test';
  const dir = realpathSync(mkdtempSync(path.join(tmpdir(), `gym-planner-${label}-`)));
  const plans = path.join(dir, 'plans');
  const paths = Object.freeze({
    root: REPO_ROOT,
    plans,
    inbox: path.join(plans, '_inbox'),
    cache: path.join(dir, '.cache'),
    secrets: path.join(dir, '.secrets'),
    tmp: path.join(dir, '.tmp'),
  });
  const setProcessEnv = opts.setProcessEnv ?? true;
  let cleaned = false;

  function resolve(relPath) {
    if (typeof relPath !== 'string' || relPath === '' || relPath.includes('\0')) {
      throw new TypeError('a state path must be a non-empty relative path');
    }
    const absolute = path.resolve(dir, relPath.replace(/\\/g, '/'));
    if (!isInside(dir, absolute)) throw new RangeError(`${relPath} lies outside the temporary state folder`);
    return absolute;
  }

  function writeFile(relPath, value) {
    const absolute = resolve(relPath);
    mkdirSync(path.dirname(absolute), { recursive: true });
    const text = typeof value === 'string' ? value : `${JSON.stringify(value, null, 2)}\n`;
    writeFileSync(absolute, text, { encoding: 'utf8' });
    return absolute;
  }

  const state = {
    dir,
    env: Object.freeze({ [STATE_DIR_VARIABLE]: dir }),
    paths,
    resolve,
    writeFile,
    writeInbox(name, value) {
      if (typeof name !== 'string' || !INBOX_NAME.test(name) || name === '.' || name === '..') {
        throw new TypeError('an inbox file name is a plain file name such as profile.json');
      }
      writeFile(`plans/_inbox/${name}`, value);
      return `plans/_inbox/${name}`;
    },
    writeKeyFile(key) {
      if (typeof key !== 'string' || key === '') throw new TypeError('writeKeyFile takes the test key');
      const absolute = resolve('.secrets/hevy.env');
      mkdirSync(path.dirname(absolute), { recursive: true });
      writeFileSync(absolute, `HEVY_API_KEY=${key}\n`, { encoding: 'utf8', mode: 0o600 });
      chmodSync(absolute, 0o600);
      return absolute;
    },
    readJson(relPath) {
      return JSON.parse(readFileSync(resolve(relPath), 'utf8').replace(/^﻿/, ''));
    },
    readText(relPath) {
      return readFileSync(resolve(relPath), 'utf8');
    },
    exists(relPath) {
      return existsSync(resolve(relPath));
    },
    listFiles(relDir = '.') {
      return listFilesUnder(dir, relDir === '.' ? dir : resolve(relDir));
    },
    fileHashes(relDir = '.') {
      const out = {};
      for (const file of state.listFiles(relDir)) {
        out[file] = createHash('sha256').update(readFileSync(path.join(dir, file))).digest('hex');
      }
      return out;
    },
    cleanup() {
      if (cleaned) return;
      cleaned = true;
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
      const at = active.indexOf(state);
      if (at !== -1) {
        active.splice(at, 1);
        applyProcessEnvironment();
      }
    },
  };

  if (setProcessEnv) {
    if (active.length === 0) {
      savedEnvironment = Object.fromEntries(SCRUBBED_VARIABLES.map((name) => [name, process.env[name]]));
    }
    active.push(state);
    applyProcessEnvironment();
  }
  return Object.freeze(state);
}
