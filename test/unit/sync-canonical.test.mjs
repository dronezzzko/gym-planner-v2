// Tests for engine/sync/canonical.mjs (package S4-04): canonRoutine, canonWorkout, fingerprint and writeDiffs.
// Written from docs/DESIGN.md 4.4, 6d, 7.2 and 7.4 and docs/design/reconciliation-and-sync.md ([SYN] 2.3.1, 2.3.5,
// 2.5 step 5, 3, 4.1, E1, E13, E16, E19, E20 and section 7 items 1, 2 and 14). Expected values come from those
// documents and from hand calculation; the routine-states fixtures are the synthetic ones in test/fixtures/hevy/.
//
// Readings of points the design leaves open (each is listed in the package's test report):
// - A DiffItem is a string path or an object carrying it in `path` (or `field`); E19 and E20 name reps diffs
//   `ex<i>.s<j>.reps`. Other field names are not fixed by the design, so other diffs are checked by count only; the
//   routine-level note item ([SYN 2.3.5] `routineNote`) is checked to name a note and not to be an exercise path.
// - `nonIntegral` is reported somewhere inside the returned NRoutine (a flag or a list); the tests look for any
//   non-empty `nonIntegral` value in the result.
// - "A GET body or a request payload alike" (DESIGN.md 4.4) includes their envelopes: the `{routine: {...}}` that
//   buildRoutineBody returns (7.4) and the `{routine}` of a GET by id, an array of one accepted (7.2).
// - buildRoutineBody (engine/hevy/payload.mjs, package S4-03) takes the DesiredRoutine of DESIGN.md 4.3, which the
//   design names without defining; the tests give it NRoutine's field names, with the note texts and the superset
//   group under both names the builder may read, as test/client/payload.test.mjs does.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildRoutineBody } from '../../engine/hevy/payload.mjs';
import { canonicalJson, sha256Hex } from '../../engine/util/canonical.mjs';
import { parseInstant } from '../../engine/util/time.mjs';
import * as canonical from '../../engine/sync/canonical.mjs';
import { diffItems } from '../../engine/sync/align.mjs';

const { canonRoutine, canonWorkout, fingerprint, writeDiffs } = canonical;

const TOL = Object.freeze({ weightKg: 0.01 });
const NROUTINE_SET_KEYS = ['type', 'weightKg', 'reps', 'repRange', 'durationSeconds', 'distanceMeters'];
const NWORKOUT_SET_KEYS = ['index', 'type', 'weightKg', 'reps', 'durationSeconds', 'distanceMeters', 'rpe', 'customMetric'];

const E16_VIEW_TEXT =
  '{"endTime":"2026-11-26T18:58:00.000Z","exercises":[{"sets":[' +
  '{"customMetric":null,"distanceMeters":null,"durationSeconds":null,"reps":10,"rpe":null,"type":"normal","weightKg":80},' +
  '{"customMetric":null,"distanceMeters":null,"durationSeconds":null,"reps":10,"rpe":null,"type":"normal","weightKg":80},' +
  '{"customMetric":null,"distanceMeters":null,"durationSeconds":null,"reps":10,"rpe":null,"type":"normal","weightKg":80}' +
  '],"supersetId":null,"templateId":"79D0BB3A"}],"routineId":"routine-A","startTime":"2026-11-26T18:00:00.000Z"}';
const E16_SHA256 = '7b57436a4a9e8ce2648c04d755b788b21166b5ee3697783860fa57ab19dbb387';
const E16_THIRD_REPS_7_SHA256 = 'fefa0ae1f4ac82e0ae73ac17c2e691ddf58f6a01a4031bf1d972508a3ffc63e4';

// ---------------------------------------------------------------------------------------------------------------
// Helpers

const clone = (value) => structuredClone(value);

function lazy(make) {
  let made = false;
  let value;
  return () => {
    if (!made) {
      value = make();
      made = true;
    }
    return value;
  };
}

function fixture(relPath) {
  const url = new URL(`../fixtures/hevy/${relPath}`, import.meta.url);
  return JSON.parse(readFileSync(url, 'utf8'));
}

function routineStatesRoutine(state) {
  return fixture(`routine-states/${state}/routine.json`).response.body.routine;
}

function pick(object, keys) {
  return Object.fromEntries(keys.map((key) => [key, object[key]]));
}

function diffPath(item) {
  if (typeof item === 'string') return item;
  if (item !== null && typeof item === 'object') {
    if (typeof item.path === 'string') return item.path;
    if (typeof item.field === 'string') return item.field;
  }
  return JSON.stringify(item);
}

function diffPaths(items) {
  assert.ok(Array.isArray(items), 'writeDiffs returns an array');
  return items.map(diffPath).sort();
}

