import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';
import { createHevyClient } from '../../engine/hevy/client.mjs';
import { buildCustomTemplateBody, buildFolderBody, buildRoutineBody } from '../../engine/hevy/payload.mjs';
import { EngineError } from '../../engine/util/errors.mjs';
import { createFakeClock, startFakeHevy } from '../fake-hevy/server.mjs';
import { blockNetwork, createTestClock, loopbackFetch, scrubHevyEnv } from '../helpers/fixture-fetch.mjs';

const T0 = Date.parse('2026-11-24T09:00:00.000Z');
const LB_PER_KG = 2.20462; // test/fixtures/engine/rules-defaults.json startingLoad.lbPerKg (DESIGN 6b)

let network;
let environment;
before(() => {
  network = blockNetwork();
  environment = scrubHevyEnv();
});
after(() => {
  network.restore();
  environment.restore();
  assert.deepEqual(network.attempts, [], 'no request may reach the global fetch');
});

function expectEngineError(fn, code) {
  let err;
  try {
    fn();
  } catch (thrown) {
    err = thrown;
  }
  assert.ok(err instanceof EngineError, `expected an EngineError ${code}, got ${err?.name}: ${err?.message}`);
  assert.equal(err.code, code, err.message);
  return err;
}

// DESIGN 7.4 says what a body may contain, not how a builder reports input it cannot send. A refusal is accepted as a
// TypeError (input of the wrong shape) or an EngineError; either way nothing is returned.
function expectRefused(fn) {
  let returned;
  let err;
  try {
    returned = fn();
  } catch (thrown) {
    err = thrown;
  }
  assert.ok(
    err instanceof TypeError || err instanceof EngineError,
    `expected the build to be refused with a TypeError or an EngineError, got ${err === undefined ? 'a body' : `${err?.name}: ${err?.message}`}`,
  );
  assert.equal(returned, undefined, 'a refused build returns nothing');
  return err;
}

// ---------------------------------------------------------------------------------------------------------------
// The routine body (DESIGN 7.4). DESIGN 4.3 names the input `DesiredRoutine` without defining it; [SYN 4.1] calls
// NRoutine the desired form. These tests build it with NRoutine's field names (templateId, supersetId, restSeconds,
// sets[{type, weightKg, reps, repRange, durationSeconds, distanceMeters}]) and give the routine-level and exercise
// note texts as `notes` (also under the synonyms `routineNote` and `note`, and the superset group also as
// `supersetGroup`): an allow-list builder ignores every input key it does not use.
// ---------------------------------------------------------------------------------------------------------------

/**
 * @param {{title: string, folderId: number | null, notes: string | null, exercises: Array<{templateId: string,
 *   supersetId: number | null, restSeconds: number | null, notes: string | null, sets: Array<{type: string,
 *   weightKg?: number | null, reps?: number | null, range?: [number, number] | null, durationSeconds?: number | null,
 *   distanceMeters?: number | null}>}>}} spec
 */
function desired(spec) {
  return {
    title: spec.title,
    folderId: spec.folderId,
    notes: spec.notes,
    routineNote: spec.notes,
    exercises: spec.exercises.map((e) => ({
      templateId: e.templateId,
      supersetId: e.supersetId,
      supersetGroup: e.supersetId,
      restSeconds: e.restSeconds,
      notes: e.notes,
      note: e.notes,
      sets: e.sets.map((s) => ({
        type: s.type,
        weightKg: s.weightKg ?? null,
        reps: s.reps ?? null,
        repRange: s.range ? { start: s.range[0], end: s.range[1] } : null,
        durationSeconds: s.durationSeconds ?? null,
        distanceMeters: s.distanceMeters ?? null,
        ...(s.extra ?? {}),
      })),
      ...(e.extra ?? {}),
    })),
    ...(spec.extra ?? {}),
  };
}

const ranged = (type, weightKg, lo, hi) => ({ type, weightKg, range: [lo, hi] });
const times = (n, set) => Array.from({ length: n }, () => ({ ...set }));
const ROUTINE_NOTE = 'Upper/Lower v1. Warm up 5 min, then ramp-up sets. Missed a day? Do the next session.';

