// Tests for the size bound of the engine's stdout (R-02-016; BRIEF §2 "scripts hand the skills compact summaries ...;
// the whole database or raw workout history never goes into the conversation"; DESIGN.md 5.1). One lifter with a
// large synthetic history (the `user-kg` seed plus two years of simulated training, about 400 workouts, D-010) builds
// a plan, trains it for 20 weeks without recalculating, then recalculates, saves and previews an undo; every
// subcommand of DESIGN.md 5.2 runs on the way, and each stdout document must stay under `STDOUT_MAX_BYTES` with the
// lists that grow with the history or with time capped (`truncated`) or paged (`--page`). The CLI runs as a child
// process against the local fake only, the engine's clock at the fake's (DESIGN.md 4.19).

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { LIST_CAPS, STDOUT_MAX_BYTES } from '../../engine/main.mjs';
import { createFakeClock, startFakeHevy } from '../fake-hevy/server.mjs';
import { runCli } from '../helpers/run-cli.mjs';
import { REPO_ROOT, makeTempState } from '../helpers/temp-state.mjs';
import { preHistory, simulate } from '../sim/simulate.mjs';

const DAY_MS = 86_400_000;
const HISTORY_START = '2026-11-23';
const HISTORY_WEEKS = 104;
const TRAINING_WEEKS = 20;
const ASCII_ONLY = /^[\x00-\x7f]*$/;
const PROFILE = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'test', 'fixtures', 'engine', 'e2e-recalc-profile.json'), 'utf8'));
const LIFTER = { adherence: 0.95, trainingDays: [1, 2, 4, 5], progressPerWeekBp: 30, rpe: 'some', typoRate: 0.01 };

const iso = (ms) => new Date(ms).toISOString();
const ymd = (ms) => iso(ms).slice(0, 10);