function nonIntegralReports(value) {
  const found = [];
  (function walk(node) {
    if (node === null || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    for (const [key, child] of Object.entries(node)) {
      if (key === 'nonIntegral') found.push(child);
      walk(child);
    }
  })(value);
  return found;
}

function isReported(value) {
  if (value === true) return true;
  if (typeof value === 'number') return value > 0;
  if (typeof value === 'string') return value !== '';
  if (Array.isArray(value)) return value.length > 0;
  if (value !== null && typeof value === 'object') return Object.keys(value).length > 0;
  return false;
}

function keysDeep(value, out = new Set()) {
  if (value !== null && typeof value === 'object') {
    for (const [key, child] of Object.entries(value)) {
      if (!Array.isArray(value)) out.add(key);
      keysDeep(child, out);
    }
  }
  return out;
}

function sets(n, make) {
  return Array.from({ length: n }, (_, k) => make(k));
}

// Hevy-shaped routines built from a compact description. A spec exercise is
// {templateId, title, rest, superset, note, sets: [{type?, kg, reps?, range?, duration?, distance?}]}.

function payloadRoutine({ title, folderId, notes, exercises }) {
  return {
    title,
    folder_id: folderId,
    notes,
    exercises: exercises.map((exercise) => ({
      exercise_template_id: exercise.templateId,
      superset_id: exercise.superset,
      rest_seconds: exercise.rest,
      notes: exercise.note,
      sets: exercise.sets.map((set) => {
        const out = {
          type: set.type ?? 'normal',
          weight_kg: set.kg ?? null,
          reps: set.range ? null : (set.reps ?? null),
          distance_meters: set.distance ?? null,
          duration_seconds: set.duration ?? null,
          custom_metric: null,
        };
        if (set.range) out.rep_range = { start: set.range[0], end: set.range[1] };
        return out;
      }),
    })),
  };
}

// `filledReps(exerciseIndex, setIndex)` gives the numeric reps Hevy shows on a ranged set (null when it shows none).
function getRoutine({ id, title, folderId, updatedAt, exercises, filledReps = () => null }) {
  return {
    id,
    title,
    folder_id: folderId,
    updated_at: updatedAt,
    created_at: '2026-11-21T10:00:00.000Z',
    exercises: exercises.map((exercise, i) => ({
      index: i,
      title: exercise.title,
      notes: exercise.note,
      exercise_template_id: exercise.templateId,
      superset_id: exercise.superset,
      sets: exercise.sets.map((set, k) => {
        const out = {
          index: k,
          type: set.type ?? 'normal',
          weight_kg: set.kg ?? null,
          reps: set.range ? filledReps(i, k) : (set.reps ?? null),
          distance_meters: set.distance ?? null,
          duration_seconds: set.duration ?? null,
          custom_metric: null,
        };
        if (set.range) out.rep_range = { start: set.range[0], end: set.range[1] };
        return out;
      }),
      rest_seconds: exercise.rest,
    })),
  };
}

const ranged = (n, kg, start, end) => sets(n, () => ({ kg, range: [start, end] }));
const fixed = (n, kg, reps) => sets(n, () => ({ kg, reps }));

// Fixture F, routine-A "A - Upper" ([SYN 6]): A0 to A4, every set normal, ranged, reps null.
const ROUTINE_A_SPEC = Object.freeze({
  title: 'A - Upper',
  folderId: 9001,
  notes: 'Upper/Lower v7. Warm-up: 5 min easy, then ramp-up sets.\nMissed a day? Do the next session.',
  exercises: [
    { templateId: '79D0BB3A', title: 'Bench Press (Barbell)', rest: 180, superset: null,
      note: 'DO: 3 x 6-10, stop 1-2 reps before failure. Rest 3 min.', sets: ranged(3, 80, 6, 10) },
    { templateId: '55E6546F', title: 'Bent Over Row (Barbell)', rest: 150, superset: null,
      note: 'DO: 3 x 8-12, stop 1-2 reps before failure. Rest 2.5 min.', sets: ranged(3, 70, 8, 12) },
    { templateId: '07B38369', title: 'Incline Bench Press (Dumbbell)', rest: 120, superset: null,
      note: 'DO: 3 x 8-12, stop 1-2 reps before failure. Rest 2 min.', sets: ranged(3, 26, 8, 12) },
    { templateId: '422B08F1', title: 'Lateral Raise (Dumbbell)', rest: 0, superset: 0,
      note: 'DO: 3 x 12-15 in a superset with Bicep Curl.', sets: ranged(3, 10, 12, 15) },
    { templateId: '37FCC2BB', title: 'Bicep Curl (Dumbbell)', rest: 90, superset: 0,
      note: 'DO: 3 x 10-12 after each Lateral Raise set.', sets: ranged(3, 14, 10, 12) },
  ],
});

// Fixture F, routine-C "C - Upper 2".
const ROUTINE_C_SPEC = Object.freeze({
  title: 'C - Upper 2',
  folderId: 9001,
  notes: 'Upper/Lower v7. Session C.',
  exercises: [
    { templateId: '79D0BB3A', title: 'Bench Press (Barbell)', rest: 120, superset: null,
      note: 'DO: 3 x 10-12, stop 1-2 reps before failure. Rest 2 min.', sets: ranged(3, 65, 10, 12) },
    { templateId: '6A6C31A5', title: 'Lat Pulldown (Cable)', rest: 120, superset: null,
      note: 'DO: 3 x 10-12, stop 1-2 reps before failure. Rest 2 min.', sets: ranged(3, 60, 10, 12) },
    { templateId: '2C37EC5E', title: 'Pull Up (Assisted)', rest: 120, superset: null,
      note: 'DO: 3 x 6-10, stop 1-2 reps before failure. Rest 2 min.', sets: ranged(3, 20, 6, 10) },
  ],
});

// A spec exercising the fields routine-A lacks: fixed reps, duration and distance sets.
const MIXED_SPEC = Object.freeze({
  title: 'B - Lower',
  folderId: 9001,
  notes: 'Lower.',
  exercises: [
    { templateId: '75A4F6C4', title: 'Leg Extension (Machine)', rest: 90, superset: null,
      note: 'DO: 3 x 12.', sets: fixed(3, 40, 12) },
    { templateId: 'C6C9B8A0', title: 'Plank', rest: 60, superset: null,
      note: 'DO: 3 x 45 s.', sets: sets(3, () => ({ duration: 45 })) },
    { templateId: 'B8E6F1A3', title: 'Farmers Walk', rest: 90, superset: null,
      note: 'DO: 3 x 40 m.', sets: sets(3, () => ({ kg: 32, distance: 40 })) },
  ],
});

function specWith(spec, mutate) {
  const copy = clone(spec);
  mutate(copy);
  return copy;
}

function desiredOf(spec) {
  return canonRoutine(payloadRoutine(spec));
}

function currentOf(spec, opts = {}) {
  return canonRoutine(
    getRoutine({ id: 'routine-x', updatedAt: '2026-11-21T10:00:05.000Z', ...spec, ...opts }),
  );
}

// The DesiredRoutine of a spec, the input of engine/hevy/payload.mjs buildRoutineBody (see the readings above).
function desiredRoutine(spec) {
  return {
    title: spec.title,
    folderId: spec.folderId,
    routineNote: spec.notes,
    notes: spec.notes,
    exercises: spec.exercises.map((exercise) => ({
      templateId: exercise.templateId,
      supersetId: exercise.superset,
      supersetGroup: exercise.superset,
      restSeconds: exercise.rest,
      note: exercise.note,
      notes: exercise.note,
      sets: exercise.sets.map((set) => ({
        type: set.type ?? 'normal',
        weightKg: set.kg ?? null,
        reps: set.range ? null : (set.reps ?? null),
        repRange: set.range ? { start: set.range[0], end: set.range[1] } : null,
        durationSeconds: set.duration ?? null,
        distanceMeters: set.distance ?? null,
      })),
    })),
  };
}

const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);

// Reference projection of [SYN 2.3.1]'s performance view, used to compute expected fingerprints of fixtures. It is
// checked against E16's published vector below before any test relies on it.
function referenceView(raw) {
  const byIndex = (a, b) => a.index - b.index;
  const iso = (text) => new Date(parseInstant(text)).toISOString();
  return {
    routineId: raw.routine_id ?? null,
    startTime: iso(raw.start_time),
    endTime: iso(raw.end_time),
    exercises: [...raw.exercises].sort(byIndex).map((exercise) => ({
      templateId: exercise.exercise_template_id,
      supersetId: exercise.superset_id ?? null,
      sets: [...exercise.sets].sort(byIndex).map((set) => ({
        type: set.type,
        weightKg: set.weight_kg ?? null,
        reps: set.reps ?? null,
        durationSeconds: set.duration_seconds ?? null,
        distanceMeters: set.distance_meters ?? null,
        rpe: set.rpe ?? null,
        customMetric: set.custom_metric ?? null,
      })),
    })),
  };
}

function referenceFingerprint(raw) {
  return sha256Hex(canonicalJson(referenceView(raw)));
}

// w-201 of [SYN E16] as Hevy would return it, with the fields the fingerprint must ignore filled in.
function rawW201(thirdReps = 10) {
  const set = (k, reps) => ({
    index: k,
    type: 'normal',
    weight_kg: 80,
    reps,
    distance_meters: null,
    duration_seconds: null,
    rpe: null,
    custom_metric: null,
  });
  return {
    id: 'w-201',
    title: 'A - Upper',
    routine_id: 'routine-A',
    description: '',
    start_time: '2026-11-26T18:00:00+00:00',
    end_time: '2026-11-26T18:58:00+00:00',
    updated_at: '2026-11-26T19:00:00.000Z',
    created_at: '2026-11-26T19:00:00.000Z',
    media: [],
    exercises: [
      {
        index: 0,
        title: 'Bench Press (Barbell)',
        notes: null,
        exercise_template_id: '79D0BB3A',
        superset_id: null,
        sets: [set(0, 10), set(1, 10), set(2, thirdReps)],
      },
    ],
  };
}

// The same workout as an NWorkout written out by hand from DESIGN.md 6d (index and title included).
function nWorkoutW201(thirdReps = 10) {
  const set = (k, reps) => ({
    index: k,
    type: 'normal',
    weightKg: 80,
    reps,
    durationSeconds: null,
    distanceMeters: null,
    rpe: null,
    customMetric: null,
  });
  return {
    id: 'w-201',
    routineId: 'routine-A',
    startTime: '2026-11-26T18:00:00.000Z',
    endTime: '2026-11-26T18:58:00.000Z',
    createdAt: '2026-11-26T19:00:00.000Z',
    updatedAt: '2026-11-26T19:00:00.000Z',
    exercises: [
      {
        index: 0,
        templateId: '79D0BB3A',
        title: 'Bench Press (Barbell)',
        supersetId: null,
        sets: [set(0, 10), set(1, 10), set(2, thirdReps)],
      },
    ],
  };
}

// A synthetic workout with every awkward set kind: warm-up, RPE, pounds, duration, distance, floors.
function rawMixedWorkout() {
  return {
    id: 'w-mixed',
    title: 'Back and shoulders',
    routine_id: null,
    description: 'Weights corrected after the session.',
    start_time: '2026-11-22T19:05:31+01:00',
    end_time: '2026-11-22T20:00:00+01:00',
    updated_at: '2026-11-22T19:30:00.000Z',
    created_at: '2026-11-22T19:01:00.000Z',
    media: [{ type: 'image', url: 'https://example.invalid/photo.jpg' }],
    exercises: [
      {
        index: 0,
        title: 'Squat (Barbell)',
        notes: 'Left knee felt tight today.',
        exercise_template_id: 'D04AC939',
        superset_id: null,
        sets: [
          { index: 0, type: 'warmup', weight_kg: 60, reps: 5, distance_meters: null, duration_seconds: null, rpe: null,
            custom_metric: null },
          { index: 1, type: 'normal', weight_kg: 102.05840462301894, reps: 5, distance_meters: null,
            duration_seconds: null, rpe: 7.5, custom_metric: null },
        ],
      },
      {
        index: 1,
        title: 'Plank',
        notes: null,
        exercise_template_id: 'C6C9B8A0',
        superset_id: 0,
        sets: [{ index: 0, type: 'normal', weight_kg: null, reps: null, distance_meters: null, duration_seconds: 60,
          rpe: null, custom_metric: null }],
      },
      {
        index: 2,
        title: 'Farmers Walk',
        notes: null,
        exercise_template_id: 'B8E6F1A3',
        superset_id: 0,
        sets: [{ index: 0, type: 'failure', weight_kg: 32, reps: null, distance_meters: 40, duration_seconds: null,
          rpe: null, custom_metric: null }],
      },
      {
        index: 3,
        title: 'Stair Machine (Floors)',
        notes: null,
        exercise_template_id: '3A1C2B6E',
        superset_id: null,
        sets: [{ index: 0, type: 'normal', weight_kg: null, reps: null, distance_meters: null, duration_seconds: 600,
          rpe: null, custom_metric: 15 }],
      },
    ],
  };
}

