// evaluatePlan and applyEdits (DESIGN.md 4.11, 5.4 edits/1; generator.md 2.14 route 2, 4.3, test list items 39 and 41).
// evaluatePlan scores a (skill-edited) baseline with the shared metrics and ignores the plan's own numbers; its report
// is {metrics, sessions: [{key, estimatedSec}], findings, validation: {passed, blocking}}. applyEdits takes the edits/1
// document; its `ctx` is not specified and is given here as {input, profile, db, rules, taxonomy, resolution}.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import {
  DB,
  RULES,
  TAXONOMY,
  canonical,
  findingsOf,
  findingsWith,
  fn,
  generate,
  oracleSessionSec,
  oracleWeekly,
  scopeOf,
  sessionOf,
  workingSetsOf,
  accepted,
} from './generator-harness.test.mjs';

const P1 = { level: 'beginner', goals: ['mass'], days: 3, planType: 'full_body', cap: 45 };
const evaluate = (out, plan) => fn('evaluatePlan')(out.input, plan, out.db ?? DB, out.rules ?? RULES, out.taxonomy ?? TAXONOMY);
const metricsSets = (report, m) => report.metrics?.muscles?.[m]?.sets ?? report.metrics?.[m]?.sets;
const findingKeys = (findings) => findings.map((f) => `${f.code}:${canonical(scopeOf(f))}:${f.severity}`).sort();

describe('evaluatePlan on the generator\'s own output (generator.md 4.3)', () => {
  test('reproduces persona 1\'s metrics, session times, findings and verdict', () => {
    const out = generate(P1);
    const report = evaluate(out, structuredClone(out.plan));
    for (const [m, w] of Object.entries(out.plan.weekly.muscles)) assert.equal(metricsSets(report, m), w.sets, m);
    assert.deepEqual(report.sessions.map((s) => [s.key, s.estimatedSec]), out.plan.sessions.map((s) => [s.key, s.estimatedSec]));
    const decisions = findingKeys(out.plan.findings.filter((f) => f.severity === 'decision'));
    assert.deepEqual(findingKeys(report.findings.filter((f) => f.severity === 'decision')), decisions);
    assert.equal(report.validation.passed, false);
  });

  test('passes the validator on an ok plan (persona 3; persona 1 with both arm floors accepted)', () => {
    const p3 = generate({ level: 'advanced', goals: ['lean'], days: 5, planType: 'balanced', cap: 60, injuries: [{ region: 'knee', severity: 'moderate', tags: ['deep_knee_flexion'] }] });
    assert.equal(p3.plan.status, 'ok');
    assert.equal(evaluate(p3, structuredClone(p3.plan)).validation.passed, true);
    const p1 = generate({ ...P1, acceptedDecisions: [accepted('VOLUME_BELOW_FLOOR', { muscle: 'biceps' }), accepted('VOLUME_BELOW_FLOOR', { muscle: 'triceps' })] });
    assert.equal(p1.plan.status, 'ok');
    const report = evaluate(p1, structuredClone(p1.plan));
    assert.equal(report.validation.passed, true);
    assert.deepEqual(report.validation.blocking, []);
  });

  test('ignores the plan\'s own numbers: corrupted weekly sets and session times are recomputed', () => {
    const out = generate(P1);
    const plan = structuredClone(out.plan);
    (plan.weekly.muscles?.chest ?? plan.weekly.chest).sets = 99;
    for (const s of plan.sessions) s.estimatedSec = 1;
    const report = evaluate(out, plan);
    assert.equal(metricsSets(report, 'chest'), 7);
    assert.deepEqual(report.sessions.map((s) => s.estimatedSec), [2520, 2491.5, 2506], 'persona 1 as generator-golden recomputes 6.11');
  });
});

