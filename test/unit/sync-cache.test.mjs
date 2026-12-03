// Tests for engine/sync/cache.mjs (package S4-04): applyEvents, nextCursor, loadWorkoutCache, syncWorkouts and
// syncBodyWeight. Written from docs/DESIGN.md 4.4, 6d, 7.2, 7.3 and 8.1 change 3, and from
// docs/design/reconciliation-and-sync.md ([SYN] 2.2, 2.3.1, 3, 4.2, 5, E10, E15 and section 7 items 11 and 12).
// Expected values come from those documents and from hand calculation, never from running the implementation.
//
// syncWorkouts and syncBodyWeight take a HevyClient (DESIGN.md 4.3). These tests drive them with a scripted
// in-memory client that implements the documented read methods (getWorkoutEvents, getWorkoutCount, listAll,
// getWorkout, getUserInfo) and nothing else, so a write is impossible and no network is used. Temporary state lives
// under the OS temp folder (test/helpers/temp-state.mjs) and is removed after each test.
//
// Readings of points the design leaves open (each is listed in the package's test report):
// - applyEvents' counts are of the events that survive the per-id dedupe ({updated: 1, deleted: 1, unknown: 1} for
//   E15); an event with an unknown type, no id or an unparsable time counts as `unknown`.
// - The shared cache keeps every workout body whatever its start time (DESIGN.md 8.1 change 3).
// - A full pull stopped by the deadline (a client call that returns `complete: false`) is checkpointed: it saves what
//   was read, synthesises no tombstone, does not move `lastFullPullAt` and reports `complete: false`; the next run
//   finishes the pull. An events feed stopped by the deadline commits nothing (R-09-009: every events page is read
//   before anything is committed): the cache file stays byte-identical and the next run reads the feed again.
// - A feed skipped for more than MAX_EVENT_PAGES pages is replaced by the full pull (DESIGN.md 7.2 "a full pull
//   instead"), which leaves the cursor where a first sync's pull does: the pull's start minus the 7-day overlap.
// - syncBodyWeight's 28-day window is anchored so that "now" and the latest weigh-in agree in these tests.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { canonicalJson, sha256Hex } from '../../engine/util/canonical.mjs';
import { EngineError } from '../../engine/util/errors.mjs';
import { statePaths } from '../../engine/util/fsx.mjs';
import { parseInstant } from '../../engine/util/time.mjs';
import { makeTempState } from '../helpers/temp-state.mjs';
import * as canonicalModule from '../../engine/sync/canonical.mjs';
import * as cacheModule from '../../engine/sync/cache.mjs';

const api = { ...canonicalModule, ...cacheModule };
const { applyEvents, nextCursor, syncWorkouts, syncBodyWeight, loadWorkoutCache, canonWorkout, fingerprint } = api;

const DAY_MS = 86_400_000;
const OVERLAP_MS = 7 * DAY_MS;
const CURSOR_FORMAT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
const READ_METHODS = new Set(['getWorkoutEvents', 'getWorkoutCount', 'listAll', 'getWorkout', 'getUserInfo']);

// SyncParams is not defined by the design beyond the constants of DESIGN.md 7.3 / [SYN 3]; the tests use the
// module's own defaults when it exports them and pass nothing otherwise.
function syncParams() {
  for (const name of ['DEFAULT_SYNC_PARAMS', 'SYNC_PARAMS', 'SYNC_DEFAULTS', 'DEFAULT_PARAMS', 'defaultSyncParams']) {
    const value = cacheModule[name] ?? canonicalModule[name];
    if (typeof value === 'function') return value();
    if (value !== null && typeof value === 'object') return value;
  }
  return undefined;
}
const P = syncParams();

// ---------------------------------------------------------------------------------------------------------------
// Helpers

const clone = (value) => structuredClone(value);
const ms = (iso) => {
  const value = parseInstant(iso);
  assert.ok(Number.isFinite(value), `bad test instant ${iso}`);
  return value;
};
const iso = (msValue) => new Date(msValue).toISOString();
const hevyTime = (msValue) => iso(msValue).replace('.000Z', '+00:00');
const sorted = (values) => [...values].sort();
const wid = (n) => `w-${String(n).padStart(3, '0')}`;

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffle(values, rand) {
  const out = [...values];
  for (let i = out.length - 1; i > 0; i -= 1) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

function permutations(values) {
  if (values.length <= 1) return [values];
  return values.flatMap((value, i) =>
    permutations([...values.slice(0, i), ...values.slice(i + 1)]).map((rest) => [value, ...rest]));
}

// A workout as Hevy returns it. Personal fields (title, description, notes, media) are filled so that the tests can
// check they never reach the cache.
function rawWorkout(id, opts = {}) {
  const startMs = opts.startMs ?? ms('2026-11-20T18:00:00Z');
  const createdAt = opts.createdAt ?? iso(startMs + 3_660_000);
  const updatedAt = opts.updatedAt ?? createdAt;
  const reps = opts.reps ?? [10, 10, 10];
  return {
    id,
    title: opts.title ?? 'Private title Xq7',
    routine_id: opts.routineId ?? null,
    description: opts.description ?? 'Private description Kz3',
    start_time: hevyTime(startMs),
    end_time: hevyTime(startMs + 3_600_000),
    updated_at: updatedAt,
    created_at: createdAt,
    media: [],
    exercises: [
      {
        index: 0,
        title: 'Bench Press (Barbell)',
        notes: opts.note ?? 'Private note Vb9',
        exercise_template_id: opts.templateId ?? '79D0BB3A',
        superset_id: null,
        sets: reps.map((r, k) => ({
          index: k,
          type: 'normal',
          weight_kg: opts.kg ?? 80,
          reps: r,
          distance_meters: null,
          duration_seconds: null,
          rpe: null,
          custom_metric: null,
        })),
      },
    ],
  };
}
const PRIVATE_TEXTS = ['Private title Xq7', 'Private description Kz3', 'Private note Vb9'];

const updatedEvent = (raw) => ({ type: 'updated', workout: clone(raw) });
const deletedEvent = (id, at) => (at === undefined ? { type: 'deleted', id } : { type: 'deleted', id, deleted_at: at });

// The fingerprint of [SYN 2.3.1] computed independently: SHA-256 of the canonical performance view. The canonical
// tests check this projection against E16's published vector.
function referenceFingerprint(raw) {
  const byIndex = (a, b) => a.index - b.index;
  const view = {
    routineId: raw.routine_id ?? null,
    startTime: iso(ms(raw.start_time)),
    endTime: iso(ms(raw.end_time)),
    exercises: [...raw.exercises].sort(byIndex).map((exercise) => ({
      templateId: exercise.exercise_template_id,
      supersetId: exercise.superset_id ?? null,
      sets: [...exercise.sets].sort(byIndex).map((set) => ({
        type: set.type,
        weightKg: set.weight_kg ?? null,
        reps: set.reps ?? null,
        durationSeconds: set.duration_seconds ?? null,
        distanceMeters: set.distance_meters ?? null,
        rpe: set.rpe ?? null,
        customMetric: set.custom_metric ?? null,
      })),
    })),
  };
  return sha256Hex(canonicalJson(view));
}

function liveEntry(raw) {
  return { fingerprint: referenceFingerprint(raw), deleted: null, body: canonWorkout(raw), previous: [] };
}

// A WorkoutCache in the on-disk shape of DESIGN.md 6d.
function cacheOf({ since = null, lastFullPullAt = null, live = [], extra = {}, knownIds } = {}) {
  const workouts = {};
  for (const raw of live) workouts[raw.id] = liveEntry(raw);
  Object.assign(workouts, clone(extra));
  return {
    schema: 'workout-cache/1',
    since,
    lastFullPullAt,
    knownIds: knownIds ?? sorted(live.map((raw) => raw.id)),
    workouts,
  };
}

function cacheFile(paths) {
  return path.join(paths.cache, 'hevy', 'workouts.json');
}

function bodyWeightFile(paths) {
  return path.join(paths.cache, 'hevy', 'body-weight.json');
}

function writeCacheFile(paths, cache) {
  mkdirSync(path.dirname(cacheFile(paths)), { recursive: true });
  writeFileSync(cacheFile(paths), `${JSON.stringify(cache, null, 2)}\n`, 'utf8');
}

function readCacheText(paths) {
  return readFileSync(cacheFile(paths), 'utf8');
}

function readCache(paths) {
  return JSON.parse(readCacheText(paths));
}

function listFiles(dir, root = dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    return entry.isDirectory() ? listFiles(full, root) : [path.relative(root, full).split(path.sep).join('/')];
  });
}