/** Session A of a synthetic plan: every set type, both superset groups, a null load, a duration and a carry. */
function sessionA(overrides = {}) {
  return {
    title: 'A - Upper',
    folderId: 9001,
    notes: ROUTINE_NOTE,
    exercises: [
      {
        templateId: '79D0BB3A',
        supersetId: null,
        restSeconds: 180,
        notes: 'DO: 3 x 6-10, stop 1-2 reps before failure. Rest 3 min.',
        sets: [ranged('warmup', 40, 8, 8), ...times(3, ranged('normal', 80, 6, 10))],
      },
      {
        templateId: '422B08F1',
        supersetId: 0,
        restSeconds: 0,
        notes: 'DO: 3 x 12-15, last set to failure.',
        sets: [...times(2, ranged('normal', 10, 12, 15)), ranged('failure', 10, 12, 15)],
      },
      {
        templateId: '37FCC2BB',
        supersetId: 0,
        restSeconds: 90,
        notes: null,
        sets: [...times(2, ranged('normal', 14, 10, 12)), ranged('dropset', 10, 10, 12)],
      },
      {
        templateId: '6A6C31A5',
        supersetId: null,
        restSeconds: 120,
        notes: 'DO: find your working weight.',
        sets: times(3, ranged('normal', null, 10, 12)),
      },
      { templateId: 'C6C9B8A0', supersetId: null, restSeconds: 60, notes: null, sets: times(2, { type: 'normal', durationSeconds: 45 }) },
      {
        templateId: '50C613D0',
        supersetId: null,
        restSeconds: 90,
        notes: null,
        sets: times(2, { type: 'normal', weightKg: 24, distanceMeters: 20 }),
      },
      { templateId: '94B7239B', supersetId: 1, restSeconds: 0, notes: null, sets: times(2, ranged('normal', 20, 10, 12)) },
      { templateId: 'B8127AD1', supersetId: 1, restSeconds: 90, notes: null, sets: times(2, ranged('normal', 45, 10, 12)) },
    ],
    ...overrides,
  };
}

const wset = (type, kg, lo, hi) => ({
  type,
  weight_kg: kg,
  reps: null,
  distance_meters: null,
  duration_seconds: null,
  custom_metric: null,
  rep_range: { start: lo, end: hi },
});
const bodyTimes = (n, set) => Array.from({ length: n }, () => structuredClone(set));

/** The request body DESIGN 7.4 prescribes for sessionA(), worked out field by field. */
function expectedSessionA(notes = ROUTINE_NOTE, folderId = 9001) {
  return {
    routine: {
      title: 'A - Upper',
      folder_id: folderId,
      notes,
      exercises: [
        {
          exercise_template_id: '79D0BB3A',
          superset_id: null,
          rest_seconds: 180,
          notes: 'DO: 3 x 6-10, stop 1-2 reps before failure. Rest 3 min.',
          sets: [wset('warmup', 40, 8, 8), ...bodyTimes(3, wset('normal', 80, 6, 10))],
        },
        {
          exercise_template_id: '422B08F1',
          superset_id: 0,
          rest_seconds: 0,
          notes: 'DO: 3 x 12-15, last set to failure.',
          sets: [...bodyTimes(2, wset('normal', 10, 12, 15)), wset('failure', 10, 12, 15)],
        },
        {
          exercise_template_id: '37FCC2BB',
          superset_id: 0,
          rest_seconds: 90,
          notes: null,
          sets: [...bodyTimes(2, wset('normal', 14, 10, 12)), wset('dropset', 10, 10, 12)],
        },
        {
          exercise_template_id: '6A6C31A5',
          superset_id: null,
          rest_seconds: 120,
          notes: 'DO: find your working weight.',
          sets: bodyTimes(3, wset('normal', null, 10, 12)),
        },
        {
          exercise_template_id: 'C6C9B8A0',
          superset_id: null,
          rest_seconds: 60,
          notes: null,
          sets: bodyTimes(2, { type: 'normal', weight_kg: null, reps: null, distance_meters: null, duration_seconds: 45, custom_metric: null }),
        },
        {
          exercise_template_id: '50C613D0',
          superset_id: null,
          rest_seconds: 90,
          notes: null,
          sets: bodyTimes(2, { type: 'normal', weight_kg: 24, reps: null, distance_meters: 20, duration_seconds: null, custom_metric: null }),
        },
        { exercise_template_id: '94B7239B', superset_id: 1, rest_seconds: 0, notes: null, sets: bodyTimes(2, wset('normal', 20, 10, 12)) },
        { exercise_template_id: 'B8127AD1', superset_id: 1, rest_seconds: 90, notes: null, sets: bodyTimes(2, wset('normal', 45, 10, 12)) },
      ],
    },
  };
}

