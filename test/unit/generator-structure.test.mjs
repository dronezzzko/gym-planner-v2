// The structure G3 (generator.md 2.4, 6.5, test list items 5, 6 and 25; DESIGN.md 8.7, 8.8): full-body anchors and
// their alternation, the rotation demands placed by the exact solver and the smallest count, strength and
// performance-focus locks (a focus lift of an anchor's second pattern group included), and must-include placement with
// MUST_INCLUDE_OVER_COUNT (2.6, DESIGN.md C6). Read through generatePlan's sessions (generator.md 4.2: each
// exercise's slot {type, anchor} or {type, muscle}); a long cap keeps the fit-the-minimum step from dropping anything,
// since the structure is built before allocation.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { KEY_NAMES } from '../../engine/plan/select.mjs';
import { FIXTURE_ENTRIES, RULES, accepted, entryOf, findingsOf, fn, generate, generateShipped, makeDb, rangeOf, scopeOf, seededShuffle, sessionOf, shippedContext, toyEntry, weeklyOf, workingSetsOf } from './generator-harness.test.mjs';

const BEGINNER_FB = (days, extra = {}) => ({ level: 'beginner', goals: ['mass'], days, planType: 'full_body', cap: 90, ...extra });

/** Anchor slot -> entry; a locked or pinned anchor keeps its `slot.anchor` whatever its slot type. */
function anchorsOf(session) {
  const out = {};
  for (const x of session.exercises) if (typeof x.slot?.anchor === 'string') out[x.slot.anchor] = x.entryId;
  return out;
}
/**
 * {muscle: [session keys]} over the rotation slots the solver places (generator.md 2.4 step 8). A floor's exercise
 * beyond the engine-chosen count (allocate.mjs `openBeyondCount`, R-06-009) is a rotation slot the fill placed, marked
 * `reason: 'floor'`, and is left out here; `floorsOf` lists those.
 */
function rotationOf(plan) {
  const out = {};
  for (const s of plan.sessions) {
    for (const x of s.exercises) {
      if (x.slot?.type !== 'rotation' || x.slot.reason === 'floor') continue;
      (out[x.slot.muscle] ??= []).push(s.key);
    }
  }
  for (const k of Object.keys(out)) out[k].sort();
  return out;
}
const patternOf = (entryId) => entryOf(entryId).movementPattern;
/** [session key, muscle, entry] of each floor's exercise beyond the engine-chosen count (R-06-009). */
const floorsOf = (plan) => plan.sessions.flatMap((s) => s.exercises.filter((x) => x.slot?.reason === 'floor').map((x) => [s.key, x.slot.muscle, x.entryId]));
/** The largest number of the solver's slots (anchor, rotation, pinned; no floor exercise) in a session. */
const structureCountOf = (plan) => Math.max(...plan.sessions.map((s) => s.exercises.filter((x) => ['anchor', 'rotation', 'pinned'].includes(x.slot?.type) && x.slot.reason !== 'floor').length));