async function withState(fn) {
  const state = makeTempState({ label: 'sync-cache' });
  try {
    return await fn(statePaths(state.env), state);
  } finally {
    state.cleanup();
  }
}

function hevyError(code) {
  return new EngineError(code, `Simulated ${code} from the scripted client.`, { method: 'GET', path: '/v1/workouts' });
}

// The scripted HevyClient. `feed` is an event list or a function of the call number; `remote` is the account's
// workout list; `pull` holds one plan per listAll('workouts') call ({stopAfterPages} simulates the deadline).
// `eventsStopAfterPages(n)` makes the n-th feed read stop at the deadline after that many pages, as the S4-03 client
// does (DESIGN.md 4.3, 7.3): the pages read so far come back with `complete: false` and the page to resume from, and
// from then on no request starts (a paged read returns `complete: false` with nothing, any other read throws
// READ_BUDGET_WAIT). `onEventPage(n, page)` runs as each page of the n-th feed read is served.
function scriptedClient(opts = {}) {
  const calls = [];
  let eventCalls = 0;
  let pullCalls = 0;
  let pastDeadline = false;
  const deadlineWait = () =>
    new EngineError('READ_BUDGET_WAIT', 'The scripted client passed its deadline.', { waitSec: 0, reason: 'deadline' });
  const remote = () => (typeof opts.remote === 'function' ? opts.remote() : (opts.remote ?? []));
  const client = {
    calls,
    get eventCalls() {
      return eventCalls;
    },
    async getUserInfo() {
      calls.push({ method: 'getUserInfo' });
      if (pastDeadline) throw deadlineWait();
      return { weightUnit: 'kg', distanceUnit: 'kilometers', isPro: true };
    },
    async getWorkoutEvents(since, options = {}) {
      calls.push({ method: 'getWorkoutEvents', since, options });
      if (opts.eventsError) throw opts.eventsError;
      const n = eventCalls;
      eventCalls += 1;
      const startPage = Math.max(1, options?.startPage ?? 1);
      if (pastDeadline) return { events: [], pages: 0, complete: false, nextPage: startPage, waitSec: 0 };
      const all = clone(typeof opts.feed === 'function' ? opts.feed(n, since) : (opts.feed ?? []));
      const pageCount = Math.ceil(all.length / 10);
      const stopAfter = typeof opts.eventsStopAfterPages === 'function' ? opts.eventsStopAfterPages(n) : undefined;
      const lastPage = stopAfter === undefined ? pageCount : Math.min(pageCount, startPage - 1 + stopAfter);
      const events = [];
      for (let p = startPage; p <= lastPage; p += 1) {
        const page = all.slice((p - 1) * 10, p * 10);
        if (typeof opts.onEventPage === 'function') opts.onEventPage(n, p);
        events.push(...page);
        if (typeof options?.onPage === 'function') await options.onPage(clone(page), p, pageCount);
      }
      if (lastPage < pageCount) {
        pastDeadline = true;
        return { events, pages: pageCount, complete: false, nextPage: lastPage + 1, waitSec: 0 };
      }
      const complete = typeof opts.eventsComplete === 'function' ? opts.eventsComplete(n) : (opts.eventsComplete ?? true);
      return { events, pages: pageCount, complete, nextPage: complete ? null : pageCount + 1 };
    },
    async getWorkoutCount() {
      calls.push({ method: 'getWorkoutCount' });
      if (pastDeadline) throw deadlineWait();
      if (opts.countError) throw opts.countError;
      return typeof opts.count === 'function' ? opts.count() : (opts.count ?? remote().length);
    },
    async listAll(resource, options = {}) {
      calls.push({ method: 'listAll', resource, options });
      if (pastDeadline) return { items: [], complete: false, nextPage: Math.max(1, options?.startPage ?? 1), waitSec: 0 };
      if (resource === 'body_measurements') {
        if (opts.measurementsError) throw opts.measurementsError;
        const items = clone(opts.measurements ?? []);
        if (typeof options?.onPage === 'function' && items.length > 0) await options.onPage(clone(items), 1, 1);
        return { items, complete: true, nextPage: null };
      }
      if (resource !== 'workouts') throw new Error(`scripted client: unexpected listAll(${resource})`);
      if (opts.listError) throw opts.listError;
      const plan = (opts.pull ?? [])[pullCalls] ?? {};
      pullCalls += 1;
      const items = [...remote()].sort((a, b) => ms(b.start_time) - ms(a.start_time) || (a.id < b.id ? -1 : 1));
      const pageCount = Math.ceil(items.length / 10);
      const startPage = Math.max(1, options?.startPage ?? 1);
      const lastPage = plan.stopAfterPages === undefined
        ? pageCount
        : Math.min(pageCount, startPage - 1 + plan.stopAfterPages);
      const out = [];
      for (let p = startPage; p <= lastPage; p += 1) {
        const page = clone(items.slice((p - 1) * 10, p * 10));
        out.push(...page);
        if (typeof options?.onPage === 'function') await options.onPage(clone(page), p, pageCount);
      }
      const complete = lastPage >= pageCount;
      return { items: out, complete, nextPage: complete ? null : lastPage + 1 };
    },
    async getWorkout(id) {
      calls.push({ method: 'getWorkout', id });
      if (pastDeadline) throw deadlineWait();
      const found = remote().find((raw) => raw.id === id);
      return found ? clone(found) : null;
    },
  };
  return client;
}

function callsOf(client, method, resource) {
  return client.calls.filter((call) => call.method === method && (resource === undefined || call.resource === resource));
}

function assertReadOnly(client) {
  for (const call of client.calls) assert.ok(READ_METHODS.has(call.method), `unexpected client call ${call.method}`);
}

function assertPrivate(text) {
  for (const personal of PRIVATE_TEXTS) assert.ok(!text.includes(personal), `the cache leaks "${personal}"`);
}

// A history of n workouts, one a day from 2026-07-01, ids w-001 ... w-n.
function history(n, firstStart = ms('2026-07-01T18:00:00Z')) {
  return Array.from({ length: n }, (_, i) => rawWorkout(wid(i + 1), { startMs: firstStart + i * DAY_MS }));
}

// ---------------------------------------------------------------------------------------------------------------
// E15 (dedupe, cursor, count check)

const E15 = (() => {
  const w301v1 = rawWorkout('w-301', {
    startMs: ms('2026-11-26T18:00:00Z'),
    createdAt: '2026-11-26T18:58:30.000Z',
    updatedAt: '2026-11-26T18:58:30.000Z',
    reps: [10, 10, 10],
  });
  const w301v2 = { ...clone(w301v1), updated_at: '2026-11-27T07:00:00.000Z' };
  w301v2.exercises[0].sets[2].reps = 8;
  const w302 = rawWorkout('w-302', {
    startMs: ms('2026-11-26T19:00:00Z'),
    createdAt: '2026-11-26T20:00:00.000Z',
    updatedAt: '2026-11-26T20:00:00.000Z',
  });
  const others = history(119);
  const unknown = { type: 'created', workout: rawWorkout('w-399', { startMs: ms('2026-11-26T10:00:00Z') }) };
  const feed = [
    updatedEvent(w301v2),
    deletedEvent('w-302', '2026-11-27T08:00:00.000Z'),
    updatedEvent(w301v1),
    updatedEvent(w302),
    unknown,
  ];
  const cache = cacheOf({ since: '2026-11-14T10:00:00Z', live: [...others, w302] });
  return { w301v1, w301v2, w302, others, feed, cache };
})();