const ROUTINE_KEYS = ['exercises', 'folder_id', 'notes', 'title'];
const EXERCISE_KEYS = ['exercise_template_id', 'notes', 'rest_seconds', 'sets', 'superset_id'];
const SET_KEYS = ['custom_metric', 'distance_meters', 'duration_seconds', 'reps', 'type', 'weight_kg'];

function assertAllowListed(body) {
  assert.deepEqual(Object.keys(body), ['routine']);
  assert.deepEqual(Object.keys(body.routine).sort(), ROUTINE_KEYS);
  for (const exercise of body.routine.exercises) {
    assert.deepEqual(Object.keys(exercise).sort(), EXERCISE_KEYS);
    for (const set of exercise.sets) {
      const keys = Object.keys(set).sort();
      assert.deepEqual(keys.filter((k) => k !== 'rep_range'), SET_KEYS);
      if ('rep_range' in set) assert.deepEqual(Object.keys(set.rep_range).sort(), ['end', 'start']);
    }
  }
}

/** DESIGN 7.4 and GEN 2.7: in each exercise either every set carries rep_range or none does. */
function assertNeverMixed(body) {
  body.routine.exercises.forEach((exercise, i) => {
    const withRange = exercise.sets.filter((set) => Object.hasOwn(set, 'rep_range')).length;
    assert.ok(withRange === 0 || withRange === exercise.sets.length, `exercise ${i} mixes ranged and unranged sets`);
  });
}

