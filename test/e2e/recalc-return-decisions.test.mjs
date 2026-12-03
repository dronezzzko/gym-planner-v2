// End-to-end: a weekly-volume shortfall accepted at the build is asked again when RETURN_TO_LEVEL deepens it (Stage 6
// finding P5-06; DESIGN.md 5.3 plan summary `findings[].decision` and preview `proposals[].options[].decisions`,
// section 9 `decisionFor` and `decisionCovers`; [PRO] 2.13 RETURN_TO_LEVEL; BRIEF §6, §9). Through the real CLI
// against the local fake of Hevy (seed "empty": a kg Pro account with Hevy's built-in templates; nothing reaches
// Hevy, BUILD-RULES 1). Synthetic (D-010).
//
// 1. Build a returning lifter's plan of two 60-minute days, whose weekly floors are the beginner band's
//    (`volume.returningBandLevel`). Every open decision is answered "Accept this" as build-plan answers it: the
//    finding's own `decision` record, appended to `acceptedDecisions` unchanged. Each VOLUME_BELOW_FLOOR record holds
//    the shortfall accepted (`floor - sets`) as its `value`, and the saved profile keeps it.
// 2. Train both sessions twice a week for four weeks from the routines as Hevy holds them (an empty weight at a grid
//    load, one rep more each week), plus one more session, so 28 days of use and full adherence have passed.
// 3. Recalculate: RETURN_TO_LEVEL is offered, its layout under the intermediate band's higher floors. A muscle
//    accepted at the build that stays under the new floor is short by more than its record accepted, so the option
//    lists its VOLUME_BELOW_FLOOR again with the deeper amount: the build's acceptance does not cover it (the
//    reviewed record named eight muscles below the minimum and left out the three accepted at the build).
// 4. Taking that option records the deeper amount: the preview validates, `apply --confirm` verifies, and the saved
//    profile holds a decision that covers each deeper shortfall, while every volume decision in it records an amount.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import { after, before, describe, test } from 'node:test';

import { PROFILE_FIXTURE, calibrationLoad, confirmApply, openWorld, recalcPreview, recalcSync } from './recalc-harness.test.mjs';

const BUILD_ROUNDS = 5;
const VOLUME_CODES = new Set(['VOLUME_BELOW_FLOOR', 'VOLUME_ABOVE_CEILING']);
const key = (d) => `${d.code}:${JSON.stringify(d.scope)}`;
// Session A on Fridays and B on Mondays from the day after the build (2026-11-26), four weeks, then A once more.
const SESSIONS = [
  ['A', '2026-11-27'], ['B', '2026-11-30'], ['A', '2026-12-04'], ['B', '2026-12-07'],
  ['A', '2026-12-11'], ['B', '2026-12-14'], ['A', '2026-12-18'], ['B', '2026-12-21'], ['A', '2026-12-25'],
];
const RECALC_AT = '2026-12-26T08:00:00.000Z';

/** The synthetic returning profile: intermediate before the break, two reliable days of 60 minutes. */
function returningProfile() {
  const profile = JSON.parse(fs.readFileSync(PROFILE_FIXTURE, 'utf8'));
  return {
    ...profile,
    planName: 'Comeback 2x',
    experience: { stated: 'returning', confirmed: 'intermediate', returning: true },
    schedule: { days: 2, reliable: true },
    sessionCapMin: 60,
    planType: 'balanced',
    conservative: { value: true, reasons: ['returning'] },
  };
}

async function untilDone(world, args) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const data = await world.ok(args);
    if (data.continue !== true) return data;
  }
  assert.fail(`${args[0]} kept answering continue: true`);
}

/**
 * build-plan's steps (DESIGN.md 11.3), answering every open decision "Accept this" with the finding's own record and
 * taking the recommended option only for a decision no record settles. Returns the plan id, the summary it was
 * confirmed on and the accepted records by key.
 */
