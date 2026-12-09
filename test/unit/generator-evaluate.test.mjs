// evaluatePlan and applyEdits (DESIGN.md 4.11, 5.4 edits/1; generator.md 2.14 route 2, 4.3, test list items 39 and 41),
// with 4.11's revised route-2 rules: pair laid out as 2.10 with 2.8's round rest, unpair and move split by 6c's split
// rule into C16's class range, swaps keep the slot key and a lock only within the lift family, C17's decisions.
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
  draftOf,
  entryOf,
  findingsOf,
  findingsWith,
  fn,
  generate,
  oracleRoundRest,
  oracleSessionSec,
  oracleWeekly,
  rangeOf,
  rulesWith,
  scopeOf,
  sessionOf,
  splitRuleRest,
  workingSetsOf,
  accepted,
} from './generator-harness.test.mjs';

// Persona 1 at 51 minutes: 6.11's 45 plus the 6 minutes of the routine note's ramp sets every one of its sessions
// times (D-062), so the plan is 6.11's as generator-golden recomputes it, each session 360 s longer.
const P1 = { level: 'beginner', goals: ['mass'], days: 3, planType: 'full_body', cap: 51 };
const W = 360;
const timed = (s) => oracleSessionSec(s, undefined, undefined, { warmupSets: false });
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

  test('passes the validator on an ok plan (persona 3; persona 1 with its three floors accepted)', () => {
    const p3 = generate({ level: 'advanced', goals: ['lean'], days: 5, planType: 'balanced', cap: 64, injuries: [{ region: 'knee', severity: 'moderate', tags: ['deep_knee_flexion'] }] });
    assert.equal(p3.plan.status, 'ok');
    assert.equal(evaluate(p3, structuredClone(p3.plan)).validation.passed, true);
    const p1 = generate({ ...P1, acceptedDecisions: ['biceps', 'side_delts', 'triceps'].map((muscle) => accepted('VOLUME_BELOW_FLOOR', { muscle })) });
    assert.equal(p1.plan.status, 'ok');
    const report = evaluate(p1, structuredClone(p1.plan));
    assert.equal(report.validation.passed, true);
    assert.deepEqual(report.validation.blocking, []);
  });

  // The Stage 7 final round (R-06-009) gives persona 1's engine-chosen count a curl beyond it in A; an agreed count of
  // 6, which that rule leaves alone, keeps the six-exercise layout of 6.11 as generator-golden recomputed it before.
  test('ignores the plan\'s own numbers: corrupted weekly sets and session times are recomputed', () => {
    const out = generate({ ...P1, count: 6 });
    const plan = structuredClone(out.plan);
    (plan.weekly.muscles?.chest ?? plan.weekly.chest).sets = 99;
    for (const s of plan.sessions) s.estimatedSec = 1;
    const report = evaluate(out, plan);
    assert.equal(metricsSets(report, 'chest'), 6);
    // D-092 (R-06-031) changed persona 1's sessions (2,520, 2,514 and 2,506 before), recomputed by hand in generator-golden.
    assert.deepEqual(report.sessions.map((s) => s.estimatedSec), [2506 + W, 2520 + W, 2513 + W], 'persona 1 as generator-golden recomputes 6.11');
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
    assert.equal(a.estimatedSec, timed(sessionOf(plan, 'A')));
    assert.ok(a.estimatedSec > 2520 + W);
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

  // D-091 at build time (generator.md 2.7, 6.8): the swap keeps the slot, so the beginner's knee anchor stays a main
  // lift on a linear track: the leg press there is linear 8 (fixed), RIR 2-3, rest 150, as the build prescribes a leg
  // press anchor; the same entry in a rotation slot would be double 8-12. A rotation slot's swap stays double.
  test('a beginner\'s anchor swapped for another compound stays a linear main lift (D-091); a rotation slot\'s swap stays double', () => {
    const out = generate(P1);
    const a1 = sessionOf(out.plan, 'A').exercises[1];
    assert.deepEqual([a1.entryId, a1.slot?.type, a1.slot?.anchor, a1.scheme], ['hack_squat', 'anchor', 'knee', 'linear']);
    const edited = fn('applyEdits')(structuredClone(out.plan), editsDoc(out.plan, [{ op: 'swap', slot: a1.key, entryId: 'leg_press' }]), ctxOf(out));
    const x = sessionOf(edited, 'A').exercises.find((y) => y.key === a1.key);
    assert.deepEqual([x.entryId, x.scheme, rangeOf(x.repRange), rangeOf(x.rir), x.restDefault], ['leg_press', 'linear', [8, 8], [2, 3], 150]);
    const rotation = sessionOf(out.plan, 'A').exercises.find((y) => y.slot?.type === 'rotation' && y.entryId === 'face_pull');
    assert.deepEqual([rotation?.slot.muscle, rotation?.alternatives[0]], ['rear_delts', 'rear_fly_db']);
    const swapped = fn('applyEdits')(structuredClone(out.plan), editsDoc(out.plan, [{ op: 'swap', slot: rotation.key, entryId: 'rear_fly_db' }]), ctxOf(out));
    const y = sessionOf(swapped, 'A').exercises.find((z) => z.key === rotation.key);
    assert.deepEqual([y.entryId, y.scheme], ['rear_fly_db', 'double']);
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

// DESIGN.md 4.11 applyEdits as revised (8.1 changes 95 and 96, 16.4 #18; 6c's split rule; generator.md 2.8, 2.10, 2.14).
describe('applyEdits: unpair and move split a pair by the split rule (DESIGN.md 6c, 8.1 change 95)', () => {
  const editsDoc = (edits) => ({ schema: 'edits/1', planId: 'test-plan', draftHash: `sha256:${'0'.repeat(64)}`, edits });
  const ctxOf = (out) => ({ input: out.input, profile: out.profile, db: out.db, rules: out.rules, taxonomy: out.taxonomy, resolution: out.resolution });
  const apply = (out, plan, edits) => fn('applyEdits')(structuredClone(plan), editsDoc(edits), ctxOf(out));
  // An agreed count of 6 (the Stage 7 final round's floor beyond the engine-chosen count, R-06-009, leaves an agreed
  // count alone) keeps the six-exercise layout of 6.11 these edits read, whose pairs are A's press with the row and the
  // face pull with the cable crunch.
  const P1_OK = { ...P1, count: 6, acceptedDecisions: ['biceps', 'side_delts', 'triceps'].map((muscle) => accepted('VOLUME_BELOW_FLOOR', { muscle })) };
  const rows = (s) => s.exercises.map((x) => [x.key, x.entryId, x.restSeconds, x.supersetGroup]);

  // D-091 changed the pair's members and times (8-12 double and a round rest of 60 before): the press and the row are
  // linear at 8 fixed reps (39 s a set) at the low 120 s of time mode 4, so their round rest is 65 s.
  test('unpairing persona 1\'s A pair 0 gives each member the plan\'s straight-set rest snapped into compound [120, 180]: 0 -> 120 and the round rest 65 -> 120', () => {
    // 6.11 A as generator-golden recomputes it: SS0 = A2 chest press 3 x 8 (rest 0) + A3 chest-supported row 3 x 8
    // (round rest snap(max(60, 120 - 54, 120 - 54)) = 65); SS1 = A4 face pull + A5 cable crunch. Unpaired, the press is
    // 90 + 3 x 39 + 2 x 120 = 447 s and the row 60 + 3 x 39 + 2 x 120 = 417 s instead of the pair's 90 + 60 + 3 x 54 +
    // 3 x 39 + 2 x 65 = 559: A = 2,506 - 559 + 447 + 417 = 2,811 s plus the 360 s of described ramp sets, over its 2,880 s
    // budget, so the edited session is CAP_TOO_SHORT {session: A} and the edited plan infeasible until the edit is undone
    // or the cap raised.
    const out = generate(P1_OK);
    const a = sessionOf(out.plan, 'A');
    assert.deepEqual(rows(a).slice(2, 4), [['A2', 'chest_press_m', 0, 0], ['A3', 'cs_row_db', 65, 0]], '6.11 as the golden test recomputes it');
    const edited = apply(out, out.plan, [{ op: 'unpair', slot: 'A3' }]);
    const ea = sessionOf(edited, 'A');
    assert.deepEqual(rows(ea), [
      ['A0', 'rdl_bb', 120, null],
      ['A1', 'hack_squat', 150, null],
      ['A2', 'chest_press_m', 120, null],
      ['A3', 'cs_row_db', 120, null],
      ['A4', 'face_pull', 0, 0],
      ['A5', 'cable_crunch', 60, 0],
    ], 'keys and order kept; the remaining pair renumbered from 0 (2.10 step 2)');
    for (const x of ea.exercises.slice(2, 4)) assert.equal(x.restSeconds, splitRuleRest({ ...x, restSeconds: rows(a).find((r) => r[0] === x.key)[2] }, entryOf(x.entryId)), x.key);
    assert.equal(ea.estimatedSec, 2811 + W);
    assert.equal(ea.estimatedSec, timed(ea));
    assert.deepEqual(findingsOf(edited, 'CAP_TOO_SHORT').map((f) => [scopeOf(f), f.severity]), [[{ session: 'A' }, 'decision']]);
    assert.equal(edited.status, 'infeasible');
    const report = evaluate(out, edited);
    assert.equal(report.validation.passed, false);
    assert.ok(report.validation.blocking.some((b) => String(b).includes('CAP_TOO_SHORT')), JSON.stringify(report.validation.blocking));
  });

  test('unpairing an isolation and a trunk member snaps into isolation [60, 120]: the face pull\'s 0 -> 60, the crunch keeps 60', () => {
    // Straight, the face pull is 60 + 4 x 63 + 3 x 60 = 492 s and the crunch 60 + 4 x 52.5 + 3 x 60 = 450 s against the
    // pair's 822: A = 2,506 - 822 + 942 = 2,626 s (2,520 before D-091 made A's anchors linear), plus the 360 s of
    // described ramp sets.
    const out = generate(P1_OK);
    const edited = apply(out, out.plan, [{ op: 'unpair', slot: 'A4' }]);
    const ea = sessionOf(edited, 'A');
    assert.deepEqual(rows(ea).slice(4), [['A4', 'face_pull', 60, null], ['A5', 'cable_crunch', 60, null]]);
    assert.deepEqual(rows(ea).slice(2, 4), [['A2', 'chest_press_m', 0, 0], ['A3', 'cs_row_db', 65, 0]], 'the other pair is untouched');
    assert.equal(ea.estimatedSec, 2626 + W);
    assert.equal(ea.estimatedSec, timed(ea));
  });

  test('moving a superset member out of place splits its pair by the split rule; every key is kept', () => {
    const out = generate(P1_OK);
    const edited = apply(out, out.plan, [{ op: 'move', slot: 'A3', toIndex: 0 }]);
    const ea = sessionOf(edited, 'A');
    // A0 and A1 keep the plan's rests: the barbell RDL at its low 120 s, the hack squat at the 150 s the relax pass
    // restored (D-091; 150 and 120 before).
    assert.deepEqual(rows(ea), [
      ['A3', 'cs_row_db', 120, null],
      ['A0', 'rdl_bb', 120, null],
      ['A1', 'hack_squat', 150, null],
      ['A2', 'chest_press_m', 120, null],
      ['A4', 'face_pull', 0, 0],
      ['A5', 'cable_crunch', 60, 0],
    ]);
    assert.equal(ea.estimatedSec, timed(ea));
  });

  test('the assembled draft of an unpaired plan records every rest and pair as the plan\'s (restSource and supersetSource plan)', () => {
    const out = generate({ ...P1_OK, cap: 50 });
    const pair = sessionOf(out.plan, 'A').exercises.find((x) => x.supersetGroup !== null);
    const plan = pair ? apply(out, out.plan, [{ op: 'unpair', slot: pair.key }]) : out.plan;
    const draft = draftOf({ ...out, plan });
    for (const s of draft.prescription.sessions) {
      for (const slot of s.slots) assert.deepEqual([slot.restSource, slot.supersetSource], ['plan', 'plan'], `${s.key} ${slot.key}`);
    }
  });
});

describe('applyEdits: pair (DESIGN.md 4.11; generator.md 2.8, 2.10, 2.14 route 2; C17)', () => {
  const editsDoc = (edits) => ({ schema: 'edits/1', planId: 'test-plan', draftHash: `sha256:${'0'.repeat(64)}`, edits });
  const ctxOf = (out) => ({ input: out.input, profile: out.profile, db: out.db, rules: out.rules, taxonomy: out.taxonomy, resolution: out.resolution });
  const apply = (out, plan, edits) => fn('applyEdits')(structuredClone(plan), editsDoc(edits), ctxOf(out));
  const LONG = { ...P1, cap: 90 };

  /** The 2.10 layout of a route-2 pair of two straight exercises of `session`, with 2.8's round rest. */
  function expectedPair(session, keyA, keyB) {
    const xs = session.exercises;
    const a = xs.find((x) => x.key === keyA);
    const b = xs.find((x) => x.key === keyB);
    const [first, last] = workingSetsOf(b) < workingSetsOf(a) ? [b, a] : [a, b];
    const at = Math.min(xs.indexOf(a), xs.indexOf(b));
    const rest = xs.filter((x) => x !== a && x !== b).map((x) => x.key);
    const order = [...rest.slice(0, at), first.key, last.key, ...rest.slice(at)];
    return { order, first: first.key, last: last.key, roundRest: oracleRoundRest(first, last) };
  }

  test('a pair of two straight exercises is laid out as the generator\'s: adjacent at the earlier member\'s place, fewer sets first at rest 0, the other with 2.8\'s round rest', () => {
    const out = generate(LONG);
    const a = sessionOf(out.plan, 'A');
    assert.ok(a.exercises.every((x) => x.supersetGroup === null), 'a 90-minute cap keeps persona 1 in straight sets (relax)');
    const fp = a.exercises.find((x) => x.entryId === 'face_pull');
    const cc = a.exercises.find((x) => x.entryId === 'cable_crunch');
    assert.ok(fp && cc, 'A holds the rear-delt and abs rotation slots (6.5 row 1)');
    const want = expectedPair(a, fp.key, cc.key);
    const edited = apply(out, out.plan, [{ op: 'pair', slots: [fp.key, cc.key] }]);
    const ea = sessionOf(edited, 'A');
    assert.deepEqual(ea.exercises.map((x) => x.key), want.order);
    const byKey = Object.fromEntries(ea.exercises.map((x) => [x.key, x]));
    assert.deepEqual([byKey[want.first].supersetGroup, byKey[want.last].supersetGroup], [0, 0], 'the only pair of A is group 0');
    assert.deepEqual([byKey[want.first].restSeconds, byKey[want.last].restSeconds], [0, want.roundRest]);
    assert.ok(workingSetsOf(byKey[want.first]) <= workingSetsOf(byKey[want.last]));
    assert.equal(ea.estimatedSec, timed(ea), 'timed by 2.8\'s pair formula');
    assert.ok(ea.estimatedSec < a.estimatedSec, 'a superset saves time');
    for (const code of ['SUPERSET_COMPETING', 'SUPERSET_HEAVY', 'SUPERSET_DECLINED']) assert.equal(findingsOf(edited, code).length, 0, `a compatible pair raises no ${code}`);
    // Unpaired again, each member takes the split rule's straight-set rest (6c).
    const back = sessionOf(apply(out, edited, [{ op: 'unpair', slot: want.first }]), 'A');
    for (const key of [want.first, want.last]) {
      const x = back.exercises.find((y) => y.key === key);
      assert.equal(x.supersetGroup, null, key);
      assert.equal(x.restSeconds, splitRuleRest(byKey[key], entryOf(byKey[key].entryId)), `${key}: ${byKey[key].restSeconds} -> its class range`);
    }
  });

  test('pairing a database-main barbell lift is SUPERSET_HEAVY {session, slots} (a decision; C17\'s safety conditions, 8.1 change 78)', () => {
    // The must-included barbell bench takes A's push anchor (2.4 step 4; a beginner's database-main lift: linear 8).
    const out = generate({ ...LONG, mustInclude: ['bench_bb'] });
    const a = sessionOf(out.plan, 'A');
    const bench = a.exercises.find((x) => x.entryId === 'bench_bb');
    const row = a.exercises.find((x) => x.slot?.anchor === 'pull');
    assert.ok(bench && row, 'A holds the bench and a pull anchor');
    const edited = apply(out, out.plan, [{ op: 'pair', slots: [bench.key, row.key] }]);
    const ea = sessionOf(edited, 'A');
    const slots = ea.exercises.filter((x) => x.supersetGroup !== null).map((x) => x.key);
    const heavy = findingsOf(edited, 'SUPERSET_HEAVY');
    assert.deepEqual(heavy.map((f) => [scopeOf(f), f.severity, f.accepted]), [[{ session: 'A', slots }, 'decision', false]]);
    assert.notEqual(edited.status, 'ok');
    const report = evaluate(out, edited);
    assert.deepEqual(findingsOf(report, 'SUPERSET_HEAVY').map((f) => scopeOf(f)), [{ session: 'A', slots }], 'evaluatePlan reports it too');
    // The user's scoped decision relaxes exactly it.
    const kept = generate({ ...LONG, mustInclude: ['bench_bb'], acceptedDecisions: [accepted('SUPERSET_HEAVY', { session: 'A', slots }, 'keep')] });
    const keptEdit = apply(kept, kept.plan, [{ op: 'pair', slots: [bench.key, row.key] }]);
    assert.deepEqual(findingsOf(keptEdit, 'SUPERSET_HEAVY').map((f) => f.accepted), [true]);
  });

  test('a pair under a declined superset preference is SUPERSET_DECLINED {session, slots} (C17)', () => {
    const out = generate({ ...LONG, supersets: 'no' });
    const a = sessionOf(out.plan, 'A');
    const fp = a.exercises.find((x) => x.entryId === 'face_pull');
    const cc = a.exercises.find((x) => x.entryId === 'cable_crunch');
    const edited = apply(out, out.plan, [{ op: 'pair', slots: [fp.key, cc.key] }]);
    const slots = sessionOf(edited, 'A').exercises.filter((x) => x.supersetGroup !== null).map((x) => x.key);
    assert.deepEqual(findingsOf(edited, 'SUPERSET_DECLINED').map((f) => [scopeOf(f), f.severity]), [[{ session: 'A', slots }, 'decision']]);
    assert.equal(findingsOf(edited, 'SUPERSET_HEAVY').length, 0);
  });
});

describe('applyEdits: swaps keep the slot key; a locked lift keeps its lock only within its lift family (DESIGN.md 4.11)', () => {
  const editsDoc = (edits) => ({ schema: 'edits/1', planId: 'test-plan', draftHash: `sha256:${'0'.repeat(64)}`, edits });
  const ctxOf = (out) => ({ input: out.input, profile: out.profile, db: out.db, rules: out.rules, taxonomy: out.taxonomy, resolution: out.resolution });
  const apply = (out, plan, edits) => fn('applyEdits')(structuredClone(plan), editsDoc(edits), ctxOf(out));
  // generator.md 6.8 / structure test: an intermediate strength plan locks the barbell bench in A and C (top_backoff).
  const STRENGTH = { level: 'intermediate', goals: ['strength'], days: 3, planType: 'full_body', cap: 90 };
  const benchOf = (plan) => sessionOf(plan, 'A').exercises.find((x) => x.entryId === 'bench_bb');
  const rx = (x) => ({ scheme: x.scheme, reps: rangeOf(x.repRange), rir: rangeOf(x.rir), rest: x.restDefault });

  test('a strength main lift swapped for an entry of its lift family stays locked: the close-grip bench, an accessory, gets 2.7\'s strengthMain double row (6-10, RIR 1-2, rest 180)', () => {
    const out = generate(STRENGTH);
    const bench = benchOf(out.plan);
    assert.equal(bench.scheme, 'top_backoff');
    const edited = apply(out, out.plan, [{ op: 'swap', slot: bench.key, entryId: 'close_grip_bench' }]);
    const x = sessionOf(edited, 'A').exercises.find((y) => y.key === bench.key);
    assert.equal(x.entryId, 'close_grip_bench', 'the swap keeps the slot key (no slot of a draft is in Hevy yet)');
    assert.deepEqual(rx(x), { scheme: 'double', reps: [6, 10], rir: [1, 2], rest: 180 });
    assert.ok(x.restSeconds >= 120 && x.restSeconds <= 180, `rest ${x.restSeconds} inside compound, C16's class for a double track`);
  });

  test('swapped for an entry of another family it becomes an unlocked anchor: the incline press is double 6-10 with the compound rest 150', () => {
    const out = generate(STRENGTH);
    const bench = benchOf(out.plan);
    const edited = apply(out, out.plan, [{ op: 'swap', slot: bench.key, entryId: 'incline_db' }]);
    const x = sessionOf(edited, 'A').exercises.find((y) => y.key === bench.key);
    assert.equal(x.entryId, 'incline_db');
    assert.deepEqual(rx(x), { scheme: 'double', reps: [6, 10], rir: [1, 2], rest: 150 });
  });

  test('a strengthMain slot on a double track that leaves a pair takes the compound class, also under a tuned compound range (C16, 8.1 change 95)', () => {
    // Rules with compound [120, 150] and rx.doubleCompound.strengthMainRestSec [150, 150] (the loader requires the
    // strengthMain double rest inside compound, 4.8). The locked close-grip bench (4 sets, rest 150) paired with A's
    // row (2.8: R = snap(max(60, 150 - 54, 150 - 54)) = 95 when the row rests 150) and unpaired again rests in
    // [120, 150], never heavyStrength's 180.
    const rules = rulesWith({
      'rest.ranges': { compound: [120, 150], heavyStrength: [180, 300], isolation: [60, 120] },
      'rx.doubleCompound': { ...RULES.get('rx.doubleCompound'), strengthMainRestSec: [150, 150] },
    });
    const out = generate(STRENGTH, { rules });
    const bench = benchOf(out.plan);
    const swapped = apply(out, out.plan, [{ op: 'swap', slot: bench.key, entryId: 'close_grip_bench' }]);
    const cg = sessionOf(swapped, 'A').exercises.find((y) => y.key === bench.key);
    assert.equal(cg.restDefault, 150);
    const row = sessionOf(swapped, 'A').exercises.find((y) => y.slot?.anchor === 'pull');
    const paired = apply(out, swapped, [{ op: 'pair', slots: [cg.key, row.key] }]);
    assert.equal(sessionOf(paired, 'A').exercises.find((y) => y.key === cg.key).supersetGroup, 0);
    const split = apply(out, paired, [{ op: 'unpair', slot: cg.key }]);
    for (const key of [cg.key, row.key]) {
      const x = sessionOf(split, 'A').exercises.find((y) => y.key === key);
      assert.ok(x.restSeconds >= 120 && x.restSeconds <= 150, `${key} ${x.entryId}: rest ${x.restSeconds} inside the tuned compound range`);
    }
  });
});
