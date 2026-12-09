// methodFor and createTrack (DESIGN.md 4.15; [PRO 2.3] methods and transitions T1, T2; [GEN 2.7] and [GEN 6.8]
// prescriptions; [PRO 2.2] and [PRO 4.1] for the track shape; DESIGN.md 8.16 step 2).
//
// methodFor, first rule that applies: duration types -> duration; loaded carries (short_distance_weight,
// weight_duration) -> carry; unloaded reps_only -> double; the performance focus's second exposure (perf "volume") ->
// double; a beginner's loaded database-main lift -> linear; an intermediate or advanced lifter's database-main
// weight_reps lift, whatever its equipment class (barbell, Smith machine, machine or free weight: §6 ties top sets to
// strength goals, not to barbells; DESIGN.md 8.1 change 80), when the goals include strength or the slot is the
// performance focus's heavy exposure -> top_backoff; everything else, a main lift of another loaded type included ->
// double. D-091: a beginner's loaded compound anchor lift (`anchor: true`, the caller's slot fills a knee, hip, push or
// pull anchor with an entry of a compound pattern) is a main lift whatever its database role -> linear. Entries below are toy entries with the fields of DESIGN.md 6a that the rule reads; their
// coaching.progression default is "double" on purpose, so a method that merely echoes it fails the beginner rows.
//
// createTrack: T1 (a load from the strength module, any confidence) -> PROGRESSING with the load; T2 (no load) ->
// CALIBRATING with an empty load and the range [lo, hi]. A double track shows [lo, top(load)], always within C18's
// limit; linear tracks keep [R, R] and top sets their own range; the back-off load follows the top load by the e1RM
// relation, on the grid in the easier direction and never above the top load ([PRO 2.9]; DESIGN.md 8.1 change 81).

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { slotMethod } from '../../engine/plan/structure.mjs';
import { generate, shippedContext } from './generator-harness.test.mjs';
import { GRID, R, ZERO_COUNTERS, api, assertSchema, clone, deepFreeze } from './progress-harness.test.mjs';

function entry(id, opts = {}) {
  const type = opts.type ?? 'weight_reps';
  const cls = opts.cls ?? 'barbell';
  return {
    id,
    name: opts.name ?? id,
    status: 'active',
    hevy: {
      status: 'resolved', templateId: opts.templateId ?? 'AAAA0001', title: opts.name ?? id, type,
      verifiedAt: '2026-11-20', snapshot: { equipment: cls, primary: 'chest', secondary: [] }, aliases: [], reviewOk: [],
    },
    muscles: { primary: opts.primary ?? ['chest'], secondary: [], emphasis: [] },
    movementPattern: opts.pattern ?? 'push_horizontal',
    unilateral: opts.unilateral ?? false,
    liftFamily: null,
    role: opts.role ?? 'accessory',
    equipment: { class: cls, requires: [[cls]], loadClass: null },
    implements: opts.implements ?? 1,
    bodyweightFraction: opts.bodyweightFraction ?? null,
    loadModel: 'standard',
    durationKind: type === 'duration' ? 'hold' : null,
    setup: 'medium', skill: 'low', stability: 'high', fatigue: 'medium',
    failure: { lowRisk: opts.failureLowRisk ?? false, note: 'toy' },
    repsCap: opts.repsCap ?? 15,
    durationCapSec: opts.durationCapSec ?? null,
    distanceCapM: opts.distanceCapM ?? null,
    coaching: { progression: 'double', rangeAlternatives: [] },
  };
}

