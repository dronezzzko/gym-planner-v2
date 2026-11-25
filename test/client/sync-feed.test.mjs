// Fixture-based tests of the incremental sync (package S4-04, DESIGN.md 4.4: "the user-kg events fixtures"). The
// account is the local fake of the Hevy API (test/fake-hevy/state.mjs, seeded from test/fixtures/hevy/user-kg/ and
// user-lbs/), answered in-process: no socket, no network, no key but the fake's synthetic one. A minimal read-only
// HevyClient (the read methods of DESIGN.md 4.3 and nothing else) pages through the fake's responses, so the tests
// exercise syncWorkouts and syncBodyWeight on the recorded data: the full pull of 2026-11-12, the events feed after
// it (three new workouts, one edit, one deletion), a re-run with nothing new, feeds that miss events, edits made in
// the app, and a feed that moves while it is read.
//
// Expected values come from the fixture README, docs/DESIGN.md (4.4, 6d, 7.2) and
// docs/design/reconciliation-and-sync.md (2.2, 2.3.1, E15, E16), never from running the implementation.

import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { canonicalJson, sha256Hex } from '../../engine/util/canonical.mjs';
import { EngineError } from '../../engine/util/errors.mjs';
import { statePaths } from '../../engine/util/fsx.mjs';
import { parseInstant } from '../../engine/util/time.mjs';
import { makeTempState } from '../helpers/temp-state.mjs';
import { createFakeClock, createFakeState, DEFAULT_FAKE_KEY } from '../fake-hevy/state.mjs';
import * as canonicalModule from '../../engine/sync/canonical.mjs';
import * as cacheModule from '../../engine/sync/cache.mjs';

const api = { ...canonicalModule, ...cacheModule };
const { applyEvents, nextCursor, syncWorkouts, syncBodyWeight, loadWorkoutCache, canonWorkout } = api;

function syncParams() {
  for (const name of ['DEFAULT_SYNC_PARAMS', 'SYNC_PARAMS', 'SYNC_DEFAULTS', 'DEFAULT_PARAMS', 'defaultSyncParams']) {
    const value = cacheModule[name] ?? canonicalModule[name];
    if (typeof value === 'function') return value();
    if (value !== null && typeof value === 'object') return value;
  }
  return undefined;
}
const P = syncParams();

const FULL_PULL_AT = '2026-11-12T08:00:00Z';
const AFTER_EVENTS_AT = '2026-11-20T12:00:00Z';
const EDITED_ID = '4a668d20-2e06-4749-9854-f3fec1d95072';
const DELETED_ID = '663e0a20-02f1-42a6-b259-3d0931047c84';
const DELETED_AT = '2026-11-14T07:41:09.512Z';
const NEW_IDS = [
  '13821c3f-88de-453a-bb21-7e203ee5677e',
  '6675d373-3790-4689-bf84-fd4563c9c96e',
  '953d2e33-9327-40b5-9de5-5503aeca6a62',
];
// Personal text in the user-kg fixtures (workout titles, descriptions, exercise notes) that the cache never keeps.
const PERSONAL_TEXTS = ['Back and shoulders', 'Weights corrected after the session.', 'Left and right logged as separate sets.',
  'Seat 4', 'Sunday cardio', 'Easy pace.', 'Missed the last set.', 'Evening Workout', 'Afternoon Workout',
  'Morning Workout', 'fixture_kg', 'Fixture Kg'];
const READ_METHODS = new Set(['getWorkoutEvents', 'getWorkoutCount', 'listAll', 'getWorkout', 'getUserInfo']);

// ---------------------------------------------------------------------------------------------------------------
// Helpers

const clone = (value) => structuredClone(value);
const sorted = (values) => [...values].sort();
const ms = (iso) => {
  const value = parseInstant(iso);
  assert.ok(Number.isFinite(value), `bad test instant ${iso}`);
  return value;
};

function fixture(relPath) {
  return JSON.parse(readFileSync(new URL(`../fixtures/hevy/${relPath}`, import.meta.url), 'utf8'));
}

const FULL_PULL = ['workouts-page-1.json', 'workouts-page-2.json', 'workouts-page-3.json']
  .flatMap((page) => fixture(`user-kg/${page}`).response.body.workouts);
const EVENT_PAGES = ['workout-events-page-1.json', 'workout-events-page-2.json']
  .map((page) => fixture(`user-kg/${page}`).response.body.events);
const RECORDED_EVENTS = EVENT_PAGES.flat();
const EDITED_AFTER = fixture('user-kg/workout-by-id.json').response.body;
const EDITED_BEFORE = FULL_PULL.find((w) => w.id === EDITED_ID);
const DELETED_BODY = FULL_PULL.find((w) => w.id === DELETED_ID);
const NEW_BODIES = NEW_IDS.map((id) => RECORDED_EVENTS.find((e) => e.workout?.id === id).workout);

// The performance-view fingerprint of [SYN 2.3.1] computed independently (checked against E16 in
// test/unit/sync-canonical.test.mjs).
function referenceFingerprint(raw) {
  const byIndex = (a, b) => a.index - b.index;
  const toIso = (text) => new Date(ms(text)).toISOString();
  return sha256Hex(canonicalJson({
    routineId: raw.routine_id ?? null,
    startTime: toIso(raw.start_time),
    endTime: toIso(raw.end_time),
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
  }));
}