describe('generator.md 6.5: structure and the smallest count, beginner, full body', () => {
  test('three sessions: anchors A and C hack squat, barbell RDL, chest press, chest-supported row; B leg press, dumbbell RDL, dumbbell press, pulldown', () => {
    const plan = generate({ ...BEGINNER_FB(3), cap: 45, supersets: 'if_needed' }).plan;
    const a = { knee: 'hack_squat', hip: 'rdl_bb', push: 'chest_press_m', pull: 'cs_row_db' };
    assert.deepEqual(anchorsOf(sessionOf(plan, 'A')), a);
    assert.deepEqual(anchorsOf(sessionOf(plan, 'B')), { knee: 'leg_press', hip: 'rdl_db', push: 'ohp_db', pull: 'lat_pulldown' });
    assert.deepEqual(anchorsOf(sessionOf(plan, 'C')), a);
  });

  // R-06-009 (the lead's Stage 7 rule: a floor short for want of a slot while a session has the time takes the
  // exercise before a decision) changed this test, which read "smallest count 6": the structure is still 6, and at 90
  // minutes biceps, whose only exercises (the rows and the pulldown) stop at upper back's ceiling, take a curl beyond
  // the beginner's count of 6 in A, so the plan's smallest count is 7 (AUTO_COUNT_RAISED).
  test('three sessions: rotation rear delts A; calves B, C; abs A, B; side delts C; structure 6, and the biceps floor\'s curl in A makes the smallest count 7', () => {
    const plan = generate(BEGINNER_FB(3)).plan;
    assert.deepEqual(rotationOf(plan), { rear_delts: ['A'], calves: ['B', 'C'], abs: ['A', 'B'], side_delts: ['C'] });
    assert.equal(structureCountOf(plan), 6);
    assert.deepEqual(floorsOf(plan), [['A', 'biceps', 'curl_db']]);
    assert.equal(plan.exerciseCount.smallestCount, 7);
    assert.deepEqual(plan.split.alternation, { push: true, pull: true });
  });

  test('four sessions: A and C horizontal, B and D vertical; rotation rear delts B; calves A C D; abs A B C; chest D; side delts A; smallest 7', () => {
    const plan = generate(BEGINNER_FB(4)).plan;
    for (const [key, h] of [['A', true], ['B', false], ['C', true], ['D', false]]) {
      const anchors = anchorsOf(sessionOf(plan, key));
      assert.equal(patternOf(anchors.push), h ? 'push_horizontal' : 'push_vertical', `${key} push`);
      assert.equal(patternOf(anchors.pull), h ? 'pull_horizontal' : 'pull_vertical', `${key} pull`);
    }
    assert.deepEqual(rotationOf(plan), { rear_delts: ['B'], calves: ['A', 'C', 'D'], abs: ['A', 'B', 'C'], chest: ['D'], side_delts: ['A'] });
    assert.equal(plan.exerciseCount.smallestCount, 7);
    assert.equal(findingsOf(plan, 'AUTO_COUNT_RAISED').length, 1, 'beginners allow 6, the structure needs 7');
  });

  // R-06-009 as above ("smallest 8" before): the structure is 8, and the biceps floor takes a curl beyond it in B.
  test('two sessions: A horizontal, B vertical; rotation rear delts B; calves A B; abs A B; chest B; side delts A; structure 8, the biceps floor\'s curl in B makes 9', () => {
    const plan = generate(BEGINNER_FB(2)).plan;
    assert.equal(patternOf(anchorsOf(sessionOf(plan, 'A')).push), 'push_horizontal');
    assert.equal(patternOf(anchorsOf(sessionOf(plan, 'B')).push), 'push_vertical');
    assert.deepEqual(rotationOf(plan), { rear_delts: ['B'], calves: ['A', 'B'], abs: ['A', 'B'], chest: ['B'], side_delts: ['A'] });
    assert.equal(structureCountOf(plan), 8);
    assert.deepEqual(floorsOf(plan), [['B', 'biceps', 'curl_db']]);
    assert.equal(plan.exerciseCount.smallestCount, 9);
  });

  // R-06-009 as above ("smallest 8" before): one session a week holds every floor's work, so with 90 minutes the
  // glutes (the anchors train them indirectly), biceps and quads (the hack squat at its maximum of 4 sets) take an
  // exercise each beyond the structure's 8, while it has the time; the plan's smallest count is 11.
  test('one session: the four anchors of A, plus rear delts, calves, abs and side delts; structure 8, three floors\' exercises make 11', () => {
    const plan = generate(BEGINNER_FB(1)).plan;
    assert.deepEqual(anchorsOf(sessionOf(plan, 'A')), { knee: 'hack_squat', hip: 'rdl_bb', push: 'chest_press_m', pull: 'cs_row_db' });
    assert.deepEqual(rotationOf(plan), { rear_delts: ['A'], calves: ['A'], abs: ['A'], side_delts: ['A'] });
    assert.equal(structureCountOf(plan), 8);
    assert.deepEqual(floorsOf(plan).map(([, m]) => m).sort(), ['biceps', 'glutes', 'quads']);
    assert.equal(plan.exerciseCount.smallestCount, 11);
  });

  test('three sessions with a moderate shoulder (no overhead press): every push horizontal, side delts in A and C, smallest 7', () => {
    const plan = generate(BEGINNER_FB(3, { injuries: [{ region: 'shoulder', severity: 'moderate', tags: ['overhead_press'] }] })).plan;
    for (const s of plan.sessions) assert.equal(patternOf(anchorsOf(s).push), 'push_horizontal', s.key);
    // Solver by hand (2.4 step 7): rear delts A; calves B C; abs A B; side delts {A, C} at K = 7.
    assert.deepEqual(rotationOf(plan), { rear_delts: ['A'], calves: ['B', 'C'], abs: ['A', 'B'], side_delts: ['A', 'C'] });
    assert.equal(plan.exerciseCount.smallestCount, 7);
  });

  test('three sessions with calves opted out: rear delts A; abs B, C; side delts A; no calf slot; smallest 6', () => {
    const plan = generate(BEGINNER_FB(3, { optOuts: ['calves'] })).plan;
    assert.deepEqual(rotationOf(plan), { rear_delts: ['A'], abs: ['B', 'C'], side_delts: ['A'] });
    assert.equal(plan.exerciseCount.smallestCount, 6);
    assert.equal(weeklyOf(plan, 'calves').class, 'excluded');
  });

  test('every full-body session holds a knee, a hip, a push and a pull anchor of the slot patterns (8.8)', () => {
    for (const days of [1, 2, 3, 4, 5, 6, 7]) {
      const plan = generate(BEGINNER_FB(days)).plan;
      for (const s of plan.sessions) {
        const a = anchorsOf(s);
        assert.deepEqual(Object.keys(a).sort(), ['hip', 'knee', 'pull', 'push'], `${days} days, ${s.key}`);
        assert.ok(['squat', 'single_leg'].includes(patternOf(a.knee)), `${s.key} knee`);
        assert.ok(['hinge', 'bridge'].includes(patternOf(a.hip)), `${s.key} hip`);
      }
    }
  });
});

