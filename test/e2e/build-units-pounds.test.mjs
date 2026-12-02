// build-plan for a pounds lifter without a connection who reports a few known lifts and a body weight in their own
// units (BRIEF §7 "optionally ask for a few known lifts", §2: the skill never converts units; DESIGN 5.2 `plan-new`,
// 5.4, 8.4): the profile carries each value with its unit, plan-new and plan-generate --profile derive the kilograms
// exactly as 8.4 stores a load ((C / 100) / lbPerKg unrounded for pounds), the starting weights and calibration steps
// are pound values on the lifter's pound grids, and the plan is the same one a profile written in kilograms gives.
import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import {
  applyArgs,
  cToKg,
  expectError,
  expectOk,
  gridFloor,
  makeProfile,
  openBuild,
  preview,
} from './build-harness.test.mjs';

const POUND_LIFTS = [
  { entryId: 'machine_chest_press', weight: 100, unit: 'lb', reps: 10, rpe: 8, date: '2026-11-20' },
  { entryId: 'leg_press', weight: 272.5, unit: 'lb', reps: 10, rpe: null, date: null },
  { entryId: 'dumbbell_lateral_raise', weight: 15, unit: 'lb', reps: 12, rpe: 9, date: '2026-11-22' },
  { entryId: 'weighted_back_extension', weight: 25, unit: 'lb', reps: 12, rpe: 8, date: '2026-11-22' },
  { entryId: 'lat_pulldown', weight: 45, unit: 'kg', reps: 10, rpe: 8, date: '2026-11-22', weightKg: 999 },
];
const POUND_BODYWEIGHT = { value: 176.5, unit: 'lb', source: 'interview', date: '2026-11-26' };
const LOADED = new Set(POUND_LIFTS.map((l) => l.entryId));

/** The kilograms of a value given in its unit, as DESIGN 8.4 stores a load: hundredths of the unit, then weight_kg. */
const kilograms = (value, unit) => cToKg(Math.round(value * 100), unit);

/** A pounds profile; `fields` replace whole fields (makeProfile's patch would merge `bodyweight` key by key). */
function poundProfile(planName, fields = {}) {
  const profile = makeProfile('beginnerFullBodyKg', { planName, units: { weight: 'lb', perEntry: {} } });
  return Object.assign(profile, { knownLifts: structuredClone(POUND_LIFTS), bodyweight: structuredClone(POUND_BODYWEIGHT) }, structuredClone(fields));
}

/** The same answers written in kilograms by the test's own 8.4 arithmetic: what the engine must derive. */
function kilogramProfile(planName) {
  return poundProfile(planName, {
    knownLifts: POUND_LIFTS.map(({ weight, unit, weightKg: _stale, ...rest }) => ({ ...rest, weightKg: kilograms(weight, unit) })),
    bodyweight: { kg: kilograms(POUND_BODYWEIGHT.value, POUND_BODYWEIGHT.unit), source: 'interview', date: POUND_BODYWEIGHT.date },
  });
}

function expectedStagedLifts() {
  return POUND_LIFTS.map((l) => ({ ...l, weightKg: kilograms(l.weight, l.unit) }));
}

function plainSummary(summary) {
  return { sessions: summary.sessions, loads: summary.loads, weekly: summary.weekly, needsInput: summary.needsInput };
}