// A fake Hevy account answered in-process.
function account(seed, startIso) {
  const clock = createFakeClock(startIso);
  const fake = createFakeState({ seed, clock });
  return { fake, clock, control: fake.control, nowMs: () => ms(fake.now()) };
}

// A read-only HevyClient over the fake (DESIGN.md 4.3 read methods). `dropEventIds` hides events from the feed, as
// when Hevy's undocumented `since` misses them (H-RD-4); `afterEventsCall(n)` runs after the n-th feed read.
function fakeClient(acct, { dropEventIds = [], afterEventsCall } = {}) {
  const requests = [];
  const calls = [];
  let eventCalls = 0;

  function get(path, query = {}) {
    const q = Object.fromEntries(Object.entries(query)
      .filter(([, value]) => value !== undefined && value !== null)
      .map(([name, value]) => [name, String(value)]));
    requests.push({ method: 'GET', path, query: q });
    const res = acct.fake.handle({ method: 'GET', path, query: q, apiKey: DEFAULT_FAKE_KEY, bodyText: '',
      contentType: undefined });
    if (res.status === 404) return null;
    if (res.status !== 200) {
      throw new EngineError('HEVY_SERVER_ERROR', `The fake answered ${res.status}.`, { method: 'GET', path, status: res.status });
    }
    return JSON.parse(res.body);
  }

  async function pages(path, listKey, query, pageSize, startPage, onPage) {
    const items = [];
    let pageCount = 0;
    for (let page = startPage; ; page += 1) {
      const body = get(path, { ...query, page, pageSize });
      if (body === null) break;
      pageCount = body.page_count;
      const list = body[listKey] ?? [];
      if (list.length === 0) break;
      items.push(...list);
      if (typeof onPage === 'function') await onPage(clone(list), page, pageCount);
      if (page >= pageCount) break;
    }
    return { items, pageCount };
  }

  const LISTS = {
    workouts: ['/v1/workouts', 'workouts', 10],
    body_measurements: ['/v1/body_measurements', 'body_measurements', 10],
    routines: ['/v1/routines', 'routines', 10],
    routine_folders: ['/v1/routine_folders', 'routine_folders', 10],
    exercise_templates: ['/v1/exercise_templates', 'exercise_templates', 100],
  };

  return {
    requests,
    calls,
    get eventCalls() {
      return eventCalls;
    },
    async getUserInfo() {
      calls.push({ method: 'getUserInfo' });
      const data = get('/v1/user/info').data;
      return { weightUnit: data.weight_unit, distanceUnit: data.distance_unit, isPro: data.is_pro === true };
    },
    async getWorkoutEvents(since, options = {}) {
      calls.push({ method: 'getWorkoutEvents', since });
      const query = since === null || since === undefined ? {} : { since };
      const { items, pageCount } = await pages('/v1/workouts/events', 'events', query, 10, options?.startPage ?? 1,
        options?.onPage);
      const events = items.filter((event) => !dropEventIds.includes(event.workout?.id ?? event.id));
      const n = eventCalls;
      eventCalls += 1;
      if (typeof afterEventsCall === 'function') afterEventsCall(n);
      return { events, pages: pageCount, complete: true, nextPage: null };
    },
    async getWorkoutCount() {
      calls.push({ method: 'getWorkoutCount' });
      return get('/v1/workouts/count').workout_count;
    },
    async listAll(resource, options = {}) {
      calls.push({ method: 'listAll', resource });
      const list = LISTS[resource];
      if (!list) throw new Error(`fake client: unknown resource ${resource}`);
      const { items } = await pages(list[0], list[1], {}, list[2], options?.startPage ?? 1, options?.onPage);
      return { items, complete: true, nextPage: null };
    },
    async getWorkout(id) {
      calls.push({ method: 'getWorkout', id });
      return get(`/v1/workouts/${encodeURIComponent(id)}`);
    },
  };
}

function cachePath(paths) {
  return `${paths.cache}/hevy/workouts.json`;
}

function readCacheText(paths) {
  return readFileSync(cachePath(paths), 'utf8');
}

function readCache(paths) {
  return JSON.parse(readCacheText(paths));
}

function liveIds(cache) {
  return sorted(Object.entries(cache.workouts).filter(([, entry]) => entry.deleted === null).map(([id]) => id));
}

function assertReadOnly(client) {
  for (const call of client.calls) assert.ok(READ_METHODS.has(call.method), `unexpected client call ${call.method}`);
  for (const request of client.requests) assert.equal(request.method, 'GET');
}

function assertNothingPersonal(text) {
  for (const personal of PERSONAL_TEXTS) assert.ok(!text.includes(personal), `the cache keeps "${personal}"`);
  assert.ok(!text.includes(DEFAULT_FAKE_KEY), 'the cache holds the API key');
}

function emptyCache(since) {
  return { schema: 'workout-cache/1', since, lastFullPullAt: null, knownIds: [], workouts: {} };
}

async function withState(fn) {
  const state = makeTempState({ label: 'sync-feed' });
  try {
    return await fn(statePaths(state.env), state);
  } finally {
    state.cleanup();
  }
}

// ---------------------------------------------------------------------------------------------------------------