async function buildAccepting(world) {
  const profile = returningProfile();
  await world.ok(['doctor']);
  assert.equal((await world.ok(['connect'])).mode, 'online');
  await untilDone(world, ['catalog-sync']);
  await untilDone(world, ['history-sync']);
  await world.ok(['history-summary']);
  const inbox = world.state.writeInbox('profile.json', profile);
  const { planId } = await world.ok(['plan-new', '--profile', inbox]);
  const accepted = new Map();
  let summary = await world.ok(['plan-generate', '--plan', planId]);
  for (let round = 0; summary.status === 'needsDecision' && round < BUILD_ROUNDS; round += 1) {
    const open = summary.findings.filter((f) => f.severity === 'decision' && f.accepted !== true);
    assert.ok(open.length > 0, `needsDecision with no open decision: ${JSON.stringify(summary.validation)}`);
    for (const f of open) assert.ok('decision' in f, `${key(f)}: an open decision carries the record "Accept this" adds (5.3)`);
    const records = open.map((f) => f.decision).filter((d) => d !== null);
    if (records.length > 0) {
      for (const d of records) accepted.set(key(d), structuredClone(d));
      profile.acceptedDecisions = [...profile.acceptedDecisions, ...structuredClone(records)];
    } else {
      const option = summary.options.find((o) => o.recommended);
      assert.ok(option, `only decisions no record settles are open and no option is recommended: ${JSON.stringify(open)}`);
      Object.assign(profile, structuredClone(option.change));
    }
    world.state.writeInbox('profile.json', profile);
    summary = await world.ok(['plan-generate', '--plan', planId, '--profile', inbox]);
  }
  assert.equal(summary.status, 'ok', `the build reaches a plan without open decisions: ${JSON.stringify(summary.findings.filter((f) => f.severity === 'decision'))}`);
  assert.equal(summary.validation.passed, true);
  const preview = await world.ok(['plan-preview', '--plan', planId]);
  assert.match(preview.token ?? '', /^[0-9a-f]{16}$/);
  const applied = await world.ok(['apply', '--plan', planId, '--run', preview.runId, '--token', preview.token, '--confirm']);
  assert.equal(applied.applied, true);
  assert.equal(applied.verification, 'verified');
  return { planId, summary, accepted };
}

/**
 * Logs one session from its routine as Hevy holds it: every set at its routine weight (an empty weight on a loaded
 * exercise at a grid load near 20, 40 or 60 kg), reps `week` above the bottom of each range (at most its top), other
 * values as the routine gives them.
 */
function logSession(world, plan, sessionKey, day, week) {
  const routineId = plan.hevy.bindings[sessionKey].routineId;
  const routine = world.fake.control.snapshot().routines.find((r) => r.id === routineId);
  assert.ok(routine, `the routine of session ${sessionKey}`);
  const session = plan.prescription.sessions.find((s) => s.key === sessionKey);
  const exercises = routine.exercises.map((e, i) => {
    const track = plan.prescription.tracks[session.slots[i].trackId];
    const fallback = track.grid !== null && track.templateType === 'weight_reps' ? calibrationLoad(track.grid) / 100 : null;
    return {
      exercise_template_id: e.exercise_template_id,
      sets: e.sets.map((s) => ({
        type: s.type,
        weight_kg: s.weight_kg ?? fallback,
        reps: s.rep_range ? Math.min(s.rep_range.end, s.rep_range.start + week) : s.reps,
        duration_seconds: s.duration_seconds ?? null,
        distance_meters: s.distance_meters ?? null,
      })),
    };
  });
  const start = `${day}T17:00:00.000Z`;
  const end = `${day}T18:00:00.000Z`;
  world.at(`${day}T18:05:00.000Z`);
  return world.fake.control.logWorkout({ routineId, startTime: start, endTime: end, exercises });
}