describe('applyEvents: E15 dedupe and order independence ([SYN 2.2 step 3], test list item 11)', () => {
  test('w-301 keeps its later version, w-302 is deleted, one unknown event', () => {
    assert.equal(E15.cache.knownIds.length, 120);
    const before = clone(E15.cache);
    const { cache, counts } = applyEvents(E15.cache, E15.feed, P);
    assert.deepEqual(E15.cache, before, 'the input cache is not modified');
    assert.deepEqual(counts, { updated: 1, deleted: 1, unknown: 1 });

    const w301 = cache.workouts['w-301'];
    assert.equal(w301.deleted, null);
    assert.equal(w301.fingerprint, referenceFingerprint(E15.w301v2));
    assert.deepEqual(w301.body, canonWorkout(E15.w301v2));
    assert.equal(w301.body.updatedAt, '2026-11-27T07:00:00.000Z');
    assert.deepEqual(w301.previous ?? [], [], 'a version that lost the dedupe is not kept as an earlier version');

    const w302 = cache.workouts['w-302'];
    assert.deepEqual(w302.deleted, { at: '2026-11-27T08:00:00.000Z', source: 'feed' });
    assert.deepEqual(w302.body, canonWorkout(E15.w302), 'a tombstone keeps the last body');
    assert.equal(w302.fingerprint, referenceFingerprint(E15.w302));

    assert.equal(cache.knownIds.length, 120, 'adding w-301 and removing w-302 gives the expected count 120');
    assert.deepEqual(sorted(cache.knownIds), sorted([...E15.others.map((w) => w.id), 'w-301']));
    assert.ok(!('w-399' in cache.workouts), 'the unknown event was skipped');
  });

  test('every order of the five events gives the same cache and counts (reversing included)', () => {
    const reference = applyEvents(E15.cache, E15.feed, P);
    const orders = permutations(E15.feed);
    assert.equal(orders.length, 120);
    for (const order of orders) {
      const result = applyEvents(E15.cache, order, P);
      assert.deepEqual(result.cache, reference.cache);
      assert.deepEqual(result.counts, reference.counts);
    }
  });

  test('duplicated and shuffled feeds give the same cache (seeded)', () => {
    const reference = applyEvents(E15.cache, E15.feed, P);
    const known = E15.feed.slice(0, 4);
    for (let seed = 1; seed <= 25; seed += 1) {
      const rand = mulberry32(seed);
      const feed = shuffle([...known, ...known, ...known.slice(0, 2), E15.feed[4]], rand);
      const result = applyEvents(E15.cache, feed, P);
      assert.deepEqual(result.cache, reference.cache, `seed ${seed}`);
      assert.deepEqual(result.counts, { updated: 1, deleted: 1, unknown: 1 }, `seed ${seed}`);
    }
  });

  test('nextCursor: the latest event minus 7 days, floored, is later than the previous cursor', () => {
    const { cache } = applyEvents(E15.cache, E15.feed, P);
    const since = nextCursor({ ...cache, since: '2026-11-14T10:00:00Z' }, ms('2026-11-27T08:00:00.000Z'), P);
    assert.equal(since, '2026-11-20T08:00:00Z');
  });
});

describe('applyEvents: the dedupe rules ([SYN 2.2 step 3], 5)', () => {
  const base = rawWorkout('w-1', { startMs: ms('2026-11-20T18:00:00Z') });
  const edited = (updatedAt, lastReps = 7) => {
    const raw = { ...clone(base), updated_at: updatedAt };
    raw.exercises[0].sets[2].reps = lastReps;
    return raw;
  };
  const start = () => cacheOf({ since: '2026-11-13T00:00:00Z', live: [base] });

  test('equal timestamps: the deletion wins, in either order', () => {
    const T = '2026-11-22T08:00:00.000Z';
    for (const feed of [[updatedEvent(edited(T)), deletedEvent('w-1', T)], [deletedEvent('w-1', T), updatedEvent(edited(T))]]) {
      const { cache } = applyEvents(start(), feed, P);
      assert.deepEqual(cache.workouts['w-1'].deleted, { at: T, source: 'feed' });
      assert.ok(!cache.knownIds.includes('w-1'));
    }
  });

  test('a deletion without deleted_at wins over a timed update, in either order', () => {
    const update = updatedEvent(edited('2026-11-22T08:00:00.000Z'));
    for (const feed of [[update, deletedEvent('w-1')], [deletedEvent('w-1'), update]]) {
      const { cache } = applyEvents(start(), feed, P);
      const tombstone = cache.workouts['w-1'].deleted;
      assert.notEqual(tombstone, null, 'the workout is tombstoned');
      assert.equal(tombstone.source, 'feed');
      assert.equal(tombstone.at ?? null, null);
      assert.ok(!cache.knownIds.includes('w-1'));
    }
  });

  test('an update without updated_at loses to a timed deletion, in either order', () => {
    const untimed = edited('2026-11-22T08:00:00.000Z');
    delete untimed.updated_at;
    const T = '2026-11-21T08:00:00.000Z';
    for (const feed of [[updatedEvent(untimed), deletedEvent('w-1', T)], [deletedEvent('w-1', T), updatedEvent(untimed)]]) {
      const { cache } = applyEvents(start(), feed, P);
      assert.deepEqual(cache.workouts['w-1'].deleted, { at: T, source: 'feed' });
    }
  });

  test('an update later than a deletion wins (the later timestamp is kept)', () => {
    const later = edited('2026-11-23T08:00:00.000Z');
    for (const feed of [
      [deletedEvent('w-1', '2026-11-22T08:00:00.000Z'), updatedEvent(later)],
      [updatedEvent(later), deletedEvent('w-1', '2026-11-22T08:00:00.000Z')],
    ]) {
      const { cache } = applyEvents(start(), feed, P);
      assert.equal(cache.workouts['w-1'].deleted, null);
      assert.equal(cache.workouts['w-1'].fingerprint, referenceFingerprint(later));
      assert.ok(cache.knownIds.includes('w-1'));
    }
  });

  test('timestamps are compared as instants, not as text', () => {
    const offsetLater = edited('2026-11-22T09:30:00+01:00', 6);
    const zLaterText = edited('2026-11-22T08:45:00.000Z', 5);
    for (const feed of [[updatedEvent(offsetLater), updatedEvent(zLaterText)], [updatedEvent(zLaterText), updatedEvent(offsetLater)]]) {
      const { cache } = applyEvents(start(), feed, P);
      assert.equal(cache.workouts['w-1'].fingerprint, referenceFingerprint(zLaterText),
        '08:45Z is later than 09:30+01:00 (08:30Z)');
    }
  });

  test('unknown types, events without an id and unparsable times are counted as unknown and skipped', () => {
    const noId = rawWorkout('w-6');
    delete noId.id;
    const badTime = rawWorkout('w-8', { updatedAt: 'last tuesday' });
    const feed = [
      { type: 'created', workout: rawWorkout('w-5') },
      { type: 'workout_deleted', id: 'w-1', deleted_at: '2026-11-22T08:00:00.000Z' },
      { type: 'deleted', deleted_at: '2026-11-22T08:00:00.000Z' },
      { type: 'updated', workout: noId },
      { type: 'updated' },
      { type: 'deleted', id: 'w-7', deleted_at: 'not a date' },
      { type: 'updated', workout: badTime },
    ];
    const before = start();
    const { cache, counts } = applyEvents(before, feed, P);
    assert.equal(counts.unknown, 7);
    assert.equal(counts.updated, 0);
    assert.equal(counts.deleted, 0);
    assert.deepEqual(cache.workouts, before.workouts);
    assert.deepEqual(sorted(cache.knownIds), ['w-1']);
  });

  test('an empty feed changes nothing', () => {
    const before = start();
    const { cache, counts } = applyEvents(before, [], P);
    assert.deepEqual(cache.workouts, before.workouts);
    assert.deepEqual(cache.knownIds, before.knownIds);
    assert.deepEqual(counts, { updated: 0, deleted: 0, unknown: 0 });
  });
});