describe('the user-kg fixtures themselves', () => {
  test('the full pull holds 26 workouts and the recorded feed 10 updated events and 1 deletion', () => {
    assert.equal(FULL_PULL.length, 26);
    assert.equal(fixture('user-kg/workouts-count.json').response.body.workout_count, 26);
    assert.equal(RECORDED_EVENTS.filter((e) => e.type === 'updated').length, 10);
    assert.deepEqual(RECORDED_EVENTS.filter((e) => e.type === 'deleted'), [{ type: 'deleted', id: DELETED_ID, deleted_at: DELETED_AT }]);
    assert.ok(EDITED_BEFORE && DELETED_BODY && NEW_BODIES.every(Boolean));
    assert.notEqual(referenceFingerprint(EDITED_BEFORE), referenceFingerprint(EDITED_AFTER));
  });
});

describe('applyEvents on the recorded event pages (since 2026-11-01T00:00:00Z)', () => {
  function fullPullCache() {
    const workouts = {};
    for (const raw of FULL_PULL) {
      workouts[raw.id] = { fingerprint: referenceFingerprint(raw), deleted: null, body: canonWorkout(raw), previous: [] };
    }
    return { schema: 'workout-cache/1', since: '2026-11-01T00:00:00Z', lastFullPullAt: '2026-11-12T08:00:00.000Z',
      knownIds: sorted(FULL_PULL.map((w) => w.id)), workouts };
  }

  test('three new workouts, the edited one amended, the deleted one tombstoned: 28 known', () => {
    const start = fullPullCache();
    const { cache, counts } = applyEvents(start, RECORDED_EVENTS, P);
    assert.equal(counts.deleted, 1);
    assert.equal(counts.unknown, 0);
    for (const raw of NEW_BODIES) {
      assert.equal(cache.workouts[raw.id].fingerprint, referenceFingerprint(raw));
      assert.deepEqual(cache.workouts[raw.id].body, canonWorkout(raw));
    }
    const edited = cache.workouts[EDITED_ID];
    assert.equal(edited.fingerprint, referenceFingerprint(EDITED_AFTER));
    assert.deepEqual(edited.previous, [{ fingerprint: referenceFingerprint(EDITED_BEFORE), body: canonWorkout(EDITED_BEFORE) }]);
    assert.deepEqual(cache.workouts[DELETED_ID].deleted, { at: DELETED_AT, source: 'feed' });
    assert.deepEqual(cache.workouts[DELETED_ID].body, canonWorkout(DELETED_BODY));
    assert.equal(cache.knownIds.length, 28);
    assert.ok(!cache.knownIds.includes(DELETED_ID));
    for (const raw of FULL_PULL.filter((w) => w.id !== EDITED_ID && w.id !== DELETED_ID)) {
      assert.deepEqual(cache.workouts[raw.id], start.workouts[raw.id], `${raw.id} is re-delivered unchanged`);
    }
    assertNothingPersonal(JSON.stringify(cache));
  });

  test('the pages in either order, or the whole feed reversed, give the same cache', () => {
    const forward = applyEvents(fullPullCache(), RECORDED_EVENTS, P).cache;
    assert.deepEqual(applyEvents(fullPullCache(), [...EVENT_PAGES[1], ...EVENT_PAGES[0]], P).cache, forward);
    assert.deepEqual(applyEvents(fullPullCache(), [...RECORDED_EVENTS].reverse(), P).cache, forward);
  });

  test('applying the same feed twice is a fixed point (R-09-011: no duplicates)', () => {
    const once = applyEvents(fullPullCache(), RECORDED_EVENTS, P).cache;
    const twice = applyEvents(once, RECORDED_EVENTS, P).cache;
    assert.deepEqual(twice, once);
    assert.equal(Object.keys(twice.workouts).length, 29);
  });

  test('the next cursor is the newest event (2026-11-18T18:27:01.509Z) minus 7 days, floored', () => {
    const { cache } = applyEvents(fullPullCache(), RECORDED_EVENTS, P);
    const newest = Math.max(...RECORDED_EVENTS.map((e) => ms(e.workout?.updated_at ?? e.deleted_at)));
    assert.equal(newest, ms('2026-11-18T18:27:01.509Z'));
    assert.equal(nextCursor({ ...cache, since: '2026-11-01T00:00:00Z' }, newest, P), '2026-11-11T18:27:01Z');
  });

  test('from an empty cache the feed alone gives 10 live workouts and a tombstone without a body', () => {
    const { cache } = applyEvents(emptyCache(null), RECORDED_EVENTS, P);
    assert.equal(liveIds(cache).length, 10);
    assert.deepEqual(cache.workouts[DELETED_ID].deleted, { at: DELETED_AT, source: 'feed' });
    assert.equal(cache.workouts[DELETED_ID].body ?? null, null, 'never seen: only deleted_at is recorded');
    assert.ok(!cache.knownIds.includes(DELETED_ID));
  });
});