describe('locks (generator.md 2.4 step 3, 2.7; 6.8)', () => {
  test('strength, intermediate, 3 full-body days: squat A B, deadlift C (not beside a heavy squat), bench A C, overhead press B', () => {
    const plan = generate({ level: 'intermediate', goals: ['strength'], days: 3, planType: 'full_body', cap: 90 }).plan;
    const where = (id) => plan.sessions.filter((s) => s.exercises.some((x) => x.entryId === id && x.scheme === 'top_backoff')).map((s) => s.key);
    assert.deepEqual(where('squat_bb'), ['A', 'B']);
    assert.deepEqual(where('deadlift_bb'), ['C']);
    assert.deepEqual(where('bench_bb'), ['A', 'C']);
    assert.deepEqual(where('ohp_bb'), ['B']);
    for (const s of plan.sessions) {
      for (const x of s.exercises.filter((y) => ['squat_bb', 'deadlift_bb', 'bench_bb', 'ohp_bb'].includes(y.entryId))) {
        assert.equal(x.scheme, 'top_backoff', `${s.key} ${x.entryId}`);
        assert.equal(workingSetsOf(x), 4, `${s.key} ${x.entryId}: sets.main for an intermediate, fixed`);
        assert.deepEqual(rangeOf(x.repRange), [3, 5]);
        assert.deepEqual(rangeOf(x.backoff.repRange ?? x.backoff), [5, 6]);
        assert.deepEqual(rangeOf(x.rir), [1, 2]);
        assert.deepEqual(rangeOf(x.backoff.rir), [2, 3]);
        assert.equal(x.restSeconds, 180);
      }
    }
  });

  test('strength, beginner: the squat is locked twice at linear 5 x 3 sets (RIR 2-3, rest 180); no deadlift lock without a pool deadlift', () => {
    const plan = generate({ level: 'beginner', goals: ['strength'], days: 3, planType: 'full_body', cap: 90 }).plan;
    const squats = plan.sessions.flatMap((s) => s.exercises.filter((x) => x.entryId === 'squat_bb').map((x) => ({ ...x, s: s.key })));
    assert.deepEqual(squats.map((x) => x.s), ['A', 'B']);
    for (const x of squats) {
      assert.equal(x.scheme, 'linear');
      assert.deepEqual(rangeOf(x.repRange), [5, 5]);
      assert.equal(workingSetsOf(x), 3);
      assert.deepEqual(rangeOf(x.rir), [2, 3]);
      assert.equal(x.restDefault, 180);
    }
    assert.equal(plan.sessions.flatMap((s) => s.exercises).some((x) => x.entryId === 'deadlift_bb'), false);
  });

  test('performance focus on the bench, 3 full-body days: heavy A, volume B, close-grip variant C; every push anchor horizontal', () => {
    const plan = generate({ level: 'intermediate', goals: ['mass'], days: 3, planType: 'full_body', cap: 90, focus: { kind: 'performance', entryId: 'bench_bb' } }).plan;
    const push = plan.sessions.map((s) => s.exercises.find((x) => x.slot?.anchor === 'push'));
    assert.deepEqual(push.map((x) => x.entryId), ['bench_bb', 'bench_bb', 'close_grip_bench']);
    assert.deepEqual(push.map((x) => x.scheme), ['top_backoff', 'double', 'double']);
    assert.equal(workingSetsOf(push[0]), 4);
    assert.ok(workingSetsOf(push[1]) >= 3, 'the volume exposure starts at sets.perfVolumeStart (3)');
    assert.equal(push[0].restSeconds, 180);
    assert.equal(weeklyOf(plan, 'chest').class, 'focus');
    assert.equal(weeklyOf(plan, 'triceps').class, 'assist');
    assert.equal(findingsOf(plan, 'FOCUS_LIMITED').length, 0);
  });

  test('6.8: the performance focus\'s volume exposure is double 6-10 at the compound rest 150 / 120, its heavy exposure top set and back-off at 180', () => {
    const plan = generate({ level: 'intermediate', goals: ['mass'], days: 3, planType: 'full_body', cap: 90, focus: { kind: 'performance', entryId: 'bench_bb' } }).plan;
    const push = plan.sessions.map((s) => s.exercises.find((x) => x.slot?.anchor === 'push'));
    assert.deepEqual([push[0].scheme, push[0].restDefault], ['top_backoff', 180]);
    assert.deepEqual([push[1].entryId, push[1].scheme, rangeOf(push[1].repRange), rangeOf(push[1].rir), push[1].restDefault, push[1].restLow], ['bench_bb', 'double', [6, 10], [1, 2], 150, 120]);
  });

  test('a performance focus on a lift of the hip anchor\'s second group (the barbell hip thrust, pattern bridge) still locks the hip anchors: heavy A, volume B (2.4 steps 1 and 3)', () => {
    // The hip anchor accepts [hinge], then [bridge]; the focus lift's lock takes the anchors of its pattern whatever
    // group order the slot has. The hip thrust is an accessory, so its heavy exposure is 2.7's "double, strengthMain on
    // an entry top_backoff does not take" row (reps and RIR as compound: 6-10, 1-2; rest 180 / 180) at sets.main 4,
    // and its volume exposure the double compound row at rest 150 / 120.
    const plan = generate({ level: 'intermediate', goals: ['mass'], days: 3, planType: 'full_body', cap: 90, focus: { kind: 'performance', entryId: 'hip_thrust_bb' } }).plan;
    const hip = plan.sessions.map((s) => s.exercises.find((x) => x.slot?.anchor === 'hip'));
    assert.deepEqual(hip.slice(0, 2).map((x) => x.entryId), ['hip_thrust_bb', 'hip_thrust_bb'], 'two exposures of the focus lift (perf.exposuresPerWeek 2)');
    assert.deepEqual([hip[0].scheme, rangeOf(hip[0].repRange), rangeOf(hip[0].rir), hip[0].restDefault, hip[0].restLow, workingSetsOf(hip[0])], ['double', [6, 10], [1, 2], 180, 180, 4]);
    assert.deepEqual([hip[1].scheme, rangeOf(hip[1].repRange), hip[1].restDefault, hip[1].restLow], ['double', [6, 10], 150, 120]);
    assert.equal(sessionOf(plan, 'A').exercises[0].entryId, 'hip_thrust_bb', 'the heavy exposure opens its session (order class 0)');
    for (const x of hip.slice(0, 2)) assert.equal(x.supersetGroup, null, 'performance-focus exercises are never paired (2.9)');
    assert.equal(findingsOf(plan, 'FOCUS_LIMITED').length, 0);
    assert.equal(findingsOf(plan, 'FOCUS_UNAVAILABLE').length, 0);
    assert.deepEqual([weeklyOf(plan, 'glutes').class, weeklyOf(plan, 'glutes').target], ['focus', 17.5]);
  });

  // R-06-047 (Stage 7 final round) changed this test, which counted every FOCUS_LIMITED: a performance focus is now
  // judged against the plan without it, so the volume form (scope {muscle}) may stand beside the practice form.
  test('a performance focus with a single exposure (push/pull/legs, 3 days) is FOCUS_LIMITED (trade-off)', () => {
    const plan = generate({ level: 'intermediate', goals: ['mass'], days: 3, planType: 'push_pull_legs', cap: 90, focus: { kind: 'performance', entryId: 'bench_bb' } }).plan;
    const f = findingsOf(plan, 'FOCUS_LIMITED').filter((x) => scopeOf(x).entryId !== undefined);
    assert.equal(f.length, 1);
    assert.equal(f[0].severity, 'tradeoff');
  });

  test('a performance focus on a lift the pool removed is FOCUS_UNAVAILABLE (decision)', () => {
    const plan = generate({
      level: 'intermediate',
      goals: ['mass'],
      days: 3,
      planType: 'full_body',
      cap: 90,
      focus: { kind: 'performance', entryId: 'ohp_bb' },
      injuries: [{ region: 'shoulder', severity: 'moderate', tags: ['overhead_press'] }],
    }).plan;
    const f = findingsOf(plan, 'FOCUS_UNAVAILABLE');
    assert.equal(f.length, 1);
    assert.equal(f[0].severity, 'decision');
  });
});

