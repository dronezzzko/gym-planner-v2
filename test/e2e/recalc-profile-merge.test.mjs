// recalculate-plan's profile changes without the plan file in the conversation (BRIEF §2: raw history never enters
// it; RP-06; DESIGN 5.2 `plan-show --profile`, 5.4 `profileChanges`): `plan-show --profile` prints the stored profile
// alone, a list field written as {upsert, remove} is merged into the stored list in code, so the skill never copies a
// stored injury to keep it, malformed merges are input errors at their place, and weights given with their unit are
// stored with the kilograms DESIGN 8.4 gives (BP-04).
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { after, before, describe, test } from 'node:test';
import { createContext } from '../../engine/commands/_context.mjs';
import { run as planShow } from '../../engine/commands/plan-show.mjs';
import { statePaths } from '../../engine/util/fsx.mjs';
import { STATE_DIR_VARIABLE } from '../helpers/temp-state.mjs';
import { PROFILE_FIXTURE, answersFile, confirmApply, openWorld, recalcPreview, recalcSync } from './recalc-harness.test.mjs';

const LB_PER_KG = 2.20462;

function injury(region, severity, description) {
  return { region, severity, aggravatingTags: [], restrictionTags: [], adviceUnmapped: false, description, professionalAdvice: null };
}

const KNEE = injury('knee', 'moderate', 'Aches on deep bends');
const KNEE_MILD = injury('knee', 'mild', 'Aches on deep bends, easing');
const SHOULDER = injury('shoulder', 'mild', 'Twinges overhead');
const LEG_PRESS_LB = { entryId: 'leg_press', weight: 300, unit: 'lb', reps: 8, rpe: 8, date: '2026-11-20' };
const LEG_PRESS_KG = { entryId: 'leg_press', weight: 140, unit: 'kg', reps: 8, rpe: 8, date: '2026-11-25' };
const PULLDOWN_LB = { entryId: 'lat_pulldown', weight: 120.5, unit: 'lb', reps: 10, rpe: null, date: null };
const BODYWEIGHT_LB = { value: 180, unit: 'lb', source: 'interview', date: '2026-11-26' };

/** The kilograms DESIGN 8.4 stores for a value in its unit: hundredths of the unit, then / lbPerKg for pounds. */
const kilograms = (value, unit) => (unit === 'lb' ? Math.round(value * 100) / 100 / LB_PER_KG : Math.round(value * 100) / 100);
const withKg = (lift) => ({ ...lift, weightKg: kilograms(lift.weight, lift.unit) });

const RUNTIME_KEYS = ['runtime', 'ledger', 'exposures', 'prescription', 'sessions', 'tracks', 'changelog', 'pushed'];

// build-plan's steps (DESIGN 11.3) for the recalculation fixture's profile with a few fields set, taking the
// recommended option while the generator asks for a decision; the build is set-up input here.
async function buildWith(world, fields) {
  const profile = { ...JSON.parse(fs.readFileSync(PROFILE_FIXTURE, 'utf8')), ...structuredClone(fields) };
  await world.ok(['doctor']);
  await world.ok(['connect']);
  for (const sub of ['catalog-sync', 'history-sync']) {
    let data;
    do data = await world.ok([sub]);
    while (data.continue === true);
  }
  await world.ok(['history-summary']);
  const inbox = world.state.writeInbox('profile.json', profile);
  const { planId } = await world.ok(['plan-new', '--profile', inbox]);
  let generated = await world.ok(['plan-generate', '--plan', planId]);
  for (let round = 0; generated.status === 'needsDecision' && round < 3; round += 1) {
    const option = generated.options.find((o) => o.recommended);
    assert.ok(option, `plan-generate needs a decision and recommends no option: ${JSON.stringify(generated.findings)}`);
    Object.assign(profile, structuredClone(option.change));
    world.state.writeInbox('profile.json', profile);
    generated = await world.ok(['plan-generate', '--plan', planId, '--profile', inbox]);
  }
  assert.equal(generated.status, 'ok', 'the build set-up reaches a plan without open decisions');
  const preview = await world.ok(['plan-preview', '--plan', planId]);
  const applied = await world.ok(['apply', '--plan', planId, '--run', preview.runId, '--token', preview.token, '--confirm']);
  assert.equal(applied.version, 1);
  world.clearRequests();
  return planId;
}

