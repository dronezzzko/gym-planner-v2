// Shared harness of the plan-storage tests (package S4-15T; DESIGN.md 4.14, 4.17 and 14.2). It holds no tests of its
// own: the other test/unit/store-*.test.mjs files and test/unit/guard-token.test.mjs import it. Every expected value in
// those files comes from docs/DESIGN.md, docs/design/progression-and-versions.md ([PRO]) and
// docs/design/reconciliation-and-sync.md ([SYN]), or from hand calculation with their rules, never from running the
// implementation.
//
// DESIGN.md 4.14 names the exports of engine/store/ but not which of its seven modules holds each, so store() looks
// each export up across all seven. A module that fails to import does not stop the other files' tests: the test that
// needs an export it would have held fails with the import error.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { contentHash } from '../../engine/util/canonical.mjs';
import { statePaths } from '../../engine/util/fsx.mjs';
import { makeTempState } from '../helpers/temp-state.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO = path.resolve(HERE, '..', '..');
const FIXTURES = path.join(REPO, 'test', 'fixtures', 'engine');

export const STORE_MODULES = ['plan-store', 'versions', 'writeplan', 'journal', 'apply', 'rollback', 'markdown'];
export const STORE_EXPORTS = [
  'readPlan',
  'listPlans',
  'newPlanId',
  'findNameClash',
  'commitPlan',
  'readVersion',
  'listVersions',
  'prescriptionOf',
  'contentHashOf',
  'diffPrescriptions',
  'applyDiff',
  'uncoveredPaths',
  'planWrites',
  'withholdDecisions',
  'desiredRoutine',
  'slotSets',
  'retiredRoutine',
  'stageRun',
  'loadRun',
  'applyRun',
  'recoverJournal',
  'buildRollbackCandidate',
  'renderPlanMarkdown',
  'renderManualEntry',
];
export const TOKEN_EXPORTS = ['previewToken', 'tokenInputOf', 'verifyRun'];

async function importAll(dir, names) {
  const modules = {};
  const errors = {};
  for (const name of names) {
    try {
      modules[name] = await import(pathToFileURL(path.join(REPO, 'engine', dir, `${name}.mjs`)).href);
    } catch (error) {
      errors[name] = error;
    }
  }
  return { modules, errors };
}

const storeLoad = await importAll('store', STORE_MODULES);
const tokenLoad = await importAll('guard', ['token']);

export const storeModules = storeLoad.modules;
export const storeImportErrors = storeLoad.errors;
export const tokenModule = tokenLoad.modules.token ?? null;
export const tokenImportError = tokenLoad.errors.token ?? null;

/** The modules of engine/store/ that export `name`, with the export itself. */
export function providersOf(name) {
  return STORE_MODULES.filter((file) => storeModules[file] && Object.hasOwn(storeModules[file], name)).map((file) => ({
    file,
    value: storeModules[file][name],
  }));
}

function isMissing(file, error) {
  return error?.code === 'ERR_MODULE_NOT_FOUND' && String(error.message).includes(`${file}.mjs'`);
}

function describeErrors(errors) {
  const entries = Object.entries(errors);
  const missing = entries.filter(([file, error]) => isMissing(file, error)).map(([file]) => `${file}.mjs`);
  const failed = entries.filter(([file, error]) => !isMissing(file, error)).map(([file, error]) => `${file}.mjs: ${error?.message ?? error}`);
  const parts = [];
  if (missing.length > 0) parts.push(`not found: ${missing.join(', ')}`);
  if (failed.length > 0) parts.push(`import errors: ${failed.join('; ')}`);
  return parts.length > 0 ? ` (${parts.join('; ')})` : '';
}

/** The export `name` of engine/store/, whichever of its modules holds it. */
export function store(name) {
  const found = providersOf(name);
  if (found.length === 0) throw new Error(`engine/store/ exports no ${name}${describeErrors(storeImportErrors)}`);
  return found[0].value;
}

