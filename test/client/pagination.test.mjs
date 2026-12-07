import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { createHevyClient } from '../../engine/hevy/client.mjs';
import { createFakeClock, startFakeHevy } from '../fake-hevy/server.mjs';
import {
  blockNetwork,
  scrubHevyEnv,
  createFixtureFetch,
  createTestClock,
  FIXTURE_BASE_URL,
  fixtureBody,
  jsonResponse,
  loopbackFetch,
  TEST_KEY,
} from '../helpers/fixture-fetch.mjs';

const T0 = Date.parse('2026-11-24T09:00:00.000Z');
const WORKOUT_ID = '4a668d20-2e06-4749-9854-f3fec1d95072';
const TEMPLATE_ID = 'b58f93c5-e752-4fa3-bb84-89e5dc516822';
const ROUTINE_ID = '5b2ab5ff-3577-42c2-a208-dc0551a7797b';

// Page sizes of DESIGN 7.2 (H-RD-2 to H-RD-8): 10 for every list but templates, which take 100.
const PAGE_SIZE = { workouts: '10', routines: '10', routine_folders: '10', body_measurements: '10', exercise_templates: '100' };
const LIST_PATH = {
  workouts: '/v1/workouts',
  routines: '/v1/routines',
  routine_folders: '/v1/routine_folders',
  body_measurements: '/v1/body_measurements',
  exercise_templates: '/v1/exercise_templates',
};

// DESIGN 4.3 types `deadlineMs` as a number without saying whether it is a duration or an instant. The deadline tests
// below leave it out, so the client's network phase is 7.3's default, COMMAND_DEADLINE_MS (90 s from its creation).

let network;
let environment;
before(() => {
  network = blockNetwork();
  environment = scrubHevyEnv();
});
after(() => {
  network.restore();
  environment.restore();
  assert.deepEqual(network.attempts, [], 'no request may reach the global fetch');
});

function fixtureClient(ff, opts = {}) {
  const clock = opts.clock ?? createTestClock(T0);
  const client = createHevyClient({
    key: TEST_KEY,
    baseUrl: FIXTURE_BASE_URL,
    testMode: true,
    fetchImpl: ff.fetch,
    sleep: clock.sleep,
    now: clock.now,
    ...opts.client,
  });
  return { client, clock };
}

function recordedItems(files, key) {
  return files.flatMap((file) => fixtureBody(file)[key]);
}

const idsOf = (items) => items.map((item) => String(item.id)).sort();
// The API reads a missing page as 1 (H-RD-2), so a first request without `page` counts as page 1; pageSize is always sent.
const pageOf = (call) => call.query.page ?? '1';
const pagesOf = (calls) => calls.map((call) => [pageOf(call), call.query.pageSize]);

function workoutPage(page, pageCount, items) {
  return jsonResponse(200, { page, page_count: pageCount, workouts: items });
}