describe('buildRoutineBody writes every allow-listed field and nothing else (DESIGN 7.4, H-RT-4, H-RT-5, H-RT-7)', () => {
  test('POST: the complete body for session A, field by field', () => {
    const body = buildRoutineBody(desired(sessionA()), 'post');
    assert.deepEqual(body, expectedSessionA());
    assertAllowListed(body);
    assertNeverMixed(body);
  });

  test('PUT: the same complete routine, the routine-level note re-sent and the folder kept (H-RT-9, D-016)', () => {
    const body = buildRoutineBody(desired(sessionA({ folderId: 2210457 })), 'put');
    assert.deepEqual(body, expectedSessionA(ROUTINE_NOTE, 2210457));
    assertAllowListed(body);
    assertNeverMixed(body);
  });

  test('POST: the routine-level notes is a string, never null', () => {
    const body = buildRoutineBody(desired(sessionA({ notes: null })), 'post');
    assert.equal(body.routine.notes, '');
  });

  test('the builder does not change its input', () => {
    const input = desired(sessionA());
    const copy = structuredClone(input);
    buildRoutineBody(input, 'post');
    assert.deepEqual(input, copy);
  });

  test('ranged sets carry rep_range with reps null, even when the input has a number in reps (H-APP-7)', () => {
    const spec = sessionA();
    spec.exercises[0].sets = [{ type: 'normal', weightKg: 80, reps: 8, range: [6, 10] }];
    const body = buildRoutineBody(desired(spec), 'put');
    assert.deepEqual(body.routine.exercises[0].sets, [wset('normal', 80, 6, 10)]);
  });

  test('unranged sets leave rep_range out (never null) and keep their fixed reps (H-RT-7)', () => {
    const spec = sessionA();
    spec.exercises[3] = {
      templateId: '07B38369',
      supersetId: null,
      restSeconds: 150,
      notes: null,
      sets: times(3, { type: 'normal', weightKg: 24, reps: 10, range: null }),
    };
    const body = buildRoutineBody(desired(spec), 'put');
    const sets = body.routine.exercises[3].sets;
    assert.deepEqual(sets, bodyTimes(3, { type: 'normal', weight_kg: 24, reps: 10, distance_meters: null, duration_seconds: null, custom_metric: null }));
    for (const set of sets) assert.equal(Object.hasOwn(set, 'rep_range'), false);
    for (const exercise of body.routine.exercises) {
      for (const set of exercise.sets) assert.notEqual(set.rep_range, null, 'rep_range is never null');
    }
  });

  test('a warm-up given as n fixed reps in a ranged exercise is sent as the range {n, n}: never mixed (7.4, GEN 2.7)', () => {
    for (const mode of ['post', 'put']) {
      const spec = sessionA();
      spec.exercises[0].sets = [{ type: 'warmup', weightKg: 40, reps: 8, range: null }, ...times(3, ranged('normal', 80, 6, 10))];
      const body = buildRoutineBody(desired(spec), mode);
      assert.deepEqual(body.routine.exercises[0].sets, [wset('warmup', 40, 8, 8), ...bodyTimes(3, wset('normal', 80, 6, 10))], mode);
      assertNeverMixed(body);
    }
  });

  test('a working set given as R fixed reps in a ranged exercise is sent as {R, R} (GEN 2.7: fixed reps as {R, R})', () => {
    const spec = sessionA();
    spec.exercises[1].sets = [ranged('normal', 10, 12, 15), { type: 'normal', weightKg: 10, reps: 12, range: null }, ranged('failure', 10, 12, 15)];
    const body = buildRoutineBody(desired(spec), 'put');
    assert.deepEqual(body.routine.exercises[1].sets, [wset('normal', 10, 12, 15), wset('normal', 10, 12, 12), wset('failure', 10, 12, 15)]);
    assertNeverMixed(body);
  });

  for (const [label, mutate] of [
    [
      'a warm-up that has neither a range nor reps',
      (s) => {
        s.exercises[0].sets = [{ type: 'warmup', weightKg: 40, reps: null, range: null }, ...times(3, ranged('normal', 80, 6, 10))];
      },
    ],
    [
      'a working set that has neither a range nor reps',
      (s) => {
        s.exercises[2].sets = [ranged('normal', 14, 10, 12), { type: 'normal', weightKg: 14, reps: null, range: null }, ranged('dropset', 10, 10, 12)];
      },
    ],
  ]) {
    test(`a ranged exercise with ${label} cannot be sent unmixed: INVALID_PRESCRIPTION, exit 2, no body (7.4, R-04-042)`, () => {
      for (const mode of ['post', 'put']) {
        const spec = sessionA();
        mutate(spec);
        const err = expectEngineError(() => buildRoutineBody(desired(spec), mode), 'INVALID_PRESCRIPTION');
        assert.equal(err.exit, 2);
      }
    });
  }

  for (const type of ['amrap', 'Normal', 'drop_set', undefined]) {
    test(`a set of type ${String(type)} is refused: only warmup, normal, failure and dropset are sent (7.4, H-RT-5, R-04-012)`, () => {
      for (const mode of ['post', 'put']) {
        const spec = sessionA();
        spec.exercises[0].sets[1].type = type;
        expectRefused(() => buildRoutineBody(desired(spec), mode));
      }
    });
  }

  test('superset ids number from 0 per routine in order of appearance (7.4, validator C17)', () => {
    const spec = sessionA();
    spec.exercises[1].supersetId = 7;
    spec.exercises[2].supersetId = 7;
    spec.exercises[6].supersetId = 3;
    spec.exercises[7].supersetId = 3;
    const body = buildRoutineBody(desired(spec), 'post');
    assert.deepEqual(
      body.routine.exercises.map((e) => e.superset_id),
      [null, 0, 0, null, null, null, 1, 1],
    );
  });

  test('custom_metric is always null and no response-only key, rpe or rir is ever sent (H-RT-6, H-RT-9)', () => {
    const spec = sessionA({
      extra: { id: 'r-1', created_at: '2026-11-20T10:00:00.000Z', updated_at: '2026-11-20T10:00:00.000Z', updatedAt: '2026-11-20T10:00:00.000Z' },
    });
    spec.exercises = spec.exercises.map((e, i) => ({
      ...e,
      extra: { id: `x-${i}`, index: i, title: 'Bench Press (Barbell)', trackKey: `A${i}`, rpe: 8, rir: 2 },
      sets: e.sets.map((s, k) => ({ ...s, extra: { index: k, rpe: 8, rir: 2, customMetric: 12, custom_metric: 12 } })),
    }));
    const body = buildRoutineBody(desired(spec), 'put');
    assert.deepEqual(body, expectedSessionA());
    const text = JSON.stringify(body);
    for (const key of ['"id"', '"index"', '"title":"Bench', '"created_at"', '"updated_at"', '"rpe"', '"rir"', '"trackKey"', '"updatedAt"']) {
      assert.ok(!text.includes(key), `${key} must not be sent`);
    }
  });

  test('a pound load is sent as its unrounded kilogram conversion (H-LM-2, DESIGN 7.4)', () => {
    const kg135lb = 135 / LB_PER_KG;
    const spec = sessionA();
    spec.exercises[0].sets = times(3, ranged('normal', kg135lb, 6, 10));
    const body = buildRoutineBody(desired(spec), 'post');
    for (const set of body.routine.exercises[0].sets) assert.equal(set.weight_kg, kg135lb);
    assert.notEqual(kg135lb, Math.round(kg135lb * 100) / 100, 'the value has more than two decimals, so rounding would show');
  });

  for (const [label, mutate] of [
    ['a NaN weight', (s) => { s.exercises[0].sets[1].weightKg = Number.NaN; }],
    ['an infinite weight', (s) => { s.exercises[0].sets[1].weightKg = Number.POSITIVE_INFINITY; }],
    ['a NaN range start', (s) => { s.exercises[1].sets[0].range = [Number.NaN, 15]; }],
    ['an infinite range end', (s) => { s.exercises[1].sets[0].range = [12, Number.POSITIVE_INFINITY]; }],
    ['NaN fixed reps', (s) => { s.exercises[3].sets = [{ type: 'normal', weightKg: 20, reps: Number.NaN, range: null }]; }],
    ['an infinite rest', (s) => { s.exercises[0].restSeconds = Number.POSITIVE_INFINITY; }],
    ['a NaN duration', (s) => { s.exercises[4].sets[0].durationSeconds = Number.NaN; }],
    ['a NaN distance', (s) => { s.exercises[5].sets[0].distanceMeters = Number.NaN; }],
    ['a NaN superset id', (s) => { s.exercises[1].supersetId = Number.NaN; s.exercises[2].supersetId = Number.NaN; }],
    ['a NaN folder id', (s) => { s.folderId = Number.NaN; }],
  ]) {
    test(`${label} aborts the build with NON_FINITE_NUMBER (R-11-044)`, () => {
      const spec = sessionA();
      mutate(spec);
      const err = expectEngineError(() => buildRoutineBody(desired(spec), 'put'), 'NON_FINITE_NUMBER');
      assert.equal(err.exit, 70);
    });
  }

  // R-04-013 and 7.4: reps, rep_range, rest_seconds, duration_seconds and distance_meters are integers or null. The
  // desired routine holds integers there (plan schema nRoutine), so a fraction is refused, never rounded into a target
  // the plan does not hold.
  for (const [label, mutate] of [
    ['fractional fixed reps', (s) => { s.exercises[3].sets = [{ type: 'normal', weightKg: 20, reps: 8.5, range: null }]; }],
    ['a fractional range start', (s) => { s.exercises[1].sets[0].range = [11.5, 15]; }],
    ['a fractional range end', (s) => { s.exercises[1].sets[0].range = [12, 14.5]; }],
    ['fractional reps on a warm-up that would be sent as {n, n}', (s) => { s.exercises[0].sets[0] = { type: 'warmup', weightKg: 40, reps: 7.5, range: null }; }],
    ['a fractional rest', (s) => { s.exercises[0].restSeconds = 90.5; }],
    ['a fractional duration', (s) => { s.exercises[4].sets[0].durationSeconds = 45.5; }],
    ['a fractional distance', (s) => { s.exercises[5].sets[0].distanceMeters = 20.25; }],
  ]) {
    test(`${label} is refused: the payload carries only integer counts (R-04-013)`, () => {
      for (const mode of ['post', 'put']) {
        const spec = sessionA();
        mutate(spec);
        expectRefused(() => buildRoutineBody(desired(spec), mode));
      }
    });
  }
});