// ---------------------------------------------------------------------------------------------------------------
// canonRoutine

describe('canonRoutine: the GET body of a routine ([SYN 2.3.1], 4.1)', () => {
  const raw = routineStatesRoutine('a-planner-written');
  const n = lazy(() => canonRoutine(raw));

  test('routine-level fields: title, folderId, updatedAt, and the note unreadable when GET has no notes key', () => {
    assert.equal(n().title, 'A - Full Body');
    assert.equal(n().folderId, 2206981);
    assert.equal(n().updatedAt, '2026-11-10T19:30:12.481Z');
    assert.deepEqual(n().note, { readable: false });
  });

  test('exercises keep their order, template ids, supersets, rest and notes', () => {
    assert.equal(n().exercises.length, 6);
    assert.deepEqual(
      n().exercises.map((e) => e.templateId),
      ['D04AC939', '79D0BB3A', '75A4F6C4', '6A6C31A5', '422B08F1', '94B7239B'],
    );
    assert.deepEqual(n().exercises.map((e) => e.supersetId), [null, null, null, null, 0, 0]);
    assert.deepEqual(n().exercises.map((e) => e.restSeconds), [180, 150, 90, 120, 0, 90]);
    assert.deepEqual(n().exercises.map((e) => e.note), raw.exercises.map((e) => e.notes));
  });

  test('sets: ranged sets keep reps null and their range; fixed sets keep reps and have no range', () => {
    const ranged80 = { type: 'normal', weightKg: 80, reps: null, repRange: { start: 6, end: 10 }, durationSeconds: null,
      distanceMeters: null };
    const fixed40 = { type: 'normal', weightKg: 40, reps: 12, repRange: null, durationSeconds: null,
      distanceMeters: null };
    const nullWeight = { type: 'normal', weightKg: null, reps: null, repRange: { start: 10, end: 15 },
      durationSeconds: null, distanceMeters: null };
    assert.deepEqual(n().exercises[0].sets.map((s) => pick(s, NROUTINE_SET_KEYS)), [ranged80, ranged80, ranged80]);
    assert.deepEqual(n().exercises[2].sets.map((s) => pick(s, NROUTINE_SET_KEYS)), [fixed40, fixed40, fixed40]);
    assert.deepEqual(n().exercises[3].sets.map((s) => pick(s, NROUTINE_SET_KEYS)), [nullWeight, nullWeight, nullWeight]);
    for (const exercise of n().exercises) {
      assert.equal(exercise.sets.length, 3);
      for (const set of exercise.sets) {
        for (const key of NROUTINE_SET_KEYS) assert.ok(key in set, `set has ${key}`);
      }
    }
  });

  test('custom_metric is left out of NRoutine (floors and steps types are excluded from plans)', () => {
    const keys = keysDeep(n());
    assert.ok(!keys.has('customMetric'), 'no customMetric key');
    assert.ok(!keys.has('custom_metric'), 'no custom_metric key');
  });

  test('without trackKeys every exercise has no track key (null or absent)', () => {
    for (const exercise of n().exercises) assert.equal(exercise.trackKey ?? null, null);
  });

  test('opts.trackKeys labels the exercises in order', () => {
    const keyed = canonRoutine(raw, { trackKeys: ['A0', 'A1', 'A2', 'A3', 'A4', 'A5'] });
    assert.deepEqual(keyed.exercises.map((e) => e.trackKey), ['A0', 'A1', 'A2', 'A3', 'A4', 'A5']);
  });

  test('the input is not modified and the result is the same on every call', () => {
    const input = routineStatesRoutine('a-planner-written');
    const before = clone(input);
    const first = canonRoutine(input);
    const second = canonRoutine(input);
    assert.deepEqual(input, before);
    assert.deepEqual(first, second);
  });
});

describe('canonRoutine: a request payload and the GET body alike ([SYN 2.3.1])', () => {
  const payload = payloadRoutine(ROUTINE_A_SPEC);
  const fromPayload = lazy(() => canonRoutine(payload));
  const fromGet = lazy(() => canonRoutine(getRoutine({ id: 'routine-A', updatedAt: '2026-11-21T10:00:05.000Z', ...ROUTINE_A_SPEC })));

  test('the payload has the routine-level notes key, so its note is readable and normalised', () => {
    assert.deepEqual(fromPayload().note, {
      readable: true,
      text: 'Upper/Lower v7. Warm-up: 5 min easy, then ramp-up sets.\nMissed a day? Do the next session.',
    });
    assert.equal(fromPayload().title, 'A - Upper');
    assert.equal(fromPayload().folderId, 9001);
    assert.equal(fromPayload().updatedAt ?? null, null);
  });

  test('both forms give the same exercises and sets', () => {
    const view = (r) =>
      r.exercises.map((e) => ({
        templateId: e.templateId,
        supersetId: e.supersetId,
        restSeconds: e.restSeconds,
        note: e.note,
        sets: e.sets.map((s) => pick(s, NROUTINE_SET_KEYS)),
      }));
    assert.deepEqual(view(fromPayload()), view(fromGet()));
  });

  test('a routine with no exercises canonicalises to an empty list', () => {
    const n = canonRoutine({ title: 'Empty', folder_id: 9001, notes: '', exercises: [] });
    assert.deepEqual(n.exercises, []);
    assert.deepEqual(n.note, { readable: true, text: null });
  });
});

describe('canonRoutine unwraps the {routine} envelope of a request payload and of a GET by id (DESIGN.md 4.4, 7.2, 7.4)', () => {
  const SPECS = [ROUTINE_A_SPEC, ROUTINE_C_SPEC, MIXED_SPEC];

  test('buildRoutineBody output, POST and PUT, canonicalises exactly like the routine inside the envelope', () => {
    for (const spec of SPECS) {
      for (const mode of ['post', 'put']) {
        const label = `${spec.title} (${mode})`;
        const body = buildRoutineBody(desiredRoutine(spec), mode);
        assert.ok(isPlainObject(body.routine), `${label}: DESIGN.md 7.4 wraps the routine as {routine: {...}}`);
        const n = canonRoutine(body);
        assert.deepEqual(n, canonRoutine(body.routine), label);
        assert.equal(n.title, spec.title, label);
        assert.equal(n.folderId, spec.folderId, label);
        assert.deepEqual(n.note, { readable: true, text: spec.notes }, `${label}: the payload's notes key makes the note readable`);
        assert.deepEqual(n.exercises.map((e) => e.templateId), spec.exercises.map((e) => e.templateId), label);
        assert.deepEqual(n.exercises.map((e) => e.sets.length), spec.exercises.map((e) => e.sets.length), label);
      }
    }
  });

  test('canon of the payload buildRoutineBody sends equals the desired form the writeDiffs tests build by hand', () => {
    for (const spec of SPECS) {
      assert.deepEqual(canonRoutine(buildRoutineBody(desiredRoutine(spec), 'put')), desiredOf(spec), spec.title);
    }
  });

  test('a GET by id: the recorded {routine: {...}} body and the array form {routine: [one]} canonicalise like the bare routine', () => {
    for (const state of ['a-planner-written', 'b-after-auto-update', 'c-after-app-edit']) {
      const body = fixture(`routine-states/${state}/routine.json`).response.body;
      assert.ok(isPlainObject(body.routine), `${state} is recorded in the {routine} envelope`);
      const bare = canonRoutine(body.routine);
      assert.equal(bare.exercises.length, 6, state);
      assert.deepEqual(bare.note, { readable: false }, `${state}: GET returns no routine-level notes key (H-RT-9)`);
      assert.deepEqual(canonRoutine(body), bare, `${state}: {routine: {...}}`);
      assert.deepEqual(canonRoutine({ routine: [clone(body.routine)] }), bare, `${state}: {routine: [one]}`);
      const keys = ['k0', 'k1', 'k2', 'k3', 'k4', 'k5'];
      assert.deepEqual(canonRoutine(body, { trackKeys: keys }), canonRoutine(body.routine, { trackKeys: keys }),
        `${state}: trackKeys label the unwrapped exercises`);
    }
  });

  test('canon(D) of the payload sent against the routine read back, bare or in either envelope: nothing to write', () => {
    const D = canonRoutine(buildRoutineBody(desiredRoutine(ROUTINE_A_SPEC), 'put'));
    const readBack = getRoutine({ id: 'routine-A', updatedAt: '2026-11-21T10:00:05.000Z', ...ROUTINE_A_SPEC });
    for (const [label, C] of [
      ['bare', canonRoutine(readBack)],
      ['{routine: {...}}', canonRoutine({ routine: clone(readBack) })],
      ['{routine: [one]}', canonRoutine({ routine: [clone(readBack)] })],
    ]) {
      assert.deepEqual(writeDiffs(D, C, null, TOL), [], label);
    }
    const edited = getRoutine({ id: 'routine-A', updatedAt: '2026-11-22T10:00:05.000Z',
      ...specWith(ROUTINE_A_SPEC, (spec) => { spec.exercises[0].rest = 150; }) });
    assert.ok(writeDiffs(D, canonRoutine({ routine: edited }), null, TOL).length > 0, 'the envelope does not hide a change');
  });
});

