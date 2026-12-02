// Unit tests for summarizeHistory (engine/history/summary.mjs; DESIGN.md 4.6 and 8.13, taxonomy-and-mapping.md T12
// and E12, strength-and-starting-load.md 2.15 and 6.2; REQUIREMENTS R-07-003 to R-07-012, R-07-015, R-07-109,
// R-07-121). Every expected value comes from the design's rules, its worked examples, or hand calculation over the
// synthetic fixtures in test/fixtures/hevy/ (node used only as a calculator), never from running the implementation.
//
// Readings of points the design leaves open (each is listed in the package's design gaps):
// - ctx.user is the user cache of 6d ({weightUnit: "kg" | "lbs", ...}); ctx.bodyWeights is the body-weight cache's
//   entries [{date, weightKg}], passed as an array that also answers `.entries`, so either reading of 6d works.
// - "Working sets" are the sets that are not warm-ups; "weeks" are UTC weeks starting on Monday (the synthetic
//   histories use a Sunday asOf, where seven-day blocks counted back from asOf give the same weeks).
// - T12's gymSessions and of describe the workouts the location guess looked at: the last 12 of the 90-day window.
// - With no workouts there is no location guess (null), as R-07-015 claims nothing from data.
// - The cache is the 6d workout cache with NWorkout bodies; tombstoned workouts and earlier versions are not history.
// - ctx.links is the Links of DESIGN.md 4.5 ({entries, aliases, overrides}). The resolution is built the way [TAX T4]
//   builds it, from the database and those links (a user alias joins templateToEntry unless an entry holds that
//   template), since DESIGN.md 4.9 makes a given resolution's templateToEntry the only map from templates to entries.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { summarizeHistory } from '../../engine/history/summary.mjs';
import { loadTaxonomy } from '../../engine/db/load.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');
const readFixture = (...parts) => JSON.parse(readFileSync(path.join(REPO, 'test', 'fixtures', ...parts), 'utf8'));

const RULE_PARAMETERS = readFixture('engine', 'rules-defaults.json').parameters;

function makeRules(overrides = {}) {
  const values = new Map(Object.entries(RULE_PARAMETERS).map(([key, record]) => [key, record.value]));
  for (const [key, value] of Object.entries(overrides)) {
    if (!values.has(key)) throw new Error(`test override names an unknown rules key: ${key}`);
    values.set(key, value);
  }
  return Object.freeze({
    version: 'test-defaults',
    hash: 'sha256:test-defaults',
    get(key) {
      if (!values.has(key)) throw new Error(`rules key not defined: ${key}`);
      return structuredClone(values.get(key));
    },
    meta(key) {
      if (!values.has(key)) throw new Error(`rules key not defined: ${key}`);
      const { value: _value, ...record } = RULE_PARAMETERS[key];
      return structuredClone(record);
    },
  });
}

const R = makeRules();
const TAXONOMY = loadTaxonomy({ root: REPO });
const TOY = readFixture('engine', 'strength-toy-db.json');

// ---------------------------------------------------------------------------------------------------------------
// Builders.

const DAY_MS = 86_400_000;
const dayNumber = (date) => Date.parse(`${date}T00:00:00Z`) / DAY_MS;
const isoDate = (n) => new Date(n * DAY_MS).toISOString().slice(0, 10);
const addDays = (date, n) => isoDate(dayNumber(date) + n);

function databaseOf(entries) {
  const sorted = [...entries].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return {
    version: TOY.version,
    hash: 'sha256:toy',
    taxonomyVersion: TOY.taxonomyVersion,
    entries: new Map(sorted.map((entry) => [entry.id, entry])),
    byTemplate: new Map(sorted.map((entry) => [entry.hevy.templateId, entry.id])),
    slices: [],
  };
}

function resolutionFor(db, links = null) {
  const entries = {};
  const templateToEntry = {};
  for (const entry of db.entries.values()) {
    entries[entry.id] = {
      status: 'available', via: 'id', templateId: entry.hevy.templateId, reason: null, titleDrift: null, candidates: [], keptBy: null,
    };
    templateToEntry[entry.hevy.templateId] = entry.id;
  }
  for (const entry of db.entries.values()) {
    for (const alias of entry.hevy.aliases ?? []) if (!Object.hasOwn(templateToEntry, alias)) templateToEntry[alias] = entry.id;
  }
  for (const [templateId, entryId] of Object.entries(links?.aliases ?? {})) {
    if (!Object.hasOwn(templateToEntry, templateId) && db.entries.has(entryId)) templateToEntry[templateId] = entryId;
  }
  return { taxonomyVersion: '1.0.0', dbVersion: db.version, catalogFetchedAt: '2026-11-20T08:00:00.000Z', entries, templateToEntry };
}

function catalogOf(templates) {
  return {
    schema: 'catalog/1',
    fetchedAt: '2026-11-20T08:00:00.000Z',
    templates: templates.map((t) => ({
      id: t.id, title: t.title, type: t.type, primary_muscle_group: t.primary_muscle_group,
      secondary_muscle_groups: t.secondary_muscle_groups ?? [], equipment: t.equipment, is_custom: t.is_custom,
      thumbnail_url: t.thumbnail_url ?? null,
    })),
  };
}

function hevyTemplates(user) {
  return [1, 2].flatMap((n) => readFixture('hevy', user, `exercise-templates-page-${n}.json`).response.body.exercise_templates);
}

const TOY_DB = databaseOf(TOY.entries);
const KG_CATALOG = catalogOf(hevyTemplates('user-kg'));
const LBS_CATALOG = catalogOf(hevyTemplates('user-lbs'));

// ctx.bodyWeights: the entries [{date, weightKg}], an array that also answers `.entries`.
function bodyWeightList(entries) {
  const list = entries.map((entry) => ({ ...entry }));
  Object.defineProperty(list, 'entries', { value: list, enumerable: false });
  return list;
}

function ctxFor({ asOf, weightUnit = 'kg', db = TOY_DB, catalog = KG_CATALOG, bodyWeights = [], links }) {
  const ctx = {
    asOf,
    user: { schema: 'user/1', fetchedAt: `${asOf}T08:00:00.000Z`, weightUnit, distanceUnit: 'kilometers', isPro: true },
    catalog,
    resolution: resolutionFor(db, links),
    db,
    taxonomy: TAXONOMY,
    rules: R,
    bodyWeights: bodyWeightList(bodyWeights),
  };
  if (links !== undefined) ctx.links = links;
  return ctx;
}

// [SYN 2.3.1] canonical workout: ids and times kept, titles kept per exercise, timestamps re-serialised.
function canonWorkout(w) {
  const iso = (text) => (text == null ? null : new Date(Date.parse(text)).toISOString());
  const byIndex = (a, b) => (a.index ?? 0) - (b.index ?? 0);
  return {
    id: w.id,
    routineId: w.routine_id ?? null,
    startTime: iso(w.start_time),
    endTime: iso(w.end_time),
    createdAt: iso(w.created_at),
    updatedAt: iso(w.updated_at),
    exercises: [...w.exercises].sort(byIndex).map((x) => ({
      index: x.index,
      templateId: x.exercise_template_id,
      title: x.title,
      supersetId: x.superset_id ?? null,
      sets: [...x.sets].sort(byIndex).map((s) => ({
        index: s.index,
        type: s.type,
        weightKg: s.weight_kg ?? null,
        reps: s.reps ?? null,
        durationSeconds: s.duration_seconds ?? null,
        distanceMeters: s.distance_meters ?? null,
        rpe: s.rpe ?? null,
        customMetric: s.custom_metric ?? null,
      })),
    })),
  };
}