describe('buildFolderBody (DESIGN 7.4, H-RT-2)', () => {
  test('{routine_folder: {title}} and nothing else', () => {
    assert.deepEqual(buildFolderBody('Full Body 3x'), { routine_folder: { title: 'Full Body 3x' } });
    assert.deepEqual(buildFolderBody('Ganzkörper 3x (2)'), { routine_folder: { title: 'Ganzkörper 3x (2)' } });
  });
});

// ---------------------------------------------------------------------------------------------------------------
// The custom-template body [TAX T13] with a toy taxonomy (the Taxonomy shape of DESIGN 4: the raw lists plus
// muscle(id), pattern(id) and item(id)); the hevyGroup and hevyDefault values follow Hevy's enums (H-EX-3, H-EX-4).
// ---------------------------------------------------------------------------------------------------------------

const TOY_MUSCLES = [
  ['chest', 'chest'],
  ['front_delts', 'shoulders'],
  ['side_delts', 'shoulders'],
  ['rear_delts', 'shoulders'],
  ['lats', 'lats'],
  ['upper_back', 'upper_back'],
  ['traps', 'traps'],
  ['biceps', 'biceps'],
  ['triceps', 'triceps'],
  ['forearms', 'forearms'],
  ['abs', 'abdominals'],
  ['erectors', 'lower_back'],
  ['glutes', 'glutes'],
  ['abductors', 'abductors'],
  ['adductors', 'adductors'],
  ['quads', 'quadriceps'],
  ['hamstrings', 'hamstrings'],
  ['calves', 'calves'],
  ['neck', 'neck'],
].map(([id, hevyGroup]) => ({ id, label: id, hevyGroup }));
const TOY_CLASSES = [
  ['barbell', 'barbell', 'barbell'],
  ['dumbbell', 'dumbbell', 'dumbbell'],
  ['kettlebell', 'kettlebell', 'kettlebell'],
  ['cable', 'machine', 'cable_stack'],
  ['machine', 'machine', 'machine_stack'],
  ['bodyweight', 'none', 'none'],
  ['band', 'resistance_band', 'none'],
  ['other', 'other', 'none'],
].map(([id, hevyDefault, defaultLoadClass]) => ({ id, label: id, hevyDefault, hevyAccepted: [hevyDefault], defaultLoadClass }));