describe('listAll pages every list from 1 to page_count at the documented page size (DESIGN 7.2, R-11-034)', () => {
  test('user-kg workouts: pages 1 to 3 at pageSize 10 give all 26 workouts', async () => {
    const ff = createFixtureFetch({ scenarios: ['user-kg'] });
    const { client } = fixtureClient(ff);
    const result = await client.listAll('workouts');
    const expected = recordedItems(
      ['user-kg/workouts-page-1.json', 'user-kg/workouts-page-2.json', 'user-kg/workouts-page-3.json'],
      'workouts',
    );
    assert.equal(expected.length, 26);
    assert.equal(result.items.length, 26);
    assert.deepEqual(idsOf(result.items), idsOf(expected));
    assert.equal(result.complete, true);
    assert.equal(result.nextPage, null);
    assert.deepEqual(ff.calls.map((c) => [c.method, c.path]), Array(3).fill(['GET', '/v1/workouts']));
    assert.deepEqual(pagesOf(ff.calls), [['1', '10'], ['2', '10'], ['3', '10']]);
    assert.deepEqual(ff.misses, []);
  });

  test('onPage receives each page with its number and page_count', async () => {
    const ff = createFixtureFetch({ scenarios: ['user-kg'] });
    const { client } = fixtureClient(ff);
    const seen = [];
    await client.listAll('workouts', { onPage: (items, page, pageCount) => seen.push([items.length, page, pageCount]) });
    assert.deepEqual(seen, [[10, 1, 3], [10, 2, 3], [6, 3, 3]]);
  });

  for (const [resource, count, scenario] of [
    ['routines', 5, 'user-kg'],
    ['routine_folders', 3, 'user-kg'],
    ['body_measurements', 6, 'user-kg'],
    ['exercise_templates', 43, 'user-kg'],
    ['workouts', 10, 'user-lbs'],
    ['body_measurements', 3, 'user-lbs'],
    ['exercise_templates', 41, 'user-lbs'],
  ]) {
    test(`${scenario} ${resource}: ${count} items, every request at pageSize ${PAGE_SIZE[resource]}`, async () => {
      const ff = createFixtureFetch({ scenarios: [scenario] });
      const { client } = fixtureClient(ff);
      const result = await client.listAll(resource);
      assert.equal(result.items.length, count);
      assert.equal(new Set(result.items.map((item) => String(item.id))).size, count, 'no item twice');
      assert.equal(result.complete, true);
      assert.ok(ff.calls.length >= 1);
      for (const call of ff.calls) {
        assert.equal(call.method, 'GET');
        assert.equal(call.path, LIST_PATH[resource]);
        assert.equal(call.query.pageSize, PAGE_SIZE[resource]);
      }
      assert.deepEqual(ff.calls.map(pageOf), ['1'], 'one page holds the whole list at this page size');
      assert.deepEqual(ff.misses, []);
    });
  }

  test('the two custom templates of user-kg come back with the 41 built-ins', async () => {
    const ff = createFixtureFetch({ scenarios: ['user-kg'] });
    const { items } = await fixtureClient(ff).client.listAll('exercise_templates');
    assert.deepEqual(idsOf(items.filter((t) => t.is_custom === true)), [
      'b58f93c5-e752-4fa3-bb84-89e5dc516822',
      'bfda897f-3734-4a6b-838e-d7128c2388de',
    ]);
  });

  test('templates over several pages: 250 templates take pages 1 to 3 at pageSize 100', async () => {
    const templates = Array.from({ length: 250 }, (_, i) => ({
      id: `SYN${String(i).padStart(5, '0')}`,
      title: `Synthetic Template ${i}`,
      type: 'weight_reps',
      primary_muscle_group: 'chest',
      secondary_muscle_groups: [],
      equipment: 'machine',
      is_custom: false,
      thumbnail_url: null,
    }));
    const ff = createFixtureFetch({
      routes: [
        {
          path: '/v1/exercise_templates',
          respond: (call) => {
            const size = Number(call.query.pageSize ?? 100);
            if (size > 100) return jsonResponse(400, { error: 'pageSize must be less than or equal to 100' });
            const page = Number(call.query.page ?? 1);
            return jsonResponse(200, {
              page,
              page_count: Math.ceil(templates.length / size),
              exercise_templates: templates.slice((page - 1) * size, page * size),
            });
          },
        },
      ],
    });
    const result = await fixtureClient(ff).client.listAll('exercise_templates');
    assert.equal(result.items.length, 250);
    assert.deepEqual(idsOf(result.items), idsOf(templates));
    assert.deepEqual(pagesOf(ff.calls), [['1', '100'], ['2', '100'], ['3', '100']]);
  });

  test('an empty list (page_count 0) is one request and no items', async () => {
    const ff = createFixtureFetch({ scenarios: ['user-lbs'] });
    const { client } = fixtureClient(ff);
    for (const resource of ['routines', 'routine_folders']) {
      const result = await client.listAll(resource);
      assert.deepEqual(result.items, [], resource);
      assert.equal(result.complete, true, resource);
    }
    assert.deepEqual(pagesOf(ff.calls), [['1', '10'], ['1', '10']]);
  });

  test('an empty page before page_count ends the list', async () => {
    const first = fixtureBody('user-kg/workouts-page-1.json').workouts;
    const ff = createFixtureFetch({
      routes: [
        { path: '/v1/workouts', query: { page: '1', pageSize: '10' }, response: workoutPage(1, 3, first) },
        { path: '/v1/workouts', query: { page: '2', pageSize: '10' }, response: workoutPage(2, 3, []) },
        { path: '/v1/workouts', query: { page: '3', pageSize: '10' }, response: workoutPage(3, 3, first) },
      ],
    });
    const result = await fixtureClient(ff).client.listAll('workouts');
    assert.equal(result.items.length, 10);
    assert.equal(result.complete, true);
    assert.deepEqual(pagesOf(ff.calls), [['1', '10'], ['2', '10']], 'page 3 is never requested');
  });

  for (const [label, notFound] of [
    ['an empty 404', { status: 404, headers: {}, body: '' }],
    ['a JSON 404', jsonResponse(404, { error: 'Page not found' })],
  ]) {
    test(`${label} on a later page ends the list without an error`, async () => {
      const first = fixtureBody('user-kg/workouts-page-1.json').workouts;
      const ff = createFixtureFetch({
        routes: [
          { path: '/v1/workouts', query: { page: '1', pageSize: '10' }, response: workoutPage(1, 3, first) },
          { path: '/v1/workouts', query: { page: '2', pageSize: '10' }, response: notFound },
        ],
      });
      const result = await fixtureClient(ff).client.listAll('workouts');
      assert.equal(result.items.length, 10);
      assert.equal(result.complete, true);
      assert.deepEqual(pagesOf(ff.calls), [['1', '10'], ['2', '10']]);
      assert.deepEqual(ff.misses, []);
    });
  }

  test('page_count is re-read from every page: a list that grows while paging is followed to its new end', async () => {
    const all = recordedItems(['user-kg/workouts-page-1.json', 'user-kg/workouts-page-2.json', 'user-kg/workouts-page-3.json'], 'workouts');
    const ff = createFixtureFetch({
      routes: [
        { path: '/v1/workouts', query: { page: '1', pageSize: '10' }, response: workoutPage(1, 2, all.slice(0, 10)) },
        { path: '/v1/workouts', query: { page: '2', pageSize: '10' }, response: workoutPage(2, 3, all.slice(10, 20)) },
        { path: '/v1/workouts', query: { page: '3', pageSize: '10' }, response: workoutPage(3, 3, all.slice(20)) },
      ],
    });
    const result = await fixtureClient(ff).client.listAll('workouts');
    assert.equal(result.items.length, 26);
    assert.deepEqual(pagesOf(ff.calls), [['1', '10'], ['2', '10'], ['3', '10']]);
  });

  test('page_count is re-read from every page: a list that shrinks while paging stops at its new end', async () => {
    const all = recordedItems(['user-kg/workouts-page-1.json', 'user-kg/workouts-page-2.json'], 'workouts');
    const ff = createFixtureFetch({
      routes: [
        { path: '/v1/workouts', query: { page: '1', pageSize: '10' }, response: workoutPage(1, 3, all.slice(0, 10)) },
        { path: '/v1/workouts', query: { page: '2', pageSize: '10' }, response: workoutPage(2, 2, all.slice(10, 20)) },
      ],
    });
    const result = await fixtureClient(ff).client.listAll('workouts');
    assert.equal(result.items.length, 20);
    assert.equal(result.complete, true);
    assert.deepEqual(pagesOf(ff.calls), [['1', '10'], ['2', '10']]);
    assert.deepEqual(ff.misses, []);
  });

  test('startPage resumes from a later page', async () => {
    const ff = createFixtureFetch({ scenarios: ['user-kg'] });
    const result = await fixtureClient(ff).client.listAll('workouts', { startPage: 2 });
    const expected = recordedItems(['user-kg/workouts-page-2.json', 'user-kg/workouts-page-3.json'], 'workouts');
    assert.deepEqual(idsOf(result.items), idsOf(expected));
    assert.equal(result.complete, true);
    assert.deepEqual(pagesOf(ff.calls), [['2', '10'], ['3', '10']]);
  });
});

