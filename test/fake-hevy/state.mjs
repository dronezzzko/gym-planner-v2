import { readFileSync, readdirSync } from 'node:fs';
import { createHash } from 'node:crypto';

/**
 * @typedef {{now(): string, advance(ms: number): void}} FakeClock
 * @typedef {{folderEnvelope?: 'bare' | 'wrapped', routineEnvelope?: 'object' | 'array' | 'empty',
 *   routineNoteReadable?: boolean, fillRangedReps?: 'start' | null, dropOneSet?: boolean, keepUpdatedAt?: boolean}} Variants
 * @typedef {{status: number, contentType?: string, body: string}} FakeResponse
 * @typedef {{method: string, path: string, query: Record<string, string>, apiKey: string | undefined,
 *   bodyText: string, contentType: string | undefined}} FakeRequest
 */

const FIXTURE_ROOT = new URL('../fixtures/hevy/', import.meta.url);

export const DEFAULT_FAKE_KEY = '6f1d2c3b-4a5e-4f60-8a7b-9c0d1e2f3a4b';
export const DEFAULT_START = '2026-11-21T00:00:00.000Z';
export const SEEDS = Object.freeze(['user-kg', 'user-lbs', 'user-not-pro', 'empty']);
export const DEFAULT_VARIANTS = Object.freeze({
  folderEnvelope: 'wrapped',
  routineEnvelope: 'object',
  routineNoteReadable: false,
  fillRangedReps: null,
  dropOneSet: false,
  keepUpdatedAt: false,
});

const VARIANT_VALUES = {
  folderEnvelope: ['bare', 'wrapped'],
  routineEnvelope: ['object', 'array', 'empty'],
  routineNoteReadable: [false, true],
  fillRangedReps: [null, 'start'],
  dropOneSet: [false, true],
  keepUpdatedAt: [false, true],
};

const WRITE_WINDOW_MS = 5 * 60 * 1000;
const WRITE_LIMITS = Object.freeze({ put_routine: 20, post_routine: 40, post_folder: 20 });
const FREE_ROUTINE_LIMIT = 4;
const FREE_CUSTOM_TEMPLATE_LIMIT = 7;
const MAX_ROUTINE_SETS = 150;
const AUTO_UPDATE_DELAY_MS = 300;
const FIRST_FOLDER_ID = 1000001;

const SET_TYPES = ['warmup', 'normal', 'failure', 'dropset'];
const CREATE_TYPES = ['weight_reps', 'reps_only', 'bodyweight_reps', 'bodyweight_assisted_reps', 'duration',
  'weight_duration', 'distance_duration', 'short_distance_weight'];
const READ_SIDE_TYPE = { bodyweight_reps: 'bodyweight_weighted', bodyweight_assisted_reps: 'bodyweight_assisted' };
const EQUIPMENT = ['none', 'barbell', 'dumbbell', 'kettlebell', 'machine', 'plate', 'resistance_band', 'suspension',
  'other'];
const MUSCLES = ['abdominals', 'shoulders', 'biceps', 'triceps', 'forearms', 'quadriceps', 'hamstrings', 'calves',
  'glutes', 'abductors', 'adductors', 'lats', 'upper_back', 'traps', 'lower_back', 'chest', 'cardio', 'neck',
  'full_body', 'other'];

const ROUTINE_KEYS = ['title', 'folder_id', 'notes', 'exercises'];
const EXERCISE_KEYS = ['exercise_template_id', 'superset_id', 'rest_seconds', 'notes', 'sets'];
const SET_KEYS = ['type', 'weight_kg', 'reps', 'distance_meters', 'duration_seconds', 'custom_metric', 'rep_range'];
const SET_VALUE_KEYS = ['weight_kg', 'reps', 'distance_meters', 'duration_seconds', 'custom_metric'];
const TEMPLATE_KEYS = ['title', 'exercise_type', 'equipment_category', 'muscle_group', 'other_muscles'];

const ROUTINE_LIMIT_BODY = Object.freeze({
  error: 'routine-limit-exceeded',
  message: 'Free accounts are limited to 4 routines. Upgrade to Hevy Pro (https://hevy.com/plans) to create more.',
});
const CUSTOM_LIMIT_BODY = Object.freeze({
  error: 'exceeds-custom-exercise-limit',
  message: 'Free accounts are limited to 7 custom exercises. Upgrade to Hevy Pro (https://hevy.com/plans) to create more.',
});

const EMPTY_USER = Object.freeze({
  id: 'c1b6f2a4-7d3e-4f8a-9b2c-5e6d7f8a9b0c',
  username: 'fixture_empty',
  name: 'Fixture Empty',
  url: 'https://hevy.com/user/fixture_empty',
  weight_unit: 'kg',
  distance_unit: 'kilometers',
  is_pro: true,
});

const JSON_TYPE = 'application/json; charset=utf-8';
const HTML_TYPE = 'text/html; charset=utf-8';

const ZONED_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/i;
const QUERY_DATE = /^\d{4}-\d{2}-\d{2}(?<time>T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?<zone>Z|[+-]\d{2}:?\d{2})?)?$/i;

const ROUTES = [
  ['GET', ['v1', 'user', 'info'], 'getUserInfo'],
  ['GET', ['v1', 'workouts'], 'listWorkouts'],
  ['GET', ['v1', 'workouts', 'count'], 'countWorkouts'],
  ['GET', ['v1', 'workouts', 'events'], 'listEvents'],
  ['GET', ['v1', 'workouts', ':id'], 'getWorkout'],
  ['GET', ['v1', 'exercise_templates'], 'listTemplates'],
  ['POST', ['v1', 'exercise_templates'], 'createTemplate'],
  ['GET', ['v1', 'exercise_templates', ':id'], 'getTemplate'],
  ['GET', ['v1', 'exercise_history', ':id'], 'getExerciseHistory'],
  ['GET', ['v1', 'body_measurements'], 'listMeasurements'],
  ['GET', ['v1', 'routines'], 'listRoutines'],
  ['POST', ['v1', 'routines'], 'createRoutine'],
  ['GET', ['v1', 'routines', ':id'], 'getRoutine'],
  ['PUT', ['v1', 'routines', ':id'], 'updateRoutine'],
  ['GET', ['v1', 'routine_folders'], 'listFolders'],
  ['POST', ['v1', 'routine_folders'], 'createFolder'],
  ['GET', ['v1', 'routine_folders', ':id'], 'getFolder'],
];

const WRITE_KIND = { createRoutine: 'post_routine', updateRoutine: 'put_routine', createFolder: 'post_folder' };

const clone = (value) => (value === undefined ? undefined : JSON.parse(JSON.stringify(value)));
const isoAt = (ms) => new Date(ms).toISOString();
const codeUnitCompare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const typeName = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v);

/**
 * Milliseconds of an ISO 8601 date-time that names its zone (`Z` or an offset), else NaN. `Date.parse` reads a
 * date-time without one in the host's time zone, which would make the fake differ between machines.
 * @param {unknown} value
 */
function zonedInstantMs(value) {
  return typeof value === 'string' && ZONED_INSTANT.test(value) ? Date.parse(value) : NaN;
}

/**
 * A date query parameter read the way a server running in UTC reads it: an ISO 8601 date, or date-time with or
 * without a zone (none means UTC); anything else is NaN.
 * @param {string} value
 */
function queryDateMs(value) {
  const match = QUERY_DATE.exec(value);
  if (match === null) return NaN;
  const { time, zone } = match.groups;
  return Date.parse(time !== undefined && zone === undefined ? `${value}Z` : value);
}