function toyTaxonomy({ muscleList = TOY_MUSCLES, classList = TOY_CLASSES } = {}) {
  const muscles = new Map(muscleList.map((m) => [m.id, m]));
  return {
    schemaVersion: 1,
    taxonomyVersion: 'toy-1',
    muscles: muscleList,
    equipmentClasses: classList,
    patterns: [],
    items: [],
    hevy: {
      typeAliases: { bodyweight_reps: 'bodyweight_weighted', bodyweight_assisted_reps: 'bodyweight_assisted' },
      muscleGroups: [
        'abdominals', 'shoulders', 'biceps', 'triceps', 'forearms', 'quadriceps', 'hamstrings', 'calves', 'glutes', 'abductors',
        'adductors', 'lats', 'upper_back', 'traps', 'lower_back', 'chest', 'cardio', 'neck', 'full_body', 'other',
      ],
      equipment: ['none', 'barbell', 'dumbbell', 'kettlebell', 'machine', 'plate', 'resistance_band', 'suspension', 'other'],
    },
    muscle: (id) => muscles.get(id) ?? null,
    pattern: () => null,
    item: () => null,
  };
}

function unresolved({ id, customTitle, type, primary, secondary, cls }) {
  return {
    id,
    name: customTitle,
    status: 'active',
    hevy: { status: 'unresolved', customTitle, type, reason: 'not in the Hevy catalog' },
    muscles: { primary, secondary, emphasis: [] },
    movementPattern: 'toy_pattern',
    equipment: { class: cls, requires: [['toy_item']], loadClass: null },
  };
}

