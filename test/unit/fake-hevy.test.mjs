import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { inspect } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { DEFAULT_VARIANTS, startFakeHevy } from '../fake-hevy/server.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TEST_ROOT = path.resolve(HERE, '..');
const REPO_ROOT = path.resolve(TEST_ROOT, '..');
const FIXTURES = path.join(TEST_ROOT, 'fixtures', 'hevy');

const TEST_KEY = 'f4ke0017-7e57-4c0d-9a1b-2c3d4e5f6a7b';
const SECOND_KEY = 'f4ke0017-5ec0-4d1e-8b2a-7c6d5e4f3a2b';
const WRONG_KEY = 'f4ke0017-0bad-4bad-8bad-000000000bad';
const SENTINEL_KEY = 'f4ke0017-5e47-4e11-8a00-000000000017';
const SENTINEL_VARIABLE = 'GYM_PLANNER_FAKE_HEVY_TEST_SENTINEL';
const NOW = '2026-11-20T12:00:00.000Z';
const FULL_PULL_AT = '2026-11-12T08:00:00.000Z';
const JSON_TYPE = 'application/json; charset=utf-8';
const HTML_TYPE = 'text/html; charset=utf-8';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const FIVE_MINUTES = 5 * 60 * 1000;
const WINDOW_START = '2026-11-20T12:02:30.000Z';
const REQUEST_TIMEOUT_MS = 10_000;
const T = { timeout: 30_000 };

const UPPER = '8c78d01a-8bf0-4846-a21f-78ed5ebf1cc6';
const LOWER = '67acf6ba-b6ed-49a6-bfe0-aacda663417d';
const DAY1 = '787f9088-eb5a-476c-9cc1-9967b7b20585';
const PLANNER_FOLDER = 2210457;
const MOBILITY_FOLDER = 2041718;
const ARCHIVE_FOLDER = 1802233;
const UPPER_1111 = '2e539ad8-819d-470c-aade-fd3f15d63c32';
const DELETED_WORKOUT = '663e0a20-02f1-42a6-b259-3d0931047c84';
const CUSTOM_USED = 'b58f93c5-e752-4fa3-bb84-89e5dc516822';
const CUSTOM_UNUSED = 'bfda897f-3734-4a6b-838e-d7128c2388de';
const ZERO_ID = '00000000-0000-0000-0000-000000000000';
const UNKNOWN_UUID = '11111111-2222-4333-8444-555555555555';

const PAGE_SIZE_10 = { error: 'pageSize must be less than or equal to 10' };
const ROUTINE_NOT_FOUND = { error: 'Routine not found' };
const FOLDER_NOT_FOUND = { error: 'Routine folder not found' };
const PUT_NOT_FOUND = { error: "Routine doesn't exist or doesn't belong to the user" };
const INVALID_KEY_BODY = 'InvalidApiKey';

const CONTROL_OPERATIONS = [
  'inject', 'clearFaults', 'logWorkout', 'editWorkout', 'deleteWorkout', 'appEdit', 'webEditorSave',
  'deleteRoutine', 'deleteFolder', 'setPro', 'revokeKey', 'setKey', 'setVariants', 'snapshot',
];

function readFixture(rel) {
  return JSON.parse(fs.readFileSync(path.join(FIXTURES, ...rel.split('/')), 'utf8'));
}

const fxBody = (rel) => readFixture(rel).response.body;

function fixtureFiles(dir) {
  return fs.readdirSync(path.join(FIXTURES, dir))
    .filter((name) => name.endsWith('.json'))
    .sort()
    .map((name) => `${dir}/${name}`);
}

const ms = (iso) => Date.parse(iso);
const plusMs = (iso, delta) => new Date(ms(iso) + delta).toISOString();
const clone = (value) => structuredClone(value);

function pageOf(items, page, size, key) {
  return { page, page_count: Math.ceil(items.length / size), [key]: items.slice((page - 1) * size, page * size) };
}

const eventTime = (event) => ms(event.type === 'updated' ? event.workout.updated_at : event.deleted_at);

function feedOf(workouts, tombstones) {
  return [...workouts.map((workout) => ({ type: 'updated', workout })), ...tombstones]
    .sort((a, b) => eventTime(b) - eventTime(a));
}

const feedSince = (feed, since) => feed.filter((event) => eventTime(event) >= ms(since));

