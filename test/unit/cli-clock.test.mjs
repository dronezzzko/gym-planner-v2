// The command's two clocks (DESIGN.md 4.19 "Base URL and clock"): every stamp a command records and every rule input
// reads the command's instant `ctx.now()`, which in test mode is `GYM_PLANNER_NOW` exactly for the whole command, while
// the Hevy client's budget, deadlines and apply's send times read `ctx.clock()`, which advances in real time. The CLI
// runs in this process (`main`, as engine/cli.mjs calls it) against the local fake, with an `io.now` that moves on at
// every reading, so any stamp taken from the advancing clock would differ from the instant.

import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';

import { createContext } from '../../engine/commands/_context.mjs';
import { main } from '../../engine/main.mjs';
import { statePaths } from '../../engine/util/fsx.mjs';
import { createFakeClock, startFakeHevy } from '../fake-hevy/server.mjs';
import { REPO_ROOT, makeTempState } from '../helpers/temp-state.mjs';

const T = '2026-11-26T09:00:00.000Z';
const T_MS = Date.parse(T);
const STEP_MS = 7;

let fake;
let state;
let readings;

before(async () => {
  fake = await startFakeHevy({ seed: 'empty', clock: createFakeClock(T) });
  state = makeTempState({ label: 'cli-clock', setProcessEnv: false });
});

after(async () => {
  await fake?.close();
  state?.cleanup();
});

/** `io.now`: the real clock plus `STEP_MS` more at every reading, so it always advances. */
function movingNow() {
  let extra = 0;
  readings = 0;
  return () => {
    readings += 1;
    extra += STEP_MS;
    return Date.now() + extra;
  };
}

async function cli(argv) {
  const chunks = [];
  const savedExitCode = process.exitCode;
  const code = await main(argv, {
    env: { TZ: 'UTC', GYM_PLANNER_STATE_DIR: state.dir, GYM_PLANNER_NOW: T, HEVY_BASE_URL: fake.url, HEVY_API_KEY: fake.key },
    cwd: REPO_ROOT,
    stdout: { write: (s) => void chunks.push(String(s)) },
    now: movingNow(),
  });
  process.exitCode = savedExitCode;
  const json = JSON.parse(chunks.join(''));
  assert.equal(code, 0, `${argv.join(' ')} exited ${code}: ${JSON.stringify(json).slice(0, 1500)}`);
  return json;
}

test('connect: the account cache is stamped with GYM_PLANNER_NOW exactly while the client clock advanced', async () => {
  await cli(['connect']);
  assert.ok(readings >= 2, `the client read the clock (${readings} readings)`);
  assert.equal(state.readJson('.cache/hevy/user.json').fetchedAt, T, 'fetchedAt is the command instant, not the client clock');
  const budget = state.readJson('.cache/hevy/request-budget.json');
  assert.ok(budget.requests.length >= 1, 'the request was recorded in the budget');
  for (const r of budget.requests) assert.ok(r.at > T_MS, `the budget records the advancing client clock: ${r.at} > ${T_MS}`);
});

test('history-sync after a request: lastFullPullAt is GYM_PLANNER_NOW exactly', async () => {
  const out = await cli(['history-sync']);
  assert.notEqual(out.data?.continue, true, 'the empty account syncs in one run');
  const cache = state.readJson('.cache/hevy/workouts.json');
  assert.equal(cache.lastFullPullAt, T, 'the full pull is stamped with the command instant, after its requests');
  const budget = state.readJson('.cache/hevy/request-budget.json');
  assert.ok(Math.max(...budget.requests.map((r) => r.at)) > T_MS, 'the requests of history-sync went by the advancing clock');
});

test('createContext: now, nowIso and today keep the command instant; clock is its own and defaults to now', () => {
  const paths = statePaths({ GYM_PLANNER_STATE_DIR: state.dir });
  let real = T_MS;
  const ctx = createContext({ command: 'doctor', env: {}, now: () => T_MS, clock: () => (real += 1000), paths });
  assert.equal(ctx.clock(), T_MS + 1000);
  assert.equal(ctx.clock(), T_MS + 2000);
  assert.equal(ctx.now(), T_MS);
  assert.equal(ctx.nowIso(), T);
  assert.equal(ctx.today(), '2026-11-26');
  const plain = createContext({ command: 'doctor', env: {}, now: () => T_MS, paths });
  assert.equal(plain.clock(), T_MS);
  assert.throws(() => createContext({ command: 'doctor', env: {}, paths }), TypeError);
});
