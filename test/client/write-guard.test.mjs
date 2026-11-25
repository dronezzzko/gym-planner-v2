import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { createHevyClient } from '../../engine/hevy/client.mjs';
import { EngineError } from '../../engine/util/errors.mjs';
import { createFakeClock, startFakeHevy } from '../fake-hevy/server.mjs';
import {
  blockNetwork,
  scrubHevyEnv,
  createFixtureFetch,
  createTestClock,
  FIXTURE_BASE_URL,
  jsonResponse,
  loopbackFetch,
  TEST_KEY,
} from '../helpers/fixture-fetch.mjs';

const T0 = Date.parse('2026-11-24T09:00:00.000Z');
const REAL_HOST = 'https://api.hevyapp.com';
// DESIGN 4.3: the message of BASE_URL_REFUSED.
const MSG_BASE_URL_REFUSED = 'HEVY_BASE_URL is for the test suite only; unset it to use Hevy';
const ROUTINE_ID = '5b2ab5ff-3577-42c2-a208-dc0551a7797b';

const folderBody = (title) => ({ routine_folder: { title } });
const templateBody = (title) => ({
  exercise: { title, exercise_type: 'weight_reps', equipment_category: 'machine', muscle_group: 'shoulders', other_muscles: ['upper_back'] },
});
function routineBody(title, folderId) {
  return {
    routine: {
      title,
      folder_id: folderId,
      notes: 'Write guard v1. Stop at sharp pain.',
      exercises: [
        {
          exercise_template_id: '79D0BB3A',
          superset_id: null,
          rest_seconds: 150,
          notes: 'DO: 3 x 8-12.',
          sets: [
            { type: 'warmup', weight_kg: 40, reps: null, distance_meters: null, duration_seconds: null, custom_metric: null, rep_range: { start: 8, end: 8 } },
            { type: 'normal', weight_kg: 60, reps: null, distance_meters: null, duration_seconds: null, custom_metric: null, rep_range: { start: 8, end: 12 } },
          ],
        },
        {
          exercise_template_id: '422B08F1',
          superset_id: 0,
          rest_seconds: 0,
          notes: null,
          sets: [{ type: 'normal', weight_kg: null, reps: null, distance_meters: null, duration_seconds: null, custom_metric: null, rep_range: { start: 12, end: 15 } }],
        },
        {
          exercise_template_id: '94B7239B',
          superset_id: 0,
          rest_seconds: 90,
          notes: null,
          sets: [{ type: 'normal', weight_kg: 20, reps: null, distance_meters: null, duration_seconds: null, custom_metric: null, rep_range: { start: 10, end: 12 } }],
        },
      ],
    },
  };
}

const WRITES = [
  ['createFolder', (c) => c.createFolder(folderBody('Guarded Folder'))],
  ['createRoutine', (c) => c.createRoutine(routineBody('A - Guarded', 9001))],
  ['updateRoutine', (c) => c.updateRoutine(ROUTINE_ID, routineBody('A - Guarded', 9001))],
  ['createCustomTemplate', (c) => c.createCustomTemplate(templateBody('Guarded Raise'))],
];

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