function historyOf(workoutsNewestFirst, templateId, { start, end } = {}) {
  const entries = [];
  for (const workout of workoutsNewestFirst) {
    if (start !== undefined && ms(workout.start_time) < ms(start)) continue;
    if (end !== undefined && ms(workout.start_time) > ms(end)) continue;
    for (const exercise of workout.exercises) {
      if (exercise.exercise_template_id !== templateId) continue;
      for (const set of exercise.sets) {
        entries.push({
          workout_id: workout.id,
          workout_title: workout.title,
          workout_start_time: workout.start_time,
          workout_end_time: workout.end_time,
          exercise_template_id: templateId,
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
  return { exercise_history: entries };
}

const KG = (() => {
  const pull = [1, 2, 3].flatMap((page) => fxBody(`user-kg/workouts-page-${page}.json`).workouts);
  const events = [1, 2].flatMap((page) => fxBody(`user-kg/workout-events-page-${page}.json`).events);
  const current = new Map(pull.map((workout) => [workout.id, workout]));
  const tombstones = [];
  for (const event of events) {
    if (event.type === 'updated') current.set(event.workout.id, event.workout);
    else {
      current.delete(event.id);
      tombstones.push(event);
    }
  }
  const workouts = [...current.values()].sort((a, b) => ms(b.start_time) - ms(a.start_time));
  const templates = [1, 2].flatMap((page) => fxBody(`user-kg/exercise-templates-page-${page}.json`).exercise_templates);
  return {
    userInfo: fxBody('user-kg/user-info.json'),
    workouts,
    feed: feedOf(workouts, tombstones),
    templates,
    titles: new Map(templates.map((template) => [template.id, template.title])),
    routines: fxBody('user-kg/routines-page-1.json').routines,
    folders: fxBody('user-kg/routine-folders-page-1.json').routine_folders,
    measurements: fxBody('user-kg/body-measurements-page-1.json').body_measurements,
  };
})();

const LBS = (() => {
  const workouts = fxBody('user-lbs/workouts-page-1.json').workouts;
  const templates = [1, 2].flatMap((page) => fxBody(`user-lbs/exercise-templates-page-${page}.json`).exercise_templates);
  return { workouts, templates, feed: feedOf(workouts, []) };
})();

const STATE_A = fxBody('routine-states/a-planner-written/routine.json').routine;
const STATE_A_FOLDER = fxBody('routine-states/a-planner-written/routine-folder.json');
const STATE_B = fxBody('routine-states/b-after-auto-update/routine.json').routine;
const STATE_B_WORKOUT = fxBody('routine-states/b-after-auto-update/workout.json');
const STATE_B_EVENTS = readFixture('routine-states/b-after-auto-update/workout-events-page-1.json');
const STATE_C = fxBody('routine-states/c-after-app-edit/routine.json').routine;
const STATE_D = readFixture('routine-states/d-deleted/routine.json').response;

const kgRoutine = (id) => clone(KG.routines.find((routine) => routine.id === id));
const kgWorkout = (id) => clone(KG.workouts.find((workout) => workout.id === id));

function lastLoggedSets(templateId) {
  for (const workout of KG.workouts) {
    const exercise = workout.exercises.find((candidate) => candidate.exercise_template_id === templateId);
    if (exercise) return exercise.sets;
  }
  return [];
}

function fakeClock(startIso) {
  let current = ms(startIso);
  return {
    now: () => new Date(current).toISOString(),
    advance: (delta) => {
      current += delta;
    },
  };
}

function moveClockTo(clock, iso) {
  const delta = ms(iso) - ms(clock.now());
  assert.ok(delta >= 0, `the test clock only moves forward (${clock.now()} to ${iso})`);
  clock.advance(delta);
}

function target(pathname, query = {}) {
  const search = new URLSearchParams(query).toString();
  return search ? `${pathname}?${search}` : pathname;
}

async function exchange(fake, url, init, signal = AbortSignal.timeout(REQUEST_TIMEOUT_MS)) {
  const res = await fetch(fake.url + url, { ...init, signal });
  const bytes = Buffer.from(await res.arrayBuffer());
  return { status: res.status, type: res.headers.get('content-type'), headers: res.headers, bytes, text: bytes.toString('utf8') };
}

async function send(fake, method, url, { key = fake.key, body, signal } = {}) {
  const headers = {};
  if (key !== null) headers['api-key'] = key;
  let payload;
  if (body !== undefined) {
    headers['content-type'] = 'application/json';
    payload = JSON.stringify(body);
  }
  return exchange(fake, url, { method, headers, body: payload }, signal);
}

async function sendRaw(fake, method, url, { key = fake.key, contentType, text } = {}) {
  const headers = {};
  if (key !== null) headers['api-key'] = key;
  if (contentType !== undefined) headers['content-type'] = contentType;
  return exchange(fake, url, { method, headers, body: text });
}

const get = (fake, url, options) => send(fake, 'GET', url, options);
const parse = (res) => JSON.parse(res.text);

async function accountState(fake) {
  const state = await fake.control.snapshot();
  delete state.at;
  return state;
}

function firstDifference(actual, expected) {
  let i = 0;
  while (i < actual.length && i < expected.length && actual[i] === expected[i]) i += 1;
  const from = Math.max(0, i - 60);
  return `offset ${i}: got ${JSON.stringify(actual.slice(from, i + 60))}, want ${JSON.stringify(expected.slice(from, i + 60))}`;
}

function assertJson(res, status, expected, label = 'response') {
  assert.equal(res.status, status, `${label}: status ${res.status}, body ${res.text.slice(0, 300)}`);
  assert.equal(res.type, JSON_TYPE, `${label}: content-type`);
  const want = JSON.stringify(expected);
  if (res.text === want) return;
  let parsed;
  try {
    parsed = JSON.parse(res.text);
  } catch {
    assert.fail(`${label}: body is not JSON: ${res.text.slice(0, 300)}`);
  }
  assert.deepStrictEqual(parsed, expected, `${label}: body`);
  assert.fail(`${label}: same JSON value, different bytes (key order, spacing or escaping); ${firstDifference(res.text, want)}`);
}

function assertText(res, status, type, text, label = 'response') {
  assert.equal(res.status, status, `${label}: status ${res.status}, body ${res.text.slice(0, 300)}`);
  assert.equal(res.type, type, `${label}: content-type`);
  assert.equal(res.text, text, `${label}: body`);
  assert.ok(res.bytes.equals(Buffer.from(text, 'utf8')), `${label}: bytes`);
}

function assertEmpty(res, status, label = 'response') {
  assert.equal(res.status, status, `${label}: status ${res.status}, body ${res.text.slice(0, 300)}`);
  assert.equal(res.bytes.length, 0, `${label}: empty body expected, got ${JSON.stringify(res.text.slice(0, 120))}`);
}

const assertInvalidKey = (res, label) => assertText(res, 401, HTML_TYPE, INVALID_KEY_BODY, label);

function expressPage(message) {
  return '<!DOCTYPE html>\n<html lang="en">\n<head>\n<meta charset="utf-8">\n<title>Error</title>\n</head>\n'
    + `<body>\n<pre>${message}</pre>\n</body>\n</html>\n`;
}

const html404 = (method, pathname) => expressPage(`Cannot ${method} ${pathname}`);

function assertExchange(res, expected, label) {
  if (typeof expected.body === 'string') {
    assert.equal(res.status, expected.status, `${label}: status`);
    const type = expected.headers?.['content-type'];
    if (type !== undefined) assert.equal(res.type, type, `${label}: content-type`);
    assert.equal(res.text, expected.body, `${label}: body`);
    assert.ok(res.bytes.equals(Buffer.from(expected.body, 'utf8')), `${label}: bytes`);
    return;
  }
  assertJson(res, expected.status, expected.body, label);
}

async function closeFake(fake) {
  if (!fake) return;
  const outcome = await Promise.race([fake.close().then(() => 'closed'), delay(5000, 'still open', { ref: false })]);
  assert.equal(outcome, 'closed', 'close() resolves within 5 seconds');
}

async function startShared(seed, at) {
  return startFakeHevy({ seed, key: TEST_KEY, clock: fakeClock(at) });
}

async function freePort() {
  const probe = net.createServer();
  await new Promise((resolve) => probe.listen(0, '127.0.0.1', resolve));
  const { port } = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  return port;
}

async function stopChild(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  const exited = new Promise((resolve) => child.once('exit', resolve));
  child.kill();
  await Promise.race([exited, delay(5000, undefined, { ref: false })]);
}

async function withFake({ seed = 'user-kg', at = NOW, variants } = {}, run) {
  const clock = fakeClock(at);
  const options = { seed, key: TEST_KEY, clock };
  if (variants !== undefined) options.variants = variants;
  const fake = await startFakeHevy(options);
  let failure = null;
  try {
    await run(fake, clock);
  } catch (err) {
    failure = err;
  }
  try {
    await closeFake(fake);
  } catch (err) {
    failure ??= err;
  }
  if (failure) throw failure;
}

async function listAll(fake, resource, listKey, pageSize, query = {}) {
  const items = [];
  for (let page = 1; page <= 100; page += 1) {
    const res = await get(fake, target(`/v1/${resource}`, { ...query, page: String(page), pageSize: String(pageSize) }));
    assert.equal(res.status, 200, `${resource} page ${page}: ${res.text.slice(0, 200)}`);
    const parsed = parse(res);
    items.push(...parsed[listKey]);
    if (page >= parsed.page_count) return items;
  }
  return assert.fail(`${resource}: more than 100 pages`);
}

const fixedSet = (weight, reps, type = 'normal') => ({
  type, weight_kg: weight, reps, distance_meters: null, duration_seconds: null, custom_metric: null,
});
const rangedSet = (weight, start, end, type = 'normal') => ({ ...fixedSet(weight, null, type), rep_range: { start, end } });
const durationSet = (seconds) => ({
  type: 'normal', weight_kg: null, reps: null, distance_meters: null, duration_seconds: seconds, custom_metric: null,
});
const routineSet = (index, type, weight, reps) => ({ index, ...fixedSet(weight, reps, type) });
const storedSet = (type, weight, reps, extra = {}) => ({ index: 0, ...fixedSet(weight, reps, type), ...extra });
const asStoredSet = (logged, type = logged.type) => ({
  index: 0, type, weight_kg: logged.weight_kg, reps: logged.reps, distance_meters: logged.distance_meters,
  duration_seconds: logged.duration_seconds, custom_metric: logged.custom_metric,
});
const appEditExercise = (templateId, sets, { notes = null, rest = null, superset = null } = {}) => ({
  index: 0, title: KG.titles.get(templateId), notes, exercise_template_id: templateId, superset_id: superset, sets, rest_seconds: rest,
});

function renumbered(routine) {
  routine.exercises.forEach((exercise, i) => {
    exercise.index = i;
    exercise.sets.forEach((set, k) => {
      set.index = k;
    });
  });
  return routine;
}

function moveItem(list, from, to) {
  const [item] = list.splice(from, 1);
  list.splice(to, 0, item);
}

function setRequest(set) {
  const out = {
    type: set.type,
    weight_kg: set.weight_kg,
    reps: set.reps,
    distance_meters: set.distance_meters,
    duration_seconds: set.duration_seconds,
    custom_metric: set.custom_metric,
  };
  if (set.rep_range) out.rep_range = { start: set.rep_range.start, end: set.rep_range.end };
  return out;
}

function routineRequest(routine, { notes, folderId = routine.folder_id, title = routine.title } = {}) {
  const out = { title, folder_id: folderId };
  if (notes !== undefined) out.notes = notes;
  out.exercises = routine.exercises.map((exercise) => ({
    exercise_template_id: exercise.exercise_template_id,
    superset_id: exercise.superset_id,
    rest_seconds: exercise.rest_seconds,
    notes: exercise.notes,
    sets: exercise.sets.map(setRequest),
  }));
  return { routine: out };
}

function expectedRoutine(request, { id, createdAt, updatedAt }) {
  return {
    id,
    title: request.title,
    folder_id: request.folder_id,
    updated_at: updatedAt,
    created_at: createdAt,
    exercises: request.exercises.map((exercise, index) => ({
      index,
      title: KG.titles.get(exercise.exercise_template_id),
      notes: exercise.notes,
      exercise_template_id: exercise.exercise_template_id,
      superset_id: exercise.superset_id,
      sets: exercise.sets.map((set, setIndex) => ({ index: setIndex, ...setRequest(set) })),
      rest_seconds: exercise.rest_seconds,
    })),
  };
}

function smallRoutine(title, folderId = null) {
  return {
    routine: {
      title,
      folder_id: folderId,
      notes: 'Small routine note',
      exercises: [{
        exercise_template_id: 'D04AC939',
        superset_id: null,
        rest_seconds: 120,
        notes: null,
        sets: [fixedSet(60, 5), fixedSet(60, 5)],
      }],
    },
  };
}

const customExercise = (title) => ({
  exercise: { title, exercise_type: 'weight_reps', equipment_category: 'machine', muscle_group: 'shoulders', other_muscles: [] },
});

function workoutExercise(index, templateId, supersetId, sets) {
  return {
    index,
    title: KG.titles.get(templateId),
    notes: null,
    exercise_template_id: templateId,
    superset_id: supersetId,
    sets: sets.map(([type, weight, reps], setIndex) => ({
      index: setIndex, type, weight_kg: weight, reps, distance_meters: null, duration_seconds: null, rpe: null, custom_metric: null,
    })),
  };
}

function durationExercise(index, templateId, durations) {
  return {
    index,
    title: KG.titles.get(templateId),
    notes: null,
    exercise_template_id: templateId,
    superset_id: null,
    sets: durations.map((seconds, setIndex) => ({
      index: setIndex, type: 'normal', weight_kg: null, reps: null, distance_meters: null, duration_seconds: seconds, rpe: null, custom_metric: null,
    })),
  };
}

const UPPER_LOG = [
  workoutExercise(0, '79D0BB3A', null, [['warmup', 32.5, 10], ['normal', 65, 8], ['normal', 65, 7], ['normal', 65, 6]]),
  workoutExercise(1, '55E6546F', null, [['normal', 57.5, 8], ['normal', 57.5, 8], ['normal', 57.5, 7]]),
  workoutExercise(2, '7B8D84E8', null, [['normal', 40, 6], ['normal', 40, 6], ['normal', 40, 5]]),
  workoutExercise(3, '6A6C31A5', null, [['normal', 52.5, 12], ['normal', 52.5, 11], ['normal', 52.5, 10]]),
  workoutExercise(4, '422B08F1', 0, [['normal', 9, 15], ['normal', 9, 14], ['normal', 9, 13]]),
  workoutExercise(5, '94B7239B', 0, [['normal', 25, 12], ['normal', 25, 12], ['dropset', 17.5, 12]]),
  workoutExercise(6, '37FCC2BB', null, [['normal', 12, 10], ['normal', 12, 10], ['failure', 12, 9]]),
];

const LOWER_RESTRUCTURED = [
  workoutExercise(0, '2B4B7310', null, [['normal', 70, 8], ['normal', 70, 8], ['normal', 70, 7]]),
  workoutExercise(1, 'D04AC939', null, [['warmup', 40, 8], ['normal', 77.5, 5], ['normal', 77.5, 5]]),
  workoutExercise(2, 'C7973E0E', null, [['normal', 130, 12], ['normal', 130, 12], ['normal', 130, 11]]),
  workoutExercise(3, 'E05C2C38', null, [['normal', 60, 15], ['normal', 60, 15], ['normal', 60, 15]]),
  durationExercise(4, 'C6C9B8A0', [60, 60]),
  workoutExercise(5, 'F8356514', null, [['normal', null, 12], ['normal', null, 12], ['normal', null, 11]]),
];

const LOWER_UPDATE = [
  workoutExercise(0, '2B4B7310', null, [['normal', 70, 8], ['normal', 70, 8], ['failure', 70, 7]]),
  workoutExercise(1, 'D04AC939', null, [['warmup', 40, 8], ['normal', 77.5, 5], ['normal', 77.5, 5]]),
  workoutExercise(2, 'C7973E0E', null, [['normal', 130, 12], ['normal', 130, 12], ['dropset', 100, 15]]),
  workoutExercise(3, '75A4F6C4', 0, [['normal', 40, 12], ['normal', 40, 12]]),
  workoutExercise(4, 'E05C2C38', 0, [['normal', 60, 15], ['normal', 60, 15], ['normal', 60, 14]]),
  durationExercise(5, 'C6C9B8A0', [60, 45]),
];

function upperAfterLog({ rangedExempt }) {
  const routine = kgRoutine(UPPER);
  routine.updated_at = '2026-11-20T12:00:00.300Z';
  routine.exercises[0].sets = [routineSet(0, 'warmup', 32.5, 10), routineSet(1, 'normal', 65, 8), routineSet(2, 'normal', 65, 7), routineSet(3, 'normal', 65, 6)];
  routine.exercises[1].sets = [routineSet(0, 'normal', 57.5, 8), routineSet(1, 'normal', 57.5, 8), routineSet(2, 'normal', 57.5, 7)];
  routine.exercises[2].sets = [routineSet(0, 'normal', 40, 6), routineSet(1, 'normal', 40, 6), routineSet(2, 'normal', 40, 5)];
  routine.exercises[6].sets = [routineSet(0, 'normal', 12, 10), routineSet(1, 'normal', 12, 10), routineSet(2, 'failure', 12, 9)];
  if (!rangedExempt) {
    routine.exercises[3].sets = [routineSet(0, 'normal', 52.5, 12), routineSet(1, 'normal', 52.5, 11), routineSet(2, 'normal', 52.5, 10)];
    routine.exercises[4].sets = [routineSet(0, 'normal', 9, 15), routineSet(1, 'normal', 9, 14), routineSet(2, 'normal', 9, 13)];
    routine.exercises[5].sets = [routineSet(0, 'normal', 25, 12), routineSet(1, 'normal', 25, 12), routineSet(2, 'dropset', 17.5, 12)];
  }
  return routine;
}

const structureOf = (routine) => routine.exercises.map((exercise) => [exercise.exercise_template_id, exercise.sets.map((set) => set.type)]);

function walk(value, visit, seen = new Set()) {
  if (value === null || typeof value !== 'object') {
    visit(value);
    return;
  }
  if (seen.has(value)) return;
  seen.add(value);
  if (value instanceof Map) {
    for (const [key, item] of value) {
      walk(key, visit, seen);
      walk(item, visit, seen);
    }
    return;
  }
  if (value instanceof Set || Array.isArray(value)) {
    for (const item of value) walk(item, visit, seen);
    return;
  }
  for (const key of Object.keys(value)) walk(value[key], visit, seen);
}

function stringLeaves(value) {
  const out = [];
  walk(value, (leaf) => {
    if (typeof leaf === 'string') out.push(leaf);
  });
  return out;
}

const containsString = (value, needle) => stringLeaves(value).some((leaf) => leaf.includes(needle));

function vandalize(value, seen = new Set()) {
  if (value === null || typeof value !== 'object' || seen.has(value)) return;
  seen.add(value);
  try {
    if (value instanceof Map || value instanceof Set) {
      for (const item of value.values()) vandalize(item, seen);
      value.clear();
    } else if (Array.isArray(value)) {
      for (const item of value) vandalize(item, seen);
      value.length = 0;
    } else {
      for (const key of Object.keys(value)) {
        vandalize(value[key], seen);
        delete value[key];
      }
    }
  } catch {
    // A frozen snapshot cannot be vandalised, which proves the same thing.
  }
}

describe('package S4-17 files', () => {
  test('the five files the package owns exist', () => {
    for (const rel of ['fake-hevy/server.mjs', 'fake-hevy/state.mjs', 'fake-hevy/README.md', 'helpers/temp-state.mjs', 'helpers/run-cli.mjs']) {
      assert.ok(fs.existsSync(path.join(TEST_ROOT, ...rel.split('/'))), `test/${rel}`);
    }
  });

  test('the README marks behaviours confirmed, documented or assumed with the PLATFORM-FACTS ids of DESIGN 12.1', () => {
    const text = fs.readFileSync(path.join(TEST_ROOT, 'fake-hevy', 'README.md'), 'utf8');
    for (const word of ['confirmed', 'documented', 'assumed']) assert.match(text, new RegExp(`\\b${word}\\b`, 'i'), word);
    for (const id of ['H-ACC-9', 'H-ACC-2', 'H-RT-3', 'H-RT-7', 'H-RT-9', 'H-EX-6', 'H-LM-4']) assert.ok(text.includes(id), id);
  });
});

describe('self-checks of the expected-value builders (no fake involved)', () => {
  test('expectedRoutine(routineRequest(a)) reproduces routine-states/a-planner-written byte for byte', () => {
    const request = routineRequest(STATE_A, { notes: 'unused' }).routine;
    const rebuilt = expectedRoutine(request, { id: STATE_A.id, createdAt: STATE_A.created_at, updatedAt: STATE_A.updated_at });
    assert.equal(JSON.stringify(rebuilt), JSON.stringify(STATE_A));
  });

  test('html404 reproduces errors/unknown-route.json (expressPage is the same Express template)', () => {
    assert.equal(html404('GET', '/v1/pinned_notes'), fxBody('errors/unknown-route.json'));
    assert.equal(expressPage('Cannot GET /v1/pinned_notes'), fxBody('errors/unknown-route.json'));
  });

  test('the derived user-kg state reproduces the events, exercise-history and workout-by-id fixtures', () => {
    assert.equal(KG.workouts.length, 28);
    assert.equal(KG.feed.length, 29);
    const since = feedSince(KG.feed, '2026-11-01T00:00:00Z');
    assert.equal(JSON.stringify(pageOf(since, 1, 10, 'events')), JSON.stringify(fxBody('user-kg/workout-events-page-1.json')));
    assert.equal(JSON.stringify(pageOf(since, 2, 10, 'events')), JSON.stringify(fxBody('user-kg/workout-events-page-2.json')));
    assert.equal(JSON.stringify(historyOf(KG.workouts, 'D04AC939')), JSON.stringify(fxBody('user-kg/exercise-history-D04AC939.json')));
    assert.equal(
      JSON.stringify(historyOf(KG.workouts, 'D04AC939', { start: '2026-10-01T00:00:00Z' })),
      JSON.stringify(fxBody('user-kg/exercise-history-D04AC939-since-2026-10-01.json')),
    );
    const byId = fxBody('user-kg/workout-by-id.json');
    assert.equal(JSON.stringify(kgWorkout(byId.id)), JSON.stringify(byId));
  });
});

describe('startFakeHevy (DESIGN 12.1)', () => {
  test('listens on 127.0.0.1 on an ephemeral port and returns url, key, control, requests and close', T, async () => {
    await withFake({}, async (fake) => {
      const match = /^http:\/\/127\.0\.0\.1:(\d+)$/.exec(fake.url);
      assert.ok(match, `url ${fake.url}`);
      assert.ok(Number(match[1]) > 0);
      assert.equal(fake.key, TEST_KEY);
      assert.ok(Array.isArray(fake.requests));
      assert.equal(typeof fake.close, 'function');
      for (const name of CONTROL_OPERATIONS) assert.equal(typeof fake.control[name], 'function', `control.${name}`);
      assertJson(await get(fake, '/v1/user/info'), 200, KG.userInfo);
    });
  });

  test('two fakes run side by side on different ports with separate state', T, async () => {
    await withFake({}, async (first) => {
      await withFake({}, async (second) => {
        assert.notEqual(first.url, second.url);
        const res = await send(first, 'POST', '/v1/routine_folders', { body: { routine_folder: { title: 'Only in the first fake' } } });
        assert.equal(res.status, 201, res.text);
        assert.equal(parse(await get(first, '/v1/routine_folders')).routine_folders.length, 4);
        assertJson(await get(second, '/v1/routine_folders'), 200, fxBody('user-kg/routine-folders-page-1.json'));
      });
    });
  });

  test('without a key option the returned key authenticates and others do not', T, async () => {
    const fake = await startFakeHevy({ seed: 'user-kg', clock: fakeClock(NOW) });
    try {
      assert.equal(typeof fake.key, 'string');
      assert.ok(fake.key.length > 0);
      assertJson(await get(fake, '/v1/user/info'), 200, KG.userInfo);
      assertInvalidKey(await get(fake, '/v1/user/info', { key: WRONG_KEY }));
    } finally {
      await closeFake(fake);
    }
  });

  test('after close() the address no longer answers', T, async () => {
    const fake = await startShared('user-kg', NOW);
    const { url } = fake;
    await closeFake(fake);
    await assert.rejects(fetch(`${url}/v1/user/info`, { headers: { 'api-key': TEST_KEY }, signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) }), TypeError);
  });

  test('"node test/fake-hevy/server.mjs --seed user-kg --port <port>" serves the fake by hand', T, async () => {
    const port = await freePort();
    const script = path.join(TEST_ROOT, 'fake-hevy', 'server.mjs');
    const child = spawn(process.execPath, [script, '--seed', 'user-kg', '--port', String(port)], { stdio: 'ignore' });
    try {
      let res = null;
      for (let attempt = 0; attempt < 50 && res === null; attempt += 1) {
        res = await fetch(`http://127.0.0.1:${port}/v1/user/info`, { signal: AbortSignal.timeout(2000) }).catch(() => null);
        if (res === null) await delay(100);
      }
      assert.ok(res, `nothing answered on port ${port} within about 5 seconds`);
      assert.equal(res.status, 401);
      assert.equal(res.headers.get('content-type'), HTML_TYPE);
      assert.equal(await res.text(), INVALID_KEY_BODY);
    } finally {
      await stopChild(child);
    }
  });
});

const FULL_PULL_FILES = new Set([
  'user-kg/workouts-page-1.json',
  'user-kg/workouts-page-2.json',
  'user-kg/workouts-page-3.json',
  'user-kg/workouts-count.json',
]);
const EXCHANGE_DIRS = ['user-kg', 'user-lbs', 'user-not-pro', 'errors'];

describe('every fixture exchange of the seeds and errors/, byte for byte (DESIGN 14.2)', () => {
  const fakes = new Map();
  before(async () => {
    fakes.set('user-kg', await startShared('user-kg', NOW));
    fakes.set('user-kg@full-pull', await startShared('user-kg', FULL_PULL_AT));
    fakes.set('user-lbs', await startShared('user-lbs', NOW));
    fakes.set('user-not-pro', await startShared('user-not-pro', NOW));
  }, T);
  after(async () => {
    for (const fake of fakes.values()) await closeFake(fake);
  }, T);

  function fakeFor(rel) {
    if (FULL_PULL_FILES.has(rel)) return fakes.get('user-kg@full-pull');
    const dir = rel.split('/')[0];
    return fakes.get(dir === 'errors' ? 'user-kg' : dir);
  }

  test('35 exchanges: 17 user-kg, 8 user-lbs, 1 user-not-pro and 9 errors', () => {
    assert.deepStrictEqual(EXCHANGE_DIRS.map((dir) => fixtureFiles(dir).length), [17, 8, 1, 9]);
  });

  for (const rel of EXCHANGE_DIRS.flatMap(fixtureFiles)) {
    const name = FULL_PULL_FILES.has(rel) ? `${rel} (clock at the full pull, ${FULL_PULL_AT})` : rel;
    test(name, T, async () => {
      const fixture = readFixture(rel);
      const fake = fakeFor(rel);
      if (rel === 'errors/rate-limited.json') {
        await fake.control.inject({ method: fixture.request.method, path: fixture.request.path, times: 1, outcome: { status: 429 } });
      }
      const key = fixture.request.headers?.['api-key'] ?? fake.key;
      const res = await send(fake, fixture.request.method, target(fixture.request.path, fixture.request.query), { key });
      assertExchange(res, fixture.response, rel);
    });
  }
});

describe('auth before anything else (H-ACC-9, confirmed live)', () => {
  let fake;
  before(async () => {
    fake = await startShared('user-kg', NOW);
  }, T);
  after(() => closeFake(fake), T);

  test('a missing, empty or wrong api-key gets 401 text/html InvalidApiKey', T, async () => {
    for (const key of [null, '', WRONG_KEY, ZERO_ID]) {
      assertInvalidKey(await get(fake, '/v1/user/info', { key }), `api-key ${JSON.stringify(key)}`);
    }
  });

  test('auth runs before page-size validation and before resource lookup', T, async () => {
    assertInvalidKey(await get(fake, target('/v1/workouts', { page: '1', pageSize: '11' }), { key: WRONG_KEY }), 'pageSize 11');
    assertInvalidKey(await get(fake, `/v1/routines/${ZERO_ID}`, { key: null }), 'unknown routine');
    assertInvalidKey(await get(fake, `/v1/workouts/${UNKNOWN_UUID}`, { key: null }), 'unknown workout');
  });

  test('every read endpoint of DESIGN 7.1 refuses a request without a key', T, async () => {
    const reads = [
      '/v1/user/info', '/v1/workouts', '/v1/workouts/count', '/v1/workouts/events', `/v1/workouts/${UPPER_1111}`,
      '/v1/exercise_templates', '/v1/exercise_templates/D04AC939', '/v1/exercise_history/D04AC939',
      '/v1/body_measurements', '/v1/routines', `/v1/routines/${UPPER}`, '/v1/routine_folders', `/v1/routine_folders/${PLANNER_FOLDER}`,
    ];
    for (const url of reads) assertInvalidKey(await get(fake, url, { key: null }), url);
  });

  test('writes without a valid key are refused and change nothing', T, async () => {
    assertInvalidKey(await send(fake, 'POST', '/v1/routine_folders', { key: null, body: { routine_folder: { title: 'No key folder' } } }), 'POST folder');
    assertInvalidKey(await send(fake, 'POST', '/v1/routines', { key: WRONG_KEY, body: smallRoutine('Wrong key routine') }), 'POST routine');
    const put = routineRequest(kgRoutine(UPPER), { notes: 'Routine note', title: 'Wrong key PUT' });
    assertInvalidKey(await send(fake, 'PUT', `/v1/routines/${UPPER}`, { key: null, body: put }), 'PUT routine');
    assertInvalidKey(await send(fake, 'POST', '/v1/exercise_templates', { key: WRONG_KEY, body: customExercise('Wrong key exercise') }), 'POST template');
    assertJson(await get(fake, '/v1/routine_folders'), 200, fxBody('user-kg/routine-folders-page-1.json'));
    assertJson(await get(fake, '/v1/routines'), 200, fxBody('user-kg/routines-page-1.json'));
    assertJson(await get(fake, '/v1/exercise_templates'), 200, pageOf(KG.templates, 1, 100, 'exercise_templates'));
  });
});

describe('reads: defaults, page sizes and slicing (H-RD-2 to H-RD-8)', () => {
  let kg;
  let lbs;
  before(async () => {
    kg = await startShared('user-kg', NOW);
    lbs = await startShared('user-lbs', NOW);
  }, T);
  after(async () => {
    await closeFake(kg);
    await closeFake(lbs);
  }, T);

  test('without a query each list is page 1 at its default size: 10, and 100 for templates', T, async () => {
    assertJson(await get(kg, '/v1/workouts'), 200, pageOf(KG.workouts, 1, 10, 'workouts'), 'workouts');
    assertJson(await get(kg, '/v1/workouts/events'), 200, pageOf(KG.feed, 1, 10, 'events'), 'events');
    assertJson(await get(kg, '/v1/routines'), 200, fxBody('user-kg/routines-page-1.json'), 'routines');
    assertJson(await get(kg, '/v1/routine_folders'), 200, fxBody('user-kg/routine-folders-page-1.json'), 'folders');
    assertJson(await get(kg, '/v1/body_measurements'), 200, fxBody('user-kg/body-measurements-page-1.json'), 'measurements');
    assertJson(await get(kg, '/v1/exercise_templates'), 200, pageOf(KG.templates, 1, 100, 'exercise_templates'), 'user-kg templates');
    assertJson(await get(lbs, '/v1/exercise_templates'), 200, pageOf(LBS.templates, 1, 100, 'exercise_templates'), 'user-lbs templates');
    assertJson(await get(kg, target('/v1/workouts', { page: '2' })), 200, pageOf(KG.workouts, 2, 10, 'workouts'), 'page 2 at the default size');
  });

  test('the maximum page size is accepted; one more is refused, on the events feed too', T, async () => {
    assertJson(await get(kg, target('/v1/workouts/events', { pageSize: '10' })), 200, pageOf(KG.feed, 1, 10, 'events'));
    assertJson(await get(kg, target('/v1/workouts/events', { page: '1', pageSize: '11' })), 400, PAGE_SIZE_10, 'events pageSize 11');
    assertJson(await get(kg, target('/v1/exercise_templates', { page: '1', pageSize: '100' })), 200, pageOf(KG.templates, 1, 100, 'exercise_templates'));
  });

  test('smaller page sizes slice the same order', T, async () => {
    const since = '2026-11-01T00:00:00Z';
    const cases = [
      ['/v1/workouts', 'workouts', KG.workouts, 6, 5, {}],
      ['/v1/exercise_templates', 'exercise_templates', KG.templates, 3, 20, {}],
      ['/v1/routines', 'routines', KG.routines, 3, 2, {}],
      ['/v1/routine_folders', 'routine_folders', KG.folders, 2, 1, {}],
      ['/v1/body_measurements', 'body_measurements', KG.measurements, 2, 4, {}],
      ['/v1/workouts/events', 'events', feedSince(KG.feed, since), 2, 4, { since }],
    ];
    for (const [pathname, key, items, page, size, extra] of cases) {
      const res = await get(kg, target(pathname, { ...extra, page: String(page), pageSize: String(size) }));
      assertJson(res, 200, pageOf(items, page, size, key), `${pathname} page ${page} of size ${size}`);
    }
  });

  test('a page past page_count is an empty list carrying the requested page (assumed, fixture README)', T, async () => {
    assertJson(await get(kg, target('/v1/workouts', { page: '4', pageSize: '10' })), 200, { page: 4, page_count: 3, workouts: [] });
    assertJson(await get(kg, target('/v1/routines', { page: '2', pageSize: '10' })), 200, { page: 2, page_count: 1, routines: [] });
    assertJson(await get(kg, target('/v1/exercise_templates', { page: '2' })), 200, { page: 2, page_count: 1, exercise_templates: [] });
    assertJson(await get(lbs, target('/v1/routines', { page: '2', pageSize: '10' })), 200, { page: 2, page_count: 0, routines: [] });
  });
});

describe('user-kg on 2026-11-20: the full pull with the events applied (fixture README)', () => {
  let fake;
  before(async () => {
    fake = await startShared('user-kg', NOW);
  }, T);
  after(() => closeFake(fake), T);

  test('GET /v1/workouts lists the 28 current workouts newest first by start_time', T, async () => {
    for (const page of [1, 2, 3]) {
      assertJson(await get(fake, target('/v1/workouts', { page: String(page), pageSize: '10' })), 200, pageOf(KG.workouts, page, 10, 'workouts'), `page ${page}`);
    }
  });

  test('GET /v1/workouts/count is 28', T, async () => {
    assertJson(await get(fake, '/v1/workouts/count'), 200, { workout_count: 28 });
  });

  test('each current workout by id is the bare workout', T, async () => {
    for (const workout of KG.workouts) assertJson(await get(fake, `/v1/workouts/${workout.id}`), 200, workout, workout.id);
  });

  test('the deleted workout answers 404 without a body and is in no list', T, async () => {
    assertEmpty(await get(fake, `/v1/workouts/${DELETED_WORKOUT}`), 404);
    const listed = await listAll(fake, 'workouts', 'workouts', 10);
    assert.equal(listed.some((workout) => workout.id === DELETED_WORKOUT), false);
  });

  test('a routine by id is wrapped as {routine}; a folder and a template by id are bare', T, async () => {
    for (const routine of KG.routines) assertJson(await get(fake, `/v1/routines/${routine.id}`), 200, { routine }, routine.id);
    for (const folder of KG.folders) assertJson(await get(fake, `/v1/routine_folders/${folder.id}`), 200, folder, String(folder.id));
    for (const template of KG.templates) assertJson(await get(fake, `/v1/exercise_templates/${template.id}`), 200, template, template.id);
  });

  test('by-id misses: a routine gets the live 404 JSON, the others a 404 without a body', T, async () => {
    assertJson(await get(fake, `/v1/routines/${UNKNOWN_UUID}`), 404, ROUTINE_NOT_FOUND, 'routine');
    assertEmpty(await get(fake, `/v1/workouts/${UNKNOWN_UUID}`), 404, 'workout');
    assertEmpty(await get(fake, '/v1/exercise_templates/ZZZZZZZZ'), 404, 'template');
    assertEmpty(await get(fake, `/v1/exercise_templates/${UNKNOWN_UUID}`), 404, 'custom template');
    assertEmpty(await get(fake, '/v1/routine_folders/999'), 404, 'folder');
  });
});

describe('the events feed (fixture README assumed semantics 3)', () => {
  let kg;
  let lbs;
  before(async () => {
    kg = await startShared('user-kg', NOW);
    lbs = await startShared('user-lbs', NOW);
  }, T);
  after(async () => {
    await closeFake(kg);
    await closeFake(lbs);
  }, T);

  test('without since: one event per workout holding its latest state, the deleted workout only as a deleted event, newest first', T, async () => {
    for (const page of [1, 2, 3]) {
      assertJson(await get(kg, target('/v1/workouts/events', { page: String(page), pageSize: '10' })), 200, pageOf(KG.feed, page, 10, 'events'), `page ${page}`);
    }
  });

  test('since is compared with the event time as an instant, with offsets and milliseconds, and is inclusive (README)', T, async () => {
    const cases = [
      ['2026-11-01T01:00:00+01:00', 11, 'the instant of the fixture since, written with an offset'],
      ['2026-11-15T21:03:27+01:00', 3, '20:03:27Z, 118 ms before the edit of 4a668d20'],
      ['2026-11-15T20:03:27.118Z', 3, 'exactly the edit of 4a668d20: inclusive'],
      ['2026-11-15T20:03:28.000Z', 2, 'just after that edit'],
      ['2026-11-14T07:41:09.000Z', 4, '512 ms before the deletion of 663e0a20'],
      ['2026-11-14T07:41:09.512Z', 4, 'exactly the deletion of 663e0a20: inclusive'],
      ['2026-11-14T07:41:09.513Z', 3, '1 ms after that deletion'],
      ['2026-11-18T18:27:01.509Z', 1, 'exactly the newest event: inclusive'],
      ['2026-11-18T19:27:01.509+01:00', 1, 'the newest event\'s instant written with an offset'],
      ['2026-11-18T18:27:01.510Z', 0, '1 ms after the newest event'],
    ];
    for (const [since, count, why] of cases) {
      const events = feedSince(KG.feed, since);
      assert.equal(events.length, count, `derived count for ${since} (${why})`);
      const res = await get(kg, target('/v1/workouts/events', { page: '1', pageSize: '10', since }));
      assertJson(res, 200, pageOf(events, 1, 10, 'events'), `since ${since} (${why})`);
    }
  });

  test('user-lbs: ten updated events, newest first', T, async () => {
    assertJson(await get(lbs, '/v1/workouts/events'), 200, pageOf(LBS.feed, 1, 10, 'events'));
    for (const workout of LBS.workouts) assertJson(await get(lbs, `/v1/workouts/${workout.id}`), 200, workout, workout.id);
  });
});

describe('exercise history (fixture README assumed shape 5)', () => {
  let kg;
  let lbs;
  before(async () => {
    kg = await startShared('user-kg', NOW);
    lbs = await startShared('user-lbs', NOW);
  }, T);
  after(async () => {
    await closeFake(kg);
    await closeFake(lbs);
  }, T);

  test('start_date is compared with workout_start_time as an instant', T, async () => {
    const since = fxBody('user-kg/exercise-history-D04AC939-since-2026-10-01.json');
    assertJson(await get(kg, target('/v1/exercise_history/D04AC939', { start_date: '2026-10-01T02:00:00+02:00' })), 200, since, 'offset form');
    const start = '2026-10-14T19:00:00+02:00';
    const expected = historyOf(KG.workouts, 'D04AC939', { start });
    assert.ok(expected.exercise_history.some((entry) => entry.workout_start_time === '2026-10-14T17:25:13+00:00'));
    assertJson(await get(kg, target('/v1/exercise_history/D04AC939', { start_date: start })), 200, expected, '25 minutes before the 10-14 workout');
  });

  test('end_date alone and together with start_date', T, async () => {
    const end = '2026-10-01T00:00:00Z';
    const before = historyOf(KG.workouts, 'D04AC939', { end });
    assert.equal(before.exercise_history.length, 20);
    assertJson(await get(kg, target('/v1/exercise_history/D04AC939', { end_date: end })), 200, before, 'end_date');
    const window = { start: '2026-07-15T00:00:00Z', end: '2026-10-15T00:00:00Z' };
    const inWindow = historyOf(KG.workouts, 'D04AC939', window);
    assert.ok(inWindow.exercise_history.length > 0);
    assertJson(await get(kg, target('/v1/exercise_history/D04AC939', { start_date: window.start, end_date: window.end })), 200, inWindow, 'both');
  });

  test('other templates are read from the same current workouts, the edited one included', T, async () => {
    for (const templateId of ['6A6C31A5', CUSTOM_USED]) {
      assertJson(await get(kg, `/v1/exercise_history/${templateId}`), 200, historyOf(KG.workouts, templateId), templateId);
    }
    assert.ok(historyOf(KG.workouts, CUSTOM_USED).exercise_history.some((entry) => entry.workout_title === 'Back and shoulders'));
    assertJson(await get(lbs, '/v1/exercise_history/D04AC939'), 200, historyOf(LBS.workouts, 'D04AC939'), 'user-lbs squat');
  });

  test('a template with no logged sets has an empty history', T, async () => {
    for (const templateId of [CUSTOM_UNUSED, 'E23F1F2B']) {
      assertJson(await get(kg, `/v1/exercise_history/${templateId}`), 200, { exercise_history: [] }, templateId);
    }
  });
});

describe('unknown routes and no deletes (H-LM-1, H-ACC-9)', () => {
  test('unknown paths get the Express HTML 404 "Cannot GET ..."', T, async () => {
    await withFake({}, async (fake) => {
      for (const pathname of ['/v1/programs', '/v1/does_not_exist', '/v1/pinned_notes/1', '/v1/exercise_templates/D04AC939/extra']) {
        assertText(await get(fake, pathname), 404, HTML_TYPE, html404('GET', pathname), pathname);
      }
    });
  });

  test('route matching comes before the key: unknown routes and methods get the HTML 404 with no key, a wrong key or a revoked key (H-ACC-9, H-EX-7)', T, async () => {
    await withFake({}, async (fake) => {
      const unknown = [
        ['GET', '/v1/pinned_notes'],
        ['GET', '/v1/exercise_templates/D04AC939/extra'],
        ['DELETE', `/v1/routines/${UPPER}`],
        ['DELETE', '/v1/pinned_notes/1'],
        ['PATCH', `/v1/routines/${UPPER}`],
      ];
      for (const key of [null, WRONG_KEY]) {
        const label = `api-key ${JSON.stringify(key)}`;
        for (const [method, pathname] of unknown) {
          assertText(await send(fake, method, pathname, { key }), 404, HTML_TYPE, html404(method, pathname), `${method} ${pathname}, ${label}`);
        }
        assertInvalidKey(await get(fake, '/v1/exercise_templates/D04AC939', { key }), `the known route next to it, ${label}`);
      }
      await fake.control.revokeKey();
      for (const [method, pathname] of unknown) {
        assertText(await send(fake, method, pathname), 404, HTML_TYPE, html404(method, pathname), `${method} ${pathname}, revoked key`);
      }
      assertInvalidKey(await get(fake, '/v1/user/info'), 'a known route with the revoked key');
      await fake.control.setKey(TEST_KEY);
      assertJson(await get(fake, `/v1/routines/${UPPER}`), 200, { routine: kgRoutine(UPPER) }, 'nothing was deleted');
    });
  });

  test('DELETE on every resource gets "Cannot DELETE ..." and deletes nothing', T, async () => {
    await withFake({}, async (fake) => {
      const targets = [
        `/v1/routines/${UPPER}`, `/v1/routine_folders/${PLANNER_FOLDER}`, `/v1/exercise_templates/${CUSTOM_USED}`,
        `/v1/workouts/${UPPER_1111}`, '/v1/body_measurements/2026-11-15', '/v1/pinned_notes/1',
      ];
      for (const pathname of targets) assertText(await send(fake, 'DELETE', pathname), 404, HTML_TYPE, html404('DELETE', pathname), pathname);
      assertJson(await get(fake, '/v1/routines'), 200, fxBody('user-kg/routines-page-1.json'));
      assertJson(await get(fake, '/v1/routine_folders'), 200, fxBody('user-kg/routine-folders-page-1.json'));
      assertJson(await get(fake, `/v1/exercise_templates/${CUSTOM_USED}`), 200, fxBody('user-kg/exercise-template-by-id.json'));
      assertJson(await get(fake, `/v1/workouts/${UPPER_1111}`), 200, kgWorkout(UPPER_1111));
      assertJson(await get(fake, '/v1/body_measurements'), 200, fxBody('user-kg/body-measurements-page-1.json'));
    });
  });

  test('methods and writes the fake does not serve get the Express 404 and change nothing', T, async () => {
    await withFake({}, async (fake) => {
      const attempts = [
        ['PATCH', `/v1/routines/${UPPER}`, routineRequest(kgRoutine(UPPER), { notes: 'n', title: 'Patched' })],
        ['PUT', `/v1/routine_folders/${PLANNER_FOLDER}`, { routine_folder: { title: 'Renamed' } }],
        ['PUT', `/v1/workouts/${UPPER_1111}`, { workout: { title: 'Renamed workout' } }],
        ['POST', '/v1/workouts', { workout: { title: 'New workout' } }],
        ['POST', '/v1/body_measurements', { date: '2026-11-20', weight_kg: 80 }],
      ];
      for (const [method, pathname, body] of attempts) {
        assertText(await send(fake, method, pathname, { body }), 404, HTML_TYPE, html404(method, pathname), `${method} ${pathname}`);
      }
      assertJson(await get(fake, `/v1/routines/${UPPER}`), 200, { routine: kgRoutine(UPPER) });
      assertJson(await get(fake, `/v1/routine_folders/${PLANNER_FOLDER}`), 200, fxBody('user-kg/routine-folder-by-id.json'));
      assertJson(await get(fake, `/v1/workouts/${UPPER_1111}`), 200, kgWorkout(UPPER_1111));
      assertJson(await get(fake, '/v1/workouts/count'), 200, { workout_count: 28 });
      assertJson(await get(fake, '/v1/body_measurements'), 200, fxBody('user-kg/body-measurements-page-1.json'));
    });
  });
});

describe('POST /v1/routine_folders (H-RT-2, live 2026-12-07)', () => {
  test('201 with the folder wrapped as {routine_folder}, at index 0 with timestamps from the clock; the other folders shift by one', T, async () => {
    await withFake({}, async (fake, clock) => {
      const res = await send(fake, 'POST', '/v1/routine_folders', { body: { routine_folder: { title: 'Full Body 3x - v2' } } });
      assert.equal(res.status, 201, res.text);
      const { id } = parse(res).routine_folder ?? {};
      assert.ok(Number.isInteger(id) && id > 0, `folder id ${id}: ${res.text}`);
      assert.equal(KG.folders.some((folder) => folder.id === id), false);
      const folder = { id, index: 0, title: 'Full Body 3x - v2', updated_at: NOW, created_at: NOW };
      assertJson(res, 201, { routine_folder: folder }, 'POST response');
      assertJson(await get(fake, `/v1/routine_folders/${id}`), 200, folder, 'GET by id');
      const listed = parse(await get(fake, '/v1/routine_folders')).routine_folders;
      assert.deepStrictEqual(listed.map((f) => [f.id, f.index, f.title, f.created_at]), [
        [id, 0, 'Full Body 3x - v2', NOW],
        ...KG.folders.map((f) => [f.id, f.index + 1, f.title, f.created_at]),
      ]);

      clock.advance(1000);
      const later = '2026-11-20T12:00:01.000Z';
      const second = await send(fake, 'POST', '/v1/routine_folders', { body: { routine_folder: { title: 'Mobility 2' } } });
      assert.equal(second.status, 201, second.text);
      const secondId = parse(second).routine_folder.id;
      assertJson(second, 201, { routine_folder: { id: secondId, index: 0, title: 'Mobility 2', updated_at: later, created_at: later } }, 'second POST');
      const ids = [secondId, id, PLANNER_FOLDER, MOBILITY_FOLDER, ARCHIVE_FOLDER];
      assert.equal(new Set(ids).size, 5);
      const again = parse(await get(fake, '/v1/routine_folders')).routine_folders;
      assert.deepStrictEqual(again.map((f) => [f.id, f.index]), ids.map((folderId, index) => [folderId, index]));
    });
  });
});

const NEW_ROUTINE = {
  routine: {
    title: 'Day 4 - Pull focus',
    folder_id: PLANNER_FOLDER,
    notes: 'Warm up for 5 minutes first.',
    exercises: [
      {
        exercise_template_id: '6A6C31A5', superset_id: null, rest_seconds: 120, notes: 'DO: 3 x 8-12, stop 1-2 reps before failure.',
        sets: [rangedSet(30, 8, 8, 'warmup'), rangedSet(50, 8, 12), rangedSet(50, 8, 12), rangedSet(50, 8, 12)],
      },
      { exercise_template_id: CUSTOM_USED, superset_id: 0, rest_seconds: 0, notes: null, sets: [rangedSet(null, 12, 15), rangedSet(null, 12, 15)] },
      { exercise_template_id: 'BE640BA0', superset_id: 0, rest_seconds: 90, notes: 'DO: 2 x 12-15 after each Y raise.', sets: [rangedSet(15, 12, 15), rangedSet(15, 12, 15)] },
      {
        exercise_template_id: '50C613D0', superset_id: null, rest_seconds: 90, notes: null,
        sets: [{ type: 'normal', weight_kg: 24, reps: null, distance_meters: 40, duration_seconds: null, custom_metric: null }],
      },
      { exercise_template_id: 'C6C9B8A0', superset_id: null, rest_seconds: null, notes: null, sets: [durationSet(45), durationSet(45)] },
    ],
  },
};

describe('POST /v1/routines (H-RT-3, H-RT-9)', () => {
  test('201 {routine} in the live key order; GET by id and the list return it without a routine-level notes key', T, async () => {
    await withFake({}, async (fake, clock) => {
      const res = await send(fake, 'POST', '/v1/routines', { body: NEW_ROUTINE });
      assert.equal(res.status, 201, res.text);
      const { id } = parse(res).routine;
      assert.match(id, UUID);
      assert.equal(KG.routines.some((routine) => routine.id === id), false);
      const expected = expectedRoutine(NEW_ROUTINE.routine, { id, createdAt: NOW, updatedAt: NOW });
      assertJson(res, 201, { routine: expected }, 'POST response');
      const byId = await get(fake, `/v1/routines/${id}`);
      assertJson(byId, 200, { routine: expected }, 'GET by id');
      assert.equal(Object.hasOwn(parse(byId).routine, 'notes'), false);
      const listed = parse(await get(fake, '/v1/routines')).routines;
      assert.equal(listed.length, 6);
      assert.deepStrictEqual(listed.find((routine) => routine.id === id), expected);
      for (const routine of KG.routines) assert.deepStrictEqual(listed.find((item) => item.id === routine.id), routine);

      clock.advance(1000);
      const later = '2026-11-20T12:00:01.000Z';
      const body = smallRoutine('Day 5 - Arms');
      const second = await send(fake, 'POST', '/v1/routines', { body });
      assert.equal(second.status, 201, second.text);
      const secondId = parse(second).routine.id;
      assert.notEqual(secondId, id);
      assertJson(second, 201, { routine: expectedRoutine(body.routine, { id: secondId, createdAt: later, updatedAt: later }) }, 'folder_id null');
    });
  });
});

describe('routine-states a, b, c and d reproduced through the fake on the empty seed (fixtures routine-states/, [SYN] test 18, DESIGN 12.1)', () => {
  test('POST gives a; logWorkout gives b with its workout and events page; appEdit gives c; deleteRoutine gives d', T, async () => {
    await withFake({ seed: 'empty', at: STATE_A_FOLDER.created_at }, async (fake, clock) => {
      const folderRes = await send(fake, 'POST', '/v1/routine_folders', { body: { routine_folder: { title: STATE_A_FOLDER.title } } });
      assert.equal(folderRes.status, 201, folderRes.text);
      const folderId = parse(folderRes).routine_folder?.id;
      assert.ok(Number.isInteger(folderId), folderRes.text);
      assertJson(folderRes, 201, { routine_folder: { ...STATE_A_FOLDER, id: folderId } }, 'folder as in a-planner-written/routine-folder.json, wrapped (H-RT-2)');
      assertJson(await get(fake, `/v1/routine_folders/${folderId}`), 200, { ...STATE_A_FOLDER, id: folderId }, 'GET folder');

      moveClockTo(clock, STATE_A.created_at);
      const request = routineRequest(STATE_A, { folderId, notes: 'Warm up, then follow the DO line of each exercise.' });
      const postRes = await send(fake, 'POST', '/v1/routines', { body: request });
      assert.equal(postRes.status, 201, postRes.text);
      const { id } = parse(postRes).routine;
      assert.match(id, UUID);
      const stateA = { ...clone(STATE_A), id, folder_id: folderId };
      assertJson(postRes, 201, { routine: stateA }, 'POST routine');
      assertJson(await get(fake, `/v1/routines/${id}`), 200, { routine: stateA }, 'state a');

      moveClockTo(clock, STATE_B_WORKOUT.created_at);
      const returned = await fake.control.logWorkout({
        routineId: id,
        startTime: STATE_B_WORKOUT.start_time,
        endTime: STATE_B_WORKOUT.end_time,
        exercises: clone(STATE_B_WORKOUT.exercises),
      });
      assert.match(returned?.id ?? '', UUID, 'logWorkout returns the stored workout');
      const expectedWorkout = { ...clone(STATE_B_WORKOUT), id: returned.id, routine_id: id };
      assert.deepStrictEqual(returned, expectedWorkout, 'returned workout: the routine\'s title, times as written, created_at from the clock');
      assertJson(await get(fake, `/v1/workouts/${returned.id}`), 200, expectedWorkout, 'b-after-auto-update/workout.json');
      const stateB = { ...clone(STATE_B), id, folder_id: folderId, updated_at: plusMs(STATE_B_WORKOUT.created_at, 300) };
      assertJson(await get(fake, `/v1/routines/${id}`), 200, { routine: stateB }, 'state b, updated_at 300 ms after the save');
      const eventsPage = clone(STATE_B_EVENTS.response.body);
      eventsPage.events[0].workout = expectedWorkout;
      const events = await get(fake, target(STATE_B_EVENTS.request.path, STATE_B_EVENTS.request.query));
      assertJson(events, 200, eventsPage, 'b-after-auto-update/workout-events-page-1.json');

      moveClockTo(clock, STATE_C.updated_at);
      const edited = await fake.control.appEdit(id, [
        { op: 'swap', exercise: 1, templateId: '07B38369', sets: [fixedSet(24, 10), fixedSet(24, 10), fixedSet(24, 10)] },
        { op: 'removeSet', exercise: 0, set: 2 },
        { op: 'appendNote', exercise: 3, text: 'Use the V handle, not the wide bar.' },
      ]);
      const stateC = { ...clone(STATE_C), id, folder_id: folderId };
      assertJson(await get(fake, `/v1/routines/${id}`), 200, { routine: stateC }, 'state c');
      assert.deepStrictEqual(edited, stateC, 'appEdit returns the routine');

      moveClockTo(clock, plusMs(STATE_C.updated_at, 60_000));
      await fake.control.deleteRoutine(id);
      assertJson(await get(fake, `/v1/routines/${id}`), STATE_D.status, STATE_D.body, 'state d');
      assert.equal((await listAll(fake, 'routines', 'routines', 10)).some((routine) => routine.id === id), false);
      assertJson(await send(fake, 'PUT', `/v1/routines/${id}`, { body: request }), 404, PUT_NOT_FOUND, 'PUT after the deletion');
    });
  });
});

describe('control.appEdit: changes made in the app\'s routine editor (DESIGN 12.1, README FakeControl)', () => {
  test('swap: notes null, rest and superset kept, the old set count and types filled from the template\'s last logged sets without ranges; nulls without history', T, async () => {
    await withFake({}, async (fake) => {
      const incline = lastLoggedSets('07B38369');
      const facePull = lastLoggedSets('BE640BA0');
      assert.deepStrictEqual(incline.map((set) => [set.type, set.weight_kg, set.reps]), [['normal', 22, 10], ['normal', 22, 9], ['normal', 22, 8]], 'the 2026-11-13 session');
      assert.deepStrictEqual(facePull.map((set) => [set.type, set.weight_kg, set.reps]), [['normal', 20, 15], ['normal', 20, 15], ['normal', 20, 15]], 'the 2026-10-27 session');
      assert.deepStrictEqual(lastLoggedSets('75A4F6C4'), [], 'Leg Extension (Machine) was never logged');

      const returned = await fake.control.appEdit(UPPER, [
        { op: 'swap', exercise: 6, templateId: '07B38369' },
        { op: 'swap', exercise: 4, templateId: 'BE640BA0' },
        { op: 'swap', exercise: 1, templateId: '75A4F6C4' },
      ]);
      const expected = kgRoutine(UPPER);
      expected.updated_at = NOW;
      const swapped = (old, templateId, logged) => appEditExercise(
        templateId,
        old.sets.map((set, k) => (logged.length > 0 ? asStoredSet(logged[k], set.type) : storedSet(set.type, null, null))),
        { rest: old.rest_seconds, superset: old.superset_id },
      );
      expected.exercises[6] = swapped(expected.exercises[6], '07B38369', incline);
      expected.exercises[4] = swapped(expected.exercises[4], 'BE640BA0', facePull);
      expected.exercises[1] = swapped(expected.exercises[1], '75A4F6C4', []);
      renumbered(expected);
      assert.deepStrictEqual(expected.exercises[6].sets.map((set) => [set.type, set.weight_kg, set.reps]), [['normal', 22, 10], ['normal', 22, 9], ['failure', 22, 8]]);
      assert.deepStrictEqual([expected.exercises[4].superset_id, expected.exercises[4].rest_seconds], [0, 0]);
      assertJson(await get(fake, `/v1/routines/${UPPER}`), 200, { routine: expected }, 'GET after the swaps');
      assert.deepStrictEqual(returned, expected, 'appEdit returns the routine');
    });
  });

  test('addExercise: at a position or at the end; default sets are the template\'s last logged sets as fixed values, or one empty set without history', T, async () => {
    await withFake({}, async (fake) => {
      const squat = lastLoggedSets('D04AC939');
      const stairs = lastLoggedSets('4377A52B');
      assert.deepStrictEqual(squat.map((set) => [set.type, set.weight_kg, set.reps]), [['warmup', 40, 8], ['normal', 75, 5], ['normal', 75, 5], ['normal', 75, 5]]);
      assert.deepStrictEqual(stairs.map((set) => [set.duration_seconds, set.custom_metric]), [[900, 55]]);
      const farmers = { type: 'normal', weight_kg: 32, reps: null, distance_meters: 50, duration_seconds: null, custom_metric: null };
      await fake.control.appEdit(UPPER, [
        { op: 'addExercise', templateId: 'D04AC939', at: 0 },
        { op: 'addExercise', templateId: '4377A52B', at: 2, notes: 'Steady pace.', rest_seconds: 30, superset_id: 1 },
        { op: 'addExercise', templateId: CUSTOM_UNUSED },
        { op: 'addExercise', templateId: '50C613D0', at: 1, sets: [farmers] },
      ]);
      const expected = kgRoutine(UPPER);
      expected.updated_at = NOW;
      expected.exercises.splice(0, 0, appEditExercise('D04AC939', squat.map((set) => asStoredSet(set))));
      expected.exercises.splice(2, 0, appEditExercise('4377A52B', stairs.map((set) => asStoredSet(set)), { notes: 'Steady pace.', rest: 30, superset: 1 }));
      expected.exercises.push(appEditExercise(CUSTOM_UNUSED, [storedSet('normal', null, null)]));
      expected.exercises.splice(1, 0, appEditExercise('50C613D0', [{ index: 0, ...farmers }]));
      renumbered(expected);
      assertJson(await get(fake, `/v1/routines/${UPPER}`), 200, { routine: expected });
    });
  });

  test('removeExercise and moveExercise: `to` is the index the exercise ends at, in both directions', T, async () => {
    await withFake({}, async (fake) => {
      await fake.control.appEdit(UPPER, [
        { op: 'removeExercise', exercise: 2 },
        { op: 'moveExercise', from: 0, to: 3 },
        { op: 'moveExercise', from: 5, to: 1 },
      ]);
      const expected = kgRoutine(UPPER);
      expected.updated_at = NOW;
      expected.exercises.splice(2, 1);
      moveItem(expected.exercises, 0, 3);
      moveItem(expected.exercises, 5, 1);
      renumbered(expected);
      assert.deepStrictEqual(expected.exercises.map((exercise) => exercise.exercise_template_id), ['55E6546F', '37FCC2BB', '6A6C31A5', '422B08F1', '79D0BB3A', '94B7239B']);
      assertJson(await get(fake, `/v1/routines/${UPPER}`), 200, { routine: expected });
    });
  });

  test('set edits: addSet (a copy of the last set by default, or the given set at a position), removeSet, moveSet and editSet', T, async () => {
    await withFake({}, async (fake) => {
      const warmup = fixedSet(45, 5, 'warmup');
      await fake.control.appEdit(UPPER, [
        { op: 'addSet', exercise: 3 },
        { op: 'addSet', exercise: 0, at: 1, set: warmup },
        { op: 'removeSet', exercise: 1, set: 0 },
        { op: 'moveSet', exercise: 6, from: 2, to: 0 },
        { op: 'moveSet', exercise: 0, from: 0, to: 2 },
        { op: 'editSet', exercise: 2, set: 1, weight_kg: 40, reps: 5 },
        { op: 'editSet', exercise: 2, set: 0, reps: null, rep_range: { start: 6, end: 8 } },
        { op: 'editSet', exercise: 5, set: 2, type: 'normal', rep_range: null },
        { op: 'editSet', exercise: 6, set: 0, type: 'normal', distance_meters: 5, duration_seconds: 20, custom_metric: 3 },
      ]);
      const expected = kgRoutine(UPPER);
      expected.updated_at = NOW;
      const e = expected.exercises;
      e[3].sets.push(clone(e[3].sets.at(-1)));
      e[0].sets.splice(1, 0, { index: 0, ...warmup });
      e[1].sets.splice(0, 1);
      moveItem(e[6].sets, 2, 0);
      moveItem(e[0].sets, 0, 2);
      Object.assign(e[2].sets[1], { weight_kg: 40, reps: 5 });
      e[2].sets[0].reps = null;
      e[2].sets[0].rep_range = { start: 6, end: 8 };
      e[5].sets[2].type = 'normal';
      delete e[5].sets[2].rep_range;
      Object.assign(e[6].sets[0], { type: 'normal', distance_meters: 5, duration_seconds: 20, custom_metric: 3 });
      renumbered(expected);
      assert.deepStrictEqual(e[0].sets.map((set) => [set.type, set.weight_kg]), [['warmup', 45], ['normal', 62.5], ['warmup', 30], ['normal', 62.5], ['normal', 62.5]]);
      assert.deepStrictEqual(e[3].sets.map((set) => set.rep_range), [{ start: 8, end: 12 }, { start: 8, end: 12 }, { start: 8, end: 12 }, { start: 8, end: 12 }]);
      assertJson(await get(fake, `/v1/routines/${UPPER}`), 200, { routine: expected });
    });
  });

  test('rest, supersets and notes: setRest, setSuperset (null leaves the superset), editNote, appendNote on a new line, clearNote', T, async () => {
    await withFake({}, async (fake, clock) => {
      await fake.control.appEdit(UPPER, [
        { op: 'setRest', exercise: 1, seconds: 90 },
        { op: 'setRest', exercise: 4, seconds: 30 },
        { op: 'setSuperset', exercise: 1, supersetId: 1 },
        { op: 'setSuperset', exercise: 2, supersetId: 1 },
        { op: 'setSuperset', exercise: 5, supersetId: null },
        { op: 'editNote', exercise: 2, text: 'Brace the core.' },
        { op: 'appendNote', exercise: 2, text: 'Squeeze the glutes.' },
        { op: 'appendNote', exercise: 0, text: 'Elbows at 45 degrees.' },
        { op: 'editNote', exercise: 6, text: 'Full range of motion.' },
      ]);
      const expected = kgRoutine(UPPER);
      expected.updated_at = NOW;
      const e = expected.exercises;
      e[1].rest_seconds = 90;
      e[4].rest_seconds = 30;
      e[1].superset_id = 1;
      e[2].superset_id = 1;
      e[5].superset_id = null;
      e[2].notes = 'Brace the core.\nSqueeze the glutes.';
      e[0].notes = 'Pause on the chest.\nElbows at 45 degrees.';
      e[6].notes = 'Full range of motion.';
      assertJson(await get(fake, `/v1/routines/${UPPER}`), 200, { routine: expected }, 'first save');

      clock.advance(60_000);
      await fake.control.appEdit(UPPER, [{ op: 'clearNote', exercise: 0 }, { op: 'clearNote', exercise: 6 }]);
      e[0].notes = null;
      e[6].notes = null;
      expected.updated_at = '2026-11-20T12:01:00.000Z';
      assertJson(await get(fake, `/v1/routines/${UPPER}`), 200, { routine: expected }, 'second save');
    });
  });

  test('rename and moveToFolder (a folder, then My Routines with null); an unknown folder throws and changes nothing', T, async () => {
    await withFake({}, async (fake, clock) => {
      await fake.control.appEdit(UPPER, [{ op: 'rename', title: 'Upper A' }, { op: 'moveToFolder', folderId: PLANNER_FOLDER }]);
      const expected = { ...kgRoutine(UPPER), title: 'Upper A', folder_id: PLANNER_FOLDER, updated_at: NOW };
      assertJson(await get(fake, `/v1/routines/${UPPER}`), 200, { routine: expected }, 'renamed and in the planner folder');
      const listed = (await listAll(fake, 'routines', 'routines', 10)).filter((routine) => routine.id === UPPER);
      assert.deepStrictEqual(listed, [expected], 'listed once');

      clock.advance(60_000);
      await fake.control.appEdit(UPPER, [{ op: 'moveToFolder', folderId: null }]);
      const back = { ...expected, folder_id: null, updated_at: '2026-11-20T12:01:00.000Z' };
      assertJson(await get(fake, `/v1/routines/${UPPER}`), 200, { routine: back }, 'back in My Routines');

      clock.advance(60_000);
      await assert.rejects(async () => fake.control.appEdit(UPPER, [{ op: 'moveToFolder', folderId: 999 }]));
      assertJson(await get(fake, `/v1/routines/${UPPER}`), 200, { routine: back }, 'unchanged after the refused move');
    });
  });

  test('every save moves updated_at: the clock\'s time, or 1 ms later when the clock has not moved since the last one (README "The fake\'s time")', T, async () => {
    await withFake({}, async (fake, clock) => {
      const first = await fake.control.appEdit(UPPER, [{ op: 'rename', title: 'Upper 1' }]);
      assert.equal(first.updated_at, NOW);
      const second = await fake.control.appEdit(UPPER, [{ op: 'rename', title: 'Upper 2' }]);
      assert.equal(second.updated_at, plusMs(NOW, 1));
      assert.equal(clock.now(), plusMs(NOW, 1), 'the fake advanced the clock by 1 ms');
      clock.advance(5000);
      const third = await fake.control.appEdit(UPPER, [{ op: 'rename', title: 'Upper 3' }]);
      assert.equal(third.updated_at, plusMs(NOW, 5001));
      const expected = { ...kgRoutine(UPPER), title: 'Upper 3', updated_at: plusMs(NOW, 5001) };
      assertJson(await get(fake, `/v1/routines/${UPPER}`), 200, { routine: expected }, 'id, created_at and content otherwise kept');
    });
  });

  test('a call that fails throws and leaves the routine and the clock as they were; a missing or deleted routine throws', T, async () => {
    await withFake({}, async (fake, clock) => {
      const failing = [
        ['an exercise index past the end', [{ op: 'rename', title: 'Must not stick' }, { op: 'removeExercise', exercise: 99 }]],
        ['a set index past the end', [{ op: 'setRest', exercise: 0, seconds: 45 }, { op: 'removeSet', exercise: 0, set: 9 }]],
        ['a template not in the catalog', [{ op: 'appendNote', exercise: 0, text: 'Must not stick' }, { op: 'swap', exercise: 0, templateId: 'ZZZZZZZZ' }]],
        ['an unknown op', [{ op: 'rename', title: 'Must not stick' }, { op: 'explode' }]],
        ['ops that are not an array', { op: 'rename', title: 'Must not stick' }],
      ];
      for (const [label, ops] of failing) {
        await assert.rejects(async () => fake.control.appEdit(UPPER, ops), label);
        assertJson(await get(fake, `/v1/routines/${UPPER}`), 200, { routine: kgRoutine(UPPER) }, `${label}: unchanged`);
        assert.equal(clock.now(), NOW, `${label}: the clock did not move`);
      }
      await assert.rejects(async () => fake.control.appEdit(UNKNOWN_UUID, [{ op: 'rename', title: 'Nobody' }]), 'an unknown routine');
      await fake.control.deleteRoutine(LOWER);
      await assert.rejects(async () => fake.control.appEdit(LOWER, [{ op: 'rename', title: 'Deleted' }]), 'a deleted routine');
      assertJson(await get(fake, `/v1/routines/${LOWER}`), 404, ROUTINE_NOT_FOUND, 'still deleted');
    });
  });
});

const INVALID_PUTS = [
  ['rep_range null on an unranged set', (b) => { b.routine.exercises[1].sets[0].rep_range = null; }, 'Expected object, received null'],
  ['an echoed exercise index', (b) => { b.routine.exercises[0].index = 0; }, "Unrecognized key(s) in object: 'index'"],
  ['an echoed exercise title', (b) => { b.routine.exercises[2].title = 'Overhead Press (Barbell)'; }, "Unrecognized key(s) in object: 'title'"],
  ['an rpe key on a set', (b) => { b.routine.exercises[0].sets[1].rpe = 8; }, "Unrecognized key(s) in object: 'rpe'"],
  ['a routine id', (b) => { b.routine.id = UPPER; }, "Unrecognized key(s) in object: 'id'"],
  ['an unknown key inside rep_range', (b) => { b.routine.exercises[3].sets[0].rep_range.mid = 10; }, "Unrecognized key(s) in object: 'mid'"],
  ['an unknown top-level key', (b) => { b.dry_run = true; }, "Unrecognized key(s) in object: 'dry_run'"],
  ['a weight that is not a number', (b) => { b.routine.exercises[0].sets[1].weight_kg = 'heavy'; }, 'Expected number, received nan'],
  ['reps that are not a number', (b) => { b.routine.exercises[1].sets[0].reps = 'eight'; }, 'Expected number, received nan'],
  ['a rest that is not a number', (b) => { b.routine.exercises[2].rest_seconds = 'long'; }, 'Expected number, received nan'],
];

describe('PUT /v1/routines/{id} (H-RT-7: documented or third-party, assumed until the live check)', () => {
  test('a complete PUT replaces the routine in place: 200 {routine}, updated_at from the clock, id and created_at kept', T, async () => {
    await withFake({}, async (fake, clock) => {
      clock.advance(60_000);
      const request = routineRequest(kgRoutine(UPPER), { notes: 'Upper routine note', title: 'Upper v2' });
      const expected = { ...kgRoutine(UPPER), title: 'Upper v2', updated_at: '2026-11-20T12:01:00.000Z' };
      assertJson(await send(fake, 'PUT', `/v1/routines/${UPPER}`, { body: request }), 200, { routine: expected }, 'PUT response');
      assertJson(await get(fake, `/v1/routines/${UPPER}`), 200, { routine: expected }, 'GET');
      const others = KG.routines.map((routine) => (routine.id === UPPER ? expected : routine));
      assertJson(await get(fake, '/v1/routines'), 200, { page: 1, page_count: 1, routines: others }, 'list');
    });
  });

  test('the exercise list is replaced, not merged, and folder_id moves the routine', T, async () => {
    await withFake({}, async (fake, clock) => {
      const created = kgRoutine(UPPER).created_at;
      clock.advance(120_000);
      const request = {
        routine: {
          title: 'Upper - short',
          folder_id: PLANNER_FOLDER,
          notes: 'Short version',
          exercises: [
            { exercise_template_id: 'D04AC939', superset_id: null, rest_seconds: 120, notes: 'DO: 2 x 8-12.', sets: [rangedSet(60, 8, 12), rangedSet(60, 8, 12)] },
            { exercise_template_id: 'C6C9B8A0', superset_id: null, rest_seconds: 60, notes: null, sets: [durationSet(45)] },
          ],
        },
      };
      const expected = expectedRoutine(request.routine, { id: UPPER, createdAt: created, updatedAt: '2026-11-20T12:02:00.000Z' });
      assertJson(await send(fake, 'PUT', `/v1/routines/${UPPER}`, { body: request }), 200, { routine: expected }, 'PUT');
      assertJson(await get(fake, `/v1/routines/${UPPER}`), 200, { routine: expected }, 'GET');

      clock.advance(60_000);
      const back = clone(request);
      back.routine.folder_id = null;
      const expectedBack = expectedRoutine(back.routine, { id: UPPER, createdAt: created, updatedAt: '2026-11-20T12:03:00.000Z' });
      assertJson(await send(fake, 'PUT', `/v1/routines/${UPPER}`, { body: back }), 200, { routine: expectedBack }, 'PUT to My Routines');
      assertJson(await get(fake, `/v1/routines/${UPPER}`), 200, { routine: expectedBack }, 'GET after the move');
    });
  });

  test('each invalid body gets 400 with the exact error and writes nothing', T, async () => {
    await withFake({}, async (fake, clock) => {
      const valid = routineRequest(kgRoutine(UPPER), { notes: 'Upper routine note' });
      for (const [label, mutate, error] of INVALID_PUTS) {
        clock.advance(1000);
        const body = clone(valid);
        mutate(body);
        assertJson(await send(fake, 'PUT', `/v1/routines/${UPPER}`, { body }), 400, { error }, label);
        assertJson(await get(fake, `/v1/routines/${UPPER}`), 200, { routine: kgRoutine(UPPER) }, `${label}: unchanged`);
      }
    });
  });

  test('an unknown routine gets 404 "Routine doesn\'t exist or doesn\'t belong to the user"', T, async () => {
    await withFake({}, async (fake) => {
      const body = routineRequest(kgRoutine(UPPER), { notes: 'Upper routine note' });
      assertJson(await send(fake, 'PUT', `/v1/routines/${ZERO_ID}`, { body }), 404, PUT_NOT_FOUND);
      assertJson(await get(fake, '/v1/routines'), 200, fxBody('user-kg/routines-page-1.json'));
    });
  });
});

describe('exercise notes are stored trimmed at both ends (H-LM-5, H-APP-5: live 2026-12-07, 5.1 item 7)', () => {
  // The note the live check sent by PUT; Hevy returned it without the two spaces at each end, the rest intact.
  const LIVE_NOTE = '  Привет, テスト, ✅ 💪\nSecond line\n\tTabbed line  ';
  const LIVE_STORED = 'Привет, テスト, ✅ 💪\nSecond line\n\tTabbed line';
  const notesOf = (routine) => routine.exercises.map((exercise) => exercise.notes);
  const storedNotes = async (fake, id) => notesOf((await fake.control.snapshot()).routines.find((routine) => routine.id === id));

  test('POST: leading and trailing whitespace is trimmed in the answer, GET by id, the list and the account; inside it, line breaks, a tab, non-Latin text, emoji and "@" are kept; null stays null', T, async () => {
    await withFake({}, async (fake) => {
      const body = {
        routine: {
          title: 'Trimmed notes',
          folder_id: PLANNER_FOLDER,
          notes: 'Routine note',
          exercises: [
            { exercise_template_id: 'D04AC939', superset_id: null, rest_seconds: 120, notes: LIVE_NOTE, sets: [fixedSet(60, 5)] },
            { exercise_template_id: '79D0BB3A', superset_id: null, rest_seconds: 90, notes: '\r\n\t DO: 3 x 8-12.\n\nSWAP: dumbbells. \n', sets: [rangedSet(50, 8, 12)] },
            { exercise_template_id: 'C6C9B8A0', superset_id: null, rest_seconds: 60, notes: null, sets: [durationSet(45)] },
            { exercise_template_id: 'BE640BA0', superset_id: null, rest_seconds: 60, notes: '3x8 @ RPE 8', sets: [fixedSet(15, 12)] },
          ],
        },
      };
      const res = await send(fake, 'POST', '/v1/routines', { body });
      assert.equal(res.status, 201, res.text);
      const { id } = parse(res).routine;
      const expected = expectedRoutine(body.routine, { id, createdAt: NOW, updatedAt: NOW });
      const trimmed = [LIVE_STORED, 'DO: 3 x 8-12.\n\nSWAP: dumbbells.', null, '3x8 @ RPE 8'];
      trimmed.forEach((notes, i) => { expected.exercises[i].notes = notes; });
      assertJson(res, 201, { routine: expected }, 'POST answer');
      assertJson(await get(fake, `/v1/routines/${id}`), 200, { routine: expected }, 'GET by id');
      const listed = (await listAll(fake, 'routines', 'routines', 10)).find((routine) => routine.id === id);
      assert.deepStrictEqual(notesOf(listed), trimmed, 'list');
      assert.deepStrictEqual(await storedNotes(fake, id), trimmed, 'the account holds the trimmed text');
    });
  });

  test('PUT: the same trimming; a note of only whitespace is stored as an empty string (assumed); an omitted note is still null', T, async () => {
    await withFake({}, async (fake, clock) => {
      clock.advance(60_000);
      const request = routineRequest(kgRoutine(UPPER), { notes: 'Upper routine note' });
      const exercises = request.routine.exercises;
      assert.ok(exercises.length >= 3, 'Upper has three exercises or more');
      exercises[0].notes = LIVE_NOTE;
      exercises[1].notes = ' \n\t ';
      delete exercises[2].notes;
      const expected = { ...kgRoutine(UPPER), updated_at: '2026-11-20T12:01:00.000Z' };
      expected.exercises[0].notes = LIVE_STORED;
      expected.exercises[1].notes = '';
      expected.exercises[2].notes = null;
      assertJson(await send(fake, 'PUT', `/v1/routines/${UPPER}`, { body: request }), 200, { routine: expected }, 'PUT answer');
      assertJson(await get(fake, `/v1/routines/${UPPER}`), 200, { routine: expected }, 'GET after the PUT');
      assert.deepStrictEqual(await storedNotes(fake, UPPER), notesOf(expected), 'the account holds the trimmed text');
    });
  });

  test('a note edited in the app (control.appEdit) is stored as given: only the API path was checked live (5.1 item 8 is the app\'s)', T, async () => {
    await withFake({}, async (fake) => {
      await fake.control.appEdit(UPPER, [{ op: 'editNote', exercise: 0, text: '  App note  ' }]);
      assert.equal(parse(await get(fake, `/v1/routines/${UPPER}`)).routine.exercises[0].notes, '  App note  ');
    });
  });
});

function validationProbe(mutate) {
  const body = smallRoutine('Validation probe', PLANNER_FOLDER);
  mutate(body);
  return body;
}

const INVALID_ROUTINE_POSTS = [
  ['no folder_id (third-party, H-RT-3)', (b) => { delete b.routine.folder_id; }, 'Invalid routine folder id: undefined'],
  ['a folder_id that is no folder', (b) => { b.routine.folder_id = 999; }, 'Invalid routine folder id: 999'],
  ['routine notes null (nullable only on PUT, H-RT-7)', (b) => { b.routine.notes = null; }, 'Expected string, received null'],
  ['a template id that is not in the catalog', (b) => { b.routine.exercises[0].exercise_template_id = 'ZZZZZZZZ'; }, 'Invalid exercise template id: ZZZZZZZZ'],
  ['reps that are not an integer', (b) => { b.routine.exercises[0].sets[0].reps = 8.5; }, 'Expected integer, received float'],
  ['a rest that is not an integer', (b) => { b.routine.exercises[0].rest_seconds = 90.5; }, 'Expected integer, received float'],
  ['a superset id that is not an integer', (b) => { b.routine.exercises[0].superset_id = 0.5; }, 'Expected integer, received float'],
  ['a duration that is not an integer', (b) => { b.routine.exercises[0].sets[0].duration_seconds = 30.5; }, 'Expected integer, received float'],
  ['a distance that is not an integer', (b) => { b.routine.exercises[0].sets[0].distance_meters = 12.5; }, 'Expected integer, received float'],
  ['a null rep_range bound', (b) => { b.routine.exercises[0].sets[0].rep_range = { start: null, end: 12 }; }, 'Expected number, received null'],
  ['rep_range null', (b) => { b.routine.exercises[0].sets[1].rep_range = null; }, 'Expected object, received null'],
  ['a weight that is not a number', (b) => { b.routine.exercises[0].sets[0].weight_kg = 'heavy'; }, 'Expected number, received nan'],
  ['no title', (b) => { delete b.routine.title; }, 'Required'],
  ['a title that is not a string', (b) => { b.routine.title = 42; }, 'Expected string, received number'],
  ['no exercises', (b) => { delete b.routine.exercises; }, 'Required'],
  ['an exercise without a template id', (b) => { delete b.routine.exercises[0].exercise_template_id; }, 'Required'],
  ['no routine object', (b) => { delete b.routine; }, 'Required'],
  ['an echoed routine id', (b) => { b.routine.id = UPPER; }, "Unrecognized key(s) in object: 'id'"],
  ['an rpe key on a set', (b) => { b.routine.exercises[0].sets[0].rpe = 8; }, "Unrecognized key(s) in object: 'rpe'"],
];

const enumError = (received) => new RegExp(`^Invalid enum value\\. Expected '[^']+'( \\| '[^']+')*, received '${received}'$`);

describe('request validation outside the PUT body: exact 400s that write nothing (README "What it reproduces", mostly assumed)', () => {
  test('POST /v1/routines: each invalid body gets 400 with the exact error and the account is unchanged', T, async () => {
    await withFake({}, async (fake) => {
      const before = await accountState(fake);
      for (const [label, mutate, error] of INVALID_ROUTINE_POSTS) {
        assertJson(await send(fake, 'POST', '/v1/routines', { body: validationProbe(mutate) }), 400, { error }, label);
        assert.deepStrictEqual(await accountState(fake), before, `${label}: nothing written`);
      }
      const badType = await send(fake, 'POST', '/v1/routines', { body: validationProbe((b) => { b.routine.exercises[0].sets[0].type = 'heavy'; }) });
      assert.equal(badType.status, 400, badType.text);
      assert.equal(badType.type, JSON_TYPE);
      const { error } = parse(badType);
      assert.match(error, enumError('heavy'));
      for (const type of ['warmup', 'normal', 'failure', 'dropset']) assert.ok(error.includes(`'${type}'`), `${error} lists ${type}`);
      assert.deepStrictEqual(await accountState(fake), before, 'set type: nothing written');
      assertJson(await get(fake, '/v1/routines'), 200, fxBody('user-kg/routines-page-1.json'), 'the list is still the seed\'s');
    });
  });

  test('POST /v1/routines into a folder deleted in the app gets 400 "Invalid routine folder id: <id>" and writes nothing', T, async () => {
    await withFake({}, async (fake) => {
      await fake.control.deleteFolder(MOBILITY_FOLDER);
      const before = await accountState(fake);
      assertJson(await send(fake, 'POST', '/v1/routines', { body: smallRoutine('Into a deleted folder', MOBILITY_FOLDER) }), 400, { error: `Invalid routine folder id: ${MOBILITY_FOLDER}` });
      assert.deepStrictEqual(await accountState(fake), before, 'nothing written');
      assertJson(await get(fake, '/v1/routines'), 200, fxBody('user-kg/routines-page-1.json'));
    });
  });

  test('POST /v1/routine_folders: a string title and strict keys; nothing written, and the next folder takes the next id', T, async () => {
    await withFake({}, async (fake) => {
      const cases = [
        ['no routine_folder object', {}, 'Required'],
        ['no title', { routine_folder: {} }, 'Required'],
        ['a title that is not a string', { routine_folder: { title: 42 } }, 'Expected string, received number'],
        ['a null title', { routine_folder: { title: null } }, 'Expected string, received null'],
        ['an unknown key', { routine_folder: { title: 'Folder with an index', index: 0 } }, "Unrecognized key(s) in object: 'index'"],
      ];
      const before = await accountState(fake);
      for (const [label, body, error] of cases) {
        assertJson(await send(fake, 'POST', '/v1/routine_folders', { body }), 400, { error }, label);
        assert.deepStrictEqual(await accountState(fake), before, `${label}: nothing written`);
      }
      assertJson(await get(fake, '/v1/routine_folders'), 200, fxBody('user-kg/routine-folders-page-1.json'));
      const created = await send(fake, 'POST', '/v1/routine_folders', { body: { routine_folder: { title: 'After the refusals' } } });
      const folder = { id: PLANNER_FOLDER + 1, index: 0, title: 'After the refusals', updated_at: NOW, created_at: NOW };
      assertJson(created, 201, { routine_folder: folder }, 'ids count up from the seed\'s highest folder id');
    });
  });

  test('POST /v1/exercise_templates: required fields, enums and strict keys; nothing written, and the next create answers {"id": 1}', T, async () => {
    await withFake({}, async (fake) => {
      const probe = (mutate) => {
        const body = customExercise('Validation probe exercise');
        mutate(body);
        return body;
      };
      const cases = [
        ['no exercise object', (b) => { delete b.exercise; }, 'Required'],
        ['no title', (b) => { delete b.exercise.title; }, 'Required'],
        ['a title that is not a string', (b) => { b.exercise.title = 7; }, 'Expected string, received number'],
        ['an unknown key', (b) => { b.exercise.id = CUSTOM_UNUSED; }, "Unrecognized key(s) in object: 'id'"],
      ];
      const before = await accountState(fake);
      for (const [label, mutate, error] of cases) {
        assertJson(await send(fake, 'POST', '/v1/exercise_templates', { body: probe(mutate) }), 400, { error }, label);
        assert.deepStrictEqual(await accountState(fake), before, `${label}: nothing written`);
      }
      for (const [field, value] of [['exercise_type', 'weird'], ['equipment_category', 'spaceship'], ['muscle_group', 'wings']]) {
        const res = await send(fake, 'POST', '/v1/exercise_templates', { body: probe((b) => { b.exercise[field] = value; }) });
        assert.equal(res.status, 400, `${field}: ${res.text}`);
        assert.equal(res.type, JSON_TYPE, field);
        assert.match(parse(res).error, enumError(value), field);
        assert.deepStrictEqual(await accountState(fake), before, `${field}: nothing written`);
      }
      const created = await send(fake, 'POST', '/v1/exercise_templates', { body: customExercise('Created after the refusals') });
      assertJson(created, 200, { id: 1 }, 'create responses count 1, 2, 3');
    });
  });

  test('a body that is not JSON gets the Express HTML 400 "Bad Request"; one without a JSON content type, or no body, is ignored so validation says "Required"; nothing written', T, async () => {
    await withFake({}, async (fake) => {
      const writes = [
        ['POST', '/v1/routines', smallRoutine('Raw body')],
        ['PUT', `/v1/routines/${UPPER}`, routineRequest(kgRoutine(UPPER), { notes: 'n', title: 'Raw body' })],
        ['POST', '/v1/routine_folders', { routine_folder: { title: 'Raw body' } }],
        ['POST', '/v1/exercise_templates', customExercise('Raw body')],
      ];
      const before = await accountState(fake);
      for (const [method, url, body] of writes) {
        const label = `${method} ${url}`;
        const truncated = await sendRaw(fake, method, url, { contentType: 'application/json', text: '{"routine": ' });
        assertText(truncated, 400, HTML_TYPE, expressPage('Bad Request'), `${label}, truncated JSON`);
        const plain = await sendRaw(fake, method, url, { contentType: 'text/plain', text: JSON.stringify(body) });
        assertJson(plain, 400, { error: 'Required' }, `${label}, a valid body sent as text/plain`);
        assertJson(await sendRaw(fake, method, url, { contentType: 'application/json' }), 400, { error: 'Required' }, `${label}, no body`);
        assert.deepStrictEqual(await accountState(fake), before, `${label}: nothing written`);
      }
    });
  });

  test('page and pageSize must be integers of at least 1 on every list', T, async () => {
    await withFake({}, async (fake) => {
      const lists = ['/v1/workouts', '/v1/workouts/events', '/v1/routines', '/v1/routine_folders', '/v1/body_measurements', '/v1/exercise_templates'];
      const cases = [
        [{ pageSize: '0' }, 'pageSize must be greater than or equal to 1'],
        [{ pageSize: '-5' }, 'pageSize must be greater than or equal to 1'],
        [{ pageSize: 'ten' }, 'pageSize must be an integer'],
        [{ page: '0' }, 'page must be greater than or equal to 1'],
        [{ page: '-1' }, 'page must be greater than or equal to 1'],
        [{ page: '1.5' }, 'page must be an integer'],
        [{ page: 'first' }, 'page must be an integer'],
      ];
      for (const pathname of lists) {
        for (const [query, error] of cases) {
          assertJson(await get(fake, target(pathname, query)), 400, { error }, `${pathname} ${JSON.stringify(query)}`);
        }
      }
    });
  });

  test('since and history dates: an ISO 8601 date or date-time, read as UTC without a zone; anything else gets its 400; an unknown template has an empty history', T, async () => {
    await withFake({}, async (fake) => {
      for (const since of ['yesterday', 'not a date', 'November 16, 2026', '16/11/2026']) {
        const res = await get(fake, target('/v1/workouts/events', { page: '1', pageSize: '10', since }));
        assertJson(res, 400, { error: 'since must be a valid date' }, `since ${since}`);
      }
      const accepted = [
        ['2026-11-16', '2026-11-16T00:00:00Z'],
        ['2026-11-16T18:22:06.285', '2026-11-16T18:22:06.285Z'],
        ['2026-11-16T18:22:06.286', '2026-11-16T18:22:06.286Z'],
      ];
      for (const [since, asUtc] of accepted) {
        const res = await get(fake, target('/v1/workouts/events', { page: '1', pageSize: '10', since }));
        assertJson(res, 200, pageOf(feedSince(KG.feed, asUtc), 1, 10, 'events'), `since ${since} read as ${asUtc}`);
      }
      assert.deepStrictEqual(accepted.map(([, asUtc]) => feedSince(KG.feed, asUtc).length), [2, 2, 1]);

      const history = '/v1/exercise_history/D04AC939';
      for (const query of [{ start_date: 'notadate' }, { end_date: 'yesterday' }, { start_date: '2026-10-01T00:00:00Z', end_date: 'soon' }, { start_date: 'Oct 1, 2026' }]) {
        const res = await get(fake, target(history, query));
        assertJson(res, 400, { error: 'Invalid request parameters or date format' }, JSON.stringify(query));
      }
      assertJson(await get(fake, target(history, { start_date: '2026-10-01' })), 200, fxBody('user-kg/exercise-history-D04AC939-since-2026-10-01.json'), 'a date alone is UTC midnight');
      const zoneless = historyOf(KG.workouts, 'D04AC939', { start: '2026-10-14T17:25:14Z' });
      assert.equal(zoneless.exercise_history.some((entry) => entry.workout_start_time === '2026-10-14T17:25:13+00:00'), false);
      assertJson(await get(fake, target(history, { start_date: '2026-10-14T17:25:14' })), 200, zoneless, 'a date-time without a zone is UTC');
      assertJson(await get(fake, '/v1/exercise_history/ZZZZZZZZ'), 200, { exercise_history: [] }, 'a template not in the catalog');
    });
  });
});

describe('POST /v1/exercise_templates (H-EX-6, documented inconsistency)', () => {
  test('200 {id: integer} while the listed template has a UUID id and is_custom true', T, async () => {
    await withFake({}, async (fake) => {
      const body = {
        exercise: { title: 'Cable Lateral Lean Away', exercise_type: 'weight_reps', equipment_category: 'machine', muscle_group: 'shoulders', other_muscles: ['upper_back'] },
      };
      const res = await send(fake, 'POST', '/v1/exercise_templates', { body });
      assert.equal(res.status, 200, res.text);
      assert.equal(res.type, JSON_TYPE);
      const created = parse(res);
      assert.deepStrictEqual(Object.keys(created), ['id']);
      assert.ok(Number.isInteger(created.id), `id ${JSON.stringify(created.id)}`);
      const all = await listAll(fake, 'exercise_templates', 'exercise_templates', 100);
      const matches = all.filter((template) => template.title === 'Cable Lateral Lean Away');
      assert.equal(matches.length, 1);
      const [template] = matches;
      assert.match(template.id, UUID);
      assert.notEqual(template.id, String(created.id));
      const expected = {
        id: template.id, title: 'Cable Lateral Lean Away', type: 'weight_reps', primary_muscle_group: 'shoulders',
        secondary_muscle_groups: ['upper_back'], equipment: 'machine', is_custom: true, thumbnail_url: null,
      };
      assert.equal(JSON.stringify(template), JSON.stringify(expected));
      assertJson(await get(fake, `/v1/exercise_templates/${template.id}`), 200, expected, 'GET by id');
      assert.deepStrictEqual(all.filter((item) => item.id !== template.id), KG.templates);
      assert.equal(parse(await get(fake, target('/v1/exercise_templates', { page: '1', pageSize: '25' }))).page_count, 2);
    });
  });
});

const TEN_TEMPLATES = ['D04AC939', '79D0BB3A', '75A4F6C4', '6A6C31A5', '422B08F1', '94B7239B', '07B38369', '55E6546F', '7B8D84E8', '37FCC2BB'];

function routineWithSets(title, total) {
  const exercises = TEN_TEMPLATES.map((templateId, index) => ({
    exercise_template_id: templateId,
    superset_id: null,
    rest_seconds: 60,
    notes: null,
    sets: Array.from({ length: 15 + (index === 0 ? total - 150 : 0) }, () => fixedSet(20, 10)),
  }));
  return { routine: { title, folder_id: null, notes: 'Volume check', exercises } };
}

const setCount = (routine) => routine.exercises.reduce((sum, exercise) => sum + exercise.sets.length, 0);

describe('limits (H-LM-4 documented, H-LM-3 assumed, H-ACC-2 portal)', () => {
  test('free account: a fifth routine gets 403 routine-limit-exceeded', T, async () => {
    await withFake({}, async (fake) => {
      await fake.control.setPro(false);
      assertJson(await get(fake, '/v1/user/info'), 200, { data: { ...KG.userInfo.data, is_pro: false } });
      const refused = await send(fake, 'POST', '/v1/routines', { body: smallRoutine('Sixth routine') });
      assert.equal(refused.status, 403, refused.text);
      assert.equal(refused.type, JSON_TYPE);
      assert.equal(parse(refused).error, 'routine-limit-exceeded');
      assert.equal(typeof parse(refused).message, 'string');
      assert.ok(parse(refused).message.length > 0);
      assertJson(await get(fake, '/v1/routines'), 200, fxBody('user-kg/routines-page-1.json'), 'nothing written');

      await fake.control.deleteRoutine(UPPER);
      await fake.control.deleteRoutine(LOWER);
      assert.equal((await send(fake, 'POST', '/v1/routines', { body: smallRoutine('Fourth routine') })).status, 201);
      const fifth = await send(fake, 'POST', '/v1/routines', { body: smallRoutine('Fifth routine') });
      assert.equal(fifth.status, 403, fifth.text);
      assert.equal(parse(fifth).error, 'routine-limit-exceeded');
      assert.equal((await listAll(fake, 'routines', 'routines', 10)).length, 4);

      await fake.control.setPro(true);
      assert.equal((await send(fake, 'POST', '/v1/routines', { body: smallRoutine('Fifth routine') })).status, 201);
      assert.equal((await listAll(fake, 'routines', 'routines', 10)).length, 5);
    });
  });

  test('free account: an eighth custom exercise gets 403 exceeds-custom-exercise-limit', T, async () => {
    await withFake({}, async (fake) => {
      await fake.control.setPro(false);
      assert.equal(KG.templates.filter((template) => template.is_custom).length, 2);
      for (const letter of ['A', 'B', 'C', 'D', 'E']) {
        const res = await send(fake, 'POST', '/v1/exercise_templates', { body: customExercise(`Custom ${letter}`) });
        assert.equal(res.status, 200, `custom exercise ${letter}: ${res.text}`);
      }
      const eighth = await send(fake, 'POST', '/v1/exercise_templates', { body: customExercise('Custom F') });
      assert.equal(eighth.status, 403, eighth.text);
      assert.equal(eighth.type, JSON_TYPE);
      assert.equal(parse(eighth).error, 'exceeds-custom-exercise-limit');
      assert.equal(typeof parse(eighth).message, 'string');
      const customs = (await listAll(fake, 'exercise_templates', 'exercise_templates', 100)).filter((template) => template.is_custom);
      assert.equal(customs.length, 7);
      await fake.control.setPro(true);
      assert.equal((await send(fake, 'POST', '/v1/exercise_templates', { body: customExercise('Custom F') })).status, 200);
    });
  });

  test('more than 150 sets gets 400 "A routine can have at most 150 sets" and writes nothing; 150 is accepted (assumed)', T, async () => {
    await withFake({}, async (fake) => {
      const overLimit = { error: 'A routine can have at most 150 sets' };
      assertJson(await send(fake, 'POST', '/v1/routines', { body: routineWithSets('151 sets', 151) }), 400, overLimit, 'POST 151 sets');
      assertJson(await get(fake, '/v1/routines'), 200, fxBody('user-kg/routines-page-1.json'), 'POST wrote nothing');
      const ok = await send(fake, 'POST', '/v1/routines', { body: routineWithSets('150 sets', 150) });
      assert.equal(ok.status, 201, ok.text);
      assert.equal(setCount(parse(await get(fake, `/v1/routines/${parse(ok).routine.id}`)).routine), 150);

      assertJson(await send(fake, 'PUT', `/v1/routines/${UPPER}`, { body: routineWithSets('Upper 151', 151) }), 400, overLimit, 'PUT 151 sets');
      assertJson(await get(fake, `/v1/routines/${UPPER}`), 200, { routine: kgRoutine(UPPER) }, 'PUT wrote nothing');
      assert.equal((await send(fake, 'PUT', `/v1/routines/${UPPER}`, { body: routineWithSets('Upper 150', 150) })).status, 200);
    });
  });

  test('PUT window: a fixed 5-minute window from the first PUT; 20 pass, then 429 with an empty body and no content type until it ends (H-ACC-2)', T, async () => {
    await withFake({ at: WINDOW_START }, async (fake, clock) => {
      const requests = { [UPPER]: routineRequest(kgRoutine(UPPER), { notes: 'n' }), [DAY1]: routineRequest(kgRoutine(DAY1), { notes: 'n' }) };
      for (let i = 1; i <= 20; i += 1) {
        const id = i % 2 === 1 ? UPPER : DAY1;
        const body = clone(requests[id]);
        body.routine.title = `PUT ${i}`;
        const res = await send(fake, 'PUT', `/v1/routines/${id}`, { body });
        assert.equal(res.status, 200, `PUT ${i}: ${res.text.slice(0, 200)}`);
      }
      const late = clone(requests[UPPER]);
      late.routine.title = 'PUT 21';
      const refused = await send(fake, 'PUT', `/v1/routines/${UPPER}`, { body: late });
      assertEmpty(refused, 429, 'PUT 21 in the same instant');
      assert.equal(refused.type, null, 'no content type');
      assert.equal(refused.headers.get('retry-after'), null);
      assert.equal((await send(fake, 'POST', '/v1/routines', { body: smallRoutine('Other kinds still pass') })).status, 201);
      assert.equal((await send(fake, 'POST', '/v1/routine_folders', { body: { routine_folder: { title: 'Other kinds still pass' } } })).status, 201);

      moveClockTo(clock, plusMs(WINDOW_START, FIVE_MINUTES - 1));
      assertEmpty(await send(fake, 'PUT', `/v1/routines/${UPPER}`, { body: late }), 429, 'PUT 21, 1 ms before the window ends');
      assert.equal(parse(await get(fake, `/v1/routines/${UPPER}`)).routine.title, 'PUT 19', 'nothing written');

      moveClockTo(clock, plusMs(WINDOW_START, FIVE_MINUTES));
      assert.equal((await send(fake, 'PUT', `/v1/routines/${UPPER}`, { body: late })).status, 200, 'PUT 21 when the window has ended');
      assert.equal(parse(await get(fake, `/v1/routines/${UPPER}`)).routine.title, 'PUT 21');
    });
  });

  test('PUT window: the next window starts with the first PUT after the old one ends, not 5 minutes after the latest PUTs (fixed, not sliding)', T, async () => {
    await withFake({ at: WINDOW_START }, async (fake, clock) => {
      const put = async (n) => {
        const body = routineRequest(kgRoutine(UPPER), { notes: 'n', title: `PUT ${n}` });
        return (await send(fake, 'PUT', `/v1/routines/${UPPER}`, { body })).status;
      };
      for (let n = 1; n <= 10; n += 1) assert.equal(await put(n), 200, `PUT ${n} at the window start`);
      moveClockTo(clock, plusMs(WINDOW_START, 4 * 60_000));
      for (let n = 11; n <= 20; n += 1) assert.equal(await put(n), 200, `PUT ${n} four minutes in`);
      assert.equal(await put(21), 429, 'PUT 21 four minutes in');
      moveClockTo(clock, plusMs(WINDOW_START, FIVE_MINUTES));
      for (let n = 22; n <= 41; n += 1) assert.equal(await put(n), 200, `PUT ${n} in the second window, though 10 PUTs were 1 minute ago`);
      assert.equal(await put(42), 429, 'PUT 42: the second window is full');
    });
  });

  test('PUT window: every keyed attempt counts, a refused one too (assumed); requests without a valid key do not', T, async () => {
    await withFake({}, async (fake) => {
      const valid = routineRequest(kgRoutine(UPPER), { notes: 'n', title: 'Counted' });
      for (let i = 0; i < 5; i += 1) assertInvalidKey(await send(fake, 'PUT', `/v1/routines/${UPPER}`, { key: null, body: valid }), `unkeyed PUT ${i + 1}`);
      for (let i = 1; i <= 19; i += 1) assert.equal((await send(fake, 'PUT', `/v1/routines/${UPPER}`, { body: valid })).status, 200, `PUT ${i}`);
      const invalid = clone(valid);
      invalid.routine.exercises[1].sets[0].rep_range = null;
      assertJson(await send(fake, 'PUT', `/v1/routines/${UPPER}`, { body: invalid }), 400, { error: 'Expected object, received null' }, 'the 20th keyed PUT is refused by validation');
      assertEmpty(await send(fake, 'PUT', `/v1/routines/${UPPER}`, { body: valid }), 429, 'the 21st keyed PUT');
    });
  });

  test('routine POST window: 40 per fixed 5-minute window from the first POST; the 41st gets 429 with an empty body until it ends', T, async () => {
    await withFake({ at: WINDOW_START }, async (fake, clock) => {
      for (let i = 1; i <= 40; i += 1) {
        const res = await send(fake, 'POST', '/v1/routines', { body: smallRoutine(`Window ${i}`) });
        assert.equal(res.status, 201, `POST ${i}: ${res.text.slice(0, 200)}`);
      }
      assertEmpty(await send(fake, 'POST', '/v1/routines', { body: smallRoutine('Window 41') }), 429, 'POST 41');
      moveClockTo(clock, plusMs(WINDOW_START, FIVE_MINUTES - 1));
      assertEmpty(await send(fake, 'POST', '/v1/routines', { body: smallRoutine('Window 41') }), 429, 'POST 41, 1 ms before the window ends');
      const routines = await listAll(fake, 'routines', 'routines', 10);
      assert.equal(routines.length, 45);
      assert.equal(routines.some((routine) => routine.title === 'Window 41'), false);
      moveClockTo(clock, plusMs(WINDOW_START, FIVE_MINUTES));
      assert.equal((await send(fake, 'POST', '/v1/routines', { body: smallRoutine('Window 41') })).status, 201);
    });
  });

  test('folder POST window: 20 per fixed 5-minute window from the first POST; the 21st gets 429 with an empty body until it ends', T, async () => {
    await withFake({ at: WINDOW_START }, async (fake, clock) => {
      for (let i = 1; i <= 20; i += 1) {
        const res = await send(fake, 'POST', '/v1/routine_folders', { body: { routine_folder: { title: `Folder ${i}` } } });
        assert.equal(res.status, 201, `POST ${i}: ${res.text.slice(0, 200)}`);
      }
      assertEmpty(await send(fake, 'POST', '/v1/routine_folders', { body: { routine_folder: { title: 'Folder 21' } } }), 429, 'POST 21');
      moveClockTo(clock, plusMs(WINDOW_START, FIVE_MINUTES - 1));
      assertEmpty(await send(fake, 'POST', '/v1/routine_folders', { body: { routine_folder: { title: 'Folder 21' } } }), 429, 'POST 21, 1 ms before the window ends');
      const folders = await listAll(fake, 'routine_folders', 'routine_folders', 10);
      assert.equal(folders.length, 23);
      assert.equal(folders.some((folder) => folder.title === 'Folder 21'), false);
      moveClockTo(clock, plusMs(WINDOW_START, FIVE_MINUTES));
      assert.equal((await send(fake, 'POST', '/v1/routine_folders', { body: { routine_folder: { title: 'Folder 21' } } })).status, 201);
    });
  });
});

const isTimeout = (err) => err?.name === 'TimeoutError' || err?.name === 'AbortError';

describe('faults through control.inject (DESIGN 12.1)', () => {
  test('a response outcome answers the next `times` matching requests, then the fake answers normally', T, async () => {
    await withFake({}, async (fake) => {
      await fake.control.inject({
        method: 'GET', path: '/v1/user/info', times: 2,
        outcome: { status: 503, body: 'Service Unavailable', contentType: 'text/plain; charset=utf-8' },
      });
      assertText(await get(fake, '/v1/user/info'), 503, 'text/plain; charset=utf-8', 'Service Unavailable', 'first');
      assertJson(await get(fake, '/v1/routines'), 200, fxBody('user-kg/routines-page-1.json'), 'another path');
      assertText(await get(fake, '/v1/user/info'), 503, 'text/plain; charset=utf-8', 'Service Unavailable', 'second');
      assertJson(await get(fake, '/v1/user/info'), 200, KG.userInfo, 'third');
      assert.ok(fake.requests.some((request) => request.method === 'GET' && request.path === '/v1/user/info'));
    });
  });

  test('an injected response to a write carries an object body as JSON and writes nothing', T, async () => {
    await withFake({}, async (fake) => {
      await fake.control.inject({ method: 'POST', path: '/v1/routines', times: 1, outcome: { status: 400, body: { error: 'Injected rejection' } } });
      const res = await send(fake, 'POST', '/v1/routines', { body: smallRoutine('Injected 400') });
      assert.equal(res.status, 400);
      assert.deepStrictEqual(parse(res), { error: 'Injected rejection' });
      assertJson(await get(fake, '/v1/routines'), 200, fxBody('user-kg/routines-page-1.json'), 'nothing written');
      assert.equal((await send(fake, 'POST', '/v1/routines', { body: smallRoutine('After the fault') })).status, 201);
    });
  });

  test('a status-only outcome answers with an empty body (the shape of errors/rate-limited.json)', T, async () => {
    await withFake({}, async (fake, clock) => {
      clock.advance(1000);
      await fake.control.inject({ method: 'PUT', path: `/v1/routines/${UPPER}`, times: 1, outcome: { status: 429 } });
      const res = await send(fake, 'PUT', `/v1/routines/${UPPER}`, { body: routineRequest(kgRoutine(UPPER), { notes: 'n', title: 'Not written' }) });
      assertEmpty(res, 429);
      assertJson(await get(fake, `/v1/routines/${UPPER}`), 200, { routine: kgRoutine(UPPER) });
    });
  });

  test('matching is by method and path; the query string does not matter', T, async () => {
    await withFake({}, async (fake) => {
      await fake.control.inject({ method: 'GET', path: '/v1/workouts', times: 1, outcome: { status: 429 } });
      assertEmpty(await get(fake, target('/v1/workouts', { page: '2', pageSize: '10' })), 429);
      assertJson(await get(fake, target('/v1/workouts', { page: '2', pageSize: '10' })), 200, pageOf(KG.workouts, 2, 10, 'workouts'));
      await fake.control.inject({ method: 'POST', path: '/v1/routines', times: 1, outcome: { status: 500, body: { error: 'boom' } } });
      assertJson(await get(fake, '/v1/routines'), 200, fxBody('user-kg/routines-page-1.json'), 'GET on the same path');
      assert.equal((await send(fake, 'POST', '/v1/routines', { body: smallRoutine('Faulted') })).status, 500);
      assert.equal((await send(fake, 'POST', '/v1/routines', { body: smallRoutine('Accepted') })).status, 201);
    });
  });

  test('"timeout": no response, and a write is not applied', T, async () => {
    await withFake({}, async (fake) => {
      await fake.control.inject({ method: 'GET', path: '/v1/user/info', times: 1, outcome: 'timeout' });
      await assert.rejects(get(fake, '/v1/user/info', { signal: AbortSignal.timeout(500) }), isTimeout);
      assertJson(await get(fake, '/v1/user/info'), 200, KG.userInfo, 'after the timeout');

      await fake.control.inject({ method: 'POST', path: '/v1/routine_folders', times: 1, outcome: 'timeout' });
      const body = { routine_folder: { title: 'Timed out folder' } };
      await assert.rejects(send(fake, 'POST', '/v1/routine_folders', { body, signal: AbortSignal.timeout(500) }), isTimeout);
      assertJson(await get(fake, '/v1/routine_folders'), 200, fxBody('user-kg/routine-folders-page-1.json'), 'not applied');
      assert.equal((await send(fake, 'POST', '/v1/routine_folders', { body })).status, 201);
    });
  });

  test('"reset": the connection drops, a write is not applied and the fake keeps serving', T, async () => {
    await withFake({}, async (fake) => {
      await fake.control.inject({ method: 'POST', path: '/v1/routine_folders', times: 1, outcome: 'reset' });
      await assert.rejects(send(fake, 'POST', '/v1/routine_folders', { body: { routine_folder: { title: 'Reset folder' } } }), TypeError);
      assertJson(await get(fake, '/v1/routine_folders'), 200, fxBody('user-kg/routine-folders-page-1.json'), 'not applied');
    });
  });

  test('"applyThenTimeout": the write happens and no response comes, for a POST and a PUT', T, async () => {
    await withFake({}, async (fake, clock) => {
      await fake.control.inject({ method: 'POST', path: '/v1/routines', times: 1, outcome: 'applyThenTimeout' });
      const body = smallRoutine('Applied without an answer', PLANNER_FOLDER);
      await assert.rejects(send(fake, 'POST', '/v1/routines', { body, signal: AbortSignal.timeout(500) }), isTimeout);
      const found = (await listAll(fake, 'routines', 'routines', 10)).filter((routine) => routine.title === 'Applied without an answer');
      assert.equal(found.length, 1);
      assertJson(await get(fake, `/v1/routines/${found[0].id}`), 200, { routine: expectedRoutine(body.routine, { id: found[0].id, createdAt: NOW, updatedAt: NOW }) });

      clock.advance(60_000);
      await fake.control.inject({ method: 'PUT', path: `/v1/routines/${UPPER}`, times: 1, outcome: 'applyThenTimeout' });
      const put = routineRequest(kgRoutine(UPPER), { notes: 'n', title: 'PUT applied without an answer' });
      await assert.rejects(send(fake, 'PUT', `/v1/routines/${UPPER}`, { body: put, signal: AbortSignal.timeout(500) }), isTimeout);
      const expected = { ...kgRoutine(UPPER), title: 'PUT applied without an answer', updated_at: '2026-11-20T12:01:00.000Z' };
      assertJson(await get(fake, `/v1/routines/${UPPER}`), 200, { routine: expected }, 'PUT applied');
    });
  });

  test('"applyThenEmpty": the write happens and the answer is an empty 201', T, async () => {
    await withFake({}, async (fake) => {
      await fake.control.inject({ method: 'POST', path: '/v1/routines', times: 1, outcome: 'applyThenEmpty' });
      const body = smallRoutine('Applied with an empty answer');
      assertEmpty(await send(fake, 'POST', '/v1/routines', { body }), 201, 'POST routine');
      const found = (await listAll(fake, 'routines', 'routines', 10)).filter((routine) => routine.title === 'Applied with an empty answer');
      assert.equal(found.length, 1);
      assertJson(await get(fake, `/v1/routines/${found[0].id}`), 200, { routine: expectedRoutine(body.routine, { id: found[0].id, createdAt: NOW, updatedAt: NOW }) });

      await fake.control.inject({ method: 'POST', path: '/v1/routine_folders', times: 1, outcome: 'applyThenEmpty' });
      assertEmpty(await send(fake, 'POST', '/v1/routine_folders', { body: { routine_folder: { title: 'Empty answer folder' } } }), 201, 'POST folder');
      const [first] = parse(await get(fake, '/v1/routine_folders')).routine_folders;
      assert.deepStrictEqual([first.index, first.title, first.created_at], [0, 'Empty answer folder', NOW]);
    });
  });

  test('`after: 1` lets the first matching request through and faults the second: the build-resume case of DESIGN 13.3', T, async () => {
    await withFake({}, async (fake) => {
      await fake.control.inject({ method: 'POST', path: '/v1/routines', after: 1, outcome: 'applyThenTimeout' });
      assertJson(await get(fake, '/v1/routines'), 200, fxBody('user-kg/routines-page-1.json'), 'a GET on the path does not count');
      assert.equal((await send(fake, 'POST', '/v1/routine_folders', { body: { routine_folder: { title: 'Not counted' } } })).status, 201);
      const first = await send(fake, 'POST', '/v1/routines', { body: smallRoutine('Session 1', PLANNER_FOLDER) });
      assert.equal(first.status, 201, `the first routine POST passes: ${first.text}`);
      const second = send(fake, 'POST', '/v1/routines', { body: smallRoutine('Session 2', PLANNER_FOLDER), signal: AbortSignal.timeout(500) });
      await assert.rejects(second, isTimeout, 'the second routine POST gets no answer');
      const third = await send(fake, 'POST', '/v1/routines', { body: smallRoutine('Session 3', PLANNER_FOLDER) });
      assert.equal(third.status, 201, `the fault took one request: ${third.text}`);
      const titles = (await listAll(fake, 'routines', 'routines', 10)).map((routine) => routine.title);
      for (const title of ['Session 1', 'Session 2', 'Session 3']) assert.equal(titles.filter((t) => t === title).length, 1, `${title} stored once`);
      const posts = fake.requests.filter((request) => request.method === 'POST' && request.path === '/v1/routines');
      assert.deepStrictEqual(posts.map((request) => request.body.routine.title), ['Session 1', 'Session 2', 'Session 3'], 'the faulted request is recorded like any other');
    });
  });

  test('`times: Infinity` faults every matching request until clearFaults()', T, async () => {
    await withFake({}, async (fake) => {
      await fake.control.inject({ method: 'GET', path: '/v1/user/info', times: Infinity, outcome: { status: 503 } });
      for (let i = 1; i <= 5; i += 1) assertEmpty(await get(fake, '/v1/user/info'), 503, `request ${i}`);
      await fake.control.clearFaults();
      assertJson(await get(fake, '/v1/user/info'), 200, KG.userInfo, 'after clearFaults()');
    });
  });

  test('a path template with a `{name}` segment matches exactly one segment', T, async () => {
    await withFake({}, async (fake) => {
      await fake.control.inject({ method: 'GET', path: '/v1/routines/{id}', times: Infinity, outcome: { status: 500, body: { error: 'templated' } } });
      for (const id of [UPPER, LOWER, ZERO_ID]) assertJson(await get(fake, `/v1/routines/${id}`), 500, { error: 'templated' }, id);
      assertJson(await get(fake, '/v1/routines'), 200, fxBody('user-kg/routines-page-1.json'), 'the list path does not match');
      const deeper = `/v1/routines/${UPPER}/extra`;
      assertText(await get(fake, deeper), 404, HTML_TYPE, html404('GET', deeper), 'a deeper path does not match');
      assertJson(await get(fake, `/v1/routine_folders/${PLANNER_FOLDER}`), 200, fxBody('user-kg/routine-folder-by-id.json'), 'another resource does not match');
      await fake.control.clearFaults();
      assertJson(await get(fake, `/v1/routines/${UPPER}`), 200, { routine: kgRoutine(UPPER) }, 'after clearFaults()');
    });
  });

  test('a RegExp path matches by pattern', T, async () => {
    await withFake({}, async (fake) => {
      await fake.control.inject({ method: 'GET', path: /^\/v1\/workouts(\/|$)/, times: 2, outcome: { status: 503 } });
      assertJson(await get(fake, '/v1/user/info'), 200, KG.userInfo, 'no match');
      assertEmpty(await get(fake, '/v1/workouts/count'), 503, '/v1/workouts/count');
      assertEmpty(await get(fake, target('/v1/workouts', { page: '1', pageSize: '10' })), 503, '/v1/workouts');
      assertJson(await get(fake, '/v1/workouts/count'), 200, { workout_count: 28 }, 'both times used');
    });
  });

  test('without `method` a fault matches every method; without `path`, every path', T, async () => {
    await withFake({}, async (fake) => {
      await fake.control.inject({ path: '/v1/routines', times: 2, outcome: { status: 500, body: { error: 'any method' } } });
      assertJson(await get(fake, '/v1/routines'), 500, { error: 'any method' }, 'GET');
      assertJson(await send(fake, 'POST', '/v1/routines', { body: smallRoutine('Any method') }), 500, { error: 'any method' }, 'POST');
      assertJson(await get(fake, '/v1/routines'), 200, fxBody('user-kg/routines-page-1.json'), 'used up, and the POST wrote nothing');

      await fake.control.inject({ method: 'POST', outcome: { status: 503 } });
      assertJson(await get(fake, '/v1/user/info'), 200, KG.userInfo, 'a GET does not match a POST fault');
      assertEmpty(await send(fake, 'POST', '/v1/routine_folders', { body: { routine_folder: { title: 'Any path' } } }), 503, 'any path');
      assertJson(await get(fake, '/v1/routine_folders'), 200, fxBody('user-kg/routine-folders-page-1.json'), 'nothing written');
    });
  });

  test('the first queued fault that matches takes the request; clearFaults() drops the rest', T, async () => {
    await withFake({}, async (fake) => {
      await fake.control.inject({ path: '/v1/user/info', outcome: { status: 500 } });
      await fake.control.inject({ path: '/v1/user/info', outcome: { status: 503 } });
      await fake.control.inject({ path: '/v1/user/info', times: Infinity, outcome: { status: 502 } });
      assertEmpty(await get(fake, '/v1/user/info'), 500, 'first fault');
      assertEmpty(await get(fake, '/v1/user/info'), 503, 'second fault');
      assertEmpty(await get(fake, '/v1/user/info'), 502, 'third fault');
      assertEmpty(await get(fake, '/v1/user/info'), 502, 'third fault again');
      await fake.control.clearFaults();
      assertJson(await get(fake, '/v1/user/info'), 200, KG.userInfo, 'after clearFaults()');
    });
  });

  test('inject refuses a malformed fault and queues nothing', T, async () => {
    await withFake({}, async (fake) => {
      const malformed = [
        null,
        'timeout',
        {},
        { outcome: 'explode' },
        { outcome: { status: 'teapot' } },
        { outcome: { body: 'no status' } },
        { outcome: 'timeout', times: -1 },
        { outcome: 'timeout', times: 1.5 },
        { outcome: 'timeout', times: 'twice' },
        { outcome: 'timeout', after: -1 },
        { outcome: 'timeout', after: 0.5 },
        { outcome: 'timeout', path: 42 },
      ];
      for (const fault of malformed) await assert.rejects(async () => fake.control.inject(fault), `inject(${inspect(fault)})`);
      assertJson(await get(fake, '/v1/user/info', { signal: AbortSignal.timeout(2000) }), 200, KG.userInfo, 'nothing was queued');
      assertJson(await get(fake, '/v1/routines', { signal: AbortSignal.timeout(2000) }), 200, fxBody('user-kg/routines-page-1.json'), 'nothing was queued');
    });
  });
});

describe('variants (DESIGN 12.1)', () => {
  test('folderEnvelope "bare": POST answers the bare folder (the documented 201) and the folder is stored as usual', T, async () => {
    await withFake({ variants: { folderEnvelope: 'bare' } }, async (fake) => {
      const res = await send(fake, 'POST', '/v1/routine_folders', { body: { routine_folder: { title: 'Bare folder' } } });
      assert.equal(res.status, 201, res.text);
      const { id } = parse(res);
      assert.ok(Number.isInteger(id), res.text);
      const folder = { id, index: 0, title: 'Bare folder', updated_at: NOW, created_at: NOW };
      assertJson(res, 201, folder, 'POST');
      const [listed] = parse(await get(fake, '/v1/routine_folders')).routine_folders;
      assert.equal(JSON.stringify(listed), JSON.stringify(folder));
    });
  });

  test('the defaults are what Hevy answered live: folderEnvelope "wrapped" (H-RT-2), routineEnvelope "object" (H-RT-3), routineNoteReadable false (H-RT-9)', T, async () => {
    assert.equal(DEFAULT_VARIANTS.folderEnvelope, 'wrapped');
    assert.equal(DEFAULT_VARIANTS.routineEnvelope, 'object');
    assert.equal(DEFAULT_VARIANTS.routineNoteReadable, false);
    await withFake({ seed: 'empty' }, async (fake) => {
      assert.deepStrictEqual((await fake.control.snapshot()).variants, { ...DEFAULT_VARIANTS });
      await fake.control.setVariants({ folderEnvelope: 'bare' });
      assert.equal(parse(await send(fake, 'POST', '/v1/routine_folders', { body: { routine_folder: { title: 'Bare' } } })).title, 'Bare');
      await fake.control.setVariants({ folderEnvelope: 'wrapped' });
      assert.equal(parse(await send(fake, 'POST', '/v1/routine_folders', { body: { routine_folder: { title: 'Wrapped' } } })).routine_folder.title, 'Wrapped');
    });
  });

  test('routineEnvelope "array": POST answers {routine: [routine]} and the routine is stored as usual', T, async () => {
    await withFake({ variants: { routineEnvelope: 'array' } }, async (fake) => {
      const body = smallRoutine('Array envelope');
      const res = await send(fake, 'POST', '/v1/routines', { body });
      assert.equal(res.status, 201, res.text);
      const wrapped = parse(res).routine;
      assert.ok(Array.isArray(wrapped) && wrapped.length === 1, res.text);
      const expected = expectedRoutine(body.routine, { id: wrapped[0].id, createdAt: NOW, updatedAt: NOW });
      assertJson(res, 201, { routine: [expected] }, 'POST');
      const listed = (await listAll(fake, 'routines', 'routines', 10)).find((routine) => routine.id === wrapped[0].id);
      assert.equal(JSON.stringify(listed), JSON.stringify(expected));
    });
  });

  test('routineEnvelope "empty": POST answers an empty 201 and the routine is stored as usual', T, async () => {
    await withFake({ variants: { routineEnvelope: 'empty' } }, async (fake) => {
      const body = smallRoutine('Empty envelope');
      assertEmpty(await send(fake, 'POST', '/v1/routines', { body }), 201);
      const found = (await listAll(fake, 'routines', 'routines', 10)).filter((routine) => routine.title === 'Empty envelope');
      assert.equal(found.length, 1);
      assert.equal(JSON.stringify(found[0]), JSON.stringify(expectedRoutine(body.routine, { id: found[0].id, createdAt: NOW, updatedAt: NOW })));
    });
  });

  test('routineEnvelope "array" and "empty" apply to PUT too: 200 {routine: [routine]} or an empty 200, the routine replaced as usual', T, async () => {
    for (const [envelope, check] of [
      ['array', (res, expected) => assertJson(res, 200, { routine: [expected] }, 'PUT array envelope')],
      ['empty', (res) => assertEmpty(res, 200, 'PUT empty envelope')],
    ]) {
      await withFake({ variants: { routineEnvelope: envelope } }, async (fake, clock) => {
        clock.advance(60_000);
        const title = `Upper (${envelope} envelope)`;
        const expected = { ...kgRoutine(UPPER), title, updated_at: '2026-11-20T12:01:00.000Z' };
        check(await send(fake, 'PUT', `/v1/routines/${UPPER}`, { body: routineRequest(kgRoutine(UPPER), { notes: 'n', title }) }), expected);
        assertJson(await get(fake, `/v1/routines/${UPPER}`), 200, { routine: expected }, `${envelope}: GET after the PUT`);
      });
    }
  });

  test('dropOneSet: a written routine loses the last set of its first exercise that has sets, on POST and on PUT (DESIGN 13.3 verification)', T, async () => {
    await withFake({ variants: { dropOneSet: true } }, async (fake, clock) => {
      const body = {
        routine: {
          title: 'Drop one set',
          folder_id: null,
          notes: 'Routine note',
          exercises: [
            { exercise_template_id: 'C6C9B8A0', superset_id: null, rest_seconds: 60, notes: null, sets: [] },
            { exercise_template_id: 'D04AC939', superset_id: null, rest_seconds: 180, notes: null, sets: [fixedSet(60, 5), fixedSet(62.5, 5), fixedSet(65, 3)] },
            { exercise_template_id: '79D0BB3A', superset_id: null, rest_seconds: 120, notes: null, sets: [fixedSet(50, 8), fixedSet(50, 8)] },
          ],
        },
      };
      const res = await send(fake, 'POST', '/v1/routines', { body });
      assert.equal(res.status, 201, res.text);
      const { id } = parse(res).routine;
      const expected = expectedRoutine(body.routine, { id, createdAt: NOW, updatedAt: NOW });
      expected.exercises[1].sets.pop();
      assertJson(await get(fake, `/v1/routines/${id}`), 200, { routine: expected }, 'POST read-back: the 65 kg set is gone');
      assertJson(res, 201, { routine: expected }, 'the POST answer is the routine as written');

      clock.advance(60_000);
      const put = routineRequest(kgRoutine(UPPER), { notes: 'n', title: 'Upper, one set short' });
      const expectedPut = { ...kgRoutine(UPPER), title: 'Upper, one set short', updated_at: '2026-11-20T12:01:00.000Z' };
      expectedPut.exercises[0].sets.pop();
      assert.equal(put.routine.exercises[0].sets.length, 4);
      assertJson(await send(fake, 'PUT', `/v1/routines/${UPPER}`, { body: put }), 200, { routine: expectedPut }, 'PUT answer');
      assertJson(await get(fake, `/v1/routines/${UPPER}`), 200, { routine: expectedPut }, 'PUT read-back: Bench Press has 3 sets');
    });
  });

  test('keepUpdatedAt: a PUT replaces the content but leaves updated_at as it was; a POST still stamps the clock\'s time (R-09-090)', T, async () => {
    await withFake({ variants: { keepUpdatedAt: true } }, async (fake, clock) => {
      clock.advance(60_000);
      const title = 'Upper, updated_at kept';
      const expected = { ...kgRoutine(UPPER), title };
      assert.equal(expected.updated_at, '2026-11-18T18:27:02.321Z');
      assertJson(await send(fake, 'PUT', `/v1/routines/${UPPER}`, { body: routineRequest(kgRoutine(UPPER), { notes: 'n', title }) }), 200, { routine: expected }, 'PUT answer');
      assertJson(await get(fake, `/v1/routines/${UPPER}`), 200, { routine: expected }, 'GET after the PUT');
      const body = smallRoutine('Created under keepUpdatedAt');
      const created = await send(fake, 'POST', '/v1/routines', { body });
      assert.equal(created.status, 201, created.text);
      const later = '2026-11-20T12:01:00.000Z';
      assertJson(created, 201, { routine: expectedRoutine(body.routine, { id: parse(created).routine.id, createdAt: later, updatedAt: later }) }, 'POST');
    });
  });

  test('setVariants changes variants mid-test, merging a partial set; an unknown name or value throws and changes nothing', T, async () => {
    await withFake({}, async (fake) => {
      const post = async (title) => {
        const body = smallRoutine(title);
        const res = await send(fake, 'POST', '/v1/routines', { body });
        assert.equal(res.status, 201, `${title}: ${res.text}`);
        return { res, body };
      };
      const stored = (res, body, wrapped) => {
        const { routine } = parse(res);
        const id = wrapped ? routine[0].id : routine.id;
        return expectedRoutine(body.routine, { id, createdAt: NOW, updatedAt: NOW });
      };

      let { res, body } = await post('Default envelope');
      assertJson(res, 201, { routine: stored(res, body, false) }, 'default');
      await fake.control.setVariants({ routineEnvelope: 'array' });
      ({ res, body } = await post('Array envelope'));
      assertJson(res, 201, { routine: [stored(res, body, true)] }, 'after setVariants({routineEnvelope: "array"})');
      await fake.control.setVariants({ dropOneSet: true });
      ({ res, body } = await post('Array envelope, one set dropped'));
      const dropped = stored(res, body, true);
      dropped.exercises[0].sets.pop();
      assertJson(res, 201, { routine: [dropped] }, 'the envelope stays "array" when only dropOneSet is set');
      await fake.control.setVariants({ routineEnvelope: 'object', dropOneSet: false });
      ({ res, body } = await post('Back to the defaults'));
      assertJson(res, 201, { routine: stored(res, body, false) }, 'back to the defaults');

      for (const patch of [{ routineEnvelope: 'list' }, { bogus: true }, { dropOneSet: 'yes' }, { keepUpdatedAt: 1 }, { folderEnvelope: null }, { fillRangedReps: 'end' }]) {
        await assert.rejects(async () => fake.control.setVariants(patch), `setVariants(${JSON.stringify(patch)})`);
      }
      ({ res, body } = await post('After the refused patches'));
      assertJson(res, 201, { routine: stored(res, body, false) }, 'the variants are unchanged');
    });
  });

  test('startFakeHevy refuses an unknown variant name or value', T, async () => {
    for (const variants of [{ bogus: true }, { routineEnvelope: 'list' }, { keepUpdatedAt: 'yes' }]) {
      let started = null;
      try {
        await assert.rejects(async () => {
          started = await startFakeHevy({ seed: 'empty', key: TEST_KEY, clock: fakeClock(NOW), variants });
        }, JSON.stringify(variants));
      } finally {
        await closeFake(started);
      }
    }
  });

  test('default: the routine-level note is stored but GET never returns it (H-RT-9 safe default)', T, async () => {
    await withFake({}, async (fake) => {
      const body = smallRoutine('Hidden note');
      body.routine.notes = 'ROUTINE NOTE SENTINEL 4711';
      const res = await send(fake, 'POST', '/v1/routines', { body });
      assert.equal(res.status, 201, res.text);
      const { id } = parse(res).routine;
      assert.equal(Object.hasOwn(parse(await get(fake, `/v1/routines/${id}`)).routine, 'notes'), false);
      const listed = (await listAll(fake, 'routines', 'routines', 10)).find((routine) => routine.id === id);
      assert.equal(Object.hasOwn(listed, 'notes'), false);
      assert.ok(containsString(await fake.control.snapshot(), 'ROUTINE NOTE SENTINEL 4711'), 'the note is kept in the account state');
    });
  });

  test('routineNoteReadable true: GET returns the stored note; a PUT replaces it and a PUT without notes clears it', T, async () => {
    await withFake({ variants: { routineNoteReadable: true } }, async (fake, clock) => {
      const body = smallRoutine('Readable note');
      body.routine.notes = 'Routine note v1';
      const res = await send(fake, 'POST', '/v1/routines', { body });
      assert.equal(res.status, 201, res.text);
      const { id } = parse(res).routine;
      assert.equal(parse(await get(fake, `/v1/routines/${id}`)).routine.notes, 'Routine note v1');
      clock.advance(1000);
      const second = clone(body);
      second.routine.notes = 'Routine note v2';
      assert.equal((await send(fake, 'PUT', `/v1/routines/${id}`, { body: second })).status, 200);
      assert.equal(parse(await get(fake, `/v1/routines/${id}`)).routine.notes, 'Routine note v2');
      clock.advance(1000);
      const without = clone(body);
      delete without.routine.notes;
      assert.equal((await send(fake, 'PUT', `/v1/routines/${id}`, { body: without })).status, 200);
      const cleared = parse(await get(fake, `/v1/routines/${id}`)).routine;
      assert.ok(Object.hasOwn(cleared, 'notes'), 'the readable variant always carries notes');
      assert.equal(cleared.notes, null, 'a PUT without notes clears the stored note');
      assert.deepStrictEqual(Object.keys(cleared), ['id', 'title', 'folder_id', 'notes', 'updated_at', 'created_at', 'exercises'], 'notes right after folder_id');
    });
  });

  test('fillRangedReps "start": every ranged set reads back with reps equal to its range start ([SYN E19])', T, async () => {
    await withFake({ variants: { fillRangedReps: 'start' } }, async (fake, clock) => {
      const fill = (routine) => {
        for (const exercise of routine.exercises) {
          for (const set of exercise.sets) if (set.rep_range) set.reps = set.rep_range.start;
        }
        return routine;
      };
      const res = await send(fake, 'POST', '/v1/routines', { body: routineRequest(STATE_A, { folderId: PLANNER_FOLDER, notes: 'n' }) });
      assert.equal(res.status, 201, res.text);
      const { id } = parse(res).routine;
      const expected = fill({ ...clone(STATE_A), id, folder_id: PLANNER_FOLDER, updated_at: NOW, created_at: NOW });
      assert.deepStrictEqual(expected.exercises.map((exercise) => exercise.sets[0].reps), [6, 6, 12, 10, 12, 12]);
      assertJson(await get(fake, `/v1/routines/${id}`), 200, { routine: expected }, 'after POST');

      clock.advance(60_000);
      const put = routineRequest(STATE_A, { folderId: PLANNER_FOLDER, notes: 'n', title: 'A - Full Body (again)' });
      assert.equal((await send(fake, 'PUT', `/v1/routines/${id}`, { body: put })).status, 200);
      const expectedPut = fill({ ...clone(STATE_A), id, title: 'A - Full Body (again)', folder_id: PLANNER_FOLDER, updated_at: '2026-11-20T12:01:00.000Z', created_at: NOW });
      assertJson(await get(fake, `/v1/routines/${id}`), 200, { routine: expectedPut }, 'after PUT');
    });
  });
});

describe('control.logWorkout (H-APP-1, H-APP-2, H-APP-3, H-APP-9)', () => {
  test('stores the workout with created_at from the clock; fixed exercises take the logged weight and reps by set index, warm-ups included; ranged ones are left alone', T, async () => {
    await withFake({}, async (fake) => {
      await fake.control.logWorkout({ routineId: UPPER, startTime: '2026-11-20T10:00:00+00:00', endTime: '2026-11-20T11:00:00+00:00', exercises: clone(UPPER_LOG) });
      const upper = upperAfterLog({ rangedExempt: true });
      assertJson(await get(fake, `/v1/routines/${UPPER}`), 200, { routine: upper }, 'Upper');
      const routines = KG.routines.map((routine) => (routine.id === UPPER ? upper : routine));
      assertJson(await get(fake, '/v1/routines'), 200, { page: 1, page_count: 1, routines }, 'other routines unchanged');

      const [workout] = parse(await get(fake, '/v1/workouts')).workouts;
      assert.equal(workout.start_time, '2026-11-20T10:00:00+00:00');
      assert.match(workout.id, UUID);
      assert.equal(typeof workout.title, 'string');
      const expected = {
        id: workout.id, title: workout.title, routine_id: UPPER, description: '',
        start_time: '2026-11-20T10:00:00+00:00', end_time: '2026-11-20T11:00:00+00:00',
        updated_at: NOW, created_at: NOW, media: [], exercises: UPPER_LOG,
      };
      assertJson(await get(fake, `/v1/workouts/${workout.id}`), 200, expected, 'stored workout');
      assertJson(await get(fake, '/v1/workouts'), 200, pageOf([expected, ...KG.workouts], 1, 10, 'workouts'), 'workout list');
      assertJson(await get(fake, '/v1/workouts/count'), 200, { workout_count: 29 }, 'count');
      const events = await get(fake, target('/v1/workouts/events', { page: '1', pageSize: '10', since: '2026-11-20T11:59:00Z' }));
      assertJson(events, 200, { page: 1, page_count: 1, events: [{ type: 'updated', workout: expected }] }, 'updated event');
      const bench = parse(await get(fake, '/v1/exercise_history/79D0BB3A')).exercise_history;
      assert.equal(bench.length, historyOf(KG.workouts, '79D0BB3A').exercise_history.length + 4);
      assert.deepStrictEqual(bench.slice(0, 4), historyOf([expected], '79D0BB3A').exercise_history);
    });
  });

  test('Update Routine Values off: the workout is stored and the routine is untouched', T, async () => {
    await withFake({}, async (fake) => {
      await fake.control.logWorkout({
        routineId: UPPER, startTime: '2026-11-20T10:00:00+00:00', endTime: '2026-11-20T11:00:00+00:00', exercises: clone(UPPER_LOG), updateRoutineValues: false,
      });
      assertJson(await get(fake, `/v1/routines/${UPPER}`), 200, { routine: kgRoutine(UPPER) });
      assertJson(await get(fake, '/v1/workouts/count'), 200, { workout_count: 29 });
    });
  });

  test('rangedExempt false overwrites ranged exercises too and clears their ranges (the H-APP-9 failure case)', T, async () => {
    await withFake({}, async (fake) => {
      await fake.control.logWorkout({
        routineId: UPPER, startTime: '2026-11-20T10:00:00+00:00', endTime: '2026-11-20T11:00:00+00:00', exercises: clone(UPPER_LOG), rangedExempt: false,
      });
      assertJson(await get(fake, `/v1/routines/${UPPER}`), 200, { routine: upperAfterLog({ rangedExempt: false }) });
    });
  });

  test('structure "update" replaces the routine structure by the workout\'s ("Update Routine")', T, async () => {
    await withFake({}, async (fake) => {
      const lower = kgRoutine(LOWER);
      await fake.control.logWorkout({
        routineId: LOWER, startTime: '2026-11-20T10:00:00+00:00', endTime: '2026-11-20T11:00:00+00:00', exercises: clone(LOWER_RESTRUCTURED), structure: 'update',
      });
      const { routine } = parse(await get(fake, `/v1/routines/${LOWER}`));
      assert.deepStrictEqual(structureOf(routine), [
        ['2B4B7310', ['normal', 'normal', 'normal']],
        ['D04AC939', ['warmup', 'normal', 'normal']],
        ['C7973E0E', ['normal', 'normal', 'normal']],
        ['E05C2C38', ['normal', 'normal', 'normal']],
        ['C6C9B8A0', ['normal', 'normal']],
        ['F8356514', ['normal', 'normal', 'normal']],
      ]);
      assert.deepStrictEqual(routine.exercises.map((exercise) => exercise.index), [0, 1, 2, 3, 4, 5]);
      for (const exercise of routine.exercises) {
        assert.deepStrictEqual(exercise.sets.map((set) => set.index), exercise.sets.map((_, index) => index));
        assert.equal(exercise.title, KG.titles.get(exercise.exercise_template_id));
      }
      assert.deepStrictEqual([routine.id, routine.title, routine.folder_id, routine.created_at], [LOWER, lower.title, lower.folder_id, lower.created_at]);
      assert.equal(routine.updated_at, '2026-11-20T12:00:00.300Z');
    });
  });

  for (const updateRoutineValues of [true, false]) {
    test(`structure "update" with updateRoutineValues ${updateRoutineValues}: order, set counts, set types and supersets from the workout; matched exercises keep notes, rest and (ranged, or values off) set values; a new one gets null notes and rest and the logged values (README)`, T, async () => {
      await withFake({}, async (fake) => {
        await fake.control.logWorkout({
          routineId: LOWER,
          startTime: '2026-11-20T10:00:00+00:00',
          endTime: '2026-11-20T11:00:00+00:00',
          exercises: clone(LOWER_UPDATE),
          structure: 'update',
          updateRoutineValues,
        });
        const lower = kgRoutine(LOWER);
        const kept = (templateId) => clone(lower.exercises.find((exercise) => exercise.exercise_template_id === templateId));
        const range = { rep_range: { start: 10, end: 15 } };
        const takes = updateRoutineValues;
        const expected = renumbered({
          ...lower,
          updated_at: '2026-11-20T12:00:00.300Z',
          exercises: [
            { ...kept('2B4B7310'), sets: takes
              ? [storedSet('normal', 70, 8), storedSet('normal', 70, 8), storedSet('failure', 70, 7)]
              : [storedSet('normal', 67.5, 8), storedSet('normal', 67.5, 8), storedSet('failure', 67.5, 7)] },
            { ...kept('D04AC939'), sets: takes
              ? [storedSet('warmup', 40, 8), storedSet('normal', 77.5, 5), storedSet('normal', 77.5, 5)]
              : [storedSet('warmup', 40, 8), storedSet('normal', 75, 5), storedSet('normal', 75, 5)] },
            { ...kept('C7973E0E'), sets: [storedSet('normal', 120, 12, range), storedSet('normal', 120, 12, range), storedSet('dropset', 120, 12, range)] },
            appEditExercise('75A4F6C4', [storedSet('normal', 40, 12), storedSet('normal', 40, 12)], { superset: 0 }),
            { ...kept('E05C2C38'), superset_id: 0, sets: takes
              ? [storedSet('normal', 60, 15), storedSet('normal', 60, 15), storedSet('normal', 60, 14)]
              : [storedSet('normal', 60, 15), storedSet('normal', 60, 15), storedSet('normal', 60, 15)] },
            { ...kept('C6C9B8A0'), sets: [storedSet('normal', null, null, { duration_seconds: 60 }), storedSet('normal', null, null, { duration_seconds: takes ? 45 : 60 })] },
          ],
        });
        assert.equal(expected.exercises[1].notes, 'Belt on the top sets.', 'the matched squat keeps its note');
        assertJson(await get(fake, `/v1/routines/${LOWER}`), 200, { routine: expected }, 'Lower after "Update Routine"');
        const others = KG.routines.filter((routine) => routine.id !== LOWER);
        for (const routine of others) assertJson(await get(fake, `/v1/routines/${routine.id}`), 200, { routine }, `${routine.title} unchanged`);
      });
    });
  }

  test('structure "keep" is the default: a structurally different workout leaves the structure as it was', T, async () => {
    await withFake({}, async (fake) => {
      await fake.control.logWorkout({
        routineId: LOWER, startTime: '2026-11-20T10:00:00+00:00', endTime: '2026-11-20T11:00:00+00:00', exercises: clone(LOWER_RESTRUCTURED), updateRoutineValues: false,
      });
      assertJson(await get(fake, `/v1/routines/${LOWER}`), 200, { routine: kgRoutine(LOWER) });
    });
  });

  test('a workout without a routine has routine_id null and changes no routine', T, async () => {
    await withFake({}, async (fake) => {
      const exercises = [workoutExercise(0, '79D0BB3A', null, [['normal', 60, 10], ['normal', 60, 9]])];
      await fake.control.logWorkout({ startTime: '2026-11-20T09:00:00+00:00', endTime: '2026-11-20T09:20:00+00:00', exercises: clone(exercises) });
      const [workout] = parse(await get(fake, '/v1/workouts')).workouts;
      assert.equal(workout.start_time, '2026-11-20T09:00:00+00:00');
      assert.equal(workout.routine_id, null);
      assert.deepStrictEqual(workout.exercises, exercises);
      assert.deepStrictEqual([workout.created_at, workout.updated_at, workout.description, workout.media], [NOW, NOW, '', []]);
      assertJson(await get(fake, '/v1/routines'), 200, fxBody('user-kg/routines-page-1.json'));
    });
  });
});

describe('control.editWorkout and control.deleteWorkout (DESIGN 12.1)', () => {
  test('editWorkout: the amended workout gets a new updated_at and is the only event for that workout', T, async () => {
    await withFake({}, async (fake, clock) => {
      moveClockTo(clock, '2026-11-20T12:05:00.000Z');
      const original = kgWorkout(UPPER_1111);
      assert.equal(original.exercises[0].sets[1].weight_kg, 60);
      await fake.control.editWorkout(UPPER_1111, (workout) => {
        workout.title = 'Upper (weights corrected)';
        workout.exercises[0].sets[1].weight_kg = 62.5;
        return workout;
      });
      const expected = clone(original);
      expected.title = 'Upper (weights corrected)';
      expected.exercises[0].sets[1].weight_kg = 62.5;
      expected.updated_at = '2026-11-20T12:05:00.000Z';
      assertJson(await get(fake, `/v1/workouts/${UPPER_1111}`), 200, expected, 'by id');
      const recent = await get(fake, target('/v1/workouts/events', { page: '1', pageSize: '10', since: '2026-11-20T12:00:00Z' }));
      assertJson(recent, 200, { page: 1, page_count: 1, events: [{ type: 'updated', workout: expected }] }, 'events since 12:00');
      const feed = await listAll(fake, 'workouts/events', 'events', 10);
      assert.equal(feed.length, 29);
      assert.deepStrictEqual(feed[0], { type: 'updated', workout: expected });
      assert.equal(feed.filter((event) => event.type === 'updated' && event.workout.id === UPPER_1111).length, 1);
      const workouts = KG.workouts.map((workout) => (workout.id === UPPER_1111 ? expected : workout));
      assertJson(await get(fake, '/v1/workouts'), 200, pageOf(workouts, 1, 10, 'workouts'), 'list keeps its start_time position');
      assertJson(await get(fake, '/v1/workouts/count'), 200, { workout_count: 28 });
    });
  });

  test('deleteWorkout: 404 by id, gone from lists, count and history, and only a deleted event remains', T, async () => {
    await withFake({}, async (fake, clock) => {
      moveClockTo(clock, '2026-11-20T12:10:00.000Z');
      await fake.control.deleteWorkout(UPPER_1111);
      assertEmpty(await get(fake, `/v1/workouts/${UPPER_1111}`), 404, 'by id');
      const remaining = KG.workouts.filter((workout) => workout.id !== UPPER_1111);
      for (const page of [1, 2, 3]) {
        assertJson(await get(fake, target('/v1/workouts', { page: String(page), pageSize: '10' })), 200, pageOf(remaining, page, 10, 'workouts'), `page ${page}`);
      }
      assertJson(await get(fake, '/v1/workouts/count'), 200, { workout_count: 27 });
      const deleted = { type: 'deleted', id: UPPER_1111, deleted_at: '2026-11-20T12:10:00.000Z' };
      const recent = await get(fake, target('/v1/workouts/events', { page: '1', pageSize: '10', since: '2026-11-20T12:00:00Z' }));
      assertJson(recent, 200, { page: 1, page_count: 1, events: [deleted] }, 'events since 12:00');
      const feed = await listAll(fake, 'workouts/events', 'events', 10);
      assert.equal(feed.some((event) => event.type === 'updated' && event.workout.id === UPPER_1111), false);
      assert.deepStrictEqual(feed.filter((event) => event.type === 'deleted' && event.id === UPPER_1111), [deleted]);
      const bench = parse(await get(fake, '/v1/exercise_history/79D0BB3A')).exercise_history;
      assert.equal(bench.some((entry) => entry.workout_id === UPPER_1111), false);
      assert.equal(bench.length, historyOf(KG.workouts, '79D0BB3A').exercise_history.length - 4);
    });
  });
});

const appShape = (routine) => routine.exercises.map((exercise) => [
  exercise.exercise_template_id, exercise.superset_id, exercise.rest_seconds, exercise.sets.map((set) => [set.type, set.weight_kg]),
]);

describe('control: changes made in the Hevy app (DESIGN 12.1, PLATFORM-FACTS 4.4)', () => {
  test('webEditorSave: routine note to null, exercise notes dropped, ranges dropped; templates, supersets, rest, set types and weights kept', T, async () => {
    await withFake({ variants: { routineNoteReadable: true } }, async (fake) => {
      const request = routineRequest(STATE_A, { folderId: PLANNER_FOLDER, notes: 'Routine note before the web editor' });
      const res = await send(fake, 'POST', '/v1/routines', { body: request });
      assert.equal(res.status, 201, res.text);
      const { id } = parse(res).routine;
      const before = parse(await get(fake, `/v1/routines/${id}`)).routine;
      assert.equal(before.notes, 'Routine note before the web editor');
      await fake.control.webEditorSave(id);
      const after = parse(await get(fake, `/v1/routines/${id}`)).routine;
      assert.ok(Object.hasOwn(after, 'notes'), 'the readable variant still carries notes');
      assert.equal(after.notes, null, 'the routine note becomes null');
      assert.deepStrictEqual(after.exercises.map((exercise) => exercise.notes), after.exercises.map(() => null));
      for (const exercise of after.exercises) {
        for (const set of exercise.sets) assert.equal(Object.hasOwn(set, 'rep_range'), false, `${exercise.title} set ${set.index}`);
      }
      assert.deepStrictEqual(appShape(after), appShape(before));
    });
  });

  test('webEditorSave with repRangeMode keeps the ranges and still drops the notes', T, async () => {
    await withFake({}, async (fake) => {
      const res = await send(fake, 'POST', '/v1/routines', { body: routineRequest(STATE_A, { folderId: PLANNER_FOLDER, notes: 'n' }) });
      assert.equal(res.status, 201, res.text);
      const { id } = parse(res).routine;
      await fake.control.webEditorSave(id, { repRangeMode: true });
      const after = parse(await get(fake, `/v1/routines/${id}`)).routine;
      assert.deepStrictEqual(after.exercises.map((exercise) => exercise.notes), after.exercises.map(() => null));
      const ranges = (routine) => routine.exercises.map((exercise) => exercise.sets.map((set) => set.rep_range ?? null));
      assert.deepStrictEqual(ranges(after), ranges(STATE_A));
      assert.deepStrictEqual(appShape(after), appShape(STATE_A));
    });
  });

  test('deleteRoutine: GET answers 404 "Routine not found", lists omit it and a PUT gets the 404 for an unknown routine', T, async () => {
    await withFake({}, async (fake) => {
      await fake.control.deleteRoutine(LOWER);
      assertJson(await get(fake, `/v1/routines/${LOWER}`), 404, ROUTINE_NOT_FOUND, 'GET');
      assertJson(await get(fake, '/v1/routines'), 200, { page: 1, page_count: 1, routines: KG.routines.filter((routine) => routine.id !== LOWER) }, 'list');
      assertJson(await send(fake, 'PUT', `/v1/routines/${LOWER}`, { body: routineRequest(kgRoutine(LOWER), { notes: 'n' }) }), 404, PUT_NOT_FOUND, 'PUT');
    });
  });

  test('deleteFolder: GET by id answers 404 {"error": "Routine folder not found"}, the list omits it and later folders move up', T, async () => {
    await withFake({}, async (fake) => {
      await fake.control.deleteFolder(MOBILITY_FOLDER);
      assertJson(await get(fake, `/v1/routine_folders/${MOBILITY_FOLDER}`), 404, FOLDER_NOT_FOUND, 'GET the deleted folder (H-RT-8)');
      const [planner, , archive] = KG.folders;
      assertJson(await get(fake, '/v1/routine_folders'), 200, { page: 1, page_count: 1, routine_folders: [planner, { ...archive, index: 1 }] }, 'list');
      assertJson(await get(fake, `/v1/routine_folders/${ARCHIVE_FOLDER}`), 200, { ...archive, index: 1 }, 'Archive by id, one place up');
      await assert.rejects(async () => fake.control.deleteFolder(MOBILITY_FOLDER), 'a folder already deleted');
    });
  });
});

describe('control: account changes (DESIGN 12.1)', () => {
  test('setPro switches is_pro in GET /v1/user/info', T, async () => {
    await withFake({}, async (fake) => {
      await fake.control.setPro(false);
      assertJson(await get(fake, '/v1/user/info'), 200, { data: { ...KG.userInfo.data, is_pro: false } }, 'free');
      await fake.control.setPro(true);
      assertJson(await get(fake, '/v1/user/info'), 200, KG.userInfo, 'Pro again');
    });
  });

  test('revokeKey makes the key fail; setKey installs a new one and only that one works', T, async () => {
    await withFake({}, async (fake) => {
      await fake.control.revokeKey();
      assertInvalidKey(await get(fake, '/v1/user/info'), 'revoked key');
      await fake.control.setKey(SECOND_KEY);
      assertJson(await get(fake, '/v1/user/info', { key: SECOND_KEY }), 200, KG.userInfo, 'new key');
      assertInvalidKey(await get(fake, '/v1/user/info', { key: TEST_KEY }), 'old key');
      await fake.control.setKey(TEST_KEY);
      assertJson(await get(fake, '/v1/user/info', { key: TEST_KEY }), 200, KG.userInfo, 'key set back');
      assertInvalidKey(await get(fake, '/v1/user/info', { key: SECOND_KEY }), 'replaced key');
    });
  });
});

describe('control.snapshot (DESIGN 12.1)', () => {
  test('a deep copy: equal while nothing changes, unaffected by changes to the copy, different after a write', T, async () => {
    await withFake({}, async (fake) => {
      const first = await fake.control.snapshot();
      const second = await fake.control.snapshot();
      assert.notEqual(first, second);
      assert.deepStrictEqual(first, second);
      vandalize(first);
      assertJson(await get(fake, '/v1/routines'), 200, fxBody('user-kg/routines-page-1.json'));
      assertJson(await get(fake, '/v1/routine_folders'), 200, fxBody('user-kg/routine-folders-page-1.json'));
      assertJson(await get(fake, '/v1/workouts'), 200, pageOf(KG.workouts, 1, 10, 'workouts'));
      assert.deepStrictEqual(await fake.control.snapshot(), second);
      const res = await send(fake, 'POST', '/v1/routine_folders', { body: { routine_folder: { title: 'Snapshot probe folder' } } });
      assert.equal(res.status, 201, res.text);
      const third = await fake.control.snapshot();
      assert.notDeepStrictEqual(third, second);
      assert.ok(containsString(third, 'Snapshot probe folder'));
      assert.equal(containsString(second, 'Snapshot probe folder'), false);
    });
  });
});

describe('recorded requests (DESIGN 12.1 RecordedRequest)', () => {
  test('method, path, decoded query, body and clock time; the api-key only as "present" or "absent"', T, async () => {
    await withFake({}, async (fake, clock) => {
      assert.equal(fake.requests.length, 0);
      await get(fake, target('/v1/workouts', { page: '1', pageSize: '10' }));
      clock.advance(1000);
      await get(fake, '/v1/user/info', { key: null });
      clock.advance(1000);
      await get(fake, '/v1/user/info', { key: WRONG_KEY });
      clock.advance(1000);
      const folderBody = { routine_folder: { title: 'Recorded folder' } };
      await send(fake, 'POST', '/v1/routine_folders', { body: folderBody });
      clock.advance(1000);
      await get(fake, target('/v1/workouts/events', { page: '1', pageSize: '10', since: '2026-11-01T00:00:00Z' }));

      const records = fake.requests;
      assert.equal(records.length, 5);
      const expected = [
        ['GET', '/v1/workouts', { page: '1', pageSize: '10' }, '2026-11-20T12:00:00.000Z', 'present'],
        ['GET', '/v1/user/info', {}, '2026-11-20T12:00:01.000Z', 'absent'],
        ['GET', '/v1/user/info', {}, '2026-11-20T12:00:02.000Z', 'present'],
        ['POST', '/v1/routine_folders', {}, '2026-11-20T12:00:03.000Z', 'present'],
        ['GET', '/v1/workouts/events', { page: '1', pageSize: '10', since: '2026-11-01T00:00:00Z' }, '2026-11-20T12:00:04.000Z', 'present'],
      ];
      expected.forEach(([method, pathname, query, at, keyState], i) => {
        const record = records[i];
        assert.deepStrictEqual([record.method, record.path, { ...record.query }, record.at], [method, pathname, query, at], `request ${i}`);
        const leaves = stringLeaves({ ...record, body: undefined, query: undefined });
        assert.ok(leaves.includes(keyState), `request ${i}: api-key recorded as ${keyState}`);
        assert.equal(leaves.includes(keyState === 'present' ? 'absent' : 'present'), false, `request ${i}`);
      });
      assert.deepStrictEqual(records[3].body, folderBody);
      const dump = inspect(records, { depth: null, showHidden: true });
      assert.equal(dump.includes(TEST_KEY), false, 'the key is never recorded');
      assert.equal(dump.includes(WRONG_KEY), false, 'a wrong key is never recorded');
    });
  });
});

describe('other seeds', () => {
  test('"user-not-pro": a routine is refused with 403 routine-limit-exceeded exactly when 4 exist, a custom exercise when 7 exist (H-LM-4)', T, async () => {
    await withFake({ seed: 'user-not-pro' }, async (fake) => {
      assertJson(await get(fake, '/v1/user/info'), 200, fxBody('user-not-pro/user-info.json'));
      let refusedRoutine = false;
      for (let attempt = 1; attempt <= 6 && !refusedRoutine; attempt += 1) {
        const before = (await listAll(fake, 'routines', 'routines', 10)).length;
        const res = await send(fake, 'POST', '/v1/routines', { body: smallRoutine(`Free routine ${attempt}`) });
        if (before < 4) {
          assert.equal(res.status, 201, `routine ${attempt} with ${before} stored: ${res.text}`);
        } else {
          assert.equal(res.status, 403, `routine ${attempt} with ${before} stored: ${res.text}`);
          assert.equal(parse(res).error, 'routine-limit-exceeded');
          assert.equal((await listAll(fake, 'routines', 'routines', 10)).length, before);
          refusedRoutine = true;
        }
      }
      assert.ok(refusedRoutine, 'the cap was reached within 6 attempts');

      let refusedExercise = false;
      for (let attempt = 1; attempt <= 9 && !refusedExercise; attempt += 1) {
        const customs = (await listAll(fake, 'exercise_templates', 'exercise_templates', 100)).filter((template) => template.is_custom).length;
        const res = await send(fake, 'POST', '/v1/exercise_templates', { body: customExercise(`Free custom ${attempt}`) });
        if (customs < 7) {
          assert.equal(res.status, 200, `custom exercise ${attempt} with ${customs} stored: ${res.text}`);
        } else {
          assert.equal(res.status, 403, `custom exercise ${attempt} with ${customs} stored: ${res.text}`);
          assert.equal(parse(res).error, 'exceeds-custom-exercise-limit');
          refusedExercise = true;
        }
      }
      assert.ok(refusedExercise, 'the cap was reached within 9 attempts');
    });
  });

  test('"empty": every list is empty with page_count 0 and the count is 0 (fixture README assumed shape 7)', T, async () => {
    await withFake({ seed: 'empty' }, async (fake) => {
      const lists = [
        ['/v1/workouts', 'workouts'], ['/v1/workouts/events', 'events'], ['/v1/routines', 'routines'],
        ['/v1/routine_folders', 'routine_folders'], ['/v1/body_measurements', 'body_measurements'],
      ];
      for (const [pathname, key] of lists) assertJson(await get(fake, pathname), 200, { page: 1, page_count: 0, [key]: [] }, pathname);
      assertJson(await get(fake, '/v1/workouts/count'), 200, { workout_count: 0 });
      const info = await get(fake, '/v1/user/info');
      assert.equal(info.status, 200);
      assert.equal(info.type, JSON_TYPE);
      const { data } = parse(info);
      assert.ok(['kg', 'lbs'].includes(data.weight_unit), data.weight_unit);
      assert.equal(typeof data.is_pro, 'boolean');
    });
  });
});

const isInside = (root, candidate) => {
  const relative = path.relative(root, candidate);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
};

function restoreVariable(name, value) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

const SCRUBBED = ['GYM_PLANNER_STATE_DIR', 'HEVY_API_KEY', 'HEVY_BASE_URL'];

const scrubbedOutsideValues = () => ({
  GYM_PLANNER_STATE_DIR: path.join(os.tmpdir(), 'gym-planner-fake-hevy-test-previous-value'),
  HEVY_API_KEY: SENTINEL_KEY,
  HEVY_BASE_URL: 'http://127.0.0.1:9/sentinel-base-url',
});

function assertProcessEnv(expected, label) {
  for (const [name, value] of Object.entries(expected)) assert.equal(process.env[name], value, `${label}: ${name}`);
}

function keyFromSecretsFile(text) {
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    const assigned = /^(?:export\s+)?HEVY_API_KEY\s*=\s*(.*)$/.exec(line);
    if (assigned) return assigned[1].replace(/^(['"])(.*)\1$/, '$2');
    if (/^[A-Za-z0-9-]{20,200}$/.test(line)) return line;
  }
  return null;
}

describe('harness helpers: the properties DESIGN 4.2 and 13 require (export names from test/fake-hevy/README.md)', () => {
  test('makeTempState: a fresh folder outside the repository, GYM_PLANNER_STATE_DIR set to it, removed and restored by cleanup', T, async () => {
    const { makeTempState } = await import('../helpers/temp-state.mjs');
    const saved = process.env.GYM_PLANNER_STATE_DIR;
    const previous = path.join(os.tmpdir(), 'gym-planner-fake-hevy-test-previous-value');
    process.env.GYM_PLANNER_STATE_DIR = previous;
    const states = [];
    try {
      const first = makeTempState({ label: 'fake-hevy-test' });
      states.push(first);
      assert.equal(process.env.GYM_PLANNER_STATE_DIR, first.dir);
      assert.ok(fs.statSync(first.dir).isDirectory());
      assert.equal(isInside(fs.realpathSync(path.resolve(TEST_ROOT, '..')), fs.realpathSync(first.dir)), false, 'outside the repository');
      assert.ok(isInside(fs.realpathSync(os.tmpdir()), fs.realpathSync(first.dir)), 'under the OS temp folder');
      first.cleanup();
      assert.equal(fs.existsSync(first.dir), false, 'cleanup removes the folder');
      assert.equal(process.env.GYM_PLANNER_STATE_DIR, previous, 'cleanup restores the variable');

      const second = makeTempState({ label: 'fake-hevy-test' });
      states.push(second);
      assert.notEqual(second.dir, first.dir);
      second.cleanup();
      assert.equal(fs.existsSync(second.dir), false);
    } finally {
      for (const state of states) {
        if (fs.existsSync(state.dir)) state.cleanup();
      }
      restoreVariable('GYM_PLANNER_STATE_DIR', saved);
    }
  });

  test('buildChildEnv starts from an empty environment: the state folder, the fake URL and only a test key that is passed', T, async () => {
    const { makeTempState } = await import('../helpers/temp-state.mjs');
    const { buildChildEnv } = await import('../helpers/run-cli.mjs');
    const saved = {
      GYM_PLANNER_STATE_DIR: process.env.GYM_PLANNER_STATE_DIR,
      HEVY_API_KEY: process.env.HEVY_API_KEY,
      HEVY_BASE_URL: process.env.HEVY_BASE_URL,
      [SENTINEL_VARIABLE]: process.env[SENTINEL_VARIABLE],
    };
    const state = makeTempState({ label: 'fake-hevy-test-env' });
    try {
      process.env.HEVY_API_KEY = SENTINEL_KEY;
      process.env[SENTINEL_VARIABLE] = 'inherited';
      const fakeUrl = 'http://127.0.0.1:4010';
      const env = buildChildEnv({ state, fake: { url: fakeUrl } });
      assert.equal(env.GYM_PLANNER_STATE_DIR, state.dir);
      assert.equal(env.HEVY_BASE_URL, fakeUrl);
      assert.equal(Object.hasOwn(env, 'HEVY_API_KEY'), false, "this process's HEVY_API_KEY is not passed on");
      assert.equal(Object.hasOwn(env, SENTINEL_VARIABLE), false, "this process's other variables are not passed on");
      assert.equal(buildChildEnv({ state, fake: { url: fakeUrl }, key: TEST_KEY }).HEVY_API_KEY, TEST_KEY);
      assert.throws(() => buildChildEnv({ fake: { url: fakeUrl } }), Error, 'no child without a temporary state folder');
    } finally {
      state.cleanup();
      for (const [name, value] of Object.entries(saved)) restoreVariable(name, value);
    }
  });

  test('while a state is active this process has GYM_PLANNER_STATE_DIR set to it and no HEVY_API_KEY or HEVY_BASE_URL; cleanup restores all three (README, DESIGN 4.2)', T, async () => {
    const { makeTempState } = await import('../helpers/temp-state.mjs');
    const saved = Object.fromEntries(SCRUBBED.map((name) => [name, process.env[name]]));
    const outside = scrubbedOutsideValues();
    Object.assign(process.env, outside);
    let state = null;
    try {
      state = makeTempState({ label: 'fake-hevy-test-scrub' });
      assertProcessEnv({ GYM_PLANNER_STATE_DIR: state.dir, HEVY_API_KEY: undefined, HEVY_BASE_URL: undefined }, 'while active');
      state.cleanup();
      assert.equal(fs.existsSync(state.dir), false, 'the folder is gone');
      assertProcessEnv(outside, 'after cleanup');
    } finally {
      if (state && fs.existsSync(state.dir)) state.cleanup();
      for (const [name, value] of Object.entries(saved)) restoreVariable(name, value);
    }
  });

  test('nested states: the newest active state owns the variables; cleanups in order and out of order restore the outer values only at the end', T, async () => {
    const { makeTempState } = await import('../helpers/temp-state.mjs');
    const saved = Object.fromEntries(SCRUBBED.map((name) => [name, process.env[name]]));
    const outside = scrubbedOutsideValues();
    Object.assign(process.env, outside);
    const states = [];
    const make = (label) => {
      const state = makeTempState({ label });
      states.push(state);
      return state;
    };
    const scrubbedFor = (state) => ({ GYM_PLANNER_STATE_DIR: state.dir, HEVY_API_KEY: undefined, HEVY_BASE_URL: undefined });
    try {
      const outer = make('fake-hevy-test-outer');
      const inner = make('fake-hevy-test-inner');
      assertProcessEnv(scrubbedFor(inner), 'both active');
      inner.cleanup();
      assertProcessEnv(scrubbedFor(outer), 'inner cleaned up');
      assert.equal(fs.existsSync(inner.dir), false);
      assert.ok(fs.existsSync(outer.dir), 'the outer folder stays');
      outer.cleanup();
      assertProcessEnv(outside, 'both cleaned up in order');

      const first = make('fake-hevy-test-first');
      const second = make('fake-hevy-test-second');
      first.cleanup();
      assertProcessEnv(scrubbedFor(second), 'the older state cleaned up first: the newer one is still active');
      assert.equal(fs.existsSync(first.dir), false);
      assert.ok(fs.existsSync(second.dir));
      second.cleanup();
      assertProcessEnv(outside, 'both cleaned up out of order');
    } finally {
      for (const state of states) if (fs.existsSync(state.dir)) state.cleanup();
      for (const [name, value] of Object.entries(saved)) restoreVariable(name, value);
    }
  });

  test('setProcessEnv false leaves this process\'s environment alone; env still names the folder for a child', T, async () => {
    const { makeTempState } = await import('../helpers/temp-state.mjs');
    const saved = Object.fromEntries(SCRUBBED.map((name) => [name, process.env[name]]));
    const outside = scrubbedOutsideValues();
    Object.assign(process.env, outside);
    let state = null;
    try {
      state = makeTempState({ label: 'fake-hevy-test-no-env', setProcessEnv: false });
      assertProcessEnv(outside, 'while active');
      assert.equal(state.env.GYM_PLANNER_STATE_DIR, state.dir);
      state.cleanup();
      assert.equal(fs.existsSync(state.dir), false);
      assertProcessEnv(outside, 'after cleanup');
    } finally {
      if (state && fs.existsSync(state.dir)) state.cleanup();
      for (const [name, value] of Object.entries(saved)) restoreVariable(name, value);
    }
  });

  test('paths as statePaths relocates them; resolve refuses paths outside the folder; JSON files are UTF-8 with 2-space indents and a final LF; writeInbox returns the flag value', T, async () => {
    const { makeTempState } = await import('../helpers/temp-state.mjs');
    const state = makeTempState({ label: 'fake-hevy-test-files', setProcessEnv: false });
    try {
      assert.equal(fs.realpathSync(state.paths.root), fs.realpathSync(REPO_ROOT), 'root stays the repository (DESIGN 4.1)');
      const relocated = {
        plans: ['plans'], inbox: ['plans', '_inbox'], cache: ['.cache'], secrets: ['.secrets'], tmp: ['.tmp'],
      };
      for (const [name, parts] of Object.entries(relocated)) assert.equal(state.paths[name], path.join(state.dir, ...parts), `paths.${name}`);

      assert.equal(state.resolve('plans/profile.json'), path.join(state.dir, 'plans', 'profile.json'));
      const escapes = ['../outside.json', '../../outside.json', 'plans/../../outside.json', path.join(path.parse(state.dir).root, 'outside.json')];
      for (const relPath of escapes) assert.throws(() => state.resolve(relPath), Error, `resolve(${relPath})`);
      assert.throws(() => state.writeFile('../escape-from-state.json', { escaped: true }), Error, 'writeFile outside the folder');
      assert.equal(fs.existsSync(path.join(state.dir, '..', 'escape-from-state.json')), false, 'nothing written outside');

      const profile = { name: 'Caf\u00e9 plan', days: [1, 3] };
      state.writeFile('plans/profile.json', profile);
      const text = '{\n  "name": "Caf\u00e9 plan",\n  "days": [\n    1,\n    3\n  ]\n}\n';
      assert.equal(state.readText('plans/profile.json'), text);
      assert.ok(fs.readFileSync(path.join(state.dir, 'plans', 'profile.json')).equals(Buffer.from(text, 'utf8')), 'UTF-8 bytes');
      assert.deepStrictEqual(state.readJson('plans/profile.json'), profile);
      assert.equal(state.exists('plans/profile.json'), true);
      assert.equal(state.exists('plans/missing.json'), false);

      const flag = state.writeInbox('answers.json', { schema: 'answers/1' });
      assert.equal(flag, 'plans/_inbox/answers.json', 'the value for a --answers flag');
      assert.equal(fs.readFileSync(path.join(state.paths.inbox, 'answers.json'), 'utf8'), '{\n  "schema": "answers/1"\n}\n');
      assert.deepStrictEqual(state.readJson(flag), { schema: 'answers/1' });
    } finally {
      state.cleanup();
    }
  });

  test('writeKeyFile writes .secrets/hevy.env in a form DESIGN 4.2\'s loadKey reads, with mode 0600', T, async () => {
    const { makeTempState } = await import('../helpers/temp-state.mjs');
    const state = makeTempState({ label: 'fake-hevy-test-key', setProcessEnv: false });
    try {
      state.writeKeyFile(TEST_KEY);
      const file = path.join(state.paths.secrets, 'hevy.env');
      assert.equal(keyFromSecretsFile(fs.readFileSync(file, 'utf8')), TEST_KEY);
      if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600, 'mode 0600');
    } finally {
      state.cleanup();
    }
  });

  test('listFiles and fileHashes: every file under the folder or a subfolder, and a value that changes exactly when the bytes do', T, async () => {
    const { makeTempState } = await import('../helpers/temp-state.mjs');
    const state = makeTempState({ label: 'fake-hevy-test-hashes', setProcessEnv: false });
    try {
      assert.deepStrictEqual(state.listFiles(), [], 'a fresh folder holds no files');
      state.writeFile('plans/a.json', { same: true });
      state.writeFile('plans/_inbox/b.json', { same: true });
      state.writeFile('.cache/hevy/c.json', { other: 1 });
      const written = ['plans/a.json', 'plans/_inbox/b.json', '.cache/hevy/c.json'].map((rel) => path.join(state.dir, ...rel.split('/')));
      const files = state.listFiles();
      assert.deepStrictEqual(files.map((file) => state.resolve(file)).sort(), [...written].sort(), 'files only, no folders');
      const named = (hashes, list, name) => hashes[list.find((file) => file.endsWith(name))];
      const before = state.fileHashes();
      assert.deepStrictEqual(Object.keys(before).sort(), [...files].sort());
      assert.equal(named(before, files, 'a.json'), named(before, files, 'b.json'), 'the same bytes give the same value');
      assert.notEqual(named(before, files, 'a.json'), named(before, files, 'c.json'));
      assert.deepStrictEqual(state.fileHashes(), before, 'stable while nothing changes');

      state.writeFile('.cache/hevy/c.json', { other: 2 });
      const after = state.fileHashes();
      assert.deepStrictEqual(Object.keys(after).sort(), Object.keys(before).sort());
      for (const file of files) {
        assert.equal(after[file] === before[file], !file.endsWith('c.json'), `${file} changed only if its bytes did`);
      }

      const plans = state.listFiles('plans');
      assert.deepStrictEqual(plans.map((file) => path.basename(file)).sort(), ['a.json', 'b.json'], 'listFiles(plans)');
      assert.equal(Object.keys(state.fileHashes('plans')).length, 2, 'fileHashes(plans)');
    } finally {
      state.cleanup();
    }
  });

  test('buildChildEnv: env adds variables and a null removes one; noStateDir leaves the folder out; on Windows only SystemRoot, windir and ComSpec are copied', T, async () => {
    const { makeTempState } = await import('../helpers/temp-state.mjs');
    const { buildChildEnv } = await import('../helpers/run-cli.mjs');
    const state = makeTempState({ label: 'fake-hevy-test-env-options', setProcessEnv: false });
    const windowsNames = ['SystemRoot', 'windir', 'ComSpec'];
    const saved = Object.fromEntries(windowsNames.map((name) => [name, process.env[name]]));
    try {
      const fake = { url: 'http://127.0.0.1:4010' };
      const env = buildChildEnv({ state, fake, env: { EXTRA_SETTING: 'on', TZ: null } });
      assert.equal(env.EXTRA_SETTING, 'on');
      assert.equal(Object.hasOwn(env, 'TZ'), false, 'a null value removes TZ');
      assert.equal(buildChildEnv({ state, fake, key: '' }).HEVY_API_KEY, '', 'a blank key string is passed as given');
      assert.equal(buildChildEnv({ state, fake: { url: 'http://localhost:4010' } }).HEVY_BASE_URL, 'http://localhost:4010');
      const bare = buildChildEnv({ noStateDir: true, fake, key: TEST_KEY });
      assert.equal(Object.hasOwn(bare, 'GYM_PLANNER_STATE_DIR'), false, 'noStateDir');
      assert.deepStrictEqual([bare.HEVY_BASE_URL, bare.HEVY_API_KEY], [fake.url, TEST_KEY]);

      if (process.platform === 'win32') {
        const copied = buildChildEnv({ state, fake });
        for (const name of windowsNames) {
          const own = Object.keys(process.env).find((key) => key.toUpperCase() === name.toUpperCase());
          if (own === undefined) continue;
          const child = Object.keys(copied).find((key) => key.toUpperCase() === name.toUpperCase());
          assert.equal(copied[child], process.env[own], `${name} copied on Windows`);
        }
      } else {
        for (const name of windowsNames) process.env[name] = `C:\\sentinel-${name}`;
        const copied = buildChildEnv({ state, fake });
        assert.deepStrictEqual(Object.keys(copied).sort(), ['GYM_PLANNER_STATE_DIR', 'HEVY_BASE_URL', 'TZ'], 'exactly these variables off Windows');
      }
    } finally {
      for (const [name, value] of Object.entries(saved)) restoreVariable(name, value);
      state.cleanup();
    }
  });

  test('buildChildEnv refuses with a TypeError: env naming a variable that state, fake or key own (any letter case), a fake that is not loopback http with a port, noStateDir without the fake and a non-blank key', T, async () => {
    const { makeTempState } = await import('../helpers/temp-state.mjs');
    const { buildChildEnv } = await import('../helpers/run-cli.mjs');
    const state = makeTempState({ label: 'fake-hevy-test-env-refusals', setProcessEnv: false });
    try {
      const fake = { url: 'http://127.0.0.1:4010' };
      const refused = [
        ['env HEVY_API_KEY', { state, fake, env: { HEVY_API_KEY: TEST_KEY } }],
        ['env HEVY_API_KEY null', { state, fake, key: TEST_KEY, env: { HEVY_API_KEY: null } }],
        ['env hevy_base_url', { state, fake, env: { hevy_base_url: 'http://127.0.0.1:4011' } }],
        ['env Gym_Planner_State_Dir', { state, fake, env: { Gym_Planner_State_Dir: state.dir } }],
        ['the real host', { state, fake: { url: 'https://api.hevyapp.com' } }],
        ['another host on http', { state, fake: { url: 'http://api.hevyapp.com:80' } }],
        ['https to loopback', { state, fake: { url: 'https://127.0.0.1:4010' } }],
        ['loopback without a port', { state, fake: { url: 'http://127.0.0.1' } }],
        ['a fake without a URL', { state, fake: {} }],
        ['noStateDir without a key', { noStateDir: true, fake }],
        ['noStateDir with a blank key', { noStateDir: true, fake, key: '   ' }],
        ['noStateDir without the fake', { noStateDir: true, key: TEST_KEY }],
        ['no state', { fake, key: TEST_KEY }],
      ];
      for (const [label, opts] of refused) assert.throws(() => buildChildEnv(opts), TypeError, label);
    } finally {
      state.cleanup();
    }
  });
});

const CLI_STUB_SOURCE = [
  'const mode = process.argv[2];',
  'const chunks = [];',
  'for await (const chunk of process.stdin) chunks.push(chunk);',
  'const write = (stream, text) => new Promise((resolve) => stream.write(text, resolve));',
  "if (mode === 'sleep') {",
  '  setInterval(() => {}, 1000);',
  '  await new Promise(() => {});',
  '}',
  "if (mode === 'report') {",
  '  const report = { argv1: process.argv[1], args: process.argv.slice(2), cwd: process.cwd(),',
  "    stdin: Buffer.concat(chunks).toString('utf8'), env: { ...process.env } };",
  "  await write(process.stdout, JSON.stringify(report) + '\\n');",
  "  await write(process.stderr, 'stub stderr \\u2713 Gr\\u00f6\\u00dfe\\n');",
  '  process.exit(0);',
  '}',
  "if (mode === 'exit-3') { await write(process.stdout, '{\"ok\":false}\\n'); process.exit(3); }",
  "if (mode === 'not-json') { await write(process.stdout, 'plain text, not JSON\\n'); process.exit(0); }",
  "if (mode === 'two-docs') { await write(process.stdout, '{\"a\":1}\\n{\"b\":2}\\n'); process.exit(0); }",
  "if (mode === 'touch') { const { writeFileSync } = await import('node:fs'); writeFileSync(process.argv[3], 'ran'); process.exit(0); }",
  "await write(process.stderr, 'unknown stub mode\\n');",
  'process.exit(9);',
  '',
].join('\n');

const realDir = (dir) => fs.realpathSync(dir);

describe('runCli (test/helpers/run-cli.mjs) with a stand-in CLI preloaded through NODE_OPTIONS (engine/cli.mjs is never loaded)', () => {
  let runCli;
  let state;
  let nodeOptions;
  before(async () => {
    ({ runCli } = await import('../helpers/run-cli.mjs'));
    const { makeTempState } = await import('../helpers/temp-state.mjs');
    state = makeTempState({ label: 'fake-hevy-test-run-cli', setProcessEnv: false });
    const stub = path.join(state.dir, 'stub', 'cli-stub.mjs');
    fs.mkdirSync(path.dirname(stub), { recursive: true });
    fs.writeFileSync(stub, CLI_STUB_SOURCE, 'utf8');
    nodeOptions = `--import=${pathToFileURL(stub).href}`;
  }, T);
  after(() => state?.cleanup(), T);

  const assertRepoCli = (report, label) => {
    assert.equal(path.basename(report.argv1), 'cli.mjs', label);
    assert.equal(realDir(path.dirname(report.argv1)), realDir(path.join(REPO_ROOT, 'engine')), `${label}: the repository's engine/cli.mjs`);
  };

  test('runs node engine/cli.mjs <args> from the repository root with no shell; args, json, stdout, stderr and the exit code come back', T, async () => {
    const args = ['report', 'two words', '$HOME', '*', 'a;b', '"quoted"', '%PATH%', 'caf\u00e9'];
    const result = await runCli(args, { state, env: { NODE_OPTIONS: nodeOptions } });
    assert.equal(result.timedOut, false);
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.signal, null);
    assert.deepStrictEqual(result.args, args);
    assert.ok(result.json, `stdout is one JSON document: ${result.stdout.slice(0, 200)}`);
    assert.deepStrictEqual(result.json, JSON.parse(result.stdout));
    assert.deepStrictEqual(result.json.args, args, 'every argument arrives verbatim: no shell');
    assert.equal(result.stderr, 'stub stderr \u2713 Gr\u00f6\u00dfe\n');
    assert.equal(realDir(result.json.cwd), realDir(REPO_ROOT), 'the default working directory is the repository root');
    assertRepoCli(result.json, 'from the repository root');
    assert.equal(result.json.stdin, '', 'no input: empty stdin');
  });

  test('from another working directory it still runs the repository\'s engine/cli.mjs', T, async () => {
    const result = await runCli(['report'], { state, env: { NODE_OPTIONS: nodeOptions }, cwd: state.dir });
    assert.equal(result.code, 0, result.stderr);
    assert.equal(realDir(result.json.cwd), realDir(state.dir));
    assertRepoCli(result.json, 'from the state folder');
  });

  test('the child sees buildChildEnv\'s environment and nothing of this process\'s', T, async () => {
    const saved = { HEVY_API_KEY: process.env.HEVY_API_KEY, [SENTINEL_VARIABLE]: process.env[SENTINEL_VARIABLE] };
    process.env.HEVY_API_KEY = SENTINEL_KEY;
    process.env[SENTINEL_VARIABLE] = 'inherited';
    try {
      const plain = await runCli(['report'], { state, fake: { url: 'http://127.0.0.1:4010' }, env: { NODE_OPTIONS: nodeOptions } });
      const { env } = plain.json;
      assert.equal(env.GYM_PLANNER_STATE_DIR, state.dir);
      assert.equal(env.HEVY_BASE_URL, 'http://127.0.0.1:4010');
      assert.equal(env.TZ, 'UTC');
      assert.equal(Object.hasOwn(env, 'HEVY_API_KEY'), false, 'this process\'s key does not reach the child');
      assert.equal(Object.hasOwn(env, SENTINEL_VARIABLE), false);
      assert.equal(JSON.stringify(env).includes(SENTINEL_KEY), false);

      const keyed = await runCli(['report'], { state, fake: { url: 'http://127.0.0.1:4011' }, key: TEST_KEY, env: { NODE_OPTIONS: nodeOptions, EXTRA_SETTING: 'on', TZ: null } });
      assert.equal(keyed.json.env.HEVY_API_KEY, TEST_KEY, 'the test key when given');
      assert.equal(keyed.json.env.EXTRA_SETTING, 'on');
      assert.equal(Object.hasOwn(keyed.json.env, 'TZ'), false);

      const bare = await runCli(['report'], { noStateDir: true, fake: { url: 'http://127.0.0.1:4012' }, key: TEST_KEY, env: { NODE_OPTIONS: nodeOptions } });
      assert.equal(bare.code, 0, bare.stderr);
      assert.equal(Object.hasOwn(bare.json.env, 'GYM_PLANNER_STATE_DIR'), false, 'noStateDir');
      assert.deepStrictEqual([bare.json.env.HEVY_BASE_URL, bare.json.env.HEVY_API_KEY], ['http://127.0.0.1:4012', TEST_KEY]);

      const unfaked = await runCli(['report'], { state, env: { NODE_OPTIONS: nodeOptions } });
      assert.equal(Object.hasOwn(unfaked.json.env, 'HEVY_BASE_URL'), false, 'no fake, no base URL');
    } finally {
      for (const [name, value] of Object.entries(saved)) restoreVariable(name, value);
    }
  });

  test('input is piped to stdin as UTF-8', T, async () => {
    const input = 'first line\nsecond line \u2713';
    const result = await runCli(['report'], { state, env: { NODE_OPTIONS: nodeOptions }, input });
    assert.equal(result.code, 0, result.stderr);
    assert.equal(result.json.stdin, input);
  });

  test('a non-zero exit code is returned; stdout that is not exactly one JSON document gives json null', T, async () => {
    const failed = await runCli(['exit-3'], { state, env: { NODE_OPTIONS: nodeOptions } });
    assert.deepStrictEqual([failed.code, failed.signal, failed.timedOut, failed.json], [3, null, false, { ok: false }]);
    const text = await runCli(['not-json'], { state, env: { NODE_OPTIONS: nodeOptions } });
    assert.deepStrictEqual([text.code, text.stdout, text.json], [0, 'plain text, not JSON\n', null]);
    const two = await runCli(['two-docs'], { state, env: { NODE_OPTIONS: nodeOptions } });
    assert.deepStrictEqual([two.code, two.json], [0, null]);
  });

  test('a child that outlives timeoutMs is killed and reported as timedOut', T, async () => {
    const started = Date.now();
    const result = await runCli(['sleep'], { state, env: { NODE_OPTIONS: nodeOptions }, timeoutMs: 500 });
    assert.equal(result.timedOut, true);
    assert.notEqual(result.code, 0);
    assert.ok(Date.now() - started < 15_000, 'killed promptly');
  });

  test('each refusal is a TypeError before any child runs: no state, env naming a managed variable, a fake that is not loopback', T, async () => {
    const marker = path.join(state.dir, 'refused-child-ran.txt');
    const refused = [
      ['no state', { env: { NODE_OPTIONS: nodeOptions } }],
      ['env HEVY_API_KEY', { state, env: { NODE_OPTIONS: nodeOptions, HEVY_API_KEY: TEST_KEY } }],
      ['the real host as the fake', { state, fake: { url: 'https://api.hevyapp.com' }, env: { NODE_OPTIONS: nodeOptions } }],
    ];
    for (const [label, opts] of refused) await assert.rejects(async () => runCli(['touch', marker], opts), TypeError, label);
    await delay(500);
    assert.equal(fs.existsSync(marker), false, 'no refused call started a child');
    const control = path.join(state.dir, 'accepted-child-ran.txt');
    assert.equal((await runCli(['touch', control], { state, env: { NODE_OPTIONS: nodeOptions } })).code, 0);
    assert.equal(fs.readFileSync(control, 'utf8'), 'ran', 'the touch mode works when the call is accepted');
  });
});
