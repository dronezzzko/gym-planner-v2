// Prescription G5 and layout G7 (generator.md 2.7, 2.8, 2.10, 6.6, 6.8, test list items 10, 13, 14, 33 and 48;
// DESIGN.md 8.3, 8.5, 8.6, section 9 C16 to C19): methods, ranges, effort and rest by category; strength main lifts off
// the barbell (a toy Smith machine bench) and of another type than weight_reps (a toy weighted push-up); carries by
// distance and by duration (toy entries: the fixture has none), their rest class, track effort and assembly;
// order; superset numbering, adjacency and rests; warm-up sets. Entries the structure would not choose are placed with
// must-includes, which keep every prescription rule of 2.7 (only the slot is pinned). A long cap keeps every exercise in
// place. Reading of a shape the design leaves open: a carry's distance and duration per set are read from the
// exercise's `distanceM` and `durationSec` ranges (generator.md 4.2 names `durationSec`; `distanceM` mirrors
// progression-and-versions.md 2.23's `rx.distanceM`), on the exercise or on each working set.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { indexTaxonomy } from '../../engine/db/load.mjs';

import {
  FIXTURE_ENTRIES,
  GYM_ITEMS,
  RULES,
  TAXONOMY,
  draftOf,
  entriesWith,
  entryOf,
  exercisesOf,
  findingsOf,
  fn,
  generate,
  generateShipped,
  makeDb,
  oracleSessionSec,
  rangeOf,
  rulesWith,
  rulesWithout,
  scopeOf,
  sessionOf,
  toyEntry,
  warmupCountOf,
  weeklyOf,
  workingSetsOf,
} from './generator-harness.test.mjs';

const find = (plan, id) => {
  const x = exercisesOf(plan).find((y) => y.entryId === id);
  if (!x) assert.fail(`${id} is not in the plan`);
  return x;
};
const rx = (x) => ({ scheme: x.scheme, reps: rangeOf(x.repRange), rir: rangeOf(x.rir), rest: x.restDefault });
const INTER = { level: 'intermediate', goals: ['mass'], days: 1, planType: 'full_body', cap: 120 };
// An exposure of the performance focus lift (generator.md 2.4 step 8, 2.10 step 1): a slot locked to it (heavy, volume or
// close variant) or the lift itself in any slot.
const isPerfExposure = (x, perf) => (typeof x.slot.lock === 'string' && x.slot.lock.startsWith('perf')) || (perf !== null && x.entryId === perf);

describe('generator.md 6.8: prescriptions', () => {
  test('beginner, the barbell RDL (database main) as an anchor: linear 8 fixed, RIR 2-3, rest 150 (low 120)', () => {
    const plan = generate({ level: 'beginner', goals: ['mass'], days: 3, planType: 'full_body', cap: 45 }).plan;
    assert.deepEqual(rx(sessionOf(plan, 'A').exercises[0]), { scheme: 'linear', reps: [8, 8], rir: [2, 3], rest: 150 });
  });

  // D-091 (R-06-057) changed this case, which read "double 8-12": a beginner's loaded compound anchor lift is a main
  // lift on a linear track whatever its database role.
  test('beginner, the leg press (accessory) as an anchor: linear 8 fixed (D-091), RIR 2-3, rest 150 (low 120)', () => {
    const plan = generate({ level: 'beginner', goals: ['mass'], days: 3, planType: 'full_body', cap: 45 }).plan;
    const lp = find(plan, 'leg_press');
    assert.equal(lp.slot.type, 'anchor');
    assert.deepEqual([lp.scheme, rangeOf(lp.repRange), rangeOf(lp.rir), lp.restDefault, lp.restLow], ['linear', [8, 8], [2, 3], 150, 120]);
  });

  test('intermediate, the leg press (accessory) as an anchor: double 6-10, RIR 1-2 (D-091 is the beginners\' rule)', () => {
    const plan = generate({ ...INTER, days: 3 }).plan;
    const lp = find(plan, 'leg_press');
    assert.equal(lp.slot.type, 'anchor');
    assert.deepEqual([lp.scheme, rangeOf(lp.repRange), rangeOf(lp.rir), lp.restDefault], ['double', [6, 10], [1, 2], 150]);
  });

  test('intermediate, mass + strength, the squat locked: top set 3-5 at RIR 1-2, back-off 5-6 at RIR 2-3, rest 180', () => {
    const plan = generate({ ...INTER, days: 3, goals: ['mass', 'strength'] }).plan;
    const sq = find(plan, 'squat_bb');
    assert.equal(sq.scheme, 'top_backoff');
    assert.deepEqual(rangeOf(sq.repRange), [3, 5]);
    assert.deepEqual(rangeOf(sq.rir), [1, 2]);
    assert.deepEqual(rangeOf(sq.backoff.repRange ?? sq.backoff), [5, 6]);
    assert.deepEqual(rangeOf(sq.backoff.rir), [2, 3]);
    assert.equal(sq.restDefault, 180);
    const working = sq.sets.filter((s) => s.type !== 'warmup').map((s) => rangeOf(s.repRange));
    assert.deepEqual(working[0], [3, 5], 'the first working set is the top set');
    for (const r of working.slice(1)) assert.deepEqual(r, [5, 6]);
  });

  test('intermediate, the barbell RDL as an unlocked anchor: top set and back-off with strength in the goals, double 6-10 (rest 150) for mass only', () => {
    const blend = generate({ ...INTER, days: 3, goals: ['mass', 'strength'] }).plan;
    const unlocked = exercisesOf(blend).filter((x) => x.entryId === 'rdl_bb');
    assert.ok(unlocked.length > 0, 'the barbell RDL is an anchor somewhere');
    for (const x of unlocked) {
      assert.equal(x.scheme, 'top_backoff');
      assert.equal(x.restDefault, 180);
    }
    const mass = find(generate(INTER).plan, 'rdl_bb');
    assert.deepEqual(rx(mass), { scheme: 'double', reps: [6, 10], rir: [1, 2], rest: 150 });
  });

  test('intermediate, strength: the close-grip bench (accessory) and the pull-up (reps_only) are double 6-10', () => {
    const plan = generate({ ...INTER, goals: ['strength'], mustInclude: ['close_grip_bench', 'pull_up'] }).plan;
    for (const id of ['close_grip_bench', 'pull_up']) {
      const x = find(plan, id);
      assert.equal(x.scheme, 'double', id);
      assert.deepEqual(rangeOf(x.repRange), [6, 10], id);
    }
  });

  test('intermediate: the incline dumbbell press is double 6-10, RIR 1-2, rest 150 (low 120)', () => {
    const plan = generate({ ...INTER, mustInclude: ['incline_db'] }).plan;
    assert.deepEqual(rx(find(plan, 'incline_db')), { scheme: 'double', reps: [6, 10], rir: [1, 2], rest: 150 });
  });

  test('intermediate: the dumbbell curl (failure-low-risk) 10-15 at RIR 0-2, the skullcrusher (not) at RIR 1-2, rest 90', () => {
    const plan = generate({ ...INTER, mustInclude: ['curl_db', 'skull_db'] }).plan;
    assert.deepEqual(rx(find(plan, 'curl_db')), { scheme: 'double', reps: [10, 15], rir: [0, 2], rest: 90 });
    assert.deepEqual(rx(find(plan, 'skull_db')), { scheme: 'double', reps: [10, 15], rir: [1, 2], rest: 90 });
  });

  test('intermediate: the dumbbell lateral raise is small isolation, 12-20 at RIR 0-2, rest 75', () => {
    const plan = generate({ ...INTER, mustInclude: ['lat_raise_db'] }).plan;
    assert.deepEqual(rx(find(plan, 'lat_raise_db')), { scheme: 'double', reps: [12, 20], rir: [0, 2], rest: 75 });
  });

  test('intermediate: the plank is a duration of 30-45 s with rest 60, and carries no reps', () => {
    const plan = generate({ ...INTER, mustInclude: ['plank'] }).plan;
    const plank = find(plan, 'plank');
    assert.equal(plank.scheme, 'duration');
    assert.deepEqual(rangeOf(plank.durationSec), [30, 45]);
    assert.equal(plank.restDefault, 60);
    for (const s of plank.sets.filter((y) => y.type !== 'warmup')) {
      assert.ok(s.repRange === undefined || s.repRange === null, 'duration sets carry seconds and no reps (C18)');
    }
  });

  test('returning intermediate: the incline press gains one rep in reserve (conservative), 6-10 at RIR 2-3', () => {
    const plan = generate({ ...INTER, returning: true, mustInclude: ['incline_db'] }).plan;
    const x = find(plan, 'incline_db');
    assert.deepEqual([rangeOf(x.repRange), rangeOf(x.rir)], [[6, 10], [2, 3]]);
  });

  test('a health flag: the dumbbell curl at 10-15 and RIR 2-3 (no failure target; at least 2)', () => {
    const plan = generate({ ...INTER, screen: { advisedToLimit: true }, mustInclude: ['curl_db'] }).plan;
    const x = find(plan, 'curl_db');
    assert.deepEqual([rangeOf(x.repRange), rangeOf(x.rir)], [[10, 15], [2, 3]]);
    for (const s of x.sets) assert.notEqual(s.type, 'failure');
  });

  test('a minor gets no failure target either: every RIR lower bound is at least 2', () => {
    const plan = generate({ ...INTER, ageRange: 'under_18', mustInclude: ['curl_db', 'lat_raise_db'] }).plan;
    for (const x of exercisesOf(plan)) {
      if (x.rir === undefined || x.rir === null) continue;
      assert.ok(rangeOf(x.rir)[0] >= 2, `${x.entryId} ${JSON.stringify(x.rir)}`);
    }
  });

  test('a beginner never gets a 0 lower bound, even on failure-low-risk isolation', () => {
    const plan = generate({ ...INTER, level: 'beginner', mustInclude: ['curl_db', 'lat_raise_db', 'leg_ext'] }).plan;
    for (const id of ['curl_db', 'lat_raise_db', 'leg_ext']) assert.deepEqual(rangeOf(find(plan, id).rir), [2, 3], id);
  });

  test('beginner, the barbell bench (database main) placed by a must-include: linear 8, RIR 2-3, rest 150 (low 120); with a strength goal linear 5, rest 180 (low 180)', () => {
    const mass = generate({ level: 'beginner', goals: ['mass'], days: 3, planType: 'full_body', cap: 90, mustInclude: ['bench_bb'] }).plan;
    const x = find(mass, 'bench_bb');
    assert.deepEqual([rx(x), x.restLow], [{ scheme: 'linear', reps: [8, 8], rir: [2, 3], rest: 150 }, 120]);
    const strength = generate({ level: 'beginner', goals: ['strength'], days: 3, planType: 'full_body', cap: 90 }).plan;
    const benches = exercisesOf(strength).filter((y) => y.entryId === 'bench_bb');
    assert.ok(benches.length > 0, 'the bench is a strength main lift');
    for (const y of benches) assert.deepEqual([rx(y), y.restLow], [{ scheme: 'linear', reps: [5, 5], rir: [2, 3], rest: 180 }, 180], y.session);
  });
});

