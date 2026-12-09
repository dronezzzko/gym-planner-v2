import fs from 'node:fs';
import path from 'node:path';
import { canonicalJson, contentHash } from '../util/canonical.mjs';
import { EngineError, fail } from '../util/errors.mjs';
import { readJson } from '../util/fsx.mjs';

/**
 * Plan versions [PRO 2.17] and the plan folder's file layout (DESIGN.md section 3): the prescription part and its
 * content hash, the prescription diff with its inverse, the no-silent-change check, and the immutable snapshots in
 * `history/`.
 *
 * **Diff paths.** Operations are `{op: "add" | "remove" | "replace", path, from, to}` with JSON-pointer paths (RFC
 * 6901 escaping) into the prescription, sorted by path. Objects are compared member by member down to their leaves;
 * the two keyed arrays, `sessions` and each session's `slots`, are addressed by their stable keys
 * (`/sessions/B/slots/B2/restSeconds`), so a reorder never re-points a path; every other array is a value. An element
 * added to a keyed array carries `index`, its position in the new array; a change in the order of the elements both
 * sides hold is one `replace` at the array's own path with `order: true` and the two key lists as `from` and `to`.
 * Operations under a keyed array also carry `pointer`, the index-based JSON pointer of the same place (in the new
 * prescription, or in the old one for a removal), which the changelog may use instead of the keyed path.
 *
 * @typedef {{op: 'add' | 'remove' | 'replace', path: string, from?: any, to?: any, index?: number, order?: true,
 *   pointer?: string}} DiffOp
 * @typedef {{version: number, kind: string, source: string, createdAt: string, appliedAt: string | null,
 *   rollbackOf: number | null, verification: string, contentHash: string, changes: number, kinds: string[],
 *   summary: string, file: string, problem?: {code: string, message: string}}} VersionInfo
 */

export const PLAN_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/;
export const RUN_ID_PATTERN = /^run-[0-9]{4,}$/;
export const PLAN_FILE = 'plan.json';
export const PLAN_MARKDOWN_FILE = 'plan.md';
export const MANUAL_ENTRY_FILE = 'hevy-entry.md';
export const JOURNAL_FILE = 'journal.json';
export const HISTORY_DIR = 'history';
export const RUNS_DIR = 'runs';
export const PREVIEW_FILE = 'preview.json';
export const WRITEPLAN_FILE = 'writeplan.json';
/** A translated plan's phrasebook: the head's in the plan folder, a preview's in its run folder (DESIGN.md 10.4). */
export const PHRASEBOOK_FILE = 'phrasebook.json';

const PRESCRIPTION_PARTS = ['sessions', 'tracks', 'overlays', 'planState'];
const KEYED_ARRAYS = [['sessions'], ['sessions', '*', 'slots']];
const HISTORY_NAME = /^v(\d{4,})\.json$/;
const NOT_FOUND = new Set(['ENOENT', 'ENOTDIR']);

// ---------------------------------------------------------------------------------------------------------------
// The plan folder (DESIGN.md section 3)

/**
 * @param {{plans: string}} paths
 * @param {string} planId
 * @returns {string} `plans/<plan-id>`
 * @throws {import('../util/errors.mjs').EngineError} PLAN_NOT_FOUND for an id that is not a plan id (so no path
 *   outside the plans folder is ever formed from it)
 */
export function planDirOf(paths, planId) {
  if (typeof planId !== 'string' || !PLAN_ID_PATTERN.test(planId)) {
    fail('PLAN_NOT_FOUND', `There is no plan with the id ${JSON.stringify(String(planId))}.`, { planId: String(planId) });
  }
  if (typeof paths?.plans !== 'string' || paths.plans === '') throw new TypeError('the plan folder needs the state paths');
  return path.join(paths.plans, planId);
}