const SQUAT_BB = entry('squat_barbell', { role: 'main', cls: 'barbell', templateId: 'D04AC939', pattern: 'squat' });
const BENCH_BB = entry('bench_press_barbell', { role: 'main', cls: 'barbell', templateId: '79D0BB3A' });
const RDL_BB = entry('romanian_deadlift_barbell', { role: 'main', cls: 'barbell', templateId: '2B4B7310', pattern: 'hinge' });
const CLOSE_GRIP = entry('close_grip_bench_press', { role: 'accessory', cls: 'barbell', templateId: '35B51B87' });
const LEG_PRESS = entry('leg_press_machine', { role: 'accessory', cls: 'machine', templateId: 'C7973E0E', pattern: 'squat' });
const INCLINE_DB = entry('incline_bench_press_dumbbell', { role: 'main', cls: 'dumbbell', templateId: '07B38369' });
const SMITH_SQUAT = entry('squat_smith_machine', { role: 'main', cls: 'smith', templateId: 'AAAA0004', pattern: 'squat' });
const CHEST_PRESS_MACHINE = entry('chest_press_machine', { role: 'main', cls: 'machine', templateId: '7EB3F7C3' });
const LAT_PULLDOWN_CABLE = entry('lat_pulldown_cable', { role: 'main', cls: 'cable', templateId: '6A6C31A5', pattern: 'pull_vertical', primary: ['lats'] });
const MAIN_WEIGHT_REPS_NOT_BARBELL = [SMITH_SQUAT, CHEST_PRESS_MACHINE, LAT_PULLDOWN_CABLE, INCLINE_DB];
const WEIGHTED_PULL_UP = entry('pull_up_weighted', {
  role: 'main', cls: 'bodyweight', type: 'bodyweight_weighted', templateId: '729237D1', pattern: 'pull_vertical', primary: ['lats'], bodyweightFraction: 0.95,
});
const ASSISTED_PULL_UP = entry('pull_up_assisted', {
  role: 'main', cls: 'machine', type: 'bodyweight_assisted', templateId: '2C37EC5E', pattern: 'pull_vertical', primary: ['lats'], bodyweightFraction: 0.95,
});
const PULL_UP =entry('pull_up', { role: 'main', cls: 'bodyweight', type: 'reps_only', templateId: '1B2B1E7C', pattern: 'pull_vertical', bodyweightFraction: 0.95 });
const CURL_DB = entry('bicep_curl_dumbbell', { cls: 'dumbbell', templateId: '37FCC2BB', pattern: 'elbow_flexion', primary: ['biceps'], failureLowRisk: true, repsCap: 20 });
const LATERAL_DB = entry('lateral_raise_dumbbell', { cls: 'dumbbell', templateId: '422B08F1', pattern: 'shoulder_abduction', primary: ['side_delts'], repsCap: 30 });
const PLANK = entry('plank', { cls: 'bodyweight', type: 'duration', templateId: 'C6C9B8A0', pattern: 'trunk_bracing', durationCapSec: 90 });
const FARMER_WALK = entry('farmers_walk_dumbbell', { cls: 'dumbbell', type: 'short_distance_weight', templateId: 'AAAA0002', pattern: 'carry', distanceCapM: 60, implements: 2 });
const SUITCASE_HOLD = entry('suitcase_hold_kettlebell', { cls: 'kettlebell', type: 'weight_duration', templateId: 'AAAA0003', pattern: 'carry', durationCapSec: 90 });

function method(level, goals, e, opts = {}) {
  const x = {
    level, goals, entry: e, perf: opts.perf ?? null, strengthMain: opts.strengthMain ?? false,
    templateType: e.hevy.type,
  };
  if (opts.anchor !== undefined) x.anchor = opts.anchor;
  return api('methodFor')(deepFreeze(clone(x)), R);
}