describe('a strength main lift of another type than weight_reps (generator.md 2.7 table; DESIGN.md 8.1 change 80, C16, C18)', () => {
  // A toy database-main weighted push-up (bodyweight_weighted, lift family bench_press, strength tier top) with the
  // barbell bench excluded: it is the bench family's best main entry, so it takes the strength bench locks. top_backoff
  // takes database-main weight_reps lifts only, so it is 2.7's "double, strengthMain on an entry top_backoff does not
  // take" row: reps and RIR as compound (an intermediate's 6-10, 1-2), rest 180 / 180, sets.main 4. C18 checks it with
  // the compound limits and C16 with the compound class (a double track).
  const toy = toyEntry('push_up', { id: 'toy_weighted_push_up', templateId: 'F000000B', title: 'Toy Weighted Push Up', type: 'bodyweight_weighted' }, (e) => {
    Object.assign(e, { role: 'main', liftFamily: 'bench_press' });
    e.tiers.strength.tier = 'top';
  });
  const run = () => generate({ level: 'intermediate', goals: ['strength'], days: 3, planType: 'full_body', cap: 90, mustExclude: ['bench_bb'] }, { db: makeDb([...FIXTURE_ENTRIES, toy]) });

  test('it is locked as a strength main lift and prescribed as a double: 6-10, RIR 1-2, rest 180 / 180, 4 sets', () => {
    const { plan } = run();
    const pushes = exercisesOf(plan).filter((x) => x.entryId === 'toy_weighted_push_up');
    assert.ok(pushes.length >= 1, 'the strength bench locks take it');
    for (const x of pushes) {
      assert.deepEqual([rx(x), x.restLow, workingSetsOf(x)], [{ scheme: 'double', reps: [6, 10], rir: [1, 2], rest: 180 }, 180, 4], `${x.session} ${x.key}`);
      assert.equal(x.supersetGroup, null, 'a strength main lift is never paired');
    }
  });

  test('the shared validator passes it: no REP_SCHEME, no REST_OUTSIDE_RANGE, a double track', () => {
    const out = run();
    const draft = draftOf(out);
    const codes = draft.draft.findings.map((f) => f.code);
    assert.equal(codes.includes('REP_SCHEME'), false);
    assert.equal(codes.includes('REST_OUTSIDE_RANGE'), false);
    for (const slot of draft.prescription.sessions.flatMap((s) => s.slots).filter((y) => y.entryId === 'toy_weighted_push_up')) {
      assert.equal(draft.prescription.tracks[slot.trackId].method, 'double', slot.key);
    }
  });
});

/** Rest grid of PLATFORM-FACTS 4.4 (rules rest.grid): 0, 5 to 120 by 5, 135 to 300 by 15. */
const onGrid = (s) => s === 0 || (s >= 5 && s <= 120 && s % 5 === 0) || (s >= 135 && s <= 300 && (s - 135) % 15 === 0);
const isSmall = (entry) => {
  const kind = TAXONOMY.pattern(entry.movementPattern).kind;
  return (kind === 'isolation' || kind === 'trunk') && entry.muscles.primary.every((m) => TAXONOMY.muscle(m).volumeTier === 'small');
};
const SAMPLE = [
  { level: 'beginner', goals: ['mass'], days: 3, planType: 'full_body', cap: 45 },
  { level: 'beginner', goals: ['strength'], days: 2, planType: 'full_body', cap: 60, warmupSets: true },
  { level: 'intermediate', goals: ['mass', 'strength'], days: 4, planType: 'upper_lower', cap: 75, warmupSets: true },
  { level: 'intermediate', goals: ['lean'], days: 3, planType: 'push_pull_legs', cap: 60, supersets: 'preferred' },
  { level: 'advanced', goals: ['mass'], days: 5, planType: 'balanced', cap: 60, focus: { kind: 'muscle', muscles: ['biceps', 'triceps'], preferEmphasis: [] } },
  { level: 'advanced', goals: ['strength', 'mass'], days: 6, planType: 'balanced', cap: 90, warmupSets: true, focus: { kind: 'performance', entryId: 'squat_bb' } },
];

describe('rep schemes, effort, rest and failure sets on every exercise (section 9 C16, C18, C19)', () => {
  for (const o of SAMPLE) {
    test(JSON.stringify(o), () => {
      const { plan, profile } = generate(o);
      const health = profile.health.flag || profile.conservative.reasons.includes('minor');
      for (const x of exercisesOf(plan)) {
        const e = entryOf(x.entryId);
        const where = `${x.session} ${x.entryId}`;
        assert.ok(onGrid(x.restSeconds), `${where}: rest ${x.restSeconds} on Hevy's grid`);
        const n = workingSetsOf(x);
        assert.ok(n >= 2 && n <= (o.level === 'beginner' ? 4 : 5), `${where}: ${n} working sets`);
        if (x.templateType === 'duration') continue;
        const [lo, hi] = rangeOf(x.repRange);
        assert.ok(Number.isInteger(lo) && Number.isInteger(hi) && lo >= 1 && lo <= hi, `${where}: range ${lo}-${hi}`);
        assert.ok(hi <= (isSmall(e) ? 30 : 15), `${where}: ${hi} within C18's limit for the rep class`);
        for (const s of x.sets) assert.ok(rangeOf(s.repRange) !== null, `${where}: every set is ranged (warm-ups {n, n})`);
        const [rirMin, rirMax] = rangeOf(x.rir);
        assert.ok(rirMin >= 0 && rirMin <= rirMax && rirMax <= 4, `${where}: RIR ${rirMin}-${rirMax}`);
        if (rirMin === 0) assert.ok(e.failure.lowRisk && o.level !== 'beginner' && !health, `${where}: a 0 lower bound needs a failure-low-risk entry`);
        const heavy = x.scheme === 'top_backoff' || x.scheme === 'linear' || e.role === 'main';
        if (heavy) assert.ok(rirMin >= 1, `${where}: heavy compounds stay at least 1 short`);
        if (x.scheme === 'top_backoff') assert.ok(hi <= 6 && rangeOf(x.backoff.repRange ?? x.backoff)[1] <= 6, `${where}: strength ranges within 1-6`);
        for (const s of x.sets) {
          if (s.type === 'failure') assert.ok(e.failure.lowRisk && o.level !== 'beginner' && !health && !heavy, `${where}: a failure set`);
        }
      }
    });
  }
});