describe('the deadline stops a long read with complete: false and a resume point (DESIGN 7.3, 4.3)', () => {
  test('pages that take 100 s each stop a 90-second phase after page 1; startPage then finishes the list', async () => {
    const clock = createTestClock(T0);
    const slow = createFixtureFetch({ scenarios: ['user-kg'], onRequest: () => clock.advance(100_000) });
    const seen = [];
    const { client } = fixtureClient(slow, { clock });
    const first = await client.listAll('workouts', { onPage: (items, page) => seen.push(page) });
    assert.equal(first.complete, false);
    assert.equal(first.nextPage, 2);
    assert.equal(first.items.length, 10);
    assert.deepEqual(seen, [1]);
    assert.deepEqual(pagesOf(slow.calls), [['1', '10']], 'no request is started after the deadline');

    const fast = createFixtureFetch({ scenarios: ['user-kg'] });
    const { client: rerun } = fixtureClient(fast);
    const rest = await rerun.listAll('workouts', { startPage: first.nextPage });
    assert.equal(rest.complete, true);
    const all = [...first.items, ...rest.items];
    assert.equal(new Set(all.map((w) => w.id)).size, 26);
    assert.deepEqual(pagesOf(fast.calls), [['2', '10'], ['3', '10']]);
  });

  test('a list that ends well inside the deadline is complete', async () => {
    const clock = createTestClock(T0);
    const ff = createFixtureFetch({ scenarios: ['user-kg'], onRequest: () => clock.advance(1_000) });
    const result = await fixtureClient(ff, { clock }).client.listAll('workouts');
    assert.equal(result.complete, true);
    assert.equal(result.nextPage, null);
    assert.equal(result.items.length, 26);
  });

  test('getWorkoutEvents stops at the deadline with complete: false', async () => {
    const clock = createTestClock(T0);
    const ff = createFixtureFetch({ scenarios: ['user-kg'], onRequest: () => clock.advance(100_000) });
    const result = await fixtureClient(ff, { clock }).client.getWorkoutEvents('2026-11-01T00:00:00Z');
    assert.equal(result.complete, false);
    assert.equal(result.events.length, 10);
    assert.equal(ff.calls.length, 1);
  });
});