/** @returns {string} `plans/<plan-id>/history/v<NNNN>.json` */
export function historyFileOf(paths, planId, version) {
  return path.join(planDirOf(paths, planId), HISTORY_DIR, historyName(version));
}

/**
 * @param {{plans: string}} paths
 * @param {string} planId
 * @param {string} runId
 * @returns {string} `plans/<plan-id>/runs/<run-id>`
 * @throws {import('../util/errors.mjs').EngineError} PLAN_NOT_FOUND, RUN_NOT_FOUND for an id that is not a run id
 */
export function runDirOf(paths, planId, runId) {
  const dir = planDirOf(paths, planId);
  if (typeof runId !== 'string' || !RUN_ID_PATTERN.test(runId)) {
    fail('RUN_NOT_FOUND', `Plan ${planId} has no run ${JSON.stringify(String(runId))}.`, { planId, runId: String(runId) });
  }
  return path.join(dir, RUNS_DIR, runId);
}

/**
 * The display path of a file in the plan folder, as messages name it (`plans/<plan-id>/history/v0005.json`).
 * @param {string} planId
 * @param {...string} parts
 * @returns {string}
 */
export function planFileLabel(planId, ...parts) {
  return ['plans', planId, ...parts].join('/');
}

/** @param {number} version @returns {string} `v0005.json` */
export function historyName(version) {
  if (!Number.isInteger(version) || version < 1) throw new TypeError(`a plan version is a whole number of 1 or more, not ${version}`);
  return `v${String(version).padStart(4, '0')}.json`;
}

/**
 * Reads one plan file (the head or a snapshot) and verifies it on its own: it parses, it is a plan object with a
 * header, and `header.contentHash` is the content hash of its prescription part ([PRO 2.17]). Nothing is repaired.
 * @param {string} file absolute path
 * @param {string} label the display path for messages
 * @returns {object} the plan
 * @throws {import('../util/errors.mjs').EngineError} PLAN_HASH_MISMATCH (exit 3) naming the file; INPUT_NOT_FOUND when
 *   the file does not exist
 */
export function readPlanFile(file, label) {
  let plan;
  try {
    plan = readJson(file);
  } catch (error) {
    if (error instanceof EngineError && error.code === 'INPUT_INVALID_JSON') {
      fail('PLAN_HASH_MISMATCH', `${label} is damaged: it is not valid JSON. Nothing was changed; restore it from the plan's history folder.`, {
        file: label,
        reason: 'invalid-json',
      });
    }
    throw error;
  }
  if (!isObject(plan) || !isObject(plan.header) || !isObject(plan.prescription)) {
    fail('PLAN_HASH_MISMATCH', `${label} is not a complete plan file (its header or prescription is missing). Nothing was changed.`, {
      file: label,
      reason: 'incomplete',
    });
  }
  let actual = null;
  try {
    actual = contentHashOf(prescriptionOf(plan));
  } catch (error) {
    if (!(error instanceof EngineError)) throw error;
  }
  if (actual === null || plan.header.contentHash !== actual) {
    fail(
      'PLAN_HASH_MISMATCH',
      `${label} was changed outside the planner: its content no longer matches its recorded hash. Nothing was ` +
        "changed; restore the latest intact version from the plan's history folder.",
      { file: label, reason: 'hash', recorded: typeof plan.header.contentHash === 'string' ? plan.header.contentHash : null, actual },
    );
  }
  return plan;
}

/**
 * The head of a plan, verified, or null when the plan folder has no `plan.json` yet (a build that was never applied).
 * @param {{plans: string}} paths
 * @param {string} planId
 * @returns {object | null}
 * @throws {import('../util/errors.mjs').EngineError} PLAN_NOT_FOUND (an id that is not a plan id), PLAN_HASH_MISMATCH
 */
export function readHeadOrNull(paths, planId) {
  const file = path.join(planDirOf(paths, planId), PLAN_FILE);
  if (!isFile(file)) return null;
  return readPlanFile(file, planFileLabel(planId, PLAN_FILE));
}