describe('order (generator.md 2.10 step 1; test list item 13)', () => {
  test('a muscle focus gets the freshest slot: the first biceps exercise opens every session that has one', () => {
    const plan = generate({ level: 'intermediate', goals: ['mass'], days: 3, planType: 'full_body', cap: 90, supersets: 'no', focus: { kind: 'muscle', muscles: ['biceps'], preferEmphasis: [] } }).plan;
    for (const s of plan.sessions) {
      const i = s.exercises.findIndex((x) => entryOf(x.entryId).muscles.primary.includes('biceps'));
      if (i >= 0) assert.equal(i, 0, `session ${s.key}`);
    }
    assert.ok(plan.sessions.every((s) => s.exercises.some((x) => entryOf(x.entryId).muscles.primary.includes('biceps'))), 'focus room in every session');
  });

  test('with strength in the goals the focus exercise follows the strength main lifts of its session', () => {
    const plan = generate({ level: 'intermediate', goals: ['mass', 'strength'], days: 3, planType: 'full_body', cap: 90, supersets: 'no', focus: { kind: 'muscle', muscles: ['biceps'], preferEmphasis: [] } }).plan;
    for (const s of plan.sessions) {
      const i = s.exercises.findIndex((x) => entryOf(x.entryId).muscles.primary.includes('biceps'));
      const mains = s.exercises.map((x, k) => (x.scheme === 'top_backoff' && ['squat_bb', 'deadlift_bb', 'bench_bb', 'ohp_bb'].includes(x.entryId) ? k : -1)).filter((k) => k >= 0);
      if (i < 0 || mains.length === 0) continue;
      assert.ok(Math.max(...mains) < i, `session ${s.key}: mains ${mains} before the focus exercise ${i}`);
      assert.equal(i, mains.length, `session ${s.key}: the focus exercise comes right after the strength main lifts`);
    }
  });

  // Stage 7 R-06-032 changed this test: the performance focus lift's exposures now open their session ahead of the
  // strength main lifts (it read "strength main lifts and the heavy exposure come before every other exercise").
  test('the performance focus lift\'s exposures, then the strength main lifts, come before every other exercise of their session (C24)', () => {
    const MAIN_FAMILIES = ['squat_bb', 'deadlift_bb', 'bench_bb', 'ohp_bb'];
    for (const o of [
      { level: 'intermediate', goals: ['strength'], days: 3, planType: 'full_body', cap: 90, supersets: 'no' },
      { level: 'intermediate', goals: ['mass', 'strength'], days: 4, planType: 'balanced', cap: 75, focus: { kind: 'performance', entryId: 'bench_bb' }, injuries: [{ region: 'shoulder', severity: 'moderate', tags: ['overhead_press'] }], warmupSets: true },
      { level: 'intermediate', goals: ['mass', 'strength'], days: 3, planType: 'full_body', cap: 60, focus: { kind: 'performance', entryId: 'bench_bb' } },
    ]) {
      const { plan } = generate(o);
      const perf = o.focus?.entryId ?? null;
      for (const s of plan.sessions) {
        const block = s.exercises.map((x) => (isPerfExposure(x, perf) ? 0 : x.scheme === 'top_backoff' && MAIN_FAMILIES.includes(x.entryId) ? 1 : 2));
        assert.deepEqual(block, [...block].sort((a, b) => a - b), `session ${s.key}: ${s.exercises.map((x) => x.entryId)}`);
      }
    }
  });

  // Stage 7 R-06-032 (BRIEF §6 "the user's focus gets the freshest slot"; the lead's reading of R-06-031 and R-06-032):
  // the performance focus lift, or its close variant, opens every session it is in, ahead of the strength main lifts
  // (order class perfExposure 0.25, after the heavy exposure's 0); a muscle focus with strength in the goals still
  // follows the strength main lifts (§6's blend, the test above). The old order put the volume exposure at 1.5, after
  // the squat (the audit's intermediate mass + strength full body 3 x 60).
  for (const [label, run, o, perf] of [
    ['fixture, mass + strength, full body 3 x 60', generate, { level: 'intermediate', goals: ['mass', 'strength'], days: 3, planType: 'full_body', cap: 60, focus: { kind: 'performance', entryId: 'bench_bb' } }, 'bench_bb'],
    ['fixture, strength, full body 3 x 75', generate, { level: 'intermediate', goals: ['strength'], days: 3, planType: 'full_body', cap: 75, focus: { kind: 'performance', entryId: 'bench_bb' } }, 'bench_bb'],
    ['fixture, mass + strength, balanced 4 x 75', generate, { level: 'advanced', goals: ['mass', 'strength'], days: 4, planType: 'balanced', cap: 75, focus: { kind: 'performance', entryId: 'bench_bb' } }, 'bench_bb'],
    ['shipped, mass + strength, full body 3 x 60', generateShipped, { level: 'intermediate', goals: ['mass', 'strength'], days: 3, planType: 'full_body', cap: 60, focus: { kind: 'performance', entryId: 'barbell_bench_press' } }, 'barbell_bench_press'],
    ['shipped, strength, full body 2 x 60', generateShipped, { level: 'intermediate', goals: ['strength'], days: 2, planType: 'full_body', cap: 60, focus: { kind: 'performance', entryId: 'barbell_bench_press' } }, 'barbell_bench_press'],
  ]) {
    test(`${label}: the bench press or its close variant is the first working exercise of every session it is in, the heavy exposure first of all (R-06-032)`, () => {
      const { plan } = run(o);
      let withMain = 0;
      for (const s of plan.sessions) {
        const at = s.exercises.flatMap((x, i) => (isPerfExposure(x, perf) ? [i] : []));
        assert.deepEqual(at, at.map((_, i) => i), `session ${s.key}: ${s.exercises.map((x) => `${x.entryId}(${x.slot.lock ?? x.slot.type})`)}`);
        const heavy = s.exercises.findIndex((x) => x.slot.lock === 'perfHeavy');
        if (heavy >= 0) assert.equal(heavy, 0, `session ${s.key}: the heavy exposure opens it`);
        if (at.length > 0 && s.exercises.some((x) => x.slot.lock === 'strengthMain')) withMain += 1;
      }
      assert.ok(withMain > 0, 'a session holds the focus lift beside a strength main lift, which it now precedes');
    });
  }

  // Stage 6 P7-03: a session ordered its only knee-dominant lift, a low-skill dumbbell squat, after every upper-body
  // anchor of moderate skill, because demand was 2 x fatigue + skill. Inside a class the order key now reads fatigue,
  // then lower-body work (the knee and hip sides), then skill, then creation order.
  test('inside a class the more fatiguing first, then lower-body work, then skill: a low-skill squat is not ordered behind upper-body anchors', () => {
    // One full-body day whose anchors are the goblet squat (fatigue medium, skill low), the barbell RDL (fatigue high),
    // the incline dumbbell press (medium, low) and the pull-up (medium, moderate); the 2 x fatigue + skill demand put the
    // pull-up (6) ahead of the goblet squat (5).
    const exclude = ['hack_squat', 'leg_press', 'bss_db', 'squat_bb', 'reverse_lunge_db', 'cs_row_db', 'cable_row', 'db_row', 'lat_pulldown', 'chin_up_assisted'];
    const plan = generate({ ...INTER, supersets: 'no', mustExclude: exclude }).plan;
    const ids = sessionOf(plan, 'A').exercises.map((x) => x.entryId);
    const anchors = sessionOf(plan, 'A').exercises.filter((x) => x.slot.type === 'anchor').map((x) => x.entryId);
    assert.deepEqual(anchors, ['rdl_bb', 'goblet_squat', 'pull_up', 'incline_db'], ids.join(' '));
    assert.deepEqual(ids.slice(0, 4), anchors, 'the anchors open the session');
  });

  test('trunk work comes last in straight-set sessions (class 5)', () => {
    const plan = generate({ level: 'beginner', goals: ['mass'], days: 3, planType: 'full_body', cap: 60, supersets: 'no' }).plan;
    for (const s of plan.sessions) {
      const trunk = s.exercises.map((x) => TAXONOMY.pattern(entryOf(x.entryId).movementPattern).kind === 'trunk');
      const first = trunk.indexOf(true);
      if (first >= 0) assert.ok(trunk.slice(first).every(Boolean), `session ${s.key}: ${s.exercises.map((x) => x.entryId)}`);
    }
  });
});

describe('superset layout (generator.md 2.10 step 2; DESIGN.md 8.6; test list item 14)', () => {
  for (const o of [
    { level: 'beginner', goals: ['mass'], days: 3, planType: 'full_body', cap: 45 },
    { level: 'advanced', goals: ['lean'], days: 5, planType: 'balanced', cap: 60, injuries: [{ region: 'knee', severity: 'moderate', tags: ['deep_knee_flexion'] }] },
    { level: 'intermediate', goals: ['mass'], days: 4, planType: 'upper_lower', cap: 50, supersets: 'preferred' },
    { level: 'intermediate', goals: ['mass', 'strength'], days: 4, planType: 'balanced', cap: 75, focus: { kind: 'performance', entryId: 'bench_bb' }, injuries: [{ region: 'shoulder', severity: 'moderate', tags: ['overhead_press'] }], warmupSets: true },
  ]) {
    test(`groups numbered from 0 in order of appearance, members adjacent, the fewer-sets member first at rest 0: ${JSON.stringify(o)}`, () => {
      const { plan } = generate(o);
      for (const s of plan.sessions) {
        const groups = s.exercises.map((x) => x.supersetGroup);
        const seen = [...new Set(groups.filter((g) => g !== null))];
        assert.deepEqual(seen, seen.map((_, i) => i), `session ${s.key}: numbering ${groups}`);
        for (const g of seen) {
          const idx = groups.flatMap((v, i) => (v === g ? [i] : []));
          assert.equal(idx.length, 2, `session ${s.key} group ${g}: a pair`);
          assert.equal(idx[1], idx[0] + 1, `session ${s.key} group ${g}: adjacent`);
          const [a, b] = idx.map((i) => s.exercises[i]);
          assert.equal(a.restSeconds, 0, `session ${s.key} group ${g}: the first member rests 0`);
          assert.ok(b.restSeconds >= RULES.get('superset.minRoundRestSec') && onGrid(b.restSeconds), `round rest ${b.restSeconds}`);
          assert.ok(workingSetsOf(a) <= workingSetsOf(b), `session ${s.key} group ${g}: the member with fewer sets goes first`);
        }
      }
    });

    // Stage 6 P5-03, P5-04, P8-02, P8-05: Hevy runs one rest timer per exercise, so the second member's sets beyond its
    // partner's run on the round rest alone; an engine pair (`keepsRest`) has equal sets, or the member with fewer sets
    // is the one the order key ranks first and the round rest covers the other's own rest.
    test(`an engine pair keeps every set's rest and the priority order: an isolation or trunk member never leads a compound, and a longer member's extra sets rest at least its class's low end: ${JSON.stringify(o)}`, () => {
      const { plan } = generate(o);
      const kind = (x) => TAXONOMY.pattern(entryOf(x.entryId).movementPattern).kind;
      let pairs = 0;
      for (const s of plan.sessions) {
        for (let i = 0; i + 1 < s.exercises.length; i += 1) {
          const [a, b] = [s.exercises[i], s.exercises[i + 1]];
          if (a.supersetGroup === null || a.supersetGroup !== b.supersetGroup) continue;
          pairs += 1;
          if (kind(b) === 'compound') assert.equal(kind(a), 'compound', `session ${s.key}: ${a.entryId} leads ${b.entryId}`);
          if (workingSetsOf(a) !== workingSetsOf(b)) {
            assert.ok(b.restSeconds >= b.restLow, `session ${s.key}: ${b.entryId}'s extra sets rest ${b.restSeconds} s, below its ${b.restLow} s`);
          }
        }
      }
      assert.ok(pairs > 0, 'the profile uses supersets');
    });
  }
});