describe('methodFor: the [GEN 6.8] prescriptions ([PRO 2.3], [GEN 2.7])', () => {
  test('beginner, a database-main barbell lift as an anchor: linear', () => {
    assert.equal(method('beginner', ['mass'], RDL_BB), 'linear');
  });

  test('beginner, bench in an added slot: linear, with or without a strength goal', () => {
    assert.equal(method('beginner', ['mass'], BENCH_BB), 'linear');
    assert.equal(method('beginner', ['strength'], BENCH_BB, { strengthMain: true }), 'linear');
  });

  test('beginner, strength goal, squat locked: linear', () => {
    assert.equal(method('beginner', ['strength'], SQUAT_BB, { strengthMain: true }), 'linear');
  });

  // D-091 changed this row: before it, a beginner's accessory anchor was double.
  test('beginner, an accessory as an anchor (leg press): linear, a compound anchor lift (D-091); in any other slot double', () => {
    assert.equal(method('beginner', ['mass'], LEG_PRESS, { anchor: true }), 'linear');
    assert.equal(method('beginner', ['strength'], LEG_PRESS, { anchor: true }), 'linear');
    assert.equal(method('beginner', ['mass'], LEG_PRESS), 'double');
    assert.equal(method('beginner', ['mass'], LEG_PRESS, { anchor: false }), 'double');
  });

  test('D-091 is a beginner\'s rule for loaded anchors: an unloaded or assisted anchor, the volume exposure and a trained lifter\'s accessory anchor stay double', () => {
    assert.equal(method('beginner', ['mass'], PULL_UP, { anchor: true }), 'double', 'reps_only');
    assert.equal(method('beginner', ['mass'], ASSISTED_PULL_UP, { anchor: true }), 'double', 'bodyweight_assisted');
    assert.equal(method('beginner', ['mass'], WEIGHTED_PULL_UP, { anchor: true }), 'linear', 'bodyweight_weighted is loaded');
    assert.equal(method('beginner', ['mass'], LEG_PRESS, { anchor: true, perf: 'volume' }), 'double', 'perfVolume');
    for (const level of ['intermediate', 'advanced']) {
      assert.equal(method(level, ['mass'], LEG_PRESS, { anchor: true }), 'double', level);
      assert.equal(method(level, ['strength'], LEG_PRESS, { anchor: true }), 'double', `${level}, strength`);
      assert.equal(method(level, ['strength'], CHEST_PRESS_MACHINE, { anchor: true }), 'top_backoff', `${level}, a database-main lift keeps its own rule`);
    }
  });

  test('intermediate, mass and strength, squat locked: top_backoff', () => {
    assert.equal(method('intermediate', ['mass', 'strength'], SQUAT_BB, { strengthMain: true }), 'top_backoff');
  });

  test('intermediate, the RDL as an unlocked anchor: top_backoff with a strength goal, double for mass only', () => {
    assert.equal(method('intermediate', ['mass', 'strength'], RDL_BB), 'top_backoff');
    assert.equal(method('intermediate', ['mass'], RDL_BB), 'double');
  });

  test('intermediate, mass, performance focus on bench: perfHeavy top_backoff, perfVolume double', () => {
    assert.equal(method('intermediate', ['mass'], BENCH_BB, { perf: 'heavy' }), 'top_backoff');
    assert.equal(method('intermediate', ['mass'], BENCH_BB, { perf: 'volume' }), 'double');
  });

  test('intermediate, strength: a barbell accessory (close-grip bench) and reps_only pull-ups are double', () => {
    assert.equal(method('intermediate', ['strength'], CLOSE_GRIP), 'double');
    assert.equal(method('intermediate', ['strength'], PULL_UP), 'double');
  });

  test('intermediate, strength, a database-main dumbbell lift is top_backoff: top sets follow the strength goal, not the barbell', () => {
    assert.equal(method('intermediate', ['strength'], INCLINE_DB), 'top_backoff');
  });

  test('every database-main weight_reps lift under a strength goal is top_backoff, whatever its class (Smith machine, machine, cable, dumbbell)', () => {
    for (const level of ['intermediate', 'advanced']) {
      for (const e of MAIN_WEIGHT_REPS_NOT_BARBELL) {
        assert.equal(method(level, ['strength'], e), 'top_backoff', `${level} ${e.id}`);
        assert.equal(method(level, ['mass', 'strength'], e, { strengthMain: true }), 'top_backoff', `${level} ${e.id}, locked`);
      }
    }
  });

  test('those lifts are linear for a beginner, double without a strength goal, top_backoff as perfHeavy and double as perfVolume', () => {
    for (const e of MAIN_WEIGHT_REPS_NOT_BARBELL) {
      assert.equal(method('beginner', ['strength'], e, { strengthMain: true }), 'linear', `${e.id}, beginner`);
      assert.equal(method('intermediate', ['mass'], e), 'double', `${e.id}, intermediate mass`);
      assert.equal(method('advanced', ['lean'], e), 'double', `${e.id}, advanced lean`);
      assert.equal(method('intermediate', ['mass'], e, { perf: 'heavy' }), 'top_backoff', `${e.id}, perfHeavy`);
      assert.equal(method('advanced', ['strength'], e, { perf: 'volume' }), 'double', `${e.id}, perfVolume`);
    }
  });

  test('a database-main lift of another loaded type stays double, under a strength goal or as perfHeavy (weighted, assisted pull-up)', () => {
    for (const level of ['intermediate', 'advanced']) {
      for (const e of [WEIGHTED_PULL_UP, ASSISTED_PULL_UP]) {
        assert.equal(method(level, ['strength'], e, { strengthMain: true }), 'double', `${level} ${e.id}`);
        assert.equal(method(level, ['mass'], e, { perf: 'heavy' }), 'double', `${level} ${e.id}, perfHeavy`);
      }
    }
  });

  test('a weight_reps accessory stays double under a strength goal or as perfHeavy, whatever its class (leg press machine)', () => {
    for (const level of ['intermediate', 'advanced']) {
      assert.equal(method(level, ['strength'], LEG_PRESS), 'double', `${level} leg press`);
      assert.equal(method(level, ['mass'], LEG_PRESS, { perf: 'heavy' }), 'double', `${level} leg press, perfHeavy`);
    }
  });

  test('isolation work is double for every level (curl, lateral raise)', () => {
    for (const level of ['beginner', 'intermediate', 'advanced']) {
      assert.equal(method(level, ['mass'], CURL_DB), 'double', `${level} curl`);
      assert.equal(method(level, ['mass', 'strength'], LATERAL_DB), 'double', `${level} lateral raise`);
    }
  });

  test('advanced: strength among the goals gives top_backoff on a main barbell lift; lean alone gives double', () => {
    assert.equal(method('advanced', ['lean', 'strength'], SQUAT_BB, { strengthMain: true }), 'top_backoff');
    assert.equal(method('advanced', ['lean'], SQUAT_BB), 'double');
  });

  test('a beginner main lift that is unloaded (reps_only) is double, not linear', () => {
    assert.equal(method('beginner', ['strength'], PULL_UP), 'double');
  });

  test('the performance focus second exposure is double even for a beginner', () => {
    assert.equal(method('beginner', ['mass'], BENCH_BB, { perf: 'volume' }), 'double');
  });

  test('duration types: duration for every level', () => {
    for (const level of ['beginner', 'intermediate', 'advanced']) assert.equal(method(level, ['mass'], PLANK), 'duration');
  });

  test('loaded carries (short_distance_weight, weight_duration): carry', () => {
    assert.equal(method('beginner', ['mass'], FARMER_WALK), 'carry');
    assert.equal(method('intermediate', ['strength'], FARMER_WALK), 'carry');
    assert.equal(method('advanced', ['lean'], SUITCASE_HOLD), 'carry');
  });

  test('the answer is one of the five methods and does not depend on the order of the goals', () => {
    assert.equal(method('intermediate', ['strength', 'mass'], SQUAT_BB), method('intermediate', ['mass', 'strength'], SQUAT_BB));
    for (const e of [SQUAT_BB, BENCH_BB, LEG_PRESS, INCLINE_DB, PULL_UP, CURL_DB, PLANK, FARMER_WALK]) {
      assert.ok(['linear', 'top_backoff', 'double', 'duration', 'carry'].includes(method('intermediate', ['mass'], e)));
    }
  });
});

