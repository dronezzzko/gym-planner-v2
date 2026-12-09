/**
 * Shared builders for the reconcile-*.test.mjs files (test package S4-13T). This file defines no tests: it is named
 * to fit the package's test-file pattern so the other reconcile test files can import it. It holds
 *
 * - fixture F of the reconciliation design (docs/design/reconciliation-and-sync.md section 6) as a plan file of
 *   DESIGN.md 6c (sessions, slots, tracks, Hevy bindings and read-back baselines);
 * - the `test/fixtures/hevy/routine-states/` series in canonical form, with a plan for its routine (E1 to E3);
 * - workout, workout-cache, ledger, exposure and decision builders (DESIGN.md 6c, 6d), the E16 fingerprint;
 * - the `reconcile` context of DESIGN.md 4.13 (`catalog` and `db` from test/fixtures/engine/reconcile-catalog.json,
 *   and the shipped taxonomy for the rest class of C16's one rule, which the split rule of [SYN 2.4] step 4 needs);
 * - accessors for the output fields the design names only by example, the question id rule of [SYN 2.3.10] computed
 *   from the design, and AskUserQuestion checks.
 *
 * reconcile-canonical.test.mjs checks these fixtures against `schemas/plan.schema.json` and the E16 test vector.
 * Expected values in the tests come from the design documents, never from running the implementation.
 */

import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { canonicalJson, contentHash, sha256Hex } from '../../engine/util/canonical.mjs';
import { validateJson } from '../../engine/util/json-schema.mjs';
import { loadTaxonomy } from '../../engine/db/load.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.join(HERE, '..', '..');

export function readRepoJson(...parts) {
  return JSON.parse(readFileSync(path.join(ROOT, ...parts), 'utf8'));
}

// ---------------------------------------------------------------------------------------------------------------
// The package under test. DESIGN.md 4.13 names four files and their exports without saying which file exports which,
// so every export is looked up across the four files.

const SYNC_FILES = ['match.mjs', 'align.mjs', 'classify.mjs', 'reconcile.mjs'];
const SYNC_EXPORTS = {};
const SYNC_PROBLEMS = [];
for (const file of SYNC_FILES) {
  try {
    const mod = await import(new URL(`../../engine/sync/${file}`, import.meta.url).href);
    for (const [name, value] of Object.entries(mod)) if (!(name in SYNC_EXPORTS)) SYNC_EXPORTS[name] = value;
  } catch (error) {
    SYNC_PROBLEMS.push(`engine/sync/${file}: ${error?.code ?? 'ERROR'} ${error?.message ?? String(error)}`);
  }
}

/**
 * One of the DESIGN.md 4.13 exports, from whichever of the four package files exports it.
 * @param {string} name
 * @returns {Function}
 */
export function syncFn(name) {
  const fn = SYNC_EXPORTS[name];
  if (typeof fn !== 'function') {
    const why = SYNC_PROBLEMS.length > 0 ? ` Import problems: ${SYNC_PROBLEMS.join(' | ')}` : '';
    throw new Error(`No module of engine/sync (${SYNC_FILES.join(', ')}) exports a function named ${name}.${why}`);
  }
  return fn;
}

/** A DESIGN.md 4.13 export that is not a function (`QUESTION_ORDER`), from whichever package file exports it. */
export function syncValue(name) {
  if (!(name in SYNC_EXPORTS)) {
    const why = SYNC_PROBLEMS.length > 0 ? ` Import problems: ${SYNC_PROBLEMS.join(' | ')}` : '';
    throw new Error(`No module of engine/sync (${SYNC_FILES.join(', ')}) exports ${name}.${why}`);
  }
  return SYNC_EXPORTS[name];
}

// ---------------------------------------------------------------------------------------------------------------
// Rules: the 6b defaults of test/fixtures/engine/rules-defaults.json, never data/rules.json.

const RAW_RULES = readRepoJson('test', 'fixtures', 'engine', 'rules-defaults.json');
export const RULES_VERSION = RAW_RULES.rulesVersion;
export const ENGINE_VERSION = '1.0.0';
export const SKEW_MS = 300_000;
export const WEIGHT_TOL_KG = 0.01;

export function makeRules(overrides = {}) {
  const values = new Map(Object.entries(RAW_RULES.parameters).map(([key, record]) => [key, record.value]));
  for (const [key, value] of Object.entries(overrides)) {
    if (!values.has(key)) throw new Error(`test override names an unknown rules key: ${key}`);
    values.set(key, value);
  }
  return Object.freeze({
    version: RULES_VERSION,
    hash: contentHash(RAW_RULES),
    get(key) {
      if (!values.has(key)) throw new Error(`rules key not defined: ${key}`);
      return structuredClone(values.get(key));
    },
    meta(key) {
      if (!values.has(key)) throw new Error(`rules key not defined: ${key}`);
      const { value: _value, ...record } = RAW_RULES.parameters[key];
      return structuredClone(record);
    },
  });
}

export const R = makeRules();

// ---------------------------------------------------------------------------------------------------------------
// Templates (Hevy's public catalog ids, D-010) and their titles.

export const T = Object.freeze({
  BENCH: '79D0BB3A',
  ROW: '55E6546F',
  INCLINE_DB: '07B38369',
  LATERAL: '422B08F1',
  CURL: '37FCC2BB',
  SQUAT: 'D04AC939',
  LEG_PRESS: 'C7973E0E',
  RDL: '2B4B7310',
  LEG_CURL: 'B8127AD1',
  LAT_PULLDOWN: '6A6C31A5',
  PULL_UP_ASSISTED: '2C37EC5E',
  LEG_EXTENSION: '75A4F6C4',
  TRICEPS_ROPE: '94B7239B',
  HACK_SQUAT: '1E42FD5F',
  TRICEPS_PUSHDOWN: '93A552C6',
  CHEST_PRESS: '7EB3F7C3',
  FACE_PULL: 'BE640BA0',
  RUNNING: 'AC1BB830',
  SEATED_LEG_CURL: '11A123F3',
  DUMBBELL_ROW: 'F1E57334',
  PLANK: 'C6C9B8A0',
});