// ---------------------------------------------------------------------------------------------------------------
// Prescription part and content hash

/**
 * The prescription part of a plan [PRO 2.17]: sessions, tracks, overlays and plan state, which a rollback restores and
 * `header.contentHash` covers. A deep copy; the plan is not changed.
 * @param {object} plan
 * @returns {{sessions: object[], tracks: object, overlays: object, planState: object}}
 */
export function prescriptionOf(plan) {
  const p = isObject(plan?.prescription) ? plan.prescription : {};
  const out = {};
  for (const name of PRESCRIPTION_PARTS) out[name] = p[name] === undefined ? undefined : structuredClone(p[name]);
  return out;
}

/**
 * @param {object} p a prescription part
 * @returns {string} `"sha256:" + sha256(canonicalJson(p))`
 * @throws {import('../util/errors.mjs').EngineError} NON_FINITE_NUMBER
 */
export function contentHashOf(p) {
  return contentHash(p);
}

// ---------------------------------------------------------------------------------------------------------------
// Diff

/**
 * The operations that turn prescription `a` into prescription `b` (see the module comment for the path form),
 * sorted by path; identical prescriptions give none. Pure.
 * @param {object} a
 * @param {object} b
 * @returns {DiffOp[]}
 */
export function diffPrescriptions(a, b) {
  const ops = [];
  diffValue(a, b, [], { a: [], b: [] }, ops);
  return ops.sort((x, y) => (x.path < y.path ? -1 : x.path > y.path ? 1 : 0));
}

/**
 * Applies diff operations to a prescription: `applyDiff(a, diffPrescriptions(a, b))` reproduces `b`. Pure: `a` and
 * the operations are not changed.
 * @param {object} a
 * @param {DiffOp[]} ops
 * @returns {object}
 * @throws {TypeError} for an operation whose path does not exist in `a` (the diff was taken against another base)
 */
export function applyDiff(a, ops) {
  const out = structuredClone(a);
  const list = Array.isArray(ops) ? ops : [];
  const adds = [];
  const orders = [];
  for (const op of list) {
    const segments = parsePointer(op.path);
    if (op.order === true) {
      orders.push({ op, segments });
      continue;
    }
    if (op.op === 'add' && Number.isInteger(op.index) && keyedAt(segments.slice(0, -1))) {
      adds.push({ op, segments });
      continue;
    }
    applyOne(out, segments, op);
  }
  for (const { op, segments } of orders) {
    const array = locate(out, segments);
    if (!Array.isArray(array)) throw new TypeError(`applyDiff: ${op.path} is not a list`);
    const position = new Map((Array.isArray(op.to) ? op.to : []).map((key, i) => [key, i]));
    array.sort((x, y) => (position.get(x?.key) ?? Infinity) - (position.get(y?.key) ?? Infinity));
  }
  adds.sort((x, y) => x.op.index - y.op.index);
  for (const { op, segments } of adds) {
    const array = locate(out, segments.slice(0, -1));
    if (!Array.isArray(array)) throw new TypeError(`applyDiff: the parent of ${op.path} is not a list`);
    array.splice(Math.min(op.index, array.length), 0, structuredClone(op.to));
  }
  return out;
}

/**
 * The no-silent-change check [PRO 2.17]: the diff paths under `/sessions`, `/overlays` or `/tracks/<id>/rx` (a whole
 * track added, removed or replaced included) that no changelog item covers. An item covers a path when one of its
 * `paths` equals it or is a prefix of it by whole segments, either in the keyed form or in the operation's
 * index-based `pointer`; a whole-track operation is covered by an item covering `/tracks/<id>/rx`. Other changes
 * (counters, states, dates, plan state) need no item.
 * @param {DiffOp[]} ops
 * @param {{paths?: string[]}[]} changelog
 * @returns {string[]} the uncovered operation paths, in operation order, without repeats
 */
