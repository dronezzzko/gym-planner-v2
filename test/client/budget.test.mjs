import assert from 'node:assert/strict';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { after, before, beforeEach, describe, test } from 'node:test';
import { openRequestBudget } from '../../engine/hevy/budget.mjs';
import { createHevyClient } from '../../engine/hevy/client.mjs';
import { EngineError } from '../../engine/util/errors.mjs';
import { statePaths } from '../../engine/util/fsx.mjs';
import {
  blockNetwork,
  createFixtureFetch,
  createTestClock,
  FIXTURE_BASE_URL,
  fixtureResponse,
  jsonResponse,
  TEST_KEY,
} from '../helpers/fixture-fetch.mjs';
import { makeTempState } from '../helpers/temp-state.mjs';

// DESIGN 7.3 and 6d: at most 600 requests (reads and writes together) per sliding 5 minutes, counted in
// .cache/hevy/request-budget.json across processes; per write kind 20 PUT routine, 40 POST routine, 20 POST folder,
// 20 POST template; MIN_GAP_MS 250 between requests; a read waits inline when the budget frees within the deadline,
// else READ_BUDGET_WAIT with waitSec; a write waits inline when it is due within 60 s, else WRITE_BUDGET_WAIT (exit 6).
const WINDOW_MS = 300_000;
const REQUEST_BUDGET = 600;
const MIN_GAP_MS = 250;
const WRITE_LIMITS = { put_routine: 20, post_routine: 40, post_folder: 20, post_template: 20 };
const T0 = Date.parse('2026-11-24T09:00:00.000Z');
const ROUTINE_ID = '5b2ab5ff-3577-42c2-a208-dc0551a7797b';

// DESIGN 4.3 types `deadlineMs` as a number without saying whether it is a duration or an instant. Each "process" here
// leaves it out, so its network phase is 7.3's default, COMMAND_DEADLINE_MS (90 s from the client's creation); the one
// test that needs a longer phase passes now + the length, which gives at least that much time under either reading.
const longPhase = (clock, ms) => ({ deadlineMs: clock.now() + ms });

let network;
let state;
let paths;
before(() => {
  network = blockNetwork();
  state = makeTempState({ label: 'client-budget' });
  paths = statePaths(state.env);
});
after(() => {
  network.restore();
  state.cleanup();
  assert.deepEqual(network.attempts, [], 'no request may reach the global fetch');
});
beforeEach(() => {
  rmSync(budgetFile(), { force: true });
});

function budgetFile() {
  return path.join(paths.cache, 'hevy', 'request-budget.json');
}

function readBudget() {
  return JSON.parse(readFileSync(budgetFile(), 'utf8'));
}

function writeBudget(requests, rateLimitedUntil = null) {
  mkdirSync(path.dirname(budgetFile()), { recursive: true });
  writeFileSync(budgetFile(), `${JSON.stringify({ schema: 'request-budget/1', requests, rateLimitedUntil }, null, 2)}\n`, 'utf8');
}

/** `count` request records of one kind, evenly spread from `fromMs` to `toMs` (both included). */
function spread(kind, count, fromMs, toMs) {
  if (count === 1) return [{ kind, at: fromMs }];
  return Array.from({ length: count }, (_, i) => ({ kind, at: Math.round(fromMs + ((toMs - fromMs) * i) / (count - 1)) }));
}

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

/** One "process": its own RequestBudget opened on the shared state folder, and its own client. */
function processClient(ff, clock, extra = {}) {
  return createHevyClient({
    key: TEST_KEY,
    baseUrl: FIXTURE_BASE_URL,
    testMode: true,
    fetchImpl: ff.fetch,
    sleep: clock.sleep,
    now: clock.now,
    budget: openRequestBudget(paths, clock.now),
    ...extra,
  });
}

function writeRoutes() {
  return [
    { method: 'POST', path: '/v1/routine_folders', response: jsonResponse(201, { id: 9001, index: 0, title: 'F', updated_at: 'x', created_at: 'x' }) },
    { method: 'POST', path: '/v1/routines', response: jsonResponse(201, { routine: { id: ROUTINE_ID } }) },
    { method: 'PUT', path: /^\/v1\/routines\/[^/]+$/, response: jsonResponse(200, { routine: { id: ROUTINE_ID } }) },
    { method: 'POST', path: '/v1/exercise_templates', response: jsonResponse(200, { id: 7 }) },
    { path: '/v1/workouts/count', response: jsonResponse(200, { workout_count: 26 }) },
  ];
}