describe('must-include placement (generator.md 2.4 step 4)', () => {
  test('a pool must-include takes the first unlocked anchor that accepts its pattern: the goblet squat becomes A\'s knee anchor', () => {
    const plan = generate(BEGINNER_FB(3, { mustInclude: ['goblet_squat'] })).plan;
    const a = sessionOf(plan, 'A').exercises.find((x) => x.slot?.anchor === 'knee' || x.entryId === 'goblet_squat');
    assert.equal(a.entryId, 'goblet_squat');
  });

  test('a must-include of an isolation pattern gets an extra pinned slot in the first session that allows it', () => {
    const plan = generate(BEGINNER_FB(3, { mustInclude: ['curl_db'] })).plan;
    const curls = plan.sessions.filter((s) => s.exercises.some((x) => x.entryId === 'curl_db')).map((s) => s.key);
    assert.ok(curls.includes('A'), `curl in ${curls}`);
  });

  test('must-includes that alone push a session above the agreed count give MUST_INCLUDE_OVER_COUNT {session}, not COUNT_TOO_SMALL (2.6; DESIGN.md C6)', () => {
    // Intermediate, 3 full-body days, an agreed 8, a 120-minute cap, five isolation must-includes: none fills an anchor,
    // so each takes an extra pinned slot in A (2.4 step 4), which holds 4 anchors + 5 pinned = 9. The rotation demands
    // (rear delts 1, calves 2, abs 2) then go to B and C (the solver starts at K = 9), so no session holds more than 8
    // anchor and rotation slots: the excess is A's must-includes alone (C6).
    const ids = ['curl_db', 'lat_raise_db', 'leg_curl_seated', 'leg_ext', 'pushdown_rope'];
    const o = { level: 'intermediate', goals: ['mass'], days: 3, planType: 'full_body', cap: 120, count: 8, mustInclude: ids };
    const { plan } = generate(o);
    const a = sessionOf(plan, 'A');
    for (const id of ids) assert.equal(a.exercises.find((x) => x.entryId === id)?.slot?.type, 'pinned', `${id} pinned in A`);
    assert.equal(a.exercises.length, 9);
    for (const s of plan.sessions) assert.ok(s.exercises.filter((x) => ['anchor', 'rotation'].includes(x.slot?.type)).length <= 8, s.key);
    const over = findingsOf(plan, 'MUST_INCLUDE_OVER_COUNT');
    assert.deepEqual(over.map((f) => [scopeOf(f), f.severity, f.accepted]), [[{ session: 'A' }, 'decision', false]]);
    assert.equal(findingsOf(plan, 'COUNT_TOO_SMALL').length, 0);
    const kept = generate({ ...o, acceptedDecisions: [accepted('MUST_INCLUDE_OVER_COUNT', { session: 'A' })] }).plan;
    assert.deepEqual(findingsOf(kept, 'MUST_INCLUDE_OVER_COUNT').map((f) => f.accepted), [true]);
    assert.equal(kept.exerciseCount.perSession.A, 9, 'accepting it raises that session\'s count');
  });
});

// ---------------------------------------------------------------------------------------------------------------
// solveRotation (generator.md 2.4 step 7, 6.5 "Solver unit cases", test list item 5). Its signature is not specified
// (DESIGN.md 4.11 points at [GEN 2.4]); this file's reading, kept in `solve` alone: solveRotation(demands, loads) with
// demands already ordered as [{muscle, slots, allowed: session keys}] and loads the current count per session
// ({A: 4, ...}); the result gives the smallest count K (`K` or `k`) and the assignment, per muscle or per demand.

function solve(demands, loads) {
  const out = fn('solveRotation')(demands, loads);
  const K = out?.K ?? out?.k;
  const raw = out?.assignment ?? out?.sessions;
  const assignment = Array.isArray(raw) ? Object.fromEntries(demands.map((d, i) => [d.muscle, [...raw[i]].sort()])) : Object.fromEntries(Object.entries(raw ?? {}).map(([m, v]) => [m, [...v].sort()]));
  return { K, assignment };
}
const loadsOf = (keys, base) => Object.fromEntries(keys.map((k) => [k, base]));

/** Exhaustive smallest K: every way to give each demand its slots in distinct allowed sessions. */
function bruteK(demands, loads) {
  let best = Infinity;
  const choose = (list, n, start = 0, acc = [], out = []) => {
    if (acc.length === n) out.push([...acc]);
    else for (let i = start; i < list.length; i += 1) choose(list, n, i + 1, [...acc, list[i]], out);
    return out;
  };
  const rec = (i, cur) => {
    if (i === demands.length) {
      best = Math.min(best, Math.max(...Object.values(cur)));
      return;
    }
    for (const combo of choose(demands[i].allowed, demands[i].slots)) {
      const next = { ...cur };
      for (const k of combo) next[k] += 1;
      rec(i + 1, next);
    }
  };
  rec(0, { ...loads });
  return best;
}