describe('the events feed (DESIGN 7.2, H-RD-4)', () => {
  test('getWorkoutEvents pages the feed from since at pageSize 10 and returns every event', async () => {
    const ff = createFixtureFetch({ scenarios: ['user-kg'] });
    const result = await fixtureClient(ff).client.getWorkoutEvents('2026-11-01T00:00:00Z');
    assert.equal(result.events.length, 11);
    assert.equal(result.events.filter((e) => e.type === 'updated').length, 10);
    assert.deepEqual(result.events.filter((e) => e.type === 'deleted').map((e) => e.id), ['663e0a20-02f1-42a6-b259-3d0931047c84']);
    assert.equal(result.pages, 2);
    assert.equal(result.complete, true);
    for (const call of ff.calls) {
      assert.equal(call.path, '/v1/workouts/events');
      assert.equal(call.query.pageSize, '10');
      assert.equal(Date.parse(call.query.since), Date.parse('2026-11-01T00:00:00Z'), 'since is sent as the same instant');
    }
    assert.deepEqual([...new Set(ff.calls.map(pageOf))].sort(), ['1', '2']);
    assert.deepEqual(ff.misses, []);
  });

  test('the routine-states feed: one updated event from since 2026-11-10T19:00:00Z', async () => {
    const ff = createFixtureFetch({ scenarios: ['routine-states/b-after-auto-update'] });
    const result = await fixtureClient(ff).client.getWorkoutEvents('2026-11-10T19:00:00Z');
    assert.equal(result.events.length, 1);
    assert.equal(result.events[0].type, 'updated');
    assert.equal(result.events[0].workout.id, '20bcff1d-b7f3-4d90-a315-5184205af49f');
    assert.equal(result.complete, true);
    assert.deepEqual(ff.misses, []);
  });
});