describe('syncWorkouts against the user-kg account: full pull, the feed, then nothing new', () => {
  let state;
  let paths;
  let acct;
  before(() => {
    state = makeTempState({ label: 'sync-feed' });
    paths = statePaths(state.env);
    acct = account('user-kg', FULL_PULL_AT);
  });
  after(() => state.cleanup());

  test('phase 1, 2026-11-12T08:00Z: the first sync is a full pull of the 26 recorded workouts', async () => {
    const client = fakeClient(acct);
    const nowMs = acct.nowMs();
    const report = await syncWorkouts(client, paths, { nowMs });
    assertReadOnly(client);
    assert.equal(report.fullPull, true);
    assert.equal(report.complete, true);
    assert.equal(report.feedUnsettled, false);
    assert.equal(report.countCheck.remote, 26);
    assert.deepEqual(sorted(report.newIds), sorted(FULL_PULL.map((w) => w.id)));
    assert.deepEqual(report.amendedIds, []);
    assert.deepEqual(report.deletedIds, []);

    const text = readCacheText(paths);
    const cache = JSON.parse(text);
    assert.equal(cache.schema, 'workout-cache/1');
    assert.equal(cache.since, '2026-11-05T08:00:00Z');
    assert.equal(parseInstant(cache.lastFullPullAt), nowMs);
    assert.deepEqual(sorted(cache.knownIds), sorted(FULL_PULL.map((w) => w.id)));
    for (const raw of FULL_PULL) {
      const entry = cache.workouts[raw.id];
      assert.equal(entry.deleted, null, raw.id);
      assert.equal(entry.fingerprint, referenceFingerprint(raw), raw.id);
      assert.deepEqual(entry.body, canonWorkout(raw), raw.id);
    }
    assert.equal(cache.workouts[EDITED_ID].body.exercises[0].sets[0].weightKg, 25, 'the copy before the edit');
    assertNothingPersonal(text);
    for (const file of state.listFiles()) assert.ok(file.startsWith('.cache/hevy/'), `${file} is outside .cache/hevy/`);
  });

  test('phase 2, 2026-11-20T12:00Z: the feed from the stored cursor brings 3 new, 1 edit, 1 deletion; counts agree', async () => {
    acct.clock.advance(ms(AFTER_EVENTS_AT) - ms(FULL_PULL_AT));
    const client = fakeClient(acct);
    const report = await syncWorkouts(client, paths, { nowMs: acct.nowMs() });
    assertReadOnly(client);

    const feedCalls = client.calls.filter((c) => c.method === 'getWorkoutEvents');
    assert.ok(feedCalls.length >= 1);
    for (const call of feedCalls) assert.equal(call.since, '2026-11-05T08:00:00Z', 'R-09-006: since from the stored state');
    assert.equal(client.calls.filter((c) => c.method === 'listAll' && c.resource === 'workouts').length, 0, 'no full pull');

    assert.deepEqual(sorted(report.newIds), NEW_IDS);
    assert.deepEqual(sorted(report.amendedIds), [EDITED_ID]);
    assert.deepEqual(sorted(report.deletedIds), [DELETED_ID]);
    assert.equal(report.fullPull, false);
    assert.deepEqual(report.countCheck, { remote: 28, known: 28 });
    assert.equal(report.feedUnsettled, false);
    assert.equal(report.complete, true);

    const text = readCacheText(paths);
    const cache = JSON.parse(text);
    assert.equal(cache.since, '2026-11-11T18:27:01Z');
    assert.equal(parseInstant(cache.lastFullPullAt), ms(FULL_PULL_AT), 'no full pull, so lastFullPullAt stays');
    const fakeIds = sorted(acct.control.snapshot().workouts.map((w) => w.id));
    assert.equal(fakeIds.length, 28);
    assert.deepEqual(sorted(cache.knownIds), fakeIds);
    assert.deepEqual(liveIds(cache), fakeIds);
    const edited = cache.workouts[EDITED_ID];
    assert.equal(edited.fingerprint, referenceFingerprint(EDITED_AFTER));
    assert.deepEqual(edited.body, canonWorkout(EDITED_AFTER));
    assert.equal(edited.body.exercises[0].sets[0].weightKg, 27.5);
    assert.deepEqual(edited.previous, [{ fingerprint: referenceFingerprint(EDITED_BEFORE), body: canonWorkout(EDITED_BEFORE) }]);
    assert.deepEqual(cache.workouts[DELETED_ID].deleted, { at: DELETED_AT, source: 'feed' });
    assert.deepEqual(cache.workouts[DELETED_ID].body, canonWorkout(DELETED_BODY));
    for (const raw of NEW_BODIES) assert.equal(cache.workouts[raw.id].fingerprint, referenceFingerprint(raw));
    assertNothingPersonal(text);
  });

  test('phase 3, straight after: nothing new, the cache byte-identical (I3)', async () => {
    const before = readCacheText(paths);
    acct.clock.advance(60_000);
    const client = fakeClient(acct);
    const report = await syncWorkouts(client, paths, { nowMs: acct.nowMs() });
    for (const call of client.calls.filter((c) => c.method === 'getWorkoutEvents')) {
      assert.equal(call.since, '2026-11-11T18:27:01Z');
    }
    assert.deepEqual(report.newIds, []);
    assert.deepEqual(report.amendedIds, []);
    assert.deepEqual(report.deletedIds, []);
    assert.equal(report.fullPull, false);
    assert.deepEqual(report.countCheck, { remote: 28, known: 28 });
    assert.equal(readCacheText(paths), before);
    const loaded = loadWorkoutCache(paths);
    assert.equal(loaded.since, '2026-11-11T18:27:01Z');
  });
});