describe('every subcommand\'s stdout stays under STDOUT_MAX_BYTES on a large history (R-02-016)', { concurrency: false }, () => {
  let fake;
  let state;
  /** Every run: `{args, bytes, code, json}`. */
  const runs = [];
  let planId;
  let historyWorkouts = 0;
  let sync;

  const nowMs = () => Date.parse(fake.control.clock.now());
  const setClock = (ms) => {
    if (ms > nowMs()) fake.control.clock.advance(ms - nowMs());
  };

  // A minute passes before each command, as in a conversation: each command's clock starts at the fake's (4.19) and
  // the client spaces its requests after the last one recorded (7.3), so a clock that stood still would make every
  // command wait out the requests of the ones before it.
  async function cli(args, { exit = 0 } = {}) {
    fake.control.clock.advance(60_000);
    const run = await runCli(args, { state, fake, key: fake.key, env: { GYM_PLANNER_NOW: fake.control.clock.now() } });
    runs.push({ args, bytes: Buffer.byteLength(run.stdout, 'utf8'), code: run.code, json: run.json });
    assert.equal(run.code, exit, `${args.join(' ')} exited ${run.code}: ${run.stdout.slice(0, 2000)}${run.stderr.slice(0, 500)}`);
    assert.ok(ASCII_ONLY.test(run.stdout), `${args[0]}: ASCII only (5.1)`);
    assert.ok(run.json !== null, `${args[0]}: one JSON document`);
    return run.json;
  }

  async function ok(args) {
    const out = await cli(args);
    assert.equal(out.ok, true, `${args.join(' ')}: ${JSON.stringify(out.error ?? null)}`);
    return out;
  }

  async function untilDone(args) {
    for (let round = 0; round < 6; round += 1) {
      const out = await ok(args);
      if (out.data.continue !== true) return out;
      assert.equal(out.data.waitSec ?? 0, 0, `${args[0]} asked to wait; the fake never rate-limits this test`);
    }
    assert.fail(`${args[0]} kept answering continue: true`);
  }

  before(async () => {
    fake = await startFakeHevy({ seed: 'user-kg', clock: createFakeClock('2026-11-21T09:00:00Z') });
    state = makeTempState({ label: 'cli-output-bound', setProcessEnv: false });
    const pre = preHistory({ fake: fake.control, behaviour: LIFTER, startDate: HISTORY_START, weeks: HISTORY_WEEKS, seed: 41 });
    historyWorkouts = pre.workouts;
    const buildMs = Date.parse(`${HISTORY_START}T08:00:00Z`) + (HISTORY_WEEKS + 1) * 7 * DAY_MS;
    setClock(buildMs);

    // build-plan (DESIGN.md 11.3), with every read subcommand of the build on the way.
    await ok(['doctor']);
    await ok(['key-file']);
    await ok(['connect']);
    await untilDone(['catalog-sync']);
    await untilDone(['history-sync']);
    await ok(['history-summary']);
    for (const kind of ['tags', 'muscles', 'patterns', 'items', 'focus']) await ok(['taxonomy-terms', '--kind', kind]);
    await ok(['exercise-search', '--q', 'press']);
    await ok(['exercise-search', '--q', 'press', '--templates']);
    const profile = { ...structuredClone(PROFILE), planName: 'Bound Test', schedule: { days: 4, reliable: true }, planType: 'upper_lower' };
    const inbox = state.writeInbox('profile.json', profile);
    planId = (await ok(['plan-new', '--profile', inbox])).data.planId;
    let generated = (await ok(['plan-generate', '--plan', planId])).data;
    for (let round = 0; generated.status === 'needsDecision' && round < 3; round += 1) {
      const option = generated.options.find((o) => o.recommended);
      assert.ok(option, `plan-generate recommends no option: ${JSON.stringify(generated.findings)}`);
      Object.assign(profile, structuredClone(option.change));
      state.writeInbox('profile.json', profile);
      generated = (await ok(['plan-generate', '--plan', planId, '--profile', inbox])).data;
    }
    assert.equal(generated.status, 'ok');
    const first = generated.sessions[0].exercises[0];
    const edits = state.writeInbox('edits.json', { schema: 'edits/1', planId, draftHash: generated.draftHash, edits: [{ op: 'sets', slot: first.slot, sets: first.sets }] });
    await ok(['plan-evaluate', '--plan', planId, '--edits', edits]);
    await ok(['plan-generate', '--plan', planId]);
    await ok(['shortlist', '--plan', planId, '--slot', first.slot]);
    await ok(['shortlist', '--plan', planId, '--slot', first.slot, '--reason', 'pain']);
    await ok(['phrases', '--plan', planId]);
    const preview = (await ok(['plan-preview', '--plan', planId])).data;
    assert.match(preview.token ?? '', /^[0-9a-f]{16}$/, 'the build preview has a token');
    await ok(['apply', '--plan', planId, '--run', preview.runId, '--token', preview.token]);
    await ok(['apply', '--plan', planId, '--run', preview.runId, '--token', preview.token, '--confirm']);
    await ok(['export', '--plan', planId]);

    // Twenty weeks of training on the plan with no update, then recalculate-plan (11.4) and an undo preview.
    const plan = state.readJson(`plans/${planId}/plan.json`);
    const trainFrom = buildMs + DAY_MS;
    simulate({ fake: fake.control, plan, behaviour: { ...LIFTER, strength: pre.strength }, startDate: ymd(trainFrom), weeks: TRAINING_WEEKS, seed: 42 });
    setClock(trainFrom + TRAINING_WEEKS * 7 * DAY_MS + 9 * 3_600_000);
    sync = (await untilDone(['recalc-sync', '--plan', planId])).data;
    const parts = { reconcile: {}, answers: {} };
    for (const q of sync.questions ?? []) parts.reconcile[q.id] = q.recommended ?? q.options[0].id;
    let recalc = null;
    for (let round = 0; round < 3; round += 1) {
      const answers = state.writeInbox('answers.json', { schema: 'answers/1', planId, runId: sync.runId, checkin: {}, ...parts });
      recalc = (await ok(['recalc-preview', '--plan', planId, '--run', sync.runId, '--answers', answers])).data;
      if (typeof recalc.token === 'string' || recalc.questions.length === 0) break;
      for (const q of recalc.questions) parts.answers[q.id] = q.recommended ?? q.options[0].id;
    }
    assert.match(recalc?.token ?? '', /^[0-9a-f]{16}$/, `the recalculation has a token: ${JSON.stringify(recalc?.questions ?? null).slice(0, 1500)}`);
    await ok(['apply', '--plan', planId, '--run', sync.runId, '--token', recalc.token]);
    await ok(['apply', '--plan', planId, '--run', sync.runId, '--token', recalc.token, '--confirm']);
    await ok(['rollback-preview', '--plan', planId, '--to', '1']);
    await ok(['rollback-preview', '--plan', planId, '--to', '1', '--scope', 'loads']);
    await ok(['plans-list']);
    await ok(['plan-show', '--plan', planId]);
    await ok(['plan-show', '--plan', planId, '--handover']);
    await ok(['plan-show', '--plan', planId, '--profile']);
    await ok(['versions', '--plan', planId]);
    await ok(['versions', '--plan', planId, '--all']);
    await ok(['doctor']);
    await ok(['db-validate']);
  });

  after(async () => {
    state?.cleanup();
    await fake?.close();
  });

  test('the history is large: hundreds of workouts before the plan and 20 weeks of them after it', () => {
    assert.ok(historyWorkouts >= 300, `${historyWorkouts} simulated workouts before the plan`);
    const synced = runs.filter((r) => r.args[0] === 'history-sync').at(-1).json.data;
    assert.ok(synced.workouts >= 300, `history-sync read ${synced.workouts} workouts`);
  });

  test('every subcommand of 5.2 ran', () => {
    const ran = new Set(runs.map((r) => r.args[0]));
    const expected = ['doctor', 'key-file', 'connect', 'catalog-sync', 'history-sync', 'history-summary', 'taxonomy-terms', 'exercise-search',
      'plan-new', 'plan-generate', 'plan-evaluate', 'shortlist', 'phrases', 'plan-preview', 'plans-list', 'plan-show', 'versions',
      'recalc-sync', 'recalc-preview', 'rollback-preview', 'apply', 'export', 'db-validate'];
    assert.deepEqual(expected.filter((sub) => !ran.has(sub)), []);
  });

  test(`each stdout document is at most ${STDOUT_MAX_BYTES} bytes`, () => {
    const over = runs.filter((r) => r.bytes > STDOUT_MAX_BYTES).map((r) => `${r.args.join(' ')}: ${r.bytes} bytes`);
    const largest = [...runs].sort((a, b) => b.bytes - a.bytes).slice(0, 5).map((r) => `${r.args[0]} ${r.bytes}`);
    assert.deepEqual(over, [], `largest: ${largest.join(', ')}`);
  });

  test('recalc-sync caps its workout rows and counts the rest; the run folder keeps them all', () => {
    const logged = sync.sync?.new ?? null;
    assert.equal(sync.workouts.length, LIST_CAPS.workouts, `${sync.workouts.length} rows printed (new workouts: ${logged})`);
    const left = runs.filter((r) => r.args[0] === 'recalc-sync').at(-1).json.truncated.workouts;
    assert.ok(Number.isInteger(left) && left > 0, `truncated.workouts ${left}`);
    const kept = state.readJson(`plans/${planId}/runs/${sync.runId}/reconcile.json`).workouts.length;
    assert.equal(kept, LIST_CAPS.workouts + left, 'the run folder holds every row');
  });

  test('no output carries raw workouts or the history: no set lists, no workout bodies', () => {
    for (const r of runs) {
      const text = JSON.stringify(r.json);
      assert.ok(!text.includes('"exercise_template_id"'), `${r.args[0]}: a raw Hevy exercise`);
      assert.ok(!text.includes('"weight_kg"'), `${r.args[0]}: a raw Hevy set`);
    }
  });
});