describe('warm-up sets (DESIGN.md 8.5; generator.md 2.10 step 3; test list item 33)', () => {
  const side = (x) => TAXONOMY.pattern(entryOf(x.entryId).movementPattern).side;
  const compound = (x) => TAXONOMY.pattern(entryOf(x.entryId).movementPattern).kind === 'compound';
  const region = (x) => (['push', 'pull'].includes(side(x)) ? 'upper' : ['knee', 'hip'].includes(side(x)) ? 'lower' : null);

  test('without the preference no session holds a warm-up set', () => {
    for (const x of exercisesOf(generate({ level: 'beginner', goals: ['mass'], days: 3, planType: 'full_body', cap: 60 }).plan)) {
      assert.equal(warmupCountOf(x), 0, x.entryId);
    }
  });

  test('with it: ramp sets only before the first compound of each region, 8 and 5 reps at 50 and 70 %, typed warmup', () => {
    // Straight sets, so the final layout is the order key's order, on which warm-ups are assigned (2.10 step 3).
    const plan = generate({ level: 'beginner', goals: ['mass'], days: 3, planType: 'full_body', cap: 60, supersets: 'no', warmupSets: true }).plan;
    for (const s of plan.sessions) {
      const done = new Set();
      for (const x of s.exercises) {
        const r = compound(x) ? region(x) : null;
        const first = r !== null && !done.has(r) && ['weight_reps', 'bodyweight_weighted'].includes(x.templateType);
        if (r !== null) done.add(r);
        const warm = (x.sets ?? []).filter((y) => y.type === 'warmup');
        if (!first) {
          assert.equal(warm.length, 0, `${s.key} ${x.entryId}`);
          continue;
        }
        assert.deepEqual(warm.map((y) => [rangeOf(y.repRange), y.loadPct]), [[[8, 8], 50], [[5, 5], 70]], `${s.key} ${x.entryId}`);
        assert.equal(warmupCountOf(x), 2);
      }
    }
  });

  test('before a strength main lift the ramp has three sets: 8, 5 and 3 reps at 50, 70 and 85 %', () => {
    const plan = generate({ level: 'intermediate', goals: ['strength'], days: 3, planType: 'full_body', cap: 90, warmupSets: true }).plan;
    for (const s of plan.sessions) {
      const first = s.exercises[0];
      assert.equal(first.scheme, 'top_backoff', `session ${s.key} opens with a strength main lift`);
      assert.deepEqual(first.sets.filter((y) => y.type === 'warmup').map((y) => [rangeOf(y.repRange), y.loadPct]), [[[8, 8], 50], [[5, 5], 70], [[3, 3], 85]]);
    }
  });

  // Stage 7 R-06-035: a pair laid out at its earlier member's position can bring a loaded compound of a region ahead of
  // the one the order key ranks first (the audit: the row of a split squat + row pair at #1 without ramp sets, the
  // dumbbell bench press at #4 with them), so ramp sets go to the first loaded compound of each region in the order
  // Hevy shows, and every estimate times them there.
  for (const [label, run, o] of [
    ['shipped intermediate mass full body 2 x 45', generateShipped, { level: 'intermediate', goals: ['mass'], days: 2, planType: 'full_body', cap: 45, warmupSets: true }],
    ['shipped intermediate lean full body 3 x 75', generateShipped, { level: 'intermediate', goals: ['lean'], days: 3, planType: 'full_body', cap: 75, warmupSets: true }],
    ['shipped intermediate mass full body 3 x 50', generateShipped, { level: 'intermediate', goals: ['mass'], days: 3, planType: 'full_body', cap: 50, warmupSets: true }],
    ['fixture beginner full body 3 x 45', generate, { level: 'beginner', goals: ['mass'], days: 3, planType: 'full_body', cap: 45, warmupSets: true }],
    ['fixture intermediate upper/lower 4 x 50, supersets preferred', generate, { level: 'intermediate', goals: ['mass'], days: 4, planType: 'upper_lower', cap: 50, supersets: 'preferred', warmupSets: true }],
  ]) {
    test(`${label}, supersets allowed: ramp sets only before the first loaded compound of each region in the order Hevy shows (R-06-035)`, () => {
      const out = run(o);
      const pattern = (x) => TAXONOMY.pattern(out.db.entries.get(x.entryId).movementPattern);
      let pairedCompounds = 0;
      for (const s of out.plan.sessions) {
        const done = new Set();
        for (const x of s.exercises) {
          const p = pattern(x);
          const r = p?.kind === 'compound' ? (['push', 'pull'].includes(p.side) ? 'upper' : ['knee', 'hip'].includes(p.side) ? 'lower' : null) : null;
          const first = r !== null && !done.has(r) && ['weight_reps', 'bodyweight_weighted'].includes(x.templateType);
          if (first) done.add(r);
          if (r !== null && x.supersetGroup !== null) pairedCompounds += 1;
          const warm = (x.sets ?? []).filter((y) => y.type === 'warmup').length;
          assert.equal(warm > 0, first, `${s.key} ${x.entryId}: ${warm} ramp sets; ${s.exercises.map((y) => `${y.entryId}${y.supersetGroup === null ? '' : `[${y.supersetGroup}]`}`).join(' ')}`);
          assert.equal(warmupCountOf(x), warm, `${s.key} ${x.entryId}`);
        }
        assert.equal(s.estimatedSec, oracleSessionSec(s, out.rules, out.db, { warmupSets: true }), `${s.key}: the estimate times the ramp sets where they are`);
      }
      if (run === generateShipped && o.days === 2) assert.ok(pairedCompounds > 0, 'a pair holds a compound, the case the rule is for');
    });
  }

  // D-062 (Stage 6 P8-03; DESIGN.md 8.3, 8.5): the ramp sets cost the same time whether the routine writes them or the
  // routine note describes them, so the estimate holds the warm-up the lifter is told to do either way.
  test('warm-up sets cost time but never count as volume, written or described: with room to spare the working sets, weekly sets and estimates are equal', () => {
    const base = { level: 'beginner', goals: ['mass'], days: 3, planType: 'full_body', cap: 120 };
    const off = generate(base).plan;
    const on = generate({ ...base, warmupSets: true }).plan;
    for (const m of Object.keys(off.weekly.muscles ?? {})) assert.equal(weeklyOf(on, m).sets, weeklyOf(off, m).sets, m);
    for (const s of off.sessions) assert.deepEqual(s.exercises.map((x) => [x.entryId, workingSetsOf(x)]), sessionOf(on, s.key).exercises.map((x) => [x.entryId, workingSetsOf(x)]), s.key);
    const total = (plan) => plan.sessions.reduce((t, s) => t + s.estimatedSec, 0);
    const ramps = exercisesOf(on).reduce((t, x) => t + warmupCountOf(x), 0);
    assert.ok(ramps > 0);
    assert.equal(exercisesOf(off).reduce((t, x) => t + warmupCountOf(x), 0), 0, 'described ramp sets are no sets of the plan');
    assert.equal(total(on), total(off), 'the written and the described ramp sets cost the same time');
    const unwarmed = (plan) => plan.sessions.reduce((t, s) => t + oracleSessionSec(s, RULES, undefined, { warmupSets: true }), 0);
    assert.equal(total(off) - unwarmed(off), 90 * ramps, 'each described ramp set costs time.warmupSetSec (90 s), as a written one');
  });
});