describe('the count check catches what the feed misses (H-RD-4; [SYN 2.2 step 4], 5)', () => {
  async function firstSync(paths, acct) {
    await syncWorkouts(fakeClient(acct), paths, { nowMs: acct.nowMs() });
  }

  test('a new workout missing from the feed: count 28 against 27 known, a full pull brings it in', async () => {
    await withState(async (paths) => {
      const acct = account('user-kg', FULL_PULL_AT);
      await firstSync(paths, acct);
      acct.clock.advance(ms(AFTER_EVENTS_AT) - ms(FULL_PULL_AT));
      const missing = NEW_IDS[0];
      const client = fakeClient(acct, { dropEventIds: [missing] });
      const nowMs = acct.nowMs();
      const report = await syncWorkouts(client, paths, { nowMs });
      assert.equal(report.fullPull, true);
      assert.equal(report.countCheck.remote, 28);
      assert.deepEqual(sorted(report.newIds), NEW_IDS);
      assert.deepEqual(sorted(report.deletedIds), [DELETED_ID]);
      const cache = readCache(paths);
      assert.equal(parseInstant(cache.lastFullPullAt), nowMs);
      assert.deepEqual(sorted(cache.knownIds), sorted(acct.control.snapshot().workouts.map((w) => w.id)));
      assert.equal(cache.workouts[missing].fingerprint, referenceFingerprint(NEW_BODIES[0]));
      assert.deepEqual(cache.workouts[DELETED_ID].deleted, { at: DELETED_AT, source: 'feed' });
    });
  });

  test('a deletion missing from the feed: the complete pull tombstones it (deleted_at null, source full-pull)', async () => {
    await withState(async (paths) => {
      const acct = account('user-kg', FULL_PULL_AT);
      await firstSync(paths, acct);
      acct.clock.advance(ms(AFTER_EVENTS_AT) - ms(FULL_PULL_AT));
      const report = await syncWorkouts(fakeClient(acct, { dropEventIds: [DELETED_ID] }), paths, { nowMs: acct.nowMs() });
      assert.equal(report.fullPull, true);
      assert.deepEqual(sorted(report.deletedIds), [DELETED_ID]);
      const cache = readCache(paths);
      assert.deepEqual(cache.workouts[DELETED_ID].deleted, { at: null, source: 'full-pull' });
      assert.deepEqual(cache.workouts[DELETED_ID].body, canonWorkout(DELETED_BODY));
      assert.equal(cache.knownIds.length, 28);
      assert.ok(!cache.knownIds.includes(DELETED_ID));
    });
  });

  test('more than 14 days after the last full pull a full pull runs although the counts agree', async () => {
    await withState(async (paths) => {
      const acct = account('user-kg', '2026-11-21T00:00:00Z');
      await firstSync(paths, acct);
      acct.clock.advance(15 * 86_400_000);
      const client = fakeClient(acct);
      const nowMs = acct.nowMs();
      const report = await syncWorkouts(client, paths, { nowMs });
      assert.equal(report.fullPull, true);
      assert.deepEqual(report.newIds, []);
      assert.deepEqual(report.deletedIds, []);
      assert.ok(client.calls.some((c) => c.method === 'listAll' && c.resource === 'workouts'));
      assert.equal(parseInstant(readCache(paths).lastFullPullAt), nowMs);
    });
  });
});

