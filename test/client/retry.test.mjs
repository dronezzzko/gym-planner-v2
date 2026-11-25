import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { after, afterEach, before, describe, test } from 'node:test';
import { openRequestBudget } from '../../engine/hevy/budget.mjs';
import { createHevyClient } from '../../engine/hevy/client.mjs';
import { EngineError } from '../../engine/util/errors.mjs';
import { statePaths } from '../../engine/util/fsx.mjs';
import { createFakeClock, startFakeHevy } from '../fake-hevy/server.mjs';
import {
  blockNetwork,
  createFixtureFetch,
  createTestClock,
  FIXTURE_BASE_URL,
  fixtureResponse,
  jsonResponse,
  loopbackFetch,
  NEVER_ANSWERS,
  TEST_KEY,
} from '../helpers/fixture-fetch.mjs';
import { makeTempState } from '../helpers/temp-state.mjs';

// DESIGN 7.3: reads retry a network error, a timeout or a 5xx 3 times, after 1, 2 and 4 s; a 429 waits out
// rateLimitedUntil (the first 429 + 300 s) and tries once more; writes are never retried (7.5).
const BACKOFF_MS = [1000, 2000, 4000];
const TIMEOUT_MS = 30_000;
const PHASE_MS = 90_000;
const CLAUDE_CODE_COMMAND_LIMIT_MS = 120_000;
const RATE_WINDOW_MS = 300_000;
const T0 = Date.parse('2026-11-24T09:00:00.000Z');
const MSG_SERVER_ERROR = "Hevy's servers had a problem; nothing was changed. Try again in a few minutes.";
const MSG_UNREACHABLE = 'Hevy could not be reached (offline or blocked). You can continue in local-only mode.';
const ROUTINE_ID = '5b2ab5ff-3577-42c2-a208-dc0551a7797b';

// DESIGN 4.3 types `deadlineMs` as a number without saying whether it is a duration or an instant. A test that needs a
// phase longer than 7.3's 90 s passes now + the length: as an instant that is the length, and as a duration it is longer
// still, so either reading gives the client at least that much time.
const longPhase = (clock, ms) => ({ deadlineMs: clock.now() + ms });

let network;
before(() => {
  network = blockNetwork();
});
after(() => {
  network.restore();
  assert.deepEqual(network.attempts, [], 'no request may reach the global fetch');
});

function expectEngineError(err, code) {
  assert.ok(err instanceof EngineError, `expected an EngineError ${code}, got ${err?.name}: ${err?.message}`);
  assert.equal(err.code, code, `message: ${err.message}`);
  return err;
}

async function rejection(promiseOrFn) {
  try {
    await (typeof promiseOrFn === 'function' ? promiseOrFn() : promiseOrFn);
  } catch (err) {
    return err;
  }
  assert.fail('expected the call to fail');
}

function fixtureClient(ff, clock, extra = {}) {
  return createHevyClient({
    key: TEST_KEY,
    baseUrl: FIXTURE_BASE_URL,
    testMode: true,
    fetchImpl: ff.fetch,
    sleep: clock.sleep,
    now: clock.now,
    ...extra,
  });
}

const backoffs = (clock) => clock.sleeps.filter((ms) => ms >= 1000);
const status = (code) => ({ status: code, headers: {}, body: '' });