describe('solveRotation (generator.md 2.4 step 7, 6.5)', () => {
  test('abs 2, calves 2, side delts 2 over four sessions at base load 4: K 6 (abs A B, calves C D, side delts A B)', () => {
    const demands = [
      { muscle: 'abs', slots: 2, allowed: ['A', 'B', 'C', 'D'] },
      { muscle: 'calves', slots: 2, allowed: ['A', 'B', 'C', 'D'] },
      { muscle: 'side_delts', slots: 2, allowed: ['A', 'B', 'C', 'D'] },
    ];
    const { K, assignment } = solve(demands, loadsOf(['A', 'B', 'C', 'D'], 4));
    assert.equal(K, 6);
    assert.deepEqual(assignment, { abs: ['A', 'B'], calves: ['C', 'D'], side_delts: ['A', 'B'] });
  });

  test('abs 3, calves 3, side delts 2 restricted to A and C: K 6 (abs A B D, calves B C D, side delts A C)', () => {
    const demands = [
      { muscle: 'abs', slots: 3, allowed: ['A', 'B', 'C', 'D'] },
      { muscle: 'calves', slots: 3, allowed: ['A', 'B', 'C', 'D'] },
      { muscle: 'side_delts', slots: 2, allowed: ['A', 'C'] },
    ];
    const { K, assignment } = solve(demands, loadsOf(['A', 'B', 'C', 'D'], 4));
    assert.equal(K, 6);
    assert.deepEqual(assignment, { abs: ['A', 'B', 'D'], calves: ['B', 'C', 'D'], side_delts: ['A', 'C'] });
  });

  test('6.5 rows 1 and 3 as solver inputs: K 6 for three sessions, K 7 for four, with the table\'s assignments', () => {
    const three = solve(
      [
        { muscle: 'rear_delts', slots: 1, allowed: ['A', 'B', 'C'] },
        { muscle: 'calves', slots: 2, allowed: ['A', 'B', 'C'] },
        { muscle: 'abs', slots: 2, allowed: ['A', 'B', 'C'] },
        { muscle: 'side_delts', slots: 1, allowed: ['A', 'C'] },
      ],
      loadsOf(['A', 'B', 'C'], 4),
    );
    assert.deepEqual(three, { K: 6, assignment: { rear_delts: ['A'], calves: ['B', 'C'], abs: ['A', 'B'], side_delts: ['C'] } });
    const four = solve(
      [
        { muscle: 'rear_delts', slots: 1, allowed: ['B', 'D'] },
        { muscle: 'calves', slots: 3, allowed: ['A', 'B', 'C', 'D'] },
        { muscle: 'abs', slots: 3, allowed: ['A', 'B', 'C', 'D'] },
        { muscle: 'chest', slots: 1, allowed: ['B', 'D'] },
        { muscle: 'side_delts', slots: 1, allowed: ['A', 'C'] },
      ],
      loadsOf(['A', 'B', 'C', 'D'], 4),
    );
    assert.deepEqual(four, { K: 7, assignment: { rear_delts: ['B'], calves: ['A', 'C', 'D'], abs: ['A', 'B', 'C'], chest: ['D'], side_delts: ['A'] } });
  });

  test('against brute force on 120 seeded random instances (1 to 4 sessions, 1 to 5 demands, base loads 4 or 5): the same smallest K, a valid assignment', () => {
    const MUSCLES = ['m1', 'm2', 'm3', 'm4', 'm5'];
    for (let seed = 1; seed <= 120; seed += 1) {
      const pick = (list) => seededShuffle(list, seed * 7919 + list.length)[0];
      const keys = ['A', 'B', 'C', 'D'].slice(0, pick([1, 2, 3, 4]));
      const loads = Object.fromEntries(keys.map((k, i) => [k, seededShuffle([4, 5], seed * 31 + i)[0]]));
      const demands = MUSCLES.slice(0, pick([1, 2, 3, 4, 5])).map((muscle, i) => {
        const allowed = seededShuffle(keys, seed * 101 + i).slice(0, 1 + (seed + i) % keys.length).sort();
        return { muscle, slots: 1 + ((seed * 3 + i) % allowed.length), allowed };
      });
      const { K, assignment } = solve(demands, loads);
      assert.equal(K, bruteK(demands, loads), `seed ${seed}: ${JSON.stringify({ demands, loads })}`);
      const after = { ...loads };
      for (const d of demands) {
        const got = assignment[d.muscle];
        assert.equal(new Set(got).size, d.slots, `seed ${seed} ${d.muscle}: ${d.slots} distinct sessions`);
        for (const k of got) {
          assert.ok(d.allowed.includes(k), `seed ${seed} ${d.muscle}: ${k} allowed`);
          after[k] += 1;
        }
      }
      assert.equal(Math.max(...Object.values(after)), K, `seed ${seed}: the assignment reaches K`);
    }
  });
});

// Stage 6 FR-01 (generator.md 2.5 key component 3b, `trainsMajorRank`): a full-body anchor ranks an entry whose credited
// primary muscles include a banded muscle before one whose primaries are all outside the plan's bands, after safety and
// dislike, before variety and the beginner fit. A toy superman (hinge, erectors only, bodyweight, skill low, stability
// high) beats the dumbbell RDL on the beginner fit (key 7), so before the rule it took the hip anchor of A and C (variety
// gives B the RDL, then a beginner's two variants alternate) and hamstrings were trained once a week.
describe('a hip-dominant anchor trains hamstrings or glutes as a primary muscle (Stage 6 FR-01)', () => {
  const superman = toyEntry('rdl_db', { id: 'toy_superman', templateId: 'F00000C3', title: 'Toy Superman', type: 'reps_only' }, (e) => {
    e.muscles = { primary: ['erectors'], secondary: ['glutes'], emphasis: [] };
    e.equipment = { class: 'bodyweight', requires: [['floor']], loadClass: null };
    Object.assign(e, { skill: 'low', stability: 'high', fatigue: 'low', setup: 'low', role: 'accessory', liftFamily: null, repsCap: 20 });
    e.tiers.hypertrophy.tier = 'lower';
    e.joints = { lower_back: 1 };
  });
  const db = makeDb([...FIXTURE_ENTRIES, superman]);
  const home = { location: 'home_gym', items: ['dumbbells', 'flat_bench'] };
  const profile = { level: 'beginner', goals: ['mass'], days: 3, planType: 'full_body', cap: 45, supersets: 'if_needed', equipment: home };

  test('a beginner with dumbbells and a bench, full body 3 x 45 min: every session\'s hip anchor trains hamstrings or glutes, and hamstrings are trained at least twice', () => {
    const { plan } = generate(profile, { db });
    assert.ok(!plan.removed.some((r) => r.entryId === 'toy_superman'), 'the superman is in the pool');
    for (const s of plan.sessions) {
      const hip = s.exercises.find((x) => x.slot?.anchor === 'hip');
      assert.ok(hip, `${s.key} has a hip anchor`);
      const primary = (hip.entryId === 'toy_superman' ? superman : entryOf(hip.entryId)).muscles.primary;
      assert.ok(primary.some((m) => ['hamstrings', 'glutes'].includes(m)), `${s.key}: ${hip.entryId} trains hamstrings or glutes as a primary muscle`);
    }
    assert.ok(weeklyOf(plan, 'hamstrings').trainedIn.length >= 2, `hamstrings trained in ${weeklyOf(plan, 'hamstrings').trainedIn}`);
  });

  test('the key component: anchors only, 0 for a banded primary muscle, 1 otherwise; muscle slots and callers without bands rank 0', () => {
    const rank = fn('trainsMajorRank');
    const banded = new Set(['hamstrings', 'glutes', 'quads']);
    assert.equal(rank(superman, { anchor: true }, { banded }), 1);
    assert.equal(rank(entryOf('rdl_db'), { anchor: true }, { banded }), 0);
    assert.equal(rank(superman, { anchor: false }, { banded }), 0, 'a muscle slot');
    assert.equal(rank(superman, { anchor: true }, {}), 0, 'no bands given');
    const at = KEY_NAMES.indexOf('trainsMajor');
    assert.equal(at, KEY_NAMES.indexOf('disliked') + 1, 'after disliked');
    assert.equal(KEY_NAMES[at + 1], 'variety', 'before variety');
    const ctx = { rules: RULES, injuries: [], loved: new Set(), disliked: new Set(), fit: true, conservative: false, history: new Map(), usage: new Map(), beginner: true, banded };
    const slot = { family: 'hip', groups: [['hinge'], ['bridge']], lock: null, anchor: true };
    assert.equal(fn('selectionKey')(superman, slot, ctx)[at], 1);
    assert.equal(fn('selectionKey')(entryOf('rdl_db'), slot, ctx)[at], 0);
    assert.equal(fn('selectionKey')(superman, slot, ctx).length, KEY_NAMES.length, 'a name for every component');
  });

  test('the rule ranks, it does not filter: with no other hinge the superman still fills the hip anchor (the slot\'s first group, 2.4 step 1)', () => {
    const onlySuperman = makeDb([...FIXTURE_ENTRIES.filter((e) => !['rdl_db', 'rdl_bb', 'deadlift_bb'].includes(e.id)), superman]);
    const { plan } = generate({ ...profile, days: 1, planType: 'full_body' }, { db: onlySuperman });
    const hip = plan.sessions[0].exercises.find((x) => x.slot?.anchor === 'hip');
    assert.ok(!plan.removed.some((r) => r.entryId === 'toy_superman'), 'the superman is in the pool');
    assert.equal(hip?.entryId, 'toy_superman');
  });
});