describe('buildCustomTemplateBody projects an unresolved entry [TAX T13] with create-side type names (D-015)', () => {
  test('bodyweight_weighted: exercise_type bodyweight_reps, muscle_group from the first primary, other_muscles sorted without it (TAX 7 item 19)', () => {
    const entry = unresolved({
      id: 'ring_dip_weighted',
      customTitle: 'Ring Dip (Weighted)',
      type: 'bodyweight_weighted',
      primary: ['chest', 'triceps'],
      secondary: ['front_delts'],
      cls: 'bodyweight',
    });
    assert.deepEqual(buildCustomTemplateBody(entry, toyTaxonomy()), {
      exercise: {
        title: 'Ring Dip (Weighted)',
        exercise_type: 'bodyweight_reps',
        equipment_category: 'none',
        muscle_group: 'chest',
        other_muscles: ['shoulders', 'triceps'],
      },
    });
  });

  test('bodyweight_assisted becomes bodyweight_assisted_reps; the class gives its Hevy default equipment', () => {
    const entry = unresolved({
      id: 'band_assisted_nordic_curl',
      customTitle: 'Band Assisted Nordic Curl',
      type: 'bodyweight_assisted',
      primary: ['hamstrings'],
      secondary: ['glutes', 'calves'],
      cls: 'band',
    });
    assert.deepEqual(buildCustomTemplateBody(entry, toyTaxonomy()), {
      exercise: {
        title: 'Band Assisted Nordic Curl',
        exercise_type: 'bodyweight_assisted_reps',
        equipment_category: 'resistance_band',
        muscle_group: 'hamstrings',
        other_muscles: ['calves', 'glutes'],
      },
    });
  });

  test("other muscles in the primary's Hevy group are left out and each group appears once", () => {
    const entry = unresolved({
      id: 'cable_y_raise_toy',
      customTitle: 'Cable Y Raise',
      type: 'weight_reps',
      primary: ['side_delts'],
      secondary: ['rear_delts', 'traps', 'front_delts', 'upper_back'],
      cls: 'cable',
    });
    assert.deepEqual(buildCustomTemplateBody(entry, toyTaxonomy()), {
      exercise: {
        title: 'Cable Y Raise',
        exercise_type: 'weight_reps',
        equipment_category: 'machine',
        muscle_group: 'shoulders',
        other_muscles: ['traps', 'upper_back'],
      },
    });
  });

  test('the other primaries count with the secondaries, distinct and sorted by code units', () => {
    const entry = unresolved({
      id: 'hip_thrust_machine_toy',
      customTitle: 'Glute Drive Toy',
      type: 'weight_reps',
      primary: ['glutes', 'hamstrings', 'quads'],
      secondary: ['erectors', 'adductors', 'abductors'],
      cls: 'machine',
    });
    assert.deepEqual(buildCustomTemplateBody(entry, toyTaxonomy()).exercise.other_muscles, [
      'abductors',
      'adductors',
      'hamstrings',
      'lower_back',
      'quadriceps',
    ]);
  });

  for (const [type, cls, hevyEquipment] of [
    ['weight_reps', 'barbell', 'barbell'],
    ['reps_only', 'bodyweight', 'none'],
    ['duration', 'other', 'other'],
    ['weight_duration', 'kettlebell', 'kettlebell'],
    ['short_distance_weight', 'dumbbell', 'dumbbell'],
    ['distance_duration', 'other', 'other'],
  ]) {
    test(`${type} keeps its name; class ${cls} gives ${hevyEquipment}; no secondary gives an empty list`, () => {
      const entry = unresolved({ id: `toy_${type}`, customTitle: `Toy ${type}`, type, primary: ['abs'], secondary: [], cls });
      assert.deepEqual(buildCustomTemplateBody(entry, toyTaxonomy()), {
        exercise: { title: `Toy ${type}`, exercise_type: type, equipment_category: hevyEquipment, muscle_group: 'abdominals', other_muscles: [] },
      });
    });
  }
});

// A custom exercise can never be deleted through the API and its type can never be edited (H-EX-6), so the projection
// refuses anything Hevy's create request does not take: the 8 creatable types (H-EX-2, D-015), the 20 muscle groups
// (H-EX-3), the 9 equipment categories (H-EX-4), a title of at most 250 characters (DESIGN 6a, H-LM-5), and only for
// an unresolved entry (T13). Each case changes one field of an entry that projects (the control).
describe('buildCustomTemplateBody refuses an entry Hevy cannot take as a custom exercise (H-EX-6, TAX T13)', () => {
  const toyRaise = (overrides = {}) =>
    unresolved({ id: 'toy_raise', customTitle: 'Toy Raise', type: 'weight_reps', primary: ['side_delts'], secondary: ['traps'], cls: 'cable', ...overrides });

  test('the control: the unchanged entry projects', () => {
    assert.deepEqual(buildCustomTemplateBody(toyRaise(), toyTaxonomy()), {
      exercise: { title: 'Toy Raise', exercise_type: 'weight_reps', equipment_category: 'machine', muscle_group: 'shoulders', other_muscles: ['traps'] },
    });
  });

  for (const type of ['floors_duration', 'steps_duration']) {
    test(`the read-side-only type ${type} is refused (H-EX-2: not creatable)`, () => {
      expectRefused(() => buildCustomTemplateBody(toyRaise({ type }), toyTaxonomy()));
    });
  }

  for (const type of ['weight_reps_v2', 'cardio', undefined]) {
    test(`an unknown type (${String(type)}) is refused`, () => {
      expectRefused(() => buildCustomTemplateBody(toyRaise({ type }), toyTaxonomy()));
    });
  }

  test('a resolved entry is refused, even one carrying a custom title: only an unresolved entry gets a custom exercise (T13)', () => {
    const entry = toyRaise();
    entry.hevy = { status: 'resolved', templateId: '422B08F1', title: 'Lateral Raise (Dumbbell)', type: 'weight_reps', customTitle: 'Toy Raise' };
    expectRefused(() => buildCustomTemplateBody(entry, toyTaxonomy()));
  });

  test('an unknown primary muscle is refused', () => {
    expectRefused(() => buildCustomTemplateBody(toyRaise({ primary: ['serratus'] }), toyTaxonomy()));
  });

  test('an unknown secondary muscle is refused', () => {
    expectRefused(() => buildCustomTemplateBody(toyRaise({ secondary: ['traps', 'serratus'] }), toyTaxonomy()));
  });

  for (const [muscleId, badGroup] of [
    ['side_delts', 'delts'],
    ['traps', 'trapezius'],
  ]) {
    test(`a muscle mapped to ${badGroup}, which is not one of Hevy's 20 groups, is refused (H-EX-3)`, () => {
      const muscleList = TOY_MUSCLES.map((m) => (m.id === muscleId ? { ...m, hevyGroup: badGroup } : m));
      expectRefused(() => buildCustomTemplateBody(toyRaise(), toyTaxonomy({ muscleList })));
    });
  }

  test('an unknown equipment class is refused', () => {
    expectRefused(() => buildCustomTemplateBody(toyRaise({ cls: 'smith_machine' }), toyTaxonomy()));
  });

  test("a class whose default is not one of Hevy's 9 equipment categories is refused (H-EX-4: no cable category)", () => {
    const classList = TOY_CLASSES.map((c) => (c.id === 'cable' ? { ...c, hevyDefault: 'cable' } : c));
    expectRefused(() => buildCustomTemplateBody(toyRaise(), toyTaxonomy({ classList })));
  });

  test('a title of 250 characters is sent as given; one of 251 is refused (DESIGN 6a, H-LM-5)', () => {
    const title250 = `Toy Raise ${'x'.repeat(240)}`;
    assert.equal(title250.length, 250);
    assert.equal(buildCustomTemplateBody(toyRaise({ customTitle: title250 }), toyTaxonomy()).exercise.title, title250);
    expectRefused(() => buildCustomTemplateBody(toyRaise({ customTitle: `${title250}x` }), toyTaxonomy()));
  });
});