describe('reads retry transient failures 3 times after 1, 2 and 4 s (R-11-039)', () => {
  test('a 5xx that persists: 4 attempts, back-off 1, 2, 4 s, then HEVY_SERVER_ERROR', async () => {
    const clock = createTestClock(T0);
    const ff = createFixtureFetch({ now: clock.now, routes: [{ path: '/v1/workouts/count', response: status(503) }] });
    const err = expectEngineError(await rejection(() => fixtureClient(ff, clock).getWorkoutCount()), 'HEVY_SERVER_ERROR');
    assert.equal(err.message, MSG_SERVER_ERROR);
    assert.equal(ff.calls.length, 4);
    assert.deepEqual(backoffs(clock), BACKOFF_MS);
    const at = ff.calls.map((c) => c.at);
    assert.ok(at[1] - at[0] >= 1000 && at[2] - at[1] >= 2000 && at[3] - at[2] >= 4000, `attempt times ${at.map((t) => t - T0)}`);
  });

  test('a 5xx that clears: the retry returns the answer', async () => {
    const clock = createTestClock(T0);
    const ff = createFixtureFetch({
      routes: [
        { path: '/v1/workouts/count', times: 1, response: status(500) },
        { path: '/v1/workouts/count', times: 1, response: status(502) },
        { path: '/v1/workouts/count', response: jsonResponse(200, { workout_count: 26 }) },
      ],
    });
    assert.equal(await fixtureClient(ff, clock).getWorkoutCount(), 26);
    assert.equal(ff.calls.length, 3);
    assert.deepEqual(backoffs(clock), [1000, 2000]);
  });

  test('a network failure that persists: 4 attempts, then HEVY_UNREACHABLE', async () => {
    const clock = createTestClock(T0);
    const ff = createFixtureFetch({ routes: [{ path: '/v1/user/info', response: { error: 'network' } }] });
    const err = expectEngineError(await rejection(() => fixtureClient(ff, clock).getUserInfo()), 'HEVY_UNREACHABLE');
    assert.equal(err.message, MSG_UNREACHABLE);
    assert.equal(err.exit, 4);
    assert.equal(err.details?.localOnlyAvailable, true, 'unreachable offers local-only mode (section 5.2)');
    assert.equal(ff.calls.length, 4);
    assert.deepEqual(backoffs(clock), BACKOFF_MS);
  });

  test('a fetch that keeps rejecting with a TimeoutError: 4 attempts, then HEVY_UNREACHABLE', async () => {
    const clock = createTestClock(T0);
    const ff = createFixtureFetch({ routes: [{ path: `/v1/routines/${ROUTINE_ID}`, response: { error: 'timeout' } }] });
    const err = expectEngineError(await rejection(() => fixtureClient(ff, clock).getRoutine(ROUTINE_ID)), 'HEVY_UNREACHABLE');
    assert.equal(err.message, MSG_UNREACHABLE);
    assert.equal(ff.calls.length, 4);
    assert.deepEqual(backoffs(clock), BACKOFF_MS);
  });

  test('a timeout, then an answer', async () => {
    const clock = createTestClock(T0);
    const ff = createFixtureFetch({
      scenarios: ['user-kg'],
      routes: [{ path: '/v1/user/info', times: 1, response: { error: 'timeout' } }],
    });
    const info = await fixtureClient(ff, clock).getUserInfo();
    assert.deepEqual(info, { weightUnit: 'kg', distanceUnit: 'kilometers', isPro: true });
    assert.equal(ff.calls.length, 2);
    assert.deepEqual(backoffs(clock), [1000]);
  });

  test('a list page that fails once is retried and the list completes', async () => {
    const clock = createTestClock(T0);
    const ff = createFixtureFetch({
      scenarios: ['user-kg'],
      routes: [{ path: '/v1/workouts', query: { page: '2', pageSize: '10' }, times: 1, response: status(503) }],
    });
    const result = await fixtureClient(ff, clock).listAll('workouts');
    assert.equal(result.items.length, 26);
    assert.equal(result.complete, true);
    assert.deepEqual(ff.calls.map((c) => c.query.page ?? '1'), ['1', '2', '2', '3'], 'a missing page reads as page 1');
    assert.deepEqual(backoffs(clock), [1000]);
  });

  for (const [label, response, code] of [
    ['400', jsonResponse(400, { error: 'pageSize must be less than or equal to 10' }), 'HEVY_REQUEST_REJECTED'],
    ['401', fixtureResponse('errors/invalid-api-key.json'), 'HEVY_KEY_INVALID'],
    ['403', jsonResponse(403, { error: 'forbidden' }), 'HEVY_FORBIDDEN'],
  ]) {
    test(`a ${label} is never retried`, async () => {
      const clock = createTestClock(T0);
      const ff = createFixtureFetch({ routes: [{ path: '/v1/workouts/count', response }] });
      expectEngineError(await rejection(() => fixtureClient(ff, clock).getWorkoutCount()), code);
      assert.equal(ff.calls.length, 1);
      assert.deepEqual(backoffs(clock), []);
    });
  }

  test('a not-found answer is never retried', async () => {
    const clock = createTestClock(T0);
    const ff = createFixtureFetch({ routes: [{ path: `/v1/routines/${ROUTINE_ID}`, response: fixtureResponse('errors/routine-not-found.json') }] });
    assert.deepEqual(await fixtureClient(ff, clock).getRoutine(ROUTINE_ID), { status: 'deleted', routine: null });
    assert.equal(ff.calls.length, 1);
    assert.deepEqual(backoffs(clock), []);
  });
});