describe('applyEvents: upserts, earlier versions and tombstones ([SYN 2.2 step 3], DESIGN.md 6d)', () => {
  const base = rawWorkout('w-1', { startMs: ms('2026-11-20T18:00:00Z') });
  const version = (k) => {
    const raw = { ...clone(base), updated_at: iso(ms('2026-11-21T08:00:00Z') + k * 3_600_000) };
    raw.exercises[0].sets[2].reps = 10 - k;
    return raw;
  };

  test('a new workout is upserted in canonical form with its fingerprint and joins knownIds', () => {
    const fresh = rawWorkout('w-9', { startMs: ms('2026-11-22T18:00:00Z') });
    const { cache } = applyEvents(cacheOf({ live: [base] }), [updatedEvent(fresh)], P);
    const entry = cache.workouts['w-9'];
    assert.equal(entry.deleted, null);
    assert.equal(entry.fingerprint, referenceFingerprint(fresh));
    assert.deepEqual(entry.body, canonWorkout(fresh));
    assert.deepEqual(entry.previous ?? [], []);
    assert.deepEqual(sorted(cache.knownIds), ['w-1', 'w-9']);
    assertPrivate(JSON.stringify(cache));
  });

  test('an amendment moves the old body to previous, newest first', () => {
    const { cache } = applyEvents(cacheOf({ live: [base] }), [updatedEvent(version(1))], P);
    const entry = cache.workouts['w-1'];
    assert.equal(entry.fingerprint, referenceFingerprint(version(1)));
    assert.deepEqual(entry.body, canonWorkout(version(1)));
    assert.deepEqual(entry.previous, [{ fingerprint: referenceFingerprint(base), body: canonWorkout(base) }]);
  });

  test('at most VERSIONS_KEEP = 3 earlier versions are kept, newest first', () => {
    let cache = cacheOf({ live: [base] });
    for (let k = 1; k <= 5; k += 1) cache = applyEvents(cache, [updatedEvent(version(k))], P).cache;
    const entry = cache.workouts['w-1'];
    assert.equal(entry.fingerprint, referenceFingerprint(version(5)));
    assert.deepEqual(entry.previous.map((p) => p.fingerprint), [4, 3, 2].map((k) => referenceFingerprint(version(k))));
    assert.deepEqual(entry.previous.map((p) => p.body), [4, 3, 2].map((k) => canonWorkout(version(k))));
  });

  test('a title, description or note edit keeps the fingerprint and adds no earlier version (E16)', () => {
    const retitled = { ...clone(base), title: 'Renamed', description: 'New words', updated_at: '2026-11-22T08:00:00.000Z' };
    retitled.exercises[0].notes = 'Another note';
    const { cache } = applyEvents(cacheOf({ live: [base] }), [updatedEvent(retitled)], P);
    const entry = cache.workouts['w-1'];
    assert.equal(entry.fingerprint, referenceFingerprint(base));
    assert.deepEqual(entry.previous ?? [], []);
    assert.ok(!JSON.stringify(cache).includes('Renamed'));
  });

  test('re-delivering the same event is a fixed point', () => {
    const once = applyEvents(cacheOf({ live: [base] }), [updatedEvent(version(1))], P).cache;
    const twice = applyEvents(once, [updatedEvent(version(1))], P).cache;
    assert.deepEqual(twice, once);
  });

  test('a deleted event tombstones a cached workout and keeps its last body', () => {
    const { cache } = applyEvents(cacheOf({ live: [base] }), [deletedEvent('w-1', '2026-11-22T08:00:00.000Z')], P);
    const entry = cache.workouts['w-1'];
    assert.deepEqual(entry.deleted, { at: '2026-11-22T08:00:00.000Z', source: 'feed' });
    assert.deepEqual(entry.body, canonWorkout(base));
    assert.equal(entry.fingerprint, referenceFingerprint(base));
    assert.deepEqual(cache.knownIds, []);
  });

  test('a deleted event for an id never seen records a tombstone with only deleted_at', () => {
    const { cache } = applyEvents(cacheOf({ live: [base] }), [deletedEvent('w-ghost', '2026-11-22T08:00:00.000Z')], P);
    const entry = cache.workouts['w-ghost'];
    assert.ok(entry, 'the tombstone exists (reconciliation needs it for DELETED_UNSEEN)');
    assert.deepEqual(entry.deleted, { at: '2026-11-22T08:00:00.000Z', source: 'feed' });
    assert.equal(entry.body ?? null, null);
    assert.deepEqual(sorted(cache.knownIds), ['w-1']);
  });

  test('a deleted event for a tombstoned workout changes nothing', () => {
    const once = applyEvents(cacheOf({ live: [base] }), [deletedEvent('w-1', '2026-11-22T08:00:00.000Z')], P).cache;
    const twice = applyEvents(once, [deletedEvent('w-1', '2026-11-22T08:00:00.000Z')], P).cache;
    assert.deepEqual(twice, once);
  });

  test('the shared cache keeps workouts of any age (DESIGN.md 8.1 change 3)', () => {
    const old = rawWorkout('w-old', { startMs: ms('2024-12-01T18:00:00Z') });
    const { cache } = applyEvents(cacheOf({ live: [base] }), [updatedEvent(old)], P);
    assert.deepEqual(cache.workouts['w-old'].body, canonWorkout(old));
    assert.ok(cache.knownIds.includes('w-old'));
  });

  test('the events are not modified', () => {
    const feed = [updatedEvent(version(1)), deletedEvent('w-2', '2026-11-22T08:00:00.000Z')];
    const before = clone(feed);
    applyEvents(cacheOf({ live: [base] }), feed, P);
    assert.deepEqual(feed, before);
  });
});