describe('edits made in the app reach the cache through the feed (FakeControl)', () => {
  test('a title edit keeps the fingerprint; a reps edit amends; a new workout, then its deletion', async () => {
    await withState(async (paths) => {
      const acct = account('user-kg', '2026-11-21T00:00:00Z');
      await syncWorkouts(fakeClient(acct), paths, { nowMs: acct.nowMs() });
      const target = NEW_IDS[2];
      const original = readCache(paths).workouts[target];

      acct.clock.advance(3_600_000);
      acct.control.editWorkout(target, { title: 'Renamed in the app', description: 'A private remark.' });
      acct.clock.advance(60_000);
      let report = await syncWorkouts(fakeClient(acct), paths, { nowMs: acct.nowMs() });
      assert.deepEqual(report.amendedIds, [], 'E16: a title or description edit is no performance change');
      let cache = readCache(paths);
      const afterTitleEdit = cache.workouts[target];
      assert.equal(afterTitleEdit.fingerprint, original.fingerprint);
      assert.deepEqual(afterTitleEdit.previous ?? [], []);
      assert.deepEqual({ ...afterTitleEdit.body, updatedAt: null }, { ...original.body, updatedAt: null },
        'the same performance; [SYN 2.2 step 3] upserts the body, so only its updatedAt may move');
      assert.ok(!readCacheText(paths).includes('Renamed in the app'));
      assert.ok(!readCacheText(paths).includes('A private remark.'));

      acct.clock.advance(3_600_000);
      const edited = acct.control.editWorkout(target, (w) => {
        w.exercises[0].sets[0].reps += 1;
      });
      acct.clock.advance(60_000);
      report = await syncWorkouts(fakeClient(acct), paths, { nowMs: acct.nowMs() });
      assert.deepEqual(report.amendedIds, [target]);
      cache = readCache(paths);
      assert.equal(cache.workouts[target].fingerprint, referenceFingerprint(edited));
      assert.deepEqual(cache.workouts[target].previous,
        [{ fingerprint: original.fingerprint, body: afterTitleEdit.body }], 'the body cached before the edit, kept once');

      acct.clock.advance(3_600_000);
      const logged = acct.control.logWorkout({
        startTime: '2026-11-21T02:00:00Z',
        endTime: '2026-11-21T02:45:00Z',
        title: 'Lunch lift',
        exercises: [{ exercise_template_id: '79D0BB3A', sets: [{ weight_kg: 60, reps: 8 }, { weight_kg: 60, reps: 8 }] }],
      });
      acct.clock.advance(60_000);
      report = await syncWorkouts(fakeClient(acct), paths, { nowMs: acct.nowMs() });
      assert.deepEqual(report.newIds, [logged.id]);
      cache = readCache(paths);
      assert.equal(cache.workouts[logged.id].fingerprint, referenceFingerprint(logged));
      assert.ok(cache.knownIds.includes(logged.id));
      assert.ok(!readCacheText(paths).includes('Lunch lift'));

      acct.clock.advance(3_600_000);
      acct.control.deleteWorkout(logged.id);
      const deletedAt = acct.control.snapshot().deleted.workouts.find((w) => w.id === logged.id).deleted_at;
      acct.clock.advance(60_000);
      report = await syncWorkouts(fakeClient(acct), paths, { nowMs: acct.nowMs() });
      assert.deepEqual(report.deletedIds, [logged.id]);
      cache = readCache(paths);
      assert.deepEqual(cache.workouts[logged.id].deleted, { at: deletedAt, source: 'feed' });
      assert.equal(cache.workouts[logged.id].fingerprint, referenceFingerprint(logged));
      assert.ok(!cache.knownIds.includes(logged.id));
      assert.equal(report.fullPull, false);
      assert.equal(cache.knownIds.length, acct.control.snapshot().workouts.length);
    });
  });

  test('a workout logged and deleted between two syncs leaves a body-less tombstone (DELETED_UNSEEN input)', async () => {
    await withState(async (paths) => {
      const acct = account('user-kg', '2026-11-21T00:00:00Z');
      await syncWorkouts(fakeClient(acct), paths, { nowMs: acct.nowMs() });
      acct.clock.advance(3_600_000);
      const logged = acct.control.logWorkout({
        startTime: '2026-11-21T00:10:00Z',
        endTime: '2026-11-21T00:50:00Z',
        exercises: [{ exercise_template_id: '79D0BB3A', sets: [{ weight_kg: 60, reps: 8 }] }],
      });
      acct.clock.advance(3_600_000);
      acct.control.deleteWorkout(logged.id);
      acct.clock.advance(60_000);
      const report = await syncWorkouts(fakeClient(acct), paths, { nowMs: acct.nowMs() });
      assert.deepEqual(report.newIds, []);
      const entry = readCache(paths).workouts[logged.id];
      assert.ok(entry, 'the deletion of a never-seen workout is recorded');
      assert.notEqual(entry.deleted, null);
      assert.equal(entry.deleted.source, 'feed');
      assert.equal(entry.body ?? null, null);
      assert.ok(!readCache(paths).knownIds.includes(logged.id));
    });
  });
});

describe('the settle re-read against a feed that moves while it is read ([SYN 2.2 step 2])', () => {
  test('a workout saved during the first read is found by the re-read, without a full pull', async () => {
    await withState(async (paths) => {
      const acct = account('user-kg', '2026-11-21T00:00:00Z');
      await syncWorkouts(fakeClient(acct), paths, { nowMs: acct.nowMs() });
      acct.clock.advance(3_600_000);
      let logged = null;
      const client = fakeClient(acct, {
        afterEventsCall: (n) => {
          if (n !== 0) return;
          acct.clock.advance(1_000);
          logged = acct.control.logWorkout({
            startTime: '2026-11-21T00:15:00Z',
            endTime: '2026-11-21T00:55:00Z',
            exercises: [{ exercise_template_id: '79D0BB3A', sets: [{ weight_kg: 62.5, reps: 6 }] }],
          });
        },
      });
      const report = await syncWorkouts(client, paths, { nowMs: acct.nowMs() });
      assert.ok(client.eventCalls >= 2, 'the feed is read again');
      assert.equal(report.feedUnsettled, false);
      assert.deepEqual(report.newIds, [logged.id]);
      assert.equal(report.fullPull, false);
      assert.equal(client.calls.filter((c) => c.method === 'listAll' && c.resource === 'workouts').length, 0);
      assert.equal(readCache(paths).workouts[logged.id].fingerprint, referenceFingerprint(logged));
    });
  });
});

describe('the user-lbs account: pound loads are cached exactly as Hevy stores them', () => {
  test('225 lb stored two ways keeps both kilogram values', async () => {
    await withState(async (paths) => {
      const acct = account('user-lbs', '2026-11-21T00:00:00Z');
      const report = await syncWorkouts(fakeClient(acct), paths, { nowMs: acct.nowMs() });
      const raws = fixture('user-lbs/workouts-page-1.json').response.body.workouts;
      assert.equal(report.fullPull, true);
      assert.equal(report.countCheck.remote, 10);
      const cache = readCache(paths);
      assert.deepEqual(sorted(cache.knownIds), sorted(raws.map((w) => w.id)));
      for (const raw of raws) assert.equal(cache.workouts[raw.id].fingerprint, referenceFingerprint(raw), raw.id);
      const weights = Object.values(cache.workouts).flatMap((e) => e.body.exercises.flatMap((x) => x.sets.map((s) => s.weightKg)));
      assert.ok(weights.includes(102.05840462301894), '225 lb as lb / 2.20462');
      assert.ok(weights.includes(102.05828325), '225 lb as lb x 0.45359237');
    });
  });
});