describe('every request has a 30-second timeout (DESIGN 7.3 TIMEOUT_MS, AbortSignal.timeout)', () => {
  let original;
  const requested = [];
  before(() => {
    original = AbortSignal.timeout;
    AbortSignal.timeout = function timeoutSpy(ms) {
      requested.push(ms);
      return original.call(AbortSignal, ms);
    };
  });
  after(() => {
    AbortSignal.timeout = original;
  });

  test('each request carries its own AbortSignal, made by AbortSignal.timeout(30000)', async () => {
    requested.length = 0;
    const clock = createTestClock(T0);
    const ff = createFixtureFetch({ scenarios: ['user-kg'] });
    const client = fixtureClient(ff, clock);
    await client.getUserInfo();
    await client.listAll('workouts');
    await client.getRoutine('787f9088-eb5a-476c-9cc1-9967b7b20585').catch(() => {});
    assert.ok(ff.calls.length >= 5);
    for (const call of ff.calls) {
      assert.ok(call.signal instanceof AbortSignal, `${call.path} has an AbortSignal`);
      assert.equal(call.signal.aborted, false);
    }
    assert.equal(new Set(ff.calls.map((call) => call.signal)).size, ff.calls.length, 'no two requests share a signal');
    assert.ok(requested.length >= ff.calls.length, `AbortSignal.timeout delays requested: ${JSON.stringify(requested)}`);
    assert.deepEqual([...new Set(requested)], [TIMEOUT_MS], 'every timeout asked for is 30,000 ms');
  });
});

// R-11-037: a request that never answers fails after the configured timeout, in plain language. DESIGN 7.3 has each
// request carry AbortSignal.timeout(30000). Here a stand-in for AbortSignal.timeout records the delay asked for and
// hands out a signal the test fires itself, after moving the test clock on by that delay, so a request ends only when
// its 30-second timeout has run out on the injected clock, and no real time passes.
function standInTimeouts() {
  const original = AbortSignal.timeout;
  const issued = [];
  AbortSignal.timeout = function timeoutStandIn(ms) {
    const controller = new AbortController();
    issued.push({
      ms,
      fired: false,
      fire: () => controller.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError')),
    });
    return controller.signal;
  };
  return {
    issued,
    restore() {
      AbortSignal.timeout = original;
    },
  };
}

/** The waiting request's timeouts run out: the clock moves on by the delay they asked for, then they fire. */
function runOut(timeouts, clock) {
  const due = timeouts.issued.filter((t) => !t.fired);
  assert.ok(due.length > 0, 'the waiting request has a timeout of its own');
  for (const t of due) assert.equal(t.ms, TIMEOUT_MS, 'DESIGN 7.3: 30,000 ms per request');
  clock.advance(TIMEOUT_MS);
  for (const t of due) {
    t.fired = true;
    t.fire();
  }
}

function track(promise) {
  const outcome = { settled: false, value: undefined, error: undefined };
  outcome.done = promise.then(
    (value) => {
      outcome.settled = true;
      outcome.value = value;
    },
    (error) => {
      outcome.settled = true;
      outcome.error = error;
    },
  );
  return outcome;
}

const tick = () => new Promise((resolve) => setTimeout(resolve, 1));

async function turns(n) {
  for (let i = 0; i < n; i += 1) await tick();
}

async function until(predicate, what) {
  for (let i = 0; i < 5000 && !predicate(); i += 1) await tick();
  assert.ok(predicate(), `timed out waiting for ${what}`);
}

/**
 * Request `n` has arrived and stays unanswered until its timeout runs out. `calls` lists the requests as fetch saw
 * them (with their signals); `arrived` counts those the server holds (by default, the same list).
 */