describe('canonRoutine: normalisation rules ([SYN 2.3.1], test list item 1)', () => {
  function oneExercise(exerciseOverrides = {}, setOverrides = [{}]) {
    return {
      id: 'routine-x',
      title: 'X',
      folder_id: 9001,
      updated_at: '2026-11-21T10:00:05.000Z',
      created_at: '2026-11-21T10:00:00.000Z',
      exercises: [
        {
          index: 0,
          title: 'Bench Press (Barbell)',
          notes: null,
          exercise_template_id: '79D0BB3A',
          superset_id: null,
          sets: setOverrides.map((overrides, k) => ({
            index: k,
            type: 'normal',
            weight_kg: 80,
            reps: null,
            distance_meters: null,
            duration_seconds: null,
            custom_metric: null,
            rep_range: { start: 6, end: 10 },
            ...overrides,
          })),
          rest_seconds: 120,
          ...exerciseOverrides,
        },
      ],
    };
  }

  test('rest_seconds null reads as 0 (H-APP-8)', () => {
    assert.equal(canonRoutine(oneExercise({ rest_seconds: null })).exercises[0].restSeconds, 0);
    assert.equal(canonRoutine(oneExercise({ rest_seconds: 0 })).exercises[0].restSeconds, 0);
    assert.equal(canonRoutine(oneExercise({ rest_seconds: 150 })).exercises[0].restSeconds, 150);
    assert.deepEqual(
      canonRoutine(oneExercise({ rest_seconds: null })),
      canonRoutine(oneExercise({ rest_seconds: 0 })),
    );
  });

  test('superset ids are relabelled 0, 1, 2 by first appearance', () => {
    const raw = getRoutine({
      id: 'routine-x',
      title: 'X',
      folderId: 9001,
      updatedAt: '2026-11-21T10:00:05.000Z',
      exercises: [
        { templateId: '422B08F1', title: 'Lateral Raise (Dumbbell)', rest: 0, superset: 7, note: null, sets: fixed(1, 10, 12) },
        { templateId: '37FCC2BB', title: 'Bicep Curl (Dumbbell)', rest: 90, superset: 7, note: null, sets: fixed(1, 14, 10) },
        { templateId: '79D0BB3A', title: 'Bench Press (Barbell)', rest: 180, superset: null, note: null, sets: fixed(1, 80, 8) },
        { templateId: '94B7239B', title: 'Triceps Rope Pushdown', rest: 0, superset: 2, note: null, sets: fixed(1, 20, 12) },
        { templateId: 'BE640BA0', title: 'Face Pull', rest: 90, superset: 2, note: null, sets: fixed(1, 20, 15) },
      ],
    });
    assert.deepEqual(canonRoutine(raw).exercises.map((e) => e.supersetId), [0, 0, null, 1, 1]);
  });

  test('a renumbering by Hevy is not a change: the canonical forms are equal', () => {
    const base = clone(ROUTINE_A_SPEC);
    const renumbered = specWith(ROUTINE_A_SPEC, (spec) => {
      spec.exercises[3].superset = 4;
      spec.exercises[4].superset = 4;
    });
    assert.deepEqual(currentOf(renumbered), currentOf(base));
  });

  test('supersets_id is accepted in place of superset_id', () => {
    const raw = oneExercise();
    raw.exercises.push({ ...clone(raw.exercises[0]), index: 1, exercise_template_id: '37FCC2BB' });
    delete raw.exercises[0].superset_id;
    delete raw.exercises[1].superset_id;
    raw.exercises[0].supersets_id = 3;
    raw.exercises[1].supersets_id = 3;
    assert.deepEqual(canonRoutine(raw).exercises.map((e) => e.supersetId), [0, 0]);
  });

  test('rep_range absent or null gives repRange null', () => {
    const absent = oneExercise({}, [{ reps: 8 }]);
    delete absent.exercises[0].sets[0].rep_range;
    assert.equal(canonRoutine(absent).exercises[0].sets[0].repRange, null);
    assert.equal(canonRoutine(oneExercise({}, [{ rep_range: null, reps: 8 }])).exercises[0].sets[0].repRange, null);
  });

  test('rep_range with a null start gives repRange null; a null end is kept', () => {
    const nullStart = canonRoutine(oneExercise({}, [{ rep_range: { start: null, end: 12 } }]));
    assert.equal(nullStart.exercises[0].sets[0].repRange, null);
    const openEnd = canonRoutine(oneExercise({}, [{ rep_range: { start: 8, end: null } }]));
    assert.deepEqual(openEnd.exercises[0].sets[0].repRange, { start: 8, end: null });
    const closed = canonRoutine(oneExercise({}, [{ rep_range: { start: 8, end: 12 } }]));
    assert.deepEqual(closed.exercises[0].sets[0].repRange, { start: 8, end: 12 });
  });

  test('reps, range bounds, duration and distance pass through Math.round and are reported nonIntegral', () => {
    const n = canonRoutine(
      oneExercise({}, [
        { rep_range: { start: 7.6, end: 12.4 }, reps: 9.6, duration_seconds: 30.4, distance_meters: 99.5 },
      ]),
    );
    const set = n.exercises[0].sets[0];
    assert.deepEqual(set.repRange, { start: 8, end: 12 });
    assert.equal(set.reps, 10);
    assert.equal(set.durationSeconds, 30);
    assert.equal(set.distanceMeters, 100);
    assert.ok(nonIntegralReports(n).some(isReported), 'a non-integral input is reported as nonIntegral');
  });

  test('a single non-integral reps value is reported; integral inputs report nothing', () => {
    const input = oneExercise({}, [{ reps: 8.2 }]);
    delete input.exercises[0].sets[0].rep_range;
    const one = canonRoutine(input);
    assert.equal(one.exercises[0].sets[0].reps, 8);
    assert.ok(nonIntegralReports(one).some(isReported));
    const integral = canonRoutine(routineStatesRoutine('a-planner-written'));
    assert.ok(!nonIntegralReports(integral).some(isReported), 'integral input reports no nonIntegral value');
  });

  test('weight_kg becomes a finite number or null', () => {
    const n = canonRoutine(
      oneExercise({}, [{ weight_kg: Number.NaN }, { weight_kg: Number.POSITIVE_INFINITY }, { weight_kg: null },
        { weight_kg: 61.23496995 }, { weight_kg: 0 }]),
    );
    assert.deepEqual(n.exercises[0].sets.map((s) => s.weightKg), [null, null, null, 61.23496995, 0]);
    const missing = oneExercise();
    delete missing.exercises[0].sets[0].weight_kg;
    assert.equal(canonRoutine(missing).exercises[0].sets[0].weightKg, null);
  });

  test('exercise notes: NFC, CRLF and CR to LF, trailing spaces and tabs removed, trimmed', () => {
    const note = (text) => canonRoutine(oneExercise({ notes: text })).exercises[0].note;
    assert.equal(note('DO: 3 x 6-10.  \r\nHOW: brace.\t\rPROGRESS: add 2.5 kg. \n\n'), 'DO: 3 x 6-10.\nHOW: brace.\nPROGRESS: add 2.5 kg.');
    assert.equal(note('Café au lait'), 'Café au lait');
    assert.equal(note('\n  DO: 3 x 8.\n  indented line'), 'DO: 3 x 8.\n  indented line');
    assert.equal(note('line one\n\nline three'), 'line one\n\nline three');
  });

  test('a note that is empty or only whitespace becomes null', () => {
    const note = (text) => canonRoutine(oneExercise({ notes: text })).exercises[0].note;
    assert.equal(note(''), null);
    assert.equal(note('  \r\n \t\n'), null);
    assert.equal(note(null), null);
  });

  test('the routine-level note: readable exactly when the key exists, normalised like exercise notes', () => {
    const withKey = (notes) => canonRoutine({ ...oneExercise(), notes }).note;
    assert.deepEqual(canonRoutine(oneExercise()).note, { readable: false });
    assert.deepEqual(withKey('Plan v1.  \r\nWarm-up first.\t'), { readable: true, text: 'Plan v1.\nWarm-up first.' });
    assert.deepEqual(withKey(null), { readable: true, text: null });
    assert.deepEqual(withKey('   \n'), { readable: true, text: null });
  });

  test('titles get NFC and a trim', () => {
    const n = canonRoutine({ ...oneExercise(), title: '  Café Day \n' });
    assert.equal(n.title, 'Café Day');
  });

  test('timestamps are parsed and re-serialised with toISOString()', () => {
    assert.equal(canonRoutine({ ...oneExercise(), updated_at: '2026-11-21T10:00:05+00:00' }).updatedAt,
      '2026-11-21T10:00:05.000Z');
    assert.equal(canonRoutine({ ...oneExercise(), updated_at: '2026-11-21T11:00:05.250+01:00' }).updatedAt,
      '2026-11-21T10:00:05.250Z');
  });

  test('exercises and sets are ordered by index when present', () => {
    const raw = oneExercise({}, [{ weight_kg: 60 }, { weight_kg: 70 }, { weight_kg: 80 }]);
    raw.exercises.push({ ...clone(raw.exercises[0]), index: 1, exercise_template_id: '55E6546F' });
    raw.exercises.push({ ...clone(raw.exercises[0]), index: 2, exercise_template_id: '07B38369' });
    raw.exercises[0].sets.reverse();
    raw.exercises.reverse();
    const n = canonRoutine(raw);
    assert.deepEqual(n.exercises.map((e) => e.templateId), ['79D0BB3A', '55E6546F', '07B38369']);
    assert.deepEqual(n.exercises[0].sets.map((s) => s.weightKg), [60, 70, 80]);
  });

  test('without index the array order is kept', () => {
    const payload = payloadRoutine(ROUTINE_A_SPEC);
    const n = canonRoutine(payload);
    assert.deepEqual(n.exercises.map((e) => e.templateId), ['79D0BB3A', '55E6546F', '07B38369', '422B08F1', '37FCC2BB']);
  });

  test('unknown keys are ignored at every level', () => {
    const raw = oneExercise();
    raw.zzUnknownRoutineKey = 1;
    raw.exercises[0].zzUnknownExerciseKey = 2;
    raw.exercises[0].sets[0].zzUnknownSetKey = 3;
    const keys = keysDeep(canonRoutine(raw));
    for (const key of ['zzUnknownRoutineKey', 'zzUnknownExerciseKey', 'zzUnknownSetKey']) assert.ok(!keys.has(key));
  });
});

