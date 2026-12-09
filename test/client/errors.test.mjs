import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { inspect } from 'node:util';
import { createHevyClient } from '../../engine/hevy/client.mjs';
import { translateHttpError } from '../../engine/hevy/errors.mjs';
import { EngineError } from '../../engine/util/errors.mjs';
import { createFakeClock, startFakeHevy } from '../fake-hevy/server.mjs';
import {
  blockNetwork,
  createFixtureFetch,
  createTestClock,
  expressPage,
  FIXTURE_BASE_URL,
  fixtureBody,
  fixtureResponse,
  HTML_TYPE,
  JSON_TYPE,
  jsonResponse,
  loopbackFetch,
  TEST_KEY,
  textResponse,
} from '../helpers/fixture-fetch.mjs';
import { makeTempState } from '../helpers/temp-state.mjs';

// Expected texts are DESIGN.md 7.6's message column; codes and exits are 7.6 and the exit table of section 5.1.
const MSG_KEY_INVALID =
  'Hevy rejected the API key: it is wrong or was revoked. Create a new one at https://developers.hevy.com/api-key (needs Hevy Pro).';
const MSG_ROUTINE_NOT_FOUND = 'This routine no longer exists in Hevy (it was probably deleted in the app).';
const MSG_ENDPOINT_CHANGED =
  "Hevy's API answered as if this endpoint no longer exists; nothing was changed. The planner may need an update.";
const MSG_SERVER_ERROR = "Hevy's servers had a problem; nothing was changed. Try again in a few minutes.";
const MSG_UNREACHABLE = 'Hevy could not be reached (offline or blocked). You can continue in local-only mode.';
const MSG_ROUTINE_LIMIT_PREFIX = "Hevy's free-account limit of 4 routines is reached.";
const MSG_CUSTOM_LIMIT_PREFIX = "Hevy's free-account limit of 7 custom exercises is reached.";
// 7.6 gives "Hevy is limiting requests right now. Wait 5 minutes and run the step again." and 7.3 gives "Hevy is still
// limiting requests; try again later" for the same code; either wording is accepted.
const MSG_RATE_LIMITED = /^Hevy is (still )?limiting requests/;
const MSG_NOT_FOUND = /^Hevy has no .+ with that id\.$/;
const rejected = (text) => `Hevy rejected the request and saved nothing: ${text}.`;
const forbidden = (text) => `Hevy refused the request (403): ${text}. API keys need an active Hevy Pro subscription.`;

const T0 = Date.parse('2026-11-24T09:00:00.000Z');
const ROUTINE_ID = '5b2ab5ff-3577-42c2-a208-dc0551a7797b';
const ROUTINE_PATH = `/v1/routines/${ROUTINE_ID}`;
const FOLDER_ID = 2206981;
const WORKOUT_ID = '4a668d20-2e06-4749-9854-f3fec1d95072';
const TEMPLATE_ID = 'b58f93c5-e752-4fa3-bb84-89e5dc516822';
const WRONG_KEY = '0b7e19c4-62d8-4f3a-b5e1-9c8d7a6f5e4d';
const PAGE_SIZE_400 = 'pageSize must be less than or equal to 10';