describe('build-plan with known lifts and a body weight given in pounds, local-only (BP-04)', { concurrency: false }, () => {
  let h;
  let poundPlan;
  let kgPlan;
  let poundSummary;

  before(async () => {
    h = await openBuild({ label: 'e2e-build-units-pounds', withKey: false });
  });
  after(async () => {
    await h?.close();
  });

  test('plan-new stages each weight with its unit and the kilograms 8.4 gives, replacing a stale kilogram number', async () => {
    h.state.writeInbox('profile.json', poundProfile('Full Body Pounds'));
    poundPlan = expectOk(await h.cli(['plan-new', '--profile', 'plans/_inbox/profile.json'])).planId;
    const staged = h.state.readJson(`plans/${poundPlan}/draft/profile.json`);
    assert.deepEqual(staged.knownLifts, expectedStagedLifts());
    assert.equal(staged.knownLifts[0].weightKg, 100 / 2.20462, 'pounds are (C / 100) / lbPerKg, unrounded');
    assert.equal(staged.knownLifts[4].weightKg, 45, 'a lift given in kilograms in a pounds plan stays 45 kg; the stale 999 is replaced');
    assert.deepEqual(staged.bodyweight, { ...POUND_BODYWEIGHT, kg: kilograms(176.5, 'lb') });
  });

  test('plan-generate starts every reported lift from it, in pounds on the lifter\'s pound grids', async () => {
    poundSummary = expectOk(await h.cli(['plan-generate', '--plan', poundPlan]));
    assert.equal(poundSummary.status, 'ok');
    assert.deepEqual(poundSummary.validation, { passed: true, blocking: [] });
    assert.deepEqual(poundSummary.needsInput, [], 'the body weight in pounds answers the weighted back extension');
    const reported = poundSummary.sessions.flatMap((s) => s.exercises).filter((e) => LOADED.has(e.entryId));
    assert.deepEqual([...new Set(reported.map((e) => e.entryId))].sort(), [...LOADED].sort(), 'the plan holds every reported exercise');
    const loads = new Map(poundSummary.loads.map((l) => [l.slot, l]));
    for (const e of reported) {
      const l = loads.get(e.slot);
      assert.equal(l.basis, 'reported', `${e.slot} ${e.entryId} starts from the reported lift`);
      assert.match(l.value, /^\d+(\.5)? lb( per dumbbell| added)?$/, `${e.slot}: a pound value (${l.value})`);
      assert.equal(l.instruction?.kind, 'calibrate', `${e.slot}: week one calibrates`);
      assert.equal(l.instruction.unit, 'lb', `${e.slot}: the calibration step is in pounds, not kilograms`);
    }
  });

  test('every load and calibration step is a value of its pound grid, and the notes never speak kilograms', async () => {
    const p = await preview(h, poundPlan, ['--local-only']);
    assert.ok(p.data.token);
    const tracks = p.staged.prescription.tracks;
    for (const [id, track] of Object.entries(tracks)) {
      assert.equal(track.unit, 'lb', id);
      if (track.rx.load !== null) assert.equal(gridFloor(track.grid, track.rx.load), track.rx.load, `${id}: ${track.rx.load} is on its grid`);
    }
    for (const l of p.folder.draftLoads) {
      if (l.instruction?.kind !== 'calibrate') continue;
      const track = tracks[l.trackId];
      assert.equal(l.instruction.unit, 'lb', l.slot);
      const stepC = Math.round(l.instruction.step * 100);
      assert.equal(gridFloor(track.grid, track.rx.load + stepC), track.rx.load + stepC, `${l.slot}: the step ${l.instruction.step} lb lands on the grid`);
    }
    expectOk(await h.cli(applyArgs(poundPlan, p.data.runId, p.data.token, '--confirm')));
    const entry = h.state.readText(`plans/${poundPlan}/hevy-entry.md`);
    assert.doesNotMatch(entry, /\d kg\b/, 'the manual entry guide and its notes give pounds only');
    assert.match(entry, /PROGRESS: week 1 = calibration: .*add \d+(\.5)? lb/);
  });

  test('the saved profile keeps each weight with its unit and its kilograms', () => {
    const plan = h.state.readJson(`plans/${poundPlan}/plan.json`);
    assert.equal(plan.hevy.mode, 'local-only');
    assert.deepEqual(plan.profile.knownLifts, expectedStagedLifts());
    assert.deepEqual(plan.profile.bodyweight, { ...POUND_BODYWEIGHT, kg: kilograms(176.5, 'lb') });
  });

  test('the same answers written in kilograms give the same plan, so the conversion is exactly 8.4\'s', async () => {
    h.state.writeInbox('profile.json', kilogramProfile('Full Body Kilograms'));
    kgPlan = expectOk(await h.cli(['plan-new', '--profile', 'plans/_inbox/profile.json'])).planId;
    const kgSummary = expectOk(await h.cli(['plan-generate', '--plan', kgPlan]));
    assert.deepEqual(plainSummary(kgSummary), plainSummary(poundSummary));
  });

  test('plan-generate --profile derives the kilograms the same way when the profile is given again', async () => {
    h.state.writeInbox('profile.json', poundProfile('Full Body Kilograms'));
    const again = expectOk(await h.cli(['plan-generate', '--plan', kgPlan, '--profile', 'plans/_inbox/profile.json']));
    assert.deepEqual(plainSummary(again), plainSummary(poundSummary));
    const staged = h.state.readJson(`plans/${kgPlan}/draft/profile.json`);
    assert.deepEqual(staged.knownLifts, expectedStagedLifts());
    assert.deepEqual(staged.bodyweight, { ...POUND_BODYWEIGHT, kg: kilograms(176.5, 'lb') });
  });

  test('a weight without its unit, or a unit without its value, is an input error at the field (exit 2)', async () => {
    const cases = [
      [{ knownLifts: [{ entryId: 'leg_press', weight: 200, reps: 8, rpe: null, date: null }] }, '$.knownLifts[0]', 'unit'],
      [{ knownLifts: [{ entryId: 'leg_press', unit: 'lb', reps: 8, rpe: null, date: null }] }, '$.knownLifts[0]', 'weight'],
      [{ knownLifts: [{ entryId: 'leg_press', weight: 200, unit: 'stone', reps: 8, rpe: null, date: null }] }, '$.knownLifts[0].unit', null],
      [{ bodyweight: { value: 180, source: 'interview', date: null } }, '$.bodyweight', 'unit'],
      [{ bodyweight: { source: 'interview', date: null } }, '$.bodyweight', null],
    ];
    for (const [patch, at, missing] of cases) {
      h.state.writeInbox('profile.json', poundProfile('Full Body Pounds', patch));
      for (const args of [['plan-new', '--profile', 'plans/_inbox/profile.json'], ['plan-generate', '--plan', poundPlan, '--profile', 'plans/_inbox/profile.json']]) {
        const error = expectError(await h.cli(args), 2, 'INPUT_SCHEMA');
        const paths = error.details.errors.map((e) => e.path);
        assert.ok(paths.includes(at), `${args[0]} ${JSON.stringify(patch)}: ${JSON.stringify(error.details.errors)}`);
        if (missing !== null) assert.ok(error.details.errors.some((e) => e.message.includes(`"${missing}"`)), JSON.stringify(error.details.errors));
      }
    }
    assert.equal(h.fake.requests.length, 0, 'local-only: nothing reached the fake');
  });
});