// D-102 (b) (final coach finding P7-S7-02): for D-091 a "loaded" lift is one with a load step in the user's kit. A
// bodyweight_weighted entry whose added-load grid holds only body weight ([0], D-067: a negative pull-up whose requires
// list nothing that adds load) is not loaded and keeps rep progression; before D-102 methodFor read the type alone and
// put it on a fixed linear rep target with no load to step. `grid` is the grid the slot's track gets; without it the
// type alone decides, as before.
describe('methodFor: "loaded" means a load step in the user\'s kit (D-102 (b), D-067)', () => {
  const NEGATIVE_PULL_UP = entry('negative_pull_up', {
    role: 'accessory', cls: 'bodyweight', type: 'bodyweight_weighted', templateId: 'F60BDDF8', pattern: 'pull_vertical', primary: ['lats'], bodyweightFraction: 0.95, repsCap: 10,
  });
  const BODY_WEIGHT_ALONE = { kind: 'list', unit: 'kg', loads: [0] };
  const PLATES = { kind: 'linear', unit: 'kg', base: 0, step: 125, max: null };
  const withGrid = (level, goals, e, grid, opts = {}) => api('methodFor')(deepFreeze(clone({
    level, goals, entry: e, perf: opts.perf ?? null, strengthMain: opts.strengthMain ?? false, templateType: e.hevy.type, anchor: opts.anchor ?? false, grid,
  })), R);

  test('a beginner\'s negative pull-up in the pull anchor on body weight alone ([0]) is double, with or without a strength goal; with plates it is linear', () => {
    assert.equal(withGrid('beginner', ['mass'], NEGATIVE_PULL_UP, BODY_WEIGHT_ALONE, { anchor: true }), 'double');
    assert.equal(withGrid('beginner', ['strength'], NEGATIVE_PULL_UP, BODY_WEIGHT_ALONE, { anchor: true }), 'double');
    assert.equal(withGrid('beginner', ['mass'], NEGATIVE_PULL_UP, PLATES, { anchor: true }), 'linear');
    assert.equal(withGrid('beginner', ['mass'], NEGATIVE_PULL_UP, { kind: 'list', unit: 'kg', loads: [0, 200, 400] }, { anchor: true }), 'linear', 'dumbbells held: a step');
    assert.equal(method('beginner', ['mass'], NEGATIVE_PULL_UP, { anchor: true }), 'linear', 'no grid given: the type decides, as before');
  });

  test('a database-main lift on a grid of one load is not loaded either: a beginner\'s weighted pull-up on body weight alone, a bench on one pair of dumbbells', () => {
    assert.equal(withGrid('beginner', ['mass'], WEIGHTED_PULL_UP, BODY_WEIGHT_ALONE), 'double');
    assert.equal(withGrid('beginner', ['strength'], INCLINE_DB, { kind: 'list', unit: 'kg', loads: [1500] }, { strengthMain: true }), 'double');
    assert.equal(withGrid('beginner', ['strength'], INCLINE_DB, GRID.DB, { strengthMain: true }), 'linear');
  });

  test('a linear grid whose top is its lowest load holds one load; one without a top, or a top above it, has a step; no grid (load class none) has none', () => {
    assert.equal(withGrid('beginner', ['mass'], LEG_PRESS, { kind: 'linear', unit: 'kg', base: 4000, step: 500, max: 4000 }, { anchor: true }), 'double');
    assert.equal(withGrid('beginner', ['mass'], LEG_PRESS, { kind: 'linear', unit: 'kg', base: 4000, step: 500, max: 4500 }, { anchor: true }), 'linear');
    assert.equal(withGrid('beginner', ['mass'], LEG_PRESS, GRID.BAR, { anchor: true }), 'linear');
    assert.equal(withGrid('beginner', ['mass'], LEG_PRESS, null, { anchor: true }), 'double');
  });

  test('the grid decides only the beginner\'s linear rule: a trained lifter\'s top set, the other methods and the volume exposure are as before', () => {
    assert.equal(withGrid('intermediate', ['strength'], BENCH_BB, { kind: 'list', unit: 'kg', loads: [6000] }), 'top_backoff');
    assert.equal(withGrid('beginner', ['mass'], NEGATIVE_PULL_UP, PLATES, { anchor: true, perf: 'volume' }), 'double');
    assert.equal(withGrid('beginner', ['mass'], PLANK, null), 'duration');
    assert.equal(withGrid('beginner', ['mass'], FARMER_WALK, { kind: 'list', unit: 'kg', loads: [2000] }), 'carry');
  });
});