// Stage 6 P4-05 (structure.mjs `placeLoved`): a loved pool entry for a banded muscle no exercise trains directly takes a
// rotation slot for that muscle where a session has room under its count (never raising the smallest count), and the
// time estimate decides whether it stays (allocate.mjs: dropped after the fill's own exercises, before §6's slots).
describe('a loved exercise steers a rotating slot (Stage 6 P4-05)', () => {
  const base = { level: 'intermediate', goals: ['mass'], days: 3, planType: 'full_body', cap: 45, supersets: 'if_needed' };

  test('intermediate, full body 3 x 45 min: without a favourite the arms get no curl; with the dumbbell curl loved it takes a rotating slot for biceps', () => {
    const without = generate(base).plan;
    assert.equal(without.sessions.flatMap((s) => s.exercises).some((x) => x.entryId === 'curl_db'), false, 'no curl without the favourite');
    const loved = generate({ ...base, loved: ['curl_db'] }).plan;
    const curls = loved.sessions.flatMap((s) => s.exercises.filter((x) => x.entryId === 'curl_db').map((x) => ({ s: s.key, x })));
    assert.equal(curls.length, 1, 'one loved curl');
    assert.deepEqual([curls[0].x.slot.type, curls[0].x.slot.muscle], ['rotation', 'biceps']);
    assert.equal(loved.exerciseCount.smallestCount, without.exerciseCount.smallestCount, 'the loved slot never raises the smallest count');
    assert.ok(weeklyOf(loved, 'biceps').direct > 0, 'biceps get direct work');
    assert.equal(findingsOf(loved, 'LOVED_NOT_USED').length, 0);
  });

  test('no room under an agreed count: the favourite takes no slot and is reported LOVED_NOT_USED', () => {
    const plan = generate({ ...base, count: 4, loved: ['curl_db'], acceptedDecisions: [] }).plan;
    assert.equal(plan.sessions.flatMap((s) => s.exercises).some((x) => x.entryId === 'curl_db' && x.slot.type === 'rotation'), false);
    assert.deepEqual(findingsOf(plan, 'LOVED_NOT_USED').map((f) => scopeOf(f).entryId), ['curl_db']);
  });
});

// R-06-102 (Stage 7 audit; BRIEF §1 safety first, §6 Injuries): a strength main lift is chosen and filled safety first.
// Shipped database, intermediate strength: a moderate knee report locks the box squat (knee 1), not the back squat (knee
// 2); a shoulder report holds the bench slots with a press at the lowest shoulder stress the pool offers; a mild lower
// back holds the squat and deadlift slots with loaded entries at lower-back stress 1, never a bodyweight squat.
describe('strength locks honour the injury ranking like every other slot (R-06-102, shipped database)', () => {
  const S = { level: 'intermediate', goals: ['strength'], cap: 90 };
  const mains = (plan) => plan.sessions.flatMap((s) => s.exercises.filter((x) => x.slot?.lock === 'strengthMain').map((x) => ({ session: s.key, x, e: shippedContext().db.entries.get(x.entryId) })));
  const loadedTypes = new Set(['weight_reps', 'bodyweight_weighted']);

  test('a moderate knee report (lunge) locks the squat family\'s best-tolerated main lift: the box squat at knee 1', () => {
    const { plan } = generateShipped({ ...S, days: 3, planType: 'full_body', injuries: [{ region: 'knee', severity: 'moderate', tags: ['lunge'] }] });
    const squats = mains(plan).filter((m) => m.e.liftFamily === 'squat');
    assert.ok(squats.length >= 2);
    for (const m of squats) assert.deepEqual([m.x.entryId, m.e.joints.knee], ['box_squat', 1], m.session);
  });

  test('a shoulder report (overhead press) holds every bench slot with a loaded press at the lowest shoulder stress of the pool\'s presses', () => {
    for (const [planType, days] of [['upper_lower', 4], ['full_body', 3]]) {
      const out = generateShipped({ ...S, days, planType, injuries: [{ region: 'shoulder', severity: 'moderate', tags: ['overhead_press'] }] });
      const removed = new Set(out.plan.removed.map((r) => r.entryId));
      const pool = [...shippedContext().db.entries.values()].filter((e) => e.movementPattern === 'push_horizontal' && !removed.has(e.id) && loadedTypes.has(e.hevy.type));
      const lowest = Math.min(...pool.map((e) => e.joints.shoulder));
      const benches = mains(out.plan).filter((m) => m.e.movementPattern === 'push_horizontal');
      assert.ok(benches.length >= 2, `${planType}: two bench sessions`);
      for (const m of benches) assert.equal(m.e.joints.shoulder, lowest, `${planType} ${m.session}: ${m.x.entryId}`);
      assert.ok(benches.every((m) => m.x.entryId !== 'barbell_bench_press'), 'the barbell bench (shoulder 2) gives way');
    }
  });

  test('a mild lower back holds the squat and deadlift slots with loaded entries at lower-back stress 1, below every main lift of either family', () => {
    const { plan } = generateShipped({ ...S, days: 4, planType: 'upper_lower', injuries: [{ region: 'lower_back', severity: 'mild', tags: [] }] });
    const legs = mains(plan).filter((m) => ['squat', 'single_leg', 'hinge'].includes(m.e.movementPattern));
    assert.ok(legs.length >= 3);
    for (const m of legs) {
      assert.ok(loadedTypes.has(m.e.hevy.type), `${m.session} ${m.x.entryId} is loaded`);
      assert.ok(m.e.joints.lower_back <= 1, `${m.session} ${m.x.entryId}: lower back ${m.e.joints.lower_back}`);
    }
  });

  test('a must-include that is the lock\'s own lift is pinned in the locked slot, so the user\'s exercise is kept (fixture, mild lower back)', () => {
    const { plan } = generate({ level: 'advanced', goals: ['strength'], planType: 'full_body', days: 4, cap: 75, injuries: [{ region: 'lower_back', severity: 'mild', tags: [] }], mustInclude: ['deadlift_bb'] });
    const dl = plan.sessions.flatMap((s) => s.exercises).filter((x) => x.entryId === 'deadlift_bb');
    assert.ok(dl.length >= 1);
    assert.ok(dl.some((x) => x.slot?.lock === 'strengthMain' && x.slot?.pinned === true));
    assert.deepEqual(findingsOf(plan, 'MUST_INCLUDE_NO_SLOT'), []);
  });
});