async function timeOutAttempt(n, { calls, arrived = () => calls().length, outcome, timeouts, clock }) {
  await until(() => arrived() >= n, `request ${n}`);
  await turns(10);
  assert.equal(calls().length, n, `request ${n} is the only one sent so far`);
  assert.equal(arrived(), n);
  assert.equal(outcome.settled, false, `request ${n} is still waiting: nothing but its timeout ends it`);
  const signal = calls()[n - 1].signal;
  assert.ok(signal instanceof AbortSignal, `request ${n} carries an AbortSignal`);
  assert.equal(signal.aborted, false);
  runOut(timeouts, clock);
  assert.equal(signal.aborted, true, `request ${n} is ended by its timeout's signal`);
  assert.equal(signal.reason?.name, 'TimeoutError');
}

describe('a request that never answers fails after its 30-second timeout, in plain language (R-11-037, DESIGN 7.3, 7.6)', () => {
  test('a read: each attempt waits until its timeout runs out, 3 retries after 1, 2 and 4 s, then HEVY_UNREACHABLE', { timeout: 20_000 }, async () => {
    const timeouts = standInTimeouts();
    try {
      const clock = createTestClock(T0);
      const ff = createFixtureFetch({ now: clock.now, routes: [{ path: '/v1/user/info', response: NEVER_ANSWERS }] });
      const outcome = track(fixtureClient(ff, clock, longPhase(clock, 400_000)).getUserInfo());
      for (let n = 1; n <= 4; n += 1) await timeOutAttempt(n, { calls: () => ff.calls, outcome, timeouts, clock });
      await outcome.done;
      const err = expectEngineError(outcome.error, 'HEVY_UNREACHABLE');
      assert.equal(err.message, MSG_UNREACHABLE);
      assert.equal(err.exit, 4);
      assert.equal(err.details?.localOnlyAvailable, true);
      assert.equal(ff.calls.length, 4);
      assert.deepEqual(backoffs(clock), BACKOFF_MS);
      const at = ff.calls.map((c) => c.at);
      for (let k = 1; k < 4; k += 1) {
        assert.ok(at[k] - at[k - 1] >= TIMEOUT_MS + BACKOFF_MS[k - 1], `attempt ${k + 1} starts after the timeout and a ${BACKOFF_MS[k - 1]} ms wait`);
      }
    } finally {
      timeouts.restore();
    }
  });

  test('a read whose first attempt never answers is retried after 1 s, and the answer is used', { timeout: 20_000 }, async () => {
    const timeouts = standInTimeouts();
    try {
      const clock = createTestClock(T0);
      const ff = createFixtureFetch({
        now: clock.now,
        scenarios: ['user-kg'],
        routes: [{ path: '/v1/user/info', times: 1, response: NEVER_ANSWERS }],
      });
      const outcome = track(fixtureClient(ff, clock).getUserInfo());
      await timeOutAttempt(1, { calls: () => ff.calls, outcome, timeouts, clock });
      await outcome.done;
      assert.equal(outcome.error, undefined, `no error: ${outcome.error?.message}`);
      assert.deepEqual(outcome.value, { weightUnit: 'kg', distanceUnit: 'kilometers', isPro: true });
      assert.equal(ff.calls.length, 2);
      assert.deepEqual(backoffs(clock), [1000]);
    } finally {
      timeouts.restore();
    }
  });

  test('a write: ended by its timeout, sent once and never retried (7.5)', { timeout: 20_000 }, async () => {
    const timeouts = standInTimeouts();
    try {
      const clock = createTestClock(T0);
      const ff = createFixtureFetch({ now: clock.now, routes: [{ method: 'POST', path: '/v1/routine_folders', response: NEVER_ANSWERS }] });
      const client = fixtureClient(ff, clock, { allowWrites: true });
      const outcome = track(client.createFolder({ routine_folder: { title: 'Timeout Folder' } }));
      await timeOutAttempt(1, { calls: () => ff.calls, outcome, timeouts, clock });
      await outcome.done;
      const err = expectEngineError(outcome.error, 'HEVY_UNREACHABLE');
      assert.match(err.message, /^Hevy could not be reached \(offline or blocked\)/);
      assert.doesNotMatch(err.message, /TimeoutError|AbortError|DOMException|aborted|fetch failed/i, 'plain language');
      await turns(10);
      assert.equal(ff.calls.length, 1, 'the write is sent exactly once');
      assert.deepEqual(backoffs(clock), []);
    } finally {
      timeouts.restore();
    }
  });

  test('with the default 90-second phase the read stops retrying in time: no attempt starts after the phase, and it ends within Claude Code\'s 2-minute command limit', { timeout: 20_000 }, async () => {
    const timeouts = standInTimeouts();
    try {
      const clock = createTestClock(T0);
      const ff = createFixtureFetch({ now: clock.now, routes: [{ path: '/v1/user/info', response: NEVER_ANSWERS }] });
      const outcome = track(fixtureClient(ff, clock).getUserInfo());
      let n = 0;
      for (;;) {
        await until(() => ff.calls.length > n || outcome.settled, `request ${n + 1} or the end`);
        if (outcome.settled) break;
        n += 1;
        assert.ok(n <= 4, 'at most 3 retries');
        assert.ok(ff.calls[n - 1].at < T0 + PHASE_MS, `request ${n} starts ${ff.calls[n - 1].at - T0} ms in, before the phase ends`);
        await timeOutAttempt(n, { calls: () => ff.calls, outcome, timeouts, clock });
      }
      assert.ok(n >= 2, `the timed-out read was retried within the phase (${n} attempts)`);
      assert.ok(clock.now() - T0 <= CLAUDE_CODE_COMMAND_LIMIT_MS, `ended ${clock.now() - T0} ms in`);
      const err = outcome.error;
      assert.ok(err instanceof EngineError, `an EngineError, got ${err?.name}: ${err?.message}`);
      assert.ok(['HEVY_UNREACHABLE', 'READ_BUDGET_WAIT'].includes(err.code), `HEVY_UNREACHABLE or a checkpoint, got ${err.code}`);
      if (err.code === 'HEVY_UNREACHABLE') assert.equal(err.message, MSG_UNREACHABLE);
      assert.equal(err.exit, 4);
      assert.deepEqual(backoffs(clock), BACKOFF_MS.slice(0, n - 1));
    } finally {
      timeouts.restore();
    }
  });

  test('against the local fake: a GET it holds unanswered is ended by its timeout on each of 4 attempts', { timeout: 20_000 }, async () => {
    const fake = await startFakeHevy({ seed: 'empty', clock: createFakeClock('2026-11-24T09:00:00Z') });
    const timeouts = standInTimeouts();
    try {
      fake.control.inject({ method: 'GET', path: '/v1/user/info', times: Infinity, outcome: 'timeout' });
      const lf = loopbackFetch();
      const clock = createTestClock(T0);
      const client = createHevyClient({
        key: fake.key,
        baseUrl: fake.url,
        testMode: true,
        fetchImpl: lf.fetch,
        sleep: clock.sleep,
        now: clock.now,
        ...longPhase(clock, 400_000),
      });
      const held = () => fake.requests.filter((r) => r.method === 'GET' && r.path === '/v1/user/info').length;
      const outcome = track(client.getUserInfo());
      for (let n = 1; n <= 4; n += 1) await timeOutAttempt(n, { calls: () => lf.calls, arrived: held, outcome, timeouts, clock });
      await outcome.done;
      const err = expectEngineError(outcome.error, 'HEVY_UNREACHABLE');
      assert.equal(err.message, MSG_UNREACHABLE);
      assert.equal(err.exit, 4);
      assert.equal(held(), 4, 'four requests reached the fake and none was answered');
      assert.deepEqual(backoffs(clock), BACKOFF_MS);
    } finally {
      timeouts.restore();
      await fake.close();
    }
  });
});