const routineBody = { routine: { title: 'A - Budget', folder_id: 9001, notes: '', exercises: [] } };
const WRITE_CALLS = {
  put_routine: ['PUT', (c) => c.updateRoutine(ROUTINE_ID, routineBody)],
  post_routine: ['POST', (c) => c.createRoutine(routineBody)],
  post_folder: ['POST', (c) => c.createFolder({ routine_folder: { title: 'Budget Folder' } })],
  post_template: [
    'POST',
    (c) =>
      c.createCustomTemplate({
        exercise: { title: 'Budget Raise', exercise_type: 'weight_reps', equipment_category: 'machine', muscle_group: 'shoulders', other_muscles: [] },
      }),
  ],
};
const WRITE_PATH = {
  put_routine: /^\/v1\/routines\/[^/]+$/,
  post_routine: /^\/v1\/routines$/,
  post_folder: /^\/v1\/routine_folders$/,
  post_template: /^\/v1\/exercise_templates$/,
};

/** The largest number of times that fall in any window (t - 5 min, t] ending at one of `probes`. */
function maxInWindow(times, probes = times) {
  let max = 0;
  for (const t of probes) max = Math.max(max, times.filter((x) => x > t - WINDOW_MS && x <= t).length);
  return max;
}

describe('request-budget.json (DESIGN 6d)', () => {
  test('every request is recorded with its kind and time; rateLimitedUntil starts null', async () => {
    const clock = createTestClock(T0);
    const ff = createFixtureFetch({ now: clock.now, scenarios: ['user-kg'], routes: writeRoutes() });
    const client = processClient(ff, clock, { allowWrites: true });
    await client.getUserInfo();
    const first = readBudget();
    assert.equal(first.schema, 'request-budget/1');
    assert.deepEqual(first.requests, [{ kind: 'get', at: T0 }]);
    assert.equal(first.rateLimitedUntil, null);
    await WRITE_CALLS.post_folder[1](client);
    await WRITE_CALLS.post_routine[1](client);
    await WRITE_CALLS.put_routine[1](client);
    await WRITE_CALLS.post_template[1](client);
    const file = readBudget();
    assert.equal(file.schema, 'request-budget/1');
    assert.equal(file.rateLimitedUntil, null);
    assert.deepEqual(
      file.requests,
      ['get', 'post_folder', 'post_routine', 'put_routine', 'post_template'].map((kind, i) => ({ kind, at: ff.calls[i].at })),
    );
  });

  test('records older than 5 minutes are pruned', async () => {
    writeBudget([
      { kind: 'get', at: T0 - 400_000 },
      { kind: 'put_routine', at: T0 - 350_000 },
      { kind: 'get', at: T0 - 200_000 },
    ]);
    const clock = createTestClock(T0);
    const ff = createFixtureFetch({ now: clock.now, routes: writeRoutes() });
    assert.equal(await processClient(ff, clock).getWorkoutCount(), 26);
    assert.deepEqual(readBudget().requests, [
      { kind: 'get', at: T0 - 200_000 },
      { kind: 'get', at: T0 },
    ]);
  });

  test('MIN_GAP_MS: consecutive requests are at least 250 ms apart', async () => {
    const clock = createTestClock(T0);
    const ff = createFixtureFetch({ now: clock.now, scenarios: ['user-kg'] });
    const client = processClient(ff, clock);
    await client.listAll('workouts');
    await client.getUserInfo();
    await client.getWorkoutCount();
    assert.equal(ff.calls.length, 5);
    for (let i = 1; i < ff.calls.length; i += 1) {
      assert.ok(ff.calls[i].at - ff.calls[i - 1].at >= MIN_GAP_MS, `gap ${i}: ${ff.calls[i].at - ff.calls[i - 1].at} ms`);
    }
    assert.ok(ff.calls.at(-1).at - T0 < 5_000, 'pacing costs a few seconds of (injected) time, not more');
  });
});