// R-06-071 (Stage 7 audit; BRIEF §6 Goals "main-lift specificity"): each main lift is locked in
// `strength.mainLiftsPerWeek` sessions whenever the split lets it into that many: anchors whose accepted groups hold its
// pattern in any group, then an extra locked slot in a session that allows it (an upper/lower week has two push anchors
// for the bench's two sessions and the overhead press's one); MAIN_LIFT_LIMITED when too few sessions allow it.
describe('strength main lifts are trained in their weekly sessions (R-06-071, shipped database)', () => {
  const perWeek = () => shippedContext().rules.get('strength.mainLiftsPerWeek');
  const splits = [['full_body', 1], ['full_body', 2], ['full_body', 3], ['upper_lower', 4], ['balanced', 4], ['balanced', 5], ['balanced', 6], ['push_pull_legs', 3], ['push_pull_legs', 6]];
  for (const [planType, days] of splits) {
    test(`${planType} ${days} days: every main lift in min(its sessions a week, the sessions that allow it), each shortfall MAIN_LIFT_LIMITED`, () => {
      const { plan, db } = generateShipped({ level: 'intermediate', goals: ['strength'], days, planType, cap: 90 });
      const kinds = shippedContext().rules.get('split.kinds');
      for (const [family, wanted] of Object.entries(perWeek())) {
        const sessions = new Set(plan.sessions.filter((s) => s.exercises.some((x) => x.slot?.lock === 'strengthMain' && db.entries.get(x.entryId).liftFamily === family)).map((s) => s.key));
        const lift = [...db.entries.values()].find((e) => e.liftFamily === family && e.role === 'main');
        const allowing = plan.sessions.filter((s) => kinds[s.kind].muscles === 'all' || lift.muscles.primary.every((m) => kinds[s.kind].muscles.includes(m))).length;
        assert.equal(sessions.size, Math.min(wanted, allowing), `${family}: sessions ${[...sessions].join(',')}`);
        const limited = findingsOf(plan, 'MAIN_LIFT_LIMITED').filter((f) => db.entries.get(scopeOf(f).entryId).liftFamily === family);
        if (allowing < wanted) {
          assert.deepEqual(limited.map((f) => [f.severity, f.params.sessions, f.params.wanted]), [['tradeoff', allowing, wanted]], family);
        } else {
          assert.deepEqual(limited, [], family);
        }
      }
    });
  }

  test('an extra main-lift slot is a structural rotation slot locked strengthMain: fixed main sets, never paired', () => {
    const { plan } = generateShipped({ level: 'intermediate', goals: ['strength'], days: 4, planType: 'upper_lower', cap: 90 });
    const extras = plan.sessions.flatMap((s) => s.exercises.filter((x) => x.slot?.type === 'rotation' && x.slot?.lock === 'strengthMain'));
    assert.ok(extras.length >= 1, 'the overhead press takes an extra slot beside a bench session');
    for (const x of extras) {
      assert.equal(x.supersetGroup, null);
      assert.equal(x.workingSets, 4);
      assert.equal(x.scheme, 'top_backoff');
    }
  });
});