function cacheOf(bodies, { deleted = [], previous = {} } = {}) {
  const workouts = {};
  for (const body of bodies) {
    workouts[body.id] = { fingerprint: `fp-${body.id}`, deleted: null, body, previous: previous[body.id] ?? [] };
  }
  for (const body of deleted) {
    workouts[body.id] = { fingerprint: `fp-${body.id}`, deleted: { at: body.updatedAt, source: 'feed' }, body, previous: [] };
  }
  return { schema: 'workout-cache/1', since: null, lastFullPullAt: null, knownIds: Object.keys(workouts).sort(), workouts };
}

// Synthetic NWorkouts. A set is {kg, reps, type, rpe, sec}; an exercise is {t: templateId, sets}.
const S = (kg, reps, extra = {}) => ({ kg, reps, ...extra });
const X = (t, sets) => ({ t, sets });

function nWorkout(date, exercises, { minutes = 60, hour = 17, id } = {}) {
  const start = `${date}T${String(hour).padStart(2, '0')}:00:00.000Z`;
  const end = new Date(Date.parse(start) + minutes * 60_000).toISOString();
  return {
    id: id ?? `syn-${date}-${hour}`,
    routineId: null,
    startTime: start,
    endTime: end,
    createdAt: end,
    updatedAt: end,
    exercises: exercises.map((x, i) => ({
      index: i,
      templateId: x.t,
      title: x.t,
      supersetId: null,
      sets: x.sets.map((s, j) => ({
        index: j,
        type: s.type ?? 'normal',
        weightKg: s.kg ?? null,
        reps: s.reps ?? null,
        durationSeconds: s.sec ?? null,
        distanceMeters: s.m ?? null,
        rpe: s.rpe ?? null,
        customMetric: null,
      })),
    })),
  };
}

const T = {
  bench: '79D0BB3A', squat: 'D04AC939', deadlift: 'C6272009', ohp: '7B8D84E8', row: '55E6546F', pulldown: '6A6C31A5',
  legPress: 'C7973E0E', rdl: '2B4B7310', facePull: 'BE640BA0', crunch: 'DCF3B31B', lateral: '422B08F1', curl: '37FCC2BB',
  pushUp: '392887AA', plank: 'C6C9B8A0', dbRow: 'F1E57334', goblet: '3D0C7C75', kbSwing: 'F8A0FCCA', chestPress: '7EB3F7C3',
  incline: '07B38369', custom: 'b58f93c5-e752-4fa3-bb84-89e5dc516822',
};
const THREE_SETS = (t = T.bench) => X(t, [S(60, 8), S(60, 8), S(60, 8)]);

// A Sunday, so that Monday weeks and seven-day blocks counted back from asOf are the same weeks.
const SUNDAY = '2026-11-22';
const mondayOfWeek = (weeksBack) => addDays('2026-11-16', -7 * weeksBack);

const summarize = (bodies, ctx, opts) => summarizeHistory(cacheOf(bodies, opts), ctx);
const near = (actual, expected, tolerance, what) =>
  assert.ok(typeof actual === 'number' && Math.abs(actual - expected) <= tolerance, `${what}: expected ${expected} ± ${tolerance}, got ${actual}`);

// ---------------------------------------------------------------------------------------------------------------
// The user-kg fixture: the full pull with the events applied (28 live workouts; 10-27 edited, 11-03 deleted).

function userKgCache() {
  const read = (file) => readFixture('hevy', 'user-kg', file);
  const pulled = [1, 2, 3].flatMap((n) => read(`workouts-page-${n}.json`).response.body.workouts);
  const events = [1, 2].flatMap((n) => read(`workout-events-page-${n}.json`).response.body.events);
  const live = new Map(pulled.map((w) => [w.id, w]));
  const previous = {};
  const deleted = [];
  for (const event of events) {
    if (event.type === 'updated') {
      const before = live.get(event.workout.id);
      if (before !== undefined && JSON.stringify(before) !== JSON.stringify(event.workout)) {
        previous[event.workout.id] = [{ fingerprint: `fp-old-${before.id}`, body: canonWorkout(before) }];
      }
      live.set(event.workout.id, event.workout);
    } else if (event.type === 'deleted') {
      const gone = live.get(event.id);
      live.delete(event.id);
      if (gone !== undefined) deleted.push(canonWorkout({ ...gone, updated_at: event.deleted_at ?? gone.updated_at }));
    }
  }
  const bodies = [...live.values()].map(canonWorkout);
  return { cache: cacheOf(bodies, { deleted, previous }), ids: [...live.keys(), ...deleted.map((w) => w.id)] };
}

function measurementsOf(user) {
  return readFixture('hevy', user, 'body-measurements-page-1.json').response.body.body_measurements.map((m) => ({
    date: m.date,
    weightKg: m.weight_kg ?? null,
  }));
}