// D-102 (b) through the build and recalculation's swap-ins (P7-S7-02): persona 7's home gym on the shipped database (a
// beginner, mass, 3 full-body days, 45 minutes, dumbbells, an adjustable bench and a pull-up bar, no plates or dip
// belt). The negative pull-up fills a pull anchor; its added-load kit is body weight alone ([0]), so its track keeps the
// entry's 5-8 double progression, while the dumbbell anchors, which have a step, stay linear 8 (D-091). Before D-102 it
// was a fixed linear 8 with no load to step. structure.mjs `slotMethod`, the rule recalculation's swap-ins read, gives
// the same answer for the grid recalculation passes.
describe('the home-gym negative pull-up keeps rep progression in the build and in a swap-in (D-102 (b), P7-S7-02)', () => {
  const HOME = { location: 'home_gym', items: ['dumbbells', 'adjustable_bench', 'pull_up_bar'], confirmed: [] };
  const built = () => {
    const c = shippedContext();
    return generate({ level: 'beginner', goals: ['mass'], days: 3, planType: 'full_body', cap: 45, equipment: HOME }, { db: c.db, rules: c.rules, resolution: c.resolution });
  };

  test('the build: the negative pull-up in a pull anchor is double at 5-8; every other loaded anchor with a step is linear 8', () => {
    const { plan, db } = built();
    const all = plan.sessions.flatMap((s) => s.exercises.map((x) => ({ s: s.key, x, e: db.entries.get(x.entryId) })));
    const negative = all.filter((y) => y.x.entryId === 'negative_pull_up');
    assert.ok(negative.length > 0, `the home gym's plan holds the negative pull-up: ${all.map((y) => y.x.entryId).join(', ')}`);
    for (const y of negative) {
      assert.equal(y.x.slot?.type, 'anchor', `${y.s}: it fills an anchor`);
      assert.equal(y.x.slot.anchor, 'pull');
      assert.equal(y.x.scheme, 'double', `${y.s} negative pull-up`);
      assert.deepEqual([y.x.repRange.start, y.x.repRange.end], [5, 8], `${y.s} negative pull-up keeps the entry's 5-8`);
    }
    const stepped = all.filter((y) => y.x.slot?.type === 'anchor' && y.e.hevy.type === 'weight_reps' && y.e.equipment.requires.flat().includes('dumbbells'));
    assert.ok(stepped.length > 0);
    for (const y of stepped) assert.deepEqual([y.x.scheme, y.x.repRange.start, y.x.repRange.end], ['linear', 8, 8], `${y.s} ${y.x.entryId}`);
  });

  test('slotMethod: double on body weight alone, linear with a step, the type alone without a grid', () => {
    const entryOf = shippedContext().db.entries.get('negative_pull_up');
    const x = (grid) => ({ level: 'beginner', goals: ['mass'], medical: false, entry: entryOf, anchor: 'pull', patternKind: 'compound', ...(grid === undefined ? {} : { grid }) });
    assert.equal(slotMethod(x({ kind: 'list', unit: 'kg', loads: [0] }), R).scheme, 'double');
    assert.equal(slotMethod(x({ kind: 'linear', unit: 'kg', base: 0, step: 125, max: null }), R).scheme, 'linear');
    assert.equal(slotMethod(x(undefined), R).scheme, 'linear');
  });
});

