// Persona P7 (DESIGN.md 13.3, 5.2 "Local-only mode", 11.8; BRIEF §10): no API key. Every Hevy subcommand reports
// HEVY_NO_KEY with local-only offered, the plan is saved as plan.json, plan.md and hevy-entry.md for entry by hand, and
// a check-in-only recalculation is applied locally; the fake receives zero requests throughout.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';

import { activeSessions, designData, routineNote } from './driver/design.mjs';
import { PersonaRun, assertNoProblems, loadScript } from './driver/harness.mjs';

const script = loadScript('p7-local-only');

describe('persona P7: local-only mode, no key', () => {
  let run;
  let built;
  let checkinSeen = null;

  before(async () => {
    run = await PersonaRun.start(script);
  });
  after(async () => {
    if (run) await run.close();
  });

  test('build without a key: plan files and the manual entry guide, zero Hevy requests', async () => {
    built = await run.build();
    const { plan, result } = built;
    assert.equal(run.fake.requests.length, 0, 'no request reaches Hevy (5.2 local-only)');
    assert.equal(result.preview.mode, 'local-only');
    assert.equal(plan.hevy.mode, 'local-only');
    assert.equal(plan.hevy.folderId, null, 'no folder in Hevy');
    assert.deepEqual(result.writePlan.requests, [], 'the write plan holds no Hevy request');
    for (const file of ['plan.json', 'plan.md', 'hevy-entry.md']) assert.ok(run.state.exists(`plans/${run.planId}/${file}`), `${file} written`);
    const guide = run.state.readText(`plans/${run.planId}/hevy-entry.md`);
    const problems = [];
    if (!guide.includes(plan.name)) problems.push('the entry guide does not name the folder title');
    for (const session of activeSessions(plan)) {
      if (!guide.includes(session.title)) problems.push(`the guide lacks the routine title ${session.title}`);
      for (const slot of session.slots) {
        const title = designData().entries.get(slot.entryId)?.hevy.title;
        if (title && !guide.includes(title)) problems.push(`the guide lacks the exact Hevy title ${title} (6c)`);
      }
      for (const line of routineNote(plan, session, plan.header.noteVersion).split('\n')) {
        if (!guide.includes(line)) problems.push(`the guide lacks the routine note line "${line}"`);
      }
    }
    if (!guide.includes('STOP: sharp, rising or lingering pain -> stop; take the gentler swap or skip it today.')) problems.push('the guide lacks the STOP line');
    assertNoProblems('P7 hevy-entry.md (6c manual entry guide)', problems);
    const goblet = Object.values(plan.prescription.tracks).find((t) => t.entryId === 'goblet_squat');
    if (goblet) assert.notEqual(goblet.rx.load, null, 'the known lift gives the goblet squat a starting load (BRIEF §7)');
  });

  // Stage 6 FR-01 (generator.md 2.5 component 3b): a full-body hip-dominant anchor trains hamstrings or glutes as a
  // primary muscle where the kit offers such a hinge (the dumbbell RDL here), never a superman (erectors only) that
  // left hamstrings at a third of their floor, trained once a week; hamstrings are trained in at least two sessions.
  test('every session\'s hip-dominant lift trains hamstrings or glutes as a primary muscle; hamstrings at least twice a week', () => {
    assert.ok(built, 'the build ran');
    const { plan } = built;
    const problems = [];
    const sessionsWithHamstrings = new Set();
    for (const session of activeSessions(plan)) {
      const hip = session.slots.find((slot) => slot.origin?.anchor === 'hip');
      if (!hip) {
        problems.push(`${session.key} has no hip anchor`);
        continue;
      }
      const primary = designData().entries.get(hip.entryId)?.muscles.primary ?? [];
      if (!primary.some((m) => m === 'hamstrings' || m === 'glutes')) problems.push(`${session.key}: the hip anchor ${hip.entryId} trains ${primary.join(', ')} as its primary muscles`);
      if (session.slots.some((slot) => (designData().entries.get(slot.entryId)?.muscles.primary ?? []).includes('hamstrings'))) sessionsWithHamstrings.add(session.key);
    }
    if (sessionsWithHamstrings.size < 2) problems.push(`hamstrings are trained directly in ${[...sessionsWithHamstrings].join(', ') || 'no session'}`);
    assertNoProblems('P7 hip-dominant anchors (FR-01)', problems);
  });

  test('a check-in-only recalculation, applied locally', async () => {
    assert.ok(built, 'the build ran');
    run.setClock('2026-11-30T09:00:00Z');
    const sync = await run.cli(['recalc-sync', '--plan', run.planId]);
    run.writeRecord('checkin/recalc-sync.json', sync.data);
    assert.ok((sync.data.info ?? []).some((i) => i.code === 'LOCAL_ONLY_PLAN'), `LOCAL_ONLY_PLAN information (5.2): ${JSON.stringify(sync.data.info)}`);
    assert.ok(sync.data.runId, 'the run folder exists');
    const answers = {
      schema: 'answers/1', planId: run.planId, runId: sync.data.runId,
      checkin: { pain: script.checkin.pain, recovery: 'ok', sessionsFelt: 'about_right' },
      profileChanges: script.checkin.profileChanges, answers: {}, decisions: {},
    };
    let preview = null;
    const seen = [];
    for (let round = 1; round <= 6; round += 1) {
      run.state.writeInbox('answers.json', answers);
      run.writeRecord(`checkin/answers-${round}.json`, answers);
      preview = (await run.cli(['recalc-preview', '--plan', run.planId, '--run', sync.data.runId, '--answers', 'plans/_inbox/answers.json'])).data;
      run.writeRecord(`checkin/preview-${round}.json`, preview);
      for (const p of preview.proposals ?? []) if (!seen.some((x) => x.id === p.id)) seen.push(p);
      let added = false;
      for (const q of preview.questions ?? []) {
        if (!Object.hasOwn(answers.answers, q.id)) { answers.answers[q.id] = q.recommended ?? q.options[0].id; added = true; }
      }
      for (const p of preview.proposals ?? []) {
        if (!Object.hasOwn(answers.decisions, p.id) && p.recommended) { answers.decisions[p.id] = { action: 'accept', option: p.recommended }; added = true; }
      }
      if (!added) break;
    }
    assert.equal(preview.mode, 'local-only');
    assert.ok(preview.token, `a token for the check-in changes: ${JSON.stringify(preview.questions)}`);
    assert.equal(preview.validation.passed, true);
    const out = await run.applyRun(preview, 'checkin/apply');
    assert.equal(out.writes.length, 0, 'nothing written to Hevy');
    const plan = run.recordPlan('check-in');
    assert.equal(plan.header.version, 2, 'version 2 committed locally');
    const restructure = seen.find((p) => p.kind === 'PROFILE_RESTRUCTURE');
    assert.ok(restructure, 'the shorter cap brings a PROFILE_RESTRUCTURE proposal ([PRO 2.22] step 5)');
    assert.ok(restructure.options.some((o) => o.id === 'UNDO_CHANGE'), 'UNDO_CHANGE is offered (13.3 checkin-changes)');
    assert.ok(!restructure.options.some((o) => o.id === 'KEEP_AS_IS'), 'no KEEP_AS_IS for a shorter cap (13.3)');
    const taken = answers.decisions[restructure.id]?.option;
    assert.equal(plan.profile.sessionCapMin, taken === 'UNDO_CHANGE' ? 45 : 40, `the cap follows the option taken (${taken})`);
    assert.ok(seen.some((p) => p.kind === 'PAIN'), 'the knee pain report brings a PAIN proposal');
    assert.ok(Object.values(plan.prescription.overlays).every((o) => o.kind !== 'PAIN_REDUCTION')
      || Object.values(plan.prescription.tracks).some((t) => t.state === 'PAIN_HOLD'), 'a pain reduction covers its tracks');
    assert.equal(plan.hevy.mode, 'local-only');
    run.checkPlan(plan, { label: 'check-in' });
    assert.equal(run.fake.requests.length, 0, 'still no request to Hevy');
    assert.ok(run.state.readText(`plans/${run.planId}/hevy-entry.md`).includes(`${plan.name} v${plan.header.noteVersion}.`), 'the guide shows the new version');
    checkinSeen = seen;
  });

  test('the shorter cap the user asked for can be kept: an option within 40 minutes passes the validator (BRIEF §1, §6)', () => {
    assert.ok(checkinSeen, 'the check-in ran');
    const restructure = checkinSeen.find((p) => p.kind === 'PROFILE_RESTRUCTURE');
    const within = restructure.options.filter((o) => o.id !== 'UNDO_CHANGE');
    assert.ok(within.some((o) => o.validatorOk), `the time cap is a hard constraint that wins over volume floors unless the user decides otherwise (BRIEF §1 order, §6 "Time budget"); every option within the new cap is blocked: ${JSON.stringify(within)}`);
  });
});