describe('writes are never retried (DESIGN 7.5, R-11-040, R-11-043)', () => {
  const writes = [
    ['createFolder', 'POST', '/v1/routine_folders', (c) => c.createFolder({ routine_folder: { title: 'Retry Folder' } })],
    [
      'createRoutine',
      'POST',
      '/v1/routines',
      (c) => c.createRoutine({ routine: { title: 'A - Retry', folder_id: 9001, notes: '', exercises: [] } }),
    ],
    [
      'updateRoutine',
      'PUT',
      `/v1/routines/${ROUTINE_ID}`,
      (c) => c.updateRoutine(ROUTINE_ID, { routine: { title: 'A - Retry', folder_id: 9001, notes: '', exercises: [] } }),
    ],
    [
      'createCustomTemplate',
      'POST',
      '/v1/exercise_templates',
      (c) =>
        c.createCustomTemplate({
          exercise: { title: 'Retry Raise', exercise_type: 'weight_reps', equipment_category: 'machine', muscle_group: 'shoulders', other_muscles: [] },
        }),
    ],
  ];
  const failures = [
    ['a 503', status(503), 'HEVY_SERVER_ERROR'],
    ['a network failure', { error: 'network' }, 'HEVY_UNREACHABLE'],
    ['a timeout', { error: 'timeout' }, 'HEVY_UNREACHABLE'],
    ['a 429', fixtureResponse('errors/rate-limited.json'), 'HEVY_RATE_LIMITED'],
  ];

  for (const [name, method, pathname, call] of writes) {
    for (const [label, response, code] of failures) {
      test(`${name} after ${label}: one request, no back-off, ${code}`, async () => {
        const clock = createTestClock(T0);
        const ff = createFixtureFetch({ routes: [{ method, path: pathname, response }] });
        const client = fixtureClient(ff, clock, { allowWrites: true });
        expectEngineError(await rejection(() => call(client)), code);
        assert.equal(ff.callsTo(method, pathname).length, 1, 'the write is sent exactly once');
        assert.deepEqual(
          ff.calls.filter((c) => c.method !== 'GET').map((c) => [c.method, c.path]),
          [[method, pathname]],
          'no other write is sent (a GET to check the outcome is not a retry)',
        );
        assert.deepEqual(backoffs(clock), [], 'no retry wait');
      });
    }
  }
});