// ---------------------------------------------------------------------------------------------------------------
// createTrack

function startResult({ key = 'A0', templateId, weightKg, value, unit = 'kg', field = 'load', confidence = 'high' }) {
  if (weightKg === null) {
    return { key, templateId, status: 'no_history', strength: null, start: null };
  }
  return {
    key, templateId, status: 'ok',
    strength: { kind: 'load', source: 'own_history', flags: [] },
    start: {
      weightKg,
      display: { value, unit, field, routineValue: value },
      target: { anchorReps: 8, rir: 2 }, expectedReps: 10, fit: 'in_range', confidence, confidenceReasons: [], flags: [],
      noteInstruction: null, hint: null,
    },
  };
}

function rxOf({ sets = 3, range, effort = [1, 2], topSet = null, backoff = null }) {
  return {
    load: null, sets, repRange: range, target: range[0], effort: { rirMin: effort[0], rirMax: effort[1] }, topSet, backoff,
  };
}

function create({ trackId, slots = ['A0'], rx, start, grid, e, unit = 'kg', methodName }) {
  const x = { trackId, slots, rx, start, grid, entry: e, unit, method: methodName };
  const track = api('createTrack')(deepFreeze(clone(x)), R);
  assertSchema('track', track, `createTrack(${trackId})`);
  return track;
}

