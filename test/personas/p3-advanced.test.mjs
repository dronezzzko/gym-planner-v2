// Persona P3 (DESIGN.md 13.3; BRIEF §11 persona 3): an advanced lifter, lean, 5 days, knee pain. Build: a
// knee-restricted pool, balance waived rather than cut, lean volume (goal anchor 0.25), the same prescriptions as the
// same profile without the lean goal ("lean lowers only volume", 8.12). Eight weeks: progress, a stall (four exposures
// under lean), missed sessions, a pain report (pain hold, then build-back), sessions over the cap, a removed set and a
// reorder in the app.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';

import { activeSessions, designData } from './driver/design.mjs';
import { PersonaRun, assertNoProblems, loadScript } from './driver/harness.mjs';
import { buildProfile } from './driver/profile.mjs';

const script = loadScript('p3-advanced');

describe('persona P3: advanced, lean, 5 days, knee pain', () => {
  let run;
  let built;
  const weeks = [];

  before(async () => {
    run = await PersonaRun.start(script);
  });
  after(async () => {
    if (run) await run.close();
  });

  test('build: knee-restricted pool, balance waived not cut, lean volume', async () => {
    built = await run.build();
    const { plan, summary } = built;
    assert.equal(activeSessions(plan).length, 5, 'five sessions for five days');
    const { entries, value } = designData();
    const problems = [];
    for (const slot of activeSessions(plan).flatMap((s) => s.slots)) {
      const entry = entries.get(slot.entryId);
      for (const tag of ['deep_knee_flexion', 'lunge']) if (entry.tags.includes(tag)) problems.push(`${slot.key}: ${entry.id} carries ${tag}`);
      if (entry.joints.knee > value('injury.maxStress').moderate) problems.push(`${slot.key}: ${entry.id} knee stress ${entry.joints.knee}`);
    }
    const knee = summary.sides.knee;
    const hip = summary.sides.hip;
    if (summary.balance.kneeHip === 'waived') {
      if (!summary.findings.some((f) => f.code === 'BALANCE_WAIVED' && f.scope.check === 'kneeHip')) problems.push('kneeHip waived without its BALANCE_WAIVED trade-off');
    } else if (summary.balance.kneeHip !== 'pass') {
      problems.push(`kneeHip balance ${summary.balance.kneeHip} although the knee side is injury-restricted (8.9: waived, not cut)`);
    }
    if (hip < 6) problems.push(`hip-side work ${hip} was cut to match the restricted knee side ${knee}`);
    const anchor = value('volume.goalAnchor').lean;
    for (const [muscle, w] of Object.entries(summary.weekly)) {
      if (w.class !== 'normal') continue;
      const lean = w.floor + anchor * (w.ceiling - w.floor);
      if (w.target > lean + 0.5) problems.push(`${muscle}: target ${w.target} above the lean anchor's ${lean} (8.12)`);
    }
    assertNoProblems('P3 build', problems);
  });

  test('lean lowers only volume: the same profile for mass keeps every shared prescription', async () => {
    const answers = { ...structuredClone(script.profile), planName: 'Mass Compare Five', goals: ['mass'] };
    delete answers.bodyweightFromHevy;
    const mass = buildProfile(answers, run.profile.confirmedAt);
    mass.bodyweight = structuredClone(run.profile.bodyweight);
    run.state.writeInbox('profile-mass.json', mass);
    const created = await run.cli(['plan-new', '--profile', 'plans/_inbox/profile-mass.json']);
    const otherId = created.data.planId;
    const generated = await run.cli(['plan-generate', '--plan', otherId]);
    const byEntry = (sessions) => new Map(sessions.flatMap((s) => s.exercises).map((e) => [e.entryId, e]));
    const lean = byEntry(built.summary.sessions);
    const other = byEntry(generated.data.sessions);
    const problems = [];
    let shared = 0;
    for (const [entryId, e] of lean) {
      const m = other.get(entryId);
      if (!m) continue;
      shared += 1;
      if (m.reps !== e.reps) problems.push(`${entryId}: reps ${e.reps} under lean, ${m.reps} under mass`);
      if (m.effort !== e.effort) problems.push(`${entryId}: effort ${e.effort} under lean, ${m.effort} under mass`);
    }
    assert.ok(shared >= 5, `exercises shared by both plans: ${shared}`);
    assertNoProblems('P3 lean against mass (8.12 "lean keeps the strength prescriptions of the same profile")', problems);
    const total = (sessions) => sessions.flatMap((s) => s.exercises).reduce((n, e) => n + e.sets, 0);
    assert.ok(total(built.summary.sessions) <= total(generated.data.sessions) + 2, 'lean holds volume at or below the mass plan');
  });

  for (let n = 1; n <= script.weeks.count; n += 1) {
    test(`week ${n}: simulate, recalculate, apply`, async () => {
      assert.ok(built, 'the build ran');
      weeks.push(await run.week(n));
    });
  }

  test('progress over the weeks', () => {
    const ups = weeks.flatMap((w) => (w.after.header.version !== w.before.header.version ? w.after.changelog : []))
      .filter((c) => ['LOAD_UP', 'REPS_UP', 'TOP_SET_AUTOREG', 'REBASED'].includes(c.kind));
    assert.ok(ups.length >= 5, `progress items: ${ups.length}`);
  });

  test('the lower-back pain report puts the affected tracks on a pain hold, and "better" builds back', () => {
    const w3 = weeks[2];
    assert.ok(w3.events.some((e) => e.type === 'pain' && e.region === 'lower_back'), 'the pain report happens in week 3');
    const { entries } = designData();
    const loaded = Object.values(w3.before.prescription.tracks).filter((t) => t.state !== 'RETIRED' && (entries.get(t.entryId)?.joints.lower_back ?? 0) >= 2);
    assert.ok(loaded.length > 0, 'the plan holds exercises that load the lower back at stress 2 or more');
    const pain = w3.proposals.filter((p) => p.kind === 'PAIN');
    assert.ok(pain.length > 0, `PAIN proposals in week 3: ${JSON.stringify(w3.proposals.map((p) => p.kind))}`);
    const overlays = Object.values(w3.after.prescription.overlays ?? {}).filter((o) => o.kind === 'PAIN_REDUCTION');
    assert.ok(overlays.length > 0, 'a PAIN_REDUCTION overlay after the report ([PRO 2.14])');
    const held = overlays.flatMap((o) => o.scope.tracks ?? []);
    for (const id of held) assert.equal(w3.after.prescription.tracks[id].state, 'PAIN_HOLD', `${id} is on the pain hold`);
    for (const t of loaded) assert.ok(held.includes(t.trackId) || w3.after.prescription.tracks[t.trackId]?.state === 'RETIRED', `${t.entryId} (lower back ${entries.get(t.entryId).joints.lower_back}) is covered ([PRO 2.3] T14)`);
    const w4 = weeks[3];
    for (const id of held) {
      const before = w3.after.prescription.tracks[id];
      const nowLoad = w4.after.prescription.tracks[id]?.rx.load;
      if (before.rx.load !== null && nowLoad !== undefined && nowLoad !== null) assert.ok(nowLoad <= before.rx.load, `${id}: the load never rises during the hold`);
    }
    const w5 = weeks[4];
    const left = Object.values(w5.after.prescription.overlays ?? {}).filter((o) => o.kind === 'PAIN_REDUCTION');
    assert.equal(left.length, 0, '"better" ends the pain reduction ([PRO 2.14])');
    const ceilings = held.map((id) => w5.after.prescription.tracks[id]).filter((t) => t && t.state !== 'RETIRED');
    assert.ok(ceilings.some((t) => t.ceiling !== null), 'build-back under a ceiling ([PRO 2.14] E11)');
  });

  test('sessions over the cap bring the time-cap restructure proposal', () => {
    const over = run.events.filter((e) => e.type === 'workout' && e.overCap);
    assert.ok(over.length >= 3, `sessions over the cap: ${over.length}`);
    const offered = weeks.flatMap((w) => w.proposals.filter((p) => p.kind === 'RESTRUCTURE_SHORTER').map(() => w.n));
    assert.ok(offered.length > 0, `RESTRUCTURE_SHORTER when over half of the last sessions ran over ([PRO 2.13]); proposals ${JSON.stringify(weeks.map((w) => w.proposals.map((p) => p.kind)))}`);
  });

  test('the stalled lateral raise: its logged sets meet the lean stall rule, and a STALL comes in that run, never before four exposures', () => {
    const rule = designData().value('progression.stall');
    const walk = run.stallFromSets(weeks, run.stalledTemplate);
    run.writeRecord('stall.json', walk);
    const brief = JSON.stringify({ reached: walk.reached, streak: walk.streak, offered: walk.offered, opened: walk.opened });
    assert.equal(walk.threshold, rule.exposuresLean, `the lean goal sets the stall threshold ([PRO 2.11]): ${brief}`);
    assert.notEqual(walk.reached, null, `the walk over the logged sets never met [PRO 2.11]'s stall rule: ${JSON.stringify(walk.trace)}`);
    const early = [...walk.offered, ...walk.opened].filter((p) => p.week < walk.reached);
    assert.deepEqual(early, [], `a STALL before the logged sets met the rule in week ${walk.reached}: ${brief}`);
    const shown = walk.offered.filter((p) => p.week === walk.reached && p.trackId === walk.streak.trackId);
    assert.equal(shown.length, 1, `the logged sets met the rule in week ${walk.reached} but no STALL was shown by then ([PRO 2.11]): ${brief}`);
    assert.ok(shown[0].exposures >= rule.exposuresLean && shown[0].spanDays >= rule.minSpanDays, `the STALL's own counts: ${brief}`);
    assert.deepEqual({ exposures: shown[0].exposures, spanDays: shown[0].spanDays }, { exposures: walk.streak.noProgress, spanDays: walk.streak.spanDays },
      `the STALL's counts against the walk over the logged sets: ${brief}`);
    const stalls = weeks.flatMap((w) => w.proposals.filter((p) => p.kind === 'STALL' && p.reason?.code === 'NO_PROGRESS'));
    for (const p of stalls) {
      assert.ok(p.reason.params.exposures >= rule.exposuresLean, `${p.scope.trackId}: a lean stall after ${p.reason.params.exposures} exposures ([PRO 2.11]: ${rule.exposuresLean})`);
      assert.ok(p.reason.params.spanDays >= rule.minSpanDays, `${p.scope.trackId}: a stall over ${p.reason.params.spanDays} days ([PRO 2.11]: ${rule.minSpanDays})`);
    }
  });
});