describe('the 600-request window is shared by every process (DESIGN 7.3, R-11-042)', () => {
  test('600 requests from another process: the next read waits inline when the window frees within the deadline', async () => {
    writeBudget([{ kind: 'get', at: T0 - 270_000 }, ...spread('get', 599, T0 - 260_000, T0 - 1_000)]);
    const clock = createTestClock(T0);
    const ff = createFixtureFetch({ now: clock.now, routes: writeRoutes() });
    assert.equal(await processClient(ff, clock).getWorkoutCount(), 26);
    assert.equal(ff.calls.length, 1);
    const sentAt = ff.calls[0].at;
    assert.ok(sentAt >= T0 + 30_000, `sent ${sentAt - T0} ms after the call: the oldest record leaves the window at +30 s`);
    assert.ok(sentAt <= T0 + 32_000, `sent ${sentAt - T0} ms after the call: no longer wait than needed`);
    const times = readBudget().requests.map((r) => r.at);
    assert.ok(maxInWindow(times) <= REQUEST_BUDGET);
  });

  test('600 requests from another process: a wait beyond the deadline stops with READ_BUDGET_WAIT and sends nothing', async () => {
    writeBudget([{ kind: 'get', at: T0 - 100_000 }, ...spread('get', 599, T0 - 99_000, T0 - 1_000)]);
    const clock = createTestClock(T0);
    const ff = createFixtureFetch({ now: clock.now, routes: writeRoutes() });
    const err = expectEngineError(await rejection(() => processClient(ff, clock).getWorkoutCount()), 'READ_BUDGET_WAIT');
    assert.equal(err.exit, 4);
    assert.deepEqual(ff.calls, []);
    assert.ok([200, 201].includes(err.details?.waitSec), `waitSec ${err.details?.waitSec}: the oldest record leaves in 200 s`);
    assert.deepEqual(clock.sleeps.filter((ms) => ms >= 1000), [], 'it checkpoints at once instead of waiting');
  });

  test('four processes in turn send 600 requests: the 601st, in a fifth process, has to wait', async () => {
    const clock = createTestClock(T0);
    const ff = createFixtureFetch({ now: clock.now, routes: writeRoutes() });
    for (let batch = 0; batch < 4; batch += 1) {
      const client = processClient(ff, clock);
      for (let i = 0; i < 150; i += 1) assert.equal(await client.getWorkoutCount(), 26);
    }
    assert.equal(ff.calls.length, 600);
    assert.equal(readBudget().requests.length, 600, 'every process writes the same file');
    assert.ok(ff.calls.at(-1).at - ff.calls[0].at < WINDOW_MS, 'all 600 fall inside one window');
    const err = expectEngineError(await rejection(() => processClient(ff, clock).getWorkoutCount()), 'READ_BUDGET_WAIT');
    assert.equal(ff.calls.length, 600, 'the 601st request is not sent');
    const expected = Math.ceil((ff.calls[0].at + WINDOW_MS - clock.now()) / 1000);
    assert.ok(Math.abs(err.details?.waitSec - expected) <= 1, `waitSec ${err.details?.waitSec}: the first request leaves the window in about ${expected} s`);
  });

  test('two budgets open at the same time see each other: neither overwrites the other, and together they stop at 600', async () => {
    writeBudget(spread('get', 595, T0 - 100_000, T0 - 2_000));
    const clock = createTestClock(T0);
    const ff = createFixtureFetch({ now: clock.now, routes: writeRoutes() });
    const processX = processClient(ff, clock);
    const processY = processClient(ff, clock);
    for (let i = 0; i < 3; i += 1) await processX.getWorkoutCount();
    for (let i = 0; i < 2; i += 1) await processY.getWorkoutCount();
    assert.equal(readBudget().requests.length, 600, "Y's writes keep X's records, and the other way round");
    const err = expectEngineError(await rejection(() => processX.getWorkoutCount()), 'READ_BUDGET_WAIT');
    assert.equal(ff.calls.length, 5, "X's sixth request would be the 601st in the window");
    const expected = Math.ceil((T0 - 100_000 + WINDOW_MS - clock.now()) / 1000);
    assert.ok(Math.abs(err.details?.waitSec - expected) <= 1, `waitSec ${err.details?.waitSec}: the oldest record leaves in about ${expected} s`);
  });

  test('with time to wait, a burst never puts more than 600 requests in any 5 minutes', async () => {
    const prefilled = spread('get', 595, T0 - 290_000, T0 - 10_000);
    writeBudget(prefilled);
    const clock = createTestClock(T0);
    const ff = createFixtureFetch({ now: clock.now, routes: writeRoutes() });
    const client = processClient(ff, clock, longPhase(clock, 600_000));
    for (let i = 0; i < 20; i += 1) assert.equal(await client.getWorkoutCount(), 26);
    assert.equal(ff.calls.length, 20);
    const sent = ff.calls.map((c) => c.at);
    assert.ok(maxInWindow([...prefilled.map((r) => r.at), ...sent], sent) <= REQUEST_BUDGET);
    assert.ok(sent[5] >= T0 + 10_000, 'the 6th request waits for the oldest record to leave the window');
  });
});