describe('described ramp sets (D-062; DESIGN.md 8.3, 8.5; Stage 6 P8-03)', () => {
  const ix = indexTaxonomy(TAXONOMY);
  const ctx = (warmupSets) => ({ warmupSets, R: RULES, taxonomy: TAXONOMY });

  test('the routine note states the number the time model counts: routine.warmup names warmup.ramp.default\'s length, routine.warmupOne the short cap\'s 1', () => {
    const notes = JSON.parse(fs.readFileSync(new URL('../../data/notes/en.json', import.meta.url), 'utf8'));
    const text = notes.phrases['routine.warmup'];
    assert.equal(typeof text, 'string', 'en.json holds routine.warmup');
    // Stage 6 P1L-01 (changes the earlier "before the first upper-body and first lower-body lift"): the phrase names
    // the lifts `describedWarmup` places the ramp sets before ({lifts}); the number is what the time model counts.
    assert.match(text, new RegExp(`\\b${RULES.get('warmup.ramp').default.length} light ramp sets before \\{lifts\\}\\.$`));
    assert.match(notes.phrases['routine.warmupOne'], new RegExp(`\\b${fn('describedRampCount')(RULES, 30)} light ramp set before \\{lifts\\}\\.$`));
  });

  // DESIGN.md 8.5, 10.3 (Stage 6 P1L-01, P4L-01): the routine note's warm-up line reads describedWarmup, which gives the
  // ramp sets per region and the places describedRampSets counts them at, so the note and every estimate agree.
  test('describedWarmup gives the number and the places describedRampSets counts, in every case above', () => {
    const cases = [
      [ctx(false), ['rdl_bb', 'hack_squat', 'cs_row_db', 'chest_press_m', 'face_pull', 'cable_crunch']],
      [ctx(false), ['face_pull', 'chest_press_m', 'cs_row_db', 'leg_press']],
      [ctx(false), ['pull_up', 'cs_row_db']],
      [{ ...ctx(false), capMin: 30 }, ['rdl_bb', 'hack_squat', 'cs_row_db', 'chest_press_m']],
      [{ ...ctx(false), profile: { sessionCapMin: 30, acceptedDecisions: [{ code: 'CAP_OVERRIDE', scope: {}, value: 35 }] } }, ['cs_row_db', 'leg_press']],
      [ctx(false), ['face_pull', 'cable_crunch']],
    ];
    for (const [c, ids] of cases) {
      const entries = ids.map((id) => entryOf(id));
      const counts = fn('describedRampSets')(c, entries);
      const { sets, places } = fn('describedWarmup')(c, entries);
      assert.deepEqual(places, counts.flatMap((n, i) => (n > 0 ? [i] : [])), ids.join(', '));
      assert.ok(places.every((i) => counts[i] === sets), ids.join(', '));
      assert.ok(places.length <= 2, 'one upper and one lower at most');
    }
    assert.deepEqual(fn('describedWarmup')(ctx(true), ['rdl_bb'].map((id) => entryOf(id))), { sets: 0, places: [] }, 'nothing described when the routine writes them');
    assert.deepEqual(fn('describedWarmup')(ctx(false), ['rdl_bb', 'cs_row_db'].map((id) => entryOf(id))), { sets: 2, places: [0, 1] });
    for (const [c, entries] of [[{ warmupSets: 'no', R: RULES, taxonomy: TAXONOMY }, []], [ctx(false), null], [{ warmupSets: false, R: RULES }, []]]) {
      assert.throws(() => fn('describedWarmup')(c, entries), (e) => e.code === 'INPUT_INVALID', JSON.stringify(c));
    }
  });

  test('two before the first compound of each region in the order given, loaded types only, also before a strength main lift; none when written', () => {
    const ids = ['rdl_bb', 'hack_squat', 'cs_row_db', 'chest_press_m', 'face_pull', 'cable_crunch'];
    assert.deepEqual(fn('describedRampSets')(ctx(false), ids.map((id) => entryOf(id))), [2, 0, 2, 0, 0, 0]);
    assert.deepEqual(fn('describedRampSets')(ctx(true), ids.map((id) => entryOf(id))), [0, 0, 0, 0, 0, 0]);
    // The order decides: the face pull is an isolation; the press first takes the upper ramp.
    assert.deepEqual(fn('describedRampSets')(ctx(false), ['face_pull', 'chest_press_m', 'cs_row_db', 'leg_press'].map((id) => entryOf(id))), [0, 2, 0, 2]);
    // Stage 6 P1F-04 (changes the earlier rule "a region whose first compound is not loaded takes none and is done"):
    // an unloaded compound (the pull-up, reps_only) takes none and leaves the region open, so the first loaded compound
    // after it (the row) takes the upper ramp.
    assert.equal(entryOf('pull_up').hevy.type, 'reps_only');
    assert.deepEqual(fn('describedRampSets')(ctx(false), ['pull_up', 'cs_row_db'].map((id) => entryOf(id))), [0, 2]);
    // An exercise outside the database is no compound for the rule, and the indexed taxonomy reads like the loaded one.
    assert.deepEqual(fn('describedRampSets')({ warmupSets: false, R: RULES, ix }, [null, undefined, entryOf('squat_bb')]), [0, 0, 2]);
  });

  test('it fails closed: warmupSets given must be a boolean, the entries a list and the taxonomy given', () => {
    for (const [c, entries] of [[{ warmupSets: 'no', R: RULES, taxonomy: TAXONOMY }, []], [ctx(false), null], [{ warmupSets: false, R: RULES }, []]]) {
      assert.throws(() => fn('describedRampSets')(c, entries), (e) => e.code === 'INPUT_INVALID', JSON.stringify(c));
    }
  });

  // D-074 (changes the earlier refusal of a missing warmupSets): a missing value describes the ramp sets, as the
  // routine note does when the profile does not ask for them written.
  test('a missing warmupSets describes them (D-074)', () => {
    const ids = ['rdl_bb', 'hack_squat', 'cs_row_db'];
    for (const c of [{ R: RULES, taxonomy: TAXONOMY }, { warmupSets: null, R: RULES, taxonomy: TAXONOMY }]) {
      assert.deepEqual(fn('describedRampSets')(c, ids.map((id) => entryOf(id))), [2, 0, 2], JSON.stringify(c));
    }
  });

  // D-074 (Stage 6 P4F-02): at a session cap of 30 minutes or less the note describes 1 ramp set per region, and the
  // estimate counts what the note says; the cap comes from capMin, else from the profile (an accepted CAP_OVERRIDE, else
  // sessionCapMin); without a cap the full count applies.
  test('one ramp set per region at a cap of 30 minutes or less, two above it (D-074)', () => {
    const ids = ['rdl_bb', 'hack_squat', 'cs_row_db', 'chest_press_m'];
    const entries = ids.map((id) => entryOf(id));
    const at = (extra) => fn('describedRampSets')({ ...ctx(false), ...extra }, entries);
    assert.deepEqual(at({ capMin: 30 }), [1, 0, 1, 0]);
    assert.deepEqual(at({ capMin: 25 }), [1, 0, 1, 0]);
    assert.deepEqual(at({ capMin: 31 }), [2, 0, 2, 0]);
    assert.deepEqual(at({}), [2, 0, 2, 0]);
    assert.deepEqual(at({ profile: { sessionCapMin: 30, acceptedDecisions: [] } }), [1, 0, 1, 0]);
    assert.deepEqual(at({ profile: { sessionCapMin: 30, acceptedDecisions: [{ code: 'CAP_OVERRIDE', scope: {}, value: 35 }] } }), [2, 0, 2, 0], 'an accepted CAP_OVERRIDE is the plan\'s cap');
    assert.deepEqual(at({ capMin: 45, profile: { sessionCapMin: 30 } }), [2, 0, 2, 0], 'capMin wins over the profile');
    assert.deepEqual(at({ capMin: 30, warmupSets: true }), [0, 0, 0, 0], 'none when the routine writes them');
    assert.equal(fn('describedRampCount')(RULES, 30), 1);
    assert.equal(fn('describedRampCount')(RULES, 60), RULES.get('warmup.ramp').default.length);
    assert.equal(fn('planCapMin')({ sessionCapMin: 40, acceptedDecisions: [{ code: 'CAP_OVERRIDE', scope: { session: 'A' }, value: 50 }] }), 40, 'only a plan-wide override counts');
  });

  // D-074: a slot that writes its own ramp sets (a ramp adopted from the app while the note describes them) is
  // described only max(0, n - written).
  // Stage 7 R-06-001: D-074's cap and count are the rules file's warmup.shortCap, never literals in layout.mjs.
  test('the short-cap ramp is read from warmup.shortCap: a tuned cap and count move the described ramp sets (R-06-001)', () => {
    const count = fn('describedRampCount');
    assert.deepEqual([count(RULES, 30), count(RULES, 31), count(RULES, null)], [1, 2, 2], 'the 6b default {maxCapMin 30, rampSets 1}');
    const at45 = rulesWith({ 'warmup.shortCap': { maxCapMin: 45, rampSets: 1 } });
    assert.deepEqual([count(at45, 40), count(at45, 45), count(at45, 46)], [1, 1, 2]);
    assert.equal(count(rulesWith({ 'warmup.shortCap': { maxCapMin: 30, rampSets: 2 } }), 30), 2, 'a short cap of 2 sets describes 2');
    const entries = ['rdl_bb', 'cs_row_db', 'leg_press'].map((id) => entryOf(id));
    assert.deepEqual(fn('describedRampSets')({ warmupSets: false, R: at45, taxonomy: TAXONOMY, capMin: 45 }, entries), [1, 1, 0]);
    assert.deepEqual(fn('describedWarmup')({ warmupSets: false, R: at45, taxonomy: TAXONOMY, capMin: 45 }, entries), { sets: 1, places: [0, 1] });
    assert.deepEqual(fn('describedRampSets')({ warmupSets: false, R: RULES, taxonomy: TAXONOMY, capMin: 45 }, entries), [2, 2, 0]);
  });

  test('without a usable warmup.shortCap a capped count fails closed, naming the key; with no cap the full ramp needs none (R-06-001)', () => {
    const count = fn('describedRampCount');
    const isShortCap = (e) => e.code === 'RULES_INVALID' && e.details?.key === 'warmup.shortCap';
    assert.throws(() => count(rulesWithout('warmup.shortCap'), 30), isShortCap);
    for (const bad of [{ maxCapMin: 30 }, { maxCapMin: 0, rampSets: 1 }, { maxCapMin: 30, rampSets: 0 }, { maxCapMin: 30, rampSets: 1.5 }, 30]) {
      const R = { version: RULES.version, hash: RULES.hash, get: (k) => (k === 'warmup.shortCap' ? bad : RULES.get(k)), meta: (k) => RULES.meta(k) };
      assert.throws(() => count(R, 30), isShortCap, JSON.stringify(bad));
    }
    assert.equal(count(rulesWithout('warmup.shortCap'), null), 2);
  });

  test('an exercise that writes ramp sets of its own is described only the rest (D-074)', () => {
    const entries = ['rdl_bb', 'hack_squat', 'cs_row_db'].map((id) => entryOf(id));
    assert.deepEqual(fn('describedRampSets')(ctx(false), entries, [1, 0, 3]), [1, 0, 0]);
    assert.deepEqual(fn('describedRampSets')({ ...ctx(false), capMin: 30 }, entries, [1, 0, 0]), [0, 0, 1]);
    assert.deepEqual(fn('describedRampSets')(ctx(false), entries, [null, undefined, 'x']), [2, 0, 2], 'no whole number written: 0');
  });

  // Stage 6 P1F-04: an unloaded lower-body compound first (a bodyweight hinge after an in-app reorder) takes no ramp,
  // and the first loaded lower-body compound after it takes the region's ramp sets; written ramps follow the same rule.
  test('an unloaded compound leading its region leaves the ramp to the first loaded one, described and written (P1F-04)', () => {
    const backExt = toyEntry('rdl_bb', { id: 'toy_back_ext_bw', templateId: 'F00000B1', title: 'Toy Back Extension', type: 'reps_only' }, (e) => {
      e.muscles = { primary: ['erectors'], secondary: ['glutes', 'hamstrings'], emphasis: [] };
      e.equipment = { class: 'bodyweight', requires: [], loadClass: null };
    });
    const entries = [backExt, entryOf('leg_press'), entryOf('cs_row_db'), entryOf('hack_squat')];
    assert.deepEqual(fn('describedRampSets')(ctx(false), entries), [0, 2, 2, 0]);
    const G = { warmupSets: true, R: RULES, ix };
    const ramps = fn('rampsInOrder')(G, entries.map((entry) => ({ entry, strengthMain: false })));
    assert.deepEqual(ramps.map((r) => r.length), [0, 2, 2, 0]);
  });

  for (const planType of ['full_body', 'upper_lower']) {
    test(`${planType}, warm-ups described: every estimate holds the described ramp sets on the session's order, and every session still fits its budget`, () => {
      const out = generate({ level: 'intermediate', goals: ['mass'], days: 4, planType, cap: 45, warmupSets: false });
      let described = 0;
      for (const s of out.plan.sessions) {
        const ramps = fn('describedRampSets')(ctx(false), s.exercises.map((x) => entryOf(x.entryId)));
        described += ramps.reduce((t, n) => t + n, 0);
        assert.equal(s.estimatedSec, oracleSessionSec(s, RULES, undefined, { warmupSets: false }), s.key);
        assert.equal(s.estimatedSec - oracleSessionSec(s, RULES, undefined, { warmupSets: true }), 90 * ramps.reduce((t, n) => t + n, 0), s.key);
        assert.ok(s.estimatedSec <= out.plan.budget.budgetSec || out.plan.status === 'infeasible', `${s.key} fits`);
        for (const x of s.exercises) assert.equal(warmupCountOf(x), 0, 'no ramp set is written');
      }
      assert.ok(described > 0, 'the plan has ramp sets to describe');
      assert.equal(out.plan.status === 'infeasible', false);
    });
  }
});