describe('envelopes are read per endpoint (DESIGN 7.2, PLATFORM-FACTS 4.2)', () => {
  test('getUserInfo unwraps {data} and returns only the units and is_pro, never id, username, name or url', async () => {
    for (const [scenario, expected] of [
      ['user-kg', { weightUnit: 'kg', distanceUnit: 'kilometers', isPro: true }],
      ['user-lbs', { weightUnit: 'lbs', distanceUnit: 'miles', isPro: true }],
      ['user-not-pro', { weightUnit: 'kg', distanceUnit: 'kilometers', isPro: false }],
    ]) {
      const ff = createFixtureFetch({ scenarios: [scenario] });
      const info = await fixtureClient(ff).client.getUserInfo();
      assert.deepEqual(info, expected, scenario);
      assert.deepEqual(ff.calls.map((c) => [c.method, c.path]), [['GET', '/v1/user/info']]);
      assert.ok(!JSON.stringify(info).includes('fixture_'), 'no personal field leaks through');
    }
  });

  test('getUserInfo reads a missing weight_unit as kg (H-RD-1)', async () => {
    const ff = createFixtureFetch({
      routes: [{ path: '/v1/user/info', response: jsonResponse(200, { data: { distance_unit: 'kilometers', is_pro: true } }) }],
    });
    const info = await fixtureClient(ff).client.getUserInfo();
    assert.equal(info.weightUnit, 'kg');
    assert.equal(info.isPro, true);
  });

  test('getWorkoutCount reads {workout_count}', async () => {
    assert.equal(await fixtureClient(createFixtureFetch({ scenarios: ['user-kg'] })).client.getWorkoutCount(), 26);
    assert.equal(await fixtureClient(createFixtureFetch({ scenarios: ['user-lbs'] })).client.getWorkoutCount(), 10);
  });

  test('getWorkoutCount coerces a numeric string (numbers are coerced, DESIGN 7.2)', async () => {
    const ff = createFixtureFetch({ routes: [{ path: '/v1/workouts/count', response: jsonResponse(200, { workout_count: '26' }) }] });
    assert.equal(await fixtureClient(ff).client.getWorkoutCount(), 26);
  });

  test('getWorkout returns the bare workout', async () => {
    const ff = createFixtureFetch({ scenarios: ['user-kg'] });
    const workout = await fixtureClient(ff).client.getWorkout(WORKOUT_ID);
    assert.equal(workout.id, WORKOUT_ID);
    assert.equal(workout.title, 'Back and shoulders');
    assert.equal(workout.updated_at, '2026-11-15T20:03:27.118Z');
    assert.deepEqual(ff.calls.map((c) => c.path), [`/v1/workouts/${WORKOUT_ID}`]);
  });

  test('getTemplate returns the bare template', async () => {
    const ff = createFixtureFetch({ scenarios: ['user-kg'] });
    const template = await fixtureClient(ff).client.getTemplate(TEMPLATE_ID);
    assert.equal(template.id, TEMPLATE_ID);
    assert.equal(template.title, 'Incline Cable Y Raise');
    assert.equal(template.is_custom, true);
  });

  test('getRoutine unwraps {routine}; getFolder reads the bare folder', async () => {
    const ff = createFixtureFetch({ scenarios: ['routine-states/a-planner-written'] });
    const { client } = fixtureClient(ff);
    const routine = await client.getRoutine(ROUTINE_ID);
    assert.equal(routine.status, 'present');
    assert.equal(routine.routine.id, ROUTINE_ID);
    assert.equal(routine.routine.folder_id, 2206981);
    const folder = await client.getFolder(2206981);
    assert.deepEqual(folder, {
      status: 'present',
      folder: fixtureBody('routine-states/a-planner-written/routine-folder.json'),
    });
    assert.deepEqual(ff.calls.map((c) => c.path), [`/v1/routines/${ROUTINE_ID}`, '/v1/routine_folders/2206981']);
  });

  test('getExerciseHistory reads {exercise_history} without paging; startDate travels as start_date', async () => {
    const ff = createFixtureFetch({ scenarios: ['user-kg'] });
    const { client } = fixtureClient(ff);
    const all = await client.getExerciseHistory('D04AC939');
    assert.equal(all.length, 40);
    const since = await client.getExerciseHistory('D04AC939', { startDate: '2026-10-01T00:00:00Z' });
    assert.equal(since.length, 20);
    assert.deepEqual(ff.calls.map((c) => c.path), ['/v1/exercise_history/D04AC939', '/v1/exercise_history/D04AC939']);
    assert.deepEqual(Object.keys(ff.calls[0].query), [], 'no paging parameters');
    assert.deepEqual(Object.keys(ff.calls[1].query), ['start_date']);
    assert.equal(Date.parse(ff.calls[1].query.start_date), Date.parse('2026-10-01T00:00:00Z'));
    assert.deepEqual(ff.misses, []);
  });

  test('getExerciseHistory sends endDate as end_date', async () => {
    const entries = fixtureBody('user-kg/exercise-history-D04AC939.json').exercise_history.slice(0, 3);
    const ff = createFixtureFetch({
      routes: [{ path: '/v1/exercise_history/D04AC939', response: jsonResponse(200, { exercise_history: entries }) }],
    });
    const result = await fixtureClient(ff).client.getExerciseHistory('D04AC939', { endDate: '2026-10-31T23:59:59Z' });
    assert.equal(result.length, 3);
    assert.deepEqual(Object.keys(ff.calls[0].query), ['end_date']);
    assert.equal(Date.parse(ff.calls[0].query.end_date), Date.parse('2026-10-31T23:59:59Z'));
  });
});