export const TITLES = Object.freeze({
  [T.BENCH]: 'Bench Press (Barbell)',
  [T.ROW]: 'Bent Over Row (Barbell)',
  [T.INCLINE_DB]: 'Incline Bench Press (Dumbbell)',
  [T.LATERAL]: 'Lateral Raise (Dumbbell)',
  [T.CURL]: 'Bicep Curl (Dumbbell)',
  [T.SQUAT]: 'Squat (Barbell)',
  [T.LEG_PRESS]: 'Leg Press (Machine)',
  [T.RDL]: 'Romanian Deadlift (Barbell)',
  [T.LEG_CURL]: 'Lying Leg Curl (Machine)',
  [T.LAT_PULLDOWN]: 'Lat Pulldown (Cable)',
  [T.PULL_UP_ASSISTED]: 'Pull Up (Assisted)',
  [T.LEG_EXTENSION]: 'Leg Extension (Machine)',
  [T.TRICEPS_ROPE]: 'Triceps Rope Pushdown',
  [T.HACK_SQUAT]: 'Hack Squat (Machine)',
  [T.TRICEPS_PUSHDOWN]: 'Triceps Pushdown',
  [T.CHEST_PRESS]: 'Chest Press (Machine)',
  [T.FACE_PULL]: 'Face Pull',
  [T.RUNNING]: 'Running',
  [T.SEATED_LEG_CURL]: 'Seated Leg Curl (Machine)',
  [T.DUMBBELL_ROW]: 'Dumbbell Row',
  [T.PLANK]: 'Plank',
});

// ---------------------------------------------------------------------------------------------------------------
// Small utilities.

export function iso(value) {
  return new Date(value).toISOString();
}

export function addMs(isoText, ms) {
  return new Date(new Date(isoText).getTime() + ms).toISOString();
}

export function deepFreeze(value) {
  if (value === null || typeof value !== 'object' || Object.isFrozen(value)) return value;
  if (value instanceof Map) {
    for (const [k, v] of value) {
      deepFreeze(k);
      deepFreeze(v);
    }
  }
  for (const item of Object.values(value)) deepFreeze(item);
  return Object.freeze(value);
}

/**
 * Runs `fn` with the clock and Math.random made to throw, for the "never use the clock" rule of DESIGN.md 4.13.
 * `new Date(text)` still works: parsing a given timestamp is not reading the clock.
 */