describe('evaluatePlan on skill edits (route 2)', () => {
  test('removing every hamstring exercise gives MUSCLE_ZERO {muscle: hamstrings} as a block; nothing relaxes it', () => {
    const out = generate({ ...P1, acceptedDecisions: [accepted('MUSCLE_ZERO', { muscle: 'hamstrings' })] });
    const plan = structuredClone(out.plan);
    for (const s of plan.sessions) s.exercises = s.exercises.filter((x) => !['rdl_bb', 'rdl_db'].includes(x.entryId));
    const report = evaluate(out, plan);
    const zero = findingsWith(report, 'MUSCLE_ZERO', { muscle: 'hamstrings' });
    assert.equal(zero.length, 1);
    assert.equal(zero[0].severity, 'block');
    assert.equal(zero[0].accepted, false, 'a block finding is never accepted');
    assert.equal(report.validation.passed, false);
    assert.ok(report.validation.blocking.some((b) => String(b).includes('MUSCLE_ZERO')), JSON.stringify(report.validation.blocking));
  });

  test('extra sets that push a session over the cap are timed by the shared model and fail validation', () => {
    const out = generate(P1);
    const plan = structuredClone(out.plan);
    const hack = sessionOf(plan, 'A').exercises[1];
    const extra = structuredClone(hack.sets.at(-1));
    hack.sets.push(extra, structuredClone(extra));
    hack.workingSets = workingSetsOf({ sets: hack.sets });
    const report = evaluate(out, plan);
    const a = report.sessions.find((s) => s.key === 'A');
    assert.equal(a.estimatedSec, oracleSessionSec(sessionOf(plan, 'A')));
    assert.ok(a.estimatedSec > 2520);
    assert.equal(report.validation.passed, false);
  });

  test('a superset of competing members (a rear-delt fly with a row that trains rear delts) is SUPERSET_COMPETING {session, slots} (C17)', () => {
    const out = generate(P1);
    const plan = structuredClone(out.plan);
    const a = sessionOf(plan, 'A');
    const byId = Object.fromEntries(a.exercises.map((x) => [x.entryId, x]));
    a.exercises = [byId.rdl_bb, byId.hack_squat, byId.cs_row_db, byId.face_pull, byId.chest_press_m, byId.cable_crunch];
    const groups = [null, null, 0, 0, 1, 1];
    const rests = [120, 120, 0, 90, 0, 60];
    a.exercises.forEach((x, i) => {
      x.supersetGroup = groups[i];
      x.restSeconds = rests[i];
    });
    const report = evaluate(out, plan);
    const f = findingsOf(report, 'SUPERSET_COMPETING');
    assert.equal(f.length, 1);
    assert.equal(f[0].severity, 'decision');
    assert.equal(scopeOf(f[0]).session, 'A');
    assert.deepEqual([...scopeOf(f[0]).slots].sort(), [byId.cs_row_db.key, byId.face_pull.key].sort());
    assert.equal(report.validation.passed, false);
  });

  test('the weekly metrics of an edited plan follow fractional counting of its working sets', () => {
    const out = generate(P1);
    const plan = structuredClone(out.plan);
    sessionOf(plan, 'B').exercises = sessionOf(plan, 'B').exercises.filter((x) => x.entryId !== 'lat_pulldown');
    const report = evaluate(out, plan);
    const counted = oracleWeekly(plan);
    for (const m of ['lats', 'biceps', 'upper_back']) assert.equal(metricsSets(report, m), counted.muscles[m].sets, m);
  });
});

describe('applyEdits (DESIGN.md 4.11, 5.4)', () => {
  const editsDoc = (plan, edits) => ({ schema: 'edits/1', planId: 'test-plan', draftHash: `sha256:${'0'.repeat(64)}`, edits });
  const ctxOf = (out) => ({ input: out.input, profile: out.profile, db: out.db, rules: out.rules, taxonomy: out.taxonomy, resolution: out.resolution });

  test('a swap to one of the exercise\'s alternatives replaces that exercise in place', () => {
    const out = generate(P1);
    const a1 = sessionOf(out.plan, 'A').exercises[1];
    assert.equal(a1.entryId, 'hack_squat');
    const edited = fn('applyEdits')(structuredClone(out.plan), editsDoc(out.plan, [{ op: 'swap', slot: a1.key, entryId: 'leg_press' }]), ctxOf(out));
    const a = sessionOf(edited, 'A');
    assert.equal(a.exercises[1].entryId, 'leg_press');
    assert.equal(a.exercises.some((x) => x.entryId === 'hack_squat'), false);
  });

  test('a set change and a move are applied; the moved exercise keeps its key (keys are never renumbered)', () => {
    const out = generate({ ...P1, supersets: 'no' });
    const a = sessionOf(out.plan, 'A');
    const last = a.exercises.at(-1);
    const first = a.exercises[0];
    const edited = fn('applyEdits')(
      structuredClone(out.plan),
      editsDoc(out.plan, [{ op: 'sets', slot: first.key, sets: 3 }, { op: 'move', slot: last.key, toIndex: 0 }]),
      ctxOf(out),
    );
    const ea = sessionOf(edited, 'A');
    assert.equal(ea.exercises[0].key, last.key);
    assert.equal(ea.exercises[0].entryId, last.entryId);
    const moved = ea.exercises.find((x) => x.key === first.key);
    assert.equal(workingSetsOf(moved), 3);
  });

  test('a swap to an entry outside the pool is refused with its safety reason (the beginner\'s deadlift)', () => {
    const out = generate(P1);
    const a0 = sessionOf(out.plan, 'A').exercises[0];
    let edited;
    try {
      edited = fn('applyEdits')(structuredClone(out.plan), editsDoc(out.plan, [{ op: 'swap', slot: a0.key, entryId: 'deadlift_bb' }]), ctxOf(out));
    } catch (error) {
      assert.equal(error?.name, 'EngineError');
      assert.match(`${error.message} ${JSON.stringify(error.details ?? {})}`, /beginner_skill/);
      return;
    }
    assert.equal(edited.sessions.flatMap((s) => s.exercises).some((x) => x.entryId === 'deadlift_bb'), false, 'the unsafe entry is not admitted');
  });

  test('unpair removes a superset: both members become straight sets', () => {
    const out = generate(P1);
    const a = sessionOf(out.plan, 'A');
    const [member, partner] = a.exercises.filter((x) => x.supersetGroup === 0);
    const edited = fn('applyEdits')(structuredClone(out.plan), editsDoc(out.plan, [{ op: 'unpair', slot: member.key }]), ctxOf(out));
    const ea = sessionOf(edited, 'A');
    assert.equal(ea.exercises.find((x) => x.key === member.key).supersetGroup, null);
    assert.equal(ea.exercises.find((x) => x.key === partner.key).supersetGroup, null);
  });
});
