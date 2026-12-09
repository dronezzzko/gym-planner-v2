// Shared harness for the S4-10 tests (engine/plan/select, structure, allocate, layout, options, generate, assemble),
// plus the checks of the harness's own inputs. The other generator-*.test.mjs files and assemble.test.mjs import it;
// its own tests register only when node runs this file itself.
//
// Sources: DESIGN.md 4.11 (exports), 5.3 (weekly classes), 6a, 6c (the split rule), 8.12, section 9 (finding scopes;
// C5, C7, C9, C16's plan-file rest class), 16.4 #24 (the generator's readings of 2.4 step 6 and 2.9);
// docs/design/generator.md 2.0 to 2.13, 4.1, 4.2, section 6 and Appendix A; docs/design/taxonomy-and-mapping.md T4,
// T5, T7 to T10. Expected values in the test files come from those documents and from hand calculation, never from
// running the implementation.
//
// Readings of shapes the design leaves open (each listed in the package report):
// - Which of the seven modules holds an export is not fixed, so the exports of all seven are merged by name.
// - A finding's identifying keys may sit in `scope` (DESIGN.md section 9, 5.3) or at the top level (generator.md 4.2);
//   `scopeOf` and `paramOf` read either.
// - Rep ranges may be {start, end} (generator.md 4.2) or [lo, hi] (DESIGN.md 6c tracks); `rangeOf` reads either.
// - Invalid input may throw INPUT_INVALID (DESIGN.md 4.11) or return status "error" (generator.md 2.13, section 5);
//   `expectInputInvalid` accepts either.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { contentHash } from '../../engine/util/canonical.mjs';
import { validateJson } from '../../engine/util/json-schema.mjs';
import { loadDatabase, loadSchema, loadTaxonomy } from '../../engine/db/load.mjs';
import { gridFor } from '../../engine/load/grid.mjs';
import { loadRules } from '../../engine/rules/load.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO = path.resolve(HERE, '..', '..');
export const FIXTURE_FILE = path.join(REPO, 'test', 'fixtures', 'db', 'generator-fixture.json');
export const RULES_FILE = path.join(REPO, 'test', 'fixtures', 'engine', 'rules-defaults.json');
export const AS_OF = '2026-11-24';

const readJsonFile = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
export const RULES_RAW = readJsonFile(RULES_FILE);
export const TAXONOMY = loadTaxonomy({ root: REPO });
export const RULES = loadRules({ root: REPO }, { file: RULES_FILE });
export const FIXTURE_ENTRIES = readJsonFile(FIXTURE_FILE).entries;

/** Every item the fixture's entries require, which a commercial gym "with every item the fixture uses" holds. */
export const GYM_ITEMS = [...new Set(FIXTURE_ENTRIES.flatMap((e) => e.equipment.requires.flat()))].filter((i) => i !== 'floor').sort();

export const MAJORS = ['quads', 'hamstrings', 'glutes', 'chest', 'upper_back', 'lats', 'rear_delts', 'calves', 'abs', 'side_delts', 'triceps', 'biceps'];
export const SLOT_PATTERNS = {
  knee: ['squat', 'single_leg'],
  hip: ['hinge', 'bridge'],
  push: ['push_horizontal', 'push_vertical'],
  pull: ['pull_horizontal', 'pull_vertical'],
};

// ---------------------------------------------------------------------------------------------------------------
// Small utilities

export const compareIds = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** DESIGN.md 4.1 canonical JSON: keys sorted by code units, no whitespace, undefined dropped. */
export function canonical(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort(compareIds);
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
}

export function deepFreeze(value) {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    if (value instanceof Map) {
      for (const [k, v] of value) {
        deepFreeze(k);
        deepFreeze(v);
      }
    }
    Object.freeze(value);
    for (const key of Object.keys(value)) deepFreeze(value[key]);
  }
  return value;
}