// ---------------------------------------------------------------------------------------------------------------
// canonWorkout

describe('canonWorkout (DESIGN.md 6d, [SYN 2.3.1])', () => {
  test('the routine-states workout: ids, timestamps in toISOString form, exercises with index and title', () => {
    const raw = fixture('routine-states/b-after-auto-update/workout.json').response.body;
    const n = canonWorkout(raw);
    assert.equal(n.id, '20bcff1d-b7f3-4d90-a315-5184205af49f');
    assert.equal(n.routineId, '5b2ab5ff-3577-42c2-a208-dc0551a7797b');
    assert.equal(n.startTime, '2026-11-17T18:05:31.000Z');
    assert.equal(n.endTime, '2026-11-17T19:02:10.000Z');
    assert.equal(n.createdAt, '2026-11-17T19:02:38.440Z');
    assert.equal(n.updatedAt, '2026-11-17T19:02:38.440Z');
    assert.equal(n.exercises.length, 6);
    const squat = n.exercises[0];
    assert.equal(squat.index, 0);
    assert.equal(squat.templateId, 'D04AC939');
    assert.equal(squat.title, 'Squat (Barbell)');
    assert.equal(squat.supersetId, null);
    assert.deepEqual(squat.sets.map((s) => pick(s, NWORKOUT_SET_KEYS)), [
      { index: 0, type: 'normal', weightKg: 80, reps: 10, durationSeconds: null, distanceMeters: null, rpe: 8, customMetric: null },
      { index: 1, type: 'normal', weightKg: 80, reps: 9, durationSeconds: null, distanceMeters: null, rpe: 8.5, customMetric: null },
      { index: 2, type: 'normal', weightKg: 80, reps: 8, durationSeconds: null, distanceMeters: null, rpe: 9, customMetric: null },
    ]);
    assert.deepEqual(n.exercises.map((e) => e.supersetId), [null, null, null, null, 0, 0]);
    assert.deepEqual(n.exercises.map((e) => e.title), raw.exercises.map((e) => e.title));
  });

  test('every set kind keeps its values: warm-up, RPE 7.5, a pound load, duration, distance, floors', () => {
    const n = canonWorkout(rawMixedWorkout());
    assert.equal(n.routineId, null);
    assert.equal(n.startTime, '2026-11-22T18:05:31.000Z');
    assert.equal(n.endTime, '2026-11-22T19:00:00.000Z');
    assert.deepEqual(n.exercises.map((e) => e.sets.map((s) => pick(s, NWORKOUT_SET_KEYS))), [
      [
        { index: 0, type: 'warmup', weightKg: 60, reps: 5, durationSeconds: null, distanceMeters: null, rpe: null, customMetric: null },
        { index: 1, type: 'normal', weightKg: 102.05840462301894, reps: 5, durationSeconds: null, distanceMeters: null, rpe: 7.5, customMetric: null },
      ],
      [{ index: 0, type: 'normal', weightKg: null, reps: null, durationSeconds: 60, distanceMeters: null, rpe: null, customMetric: null }],
      [{ index: 0, type: 'failure', weightKg: 32, reps: null, durationSeconds: null, distanceMeters: 40, rpe: null, customMetric: null }],
      [{ index: 0, type: 'normal', weightKg: null, reps: null, durationSeconds: 600, distanceMeters: null, rpe: null, customMetric: 15 }],
    ]);
    assert.deepEqual(n.exercises.map((e) => e.supersetId), [null, 0, 0, null]);
  });

  test('workout title, description, exercise notes and media are never kept (privacy)', () => {
    const raw = rawMixedWorkout();
    const n = canonWorkout(raw);
    assert.ok(!('title' in n), 'no workout title');
    assert.ok(!('description' in n), 'no description');
    assert.ok(!('media' in n), 'no media');
    assert.ok(!('notes' in n), 'no workout notes');
    for (const exercise of n.exercises) assert.ok(!('notes' in exercise) || exercise.notes === undefined, 'no exercise notes');
    const text = JSON.stringify(n);
    for (const personal of ['Back and shoulders', 'Weights corrected', 'Left knee felt tight', 'example.invalid']) {
      assert.ok(!text.includes(personal), `canonical workout leaks ${personal}`);
    }
    assert.equal(n.exercises[0].title, 'Squat (Barbell)', 'the exercise (template) title is kept');
  });

  test('exercises and sets are ordered by index when present', () => {
    const raw = rawMixedWorkout();
    raw.exercises.reverse();
    raw.exercises[3].sets.reverse();
    const n = canonWorkout(raw);
    assert.deepEqual(n.exercises.map((e) => e.templateId), ['D04AC939', 'C6C9B8A0', 'B8E6F1A3', '3A1C2B6E']);
    assert.deepEqual(n.exercises[0].sets.map((s) => s.type), ['warmup', 'normal']);
  });

  test('the routine and workout timestamp forms of one instant canonicalise to the same text (item 1)', () => {
    const workout = canonWorkout({ ...rawW201(), start_time: '2026-11-17T18:05:31+00:00' });
    const routine = canonRoutine({ title: 'X', folder_id: 1, updated_at: '2026-11-17T18:05:31.000Z', exercises: [] });
    assert.equal(workout.startTime, routine.updatedAt);
    const offset = canonWorkout({ ...rawW201(), start_time: '2026-11-17T19:05:31+01:00' });
    assert.equal(offset.startTime, '2026-11-17T18:05:31.000Z');
  });

  test('the input is not modified and the result is the same on every call', () => {
    const raw = rawMixedWorkout();
    const before = clone(raw);
    assert.deepEqual(canonWorkout(raw), canonWorkout(raw));
    assert.deepEqual(raw, before);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// fingerprint

describe('fingerprint ([SYN 2.3.1], E16, test list item 2)', () => {
  test('the reference projection used below reproduces E16\'s published canonical text and hashes', () => {
    const view = referenceView(rawW201());
    assert.equal(canonicalJson(view), E16_VIEW_TEXT);
    assert.equal(E16_VIEW_TEXT.length, 522);
    assert.equal(sha256Hex(E16_VIEW_TEXT), E16_SHA256);
    assert.equal(referenceFingerprint(rawW201(7)), E16_THIRD_REPS_7_SHA256);
  });

  test('E16: an NWorkout written out by hand hashes to 7b57436a...; with the third reps set to 7, fefa0ae1...', () => {
    assert.equal(fingerprint(nWorkoutW201()), E16_SHA256);
    assert.equal(fingerprint(nWorkoutW201(7)), E16_THIRD_REPS_7_SHA256);
  });

  test('E16 through canonWorkout of the workout as Hevy returns it', () => {
    assert.equal(fingerprint(canonWorkout(rawW201())), E16_SHA256);
    assert.equal(fingerprint(canonWorkout(rawW201(7))), E16_THIRD_REPS_7_SHA256);
  });

  test('a lowercase 64-digit hex digest without a prefix', () => {
    assert.match(fingerprint(nWorkoutW201()), /^[0-9a-f]{64}$/);
  });

  test('title, description, notes, media and updated_at edits keep the fingerprint (E16)', () => {
    const edited = rawW201();
    edited.title = 'Push day, renamed';
    edited.description = 'Felt strong.';
    edited.media = [{ type: 'image', url: 'https://example.invalid/a.jpg' }];
    edited.updated_at = '2026-11-28T08:00:00.000Z';
    edited.exercises[0].notes = 'Belt from set 2.';
    edited.exercises[0].title = 'Bench Press (Barbell) renamed';
    assert.equal(fingerprint(canonWorkout(edited)), E16_SHA256);
  });

  test('the workout id and created_at are not part of the performance view', () => {
    const other = nWorkoutW201();
    other.id = 'w-999';
    other.createdAt = '2026-11-27T07:00:00.000Z';
    other.updatedAt = '2026-11-27T07:00:00.000Z';
    assert.equal(fingerprint(other), E16_SHA256);
  });

  test('-0 is written as 0', () => {
    const zero = nWorkoutW201();
    zero.exercises[0].sets[0].weightKg = 0;
    const negativeZero = nWorkoutW201();
    negativeZero.exercises[0].sets[0].weightKg = -0;
    assert.equal(fingerprint(negativeZero), fingerprint(zero));
    const expected = referenceFingerprint((() => {
      const raw = rawW201();
      raw.exercises[0].sets[0].weight_kg = 0;
      return raw;
    })());
    assert.equal(fingerprint(negativeZero), expected);
  });

  test('every performance field changes the fingerprint', () => {
    const variants = {
      routineId: (w) => { w.routineId = 'routine-B'; },
      routineIdNull: (w) => { w.routineId = null; },
      startTime: (w) => { w.startTime = '2026-11-26T18:00:01.000Z'; },
      endTime: (w) => { w.endTime = '2026-11-26T18:59:00.000Z'; },
      templateId: (w) => { w.exercises[0].templateId = '55E6546F'; },
      supersetId: (w) => { w.exercises[0].supersetId = 0; },
      type: (w) => { w.exercises[0].sets[0].type = 'warmup'; },
      weightKg: (w) => { w.exercises[0].sets[1].weightKg = 82.5; },
      reps: (w) => { w.exercises[0].sets[1].reps = 9; },
      durationSeconds: (w) => { w.exercises[0].sets[1].durationSeconds = 30; },
      distanceMeters: (w) => { w.exercises[0].sets[1].distanceMeters = 20; },
      rpe: (w) => { w.exercises[0].sets[1].rpe = 8.5; },
      customMetric: (w) => { w.exercises[0].sets[1].customMetric = 3; },
      addedSet: (w) => { w.exercises[0].sets.push({ ...w.exercises[0].sets[2], index: 3 }); },
      removedSet: (w) => { w.exercises[0].sets.pop(); },
      setOrder: (w) => {
        w.exercises[0].sets[0].reps = 12;
        w.exercises[0].sets.reverse();
        w.exercises[0].sets.forEach((s, k) => { s.index = k; });
      },
    };
    const seen = new Map([[E16_SHA256, 'original']]);
    for (const [name, mutate] of Object.entries(variants)) {
      const w = nWorkoutW201();
      mutate(w);
      const hash = fingerprint(w);
      assert.ok(!seen.has(hash), `${name} gives the same fingerprint as ${seen.get(hash)}`);
      seen.set(hash, name);
    }
  });

  test('fingerprints of the user-kg fixtures match the reference projection exactly', () => {
    const pages = ['workouts-page-1.json', 'workouts-page-2.json', 'workouts-page-3.json'];
    const raws = pages.flatMap((page) => fixture(`user-kg/${page}`).response.body.workouts);
    raws.push(fixture('user-kg/workout-by-id.json').response.body);
    assert.equal(raws.length, 27);
    for (const raw of raws) assert.equal(fingerprint(canonWorkout(raw)), referenceFingerprint(raw), raw.id);
  });

  test('the edited user-kg workout (25 to 27.5 kg) changes its fingerprint; a title-only edit would not', () => {
    const before = fixture('user-kg/workouts-page-1.json').response.body.workouts
      .find((w) => w.id === '4a668d20-2e06-4749-9854-f3fec1d95072');
    const after = fixture('user-kg/workout-by-id.json').response.body;
    assert.notEqual(fingerprint(canonWorkout(before)), fingerprint(canonWorkout(after)));
    const titleOnly = { ...clone(before), title: after.title, description: after.description, updated_at: after.updated_at };
    assert.equal(fingerprint(canonWorkout(titleOnly)), fingerprint(canonWorkout(before)));
  });
});

// ---------------------------------------------------------------------------------------------------------------
// writeDiffs

describe('writeDiffs: E19, the read-back tolerance and the write decision ([SYN 2.5 step 5], item 14)', () => {
  const D = lazy(() => desiredOf(ROUTINE_A_SPEC));
  const startReps = [6, 8, 8, 12, 10];
  const readBack = lazy(() => currentOf(ROUTINE_A_SPEC, { updatedAt: '2026-11-21T10:00:05.000Z', filledReps: (i) => startReps[i] }));

  test('E19: a read-back with server-filled reps on every ranged set verifies (no baseline)', () => {
    assert.ok(readBack().exercises.every((e, i) => e.sets.every((s) => s.reps === startReps[i])));
    assert.deepEqual(writeDiffs(D(), readBack(), null, TOL), []);
  });

  test('E19: next run, with C equal to B, there is nothing to write', () => {
    const C = currentOf(ROUTINE_A_SPEC, { updatedAt: '2026-11-21T10:00:05.000Z', filledReps: (i) => startReps[i] });
    assert.deepEqual(writeDiffs(D(), C, readBack(), TOL), []);
  });

  test('E19: after an automatic update sets Bench to 10, 9, 8 reps, the diffs are ex0.s0-s2.reps', () => {
    const autoReps = [10, 9, 8];
    const raw = getRoutine({
      id: 'routine-A',
      updatedAt: '2026-11-23T19:02:10.300Z',
      ...ROUTINE_A_SPEC,
      filledReps: (i, k) => (i === 0 ? autoReps[k] : startReps[i]),
    });
    const C = canonRoutine(raw);
    assert.deepEqual(C.exercises[0].sets.map((s) => s.reps), [10, 9, 8]);
    assert.deepEqual(diffPaths(writeDiffs(D(), C, readBack(), TOL)), ['ex0.s0.reps', 'ex0.s1.reps', 'ex0.s2.reps']);
  });

  test('E20: reps 12, 12, 12 on ranged Lat Pulldown sets with a baseline holding none are written back', () => {
    const DC = desiredOf(ROUTINE_C_SPEC);
    const B = currentOf(ROUTINE_C_SPEC, { updatedAt: '2026-11-21T10:00:05.000Z' });
    const C = currentOf(ROUTINE_C_SPEC, {
      updatedAt: '2026-11-26T09:00:00.000Z',
      filledReps: (i) => (i === 1 ? 12 : null),
    });
    assert.deepEqual(writeDiffs(DC, B, null, TOL), []);
    assert.deepEqual(diffPaths(writeDiffs(DC, C, B, TOL)), ['ex1.s0.reps', 'ex1.s1.reps', 'ex1.s2.reps']);
  });

  test('the tolerance needs B\'s reps at that position: other numeric reps are a diff', () => {
    const B = currentOf(ROUTINE_A_SPEC, { filledReps: (i) => startReps[i] });
    const C = currentOf(ROUTINE_A_SPEC, { filledReps: (i) => (i === 2 ? 9 : startReps[i]) });
    assert.deepEqual(diffPaths(writeDiffs(D(), C, B, TOL)), ['ex2.s0.reps', 'ex2.s1.reps', 'ex2.s2.reps']);
  });

  test('the tolerance is only for ranged sets sent with reps null: a fixed set\'s reps must match', () => {
    const DM = desiredOf(MIXED_SPEC);
    const same = currentOf(MIXED_SPEC);
    assert.deepEqual(writeDiffs(DM, same, same, TOL), []);
    const changed = currentOf(specWith(MIXED_SPEC, (spec) => { spec.exercises[0].sets[2].reps = 10; }));
    assert.deepEqual(diffPaths(writeDiffs(DM, changed, same, TOL)), ['ex0.s2.reps']);
    assert.deepEqual(diffPaths(writeDiffs(DM, changed, null, TOL)), ['ex0.s2.reps']);
  });

  test('the inputs are not modified', () => {
    const C = currentOf(ROUTINE_A_SPEC, { filledReps: () => 11 });
    const copies = [clone(D()), clone(C), clone(readBack())];
    writeDiffs(D(), C, readBack(), TOL);
    assert.deepEqual([D(), C, readBack()], copies);
  });
});

describe('writeDiffs: E1 on the routine-states fixtures', () => {
  test('B a-planner-written, C after the automatic update: the four Leg Extension values', () => {
    const B = canonRoutine(routineStatesRoutine('a-planner-written'));
    const C = canonRoutine(routineStatesRoutine('b-after-auto-update'));
    const plan = routineStatesRoutine('a-planner-written');
    const D = canonRoutine({
      title: plan.title,
      folder_id: plan.folder_id,
      notes: 'Full Body 2x v1. Warm-up: 5 min easy.',
      exercises: plan.exercises.map((e) => ({
        exercise_template_id: e.exercise_template_id,
        superset_id: e.superset_id,
        rest_seconds: e.rest_seconds,
        notes: e.notes,
        sets: e.sets.map(({ index, ...set }) => set),
      })),
    });
    assert.deepEqual(writeDiffs(D, B, null, TOL), [], 'the plan equals what it wrote');
    const paths = diffPaths(writeDiffs(D, C, B, TOL));
    assert.equal(paths.length, 4, `expected 3 weights and 1 reps, got ${paths.join(', ')}`);
    assert.ok(paths.includes('ex2.s2.reps'));
    const weights = paths.filter((p) => p !== 'ex2.s2.reps');
    assert.ok(weights.every((p, k) => new RegExp(`^ex2\\.s${k}\\.weight`).test(p)), weights.join(', '));
  });
});

describe('writeDiffs: what is compared and what is not ([SYN 2.5 step 5])', () => {
  const D = lazy(() => desiredOf(ROUTINE_A_SPEC));
  const B = lazy(() => currentOf(ROUTINE_A_SPEC));
  const diffsFor = (mutate, opts = {}) => writeDiffs(D(), currentOf(specWith(ROUTINE_A_SPEC, mutate), opts), B(), TOL);

  test('identical content gives no diff', () => {
    assert.deepEqual(writeDiffs(D(), B(), B(), TOL), []);
    assert.deepEqual(writeDiffs(D(), B(), null, TOL), []);
  });

  const compared = {
    title: (spec) => { spec.title = 'A - Upper (mine)'; },
    folder: (spec) => { spec.folderId = 9002; },
    'exercise order': (spec) => { spec.exercises.reverse(); },
    'template (swap)': (spec) => { spec.exercises[2].templateId = '07B38371'; },
    rest: (spec) => { spec.exercises[0].rest = 150; },
    'superset grouping': (spec) => { spec.exercises[3].superset = null; spec.exercises[4].superset = null; },
    'exercise note': (spec) => { spec.exercises[0].note += '\nUse the rack by the window.'; },
    'set added': (spec) => { spec.exercises[0].sets.push({ kg: 80, range: [6, 10] }); },
    'set removed': (spec) => { spec.exercises[0].sets.pop(); },
    'set type': (spec) => { spec.exercises[0].sets[0].type = 'warmup'; },
    'rep range bounds': (spec) => { spec.exercises[1].sets[0].range = [8, 15]; },
    'rep range removed': (spec) => {
      const set = spec.exercises[1].sets[0];
      delete set.range;
      set.reps = 10;
    },
    'weight beyond the tolerance': (spec) => { spec.exercises[0].sets[0].kg = 80.02; },
    'weight cleared': (spec) => { spec.exercises[0].sets[0].kg = null; },
  };
  for (const [name, mutate] of Object.entries(compared)) {
    test(`a changed ${name} is a diff`, () => {
      assert.ok(diffsFor(mutate).length > 0, `${name} was not reported`);
    });
  }

  test('changed duration and distance are diffs', () => {
    const DM = desiredOf(MIXED_SPEC);
    const BM = currentOf(MIXED_SPEC);
    const duration = currentOf(specWith(MIXED_SPEC, (spec) => { spec.exercises[1].sets[0].duration = 60; }));
    const distance = currentOf(specWith(MIXED_SPEC, (spec) => { spec.exercises[2].sets[1].distance = 50; }));
    assert.ok(writeDiffs(DM, duration, BM, TOL).length > 0);
    assert.ok(writeDiffs(DM, distance, BM, TOL).length > 0);
  });

  test('a weight of 0 is not null: null equals only null', () => {
    const zeroSpec = specWith(ROUTINE_A_SPEC, (spec) => { spec.exercises[0].sets[0].kg = 0; });
    const nullSpec = specWith(ROUTINE_A_SPEC, (spec) => { spec.exercises[0].sets[0].kg = null; });
    assert.ok(writeDiffs(desiredOf(nullSpec), currentOf(zeroSpec), null, TOL).length > 0);
    assert.ok(writeDiffs(desiredOf(zeroSpec), currentOf(nullSpec), null, TOL).length > 0);
    assert.deepEqual(writeDiffs(desiredOf(nullSpec), currentOf(nullSpec), null, TOL), []);
  });

  test('weights within the tolerance are equal; the tolerance comes from tol.weightKg', () => {
    assert.deepEqual(diffsFor((spec) => { spec.exercises[0].sets[0].kg = 80.005; }), []);
    const loose = writeDiffs(D(), currentOf(specWith(ROUTINE_A_SPEC, (spec) => { spec.exercises[0].sets[0].kg = 80.05; })),
      B(), { weightKg: 0.1 });
    assert.deepEqual(loose, []);
    const strict = writeDiffs(D(), currentOf(specWith(ROUTINE_A_SPEC, (spec) => { spec.exercises[0].sets[0].kg = 80.05; })),
      B(), TOL);
    assert.ok(strict.length > 0);
  });

  test('E13: 135 lb stored two ways is no diff; 140 lb is', () => {
    const lbSpec = (kg) => specWith(ROUTINE_C_SPEC, (spec) => {
      for (const set of spec.exercises[0].sets) set.kg = kg;
    });
    const DC = desiredOf(lbSpec(61.23496995));
    assert.deepEqual(writeDiffs(DC, currentOf(lbSpec(61.235042773811365)), null, TOL), []);
    const heavier = diffPaths(writeDiffs(DC, currentOf(lbSpec(63.50300732098956)), null, TOL));
    assert.equal(heavier.length, 3, heavier.join(', '));
    assert.ok(heavier.every((p, k) => new RegExp(`^ex0\\.s${k}\\.weight`).test(p)), heavier.join(', '));
  });

  test('updatedAt and trackKey are ignored', () => {
    const later = currentOf(ROUTINE_A_SPEC, { updatedAt: '2026-12-01T00:00:00.000Z' });
    assert.deepEqual(writeDiffs(D(), later, B(), TOL), []);
    const keyed = canonRoutine(getRoutine({ id: 'routine-A', updatedAt: '2026-11-21T10:00:05.000Z', ...ROUTINE_A_SPEC }),
      { trackKeys: ['A0', 'A1', 'A2', 'A3', 'A4'] });
    assert.deepEqual(writeDiffs(D(), keyed, keyed, TOL), []);
  });

  test('rest null against 0 is no diff (H-APP-8)', () => {
    const nullRest = specWith(ROUTINE_A_SPEC, (spec) => { spec.exercises[3].rest = null; });
    assert.equal(ROUTINE_A_SPEC.exercises[3].rest, 0);
    assert.deepEqual(writeDiffs(D(), currentOf(nullRest), B(), TOL), []);
  });

  test('a superset renumbering alone is no diff', () => {
    const renumbered = specWith(ROUTINE_A_SPEC, (spec) => {
      spec.exercises[3].superset = 5;
      spec.exercises[4].superset = 5;
    });
    assert.deepEqual(writeDiffs(D(), currentOf(renumbered), B(), TOL), []);
  });

  test('a note differing only in CRLF and trailing spaces is no diff', () => {
    const crlf = specWith(ROUTINE_A_SPEC, (spec) => {
      spec.exercises[0].note = `${spec.exercises[0].note}  \r\n`;
    });
    assert.deepEqual(writeDiffs(D(), currentOf(crlf), B(), TOL), []);
  });

  test('the routine-level note is not compared while GET cannot read it (H-RT-9)', () => {
    const otherNote = desiredOf({ ...ROUTINE_A_SPEC, notes: 'A completely different plan note.' });
    assert.deepEqual(otherNote.note.readable, true);
    assert.deepEqual(B().note, { readable: false });
    assert.deepEqual(writeDiffs(otherNote, B(), B(), TOL), []);
  });
});

describe('writeDiffs: the routine-level note when both sides can read it ([SYN 2.3.5], 2.5 step 5, 3, item 14)', () => {
  // GET returns no routine-level notes key today (H-RT-9); readability is detected per GET by the key's presence
  // ([SYN 3]), so these current forms carry the key, as a GET that returns the note would.
  const desiredWith = (notes) => desiredOf({ ...ROUTINE_A_SPEC, notes });
  const currentWith = (notes) =>
    canonRoutine({ ...getRoutine({ id: 'routine-A', updatedAt: '2026-11-21T10:00:05.000Z', ...ROUTINE_A_SPEC }), notes });

  function assertOneRoutineNoteItem(items, label) {
    const paths = diffPaths(items);
    assert.equal(paths.length, 1, `${label}: expected one item, got ${paths.join(', ')}`);
    assert.match(paths[0], /note/i, `${label}: the item names the note`);
    assert.doesNotMatch(paths[0], /^ex\d/, `${label}: the item is at routine level`);
  }

  test('differing texts give exactly one routine-level note item, with or without a baseline', () => {
    assert.deepEqual(currentWith('Plan v1 edited').note, { readable: true, text: 'Plan v1 edited' });
    for (const baseline of [null, currentWith('Plan v1 edited'), currentOf(ROUTINE_A_SPEC)]) {
      assertOneRoutineNoteItem(writeDiffs(desiredWith('Plan v1'), currentWith('Plan v1 edited'), baseline, TOL),
        `baseline ${baseline === null ? 'null' : JSON.stringify(baseline.note)}`);
    }
  });

  test('a note on one side and an empty note on the other is a diff: null equals only null', () => {
    assertOneRoutineNoteItem(writeDiffs(desiredWith(''), currentWith('My own plan note'), null, TOL), 'no plan note');
    assertOneRoutineNoteItem(writeDiffs(desiredWith('Plan v1'), currentWith(null), null, TOL), 'a null note in Hevy');
    assertOneRoutineNoteItem(writeDiffs(desiredWith('Plan v1'), currentWith('  \r\n\t'), null, TOL), 'a blank note in Hevy');
  });

  test('texts equal after NFC, CRLF and trailing-blank normalisation give no item', () => {
    assert.deepEqual(writeDiffs(desiredWith('Plan v1.\nWarm-up first.'), currentWith('Plan v1.  \r\nWarm-up first.\t\r\n'),
      null, TOL), []);
    assert.deepEqual(writeDiffs(desiredWith('Café day'), currentWith('Café day'), null, TOL), []);
    assert.deepEqual(writeDiffs(desiredWith(''), currentWith(null), null, TOL), []);
    assert.deepEqual(writeDiffs(desiredWith('Plan v1'), currentWith('Plan v1'), currentWith('Plan v1'), TOL), []);
  });

  test('a note readable on one side only is not compared, in either direction', () => {
    assert.deepEqual(writeDiffs(desiredWith('Plan v1'), currentOf(ROUTINE_A_SPEC), null, TOL), []);
    const payload = payloadRoutine(ROUTINE_A_SPEC);
    delete payload.notes;
    const unreadable = canonRoutine(payload);
    assert.deepEqual(unreadable.note, { readable: false });
    assert.deepEqual(writeDiffs(unreadable, currentWith('Plan v1 edited'), null, TOL), []);
  });
});

describe('exercise notes Hevy trims at both ends (H-LM-5: gate-5 live check, 2026-12-07, API part)', () => {
  // The live check sent exercise notes with leading and trailing whitespace; Hevy returned them trimmed at both ends,
  // with non-Latin text, emoji, line breaks, a tab and "@" inside intact. The note sent and the note read back are the
  // same note for the read-back check (writeDiffs) and for reconciliation's drift items (diffItems); a difference
  // inside the text is still one.
  const INSIDE = 'DO: 3x8 @ RPE 8.\nHOW: Держи спину ровно 💪\tbrace.\n\nPROGRESS: 体重 +2.5 kg.';
  const PADDINGS = [
    ['spaces', '  ', '   '],
    ['tabs', '\t', '\t\t'],
    ['line breaks', '\n\n', '\n'],
    ['CRLF, spaces and tabs', ' \r\n\t ', ' \r\n'],
    ['Unicode spaces', ' 　', '　 '],
    ['at the start only', ' \n ', ''],
    ['at the end only', '', '\n \t'],
  ];
  const withNote = (note) => specWith(ROUTINE_A_SPEC, (spec) => { spec.exercises[0].note = note; });
  const sent = (note) => desiredOf(withNote(note));
  const readBack = (note) => currentOf(withNote(note));
  const exerciseNoteItems = (items) => items.filter((x) => x.kind === 'exerciseNote');

  test('the text inside is kept exactly, so the trimmed read-back is the canonical note', () => {
    assert.equal(readBack(INSIDE).exercises[0].note, INSIDE);
  });

  for (const [name, before, after] of PADDINGS) {
    test(`${name} around the note: sent and read back trimmed is no write diff and no drift item`, () => {
      const padded = `${before}${INSIDE}${after}`;
      assert.notEqual(padded, INSIDE);
      assert.equal(sent(padded).exercises[0].note, INSIDE);
      assert.deepEqual(writeDiffs(sent(padded), readBack(INSIDE), null, TOL), [], 'read-back right after the write');
      assert.deepEqual(writeDiffs(sent(padded), readBack(INSIDE), readBack(INSIDE), TOL), [], 'a later run');
      assert.deepEqual(diffItems(sent(padded), readBack(INSIDE)), [], 'baseline from the payload sent');
      assert.deepEqual(diffItems(readBack(padded), readBack(INSIDE)), [], 'baseline from an untrimmed read');
    });
  }

  test('a change inside the note is still a write diff and a drift item', () => {
    const changes = [
      `${INSIDE} Use the rack by the window.`,
      INSIDE.replace('HOW: Держи', '  HOW: Держи'),
      INSIDE.replace('\n\nPROGRESS', '\nPROGRESS'),
      INSIDE.replace('@', 'at'),
    ];
    for (const changed of changes) {
      assert.deepEqual(diffPaths(writeDiffs(sent(` ${INSIDE}\n`), readBack(changed), null, TOL)), ['ex0.note'], JSON.stringify(changed));
      assert.equal(exerciseNoteItems(diffItems(sent(` ${INSIDE}\n`), readBack(changed))).length, 1, JSON.stringify(changed));
    }
  });
});