// D-091 (BRIEF §6 Experience "beginners get ... linear progression"; Stage 7 audit R-06-057): a true beginner's loaded
// (weight_reps or bodyweight_weighted) anchor lift of a compound pattern is prescribed as a main lift on a linear track
// whatever its database role; accessories keep double progression; DESIGN.md 8.12's medical prescription takes
// precedence (linear at its rep floor). Before D-091 every accessory-role anchor (leg press, machine chest press, chest-
// supported row, pulldown) was double, so a commercial-gym beginner had no linear track at all.
describe('a beginner\'s loaded compound anchor lifts are main lifts on linear tracks (D-091, R-06-057; generator.md 2.7)', () => {
  const LOADED_TYPES = new Set(['weight_reps', 'bodyweight_weighted']);
  const COMPOUND_PATTERNS = new Set(['push_horizontal', 'push_vertical', 'pull_horizontal', 'pull_vertical', 'squat', 'single_leg', 'hinge', 'bridge']);
  /** Every exercise of the plan with its entry, split into compound anchor lifts (loaded or not) and the rest. */
  const exercisesOf = (plan, db) => plan.sessions.flatMap((s) => s.exercises.map((x) => ({ s: s.key, x, e: db.entries.get(x.entryId) })));
  const isAnchorLift = ({ x, e }) => x.slot?.type === 'anchor' && typeof x.slot.anchor === 'string' && COMPOUND_PATTERNS.has(e.movementPattern);
  const loaded = ({ e }) => LOADED_TYPES.has(e.hevy.type);
  const label = ({ s, x }) => `${s} ${x.entryId} (${x.slot?.type}${x.slot?.anchor ? `:${x.slot.anchor}` : ''})`;

  test('fixture database, beginner, mass, 3 full-body days: every loaded anchor is linear 8 (RIR 2-3, rest 150 / 120), accessory role or not; every other slot double', () => {
    const { plan, db } = generate({ ...BEGINNER_FB(3) });
    const all = exercisesOf(plan, db);
    const anchors = all.filter((y) => isAnchorLift(y) && loaded(y));
    assert.ok(anchors.some((y) => y.e.role !== 'main'), 'the selection gives the beginner accessory-role anchors (leg press, chest press, row, pulldown)');
    for (const y of anchors) {
      assert.deepEqual([y.x.scheme, rangeOf(y.x.repRange), rangeOf(y.x.rir), y.x.restDefault, y.x.restLow], ['linear', [8, 8], [2, 3], 150, 120], label(y));
    }
    for (const y of all.filter((z) => !isAnchorLift(z))) assert.notEqual(y.x.scheme, 'linear', label(y));
  });

  test('a strength goal makes them linear 5 at the strength rest (180), as a beginner\'s database-main lift', () => {
    const { plan, db } = generate({ ...BEGINNER_FB(3), goals: ['mass', 'strength'] });
    const anchors = exercisesOf(plan, db).filter((y) => isAnchorLift(y) && loaded(y));
    assert.ok(anchors.length > 0);
    for (const y of anchors) assert.deepEqual([y.x.scheme, rangeOf(y.x.repRange), y.x.restDefault], ['linear', [5, 5], 180], label(y));
  });

  test('the medical prescription takes precedence (D-052): an older beginner\'s anchors are linear at the floor 8 even with a strength goal', () => {
    const { plan, db, profile } = generate({ ...BEGINNER_FB(3), goals: ['mass', 'strength'], ageYears: 70 });
    assert.ok(profile.conservative.reasons.includes('older_beginner'), JSON.stringify(profile.conservative));
    const anchors = exercisesOf(plan, db).filter((y) => isAnchorLift(y) && loaded(y));
    assert.ok(anchors.length > 0);
    for (const y of anchors) assert.deepEqual([y.x.scheme, rangeOf(y.x.repRange)], ['linear', [8, 8]], label(y));
  });

  test('an intermediate\'s accessory anchors keep double progression (D-091 is the beginners\' rule)', () => {
    const { plan, db } = generate({ ...BEGINNER_FB(3), level: 'intermediate' });
    for (const y of exercisesOf(plan, db).filter((z) => isAnchorLift(z) && z.e.role !== 'main')) assert.equal(y.x.scheme, 'double', label(y));
  });

  test('R-06-057, persona 1 on the shipped database (beginner, mass, 3 full-body days, 45 min, commercial gym): its main lifts use linear loading, its accessories double progression', () => {
    const { plan, db } = generateShipped({ level: 'beginner', goals: ['mass'], days: 3, planType: 'full_body', cap: 45 });
    const all = exercisesOf(plan, db);
    const mains = all.filter((y) => loaded(y) && (isAnchorLift(y) || y.e.role === 'main'));
    assert.ok(mains.length >= 3 * 3, `the loaded main lifts of three sessions: ${mains.map(label).join(', ')}`);
    for (const s of plan.sessions) assert.ok(mains.some((y) => y.s === s.key), `${s.key} holds a main lift`);
    for (const y of mains) assert.equal(y.x.scheme, 'linear', label(y));
    const accessories = all.filter((y) => !mains.includes(y));
    assert.ok(accessories.length > 0);
    for (const y of accessories) assert.notEqual(y.x.scheme, 'linear', label(y));
    for (const y of accessories.filter((z) => z.x.scheme !== 'duration' && z.x.scheme !== 'carry')) assert.equal(y.x.scheme, 'double', label(y));
  });
});

// structure.mjs `compoundAnchor` and `slotMethod`, the rule recalculation's swap-ins share with the build (D-091).
describe('compoundAnchor and slotMethod read D-091 as prescribeSlot does', () => {
  const legPress = () => entryOf('leg_press');
  test('compoundAnchor: one of the four anchors and a compound pattern', () => {
    const compoundAnchor = fn('compoundAnchor');
    assert.equal(compoundAnchor('knee', 'compound'), true);
    for (const a of ['hip', 'push', 'pull']) assert.equal(compoundAnchor(a, 'compound'), true, a);
    assert.equal(compoundAnchor('knee', 'isolation'), false);
    assert.equal(compoundAnchor(null, 'compound'), false);
    assert.equal(compoundAnchor(undefined, 'compound'), false);
    assert.equal(compoundAnchor('calves', 'compound'), false);
  });

  test('slotMethod: the leg press filling a knee anchor is linear for a beginner, double elsewhere and for an intermediate', () => {
    const slotMethod = fn('slotMethod');
    const x = (o) => ({ level: 'beginner', goals: ['mass'], medical: false, entry: legPress(), patternKind: 'compound', ...o });
    assert.equal(slotMethod(x({ anchor: 'knee' }), RULES).scheme, 'linear');
    assert.equal(slotMethod(x({ anchor: null }), RULES).scheme, 'double');
    assert.equal(slotMethod(x({}), RULES).scheme, 'double');
    assert.equal(slotMethod(x({ anchor: 'knee', level: 'intermediate' }), RULES).scheme, 'double');
    assert.deepEqual([slotMethod(x({ anchor: 'knee', medical: true, goals: ['strength'] }), RULES).scheme, slotMethod(x({ anchor: 'knee', medical: true, goals: ['strength'] }), RULES).linearReps], ['linear', 8]);
  });
});
