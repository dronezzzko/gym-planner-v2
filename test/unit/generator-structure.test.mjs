// The structure G3 (generator.md 2.4, 6.5, test list items 5, 6 and 25; DESIGN.md 8.7, 8.8): full-body anchors and
// their alternation, the rotation demands placed by the exact solver and the smallest count, strength and
// performance-focus locks (a focus lift of an anchor's second pattern group included), and must-include placement with
// MUST_INCLUDE_OVER_COUNT (2.6, DESIGN.md C6). Read through generatePlan's sessions (generator.md 4.2: each
// exercise's slot {type, anchor} or {type, muscle}); a long cap keeps the fit-the-minimum step from dropping anything,
// since the structure is built before allocation.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { accepted, entryOf, findingsOf, fn, generate, rangeOf, scopeOf, seededShuffle, sessionOf, weeklyOf, workingSetsOf } from './generator-harness.test.mjs';

const BEGINNER_FB = (days, extra = {}) => ({ level: 'beginner', goals: ['mass'], days, planType: 'full_body', cap: 90, ...extra });

/** Anchor slot -> entry; a locked or pinned anchor keeps its `slot.anchor` whatever its slot type. */
function anchorsOf(session) {
  const out = {};
  for (const x of session.exercises) if (typeof x.slot?.anchor === 'string') out[x.slot.anchor] = x.entryId;
  return out;
}
/** {muscle: [session keys]} over the rotation slots (generator.md 2.4 step 8). */
function rotationOf(plan) {
  const out = {};
  for (const s of plan.sessions) {
    for (const x of s.exercises) {
      if (x.slot?.type !== 'rotation') continue;
      (out[x.slot.muscle] ??= []).push(s.key);
    }
  }
  for (const k of Object.keys(out)) out[k].sort();
  return out;
}
const patternOf = (entryId) => entryOf(entryId).movementPattern;

describe('generator.md 6.5: structure and the smallest count, beginner, full body', () => {
  test('three sessions: anchors A and C hack squat, barbell RDL, chest press, chest-supported row; B leg press, dumbbell RDL, dumbbell press, pulldown', () => {
    const plan = generate({ ...BEGINNER_FB(3), cap: 45, supersets: 'if_needed' }).plan;
    const a = { knee: 'hack_squat', hip: 'rdl_bb', push: 'chest_press_m', pull: 'cs_row_db' };
    assert.deepEqual(anchorsOf(sessionOf(plan, 'A')), a);
    assert.deepEqual(anchorsOf(sessionOf(plan, 'B')), { knee: 'leg_press', hip: 'rdl_db', push: 'ohp_db', pull: 'lat_pulldown' });
    assert.deepEqual(anchorsOf(sessionOf(plan, 'C')), a);
  });

  test('three sessions: rotation rear delts A; calves B, C; abs A, B; side delts C; smallest count 6', () => {
    const plan = generate(BEGINNER_FB(3)).plan;
    assert.deepEqual(rotationOf(plan), { rear_delts: ['A'], calves: ['B', 'C'], abs: ['A', 'B'], side_delts: ['C'] });
    assert.equal(plan.exerciseCount.smallestCount, 6);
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

  test('two sessions: A horizontal, B vertical; rotation rear delts B; calves A B; abs A B; chest B; side delts A; smallest 8', () => {
    const plan = generate(BEGINNER_FB(2)).plan;
    assert.equal(patternOf(anchorsOf(sessionOf(plan, 'A')).push), 'push_horizontal');
    assert.equal(patternOf(anchorsOf(sessionOf(plan, 'B')).push), 'push_vertical');
    assert.deepEqual(rotationOf(plan), { rear_delts: ['B'], calves: ['A', 'B'], abs: ['A', 'B'], chest: ['B'], side_delts: ['A'] });
    assert.equal(plan.exerciseCount.smallestCount, 8);
  });

  test('one session: the four anchors of A, plus rear delts, calves, abs and side delts; smallest 8', () => {
    const plan = generate(BEGINNER_FB(1)).plan;
    assert.deepEqual(anchorsOf(sessionOf(plan, 'A')), { knee: 'hack_squat', hip: 'rdl_bb', push: 'chest_press_m', pull: 'cs_row_db' });
    assert.deepEqual(rotationOf(plan), { rear_delts: ['A'], calves: ['A'], abs: ['A'], side_delts: ['A'] });
    assert.equal(plan.exerciseCount.smallestCount, 8);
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

  test('a performance focus with a single exposure (push/pull/legs, 3 days) is FOCUS_LIMITED (trade-off)', () => {
    const plan = generate({ level: 'intermediate', goals: ['mass'], days: 3, planType: 'push_pull_legs', cap: 90, focus: { kind: 'performance', entryId: 'bench_bb' } }).plan;
    const f = findingsOf(plan, 'FOCUS_LIMITED');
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