describe('built bodies pass the local fake strict request validation and read back as sent (DESIGN 12.1)', () => {
  let fake;
  before(async () => {
    fake = await startFakeHevy({ seed: 'empty', clock: createFakeClock('2026-11-24T09:00:00Z') });
  });
  after(async () => {
    await fake.close();
  });

  const strip = (exercises) =>
    exercises.map((e) => ({
      exercise_template_id: e.exercise_template_id,
      superset_id: e.superset_id,
      rest_seconds: e.rest_seconds,
      notes: e.notes,
      sets: e.sets.map(({ index, ...set }) => set),
    }));

  test('a folder POST, a routine POST and a PUT, all built by the payload builders, are accepted', async () => {
    const lf = loopbackFetch();
    const clock = createTestClock(T0);
    const client = createHevyClient({ key: fake.key, baseUrl: fake.url, testMode: true, allowWrites: true, fetchImpl: lf.fetch, sleep: clock.sleep, now: clock.now });
    const folder = await client.createFolder(buildFolderBody('Payload Test Plan'));
    assert.equal(typeof folder.id, 'number');

    const postBody = buildRoutineBody(desired(sessionA({ folderId: folder.id })), 'post');
    const created = await client.createRoutine(postBody);
    assert.equal(typeof created.id, 'string');
    const readBack = await client.getRoutine(created.id);
    assert.equal(readBack.status, 'present');
    assert.equal(readBack.routine.title, 'A - Upper');
    assert.equal(readBack.routine.folder_id, folder.id);
    assert.deepEqual(strip(readBack.routine.exercises), postBody.routine.exercises);

    const putBody = buildRoutineBody(desired(sessionA({ folderId: folder.id, title: 'A - Upper (v2)' })), 'put');
    const updated = await client.updateRoutine(created.id, putBody);
    assert.equal(updated.routine.title, 'A - Upper (v2)');
    assert.deepEqual(strip(updated.routine.exercises), putBody.routine.exercises);

    const template = buildCustomTemplateBody(
      unresolved({ id: 'toy_raise', customTitle: 'Toy Raise', type: 'bodyweight_weighted', primary: ['side_delts'], secondary: ['traps'], cls: 'cable' }),
      toyTaxonomy(),
    );
    const createdTemplate = await client.createCustomTemplate(template);
    assert.equal(typeof createdTemplate.rawId, 'number');
    const writes = fake.requests.filter((r) => r.method !== 'GET');
    assert.deepEqual(writes.map((r) => r.body), [buildFolderBody('Payload Test Plan'), postBody, putBody, template]);
  });
});