describe('getExerciseHistory sends start_date and end_date as full ISO 8601 date-times (H-RD-5, R-04-025)', () => {
  const HISTORY_PATH = '/v1/exercise_history/D04AC939';

  async function sent(opts) {
    const ff = createFixtureFetch({ routes: [{ path: HISTORY_PATH, response: jsonResponse(200, { exercise_history: [] }) }] });
    assert.deepEqual(await fixtureClient(ff).client.getExerciseHistory('D04AC939', opts), []);
    assert.equal(ff.calls.length, 1);
    assert.equal(ff.calls[0].path, HISTORY_PATH);
    return { query: ff.calls[0].query, search: new URL(ff.calls[0].url).search };
  }

  test('a calendar day is a UTC day: a start from its first millisecond, an end through its last', async () => {
    const { query, search } = await sent({ startDate: '2026-10-01', endDate: '2026-10-31' });
    assert.deepEqual(query, { start_date: '2026-10-01T00:00:00.000Z', end_date: '2026-10-31T23:59:59.999Z' });
    assert.equal(search, '?start_date=2026-10-01T00%3A00%3A00.000Z&end_date=2026-10-31T23%3A59%3A59.999Z');
    const days = [
      ['2028-02-29', '2028-02-29T00:00:00.000Z', '2028-02-29T23:59:59.999Z'],
      ['2026-12-31', '2026-12-31T00:00:00.000Z', '2026-12-31T23:59:59.999Z'],
      ['2027-01-01', '2027-01-01T00:00:00.000Z', '2027-01-01T23:59:59.999Z'],
    ];
    for (const [day, start, end] of days) {
      assert.deepEqual((await sent({ startDate: day, endDate: day })).query, { start_date: start, end_date: end }, day);
    }
  });

  test('a date-time keeps its instant, sent in UTC with milliseconds: an offset is applied, none means UTC', async () => {
    const cases = [
      ['2026-10-01T00:00:00Z', '2026-10-01T00:00:00.000Z'],
      ['2026-10-01T00:00:00.000Z', '2026-10-01T00:00:00.000Z'],
      ['2026-10-01T06:30:00+02:00', '2026-10-01T04:30:00.000Z'],
      ['2026-09-30T22:15:00-05:30', '2026-10-01T03:45:00.000Z'],
      ['2026-10-01T06:30', '2026-10-01T06:30:00.000Z'],
      ['2026-10-01T06:30:15.123456Z', '2026-10-01T06:30:15.123Z'],
      ['2026-10-31T23:59:59Z', '2026-10-31T23:59:59.000Z'],
    ];
    for (const [given, expected] of cases) {
      const { query } = await sent({ startDate: given, endDate: given });
      assert.deepEqual(query, { start_date: expected, end_date: expected }, given);
    }
  });

  test('only the dates given are sent, and without dates the request URL carries no query at all', async () => {
    for (const opts of [undefined, null, {}, { startDate: null, endDate: null }, { startDate: undefined, endDate: undefined }]) {
      const { query, search } = await sent(opts);
      assert.deepEqual(query, {}, JSON.stringify(opts));
      assert.equal(search, '', JSON.stringify(opts));
    }
    assert.deepEqual((await sent({ startDate: '2026-10-01' })).query, { start_date: '2026-10-01T00:00:00.000Z' });
    assert.deepEqual((await sent({ endDate: '2026-10-31' })).query, { end_date: '2026-10-31T23:59:59.999Z' });
  });

  test('anything else is a TypeError and nothing is sent', async () => {
    const values = [
      '',
      '   ',
      'yesterday',
      '2026-13-01',
      '2026-02-30',
      '2026-10-01T24:00:00Z',
      '01/10/2026',
      '2026-10-01 garbage',
      ' 2026-10-01',
      '9999-12-31T23:30:00-01:00',
      20261001,
      true,
      {},
    ];
    for (const value of values) {
      for (const name of ['startDate', 'endDate']) {
        const ff = createFixtureFetch({ routes: [{ path: HISTORY_PATH, response: jsonResponse(200, { exercise_history: [] }) }] });
        await assert.rejects(
          fixtureClient(ff).client.getExerciseHistory('D04AC939', { [name]: value }),
          (error) => error instanceof TypeError && error.message.startsWith(`${name} must be`),
          `${name} ${JSON.stringify(value)}`,
        );
        assert.equal(ff.calls.length, 0, `${name} ${JSON.stringify(value)}: nothing sent`);
      }
    }
  });

  test('against the local fake, a range of calendar days includes every workout on its last day', async () => {
    const fake = await startFakeHevy({ seed: 'user-kg', clock: createFakeClock('2026-11-21T00:00:00Z') });
    try {
      const clock = createTestClock(T0);
      const client = createHevyClient({ key: fake.key, baseUrl: fake.url, testMode: true, fetchImpl: loopbackFetch().fetch, sleep: clock.sleep, now: clock.now });
      const utcDay = (iso) => new Date(Date.parse(iso)).toISOString().slice(0, 10);
      const { items: workouts } = await client.listAll('workouts');
      const workout = workouts.find((w) => Date.parse(w.start_time) % 86_400_000 !== 0 && w.exercises?.length > 0);
      assert.ok(workout, 'the seed has a workout that starts after midnight UTC');
      const templateId = workout.exercises[0].exercise_template_id;
      const day = utcDay(workout.start_time);
      const all = await client.getExerciseHistory(templateId);
      const expected = all.filter((entry) => utcDay(entry.workout_start_time) === day);
      assert.ok(expected.some((entry) => entry.workout_id === workout.id));
      fake.requests.length = 0;
      assert.deepEqual(await client.getExerciseHistory(templateId, { startDate: day, endDate: day }), expected);
      assert.deepEqual(
        fake.requests.map((r) => [r.method, r.path, r.query]),
        [['GET', `/v1/exercise_history/${templateId}`, { start_date: `${day}T00:00:00.000Z`, end_date: `${day}T23:59:59.999Z` }]],
      );
    } finally {
      await fake.close();
    }
  });
});