describe('recalculate-plan: the stored profile through plan-show --profile, and merged profileChanges', { concurrency: false }, () => {
  let world;
  let planId;
  let runId;

  const inProcessShow = (flags) => {
    const env = { [STATE_DIR_VARIABLE]: world.state.dir, GYM_PLANNER_NOW: world.now() };
    const ctx = createContext({ command: 'plan-show', env, now: () => Date.parse(world.now()), paths: statePaths(env) });
    return planShow({ plan: planId, ...flags }, ctx);
  };

  before(async () => {
    world = await openWorld('e2e-recalc-profile-merge');
    planId = await buildWith(world, { injuries: [KNEE, SHOULDER], knownLifts: [LEG_PRESS_LB], bodyweight: BODYWEIGHT_LB });
  });
  after(async () => {
    await world?.close();
  });

  test('on a kilogram account, the build stores the pound answers with the kilograms 8.4 gives', () => {
    const profile = world.plan(planId).profile;
    assert.deepEqual(profile.injuries, [KNEE, SHOULDER]);
    assert.deepEqual(profile.knownLifts, [withKg(LEG_PRESS_LB)]);
    assert.equal(profile.knownLifts[0].weightKg, 300 / LB_PER_KG);
    assert.deepEqual(profile.bodyweight, { ...BODYWEIGHT_LB, kg: 180 / LB_PER_KG });
  });

  test('the plan-show module\'s profile view holds the stored profile and nothing of the plan\'s runtime', async () => {
    const { data } = await inProcessShow({ profile: true });
    assert.deepEqual(Object.keys(data).sort(), ['planId', 'profile', 'version']);
    assert.deepEqual(data, { planId, version: 1, profile: world.plan(planId).profile });
    const text = JSON.stringify(data);
    for (const key of RUNTIME_KEYS) assert.ok(!text.includes(`"${key}"`), `the profile view holds no ${key}`);
    for (const flags of [{ handover: true }, { version: '1' }]) {
      await assert.rejects(inProcessShow({ profile: true, ...flags }), (error) => error.code === 'USAGE' && error.exit === 2);
    }
  });

  test('plan-show --plan <id> --profile prints it through the CLI, read-only and without the plan\'s runtime', async () => {
    const shown = await world.cli(['plan-show', '--plan', planId, '--profile']);
    assert.equal(
      shown.code,
      0,
      `plan-show --profile exited ${shown.code} (engine/main.mjs FLAG_SPEC['plan-show'] needs profile: 'boolean'): ${shown.stdout.slice(0, 400)}`,
    );
    assert.deepEqual(shown.json.data, { planId, version: 1, profile: world.plan(planId).profile });
    for (const key of RUNTIME_KEYS) assert.ok(!shown.stdout.includes(`"${key}"`), `stdout holds no ${key}`);
    for (const extra of [['--handover'], ['--version', '1']]) {
      const refused = await world.cli(['plan-show', '--plan', planId, '--profile', ...extra]);
      assert.equal(refused.code, 2, refused.stdout);
      assert.equal(refused.json.error.code, 'USAGE');
    }
    assert.deepEqual(world.writes(), []);
  });

  test('a malformed merge is an input error at its place, and nothing is staged', async () => {
    runId = (await recalcSync(world, planId)).runId;
    world.clearRequests();
    const cases = [
      [{ injuries: { remove: ['ankle'] } }, 'profileChanges.injuries.remove[0]', '"ankle"'],
      [{ injuries: { upsert: [KNEE_MILD], remove: ['knee'] } }, 'profileChanges.injuries.remove[0]', 'upsert'],
      [{ injuries: { remove: ['shoulder', 'shoulder'] } }, 'profileChanges.injuries.remove[1]', 'repeats'],
      [{ injuries: { add: [KNEE_MILD] } }, 'profileChanges.injuries', 'upsert, remove'],
      [{ injuries: {} }, 'profileChanges.injuries', 'upsert, remove'],
      [{ injuries: { upsert: 'knee' } }, 'profileChanges.injuries.upsert', 'list'],
      [{ injuries: { upsert: [{ ...KNEE, severity: 'awful' }] } }, 'profileChanges.injuries.upsert[0].severity', 'awful'],
      [{ knownLifts: { upsert: [{ entryId: 'leg_press', weight: 200, reps: 8, rpe: null, date: null }] } }, 'profileChanges.knownLifts.upsert[0]', '"unit"'],
      [{ goals: { remove: ['lean'] } }, 'profileChanges.goals.remove[0]', '"lean"'],
      [{ sessionCapMin: { upsert: [60] } }, 'profileChanges.sessionCapMin', ''],
    ];
    for (const [profileChanges, at, words] of cases) {
      const file = answersFile(world, planId, runId, { profileChanges });
      const refused = await world.cli(['recalc-preview', '--plan', planId, '--run', runId, '--answers', file]);
      const what = JSON.stringify(profileChanges);
      assert.equal(refused.code, 2, `${what}: ${refused.stdout.slice(0, 600)}`);
      assert.equal(refused.json.error.code, 'INPUT_SCHEMA', what);
      const hit = refused.json.error.details.errors.find((e) => e.path === at);
      assert.ok(hit, `${what}: an error at ${at}: ${JSON.stringify(refused.json.error.details.errors)}`);
      assert.ok(hit.message.includes(words), `${what}: "${hit.message}" names ${words}`);
    }
    assert.ok(!world.state.exists(`plans/${planId}/runs/${runId}/preview.json`), 'a refused preview stages nothing');
    assert.deepEqual(world.writes(), []);
  });

  test('upsert replaces a stored item with its key in place or appends, remove drops one, units convert, and apply stores it', async () => {
    const profileChanges = {
      injuries: { upsert: [KNEE_MILD], remove: ['shoulder'] },
      knownLifts: { upsert: [PULLDOWN_LB, LEG_PRESS_KG] },
      goals: { upsert: ['strength', 'lean', 'strength'], remove: ['mass'] },
      bodyweight: { value: 82.5, unit: 'kg', source: 'interview', date: '2026-12-01' },
    };
    const p = await recalcPreview(world, planId, runId, { profileChanges });
    assert.match(p.token ?? '', /^[0-9a-f]{16}$/, JSON.stringify(p.questions ?? []).slice(0, 600));
    const staged = world.state.readJson(`plans/${planId}/runs/${runId}/preview.json`).staged.profile;
    assert.deepEqual(staged.injuries, [KNEE_MILD], 'the knee keeps its place with its new answers; the shoulder is gone');
    assert.deepEqual(staged.knownLifts, [withKg(LEG_PRESS_KG), withKg(PULLDOWN_LB)], 'the leg press keeps its place; the new lift follows');
    assert.equal(staged.knownLifts[0].weightKg, 140);
    assert.equal(staged.knownLifts[1].weightKg, 120.5 / LB_PER_KG);
    assert.deepEqual(staged.goals, ['strength', 'lean'], 'a value list merges by value, each value once');
    assert.deepEqual(staged.bodyweight, { value: 82.5, unit: 'kg', source: 'interview', date: '2026-12-01', kg: 82.5 }, 'a whole field still replaces');
    const given = world.state.readJson(`plans/${planId}/runs/${runId}/answers.json`).profileChanges;
    assert.deepEqual(given, profileChanges, 'the run keeps the answers as given');
    await confirmApply(world, planId, runId, p.token);
    const { data } = await inProcessShow({ profile: true });
    assert.equal(data.version, 2);
    assert.deepEqual(data.profile, world.plan(planId).profile);
    assert.deepEqual(
      [data.profile.injuries, data.profile.knownLifts, data.profile.goals, data.profile.bodyweight],
      [staged.injuries, staged.knownLifts, staged.goals, staged.bodyweight],
    );
  });
});