function readFixture(relPath) {
  return JSON.parse(readFileSync(new URL(relPath, FIXTURE_ROOT), 'utf8'));
}

function pageBodies(dir, stem) {
  const pattern = new RegExp(`^${stem}-page-(\\d+)\\.json$`);
  return readdirSync(new URL(`${dir}/`, FIXTURE_ROOT))
    .map((name) => ({ name, match: pattern.exec(name) }))
    .filter((entry) => entry.match !== null)
    .sort((a, b) => Number(a.match[1]) - Number(b.match[1]))
    .map((entry) => readFixture(`${dir}/${entry.name}`).response.body);
}

function builtInTemplates() {
  return pageBodies('user-kg', 'exercise-templates')
    .flatMap((body) => body.exercise_templates)
    .filter((template) => template.is_custom === false);
}

/**
 * The `extraTemplates` option: more built-in templates for the account to list, as the live list shows them (H-EX-1:
 * the eight keys, `is_custom` false). Every Hevy account sees the whole built-in library (H-EX-5), which the fixtures
 * keep to 41 templates (D-010), so a caller that needs more of it passes them here, for example a persona run that
 * needs every template the database maps.
 * @param {unknown} list
 * @returns {object[]} deep copies with exactly the eight keys
 */
function extraBuiltIns(list) {
  if (list === undefined) return [];
  if (!Array.isArray(list)) throw new TypeError('extraTemplates must be an array of built-in templates');
  return list.map((template, i) => {
    const where = `extraTemplates[${i}]`;
    if (template === null || typeof template !== 'object') throw new TypeError(`${where} must be a template object`);
    for (const key of ['id', 'title', 'type']) {
      if (typeof template[key] !== 'string' || template[key] === '') throw new TypeError(`${where}.${key} must be a non-empty string`);
    }
    if (template.is_custom !== false) throw new TypeError(`${where} must be a built-in template (is_custom false)`);
    if (!MUSCLES.includes(template.primary_muscle_group)) throw new TypeError(`${where}.primary_muscle_group must be one of ${MUSCLES.join(', ')}`);
    const secondary = template.secondary_muscle_groups;
    if (!Array.isArray(secondary) || !secondary.every((m) => MUSCLES.includes(m))) {
      throw new TypeError(`${where}.secondary_muscle_groups must be an array of muscle groups`);
    }
    if (!EQUIPMENT.includes(template.equipment)) throw new TypeError(`${where}.equipment must be one of ${EQUIPMENT.join(', ')}`);
    const thumbnail = template.thumbnail_url ?? null;
    if (thumbnail !== null && typeof thumbnail !== 'string') throw new TypeError(`${where}.thumbnail_url must be a string or null`);
    return { id: template.id, title: template.title, type: template.type, primary_muscle_group: template.primary_muscle_group,
      secondary_muscle_groups: [...secondary], equipment: template.equipment, is_custom: false, thumbnail_url: thumbnail };
  });
}

/**
 * The account data of a seed, read from `test/fixtures/hevy/` (deep copies; nothing is cached between calls).
 * `user-not-pro` and `empty` carry the 41 built-in templates of the fixture catalog and nothing else.
 * @param {'user-kg' | 'user-lbs' | 'user-not-pro' | 'empty'} name
 */
export function loadSeed(name) {
  if (!SEEDS.includes(name)) throw new TypeError(`unknown fake Hevy seed "${name}"; use one of ${SEEDS.join(', ')}`);
  const none = { workouts: [], events: [], folders: [], routines: [], measurements: [] };
  if (name === 'empty') return { user: { ...EMPTY_USER }, templates: builtInTemplates(), ...none };
  if (name === 'user-not-pro') {
    return { user: readFixture('user-not-pro/user-info.json').response.body.data, templates: builtInTemplates(), ...none };
  }
  return {
    user: readFixture(`${name}/user-info.json`).response.body.data,
    workouts: pageBodies(name, 'workouts').flatMap((body) => body.workouts),
    events: pageBodies(name, 'workout-events').flatMap((body) => body.events),
    templates: pageBodies(name, 'exercise-templates').flatMap((body) => body.exercise_templates),
    folders: pageBodies(name, 'routine-folders').flatMap((body) => body.routine_folders),
    routines: pageBodies(name, 'routines').flatMap((body) => body.routines),
    measurements: pageBodies(name, 'body-measurements').flatMap((body) => body.body_measurements),
  };
}

/**
 * A manual clock: time moves only through `advance`.
 * @param {string} [start] an ISO instant with `Z` or an offset, default `DEFAULT_START`
 * @returns {FakeClock}
 */
export function createFakeClock(start = DEFAULT_START) {
  let ms = zonedInstantMs(start);
  if (!Number.isFinite(ms)) {
    throw new RangeError(`createFakeClock needs an ISO instant with Z or an offset, got ${String(start)}`);
  }
  return {
    now: () => isoAt(ms),
    advance(delta) {
      if (typeof delta !== 'number' || !Number.isFinite(delta) || delta < 0) {
        throw new RangeError('advance takes a finite number of milliseconds, 0 or more');
      }
      ms += delta;
    },
  };
}

/**
 * Checks a partial Variants object and returns the full set.
 * @param {Variants} base
 * @param {Variants} [patch]
 * @returns {Required<Variants>}
 */
export function mergeVariants(base, patch = {}) {
  if (patch === null || typeof patch !== 'object' || Array.isArray(patch)) throw new TypeError('variants must be an object');
  const out = { ...base };
  for (const [name, value] of Object.entries(patch)) {
    if (!Object.hasOwn(VARIANT_VALUES, name)) throw new TypeError(`unknown fake Hevy variant "${name}"`);
    if (!VARIANT_VALUES[name].includes(value)) {
      throw new TypeError(`variant ${name} takes ${VARIANT_VALUES[name].map((v) => JSON.stringify(v)).join(' or ')}`);
    }
    out[name] = value;
  }
  return out;
}

function uuidFromHex(hex) {
  const variant = ((parseInt(hex[16], 16) & 0x3) | 0x8).toString(16);
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}

function startTimeText(ms) {
  return `${isoAt(ms).slice(0, 19)}+00:00`;
}

function parseInstant(value, what) {
  const ms = zonedInstantMs(value);
  if (!Number.isFinite(ms)) {
    throw new RangeError(`${what} must be an ISO instant with Z or an offset (such as 2026-11-20T10:00:00Z), got ${String(value)}`);
  }
  return ms;
}

function titleKey(title) {
  return String(title).toLowerCase().replace(/[^a-z0-9]/g, '');
}

function json(status, value) {
  return { status, contentType: JSON_TYPE, body: JSON.stringify(value) };
}

function empty(status) {
  return { status, body: '' };
}