describe('pagination against the local fake (DESIGN 12.1)', () => {
  let fake;
  before(async () => {
    fake = await startFakeHevy({ seed: 'user-kg', clock: createFakeClock('2026-11-21T00:00:00Z') });
  });
  after(async () => {
    await fake.close();
  });

  test('workouts: 28 in the current history, 3 requests at pageSize 10; templates: 43 in one request at 100', async () => {
    fake.requests.length = 0;
    const lf = loopbackFetch();
    const clock = createTestClock(T0);
    const client = createHevyClient({ key: fake.key, baseUrl: fake.url, testMode: true, fetchImpl: lf.fetch, sleep: clock.sleep, now: clock.now });
    const workouts = await client.listAll('workouts');
    assert.equal(workouts.items.length, 28);
    assert.equal(new Set(workouts.items.map((w) => w.id)).size, 28);
    assert.equal(workouts.complete, true);
    const templates = await client.listAll('exercise_templates');
    assert.equal(templates.items.length, 43);
    assert.deepEqual(
      fake.requests.map((r) => [r.method, r.path, r.query.page ?? '1', r.query.pageSize, r.apiKey]),
      [
        ['GET', '/v1/workouts', '1', '10', 'present'],
        ['GET', '/v1/workouts', '2', '10', 'present'],
        ['GET', '/v1/workouts', '3', '10', 'present'],
        ['GET', '/v1/exercise_templates', '1', '100', 'present'],
      ],
    );
  });
});