describe('summarizeHistory on the user-kg fixture (8.13)', () => {
  const { cache, ids } = userKgCache();
  const ctx = ctxFor({ asOf: '2026-11-20', bodyWeights: measurementsOf('user-kg') });
  const summary = summarizeHistory(cache, ctx);

  test('the fixture builds the current history the README describes', () => {
    const live = Object.values(cache.workouts).filter((w) => w.deleted === null);
    assert.equal(live.length, 28);
    assert.equal(Object.values(cache.workouts).filter((w) => w.deleted !== null).length, 1);
  });

  test('workout counts, the last workout and the gap to asOf; deleted workouts are not history', () => {
    assert.equal(summary.asOf, '2026-11-20');
    assert.equal(summary.workouts.total, 28);
    assert.equal(summary.workouts.last84Days, 16);
    assert.equal(summary.workouts.lastDate, '2026-11-18');
    assert.equal(summary.workouts.daysSinceLast, 2);
    assert.equal(summary.experience.returning, false);
  });

  test('schedule: the six weeks of the 66-day break in the 12-week window are a layoff, left out; median minutes 55', () => {
    // Weeks from 11-16 back: 2, 3, 4, 2, 2, 3, then six empty weeks inside the gap from 08-07 to 10-12 (66 days, more
    // than startingLoad.returningAfterDays 42), which are a layoff, not weeks of 0 (8.13, 8.14; review finding P5-02).
    // The middle two of the sorted six are 2 and 3, so the median is 2.5, rounded to 3; the weeks of 2 and 3 lie within
    // one session of 2.5 and the week of 4 does not: 5 of 6 (DESIGN 4.6).
    assert.equal(summary.schedule.sessionsPerWeek, 3);
    near(summary.schedule.consistency, 5 / 6, 5e-5, 'consistency');
    assert.equal(summary.schedule.typicalMinutes, 55);
  });

  test('apparent experience: 11 distinct training weeks read as beginner', () => {
    assert.equal(summary.experience.trainingWeeks, 11);
    assert.equal(summary.experience.apparent, 'beginner');
  });

  test('equipment pre-fill [TAX T12]: the last 12 workouts of the 90-day window, 11 with a gym signal', () => {
    assert.deepEqual(summary.equipment, {
      locationGuess: 'commercial_gym',
      gymSessions: 11,
      of: 12,
      items: {
        '@machine': 3, adjustable_bench: 2, assisted_pull_up_machine: 2, barbell: 12, cable_station: 7,
        calf_raise_standing_machine: 5, dip_belt: 1, dip_station: 1, dumbbells: 8, flat_bench: 7, leg_curl_lying: 5,
        leg_press: 5, pull_up_bar: 8, rack: 12,
      },
    });
  });

  test('units: every entry votes kg or abstains, so none is listed; no dumbbell value votes, so the convention is unknown', () => {
    assert.deepEqual(summary.units, { account: 'kg', perEntry: {} });
    assert.equal(summary.dumbbellConvention, 'unknown');
  });

  test('RPE share of the working sets of the last 84 days (92 of 286 non-warm-up sets; 282 without the drop sets)', () => {
    const { share } = summary.rpe;
    assert.ok(typeof share === 'number' && share >= 0.32 && share <= 0.33, `rpe.share ${share}`);
    assert.equal(summary.rpe.suggestTracking, true, 'below history.prefill.rpeLoggedShare (0.5)');
  });

  test('favourites: database entries by sessions in the last 84 days, top 8, ties by entry id', () => {
    assert.deepEqual(summary.favourites, [
      { entryId: 'bench_press_barbell', name: 'Bench Press (Barbell)', sessions: 7 },
      { entryId: 'bent_over_row_barbell', name: 'Bent Over Row (Barbell)', sessions: 6 },
      { entryId: 'bicep_curl_dumbbell', name: 'Bicep Curl (Dumbbell)', sessions: 6 },
      { entryId: 'hanging_leg_raise', name: 'Hanging Leg Raise', sessions: 6 },
      { entryId: 'lat_pulldown_cable', name: 'Lat Pulldown (Cable)', sessions: 6 },
      { entryId: 'lateral_raise_dumbbell', name: 'Lateral Raise (Dumbbell)', sessions: 6 },
      { entryId: 'overhead_press_barbell', name: 'Overhead Press (Barbell)', sessions: 6 },
      { entryId: 'plank', name: 'Plank', sessions: 6 },
    ]);
  });

  test('body weight: the latest measurement on or before asOf, list order not trusted', () => {
    assert.deepEqual(summary.bodyweight, { kg: 81.4, date: '2026-11-15' });
  });

  test('byEntry: sessions in the last 12 weeks and the last date; the deleted workout counts nowhere', () => {
    assert.deepEqual(summary.byEntry.bench_press_barbell, { sessions12w: 7, lastDate: '2026-11-18' });
    assert.deepEqual(summary.byEntry.squat_barbell, { sessions12w: 5, lastDate: '2026-11-16' });
    assert.deepEqual(summary.byEntry.pull_up_assisted, { sessions12w: 2, lastDate: '2026-10-27' });
    assert.deepEqual(summary.byEntry.farmers_walk, { sessions12w: 2, lastDate: '2026-11-08' });
    assert.equal(summary.byEntry.leg_extension_machine, undefined, 'Leg Extension was logged only in the deleted workout');
    const pushUp = summary.byEntry.push_up;
    assert.ok(pushUp === undefined || (pushUp.sessions12w === 0 && pushUp.lastDate === '2026-08-07'), `push_up ${JSON.stringify(pushUp)}`);
    assert.equal(summary.byEntry[T.custom], undefined, 'a custom template is not a database entry');
  });

  test('aggregates only: no workout id appears in the summary (§2, DESIGN 4.6 "Never")', () => {
    const text = JSON.stringify(summary);
    for (const id of ids) assert.ok(!text.includes(id), `workout id ${id} leaked into the summary`);
  });

  test('pure and deterministic: the cache is not changed and a second call gives the same summary', () => {
    const { cache: again } = userKgCache();
    const before = structuredClone(again);
    const first = summarizeHistory(again, ctxFor({ asOf: '2026-11-20', bodyWeights: measurementsOf('user-kg') }));
    assert.deepEqual(again, before);
    assert.deepEqual(first, summary);
    assert.equal(JSON.stringify(first), JSON.stringify(summary));
  });
});

describe('summarizeHistory on the user-kg fixture after a break: asOf 2027-03-01, 103 days after the last workout (8.13, 8.14)', () => {
  // Persona 5's build date (review finding P5-02). The lifter is returning, so the habit windows end at the last
  // workout (2026-11-18): every workout they hold is one that the windows of asOf 2026-11-20 (two days after it) hold
  // too, so schedule, equipment, favourites, RPE and familiarity equal that summary's, which the describe above pins.
  const { cache } = userKgCache();
  const bodyWeights = measurementsOf('user-kg');
  const late = summarizeHistory(cache, ctxFor({ asOf: '2027-03-01', bodyWeights }));
  const early = summarizeHistory(userKgCache().cache, ctxFor({ asOf: '2026-11-20', bodyWeights }));

  test('returning: 103 days since the last workout and none in the last 84 days', () => {
    assert.deepEqual(late.workouts, { total: 28, last84Days: 0, lastDate: '2026-11-18', daysSinceLast: 103 });
    assert.deepEqual(late.experience, { apparent: 'beginner', trainingWeeks: 11, returning: true });
  });

  test('schedule: the weeks before the break, about 3 a week, not the empty weeks since', () => {
    assert.equal(late.schedule.sessionsPerWeek, 3);
    near(late.schedule.consistency, 5 / 6, 5e-5, 'consistency');
    assert.equal(late.schedule.typicalMinutes, 55);
    assert.deepEqual(late.schedule, early.schedule);
  });

  test('equipment, favourites and RPE logging describe the weeks before the break', () => {
    assert.equal(late.equipment.locationGuess, 'commercial_gym');
    assert.equal(late.equipment.gymSessions, 11);
    assert.equal(late.equipment.of, 12);
    assert.deepEqual(late.equipment, early.equipment);
    assert.equal(late.favourites.length, 8);
    assert.deepEqual(late.favourites[0], { entryId: 'bench_press_barbell', name: 'Bench Press (Barbell)', sessions: 7 });
    assert.deepEqual(late.favourites, early.favourites);
    assert.deepEqual(late.rpe, early.rpe);
    assert.ok(late.rpe.share > 0, 'RPE was logged before the break');
  });

  test("familiarity (byEntry, the generator's input for familiar exercises first, 8.14) counts the sessions before the break", () => {
    assert.deepEqual(late.byEntry.bench_press_barbell, { sessions12w: 7, lastDate: '2026-11-18' });
    assert.deepEqual(late.byEntry.squat_barbell, { sessions12w: 5, lastDate: '2026-11-16' });
    assert.deepEqual(late.byEntry, early.byEntry);
  });

  test('the unit and dumbbell votes and the body weight are unchanged', () => {
    assert.deepEqual(late.units, { account: 'kg', perEntry: {} });
    assert.equal(late.dumbbellConvention, 'unknown');
    assert.deepEqual(late.bodyweight, { kg: 81.4, date: '2026-11-15' });
  });
});