describe('a 429 on a read waits out the 5-minute window, then tries once more (R-11-038, R-11-043)', () => {
  let state;
  let paths;
  before(() => {
    state = makeTempState({ label: 'client-retry' });
    paths = statePaths(state.env);
  });
  afterEach(() => {
    state.writeFile('.cache/hevy/request-budget.json', { schema: 'request-budget/1', requests: [], rateLimitedUntil: null });
  });
  after(() => {
    state.cleanup();
  });

  function readBudgetFile() {
    return JSON.parse(readFileSync(path.join(paths.cache, 'hevy', 'request-budget.json'), 'utf8'));
  }

  test('429, then 200 after rateLimitedUntil (first 429 + 300 s) is recorded and passed', async () => {
    const clock = createTestClock(T0);
    let recordedBeforeRetry = null;
    const ff = createFixtureFetch({
      now: clock.now,
      onRequest: (call) => {
        if (call.at <= T0) return;
        try {
          recordedBeforeRetry = readBudgetFile().rateLimitedUntil;
        } catch (err) {
          recordedBeforeRetry = `request-budget.json unreadable: ${err.message}`;
        }
      },
      routes: [
        { path: '/v1/workouts/count', times: 1, response: fixtureResponse('errors/rate-limited.json') },
        { path: '/v1/workouts/count', response: jsonResponse(200, { workout_count: 26 }) },
      ],
    });
    const client = fixtureClient(ff, clock, { budget: openRequestBudget(paths, clock.now), ...longPhase(clock, 400_000) });
    assert.equal(await client.getWorkoutCount(), 26);
    assert.equal(ff.calls.length, 2, 'one more try after the wait');
    assert.equal(ff.calls[0].at, T0);
    assert.ok(ff.calls[1].at >= T0 + RATE_WINDOW_MS, `the retry waited until ${ff.calls[1].at - T0} ms after the 429`);
    assert.equal(recordedBeforeRetry, T0 + RATE_WINDOW_MS, 'rateLimitedUntil = first 429 + 300 s in request-budget.json');
  });

  test('a 429 again after the full window is HEVY_RATE_LIMITED', async () => {
    const clock = createTestClock(T0);
    const ff = createFixtureFetch({
      now: clock.now,
      routes: [{ path: '/v1/workouts/count', response: fixtureResponse('errors/rate-limited.json') }],
    });
    const client = fixtureClient(ff, clock, { budget: openRequestBudget(paths, clock.now), ...longPhase(clock, 400_000) });
    const err = expectEngineError(await rejection(() => client.getWorkoutCount()), 'HEVY_RATE_LIMITED');
    assert.equal(err.exit, 4);
    assert.equal(ff.calls.length, 2, 'the first request and one more try');
    assert.ok(ff.calls[1].at >= T0 + RATE_WINDOW_MS);
  });
});