let network;
let state;
before(() => {
  network = blockNetwork();
  state = makeTempState({ label: 'client-errors' });
});
after(() => {
  network.restore();
  state.cleanup();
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

function errorTexts(err) {
  const out = [String(err?.message), String(err?.stack), JSON.stringify(err?.details ?? null), String(err)];
  let cause = err?.cause;
  for (let depth = 0; cause !== undefined && cause !== null && depth < 5; depth += 1) {
    out.push(String(cause?.message ?? cause), String(cause?.stack ?? ''));
    cause = cause?.cause;
  }
  return out.join('\n');
}

function assertKeyAbsent(err, key) {
  const text = errorTexts(err);
  assert.ok(!text.includes(key), 'the key must not appear in the error');
  assert.ok(!text.includes(encodeURIComponent(key)), 'the URL-encoded key must not appear in the error');
  for (let i = 0; i + 32 <= key.length; i += 1) {
    assert.ok(!text.includes(key.slice(i, i + 32)), `no 32-character run of the key may appear (offset ${i})`);
  }
}

/** A refusal may come from createHevyClient itself or from the first call. */
async function refusal(options, call) {
  let client;
  try {
    client = createHevyClient(options);
  } catch (err) {
    return err;
  }
  return rejection(() => call(client));
}

const FRAGMENT_CHARS = 6;

/** Every text an error exposes: each string it reaches by own properties (message, stack, details, cause), and its printed forms. */
function exposedTexts(err) {
  const texts = [];
  const seen = new Set();
  const visit = (value, depth) => {
    if (typeof value === 'string') {
      texts.push(value);
      return;
    }
    if (value === null || typeof value !== 'object' || depth > 6 || seen.has(value)) return;
    seen.add(value);
    for (const name of Object.getOwnPropertyNames(value)) {
      texts.push(name);
      visit(Reflect.get(value, name), depth + 1);
    }
  };
  visit(err, 0);
  texts.push(String(err), inspect(err, { depth: 6, breakLength: Infinity }), JSON.stringify(err?.details ?? null));
  return texts;
}

/** No run of 6 characters of the key, raw, JSON-escaped, inspect-escaped or URL-encoded, appears anywhere in the error. */
function assertNoKeyFragment(err, key, label) {
  const texts = exposedTexts(err);
  for (let at = 0; at + FRAGMENT_CHARS <= key.length; at += 1) {
    const fragment = key.slice(at, at + FRAGMENT_CHARS);
    const forms = new Set([fragment, JSON.stringify(fragment).slice(1, -1), inspect(fragment).slice(1, -1), encodeURIComponent(fragment)]);
    for (const form of forms) {
      assert.ok(!texts.some((text) => text.includes(form)), `${label}: the error shows the ${FRAGMENT_CHARS} characters of the key at offset ${at}`);
    }
  }
}

// DESIGN 4.3 lists the HEVY_* codes of 7.6 among the client's throws; of those, the two about the key itself both lead
// the skill to the key conversation (11.3 step 2), and 7.6 names no code for a key refused before it is sent.
const KEY_CODES = ['HEVY_KEY_INVALID', 'HEVY_NO_KEY'];
const PLATFORM_WORDING = /invalid header value|Headers\.|ByteString|TypeError/i;

function assertPlainKeyRefusal(err, { label, write }) {
  assert.ok(err instanceof EngineError, `${label}: expected a plain-language EngineError, got ${err?.name ?? typeof err}`);
  assert.ok(KEY_CODES.includes(err.code), `${label}: expected ${KEY_CODES.join(' or ')}, got ${err.code}`);
  assert.equal(err.exit, 4, `${label}: exit 4, a Hevy access problem with nothing written (5.1)`);
  assert.match(err.message, /\bAPI key\b/, `${label}: the message says the API key is the problem`);
  assert.doesNotMatch(err.message, PLATFORM_WORDING, `${label}: the message is plain language, not the platform's TypeError`);
  if (!write) assert.equal(err.details?.localOnlyAvailable, true, `${label}: a read offers local-only mode (5.2)`);
}

function assertDetails(err, { method, path, status }) {
  assert.ok(err.details && typeof err.details === 'object', 'HEVY_* errors carry details');
  assert.equal(err.details.method, method);
  assert.equal(err.details.path, path);
  assert.equal(err.details.status, status);
  assert.equal(typeof err.details.localOnlyAvailable, 'boolean');
}

function translate(status, contentType, bodyText, method = 'GET', pathTemplate = '/v1/routines/{id}') {
  return translateHttpError({ status, contentType, bodyText }, { method, pathTemplate });
}

describe('translateHttpError: status and content type decide, never Hevy wording (DESIGN 7.6)', () => {
  test('the recorded 401 text/html InvalidApiKey is HEVY_KEY_INVALID with the plain-language message', () => {
    const res = fixtureResponse('errors/invalid-api-key.json');
    assert.equal(res.body, 'InvalidApiKey');
    const err = translate(401, res.headers['content-type'], res.body, 'GET', '/v1/user/info');
    expectEngineError(err, 'HEVY_KEY_INVALID');
    assert.equal(err.message, MSG_KEY_INVALID);
    assert.equal(err.exit, 4);
    assertDetails(err, { method: 'GET', path: '/v1/user/info', status: 401 });
    assert.equal(err.details.localOnlyAvailable, true, 'section 5.1: a read that fails on the key offers local-only mode');
  });

  test('any 401 is HEVY_KEY_INVALID: the OAuth JSON 401 and an empty 401 included', () => {
    const oauth = translate(401, JSON_TYPE, '{"message":"Invalid or expired token"}', 'GET', '/v1/workouts');
    expectEngineError(oauth, 'HEVY_KEY_INVALID');
    assert.equal(oauth.message, MSG_KEY_INVALID);
    const empty = translate(401, null, '', 'GET', '/v1/workouts/count');
    expectEngineError(empty, 'HEVY_KEY_INVALID');
    assert.equal(empty.message, MSG_KEY_INVALID);
  });

  for (const [file, pathTemplate] of [
    ['errors/workouts-page-size-11.json', '/v1/workouts'],
    ['errors/routines-page-size-11.json', '/v1/routines'],
    ['errors/routine-folders-page-size-11.json', '/v1/routine_folders'],
    ['errors/body-measurements-page-size-11.json', '/v1/body_measurements'],
    ['errors/exercise-templates-page-size-101.json', '/v1/exercise_templates'],
  ]) {
    test(`the live 400 of ${file} is HEVY_REQUEST_REJECTED showing Hevy's text`, () => {
      const body = fixtureBody(file);
      const err = translate(400, JSON_TYPE, JSON.stringify(body), 'GET', pathTemplate);
      expectEngineError(err, 'HEVY_REQUEST_REJECTED');
      assert.equal(err.message, rejected(body.error));
      assert.equal(err.exit, 4);
      assertDetails(err, { method: 'GET', path: pathTemplate, status: 400 });
    });
  }

  test('a 400 whose text says "not found" is still a rejected request, never "not found" (H-ACC-9)', () => {
    const err = translate(400, JSON_TYPE, '{"error":"Routine not found"}', 'GET', '/v1/routines/{id}');
    expectEngineError(err, 'HEVY_REQUEST_REJECTED');
    assert.equal(err.message, rejected('Routine not found'));
  });

  test("a 400 on a write shows Hevy's validation text as it is (third-party wording, H-RT-7)", () => {
    const text = "Unrecognized key(s) in object: 'index'";
    const err = translate(400, JSON_TYPE, JSON.stringify({ error: text }), 'PUT', '/v1/routines/{id}');
    expectEngineError(err, 'HEVY_REQUEST_REJECTED');
    assert.equal(err.message, rejected(text));
    assertDetails(err, { method: 'PUT', path: '/v1/routines/{id}', status: 400 });
  });

  test("a 400 JSON body with only a message field shows that message", () => {
    const err = translate(400, JSON_TYPE, '{"message":"Invalid request body"}', 'POST', '/v1/routines');
    expectEngineError(err, 'HEVY_REQUEST_REJECTED');
    assert.equal(err.message, rejected('Invalid request body'));
  });

  test("a 400 with Express's HTML page is rejected without quoting the HTML", () => {
    const err = translate(400, HTML_TYPE, expressPage('Bad Request'), 'POST', '/v1/routines');
    expectEngineError(err, 'HEVY_REQUEST_REJECTED');
    assert.ok(!err.message.includes('<'), err.message);
    assert.ok(!/DOCTYPE|<pre>/i.test(err.message), err.message);
  });

  test('a body that claims JSON but does not parse does not crash the translator', () => {
    const err = translate(400, JSON_TYPE, '{"error": "unterminated', 'GET', '/v1/workouts');
    expectEngineError(err, 'HEVY_REQUEST_REJECTED');
    const server = translate(502, JSON_TYPE, '<html>Bad gateway</html>', 'GET', '/v1/workouts');
    expectEngineError(server, 'HEVY_SERVER_ERROR');
  });

  test("a 403 routine-limit-exceeded is HEVY_ROUTINE_LIMIT with Hevy's message (H-LM-4)", () => {
    const message = 'Free accounts are limited to 4 routines. Upgrade to Hevy Pro (https://hevy.com/plans) to create more.';
    const err = translate(403, JSON_TYPE, JSON.stringify({ error: 'routine-limit-exceeded', message }), 'POST', '/v1/routines');
    expectEngineError(err, 'HEVY_ROUTINE_LIMIT');
    assert.ok(err.message.startsWith(MSG_ROUTINE_LIMIT_PREFIX), err.message);
    assert.ok(err.message.includes(message), "Hevy's message is shown");
    assertDetails(err, { method: 'POST', path: '/v1/routines', status: 403 });
  });

  test('a 403 exceeds-custom-exercise-limit is HEVY_CUSTOM_EXERCISE_LIMIT', () => {
    const message = 'Free accounts are limited to 7 custom exercises. Upgrade to Hevy Pro (https://hevy.com/plans) to create more.';
    const err = translate(403, JSON_TYPE, JSON.stringify({ error: 'exceeds-custom-exercise-limit', message }), 'POST', '/v1/exercise_templates');
    expectEngineError(err, 'HEVY_CUSTOM_EXERCISE_LIMIT');
    assert.ok(err.message.startsWith(MSG_CUSTOM_LIMIT_PREFIX), err.message);
    assertDetails(err, { method: 'POST', path: '/v1/exercise_templates', status: 403 });
  });

  test('any other 403 is HEVY_FORBIDDEN with the Pro hint; an HTML 403 never quotes its HTML', () => {
    const err = translate(403, JSON_TYPE, '{"error":"api-access-disabled"}', 'GET', '/v1/workouts');
    expectEngineError(err, 'HEVY_FORBIDDEN');
    assert.equal(err.message, forbidden('api-access-disabled'));
    assert.equal(err.exit, 4);
    const html = translate(403, HTML_TYPE, '<html><body>Forbidden</body></html>', 'GET', '/v1/workouts');
    expectEngineError(html, 'HEVY_FORBIDDEN');
    assert.ok(!html.message.includes('<'), html.message);
    assert.ok(html.message.includes('API keys need an active Hevy Pro subscription'), html.message);
  });

  test('the live JSON 404 on a routine is HEVY_ROUTINE_NOT_FOUND, for a GET and for a PUT', () => {
    const body = fixtureBody('errors/routine-not-found.json');
    const get = translate(404, JSON_TYPE, JSON.stringify(body), 'GET', '/v1/routines/{id}');
    expectEngineError(get, 'HEVY_ROUTINE_NOT_FOUND');
    assert.equal(get.message, MSG_ROUTINE_NOT_FOUND);
    assertDetails(get, { method: 'GET', path: '/v1/routines/{id}', status: 404 });
    const put = translate(404, JSON_TYPE, '{"error":"Routine doesn\'t exist or doesn\'t belong to the user"}', 'PUT', '/v1/routines/{id}');
    expectEngineError(put, 'HEVY_ROUTINE_NOT_FOUND');
    assert.equal(put.message, MSG_ROUTINE_NOT_FOUND);
  });

  test('an empty 404 on a routine is HEVY_ROUTINE_NOT_FOUND', () => {
    const err = translate(404, null, '', 'GET', '/v1/routines/{id}');
    expectEngineError(err, 'HEVY_ROUTINE_NOT_FOUND');
    assert.equal(err.message, MSG_ROUTINE_NOT_FOUND);
  });

  test('a JSON or empty 404 elsewhere is HEVY_NOT_FOUND ("Hevy has no <resource> with that id.")', () => {
    for (const [contentType, bodyText, pathTemplate] of [
      [null, '', '/v1/workouts/{id}'],
      [JSON_TYPE, '{"error":"Routine folder not found"}', '/v1/routine_folders/{id}'],
      [null, '', '/v1/exercise_templates/{id}'],
    ]) {
      const err = translate(404, contentType, bodyText, 'GET', pathTemplate);
      expectEngineError(err, 'HEVY_NOT_FOUND');
      assert.match(err.message, MSG_NOT_FOUND);
      assertDetails(err, { method: 'GET', path: pathTemplate, status: 404 });
    }
  });

  test("the live HTML \"Cannot GET\" 404 is HEVY_ENDPOINT_CHANGED, also on a routine path, without quoting the page", () => {
    const res = fixtureResponse('errors/unknown-route.json');
    for (const pathTemplate of ['/v1/routines/{id}', '/v1/workouts', '/v1/user/info']) {
      const err = translate(404, res.headers['content-type'], res.body, 'GET', pathTemplate);
      expectEngineError(err, 'HEVY_ENDPOINT_CHANGED');
      assert.equal(err.message, MSG_ENDPOINT_CHANGED);
      assert.equal(err.exit, 4);
      assertDetails(err, { method: 'GET', path: pathTemplate, status: 404 });
    }
  });

  test('the 429 with an empty body and no content type is HEVY_RATE_LIMITED', () => {
    const res = fixtureResponse('errors/rate-limited.json');
    assert.equal(res.body, '');
    const err = translate(429, null, res.body, 'GET', '/v1/workouts');
    expectEngineError(err, 'HEVY_RATE_LIMITED');
    assert.match(err.message, MSG_RATE_LIMITED);
    assert.equal(err.exit, 4);
    assertDetails(err, { method: 'GET', path: '/v1/workouts', status: 429 });
  });

  test('every 5xx is HEVY_SERVER_ERROR with the plain-language message', () => {
    for (const status of [500, 502, 503, 504]) {
      const err = translate(status, null, '', 'GET', '/v1/workouts/events');
      expectEngineError(err, 'HEVY_SERVER_ERROR');
      assert.equal(err.message, MSG_SERVER_ERROR);
      assertDetails(err, { method: 'GET', path: '/v1/workouts/events', status });
    }
  });

  test('a read error offers local-only mode (details.localOnlyAvailable true, section 5.2 "Local-only mode")', () => {
    for (const [status, contentType, bodyText] of [
      [400, JSON_TYPE, '{"error":"x"}'],
      [403, JSON_TYPE, '{"error":"x"}'],
      [404, HTML_TYPE, expressPage('Cannot GET /v1/workouts')],
      [429, null, ''],
      [500, null, ''],
    ]) {
      const err = translate(status, contentType, bodyText, 'GET', '/v1/workouts');
      assert.equal(err.details.localOnlyAvailable, true, `status ${status}`);
    }
  });
});

describe('the client maps every read status of the routine table [SYN 2.2 step 5, E3]', () => {
  const routineObject = () => fixtureBody('routine-states/a-planner-written/routine.json').routine;

  test('200 with a routine object is present, the routine returned as Hevy sent it', async () => {
    const ff = createFixtureFetch({ scenarios: ['routine-states/a-planner-written'] });
    const { client } = fixtureClient(ff);
    const result = await client.getRoutine(ROUTINE_ID);
    assert.equal(result.status, 'present');
    assert.equal(result.routine.id, ROUTINE_ID);
    assert.equal(result.routine.title, 'A - Full Body');
    assert.equal(result.routine.exercises.length, routineObject().exercises.length);
    assert.deepEqual(ff.misses, []);
    assert.deepEqual(ff.calls.map((c) => [c.method, c.path]), [['GET', ROUTINE_PATH]]);
  });

  test('200 with a one-element routine array is present (H-RT-9: an array is accepted)', async () => {
    const ff = createFixtureFetch({ routes: [{ path: ROUTINE_PATH, response: jsonResponse(200, { routine: [routineObject()] }) }] });
    const { client } = fixtureClient(ff);
    const result = await client.getRoutine(ROUTINE_ID);
    assert.equal(result.status, 'present');
    assert.equal(result.routine.id, ROUTINE_ID);
  });

  for (const [label, response] of [
    ['200 {} (no routine)', jsonResponse(200, {})],
    ['200 {routine: null}', jsonResponse(200, { routine: null })],
    ['a 200 with an empty body (H-RT-9: a 200 without routine)', { status: 200, headers: {}, body: '' }],
    ['the live JSON 404 {"error": "Routine not found"}', fixtureResponse('routine-states/d-deleted/routine.json')],
    ['an empty 404', { status: 404, headers: {}, body: '' }],
  ]) {
    test(`${label} is deleted`, async () => {
      const ff = createFixtureFetch({ routes: [{ path: ROUTINE_PATH, response }] });
      const { client, clock } = fixtureClient(ff);
      const result = await client.getRoutine(ROUTINE_ID);
      assert.deepEqual(result, { status: 'deleted', routine: null });
      assert.equal(ff.calls.length, 1, 'a not-found answer is never retried');
      assert.deepEqual(clock.sleeps.filter((ms) => ms >= 1000), []);
    });
  }

  test('the recorded routine-not-found exchange answers deleted for the all-zero id', async () => {
    const ff = createFixtureFetch({ scenarios: ['errors'] });
    const { client } = fixtureClient(ff);
    const result = await client.getRoutine('00000000-0000-0000-0000-000000000000');
    assert.deepEqual(result, { status: 'deleted', routine: null });
    assert.deepEqual(ff.misses, []);
  });

  test('an HTML "Cannot GET" 404 is thrown as HEVY_ENDPOINT_CHANGED, never deleted', async () => {
    const ff = createFixtureFetch({ routes: [{ path: ROUTINE_PATH, response: fixtureResponse('errors/unknown-route.json') }] });
    const { client } = fixtureClient(ff);
    const err = expectEngineError(await rejection(() => client.getRoutine(ROUTINE_ID)), 'HEVY_ENDPOINT_CHANGED');
    assert.equal(err.message, MSG_ENDPOINT_CHANGED);
    assertDetails(err, { method: 'GET', path: '/v1/routines/{id}', status: 404 });
    assert.equal(ff.calls.length, 1);
  });

  test('a 400 is thrown as HEVY_REQUEST_REJECTED with the path template, never deleted', async () => {
    const ff = createFixtureFetch({ routes: [{ path: ROUTINE_PATH, response: jsonResponse(400, { error: 'Routine not found' }) }] });
    const { client } = fixtureClient(ff);
    const err = expectEngineError(await rejection(() => client.getRoutine(ROUTINE_ID)), 'HEVY_REQUEST_REJECTED');
    assert.equal(err.message, rejected('Routine not found'));
    assertDetails(err, { method: 'GET', path: '/v1/routines/{id}', status: 400 });
    assert.ok(!JSON.stringify(err.details).includes(ROUTINE_ID), 'details name the path template, not the id');
  });

  test('a 401 is thrown as HEVY_KEY_INVALID', async () => {
    const ff = createFixtureFetch({ routes: [{ path: ROUTINE_PATH, response: fixtureResponse('errors/invalid-api-key.json') }] });
    const { client } = fixtureClient(ff);
    const err = expectEngineError(await rejection(() => client.getRoutine(ROUTINE_ID)), 'HEVY_KEY_INVALID');
    assert.equal(err.message, MSG_KEY_INVALID);
  });

  test('a 503 that persists through the read retries is thrown as HEVY_SERVER_ERROR', async () => {
    const ff = createFixtureFetch({ routes: [{ path: ROUTINE_PATH, response: { status: 503, headers: {}, body: '' } }] });
    const { client } = fixtureClient(ff);
    const err = expectEngineError(await rejection(() => client.getRoutine(ROUTINE_ID)), 'HEVY_SERVER_ERROR');
    assert.equal(err.message, MSG_SERVER_ERROR);
    assert.equal(ff.calls.length, 4, 'one request and 3 retries');
  });
});

describe('the client maps the other by-id reads', () => {
  const folderPath = `/v1/routine_folders/${FOLDER_ID}`;

  test('getFolder: 200 is present with the bare folder; a JSON or empty 404 is deleted', async () => {
    const present = createFixtureFetch({ scenarios: ['routine-states/a-planner-written'] });
    const got = await fixtureClient(present).client.getFolder(FOLDER_ID);
    assert.equal(got.status, 'present');
    assert.equal(got.folder.id, FOLDER_ID);
    assert.equal(got.folder.title, 'Full Body 2x - v1');
    for (const response of [jsonResponse(404, { error: 'Routine folder not found' }), { status: 404, headers: {}, body: '' }]) {
      const ff = createFixtureFetch({ routes: [{ path: folderPath, response }] });
      assert.deepEqual(await fixtureClient(ff).client.getFolder(FOLDER_ID), { status: 'deleted', folder: null });
    }
  });

  test('getFolder: an HTML 404 is HEVY_ENDPOINT_CHANGED and a 400 is HEVY_REQUEST_REJECTED', async () => {
    const html = createFixtureFetch({ routes: [{ path: folderPath, response: textResponse(404, expressPage(`Cannot GET ${folderPath}`)) }] });
    expectEngineError(await rejection(() => fixtureClient(html).client.getFolder(FOLDER_ID)), 'HEVY_ENDPOINT_CHANGED');
    const bad = createFixtureFetch({ routes: [{ path: folderPath, response: jsonResponse(400, { error: 'Invalid folder id' }) }] });
    const err = expectEngineError(await rejection(() => fixtureClient(bad).client.getFolder(FOLDER_ID)), 'HEVY_REQUEST_REJECTED');
    assert.equal(err.details.status, 400);
    assert.ok(err.details.path.startsWith('/v1/routine_folders/'), err.details.path);
    assert.ok(!err.details.path.includes(String(FOLDER_ID)), 'details name the path template, not the id');
  });

  test('getWorkout and getTemplate: a JSON or empty 404 is null', async () => {
    for (const response of [{ status: 404, headers: {}, body: '' }, jsonResponse(404, { error: 'Workout not found' })]) {
      const ff = createFixtureFetch({
        routes: [
          { path: `/v1/workouts/${WORKOUT_ID}`, response },
          { path: `/v1/exercise_templates/${TEMPLATE_ID}`, response },
        ],
      });
      const { client } = fixtureClient(ff);
      assert.equal(await client.getWorkout(WORKOUT_ID), null);
      assert.equal(await client.getTemplate(TEMPLATE_ID), null);
      assert.equal(ff.calls.length, 2);
    }
  });

  test('getWorkout and getTemplate: a 400 is HEVY_REQUEST_REJECTED and an HTML 404 HEVY_ENDPOINT_CHANGED, never null', async () => {
    const ff = createFixtureFetch({
      routes: [
        { path: `/v1/workouts/${WORKOUT_ID}`, response: jsonResponse(400, { error: 'Invalid workout id' }) },
        { path: `/v1/exercise_templates/${TEMPLATE_ID}`, response: textResponse(404, expressPage('Cannot GET /v1/exercise_templates/x')) },
      ],
    });
    const { client } = fixtureClient(ff);
    const workoutErr = expectEngineError(await rejection(() => client.getWorkout(WORKOUT_ID)), 'HEVY_REQUEST_REJECTED');
    assert.ok(workoutErr.details.path.startsWith('/v1/workouts/'), workoutErr.details.path);
    assert.ok(!workoutErr.details.path.includes(WORKOUT_ID), 'details name the path template, not the id');
    expectEngineError(await rejection(() => client.getTemplate(TEMPLATE_ID)), 'HEVY_ENDPOINT_CHANGED');
  });

  test("a list read refused with the live page-size 400 rejects with Hevy's text and is not retried", async () => {
    for (const [file, resource, pathname] of [
      ['errors/workouts-page-size-11.json', 'workouts', '/v1/workouts'],
      ['errors/routines-page-size-11.json', 'routines', '/v1/routines'],
      ['errors/routine-folders-page-size-11.json', 'routine_folders', '/v1/routine_folders'],
      ['errors/body-measurements-page-size-11.json', 'body_measurements', '/v1/body_measurements'],
      ['errors/exercise-templates-page-size-101.json', 'exercise_templates', '/v1/exercise_templates'],
    ]) {
      const ff = createFixtureFetch({ routes: [{ path: pathname, response: fixtureResponse(file) }] });
      const { client, clock } = fixtureClient(ff);
      const err = expectEngineError(await rejection(() => client.listAll(resource)), 'HEVY_REQUEST_REJECTED');
      assert.equal(err.message, rejected(fixtureBody(file).error), resource);
      assertDetails(err, { method: 'GET', path: pathname, status: 400 });
      assert.equal(ff.calls.length, 1, `${resource}: a 400 is never retried`);
      assert.deepEqual(clock.sleeps.filter((ms) => ms >= 1000), [], `${resource}: no back-off`);
    }
  });

  test('the recorded 401 answers a client holding a wrong key with HEVY_KEY_INVALID', async () => {
    const ff = createFixtureFetch({ scenarios: ['user-kg'] });
    const { client } = fixtureClient(ff, { client: { key: WRONG_KEY } });
    const err = expectEngineError(await rejection(() => client.getUserInfo()), 'HEVY_KEY_INVALID');
    assert.equal(err.message, MSG_KEY_INVALID);
    assertDetails(err, { method: 'GET', path: '/v1/user/info', status: 401 });
    assert.equal(ff.calls.length, 1, 'a 401 is never retried');
    assertKeyAbsent(err, WRONG_KEY);
  });
});

describe('no key: HEVY_NO_KEY before any request', () => {
  for (const key of [null, '', '   ']) {
    test(`key ${JSON.stringify(key)}`, async () => {
      const ff = createFixtureFetch({ scenarios: ['user-kg'] });
      let err;
      try {
        const { client } = fixtureClient(ff, { client: { key } });
        err = await rejection(() => client.getUserInfo());
      } catch (thrown) {
        err = thrown;
      }
      expectEngineError(err, 'HEVY_NO_KEY');
      assert.equal(err.exit, 4);
      assert.ok(err.message.startsWith('No Hevy API key is set up yet.'), err.message);
      assert.equal(ff.calls.length, 0, 'nothing is sent without a key');
    });
  }
});

describe('the key never appears in an error (DESIGN 7.7, R-10-027)', () => {
  const fragment = TEST_KEY.slice(2, 34);
  const masked = `****${TEST_KEY.slice(-4)}`;

  test("a 400 whose JSON text echoes the key: Hevy's text is shown redacted", async () => {
    const ff = createFixtureFetch({ routes: [{ path: '/v1/user/info', response: jsonResponse(400, { error: `bad api-key ${TEST_KEY}` }) }] });
    const err = expectEngineError(await rejection(() => fixtureClient(ff).client.getUserInfo()), 'HEVY_REQUEST_REJECTED');
    assertKeyAbsent(err, TEST_KEY);
    assert.ok(err.message.includes(masked), `the key is replaced by its mask: ${err.message}`);
  });

  test('a 403 whose error and message echo a 32-character run of the key', async () => {
    const ff = createFixtureFetch({
      routes: [{ path: '/v1/workouts/count', response: jsonResponse(403, { error: `denied-${fragment}`, message: `key ${fragment} lacks Pro` }) }],
    });
    const err = expectEngineError(await rejection(() => fixtureClient(ff).client.getWorkoutCount()), 'HEVY_FORBIDDEN');
    assertKeyAbsent(err, TEST_KEY);
  });

  test('a 5xx whose HTML body carries the key', async () => {
    const ff = createFixtureFetch({ routes: [{ path: '/v1/workouts/count', response: textResponse(500, `<pre>api-key: ${TEST_KEY}</pre>`) }] });
    const err = expectEngineError(await rejection(() => fixtureClient(ff).client.getWorkoutCount()), 'HEVY_SERVER_ERROR');
    assertKeyAbsent(err, TEST_KEY);
  });

  test('a network failure whose error text and cause carry the key', async () => {
    const cause = new Error(`getaddrinfo ENOTFOUND while sending api-key=${TEST_KEY}`);
    const failureError = new TypeError(`fetch failed (api-key ${TEST_KEY})`, { cause });
    const ff = createFixtureFetch({ routes: [{ path: '/v1/workouts/count', response: { error: failureError } }] });
    const err = expectEngineError(await rejection(() => fixtureClient(ff).client.getWorkoutCount()), 'HEVY_UNREACHABLE');
    assert.equal(err.message, MSG_UNREACHABLE);
    assertKeyAbsent(err, TEST_KEY);
  });

  test('a timeout', async () => {
    const ff = createFixtureFetch({ routes: [{ path: '/v1/user/info', response: { error: 'timeout' } }] });
    const err = expectEngineError(await rejection(() => fixtureClient(ff).client.getUserInfo()), 'HEVY_UNREACHABLE');
    assert.equal(err.message, MSG_UNREACHABLE);
    assertKeyAbsent(err, TEST_KEY);
  });

  test('a 401 for a wrong key, through the recorded exchange', async () => {
    const ff = createFixtureFetch({ scenarios: ['user-kg'] });
    const err = expectEngineError(await rejection(() => fixtureClient(ff, { client: { key: WRONG_KEY } }).client.getWorkoutCount()), 'HEVY_KEY_INVALID');
    assertKeyAbsent(err, WRONG_KEY);
  });
});

describe('a key holding a NUL, CR or LF is refused in plain language before any request (follow-up F-2; DESIGN 4.2, 4.3, 7.7)', () => {
  // Synthetic UUID-shaped keys, distinct from TEST_KEY. Each malformed key keeps long runs of a key on both sides of the
  // character no header value may hold, so a copy of it in the error, whole, cut, trimmed or escaped, shows as a run.
  const KEY_A = 'c47e1f9a-8b3d-4e62-a5f0-9d1b7e3c6a28';
  const KEY_B = 'd58f2e0b-9c4e-4f73-b6e1-0a2c8f4d7b39';
  const inside = (key, chars) => `${key.slice(0, 18)}${chars}${key.slice(18)}`;
  const MALFORMED_KEYS = [
    ['a NUL inside', inside(KEY_A, '\u0000')],
    ['a CR inside', inside(KEY_A, '\r')],
    ['an LF inside', inside(KEY_A, '\n')],
    ['a CR LF that would open a second header line', `${KEY_A}\r\nX-Q7v-Zk9: W3p8`],
    ['a NUL before the key', `\u0000${KEY_A}`],
    ['a NUL after the key', `${KEY_A}\u0000`],
    ['two keys pasted on two lines', `${KEY_A}\n${KEY_B}`],
  ];
  const routineBody = () => ({
    routine: {
      title: 'A - Key check',
      folder_id: FOLDER_ID,
      notes: 'Key check v1.',
      exercises: [
        {
          exercise_template_id: '79D0BB3A',
          superset_id: null,
          rest_seconds: 120,
          notes: null,
          sets: [{ type: 'normal', weight_kg: 60, reps: null, distance_meters: null, duration_seconds: null, custom_metric: null, rep_range: { start: 8, end: 12 } }],
        },
      ],
    },
  });
  const templateBody = () => ({
    exercise: { title: 'Key Check Raise', exercise_type: 'weight_reps', equipment_category: 'machine', muscle_group: 'shoulders', other_muscles: ['upper_back'] },
  });
  /** Every client method, with valid arguments, so only the key can be the reason for a refusal. */
  const CALLS = [
    ['getUserInfo', false, (c) => c.getUserInfo()],
    ['listAll', false, (c) => c.listAll('workouts')],
    ['getWorkoutCount', false, (c) => c.getWorkoutCount()],
    ['getWorkoutEvents', false, (c) => c.getWorkoutEvents('2026-11-01T00:00:00Z')],
    ['getWorkout', false, (c) => c.getWorkout(WORKOUT_ID)],
    ['getRoutine', false, (c) => c.getRoutine(ROUTINE_ID)],
    ['getFolder', false, (c) => c.getFolder(FOLDER_ID)],
    ['getTemplate', false, (c) => c.getTemplate(TEMPLATE_ID)],
    ['getExerciseHistory', false, (c) => c.getExerciseHistory(TEMPLATE_ID)],
    ['createFolder', true, (c) => c.createFolder({ routine_folder: { title: 'Key check folder' } })],
    ['createRoutine', true, (c) => c.createRoutine(routineBody())],
    ['updateRoutine', true, (c) => c.updateRoutine(ROUTINE_ID, routineBody())],
    ['createCustomTemplate', true, (c) => c.createCustomTemplate(templateBody())],
  ];
  const READS = CALLS.filter(([, write]) => !write);

  function testModeOptions(key, fetchImpl, baseUrl = FIXTURE_BASE_URL) {
    const clock = createTestClock(T0);
    return { key, baseUrl, testMode: true, allowWrites: true, fetchImpl, sleep: clock.sleep, now: clock.now };
  }

  for (const [label, key] of MALFORMED_KEYS) {
    test(`${label}: every read and write is refused before any request, and the error holds no 6 characters of the key`, async () => {
      for (const [name, write, call] of CALLS) {
        const ff = createFixtureFetch({ scenarios: ['user-kg'] });
        const err = await refusal(testModeOptions(key, ff.fetch), call);
        assertNoKeyFragment(err, key, name);
        assertPlainKeyRefusal(err, { label: name, write });
        assert.equal(ff.calls.length, 0, `${name}: nothing is sent`);
      }
    });
  }

  test('outside test mode, towards the default host, the same refusal comes before any request', async () => {
    for (const [label, key] of MALFORMED_KEYS) {
      for (const [name, , call] of READS) {
        const ff = createFixtureFetch({ scenarios: ['user-kg'] });
        const clock = createTestClock(T0);
        const err = await refusal({ key, testMode: false, fetchImpl: ff.fetch, sleep: clock.sleep, now: clock.now }, call);
        assertNoKeyFragment(err, key, `${label}, ${name}`);
        assertPlainKeyRefusal(err, { label: `${label}, ${name}`, write: false });
        assert.equal(ff.calls.length, 0, `${label}, ${name}: nothing is sent`);
      }
    }
  });

  test('control: with the clean key every one of those calls reaches the injected fetch, so the refusals are not vacuous', async () => {
    for (const [name, , call] of CALLS) {
      const ff = createFixtureFetch({ scenarios: ['user-kg'], key: KEY_A });
      const client = createHevyClient(testModeOptions(KEY_A, ff.fetch));
      await call(client).catch(() => {});
      assert.ok(ff.calls.length >= 1, `${name}: a request is sent`);
      assert.equal(ff.calls[0].headers['api-key'], KEY_A, `${name}: the key travels in the api-key header`);
    }
  });

  test('the fixture fetch records an attempt whose api-key value fetch refuses, so "nothing is sent" counts every attempt', async () => {
    const ff = createFixtureFetch({ scenarios: ['user-kg'] });
    await assert.rejects(ff.fetch(`${FIXTURE_BASE_URL}/v1/user/info`, { headers: { 'api-key': inside(KEY_A, '\n') } }), TypeError);
    assert.equal(ff.calls.length, 1);
    assert.deepEqual(ff.misses, [], 'the refused request is never answered');
  });

  test('line breaks only around the key (a copied line) are trimmed as loadKey trims HEVY_API_KEY (4.2), or refused the same way; never quoted', async () => {
    for (const key of [`\n${KEY_A}`, `${KEY_A}\r\n`, `\r\n${KEY_A}\n`]) {
      const label = JSON.stringify(key);
      const ff = createFixtureFetch({ scenarios: ['user-kg'], key: KEY_A });
      let outcome;
      try {
        outcome = { value: await createHevyClient(testModeOptions(key, ff.fetch)).getUserInfo() };
      } catch (err) {
        outcome = { err };
      }
      if (outcome.err === undefined) {
        assert.deepEqual(outcome.value, { weightUnit: 'kg', distanceUnit: 'kilometers', isPro: true }, label);
        assert.equal(ff.calls.length, 1, label);
        assert.equal(ff.calls[0].headers['api-key'], KEY_A, `${label}: only the key itself is sent`);
      } else {
        assertNoKeyFragment(outcome.err, key, label);
        assertPlainKeyRefusal(outcome.err, { label, write: false });
        assert.equal(ff.calls.length, 0, `${label}: nothing is sent`);
      }
    }
  });

  describe('against the local fake, through the real fetch', () => {
    let fake;
    before(async () => {
      fake = await startFakeHevy({ seed: 'empty', clock: createFakeClock('2026-11-24T09:00:00Z') });
    });
    after(async () => {
      await fake.close();
    });

    test("the real fetch refuses such a header itself, the failure F-2 guards against; the fake receives nothing", async () => {
      const lf = loopbackFetch();
      const count = fake.requests.length;
      await assert.rejects(lf.fetch(`${fake.url}/v1/user/info`, { headers: { 'api-key': inside(fake.key, '\n') } }), TypeError);
      assert.equal(lf.calls.length, 1, 'the attempt is recorded');
      assert.equal(fake.requests.length, count);
    });

    test("a malformed copy of the fake's own key: every call is refused before fetch is called, and the fake receives nothing", async () => {
      for (const chars of ['\u0000', '\r', '\n', '\r\n']) {
        const key = inside(fake.key, chars);
        for (const [name, write, call] of CALLS) {
          const label = `${JSON.stringify(chars)} ${name}`;
          const lf = loopbackFetch();
          const count = fake.requests.length;
          const err = await refusal(testModeOptions(key, lf.fetch, fake.url), call);
          assertNoKeyFragment(err, key, label);
          assertPlainKeyRefusal(err, { label, write });
          assert.equal(lf.calls.length, 0, `${label}: fetch is never called`);
          assert.equal(fake.requests.length, count, `${label}: the fake receives nothing`);
        }
      }
    });
  });
});

describe('write errors against the local fake: plain language, never retried, no request body in the error', () => {
  let fake;
  let lf;
  let clock;
  const sentinelTitle = 'Sentinel Title 7f3a91';
  const sentinelNote = 'Sentinel note 91c2d0';

  before(async () => {
    fake = await startFakeHevy({ seed: 'empty', clock: createFakeClock('2026-11-24T09:00:00Z') });
  });
  after(async () => {
    await fake.close();
  });

  function writeClient() {
    lf = loopbackFetch();
    clock = createTestClock(T0);
    return createHevyClient({
      key: fake.key,
      baseUrl: fake.url,
      testMode: true,
      allowWrites: true,
      fetchImpl: lf.fetch,
      sleep: clock.sleep,
      now: clock.now,
    });
  }

  function routineBody(folderId, title, set = {}) {
    return {
      routine: {
        title,
        folder_id: folderId,
        notes: sentinelNote,
        exercises: [
          {
            exercise_template_id: '79D0BB3A',
            superset_id: null,
            rest_seconds: 120,
            notes: null,
            sets: [
              {
                type: 'normal',
                weight_kg: 60,
                reps: null,
                distance_meters: null,
                duration_seconds: null,
                custom_metric: null,
                rep_range: { start: 8, end: 12 },
                ...set,
              },
            ],
          },
        ],
      },
    };
  }

  function requestsOf(method, pathPattern) {
    return fake.requests.filter((r) => r.method === method && pathPattern.test(r.path));
  }

  test("a 400 on PUT shows Hevy's text, sends nothing more and carries no request body", async () => {
    fake.requests.length = 0;
    const client = writeClient();
    const folder = await client.createFolder({ routine_folder: { title: 'Errors folder A' } });
    const created = await client.createRoutine(routineBody(folder.id, sentinelTitle));
    assert.equal(typeof created.id, 'string');
    const err = expectEngineError(
      await rejection(() => client.updateRoutine(created.id, routineBody(folder.id, sentinelTitle, { rep_range: null }))),
      'HEVY_REQUEST_REJECTED',
    );
    assert.equal(err.message, rejected('Expected object, received null'));
    assertDetails(err, { method: 'PUT', path: '/v1/routines/{id}', status: 400 });
    assert.equal(requestsOf('PUT', /^\/v1\/routines\//).length, 1, 'a refused PUT is never resent');
    const text = errorTexts(err);
    assert.ok(!text.includes(sentinelTitle) && !text.includes(sentinelNote), 'errors never carry the request body');
    assertKeyAbsent(err, fake.key);
  });

  test('a 400 on POST (a folder id that is not a live folder) is rejected once', async () => {
    fake.requests.length = 0;
    const client = writeClient();
    const err = expectEngineError(await rejection(() => client.createRoutine(routineBody(999, sentinelTitle))), 'HEVY_REQUEST_REJECTED');
    assert.equal(err.message, rejected('Invalid routine folder id: 999'));
    assertDetails(err, { method: 'POST', path: '/v1/routines', status: 400 });
    assert.equal(requestsOf('POST', /^\/v1\/routines$/).length, 1);
  });

  test('a PUT to a routine deleted in the app is HEVY_ROUTINE_NOT_FOUND', async () => {
    fake.requests.length = 0;
    const client = writeClient();
    const folder = await client.createFolder({ routine_folder: { title: 'Errors folder B' } });
    const created = await client.createRoutine(routineBody(folder.id, 'B - Deleted later'));
    fake.control.deleteRoutine(created.id);
    const err = expectEngineError(
      await rejection(() => client.updateRoutine(created.id, routineBody(folder.id, 'B - Deleted later'))),
      'HEVY_ROUTINE_NOT_FOUND',
    );
    assert.equal(err.message, MSG_ROUTINE_NOT_FOUND);
    assertDetails(err, { method: 'PUT', path: '/v1/routines/{id}', status: 404 });
    assert.equal(requestsOf('PUT', /^\/v1\/routines\//).length, 1);
    assert.deepEqual(await client.getRoutine(created.id), { status: 'deleted', routine: null });
  });

  test("a free account's fifth routine is HEVY_ROUTINE_LIMIT with Hevy's message, never retried (H-LM-4)", async () => {
    const free = await startFakeHevy({ seed: 'empty', clock: createFakeClock('2026-11-24T09:00:00Z') });
    try {
      free.control.setPro(false);
      lf = loopbackFetch();
      const c = createTestClock(T0);
      const client = createHevyClient({ key: free.key, baseUrl: free.url, testMode: true, allowWrites: true, fetchImpl: lf.fetch, sleep: c.sleep, now: c.now });
      const folder = await client.createFolder({ routine_folder: { title: 'Free plan' } });
      for (let i = 1; i <= 4; i += 1) await client.createRoutine(routineBody(folder.id, `Day ${i}`));
      const err = expectEngineError(await rejection(() => client.createRoutine(routineBody(folder.id, 'Day 5'))), 'HEVY_ROUTINE_LIMIT');
      assert.ok(err.message.startsWith(MSG_ROUTINE_LIMIT_PREFIX), err.message);
      assert.ok(err.message.includes('Free accounts are limited to 4 routines.'), "Hevy's message is shown");
      assertDetails(err, { method: 'POST', path: '/v1/routines', status: 403 });
      assert.equal(free.requests.filter((r) => r.method === 'POST' && r.path === '/v1/routines').length, 5);
    } finally {
      await free.close();
    }
  });

  test("a free account's eighth custom exercise is HEVY_CUSTOM_EXERCISE_LIMIT, never retried", async () => {
    const free = await startFakeHevy({ seed: 'empty', clock: createFakeClock('2026-11-24T09:00:00Z') });
    try {
      free.control.setPro(false);
      lf = loopbackFetch();
      const c = createTestClock(T0);
      const client = createHevyClient({ key: free.key, baseUrl: free.url, testMode: true, allowWrites: true, fetchImpl: lf.fetch, sleep: c.sleep, now: c.now });
      const body = (n) => ({
        exercise: { title: `Custom ${n}`, exercise_type: 'weight_reps', equipment_category: 'machine', muscle_group: 'chest', other_muscles: [] },
      });
      for (let i = 1; i <= 7; i += 1) await client.createCustomTemplate(body(i));
      const err = expectEngineError(await rejection(() => client.createCustomTemplate(body(8))), 'HEVY_CUSTOM_EXERCISE_LIMIT');
      assert.ok(err.message.startsWith(MSG_CUSTOM_LIMIT_PREFIX), err.message);
      assertDetails(err, { method: 'POST', path: '/v1/exercise_templates', status: 403 });
      assert.equal(free.requests.filter((r) => r.method === 'POST' && r.path === '/v1/exercise_templates').length, 8);
    } finally {
      await free.close();
    }
  });
});