describe('createTrack: T1, a load from the strength module ([PRO 2.3] T1, 4.1)', () => {
  test('a bench press at 70 kg: PROGRESSING, load 7000, shown 8-12, target 8, fresh counters', () => {
    const track = create({
      trackId: 'tr-79D0BB3A-1', slots: ['A1', 'C2'], rx: rxOf({ range: [8, 12] }), grid: GRID.BAR, e: BENCH_BB,
      start: startResult({ key: 'A1', templateId: '79D0BB3A', weightKg: 70, value: 70 }), methodName: 'double',
    });
    assert.equal(track.trackId, 'tr-79D0BB3A-1');
    assert.deepEqual(track.slots, ['A1', 'C2']);
    assert.equal(track.templateId, '79D0BB3A');
    assert.equal(track.templateType, 'weight_reps');
    assert.equal(track.entryId, 'bench_press_barbell');
    assert.equal(track.unit, 'kg');
    assert.equal(track.method, 'double');
    assert.equal(track.role, 'main');
    assert.equal(track.state, 'PROGRESSING');
    assert.equal(track.confidence, 'high');
    assert.deepEqual(track.grid, GRID.BAR);
    assert.equal(track.repsCap, 15);
    assert.equal(track.rx.load, 7000);
    assert.equal(track.rx.sets, 3);
    assert.deepEqual(track.rx.repRange, [8, 12]);
    assert.equal(track.rx.target, 8);
    assert.deepEqual(track.rx.effort, { rirMin: 1, rirMax: 2 });
    assert.deepEqual(track.base, { sets: 3, repRange: [8, 12], effort: { rirMin: 1, rirMax: 2 } });
    assert.deepEqual(track.counters, ZERO_COUNTERS);
    assert.equal(track.ceiling, null);
    assert.equal(track.reentryAt, null);
    assert.equal(track.blockBest, null);
    assert.deepEqual(track.e1rmRecent, []);
    assert.equal(track.pending, null);
    assert.deepEqual(track.remediesTried, []);
  });

  test('a low-confidence estimate is still a load, not calibration ([PRO 8.1] fix 3)', () => {
    const track = create({
      trackId: 'tr-79D0BB3A-1', rx: rxOf({ range: [8, 12] }), grid: GRID.BAR, e: BENCH_BB,
      start: startResult({ templateId: '79D0BB3A', weightKg: 40, value: 40, confidence: 'low' }), methodName: 'double',
    });
    assert.equal(track.state, 'PROGRESSING');
    assert.equal(track.rx.load, 4000);
    assert.equal(track.confidence, 'low');
  });

  test('E4: an 8 kg lateral raise shows 10-21 from the first session', () => {
    const track = create({
      trackId: 'tr-422B08F1-1', rx: rxOf({ range: [10, 15] }), grid: GRID.DB, e: LATERAL_DB,
      start: startResult({ templateId: '422B08F1', weightKg: 8, value: 8, field: 'per_dumbbell' }), methodName: 'double',
    });
    assert.equal(track.rx.load, 800);
    assert.deepEqual(track.rx.repRange, [10, 21]);
    assert.equal(track.rx.target, 10);
    assert.deepEqual(track.base.repRange, [10, 15]);
    assert.equal(track.repsCap, 30);
  });

  test('E4: a 6 kg incline dumbbell press shows 8-15, inside C18 (coarse step), never 8-21', () => {
    const track = create({
      trackId: 'tr-07B38369-1', rx: rxOf({ range: [8, 12] }), grid: GRID.DB, e: INCLINE_DB,
      start: startResult({ templateId: '07B38369', weightKg: 6, value: 6, field: 'per_dumbbell' }), methodName: 'double',
    });
    assert.deepEqual(track.rx.repRange, [8, 15]);
  });

  test('E14: a pound user at 55 lb per dumbbell gets load 5500 in the pound grid', () => {
    const track = create({
      trackId: 'tr-07B38369-1', rx: rxOf({ range: [8, 12] }), grid: GRID.LBDB, e: INCLINE_DB, unit: 'lb',
      start: startResult({ templateId: '07B38369', weightKg: 24.947610018960187, value: 55, unit: 'lb', field: 'per_dumbbell' }),
      methodName: 'double',
    });
    assert.equal(track.unit, 'lb');
    assert.equal(track.rx.load, 5500);
    assert.deepEqual(track.rx.repRange, [8, 12]);
  });

  test('a linear track keeps [R, R]: squat 3 x 5 at 60 kg', () => {
    const track = create({
      trackId: 'tr-D04AC939-1', rx: rxOf({ range: [5, 5], effort: [2, 3] }), grid: GRID.BAR, e: SQUAT_BB,
      start: startResult({ templateId: 'D04AC939', weightKg: 60, value: 60 }), methodName: 'linear',
    });
    assert.equal(track.method, 'linear');
    assert.equal(track.rx.load, 6000);
    assert.deepEqual(track.rx.repRange, [5, 5]);
    assert.equal(track.rx.target, 5);
  });

  // [PRO 2.9]: the back-off load follows the top load by the shared relation, floor(L x (60 + 2T + rirMin + rirMax) /
  // (60 + bLo + bHi + bRirMin + bRirMax)), on the grid in the easier direction; the rules' back-off is 5-6 at RIR 2-3.
  test('a top set keeps its own range and the back-off load follows it by the e1RM relation, floored to the grid', () => {
    const track = create({
      trackId: 'tr-C6272009-1',
      rx: {
        ...rxOf({ sets: 1, range: [3, 5], topSet: { repRange: [3, 5], target: 4 }, backoff: { sets: 3, repRange: [5, 6], load: null } }),
        target: 4,
      },
      grid: GRID.BAR, e: entry('deadlift_barbell', { role: 'main', templateId: 'C6272009', pattern: 'hinge' }),
      start: startResult({ templateId: 'C6272009', weightKg: 180, value: 180 }), methodName: 'top_backoff',
    });
    assert.equal(track.method, 'top_backoff');
    assert.equal(track.rx.load, 18000);
    assert.deepEqual(track.rx.repRange, [3, 5]);
    assert.deepEqual(track.rx.topSet.repRange, [3, 5]);
    // T 4 at RIR 1-2: floor(18000 x 71 / 76) = 16815, floored to the 2.5 kg bar grid: 167.5 kg.
    assert.equal(track.rx.backoff.load, 16750);
    assert.equal(track.rx.backoff.sets, 3);
    assert.deepEqual(track.rx.backoff.repRange, [5, 6]);
    assert.ok(!Object.hasOwn(track.rx.backoff, 'bp'), 'rx.backoff.bp is retired');
  });
});