/** The export `name` of engine/guard/token.mjs. */
export function token(name) {
  if (tokenModule === null) throw new Error(`engine/guard/token.mjs did not import: ${tokenImportError?.message ?? 'missing'}`);
  if (!Object.hasOwn(tokenModule, name)) throw new Error(`engine/guard/token.mjs exports no ${name}`);
  return tokenModule[name];
}

// ---------------------------------------------------------------------------------------------------------------
// Values and fixtures.

export const clone = (value) => structuredClone(value);

export function deepFreeze(value) {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

/** A fresh copy of test/fixtures/engine/store-<name>.json. */
export function fixture(name) {
  return JSON.parse(fs.readFileSync(path.join(FIXTURES, `store-${name}.json`), 'utf8'));
}

/**
 * Recomputes the two hashes a plan file carries over its prescription (DESIGN.md 6c `header.contentHash`, section 9
 * stamp `planSha256`), after a test changed the prescription. Returns the same object.
 */
export function seal(plan) {
  const hash = contentHash(plan.prescription);
  plan.header.contentHash = hash;
  plan.validation.planSha256 = hash;
  return plan;
}

/** `{op, path, from, to}` of each diff operation, so extra fields an implementation adds do not matter. */
export function opsView(ops) {
  return ops.map((op) => ({ op: op.op, path: op.path, from: op.from, to: op.to }));
}

// ---------------------------------------------------------------------------------------------------------------
// Rules: the 6b defaults of test/fixtures/engine/rules-defaults.json behind the Rules interface of DESIGN.md 4.8.

const RULES_RAW = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'rules-defaults.json'), 'utf8'));

