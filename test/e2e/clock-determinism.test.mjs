// Same inputs, same outputs (DESIGN.md 4.19 "Base URL and clock"; [PRO 2.16] determinism): the same scenario, a
// build and two weekly recalculations against the local fake, run twice in fresh worlds, gives byte-identical state
// folders (every run folder, plan version and cache), the same stdout for every CLI call and the same requests. Only
// `.cache/hevy/request-budget.json` may differ: it holds the Hevy client's real-time clock (`ctx.clock`), which the
// client's waits need. Every stamp the commands record is the command's instant, `GYM_PLANNER_NOW` exactly, so a rule
// on a boundary (a 14-day snooze or full pull on a weekly run) never depends on the milliseconds a process took.

import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  buildPlan,
  confirmApply,
  decideAll,
  logSession,
  openWorld,
  recalcPreview,
  recalcSync,
  RecalcModel,
  START,
} from './recalc-harness.test.mjs';

const TRANSPORT_FILES = new Set(['.cache/hevy/request-budget.json']);
const LEAK_WINDOW_MS = 120_000;
const WEEKS = [
  { a: '2026-11-27T17:00:00.000Z', b: '2026-11-29T10:00:00.000Z', run: '2026-11-30T09:00:00.000Z' },
  { a: '2026-12-04T17:00:00.000Z', b: '2026-12-06T10:00:00.000Z', run: '2026-12-07T09:00:00.000Z' },
];

async function scenario(label) {
  const world = await openWorld(label);
  try {
    const outputs = [];
    const cli = world.cli;
    world.cli = async (args) => {
      const run = await cli(args);
      outputs.push({ args: args.join(' '), code: run.code, stdout: run.stdout.split(world.fake.url).join('<fake>') });
      return run;
    };
    const built = await buildPlan(world);
    const { planId } = built;
    const model = new RecalcModel(built);
    const inRange = (track) => track.lo + 1;
    const runs = [];
    for (const [i, week] of WEEKS.entries()) {
      const a = logSession(world, model, { sessionKey: 'A', routineId: built.routineIds.A, start: week.a, reps: inRange });
      const b = logSession(world, model, { sessionKey: 'B', routineId: built.routineIds.B, start: week.b, reps: inRange });
      decideAll(model, a.logged, b.logged);
      world.at(week.run);
      const sync = await recalcSync(world, planId);
      assert.equal(sync.nothingNew, false, `week ${i + 1} has new workouts`);
      const preview = await recalcPreview(world, planId, sync.runId);
      assert.match(preview.token ?? '', /^[0-9a-f]{16}$/, `week ${i + 1}: the preview has a token`);
      const applied = await confirmApply(world, planId, sync.runId, preview.token);
      if (i === 0) model.commit(applied.version);
      runs.push({ runId: sync.runId, at: week.run, version: applied.version });
    }
    const files = {};
    for (const file of world.state.listFiles()) files[file] = world.state.readText(file);
    const requests = world.fake.requests.map(({ method, path, body }) => ({ method, path, body }));
    return { planId, runs, files, outputs, requests, built };
  } finally {
    await world.close();
  }
}

let first;
let second;

test('the same scenario twice: byte-identical run folders, versions and caches, the same stdout and requests', async () => {
  first = await scenario('e2e-determinism-a');
  second = await scenario('e2e-determinism-b');
  assert.deepEqual(Object.keys(second.files), Object.keys(first.files), 'the same files');
  const differing = Object.keys(first.files).filter((f) => !TRANSPORT_FILES.has(f) && first.files[f] !== second.files[f]);
  assert.deepEqual(differing, [], 'every file but the request budget is byte-identical');
  assert.equal(second.outputs.length, first.outputs.length, 'the same CLI calls');
  second.outputs.forEach((out, i) => assert.deepEqual(out, first.outputs[i], `call ${i + 1} (${first.outputs[i].args}) printed the same document`));
  assert.deepEqual(second.requests, first.requests, 'the same requests, in the same order');
});

test('every recorded stamp is the instant of the command that wrote it (GYM_PLANNER_NOW exactly)', () => {
  assert.ok(first, 'the scenario ran');
  const { planId, runs, files } = first;
  const read = (file) => {
    assert.ok(Object.hasOwn(files, file), `${file} is in the state folder`);
    return JSON.parse(files[file]);
  };
  const head = read(`plans/${planId}/plan.json`);
  const versionOf = (n) => (n === head.header.version ? head : read(`plans/${planId}/history/v${String(n).padStart(4, '0')}.json`));
  const v1 = versionOf(1);
  assert.equal(v1.header.createdAt, START, 'the build preview is stamped with its instant');
  assert.equal(v1.header.appliedAt, START, 'the build commit is stamped with the apply instant, not the time its writes took');
  assert.equal(v1.runtime.activeFrom, START);
  for (const r of runs) {
    const preview = read(`plans/${planId}/runs/${r.runId}/preview.json`);
    assert.equal(preview.createdAt, r.at, `${r.runId}: the preview's createdAt`);
    const version = versionOf(r.version);
    assert.equal(version.header.createdAt, r.at, `${r.runId}: the version's createdAt`);
    assert.equal(version.header.appliedAt, r.at, `${r.runId}: the version's appliedAt`);
    assert.equal(version.runtime.sync.lastRunAt, r.at, `${r.runId}: sync.lastRunAt`);
  }
  const instants = [START, ...runs.map((r) => r.at)].map((at) => Date.parse(at));
  const leaked = Object.entries(files)
    .filter(([file]) => !TRANSPORT_FILES.has(file))
    .flatMap(([file, text]) => [...text.matchAll(/"([A-Za-z]+)":\s*"(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z)"/g)].map((m) => ({ file, key: m[1], at: m[2] })))
    .filter((s) => instants.some((t) => Date.parse(s.at) > t && Date.parse(s.at) - t <= LEAK_WINDOW_MS));
  assert.deepEqual(leaked, [], 'no stamp lies just after a command instant, where real elapsed time would put it');
});