describe('summarizeHistory on the user-lbs fixture (8.13)', () => {
  const workouts = readFixture('hevy', 'user-lbs', 'workouts-page-1.json').response.body.workouts.map(canonWorkout);
  const ctx = ctxFor({ asOf: '2026-11-20', weightUnit: 'lbs', catalog: LBS_CATALOG, bodyWeights: measurementsOf('user-lbs') });
  const summary = summarize(workouts, ctx);

  test('counts, gap and schedule: one or two sessions a week, all within one of the median', () => {
    assert.equal(summary.workouts.total, 10);
    assert.equal(summary.workouts.last84Days, 10);
    assert.equal(summary.workouts.lastDate, '2026-11-18');
    assert.equal(summary.workouts.daysSinceLast, 2);
    assert.equal(summary.experience.returning, false);
    assert.equal(summary.schedule.sessionsPerWeek, 1);
    near(summary.schedule.consistency, 1, 1e-9, 'consistency');
    assert.equal(summary.schedule.typicalMinutes, 55);
  });

  test('apparent experience: 8 training weeks, the smallest count that gives an estimate, read as beginner', () => {
    assert.equal(summary.experience.trainingWeeks, 8);
    assert.equal(summary.experience.apparent, 'beginner');
  });

  test('units: a pounds account; Kettlebell Swing, logged in whole kilograms, is the one entry listed (R-07-109)', () => {
    assert.deepEqual(summary.units, { account: 'lb', perEntry: { kettlebell_swing: 'kg' } });
  });

  test('dumbbell convention: 55 lb and 35 lb are on the 5-lb dumbbell list and their halves are not (R-07-121)', () => {
    assert.equal(summary.dumbbellConvention, 'per_dumbbell');
  });

  test('no RPE anywhere gives a share of 0, and the hand-over suggests turning RPE tracking on (R-07-180)', () => {
    assert.equal(summary.rpe.share, 0);
    assert.equal(summary.rpe.suggestTracking, true);
  });

  test('equipment [TAX T12]: pull days have no gym signal (the pulldown clause has two items), push and leg days do', () => {
    assert.deepEqual(summary.equipment, {
      locationGuess: 'commercial_gym',
      gymSessions: 7,
      of: 10,
      items: {
        adjustable_bench: 3, barbell: 10, cable_station: 4, chest_press_machine: 2, dumbbells: 7, flat_bench: 4,
        kettlebells: 3, leg_curl_seated: 3, leg_extension_machine: 1, leg_press: 3, rack: 7,
      },
    });
  });

  test('favourites by sessions, ties by entry id', () => {
    assert.deepEqual(summary.favourites.map((f) => [f.entryId, f.sessions]), [
      ['bench_press_barbell', 4],
      ['lateral_raise_dumbbell', 4],
      ['triceps_rope_pushdown', 4],
      ['bicep_curl_dumbbell', 3],
      ['deadlift_barbell', 3],
      ['dumbbell_row', 3],
      ['incline_bench_press_dumbbell', 3],
      ['kettlebell_swing', 3],
    ]);
  });

  test('body weight to 0.1 kg from a pound-entered measurement', () => {
    assert.deepEqual(summary.bodyweight, { kg: 82.6, date: '2026-11-15' });
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Synthetic histories.

describe('summarizeHistory: schedule (R-07-008, R-07-009)', () => {
  const fourAWeek = (weeks, minutes = 60) =>
    Array.from({ length: weeks }, (_, k) => [0, 1, 3, 4].map((d) => nWorkout(addDays(mondayOfWeek(k), d), [THREE_SETS()], { minutes }))).flat();

  test('four 60-minute workouts a week pre-fill 4 days and 60 minutes', () => {
    const s = summarize(fourAWeek(16), ctxFor({ asOf: SUNDAY }));
    assert.equal(s.schedule.sessionsPerWeek, 4);
    near(s.schedule.consistency, 1, 1e-9, 'consistency');
    assert.equal(s.schedule.typicalMinutes, 60);
    assert.equal(s.workouts.total, 64);
  });

  test('one week of six among weeks of four: median 4, 11 of 12 weeks within one session of it', () => {
    const bodies = fourAWeek(16);
    bodies.push(nWorkout(addDays(mondayOfWeek(5), 5), [THREE_SETS()]), nWorkout(addDays(mondayOfWeek(5), 6), [THREE_SETS()]));
    const s = summarize(bodies, ctxFor({ asOf: SUNDAY }));
    assert.equal(s.schedule.sessionsPerWeek, 4);
    near(s.schedule.consistency, 11 / 12, 0.005, 'consistency');
  });

  test('more than seven a week is clamped to 7', () => {
    const bodies = [];
    for (let k = 0; k < 14; k += 1) {
      for (let d = 0; d < 7; d += 1) {
        bodies.push(nWorkout(addDays(mondayOfWeek(k), d), [THREE_SETS()], { hour: 7 }));
        if (d < 2) bodies.push(nWorkout(addDays(mondayOfWeek(k), d), [THREE_SETS()], { hour: 18 }));
      }
    }
    assert.equal(summarize(bodies, ctxFor({ asOf: SUNDAY })).schedule.sessionsPerWeek, 7);
  });

  test('the empty weeks of a gap of more than 42 days between workouts are a layoff and left out; at 42 days they count as 0', () => {
    // Monday, Wednesday and Friday in the four weeks from 10-26 (last on 11-20), and before them eight workouts every
    // other day ending 43 or 42 days before 10-26. Window: the twelve weeks from 08-31 to 11-16.
    const recent = [0, 1, 2, 3].flatMap((k) => [0, 2, 4].map((d) => nWorkout(addDays(mondayOfWeek(k), d), [THREE_SETS()])));
    const before = (gap) => Array.from({ length: 8 }, (_, i) => nWorkout(addDays('2026-10-26', -gap - 2 * i), [THREE_SETS()]));
    // 43 days (last 09-13): weeks of 08-31 and 09-07 hold 3 and 4; the six weeks from 09-14 to 10-19 are a layoff;
    // the four recent weeks hold 3 each. Median of 3, 4, 3, 3, 3, 3 is 3; every week lies within one session of it.
    const layoff = summarize([...before(43), ...recent], ctxFor({ asOf: SUNDAY })).schedule;
    assert.equal(layoff.sessionsPerWeek, 3);
    near(layoff.consistency, 1, 1e-9, 'consistency');
    // 42 days (last 09-14): weeks of 08-31, 09-07 and 09-14 hold 4, 3 and 1; the five weeks from 09-21 to 10-19 hold 0;
    // the four recent weeks 3. Sorted: five 0s, 1, five 3s, 4; the middle two are 1 and 3, so 2; the weeks of 1 and 3
    // lie within one session of 2: 6 of 12.
    const gap = summarize([...before(42), ...recent], ctxFor({ asOf: SUNDAY })).schedule;
    assert.equal(gap.sessionsPerWeek, 2);
    near(gap.consistency, 0.5, 1e-9, 'consistency');
  });

  test('fewer than 4 weeks of history: no sessions-per-week value', () => {
    const bodies = [addDays(SUNDAY, -12), addDays(SUNDAY, -9), addDays(SUNDAY, -5), addDays(SUNDAY, -2)].map((d) => nWorkout(d, [THREE_SETS()]));
    assert.equal(summarize(bodies, ctxFor({ asOf: SUNDAY })).schedule.sessionsPerWeek, null);
  });

  test('typical minutes: the median of the last 20 workouts lasting more than 10 and at most 240 minutes, rounded to 5', () => {
    const older = [90, 90, 90, 90, 90, 90, 90, 90];
    const newest = [50, 70, 50, 70, 5, 50, 70, 50, 70, 61, 300, 50, 70, 50, 70, 61, 50, 70, 50, 70, 50, 70];
    const minutes = [...older, ...newest];
    const bodies = minutes.map((m, i) => nWorkout(addDays(SUNDAY, -2 * (minutes.length - i)), [THREE_SETS()], { minutes: m }));
    // The 20 newest qualifying workouts (5 and 300 minutes do not qualify) are nine of 50, two of 61 and nine of 70
    // minutes: median 61, shown as 60. The eight older 90-minute workouts are outside the 20 (with them it would be 70).
    assert.equal(summarize(bodies, ctxFor({ asOf: SUNDAY })).schedule.typicalMinutes, 60);
  });

  test('typical minutes at the bounds: exactly 240 counts, exactly 10 does not', () => {
    const long = summarize([nWorkout(addDays(SUNDAY, -3), [THREE_SETS()], { minutes: 240 })], ctxFor({ asOf: SUNDAY }));
    assert.equal(long.schedule.typicalMinutes, 240);
    const short = summarize([nWorkout(addDays(SUNDAY, -3), [THREE_SETS()], { minutes: 10 })], ctxFor({ asOf: SUNDAY }));
    assert.equal(short.schedule.typicalMinutes, null);
  });
});

describe('summarizeHistory: apparent training age (R-07-012, history.apparent)', () => {
  const weekly = (weeks) => Array.from({ length: weeks }, (_, k) => nWorkout(addDays(mondayOfWeek(k), 2), [THREE_SETS()]));
  const apparentOf = (bodies) => summarize(bodies, ctxFor({ asOf: SUNDAY })).experience;

  for (const [weeks, apparent] of [[7, null], [8, 'beginner'], [25, 'beginner'], [26, 'intermediate'], [104, 'intermediate'], [129, 'intermediate'], [130, 'advanced']]) {
    test(`${weeks} consistent weeks read as ${apparent}`, () => {
      const x = apparentOf(weekly(weeks));
      assert.equal(x.trainingWeeks, weeks);
      assert.equal(x.apparent, apparent);
    });
  }

  test('a week counts once, only for a workout of at least 3 working sets, and only within 1,095 days', () => {
    const bodies = weekly(10);
    bodies.push(nWorkout(addDays(mondayOfWeek(0), 4), [THREE_SETS()]));
    bodies.push(nWorkout(addDays(mondayOfWeek(12), 2), [X(T.bench, [S(60, 8), S(60, 8)])]));
    bodies.push(nWorkout(addDays(mondayOfWeek(13), 2), [X(T.bench, [S(40, 10, { type: 'warmup' }), S(60, 8), S(60, 8)])]));
    bodies.push(nWorkout(addDays(SUNDAY, -1100), [THREE_SETS()]));
    assert.equal(apparentOf(bodies).trainingWeeks, 10);
  });

  test('an empty history: no estimate and nothing claimed (R-07-015)', () => {
    const s = summarize([], ctxFor({ asOf: SUNDAY }));
    assert.equal(s.workouts.total, 0);
    assert.equal(s.workouts.last84Days, 0);
    assert.equal(s.workouts.lastDate ?? null, null);
    assert.equal(s.workouts.daysSinceLast ?? null, null);
    assert.equal(s.schedule.sessionsPerWeek ?? null, null);
    assert.equal(s.schedule.consistency ?? null, null);
    assert.equal(s.schedule.typicalMinutes ?? null, null);
    assert.equal(s.experience.trainingWeeks, 0);
    assert.equal(s.experience.apparent ?? null, null);
    assert.equal(s.experience.returning, false);
    assert.equal(s.equipment.locationGuess ?? null, null);
    assert.equal(s.equipment.gymSessions, 0);
    assert.equal(s.equipment.of, 0);
    assert.deepEqual(s.equipment.items, {});
    assert.deepEqual(s.favourites, []);
    assert.deepEqual(s.units, { account: 'kg', perEntry: {} });
    assert.equal(s.dumbbellConvention, 'unknown');
    assert.equal(s.rpe.share, null, 'no working sets in the last 84 days (DESIGN 4.6)');
    assert.equal(s.rpe.suggestTracking, true);
    assert.equal(s.bodyweight ?? null, null);
    assert.deepEqual(s.byEntry, {});
  });
});

describe('summarizeHistory: which workouts count', () => {
  test('returning after more than 42 days without a workout, not at 42', () => {
    const at = (gap) => summarize([nWorkout(addDays(SUNDAY, -gap), [THREE_SETS()])], ctxFor({ asOf: SUNDAY }));
    assert.equal(at(43).workouts.daysSinceLast, 43);
    assert.equal(at(43).experience.returning, true);
    assert.equal(at(42).experience.returning, false);
  });

  test("a returning lifter's habit windows end at the last workout, not at asOf (8.13, 8.14; review finding P5-02)", () => {
    // Monday, Wednesday and Friday for the eight weeks from 08-17 to 10-05: 24 bench workouts, the last on Friday 10-09.
    const block = Array.from({ length: 8 }, (_, k) => k + 6).flatMap((k) => [0, 2, 4].map((d) => nWorkout(addDays(mondayOfWeek(k), d), [THREE_SETS()])));
    const at = (gap) => summarize(block, ctxFor({ asOf: addDays('2026-10-09', gap) }));
    // 43 days later (asOf 11-21): returning, so every window ends at 10-09 and holds the whole block.
    const back = at(43);
    assert.equal(back.experience.returning, true);
    assert.equal(back.workouts.last84Days, 18, 'the plain count stays the last 84 days up to asOf: the 18 workouts from 08-31');
    assert.equal(back.schedule.sessionsPerWeek, 3, 'eight weeks of three');
    near(back.schedule.consistency, 1, 1e-9, 'consistency');
    assert.deepEqual(back.favourites, [{ entryId: 'bench_press_barbell', name: 'Bench Press (Barbell)', sessions: 24 }]);
    assert.deepEqual(back.byEntry.bench_press_barbell, { sessions12w: 24, lastDate: '2026-10-09' });
    assert.deepEqual(back.equipment, { locationGuess: 'home_gym', gymSessions: 0, of: 12, items: { barbell: 24, flat_bench: 24, rack: 24 } });
    assert.equal(back.rpe.share, 0, 'working sets without RPE before the break, not null');
    // 42 days later (asOf 11-20): not returning, so the windows end at asOf. The schedule's twelve weeks from 08-31 hold
    // six weeks of 3 and six of 0 (a trailing gap of 42 days is no layoff): median 1.5, rounded to 2, and no week lies
    // within one session of 1.5. Favourites and familiarity count the 18 workouts from 08-31 (08-28 is 84 days back);
    // equipment the 21 from 08-24 (the 90 days from 08-23).
    const recent = at(42);
    assert.equal(recent.experience.returning, false);
    assert.equal(recent.schedule.sessionsPerWeek, 2);
    near(recent.schedule.consistency, 0, 1e-9, 'consistency');
    assert.deepEqual(recent.favourites, [{ entryId: 'bench_press_barbell', name: 'Bench Press (Barbell)', sessions: 18 }]);
    assert.deepEqual(recent.byEntry.bench_press_barbell, { sessions12w: 18, lastDate: '2026-10-09' });
    assert.deepEqual(recent.equipment.items, { barbell: 21, flat_bench: 21, rack: 21 });
  });

  test('a workout after asOf and a tombstoned workout are ignored; a workout on asOf counts', () => {
    const kept = [nWorkout(addDays(SUNDAY, -3), [THREE_SETS()]), nWorkout(SUNDAY, [THREE_SETS()], { hour: 23 })];
    const future = nWorkout(addDays(SUNDAY, 1), [THREE_SETS(T.squat)]);
    const gone = nWorkout(addDays(SUNDAY, -1), [THREE_SETS(T.deadlift)]);
    const s = summarize([...kept, future], ctxFor({ asOf: SUNDAY }), { deleted: [gone] });
    assert.equal(s.workouts.total, 2);
    assert.equal(s.workouts.lastDate, SUNDAY);
    assert.equal(s.workouts.daysSinceLast, 0);
    assert.equal(s.byEntry.squat_barbell, undefined);
    assert.equal(s.byEntry.deadlift_barbell, undefined);
    assert.deepEqual(s.byEntry.bench_press_barbell, { sessions12w: 2, lastDate: SUNDAY });
  });

  test('the result does not depend on the order of the cache', () => {
    const bodies = Array.from({ length: 9 }, (_, k) => nWorkout(addDays(SUNDAY, -4 * k - 1), [THREE_SETS(k % 2 ? T.squat : T.bench), THREE_SETS(T.lateral)]));
    const a = summarize(bodies, ctxFor({ asOf: SUNDAY }));
    const b = summarize([...bodies].reverse(), ctxFor({ asOf: SUNDAY }));
    assert.equal(JSON.stringify(a), JSON.stringify(b));
  });

  test('ASOF_MISSING without asOf (no hidden clock)', () => {
    const ctx = ctxFor({ asOf: SUNDAY });
    delete ctx.asOf;
    assert.throws(() => summarizeHistory(cacheOf([nWorkout(addDays(SUNDAY, -1), [THREE_SETS()])]), ctx), { name: 'EngineError', code: 'ASOF_MISSING', exit: 2 });
  });
});

describe('summarizeHistory: equipment pre-fill [TAX T12, E12; R-07-010]', () => {
  // E12's context: Goblet Squat, Push Up, Lat Pulldown (Band), Dumbbell Row and Leg Press (Machine) are database
  // entries; Bicep Curl (Barbell) and Chest Press (Machine) are not, so they fall back to Hevy's equipment.
  const pick = (id) => TOY.entries.find((entry) => entry.id === id);
  const BAND_PULLDOWN = {
    id: 'lat_pulldown_band', name: 'Lat Pulldown (Band)', status: 'active',
    hevy: { status: 'resolved', templateId: 'F0B1A2D3', title: 'Lat Pulldown (Band)', type: 'weight_reps', aliases: [] },
    movementPattern: 'pull_vertical', unilateral: false,
    equipment: { class: 'band', requires: [['resistance_bands']], loadClass: 'none' },
    implements: 1, bodyweightFraction: null, loadModel: 'nominal', durationKind: null, proxies: [],
  };
  const db = databaseOf([pick('goblet_squat'), pick('push_up'), pick('dumbbell_row'), pick('leg_press_machine'), BAND_PULLDOWN]);
  const catalog = catalogOf([
    ...hevyTemplates('user-kg'),
    { id: 'A5AC6449', title: 'Bicep Curl (Barbell)', type: 'weight_reps', primary_muscle_group: 'biceps', equipment: 'barbell', is_custom: false },
    { id: 'F0B1A2D3', title: 'Lat Pulldown (Band)', type: 'weight_reps', primary_muscle_group: 'lats', equipment: 'resistance_band', is_custom: false },
  ]);
  const home = (date) => nWorkout(date, [THREE_SETS(T.goblet), X(T.pushUp, [S(null, 15), S(null, 12)]), THREE_SETS('F0B1A2D3'), THREE_SETS(T.dbRow), THREE_SETS('A5AC6449')]);
  const gym = (date) => nWorkout(date, [THREE_SETS(T.legPress), THREE_SETS(T.chestPress), THREE_SETS(T.dbRow)], { hour: 9 });
  const days = (n, from) => Array.from({ length: n }, (_, k) => addDays(SUNDAY, -(from + 3 * k)));
  const run = (bodies) => summarize(bodies, ctxFor({ asOf: SUNDAY, db, catalog })).equipment;

  test('E12, six home and two gym workouts', () => {
    assert.deepEqual(run([...days(6, 1).map(home), ...days(2, 30).map(gym)]), {
      locationGuess: 'home_gym', gymSessions: 2, of: 8, items: { dumbbells: 8, barbell: 6, resistance_bands: 6, leg_press: 2, '@machine': 2 },
    });
  });

  test('E12, two home and six gym workouts', () => {
    assert.deepEqual(run([...days(2, 1).map(home), ...days(6, 10).map(gym)]), {
      locationGuess: 'commercial_gym', gymSessions: 6, of: 8, items: { dumbbells: 8, '@machine': 6, leg_press: 6, barbell: 2, resistance_bands: 2 },
    });
  });

  test('the guess reads the last 12 workouts, the items the whole 90-day window; older workouts give nothing', () => {
    const bodies = [...days(12, 1).map(home), ...days(2, 40).map(gym), gym(addDays(SUNDAY, -120))];
    assert.deepEqual(run(bodies), {
      locationGuess: 'home_gym', gymSessions: 0, of: 12, items: { dumbbells: 14, barbell: 12, resistance_bands: 12, leg_press: 2, '@machine': 2 },
    });
  });

  test('a history of dumbbell and bodyweight exercises pre-fills only dumbbells (floor is always there)', () => {
    const bodies = days(5, 1).map((d) => nWorkout(d, [THREE_SETS(T.lateral), X(T.pushUp, [S(null, 20), S(null, 18)]), X(T.plank, [S(null, null, { type: 'normal', sec: 60 })])]));
    assert.deepEqual(summarize(bodies, ctxFor({ asOf: SUNDAY })).equipment, { locationGuess: 'home_gym', gymSessions: 0, of: 5, items: { dumbbells: 5 } });
  });
});

describe('summarizeHistory: favourites, byEntry and RPE share (R-07-011)', () => {
  test('top 8 database entries by sessions in the last 84 days; sessions, not sets; custom templates and older work excluded', () => {
    const order = [T.bench, T.squat, T.deadlift, T.ohp, T.row, T.pulldown, T.legPress, T.rdl, T.facePull, T.crunch];
    const bodies = [];
    for (let w = 0; w < 10; w += 1) {
      const exercises = [X(T.custom, [S(10, 12), S(10, 12), S(10, 12)])];
      order.forEach((t, k) => {
        if (w < 10 - k) exercises.push(t === T.crunch ? X(t, [S(null, 20), S(null, 20)]) : THREE_SETS(t));
      });
      if (w === 0) exercises.push(THREE_SETS(T.bench));
      bodies.push(nWorkout(addDays(SUNDAY, -(2 + 5 * w)), exercises));
    }
    for (let k = 0; k < 5; k += 1) bodies.push(nWorkout(addDays(SUNDAY, -(90 + 7 * k)), [THREE_SETS(T.kbSwing), THREE_SETS(T.kbSwing)]));
    const s = summarize(bodies, ctxFor({ asOf: SUNDAY }));
    assert.deepEqual(s.favourites, [
      { entryId: 'bench_press_barbell', name: 'Bench Press (Barbell)', sessions: 10 },
      { entryId: 'squat_barbell', name: 'Squat (Barbell)', sessions: 9 },
      { entryId: 'deadlift_barbell', name: 'Deadlift (Barbell)', sessions: 8 },
      { entryId: 'overhead_press_barbell', name: 'Overhead Press (Barbell)', sessions: 7 },
      { entryId: 'bent_over_row_barbell', name: 'Bent Over Row (Barbell)', sessions: 6 },
      { entryId: 'lat_pulldown_cable', name: 'Lat Pulldown (Cable)', sessions: 5 },
      { entryId: 'leg_press_machine', name: 'Leg Press (Machine)', sessions: 4 },
      { entryId: 'romanian_deadlift_barbell', name: 'Romanian Deadlift (Barbell)', sessions: 3 },
    ]);
    const kb = s.byEntry.kettlebell_swing;
    assert.ok(kb === undefined || (kb.sessions12w === 0 && kb.lastDate === addDays(SUNDAY, -90)), `kettlebell_swing ${JSON.stringify(kb)}`);
    assert.deepEqual(s.byEntry.bench_press_barbell, { sessions12w: 10, lastDate: addDays(SUNDAY, -2) });
    assert.deepEqual(s.byEntry.crunch, { sessions12w: 1, lastDate: addDays(SUNDAY, -2) });
  });

  test('ties are broken by entry id', () => {
    const bodies = [1, 2].map((k) => nWorkout(addDays(SUNDAY, -k), [THREE_SETS(T.squat), THREE_SETS(T.bench), THREE_SETS(T.ohp)]));
    assert.deepEqual(summarize(bodies, ctxFor({ asOf: SUNDAY })).favourites.map((f) => f.entryId), ['bench_press_barbell', 'overhead_press_barbell', 'squat_barbell']);
  });

  test('RPE share: working sets with an RPE over working sets, last 84 days only, warm-ups left out', () => {
    const recent = [1, 4, 8].map((k, i) =>
      nWorkout(addDays(SUNDAY, -k), [
        X(T.bench, [S(40, 10, { type: 'warmup', rpe: 6 }), S(60, 8, { rpe: i === 0 ? 8 : null }), S(60, 8), S(60, 7)]),
        X(T.row, [S(50, 10, { rpe: i < 2 ? 7.5 : null })]),
      ]),
    );
    const old = nWorkout(addDays(SUNDAY, -100), [X(T.bench, [S(60, 8, { rpe: 8 }), S(60, 8, { rpe: 8 }), S(60, 8, { rpe: 9 }), S(60, 8, { rpe: 9 })])]);
    near(summarize([...recent, old], ctxFor({ asOf: SUNDAY })).rpe.share, 3 / 12, 0.005, 'rpe.share');
  });
});

describe('summarizeHistory: unit and dumbbell votes [STR 2.15, 6.2]', () => {
  const sessionsOf = (t, values) => values.map((v, k) => nWorkout(addDays(SUNDAY, -(3 + 4 * k)), [X(t, [S(v, 8)])], { id: `syn-${t}-${k}` }));

  test('the 6.2 unit-vote vectors on a kilogram account: only entries voting pounds are listed', () => {
    const bodies = [
      ...sessionsOf(T.bench, [9.0718, 11.3398, 10.2058]),
      ...sessionsOf(T.row, [20, 22.5, 25, 27.5]),
      ...sessionsOf(T.ohp, [9.0718, 20]),
      ...sessionsOf(T.squat, [27.22, 24.95, 29.48]),
      ...sessionsOf(T.deadlift, [22, 22, 22]),
    ];
    assert.deepEqual(summarize(bodies, ctxFor({ asOf: SUNDAY })).units, { account: 'kg', perEntry: { bench_press_barbell: 'lb', squat_barbell: 'lb' } });
  });

  test('a pounds account lists an entry voting kilograms; a missing weight unit reads as kg (R-07-007)', () => {
    const bodies = sessionsOf(T.row, [20, 22.5, 25, 27.5]);
    assert.deepEqual(summarize(bodies, ctxFor({ asOf: SUNDAY, weightUnit: 'lbs' })).units, { account: 'lb', perEntry: { bent_over_row_barbell: 'kg' } });
    const ctx = ctxFor({ asOf: SUNDAY });
    delete ctx.user.weightUnit;
    assert.equal(summarize(bodies, ctx).units.account, 'kg');
  });

  test('values older than 365 days do not vote', () => {
    const old = [400, 410, 420].map((d) => nWorkout(addDays(SUNDAY, -d), [X(T.deadlift, [S(9.0718, 5), S(9.0718, 5)])]));
    assert.deepEqual(summarize(old, ctxFor({ asOf: SUNDAY })).units.perEntry, {});
  });

  const convention = (values, t = T.lateral) => summarize(sessionsOf(t, values), ctxFor({ asOf: SUNDAY })).dumbbellConvention;

  test('on the 2.5-to-50-kg list: 22.5 votes per dumbbell, 55 pair total, 45 abstains', () => {
    assert.equal(convention([22.5, 22.5, 22.5]), 'per_dumbbell');
    assert.equal(convention([55, 55, 55]), 'pair_total');
    assert.equal(convention([45, 45, 45]), 'unknown');
  });

  test('the majority wins; a tie is unknown; one-implement exercises do not vote', () => {
    assert.equal(convention([22.5, 22.5, 55]), 'per_dumbbell');
    assert.equal(convention([22.5, 55]), 'unknown');
    assert.equal(convention([55, 55, 55], T.dbRow), 'unknown');
  });
});

describe('summarizeHistory: body weight (R-07-004, R-07-005)', () => {
  const bw = (entries, asOf = SUNDAY) => summarize([nWorkout(addDays(SUNDAY, -2), [THREE_SETS()])], ctxFor({ asOf, bodyWeights: entries })).bodyweight;

  test('the latest numeric entry on or before asOf, to 0.1 kg; nulls skipped and list order not trusted', () => {
    const entries = [
      { date: '2026-11-01', weightKg: 80.04 },
      { date: '2026-11-23', weightKg: 90 },
      { date: '2026-11-20', weightKg: null },
      { date: '2026-11-21' },
      { date: '2026-11-12', weightKg: 79.96 },
      { date: '2026-10-01', weightKg: 82 },
    ];
    assert.deepEqual(bw(entries), { kg: 80, date: '2026-11-12' });
    assert.deepEqual(bw(entries, '2026-11-05'), { kg: 80, date: '2026-11-01' });
  });

  test('no measurement: null', () => {
    assert.equal(bw([]) ?? null, null);
    assert.equal(bw([{ date: '2026-11-30', weightKg: 80 }]) ?? null, null);
  });
});

describe('summarizeHistory: the HistorySummary contract of DESIGN.md 4.6 (R-07-180)', () => {
  test('rpe.suggestTracking is true unless the share reaches history.prefill.rpeLoggedShare (0.5)', () => {
    const logged = (count) => [nWorkout(addDays(SUNDAY, -2), [X(T.bench, [0, 1, 2, 3].map((k) => S(60, 8, k < count ? { rpe: 8 } : {})))])];
    const rpeOf = (count, rules = R) => summarize(logged(count), { ...ctxFor({ asOf: SUNDAY }), rules }).rpe;
    near(rpeOf(2).share, 0.5, 1e-9, 'two of four');
    assert.equal(rpeOf(2).suggestTracking, false);
    near(rpeOf(1).share, 0.25, 1e-9, 'one of four');
    assert.equal(rpeOf(1).suggestTracking, true);
    const lower = makeRules({ 'history.prefill': { ...R.get('history.prefill'), rpeLoggedShare: 0.25 } });
    assert.equal(rpeOf(1, lower).suggestTracking, false, 'the threshold comes from the rules file');
  });

  test('rpe.share is null without working sets in the last 84 days: warm-ups and older sets do not count', () => {
    const s = summarize([
      nWorkout(addDays(SUNDAY, -100), [X(T.bench, [S(60, 8, { rpe: 8 }), S(60, 8, { rpe: 8 })])]),
      nWorkout(addDays(SUNDAY, -3), [X(T.bench, [S(40, 10, { type: 'warmup', rpe: 6 })])]),
    ], ctxFor({ asOf: SUNDAY }));
    assert.equal(s.rpe.share, null);
    assert.equal(s.rpe.suggestTracking, true);
  });

  test('favourites and byEntry count a workout for an entry only when the entry has a working set in it', () => {
    const warmUpsOnly = X(T.squat, [S(40, 10, { type: 'warmup' }), S(60, 5, { type: 'warmup' })]);
    const bodies = [
      nWorkout(addDays(SUNDAY, -2), [THREE_SETS(T.bench), warmUpsOnly]),
      nWorkout(addDays(SUNDAY, -5), [THREE_SETS(T.bench), warmUpsOnly]),
      nWorkout(addDays(SUNDAY, -9), [THREE_SETS(T.bench), THREE_SETS(T.squat)]),
    ];
    const s = summarize(bodies, ctxFor({ asOf: SUNDAY }));
    assert.deepEqual(s.favourites.map((f) => [f.entryId, f.sessions]), [['bench_press_barbell', 3], ['squat_barbell', 1]]);
    assert.deepEqual(s.byEntry.bench_press_barbell, { sessions12w: 3, lastDate: addDays(SUNDAY, -2) });
    assert.deepEqual(s.byEntry.squat_barbell, { sessions12w: 1, lastDate: addDays(SUNDAY, -9) });
  });

  test('the last 84 days are asOf and the 83 days before it: a workout 84 days back is outside', () => {
    const bodies = [
      nWorkout(addDays(SUNDAY, -83), [X(T.bench, [S(60, 8, { rpe: 8 }), S(60, 8, { rpe: 8 })])]),
      nWorkout(addDays(SUNDAY, -84), [X(T.squat, [S(100, 5), S(100, 5)])]),
      nWorkout(addDays(SUNDAY, -2), [X(T.bench, [S(60, 8), S(60, 8)])]),
    ];
    const s = summarize(bodies, ctxFor({ asOf: SUNDAY }));
    assert.equal(s.workouts.total, 3);
    assert.equal(s.workouts.last84Days, 2);
    assert.deepEqual(s.favourites.map((f) => [f.entryId, f.sessions]), [['bench_press_barbell', 2]]);
    near(s.rpe.share, 0.5, 1e-9, 'two of the four working sets of the last 84 days');
  });

  test('the unit vote reads the last 365 days (364 days back votes, 365 does not); the dumbbell vote shares that window (16.4 #21)', () => {
    const benchAt = (days) => days.map((d) => nWorkout(addDays(SUNDAY, -d), [X(T.bench, [S(9.0718, 8)])], { id: `u-${d}` }));
    assert.deepEqual(summarize(benchAt([364, 300]), ctxFor({ asOf: SUNDAY })).units.perEntry, { bench_press_barbell: 'lb' });
    assert.deepEqual(summarize(benchAt([365, 300]), ctxFor({ asOf: SUNDAY })).units.perEntry, {}, 'one vote is not enough');
    const raises = (pairTotalDays) => [
      nWorkout(addDays(SUNDAY, -300), [X(T.lateral, [S(22.5, 10)])], { id: 'r-per' }),
      ...pairTotalDays.map((d) => nWorkout(addDays(SUNDAY, -d), [X(T.lateral, [S(55, 10)])], { id: `r-${d}` })),
    ];
    assert.equal(summarize(raises([365, 366]), ctxFor({ asOf: SUNDAY })).dumbbellConvention, 'per_dumbbell');
    assert.equal(summarize(raises([364, 363]), ctxFor({ asOf: SUNDAY })).dumbbellConvention, 'pair_total');
  });

  test('training weeks count the last 1,095 days: a week 1,094 days back counts, 1,095 does not', () => {
    const weekly = Array.from({ length: 8 }, (_, k) => nWorkout(addDays(mondayOfWeek(k), 2), [THREE_SETS()]));
    const weeksWith = (back) => summarize([...weekly, nWorkout(addDays(SUNDAY, -back), [THREE_SETS()])], ctxFor({ asOf: SUNDAY })).experience.trainingWeeks;
    assert.equal(weeksWith(1094), 9);
    assert.equal(weeksWith(1095), 8);
  });

  test("with fewer than 4 weeks of history the calendar weeks from the first workout's week count", () => {
    const base = ['2026-11-03', '2026-11-05', '2026-11-10', '2026-11-12', '2026-11-17', '2026-11-19'];
    const scheduleFrom = (first) => summarize([first, ...base].map((d) => nWorkout(d, [THREE_SETS()])), ctxFor({ asOf: SUNDAY })).schedule;
    const sunday = scheduleFrom('2026-11-01');
    assert.equal(sunday.sessionsPerWeek, 2, 'a Sunday start: the weeks of 10-26, 11-02, 11-09 and 11-16 hold 1, 2, 2 and 2');
    near(sunday.consistency, 1, 1e-9, 'consistency');
    assert.equal(scheduleFrom('2026-11-02').sessionsPerWeek, null, 'a Monday start: three calendar weeks');
  });

  test('an even count takes the mean of the middle two: weeks of 2 and 4 give 3 a week; workouts of 50 and 70 minutes give 60', () => {
    const bodies = [];
    for (let k = 0; k < 12; k += 1) {
      for (const d of k % 2 === 0 ? [0, 2] : [0, 1, 3, 4]) bodies.push(nWorkout(addDays(mondayOfWeek(k), d), [THREE_SETS()]));
    }
    const s = summarize(bodies, ctxFor({ asOf: SUNDAY })).schedule;
    assert.equal(s.sessionsPerWeek, 3);
    near(s.consistency, 1, 1e-9, 'every week lies within one session of 3');
    const timed = Array.from({ length: 20 }, (_, i) => nWorkout(addDays(SUNDAY, -2 * (i + 1)), [THREE_SETS()], { minutes: i % 2 === 0 ? 50 : 70 }));
    assert.equal(summarize(timed, ctxFor({ asOf: SUNDAY })).schedule.typicalMinutes, 60);
  });

  test('consistency compares each week with the unrounded median: weeks of 1 and 4 (median 2.5) give 0', () => {
    const bodies = [];
    for (let k = 0; k < 12; k += 1) {
      for (const d of k % 2 === 0 ? [2] : [0, 1, 3, 4]) bodies.push(nWorkout(addDays(mondayOfWeek(k), d), [THREE_SETS()]));
    }
    near(summarize(bodies, ctxFor({ asOf: SUNDAY })).schedule.consistency, 0, 1e-9, 'no week lies within one session of 2.5');
  });

  test('links: workouts under a user alias count as that entry', () => {
    const catalog = catalogOf([...hevyTemplates('user-kg'), { id: 'c-my-bench', title: 'My Bench', type: 'weight_reps', primary_muscle_group: 'chest', equipment: 'barbell', is_custom: true }]);
    const bodies = [
      nWorkout(addDays(SUNDAY, -2), [THREE_SETS(T.bench)]),
      nWorkout(addDays(SUNDAY, -5), [THREE_SETS('c-my-bench')]),
      nWorkout(addDays(SUNDAY, -9), [THREE_SETS('c-my-bench')]),
    ];
    const links = { entries: {}, aliases: { 'c-my-bench': 'bench_press_barbell' }, overrides: {} };
    const s = summarize(bodies, ctxFor({ asOf: SUNDAY, catalog, links }));
    assert.deepEqual(s.favourites, [{ entryId: 'bench_press_barbell', name: 'Bench Press (Barbell)', sessions: 3 }]);
    assert.deepEqual(s.byEntry.bench_press_barbell, { sessions12w: 3, lastDate: addDays(SUNDAY, -2) });
    const without = summarize(bodies, ctxFor({ asOf: SUNDAY, catalog }));
    assert.deepEqual(without.favourites, [{ entryId: 'bench_press_barbell', name: 'Bench Press (Barbell)', sessions: 1 }]);
  });
});