describe('per-kind write limits (DESIGN 7.3 "Write limits", "Budget wait (writes)")', () => {
  for (const [kind, limit] of Object.entries(WRITE_LIMITS)) {
    const [method, call] = WRITE_CALLS[kind];

    test(`${kind}: below its limit of ${limit} the write goes at once`, async () => {
      writeBudget(spread(kind, limit - 1, T0 - 200_000, T0 - 1_000));
      const clock = createTestClock(T0);
      const ff = createFixtureFetch({ now: clock.now, routes: writeRoutes() });
      await call(processClient(ff, clock, { allowWrites: true }));
      assert.equal(ff.calls.length, 1);
      assert.ok(ff.calls[0].at < T0 + 1_000);
      assert.equal(ff.calls[0].method, method);
      assert.match(ff.calls[0].path, WRITE_PATH[kind]);
    });

    test(`${kind}: at its limit, a write due within 60 s waits inline`, async () => {
      writeBudget([{ kind, at: T0 - 270_000 }, ...spread(kind, limit - 1, T0 - 200_000, T0 - 1_000)]);
      const clock = createTestClock(T0);
      const ff = createFixtureFetch({ now: clock.now, routes: writeRoutes() });
      await call(processClient(ff, clock, { allowWrites: true }));
      assert.equal(ff.calls.length, 1);
      assert.ok(ff.calls[0].at >= T0 + 30_000, `sent ${ff.calls[0].at - T0} ms after the call`);
      assert.ok(ff.calls[0].at <= T0 + 32_000, `sent ${ff.calls[0].at - T0} ms after the call`);
    });

    // Due in 75 s: inside the 90-second phase, so only the 60-second rule for writes can stop it.
    test(`${kind}: at its limit, a write due in 75 s (later than 60 s) stops with WRITE_BUDGET_WAIT (exit 6) and sends nothing`, async () => {
      writeBudget(spread(kind, limit, T0 - 225_000, T0 - 1_000));
      const clock = createTestClock(T0);
      const ff = createFixtureFetch({ now: clock.now, routes: writeRoutes() });
      const err = expectEngineError(await rejection(() => call(processClient(ff, clock, { allowWrites: true }))), 'WRITE_BUDGET_WAIT');
      assert.equal(err.exit, 6);
      assert.deepEqual(ff.calls, []);
      assert.deepEqual(clock.sleeps.filter((ms) => ms >= 1000), [], 'no inline wait past 60 s');
    });
  }

  test("one kind's limit does not hold back another kind or a read", async () => {
    writeBudget(spread('post_folder', 20, T0 - 180_000, T0 - 1_000));
    const clock = createTestClock(T0);
    const ff = createFixtureFetch({ now: clock.now, routes: writeRoutes() });
    const client = processClient(ff, clock, { allowWrites: true });
    await WRITE_CALLS.put_routine[1](client);
    await WRITE_CALLS.post_routine[1](client);
    assert.equal(await client.getWorkoutCount(), 26);
    assert.equal(ff.calls.length, 3);
    assert.ok(ff.calls.at(-1).at < T0 + 5_000, 'nothing waited for the folder window');
  });

  test('writes count toward the shared 600: with 600 reads in the window a write due in 75 s stops', async () => {
    writeBudget([{ kind: 'get', at: T0 - 225_000 }, ...spread('get', 599, T0 - 224_000, T0 - 1_000)]);
    const clock = createTestClock(T0);
    const ff = createFixtureFetch({ now: clock.now, routes: writeRoutes() });
    const err = expectEngineError(
      await rejection(() => WRITE_CALLS.post_folder[1](processClient(ff, clock, { allowWrites: true }))),
      'WRITE_BUDGET_WAIT',
    );
    assert.equal(err.exit, 6);
    assert.deepEqual(ff.calls, []);
  });

  test('a burst of 25 PUTs stays under 20 per 5 minutes: 20 go, then the re-run sends the other 5 (R-11-042)', async () => {
    const clock = createTestClock(T0);
    const ff = createFixtureFetch({ now: clock.now, routes: writeRoutes() });
    const first = processClient(ff, clock, { allowWrites: true });
    let stoppedAt = null;
    for (let i = 1; i <= 25; i += 1) {
      try {
        await first.updateRoutine(ROUTINE_ID, routineBody);
      } catch (err) {
        expectEngineError(err, 'WRITE_BUDGET_WAIT');
        stoppedAt = i;
        break;
      }
    }
    assert.equal(stoppedAt, 21, 'the 21st PUT is due about 5 minutes later, so the run stops');
    assert.equal(ff.callsTo('PUT', /^\/v1\/routines\//).length, 20);

    clock.set(T0 + 250_000);
    const rerun = processClient(ff, clock, { allowWrites: true });
    for (let i = 21; i <= 25; i += 1) await rerun.updateRoutine(ROUTINE_ID, routineBody);
    const puts = ff.callsTo('PUT', /^\/v1\/routines\//).map((c) => c.at);
    assert.equal(puts.length, 25);
    assert.ok(puts[20] >= puts[0] + WINDOW_MS, 'the 21st PUT waited until the first left the window');
    assert.ok(maxInWindow(puts) <= WRITE_LIMITS.put_routine, 'never more than 20 PUTs in any 5 minutes');
  });
});

describe('the 429 wait is spread over re-runs (DESIGN 7.3 "Read retries", R-11-038, R-11-043)', () => {
  test('run 1 records rateLimitedUntil and checkpoints; run 2 waits without a request; run 3 waits inline and succeeds', async () => {
    const clock = createTestClock(T0);
    const ff = createFixtureFetch({
      now: clock.now,
      routes: [
        { path: '/v1/workouts/count', times: 1, response: fixtureResponse('errors/rate-limited.json') },
        { path: '/v1/workouts/count', response: jsonResponse(200, { workout_count: 26 }) },
      ],
    });

    const run1 = expectEngineError(await rejection(() => processClient(ff, clock).getWorkoutCount()), 'READ_BUDGET_WAIT');
    assert.equal(run1.exit, 4);
    assert.equal(ff.calls.length, 1);
    assert.equal(ff.calls[0].at, T0);
    assert.equal(readBudget().rateLimitedUntil, T0 + WINDOW_MS, 'rateLimitedUntil = first 429 + 300 s');
    assert.ok(run1.details?.waitSec > 0 && run1.details?.waitSec <= 300, `waitSec ${run1.details?.waitSec}`);

    clock.set(T0 + 100_000);
    const run2 = expectEngineError(await rejection(() => processClient(ff, clock).getWorkoutCount()), 'READ_BUDGET_WAIT');
    assert.equal(ff.calls.length, 1, 'run 2 sends nothing while the wait is longer than its deadline');
    assert.ok(run2.details?.waitSec >= 110 && run2.details?.waitSec <= 200, `waitSec ${run2.details?.waitSec}`);
    assert.equal(readBudget().rateLimitedUntil, T0 + WINDOW_MS, 'the wait is carried, not restarted');

    clock.set(T0 + 220_000);
    assert.equal(await processClient(ff, clock).getWorkoutCount(), 26);
    assert.equal(ff.calls.length, 2);
    assert.ok(ff.calls[1].at >= T0 + WINDOW_MS, `run 3 sent at +${ff.calls[1].at - T0} ms, after rateLimitedUntil`);
    assert.ok(ff.calls[1].at <= T0 + WINDOW_MS + 2_000, 'and not much later');
  });

  test('when the try after the carried wait gets a 429 again, the re-run fails with HEVY_RATE_LIMITED', async () => {
    const clock = createTestClock(T0);
    const ff = createFixtureFetch({
      now: clock.now,
      routes: [{ path: '/v1/workouts/count', response: fixtureResponse('errors/rate-limited.json') }],
    });
    expectEngineError(await rejection(() => processClient(ff, clock).getWorkoutCount()), 'READ_BUDGET_WAIT');
    assert.equal(readBudget().rateLimitedUntil, T0 + WINDOW_MS);
    clock.set(T0 + 250_000);
    const err = expectEngineError(await rejection(() => processClient(ff, clock).getWorkoutCount()), 'HEVY_RATE_LIMITED');
    assert.equal(err.exit, 4);
    assert.equal(ff.calls.length, 2, 'the first request and the one more try after the window');
    assert.ok(ff.calls[1].at >= T0 + WINDOW_MS);
  });
});