describe('a strength main lift off the barbell (generator.md 2.7, 6.8; test list item 48)', () => {
  // A toy database-main Smith machine bench (a copy of the barbell bench: weight_reps, lift family bench_press, strength
  // tier top, its shoulder caution) of equipment class smith, and a commercial gym without a barbell: the Smith bench is
  // the best strength-tier main entry of the bench family, so it takes strength.mainLiftsPerWeek's 2 bench locks.
  const smith = toyEntry('bench_bb', { id: 'toy_bench_smith', templateId: 'F0000007', title: 'Toy Bench Press (Smith Machine)' }, (e) => {
    e.equipment = { class: 'smith', requires: [['smith_machine'], ['flat_bench']], loadClass: null };
  });
  const noBarbell = { location: 'commercial_gym', items: [...GYM_ITEMS], confirmed: ['hack_squat_machine'], exclude: ['barbell'] };
  const profile = { level: 'intermediate', goals: ['mass', 'strength'], days: 3, planType: 'full_body', cap: 90, equipment: noBarbell };
  const run = () => generate(profile, { db: makeDb([...FIXTURE_ENTRIES, smith]) });

  test('the Smith machine bench, locked as a strength main lift, gets top_backoff: top set 3-5 at RIR 1-2, back-off 5-6 at RIR 2-3, rest 180', () => {
    const { plan, db } = run();
    assert.equal(exercisesOf(plan).some((x) => entryOf(x.entryId, db).equipment.class === 'barbell'), false, 'no barbell entry without a barbell');
    const benches = exercisesOf(plan).filter((x) => x.entryId === 'toy_bench_smith');
    assert.equal(benches.length, 2, 'strength.mainLiftsPerWeek: bench 2, one per lock');
    for (const x of benches) {
      const at = `${x.session} ${x.key}`;
      assert.equal(x.scheme, 'top_backoff', at);
      assert.deepEqual([rangeOf(x.repRange), rangeOf(x.rir)], [[3, 5], [1, 2]], `${at}: top set`);
      assert.deepEqual([rangeOf(x.backoff.repRange), rangeOf(x.backoff.rir)], [[5, 6], [2, 3]], `${at}: back-off sets`);
      assert.equal(x.restDefault, 180, at);
      assert.equal(workingSetsOf(x), 4, `${at}: sets.main for an intermediate`);
      const working = x.sets.filter((y) => y.type !== 'warmup').map((y) => rangeOf(y.repRange));
      assert.deepEqual(working, [[3, 5], [5, 6], [5, 6], [5, 6]], `${at}: the top set first, then the back-off sets`);
    }
  });

  test('the shared validator\'s C18 passes on it: no REP_SCHEME finding, and no GENERATOR_SELF_CHECK at generation or assembly', () => {
    const out = run();
    const benches = exercisesOf(out.plan).filter((x) => x.entryId === 'toy_bench_smith').map((x) => x.key);
    const draft = draftOf(out);
    const repScheme = draft.draft.findings.filter((f) => f.code === 'REP_SCHEME');
    assert.deepEqual(repScheme.map((f) => scopeOf(f)), [], 'C18 holds on every slot');
    assert.ok(!draft.draft.validation.blocking.some((b) => String(b).startsWith('REP_SCHEME')), JSON.stringify(draft.draft.validation.blocking));
    for (const key of benches) {
      const slot = draft.prescription.sessions.flatMap((s) => s.slots).find((y) => y.key === key);
      const track = draft.prescription.tracks[slot.trackId];
      assert.equal(track.method, 'top_backoff', key);
      assert.deepEqual([track.rx.topSet.repRange, track.rx.backoff.repRange], [[3, 5], [5, 6]], key);
    }
  });
});

describe('carries (generator.md 2.7 carry row, 2.8, 6.6; DESIGN.md 8.3, C18)', () => {
  // Toy carries, copies of the dumbbell calf raise (setup low, portable) on the carry pattern with forearms and traps as
  // primaries: one by distance (short_distance_weight, database cap 85 m) and one by duration (weight_duration, cap
  // 75 s). Each is must-included in a one-day custom session; the database holds only it, so no other exercise joins.
  // 2.7: the distance or duration per set starts at half the database cap rounded down to progression.carry's step
  // (5 m, 5 s): 42.5 m -> 40 m, 37.5 s -> 35 s; no reps and no RIR; rest 90 / 60 (rest class isolation).
  const carry = (id, templateId, type, caps) =>
    toyEntry('calf_db', { id, templateId, title: `Toy ${id}`, type }, (e) => {
      Object.assign(e, { movementPattern: 'carry', tags: [], swaps: [], ...caps });
      e.muscles = { primary: ['forearms', 'traps'], secondary: ['abs'], emphasis: [] };
    });
  const byDistance = carry('toy_walk_distance', 'F0000008', 'short_distance_weight', { distanceCapM: 85, durationCapSec: null });
  const byDuration = carry('toy_walk_duration', 'F0000009', 'weight_duration', { distanceCapM: null, durationCapSec: 75 });
  const plan = (entry, extra = {}) => {
    const o = { level: 'intermediate', goals: ['mass'], days: 1, planType: 'custom', customSessions: [{ muscles: ['forearms', 'traps', 'abs'] }], cap: 60, mustInclude: [entry.id], ...extra };
    const db = makeDb([entry]);
    return { ...generate(o, { db }), db };
  };

  test('a carry by distance: 40 m per set (half of 85 m on the 5 m step), no reps, rest 90 (low 60)', () => {
    const { plan: p } = plan(byDistance);
    const x = sessionOf(p, 'A').exercises[0];
    assert.equal(x.entryId, 'toy_walk_distance');
    assert.equal(x.scheme, 'carry');
    assert.deepEqual(rangeOf(x.distanceM), [40, 40]);
    assert.deepEqual([x.restDefault, x.restLow ?? 60], [90, 60]);
    for (const set of x.sets.filter((y) => y.type !== 'warmup')) {
      assert.ok(set.repRange === undefined || set.repRange === null, 'a carry set carries no reps (C18)');
      assert.deepEqual(rangeOf(set.distanceM ?? x.distanceM), [40, 40]);
    }
  });

  test('6.6\'s farmer\'s walk row: 3 x 40 m at rest 90 works 405 s (60 + 3 x (40 x 1 + 15) + 2 x 90), a 705 s session', () => {
    const { plan: p, db } = plan(byDistance, { overrides: { setsDelta: [{ session: 'A', entryId: 'toy_walk_distance', sets: 3 }] } });
    const s = sessionOf(p, 'A');
    assert.equal(workingSetsOf(s.exercises[0]), 3);
    assert.equal(s.estimatedSec, 705);
    assert.equal(s.estimatedSec, oracleSessionSec(s, RULES, db, { warmupSets: false }));
  });

  test('a carry by duration: 35 s per set (half of 75 s on the 5 s step), no reps; 2 x 35 s at rest 90 works 250 s', () => {
    const { plan: p, db } = plan(byDuration);
    const s = sessionOf(p, 'A');
    const x = s.exercises[0];
    assert.equal(x.scheme, 'carry');
    assert.deepEqual(rangeOf(x.durationSec), [35, 35]);
    for (const set of x.sets.filter((y) => y.type !== 'warmup')) assert.ok(set.repRange === undefined || set.repRange === null, 'no reps (C18)');
    assert.equal(s.estimatedSec, 300 + 60 + 2 * (35 + 15) + 90);
    assert.equal(s.estimatedSec, oracleSessionSec(s, RULES, db, { warmupSets: false }));
    assert.equal(findingsOf(p, 'REP_SCHEME').length, 0);
  });

  test('a carry has no effort target (2.7: "no reps and no RIR"; progression-and-versions.md 2.23, R-04-082)', () => {
    for (const entry of [byDistance, byDuration]) {
      const x = sessionOf(plan(entry).plan, 'A').exercises[0];
      assert.equal(x.rir ?? null, null, `${entry.id}: ${JSON.stringify(x.rir)}`);
    }
  });

  test('a carry rests in the isolation class (8.1 change 83): its 90 s default and 60 s low lie in isolation [60, 120], outside compound', () => {
    const [lo, hi] = RULES.get('rest.ranges').isolation;
    for (const entry of [byDistance, byDuration]) {
      const x = sessionOf(plan(entry).plan, 'A').exercises[0];
      for (const r of [x.restDefault, x.restSeconds]) assert.ok(r >= lo && r <= hi, `${entry.id}: ${r}`);
      assert.ok(x.restDefault < RULES.get('rest.ranges').compound[0], `${entry.id}: not the compound class`);
    }
  });

  test('a plan holding a carry assembles and passes the shared validator, never GENERATOR_SELF_CHECK (S4-10 review R01)', () => {
    for (const entry of [byDistance, byDuration]) {
      const out = plan(entry);
      let draft;
      assert.doesNotThrow(() => {
        draft = draftOf(out);
      }, entry.id);
      if (out.plan.status === 'ok') assert.deepEqual(draft.draft.validation.blocking, [], `${entry.id}: an ok plan's draft passes`);
      assert.equal(draft.draft.findings.some((f) => f.code === 'REP_SCHEME'), false, entry.id);
      const slot = draft.prescription.sessions[0].slots.find((y) => y.entryId === entry.id);
      const track = draft.prescription.tracks[slot.trackId];
      const amount = entry.hevy.type === 'short_distance_weight' ? track.rx.distanceM : track.rx.durationSec;
      assert.deepEqual([track.method, Number.isInteger(amount) && amount > 0, track.rx.repRange], ['carry', true, null], entry.id);
      const onSlot = draft.draft.findings.filter((f) => scopeOf(f).slot === slot.key && f.severity !== 'info').map((f) => f.code);
      assert.deepEqual(onSlot, [], `${entry.id}: no finding above info on the carry's slot (the toy lists no swaps, so SWAP_NONE is its info)`);
    }
  });

  test('the carry\'s track stores the compound effort row of the lifter\'s level with 2.7\'s adjustments (DESIGN.md 6c): intermediate 1-2, returning intermediate 2-3, beginner 2-3', () => {
    const effortOf = (extra) => {
      const out = plan(byDistance, extra);
      const draft = draftOf(out);
      const slot = draft.prescription.sessions[0].slots.find((y) => y.entryId === 'toy_walk_distance');
      const t = draft.prescription.tracks[slot.trackId];
      assert.equal(t.method, 'carry');
      return [t.rx.effort.rirMin, t.rx.effort.rirMax];
    };
    assert.deepEqual(effortOf({}), [1, 2], 'rx.doubleCompound.rirOther');
    assert.deepEqual(effortOf({ returning: true }), [2, 3], 'conservative +1');
    assert.deepEqual(effortOf({ level: 'beginner' }), [2, 3], 'rx.doubleCompound.rirBeginner');
  });
});