describe('syncBodyWeight against the fake (DESIGN.md 4.4, 6d)', () => {
  test('user-kg: 5 dated weights (the fat-only entry skipped), latest 2026-11-15, trend covered', async () => {
    await withState(async (paths, state) => {
      const acct = account('user-kg', AFTER_EVENTS_AT);
      const client = fakeClient(acct);
      const result = await syncBodyWeight(client, paths, { nowMs: acct.nowMs() });
      assertReadOnly(client);
      assert.deepEqual(result.latest, { date: '2026-11-15', weightKg: 81.4 });
      assert.equal(result.entries, 5);
      assert.equal(result.trendCovered, true, '2026-11-01 and 2026-11-15 are 14 days apart within 28 days');
      const file = JSON.parse(readFileSync(`${paths.cache}/hevy/body-weight.json`, 'utf8'));
      assert.equal(file.schema, 'body-weight/1');
      assert.deepEqual(file.entries, [
        { date: '2026-07-05', weightKg: 81 },
        { date: '2026-08-02', weightKg: 80.2 },
        { date: '2026-10-12', weightKg: 83 },
        { date: '2026-11-01', weightKg: 82.1 },
        { date: '2026-11-15', weightKg: 81.4 },
      ]);
      assert.deepEqual(state.listFiles(), ['.cache/hevy/body-weight.json']);
    });
  });

  test('user-lbs: pound conversions kept as stored, trend covered (2026-10-25 to 2026-11-15)', async () => {
    await withState(async (paths) => {
      const acct = account('user-lbs', '2026-11-21T00:00:00Z');
      const result = await syncBodyWeight(fakeClient(acct), paths, { nowMs: acct.nowMs() });
      assert.deepEqual(result.latest, { date: '2026-11-15', weightKg: 82.55381134 });
      assert.equal(result.entries, 3);
      assert.equal(result.trendCovered, true);
      const file = JSON.parse(readFileSync(`${paths.cache}/hevy/body-weight.json`, 'utf8'));
      assert.deepEqual(file.entries, [
        { date: '2026-10-04', weightKg: 83.91458845 },
        { date: '2026-10-25', weightKg: 83.2342988814399 },
        { date: '2026-11-15', weightKg: 82.55381134 },
      ]);
    });
  });

  test('an account without measurements: latest null, 0 entries, trend not covered', async () => {
    await withState(async (paths) => {
      const acct = account('empty', '2026-11-21T00:00:00Z');
      const result = await syncBodyWeight(fakeClient(acct), paths, { nowMs: acct.nowMs() });
      assert.equal(result.latest, null);
      assert.equal(result.entries, 0);
      assert.equal(result.trendCovered, false);
    });
  });
});