describe('a shortfall accepted at the build is asked again when RETURN_TO_LEVEL deepens it (P5-06)', { concurrency: false }, () => {
  let world;
  let built;
  let report;
  let rtl;
  let taken;
  let again;

  before(async () => {
    world = await openWorld('e2e-recalc-return-decisions');
  });

  after(async () => {
    await world?.close();
  });

  test('build: every open decision is accepted with the record the summary gives, the shortfall as its value', async () => {
    built = await buildAccepting(world);
    const shortfalls = [...built.accepted.values()].filter((d) => d.code === 'VOLUME_BELOW_FLOOR');
    assert.ok(shortfalls.length > 0, 'the returning band leaves some muscle under its weekly floor at the build, accepted');
    for (const d of built.accepted.values()) {
      assert.deepEqual(Object.keys(d).filter((k) => !['code', 'scope', 'choice', 'value', 'at'].includes(k)), [], `${key(d)}: a profile acceptedDecisions item (6c)`);
      assert.equal(d.choice, 'accept');
      assert.match(d.at, /^\d{4}-\d{2}-\d{2}$/);
      if (VOLUME_CODES.has(d.code)) assert.ok(Number.isFinite(d.value), `${key(d)}: a volume decision records the amount accepted`);
    }
    for (const d of shortfalls) {
      assert.ok(Number.isFinite(d.value) && d.value > 0, `${key(d)}: the shortfall accepted is its value: ${JSON.stringify(d)}`);
      const week = built.summary.weekly[d.scope.muscle];
      assert.equal(d.value, week.floor - week.sets, `${key(d)}: the weekly sets under the floor the build was confirmed on`);
    }
    const plan = world.plan(built.planId);
    for (const d of built.accepted.values()) {
      assert.ok(plan.profile.acceptedDecisions.some((r) => key(r) === key(d) && r.value === d.value), `${key(d)}: the saved profile keeps the record as accepted`);
    }
  });

  test('four weeks of training later RETURN_TO_LEVEL lists a build-accepted shortfall again, deeper', async () => {
    assert.ok(built, 'the build ran');
    let plan = world.plan(built.planId);
    for (const [i, [sessionKey, day]] of SESSIONS.entries()) logSession(world, plan, sessionKey, day, 1 + Math.floor(i / 2));
    world.at(RECALC_AT);
    report = await recalcSync(world, built.planId);
    assert.equal(report.nothingNew, false);
    assert.deepEqual(report.questions, [], `the routines as trained raise no question: ${JSON.stringify(report.questions).slice(0, 1500)}`);
    const checkin = { pain: [], recovery: 'good', sessionsFelt: 'about_right', bodyWeightTrend: 'skipped' };
    const preview = await recalcPreview(world, built.planId, report.runId, { checkin });
    rtl = preview.proposals.find((p) => p.kind === 'RETURN_TO_LEVEL');
    assert.ok(rtl, `RETURN_TO_LEVEL after 28 days of full adherence ([PRO] 2.13): ${JSON.stringify(preview.proposals.map((p) => [p.kind, p.reason]))}`);
    const passing = rtl.options.filter((o) => o.validatorOk);
    assert.ok(passing.length > 0, `RETURN_TO_LEVEL offers an option the validator passes: ${JSON.stringify(rtl.options.map((o) => [o.id, o.blockedBy]))}`);
    taken = passing.find((o) => o.id === rtl.recommended) ?? passing[0];
    const listed = (taken.decisions ?? []).filter((d) => d.code === 'VOLUME_BELOW_FLOOR');
    for (const d of listed) assert.ok(Number.isFinite(d.value) && d.value > 0, `${key(d)}: a listed shortfall carries its amount (5.3): ${JSON.stringify(d)}`);
    again = listed.filter((d) => built.accepted.has(key(d)));
    assert.ok(again.length > 0, `a shortfall accepted at the build stays under the higher floor and is asked again: accepted ${JSON.stringify([...built.accepted.keys()])}, listed ${JSON.stringify(listed)}`);
    for (const d of again) {
      const before = built.accepted.get(key(d)).value;
      assert.ok(d.value > before, `${key(d)}: listed again only because it is deeper than the ${before} sets accepted at the build, not ${d.value}`);
    }
    plan = world.plan(built.planId);
    assert.equal(plan.profile.experience.returning, true, 'nothing is saved before the user takes the option');
  });

  test('taking it records the deeper amounts: the preview validates and the saved profile covers each', async () => {
    assert.ok(taken, 'RETURN_TO_LEVEL was offered');
    const checkin = { pain: [], recovery: 'good', sessionsFelt: 'about_right', bodyWeightTrend: 'skipped' };
    const preview = await recalcPreview(world, built.planId, report.runId, { checkin, decisions: { [rtl.id]: { action: 'accept', option: taken.id } } });
    assert.deepEqual(preview.questions, [], `no question is left open: ${JSON.stringify(preview.questions).slice(0, 1500)}`);
    assert.equal(preview.validation.passed, true, `the plan with the option taken validates: ${JSON.stringify(preview.validation)}`);
    assert.match(preview.token ?? '', /^[0-9a-f]{16}$/);
    const applied = await confirmApply(world, built.planId, report.runId, preview.token);
    assert.equal(applied.applied, true);
    assert.equal(applied.verification, 'verified');
    const plan = world.plan(built.planId);
    assert.equal(plan.profile.experience.returning, false, 'the returning band ends');
    for (const d of again) {
      const records = plan.profile.acceptedDecisions.filter((r) => key(r) === key(d));
      assert.ok(records.some((r) => Number.isFinite(r.value) && r.value >= d.value), `${key(d)}: a decision covers the deeper ${d.value} sets: ${JSON.stringify(records)}`);
    }
    for (const r of plan.profile.acceptedDecisions.filter((x) => VOLUME_CODES.has(x.code))) {
      assert.ok(Number.isFinite(r.value), `${key(r)}: every volume decision records the amount it accepts: ${JSON.stringify(r)}`);
    }
  });
});