describe('a double track\'s base range when the entry\'s default barely overlaps the category\'s (generator.md 2.7; DESIGN.md 8.1 change 134)', () => {
  // Toy copies of the lying leg curl (knee_flexion, an isolation pattern: rx.doubleIsolation 10-15) as bodyweight
  // reps_only entries, like the Nordic curl and the glute-ham raise, each must-included; and a toy copy of the leg press
  // (squat, rx.doubleCompound beginner 8-12, other 6-10). 2.7: the overlap of the two ranges, unless it holds fewer than
  // two rep counts, when the entry's default is the base range as given; a reps_only track shows [lo, repsCap] (PRO 2.10).
  const bodyweightCurl = (id, templateId, repRange, repsCap) =>
    toyEntry('leg_curl_lying', { id, templateId, title: `Toy ${id}`, type: 'reps_only' }, (e) => {
      e.coaching.defaults.hypertrophy.repRange = repRange;
      e.repsCap = repsCap;
      e.failure = { ...e.failure, lowRisk: false };
      e.equipment = { class: 'bodyweight', requires: [['floor']], loadClass: null };
    });
  const nordic = bodyweightCurl('toy_nordic', 'F00000A1', [5, 8], 8);
  const ghr = bodyweightCurl('toy_ghr', 'F00000A2', [6, 10], 12);
  const twoCounts = bodyweightCurl('toy_curl_two', 'F00000A3', [8, 11], 15);
  const press = toyEntry('leg_press', { id: 'toy_press_high', templateId: 'F00000A4', title: 'Toy Leg Press High' }, (e) => {
    e.coaching.defaults.hypertrophy.repRange = [12, 15];
  });
  const run = (entry, level) => {
    const out = generate({ level, goals: ['mass'], days: 3, planType: 'full_body', cap: 60, mustInclude: [entry.id] }, { db: makeDb([...FIXTURE_ENTRIES, entry]) });
    const draft = draftOf(out);
    const slots = draft.prescription.sessions.flatMap((s) => s.slots.map((slot) => ({ ...slot, session: s.key })));
    const slot = slots.find((y) => y.entryId === entry.id);
    const note = draft.draft.notes[slot.session][slot.key].lines;
    const blocks = draft.draft.validation.blocking.filter((b) => b.includes(slot.trackId) || b.includes(`:${slot.session}:${slot.key}`));
    return { x: find(out.plan, entry.id), track: draft.prescription.tracks[slot.trackId], note, blocks, findings: draft.draft.findings };
  };

  for (const level of ['beginner', 'intermediate']) {
    // Stage 6 P3-11 (S4-12's phrasebook): at the cap with no heavier step the PROGRESS line says to stay there while
    // recalculate-plan looks for the next step, instead of "ask for a harder variation".
    test(`${level}: a default of 5-8 lies below the isolation 10-15, so the base range is 5-8, and with repsCap 8 the Nordic-like curl reads "2 x 5-8" and stays at 8 while recalculation looks for a next step`, () => {
      const { x, track, note, blocks, findings } = run(nordic, level);
      assert.equal(x.scheme, 'double');
      assert.deepEqual(rangeOf(x.repRange), [5, 8]);
      assert.deepEqual([track.base.repRange, track.rx.repRange], [[5, 8], [5, 8]]);
      assert.match(note.DO, /^DO: \d+ x 5-8, /);
      assert.equal(note.PROGRESS, 'PROGRESS: all sets at 8 -> stay there; recalculate-plan looks for a next step.');
      assert.deepEqual(blocks, [], 'no REP_SCHEME or PROGRESSION_INVARIANT block on the track');
      assert.equal(findings.some((f) => f.code === 'REP_SCHEME'), false);
    });
  }

  test('a default of 6-10 meets the isolation 10-15 only at 10, so the base is 6-10; with repsCap 12 the track shows 6-12 (the glute-ham raise)', () => {
    const { x, track, note, blocks } = run(ghr, 'intermediate');
    assert.deepEqual(rangeOf(x.repRange), [6, 10]);
    assert.deepEqual([track.base.repRange, track.rx.repRange], [[6, 10], [6, 12]]);
    assert.equal(note.PROGRESS, 'PROGRESS: all sets at 12 -> stay there; recalculate-plan looks for a next step.');
    assert.deepEqual(blocks, []);
  });

  test('an overlap of two rep counts is kept: a default of 8-11 against 10-15 gives 10-11', () => {
    assert.deepEqual(rangeOf(run(twoCounts, 'intermediate').x.repRange), [10, 11]);
  });

  test('a loaded double track: a compound default of 12-15 is disjoint from the intermediate 6-10, so it takes 12-15; without a load the track shows it', () => {
    const { x, track, blocks } = run(press, 'intermediate');
    assert.equal(x.scheme, 'double');
    assert.deepEqual(rangeOf(x.repRange), [12, 15]);
    assert.deepEqual([track.base.repRange, track.rx.repRange], [[12, 15], [12, 15]]);
    assert.deepEqual(blocks, []);
  });

  // D-091 (R-06-057) changed the beginner half of the case above, which read "meets the beginner 8-12 at 12, so both
  // take 12-15": the must-included press fills the beginner's knee anchor, so it is a main lift on a linear track at 8
  // fixed reps, and an entry's default narrows no linear range (generator.md 2.7).
  test('a beginner\'s loaded compound anchor lift is linear whatever its default: the must-included press fills the knee anchor at 8 fixed reps (D-091)', () => {
    const { x, track, blocks } = run(press, 'beginner');
    assert.deepEqual([x.slot.type, x.slot.anchor], ['anchor', 'knee']);
    assert.equal(x.scheme, 'linear');
    assert.deepEqual(rangeOf(x.repRange), [8, 8]);
    assert.deepEqual([track.method, track.base.repRange, track.rx.repRange], ['linear', [8, 8], [8, 8]]);
    assert.deepEqual(blocks, []);
  });

  test('top sets and back-off sets keep the overlap, and an empty overlap keeps the category\'s range: a strength default of 6-8 leaves the top set 3-5 and narrows the back-off 5-6 to 6-6', () => {
    const db = makeDb(entriesWith((entries, byId) => {
      byId('squat_bb').coaching.defaults.strength.repRange = [6, 8];
    }));
    const { plan } = generate({ level: 'intermediate', goals: ['mass', 'strength'], days: 3, planType: 'full_body', cap: 60 }, { db });
    const squats = exercisesOf(plan).filter((x) => x.entryId === 'squat_bb' && x.scheme === 'top_backoff');
    assert.ok(squats.length > 0);
    for (const x of squats) assert.deepEqual([rangeOf(x.repRange), rangeOf(x.backoff.repRange)], [[3, 5], [6, 6]], `${x.session} ${x.key}`);
  });
});