/** `extra` adds parameter records (`{value, ...}`) by key, as a rules file holding them would; the hash covers them. */
export function makeRules(extra = {}) {
  const raw = clone(RULES_RAW);
  Object.assign(raw.parameters, clone(extra));
  deepFreeze(raw);
  const params = raw.parameters;
  return Object.freeze({
    version: raw.rulesVersion,
    hash: contentHash(raw),
    get(key) {
      if (!Object.hasOwn(params, key)) throw new Error(`rules key not defined: ${key}`);
      return params[key].value;
    },
    meta(key) {
      if (!Object.hasOwn(params, key)) throw new Error(`rules key not defined: ${key}`);
      const { value: _value, ...record } = params[key];
      return record;
    },
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Errors.

/**
 * A matcher for assert.throws and assert.rejects: an EngineError (engine/util/errors.mjs) with this code and, when
 * given, this exit code (DESIGN.md 5.1).
 */
export function engineError(code, exit) {
  return (error) => {
    assert.equal(error?.name, 'EngineError', `expected EngineError ${code}, got ${error?.name}: ${error?.message}`);
    assert.equal(error.code, code, `expected code ${code}, got ${error.code}: ${error.message}`);
    if (exit !== undefined) assert.equal(error.exit, exit, `${code} should exit ${exit}`);
    return true;
  };
}

/** Text of an error and its details, for checks that a message names a file. */
export function errorText(error) {
  return `${error?.message ?? ''} ${JSON.stringify(error?.details ?? null)}`;
}

// ---------------------------------------------------------------------------------------------------------------
// State folders (DESIGN.md section 3): a fresh temporary state folder per test, through test/helpers/temp-state.mjs,
// so no test reads or writes the repository's real plans/, .cache/, .secrets/ or .tmp/.

export function writeJsonFile(absPath, value) {
  fs.mkdirSync(path.dirname(absPath), { recursive: true });
  fs.writeFileSync(absPath, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  return absPath;
}

/**
 * A temporary state folder with the plan-folder layout of DESIGN.md section 3: plans/<plan-id>/plan.json (the head),
 * plans/<plan-id>/history/v<NNNN>.json (earlier heads), runs/, journal.json.
 */
export function tempState(t, label) {
  const state = makeTempState({ label: `store-${label}` });
  const paths = statePaths(state.env);
  if (t && typeof t.after === 'function') t.after(() => state.cleanup());
  const planDir = (planId) => path.join(paths.plans, planId);
  const history = (planId, version) => path.join(planDir(planId), 'history', `v${String(version).padStart(4, '0')}.json`);
  return {
    state,
    paths,
    planDir,
    planFile: (planId) => path.join(planDir(planId), 'plan.json'),
    historyFile: history,
    writeHead: (plan) => writeJsonFile(path.join(planDir(plan.planId), 'plan.json'), plan),
    writeHistory: (plan) => writeJsonFile(history(plan.planId, plan.header.version), plan),
    exists: (absPath) => fs.existsSync(absPath),
    readText: (absPath) => fs.readFileSync(absPath, 'utf8'),
    readJson: (absPath) => JSON.parse(fs.readFileSync(absPath, 'utf8')),
    /** Relative path to SHA-256 of every file under the plan folder. */
    planHashes: (planId) => state.fileHashes(path.relative(state.dir, planDir(planId))),
    cleanup: () => state.cleanup(),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// A HevyClient stand-in (DESIGN.md 4.3) that records every call. Reads answer from the given handlers; every write
// method records the call and throws, so a test can assert that nothing was written.

export const READ_METHODS = [
  'getUserInfo',
  'listAll',
  'getWorkoutCount',
  'getWorkoutEvents',
  'getWorkout',
  'getRoutine',
  'getFolder',
  'getTemplate',
  'getExerciseHistory',
];
export const WRITE_METHODS = ['createFolder', 'createRoutine', 'updateRoutine', 'createCustomTemplate'];

function snapshot(args) {
  try {
    return clone(args);
  } catch {
    return args;
  }
}

export function recordingClient(handlers = {}) {
  const calls = [];
  const client = { calls };
  for (const method of READ_METHODS) {
    client[method] = async (...args) => {
      calls.push({ method, args: snapshot(args) });
      if (typeof handlers[method] !== 'function') throw new Error(`stub client: no answer for ${method}`);
      return handlers[method](...args);
    };
  }
  for (const method of WRITE_METHODS) {
    client[method] = async (...args) => {
      calls.push({ method, args: snapshot(args) });
      throw new Error(`stub client: the write ${method} is refused in this test`);
    };
  }
  client.writes = () => calls.filter((call) => WRITE_METHODS.includes(call.method));
  return client;
}

// ---------------------------------------------------------------------------------------------------------------
// Phase-0 reports ([SYN] 2.1). RecoveryReport is not defined: the outcome of an entry is found as a `status`,
// `outcome`, `result`, `state` or `classification` value on an object of the report naming the entry's routine or
// session, or as membership of the entry in a list named after the outcome.

const OUTCOMES = ['written', 'not-written', 'unknown', 'deleted'];
const STATUS_KEYS = ['status', 'outcome', 'result', 'state', 'classification'];

/** The outcome the report gives the entry of `session` / `routineId`, or null. */
export function outcomeOf(report, session, routineId) {
  const found = [];
  const names = (value) => value === session || value === routineId;
  const walk = (node) => {
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    if (node === null || typeof node !== 'object') return;
    if (names(node.routineId) || names(node.session) || names(node.id)) {
      for (const key of STATUS_KEYS) if (typeof node[key] === 'string') found.push(node[key]);
    }
    for (const [key, value] of Object.entries(node)) {
      const outcome = OUTCOMES.find((o) => o === key || o.replace('-', '') === key.toLowerCase() || o === key.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`));
      if (outcome && Array.isArray(value) && value.some((item) => names(item) || names(item?.routineId) || names(item?.session))) {
        found.push(outcome);
      }
      walk(value);
    }
  };
  walk(report);
  return found.find((value) => OUTCOMES.includes(value)) ?? null;
}