describe('through the S4-03 HevyClient (createHevyClient, its fetch injected over the fake: no socket)', () => {
  const COMMAND_DEADLINE_MS = 90_000; // DESIGN.md 7.3: the client's default network phase

  // `onRequest({method, path, query}, advance)` runs before the fake answers; `advance(ms)` moves the client's clock.
  function realClient(acct, requests, { onRequest } = {}) {
    return import('../../engine/hevy/client.mjs').then(({ createHevyClient }) => {
      let clientNow = acct.nowMs();
      const advance = (byMs) => {
        clientNow += byMs;
      };
      const fetchImpl = async (url, init = {}) => {
        const target = new URL(url);
        const headers = new Headers(init.headers ?? {});
        const method = init.method ?? 'GET';
        const query = Object.fromEntries(target.searchParams);
        requests.push({ method, path: target.pathname, query, body: init.body ?? null });
        if (typeof onRequest === 'function') onRequest({ method, path: target.pathname, query }, advance);
        const res = acct.fake.handle({
          method,
          path: target.pathname,
          query: { ...query },
          apiKey: headers.get('api-key') ?? undefined,
          bodyText: typeof init.body === 'string' ? init.body : '',
          contentType: headers.get('content-type') ?? undefined,
        });
        return new Response(res.body === '' ? null : res.body, {
          status: res.status,
          headers: res.contentType ? { 'content-type': res.contentType } : {},
        });
      };
      return createHevyClient({
        key: DEFAULT_FAKE_KEY,
        baseUrl: 'http://127.0.0.1:65535',
        testMode: true,
        fetchImpl,
        now: () => clientNow,
        sleep: async (waitMs) => {
          clientNow += waitMs;
        },
      });
    });
  }

  test('user-kg: the full pull, then the recorded feed, sending only GET requests', async () => {
    await withState(async (paths) => {
      const acct = account('user-kg', FULL_PULL_AT);
      const requests = [];
      const first = await syncWorkouts(await realClient(acct, requests), paths, { nowMs: acct.nowMs() });
      assert.equal(first.fullPull, true);
      assert.equal(first.complete, true);
      assert.deepEqual(sorted(first.newIds), sorted(FULL_PULL.map((w) => w.id)));
      assert.equal(readCache(paths).since, '2026-11-05T08:00:00Z');

      acct.clock.advance(ms(AFTER_EVENTS_AT) - ms(FULL_PULL_AT));
      const second = await syncWorkouts(await realClient(acct, requests), paths, { nowMs: acct.nowMs() });
      assert.deepEqual(sorted(second.newIds), NEW_IDS);
      assert.deepEqual(sorted(second.amendedIds), [EDITED_ID]);
      assert.deepEqual(sorted(second.deletedIds), [DELETED_ID]);
      assert.equal(second.fullPull, false);
      assert.deepEqual(second.countCheck, { remote: 28, known: 28 });
      assert.equal(second.complete, true);

      const cache = readCache(paths);
      assert.equal(cache.since, '2026-11-11T18:27:01Z');
      assert.deepEqual(sorted(cache.knownIds), sorted(acct.control.snapshot().workouts.map((w) => w.id)));
      assert.deepEqual(cache.workouts[DELETED_ID].deleted, { at: DELETED_AT, source: 'feed' });
      assert.equal(cache.workouts[EDITED_ID].fingerprint, referenceFingerprint(EDITED_AFTER));
      assertNothingPersonal(readCacheText(paths));

      assert.ok(requests.length > 0);
      for (const request of requests) {
        assert.equal(request.method, 'GET', `${request.method} ${request.path}`);
        assert.equal(request.body, null);
        assert.ok(request.path.startsWith('/v1/workouts'), `sync read ${request.path}`);
      }
    });
  });

  test('R-09-009: a 3-page feed the deadline stops after page 2 leaves the cache byte-identical; the next run applies it', async () => {
    const eventPages = (requests) => requests.filter((r) => r.path === '/v1/workouts/events').map((r) => r.query.page);
    const cursorText = (msValue) => new Date(Math.floor(msValue / 1000) * 1000).toISOString().replace('.000Z', 'Z');
    await withState(async (paths) => {
      const acct = account('user-kg', '2026-11-21T00:00:00Z');
      await syncWorkouts(fakeClient(acct), paths, { nowMs: acct.nowMs() });
      const cursor = readCache(paths).since;
      assert.equal(cursor, '2026-11-14T00:00:00Z', 'the first sync: the pull start minus 7 days');

      const logged = [];
      for (let k = 0; k < 21; k += 1) {
        acct.clock.advance(60_000);
        const at = acct.nowMs();
        logged.push(acct.control.logWorkout({
          startTime: new Date(at - 2_700_000).toISOString(),
          endTime: new Date(at - 300_000).toISOString(),
          exercises: [{ exercise_template_id: '79D0BB3A', sets: [{ weight_kg: 60 + k, reps: 8 }] }],
        }));
      }
      acct.clock.advance(60_000);
      const firstPage = acct.fake.handle({ method: 'GET', path: '/v1/workouts/events',
        query: { since: cursor, page: '1', pageSize: '10' }, apiKey: DEFAULT_FAKE_KEY, bodyText: '', contentType: undefined });
      assert.equal(JSON.parse(firstPage.body).page_count, 3, 'the 21 workouts and 4 recorded events since the cursor');
      const before = readCacheText(paths);

      const stoppedRequests = [];
      const stopped = await realClient(acct, stoppedRequests, {
        onRequest: ({ path, query }, advance) => {
          if (path === '/v1/workouts/events' && query.page === '2') advance(COMMAND_DEADLINE_MS + 1);
        },
      });
      const first = await syncWorkouts(stopped, paths, { nowMs: acct.nowMs() });
      assert.deepEqual(eventPages(stoppedRequests), ['1', '2'], 'the deadline passed while page 2 was read; page 3 never started');
      for (const request of stoppedRequests) assert.equal(request.method, 'GET');
      assert.equal(first.complete, false);
      assert.equal(readCacheText(paths), before, 'nothing read from pages 1 and 2 is committed');

      const requests = [];
      let cacheAtLastPage = null;
      const client = await realClient(acct, requests, {
        onRequest: ({ path, query }) => {
          if (path === '/v1/workouts/events' && query.page === '3' && cacheAtLastPage === null) cacheAtLastPage = readCacheText(paths);
        },
      });
      const second = await syncWorkouts(client, paths, { nowMs: acct.nowMs() });
      assert.deepEqual(eventPages(requests).slice(0, 3), ['1', '2', '3']);
      assert.equal(cacheAtLastPage, before, 'the cache is not written before the last page is read');
      for (const request of requests) assert.equal(request.method, 'GET');
      assert.equal(second.complete, true);
      assert.equal(second.fullPull, false);
      assert.deepEqual(sorted(second.newIds), sorted(logged.map((w) => w.id)));

      const cache = readCache(paths);
      for (const raw of logged) assert.equal(cache.workouts[raw.id]?.fingerprint, referenceFingerprint(raw), raw.id);
      assert.deepEqual(cache.workouts[DELETED_ID].deleted, { at: DELETED_AT, source: 'feed' }, 'the oldest event, on page 3');
      assert.equal(cache.workouts[DELETED_ID].body ?? null, null, 'deleted before the first sync: never seen');
      const newest = Math.max(...logged.map((w) => ms(w.updated_at)));
      assert.equal(cache.since, cursorText(Math.max(ms(cursor), newest - 7 * 86_400_000)));
      assert.deepEqual(sorted(cache.knownIds), sorted(acct.control.snapshot().workouts.map((w) => w.id)));
      assertNothingPersonal(readCacheText(paths));
    });
  });
});