/** Deterministic shuffle (mulberry32), for the order-independence tests of generator.md 6.16. */
export function seededShuffle(list, seed) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const out = [...list];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(next() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

const sum = (xs) => xs.reduce((s, x) => s + x, 0);

// ---------------------------------------------------------------------------------------------------------------
// The package's exports (DESIGN.md 4.11), merged across the seven modules.

export const MODULES = ['select', 'structure', 'allocate', 'layout', 'options', 'generate', 'assemble'];
export const EXPORTS_4_11 = [
  'buildGeneratorInput',
  'deriveProfileFlags',
  'generatePlan',
  'evaluatePlan',
  'applyEdits',
  'buildPool',
  'selectionKey',
  'chooseSplit',
  'solveRotation',
  'buildStructure',
  'assembleDraft',
];
export const API = {};
export const API_ERRORS = {};
for (const name of MODULES) {
  const file = path.join(REPO, 'engine', 'plan', `${name}.mjs`);
  if (!fs.existsSync(file)) {
    API_ERRORS[name] = 'file missing';
    continue;
  }
  try {
    const mod = await import(pathToFileURL(file).href);
    for (const [key, value] of Object.entries(mod)) if (!Object.hasOwn(API, key)) API[key] = value;
  } catch (error) {
    API_ERRORS[name] = `import failed: ${error?.message ?? String(error)}`;
  }
}

/** The export `name` of DESIGN.md 4.11, or an assertion failure that names the module problems. */
export function fn(name) {
  const f = API[name];
  if (typeof f !== 'function') {
    assert.fail(`engine/plan exports no function ${name} (DESIGN.md 4.11); module problems: ${JSON.stringify(API_ERRORS)}`);
  }
  return f;
}

/** DESIGN.md 4.11: INPUT_INVALID is thrown, or (generator.md 2.13, section 5) the plan comes back with status error. */
export function expectInputInvalid(run, label) {
  let result;
  try {
    result = run();
  } catch (error) {
    assert.equal(error?.code, 'INPUT_INVALID', `${label}: expected INPUT_INVALID, got ${error?.code ?? error}`);
    assert.equal(error?.name, 'EngineError', `${label}: INPUT_INVALID must be an EngineError`);
    return;
  }
  assert.equal(result?.status, 'error', `${label}: expected INPUT_INVALID or status "error", got status ${result?.status}`);
}

// ---------------------------------------------------------------------------------------------------------------
// Inputs: database, rules, resolution, profile

const SLICES = {
  'push-horizontal': ['push_horizontal', 'shoulder_horizontal_adduction'],
  'push-vertical': ['push_vertical', 'shoulder_flexion', 'shoulder_abduction'],
  'pull-horizontal': ['pull_horizontal', 'shoulder_horizontal_abduction', 'scapular_elevation'],
  'pull-vertical': ['pull_vertical', 'shoulder_extension'],
  knee: ['squat', 'single_leg', 'knee_extension'],
  hip: ['hinge', 'bridge', 'knee_flexion', 'hip_extension_isolation', 'hip_abduction_adduction'],
  arms: ['elbow_flexion', 'elbow_extension', 'wrist_and_grip'],
  'trunk-calves-neck': ['trunk_flexion', 'trunk_rotation', 'trunk_bracing', 'carry', 'plantar_flexion', 'neck'],
};
export const sliceOfPattern = (pattern) => Object.keys(SLICES).find((name) => SLICES[name].includes(pattern));

/**
 * A Database (DESIGN.md 4 shared types, engine/db/load.mjs) over `entries`, built in memory. `seed` shuffles the
 * insertion order of the maps (generator.md 6.16: "shuffles of the database ... order").
 */
export function makeDb(entries = FIXTURE_ENTRIES, { seed = null } = {}) {
  const sorted = structuredClone(entries).sort((a, b) => compareIds(a.id, b.id));
  const order = seed === null ? sorted : seededShuffle(sorted, seed);
  const hash = contentHash(sorted);
  return {
    version: '1.0.0',
    hash,
    taxonomyVersion: TAXONOMY.taxonomyVersion,
    entries: new Map(order.map((e) => [e.id, e])),
    byTemplate: new Map(order.filter((e) => e.hevy?.status === 'resolved').map((e) => [e.hevy.templateId, e.id])),
    slices: Object.keys(SLICES),
    pending: [],
    manifest: { schemaVersion: 1, databaseVersion: '1.0.0', contentHash: hash },
    sliceOf: new Map(sorted.map((e) => [e.id, sliceOfPattern(e.movementPattern)])),
    sliceData: {},
    files: [],
  };
}
export const DB = makeDb();

/** The loaded taxonomy with only `majors` keeping the role major (generator.md 6.9's "test rules"). */
export function taxonomyWithMajors(majors) {
  const muscles = TAXONOMY.muscles.map((m) => ({ ...m, role: majors.includes(m.id) ? 'major' : 'minor' }));
  const byId = new Map(muscles.map((m) => [m.id, m]));
  return { ...TAXONOMY, muscles, muscle: (id) => byId.get(id) ?? null };
}

/** The fixture with `change(entries, byId)` applied, as new raw entries. */
export function entriesWith(change) {
  const entries = structuredClone(FIXTURE_ENTRIES);
  const byId = (id) => {
    const found = entries.find((e) => e.id === id);
    if (!found) throw new Error(`test setup: no fixture entry ${id}`);
    return found;
  };
  change(entries, byId);
  return entries;
}

export const entryOf = (id, db = DB) => {
  const e = db.entries.get(id);
  if (!e) throw new Error(`test setup: no entry ${id}`);
  return e;
};

/** A Rules object loaded by the real loader from a copy of rules-defaults.json with `values` replaced. */
export function rulesWith(values) {
  const raw = structuredClone(RULES_RAW);
  for (const [key, value] of Object.entries(values)) {
    if (!Object.hasOwn(raw.parameters, key)) throw new Error(`test setup: unknown rules key ${key}`);
    raw.parameters[key].value = value;
  }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gym-planner-gen-rules-'));
  try {
    const file = path.join(dir, 'rules.json');
    fs.writeFileSync(file, `${JSON.stringify(raw, null, 2)}\n`, 'utf8');
    return loadRules({ root: REPO }, { file });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** A Rules-shaped object that lacks `key` (get and meta return undefined for it), for the fail-closed tests. */
export function rulesWithout(key) {
  return Object.freeze({
    version: RULES.version,
    hash: RULES.hash,
    get: (k) => (k === key ? undefined : RULES.get(k)),
    meta: (k) => (k === key ? undefined : RULES.meta(k)),
  });
}

/**
 * A Resolution [TAX 4.4] in which every entry of `db` is available by id, except those named in `unavailable`
 * (entry id -> reason, for example `not_found`).
 */
export function makeResolution(db = DB, { unavailable = {}, seed = null } = {}) {
  let ids = [...db.entries.keys()].sort(compareIds);
  if (seed !== null) ids = seededShuffle(ids, seed);
  const entries = {};
  const templateToEntry = {};
  for (const id of ids) {
    const e = db.entries.get(id);
    if (Object.hasOwn(unavailable, id)) {
      entries[id] = { status: 'unavailable', via: null, templateId: null, reason: unavailable[id], titleDrift: null, candidates: [], keptBy: null };
    } else {
      entries[id] = { status: 'available', via: 'id', templateId: e.hevy.templateId, reason: null, titleDrift: null, candidates: [], keptBy: null };
      templateToEntry[e.hevy.templateId] = id;
    }
  }
  return {
    taxonomyVersion: TAXONOMY.taxonomyVersion,
    dbVersion: db.version,
    catalogFetchedAt: '2026-11-20T00:00:00Z',
    entries,
    templateToEntry,
  };
}

export const VERSIONS = { database: '1.0.0', rules: RULES.version, taxonomy: TAXONOMY.taxonomyVersion };

/** DESIGN.md 8.12, written from the text: the conservative reasons, the health flag and the clearance. */
export function expectedFlags(p) {
  const screen = p.health.screen;
  const screenAnswers = Object.values(screen);
  const injuryFlag = p.injuries.some((i) => i.severity === 'severe' || i.severity === 'excluded' || i.adviceUnmapped === true);
  const flag = screenAnswers.some((v) => v === true) || injuryFlag;
  const { ageRange, ageYears } = p.population;
  const minor = ageRange === 'under_18' || (ageYears !== null && ageYears < 18);
  const olderAdult = ageYears !== null ? ageYears >= 65 : ageRange === '65_plus';
  const olderBeginner = olderAdult && (p.experience.confirmed === 'beginner' || p.experience.returning === true);
  const reasons = [];
  if (p.experience.returning === true) reasons.push('returning');
  if (flag) reasons.push('health_flag');
  if (screen.pregnancy === true) reasons.push('pregnancy');
  if (screen.recentSurgery === true) reasons.push('recent_surgery');
  if (minor) reasons.push('minor');
  if (olderBeginner) reasons.push('older_beginner');
  if (p.lifestyle.physicalJob === true) reasons.push('physical_job');
  if (p.lifestyle.sleepStress === 'poor') reasons.push('poor_recovery');
  if (screenAnswers.some((v) => v === null)) reasons.push('screen_declined');
  const needsClearance = flag || minor || olderBeginner;
  const clearance = needsClearance ? (p.health.clearance === 'obtained' ? 'obtained' : 'recommended') : 'not_needed';
  return { conservative: { value: reasons.length > 0, reasons }, health: { flag, clearance } };
}

function equipmentFor(spec) {
  if (spec === undefined || spec === 'commercial') {
    return { location: 'commercial_gym', items: [...GYM_ITEMS], confirmed: ['hack_squat_machine'], exclude: [], grids: {}, dumbbellConvention: 'per_dumbbell', gymChanged: false };
  }
  return {
    location: spec.location ?? 'home_gym',
    items: [...(spec.items ?? [])],
    confirmed: [...(spec.confirmed ?? [])],
    exclude: [...(spec.exclude ?? [])],
    grids: {},
    dumbbellConvention: 'per_dumbbell',
    gymChanged: false,
  };
}

/**
 * A complete profile/1 (DESIGN.md 6c) for the generator tests. Defaults are generator.md section 6's setup: a
 * commercial gym with every item the fixture uses, no injuries, goals mass, supersets if_needed, no warm-up sets. The
 * derived fields (conservative, health.flag, health.clearance) follow DESIGN.md 8.12. `raw(p)` edits the result last.
 */
export function makeProfile(o = {}) {
  const level = o.level ?? 'beginner';
  const p = {
    schema: 'profile/1',
    planName: o.planName ?? 'Test Plan',
    language: 'en',
    confirmedAt: AS_OF,
    experience: { stated: o.stated ?? (o.returning ? 'returning' : level), confirmed: level, returning: o.returning === true },
    goals: [...(o.goals ?? ['mass'])],
    schedule: { days: o.days ?? 3, reliable: o.reliable ?? true },
    sessionCapMin: o.cap ?? 45,
    exercisesPerSession: o.count ?? 'auto',
    focus: o.focus ?? null,
    injuries: (o.injuries ?? []).map((i) => ({
      region: i.region,
      severity: i.severity ?? 'moderate',
      aggravatingTags: [...(i.tags ?? [])],
      restrictionTags: [...(i.restrictionTags ?? [])],
      adviceUnmapped: i.adviceUnmapped === true,
      description: 'synthetic test injury',
      professionalAdvice: null,
    })),
    health: {
      screen: { heartCondition: false, chestPainOrDizziness: false, advisedToLimit: false, pregnancy: false, recentSurgery: false, ...(o.screen ?? {}) },
      flag: false,
      clearance: o.clearance ?? 'not_needed',
    },
    population: { ageRange: o.ageRange ?? null, ageYears: o.ageYears ?? null },
    conservative: { value: false, reasons: [] },
    planType: o.planType ?? 'full_body',
    customSessions: o.customSessions ?? null,
    equipment: equipmentFor(o.equipment),
    units: { weight: o.unit ?? 'kg', perEntry: {} },
    bodyweight: { kg: null, source: null, date: null },
    preferences: {
      loved: [...(o.loved ?? [])],
      disliked: [...(o.disliked ?? [])],
      mustInclude: [...(o.mustInclude ?? [])],
      mustExclude: [...(o.mustExclude ?? [])],
      notes: '',
    },
    warmupSets: o.warmupSets === true,
    supersets: o.supersets ?? 'if_needed',
    optOuts: [...(o.optOuts ?? [])],
    excludedMuscles: [...(o.excludedMuscles ?? [])],
    knownLifts: [],
    lifestyle: { sleepStress: null, physicalJob: null, cardio: null, ...(o.lifestyle ?? {}) },
    anythingElse: '',
    acceptedDecisions: structuredClone(o.acceptedDecisions ?? []),
    overrides: { ban: [], pin: [], setsDelta: [], forcePair: [], forbidPair: [], ...structuredClone(o.overrides ?? {}) },
    consents: { customExercises: [...(o.customConsents ?? [])] },
  };
  const derived = expectedFlags(p);
  p.conservative = derived.conservative;
  p.health.flag = derived.health.flag;
  p.health.clearance = derived.health.clearance;
  if (o.raw) o.raw(p);
  if (o.validate !== false) {
    const errors = validateJson(loadSchema('profile'), p);
    if (errors.length > 0) throw new Error(`test setup: profile fails profile.schema.json: ${JSON.stringify(errors.slice(0, 3))}`);
  }
  return p;
}

/** An accepted decision record (DESIGN.md 6c acceptedDecisions). */
export const accepted = (code, scope, choice = 'accept', extra = {}) => ({ code, scope, choice, at: AS_OF, ...extra });

// ---------------------------------------------------------------------------------------------------------------
// Running the generator

const runCache = new Map();

/**
 * buildGeneratorInput then generatePlan. `o` holds makeProfile options (or `profile`); `ctx` may give db, rules,
 * taxonomy, resolution, unavailable, history. Results without ctx objects are cached per test file by their options.
 */
export function generate(o = {}, ctx = {}) {
  const cacheable = Object.keys(ctx).length === 0 && typeof o.raw !== 'function';
  const key = cacheable ? canonical(o) : null;
  if (key !== null && runCache.has(key)) return runCache.get(key);
  const profile = o.profile ?? makeProfile(o);
  const db = ctx.db ?? DB;
  const rules = ctx.rules ?? RULES;
  const taxonomy = ctx.taxonomy ?? TAXONOMY;
  const resolution = ctx.resolution ?? makeResolution(db, { unavailable: ctx.unavailable ?? {} });
  // `ctx.input`: further generator-input fields (`restructure`, `reach`), as recalculation and the build's second run
  // give them (Stage 6 p3 N8, D-075).
  const input = fn('buildGeneratorInput')({ profile, asOf: AS_OF, resolution, history: ctx.history ?? null, versions: VERSIONS, ...(ctx.input ?? {}) });
  const plan = fn('generatePlan')(input, db, rules, taxonomy);
  const out = { profile, input, plan, db, rules, resolution, taxonomy };
  if (key !== null) runCache.set(key, out);
  return out;
}

let shippedCache = null;

/**
 * The shipped database (data/exercises, read without the release checks the database tests own), the shipped rules
 * file and a resolution in which every entry is available, with the equipment items its entries require: the context
 * of the Stage 7 audit's shipped-database cases.
 * @returns {{db: object, rules: object, resolution: object, items: string[]}}
 */
export function shippedContext() {
  if (shippedCache === null) {
    const db = loadDatabase({ root: REPO }, TAXONOMY, { verify: false });
    const items = [...new Set([...db.entries.values()].flatMap((e) => e.equipment.requires.flat()))].filter((i) => i !== 'floor').sort();
    shippedCache = { db, rules: loadRules({ root: REPO }), resolution: makeResolution(db), items };
  }
  return shippedCache;
}

const shippedRuns = new Map();

/** `generate` on the shipped database and rules in a commercial gym holding every item its entries require (cached). */
export function generateShipped(o = {}) {
  const key = typeof o.raw === 'function' ? null : canonical(o);
  if (key !== null && shippedRuns.has(key)) return shippedRuns.get(key);
  const c = shippedContext();
  const out = generate({ equipment: { location: 'commercial_gym', items: c.items, confirmed: c.items }, ...o }, { db: c.db, rules: c.rules, resolution: c.resolution });
  if (key !== null) shippedRuns.set(key, out);
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Reading the baseline plan (generator.md 4.2; DESIGN.md 5.3 and section 9 for findings)

const SCOPE_KEYS = ['session', 'slot', 'slots', 'pair', 'muscle', 'group', 'anchor', 'check', 'entryId'];

export function scopeOf(f) {
  if (f?.scope !== null && typeof f?.scope === 'object') return f.scope;
  const out = {};
  for (const k of SCOPE_KEYS) if (f?.[k] !== undefined) out[k] = f[k];
  return out;
}
export const paramOf = (f, key) => f?.params?.[key] ?? f?.[key] ?? f?.scope?.[key];
export const findingsOf = (plan, code) => (plan?.findings ?? []).filter((f) => f.code === code);
const scopeHas = (scope, subset) => Object.entries(subset).every(([k, v]) => canonical(scope[k]) === canonical(v));
/** Findings with `code` whose scope holds every key of `subset` with an equal value. */
export const findingsWith = (plan, code, subset = {}) => findingsOf(plan, code).filter((f) => scopeHas(scopeOf(f), subset));
export const codesOf = (plan) => [...new Set((plan?.findings ?? []).map((f) => f.code))].sort();
export const decisionsOf = (plan) => (plan?.findings ?? []).filter((f) => f.severity === 'decision');
export const unacceptedDecisions = (plan) => decisionsOf(plan).filter((f) => f.accepted !== true);
export const scopedMuscles = (plan, code) => findingsOf(plan, code).map((f) => scopeOf(f).muscle).sort();

export const sessionOf = (plan, key) => {
  const s = plan.sessions.find((x) => x.key === key);
  if (!s) assert.fail(`plan has no session ${key}; sessions ${plan.sessions.map((x) => x.key).join(', ')}`);
  return s;
};
export const exercisesOf = (plan) => plan.sessions.flatMap((s) => s.exercises.map((x) => ({ ...x, session: s.key })));

/** [lo, hi] from {start, end}, {min, max}, [lo, hi] or a single number n (read as [n, n]). */
export function rangeOf(r) {
  if (r === null || r === undefined) return null;
  if (typeof r === 'number') return [r, r];
  if (Array.isArray(r)) return [r[0], r[1]];
  if (r.start !== undefined) return [r.start, r.end];
  if (r.min !== undefined) return [r.min, r.max];
  if (r.rirMin !== undefined) return [r.rirMin, r.rirMax];
  return null;
}
export const groupOf = (x) => (x.supersetGroup === undefined ? null : x.supersetGroup);
export const workingSetsOf = (x) =>
  typeof x.workingSets === 'number' ? x.workingSets : (x.sets ?? []).filter((s) => s.type !== 'warmup').length;
export const warmupCountOf = (x) => (typeof x.warmupSets === 'number' ? x.warmupSets : (x.sets ?? []).filter((s) => s.type === 'warmup').length);
export const weeklyOf = (plan, muscle) => plan.weekly?.muscles?.[muscle] ?? plan.weekly?.[muscle];
export const minutes = (sec) => Math.round(sec / 6) / 10;

/** One line per exercise: [entryId, working sets, [lo, hi] (reps, or seconds for duration), rest, superset group]. */
export function summary(session) {
  return session.exercises.map((x) => {
    const r = x.templateType === 'duration' ? rangeOf(x.durationSec ?? x.repRange) : rangeOf(x.repRange);
    return [x.entryId, workingSetsOf(x), r, x.restSeconds, groupOf(x)];
  });
}

/** Finds `key` anywhere in a JSON value; returns every value found, in document order. */
export function deepValues(value, key, out = []) {
  if (value !== null && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      if (k === key) out.push(v);
      deepValues(v, key, out);
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Design oracles: the time model (generator.md 2.8), fractional counting (T7, T8), balance (T9), the pool (2.2, T5)

/**
 * What one working set of an exercise is timed by (generator.md 2.8): reps, seconds (duration types and carries by
 * duration, `weight_duration`) or metres (carries by distance, `short_distance_weight`).
 */
export const timedUnitOf = (x) =>
  x.templateType === 'short_distance_weight' ? 'metres' : ['duration', 'weight_duration'].includes(x.templateType) ? 'seconds' : 'reps';

/**
 * Stage 6 P8-F01 ([PRO 2.2]: a `reps_only` double track's top is `cap = min(repsCap, the C18 limit of its rep class,
 * progression.repsCap of the class)` from week one, `NO_HEAVIER_LOAD`; generator.md 2.8 as amended): such sets are
 * timed at the middle of the shown range `[lo, cap]`, never at the base range; every other range is the base range.
 */
export function oracleTimedRange(x, e, R = RULES) {
  const base = rangeOf(x.repRange);
  if (base === null || x.scheme !== 'double' || e.hevy.type !== 'reps_only') return base;
  const small = isSmallIsolation(e);
  const limit = small ? R.get('loadReps.smallIsolationMaxReps') : R.get('loadReps.maxReps');
  const cls = small ? 'smallIsolation' : ['isolation', 'trunk'].includes(TAXONOMY.pattern(e.movementPattern).kind) ? 'isolation' : 'compound';
  const cap = Math.min(e.repsCap ?? R.get('loadReps.maxReps'), limit, R.get('progression.repsCap')[cls]);
  return [base[0], Math.max(base[0], cap)];
}

function workingRanges(x, R = RULES, db = DB) {
  const unit = timedUnitOf(x);
  const own = unit === 'metres' ? x.distanceM : unit === 'seconds' ? x.durationSec : x.repRange;
  const fromSet = (s) => rangeOf(unit === 'metres' ? (s.distanceM ?? own) : unit === 'seconds' ? (s.durationSec ?? s.duration ?? own) : s.repRange);
  if (Array.isArray(x.sets) && x.sets.some((s) => s.type !== 'warmup')) {
    const timed = unit === 'reps' ? oracleTimedRange(x, entryOf(x.entryId, db), R) : null;
    return x.sets.filter((s) => s.type !== 'warmup').map((s) => (timed !== null && x.scheme === 'double' && entryOf(x.entryId, db).hevy.type === 'reps_only' ? timed : fromSet(s)));
  }
  const n = workingSetsOf(x);
  const base = unit === 'reps' ? oracleTimedRange(x, entryOf(x.entryId, db), R) : rangeOf(own);
  if (x.scheme === 'top_backoff' && x.backoff) return [base, ...Array.from({ length: n - 1 }, () => rangeOf(x.backoff.repRange ?? x.backoff))];
  return Array.from({ length: n }, () => base);
}

/** generator.md 2.8 for one exercise: its transition, warm-up count, the work of each working set and its rest. */
function timedInfo(x, R, db) {
  const overhead = R.get('time.setOverheadSec');
  const perRep = R.get('time.secPerRep');
  const switchSec = R.get('time.unilateralSwitchSec');
  const perMetre = R.get('time.carrySecPerMetre');
  const e = entryOf(x.entryId, db);
  const sides = e.unilateral ? 2 : 1;
  const unit = timedUnitOf(x);
  const works = workingRanges(x, R, db).map(([lo, hi]) => {
    const mid = (lo + hi) / 2;
    if (unit === 'metres') return mid * perMetre * sides + overhead;
    if (unit === 'seconds') return mid * sides + overhead;
    return overhead + perRep * mid * sides + (e.unilateral ? switchSec : 0);
  });
  return { transition: R.get('time.transitionSec')[e.setup], warm: warmupCountOf(x), works, rest: x.restSeconds };
}

/** The rules' rest grid (PLATFORM-FACTS 4.4, rules `rest.grid`) as a sorted list of values. */
export function restGridOf(R = RULES) {
  const grid = R.get('rest.grid');
  const out = new Set();
  for (const [from, to, step] of grid.segments) {
    if (step === 0) out.add(from);
    else for (let v = from; v <= to; v += step) out.add(v);
  }
  return [...out].filter((v) => v <= grid.max).sort((a, b) => a - b);
}

/** generator.md 2.7 / DESIGN.md 4.10 snapRest: the nearest grid value, ties to the lower, at most the grid's max. */
export function oracleSnapRest(sec, R = RULES) {
  let best = null;
  for (const v of restGridOf(R)) if (best === null || Math.abs(v - sec) < Math.abs(best - sec)) best = v;
  return best;
}

/**
 * DESIGN.md C16's rest class, read from the plan file by its one rule: heavyStrength for a top_backoff track and a
 * linear track at [R, R] with R = rx.linear.repsStrength; isolation for a carry or duration track and for an entry whose
 * pattern kind is isolation, trunk or carry; compound for every other track (a strengthMain slot on a double track too).
 */
export function restClassOf(x, entry, R = RULES) {
  const strength = R.get('rx.linear').repsStrength;
  const range = rangeOf(x.repRange);
  if (x.scheme === 'top_backoff') return 'heavyStrength';
  if (x.scheme === 'linear' && range !== null && range[0] === strength && range[1] === strength) return 'heavyStrength';
  if (x.scheme === 'carry' || x.scheme === 'duration') return 'isolation';
  if (['isolation', 'trunk', 'carry'].includes(TAXONOMY.pattern(entry.movementPattern).kind)) return 'isolation';
  return 'compound';
}

/**
 * DESIGN.md 6c's split rule: a pair member's rest (0 s for the first, the round rest for the last) becomes the plan's
 * straight-set rest, that rest snapped into its class's rest.ranges on rest.grid (the nearest grid value inside the
 * range to the rest clamped into it, ties to the lower): 120 s for a compound's 0 s or 90 s under [120, 180].
 */
export function splitRuleRest(x, entry, R = RULES) {
  const [lo, hi] = R.get('rest.ranges')[restClassOf(x, entry, R)];
  const clamped = Math.min(Math.max(x.restSeconds, lo), hi);
  let best = null;
  for (const v of restGridOf(R).filter((g) => g >= lo && g <= hi)) if (best === null || Math.abs(v - clamped) < Math.abs(best - clamped)) best = v;
  return best;
}

/**
 * generator.md 2.8's round rest of a pair laid out from two straight exercises: `a` the first member (fewer sets), `b`
 * the last, each at its own straight-set rest; work(x) is the member's first working set (the top set of a top_backoff
 * exercise, DESIGN.md 4.10 pairSec).
 */
export function oracleRoundRest(a, b, R = RULES, db = DB) {
  const ia = timedInfo(a, R, db);
  const ib = timedInfo(b, R, db);
  const changeover = R.get('time.changeoverSec');
  return oracleSnapRest(Math.max(R.get('superset.minRoundRestSec'), ia.rest - (ib.works[0] + changeover), ib.rest - (ia.works[0] + changeover)), R);
}

/**
 * D-062 as amended by D-074 (DESIGN.md 8.3, 8.5; Stage 6 P8-03, P4F-02, P1F-04): the ramp sets the routine note
 * describes when the routine writes none (profile.warmupSets false), per exercise in session order: the note's number,
 * warmup.ramp.default's length (2), or 1 at a session cap of 30 minutes or less (`capMin`; none given: 2), before the
 * first loaded compound of each region (upper: a push or pull side; lower: a knee or hip side; loaded: weight_reps or
 * bodyweight_weighted, an unloaded compound before it taking none and leaving the region open), also before a strength
 * main lift, less the ramp sets the exercise writes itself; 0 everywhere when warm-up sets are written.
 */
export function oracleDescribedRamps(session, warmupSets, R = RULES, db = DB, capMin = null) {
  if (typeof warmupSets !== 'boolean') throw new Error('test setup: oracleDescribedRamps needs the profile\'s warmupSets');
  const full = R.get('warmup.ramp').default.length;
  const n = Number.isFinite(capMin) && capMin <= 30 ? 1 : full;
  const regions = new Set();
  return session.exercises.map((x) => {
    const p = TAXONOMY.pattern(entryOf(x.entryId, db).movementPattern);
    if (warmupSets || p.kind !== 'compound') return 0;
    const region = ['push', 'pull'].includes(p.side) ? 'upper' : ['knee', 'hip'].includes(p.side) ? 'lower' : null;
    if (region === null || regions.has(region)) return 0;
    if (!['weight_reps', 'bodyweight_weighted'].includes(x.templateType)) return 0;
    regions.add(region);
    return Math.max(0, n - warmupCountOf(x));
  });
}

/**
 * generator.md 2.8 applied to a session as the plan prints it (pairs: first member a, last member b, R its rest), with
 * the ramp sets the routine note describes timed like written ones (`oracleDescribedRamps`; `warmupSets` the profile's,
 * which the caller must give, and `capMin` the plan's cap, which decides their number, D-074), and, when `cooldown` is
 * true (the profile's health flag, under which the routine note prescribes one; D-081), `time.cooldownSec` once.
 */
export function oracleSessionSec(session, R = RULES, db = DB, { warmupSets, capMin = null, cooldown = false } = {}) {
  const changeover = R.get('time.changeoverSec');
  const warmSet = R.get('time.warmupSetSec');
  const info = (x) => timedInfo(x, R, db);
  let total = R.get('time.generalWarmupSec') + (cooldown ? R.get('time.cooldownSec') : 0);
  for (const n of oracleDescribedRamps(session, warmupSets, R, db, capMin)) total += warmSet * n;
  const xs = session.exercises;
  for (let i = 0; i < xs.length; i += 1) {
    if (groupOf(xs[i]) === null) {
      const a = info(xs[i]);
      total += a.transition + warmSet * a.warm + sum(a.works) + (a.works.length - 1) * a.rest;
      continue;
    }
    const a = info(xs[i]);
    const b = info(xs[i + 1]);
    total += a.transition + b.transition + warmSet * (a.warm + b.warm) + sum(a.works.map((w) => w + changeover)) + sum(b.works) + (b.works.length - 1) * b.rest;
    i += 1;
  }
  return total;
}

/**
 * Fractional counting [TAX T7, T8] over the plan's working sets: per muscle direct and indirect set counts, half-sets
 * per session (`perSession`) and direct sets per session (`directPerSession`). An entry with `hardSets: false` (a
 * control drill) credits no muscle and no balance side (DESIGN.md 6a, 8.2).
 */
export function oracleWeekly(plan, db = DB) {
  const muscles = {};
  const sides = { push: 0, pull: 0, knee: 0, hip: 0 };
  const touch = (m) => (muscles[m] ??= { direct: 0, indirect: 0, perSession: {}, directPerSession: {} });
  for (const s of plan.sessions) {
    for (const x of s.exercises) {
      const e = entryOf(x.entryId, db);
      if (e.hardSets === false) continue;
      const n = workingSetsOf(x);
      const primary = new Set(e.muscles.primary);
      for (const m of primary) {
        const r = touch(m);
        r.direct += n;
        r.perSession[s.key] = (r.perSession[s.key] ?? 0) + 2 * n;
        r.directPerSession[s.key] = (r.directPerSession[s.key] ?? 0) + n;
      }
      for (const m of e.muscles.secondary) {
        if (primary.has(m)) continue;
        const r = touch(m);
        r.indirect += n;
        r.perSession[s.key] = (r.perSession[s.key] ?? 0) + n;
      }
      const side = TAXONOMY.pattern(e.movementPattern).side;
      if (side !== 'none') sides[side] += n;
    }
  }
  for (const r of Object.values(muscles)) {
    r.sets = r.direct + r.indirect / 2;
    r.trainedIn = Object.entries(r.perSession).filter(([, half]) => half >= 2).map(([k]) => k).sort();
  }
  return { muscles, sides };
}

/** [TAX T9]: ok(x over y, [n, d]) <=> d*x <= max(d*(y + slack), n*y); "n/a" when both are 0. */
export function oracleBalance(a, b, [nA, dA], [nB, dB], slack = 2) {
  if (a === 0 && b === 0) return 'n/a';
  const ok = (x, y, n, d) => d * x <= Math.max(d * (y + slack), n * y);
  return ok(a, b, nA, dA) && ok(b, a, nB, dB) ? 'pass' : 'fail';
}

/** [TAX T5] inventory: closure(always, household, standard + confirmed at a commercial gym, else the items) - exclude. */
export function inventoryOf(profile) {
  const eq = profile.equipment;
  const start = TAXONOMY.items.filter((i) => i.status === 'always' || i.status === 'household').map((i) => i.id);
  const extra = eq.location === 'commercial_gym' ? [...TAXONOMY.items.filter((i) => i.status === 'standard').map((i) => i.id), ...eq.confirmed] : eq.items;
  const out = new Set();
  const queue = [...start, ...extra];
  while (queue.length > 0) {
    const id = queue.shift();
    if (out.has(id)) continue;
    out.add(id);
    queue.push(...(TAXONOMY.item(id)?.implies ?? []));
  }
  for (const id of eq.exclude) out.delete(id);
  return out;
}

const PLANNABLE = new Set(['weight_reps', 'reps_only', 'bodyweight_weighted', 'bodyweight_assisted', 'duration', 'weight_duration', 'short_distance_weight']);

/**
 * DESIGN.md 4.11 buildPool and C1: an entry the profile lists in `consents.customExercises` whose resolution is
 * `unavailable` with reason `not_found` passes the template test (its slot holds `custom:<entryId>` until apply creates
 * the template); consent covers only `not_found`.
 */
export const passesByConsent = (entry, profile, res) =>
  res?.status === 'unavailable' && res.reason === 'not_found' && (profile.consents?.customExercises ?? []).includes(entry.id);

/**
 * generator.md 2.2's tests 1 to 8 for one entry, in order; returns the reasons it fails (empty: in the pool). The
 * beginner test uses the confirmed level, its narrowest reading, so the oracle never removes more than the design does.
 */
export function poolReasons(entry, profile, resolution, R = RULES) {
  const reasons = [];
  if (!PLANNABLE.has(entry.hevy?.type)) reasons.push('type_unsupported');
  const res = resolution.entries[entry.id];
  const resolves = res && (res.status === 'available' || res.status === 'available_unverified');
  if (!resolves && !passesByConsent(entry, profile, res)) reasons.push('template_unavailable');
  if (profile.preferences.mustExclude.includes(entry.id) || profile.overrides.ban.includes(entry.id)) reasons.push('must_exclude');
  const inv = inventoryOf(profile);
  if (!entry.equipment.requires.every((clause) => clause.some((item) => inv.has(item)))) reasons.push('equipment');
  if (profile.injuries.some((i) => entry.tags.some((t) => i.aggravatingTags.includes(t) || i.restrictionTags.includes(t)))) reasons.push('injury_pattern');
  const maxStress = R.get('injury.maxStress');
  if (profile.injuries.some((i) => entry.joints[i.region] > maxStress[i.severity])) reasons.push('injury_stress');
  if ((profile.health.flag || profile.conservative.reasons.includes('minor')) && (entry.skill === 'high' || entry.fatigue === 'high')) reasons.push('health');
  if (profile.experience.confirmed === 'beginner' && entry.skill === 'high' && !profile.preferences.mustInclude.includes(entry.id)) reasons.push('beginner_skill');
  return reasons;
}

// ---------------------------------------------------------------------------------------------------------------
// The superset compatibility test (generator.md 2.9 "Compatible pair", 6.7; DESIGN.md 8.6, 8.1 change 78), with every
// limit read from the rules file, so a rules value changes what the oracle allows exactly as it changes the generator.

export const LEVEL_RANK = Object.freeze({ low: 1, medium: 2, high: 3 });
const STABLE_CLASSES = ['machine', 'smith', 'cable'];

/**
 * The 2.7 `strengthMain` category of a baseline exercise: a strength main lift or `perfHeavy` (the slot's lock where
 * the plan prints it), every `top_backoff` slot, every `linear` slot at R = `rx.linear.repsStrength`, and a `double`
 * slot at the strength main lift's rest (2.7's row for a strength main lift on an entry `top_backoff` does not take).
 */
export function isStrengthMain(x, R = RULES) {
  if (x.scheme === 'top_backoff') return true;
  if (x.scheme === 'linear' && rangeOf(x.repRange)?.[0] === R.get('rx.linear').repsStrength) return true;
  if (x.scheme === 'double' && x.restDefault === R.get('rx.doubleCompound').strengthMainRestSec[0]) return true;
  return ['strengthMain', 'perfHeavy'].includes(x.slot?.lock);
}

/** generator.md 2.9's stable member of a beginner's compound pair: equipment class machine, smith or cable, or stability high. */
export const isStable = (e) => STABLE_CLASSES.includes(e.equipment.class) || e.stability === 'high';

/**
 * generator.md 2.9 "Compatible pair" for two baseline exercises of one session: the first rule the pair breaks, or
 * null. A beginner is the confirmed level (the narrowest reading, so the oracle never refuses what the design allows).
 */
export function pairBreaks(a, b, profile, R = RULES, db = DB) {
  const ea = entryOf(a.entryId, db);
  const eb = entryOf(b.entryId, db);
  if (isStrengthMain(a, R) || isStrengthMain(b, R)) return 'strength main lift';
  const perf = profile.focus?.kind === 'performance' ? profile.focus.entryId : null;
  const perfExercise = (x) => x.entryId === perf || String(x.slot?.lock ?? '').startsWith('perf');
  if (perfExercise(a) || perfExercise(b)) return 'performance-focus exercise';
  const excluded = R.get('superset.excludedMainClasses');
  if ([ea, eb].some((e) => e.role === 'main' && excluded.includes(e.equipment.class))) return 'database-main entry of an excluded class';
  const maxFatigue = LEVEL_RANK[R.get('superset.maxFatigue')];
  if (LEVEL_RANK[ea.fatigue] > maxFatigue || LEVEL_RANK[eb.fatigue] > maxFatigue) return 'fatigue above superset.maxFatigue';
  if (ea.setup === 'high' && eb.setup === 'high') return 'both high setup';
  const trains = (e) => new Set([...e.muscles.primary, ...e.muscles.secondary]);
  if (ea.muscles.primary.some((m) => trains(eb).has(m)) || eb.muscles.primary.some((m) => trains(ea).has(m))) return 'competing muscles';
  const limit = R.get('superset.maxSharedJointStress');
  if (Object.keys({ ...ea.joints, ...eb.joints }).some((r) => (ea.joints[r] ?? 0) > limit && (eb.joints[r] ?? 0) > limit)) return 'shared joint stress';
  if (!ea.portable && !eb.portable && !(ea.station !== null && ea.station === eb.station)) return 'not co-located';
  const pa = TAXONOMY.pattern(ea.movementPattern);
  const pb = TAXONOMY.pattern(eb.movementPattern);
  if (profile.experience.confirmed === 'beginner' && pa.kind === 'compound' && pb.kind === 'compound') {
    const sides = new Set([pa.side, pb.side]);
    if (!(sides.has('push') && sides.has('pull'))) return 'a beginner\'s compounds that are not a push and a pull';
    if (R.get('superset.beginnerCompoundPairs') === 'push_pull_stable_only' && !(isStable(ea) && isStable(eb))) return 'a beginner\'s compound pair with an unstable member';
  }
  return null;
}

// ---------------------------------------------------------------------------------------------------------------
// The profile matrix of generator.md 6.16 and the invariants every generated plan keeps (6.16, 2.2 to 2.11, section 9)

/** 4 plan types x 1-7 days x 3 levels x caps 30, 45, 60, 90 x supersets declined or accepted x count "auto" or 6 = 1,344. */
export const MATRIX_6_16 = (() => {
  const out = [];
  for (const planType of ['balanced', 'full_body', 'upper_lower', 'push_pull_legs']) {
    for (let days = 1; days <= 7; days += 1) {
      for (const level of ['beginner', 'intermediate', 'advanced']) {
        for (const cap of [30, 45, 60, 90]) {
          for (const supersets of ['no', 'if_needed']) {
            for (const count of ['auto', 6]) {
              out.push({ level, goals: days % 3 === 0 ? ['mass', 'strength'] : ['mass'], days, reliable: true, planType, cap, supersets, count, warmupSets: days % 2 === 0 });
            }
          }
        }
      }
    }
  }
  return Object.freeze(out);
})();

export const ON_GRID = (s) => s === 0 || (s >= 5 && s <= 120 && s % 5 === 0) || (s >= 135 && s <= 300 && (s - 135) % 15 === 0);
export const isFullBodyPlan = (plan) => plan.sessions.length > 0 && plan.sessions.every((s) => s.kind === 'FB');
/** DESIGN.md 6a's small-isolation rep class: an isolation or trunk pattern whose primary muscles are all small-tier. */
export const isSmallIsolation = (e) =>
  ['isolation', 'trunk'].includes(TAXONOMY.pattern(e.movementPattern).kind) && e.muscles.primary.every((m) => TAXONOMY.muscle(m).volumeTier === 'small');
/** A muscle with a band that the checks apply to (T10 `checked`): not minor, excluded, opted out or excused. */
export const isBanded = (plan, m) => {
  const w = weeklyOf(plan, m);
  return w !== undefined && typeof w.floor === 'number' && !['excluded', 'excused'].includes(w.class) && findingsWith(plan, 'MUSCLE_EXCUSED', { muscle: m }).length === 0;
};
/** generator.md 2.1: the band level (beginner when returning or for a medical conservative reason) and whether it differs from the level. */
export const MEDICAL_REASONS = ['health_flag', 'pregnancy', 'recent_surgery', 'minor', 'older_beginner'];
export function bandLevelOf(profile) {
  const medical = MEDICAL_REASONS.some((r) => profile.conservative.reasons.includes(r));
  return profile.experience.returning === true || medical ? 'beginner' : profile.experience.confirmed;
}

/** Section 9's finding scopes: exactly these keys (generator.md 2.11). */
const SCOPE_KEYS_BY_CODE = {
  VOLUME_BELOW_FLOOR: ['muscle'], VOLUME_ABOVE_CEILING: ['muscle'], VOLUME_BELOW_TARGET: ['muscle'], FREQUENCY_ONCE: ['muscle'],
  MUSCLE_EXCUSED: ['muscle'], MUSCLE_ZERO: ['muscle'], MUSCLE_NOT_SCHEDULED: ['muscle'], CARDIO_LIMITED: ['muscle'],
  NEGLECTED_MISSING: ['group'], BALANCE_OUT_OF_TOLERANCE: ['check'], BALANCE_WAIVED: ['check'], PATTERN_WAIVED: ['anchor', 'session'],
  COVERAGE_GAP: ['muscle', 'pair'], COUNT_REDUCED: ['session'], MUST_INCLUDE_OVER_COUNT: ['session'], MUST_INCLUDE_UNAVAILABLE: ['entryId'],
  MUST_INCLUDE_NO_SLOT: ['entryId'], COUNT_TOO_SMALL: [], CAP_TOO_SHORT: ['session'], FREQUENCY_SCHEDULE_ONCE: [],
  SUPERSET_COMPETING: ['session', 'slots'], SUPERSET_HEAVY: ['session', 'slots'], SUPERSET_DECLINED: ['session', 'slots'],
  // generator.md 2.11 (D-075, Stage 6 P4-01; Stage 6 p3 N8; D-092).
  START_HELD_AT_MAXIMUM: ['session', 'slot'], PACE_NOT_MET: ['session'], SUPERSET_OUT_OF_ORDER: ['session', 'slots'],
};

/**
 * The sessions that "may train" a muscle (generator.md 2.11 FREQUENCY_ONCE, DESIGN.md C9): active sessions whose kind
 * allows it (rules split.kinds; a custom session given as a muscle list, that list, profile.customSessions by position)
 * and in which a pool entry with the muscle as a primary is eligible (all its primary muscles allowed there).
 */
/**
 * Whether a pool entry can serve muscle `m` as a primary: it lists `m` as primary and its sets are hard sets. A control
 * drill (`hardSets: false`) credits no muscle and is never a muscle slot's candidate (DESIGN.md 8.2; generator.md 2.5),
 * so it neither saves a muscle from being excused nor opens a session to it.
 */
export function servesAsPrimary(e, m) {
  return e.hardSets !== false && e.muscles.primary.includes(m);
}

export function maySessions(plan, profile, pool, muscle, R = RULES) {
  const kinds = R.get('split.kinds');
  const allowedIn = (s, i) => {
    const custom = profile.planType === 'custom' ? profile.customSessions?.[i] : null;
    if (custom && Array.isArray(custom.muscles)) return (m) => custom.muscles.includes(m);
    const kind = kinds[custom?.kind ?? s.kind];
    return (m) => kind.muscles === 'all' || kind.muscles.includes(m);
  };
  return plan.sessions
    .filter((s, i) => {
      const allows = allowedIn(s, i);
      return allows(muscle) && pool.some((e) => servesAsPrimary(e, muscle) && e.muscles.primary.every(allows));
    })
    .map((s) => s.key);
}
const STUCK_CAUSES = ['time', 'balance', 'ceiling', 'session_cap', 'sets', 'no_exercise'];
/** Slots added after the structure, which pass the admission test (2.9: focus room, open, agreed-count top-up). */
export const ADDED_SLOT_TYPES = ['focus', 'volume', 'count'];

/**
 * Every invariant of generator.md 6.16 and the design rules it rests on, checked on one generated plan against this
 * file's oracles: status, findings and their scopes, the T7/T8 count, T9 balance, bands, frequency, neglected areas,
 * every-pair coverage and the anchors, the 2.8 time model and the cap, the count, the 2.9 superset test, the 2.2 pool,
 * C2's cautions, C16's rests, C18's ranges, C19's effort, the 150-set limit and the admission test.
 */
export function checkPlanInvariants(o, out, label = JSON.stringify(o)) {
  const { plan, profile, resolution } = out;
  const R = out.rules ?? RULES;
  const db = out.db ?? DB;
  const nSessions = plan.sessions.length;
  assert.ok(['ok', 'needsDecision', 'infeasible'].includes(plan.status), `${label}: status ${plan.status}`);
  assert.ok(nSessions >= 1 && nSessions <= profile.schedule.days, `${label}: sessions within the training days (C25)`);

  const open = (f) => f.severity === 'block' || (f.severity === 'decision' && f.accepted !== true);
  // DESIGN.md C5: accepting CAP_TOO_SHORT relaxes nothing, in the generator too, so any one makes the plan infeasible.
  const capShort = findingsOf(plan, 'CAP_TOO_SHORT');
  for (const f of capShort) assert.equal(f.accepted, false, `${label}: CAP_TOO_SHORT ${scopeOf(f).session} is never accepted (C5)`);
  assert.equal(plan.status, capShort.length > 0 ? 'infeasible' : plan.findings.some(open) ? 'needsDecision' : 'ok', `${label}: status follows the findings (2.11)`);
  // generator.md 2.11 MUSCLE_ZERO row, DESIGN.md C7: the generator's only block is MUSCLE_ZERO beside MUSCLE_NOT_SCHEDULED.
  for (const f of plan.findings.filter((x) => x.severity === 'block')) {
    const m = scopeOf(f).muscle;
    assert.ok(f.code === 'MUSCLE_ZERO' && findingsWith(plan, 'MUSCLE_NOT_SCHEDULED', { muscle: m }).length === 1, `${label}: the generator's guards never produce a block finding but MUSCLE_ZERO beside MUSCLE_NOT_SCHEDULED (${f.code} ${canonical(scopeOf(f))})`);
    assert.equal(f.accepted, false, `${label}: a block finding is never accepted`);
  }
  for (const f of plan.findings) {
    const want = SCOPE_KEYS_BY_CODE[f.code];
    if (want !== undefined) assert.deepEqual(Object.keys(scopeOf(f)).sort(), want, `${label}: ${f.code} scope ${canonical(scopeOf(f))}`);
    if (['VOLUME_BELOW_FLOOR', 'VOLUME_BELOW_TARGET'].includes(f.code)) assert.ok(STUCK_CAUSES.includes(paramOf(f, 'cause')), `${label}: ${f.code} ${scopeOf(f).muscle} cause ${paramOf(f, 'cause')}`);
    if (f.code === 'VOLUME_ABOVE_CEILING') assert.equal(paramOf(f, 'cause'), 'structure', `${label}: ${scopeOf(f).muscle} above its ceiling only by the structure`);
  }

  // The pool (2.2): removed with the first failing reason, excused muscles re-derived from it.
  const pool = [...db.entries.values()].filter((e) => poolReasons(e, profile, resolution, R).length === 0);
  const removed = Object.fromEntries((plan.removed ?? []).map((r) => [r.entryId, r.reason]));
  for (const e of db.entries.values()) {
    const reasons = poolReasons(e, profile, resolution, R);
    assert.equal(removed[e.id] ?? null, reasons[0] ?? null, `${label}: ${e.id} removed for ${removed[e.id]}, expected ${reasons[0] ?? 'kept'}`);
  }
  for (const f of findingsOf(plan, 'MUSCLE_EXCUSED')) {
    const m = scopeOf(f).muscle;
    assert.ok(!pool.some((e) => servesAsPrimary(e, m)), `${label}: ${m} excused although a hard-set pool entry lists it as primary`);
  }

  // Counting (T7, T8), balance (T9), bands, frequency, neglected areas (2.11, T10).
  const counted = oracleWeekly(plan, db);
  assert.deepEqual(plan.weekly.sides, counted.sides, `${label}: sides`);
  for (const [m, c] of Object.entries(counted.muscles)) {
    const w = weeklyOf(plan, m);
    if (w === undefined) continue;
    assert.equal(w.sets, c.sets, `${label}: ${m} counted`);
    assert.deepEqual([...w.trainedIn].sort(), c.trainedIn, `${label}: ${m} trained in`);
  }
  const ratios = R.get('balance.ratios');
  const sides = plan.weekly.sides;
  for (const [check, a, b, ra, rb] of [['pushPull', sides.push, sides.pull, ratios.pushOverPull, ratios.pullOverPush], ['kneeHip', sides.knee, sides.hip, ratios.kneeOverHip, ratios.hipOverKnee]]) {
    const want = oracleBalance(a, b, ra, rb, R.get('balance.slack'));
    const got = plan.weekly.balance[check];
    const found = [...findingsWith(plan, 'BALANCE_OUT_OF_TOLERANCE', { check }), ...findingsWith(plan, 'BALANCE_WAIVED', { check })];
    if (want === 'fail') {
      assert.ok(got === 'fail' || got === 'waived', `${label}: ${check} ${got}`);
      assert.equal(found.length, 1, `${label}: a failing ${check} carries one balance finding`);
      assert.equal(found[0].code === 'BALANCE_WAIVED', got === 'waived', `${label}: ${check} waived exactly when BALANCE_WAIVED`);
    } else {
      assert.equal(got, want, `${label}: ${check}`);
      assert.equal(found.length, 0, `${label}: a passing ${check} carries no balance finding`);
    }
  }
  const banded = Object.keys(plan.weekly.muscles ?? {}).filter((m) => isBanded(plan, m));
  // DESIGN.md 5.3: excused majors floor 0, target 0, ceiling null; excluded and minor muscles have no band (null).
  for (const [m, w] of Object.entries(plan.weekly.muscles ?? {})) {
    if (w.class === 'excused') assert.deepEqual([w.floor, w.target, w.ceiling], [0, 0, null], `${label}: excused ${m}`);
    if (w.class === 'excluded' || w.class === 'minor') assert.deepEqual([w.floor, w.target, w.ceiling], [null, null, null], `${label}: ${w.class} ${m}`);
    assert.ok(['focus', 'maintenance', 'assist', 'normal', 'excluded', 'excused', 'minor'].includes(w.class), `${label}: ${m} class ${w.class}`);
  }
  for (const m of MAJORS) {
    if (weeklyOf(plan, m)?.class === 'excluded' || profile.excludedMuscles.includes(m) || findingsWith(plan, 'MUSCLE_EXCUSED', { muscle: m }).length > 0) continue;
    if (!pool.some((e) => servesAsPrimary(e, m))) assert.fail(`${label}: ${m} has no hard-set pool entry listing it as primary but is not excused`);
  }
  for (const m of banded) {
    const w = weeklyOf(plan, m);
    const one = (code) => findingsWith(plan, code, { muscle: m }).length;
    if (findingsWith(plan, 'MUSCLE_NOT_SCHEDULED', { muscle: m }).length === 0) assert.ok(w.sets > 0, `${label}: ${m} is never at zero (C7)`);
    assert.equal(one('VOLUME_ABOVE_CEILING'), w.sets > w.ceiling ? 1 : 0, `${label}: ${m} ${w.sets} against ceiling ${w.ceiling}`);
    assert.equal(one('VOLUME_BELOW_FLOOR'), w.sets < w.floor ? 1 : 0, `${label}: ${m} ${w.sets} against floor ${w.floor}`);
    if (one('VOLUME_BELOW_TARGET') > 0) assert.ok(w.target - w.sets >= 1, `${label}: ${m} below target by at least one set (${w.sets} of ${w.target})`);
    if (w.sets < w.floor) assert.equal(one('VOLUME_BELOW_TARGET'), 0, `${label}: ${m} below its floor gets VOLUME_BELOW_FLOOR only (2.11, 6.11)`);
    if (w.sets >= w.floor && w.target - w.sets >= 1) assert.equal(one('VOLUME_BELOW_TARGET'), 1, `${label}: ${m} ${w.sets} of target ${w.target}`);
    if (nSessions >= 2) {
      const minSessions = R.get('frequency.minSessions');
      assert.equal(one('FREQUENCY_ONCE'), w.trainedIn.length < minSessions ? 1 : 0, `${label}: ${m} trained in ${w.trainedIn}`);
      const may = maySessions(plan, profile, pool, m, R);
      for (const f of findingsWith(plan, 'FREQUENCY_ONCE', { muscle: m })) {
        assert.equal(f.severity, may.length < minSessions ? 'tradeoff' : 'decision', `${label}: FREQUENCY_ONCE ${m} with ${may.length} session(s) that may train it (${may}; 2.11, C9)`);
      }
    }
  }
  if (nSessions === 1) {
    assert.equal(findingsOf(plan, 'FREQUENCY_ONCE').length, 0, `${label}: one session gives no FREQUENCY_ONCE`);
    if (banded.length > 0) assert.equal(findingsOf(plan, 'FREQUENCY_SCHEDULE_ONCE').length, 1, `${label}: one session gives one FREQUENCY_SCHEDULE_ONCE (R-06-015)`);
  }
  for (const g of R.get('volume.neglectedGroups')) {
    if (profile.optOuts.includes(g)) {
      assert.equal(findingsWith(plan, 'NEGLECTED_MISSING', { group: g }).length, 0, `${label}: opted-out ${g}`);
      continue;
    }
    const muscles = TAXONOMY.neglectedGroups.find((x) => x.id === g).muscles;
    if (muscles.some((m) => profile.excludedMuscles.includes(m) || !isBanded(plan, m))) continue;
    const direct = muscles.reduce((t, m) => t + (counted.muscles[m]?.direct ?? 0), 0);
    assert.equal(findingsWith(plan, 'NEGLECTED_MISSING', { group: g }).length, direct < R.get('volume.neglectedDirectMin') ? 1 : 0, `${label}: ${g} has ${direct} direct sets`);
  }

  // Full-body rule (2.4, 8.8, C12): every pair of sessions, the four anchors.
  const metric = plan.weekly.coverageGaps ?? [];
  assert.equal(findingsOf(plan, 'COVERAGE_GAP').length, metric.length, `${label}: coverage-gap findings equal the metric`);
  if (isFullBodyPlan(plan)) {
    const keys = plan.sessions.map((s) => s.key);
    for (const m of banded) {
      const trained = new Set(counted.muscles[m]?.trainedIn ?? []);
      if (keys.length === 1 && !trained.has(keys[0])) assert.ok(findingsWith(plan, 'COVERAGE_GAP', { muscle: m }).length > 0, `${label}: ${m} untrained in the only session`);
      for (let i = 0; i < keys.length; i += 1) {
        for (let j = i + 1; j < keys.length; j += 1) {
          const gap = !trained.has(keys[i]) && !trained.has(keys[j]);
          assert.equal(findingsWith(plan, 'COVERAGE_GAP', { muscle: m, pair: [keys[i], keys[j]] }).length, gap ? 1 : 0, `${label}: ${m} over ${keys[i]}${keys[j]}`);
        }
      }
    }
    for (const s of plan.sessions) {
      for (const [anchor, patterns] of Object.entries(SLOT_PATTERNS)) {
        const has = s.exercises.some((x) => patterns.includes(entryOf(x.entryId, db).movementPattern));
        if (!has) assert.equal(findingsWith(plan, 'PATTERN_WAIVED', { session: s.key, anchor }).length, 1, `${label}: ${s.key} ${anchor}`);
      }
    }
  }

  // Sessions: keys, counts, time (2.8, the cap), supersets (2.9, 2.10, C17), every exercise (2.2, C2, C16, C18, C19).
  const N = typeof profile.exercisesPerSession === 'number' ? profile.exercisesPerSession : null;
  const bandLevel = bandLevelOf(profile);
  const health = profile.health.flag || profile.conservative.reasons.includes('minor');
  // DESIGN.md 8.12 `medicalPrescription` (Stage 6 P6-01): a medical reason keeps every slot moderate.
  const medical = MEDICAL_REASONS.some((r) => profile.conservative.reasons.includes(r));
  const medicalFloor = R.get('rx.doubleCompound').beginner[0];
  const beginner = profile.experience.confirmed === 'beginner';
  const injuries = profile.injuries;
  const restRanges = R.get('rest.ranges');
  const strengthReps = R.get('loadReps.strengthReps');
  for (const s of plan.sessions) {
    const where = `${label} ${s.key}`;
    assert.deepEqual(s.exercises.map((x) => x.key), s.exercises.map((_, i) => `${s.key}${i}`), `${where}: keys`);
    assert.equal(plan.exerciseCount.perSession[s.key], s.exercises.length, `${where}: perSession`);
    // generator.md 2.9 step 2 (DESIGN.md 16.4 #24 (d)): only a session that cannot be made to fit reports CAP_TOO_SHORT,
    // for itself alone; every other session fits its budget, also in an infeasible plan.
    const shortHere = findingsWith(plan, 'CAP_TOO_SHORT', { session: s.key }).length > 0;
    if (shortHere) assert.ok(s.estimatedSec > plan.budget.budgetSec, `${where}: CAP_TOO_SHORT although ${s.estimatedSec} is within ${plan.budget.budgetSec}`);
    else assert.ok(s.estimatedSec <= plan.budget.budgetSec, `${where}: ${s.estimatedSec} within ${plan.budget.budgetSec}`);
    // D-081: under the health flag the estimate holds the cool-down the routine note prescribes, and still fits above.
    assert.equal(s.estimatedSec, oracleSessionSec(s, R, db, { warmupSets: profile.warmupSets === true, capMin: plan.budget.capMin, cooldown: profile.health.flag === true }), `${where}: the 2.8 time model`);
    if (N !== null) {
      const want = Math.max(N, plan.exerciseCount.smallestCount);
      if (s.exercises.length !== want) {
        const explained = plan.status === 'infeasible' || findingsWith(plan, 'COUNT_REDUCED', { session: s.key }).length === 1 || findingsWith(plan, 'MUST_INCLUDE_OVER_COUNT', { session: s.key }).length === 1;
        assert.ok(explained, `${where}: ${s.exercises.length} of ${want} exercises without COUNT_REDUCED`);
      }
    } else {
      assert.ok(s.exercises.length <= Math.max(R.get('generator.countAutoMax')[bandLevel], plan.exerciseCount.smallestCount), `${where}: "you decide" holds ${s.exercises.length} (C6)`);
    }
    // Independent review, 2026-12-09: a COUNT_REDUCED states the session's final count, a session carries at most one,
    // and a session that holds its count (the agreed one, or the engine's for "you decide") carries none unless it
    // names a dropped pinned exercise.
    const reduced = findingsWith(plan, 'COUNT_REDUCED', { session: s.key });
    assert.ok(reduced.length <= 1, `${where}: ${reduced.length} COUNT_REDUCED`);
    for (const f of reduced) {
      assert.equal(paramOf(f, 'count'), s.exercises.length, `${where}: COUNT_REDUCED says ${paramOf(f, 'count')}, the session holds ${s.exercises.length}`);
      const full = N !== null ? Math.max(N, plan.exerciseCount.smallestCount) : Math.max(R.get('generator.countAutoMax')[bandLevel], plan.exerciseCount.smallestCount);
      const pinned = Array.isArray(paramOf(f, 'pinned')) && paramOf(f, 'pinned').length > 0;
      if (!pinned) assert.ok(s.exercises.length < full, `${where}: COUNT_REDUCED on a session holding ${s.exercises.length} of ${full}`);
    }
    const groups = s.exercises.map((x) => x.supersetGroup);
    const seen = [...new Set(groups.filter((g) => g !== null))];
    assert.deepEqual(seen, seen.map((_, i) => i), `${where}: superset numbering`);
    if (profile.supersets === 'no') assert.deepEqual(seen, [], `${where}: no superset when declined`);
    for (const g of seen) {
      const idx = groups.flatMap((v, i) => (v === g ? [i] : []));
      assert.deepEqual([idx.length, idx[1] - idx[0]], [2, 1], `${where}: pair ${g} adjacent`);
      const [a, b] = idx.map((i) => s.exercises[i]);
      assert.equal(a.restSeconds, 0, `${where}: pair ${g} first member rest 0`);
      assert.ok(b.restSeconds >= R.get('superset.minRoundRestSec'), `${where}: pair ${g} round rest ${b.restSeconds}`);
      assert.ok(workingSetsOf(a) <= workingSetsOf(b), `${where}: pair ${g} the member with fewer sets first`);
      assert.equal(pairBreaks(a, b, profile, R, db), null, `${where}: pair ${g} ${a.entryId} + ${b.entryId} compatible (2.9, 6.7)`);
    }
    let total = 0;
    for (const x of s.exercises) {
      const e = entryOf(x.entryId, db);
      const at = `${where} ${x.entryId}`;
      assert.deepEqual(poolReasons(e, profile, resolution, R), [], `${at}: passed the pool`);
      assert.ok(ON_GRID(x.restSeconds) && x.restSeconds <= 300, `${at}: rest ${x.restSeconds} on the grid`);
      const n = workingSetsOf(x);
      assert.ok(n >= 2 && n <= (beginner ? 4 : 5), `${at}: ${n} sets`);
      total += n + warmupCountOf(x);
      if (x.supersetGroup === null) {
        const cls = restClassOf(x, e, R);
        assert.ok(x.restSeconds >= restRanges[cls][0] && x.restSeconds <= restRanges[cls][1], `${at}: straight rest ${x.restSeconds} inside ${cls} ${restRanges[cls]} (C16's plan-file rule)`);
        // generator.md 2.9 Relax (DESIGN.md 16.4 #24 (e)): each default-rest restoration is kept while the session still
        // fits, so a straight-set rest left below its default would not fit restored.
        if (!shortHere && x.restSeconds < x.restDefault) {
          const restored = s.estimatedSec + (x.restDefault - x.restSeconds) * (n - 1);
          assert.ok(restored > plan.budget.budgetSec, `${at}: rest ${x.restSeconds} below its default ${x.restDefault} although restoring it fits (${restored} <= ${plan.budget.budgetSec})`);
        }
      }
      const unit = timedUnitOf(x);
      for (const set of x.sets.filter((y) => y.type !== 'warmup')) {
        if (unit === 'reps') {
          const [lo, hi] = rangeOf(set.repRange);
          assert.ok(Number.isInteger(lo) && Number.isInteger(hi) && lo >= 1 && lo <= hi, `${at}: range ${lo}-${hi}`);
          assert.ok(hi <= (isSmallIsolation(e) ? R.get('loadReps.smallIsolationMaxReps') : R.get('loadReps.maxReps')), `${at}: ${hi} within C18's limit for the rep class`);
        } else {
          assert.ok(set.repRange === undefined || set.repRange === null, `${at}: a ${unit} set carries no reps (C18)`);
        }
      }
      if (x.scheme === 'top_backoff') {
        for (const r of [rangeOf(x.repRange), rangeOf(x.backoff?.repRange)].filter(Boolean)) assert.ok(r[0] >= strengthReps[0] && r[1] <= strengthReps[1], `${at}: strength range ${r}`);
      }
      if (medical) {
        assert.notEqual(x.scheme, 'top_backoff', `${at}: no top set with a medical reason (8.12)`);
        assert.ok(x.supersetGroup !== null || restClassOf(x, e, R) !== 'heavyStrength', `${at}: no heavy strength rest with a medical reason (8.12)`);
        if (unit === 'reps') {
          const cap = Math.min(e.repsCap ?? Infinity, isSmallIsolation(e) ? R.get('loadReps.smallIsolationMaxReps') : R.get('loadReps.maxReps'));
          const lowest = x.scheme === 'linear' ? Math.min(medicalFloor, cap) : Math.min(medicalFloor, cap - 1);
          for (const set of x.sets.filter((y) => y.type !== 'warmup')) {
            assert.ok(rangeOf(set.repRange)[0] >= lowest, `${at}: ${rangeOf(set.repRange)} starts below ${lowest} with a medical reason (8.12)`);
          }
        }
        if (x.rir !== null && x.rir !== undefined) assert.ok(rangeOf(x.rir)[0] >= R.get('effort.healthMinRir'), `${at}: RIR ${rangeOf(x.rir)} below ${R.get('effort.healthMinRir')} with a medical reason (8.12)`);
      }
      if (x.rir !== null && x.rir !== undefined) {
        const [rirMin, rirMax] = rangeOf(x.rir);
        assert.ok(Number.isInteger(rirMin) && Number.isInteger(rirMax) && rirMin >= 0 && rirMin <= rirMax && rirMax <= R.get('effort.rirCap'), `${at}: RIR ${rirMin}-${rirMax}`);
        if (rirMin === 0) assert.ok(e.failure.lowRisk && !beginner && !health, `${at}: a 0 lower bound needs a failure-low-risk entry, a non-beginner and no health limit (C19)`);
        const heavy = x.scheme === 'top_backoff' || x.scheme === 'linear' || e.role === 'main';
        if (heavy) assert.ok(rirMin >= R.get('effort.heavyCompoundMinRir'), `${at}: heavy compounds stay at least 1 short (C19)`);
        if (health) assert.ok(rirMin >= R.get('effort.healthMinRir'), `${at}: health limits keep RIR at least 2 (C3)`);
        for (const set of x.sets) if (set.type === 'failure') assert.ok(e.failure.lowRisk && !beginner && !health && !heavy, `${at}: a failure set (C19)`);
      } else {
        assert.equal(x.scheme, 'carry', `${at}: only carries carry no effort target`);
      }
      for (const inj of injuries) {
        const stress = e.joints[inj.region] ?? 0;
        const caution = e.cautions.find((c) => c.region === inj.region);
        if (stress >= R.get('effort.injuryExtraRir').atStress) {
          assert.ok(caution && x.modifications.includes(caution.id), `${at}: stress ${stress} at the reported ${inj.region} carries its first caution (C2)`);
          assert.ok(x.extraRir >= R.get('effort.injuryExtraRir').add, `${at}: stress ${stress} at the reported ${inj.region} adds a rep in reserve (C2)`);
        } else if (stress >= 1 && caution) {
          assert.ok(x.modifications.includes(caution.id), `${at}: stress 1 at the reported ${inj.region} carries the caution it has (2.2)`);
        }
      }
      if (ADDED_SLOT_TYPES.includes(x.slot?.type)) {
        const trainsIt = new Set([...e.muscles.primary, ...e.muscles.secondary]);
        for (const m of banded) {
          if (trainsIt.has(m)) assert.ok(weeklyOf(plan, m).sets <= weeklyOf(plan, m).ceiling, `${at}: added (${x.slot.type}) although ${m} ends above its ceiling (admission test, 2.9)`);
        }
        if (bandLevel === profile.experience.confirmed) {
          const cap = R.get('volume.sessionDirectCap')[bandLevel];
          for (const m of e.muscles.primary.filter((y) => banded.includes(y))) {
            const direct = counted.muscles[m]?.directPerSession[s.key] ?? 0;
            assert.ok(direct <= cap, `${at}: added (${x.slot.type}) although ${m} has ${direct} direct sets in ${s.key}, above sessionDirectCap ${cap} (admission test)`);
          }
        }
      }
    }
    assert.ok(total <= 150, `${where}: at most 150 sets (C13)`);
  }
}

/** A deep copy of `value` whose object keys are shuffled at every level (array order is kept: it carries meaning). */
export function shuffledKeys(value, seed) {
  let n = seed;
  const walk = (v) => {
    if (Array.isArray(v)) return v.map(walk);
    if (v === null || typeof v !== 'object') return v;
    n += 1;
    return Object.fromEntries(seededShuffle(Object.keys(v), n).map((k) => [k, walk(v[k])]));
  };
  return walk(value);
}

/** The test rules loaded by the real loader from a copy of rules-defaults.json whose object keys are deeply shuffled. */
export function rulesShuffled(seed) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gym-planner-gen-rules-'));
  try {
    const file = path.join(dir, 'rules.json');
    fs.writeFileSync(file, `${JSON.stringify(shuffledKeys(RULES_RAW, seed), null, 2)}\n`, 'utf8');
    return loadRules({ root: REPO }, { file });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** data/taxonomy.json loaded by the real loader from a copy whose object keys are deeply shuffled. */
export function taxonomyShuffled(seed) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gym-planner-gen-tax-'));
  try {
    fs.mkdirSync(path.join(root, 'data'), { recursive: true });
    const raw = readJsonFile(path.join(REPO, 'data', 'taxonomy.json'));
    fs.writeFileSync(path.join(root, 'data', 'taxonomy.json'), `${JSON.stringify(shuffledKeys(raw, seed), null, 2)}\n`, 'utf8');
    return loadTaxonomy({ root });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

/**
 * A toy entry for what the Appendix A fixture lacks: a deep copy of fixture entry `fromId` with a new id, Hevy template
 * id and title, then `change(entry)` applied. Toy ids and template ids are synthetic test inputs, never database claims.
 */
export function toyEntry(fromId, { id, templateId, title, type }, change = () => {}) {
  const base = FIXTURE_ENTRIES.find((e) => e.id === fromId);
  if (!base) throw new Error(`test setup: no fixture entry ${fromId}`);
  const e = structuredClone(base);
  Object.assign(e, { id, name: title });
  Object.assign(e.hevy, { templateId, title, type: type ?? e.hevy.type, aliases: [], reviewOk: [] });
  e.swaps = [];
  change(e);
  return e;
}

// ---------------------------------------------------------------------------------------------------------------
// Drafts (DESIGN.md 8.16): starting-load results in the [STR 4.2] shape and assembleDraft with the default grids

const LOAD_CLASSES = ['barbell', 'ez_bar', 'plate_loaded', 'dumbbell', 'kettlebell', 'machine', 'added_load', 'assistance', 'plate_held'];
/** The Grid per load class in `unit` (engine/load/grid.mjs gridFor with the rules' default grids). */
export const gridsIn = (unit) => Object.fromEntries([...LOAD_CLASSES.map((c) => [c, gridFor(c, unit, null, RULES)]), ['none', null]]);
export const GRIDS_KG = gridsIn('kg');
const EN_FILE = path.join(REPO, 'data', 'notes', 'en.json');
export const PHRASEBOOK = fs.existsSync(EN_FILE) ? readJsonFile(EN_FILE) : null;

/** A starting-load result of [STR 4.2] for one baseline exercise: empty (no_history) or a load in kg. */
export function loadResult(x, kg = null) {
  const [lo, hi] = (x.templateType === 'duration' ? rangeOf(x.durationSec) : rangeOf(x.repRange)) ?? [null, null];
  const rir = rangeOf(x.rir) ?? [2, 3];
  const instruction = kg !== null ? null : lo === null ? { kind: 'find_working_weight', reps: null, rir: null } : { kind: 'find_working_weight', reps: Math.floor((lo + hi) / 2), rir: rir[1] };
  const start = {
    weightKg: kg,
    display: kg === null ? null : { value: kg, unit: 'kg', field: 'load', routineValue: kg },
    target: { anchorReps: lo, rir: rir[1] },
    rawDisplay: kg,
    targetDisplay: kg,
    lossPct: kg === null ? null : 0,
    margins: kg === null ? [] : [{ kind: 'calibration', pct: 5 }],
    expectedReps: kg === null ? null : hi,
    fit: kg === null ? null : 'in_range',
    nextUp: null,
    experienceUsed: 'beginner',
    experienceNote: null,
    confidence: kg === null ? 'low' : 'high',
    confidenceReasons: [],
    flags: [],
    noteInstruction: instruction,
    hint: null,
  };
  return {
    key: x.key,
    templateId: x.templateId,
    status: kg === null ? 'no_history' : 'ok',
    strength: kg === null ? null : { kind: 'load', source: 'own_history', e1rmKg: kg * 1.3, e1rmAtLastSessionKg: kg * 1.3, display: { unit: 'kg', e1rm: kg * 1.3 }, flags: [] },
    start,
  };
}

/** assembleDraft (DESIGN.md 4.11) on a generate() result, every exercise without history unless `loads` gives one. */
export function draftOf(out, { loads = null, grids = GRIDS_KG, phrasebook = PHRASEBOOK } = {}) {
  const results = loads ?? out.plan.sessions.flatMap((s) => s.exercises.map((x) => loadResult(x)));
  return fn('assembleDraft')({ baseline: out.plan, loads: results, profile: out.profile, db: out.db, rules: out.rules, taxonomy: out.taxonomy ?? TAXONOMY, grids, phrasebook, asOf: AS_OF });
}

/**
 * Registers one test per profile (generator.md 6.16, test list items 36 and 39): generatePlan never crashes, every
 * invariant of checkPlanInvariants holds, and every `ok` plan, assembled into a draft, passes the shared validator and
 * is stamped (an assembly that throws GENERATOR_SELF_CHECK fails the test with that error).
 */
export function registerProfiles(title, profiles) {
  describe(title, () => {
    for (const o of profiles) {
      test(JSON.stringify(o), () => {
        const out = generate(o, { db: DB });
        checkPlanInvariants(o, out);
        if (out.plan.status !== 'ok') return;
        const draft = draftOf(out);
        assert.deepEqual(draft.draft.validation.blocking, [], 'the shared validator passes on every ok output (item 39)');
        assert.equal(draft.draft.validation.passed, true);
        assert.equal(deepValues(draft, 'planSha256').length, 1, 'a passing draft is stamped');
      });
    }
  });
}

// ---------------------------------------------------------------------------------------------------------------
// The harness's own checks: they run only when node runs this file.

const IS_MAIN = (() => {
  try {
    return typeof process.argv[1] === 'string' && fs.realpathSync(path.resolve(process.argv[1])) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
})();

/** generator.md Appendix A, transcribed: id, Hevy id, type, pattern, primary, secondary, tier hyp/str, joints > 0. */
const APPENDIX_A = [
  ['squat_bb', 'D04AC939', 'weight_reps', 'squat', 'quads', 'glutes adductors', 'upper top', 'knee 2 hip 2 lower_back 2'],
  ['leg_press', 'C7973E0E', 'weight_reps', 'squat', 'quads', 'glutes adductors', 'top middle', 'knee 2 hip 1'],
  ['goblet_squat', '3D0C7C75', 'weight_reps', 'squat', 'quads', 'glutes adductors', 'middle lower', 'knee 2 hip 1'],
  ['hack_squat', '1E42FD5F', 'weight_reps', 'squat', 'quads', 'glutes', 'top middle', 'knee 3'],
  ['bss_db', 'B5D3A742', 'weight_reps', 'single_leg', 'quads glutes', 'adductors', 'top middle', 'knee 2 hip 1'],
  ['reverse_lunge_db', 'FFDA283B', 'weight_reps', 'single_leg', 'quads glutes', 'adductors', 'upper lower', 'knee 1 hip 1'],
  ['rdl_bb', '2B4B7310', 'weight_reps', 'hinge', 'hamstrings', 'glutes erectors adductors', 'top upper', 'lower_back 2 hip 1'],
  ['rdl_db', '72CFFAD5', 'weight_reps', 'hinge', 'hamstrings', 'glutes erectors adductors', 'upper middle', 'lower_back 2 hip 1'],
  ['deadlift_bb', 'C6272009', 'weight_reps', 'hinge', 'glutes hamstrings', 'quads erectors upper_back traps forearms adductors', 'middle top', 'lower_back 3 hip 2 knee 1'],
  ['hip_thrust_bb', 'D57C2EC7', 'weight_reps', 'bridge', 'glutes', 'hamstrings adductors', 'top middle', 'hip 1'],
  ['glute_bridge', 'CDA23948', 'reps_only', 'bridge', 'glutes', 'hamstrings', 'lower lower', ''],
  ['bench_bb', '79D0BB3A', 'weight_reps', 'push_horizontal', 'chest', 'triceps front_delts', 'upper top', 'shoulder 2 elbow 1 wrist 1'],
  ['close_grip_bench', '35B51B87', 'weight_reps', 'push_horizontal', 'chest triceps', 'front_delts', 'middle upper', 'shoulder 1 elbow 2 wrist 1'],
  ['bench_db', '3601968B', 'weight_reps', 'push_horizontal', 'chest', 'triceps front_delts', 'upper middle', 'shoulder 1 elbow 1'],
  ['incline_db', '07B38369', 'weight_reps', 'push_horizontal', 'chest', 'front_delts triceps', 'top middle', 'shoulder 1 elbow 1'],
  ['push_up', '392887AA', 'reps_only', 'push_horizontal', 'chest', 'triceps front_delts', 'middle lower', 'shoulder 1 wrist 2'],
  ['chest_press_m', '7EB3F7C3', 'weight_reps', 'push_horizontal', 'chest', 'triceps front_delts', 'upper lower', 'shoulder 1'],
  ['ohp_bb', '7B8D84E8', 'weight_reps', 'push_vertical', 'front_delts', 'side_delts triceps', 'middle top', 'shoulder 3 lower_back 1'],
  ['ohp_db', '9930DF71', 'weight_reps', 'push_vertical', 'front_delts', 'side_delts triceps', 'upper middle', 'shoulder 2'],
  ['cable_row', 'F1D60854', 'weight_reps', 'pull_horizontal', 'upper_back lats', 'rear_delts biceps', 'upper middle', 'elbow 1'],
  ['cs_row_db', '914F3A96', 'weight_reps', 'pull_horizontal', 'upper_back', 'lats rear_delts biceps', 'top middle', 'elbow 1'],
  ['db_row', 'F1E57334', 'weight_reps', 'pull_horizontal', 'lats upper_back', 'rear_delts biceps', 'upper middle', 'lower_back 1 elbow 1'],
  ['lat_pulldown', '6A6C31A5', 'weight_reps', 'pull_vertical', 'lats', 'upper_back biceps', 'upper middle', 'shoulder 1 elbow 1'],
  ['pull_up', '1B2B1E7C', 'reps_only', 'pull_vertical', 'lats', 'upper_back biceps', 'upper upper', 'shoulder 2 elbow 1'],
  ['chin_up_assisted', 'D23C609B', 'bodyweight_assisted', 'pull_vertical', 'lats', 'biceps upper_back', 'middle lower', 'shoulder 1 elbow 1'],
  ['leg_ext', '75A4F6C4', 'weight_reps', 'knee_extension', 'quads', '', 'upper lower', 'knee 2'],
  ['leg_curl_seated', '11A123F3', 'weight_reps', 'knee_flexion', 'hamstrings', '', 'top lower', 'knee 1'],
  ['leg_curl_lying', 'B8127AD1', 'weight_reps', 'knee_flexion', 'hamstrings', '', 'upper lower', 'knee 1'],
  ['chest_fly_m', '78683336', 'weight_reps', 'shoulder_horizontal_adduction', 'chest', '', 'upper lower', 'shoulder 1'],
  ['cable_fly', '651F844C', 'weight_reps', 'shoulder_horizontal_adduction', 'chest', '', 'upper lower', 'shoulder 1'],
  ['lat_raise_db', '422B08F1', 'weight_reps', 'shoulder_abduction', 'side_delts', '', 'upper lower', 'shoulder 1'],
  ['lat_raise_cable', 'BE289E45', 'weight_reps', 'shoulder_abduction', 'side_delts', '', 'top lower', 'shoulder 1'],
  ['face_pull', 'BE640BA0', 'weight_reps', 'shoulder_horizontal_abduction', 'rear_delts', 'upper_back', 'upper lower', ''],
  ['rear_fly_db', 'E5988A0A', 'weight_reps', 'shoulder_horizontal_abduction', 'rear_delts', 'upper_back', 'upper lower', 'shoulder 1'],
  ['calf_machine', 'E05C2C38', 'weight_reps', 'plantar_flexion', 'calves', '', 'upper lower', 'ankle 1'],
  ['calf_db', '6DA40660', 'weight_reps', 'plantar_flexion', 'calves', '', 'middle lower', 'ankle 1'],
  ['curl_db', '37FCC2BB', 'weight_reps', 'elbow_flexion', 'biceps', '', 'upper lower', 'elbow 1'],
  ['hammer_curl', '7E3BC8B6', 'weight_reps', 'elbow_flexion', 'biceps', 'forearms', 'middle lower', 'elbow 1'],
  ['pushdown_rope', '94B7239B', 'weight_reps', 'elbow_extension', 'triceps', '', 'upper lower', 'elbow 1'],
  ['skull_db', '68F8A292', 'weight_reps', 'elbow_extension', 'triceps', '', 'upper lower', 'elbow 2'],
  ['oh_ext_cable', 'B5EFBF9C', 'weight_reps', 'elbow_extension', 'triceps', '', 'top lower', 'elbow 2 shoulder 1'],
  ['cable_crunch', '23A48484', 'weight_reps', 'trunk_flexion', 'abs', '', 'upper lower', 'lower_back 1'],
  ['dead_bug', 'D8911FC4', 'reps_only', 'trunk_bracing', 'abs', '', 'middle lower', ''],
  ['plank', 'C6C9B8A0', 'duration', 'trunk_bracing', 'abs', '', 'lower lower', 'lower_back 1'],
];
/** Appendix A's setup, skill, stability and fatigue columns (1-3) and its flags. */
const APPENDIX_A_PRACTICAL = {
  squat_bb: ['high', 2, 2, 3, 'main squat'], leg_press: ['medium', 1, 3, 2, 'flr station'], goblet_squat: ['low', 1, 2, 2, 'portable'],
  hack_squat: ['medium', 1, 3, 2, 'station'], bss_db: ['low', 2, 1, 2, 'portable uni'], reverse_lunge_db: ['low', 2, 1, 2, 'portable uni'],
  rdl_bb: ['high', 2, 2, 3, 'main'], rdl_db: ['low', 2, 2, 2, 'portable'], deadlift_bb: ['high', 3, 2, 3, 'main deadlift'],
  hip_thrust_bb: ['high', 1, 3, 2, ''], glute_bridge: ['low', 1, 3, 1, 'portable'], bench_bb: ['high', 2, 2, 2, 'main bench_press'],
  close_grip_bench: ['high', 2, 2, 2, 'bench_press'], bench_db: ['low', 1, 2, 2, 'portable'], incline_db: ['low', 1, 2, 2, 'portable'],
  push_up: ['low', 1, 2, 1, 'portable'], chest_press_m: ['medium', 1, 3, 1, 'flr station'], ohp_bb: ['high', 2, 2, 2, 'main overhead_press'],
  ohp_db: ['low', 1, 2, 2, 'portable'], cable_row: ['medium', 1, 3, 1, 'flr station'], cs_row_db: ['low', 1, 3, 1, 'portable'],
  db_row: ['low', 1, 2, 1, 'portable uni'], lat_pulldown: ['medium', 1, 3, 1, 'flr station'], pull_up: ['low', 2, 2, 2, ''],
  chin_up_assisted: ['medium', 1, 3, 1, 'station'], leg_ext: ['medium', 1, 3, 1, 'flr station'], leg_curl_seated: ['medium', 1, 3, 1, 'flr station'],
  leg_curl_lying: ['medium', 1, 3, 1, 'flr station'], chest_fly_m: ['medium', 1, 3, 1, 'flr station'], cable_fly: ['low', 1, 2, 1, 'flr station'],
  lat_raise_db: ['low', 1, 2, 1, 'flr portable'], lat_raise_cable: ['low', 1, 3, 1, 'flr station uni'], face_pull: ['low', 1, 3, 1, 'flr station'],
  rear_fly_db: ['low', 1, 2, 1, 'flr portable'], calf_machine: ['medium', 1, 3, 1, 'flr station'], calf_db: ['low', 1, 2, 1, 'flr portable'],
  curl_db: ['low', 1, 2, 1, 'flr portable'], hammer_curl: ['low', 1, 2, 1, 'flr portable'], pushdown_rope: ['low', 1, 3, 1, 'flr station'],
  skull_db: ['low', 1, 2, 1, 'portable'], oh_ext_cable: ['low', 1, 3, 1, 'flr station'], cable_crunch: ['low', 1, 2, 1, 'flr station'],
  dead_bug: ['low', 1, 3, 1, 'portable'], plank: ['low', 1, 2, 1, 'portable'],
};
const SKILL_WORD = { 1: 'low', 2: 'moderate', 3: 'high' };
const LEVEL_WORD = { 1: 'low', 2: 'medium', 3: 'high' };
const words = (s) => (s === '' ? [] : s.split(' '));

if (IS_MAIN) {
  describe('generator-fixture.json is generator.md Appendix A in the DESIGN.md 6a entry format', () => {
    test('it holds exactly the 44 Appendix A entries, with their Hevy ids, types, patterns, muscles, tiers and joint stress', () => {
      assert.equal(FIXTURE_ENTRIES.length, 44);
      assert.deepEqual(FIXTURE_ENTRIES.map((e) => e.id).sort(compareIds), APPENDIX_A.map((r) => r[0]).sort(compareIds));
      for (const [id, templateId, type, pattern, primary, secondary, tiers, joints] of APPENDIX_A) {
        const e = entryOf(id);
        assert.equal(e.hevy.templateId, templateId, id);
        assert.equal(e.hevy.type, type, id);
        assert.equal(e.movementPattern, pattern, id);
        assert.deepEqual(e.muscles.primary, words(primary), id);
        assert.deepEqual(e.muscles.secondary, words(secondary), id);
        assert.deepEqual([e.tiers.hypertrophy.tier, e.tiers.strength.tier], words(tiers), id);
        const nonZero = Object.entries(e.joints).filter(([, v]) => v > 0).flat().map(String);
        assert.deepEqual(nonZero.sort(), words(joints).sort(), `${id} joints`);
      }
    });

    test('setup, skill, stability, fatigue, role, family, failure-low-risk, portable and unilateral follow Appendix A', () => {
      for (const [id, [setup, skill, stab, fatigue, flags]] of Object.entries(APPENDIX_A_PRACTICAL)) {
        const e = entryOf(id);
        const f = words(flags);
        assert.equal(e.setup, setup, id);
        assert.equal(e.skill, SKILL_WORD[skill], id);
        assert.equal(e.stability, LEVEL_WORD[stab], id);
        assert.equal(e.fatigue, LEVEL_WORD[fatigue], id);
        assert.equal(e.role, f.includes('main') ? 'main' : 'accessory', id);
        assert.equal(e.failure.lowRisk, f.includes('flr'), id);
        assert.equal(e.portable, f.includes('portable'), id);
        assert.equal(e.unilateral, f.includes('uni'), id);
        assert.equal(e.station !== null, f.includes('station'), id);
        const family = f.find((w) => ['squat', 'deadlift', 'bench_press', 'overhead_press'].includes(w)) ?? null;
        assert.equal(e.liftFamily, family, id);
      }
      assert.deepEqual(entryOf('bench_bb').assistance, ['triceps']);
      assert.equal(entryOf('bench_bb').cautions[0].id, 'moderate_grip_controlled_lowering');
      assert.equal(entryOf('squat_bb').cautions.find((c) => c.region === 'knee').id, 'limit_depth_pain_free');
      assert.equal(entryOf('rdl_bb').cautions.find((c) => c.region === 'lower_back').id, 'neutral_spine_reduced_range');
    });

    test('every entry passes schemas/exercise.schema.json and uses taxonomy ids only', () => {
      const schema = loadSchema('exercise');
      const tags = new Set(TAXONOMY.movementTags.map((t) => t.id));
      for (const e of FIXTURE_ENTRIES) {
        assert.deepEqual(validateJson(schema, e, { rootPath: e.id }), [], e.id);
        const pattern = TAXONOMY.pattern(e.movementPattern);
        assert.ok(pattern, `${e.id} pattern`);
        for (const m of e.muscles.primary) assert.ok(pattern.allowedPrimary.includes(m), `${e.id}: ${m} allowed as a primary of ${pattern.id}`);
        for (const m of [...e.muscles.primary, ...e.muscles.secondary]) assert.ok(TAXONOMY.muscle(m), `${e.id}: muscle ${m}`);
        for (const item of e.equipment.requires.flat()) assert.ok(TAXONOMY.item(item), `${e.id}: item ${item}`);
        for (const t of e.tags) assert.ok(tags.has(t), `${e.id}: tag ${t}`);
        if (e.liftFamily !== null) assert.equal(TAXONOMY.liftFamilies[e.liftFamily], e.movementPattern, `${e.id}: family`);
        for (const [region, stress] of Object.entries(e.joints)) {
          if (stress >= 2) assert.ok(e.cautions.some((c) => c.region === region), `${e.id}: a caution at ${region} (V3)`);
        }
      }
    });

    test('the real database loader reads it (manifest, slices, schema and content hash) and indexes it like makeDb', () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), 'gym-planner-gen-db-'));
      try {
        const dir = path.join(root, 'data', 'exercises');
        fs.mkdirSync(dir, { recursive: true });
        const sorted = [...FIXTURE_ENTRIES].sort((a, b) => compareIds(a.id, b.id));
        const hash = contentHash(sorted);
        const manifest = {
          schemaVersion: 1,
          databaseVersion: '1.0.0',
          contentHash: hash,
          taxonomyVersion: TAXONOMY.taxonomyVersion,
          registryVersion: '1.0.0',
          slices: Object.keys(SLICES),
          releases: [{ databaseVersion: '1.0.0', contentHash: hash }],
          releasedIds: sorted.map((e) => e.id),
        };
        fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest), 'utf8');
        for (const [name, patterns] of Object.entries(SLICES)) {
          const entries = sorted.filter((e) => sliceOfPattern(e.movementPattern) === name);
          fs.writeFileSync(path.join(dir, `${name}.json`), JSON.stringify({ schemaVersion: 1, slice: name, patterns, entries }), 'utf8');
        }
        const loaded = loadDatabase({ root }, TAXONOMY);
        assert.equal(loaded.hash, DB.hash);
        assert.deepEqual([...loaded.entries.keys()], [...DB.entries.keys()]);
        assert.deepEqual([...loaded.byTemplate], [...DB.byTemplate]);
      } finally {
        fs.rmSync(root, { recursive: true, force: true });
      }
    });
  });

  describe('harness inputs', () => {
    test('profiles built by makeProfile pass profile.schema.json, with 8.12 derived fields', () => {
      const p = makeProfile({ level: 'beginner', ageRange: '65_plus', injuries: [{ region: 'knee', severity: 'severe', tags: ['lunge'] }] });
      assert.deepEqual(validateJson(loadSchema('profile'), p), []);
      assert.equal(p.health.flag, true);
      assert.deepEqual(p.conservative.reasons, ['health_flag', 'older_beginner']);
      assert.equal(p.health.clearance, 'recommended');
      assert.deepEqual(makeProfile().conservative, { value: false, reasons: [] });
    });

    test('the rules fixture loads with the real loader and rulesWith keeps every other key', () => {
      assert.deepEqual(RULES.get('volume.bands'), { beginner: [6, 10], intermediate: [10, 20], advanced: [10, 20] });
      const half = rulesWith({ 'volume.bandFloorMultiplier': { large: 1, small: 0.5 } });
      assert.deepEqual(half.get('volume.bandFloorMultiplier'), { large: 1, small: 0.5 });
      assert.deepEqual(half.get('time.transitionSec'), RULES.get('time.transitionSec'));
    });

    test('the time-model oracle reproduces generator.md 6.11 session A by hand (2,520 s)', () => {
      const x = (entryId, n, lo, hi, rest, group, extra = {}) => ({
        entryId,
        templateType: entryOf(entryId).hevy.type,
        workingSets: n,
        warmupSets: 0,
        repRange: { start: lo, end: hi },
        restSeconds: rest,
        supersetGroup: group,
        ...extra,
      });
      const a = {
        key: 'A',
        exercises: [
          x('rdl_bb', 2, 8, 8, 120, null),
          x('hack_squat', 2, 8, 12, 120, null),
          x('cs_row_db', 3, 8, 12, 0, 0),
          x('chest_press_m', 4, 8, 12, 90, 0),
          x('face_pull', 4, 12, 20, 0, 1),
          x('cable_crunch', 4, 10, 15, 60, 1),
        ],
      };
      assert.equal(oracleSessionSec(a, RULES, DB, { warmupSets: true }), 2520);
      // D-062 (Stage 6 P8-03): described in the routine note instead, the note's 2 ramp sets before A's first lower
      // compound (the RDL) and its first upper one (the row) are timed like written ones: 2,520 + 4 x 90.
      assert.deepEqual(oracleDescribedRamps(a, false), [2, 0, 2, 0, 0, 0]);
      assert.equal(oracleSessionSec(a, RULES, DB, { warmupSets: false }), 2880);
      const c = {
        key: 'C',
        exercises: [
          x('rdl_bb', 2, 8, 8, 120, null),
          x('hack_squat', 2, 8, 12, 0, 0),
          x('calf_db', 3, 12, 20, 60, 0),
          x('chest_press_m', 3, 8, 12, 0, 1),
          x('cs_row_db', 3, 8, 12, 60, 1),
          x('lat_raise_cable', 4, 12, 20, 60, null),
        ],
      };
      assert.equal(oracleSessionSec(c, RULES, DB, { warmupSets: true }), 2506);
    });

    test('the balance oracle reproduces the generator.md 6.10 table', () => {
      const [pp, pp2] = [[5, 4], [2, 1]];
      const rows = [
        [11, 14, 'pass'], [14, 25, 'pass'], [12, 8, 'fail'], [15, 12, 'pass'], [16, 12, 'fail'], [8, 6, 'pass'],
        [9, 6, 'fail'], [12, 25, 'fail'], [2, 0, 'pass'], [0, 4, 'fail'], [0, 0, 'n/a'], [7, 8, 'pass'], [6, 9, 'pass'],
        [6, 13, 'fail'], [13, 13, 'pass'],
      ];
      for (const [a, b, want] of rows) assert.equal(oracleBalance(a, b, pp, pp2), want, `${a} / ${b}`);
    });

    test('the time-model oracle times carries as 2.8 does: 6.6\'s farmer\'s walk 3 x 40 m at rest 90 is 405 s, a carry by duration 2 x 35 s is 250 s', () => {
      const walk = toyEntry('calf_db', { id: 'toy_walk_m', templateId: 'F0000001', title: 'Toy Walk Distance', type: 'short_distance_weight' }, (e) => {
        Object.assign(e, { movementPattern: 'carry', distanceCapM: 80, durationCapSec: null });
        e.muscles = { primary: ['forearms', 'traps'], secondary: ['abs'], emphasis: [] };
      });
      const hold = toyEntry('calf_db', { id: 'toy_walk_s', templateId: 'F0000002', title: 'Toy Walk Duration', type: 'weight_duration' }, (e) => {
        Object.assign(e, { movementPattern: 'carry', distanceCapM: null, durationCapSec: 75 });
        e.muscles = { primary: ['forearms', 'traps'], secondary: ['abs'], emphasis: [] };
      });
      const db = makeDb([walk, hold]);
      const session = (x) => ({ key: 'A', exercises: [{ warmupSets: 0, supersetGroup: null, restSeconds: 90, ...x }] });
      // 300 + 60 + 3 x (40 x 1 + 15) + 2 x 90 = 300 + 405; 300 + 60 + 2 x (35 + 15) + 90 = 300 + 250.
      assert.equal(oracleSessionSec(session({ entryId: 'toy_walk_m', templateType: 'short_distance_weight', workingSets: 3, distanceM: { start: 40, end: 40 } }), RULES, db, { warmupSets: false }), 705);
      assert.equal(oracleSessionSec(session({ entryId: 'toy_walk_s', templateType: 'weight_duration', workingSets: 2, durationSec: { start: 35, end: 35 } }), RULES, db, { warmupSets: false }), 550);
    });

    test('the compatibility oracle reproduces generator.md 6.7 row by row', () => {
      const x = (entryId, extra = {}) => ({ entryId, scheme: 'double', repRange: { start: 6, end: 10 }, restDefault: 150, slot: { type: 'anchor' }, ...extra });
      const beginner = makeProfile({ level: 'beginner' });
      const intermediate = makeProfile({ level: 'intermediate' });
      const rows = [
        ['bench_db', 'cs_row_db', intermediate, null], ['bench_db', 'cs_row_db', beginner, 'a beginner\'s compound pair with an unstable member'],
        ['chest_press_m', 'cs_row_db', beginner, null], ['ohp_db', 'lat_pulldown', intermediate, null],
        ['ohp_db', 'lat_pulldown', beginner, 'a beginner\'s compound pair with an unstable member'],
        ['bench_bb', 'cs_row_db', intermediate, 'database-main entry of an excluded class'], ['hip_thrust_bb', 'calf_db', intermediate, null],
        ['bench_db', 'pushdown_rope', intermediate, 'competing muscles'], ['squat_bb', 'lat_pulldown', intermediate, 'database-main entry of an excluded class'],
        ['lat_raise_db', 'face_pull', intermediate, null], ['leg_ext', 'leg_curl_seated', intermediate, 'not co-located'],
        ['oh_ext_cable', 'skull_db', intermediate, 'competing muscles'], ['incline_db', 'leg_press', intermediate, null],
        ['incline_db', 'leg_press', beginner, 'a beginner\'s compounds that are not a push and a pull'], ['curl_db', 'pushdown_rope', intermediate, null],
      ];
      for (const [a, b, profile, want] of rows) assert.equal(pairBreaks(x(a), x(b), profile), want, `${a} + ${b}, ${profile.experience.confirmed}`);
      assert.equal(pairBreaks(x('bench_bb', { scheme: 'top_backoff', repRange: { start: 3, end: 5 }, restDefault: 180 }), x('cs_row_db'), intermediate), 'strength main lift');
      const open = rulesWith({ 'superset.excludedMainClasses': [] });
      assert.equal(pairBreaks(x('bench_bb'), x('cs_row_db'), intermediate, open), null, 'excludedMainClasses empty lets the mass-only bench pair');
      assert.equal(pairBreaks(x('squat_bb'), x('lat_pulldown'), intermediate, open), 'fatigue above superset.maxFatigue');
      assert.equal(pairBreaks(x('bench_db'), x('cs_row_db'), intermediate, rulesWith({ 'superset.maxFatigue': 'low' })), 'fatigue above superset.maxFatigue');
      assert.equal(pairBreaks(x('bench_db'), x('cs_row_db'), beginner, rulesWith({ 'superset.beginnerCompoundPairs': 'push_pull_only' })), null);
    });

    test('the rest oracles: generator.md 6.6\'s snapping list, C16\'s plan-file classes and 6c\'s split rule', () => {
      const snaps = [[3, 5], [62, 60], [117, 115], [127, 120], [128, 135], [140, 135], [142.5, 135], [157, 150], [310, 300]];
      for (const [sec, want] of snaps) assert.equal(oracleSnapRest(sec), want, `snap ${sec}`);
      const x = (scheme, extra = {}) => ({ scheme, repRange: { start: 6, end: 10 }, restSeconds: 0, ...extra });
      const classes = [
        [x('top_backoff', { repRange: { start: 3, end: 5 } }), 'bench_bb', 'heavyStrength'],
        [x('linear', { repRange: { start: 5, end: 5 } }), 'squat_bb', 'heavyStrength'],
        [x('linear', { repRange: { start: 8, end: 8 } }), 'rdl_bb', 'compound'],
        [x('double', { restDefault: 180 }), 'close_grip_bench', 'compound'],
        [x('double'), 'incline_db', 'compound'],
        [x('double', { repRange: { start: 12, end: 20 } }), 'face_pull', 'isolation'],
        [x('double', { repRange: { start: 10, end: 15 } }), 'dead_bug', 'isolation'],
        [x('duration', { repRange: null, durationSec: { start: 30, end: 45 } }), 'plank', 'isolation'],
      ];
      for (const [ex, id, want] of classes) assert.equal(restClassOf(ex, entryOf(id)), want, `${id} ${ex.scheme}`);
      const split = [
        [x('double', { restSeconds: 0 }), 'cs_row_db', 120],
        [x('double', { restSeconds: 90 }), 'chest_press_m', 120],
        [x('double', { restSeconds: 128 }), 'incline_db', 135],
        [x('double', { restSeconds: 195 }), 'incline_db', 180],
        [x('double', { restSeconds: 0, repRange: { start: 12, end: 20 } }), 'face_pull', 60],
        [x('double', { restSeconds: 60, repRange: { start: 10, end: 15 } }), 'cable_crunch', 60],
        [x('top_backoff', { restSeconds: 0, repRange: { start: 3, end: 5 } }), 'bench_bb', 180],
      ];
      for (const [ex, id, want] of split) assert.equal(splitRuleRest(ex, entryOf(id)), want, `${id} rest ${ex.restSeconds}`);
    });

    test('the round-rest oracle reproduces generator.md 6.6\'s pairs (R 70, 60 at low rest, 95 for bench + row, 60 for raise + curl)', () => {
      const x = (entryId, n, lo, hi, rest) => ({ entryId, templateType: 'weight_reps', workingSets: n, warmupSets: 0, repRange: { start: lo, end: hi }, restSeconds: rest, supersetGroup: null });
      assert.equal(oracleRoundRest(x('cs_row_db', 3, 6, 10, 150), x('lat_raise_db', 3, 12, 20, 75)), 70);
      assert.equal(oracleRoundRest(x('cs_row_db', 3, 6, 10, 120), x('lat_raise_db', 3, 12, 20, 60)), 60);
      assert.equal(oracleRoundRest(x('bench_bb', 3, 6, 10, 150), x('cs_row_db', 3, 6, 10, 150)), 95);
      assert.equal(oracleRoundRest(x('lat_raise_db', 3, 12, 20, 75), x('curl_db', 3, 10, 15, 90)), 60);
    });

    test('maySessions counts the sessions whose kind allows a muscle and that a pool entry with it as primary may enter', () => {
      const plan = { sessions: [{ key: 'A', kind: 'PUSH' }, { key: 'B', kind: 'PULL' }, { key: 'C', kind: 'LEGS' }] };
      const profile = makeProfile({ level: 'intermediate', days: 3, planType: 'push_pull_legs' });
      const pool = FIXTURE_ENTRIES;
      assert.deepEqual(maySessions(plan, profile, pool, 'chest'), ['A']);
      assert.deepEqual(maySessions(plan, profile, pool, 'abs'), ['A', 'B', 'C']);
      const drillOnly = [{ ...FIXTURE_ENTRIES.find((e) => e.id === 'dead_bug'), hardSets: false }];
      assert.deepEqual(maySessions(plan, profile, drillOnly, 'abs'), [], 'a control drill opens no session to its muscle (DESIGN.md 8.2, generator.md 2.5)');
      const custom = makeProfile({ level: 'intermediate', days: 2, planType: 'custom', customSessions: [{ muscles: ['lats', 'upper_back'] }, { muscles: ['lats', 'chest'] }] });
      const twoRows = FIXTURE_ENTRIES.filter((e) => ['cable_row', 'db_row', 'bench_db'].includes(e.id));
      assert.deepEqual(maySessions({ sessions: [{ key: 'A' }, { key: 'B' }] }, custom, twoRows, 'lats'), ['A'], 'both rows need upper back, which B does not allow');
    });

    test('rulesShuffled loads the same values with every object\'s keys in another order', () => {
      const shuffled = rulesShuffled(7);
      const keys = (v) => (v !== null && typeof v === 'object' && !Array.isArray(v) ? Object.keys(v) : []);
      assert.notDeepEqual(keys(shuffled.get('split.kinds')), keys(RULES.get('split.kinds')));
      for (const key of Object.keys(RULES_RAW.parameters)) assert.equal(canonical(shuffled.get(key)), canonical(RULES.get(key)), key);
    });
  });

  describe('the package exports (DESIGN.md 4.11)', () => {
    test('every export of 4.11 is a function of engine/plan/{select,structure,allocate,layout,options,generate,assemble}.mjs', () => {
      const missing = EXPORTS_4_11.filter((name) => typeof API[name] !== 'function');
      assert.deepEqual(missing, [], `missing exports; module problems: ${JSON.stringify(API_ERRORS)}`);
    });
  });
}