describe('nextCursor ([SYN 2.2 step 3], 3; test list item 11)', () => {
  const at = (since) => cacheOf({ since });

  test('E10: re-running after run-0006 recomputes the same cursor', () => {
    assert.equal(nextCursor(at('2026-11-24T19:00:00Z'), ms('2026-12-01T19:00:00.000Z'), P), '2026-11-24T19:00:00Z');
  });

  test('the later of the previous cursor and the latest event minus 7 days wins', () => {
    assert.equal(nextCursor(at('2026-11-14T10:00:00Z'), ms('2026-11-27T08:00:00.000Z'), P), '2026-11-20T08:00:00Z');
    assert.equal(nextCursor(at('2026-11-25T00:00:00Z'), ms('2026-11-27T08:00:00.000Z'), P), '2026-11-25T00:00:00Z');
  });

  test('the cursor is floored to the second', () => {
    assert.equal(nextCursor(at('2026-11-01T00:00:00Z'), ms('2026-11-27T08:00:00.999Z'), P), '2026-11-20T08:00:00Z');
    assert.equal(nextCursor(at('2026-11-01T00:00:00Z'), ms('2026-11-27T08:00:01.001Z'), P), '2026-11-20T08:00:01Z');
    assert.equal(nextCursor(at('2026-11-01T00:00:00Z'), ms('2026-11-18T18:27:01.509Z'), P), '2026-11-11T18:27:01Z');
  });

  test('with no previous cursor the latest event minus 7 days is used', () => {
    assert.equal(nextCursor(at(null), ms('2026-11-18T18:27:01.509Z'), P), '2026-11-11T18:27:01Z');
  });

  test('the format is YYYY-MM-DDTHH:MM:SSZ across month and year boundaries', () => {
    const since = nextCursor(at(null), ms('2027-01-03T01:02:03.456Z'), P);
    assert.equal(since, '2026-12-27T01:02:03Z');
    assert.match(since, CURSOR_FORMAT);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// loadWorkoutCache

describe('loadWorkoutCache (DESIGN.md 4.4, 6d)', () => {
  test('an absent cache is empty and nothing is written', async () => {
    await withState(async (paths) => {
      const cache = loadWorkoutCache(paths);
      assert.equal(cache.since, null);
      assert.equal(cache.lastFullPullAt ?? null, null);
      assert.deepEqual(cache.knownIds, []);
      assert.deepEqual(cache.workouts, {});
      assert.ok(!existsSync(cacheFile(paths)));
    });
  });

  test('a stored cache is read back as written', async () => {
    await withState(async (paths) => {
      const stored = cacheOf({ since: '2026-11-13T00:00:00Z', lastFullPullAt: '2026-11-20T08:00:00.000Z',
        live: history(3) });
      writeCacheFile(paths, stored);
      const cache = loadWorkoutCache(paths);
      assert.equal(cache.since, stored.since);
      assert.equal(cache.lastFullPullAt, stored.lastFullPullAt);
      assert.deepEqual(sorted(cache.knownIds), stored.knownIds);
      assert.deepEqual(cache.workouts, stored.workouts);
    });
  });

  test('an unparseable cache throws CACHE_CORRUPT (exit 3) and is left as it is', async () => {
    await withState(async (paths) => {
      mkdirSync(path.dirname(cacheFile(paths)), { recursive: true });
      writeFileSync(cacheFile(paths), '{"schema": "workout-cache/1", "since": ', 'utf8');
      assert.throws(() => loadWorkoutCache(paths), (error) => {
        assert.ok(error instanceof EngineError, `expected an EngineError, got ${error?.name}`);
        assert.equal(error.code, 'CACHE_CORRUPT');
        assert.equal(error.exit, 3);
        assert.ok(error.message.trim().length > 0);
        return true;
      });
      assert.equal(readCacheText(paths), '{"schema": "workout-cache/1", "since": ');
    });
  });
});

// ---------------------------------------------------------------------------------------------------------------
// syncWorkouts

const SYNC_REPORT_KEYS = ['workouts', 'newIds', 'amendedIds', 'deletedIds', 'fullPull', 'countCheck', 'feedUnsettled',
  'complete'];

describe('privacy: the caches stay local and git-ignored (brief §10, R-10-041, R-10-047)', () => {
  test('outside test mode the workout cache is <repo>/.cache/hevy/workouts.json, and .gitignore ignores .cache/', () => {
    const real = statePaths({});
    assert.equal(cacheFile(real), path.join(real.root, '.cache', 'hevy', 'workouts.json'));
    const ignore = readFileSync(path.join(real.root, '.gitignore'), 'utf8').split(/\r?\n/).map((line) => line.trim());
    assert.ok(ignore.includes('.cache/') || ignore.includes('.cache'), '.gitignore lists .cache/');
  });

  // §12 item 7 and DESIGN.md 13.5 (review finding FR-01): the planner's own plans/ folder at the repository root holds
  // the user's profile and history and stays ignored; the persona records' plans/ hold the synthetic plan.md of every
  // version that the reviews cite, and are committed.
  test('.gitignore ignores the root plans/ folder only, not the persona records\' plans/', () => {
    const real = statePaths({});
    const ignored = (rel) => spawnSync('git', ['-C', real.root, 'check-ignore', '--no-index', '-q', rel]).status === 0;
    assert.equal(ignored('plans/full-body-3x/plan.json'), true, 'the planner\'s own plans/ stays out of git');
    assert.equal(ignored('plans/_inbox/profile.json'), true);
    assert.equal(ignored('test/personas/records/p9-app-edits/plans/full-body-3x-v5.md'), false, 'a persona record\'s plan.md is committed');
  });
});

describe('syncWorkouts: the first sync of an account is a full pull (DESIGN.md 7.2)', () => {
  test('every workout is cached, knownIds set, since = the pull start minus 7 days, nothing personal kept', async () => {
    await withState(async (paths, state) => {
      const remote = history(12, ms('2026-11-01T18:00:00Z'));
      const client = scriptedClient({ remote, feed: remote.map(updatedEvent) });
      const nowMs = ms('2026-11-24T12:34:56.789Z');
      const report = await syncWorkouts(client, paths, { nowMs });

      for (const key of SYNC_REPORT_KEYS) assert.ok(key in report, `SyncReport has ${key}`);
      assert.equal(report.fullPull, true);
      assert.equal(report.complete, true);
      assert.equal(report.feedUnsettled, false);
      assert.deepEqual(sorted(report.newIds), remote.map((w) => w.id));
      assert.deepEqual(report.amendedIds, []);
      assert.deepEqual(report.deletedIds, []);
      assert.equal(report.countCheck.remote, 12);
      assert.ok(callsOf(client, 'listAll', 'workouts').length >= 1, 'the workouts were pulled');
      assertReadOnly(client);

      const text = readCacheText(paths);
      const cache = JSON.parse(text);
      assert.equal(cache.schema, 'workout-cache/1');
      assert.equal(cache.since, '2026-11-17T12:34:56Z');
      assert.equal(parseInstant(cache.lastFullPullAt), nowMs);
      assert.deepEqual(sorted(cache.knownIds), remote.map((w) => w.id));
      for (const raw of remote) {
        const entry = cache.workouts[raw.id];
        assert.equal(entry.deleted, null);
        assert.equal(entry.fingerprint, referenceFingerprint(raw));
        assert.deepEqual(entry.body, canonWorkout(raw));
        assert.deepEqual(entry.previous ?? [], []);
      }
      assertPrivate(text);

      assert.ok(text.endsWith('\n') && !text.endsWith('\n\n'), 'one trailing newline');
      assert.ok(!text.includes('\r'), 'LF only');
      assert.ok(text.startsWith('{\n  "'), '2-space JSON without a byte-order mark');

      const files = state.listFiles();
      assert.ok(files.includes('.cache/hevy/workouts.json'), files.join(', '));
      for (const file of files) assert.ok(file.startsWith('.cache/hevy/'), `${file} lies outside the git-ignored cache`);
      const loaded = loadWorkoutCache(paths);
      assert.deepEqual(loaded.workouts, cache.workouts);
      assert.equal(loaded.since, cache.since);
    });
  });
});

describe('syncWorkouts: incremental sync through the events feed ([SYN 2.2], R-09-006, R-09-010, R-09-011)', () => {
  const nowMs = ms('2026-11-24T12:00:00.000Z');
  const live = [1, 2, 3, 4, 5].map((n) => rawWorkout(wid(n), { startMs: ms('2026-11-14T18:00:00Z') + n * DAY_MS }));
  const amended = (() => {
    const raw = { ...clone(live[2]), updated_at: '2026-11-21T20:00:00.000Z', title: 'Edited title' };
    raw.exercises[0].sets[1].reps = 8;
    return raw;
  })();
  const fresh = rawWorkout(wid(6), { startMs: ms('2026-11-21T18:00:00Z') });
  const feed = [
    updatedEvent(fresh),
    updatedEvent(amended),
    deletedEvent(wid(4), '2026-11-22T08:00:00.000Z'),
    updatedEvent(live[4]),
    { type: 'created', id: 'w-xyz' },
  ];
  const remote = [live[0], live[1], amended, live[4], fresh];
  const initial = () => cacheOf({ since: '2026-11-13T00:00:00Z', lastFullPullAt: '2026-11-22T12:00:00.000Z', live });

  test('new, amended and deleted workouts; the cursor advances; no full pull', async () => {
    await withState(async (paths) => {
      writeCacheFile(paths, initial());
      const client = scriptedClient({ remote, feed });
      const report = await syncWorkouts(client, paths, { nowMs });

      assert.deepEqual(sorted(report.newIds), [wid(6)]);
      assert.deepEqual(sorted(report.amendedIds), [wid(3)]);
      assert.deepEqual(sorted(report.deletedIds), [wid(4)]);
      assert.equal(report.fullPull, false);
      assert.deepEqual(report.countCheck, { remote: 5, known: 5 });
      assert.equal(report.feedUnsettled, false);
      assert.equal(report.complete, true);

      const eventCalls = callsOf(client, 'getWorkoutEvents');
      assert.ok(eventCalls.length >= 1);
      for (const call of eventCalls) assert.equal(call.since, '2026-11-13T00:00:00Z', 'the stored cursor is used');
      assert.equal(callsOf(client, 'listAll', 'workouts').length, 0, 'no full pull');
      assertReadOnly(client);

      const cache = readCache(paths);
      assert.equal(cache.since, '2026-11-15T08:00:00Z');
      assert.equal(cache.lastFullPullAt, '2026-11-22T12:00:00.000Z');
      assert.deepEqual(sorted(cache.knownIds), [wid(1), wid(2), wid(3), wid(5), wid(6)]);
      assert.deepEqual(cache.workouts[wid(4)].deleted, { at: '2026-11-22T08:00:00.000Z', source: 'feed' });
      assert.deepEqual(cache.workouts[wid(4)].body, canonWorkout(live[3]));
      assert.equal(cache.workouts[wid(3)].fingerprint, referenceFingerprint(amended));
      assert.deepEqual(cache.workouts[wid(3)].previous,
        [{ fingerprint: referenceFingerprint(live[2]), body: canonWorkout(live[2]) }]);
      assert.deepEqual(cache.workouts[wid(6)].body, canonWorkout(fresh));
      assert.equal(Object.keys(cache.workouts).length, 6, 'no duplicate entries');
      assertPrivate(readCacheText(paths));
      assert.ok(!readCacheText(paths).includes('Edited title'));
    });
  });

  test('an immediate second run with the same feed changes nothing: the cache is byte-identical (I3, E10)', async () => {
    await withState(async (paths) => {
      writeCacheFile(paths, initial());
      await syncWorkouts(scriptedClient({ remote, feed }), paths, { nowMs });
      const first = readCacheText(paths);
      const client = scriptedClient({ remote, feed });
      const report = await syncWorkouts(client, paths, { nowMs: nowMs + 60_000 });
      assert.deepEqual(report.newIds, []);
      assert.deepEqual(report.amendedIds, []);
      assert.deepEqual(report.deletedIds, []);
      assert.equal(report.fullPull, false);
      for (const call of callsOf(client, 'getWorkoutEvents')) assert.equal(call.since, '2026-11-15T08:00:00Z');
      assert.equal(readCacheText(paths), first);
    });
  });

  test('a read failure leaves the cache unchanged and the client error passes through ([SYN 1] item 10)', async () => {
    for (const failure of [
      { eventsError: hevyError('HEVY_SERVER_ERROR'), code: 'HEVY_SERVER_ERROR' },
      { countError: hevyError('HEVY_UNREACHABLE'), code: 'HEVY_UNREACHABLE' },
    ]) {
      await withState(async (paths) => {
        writeCacheFile(paths, initial());
        const before = readCacheText(paths);
        const client = scriptedClient({ remote, feed, ...failure });
        await assert.rejects(syncWorkouts(client, paths, { nowMs }), (error) => {
          assert.equal(error.code, failure.code);
          return true;
        });
        assert.equal(readCacheText(paths), before);
      });
    }
  });

  test('an events feed stopped by the deadline commits nothing: the cache is byte-identical, complete false (R-09-009)', async () => {
    await withState(async (paths) => {
      writeCacheFile(paths, initial());
      const before = readCacheText(paths);
      const client = scriptedClient({ remote, feed: feed.slice(0, 2), eventsComplete: false });
      const report = await syncWorkouts(client, paths, { nowMs });
      assert.equal(report.complete, false);
      assert.equal(readCacheText(paths), before, 'nothing the unfinished feed brought is written');
      const cache = readCache(paths);
      assert.equal(cache.since, '2026-11-13T00:00:00Z');
      assert.ok(!(wid(6) in cache.workouts), 'the new workout w-006 is not cached');
      assert.equal(cache.workouts[wid(3)].fingerprint, referenceFingerprint(live[2]), 'w-003 keeps its cached version');
      assert.deepEqual(cache.workouts[wid(3)].previous, []);
      assertReadOnly(client);
    });
  });
});

describe('syncWorkouts: every events page is read before anything is committed (R-09-009; [SYN 2.2] steps 2 and 7)', () => {
  const nowMs = ms('2026-11-24T12:00:00.000Z');
  const live = [1, 2, 3, 4, 5].map((n) => rawWorkout(wid(n), { startMs: ms('2026-11-14T18:00:00Z') + n * DAY_MS }));
  const fresh = Array.from({ length: 23 }, (_, k) => rawWorkout(wid(100 + k),
    { startMs: ms('2026-11-20T06:00:00Z') + k * 3_600_000 }));
  const amended = (() => {
    const raw = { ...clone(live[2]), updated_at: '2026-11-22T20:00:00.000Z' };
    raw.exercises[0].sets[0].reps = 12;
    return raw;
  })();
  // 25 events in 3 pages of 10, 10 and 5: the 23 new workouts, then on page 3 the amendment of w-003 and the
  // deletion of w-004 (the latest event, 2026-11-23T08:00Z).
  const feed = [...fresh.map(updatedEvent), updatedEvent(amended), deletedEvent(wid(4), '2026-11-23T08:00:00.000Z')];
  const remote = [live[0], live[1], amended, live[4], ...fresh];
  const initial = () => cacheOf({ since: '2026-11-13T00:00:00Z', lastFullPullAt: '2026-11-22T12:00:00.000Z', live });

  test('a 3-page feed stopped by the deadline after page 2: nothing is written; a complete re-run applies all 3 pages', async () => {
    assert.equal(feed.length, 25, 'pages of 10, 10 and 5 events');
    await withState(async (paths) => {
      writeCacheFile(paths, initial());
      const before = readCacheText(paths);
      const served = [];
      const record = (n, page) => {
        if (n === 0) served.push({ page, cacheText: readCacheText(paths) });
      };

      const stopped = scriptedClient({ remote, feed, eventsStopAfterPages: (n) => (n === 0 ? 2 : undefined),
        onEventPage: record });
      const first = await syncWorkouts(stopped, paths, { nowMs });
      assert.deepEqual(served.map((s) => s.page), [1, 2], 'the deadline stopped the read after page 2 of 3');
      assert.equal(first.complete, false);
      assert.equal(readCacheText(paths), before, 'nothing read from pages 1 and 2 is committed');
      assertReadOnly(stopped);

      served.length = 0;
      const client = scriptedClient({ remote, feed, onEventPage: record });
      const second = await syncWorkouts(client, paths, { nowMs: nowMs + 60_000 });
      assert.deepEqual(served.map((s) => s.page), [1, 2, 3]);
      for (const { page, cacheText } of served) {
        assert.equal(cacheText, before, `the cache is unchanged while page ${page} is read`);
      }
      assert.equal(second.complete, true);
      assert.equal(second.fullPull, false);
      assert.equal(callsOf(client, 'listAll', 'workouts').length, 0, 'the feed, not a full pull, brought the changes');
      assert.deepEqual(sorted(second.newIds), sorted(fresh.map((w) => w.id)));
      assert.deepEqual(second.amendedIds, [wid(3)]);
      assert.deepEqual(second.deletedIds, [wid(4)]);
      assert.deepEqual(second.countCheck, { remote: 27, known: 27 });
      assertReadOnly(client);

      const cache = readCache(paths);
      assert.equal(cache.since, '2026-11-16T08:00:00Z', 'the latest event (page 3) minus 7 days');
      assert.equal(cache.lastFullPullAt, '2026-11-22T12:00:00.000Z');
      assert.deepEqual(sorted(cache.knownIds), sorted(remote.map((w) => w.id)));
      for (const raw of fresh) assert.equal(cache.workouts[raw.id].fingerprint, referenceFingerprint(raw), raw.id);
      assert.equal(cache.workouts[wid(3)].fingerprint, referenceFingerprint(amended));
      assert.deepEqual(cache.workouts[wid(3)].previous, [{ fingerprint: referenceFingerprint(live[2]), body: canonWorkout(live[2]) }]);
      assert.deepEqual(cache.workouts[wid(4)].deleted, { at: '2026-11-23T08:00:00.000Z', source: 'feed' });
      assertPrivate(readCacheText(paths));
    });
  });
});

describe('syncWorkouts: count check and full pull ([SYN 2.2 step 4], test list item 12)', () => {
  test('E15: 120 known ids, a remote count of 121: full pull, the missed workout cached, w-302 deleted', async () => {
    await withState(async (paths) => {
      writeCacheFile(paths, { ...clone(E15.cache), lastFullPullAt: '2026-11-25T09:00:00.000Z' });
      const missed = rawWorkout('w-303', { startMs: ms('2026-11-25T18:00:00Z'), createdAt: '2026-11-27T21:00:00.000Z' });
      const remote = [...E15.others, E15.w301v2, missed];
      const client = scriptedClient({ remote, feed: E15.feed });
      const nowMs = ms('2026-11-28T09:00:00.000Z');
      const report = await syncWorkouts(client, paths, { nowMs });

      assert.equal(report.fullPull, true);
      assert.equal(report.countCheck.remote, 121);
      assert.deepEqual(sorted(report.newIds), ['w-301', 'w-303']);
      assert.deepEqual(sorted(report.deletedIds), ['w-302']);
      assert.deepEqual(report.amendedIds, []);
      assert.equal(report.complete, true);
      assert.ok(callsOf(client, 'listAll', 'workouts').length >= 1);

      const cache = readCache(paths);
      assert.equal(cache.since, '2026-11-20T08:00:00Z');
      assert.equal(parseInstant(cache.lastFullPullAt), nowMs);
      assert.equal(cache.knownIds.length, 121);
      assert.deepEqual(sorted(cache.knownIds), sorted(remote.map((w) => w.id)));
      assert.deepEqual(cache.workouts['w-302'].deleted, { at: '2026-11-27T08:00:00.000Z', source: 'feed' });
      assert.equal(cache.workouts['w-303'].fingerprint, referenceFingerprint(missed));
      assert.equal(cache.workouts['w-301'].fingerprint, referenceFingerprint(E15.w301v2));
    });
  });

  test('a complete pull tombstones only cached live ids it did not fetch (deleted_at null, source full-pull)', async () => {
    await withState(async (paths) => {
      const [a, b, c] = history(3, ms('2026-11-10T18:00:00Z'));
      const t = rawWorkout('w-t', { startMs: ms('2026-11-05T18:00:00Z') });
      const tombstone = { ...liveEntry(t), deleted: { at: '2026-11-06T08:00:00.000Z', source: 'feed' } };
      writeCacheFile(paths, cacheOf({ since: '2026-11-13T00:00:00Z', lastFullPullAt: '2026-11-01T08:00:00.000Z',
        live: [a, b, c], extra: { 'w-t': tombstone } }));
      const nowMs = ms('2026-11-24T12:00:00.000Z');
      const client = scriptedClient({ remote: [a, c], feed: [] });
      const report = await syncWorkouts(client, paths, { nowMs });

      assert.equal(report.fullPull, true);
      assert.deepEqual(sorted(report.deletedIds), [b.id]);
      const cache = readCache(paths);
      assert.deepEqual(cache.workouts[b.id].deleted, { at: null, source: 'full-pull' });
      assert.deepEqual(cache.workouts[b.id].body, canonWorkout(b), 'the tombstone keeps the body');
      assert.equal(cache.workouts[a.id].deleted, null);
      assert.equal(cache.workouts[c.id].deleted, null);
      assert.deepEqual(cache.workouts['w-t'], tombstone, 'an existing tombstone is left as it was');
      assert.deepEqual(sorted(cache.knownIds), [a.id, c.id]);
      assert.equal(parseInstant(cache.lastFullPullAt), nowMs);
    });
  });

  test('a complete pull whose size differs from workout_count synthesises no tombstone', async () => {
    await withState(async (paths) => {
      const [a, b, c] = history(3, ms('2026-11-10T18:00:00Z'));
      writeCacheFile(paths, cacheOf({ since: '2026-11-13T00:00:00Z', lastFullPullAt: '2026-11-01T08:00:00.000Z',
        live: [a, b, c] }));
      const client = scriptedClient({ remote: [a, c], count: 3, feed: [] });
      const report = await syncWorkouts(client, paths, { nowMs: ms('2026-11-24T12:00:00.000Z') });
      assert.deepEqual(report.deletedIds, []);
      const cache = readCache(paths);
      assert.equal(cache.workouts[b.id].deleted, null, 'b stays live');
      assert.ok(cache.knownIds.includes(b.id));
    });
  });

  test('deadline: an incomplete pull saves what it read, tombstones nothing; the next run finishes it', async () => {
    await withState(async (paths) => {
      const all = history(26, ms('2026-10-01T18:00:00Z'));
      const deletedInApp = all[25];
      const remote = all.slice(0, 25);
      writeCacheFile(paths, cacheOf({ since: '2026-10-20T00:00:00Z', lastFullPullAt: '2026-10-20T08:00:00.000Z',
        live: [...all.slice(0, 20), deletedInApp] }));
      const client = scriptedClient({ remote, feed: [], pull: [{ stopAfterPages: 1 }, {}] });

      const first = await syncWorkouts(client, paths, { nowMs: ms('2026-11-24T12:00:00.000Z') });
      assert.equal(first.complete, false);
      let cache = readCache(paths);
      assert.equal(cache.workouts[deletedInApp.id].deleted, null, 'no tombstone from an incomplete pull');
      assert.equal(cache.lastFullPullAt, '2026-10-20T08:00:00.000Z', 'lastFullPullAt does not move');
      for (const raw of remote.slice(20)) {
        assert.equal(cache.workouts[raw.id]?.fingerprint, referenceFingerprint(raw), `${raw.id} was checkpointed`);
      }

      const secondNow = ms('2026-11-24T12:02:00.000Z');
      const second = await syncWorkouts(client, paths, { nowMs: secondNow });
      assert.equal(second.complete, true);
      cache = readCache(paths);
      assert.deepEqual(cache.workouts[deletedInApp.id].deleted, { at: null, source: 'full-pull' });
      for (const raw of remote) assert.equal(cache.workouts[raw.id].deleted, null, `${raw.id} stays live`);
      assert.deepEqual(sorted(cache.knownIds), sorted(remote.map((w) => w.id)));
      assert.equal(parseInstant(cache.lastFullPullAt), secondNow);
    });
  });

  test('a full pull older than 14 days triggers a pull even when the count matches; 13 days does not', async () => {
    const nowMs = ms('2026-11-24T12:00:00.000Z');
    const live = history(4, ms('2026-11-01T18:00:00Z'));
    for (const [ageDays, expectPull] of [[15, true], [13, false]]) {
      await withState(async (paths) => {
        const lastFullPullAt = iso(nowMs - ageDays * DAY_MS);
        writeCacheFile(paths, cacheOf({ since: '2026-11-13T00:00:00Z', lastFullPullAt, live }));
        const client = scriptedClient({ remote: live, feed: [] });
        const report = await syncWorkouts(client, paths, { nowMs });
        assert.equal(report.fullPull, expectPull, `${ageDays} days`);
        assert.equal(callsOf(client, 'listAll', 'workouts').length > 0, expectPull);
        const cache = readCache(paths);
        if (expectPull) assert.equal(parseInstant(cache.lastFullPullAt), nowMs);
        else assert.equal(cache.lastFullPullAt, lastFullPullAt);
      });
    }
  });

  test('full: true forces a full pull', async () => {
    await withState(async (paths) => {
      const nowMs = ms('2026-11-24T12:00:00.000Z');
      const live = history(4, ms('2026-11-01T18:00:00Z'));
      const changed = { ...clone(live[1]), updated_at: '2026-11-20T08:00:00.000Z' };
      changed.exercises[0].sets[0].reps = 12;
      writeCacheFile(paths, cacheOf({ since: '2026-11-13T00:00:00Z', lastFullPullAt: iso(nowMs - DAY_MS), live }));
      const client = scriptedClient({ remote: [live[0], changed, live[2], live[3]], feed: [] });
      const report = await syncWorkouts(client, paths, { nowMs, full: true });
      assert.equal(report.fullPull, true);
      assert.deepEqual(sorted(report.amendedIds), [changed.id], 'an edit the feed missed is caught by the pull');
      const cache = readCache(paths);
      assert.equal(cache.workouts[changed.id].fingerprint, referenceFingerprint(changed));
      assert.equal(parseInstant(cache.lastFullPullAt), nowMs);
    });
  });

  test('more than MAX_EVENT_PAGES = 50 event pages: a full pull instead; the cursor moves to the pull start minus 7 days', async () => {
    await withState(async (paths) => {
      const nowMs = ms('2026-11-24T12:00:00.000Z');
      const live = history(505, ms('2025-07-01T18:00:00Z'));
      writeCacheFile(paths, cacheOf({ since: '2026-11-13T00:00:00Z', lastFullPullAt: iso(nowMs - DAY_MS), live }));
      const changed = { ...clone(live[10]), updated_at: '2026-11-23T08:00:00.000Z' };
      changed.exercises[0].sets[0].reps = 11;
      const remote = live.map((raw) => (raw.id === changed.id ? changed : raw));
      const feed = live.map(updatedEvent);
      assert.equal(Math.ceil(feed.length / 10), 51);
      const client = scriptedClient({ remote, feed });
      const report = await syncWorkouts(client, paths, { nowMs });
      assert.equal(report.fullPull, true);
      assert.equal(report.complete, true);
      assert.ok(callsOf(client, 'listAll', 'workouts').length >= 1);
      const cache = readCache(paths);
      assert.equal(cache.workouts[changed.id].fingerprint, referenceFingerprint(changed));
      assert.equal(cache.knownIds.length, 505);
      assert.equal(cache.since, '2026-11-17T12:00:00Z', 'DESIGN.md 7.2: the pull start (nowMs) minus the 7-day overlap');
      assert.equal(parseInstant(cache.lastFullPullAt), nowMs);

      const next = scriptedClient({ remote, feed: [] });
      const again = await syncWorkouts(next, paths, { nowMs: nowMs + 60_000 });
      const eventCalls = callsOf(next, 'getWorkoutEvents');
      assert.ok(eventCalls.length >= 1, 'the next run reads the feed');
      for (const call of eventCalls) assert.equal(call.since, '2026-11-17T12:00:00Z', 'from the cursor the pull left');
      assert.equal(again.fullPull, false);
    });
  });

  test('exactly MAX_EVENT_PAGES = 50 event pages (500 events) are read and applied, with no full pull', async () => {
    await withState(async (paths) => {
      const nowMs = ms('2026-11-24T12:00:00.000Z');
      const live = history(500, ms('2025-07-01T18:00:00Z'));
      writeCacheFile(paths, cacheOf({ since: '2026-11-13T00:00:00Z', lastFullPullAt: iso(nowMs - DAY_MS), live }));
      const changed = { ...clone(live[10]), updated_at: '2026-11-23T08:00:00.000Z' };
      changed.exercises[0].sets[0].reps = 11;
      const remote = live.map((raw) => (raw.id === changed.id ? changed : raw));
      const feed = remote.map(updatedEvent);
      assert.equal(Math.ceil(feed.length / 10), 50);
      const client = scriptedClient({ remote, feed });
      const report = await syncWorkouts(client, paths, { nowMs });
      assert.equal(report.fullPull, false);
      assert.equal(report.complete, true);
      assert.equal(callsOf(client, 'listAll', 'workouts').length, 0, '50 pages is not more than MAX_EVENT_PAGES');
      assert.deepEqual(report.amendedIds, [changed.id]);
      assert.deepEqual(report.countCheck, { remote: 500, known: 500 });
      const cache = readCache(paths);
      assert.equal(cache.workouts[changed.id].fingerprint, referenceFingerprint(changed));
      assert.equal(cache.since, '2026-11-16T08:00:00Z', 'the latest event (2026-11-23T08:00Z) minus 7 days');
      assert.equal(cache.lastFullPullAt, iso(nowMs - DAY_MS));
    });
  });

  test('a pull failure leaves the cache unchanged, also what the feed brought before it', async () => {
    await withState(async (paths) => {
      const live = history(3, ms('2026-11-01T18:00:00Z'));
      const fresh = rawWorkout('w-new', { startMs: ms('2026-11-22T18:00:00Z') });
      writeCacheFile(paths, cacheOf({ since: '2026-11-13T00:00:00Z', lastFullPullAt: '2026-10-01T08:00:00.000Z', live }));
      const before = readCacheText(paths);
      const client = scriptedClient({ remote: [...live, fresh], feed: [updatedEvent(fresh)],
        listError: hevyError('HEVY_RATE_LIMITED') });
      await assert.rejects(syncWorkouts(client, paths, { nowMs: ms('2026-11-24T12:00:00.000Z') }),
        (error) => error.code === 'HEVY_RATE_LIMITED');
      assert.equal(readCacheText(paths), before);
    });
  });

  test('a failing first sync writes no cache', async () => {
    await withState(async (paths, state) => {
      const client = scriptedClient({ remote: history(3), feed: [], listError: hevyError('HEVY_UNREACHABLE'),
        eventsError: hevyError('HEVY_UNREACHABLE') });
      await assert.rejects(syncWorkouts(client, paths, { nowMs: ms('2026-11-24T12:00:00.000Z') }),
        (error) => error.code === 'HEVY_UNREACHABLE');
      assert.deepEqual(state.listFiles('.cache'), []);
    });
  });
});

describe('syncWorkouts: the settle re-read ([SYN 2.2 step 2], test list item 11)', () => {
  const nowMs = ms('2026-11-24T12:00:00.000Z');
  const live = history(3, ms('2026-11-15T18:00:00Z'));
  const initial = () => cacheOf({ since: '2026-11-13T00:00:00Z', lastFullPullAt: iso(nowMs - DAY_MS), live });

  test('a feed that moves once is read again and settles; the moved event is applied', async () => {
    await withState(async (paths) => {
      writeCacheFile(paths, initial());
      const late = rawWorkout('w-late', { startMs: ms('2026-11-23T18:00:00Z') });
      const before = [updatedEvent(live[2])];
      const after = [updatedEvent(late), updatedEvent(live[2])];
      const client = scriptedClient({ remote: [...live, late], feed: (n) => (n === 0 ? before : after) });
      const report = await syncWorkouts(client, paths, { nowMs });
      assert.ok(client.eventCalls >= 2, 'page 1 is fetched again');
      assert.equal(report.feedUnsettled, false);
      assert.deepEqual(sorted(report.newIds), ['w-late']);
      assert.equal(callsOf(client, 'listAll', 'workouts').length, 0, 'the settle re-read, not a full pull, found it');
      assert.equal(readCache(paths).workouts['w-late'].fingerprint, referenceFingerprint(late));
    });
  });

  test('a feed that keeps moving is re-read at most SETTLE_RETRIES = 2 times, then feedUnsettled', async () => {
    await withState(async (paths) => {
      writeCacheFile(paths, initial());
      const extra = (n) => rawWorkout(`w-move-${n}`, { startMs: ms('2026-11-23T18:00:00Z') + n * 60_000 });
      const client = scriptedClient({
        remote: () => [...live, ...Array.from({ length: client.eventCalls }, (_, n) => extra(n))],
        feed: (n) => Array.from({ length: n + 1 }, (_, k) => updatedEvent(extra(k))).reverse(),
      });
      const report = await syncWorkouts(client, paths, { nowMs });
      assert.equal(report.feedUnsettled, true);
      assert.ok(client.eventCalls >= 3, `one read and two re-reads at least (got ${client.eventCalls})`);
      assert.ok(client.eventCalls <= 6, `bounded: at most 3 reads and 3 checks (got ${client.eventCalls})`);
    });
  });

  test('a still feed is not reported unsettled', async () => {
    await withState(async (paths) => {
      writeCacheFile(paths, initial());
      const client = scriptedClient({ remote: live, feed: [updatedEvent(live[2])] });
      const report = await syncWorkouts(client, paths, { nowMs });
      assert.equal(report.feedUnsettled, false);
      assert.deepEqual(report.newIds, []);
    });
  });
});

describe('syncWorkouts: a corrupt cache (DESIGN.md 4.4)', () => {
  test('CACHE_CORRUPT without full, the file untouched; history-sync --full (full: true) rebuilds it', async () => {
    await withState(async (paths) => {
      mkdirSync(path.dirname(cacheFile(paths)), { recursive: true });
      writeFileSync(cacheFile(paths), 'not json', 'utf8');
      const remote = history(3, ms('2026-11-01T18:00:00Z'));
      await assert.rejects(syncWorkouts(scriptedClient({ remote, feed: [] }), paths, { nowMs: ms('2026-11-24T12:00:00Z') }),
        (error) => error instanceof EngineError && error.code === 'CACHE_CORRUPT');
      assert.equal(readCacheText(paths), 'not json');

      const report = await syncWorkouts(scriptedClient({ remote, feed: [] }), paths,
        { nowMs: ms('2026-11-24T12:00:00Z'), full: true });
      assert.equal(report.fullPull, true);
      const cache = readCache(paths);
      assert.equal(cache.schema, 'workout-cache/1');
      assert.deepEqual(sorted(cache.knownIds), remote.map((w) => w.id));
    });
  });
});

// ---------------------------------------------------------------------------------------------------------------
// syncBodyWeight

describe('syncBodyWeight (DESIGN.md 4.4, 6d, 7.3 BODY_WEIGHT_TREND; R-09-045)', () => {
  const NOW = ms('2026-11-24T12:00:00.000Z');
  const measurement = (id, date, fields) => ({ id, ...fields, date, created_at: `${date}T07:00:00.000Z` });

  async function run(measurements) {
    return withState(async (paths, state) => {
      const client = scriptedClient({ measurements });
      const result = await syncBodyWeight(client, paths, { nowMs: NOW });
      const file = existsSync(bodyWeightFile(paths)) ? JSON.parse(readFileSync(bodyWeightFile(paths), 'utf8')) : null;
      const files = state.listFiles();
      return { result, file, files, client };
    });
  }

  test('dated body weights sorted by date; entries without weight_kg skipped; nothing else stored', async () => {
    const { result, file, files, client } = await run([
      measurement(4, '2026-11-24', { weight_kg: 81.4 }),
      measurement(3, '2026-11-17', { fat_percent: 19.5 }),
      measurement(2, '2026-11-08', { weight_kg: 82.1, fat_percent: 20.1, chest_cm: 101 }),
      measurement(1, '2026-10-01', { weight_kg: 83 }),
    ]);
    assert.deepEqual(result.latest, { date: '2026-11-24', weightKg: 81.4 });
    assert.equal(result.entries, 3);
    assert.equal(result.trendCovered, true, '11-08 and 11-24 lie 16 days apart within the last 28 days');
    assert.equal(file.schema, 'body-weight/1');
    assert.ok(Number.isFinite(parseInstant(file.fetchedAt)), 'fetchedAt is an instant');
    assert.deepEqual(file.entries, [
      { date: '2026-10-01', weightKg: 83 },
      { date: '2026-11-08', weightKg: 82.1 },
      { date: '2026-11-24', weightKg: 81.4 },
    ]);
    assert.deepEqual(files, ['.cache/hevy/body-weight.json']);
    assert.ok(callsOf(client, 'listAll', 'body_measurements').length >= 1);
    assertReadOnly(client);
  });

  const trendCases = [
    ['13 days apart', ['2026-11-24', '2026-11-11'], false],
    ['exactly 14 days apart', ['2026-11-24', '2026-11-10'], true],
    ['21 days apart', ['2026-11-24', '2026-11-03'], true],
    ['the older one outside the 28-day window', ['2026-11-24', '2026-10-20'], false],
    ['one weigh-in only', ['2026-11-24'], false],
    ['three close weigh-ins', ['2026-11-24', '2026-11-20', '2026-11-15'], false],
  ];
  for (const [name, dates, expected] of trendCases) {
    test(`trendCovered: ${name} gives ${expected}`, async () => {
      const { result } = await run(dates.map((date, i) => measurement(100 - i, date, { weight_kg: 80 + i })));
      assert.equal(result.trendCovered, expected);
      assert.equal(result.entries, dates.length);
      assert.deepEqual(result.latest, { date: '2026-11-24', weightKg: 80 });
    });
  }

  test('no measurements: latest null, 0 entries, trend not covered', async () => {
    const { result, file } = await run([]);
    assert.equal(result.latest, null);
    assert.equal(result.entries, 0);
    assert.equal(result.trendCovered, false);
    assert.deepEqual(file.entries, []);
  });

  test('a read failure writes no body-weight file and passes the error through', async () => {
    await withState(async (paths) => {
      const client = scriptedClient({ measurementsError: hevyError('HEVY_SERVER_ERROR') });
      await assert.rejects(syncBodyWeight(client, paths, { nowMs: NOW }), (error) => error.code === 'HEVY_SERVER_ERROR');
      assert.ok(!existsSync(bodyWeightFile(paths)));
    });
  });
});