function expectEngineError(err, codes) {
  const allowed = Array.isArray(codes) ? codes : [codes];
  assert.ok(err instanceof EngineError, `expected an EngineError ${allowed.join(' or ')}, got ${err?.name}: ${err?.message}`);
  assert.ok(allowed.includes(err.code), `expected ${allowed.join(' or ')}, got ${err.code}: ${err.message}`);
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

/** A refusal may come from createHevyClient itself or from the first call; either way nothing is sent. */
async function refusal(options, call) {
  let client;
  try {
    client = createHevyClient(options);
  } catch (err) {
    return err;
  }
  return rejection(() => call(client));
}

function anyWriteRoute() {
  return [
    { method: 'POST', path: '/v1/routine_folders', response: jsonResponse(201, { id: 9001, index: 0, title: 'x', updated_at: 'x', created_at: 'x' }) },
    { method: 'POST', path: '/v1/routines', response: jsonResponse(201, { routine: { id: ROUTINE_ID } }) },
    { method: 'PUT', path: /^\/v1\/routines\/[^/]+$/, response: jsonResponse(200, { routine: { id: ROUTINE_ID } }) },
    { method: 'POST', path: '/v1/exercise_templates', response: jsonResponse(200, { id: 1 }) },
  ];
}

describe('the structural write guard: writes need allowWrites (DESIGN 7.5 step 1, BUILD-RULES 1)', () => {
  for (const allowWrites of [undefined, false]) {
    for (const [name, call] of WRITES) {
      test(`${name} with allowWrites ${String(allowWrites)} throws WRITE_GUARD before any request`, async () => {
        const ff = createFixtureFetch({ routes: anyWriteRoute() });
        const clock = createTestClock(T0);
        const options = { key: TEST_KEY, baseUrl: FIXTURE_BASE_URL, testMode: true, fetchImpl: ff.fetch, sleep: clock.sleep, now: clock.now };
        if (allowWrites !== undefined) options.allowWrites = allowWrites;
        const err = expectEngineError(await rejection(() => call(createHevyClient(options))), 'WRITE_GUARD');
        assert.equal(err.exit, 5);
        assert.deepEqual(ff.calls, [], 'nothing reaches the network');
      });
    }
  }

  test('reads still work on a client without allowWrites', async () => {
    const ff = createFixtureFetch({ scenarios: ['user-kg'] });
    const clock = createTestClock(T0);
    const client = createHevyClient({ key: TEST_KEY, baseUrl: FIXTURE_BASE_URL, testMode: true, fetchImpl: ff.fetch, sleep: clock.sleep, now: clock.now });
    assert.equal(await client.getWorkoutCount(), 26);
  });
});

describe('the four allow-listed writes reach the local fake exactly as sent (DESIGN 7.1, H-LM-6)', () => {
  let fake;
  before(async () => {
    fake = await startFakeHevy({ seed: 'empty', clock: createFakeClock('2026-11-24T09:00:00Z') });
  });
  after(async () => {
    await fake.close();
  });

  function writeClient() {
    const lf = loopbackFetch();
    const clock = createTestClock(T0);
    const client = createHevyClient({ key: fake.key, baseUrl: fake.url, testMode: true, allowWrites: true, fetchImpl: lf.fetch, sleep: clock.sleep, now: clock.now });
    return { client, lf };
  }

  test('folder, routine, update and custom template: ids from each documented envelope', async () => {
    fake.requests.length = 0;
    fake.control.setVariants({ folderEnvelope: 'bare', routineEnvelope: 'object' });
    const { client, lf } = writeClient();
    const folder = await client.createFolder(folderBody('Guard Test Folder'));
    assert.equal(typeof folder.id, 'number');
    assert.equal(folder.raw.id, folder.id);
    assert.equal(folder.raw.title, 'Guard Test Folder');

    const sent = routineBody('A - Guard Test', folder.id);
    const created = await client.createRoutine(sent);
    assert.equal(typeof created.id, 'string');
    assert.match(created.id, /^[0-9a-f-]{36}$/);
    assert.equal(created.raw.routine.id, created.id);

    const changed = routineBody('A - Guard Test (2)', folder.id);
    const updated = await client.updateRoutine(created.id, changed);
    assert.equal(updated.routine.id, created.id);
    assert.equal(updated.routine.title, 'A - Guard Test (2)');

    const template = await client.createCustomTemplate(templateBody('Guard Raise'));
    assert.equal(template.rawId, 1, 'the documented 200 {id: <integer>} is returned as it came (H-EX-6)');
    assert.deepEqual(template.raw, { id: 1 });

    const writes = fake.requests.filter((r) => r.method !== 'GET');
    assert.deepEqual(
      writes.map((r) => [r.method, r.path]),
      [
        ['POST', '/v1/routine_folders'],
        ['POST', '/v1/routines'],
        ['PUT', `/v1/routines/${created.id}`],
        ['POST', '/v1/exercise_templates'],
      ],
    );
    assert.deepEqual(writes[0].body, folderBody('Guard Test Folder'));
    assert.deepEqual(writes[1].body, sent);
    assert.deepEqual(writes[2].body, changed);
    assert.deepEqual(writes[3].body, templateBody('Guard Raise'));
    for (const request of fake.requests) assert.equal(request.apiKey, 'present');
    for (const call of lf.calls) {
      assert.equal(call.headers['api-key'], fake.key);
      assert.equal(call.headers.authorization, undefined, 'never an Authorization header');
      assert.ok(!call.url.includes(fake.key), 'the key is never in a URL');
    }
  });

  test('a wrapped folder envelope ({routine_folder: ...}) still gives the id (H-RT-2)', async () => {
    fake.control.setVariants({ folderEnvelope: 'wrapped' });
    const { client } = writeClient();
    const folder = await client.createFolder(folderBody('Wrapped Folder'));
    assert.equal(typeof folder.id, 'number');
    assert.equal(folder.raw.routine_folder.id, folder.id);
    fake.control.setVariants({ folderEnvelope: 'bare' });
  });

  test('a one-element routine array gives the id and the routine (H-RT-3, H-RT-7)', async () => {
    const { client } = writeClient();
    const folder = await client.createFolder(folderBody('Array Folder'));
    fake.control.setVariants({ routineEnvelope: 'array' });
    const created = await client.createRoutine(routineBody('A - Array', folder.id));
    assert.equal(typeof created.id, 'string');
    assert.equal(created.raw.routine[0].id, created.id);
    const updated = await client.updateRoutine(created.id, routineBody('A - Array 2', folder.id));
    assert.equal(updated.routine.id, created.id);
    fake.control.setVariants({ routineEnvelope: 'object' });
  });

  test('an empty create response gives id null and the POST is never re-sent (H-RT-3)', async () => {
    const { client } = writeClient();
    const folder = await client.createFolder(folderBody('Empty Envelope Folder'));
    fake.requests.length = 0;
    fake.control.setVariants({ routineEnvelope: 'empty' });
    const created = await client.createRoutine(routineBody('A - Empty', folder.id));
    assert.equal(created.id, null);
    assert.equal(fake.requests.filter((r) => r.method === 'POST' && r.path === '/v1/routines').length, 1);
    fake.control.setVariants({ routineEnvelope: 'object' });
  });

  test('an empty update response gives routine null and the PUT is never re-sent', async () => {
    const { client } = writeClient();
    const folder = await client.createFolder(folderBody('Empty Update Folder'));
    const created = await client.createRoutine(routineBody('A - Empty Update', folder.id));
    fake.requests.length = 0;
    fake.control.setVariants({ routineEnvelope: 'empty' });
    const updated = await client.updateRoutine(created.id, routineBody('A - Empty Update 2', folder.id));
    assert.equal(updated.routine, null);
    assert.equal(fake.requests.filter((r) => r.method === 'PUT').length, 1);
    fake.control.setVariants({ routineEnvelope: 'object' });
  });
});

describe('the key goes only to api.hevyapp.com, or to loopback in test mode (DESIGN 4.3, 7.5, R-10-018)', () => {
  for (const baseUrl of [undefined, REAL_HOST]) {
    test(`test mode refuses the real host (baseUrl ${String(baseUrl)}) with TEST_MODE_REAL_HOST before any request`, async () => {
      const ff = createFixtureFetch({ scenarios: ['user-kg'] });
      const clock = createTestClock(T0);
      const options = { key: TEST_KEY, testMode: true, fetchImpl: ff.fetch, sleep: clock.sleep, now: clock.now };
      if (baseUrl !== undefined) options.baseUrl = baseUrl;
      const err = expectEngineError(await refusal(options, (c) => c.getUserInfo()), 'TEST_MODE_REAL_HOST');
      assert.equal(err.exit, 3);
      assert.deepEqual(ff.calls, []);
    });
  }

  for (const baseUrl of [`${REAL_HOST}/`, 'https://API.HEVYAPP.COM', `${REAL_HOST}:443`]) {
    test(`test mode refuses another spelling of the real host (${baseUrl}) before any request`, async () => {
      const ff = createFixtureFetch({ scenarios: ['user-kg'] });
      const clock = createTestClock(T0);
      const options = { key: TEST_KEY, baseUrl, testMode: true, fetchImpl: ff.fetch, sleep: clock.sleep, now: clock.now };
      const err = expectEngineError(await refusal(options, (c) => c.getUserInfo()), ['TEST_MODE_REAL_HOST', 'BASE_URL_REFUSED']);
      assert.equal(err.exit, 3);
      assert.deepEqual(ff.calls, []);
    });
  }

  test('test mode refuses a write to the real host even with allowWrites', async () => {
    const ff = createFixtureFetch({ routes: anyWriteRoute() });
    const clock = createTestClock(T0);
    const options = { key: TEST_KEY, testMode: true, allowWrites: true, fetchImpl: ff.fetch, sleep: clock.sleep, now: clock.now };
    for (const [, call] of WRITES) {
      expectEngineError(await refusal(options, call), 'TEST_MODE_REAL_HOST');
    }
    assert.deepEqual(ff.calls, []);
  });

  for (const baseUrl of ['http://127.0.0.1:47321', 'http://localhost:8080', 'https://evil.example.com', 'http://api.hevyapp.com']) {
    test(`outside test mode a base URL of ${baseUrl} is BASE_URL_REFUSED before any request`, async () => {
      const ff = createFixtureFetch({ key: null, routes: [{ method: '*', path: /.*/, response: jsonResponse(200, {}) }] });
      const clock = createTestClock(T0);
      const options = { key: TEST_KEY, baseUrl, testMode: false, fetchImpl: ff.fetch, sleep: clock.sleep, now: clock.now };
      const err = expectEngineError(await refusal(options, (c) => c.getUserInfo()), 'BASE_URL_REFUSED');
      assert.equal(err.exit, 3);
      assert.equal(err.message, MSG_BASE_URL_REFUSED);
      assert.ok(!err.message.includes(TEST_KEY));
      assert.deepEqual(ff.calls, []);
    });
  }

  test('outside test mode the default base URL is https://api.hevyapp.com', async () => {
    const ff = createFixtureFetch({ scenarios: ['user-kg'] });
    const clock = createTestClock(T0);
    const client = createHevyClient({ key: TEST_KEY, testMode: false, fetchImpl: ff.fetch, sleep: clock.sleep, now: clock.now });
    assert.deepEqual(await client.getUserInfo(), { weightUnit: 'kg', distanceUnit: 'kilometers', isPro: true });
    assert.deepEqual(ff.calls.map((c) => c.url), ['https://api.hevyapp.com/v1/user/info']);
    assert.deepEqual(network.attempts, [], 'the injected fetch answered; nothing left the process');
  });

  for (const baseUrl of [
    'http://example.com:8080',
    'http://127.0.0.1.nip.io:8080',
    'http://localhost.example.com:8080',
    'http://localhost:1234@evil.example.com/',
    'https://evil.example.com',
    'not a url',
  ]) {
    test(`test mode refuses a non-loopback base URL ${JSON.stringify(baseUrl)} before any request`, async () => {
      const ff = createFixtureFetch({ key: null, routes: [{ method: '*', path: /.*/, response: jsonResponse(200, {}) }] });
      const clock = createTestClock(T0);
      const options = { key: TEST_KEY, baseUrl, testMode: true, fetchImpl: ff.fetch, sleep: clock.sleep, now: clock.now };
      const err = expectEngineError(await refusal(options, (c) => c.getUserInfo()), ['BASE_URL_REFUSED', 'TEST_MODE_REAL_HOST']);
      assert.equal(err.exit, 3);
      assert.deepEqual(ff.calls, []);
    });
  }

  test('the key travels only in the api-key header: never in a URL, a body or an Authorization header', async () => {
    const ff = createFixtureFetch({ scenarios: ['user-kg'], routes: anyWriteRoute() });
    const clock = createTestClock(T0);
    const client = createHevyClient({
      key: TEST_KEY,
      baseUrl: FIXTURE_BASE_URL,
      testMode: true,
      allowWrites: true,
      fetchImpl: ff.fetch,
      sleep: clock.sleep,
      now: clock.now,
    });
    await client.getUserInfo();
    await client.listAll('routines');
    await client.getExerciseHistory('D04AC939', { startDate: '2026-10-01T00:00:00Z' });
    for (const [, call] of WRITES) await call(client);
    assert.equal(ff.calls.length, 7);
    for (const call of ff.calls) {
      assert.equal(call.headers['api-key'], TEST_KEY, `${call.method} ${call.path}`);
      assert.equal(call.headers.authorization, undefined);
      assert.ok(!call.url.includes(TEST_KEY) && !call.url.includes(encodeURIComponent(TEST_KEY)));
      assert.ok(!call.bodyText.includes(TEST_KEY));
      const otherHeaders = Object.entries(call.headers).filter(([name]) => name !== 'api-key');
      assert.ok(!JSON.stringify(otherHeaders).includes(TEST_KEY), 'no other header carries the key');
    }
    for (const call of ff.calls.filter((c) => c.method !== 'GET')) {
      assert.match(call.headers['content-type'] ?? '', /^application\/json/, 'write bodies are sent as JSON');
    }
  });
});

describe('redirects are never followed (DESIGN 4.3 "Never")', () => {
  test('every request, reads and writes, asks fetch not to follow redirects', async () => {
    const ff = createFixtureFetch({ scenarios: ['user-kg'], routes: anyWriteRoute() });
    const clock = createTestClock(T0);
    const client = createHevyClient({
      key: TEST_KEY,
      baseUrl: FIXTURE_BASE_URL,
      testMode: true,
      allowWrites: true,
      fetchImpl: ff.fetch,
      sleep: clock.sleep,
      now: clock.now,
    });
    await client.getUserInfo();
    await client.listAll('workouts');
    for (const [, call] of WRITES) await call(client);
    assert.equal(ff.calls.length, 8);
    for (const call of ff.calls) assert.ok(['manual', 'error'].includes(call.redirect), `${call.method} ${call.path}: redirect mode ${call.redirect}`);
  });

  test('a redirect answering a write is not followed', async () => {
    const ff = createFixtureFetch({
      routes: [{ method: 'PUT', path: /^\/v1\/routines\//, response: { status: 307, headers: { location: 'https://evil.example.com/v1/routines/x' }, body: '' } }],
    });
    const clock = createTestClock(T0);
    const client = createHevyClient({
      key: TEST_KEY,
      baseUrl: FIXTURE_BASE_URL,
      testMode: true,
      allowWrites: true,
      fetchImpl: ff.fetch,
      sleep: clock.sleep,
      now: clock.now,
    });
    const err = await rejection(() => client.updateRoutine(ROUTINE_ID, routineBody('A - Redirected', 9001)));
    assert.ok(err instanceof EngineError, `a redirect fails as an EngineError, got ${err?.name}: ${err?.message}`);
    assert.equal(ff.calls.length, 1, 'the PUT is sent once and never re-sent anywhere');
  });

  test('a redirect to another host is refused, and nothing is sent there', async () => {
    const ff = createFixtureFetch({
      routes: [{ path: '/v1/user/info', response: { status: 302, headers: { location: 'https://evil.example.com/v1/user/info' }, body: '' } }],
    });
    const clock = createTestClock(T0);
    const client = createHevyClient({ key: TEST_KEY, baseUrl: FIXTURE_BASE_URL, testMode: true, fetchImpl: ff.fetch, sleep: clock.sleep, now: clock.now });
    const err = await rejection(() => client.getUserInfo());
    assert.ok(err instanceof EngineError, `a redirect fails as an EngineError, got ${err?.name}: ${err?.message}`);
    assert.ok(ff.calls.every((c) => c.origin === FIXTURE_BASE_URL), 'no request to the redirect target');
    assert.ok(!String(err.message).includes(TEST_KEY));
  });
});

describe('the method-and-path allow-list: an id can never steer a request to another endpoint (DESIGN 4.3, 7.1)', () => {
  const traversalIds = ['../workouts/abc', '../../v1/workouts/abc', '..', 'a/b', 'x?pageSize=11', 'x#fragment', '%2e%2e/workouts/abc', '..%2Fworkouts'];

  function catchAllFetch() {
    return createFixtureFetch({
      key: null,
      routes: [
        { method: 'GET', path: /.*/, response: jsonResponse(200, { routine: { id: ROUTINE_ID } }) },
        { method: 'PUT', path: /.*/, response: jsonResponse(200, { routine: { id: ROUTINE_ID } }) },
      ],
    });
  }

  for (const id of traversalIds) {
    test(`updateRoutine(${JSON.stringify(id)}) is refused or stays one PUT /v1/routines/<one segment>`, async () => {
      const ff = catchAllFetch();
      const clock = createTestClock(T0);
      const client = createHevyClient({
        key: TEST_KEY,
        baseUrl: FIXTURE_BASE_URL,
        testMode: true,
        allowWrites: true,
        fetchImpl: ff.fetch,
        sleep: clock.sleep,
        now: clock.now,
      });
      try {
        await client.updateRoutine(id, routineBody('A - Traversal', 9001));
      } catch (err) {
        expectEngineError(err, ['WRITE_GUARD', 'ENDPOINT_NOT_ALLOWED', 'HEVY_REQUEST_REJECTED', 'HEVY_ROUTINE_NOT_FOUND', 'HEVY_NOT_FOUND']);
      }
      for (const call of ff.calls.filter((c) => c.method !== 'GET')) {
        assert.equal(call.method, 'PUT');
        assert.match(call.path, /^\/v1\/routines\/[^/]+$/, `the PUT went to ${call.path}`);
        assert.ok(!['..', '.', '%2e%2e', '%2E%2E'].includes(call.path.split('/')[3]), `the PUT went to ${call.path}`);
        assert.deepEqual(call.query, {}, 'an id cannot add a query string');
      }
    });

    test(`getRoutine(${JSON.stringify(id)}) never reads another endpoint`, async () => {
      const ff = catchAllFetch();
      const clock = createTestClock(T0);
      const client = createHevyClient({ key: TEST_KEY, baseUrl: FIXTURE_BASE_URL, testMode: true, fetchImpl: ff.fetch, sleep: clock.sleep, now: clock.now });
      await client.getRoutine(id).catch((err) => assert.ok(err instanceof EngineError, `${err?.name}: ${err?.message}`));
      for (const call of ff.calls) {
        assert.match(call.path, /^\/v1\/routines\/[^/]+$/, `the GET went to ${call.path}`);
        assert.deepEqual(call.query, {});
      }
    });
  }
});

describe('a write body holds only allow-listed keys and finite numbers, or nothing is sent (R-11-044, DESIGN 7.4)', () => {
  const withSet = (extra) => {
    const body = routineBody('A - Guarded', 9001);
    Object.assign(body.routine.exercises[0].sets[1], extra);
    return body;
  };
  const cases = [
    ['an rpe key on a routine set', (c) => c.createRoutine(withSet({ rpe: 8 }))],
    ['an rir key on a routine set', (c) => c.updateRoutine(ROUTINE_ID, withSet({ rir: 2 }))],
    ['a response-only index on an exercise', (c) => {
      const body = routineBody('A - Guarded', 9001);
      body.routine.exercises[0].index = 0;
      return c.updateRoutine(ROUTINE_ID, body);
    }],
    ['a response-only id on the routine', (c) => {
      const body = routineBody('A - Guarded', 9001);
      body.routine.id = ROUTINE_ID;
      return c.updateRoutine(ROUTINE_ID, body);
    }],
    ['a second top-level key', (c) => c.createRoutine({ ...routineBody('A - Guarded', 9001), routine_folder: { title: 'x' } })],
    ['a key the folder body does not have', (c) => c.createFolder({ routine_folder: { title: 'Guarded Folder', index: 0 } })],
    ['a read-side key on a custom exercise', (c) => c.createCustomTemplate({ exercise: { ...templateBody('Guarded Raise').exercise, thumbnail_url: null } })],
    ['a NaN weight', (c) => c.createRoutine(withSet({ weight_kg: Number.NaN }))],
    ['an infinite rest', (c) => {
      const body = routineBody('A - Guarded', 9001);
      body.routine.exercises[0].rest_seconds = Number.POSITIVE_INFINITY;
      return c.updateRoutine(ROUTINE_ID, body);
    }],
  ];
  for (const [label, call] of cases) {
    test(`${label} is refused before sending`, async () => {
      const ff = createFixtureFetch({ routes: anyWriteRoute() });
      const clock = createTestClock(T0);
      const client = createHevyClient({
        key: TEST_KEY,
        baseUrl: FIXTURE_BASE_URL,
        testMode: true,
        allowWrites: true,
        fetchImpl: ff.fetch,
        sleep: clock.sleep,
        now: clock.now,
      });
      expectEngineError(await rejection(() => call(client)), ['WRITE_GUARD', 'NON_FINITE_NUMBER']);
      assert.deepEqual(ff.calls, [], 'nothing reaches the network');
    });
  }
});

describe('no DELETE, no PATCH, no other write (DESIGN 7.1, H-LM-1, H-LM-6)', () => {
  test('the client offers no delete, remove or patch operation', () => {
    const ff = createFixtureFetch({});
    const clock = createTestClock(T0);
    const client = createHevyClient({ key: TEST_KEY, baseUrl: FIXTURE_BASE_URL, testMode: true, allowWrites: true, fetchImpl: ff.fetch, sleep: clock.sleep, now: clock.now });
    const names = new Set();
    for (let o = client; o && o !== Object.prototype; o = Object.getPrototypeOf(o)) {
      for (const name of Object.getOwnPropertyNames(o)) names.add(name);
    }
    const offending = [...names].filter((name) => /delete|remove|patch|destroy|archive/i.test(name));
    assert.deepEqual(offending, []);
    for (const method of [
      'getUserInfo',
      'listAll',
      'getWorkoutCount',
      'getWorkoutEvents',
      'getWorkout',
      'getRoutine',
      'getFolder',
      'getTemplate',
      'getExerciseHistory',
      'createFolder',
      'createRoutine',
      'updateRoutine',
      'createCustomTemplate',
    ]) {
      assert.equal(typeof client[method], 'function', `HevyClient.${method}`);
    }
  });

  test('every request the client sends is a GET, or one of the four allow-listed writes', async () => {
    const ff = createFixtureFetch({ scenarios: ['user-kg'], routes: anyWriteRoute() });
    const clock = createTestClock(T0);
    const client = createHevyClient({ key: TEST_KEY, baseUrl: FIXTURE_BASE_URL, testMode: true, allowWrites: true, fetchImpl: ff.fetch, sleep: clock.sleep, now: clock.now });
    await client.getUserInfo();
    await client.listAll('workouts');
    await client.listAll('routines');
    await client.listAll('routine_folders');
    await client.listAll('exercise_templates');
    await client.listAll('body_measurements');
    await client.getWorkoutCount();
    await client.getWorkoutEvents('2026-11-01T00:00:00Z');
    await client.getWorkout('4a668d20-2e06-4749-9854-f3fec1d95072');
    await client.getRoutine('787f9088-eb5a-476c-9cc1-9967b7b20585').catch(() => {});
    await client.getFolder(2210457);
    await client.getTemplate('b58f93c5-e752-4fa3-bb84-89e5dc516822');
    await client.getExerciseHistory('D04AC939');
    for (const [, call] of WRITES) await call(client);
    const allowed = [
      ['POST', /^\/v1\/routine_folders$/],
      ['POST', /^\/v1\/routines$/],
      ['PUT', /^\/v1\/routines\/[^/]+$/],
      ['POST', /^\/v1\/exercise_templates$/],
    ];
    for (const call of ff.calls) {
      if (call.method === 'GET') continue;
      assert.ok(allowed.some(([m, p]) => m === call.method && p.test(call.path)), `${call.method} ${call.path} is not allow-listed`);
    }
    assert.ok(!ff.calls.some((c) => ['DELETE', 'PATCH'].includes(c.method)));
  });

  test('the client prints nothing: no console output on reads, writes or failures (DESIGN 4.3 "never log bodies")', async () => {
    const methods = ['log', 'info', 'warn', 'error', 'debug', 'trace'];
    const saved = Object.fromEntries(methods.map((m) => [m, console[m]]));
    const printed = [];
    for (const m of methods) console[m] = (...args) => printed.push([m, args]);
    try {
      const ff = createFixtureFetch({
        scenarios: ['user-kg'],
        routes: [...anyWriteRoute(), { path: '/v1/workouts/count', response: jsonResponse(400, { error: `bad ${TEST_KEY}` }) }],
      });
      const clock = createTestClock(T0);
      const client = createHevyClient({
        key: TEST_KEY,
        baseUrl: FIXTURE_BASE_URL,
        testMode: true,
        allowWrites: true,
        fetchImpl: ff.fetch,
        sleep: clock.sleep,
        now: clock.now,
      });
      await client.getUserInfo();
      await client.listAll('workouts');
      await client.getWorkoutCount().catch(() => {});
      for (const [, call] of WRITES) await call(client);
    } finally {
      for (const m of methods) console[m] = saved[m];
    }
    assert.deepEqual(printed, []);
  });
});