export function uncoveredPaths(ops, changelog) {
  const covering = [];
  for (const item of Array.isArray(changelog) ? changelog : []) {
    for (const p of Array.isArray(item?.paths) ? item.paths : []) if (typeof p === 'string') covering.push(p);
  }
  const covered = (target) => covering.some((q) => q === target || target.startsWith(q.endsWith('/') ? q : `${q}/`));
  const out = [];
  for (const op of Array.isArray(ops) ? ops : []) {
    if (typeof op?.path !== 'string') continue;
    const zone = guardedZone(op);
    if (zone === null) continue;
    const targets = zone === op.path ? [op.path, op.pointer].filter((t) => typeof t === 'string') : [zone];
    if (targets.some(covered)) continue;
    if (!out.includes(op.path)) out.push(op.path);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Snapshots

/**
 * One committed version of a plan: the head when `v` is its version, else `history/v<NNNN>.json`, verified on its own.
 * @param {{plans: string}} paths
 * @param {string} planId
 * @param {number} v
 * @returns {object}
 * @throws {import('../util/errors.mjs').EngineError} PLAN_NOT_FOUND, PLAN_HASH_MISMATCH (naming the file),
 *   PLAN_VERSION_MISSING (exit 3 for a snapshot that should exist and is gone; exit 2 for a version never committed)
 */
export function readVersion(paths, planId, v) {
  const head = readHeadOrNull(paths, planId);
  if (head === null) fail('PLAN_NOT_FOUND', `There is no plan with the id ${planId}.`, { planId });
  const headVersion = head.header.version;
  if (!Number.isInteger(v) || v < 1 || v > headVersion) {
    fail('PLAN_VERSION_MISSING', `Plan ${planId} has no version ${String(v)}: its versions are 1 to ${headVersion}.`, { planId, version: v ?? null }, 2);
  }
  if (v === headVersion) return head;
  const label = planFileLabel(planId, HISTORY_DIR, historyName(v));
  const file = historyFileOf(paths, planId, v);
  if (!isFile(file)) {
    fail('PLAN_VERSION_MISSING', `Version ${v} of plan ${planId} is missing: ${label} does not exist.`, { planId, version: v, file: label });
  }
  const plan = readPlanFile(file, label);
  if (plan.header.version !== v) {
    fail('PLAN_HASH_MISMATCH', `${label} holds version ${String(plan.header.version)}, not version ${v}.`, { file: label, reason: 'version' });
  }
  return plan;
}

/**
 * Every committed version of a plan, `state` versions included, oldest first: the snapshots of `history/` and the
 * head. A snapshot that fails its own check is listed with its `problem` instead of stopping the list.
 * @param {{plans: string}} paths
 * @param {string} planId
 * @returns {VersionInfo[]}
 * @throws {import('../util/errors.mjs').EngineError} PLAN_NOT_FOUND, PLAN_HASH_MISMATCH (the head)
 */
export function listVersions(paths, planId) {
  const head = readHeadOrNull(paths, planId);
  if (head === null) fail('PLAN_NOT_FOUND', `There is no plan with the id ${planId}.`, { planId });
  const rows = new Map();
  const dir = path.join(planDirOf(paths, planId), HISTORY_DIR);
  for (const name of listNames(dir)) {
    const m = HISTORY_NAME.exec(name);
    if (m === null) continue;
    const version = Number(m[1]);
    if (version >= head.header.version) continue;
    const label = planFileLabel(planId, HISTORY_DIR, name);
    try {
      rows.set(version, versionInfo(readPlanFile(path.join(dir, name), label), label));
    } catch (error) {
      if (!(error instanceof EngineError)) throw error;
      rows.set(version, { version, file: label, problem: { code: error.code, message: error.message } });
    }
  }
  rows.set(head.header.version, versionInfo(head, planFileLabel(planId, PLAN_FILE)));
  return [...rows.keys()].sort((x, y) => x - y).map((v) => rows.get(v));
}

function versionInfo(plan, file) {
  const h = plan.header;
  const changelog = Array.isArray(plan.changelog) ? plan.changelog : [];
  const kinds = [...new Set(changelog.map((c) => c?.kind).filter((k) => typeof k === 'string'))];
  const summary = changelog.length === 0 ? 'no prescription change' : `${changelog.length} change${changelog.length === 1 ? '' : 's'}: ${kinds.join(', ')}`;
  return {
    version: h.version,
    kind: h.kind,
    source: h.source,
    createdAt: h.createdAt,
    appliedAt: h.appliedAt ?? null,
    rollbackOf: h.rollbackOf ?? null,
    verification: h.verification ?? null,
    contentHash: h.contentHash,
    changes: changelog.length,
    kinds,
    summary,
    file,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Diff internals

function diffValue(a, b, keyPath, pointers, ops) {
  if (a === undefined && b === undefined) return;
  if (sameJson(a, b)) return;
  const at = pointerOf(keyPath);
  const extra = pointerExtra(keyPath, pointers);
  if (a === undefined) {
    ops.push({ op: 'add', path: at, to: structuredClone(b), ...extra.b });
    return;
  }
  if (b === undefined) {
    ops.push({ op: 'remove', path: at, from: structuredClone(a), ...extra.a });
    return;
  }
  if (Array.isArray(a) && Array.isArray(b) && keyedAt(keyPath) && uniqueKeys(a) && uniqueKeys(b)) {
    diffKeyed(a, b, keyPath, pointers, ops);
    return;
  }
  if (isObject(a) && isObject(b)) {
    const names = new Set([...Object.keys(a), ...Object.keys(b)]);
    for (const name of [...names].sort()) {
      diffValue(a[name], b[name], [...keyPath, name], { a: [...pointers.a, name], b: [...pointers.b, name] }, ops);
    }
    return;
  }
  ops.push({ op: 'replace', path: at, from: structuredClone(a), to: structuredClone(b), ...extra.b });
}

function diffKeyed(a, b, keyPath, pointers, ops) {
  const aIndex = new Map(a.map((item, i) => [item.key, i]));
  const bIndex = new Map(b.map((item, i) => [item.key, i]));
  for (const [key, i] of aIndex) {
    if (bIndex.has(key)) continue;
    ops.push({ op: 'remove', path: pointerOf([...keyPath, key]), from: structuredClone(a[i]), pointer: pointerOf([...pointers.a, String(i)]) });
  }
  for (const [key, j] of bIndex) {
    if (aIndex.has(key)) continue;
    ops.push({ op: 'add', path: pointerOf([...keyPath, key]), to: structuredClone(b[j]), index: j, pointer: pointerOf([...pointers.b, String(j)]) });
  }
  const commonA = a.map((item) => item.key).filter((key) => bIndex.has(key));
  const commonB = b.map((item) => item.key).filter((key) => aIndex.has(key));
  if (commonA.some((key, i) => key !== commonB[i])) {
    ops.push({ op: 'replace', path: pointerOf(keyPath), from: commonA, to: commonB, order: true, pointer: pointerOf(pointers.b) });
  }
  for (const key of commonB) {
    const i = aIndex.get(key);
    const j = bIndex.get(key);
    diffValue(a[i], b[j], [...keyPath, key], { a: [...pointers.a, String(i)], b: [...pointers.b, String(j)] }, ops);
  }
}

function pointerExtra(keyPath, pointers) {
  if (!underKeyed(keyPath)) return { a: {}, b: {} };
  return { a: { pointer: pointerOf(pointers.a) }, b: { pointer: pointerOf(pointers.b) } };
}

function underKeyed(keyPath) {
  for (let i = 1; i < keyPath.length; i += 1) if (keyedAt(keyPath.slice(0, i))) return true;
  return false;
}

function keyedAt(keyPath) {
  return KEYED_ARRAYS.some((pattern) => pattern.length === keyPath.length && pattern.every((p, i) => p === '*' || p === keyPath[i]));
}

function uniqueKeys(list) {
  const seen = new Set();
  for (const item of list) {
    if (!isObject(item) || typeof item.key !== 'string' || item.key === '' || seen.has(item.key)) return false;
    seen.add(item.key);
  }
  return true;
}

function guardedZone(op) {
  const segments = parsePointer(op.path);
  const head = segments[0];
  if (head === 'sessions' || head === 'overlays') return op.path;
  if (head !== 'tracks') return segments.length === 0 ? op.path : null;
  if (segments.length >= 3) return segments[2] === 'rx' ? op.path : null;
  if (segments.length === 2) {
    if (op.op === 'replace' && sameJson(op.from?.rx, op.to?.rx)) return null;
    return pointerOf(['tracks', segments[1], 'rx']);
  }
  return op.path;
}

function applyOne(root, segments, op) {
  if (segments.length === 0) throw new TypeError('applyDiff: an operation on the whole prescription is not supported');
  const parent = locate(root, segments.slice(0, -1));
  const last = segments[segments.length - 1];
  const keyed = keyedAt(segments.slice(0, -1));
  if (Array.isArray(parent)) {
    if (!keyed) throw new TypeError(`applyDiff: ${op.path} addresses inside a list that is a value`);
    const i = parent.findIndex((item) => item?.key === last);
    if (op.op === 'remove') {
      if (i < 0) throw new TypeError(`applyDiff: ${op.path} does not exist`);
      parent.splice(i, 1);
    } else if (op.op === 'add') {
      parent.push(structuredClone(op.to));
    } else {
      if (i < 0) throw new TypeError(`applyDiff: ${op.path} does not exist`);
      parent[i] = structuredClone(op.to);
    }
    return;
  }
  if (!isObject(parent)) throw new TypeError(`applyDiff: the parent of ${op.path} does not exist`);
  if (op.op === 'remove') {
    if (!Object.hasOwn(parent, last)) throw new TypeError(`applyDiff: ${op.path} does not exist`);
    delete parent[last];
  } else {
    parent[last] = structuredClone(op.to);
  }
}

function locate(root, segments) {
  let node = root;
  for (let n = 0; n < segments.length; n += 1) {
    const segment = segments[n];
    if (Array.isArray(node)) {
      if (!keyedAt(segments.slice(0, n))) return undefined;
      node = node.find((item) => item?.key === segment);
    } else if (isObject(node)) {
      node = node[segment];
    } else {
      return undefined;
    }
  }
  return node;
}

/**
 * The JSON pointer of a path in a prescription, in the form the diff's paths take (RFC 6901 escapes).
 * @param {(string | number)[]} segments
 * @returns {string}
 */
export function pointerOf(segments) {
  return segments.map((s) => `/${String(s).replace(/~/g, '~0').replace(/\//g, '~1')}`).join('');
}

function parsePointer(pointer) {
  if (typeof pointer !== 'string' || pointer === '') return [];
  if (!pointer.startsWith('/')) throw new TypeError(`applyDiff: ${JSON.stringify(pointer)} is not a JSON pointer`);
  return pointer.slice(1).split('/').map((s) => s.replace(/~1/g, '/').replace(/~0/g, '~'));
}

function sameJson(a, b) {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  return canonicalJson(a) === canonicalJson(b);
}

// ---------------------------------------------------------------------------------------------------------------
// Small helpers

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isFile(file) {
  try {
    return fs.statSync(file).isFile();
  } catch (error) {
    if (NOT_FOUND.has(error?.code)) return false;
    throw error;
  }
}

function listNames(dir) {
  try {
    return fs.readdirSync(dir).sort();
  } catch (error) {
    if (NOT_FOUND.has(error?.code)) return [];
    throw error;
  }
}