describe('a carry chosen by the generator or must-included, assembled into a draft (generator.md 2.7 carry row, 2.5; DESIGN.md 10.1, C2, C18, 8.1 change 133; Stage 4d NEW-4)', () => {
  // A toy walking lunge like the database's: a copy of the dumbbell Bulgarian split squat (single_leg, quads and
  // glutes, knee 2 with its knee caution, hip 1) prescribed by distance (short_distance_weight, cap 30 m: 15 m per set),
  // needing only dumbbells, in the fixture's commercial gym. Loved, it takes A's knee anchor on the selection key
  // (loved ranks before tier); must-included, the same anchor holds it.
  const lunge = toyEntry('bss_db', { id: 'toy_walking_lunge', templateId: 'F00000B1', title: 'Toy Walking Lunge', type: 'short_distance_weight' }, (e) => {
    Object.assign(e, { tags: ['lunge'], distanceCapM: 30, durationCapSec: null, unilateral: false });
    e.equipment = { class: 'dumbbell', requires: [['dumbbells']], loadClass: null };
  });
  const db = makeDb([...FIXTURE_ENTRIES, lunge]);
  const base = { level: 'intermediate', goals: ['mass'], days: 3, planType: 'full_body', cap: 60 };
  const MILD_KNEE = [{ region: 'knee', severity: 'mild', tags: [] }];
  const assembled = (o) => {
    const out = generate({ ...base, ...o }, { db });
    let draft;
    assert.doesNotThrow(() => {
      draft = draftOf(out);
    }, JSON.stringify(o));
    const slots = draft.prescription.sessions.flatMap((s) => s.slots.map((y) => ({ ...y, session: s.key }))).filter((y) => y.entryId === lunge.id);
    const scoped = (slot) => draft.draft.findings.filter((f) => scopeOf(f).slot === slot.key && (scopeOf(f).session ?? slot.session) === slot.session);
    return { out, draft, slots, scoped };
  };

  for (const [label, o] of [['loved', { loved: [lunge.id] }], ['must-included', { mustInclude: [lunge.id] }]]) {
    test(`${label}: the lunge takes A's knee anchor, assembles without a throw into a carry track by distance with no reps, and no finding is scoped to its slot`, () => {
      const { out, draft, slots, scoped } = assembled(o);
      assert.deepEqual(slots.map((y) => [y.session, y.origin.slotType, y.origin.anchor]), [['A', 'anchor', 'knee']]);
      const x = find(out.plan, lunge.id);
      assert.equal(x.scheme, 'carry');
      assert.deepEqual(rangeOf(x.distanceM), [15, 15], 'half the 30 m cap on the 5 m step');
      const track = draft.prescription.tracks[slots[0].trackId];
      assert.deepEqual([track.method, track.rx.distanceM, track.rx.repRange], ['carry', 15, null]);
      assert.deepEqual(scoped(slots[0]).map((f) => f.code), [], 'no C18 REP_SCHEME, no C2 finding on the carry');
      assert.equal(draft.draft.validation.blocking.some((b) => b.includes(slots[0].trackId) || b.includes(`:${slots[0].session}:${slots[0].key}`)), false);
    });
  }

  test('at a mild knee report the must-included lunge (knee 2) carries the injury reserve as extraRir and states it on DO with the reserve phrase, with its knee caution and no finding (8.1 change 133)', () => {
    const { draft, slots, scoped } = assembled({ mustInclude: [lunge.id], injuries: MILD_KNEE });
    assert.equal(slots.length, 1);
    const slot = slots[0];
    assert.equal(slot.extraRir, RULES.get('effort.injuryExtraRir').add);
    assert.deepEqual(slot.cautionIds, ['short_range_pain_free']);
    const lines = draft.draft.notes[slot.session][slot.key].lines;
    assert.match(lines.DO, /^DO: \d+ x 15 m\. Rest [^.]+\. (Keep every set short of your limit\.|Stay short of your limit\.)/, 'the reserve phrase, before any other extra');
    assert.ok(lines.HOW.startsWith('HOW: Shorter range, pain-free depth.'), lines.HOW);
    const track = draft.prescription.tracks[slot.trackId];
    assert.deepEqual([track.rx.effort.rirMin, track.rx.effort.rirMax], [2, 3], 'the compound row 1-2 plus the reserve');
    assert.deepEqual(scoped(slot).map((f) => f.code), [], 'no INJURY_RESERVE_MISSING, INJURY_CAUTION_MISSING or REP_SCHEME');
  });

  test('without a reported region the same lunge carries no reserve and its DO line no reserve phrase', () => {
    const { draft, slots } = assembled({ mustInclude: [lunge.id] });
    assert.equal(slots[0].extraRir, 0);
    const lines = draft.draft.notes[slots[0].session][slots[0].key].lines;
    assert.ok(!/short of your limit/.test(lines.DO), lines.DO);
  });
});

// Stage 6 P8-F01 (generator.md 2.8 as amended; DESIGN.md 8.3): a `reps_only` entry on a `double` track shows [lo, cap]
// from week one and never narrows ([PRO 2.2]: `topOfRange` gives `{cap, NO_HEAVIER_LOAD}` for that type), so its sets
// are timed at the middle of that range, as the lifter is told to do them; every other range is timed at its base.
describe('a reps_only double track is timed at its shown range (Stage 6 P8-F01)', () => {
  const ix = indexTaxonomy(TAXONOMY);
  const ctx = { R: RULES, ix };
  const timed = fn('timedRepRange');

  test('timedRepRange: [lo, cap] for reps_only on double, cap = min(repsCap, the rep class limit and cap); anything else as given', () => {
    // The dead bug: reps_only, trunk, abs (a small muscle: small isolation, limit 30), repsCap 30; the pull-up: reps_only,
    // a compound (limit 15), repsCap 15.
    assert.deepEqual(timed(entryOf('dead_bug'), 'double', [10, 15], ctx), [10, 30]);
    assert.deepEqual(timed(entryOf('dead_bug'), 'double', { start: 10, end: 15 }, ctx), { start: 10, end: 30 }, 'the shape given');
    assert.deepEqual(timed(entryOf('pull_up'), 'double', [6, 10], ctx), [6, 15]);
    const capped = toyEntry('dead_bug', { id: 'toy_dead_bug_20', templateId: 'F00000C2', title: 'Toy Dead Bug 20' }, (e) => { e.repsCap = 20; });
    assert.deepEqual(timed(capped, 'double', [10, 15], ctx), [10, 20], 'the entry\'s own repsCap');
    assert.deepEqual(timed(entryOf('cable_crunch'), 'double', [10, 15], ctx), [10, 15], 'a loaded track stays at its base range');
    assert.deepEqual(timed(entryOf('pull_up'), 'linear', [8, 8], ctx), [8, 8], 'a linear track never widens');
    assert.equal(timed(null, 'double', [10, 15], ctx)[1], 15, 'outside the database: as given');
    assert.equal(timed(entryOf('dead_bug'), 'double', null, ctx), null);
  });

  test('evaluatePlan and the generator time the dead bug 2 x 10-15 at 10-30: 300 + 60 + 2 x (15 + 3 x 20) + 60 = 570 s, not 525', () => {
    const { input } = generate({ level: 'intermediate', goals: ['mass'], days: 1, planType: 'custom', customSessions: [{ muscles: ['abs'] }], cap: 30 });
    const x = {
      key: 'A0', entryId: 'dead_bug', templateId: entryOf('dead_bug').hevy.templateId, templateType: 'reps_only', scheme: 'double', workingSets: 2, warmupSets: 0,
      repRange: { start: 10, end: 15 }, rir: { min: 1, max: 2 }, backoff: null, durationSec: null, distanceM: null, restSeconds: 60, supersetGroup: null,
      sets: [{ type: 'normal', repRange: { start: 10, end: 15 } }, { type: 'normal', repRange: { start: 10, end: 15 } }],
    };
    const report = fn('evaluatePlan')(input, { sessions: [{ key: 'A', title: 'A - Custom', kind: 'CUSTOM', exercises: [x] }] }, makeDb(), RULES, TAXONOMY);
    assert.equal(report.sessions[0].estimatedSec, 570);
    const plan = generate({ level: 'intermediate', goals: ['mass'], days: 1, planType: 'custom', customSessions: [{ muscles: ['abs'] }], cap: 30, mustInclude: ['dead_bug'] }).plan;
    const s = plan.sessions[0];
    const bug = s.exercises.find((y) => y.entryId === 'dead_bug');
    assert.ok(bug, 'the plan holds the dead bug');
    assert.deepEqual(rangeOf(bug.repRange), [10, 15], 'the plan keeps the base range; the track shows the widened one');
    assert.equal(s.estimatedSec, oracleSessionSec(s, RULES, undefined, { warmupSets: false, capMin: 30 }), 'the oracle times it at 10-30 too');
  });
});

// D-081 (Stage 6 P6L-01): under the health flag every routine note prescribes "Cool-down: 5 min easy.", and the fill,
// the layout and the plan's estimates count it once per session at time.cooldownSec (layout.mjs routineCooldown), so a
// flagged plan plus its cool-down fits the cap less its margin. A severe injury raises the flag too (8.12).
describe('the cool-down the routine note prescribes under the health flag counts in every session estimate (D-081)', () => {
  const FLAGGED = [
    { level: 'beginner', goals: ['mass'], days: 3, planType: 'full_body', cap: 60, screen: { heartCondition: true } },
    { level: 'beginner', goals: ['mass'], days: 4, planType: 'upper_lower', cap: 30, count: 'auto', screen: { advisedToLimit: true } },
    { level: 'intermediate', goals: ['mass'], days: 4, planType: 'upper_lower', cap: 45, screen: { chestPainOrDizziness: true }, warmupSets: true },
    { level: 'intermediate', goals: ['strength'], days: 3, planType: 'balanced', cap: 60, injuries: [{ region: 'knee', severity: 'severe', tags: [] }] },
  ];

  for (const o of FLAGGED) {
    test(`${o.planType} at ${o.cap} min: each session is the 2.8 model plus 300 s, within the budget (${JSON.stringify(o.screen ?? o.injuries)})`, () => {
      const out = generate(o);
      assert.equal(out.profile.health.flag, true);
      assert.notEqual(out.plan.status, 'infeasible');
      assert.deepEqual(findingsOf(out.plan, 'CAP_TOO_SHORT'), [], 'every session fits with its cool-down');
      for (const s of out.plan.sessions) {
        const model = oracleSessionSec(s, RULES, undefined, { warmupSets: o.warmupSets === true, capMin: o.cap });
        assert.equal(s.estimatedSec, model + 300, `${s.key}: the cool-down counted once`);
        assert.equal(s.estimatedSec, oracleSessionSec(s, RULES, undefined, { warmupSets: o.warmupSets === true, capMin: o.cap, cooldown: true }), s.key);
        assert.ok(s.estimatedSec <= out.plan.budget.budgetSec, `${s.key}: ${s.estimatedSec} s with the cool-down within ${out.plan.budget.budgetSec} s`);
      }
    });
  }

  test('without the flag no cool-down is counted: the same plan shape is the 2.8 model alone', () => {
    const out = generate({ level: 'beginner', goals: ['mass'], days: 3, planType: 'full_body', cap: 60 });
    assert.equal(out.profile.health.flag, false);
    for (const s of out.plan.sessions) assert.equal(s.estimatedSec, oracleSessionSec(s, RULES, undefined, { warmupSets: false, capMin: 60 }), s.key);
  });

  test('the cool-down is the rules file\'s: at time.cooldownSec 600 each flagged session holds 600 s and still fits', () => {
    const o = FLAGGED[0];
    const rules = rulesWith({ 'time.cooldownSec': 600 });
    const out = generate(o, { rules });
    for (const s of out.plan.sessions) {
      assert.equal(s.estimatedSec, oracleSessionSec(s, rules, undefined, { warmupSets: false, capMin: o.cap }) + 600, s.key);
      assert.ok(s.estimatedSec <= out.plan.budget.budgetSec, s.key);
    }
  });
});