export function withNoClock(fn) {
  const RealDate = globalThis.Date;
  const realRandom = Math.random;
  class GuardedDate extends RealDate {
    constructor(...args) {
      if (args.length === 0) throw new Error('the clock was read (new Date() without arguments)');
      super(...args);
    }

    static now() {
      throw new Error('the clock was read (Date.now())');
    }
  }
  globalThis.Date = GuardedDate;
  Math.random = () => {
    throw new Error('Math.random was called');
  };
  try {
    return fn();
  } finally {
    globalThis.Date = RealDate;
    Math.random = realRandom;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Canonical routine sets (NRoutine, schemas/plan.schema.json $defs/nRoutine) and workouts (NWorkout, DESIGN.md 6d).

/** A canonical routine set: `range` is `[start, end]` or null. */
export function nset(type, weightKg, reps, range, extra = {}) {
  return {
    type,
    weightKg,
    reps,
    repRange: range ? { start: range[0], end: range[1] } : null,
    durationSeconds: null,
    distanceMeters: null,
    ...extra,
  };
}

/** A logged workout set. */
export function ws(weightKg, reps, opts = {}) {
  return {
    type: opts.type ?? 'normal',
    weightKg,
    reps,
    durationSeconds: opts.durationSeconds ?? null,
    distanceMeters: opts.distanceMeters ?? null,
    rpe: opts.rpe ?? null,
    customMetric: null,
  };
}

/** A logged workout exercise: `sets` are `ws()` sets or `[weightKg, reps, rpe?]` triples. */
export function wx(templateId, sets, supersetId = null) {
  return {
    templateId,
    supersetId,
    sets: sets.map((s) => (Array.isArray(s) ? ws(s[0], s[1], { rpe: s[2] ?? null }) : s)),
  };
}

/** An NWorkout (DESIGN.md 6d). */
export function workout({ id, routineId = null, start, created, end, updated, exercises }) {
  return {
    id,
    routineId,
    startTime: iso(start),
    endTime: iso(end ?? addMs(iso(start), 3_600_000)),
    createdAt: iso(created),
    updatedAt: iso(updated ?? created),
    exercises: exercises.map((e, i) => ({
      index: i,
      templateId: e.templateId,
      title: TITLES[e.templateId] ?? `Template ${e.templateId}`,
      supersetId: e.supersetId ?? null,
      sets: e.sets.map((s, j) => ({ index: j, ...s })),
    })),
  };
}

/** The workout fingerprint of the reconciliation design 2.3.1 (checked against E16 in reconcile-canonical). */
export function fingerprintOf(w) {
  const view = {
    routineId: w.routineId,
    startTime: w.startTime,
    endTime: w.endTime,
    exercises: w.exercises.map((e) => ({
      templateId: e.templateId,
      supersetId: e.supersetId,
      sets: e.sets.map((s) => ({
        type: s.type,
        weightKg: s.weightKg,
        reps: s.reps,
        durationSeconds: s.durationSeconds,
        distanceMeters: s.distanceMeters,
        rpe: s.rpe,
        customMetric: s.customMetric,
      })),
    })),
  };
  return sha256Hex(canonicalJson(view));
}

/** A live cache entry; `previous` are earlier bodies, newest first. */
export function live(body, previous = []) {
  return {
    fingerprint: fingerprintOf(body),
    deleted: null,
    body,
    previous: previous.map((b) => ({ fingerprint: fingerprintOf(b), body: b })),
  };
}

/** A tombstone; a never-seen id has no body (the reconciliation design 2.2 step 3). */
export function tombstone(body, at, source = 'feed') {
  return {
    fingerprint: body ? fingerprintOf(body) : null,
    deleted: { at, source },
    body: body ?? null,
    previous: [],
  };
}

/** A WorkoutCache (DESIGN.md 6d) holding the given entries. */
export function workoutCache(entries = {}) {
  const knownIds = Object.entries(entries)
    .filter(([, entry]) => entry.deleted === null)
    .map(([id]) => id)
    .sort();
  return {
    schema: 'workout-cache/1',
    since: '2026-11-14T10:00:00Z',
    lastFullPullAt: '2026-11-21T10:00:00.000Z',
    knownIds,
    workouts: entries,
  };
}

/** Cache entries keyed by workout id from a list of live bodies. */
export function liveEntries(...bodies) {
  return Object.fromEntries(bodies.map((b) => [b.id, live(b)]));
}

// ---------------------------------------------------------------------------------------------------------------
// Raw Hevy routines (the GET body's `routine`), for the routine reads that `reconcile` receives.

/** The Hevy GET form of a canonical routine; the routine-level `notes` key is present only when readable. */
export function toRawRoutine(nr, routineId) {
  const routine = {
    id: routineId,
    title: nr.title,
    folder_id: nr.folderId,
    updated_at: nr.updatedAt,
    created_at: '2026-11-21T10:00:04.000Z',
    exercises: nr.exercises.map((e, i) => ({
      index: i,
      title: TITLES[e.templateId] ?? `Template ${e.templateId}`,
      notes: e.note,
      exercise_template_id: e.templateId,
      superset_id: e.supersetId,
      sets: e.sets.map((s, j) => {
        const raw = {
          index: j,
          type: s.type,
          weight_kg: s.weightKg,
          reps: s.reps,
          distance_meters: s.distanceMeters,
          duration_seconds: s.durationSeconds,
          custom_metric: null,
        };
        if (s.repRange !== null) raw.rep_range = { start: s.repRange.start, end: s.repRange.end };
        return raw;
      }),
      rest_seconds: e.restSeconds,
    })),
  };
  if (nr.note.readable) routine.notes = nr.note.text;
  return routine;
}

export function presentRead(nr, routineId) {
  return { status: 'present', routine: toRawRoutine(nr, routineId) };
}

export function deletedRead() {
  return { status: 'deleted', routine: null };
}

// ---------------------------------------------------------------------------------------------------------------
// Test-side canonicalisation of the raw routine-states fixtures (the reconciliation design 2.3.1), used only to
// prepare inputs; reconcile-canonical checks its output on hand-read values.

function byIndex(list) {
  return list
    .map((item, position) => [item, position])
    .sort((p, q) => (p[0].index ?? p[1]) - (q[0].index ?? q[1]) || p[1] - q[1])
    .map(([item]) => item);
}

function normText(text) {
  if (text === null || text === undefined) return null;
  const lines = String(text)
    .normalize('NFC')
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map((line) => line.replace(/[ \t]+$/, ''));
  const joined = lines.join('\n').trim();
  return joined === '' ? null : joined;
}

function intOrNull(value) {
  return value === null || value === undefined ? null : Math.round(value);
}

function numOrNull(value) {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function supersetLabeller() {
  const labels = new Map();
  return (raw) => {
    if (raw === null || raw === undefined) return null;
    if (!labels.has(raw)) labels.set(raw, labels.size);
    return labels.get(raw);
  };
}

export function canonRoutineForTest(raw, trackKeys = null) {
  const label = supersetLabeller();
  const exercises = byIndex(raw.exercises);
  return {
    title: raw.title.normalize('NFC').trim(),
    folderId: raw.folder_id ?? null,
    note: Object.hasOwn(raw, 'notes') ? { readable: true, text: normText(raw.notes) } : { readable: false },
    updatedAt: iso(raw.updated_at),
    exercises: exercises.map((e, i) => ({
      templateId: e.exercise_template_id,
      trackKey: trackKeys ? trackKeys[i] : null,
      supersetId: label(e.superset_id ?? e.supersets_id ?? null),
      restSeconds: Math.round(e.rest_seconds ?? 0),
      note: normText(e.notes),
      sets: byIndex(e.sets).map((s) => ({
        type: s.type,
        weightKg: numOrNull(s.weight_kg),
        reps: intOrNull(s.reps),
        repRange:
          s.rep_range && s.rep_range.start !== null && s.rep_range.start !== undefined
            ? { start: Math.round(s.rep_range.start), end: intOrNull(s.rep_range.end) }
            : null,
        durationSeconds: intOrNull(s.duration_seconds),
        distanceMeters: intOrNull(s.distance_meters),
      })),
    })),
  };
}

export function canonWorkoutForTest(raw) {
  const label = supersetLabeller();
  return {
    id: raw.id,
    routineId: raw.routine_id ?? null,
    startTime: iso(raw.start_time),
    endTime: iso(raw.end_time),
    createdAt: iso(raw.created_at),
    updatedAt: iso(raw.updated_at),
    exercises: byIndex(raw.exercises).map((e, i) => ({
      index: i,
      templateId: e.exercise_template_id,
      title: e.title,
      supersetId: label(e.superset_id ?? e.supersets_id ?? null),
      sets: byIndex(e.sets).map((s, j) => ({
        index: j,
        type: s.type,
        weightKg: numOrNull(s.weight_kg),
        reps: intOrNull(s.reps),
        durationSeconds: intOrNull(s.duration_seconds),
        distanceMeters: intOrNull(s.distance_meters),
        rpe: numOrNull(s.rpe),
        customMetric: numOrNull(s.custom_metric),
      })),
    })),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Plan-file builders (DESIGN.md 6c; schemas/plan.schema.json).

const HASH = (label) => contentHash({ label });

function restText(seconds) {
  if (seconds >= 60 && seconds % 60 === 0) return `${seconds / 60} min`;
  if (seconds > 60) return `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
  return `${seconds} s`;
}

export const STOP_LINE = 'STOP: sharp or worsening pain -> stop and use the swap.';

/** The generated note lines of a slot: DO, HOW, PROGRESS, SWAP, and STOP on the first exercise of a routine. */
export function noteLinesFor(spec, withStop) {
  const [lo, hi] = spec.range;
  const lines = {
    DO: `DO: ${spec.sets} x ${lo === hi ? lo : `${lo}-${hi}`}, stop 1-2 reps before failure. Rest ${restText(spec.rest)}.`,
    HOW: `HOW: ${spec.how ?? 'Brace, control the way down, full range.'}`,
    PROGRESS: `PROGRESS: all sets at ${hi} -> add ${spec.stepKg} kg, restart at ${lo}.`,
    SWAP: `SWAP: ${spec.swap ?? 'Chest Press (Machine)'}`,
  };
  if (withStop) lines.STOP = STOP_LINE;
  return lines;
}

export function noteText(lines) {
  return ['DO', 'HOW', 'PROGRESS', 'SWAP', 'STOP']
    .filter((label) => lines[label] !== undefined)
    .map((label) => lines[label])
    .join('\n');
}

export function makeTrack({ trackId, slots, entryId, templateId, templateType, unit = 'kg', loadC, sets, range, stepC, baseC = 0, method = 'double', repsCap = 15, counters = {}, lastExposureAt = null }) {
  return {
    trackId,
    slots,
    entryId,
    templateId,
    templateType,
    unit,
    method,
    role: 'main',
    unilateral: false,
    confidence: 'high',
    state: 'PROGRESSING',
    stateSince: 1,
    base: { sets, repRange: range, effort: { rirMin: 1, rirMax: 2 } },
    rx: { load: loadC, sets, repRange: range, target: range[0], effort: { rirMin: 1, rirMax: 2 }, topSet: null, backoff: null },
    grid: { kind: 'linear', unit, base: baseC, step: stepC, max: null },
    repsCap,
    ceiling: null,
    reentryAt: null,
    counters: {
      belowStreak: 0,
      lighterStreak: 0,
      failStreak: 0,
      resets: 0,
      noProgress: 0,
      noProgressSince: null,
      placeholderStreak: 0,
      skipStreak: 0,
      calibrationRuns: 0,
      loadDowns: [],
      ...counters,
    },
    blockBest: null,
    e1rmRecent: [],
    lastAnchor: loadC,
    lastExposureAt,
    pending: null,
    snooze: null,
    remediesTried: [],
  };
}

/**
 * A slot of DESIGN.md 6c. `restSource` and `supersetSource` default to `plan` (the generator laid the plan out); a
 * test of a value the user set in an earlier run passes `user`.
 */
export function makeSlot({ key, entryId, templateId, templateType, trackId, rest, ss = null, warmups = [], restSource = 'plan', supersetSource = 'plan', method = 'double' }) {
  return {
    key,
    entryId,
    templateId,
    templateType,
    trackId,
    managed: true,
    noteMode: 'generated',
    origin: { slotType: 'count' },
    scheme: method,
    warmups,
    restSeconds: rest,
    restSource,
    supersetGroup: ss,
    supersetSource,
    cautionIds: [],
    extraRir: 0,
    alternatives: [],
    because: 'tier',
    clearedRegions: [],
  };
}

/**
 * Builds a plan from a compact spec: each session `{key, title, kind, routineId, slots: [...]}`; each slot
 * `{key, t, entryId, type?, kg, range, sets?, rest, stepKg, ss?, warmup?: {kg, reps}, trackN?, unit?, loadC?,
 * weightKg?, how?, swap?, method?, repsCap?, restSource?, ssSource?}` (`restSource` and `ssSource`, the slot's
 * `supersetSource`, default to `plan`).
 */
export function buildPlan({ planId, name, folderId, activeFrom, baselineAt, version = 1, appliedAt = activeFrom, sessions }) {
  const tracks = {};
  const bindings = {};
  const pushed = {};
  const prescriptionSessions = [];
  for (const session of sessions) {
    const slots = [];
    const baselineExercises = [];
    const generatedLines = {};
    const generatedInputs = {};
    session.slots.forEach((spec, position) => {
      const type = spec.type ?? 'weight_reps';
      const sets = spec.sets ?? 3;
      const trackId = `tr-${spec.t}-${spec.trackN ?? 1}`;
      const unit = spec.unit ?? 'kg';
      const loadC = spec.loadC !== undefined ? spec.loadC : spec.kg === null ? null : Math.round(spec.kg * 100);
      const stepC = Math.round((spec.stepC ?? spec.stepKg * 100));
      if (tracks[trackId]) {
        tracks[trackId].slots.push(spec.key);
      } else {
        tracks[trackId] = makeTrack({
          trackId,
          slots: [spec.key],
          entryId: spec.entryId,
          templateId: spec.t,
          templateType: type,
          unit,
          loadC,
          sets,
          range: spec.range,
          stepC,
          method: spec.method ?? 'double',
          repsCap: spec.repsCap ?? 15,
        });
      }
      const warmups = spec.warmup ? [{ reps: spec.warmup.reps, loadPct: Math.round((spec.warmup.kg / spec.kg) * 100) }] : [];
      slots.push(
        makeSlot({
          key: spec.key,
          entryId: spec.entryId,
          templateId: spec.t,
          templateType: type,
          trackId,
          rest: spec.rest,
          ss: spec.ss ?? null,
          warmups,
          restSource: spec.restSource ?? 'plan',
          supersetSource: spec.ssSource ?? 'plan',
          method: tracks[trackId].method,
        }),
      );
      const lines = spec.lines ?? noteLinesFor({ ...spec, sets }, position === 0);
      generatedLines[spec.key] = lines;
      generatedInputs[spec.key] = { cautionIds: [], swapIds: [], databaseVersion: '1.0.0', phrasebookHash: null };
      const weightKg = spec.weightKg !== undefined ? spec.weightKg : spec.kg;
      const fixed = spec.fixed === true;
      const setList = [];
      if (spec.warmup) setList.push(nset('warmup', spec.warmup.kg, null, [spec.warmup.reps, spec.warmup.reps]));
      for (let i = 0; i < sets; i += 1) {
        setList.push(fixed ? nset('normal', weightKg, spec.range[0], null) : nset('normal', weightKg, null, spec.range));
      }
      baselineExercises.push({
        templateId: spec.t,
        trackKey: spec.key,
        supersetId: spec.ss ?? null,
        restSeconds: spec.rest,
        note: spec.note !== undefined ? spec.note : noteText(lines),
        sets: setList,
      });
    });
    prescriptionSessions.push({
      key: session.key,
      title: session.title,
      kind: session.kind,
      status: 'active',
      agreedCount: session.slots.length,
      userRoutineLines: [],
      slots,
    });
    bindings[session.key] = { routineId: session.routineId, routineIdHistory: session.routineIdHistory ?? [], status: 'active' };
    const baseline = {
      title: session.title,
      folderId,
      note: { readable: false },
      updatedAt: iso(session.baselineAt ?? baselineAt),
      exercises: baselineExercises,
    };
    const routineNoteLines = [`${name} v${version}.`, 'Warm-up: 5 min easy, then ramp-up sets.', 'Missed a day? Do the next session.'];
    pushed[session.key] = {
      runId: 'run-0001',
      payloadHash: contentHash({ session: session.key, baseline }),
      baseline,
      routineNote: routineNoteLines.join('\n'),
      routineNoteLines,
      generatedLines,
      generatedInputs,
      verification: { status: 'verified', fields: [], routineNote: 'not_readable', at: iso(session.baselineAt ?? baselineAt) },
    };
  }
  return {
    schema: 'plan/1',
    planId,
    name,
    header: {
      version,
      parentVersion: version > 1 ? version - 1 : null,
      kind: 'prescription',
      source: version > 1 ? 'recalc' : 'build',
      rollbackOf: null,
      createdAt: iso(addMs(iso(appliedAt), -60_000)),
      appliedAt: iso(appliedAt),
      contentHash: HASH(`${planId}-v${version}`),
      parentHash: version > 1 ? HASH(`${planId}-v${version - 1}`) : null,
      engineVersion: ENGINE_VERSION,
      noteVersion: version,
      verification: 'verified',
    },
    versions: {
      database: { version: '1.0.0', hash: HASH('database') },
      rules: { version: RULES_VERSION, hash: HASH('rules') },
      taxonomy: { version: '1.0.0' },
      phrasebook: null,
    },
    profile: { schema: 'profile/1', planName: name },
    prescription: {
      sessions: prescriptionSessions,
      tracks,
      overlays: {},
      planState: { state: 'ACTIVE', lastEasyWeekEnd: null, lastVolumeChange: null, overlayHistory: [] },
    },
    hevy: { mode: 'hevy', folderId, folderTitle: name, bindings, retired: {}, customTemplates: {} },
    notes: { language: 'en', budgetChars: 400, phrasebookHash: null },
    runtime: {
      runCounter: 6,
      activeFrom: iso(activeFrom),
      ledger: {},
      exposures: {},
      decisions: {},
      pushed,
      sync: {
        policy: { rangeClearedByAuto: null },
        observations: { rangedUpdated: 0, rangedKept: 0, fixedUpdated: 0, fixedKept: 0 },
        lastRunAt: null,
        lastWorkoutAt: null,
      },
      proposals: {},
      questions: {},
      snoozes: {},
    },
    validation: {
      planSha256: HASH('plan'),
      inputsSha256: HASH('inputs'),
      validatorVersion: '1.0.0',
      rulesVersion: RULES_VERSION,
      databaseVersion: '1.0.0',
      passed: true,
      at: iso(appliedAt),
    },
    changelog: [],
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Fixture F (the reconciliation design, section 6): plan activeFrom 2026-11-21T10:00:00.000Z, baselines read back at
// 2026-11-21T10:00:05.000Z, folder 9001; every set `normal` with `reps: null` and a range unless noted; load steps:
// barbell 2.5 kg, dumbbell 2 kg, Leg Press 5 kg, Pull Up (Assisted) 5 kg.

export const F_ACTIVE_FROM = '2026-11-21T10:00:00.000Z';
export const F_BASELINE_AT = '2026-11-21T10:00:05.000Z';

export function fixtureFSpec() {
  return {
    planId: 'upper-lower',
    name: 'Upper Lower',
    folderId: 9001,
    activeFrom: F_ACTIVE_FROM,
    baselineAt: F_BASELINE_AT,
    sessions: [
      {
        key: 'A',
        title: 'A - Upper',
        kind: 'U',
        routineId: 'routine-A',
        slots: [
          { key: 'A0', t: T.BENCH, entryId: 'bench_press_barbell', kg: 80, range: [6, 10], rest: 180, stepKg: 2.5, swap: 'Chest Press (Machine) / Incline Bench Press (Dumbbell)' },
          { key: 'A1', t: T.ROW, entryId: 'bent_over_row_barbell', kg: 70, range: [8, 12], rest: 150, stepKg: 2.5, swap: 'Dumbbell Row' },
          { key: 'A2', t: T.INCLINE_DB, entryId: 'incline_bench_press_dumbbell', kg: 26, range: [8, 12], rest: 120, stepKg: 2, swap: 'Chest Press (Machine)' },
          { key: 'A3', t: T.LATERAL, entryId: 'lateral_raise_dumbbell', kg: 10, range: [12, 15], rest: 0, stepKg: 2, ss: 0, swap: 'Face Pull' },
          { key: 'A4', t: T.CURL, entryId: 'bicep_curl_dumbbell', kg: 14, range: [10, 12], rest: 90, stepKg: 2, ss: 0, swap: 'Triceps Rope Pushdown' },
        ],
      },
      {
        key: 'B',
        title: 'B - Lower',
        kind: 'L',
        routineId: 'routine-B',
        slots: [
          { key: 'B0', t: T.SQUAT, entryId: 'squat_barbell', kg: 100, range: [5, 8], rest: 180, stepKg: 2.5, warmup: { kg: 60, reps: 5 }, swap: 'Leg Press (Machine)' },
          { key: 'B1', t: T.LEG_PRESS, entryId: 'leg_press_machine', kg: 160, range: [10, 12], rest: 120, stepKg: 5, swap: 'Hack Squat (Machine)' },
          { key: 'B2', t: T.RDL, entryId: 'romanian_deadlift_barbell', kg: 90, range: [8, 10], rest: 150, stepKg: 2.5, swap: 'Seated Leg Curl (Machine)' },
          { key: 'B3', t: T.LEG_CURL, entryId: 'lying_leg_curl_machine', kg: 45, range: [10, 12], rest: 90, stepKg: 5, swap: 'Seated Leg Curl (Machine)' },
        ],
      },
      {
        key: 'C',
        title: 'C - Upper 2',
        kind: 'U',
        routineId: 'routine-C',
        slots: [
          { key: 'C0', t: T.BENCH, entryId: 'bench_press_barbell', kg: 65, range: [10, 12], rest: 120, stepKg: 2.5, trackN: 2, swap: 'Chest Press (Machine)' },
          { key: 'C1', t: T.LAT_PULLDOWN, entryId: 'lat_pulldown_cable', kg: 60, range: [10, 12], rest: 120, stepKg: 2.5, swap: 'Pull Up (Assisted)' },
          { key: 'C2', t: T.PULL_UP_ASSISTED, entryId: 'pull_up_assisted', type: 'bodyweight_assisted', kg: 20, range: [6, 10], rest: 120, stepKg: 5, swap: 'Lat Pulldown (Cable)' },
        ],
      },
    ],
  };
}

/** A fresh fixture-F plan (version 1, applied at activeFrom). */
export function fixtureF(edit = null) {
  const spec = fixtureFSpec();
  if (edit) edit(spec);
  return buildPlan(spec);
}

/**
 * A fixture-F plan whose profile holds a medical conservative reason (DESIGN.md 8.12 `medicalPrescription`, D-052),
 * which keeps every set short of failure (C3 and C19) and every exercise at moderate weights (C18), in
 * profile.schema.json's form of the answers: `health`, a heart condition on the health screen; `pregnancy` and
 * `surgery`, that answer on the health screen (each raises the health flag); `minor`, a clear health screen and the age
 * range under 18; `older`, a clear health screen, age 70 and a beginner (an older beginner). The stored `flag` and
 * `clearance` follow the answers, although reconciliation derives them from the answers alone.
 */
export function failureRuledOutPlan(kind, edit = null) {
  const plan = fixtureF(edit);
  const screen = { heartCondition: kind === 'health', chestPainOrDizziness: false, advisedToLimit: false, pregnancy: kind === 'pregnancy', recentSurgery: kind === 'surgery' };
  const flag = kind === 'health' || kind === 'pregnancy' || kind === 'surgery';
  plan.profile.health = { screen, flag, clearance: 'recommended' };
  if (kind === 'minor') plan.profile.population = { ageRange: 'under_18', ageYears: 16 };
  if (kind === 'older') {
    plan.profile.population = { ageRange: '65_plus', ageYears: 70 };
    plan.profile.experience = { stated: 'beginner', confirmed: 'beginner', returning: false };
  }
  return plan;
}

export function routineIdOf(plan, sessionKey) {
  return plan.hevy.bindings[sessionKey].routineId;
}

export function baselineOf(plan, sessionKey) {
  return structuredClone(plan.runtime.pushed[sessionKey].baseline);
}

/** The k-th exercise of a template in a canonical routine. */
export function exOf(nr, templateId, k = 0) {
  const found = nr.exercises.filter((e) => e.templateId === templateId)[k];
  if (!found) throw new Error(`no exercise ${templateId}#${k}`);
  return found;
}

/** Hevy's current state `C` of a session's routine: its baseline as GET returns it, edited by `mutate`. */
export function currentOf(plan, sessionKey, updatedAt, mutate = () => {}) {
  const c = baselineOf(plan, sessionKey);
  for (const e of c.exercises) e.trackKey = null;
  c.updatedAt = iso(updatedAt);
  mutate(c);
  return c;
}

/**
 * Hevy's automatic update as the design's safe default assumes it (section 9 question 1): each routine set takes the
 * value fields of the logged set at the same index of the same exercise occurrence.
 */
export function autoUpdate(c, w) {
  const seen = new Map();
  for (const e of c.exercises) {
    const k = seen.get(e.templateId) ?? 0;
    seen.set(e.templateId, k + 1);
    const logged = w.exercises.filter((x) => x.templateId === e.templateId)[k];
    if (!logged) continue;
    e.sets.forEach((s, j) => {
      const l = logged.sets[j];
      if (!l) return;
      s.weightKg = l.weightKg;
      s.reps = l.reps;
      s.durationSeconds = l.durationSeconds;
      s.distanceMeters = l.distanceMeters;
    });
  }
  return c;
}

/**
 * The routine reads `reconcile` receives (DESIGN.md 4.13 `reads: Map<routineId, RoutineRead>`, read here as the
 * client's getRoutine result of 4.3): every active session's routine as its baseline unless `changes` gives its
 * current state (an NRoutine) or `'deleted'`.
 */
export function readsFor(plan, changes = {}) {
  const reads = new Map();
  for (const [key, binding] of Object.entries(plan.hevy.bindings)) {
    if (binding.status !== 'active') continue;
    const change = changes[key];
    if (change === 'deleted') reads.set(binding.routineId, deletedRead());
    else if (change) reads.set(binding.routineId, presentRead(change, binding.routineId));
    else {
      const c = baselineOf(plan, key);
      for (const e of c.exercises) e.trackKey = null;
      reads.set(binding.routineId, presentRead(c, binding.routineId));
    }
  }
  return reads;
}

/** A PlanVersionIndex (DESIGN.md 4.13), read here as a Map from version number to the plan of that version. */
export function versionsOf(...plans) {
  return new Map(plans.map((p) => [p.header.version, p]));
}

/** A routine exercise as the user puts it into a routine in the app: no plan slot key and no note. */
export function appExercise(templateId, sets, { restSeconds = 90, supersetId = null } = {}) {
  return { templateId, trackKey: null, supersetId, restSeconds, note: null, sets };
}

/** A timed routine set (a duration exercise's): seconds, no weight, reps or range. */
export function tset(type, durationSeconds) {
  return nset(type, null, null, null, { durationSeconds });
}

/**
 * Fixture F with Squat (B0) on the 6b default ramp `warmup.ramp.default`: two ramp sets, 8 reps at 50 % and 5 at 70 % of
 * its 100 kg, before its three working sets, in the slot and in the read-back baseline.
 */
export function twoRampSquatPlan() {
  const plan = fixtureF();
  const slot = plan.prescription.sessions.find((s) => s.key === 'B').slots.find((s) => s.key === 'B0');
  slot.warmups = R.get('warmup.ramp').default.map(([reps, loadPct]) => ({ reps, loadPct }));
  const workingKg = plan.prescription.tracks[slot.trackId].rx.load / 100;
  const squat = plan.runtime.pushed.B.baseline.exercises.find((e) => e.trackKey === 'B0');
  squat.sets.splice(0, 1, ...slot.warmups.map((w) => nset('warmup', (workingKg * w.loadPct) / 100, null, [w.reps, w.reps])));
  return plan;
}

// ---------------------------------------------------------------------------------------------------------------
// The catalog and database DESIGN.md 4.13 gives `reconcile` (test/fixtures/engine/reconcile-catalog.json), and the
// shipped taxonomy: the split rule of [SYN 2.4] step 4 snaps a member's rest into its class's range, and C16's one
// class rule reads an entry's pattern kind from the taxonomy (4.13's ctx names no taxonomy: a design gap these tests
// read as the taxonomy travelling with the database, as it does for every other module that classes a rest).

const RAW_CATALOG = readRepoJson('test', 'fixtures', 'engine', 'reconcile-catalog.json');

/** The custom templates of the toy catalog that the toy database does not hold (exercises outside the database). */
export const CUSTOM_TEMPLATE = 'CUSTOM-PRESS-1';
export const CUSTOM_TEMPLATE_2 = 'CUSTOM-ROW-2';

/** A Catalog (DESIGN.md section 4 shared types): `{fetchedAt, templates}`, the templates sorted by id. */
export function toyCatalog() {
  const { fetchedAt, templates } = structuredClone(RAW_CATALOG.catalog);
  return { fetchedAt, templates: templates.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0)) };
}

/** A Database (DESIGN.md section 4 shared types) of the toy entries. */
export function toyDb() {
  const raw = structuredClone(RAW_CATALOG.db);
  const entries = new Map();
  const byTemplate = new Map();
  for (const entry of raw.entries) {
    entries.set(entry.id, entry);
    byTemplate.set(entry.hevy.templateId, entry.id);
  }
  return { version: raw.version, hash: contentHash(raw.entries), taxonomyVersion: raw.taxonomyVersion, entries, byTemplate, slices: [] };
}

export const TAXONOMY = loadTaxonomy({ root: ROOT });

/** DESIGN.md 4.13's reconcile ctx `{runId, rules, versions, catalog, db}` plus the taxonomy (see above). */
export function reconcileCtx(plan, extra = {}) {
  return { runId: 'run-0007', rules: R, versions: versionsOf(plan), catalog: toyCatalog(), db: toyDb(), taxonomy: TAXONOMY, ...extra };
}

// ---------------------------------------------------------------------------------------------------------------
// Answers (DESIGN.md 5.4 `answers/1`, reconciliation answers under `reconcile`).

export function answersFor(plan, report, reconcileAnswers = {}, extra = {}) {
  return {
    schema: 'answers/1',
    planId: plan.planId,
    runId: report.runId,
    reconcile: reconcileAnswers,
    freeText: {},
    checkin: {},
    profileChanges: {},
    decisions: {},
    answers: {},
    requests: [],
    ...extra,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// schemas/plan.schema.json, part by part (the builders' `profile` is the minimal `{schema, planName}`, which
// profile.schema.json, a file of its own, does not accept).

const PLAN_SCHEMA = readRepoJson('schemas', 'plan.schema.json');
const PLAN_PARTS = ['header', 'versions', 'prescription', 'hevy', 'notes', 'runtime', 'validation'];

/** The schema problems of a plan's parts, each `{part, path, message}`; empty when it conforms. */
export function planProblems(plan) {
  return PLAN_PARTS.flatMap((part) =>
    validateJson({ $defs: PLAN_SCHEMA.$defs, ...PLAN_SCHEMA.properties[part] }, plan[part]).map((problem) => ({ part, ...problem })),
  );
}

// ---------------------------------------------------------------------------------------------------------------
// The routine-states series (test/fixtures/hevy/routine-states/): routine 5b2ab5ff-..., "A - Full Body", folder
// 2206981. Tracks A0 Squat, A1 Bench Press, A2 Leg Extension (fixed 3 x 12 at 40 kg), A3 Lat Pulldown (weight null),
// A4 Lateral Raise and A5 Triceps Rope Pushdown (superset 0).

export const RS_ROUTINE_ID = '5b2ab5ff-3577-42c2-a208-dc0551a7797b';
export const RS_WORKOUT_ID = '20bcff1d-b7f3-4d90-a315-5184205af49f';
const RS_DIR = ['test', 'fixtures', 'hevy', 'routine-states'];

export function rsRaw(state) {
  return readRepoJson(...RS_DIR, state, 'routine.json').response.body.routine;
}

export function rsWorkout() {
  return canonWorkoutForTest(readRepoJson(...RS_DIR, 'b-after-auto-update', 'workout.json').response.body);
}

function linesOfNote(note) {
  const lines = {};
  for (const line of note.split('\n')) {
    const label = /^([A-Z]+):/.exec(line)?.[1];
    if (label && lines[label] === undefined) lines[label] = line;
  }
  return lines;
}

/** The plan whose session A is the routine-states routine as `a-planner-written` holds it (version 1). */
export function routineStatesPlan() {
  const a = canonRoutineForTest(rsRaw('a-planner-written'), ['A0', 'A1', 'A2', 'A3', 'A4', 'A5']);
  const note = (i) => a.exercises[i].note;
  const plan = buildPlan({
    planId: 'full-body-2x',
    name: 'Full Body 2x',
    folderId: 2206981,
    activeFrom: '2026-11-10T19:30:00.000Z',
    baselineAt: a.updatedAt,
    sessions: [
      {
        key: 'A',
        title: 'A - Full Body',
        kind: 'FB',
        routineId: RS_ROUTINE_ID,
        slots: [
          { key: 'A0', t: T.SQUAT, entryId: 'squat_barbell', kg: 80, range: [6, 10], rest: 180, stepKg: 2.5, note: note(0), lines: linesOfNote(note(0)) },
          { key: 'A1', t: T.BENCH, entryId: 'bench_press_barbell', kg: 60, range: [6, 10], rest: 150, stepKg: 2.5, note: note(1), lines: linesOfNote(note(1)) },
          { key: 'A2', t: T.LEG_EXTENSION, entryId: 'leg_extension_machine', kg: 40, range: [12, 12], fixed: true, rest: 90, stepKg: 5, method: 'linear', note: note(2), lines: linesOfNote(note(2)) },
          { key: 'A3', t: T.LAT_PULLDOWN, entryId: 'lat_pulldown_cable', kg: null, weightKg: null, range: [10, 15], rest: 120, stepKg: 5, note: note(3), lines: linesOfNote(note(3)) },
          { key: 'A4', t: T.LATERAL, entryId: 'lateral_raise_dumbbell', kg: 8, range: [12, 20], rest: 0, stepKg: 1, ss: 0, repsCap: 30, note: note(4), lines: linesOfNote(note(4)) },
          { key: 'A5', t: T.TRICEPS_ROPE, entryId: 'triceps_rope_pushdown', kg: 20, range: [12, 20], rest: 90, stepKg: 2.5, ss: 0, repsCap: 30, note: note(5), lines: linesOfNote(note(5)) },
        ],
      },
    ],
  });
  plan.runtime.pushed.A.baseline = a;
  return plan;
}

// ---------------------------------------------------------------------------------------------------------------
// Runtime pieces for the exactly-once tests (schemas/plan.schema.json $defs ledgerEntry, exposure, decision).

export function ledgerEntry(body, { status = 'matched', matchedVersion = 1, exposureKeys = [], detached = {}, fingerprint } = {}) {
  return {
    status,
    fingerprint: fingerprint ?? fingerprintOf(body),
    routineId: body.routineId,
    startTime: body.startTime,
    matchedVersion,
    exposureKeys,
    detached,
  };
}

export function exposureOf(body, slotKey, trackId, sets, { decisionId = null, matchedBy = 'routine', extras = [] } = {}) {
  return {
    workoutId: body.id,
    slotKey,
    trackId,
    matchedBy,
    startTime: body.startTime,
    sets: sets.map(([weightKg, reps, rpe = null]) => ({ type: 'normal', weightKg, reps, rpe })),
    extras,
    droppedSets: 0,
    possiblePlaceholder: false,
    decisionId,
  };
}

export function decisionOf({ runId, stateBefore, basis, outcome, stateAfter, source = 'rule', rulesVersion = RULES_VERSION, engineVersion = ENGINE_VERSION, context = {} }) {
  return {
    trackId: stateBefore.trackId,
    runId,
    source,
    rulesVersion,
    engineVersion,
    context,
    stateBefore: structuredClone(stateBefore),
    basis,
    outcome,
    stateAfter: structuredClone(stateAfter),
    reason: { code: 'TEST_RULE', params: {} },
    repairs: [],
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Accessors for output fields the design names only by example. Item keys are exercise keys (`79D0BB3A#0`); a
// set-level item carries its set index (read as `set`, else `setIndex`) and a value item its differing fields.

export function setOf(item) {
  return item.set ?? item.setIndex ?? null;
}

export function fieldsOf(item) {
  return [...(item.fields ?? [])].sort();
}

const ROUTINE_LEVEL_KINDS = new Set(['title', 'folder', 'routineNote']);

/** A compact, order-independent view of a diff or classified item; routine-level items carry no exercise key. */
export function itemTag(item, { withClass = false } = {}) {
  const parts = ROUTINE_LEVEL_KINDS.has(item.kind) ? [item.kind] : [item.kind, item.key ?? ''];
  const set = setOf(item);
  if (set !== null && set !== undefined) parts.push(`s${set}`);
  if (item.kind === 'value') parts.push(fieldsOf(item).join('+'));
  if (item.kind === 'swap') parts.push(`${item.from}>${item.to}`);
  if (withClass) parts.push(`=${item.class}`);
  return parts.join(' ');
}

export function tags(items, opts) {
  return items.map((item) => itemTag(item, opts)).sort();
}

export function reasonsOf(item) {
  return [...(item.reasons ?? [])].sort();
}

export function routineReport(report, plan, sessionKey) {
  const routineId = routineIdOf(plan, sessionKey);
  const found = report.routines.find((r) => r.routineId === routineId) ?? report.routines.find((r) => r.session === sessionKey);
  assert.ok(found, `the report has no routine entry for session ${sessionKey} (${routineId})`);
  return found;
}

/**
 * Asserts that a routine report holds `n` items of class `cls`, both listed in `items` (each with its source, as E1
 * and E4 name it) and counted in `counts` (the design's 4.5 report).
 */
export function assertClassCount(rr, cls, n) {
  assert.equal(rr.items.filter((i) => i.class === cls).length, n, `items of class ${cls}`);
  assert.equal(rr.counts?.[cls] ?? 0, n, `counts.${cls}`);
}

export function questionsOf(report, kind) {
  return report.questions.filter((q) => q.kind === kind);
}

export function labelsOf(q) {
  return q.options.map((o) => o.label);
}

export function recommendedLabel(q) {
  return q.options.find((o) => o.id === q.recommended)?.label;
}

export function optionId(q, label) {
  const found = q.options.find((o) => o.label === label);
  assert.ok(found, `question ${q.kind} has no option "${label}" (has ${labelsOf(q).join(' | ')})`);
  return found.id;
}

/** The AskUserQuestion limits of the reconciliation design 2.3.10 and DESIGN.md 5.3. */
export function assertAskable(q) {
  assert.match(q.id, /^q-[0-9a-f]{12}$/, 'question id');
  assert.equal(typeof q.header, 'string');
  assert.ok(q.header.length >= 1 && q.header.length <= 12, `header "${q.header}" has at most 12 characters`);
  assert.ok(q.options.length >= 2 && q.options.length <= 4, `${q.kind} has 2 to 4 options`);
  const ids = q.options.map((o) => o.id);
  assert.equal(new Set(ids).size, ids.length, 'option ids are unique');
  for (const option of q.options) {
    assert.ok(!option.label.includes(','), `label "${option.label}" has no comma`);
    const words = option.label.trim().split(/\s+/);
    assert.ok(words.length >= 1 && words.length <= 5, `label "${option.label}" has 1 to 5 words`);
  }
  assert.equal(q.recommended, q.options[0].id, 'the recommended option comes first');
}

/**
 * The asking order of DESIGN.md 5.3 (`QUESTION_ORDER`, 4.13): [SYN 2.3.10]'s order with 5.3's two added kinds,
 * `baseline` after `deleted` and `set-type` after `removal`; `injury-check` is asked with `validator`.
 */
export const QUESTION_ORDER = Object.freeze([
  'pending',
  'deleted',
  'baseline',
  'folder',
  'validator',
  'stale',
  'removal',
  'set-type',
  'value',
  'range-cleared',
  'note-line',
  'note-cleared',
  'note-safety',
  'session-note',
]);

/** A question kind's place in QUESTION_ORDER (`injury-check` shares `validator`'s); -1 for a kind 5.3 does not list. */
export function questionRank(kind) {
  return QUESTION_ORDER.indexOf(kind === 'injury-check' ? 'validator' : kind);
}

/**
 * [SYN 2.3.10]'s question id, computed from the design (DESIGN.md 4.13 `questionId`): `"q-"` plus the first 12 hex
 * digits of the SHA-256 of the canonical `{kind, routineId, itemKeys, hash}`, `hash` the SHA-256 of the canonical
 * `current` (Hevy's routine `C`), or null without one.
 */
export function designQuestionId({ kind, routineId, itemKeys, current = null }) {
  const hash = current === null ? null : sha256Hex(canonicalJson(current));
  return `q-${sha256Hex(canonicalJson({ kind, routineId, itemKeys, hash })).slice(0, 12)}`;
}

/** A finding's `code + ":" + canonical(scope)` string, the `itemKeys` of a question no diff item raised ([SYN 2.3.10]). */
export function findingKey(finding) {
  return `${finding.code}:${canonicalJson(finding.scope)}`;
}

/** A spy for the injected `decide` (DESIGN.md 4.13 `repairs`), answering from a function of the call. */
export function decideSpy(answer) {
  const calls = [];
  const fn = (stateBefore, exposures, context, rules) => {
    calls.push({ stateBefore: structuredClone(stateBefore), exposures: structuredClone(exposures), context: structuredClone(context), rules });
    return answer(stateBefore, exposures, context, rules);
  };
  fn.calls = calls;
  return fn;
}

/** The decision id a repair refers to (read as `decisionId`, else `decision`, else `id`). */
export function repairDecisionId(repair) {
  return repair.decisionId ?? repair.decision ?? repair.id;
}

/** The slot a `substituted` record names (2.3.3 writes `trackKey`, the 4.5 report `track`). */
export function substitutedSlot(record) {
  return record.slotKey ?? record.trackKey ?? record.track ?? record.slot;
}