function escapeHtml(text) {
  return text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

/**
 * Express's default HTML error page, as Hevy's API sends it for unknown routes.
 * @param {string} message
 */
export function expressErrorPage(message) {
  return '<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<title>Error</title>\n</head>\n<body>\n'
    + `<pre>${escapeHtml(message)}</pre>\n</body>\n</html>\n`;
}

class BodyError extends Error {}

function reject(message) {
  throw new BodyError(message);
}

function objectField(value) {
  if (value === undefined) reject('Required');
  if (typeName(value) !== 'object') reject(`Expected object, received ${typeName(value)}`);
  return value;
}

function strictKeys(object, allowed) {
  const extra = Object.keys(object).filter((key) => !allowed.includes(key));
  if (extra.length > 0) reject(`Unrecognized key(s) in object: ${extra.map((key) => `'${key}'`).join(', ')}`);
}

function stringField(value, { optional = false, nullable = false } = {}) {
  if (value === undefined) return optional ? undefined : reject('Required');
  if (value === null) return nullable ? null : reject('Expected string, received null');
  if (typeof value !== 'string') reject(`Expected string, received ${typeName(value)}`);
  return value;
}

function numberField(value, { optional = false, nullable = false, integer = false } = {}) {
  if (value === undefined) return optional ? undefined : reject('Required');
  if (value === null) return nullable ? null : reject('Expected number, received null');
  if (typeof value !== 'number' || !Number.isFinite(value)) reject('Expected number, received nan');
  if (integer && !Number.isInteger(value)) reject('Expected integer, received float');
  return value;
}

function enumField(value, allowed, { optional = false } = {}) {
  if (value === undefined) return optional ? undefined : reject('Required');
  if (!allowed.includes(value)) {
    reject(`Invalid enum value. Expected ${allowed.map((v) => `'${v}'`).join(' | ')}, received '${String(value)}'`);
  }
  return value;
}

function arrayField(value) {
  if (value === undefined) reject('Required');
  if (!Array.isArray(value)) reject(`Expected array, received ${typeName(value)}`);
  return value;
}

function parseRepRange(value, mode) {
  const range = objectField(value);
  const nullable = mode === 'put';
  const out = { start: numberField(range.start, { nullable }), end: numberField(range.end, { nullable }) };
  strictKeys(range, ['start', 'end']);
  return out;
}

function parseRoutineSet(value, mode) {
  const set = objectField(value);
  const nullableNumber = { optional: true, nullable: true };
  const nullableInteger = { optional: true, nullable: true, integer: true };
  const out = {
    type: enumField(set.type, SET_TYPES, { optional: true }),
    weight_kg: numberField(set.weight_kg, nullableNumber),
    reps: numberField(set.reps, nullableInteger),
    distance_meters: numberField(set.distance_meters, nullableInteger),
    duration_seconds: numberField(set.duration_seconds, nullableInteger),
    custom_metric: numberField(set.custom_metric, nullableNumber),
    rep_range: set.rep_range === undefined ? undefined : parseRepRange(set.rep_range, mode),
  };
  strictKeys(set, SET_KEYS);
  return out;
}

function parseRoutineExercise(value, mode) {
  const exercise = objectField(value);
  const nullableInteger = { optional: true, nullable: true, integer: true };
  const out = {
    exercise_template_id: stringField(exercise.exercise_template_id),
    superset_id: numberField(exercise.superset_id, nullableInteger),
    rest_seconds: numberField(exercise.rest_seconds, nullableInteger),
    notes: stringField(exercise.notes, { optional: true, nullable: true }),
    sets: arrayField(exercise.sets).map((set) => parseRoutineSet(set, mode)),
  };
  strictKeys(exercise, EXERCISE_KEYS);
  return out;
}

function parseRoutineBody(body, mode) {
  const root = objectField(body);
  const routine = objectField(root.routine);
  const out = {
    title: stringField(routine.title),
    folder_id: numberField(routine.folder_id, { optional: true, nullable: true }),
    notes: stringField(routine.notes, { optional: true, nullable: mode === 'put' }) ?? null,
    exercises: arrayField(routine.exercises).map((exercise) => parseRoutineExercise(exercise, mode)),
  };
  strictKeys(routine, ROUTINE_KEYS);
  strictKeys(root, ['routine']);
  return out;
}

function parseFolderBody(body) {
  const root = objectField(body);
  const folder = objectField(root.routine_folder);
  const title = stringField(folder.title);
  strictKeys(folder, ['title']);
  strictKeys(root, ['routine_folder']);
  return { title };
}

function parseTemplateBody(body) {
  const root = objectField(body);
  const exercise = objectField(root.exercise);
  const out = {
    title: stringField(exercise.title),
    exercise_type: enumField(exercise.exercise_type, CREATE_TYPES),
    equipment_category: enumField(exercise.equipment_category, EQUIPMENT),
    muscle_group: enumField(exercise.muscle_group, MUSCLES),
    other_muscles: exercise.other_muscles === undefined
      ? []
      : arrayField(exercise.other_muscles).map((muscle) => enumField(muscle, MUSCLES)),
  };
  strictKeys(exercise, TEMPLATE_KEYS);
  strictKeys(root, ['exercise']);
  return out;
}

function pageParam(query, name, fallback) {
  const raw = query[name];
  if (raw === undefined) return { value: fallback };
  if (!/^-?\d+$/.test(raw)) return { error: `${name} must be an integer` };
  const value = Number(raw);
  if (value < 1) return { error: `${name} must be greater than or equal to 1` };
  return { value };
}

function paging(query, max) {
  const size = pageParam(query, 'pageSize', max);
  if (size.error) return { error: json(400, { error: size.error }) };
  if (size.value > max) return { error: json(400, { error: `pageSize must be less than or equal to ${max}` }) };
  const page = pageParam(query, 'page', 1);
  if (page.error) return { error: json(400, { error: page.error }) };
  return { page: page.value, pageSize: size.value };
}

function pageOf(items, { page, pageSize }, key) {
  return { page, page_count: Math.ceil(items.length / pageSize), [key]: items.slice((page - 1) * pageSize, page * pageSize) };
}

function pick(object, snake, camel) {
  return object[snake] !== undefined ? object[snake] : object[camel];
}

function folderIdOf(value) {
  return typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
}

function routineSetFrom(input) {
  if (input === null || typeof input !== 'object') throw new TypeError('a routine set must be an object');
  const type = input.type ?? 'normal';
  if (!SET_TYPES.includes(type)) throw new TypeError(`set type must be one of ${SET_TYPES.join(', ')}`);
  const set = {
    index: 0,
    type,
    weight_kg: pick(input, 'weight_kg', 'weightKg') ?? null,
    reps: input.reps ?? null,
    distance_meters: pick(input, 'distance_meters', 'distanceMeters') ?? null,
    duration_seconds: pick(input, 'duration_seconds', 'durationSeconds') ?? null,
    custom_metric: pick(input, 'custom_metric', 'customMetric') ?? null,
  };
  const range = pick(input, 'rep_range', 'repRange');
  if (range !== undefined && range !== null) set.rep_range = { start: range.start ?? null, end: range.end ?? null };
  return set;
}

function emptyRoutineSet() {
  return routineSetFrom({});
}

function reindexRoutine(routine) {
  routine.exercises.forEach((exercise, i) => {
    exercise.index = i;
    exercise.sets.forEach((set, k) => {
      set.index = k;
    });
  });
}

function isRanged(exercise) {
  return exercise.sets.some((set) => set.rep_range !== undefined && set.rep_range !== null);
}

function copyLoggedValues(target, logged) {
  for (const key of SET_VALUE_KEYS) target[key] = logged[key] ?? null;
}

/**
 * The in-memory account behind the fake: Hevy's read and write semantics, seeds and the app-side operations.
 * @param {{seed?: 'user-kg' | 'user-lbs' | 'user-not-pro' | 'empty', key?: string, clock?: FakeClock,
 *   variants?: Variants, extraTemplates?: object[]}} [opts] `extraTemplates`: built-in templates listed besides the
 *   seed's (`extraBuiltIns`); one whose id the seed already lists is left out, and each takes its place in the list's
 *   title order
 */
export function createFakeState(opts = {}) {
  const seedName = opts.seed ?? 'empty';
  const seed = loadSeed(seedName);
  const extras = extraBuiltIns(opts.extraTemplates);
  const clock = opts.clock ?? createFakeClock();
  if (clock === null || typeof clock.now !== 'function' || typeof clock.advance !== 'function') {
    throw new TypeError('clock must be a FakeClock: {now(): string, advance(ms): void}');
  }
  let acceptedKey = opts.key ?? DEFAULT_FAKE_KEY;
  if (typeof acceptedKey !== 'string' || acceptedKey === '') throw new TypeError('key must be a non-empty string');
  let variants = mergeVariants(DEFAULT_VARIANTS, opts.variants ?? {});
  const user = clone(seed.user);
  let isPro = user.is_pro === true;
  let lastStampMs = -Infinity;
  const counters = new Map();
  const windows = new Map();

  const folders = [];
  const routines = new Map();
  const workouts = new Map();
  const templates = clone(seed.templates);
  const measurements = clone(seed.measurements);
  let templateNumber = 0;
  for (const template of extras) {
    if (!templates.some((other) => other.id === template.id)) insertTemplate(template);
  }

  for (const folder of [...seed.folders].sort((a, b) => a.index - b.index)) {
    folders.push({ id: folder.id, title: folder.title, created_at: folder.created_at, updated_at: folder.updated_at,
      createdMs: Date.parse(folder.created_at), deletedMs: null });
  }
  let nextFolderId = Math.max(FIRST_FOLDER_ID - 1, ...folders.map((folder) => folder.id)) + 1;
  for (const routine of seed.routines) {
    routines.set(routine.id, { api: clone(routine), notes: null, createdMs: Date.parse(routine.created_at), deletedMs: null });
  }
  for (const workout of seed.workouts) addSeedVersion(workout);
  for (const event of seed.events) {
    if (event.type === 'updated') addSeedVersion(event.workout);
    else if (event.type === 'deleted') addSeedDeletion(event);
  }

  function addSeedVersion(body) {
    let record = workouts.get(body.id);
    if (!record) {
      record = { id: body.id, createdMs: Date.parse(body.created_at), versions: [], deletedMs: null, deletedAt: null };
      workouts.set(body.id, record);
    }
    if (record.versions.some((version) => version.body.updated_at === body.updated_at)) return;
    record.versions.push({ fromMs: Date.parse(body.updated_at), body: clone(body) });
    record.versions.sort((a, b) => a.fromMs - b.fromMs);
  }

  function addSeedDeletion(event) {
    let record = workouts.get(event.id);
    const deletedMs = event.deleted_at === undefined ? null : Date.parse(event.deleted_at);
    if (!record) {
      record = { id: event.id, createdMs: deletedMs ?? -Infinity, versions: [], deletedMs: null, deletedAt: null };
      workouts.set(event.id, record);
    }
    record.deletedMs = deletedMs ?? record.createdMs;
    record.deletedAt = event.deleted_at ?? null;
  }

  function clockMs() {
    const ms = zonedInstantMs(clock.now());
    if (!Number.isFinite(ms)) throw new RangeError('the fake clock must return an ISO instant with Z or an offset');
    return ms;
  }

  function nowMs() {
    return Math.max(clockMs(), lastStampMs);
  }

  /** When a change to a record whose last timestamp is `previous` takes effect: never at or before `previous`. */
  function stampMsAfter(previous) {
    const now = nowMs();
    const previousMs = previous === undefined ? NaN : Date.parse(previous);
    return Number.isFinite(previousMs) ? Math.max(now, previousMs + 1) : now;
  }

  function stampAt(ms) {
    const current = clockMs();
    if (ms > current) clock.advance(ms - current);
    lastStampMs = Math.max(lastStampMs, ms);
    return isoAt(ms);
  }

  function stamp(previous) {
    return stampAt(stampMsAfter(previous));
  }

  function newUuid(kind) {
    const n = (counters.get(kind) ?? 0) + 1;
    counters.set(kind, n);
    return uuidFromHex(createHash('sha256').update(`fake-hevy/${seedName}/${kind}/${n}`).digest('hex'));
  }

  const alive = (record, now) => record.createdMs <= now && (record.deletedMs === null || record.deletedMs > now);
  const deletedBy = (record, now) => record.deletedMs !== null && record.deletedMs <= now;

  function currentVersion(record, now) {
    let chosen = record.versions[0];
    for (const version of record.versions) if (version.fromMs <= now) chosen = version;
    return chosen;
  }

  function visibleWorkouts(now) {
    return [...workouts.values()]
      .filter((record) => record.versions.length > 0 && alive(record, now))
      .map((record) => currentVersion(record, now).body)
      .sort((a, b) => Date.parse(b.start_time) - Date.parse(a.start_time) || codeUnitCompare(a.id, b.id));
  }

  function workoutEvents(now, sinceMs) {
    const out = [];
    for (const record of workouts.values()) {
      if (deletedBy(record, now)) {
        if (record.deletedMs >= sinceMs) {
          const event = { type: 'deleted', id: record.id };
          if (record.deletedAt !== null) event.deleted_at = record.deletedAt;
          out.push({ at: record.deletedMs, id: record.id, event });
        }
        continue;
      }
      if (record.versions.length === 0 || record.createdMs > now) continue;
      const body = currentVersion(record, now).body;
      const at = Date.parse(body.updated_at);
      if (at >= sinceMs) out.push({ at, id: record.id, event: { type: 'updated', workout: body } });
    }
    return out.sort((a, b) => b.at - a.at || codeUnitCompare(a.id, b.id)).map((entry) => entry.event);
  }

  function visibleFolders(now) {
    return folders.filter((folder) => alive(folder, now));
  }

  function folderView(folder, now) {
    const index = visibleFolders(now).indexOf(folder);
    return { id: folder.id, index, title: folder.title, updated_at: folder.updated_at, created_at: folder.created_at };
  }

  function orderedRoutines(now) {
    const position = new Map(visibleFolders(now).map((folder, i) => [folder.id, i]));
    const rank = (record) => position.get(record.api.folder_id) ?? Infinity;
    return [...routines.values()]
      .filter((record) => alive(record, now))
      .sort((a, b) => {
        const ra = rank(a);
        const rb = rank(b);
        if (ra !== rb) return ra < rb ? -1 : 1;
        return a.createdMs - b.createdMs || codeUnitCompare(a.api.id, b.api.id);
      });
  }

  function routineView(record) {
    const api = record.api;
    if (!variants.routineNoteReadable) return api;
    return { id: api.id, title: api.title, folder_id: api.folder_id, notes: record.notes, updated_at: api.updated_at,
      created_at: api.created_at, exercises: api.exercises };
  }

  function templateById(id) {
    return templates.find((template) => template.id === id);
  }

  function templateOrThrow(id) {
    const template = typeof id === 'string' ? templateById(id) : undefined;
    if (!template) throw new RangeError(`fake Hevy: no exercise template ${String(id)} in this account`);
    return template;
  }

  function insertTemplate(template) {
    const key = titleKey(template.title);
    let at = templates.findIndex((other) => titleKey(other.title) > key);
    if (at === -1) at = templates.length;
    templates.splice(at, 0, template);
  }

  function lastLoggedSets(templateId, now) {
    for (const workout of visibleWorkouts(now)) {
      const exercise = workout.exercises.find((candidate) => candidate.exercise_template_id === templateId);
      if (exercise) return exercise.sets;
    }
    return [];
  }

  function visibleMeasurements(now) {
    return measurements
      .filter((entry) => entry.created_at === undefined || Date.parse(entry.created_at) <= now)
      .sort((a, b) => codeUnitCompare(b.date, a.date) || (b.id ?? 0) - (a.id ?? 0));
  }

  function visibleRoutineCount(now) {
    return [...routines.values()].filter((record) => alive(record, now)).length;
  }

  function writeLimited(kind) {
    const now = nowMs();
    const current = windows.get(kind);
    if (!current || now >= current.start + WRITE_WINDOW_MS) {
      windows.set(kind, { start: now, count: 1 });
      return false;
    }
    if (current.count >= WRITE_LIMITS[kind]) return true;
    current.count += 1;
    return false;
  }

  /** A routine POST or PUT stores each exercise note trimmed at both ends, as Hevy does (H-LM-5, live 2026-12-07). */
  function routineFromBody(id, value, createdAt, updatedAt, folderId) {
    const exercises = value.exercises.map((exercise, i) => ({
      index: i,
      title: templateById(exercise.exercise_template_id).title,
      notes: typeof exercise.notes === 'string' ? exercise.notes.trim() : null,
      exercise_template_id: exercise.exercise_template_id,
      superset_id: exercise.superset_id ?? null,
      sets: exercise.sets.map((set, k) => {
        const out = { index: k, type: set.type ?? 'normal', weight_kg: set.weight_kg ?? null, reps: set.reps ?? null,
          distance_meters: set.distance_meters ?? null, duration_seconds: set.duration_seconds ?? null,
          custom_metric: set.custom_metric ?? null };
        if (set.rep_range !== undefined) {
          out.rep_range = { start: set.rep_range.start, end: set.rep_range.end };
          if (variants.fillRangedReps === 'start' && out.reps === null && out.rep_range.start !== null) {
            out.reps = out.rep_range.start;
          }
        }
        return out;
      }),
      rest_seconds: exercise.rest_seconds ?? null,
    }));
    if (variants.dropOneSet) {
      const target = exercises.find((exercise) => exercise.sets.length > 0);
      if (target) target.sets.pop();
    }
    return { id, title: value.title, folder_id: folderId, updated_at: updatedAt, created_at: createdAt, exercises };
  }

  function routineContentProblem(value, folderId, now) {
    if (folderId !== null && !visibleFolders(now).some((folder) => folder.id === folderId)) {
      return `Invalid routine folder id: ${folderId}`;
    }
    for (const exercise of value.exercises) {
      if (!templateById(exercise.exercise_template_id)) {
        return `Invalid exercise template id: ${exercise.exercise_template_id}`;
      }
    }
    const sets = value.exercises.reduce((total, exercise) => total + exercise.sets.length, 0);
    if (sets > MAX_ROUTINE_SETS) return `A routine can have at most ${MAX_ROUTINE_SETS} sets`;
    return null;
  }

  function routineWriteResponse(status, record) {
    const view = routineView(record);
    if (variants.routineEnvelope === 'array') return json(status, { routine: [view] });
    if (variants.routineEnvelope === 'empty') return empty(status);
    return json(status, { routine: view });
  }

  function parseWith(parser, body, ...args) {
    try {
      return { value: parser(body, ...args) };
    } catch (error) {
      if (error instanceof BodyError) return { error: json(400, { error: error.message }) };
      throw error;
    }
  }

  const handlers = {
    getUserInfo() {
      return json(200, { data: { ...user, is_pro: isPro } });
    },
    listWorkouts({ query }) {
      const paged = paging(query, 10);
      if (paged.error) return paged.error;
      return json(200, pageOf(visibleWorkouts(nowMs()), paged, 'workouts'));
    },
    countWorkouts() {
      return json(200, { workout_count: visibleWorkouts(nowMs()).length });
    },
    listEvents({ query }) {
      const paged = paging(query, 10);
      if (paged.error) return paged.error;
      const sinceMs = queryDateMs(query.since ?? '1970-01-01T00:00:00Z');
      if (!Number.isFinite(sinceMs)) return json(400, { error: 'since must be a valid date' });
      return json(200, pageOf(workoutEvents(nowMs(), sinceMs), paged, 'events'));
    },
    getWorkout({ id }) {
      const now = nowMs();
      const record = workouts.get(id);
      if (!record || record.versions.length === 0 || !alive(record, now)) return empty(404);
      return json(200, currentVersion(record, now).body);
    },
    listTemplates({ query }) {
      const paged = paging(query, 100);
      if (paged.error) return paged.error;
      return json(200, pageOf(templates, paged, 'exercise_templates'));
    },
    getTemplate({ id }) {
      const template = templateById(id);
      return template ? json(200, template) : empty(404);
    },
    createTemplate({ body }) {
      const parsed = parseWith(parseTemplateBody, body);
      if (parsed.error) return parsed.error;
      const value = parsed.value;
      if (!isPro && templates.filter((template) => template.is_custom === true).length >= FREE_CUSTOM_TEMPLATE_LIMIT) {
        return json(403, CUSTOM_LIMIT_BODY);
      }
      insertTemplate({
        id: newUuid('template'),
        title: value.title,
        type: READ_SIDE_TYPE[value.exercise_type] ?? value.exercise_type,
        primary_muscle_group: value.muscle_group,
        secondary_muscle_groups: value.other_muscles,
        equipment: value.equipment_category,
        is_custom: true,
        thumbnail_url: null,
      });
      templateNumber += 1;
      return json(200, { id: templateNumber });
    },
    getExerciseHistory({ id, query }) {
      const bounds = {};
      for (const name of ['start_date', 'end_date']) {
        if (query[name] === undefined) continue;
        bounds[name] = queryDateMs(query[name]);
        if (!Number.isFinite(bounds[name])) return json(400, { error: 'Invalid request parameters or date format' });
      }
      const history = [];
      for (const workout of visibleWorkouts(nowMs())) {
        const start = Date.parse(workout.start_time);
        if (bounds.start_date !== undefined && start < bounds.start_date) continue;
        if (bounds.end_date !== undefined && start > bounds.end_date) continue;
        for (const exercise of workout.exercises) {
          if (exercise.exercise_template_id !== id) continue;
          for (const set of exercise.sets) {
            history.push({
              workout_id: workout.id,
              workout_title: workout.title,
              workout_start_time: workout.start_time,
              workout_end_time: workout.end_time,
              exercise_template_id: id,
              weight_kg: set.weight_kg,
              reps: set.reps,
              distance_meters: set.distance_meters,
              duration_seconds: set.duration_seconds,
              rpe: set.rpe,
              custom_metric: set.custom_metric,
              set_type: set.type,
            });
          }
        }
      }
      return json(200, { exercise_history: history });
    },
    listMeasurements({ query }) {
      const paged = paging(query, 10);
      if (paged.error) return paged.error;
      return json(200, pageOf(visibleMeasurements(nowMs()), paged, 'body_measurements'));
    },
    listRoutines({ query }) {
      const paged = paging(query, 10);
      if (paged.error) return paged.error;
      return json(200, pageOf(orderedRoutines(nowMs()).map(routineView), paged, 'routines'));
    },
    getRoutine({ id }) {
      const record = routines.get(id);
      if (!record || !alive(record, nowMs())) return json(404, { error: 'Routine not found' });
      return json(200, { routine: routineView(record) });
    },
    createRoutine({ body }) {
      const parsed = parseWith(parseRoutineBody, body, 'post');
      if (parsed.error) return parsed.error;
      const value = parsed.value;
      if (value.folder_id === undefined) return json(400, { error: 'Invalid routine folder id: undefined' });
      const now = nowMs();
      const problem = routineContentProblem(value, value.folder_id, now);
      if (problem) return json(400, { error: problem });
      if (!isPro && visibleRoutineCount(now) >= FREE_ROUTINE_LIMIT) return json(403, ROUTINE_LIMIT_BODY);
      const at = stamp();
      const id = newUuid('routine');
      const record = { api: routineFromBody(id, value, at, at, value.folder_id), notes: value.notes,
        createdMs: Date.parse(at), deletedMs: null };
      routines.set(id, record);
      return routineWriteResponse(201, record);
    },
    updateRoutine({ id, body }) {
      const parsed = parseWith(parseRoutineBody, body, 'put');
      if (parsed.error) return parsed.error;
      const value = parsed.value;
      const record = routines.get(id);
      if (!record || !alive(record, nowMs())) {
        return json(404, { error: "Routine doesn't exist or doesn't belong to the user" });
      }
      const at = variants.keepUpdatedAt ? nowMs() : stampMsAfter(record.api.updated_at);
      const folderId = value.folder_id === undefined ? record.api.folder_id : value.folder_id;
      const movedTo = folderId === record.api.folder_id ? null : folderId;
      const problem = routineContentProblem(value, movedTo, at);
      if (problem) return json(400, { error: problem });
      const updatedAt = variants.keepUpdatedAt ? record.api.updated_at : stampAt(at);
      record.api = routineFromBody(id, value, record.api.created_at, updatedAt, folderId);
      record.notes = value.notes;
      return routineWriteResponse(200, record);
    },
    listFolders({ query }) {
      const paged = paging(query, 10);
      if (paged.error) return paged.error;
      const now = nowMs();
      return json(200, pageOf(visibleFolders(now).map((folder) => folderView(folder, now)), paged, 'routine_folders'));
    },
    createFolder({ body }) {
      const parsed = parseWith(parseFolderBody, body);
      if (parsed.error) return parsed.error;
      const at = stamp();
      const folder = { id: nextFolderId, title: parsed.value.title, created_at: at, updated_at: at,
        createdMs: Date.parse(at), deletedMs: null };
      nextFolderId += 1;
      const below = folders.findIndex((other) => other.createdMs <= folder.createdMs);
      folders.splice(below === -1 ? folders.length : below, 0, folder);
      const view = folderView(folder, nowMs());
      // Live (H-RT-2, 2026-12-07): `{routine_folder: folder}`; the variant "bare" gives the documented bare folder.
      return json(201, variants.folderEnvelope === 'wrapped' ? { routine_folder: view } : view);
    },
    getFolder({ id }) {
      const now = nowMs();
      const folder = folders.find((candidate) => String(candidate.id) === id);
      if (folder && alive(folder, now)) return json(200, folderView(folder, now));
      if (folder && deletedBy(folder, now)) return json(404, { error: 'Routine folder not found' });
      return empty(404);
    },
  };

  function matchRoute(method, path) {
    if (!path.startsWith('/')) return null;
    const segments = path.slice(1).split('/');
    for (const [routeMethod, pattern, name] of ROUTES) {
      if (routeMethod !== method || pattern.length !== segments.length) continue;
      let id;
      let matched = true;
      for (let i = 0; i < pattern.length && matched; i += 1) {
        if (pattern[i] === ':id') {
          try {
            id = decodeURIComponent(segments[i]);
          } catch {
            matched = false;
          }
          if (id === '') matched = false;
        } else if (pattern[i] !== segments[i]) {
          matched = false;
        }
      }
      if (matched) return { name, id };
    }
    return null;
  }

  /**
   * Answers one request the way Hevy's API would.
   * @param {FakeRequest} request
   * @returns {FakeResponse}
   */
  function handle(request) {
    const route = matchRoute(request.method, request.path);
    if (!route) {
      return { status: 404, contentType: HTML_TYPE, body: expressErrorPage(`Cannot ${request.method} ${request.path}`) };
    }
    if (acceptedKey === null || request.apiKey !== acceptedKey) {
      return { status: 401, contentType: HTML_TYPE, body: 'InvalidApiKey' };
    }
    const kind = WRITE_KIND[route.name];
    if (kind && writeLimited(kind)) return empty(429);
    let body;
    if (request.method !== 'GET' && request.bodyText !== '' && /json/i.test(request.contentType ?? '')) {
      try {
        body = JSON.parse(request.bodyText);
      } catch {
        return { status: 400, contentType: HTML_TYPE, body: expressErrorPage('Bad Request') };
      }
    }
    return handlers[route.name]({ id: route.id, query: request.query, body });
  }

  function requireRoutine(id) {
    const record = routines.get(id);
    if (!record || !alive(record, nowMs())) throw new RangeError(`fake Hevy: no routine ${String(id)}`);
    return record;
  }

  function requireWorkout(id) {
    const record = workouts.get(id);
    const now = nowMs();
    if (!record || record.versions.length === 0 || !alive(record, now)) {
      throw new RangeError(`fake Hevy: no workout ${String(id)}`);
    }
    return { record, now };
  }

  function loggedExercises(exercises) {
    if (!Array.isArray(exercises)) throw new TypeError('exercises must be an array');
    return exercises.map((input, i) => {
      if (input === null || typeof input !== 'object') throw new TypeError('each exercise must be an object');
      const templateId = pick(input, 'exercise_template_id', 'templateId');
      const template = templateOrThrow(templateId);
      const sets = input.sets ?? [];
      if (!Array.isArray(sets)) throw new TypeError('exercise sets must be an array');
      return {
        index: i,
        title: template.title,
        notes: input.notes ?? null,
        exercise_template_id: template.id,
        superset_id: pick(input, 'superset_id', 'supersetId') ?? null,
        sets: sets.map((set, k) => {
          if (set === null || typeof set !== 'object') throw new TypeError('each set must be an object');
          const type = set.type ?? 'normal';
          if (!SET_TYPES.includes(type)) throw new TypeError(`set type must be one of ${SET_TYPES.join(', ')}`);
          return {
            index: k,
            type,
            weight_kg: pick(set, 'weight_kg', 'weightKg') ?? null,
            reps: set.reps ?? null,
            distance_meters: pick(set, 'distance_meters', 'distanceMeters') ?? null,
            duration_seconds: pick(set, 'duration_seconds', 'durationSeconds') ?? null,
            rpe: set.rpe ?? null,
            custom_metric: pick(set, 'custom_metric', 'customMetric') ?? null,
          };
        }),
      };
    });
  }

  function workoutBody(fields) {
    return {
      id: fields.id,
      title: fields.title,
      routine_id: fields.routine_id,
      description: fields.description,
      start_time: fields.start_time,
      end_time: fields.end_time,
      updated_at: fields.updated_at,
      created_at: fields.created_at,
      media: fields.media,
      exercises: fields.exercises,
    };
  }

  function defaultWorkoutTitle(startMs) {
    const hour = new Date(startMs).getUTCHours();
    if (hour < 12) return 'Morning Workout';
    if (hour < 17) return 'Afternoon Workout';
    return 'Evening Workout';
  }

  function automaticUpdate(routine, workout, { updateRoutineValues, rangedExempt, structure }) {
    const used = new Map();
    const matchFor = (templateId) => {
      const seen = used.get(templateId) ?? 0;
      used.set(templateId, seen + 1);
      return routine.exercises.filter((exercise) => exercise.exercise_template_id === templateId)[seen];
    };
    const takesValues = (exercise) => updateRoutineValues && (!isRanged(exercise) || !rangedExempt);
    const applyValues = (target, logged, ranged) => {
      copyLoggedValues(target, logged);
      if (ranged) delete target.rep_range;
    };
    if (structure === 'update') {
      routine.exercises = workout.exercises.map((logged) => {
        const matched = matchFor(logged.exercise_template_id);
        const ranged = matched ? isRanged(matched) : false;
        const sets = logged.sets.map((loggedSet, k) => {
          const base = matched ? (matched.sets[k] ?? matched.sets[matched.sets.length - 1]) : undefined;
          if (!base) {
            const fresh = emptyRoutineSet();
            fresh.type = loggedSet.type;
            copyLoggedValues(fresh, loggedSet);
            return fresh;
          }
          const set = clone(base);
          set.type = loggedSet.type;
          if (takesValues(matched)) applyValues(set, loggedSet, ranged);
          return set;
        });
        return {
          index: 0,
          title: logged.title,
          notes: matched ? matched.notes : null,
          exercise_template_id: logged.exercise_template_id,
          superset_id: logged.superset_id,
          sets,
          rest_seconds: matched ? matched.rest_seconds : null,
        };
      });
    } else if (updateRoutineValues) {
      for (const logged of workout.exercises) {
        const matched = matchFor(logged.exercise_template_id);
        if (!matched || !takesValues(matched)) continue;
        const ranged = isRanged(matched);
        const count = Math.min(matched.sets.length, logged.sets.length);
        for (let k = 0; k < count; k += 1) applyValues(matched.sets[k], logged.sets[k], ranged);
      }
    }
    reindexRoutine(routine);
  }

  function prefilledSets(oldSets, logged) {
    return oldSets.map((oldSet, k) => {
      const set = emptyRoutineSet();
      set.type = oldSet.type;
      const source = logged.length > 0 ? (logged[k] ?? logged[logged.length - 1]) : undefined;
      if (source) copyLoggedValues(set, source);
      return set;
    });
  }

  function loggedAsRoutineSets(logged) {
    return logged.map((loggedSet) => {
      const set = emptyRoutineSet();
      set.type = loggedSet.type;
      copyLoggedValues(set, loggedSet);
      return set;
    });
  }

  function applyEdit(routine, op, now) {
    if (op === null || typeof op !== 'object') throw new TypeError('each appEdit op must be an object');
    const exerciseAt = (i) => {
      if (!Number.isInteger(i) || i < 0 || i >= routine.exercises.length) {
        throw new RangeError(`appEdit ${op.op}: no exercise at index ${String(i)}`);
      }
      return routine.exercises[i];
    };
    const setAt = (exercise, k) => {
      if (!Number.isInteger(k) || k < 0 || k >= exercise.sets.length) {
        throw new RangeError(`appEdit ${op.op}: no set at index ${String(k)}`);
      }
      return exercise.sets[k];
    };
    const position = (value, length, what) => {
      const at = value ?? length;
      if (!Number.isInteger(at) || at < 0 || at > length) {
        throw new RangeError(`appEdit ${op.op}: bad ${what} ${String(value)}`);
      }
      return at;
    };
    const explicitSets = (sets) => {
      if (!Array.isArray(sets)) throw new TypeError(`appEdit ${op.op}: sets must be an array`);
      return sets.map(routineSetFrom);
    };
    switch (op.op) {
      case 'swap': {
        const old = exerciseAt(op.exercise);
        const template = templateOrThrow(op.templateId);
        routine.exercises[op.exercise] = {
          index: 0,
          title: template.title,
          notes: null,
          exercise_template_id: template.id,
          superset_id: old.superset_id,
          sets: op.sets === undefined ? prefilledSets(old.sets, lastLoggedSets(template.id, now)) : explicitSets(op.sets),
          rest_seconds: old.rest_seconds,
        };
        break;
      }
      case 'addExercise': {
        const template = templateOrThrow(op.templateId);
        const at = position(op.at, routine.exercises.length, 'position');
        let sets;
        if (op.sets !== undefined) sets = explicitSets(op.sets);
        else {
          const logged = lastLoggedSets(template.id, now);
          sets = logged.length > 0 ? loggedAsRoutineSets(logged) : [emptyRoutineSet()];
        }
        routine.exercises.splice(at, 0, {
          index: 0,
          title: template.title,
          notes: op.notes ?? null,
          exercise_template_id: template.id,
          superset_id: op.superset_id ?? op.supersetId ?? null,
          sets,
          rest_seconds: op.rest_seconds ?? op.restSeconds ?? null,
        });
        break;
      }
      case 'removeExercise':
        exerciseAt(op.exercise);
        routine.exercises.splice(op.exercise, 1);
        break;
      case 'moveExercise': {
        const moved = exerciseAt(op.from);
        routine.exercises.splice(op.from, 1);
        routine.exercises.splice(position(op.to, routine.exercises.length, 'target'), 0, moved);
        break;
      }
      case 'addSet': {
        const exercise = exerciseAt(op.exercise);
        const at = position(op.at, exercise.sets.length, 'position');
        let set;
        if (op.set !== undefined) set = routineSetFrom(op.set);
        else set = exercise.sets.length > 0 ? clone(exercise.sets[exercise.sets.length - 1]) : emptyRoutineSet();
        exercise.sets.splice(at, 0, set);
        break;
      }
      case 'removeSet': {
        const exercise = exerciseAt(op.exercise);
        setAt(exercise, op.set);
        exercise.sets.splice(op.set, 1);
        break;
      }
      case 'moveSet': {
        const exercise = exerciseAt(op.exercise);
        const moved = setAt(exercise, op.from);
        exercise.sets.splice(op.from, 1);
        exercise.sets.splice(position(op.to, exercise.sets.length, 'target'), 0, moved);
        break;
      }
      case 'editSet': {
        const set = setAt(exerciseAt(op.exercise), op.set);
        if (op.type !== undefined) {
          if (!SET_TYPES.includes(op.type)) throw new TypeError(`set type must be one of ${SET_TYPES.join(', ')}`);
          set.type = op.type;
        }
        for (const key of SET_VALUE_KEYS) if (op[key] !== undefined) set[key] = op[key];
        if (op.rep_range === null) delete set.rep_range;
        else if (op.rep_range !== undefined) {
          set.rep_range = { start: op.rep_range.start ?? null, end: op.rep_range.end ?? null };
        }
        break;
      }
      case 'setRest':
        exerciseAt(op.exercise).rest_seconds = op.seconds ?? null;
        break;
      case 'setSuperset':
        exerciseAt(op.exercise).superset_id = op.supersetId ?? null;
        break;
      case 'editNote':
        if (typeof op.text !== 'string') throw new TypeError('appEdit editNote: text must be a string');
        exerciseAt(op.exercise).notes = op.text;
        break;
      case 'clearNote':
        exerciseAt(op.exercise).notes = null;
        break;
      case 'appendNote': {
        if (typeof op.text !== 'string') throw new TypeError('appEdit appendNote: text must be a string');
        const exercise = exerciseAt(op.exercise);
        exercise.notes = exercise.notes ? `${exercise.notes}\n${op.text}` : op.text;
        break;
      }
      case 'rename':
        if (typeof op.title !== 'string' || op.title === '') throw new TypeError('appEdit rename: title must be a string');
        routine.title = op.title;
        break;
      case 'moveToFolder': {
        const folderId = folderIdOf(op.folderId ?? null);
        if (folderId !== null && !visibleFolders(now).some((folder) => folder.id === folderId)) {
          throw new RangeError(`appEdit moveToFolder: no folder ${String(folderId)}`);
        }
        routine.folder_id = folderId;
        break;
      }
      default:
        throw new TypeError(`appEdit: unknown op ${JSON.stringify(op.op)}`);
    }
  }

  const control = {
    clock,
    /**
     * A workout saved in the app, with Hevy's automatic routine update.
     * @param {{routineId?: string | null, startTime: string, endTime: string, exercises: object[],
     *   updateRoutineValues?: boolean, rangedExempt?: boolean, structure?: 'keep' | 'update', title?: string,
     *   description?: string}} input
     */
    logWorkout(input) {
      if (input === null || typeof input !== 'object') throw new TypeError('logWorkout takes an object');
      const { routineId = null, updateRoutineValues = true, rangedExempt = true, structure = 'keep',
        description = '' } = input;
      if (!['keep', 'update'].includes(structure)) throw new TypeError('structure must be "keep" or "update"');
      if (routineId !== null && typeof routineId !== 'string') throw new TypeError('routineId must be a string or null');
      const startMs = parseInstant(input.startTime, 'startTime');
      const endMs = parseInstant(input.endTime, 'endTime');
      const exercises = loggedExercises(input.exercises);
      const record = routineId === null ? undefined : routines.get(routineId);
      const routine = record && alive(record, nowMs()) ? record : undefined;
      const createdAt = stamp();
      const body = workoutBody({
        id: newUuid('workout'),
        title: input.title ?? (routine ? routine.api.title : defaultWorkoutTitle(startMs)),
        routine_id: routineId,
        description,
        start_time: startTimeText(startMs),
        end_time: startTimeText(endMs),
        updated_at: createdAt,
        created_at: createdAt,
        media: [],
        exercises,
      });
      const createdMs = Date.parse(createdAt);
      workouts.set(body.id, { id: body.id, createdMs, versions: [{ fromMs: createdMs, body }], deletedMs: null,
        deletedAt: null });
      if (routine && (updateRoutineValues || structure === 'update')) {
        const updatedMs = Math.max(createdMs + AUTO_UPDATE_DELAY_MS, stampMsAfter(routine.api.updated_at));
        automaticUpdate(routine.api, body, { updateRoutineValues, rangedExempt, structure });
        routine.api.updated_at = stampAt(updatedMs);
      }
      return clone(body);
    },
    /**
     * Amends a workout (an `updated` event with a new `updated_at`).
     * @param {string} id
     * @param {((workout: object) => object | void) | object} mutate
     */
    editWorkout(id, mutate) {
      const { record, now } = requireWorkout(id);
      const current = currentVersion(record, now).body;
      const draft = clone(current);
      let next;
      if (typeof mutate === 'function') next = mutate(draft) ?? draft;
      else if (mutate !== null && typeof mutate === 'object') next = { ...draft, ...clone(mutate) };
      else throw new TypeError('editWorkout takes a function or a patch object');
      if (next === null || typeof next !== 'object') throw new TypeError('editWorkout: mutate must leave a workout object');
      const startMs = parseInstant(next.start_time, 'start_time');
      const endMs = parseInstant(next.end_time, 'end_time');
      const exercises = loggedExercises(next.exercises ?? []);
      const updatedAt = stamp(current.updated_at);
      const body = workoutBody({
        id: current.id,
        title: next.title ?? current.title,
        routine_id: next.routine_id === undefined ? current.routine_id : next.routine_id,
        description: next.description ?? '',
        start_time: startTimeText(startMs),
        end_time: startTimeText(endMs),
        updated_at: updatedAt,
        created_at: current.created_at,
        media: Array.isArray(next.media) ? next.media : [],
        exercises,
      });
      const fromMs = Date.parse(updatedAt);
      const later = record.versions.findIndex((version) => version.fromMs > fromMs);
      record.versions.splice(later === -1 ? record.versions.length : later, 0, { fromMs, body });
      return clone(body);
    },
    /** @param {string} id */
    deleteWorkout(id) {
      const { record, now } = requireWorkout(id);
      record.deletedAt = stamp(currentVersion(record, now).body.updated_at);
      record.deletedMs = Date.parse(record.deletedAt);
    },
    /**
     * Changes made in the app's routine editor; bumps `updated_at`.
     * @param {string} routineId
     * @param {object[]} ops
     */
    appEdit(routineId, ops) {
      const record = requireRoutine(routineId);
      if (!Array.isArray(ops)) throw new TypeError('appEdit takes an array of ops');
      const routine = clone(record.api);
      const at = stampMsAfter(record.api.updated_at);
      for (const op of ops) applyEdit(routine, op, at);
      reindexRoutine(routine);
      routine.updated_at = stampAt(at);
      record.api = routine;
      return clone(routineView(record));
    },
    /**
     * A save from hevy.com's routine editor.
     * @param {string} routineId
     * @param {{repRangeMode?: boolean}} [options]
     */
    webEditorSave(routineId, { repRangeMode = false } = {}) {
      const record = requireRoutine(routineId);
      const routine = clone(record.api);
      for (const exercise of routine.exercises) {
        exercise.notes = null;
        if (!repRangeMode) for (const set of exercise.sets) delete set.rep_range;
      }
      routine.updated_at = stamp(record.api.updated_at);
      record.api = routine;
      record.notes = null;
      return clone(routineView(record));
    },
    /** @param {string} id */
    deleteRoutine(id) {
      const record = requireRoutine(id);
      record.deletedMs = Date.parse(stamp(record.api.updated_at));
    },
    /** @param {number} id */
    deleteFolder(id) {
      const now = nowMs();
      const folder = folders.find((candidate) => candidate.id === folderIdOf(id) && alive(candidate, now));
      if (!folder) throw new RangeError(`fake Hevy: no folder ${String(id)}`);
      folder.deletedMs = Date.parse(stamp(folder.updated_at));
    },
    /** @param {boolean} value */
    setPro(value) {
      if (typeof value !== 'boolean') throw new TypeError('setPro takes a boolean');
      isPro = value;
    },
    revokeKey() {
      acceptedKey = null;
    },
    /** @param {string} key */
    setKey(key) {
      if (typeof key !== 'string' || key === '') throw new TypeError('setKey takes a non-empty string');
      acceptedKey = key;
    },
    /** @param {Variants} patch */
    setVariants(patch) {
      variants = mergeVariants(variants, patch);
    },
    /** A deep copy of the account as Hevy holds it now, including each routine's stored routine-level note. */
    snapshot() {
      const now = nowMs();
      return clone({
        at: isoAt(now),
        user: { ...user, is_pro: isPro },
        keyRevoked: acceptedKey === null,
        variants,
        folders: visibleFolders(now).map((folder) => folderView(folder, now)),
        routines: orderedRoutines(now).map((record) => ({ id: record.api.id, title: record.api.title,
          folder_id: record.api.folder_id, notes: record.notes, updated_at: record.api.updated_at,
          created_at: record.api.created_at, exercises: record.api.exercises })),
        workouts: visibleWorkouts(now),
        templates,
        bodyMeasurements: visibleMeasurements(now),
        deleted: {
          folders: folders.filter((folder) => deletedBy(folder, now)).map((folder) => folder.id),
          routines: [...routines.values()].filter((record) => deletedBy(record, now)).map((record) => record.api.id),
          workouts: [...workouts.values()].filter((record) => deletedBy(record, now))
            .map((record) => ({ id: record.id, deleted_at: record.deletedAt })),
        },
      });
    },
  };

  return {
    handle,
    control,
    /** The fake's current time as an ISO instant (never earlier than a timestamp it wrote). */
    now: () => isoAt(nowMs()),
  };
}