// The version list and the plan list grow with time; they are paged (DESIGN.md 5.2 `versions`, `plans-list`).
describe('versions and plans-list page their lists (R-02-016)', { concurrency: false }, () => {
  let fake;
  let state;
  let head;
  const PLAN = 'paged-plan';
  const VERSIONS = 47;

  const cli = async (args) => {
    const run = await runCli(args, { state, fake, key: fake.key });
    assert.equal(run.code, 0, `${args.join(' ')}: ${run.stdout.slice(0, 1500)}`);
    assert.ok(Buffer.byteLength(run.stdout, 'utf8') <= STDOUT_MAX_BYTES);
    return run.json;
  };

  before(async () => {
    fake = await startFakeHevy({ seed: 'empty', clock: createFakeClock('2026-11-26T09:00:00Z') });
    state = makeTempState({ label: 'cli-output-pages', setProcessEnv: false });
    // A committed plan to copy: the store harness's toy build (synthetic), its versions written as history snapshots,
    // every third one a `state` version, as a long-lived plan accumulates them.
    const { buildVersion } = await import('./store-fake-harness.test.mjs');
    head = buildVersion();
    for (let v = 1; v <= VERSIONS; v += 1) {
      const snapshot = structuredClone(head);
      snapshot.planId = PLAN;
      snapshot.header = { ...snapshot.header, version: v, parentVersion: v === 1 ? null : v - 1, kind: v % 3 === 0 ? 'state' : 'prescription', createdAt: iso(Date.parse('2025-01-06T09:00:00Z') + v * 7 * DAY_MS) };
      state.writeFile(v === VERSIONS ? `plans/${PLAN}/plan.json` : `plans/${PLAN}/history/v${String(v).padStart(4, '0')}.json`, snapshot);
    }
    for (let i = 1; i <= LIST_CAPS.plans + 3; i += 1) {
      const other = structuredClone(head);
      other.planId = `plan-${String(i).padStart(2, '0')}`;
      state.writeFile(`plans/${other.planId}/plan.json`, other);
    }
  });

  after(async () => {
    state?.cleanup();
    await fake?.close();
  });

  const prescriptionVersions = () => Array.from({ length: VERSIONS }, (_, i) => i + 1).filter((v) => v % 3 !== 0);

  test('page 1 is the newest page, oldest first, with page, pages and the count left out', async () => {
    const out = await cli(['versions', '--plan', PLAN]);
    const all = prescriptionVersions();
    assert.deepEqual(out.data.versions.map((r) => r.version), all.slice(-LIST_CAPS.versions));
    assert.deepEqual([out.data.page, out.data.pages], [1, Math.ceil(all.length / LIST_CAPS.versions)]);
    assert.deepEqual(out.truncated, { versions: all.length - LIST_CAPS.versions });
  });

  test('--page 2 holds the versions before page 1, and every page together is the whole list', async () => {
    const all = prescriptionVersions();
    const pages = [];
    for (let p = 1; p <= Math.ceil(all.length / LIST_CAPS.versions); p += 1) pages.unshift(...(await cli(['versions', '--plan', PLAN, '--page', String(p)])).data.versions.map((r) => r.version));
    assert.deepEqual(pages, all);
    const second = await cli(['versions', '--plan', PLAN, '--page', '2']);
    assert.deepEqual(second.data.versions.map((r) => r.version), all.slice(-2 * LIST_CAPS.versions, -LIST_CAPS.versions));
  });

  test('--all pages the state versions too; a page past the last is empty', async () => {
    const out = await cli(['versions', '--plan', PLAN, '--all']);
    assert.deepEqual(out.data.versions.map((r) => r.version), Array.from({ length: LIST_CAPS.versions }, (_, i) => VERSIONS - LIST_CAPS.versions + 1 + i));
    assert.equal(out.data.pages, Math.ceil(VERSIONS / LIST_CAPS.versions));
    const past = await cli(['versions', '--plan', PLAN, '--all', '--page', '9']);
    assert.deepEqual([past.data.versions, past.data.page, past.truncated.versions], [[], 9, VERSIONS]);
  });

  test('plans-list shows a page of plans in plan-id order and counts the rest', async () => {
    const total = LIST_CAPS.plans + 4;
    const first = await cli(['plans-list']);
    assert.equal(first.data.plans.length, LIST_CAPS.plans);
    assert.deepEqual([first.data.page, first.data.pages, first.truncated.plans], [1, 2, total - LIST_CAPS.plans]);
    const second = await cli(['plans-list', '--page', '2']);
    const ids = [...first.data.plans, ...second.data.plans].map((p) => p.planId);
    assert.equal(ids.length, total);
    assert.deepEqual(ids, [...ids].sort());
    assert.ok(ids.includes(PLAN));
  });
});