describe('createTrack: T2, no load ([PRO 2.3] T2)', () => {
  test('no history: CALIBRATING with an empty load and the range [lo, hi]', () => {
    const track = create({
      trackId: 'tr-422B08F1-1', rx: rxOf({ range: [10, 15] }), grid: GRID.DB, e: LATERAL_DB,
      start: startResult({ templateId: '422B08F1', weightKg: null }), methodName: 'double',
    });
    assert.equal(track.state, 'CALIBRATING');
    assert.equal(track.rx.load, null);
    assert.deepEqual(track.rx.repRange, [10, 15]);
    assert.equal(track.rx.target, 10);
    assert.equal(track.confidence, null);
    assert.deepEqual(track.counters, ZERO_COUNTERS);
  });

  test('every created track satisfies the invariants of [PRO 2.3]: lo <= target <= top and a grid load', () => {
    const cases = [
      { e: BENCH_BB, grid: GRID.BAR, range: [8, 12], kg: 62.5, id: '79D0BB3A' },
      { e: LATERAL_DB, grid: GRID.DB, range: [10, 15], kg: 12, id: '422B08F1' },
      { e: INCLINE_DB, grid: GRID.DB, range: [8, 12], kg: 20, id: '07B38369' },
      { e: LEG_PRESS, grid: GRID.STACK, range: [8, 12], kg: 100, id: 'C7973E0E' },
    ];
    for (const c of cases) {
      const track = create({
        trackId: `tr-${c.id}-1`, rx: rxOf({ range: c.range }), grid: c.grid, e: c.e,
        start: startResult({ templateId: c.id, weightKg: c.kg, value: c.kg }), methodName: 'double',
      });
      const [lo, top] = track.rx.repRange;
      assert.equal(lo, c.range[0]);
      assert.ok(top >= c.range[1] && top <= track.repsCap, `${c.id}: top ${top}`);
      assert.ok(lo <= track.rx.target && track.rx.target <= top, `${c.id}: target`);
      if (c.grid.kind === 'list') assert.ok(c.grid.loads.includes(track.rx.load), `${c.id}: list grid load`);
      else assert.equal((track.rx.load - c.grid.base) % c.grid.step, 0, `${c.id}: linear grid load`);
    }
  });
});
