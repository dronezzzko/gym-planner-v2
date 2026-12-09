import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { makeTempState } from '../helpers/temp-state.mjs';
import { validateJson } from '../../engine/util/json-schema.mjs';
import * as prngModule from '../sim/prng.mjs';
import * as behavioursModule from '../sim/behaviours.mjs';
import * as simulateModule from '../sim/simulate.mjs';

// DESIGN.md 12.2 fixes what these tests read: weeks are 7-day blocks numbered from 1 at each run's startDate;
// trainingDays are UTC weekday numbers (getUTCDay), 0 and 7 both Sunday; logWorkout takes 12.1's workout-exercise shape
// (exercise_template_id, sets[].type, weight_kg, reps, rpe, duration_seconds). The recording stand-in below mirrors
// test/fake-hevy/state.mjs: snapshot() holds Hevy-shaped arrays and the control carries its FakeClock. The engine's
// schema validator only checks that the synthetic plans are valid plan files.

const { mulberry32 } = prngModule;
const { simulate } = simulateModule;
const preHistory = simulateModule.preHistory ?? behavioursModule.preHistory;

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HEVY_FIXTURES = path.join(HERE, '..', 'fixtures', 'hevy');
const SCHEMAS = path.join(HERE, '..', '..', 'schemas');
const DATABASE = path.join(HERE, '..', '..', 'data', 'exercises');
const PLAN_SCHEMA = JSON.parse(fs.readFileSync(path.join(SCHEMAS, 'plan.schema.json'), 'utf8'));
const PROFILE_SCHEMA = JSON.parse(fs.readFileSync(path.join(SCHEMAS, 'profile.schema.json'), 'utf8'));

const DAY_MS = 86_400_000;
const HEVY_RPE = [6, 7, 7.5, 8, 8.5, 9, 9.5, 10];
const SET_TYPES = ['warmup', 'normal', 'failure', 'dropset'];
const LB_DIVISOR = 2.20462;
const LB_FACTOR = 0.45359237;
const ISO_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,9})?(Z|[+-]\d{2}:\d{2})$/;
const MUTATING_OPS = ['appEdit', 'editWorkout', 'deleteWorkout', 'webEditorSave', 'deleteRoutine', 'deleteFolder', 'setPro', 'revokeKey', 'setKey'];
const ZONES = ['UTC', 'Pacific/Kiritimati', 'Pacific/Pago_Pago', 'America/St_Johns', 'Asia/Kolkata'];

const MONDAY = '2026-12-07';
const PRE_START = '2026-11-23';
const ROUTINE = {
  A: '11111111-1111-4111-8111-111111111111',
  B: '22222222-2222-4222-8222-222222222222',
  C: '33333333-3333-4333-8333-333333333333',
  D: '44444444-4444-4444-8444-444444444444',
};
const USER_KG_DAY = {
  A: '787f9088-eb5a-476c-9cc1-9967b7b20585',
  B: '23e2f790-72b0-4f09-99e1-4cb4589dd4cb',
  C: '40267fe4-3c6b-4259-a2d3-5557ac8dd643',
};
const UPPER = '8c78d01a-8bf0-4846-a21f-78ed5ebf1cc6';
const LOWER = '67acf6ba-b6ed-49a6-bfe0-aacda663417d';

const jsonClone = (value) => JSON.parse(JSON.stringify(value));
const dayNumber = (ymd) => Date.parse(`${ymd}T00:00:00Z`) / DAY_MS;
const isoDate = (n) => new Date(n * DAY_MS).toISOString().slice(0, 10);
const instantMs = (value) => new Date(value).getTime();
const range = (from, to) => Array.from({ length: to - from + 1 }, (_, i) => from + i);
const mean = (xs) => xs.reduce((a, b) => a + b, 0) / xs.length;

function jsonSafe(value) {
  const text = JSON.stringify(value, (_key, v) => (typeof v === 'function' ? { $function: String(v) } : v));
  return text === undefined ? null : JSON.parse(text);
}

function deepFreeze(value) {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const inner of Object.values(value)) deepFreeze(inner);
  }
  return value;
}

function readFixture(...parts) {
  return JSON.parse(fs.readFileSync(path.join(HEVY_FIXTURES, ...parts), 'utf8'));
}

const userRoutines = () => readFixture('user-kg', 'routines-page-1.json').response.body.routines.filter((r) => r.folder_id === null);
const catalog = () => [
  ...readFixture('user-kg', 'exercise-templates-page-1.json').response.body.exercise_templates,
  ...readFixture('user-kg', 'exercise-templates-page-2.json').response.body.exercise_templates,
];
const equipmentOf = (templateId) => catalog().find((t) => t.id === templateId)?.equipment ?? null;

// The setup class a database entry gives the time model ([GEN 2.8]), read through the manifest's slices.
function databaseSetup(entryId) {
  for (const slice of JSON.parse(fs.readFileSync(path.join(DATABASE, 'manifest.json'), 'utf8')).slices) {
    const file = path.join(DATABASE, `${slice}.json`);
    const entry = fs.existsSync(file) ? JSON.parse(fs.readFileSync(file, 'utf8')).entries.find((e) => e.id === entryId) : undefined;
    if (entry) return entry.setup;
  }
  return null;
}

// ---------------------------------------------------------------------------------------------------------------
// A recording stand-in for the fake's FakeControl (DESIGN.md 12.1), so these tests see every call the simulator makes.

function makeClock(startIso) {
  let ms = Date.parse(startIso);
  const advances = [];
  const clock = {
    now: () => new Date(ms).toISOString(),
    advance(delta) {
      advances.push(delta);
      ms += delta;
    },
  };
  return { clock, advances };
}

function makeFake({ routines = [], folders = [], templates = [], weightUnit = 'kg', clockStart = '2026-11-01T08:00:00.000Z', bodyMeasurements = [] } = {}) {
  const { clock, advances } = makeClock(clockStart);
  const calls = [];
  const timestampTypes = [];
  const state = {
    user: { weight_unit: weightUnit === 'lb' ? 'lbs' : 'kg', is_pro: true },
    folders: jsonClone(folders),
    routines: jsonClone(routines).map((routine) => ({ notes: null, ...routine })),
    templates: jsonClone(templates),
    workouts: [],
  };
  let sequence = 0;
  const record = (op, args) => calls.push({ op, at: clock.now(), args: jsonSafe(args) });
  const findWorkout = (ref) => {
    const id = ref !== null && typeof ref === 'object' ? ref.id : ref;
    return state.workouts.find((w) => w.id === id);
  };
  const control = {
    clock,
    logWorkout(x) {
      record('logWorkout', [x]);
      timestampTypes.push([typeof x.startTime, typeof x.endTime]);
      const at = clock.now();
      sequence += 1;
      const workout = {
        id: `00000000-0000-4000-8000-${String(sequence).padStart(12, '0')}`,
        title: 'Workout',
        routine_id: x.routineId ?? null,
        description: '',
        start_time: x.startTime,
        end_time: x.endTime,
        updated_at: at,
        created_at: at,
        media: [],
        exercises: jsonClone(x.exercises ?? []),
      };
      state.workouts.push(workout);
      return jsonClone(workout);
    },
    editWorkout(ref, mutate) {
      record('editWorkout', [ref, mutate]);
      const workout = findWorkout(ref);
      if (workout && typeof mutate === 'function') mutate(workout);
      if (workout) workout.updated_at = clock.now();
    },
    deleteWorkout(ref) {
      record('deleteWorkout', [ref]);
      state.workouts = state.workouts.filter((w) => w !== findWorkout(ref));
    },
    appEdit(routineId, ops) {
      record('appEdit', [routineId, ops]);
    },
    webEditorSave(routineId, options) {
      record('webEditorSave', [routineId, options]);
    },
    deleteRoutine(id) {
      record('deleteRoutine', [id]);
      state.routines = state.routines.filter((r) => r.id !== id);
    },
    deleteFolder(id) {
      record('deleteFolder', [id]);
      state.folders = state.folders.filter((f) => f.id !== id);
    },
    setPro(value) {
      record('setPro', [value]);
      state.user.is_pro = value;
    },
    revokeKey() {
      record('revokeKey', []);
    },
    setKey() {
      record('setKey', ['<key>']);
    },
    snapshot() {
      calls.push({ op: 'snapshot', at: clock.now(), args: [] });
      const newestFirst = [...state.workouts].sort((a, b) => Date.parse(b.start_time) - Date.parse(a.start_time));
      return jsonClone({
        at: clock.now(),
        user: state.user,
        keyRevoked: false,
        variants: {},
        folders: state.folders,
        routines: state.routines,
        workouts: newestFirst,
        templates: state.templates,
        bodyMeasurements,
        deleted: { folders: [], routines: [], workouts: [] },
      });
    },
  };
  return {
    control,
    calls,
    advances,
    timestampTypes,
    logged: () => calls.filter((c) => c.op === 'logWorkout').map((c) => c.args[0]),
    mutations: () => calls.filter((c) => MUTATING_OPS.includes(c.op)),
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Synthetic plans in the plan-file format (DESIGN.md 6c; loads in C, hundredths of the track's unit).

// Entry ids are the database's (data/exercises/) for these templates.
const TEMPLATES = {
  squat: { id: 'D04AC939', entryId: 'barbell_back_squat', title: 'Squat (Barbell)', type: 'weight_reps', role: 'main' },
  bench: { id: '79D0BB3A', entryId: 'barbell_bench_press', title: 'Bench Press (Barbell)', type: 'weight_reps', role: 'main' },
  latRaise: { id: '422B08F1', entryId: 'dumbbell_lateral_raise', title: 'Lateral Raise (Dumbbell)', type: 'weight_reps', role: 'accessory' },
  rdl: { id: '2B4B7310', entryId: 'barbell_romanian_deadlift', title: 'Romanian Deadlift (Barbell)', type: 'weight_reps', role: 'main' },
  ohp: { id: '7B8D84E8', entryId: 'barbell_overhead_press', title: 'Overhead Press (Barbell)', type: 'weight_reps', role: 'main' },
  curl: { id: '37FCC2BB', entryId: 'dumbbell_curl', title: 'Bicep Curl (Dumbbell)', type: 'weight_reps', role: 'accessory' },
  row: { id: '55E6546F', entryId: 'barbell_bent_over_row', title: 'Bent Over Row (Barbell)', type: 'weight_reps', role: 'main' },
  pushdown: { id: '94B7239B', entryId: 'rope_pushdown', title: 'Triceps Rope Pushdown', type: 'weight_reps', role: 'accessory' },
  deadlift: { id: 'C6272009', entryId: 'conventional_deadlift', title: 'Deadlift (Barbell)', type: 'weight_reps', role: 'main' },
  incline: { id: '07B38369', entryId: 'incline_dumbbell_press', title: 'Incline Bench Press (Dumbbell)', type: 'weight_reps', role: 'accessory' },
  legPress: { id: 'C7973E0E', entryId: 'leg_press', title: 'Leg Press (Machine)', type: 'weight_reps', role: 'accessory' },
  plank: { id: 'C6C9B8A0', entryId: 'plank', title: 'Plank', type: 'duration', role: 'accessory' },
  legRaise: { id: 'F8356514', entryId: 'hanging_leg_raise', title: 'Hanging Leg Raise', type: 'reps_only', role: 'accessory' },
  assistedPullUp: { id: '2C37EC5E', entryId: 'assisted_pull_up', title: 'Pull Up (Assisted)', type: 'bodyweight_assisted', role: 'main' },
  latPulldown: { id: '6A6C31A5', entryId: 'lat_pulldown', title: 'Lat Pulldown (Cable)', type: 'weight_reps', role: 'main' },
  splitSquat: { id: 'B5D3A742', entryId: 'dumbbell_bulgarian_split_squat', title: 'Bulgarian Split Squat (Dumbbell)', type: 'weight_reps', role: 'accessory' },
  weightedDip: { id: '29472BE1', entryId: 'weighted_chest_dip', title: 'Chest Dip (Weighted)', type: 'bodyweight_weighted', role: 'main' },
  farmersWalk: { id: '50C613D0', entryId: 'farmers_walk', title: 'Farmers Walk', type: 'short_distance_weight', role: 'accessory' },
};
const SHOULDER_PRESS_DB = '878CD1D0';

const BARBELL_KG = { kind: 'linear', unit: 'kg', base: 2000, step: 250, max: null };
const DUMBBELL_KG = { kind: 'linear', unit: 'kg', base: 200, step: 200, max: null };
const STACK_KG = { kind: 'linear', unit: 'kg', base: 250, step: 250, max: null };
const ASSIST_KG = { kind: 'linear', unit: 'kg', base: 0, step: 250, max: 4000 };
// The grids of [PRO 6]: STACK linear 5 to 100 kg in 5 kg steps, DB the list 2, 4, ..., 30 kg, BELT 0 to 40 kg by 2.5.
const PRO_STACK = { kind: 'linear', unit: 'kg', base: 500, step: 500, max: 10000 };
const PRO_DB = { kind: 'list', unit: 'kg', loads: Array.from({ length: 15 }, (_, i) => (i + 1) * 200) };
const PRO_BELT = { kind: 'linear', unit: 'kg', base: 0, step: 250, max: 4000 };
const BARBELL_LB = { kind: 'linear', unit: 'lb', base: 4500, step: 500, max: null };
const DUMBBELL_LB = { kind: 'linear', unit: 'lb', base: 500, step: 500, max: null };
const STACK_LB = { kind: 'linear', unit: 'lb', base: 500, step: 500, max: null };

const KG_TRACKS = {
  squat: { template: 'squat', method: 'double', load: 10000, sets: 3, range: [6, 10], target: 8, grid: BARBELL_KG },
  bench: { template: 'bench', method: 'double', load: 6000, sets: 3, range: [8, 12], target: 9, grid: BARBELL_KG },
  latRaise: { template: 'latRaise', method: 'double', load: 800, sets: 3, range: [12, 20], target: 14, grid: DUMBBELL_KG },
  rdl: { template: 'rdl', method: 'double', load: 8000, sets: 3, range: [6, 10], target: 7, grid: BARBELL_KG },
  ohp: { template: 'ohp', method: 'linear', load: 4000, sets: 3, range: [5, 5], target: 5, rir: [2, 3], grid: BARBELL_KG },
  curl: { template: 'curl', method: 'double', load: 1000, sets: 3, range: [10, 15], target: 11, grid: DUMBBELL_KG },
  row: { template: 'row', method: 'double', load: 6000, sets: 3, range: [8, 12], target: 8, grid: BARBELL_KG },
  pushdown: { template: 'pushdown', method: 'double', load: 2250, sets: 3, range: [10, 15], target: 12, grid: STACK_KG },
};

const SESSION_A = { key: 'A', slots: [{ track: 'squat', warmups: [{ reps: 8, loadPct: 50 }, { reps: 5, loadPct: 70 }], rest: 150 }, { track: 'bench', rest: 120 }, { track: 'latRaise', rest: 60 }] };
const SESSION_B = { key: 'B', slots: [{ track: 'rdl', rest: 150 }, { track: 'ohp', rest: 150 }, { track: 'curl', rest: 60 }] };
const SESSION_C = { key: 'C', slots: [{ track: 'squat', warmups: [{ reps: 5, loadPct: 60 }], rest: 150 }, { track: 'row', rest: 120 }, { track: 'pushdown', rest: 60 }] };

const KG_SPEC = { unit: 'kg', capMin: 90, days: 3, tracks: KG_TRACKS, sessions: [SESSION_A, SESSION_B, SESSION_C] };
const KG_TWO_SPEC = { ...KG_SPEC, days: 2, sessions: [SESSION_A, SESSION_B] };
const KG_RETIRED_SPEC = {
  ...KG_SPEC,
  tracks: { ...KG_TRACKS, legPress: { template: 'legPress', method: 'double', load: 12000, sets: 3, range: [10, 15], target: 10, grid: STACK_KG } },
  sessions: [SESSION_A, { key: 'D', status: 'retired', slots: [{ track: 'legPress', rest: 120 }] }, SESSION_B, SESSION_C],
};
const LB_SPEC = {
  unit: 'lb',
  capMin: 90,
  days: 3,
  tracks: {
    squat: { ...KG_TRACKS.squat, load: 18500, grid: BARBELL_LB },
    bench: { ...KG_TRACKS.bench, load: 13500, grid: BARBELL_LB },
    latRaise: { ...KG_TRACKS.latRaise, load: 2000, grid: DUMBBELL_LB },
    rdl: { ...KG_TRACKS.rdl, load: 20500, grid: BARBELL_LB },
    ohp: { ...KG_TRACKS.ohp, load: 9500, grid: BARBELL_LB },
    curl: { ...KG_TRACKS.curl, load: 2500, grid: DUMBBELL_LB },
    row: { ...KG_TRACKS.row, load: 13500, grid: BARBELL_LB },
    pushdown: { ...KG_TRACKS.pushdown, load: 5000, grid: STACK_LB },
  },
  sessions: [SESSION_A, SESSION_B, SESSION_C],
};
const ONE_LIFT_SPEC = {
  unit: 'kg',
  capMin: 90,
  days: 3,
  tracks: { squat: { template: 'squat', method: 'double', load: 10000, sets: 5, range: [6, 10], target: 8, grid: BARBELL_KG } },
  sessions: ['A', 'B', 'C'].map((key) => ({ key, slots: [{ track: 'squat', rest: 150 }] })),
};
// The back-off load follows the top load by [PRO 2.9]'s relation (rx.backoff has no bp since LET-08): a 180 kg top set
// of 4 at RIR 1-2 gives back-off sets of 5-6 at RIR 2-3 floor(18000 x 71 / 76) = 16815, 167.5 kg on the bar's grid.
const TOP_SPEC = {
  unit: 'kg',
  capMin: 90,
  days: 1,
  tracks: {
    deadlift: {
      template: 'deadlift', method: 'top_backoff', load: 18000, sets: 4, range: [3, 5], target: 4, grid: BARBELL_KG,
      topSet: { repRange: [3, 5], target: 4 }, backoff: { sets: 3, repRange: [5, 6], load: 16750 },
    },
    bench: KG_TRACKS.bench,
  },
  sessions: [{ key: 'A', slots: [{ track: 'deadlift', rest: 180 }, { track: 'bench', rest: 120 }] }],
};
// A calibrating top-set track: an empty top load, so an empty back-off load too (plan.schema.json rx.backoff.load).
const TOP_CAL_SPEC = {
  unit: 'kg',
  capMin: 90,
  days: 1,
  tracks: {
    deadlift: {
      template: 'deadlift', method: 'top_backoff', load: null, sets: 4, range: [3, 5], target: 4, grid: BARBELL_KG,
      state: 'CALIBRATING', topSet: { repRange: [3, 5], target: 4 }, backoff: { sets: 3, repRange: [5, 6], load: null },
    },
  },
  sessions: [{ key: 'A', slots: [{ track: 'deadlift', rest: 180 }] }],
};
const MIXED_SPEC = {
  unit: 'kg',
  capMin: 90,
  days: 1,
  tracks: {
    squat: KG_TRACKS.squat,
    plank: { template: 'plank', method: 'duration', load: null, sets: 2, range: null, target: null, durationSec: 45, rir: [2, 3], grid: null },
    legRaise: { template: 'legRaise', method: 'double', load: null, sets: 3, range: [8, 15], target: 10, grid: null },
    assistedPullUp: { template: 'assistedPullUp', method: 'double', load: 1500, sets: 3, range: [6, 10], target: 8, grid: ASSIST_KG },
  },
  sessions: [{ key: 'A', slots: [{ track: 'squat', rest: 150 }, { track: 'plank', rest: 60 }, { track: 'legRaise', rest: 60 }, { track: 'assistedPullUp', rest: 120 }] }],
};
const INTEGRATION_SPEC = {
  unit: 'kg',
  capMin: 75,
  days: 3,
  routineIds: USER_KG_DAY,
  folderId: 2210457,
  tracks: {
    squat: { template: 'squat', method: 'double', load: 7000, sets: 3, range: [6, 10], target: 7, grid: BARBELL_KG },
    bench: { template: 'bench', method: 'double', load: 5750, sets: 3, range: [6, 10], target: 7, grid: BARBELL_KG },
    latRaise: { template: 'latRaise', method: 'double', load: 800, sets: 3, range: [12, 20], target: 13, grid: DUMBBELL_KG },
    rdl: { template: 'rdl', method: 'double', load: 7000, sets: 3, range: [6, 10], target: 7, grid: BARBELL_KG },
    incline: { template: 'incline', method: 'double', load: 2200, sets: 3, range: [8, 12], target: 9, grid: DUMBBELL_KG },
    legPress: { template: 'legPress', method: 'double', load: 12000, sets: 3, range: [10, 15], target: 11, grid: STACK_KG },
    ohp: { template: 'ohp', method: 'double', load: 3500, sets: 3, range: [6, 10], target: 7, grid: BARBELL_KG },
  },
  sessions: [
    { key: 'A', slots: [{ track: 'squat', rest: 150 }, { track: 'bench', rest: 150 }, { track: 'latRaise', rest: 60 }] },
    { key: 'B', slots: [{ track: 'rdl', rest: 150 }, { track: 'incline', rest: 120 }] },
    { key: 'C', slots: [{ track: 'legPress', rest: 150 }, { track: 'ohp', rest: 150 }] },
  ],
};

// [PRO E10] and [PRO E11]: the base prescriptions an overlay renders on top of.
const E10_SPEC = {
  unit: 'kg',
  capMin: 90,
  days: 1,
  tracks: {
    bench: { template: 'bench', method: 'double', load: 6250, sets: 3, range: [8, 12], target: 10, rir: [1, 2], grid: BARBELL_KG },
    squat: { template: 'squat', method: 'double', load: 10000, sets: 3, range: [6, 10], target: 7, rir: [1, 3], grid: BARBELL_KG },
    latRaise: { template: 'latRaise', method: 'double', load: 800, sets: 3, range: [10, 21], target: 16, rir: [1, 2], grid: PRO_DB },
    latPulldown: { template: 'latPulldown', method: 'double', load: 5500, sets: 3, range: [8, 12], target: 10, rir: [1, 2], grid: PRO_STACK },
  },
  sessions: [{ key: 'A', slots: ['bench', 'squat', 'latRaise', 'latPulldown'].map((track) => ({ track, rest: 120 })) }],
};
const E11_SPEC = {
  unit: 'kg',
  capMin: 90,
  days: 1,
  tracks: { ohp: { template: 'ohp', method: 'double', load: 5000, sets: 3, range: [6, 10], target: 8, rir: [1, 2], grid: BARBELL_KG } },
  sessions: [{ key: 'A', slots: [{ track: 'ohp', rest: 150 }] }],
};
const CAL_SPEC = {
  unit: 'kg',
  capMin: 90,
  days: 2,
  tracks: {
    squat: { template: 'squat', method: 'double', load: null, sets: 3, range: [6, 10], target: 8, grid: BARBELL_KG, state: 'CALIBRATING' },
    latRaise: { template: 'latRaise', method: 'double', load: null, sets: 3, range: [12, 20], target: 14, grid: PRO_DB, state: 'CALIBRATING' },
  },
  sessions: [{ key: 'A', slots: [{ track: 'squat', warmups: [{ reps: 8, loadPct: 50 }, { reps: 5, loadPct: 70 }], rest: 150 }, { track: 'latRaise', rest: 60 }] }],
};
const STALL_SPEC = {
  unit: 'kg',
  capMin: 120,
  days: 3,
  tracks: {
    squat: { template: 'squat', method: 'double', load: 10000, sets: 5, range: [6, 10], target: 8, grid: BARBELL_KG },
    bench: { template: 'bench', method: 'double', load: 6000, sets: 5, range: [8, 12], target: 9, grid: BARBELL_KG },
  },
  sessions: ['A', 'B', 'C'].map((key) => ({ key, slots: [{ track: 'squat', rest: 150 }, { track: 'bench', rest: 120 }] })),
};
const LOADED_SPEC = {
  unit: 'kg',
  capMin: 90,
  days: 1,
  tracks: {
    dip: { template: 'weightedDip', method: 'double', load: 1000, sets: 3, range: [6, 10], target: 8, grid: PRO_BELT },
    carry: { template: 'farmersWalk', method: 'carry', load: 2400, sets: 3, range: null, target: null, distanceM: 40, rir: [2, 3], grid: PRO_DB },
  },
  sessions: [{ key: 'A', slots: [{ track: 'dip', rest: 120 }, { track: 'carry', rest: 90 }] }],
};
// [GEN 6.6]'s hand-checked items: bench 3 x 6-10 rest 150 (setup high), lateral raise 3 x 12-20 rest 75, curl 3 x 10-15
// rest 90, Bulgarian split squat 3 x 6-10 rest 150 (unilateral), and a plank of 2 x 45 s, rest 60. With `superset`, the
// lateral raise and the curl are a pair (with `members` 3 the split squat joins them), which the plan or the user formed
// (`source`, the slots' supersetSource; a user's pair keeps the rests the user left, so its restSource is the user's);
// `rests` are the lateral raise's and the curl's rests.
const timeSpec = ({ unilateral, superset, members = 2, source = 'plan', rests = [75, 90] }) => {
  const grouped = (position) => (superset && position < members ? { superset: 0, supersetSource: source, restSource: source } : {});
  return {
    unit: 'kg',
    capMin: 90,
    days: 1,
    tracks: {
      bench: { template: 'bench', method: 'double', load: 6000, sets: 3, range: [6, 10], target: 8, grid: BARBELL_KG },
      latRaise: { template: 'latRaise', method: 'double', load: 800, sets: 3, range: [12, 20], target: 14, grid: DUMBBELL_KG },
      curl: { template: 'curl', method: 'double', load: 1000, sets: 3, range: [10, 15], target: 12, grid: DUMBBELL_KG },
      splitSquat: { template: 'splitSquat', method: 'double', load: 1200, sets: 3, range: [6, 10], target: 8, grid: DUMBBELL_KG, unilateral },
      plank: { template: 'plank', method: 'duration', load: null, sets: 2, range: null, target: null, durationSec: 45, rir: [2, 3], grid: null },
    },
    sessions: [{
      key: 'A',
      slots: [
        { track: 'bench', rest: 150 },
        { track: 'latRaise', rest: rests[0], ...grouped(0) },
        { track: 'curl', rest: rests[1], ...grouped(1) },
        { track: 'splitSquat', rest: 150, ...grouped(2) },
        { track: 'plank', rest: 60 },
      ],
    }],
  };
};
// A heavy and a light squat day: two tracks of one template ([PRO 2.1]).
const TWO_TRACK_SPEC = {
  unit: 'kg',
  capMin: 90,
  days: 2,
  tracks: {
    heavySquat: { template: 'squat', n: 1, method: 'double', load: 10000, sets: 3, range: [4, 6], target: 4, grid: BARBELL_KG },
    lightSquat: { template: 'squat', n: 2, method: 'double', load: 8000, sets: 3, range: [10, 15], target: 12, grid: BARBELL_KG },
  },
  sessions: [{ key: 'A', slots: [{ track: 'heavySquat', rest: 180 }] }, { key: 'B', slots: [{ track: 'lightSquat', rest: 120 }] }],
};
const EXACT_EFFORT_SPEC = {
  unit: 'kg',
  capMin: 90,
  days: 3,
  tracks: { squat: { template: 'squat', method: 'double', load: 10000, sets: 3, range: [6, 10], target: 8, rir: [2, 2], grid: BARBELL_KG } },
  sessions: ['A', 'B', 'C'].map((key) => ({ key, slots: [{ track: 'squat', rest: 150 }] })),
};
// KG_TRACKS' linear press alone (40 kg, 5 reps, RIR 2-3), the base an easy week renders on.
const PRESS_SPEC = { unit: 'kg', capMin: 90, days: 3, tracks: { ohp: KG_TRACKS.ohp }, sessions: [{ key: 'A', slots: [{ track: 'ohp', rest: 150 }] }] };
// KG_SPEC's session C alone: squat, barbell row and rope pushdown.
const SESSION_C_SPEC = { ...KG_SPEC, days: 1, sessions: [SESSION_C] };
// One bench session, to whose routine a test adds exercises the plan does not prescribe.
const BENCH_SPEC = { unit: 'kg', capMin: 90, days: 1, tracks: { bench: KG_TRACKS.bench }, sessions: [{ key: 'A', slots: [{ track: 'bench', rest: 120 }] }] };

// A problem area as the interview records it (profile.schema.json injuries): moderate, no aggravating or restricted tag.
const injuryAt = (region) => ({ region, severity: 'moderate', aggravatingTags: [], restrictionTags: [], adviceUnmapped: false, description: 'Aches under load.', professionalAdvice: null });
// Injured slots as the engine shapes them ([GEN 2.2] test 6 and 2.7, DESIGN.md 8.10 step 4, C2): an entry that loads a
// reported region at stress 2, moderate's maximum, is kept with the entry's first caution for that region and
// effort.injuryExtraRir.add (1) more rep in reserve. The slot records it as extraRir, one value for every slot of the
// entry, and the track's effort (base and rx, the effort the note shows) already holds it. At stress 1 the slot carries
// the caution only. With a sore shoulder, the bench press and the lat pulldown (stress 2) go from the double compound's
// 1-2 to 2-3, and the squat (stress 1) keeps the 2-2 that its entry's hypertrophy default narrows 1-2 to. The pulldown
// calibrates, so the lifter picks its load.
const INJURED_SPEC = {
  unit: 'kg',
  capMin: 90,
  days: 2,
  injuries: [injuryAt('shoulder')],
  tracks: {
    bench: { ...KG_TRACKS.bench, rir: [2, 3] },
    squat: { ...KG_TRACKS.squat, rir: [2, 2] },
    latPulldown: { template: 'latPulldown', method: 'double', load: null, sets: 3, range: [8, 12], target: 10, rir: [2, 3], grid: PRO_STACK, state: 'CALIBRATING' },
  },
  sessions: [
    { key: 'A', slots: [{ track: 'bench', rest: 120, cautionIds: ['moderate_grip_controlled_lowering'], extraRir: 1 }, { track: 'squat', rest: 150, cautionIds: ['wider_grip_bar_on_back'] }] },
    { key: 'B', slots: [{ track: 'latPulldown', rest: 120, cautionIds: ['front_pull_moderate_grip'], extraRir: 1 }, { track: 'bench', rest: 120, cautionIds: ['moderate_grip_controlled_lowering'], extraRir: 1 }] },
  ],
};
// With a sore hip the deadlift (stress 2) takes its top set from 1-2 to 2-3, and [PRO 2.9] gives its back-off sets the
// same addition, 2-3 to 3-4, which moves the 180 kg top load to floor(18000 x (60 + 8 + 2 + 3) / (60 + 5 + 6 + 3 + 4)) =
// 16846, 167.5 kg on the bar's grid. The bench press does not load the hip.
const INJURED_TOP_SPEC = {
  ...TOP_SPEC,
  injuries: [injuryAt('hip')],
  tracks: { ...TOP_SPEC.tracks, deadlift: { ...TOP_SPEC.tracks.deadlift, rir: [2, 3], backoff: { sets: 3, repRange: [5, 6], load: 16750 } } },
  sessions: [{ key: 'A', slots: [{ track: 'deadlift', rest: 180, cautionIds: ['stance_and_start_without_pinch'], extraRir: 1 }, { track: 'bench', rest: 120 }] }],
};
// With a sore shoulder the press (stress 2) takes its linear track from 2-3 to 3-4.
const INJURED_PRESS_SPEC = {
  ...PRESS_SPEC,
  injuries: [injuryAt('shoulder')],
  tracks: { ohp: { ...KG_TRACKS.ohp, rir: [3, 4] } },
  sessions: [{ key: 'A', slots: [{ track: 'ohp', rest: 150, cautionIds: ['bar_in_front_scapular_plane'], extraRir: 1 }] }],
};
// The same plan without the record of the reserve: the same tracks, cautions and problem areas, every extraRir 0.
const withoutReserveRecord = (spec) => ({ ...spec, sessions: spec.sessions.map((s) => ({ ...s, slots: s.slots.map((slot) => ({ ...slot, extraRir: 0 })) })) });

function withTracks(spec, changes) {
  const tracks = Object.fromEntries(Object.entries(spec.tracks).map(([name, track]) => [name, { ...track, ...(changes[name] ?? {}) }]));
  return { ...spec, tracks };
}

// Overlays as [PRO 4.3] stores them.
const overlay = (kind, scope, effects) => ({
  kind,
  scope,
  effects,
  expires: kind === 'EASY_WEEK' ? { sessions: 3, days: 7 } : null,
  progress: { sessions: 0 },
  appliedIn: 2,
  appliedAt: '2026-12-06T09:00:00Z',
  reason: { code: kind === 'EASY_WEEK' ? 'BROAD_DROP' : 'PAIN_REPORTED', params: {} },
});
const EASY_WEEK = overlay('EASY_WEEK', 'plan', { setsBp: 5000, loadBp: 9000, rirAdd: 2 });
const painOn = (...tracks) => overlay('PAIN_REDUCTION', { tracks }, { setsBp: 10000, loadBp: 8000, rirAdd: 2 });
const withOverlays = (spec, overlays) => {
  const plan = buildPlan(spec);
  plan.prescription.overlays = overlays;
  return plan;
};

const LOAD_KG = { D04AC939: 100, '79D0BB3A': 60, '422B08F1': 8, '2B4B7310': 80, '7B8D84E8': 40, '37FCC2BB': 10, '55E6546F': 60, '94B7239B': 22.5 };
const STEP_KG = { D04AC939: 2.5, '79D0BB3A': 2.5, '422B08F1': 2, '2B4B7310': 2.5, '7B8D84E8': 2.5, '37FCC2BB': 2, '55E6546F': 2.5, '94B7239B': 2.5 };
const LOAD_LB = { D04AC939: 185, '79D0BB3A': 135, '422B08F1': 20, '2B4B7310': 205, '7B8D84E8': 95, '37FCC2BB': 25, '55E6546F': 135, '94B7239B': 50 };
const RANGE_START = { D04AC939: 6, '79D0BB3A': 8, '422B08F1': 12, '2B4B7310': 6, '7B8D84E8': 5, '37FCC2BB': 10, '55E6546F': 8, '94B7239B': 10 };

const trackIdOf = (spec) => `tr-${TEMPLATES[spec.template].id}-${spec.n ?? 1}`;

function buildTrack(spec, unit, slots) {
  const template = TEMPLATES[spec.template];
  const [rirMin, rirMax] = spec.rir ?? [1, 2];
  const effort = { rirMin, rirMax };
  const load = spec.load ?? null;
  const repRange = spec.range ?? null;
  const track = {
    trackId: trackIdOf(spec),
    slots,
    entryId: template.entryId,
    templateId: template.id,
    templateType: template.type,
    unit,
    method: spec.method,
    role: template.role,
    unilateral: spec.unilateral ?? false,
    confidence: load === null ? null : 'high',
    state: spec.state ?? 'PROGRESSING',
    stateSince: 1,
    base: { sets: spec.sets, repRange, effort },
    rx: {
      load,
      sets: spec.sets,
      repRange,
      target: spec.target ?? null,
      effort,
      durationSec: spec.durationSec ?? null,
      distanceM: spec.distanceM ?? null,
      topSet: spec.topSet ?? null,
      backoff: spec.backoff ?? null,
    },
    grid: spec.grid ?? null,
    repsCap: repRange !== null && repRange[1] > 15 ? 30 : 15,
    ceiling: null,
    reentryAt: null,
    counters: {
      belowStreak: 0, lighterStreak: 0, failStreak: 0, resets: 0, noProgress: 0, noProgressSince: null,
      placeholderStreak: 0, skipStreak: 0, calibrationRuns: 0, loadDowns: [],
    },
    blockBest: null,
    e1rmRecent: [],
    lastAnchor: load,
    lastExposureAt: null,
    pending: null,
    snooze: null,
    remediesTried: [],
  };
  if (spec.method === 'linear') track.linearSteps = 1;
  if (template.type === 'bodyweight_assisted' || template.type === 'bodyweight_weighted') track.bodyweight = 8000;
  return track;
}

function buildProfile(spec) {
  return {
    schema: 'profile/1',
    planName: 'Sim Test Plan',
    language: 'en',
    confirmedAt: '2026-11-20',
    experience: { stated: 'intermediate', confirmed: 'intermediate', returning: false },
    goals: ['mass'],
    schedule: { days: spec.days, reliable: true },
    sessionCapMin: spec.capMin,
    exercisesPerSession: 'auto',
    focus: null,
    injuries: spec.injuries ?? [],
    health: {
      screen: { heartCondition: false, chestPainOrDizziness: false, advisedToLimit: false, pregnancy: false, recentSurgery: false },
      flag: false,
      clearance: 'not_needed',
    },
    population: { ageRange: '18_39', ageYears: null },
    conservative: { value: false, reasons: [] },
    planType: 'full_body',
    customSessions: null,
    equipment: {
      location: 'commercial_gym', items: [], confirmed: [], exclude: [], grids: {}, dumbbellConvention: 'per_dumbbell', gymChanged: false,
    },
    units: { weight: spec.unit, perEntry: {} },
    bodyweight: { kg: 80, source: 'interview', date: '2026-11-20' },
    preferences: { loved: [], disliked: [], mustInclude: [], mustExclude: [], notes: '' },
    warmupSets: true,
    supersets: 'if_needed',
    optOuts: [],
    excludedMuscles: [],
    knownLifts: [],
    lifestyle: { sleepStress: null, physicalJob: null, cardio: null },
    anythingElse: '',
    acceptedDecisions: [],
    overrides: { ban: [], pin: [], setsDelta: [], forcePair: [], forbidPair: [] },
    consents: { customExercises: [] },
  };
}

function buildPlan(spec) {
  const unit = spec.unit;
  const slotKeys = {};
  const sessions = spec.sessions.map((sessionSpec) => ({
    key: sessionSpec.key,
    title: `${sessionSpec.key} - Full Body`,
    kind: 'FB',
    status: sessionSpec.status ?? 'active',
    agreedCount: sessionSpec.slots.length,
    userRoutineLines: [],
    slots: sessionSpec.slots.map((slotSpec, index) => {
      const key = `${sessionSpec.key}${index}`;
      (slotKeys[slotSpec.track] ??= []).push(key);
      const trackSpec = spec.tracks[slotSpec.track];
      const template = TEMPLATES[trackSpec.template];
      return {
        key,
        entryId: template.entryId,
        templateId: template.id,
        templateType: template.type,
        trackId: trackIdOf(trackSpec),
        managed: true,
        noteMode: 'generated',
        origin: { slotType: 'rotation' },
        scheme: trackSpec.method,
        warmups: slotSpec.warmups ?? [],
        restSeconds: slotSpec.rest ?? 120,
        restSource: slotSpec.restSource ?? 'plan',
        supersetGroup: slotSpec.superset ?? null,
        supersetSource: slotSpec.supersetSource ?? 'plan',
        cautionIds: slotSpec.cautionIds ?? [],
        extraRir: slotSpec.extraRir ?? 0,
        alternatives: [],
        because: 'tier',
        clearedRegions: [],
      };
    }),
  }));
  const tracks = {};
  for (const [name, trackSpec] of Object.entries(spec.tracks)) {
    if (!slotKeys[name]) continue;
    const track = buildTrack(trackSpec, unit, slotKeys[name]);
    tracks[track.trackId] = track;
  }
  const routineIds = spec.routineIds ?? ROUTINE;
  const bindings = {};
  const retired = {};
  for (const session of sessions) {
    bindings[session.key] = { routineId: routineIds[session.key], routineIdHistory: [], status: session.status };
    if (session.status === 'retired') retired[routineIds[session.key]] = { formerKey: session.key, title: `RETIRED - ${session.title}`, retiredIn: 1 };
  }
  const zeros = (digit) => `sha256:${digit.repeat(64)}`;
  return jsonClone({
    schema: 'plan/1',
    planId: 'sim-test-plan',
    name: 'Sim Test Plan',
    header: {
      version: 1, parentVersion: null, kind: 'prescription', source: 'build', rollbackOf: null,
      createdAt: '2026-11-20T09:00:00Z', appliedAt: '2026-11-20T09:02:00Z', contentHash: zeros('0'), parentHash: null,
      engineVersion: '1.0.0', noteVersion: 1, verification: 'verified',
    },
    versions: {
      database: { version: '1.0.0', hash: zeros('1') }, rules: { version: '1.0.0', hash: zeros('2') },
      taxonomy: { version: '1.0.0' }, phrasebook: null,
    },
    profile: buildProfile(spec),
    prescription: {
      sessions,
      tracks,
      overlays: {},
      planState: { state: 'ACTIVE', lastEasyWeekEnd: null, lastVolumeChange: null, overlayHistory: [] },
    },
    hevy: { mode: 'hevy', folderId: spec.folderId ?? 4242, folderTitle: 'Sim Test Plan', bindings, retired, customTemplates: {} },
    notes: { language: 'en', budgetChars: 400, phrasebookHash: null },
    runtime: {
      runCounter: 1, activeFrom: '2026-11-20T09:02:00Z', ledger: {}, exposures: {}, decisions: {}, pushed: {},
      sync: { policy: { rangeClearedByAuto: null }, observations: {}, lastRunAt: null, lastWorkoutAt: null },
      proposals: {}, questions: {}, snoozes: {},
    },
    validation: {
      planSha256: zeros('3'), inputsSha256: zeros('4'), validatorVersion: '1.0.0', rulesVersion: '1.0.0',
      databaseVersion: '1.0.0', passed: true, at: '2026-11-20T09:00:00Z',
    },
    changelog: [],
  });
}

const floorOnGrid = (grid, c) => grid.base + Math.max(0, Math.floor((c - grid.base) / grid.step)) * grid.step;
const storedKg = (c, unit) => (c === null ? null : unit === 'lb' ? c / 100 / LB_DIVISOR : c / 100);

function routineSets(slot, track) {
  const { rx, unit, grid } = track;
  const set = (type, weightC, repRange, durationSeconds = null, distanceMeters = null) => ({
    type,
    weight_kg: storedKg(weightC, unit),
    reps: null,
    distance_meters: distanceMeters,
    duration_seconds: durationSeconds,
    custom_metric: null,
    ...(repRange ? { rep_range: { start: repRange[0], end: repRange[1] } } : {}),
  });
  const times = (n, make) => Array.from({ length: n }, make);
  const warmups = slot.warmups.map((w) => set('warmup', rx.load === null || grid === null ? null : floorOnGrid(grid, Math.floor((rx.load * w.loadPct) / 100)), [w.reps, w.reps]));
  if (track.method === 'duration') return [...warmups, ...times(rx.sets, () => set('normal', null, null, rx.durationSec))];
  if (track.method === 'carry') return [...warmups, ...times(rx.sets, () => set('normal', rx.load, null, null, rx.distanceM))];
  if (track.method === 'top_backoff') {
    return [...warmups, set('normal', rx.load, rx.topSet.repRange), ...times(rx.backoff.sets, () => set('normal', rx.backoff.load, rx.backoff.repRange))];
  }
  return [...warmups, ...times(rx.sets, () => set('normal', rx.load, rx.repRange))];
}

function buildRoutines(plan) {
  return plan.prescription.sessions.map((session) => ({
    id: plan.hevy.bindings[session.key].routineId,
    title: session.status === 'retired' ? `RETIRED - ${session.title}` : session.title,
    folder_id: plan.hevy.folderId,
    updated_at: '2026-11-20T09:02:00.000Z',
    created_at: '2026-11-20T09:02:00.000Z',
    exercises: session.slots.map((slot, index) => ({
      index,
      title: Object.values(TEMPLATES).find((t) => t.id === slot.templateId).title,
      notes: null,
      exercise_template_id: slot.templateId,
      superset_id: slot.supersetGroup,
      rest_seconds: slot.restSeconds,
      sets: routineSets(slot, plan.prescription.tracks[slot.trackId]).map((s, i) => ({ index: i, ...s })),
    })),
  }));
}

const folderOf = (plan) => ({
  id: plan.hevy.folderId, index: 0, title: plan.hevy.folderTitle,
  updated_at: '2026-11-20T09:01:00.000Z', created_at: '2026-11-20T09:01:00.000Z',
});

function behaviour(overrides = {}) {
  return {
    adherence: 1,
    trainingDays: [1, 3, 5],
    progressPerWeekBp: 0,
    missWeeks: [],
    unit: 'kg',
    poundFactor: 'divide',
    rpe: 'none',
    tickWithoutTypingRate: 0,
    typoRate: 0,
    failureSetRate: 0,
    dropSetRate: 0,
    minutesNoiseBp: 0,
    overCapWeeks: [],
    edits: [],
    updateRoutineValues: true,
    ...overrides,
  };
}

function scheduleDays(overrides = {}) {
  const b = behaviour(overrides);
  delete b.trainingDays;
  return b;
}

const rich = () => behaviour({
  adherence: 0.8,
  progressPerWeekBp: 300,
  stallFromWeek: 3,
  stallWeeks: 2,
  missWeeks: [4],
  layoffDays: 10,
  rpe: 'some',
  tickWithoutTypingRate: 0.2,
  typoRate: 0.05,
  failureSetRate: 0.1,
  dropSetRate: 0.1,
  minutesNoiseBp: 1000,
  overCapWeeks: [2],
  painReport: { week: 3, region: 'knee', quality: 'mild' },
});

// ---------------------------------------------------------------------------------------------------------------
// Reading what was logged.

function field(object, snake, camel) {
  if (object === null || typeof object !== 'object') return null;
  if (Object.hasOwn(object, snake)) return object[snake] ?? null;
  if (camel !== undefined && Object.hasOwn(object, camel)) return object[camel] ?? null;
  return null;
}

function normalise(call, startDate) {
  const startMs = instantMs(call.startTime);
  const endMs = instantMs(call.endTime);
  const day = Math.floor(startMs / DAY_MS);
  return {
    routineId: call.routineId ?? null,
    startMs,
    endMs,
    day,
    date: isoDate(day),
    weekday: new Date(startMs).getUTCDay(),
    week: Math.floor((day - dayNumber(startDate)) / 7) + 1,
    minutes: (endMs - startMs) / 60_000,
    exercises: (call.exercises ?? []).map((exercise) => ({
      templateId: field(exercise, 'exercise_template_id', 'templateId'),
      sets: (exercise.sets ?? []).map((set) => ({
        type: set.type,
        weightKg: field(set, 'weight_kg', 'weightKg'),
        reps: field(set, 'reps'),
        rpe: field(set, 'rpe'),
        durationSeconds: field(set, 'duration_seconds', 'durationSeconds'),
      })),
    })),
  };
}

async function runSim({ plan = buildPlan(KG_SPEC), shape = plan, behaviour: b = behaviour(), startDate = MONDAY, weeks = 4, seed = 1 } = {}) {
  const fake = makeFake({ routines: buildRoutines(shape), folders: [folderOf(plan)], templates: catalog(), weightUnit: plan.profile.units.weight });
  const result = await simulate({ fake: fake.control, plan, behaviour: b, startDate, weeks, seed });
  return { result, fake, workouts: fake.logged().map((call) => normalise(call, startDate)) };
}

async function runMany(seeds, args) {
  const runs = [];
  for (const seed of seeds) runs.push(await runSim({ ...args, seed }));
  return runs;
}

async function runPre({ behaviour: b = behaviour({ trainingDays: [2, 4] }), startDate = PRE_START, weeks = 3, seed = 1 } = {}) {
  const fake = makeFake({ routines: userRoutines(), templates: catalog() });
  const result = await preHistory({ fake: fake.control, behaviour: b, startDate, weeks, seed });
  return { result, fake, workouts: fake.logged().map((call) => normalise(call, startDate)) };
}

// Weekly runs of one lifter on one account, as DESIGN.md 13.3's persona harness simulates a week and then recalculates:
// each run starts where the last one ended and takes the final strength event's templates and carry.
function carriedBy(result) {
  const last = result.events.at(-1);
  assert.equal(last?.type, 'strength', 'a run ends with the lifter\'s strength event');
  return { strength: last.templates, carry: last.carry };
}

async function chainRuns(control, { plan, behaviour: b, startDate = MONDAY, weeksEach, seed }) {
  const results = [];
  let carried = {};
  let day = dayNumber(startDate);
  for (const weeks of weeksEach) {
    const result = await simulate({ fake: control, plan, behaviour: { ...b, ...carried }, startDate: isoDate(day), weeks, seed });
    results.push(result);
    carried = carriedBy(result);
    day += 7 * weeks;
  }
  return results;
}

async function runChained({ plan = buildPlan(KG_SPEC), behaviour: b = behaviour(), startDate = MONDAY, weeksEach, seed = 1 } = {}) {
  const fake = makeFake({ routines: buildRoutines(plan), folders: [folderOf(plan)], templates: catalog(), weightUnit: plan.profile.units.weight });
  const results = await chainRuns(fake.control, { plan, behaviour: b, startDate, weeksEach, seed });
  return { results, fake, workouts: fake.logged().map((call) => normalise(call, startDate)) };
}

const appCalls = (fake) => fake.calls.filter((c) => c.op !== 'snapshot');

// A chained run's events read as one run's: week numbers counted from the first run's startDate, no interim strength events.
function chainedEvents(results, weeksEach) {
  let weeksBefore = 0;
  return results.flatMap((result, i) => {
    const events = result.events.filter((e) => e.type !== 'strength').map((e) => (Object.hasOwn(e, 'week') ? { ...e, week: e.week + weeksBefore } : e));
    weeksBefore += weeksEach[i];
    return events;
  });
}

const allSets = (workouts) => workouts.flatMap((w) => w.exercises.flatMap((e) => e.sets.map((s) => ({ ...s, templateId: e.templateId }))));
const workingSets = (exercise) => exercise.sets.filter((s) => s.type === 'normal' || s.type === 'failure');

function repsByWeek(runs) {
  const byWeek = new Map();
  for (const run of runs) {
    for (const workout of run.workouts) {
      for (const set of allSets([workout])) {
        if (set.type !== 'normal') continue;
        if (!byWeek.has(workout.week)) byWeek.set(workout.week, []);
        byWeek.get(workout.week).push(set.reps);
      }
    }
  }
  return byWeek;
}

function weeksMean(byWeek, weeks) {
  const reps = weeks.flatMap((w) => byWeek.get(w) ?? []);
  assert.ok(reps.length > 0, `no working sets in weeks ${weeks}`);
  return mean(reps);
}

const loggedSeconds = (workout) => (workout.endMs - workout.startMs) / 1000;

function minutesByRoutine(workouts) {
  const byRoutine = new Map();
  for (const w of workouts) {
    if (!byRoutine.has(w.routineId)) byRoutine.set(w.routineId, []);
    byRoutine.get(w.routineId).push(w.minutes);
  }
  return byRoutine;
}

function longestRestDays(workouts, startDate, weeks) {
  const first = dayNumber(startDate);
  const end = first + 7 * weeks;
  const days = [...new Set(workouts.map((w) => w.day))].sort((a, b) => a - b);
  let previous = first - 1;
  let longest = 0;
  for (const day of [...days, end]) {
    longest = Math.max(longest, day - previous - 1);
    previous = day;
  }
  return longest;
}

function factorOf(weightKg, pounds) {
  if (typeof weightKg !== 'number') return 'none';
  if (Math.abs(weightKg - pounds / LB_DIVISOR) < 1e-9) return 'divide';
  if (Math.abs(weightKg - pounds * LB_FACTOR) < 1e-9) return 'multiply';
  return 'neither';
}

function poundFactorsOf(workout) {
  const factors = new Set();
  for (const e of workout.exercises) for (const s of workingSets(e)) factors.add(factorOf(s.weightKg, LOAD_LB[e.templateId]));
  return factors;
}

function onePoundFactor(workout) {
  const used = [...poundFactorsOf(workout)];
  assert.equal(used.length, 1, `${workout.date} uses one factor, not ${used}`);
  assert.ok(used[0] === 'divide' || used[0] === 'multiply', `${workout.date} factor ${used[0]}`);
  return used[0];
}

async function withoutAmbientNondeterminism(fn) {
  const realRandom = Math.random;
  const RealDate = globalThis.Date;
  class GuardedDate extends RealDate {
    constructor(...args) {
      if (args.length === 0) throw new Error('the simulator read the wall clock (new Date())');
      super(...args);
    }

    static now() {
      throw new Error('the simulator read the wall clock (Date.now())');
    }
  }
  Math.random = () => {
    throw new Error('the simulator called Math.random');
  };
  globalThis.Date = GuardedDate;
  try {
    return await fn();
  } finally {
    Math.random = realRandom;
    globalThis.Date = RealDate;
  }
}

async function inEachZone(fn) {
  const saved = process.env.TZ;
  const results = [];
  try {
    for (const zone of ZONES) {
      process.env.TZ = zone;
      results.push(await fn(zone));
    }
  } finally {
    if (saved === undefined) delete process.env.TZ;
    else process.env.TZ = saved;
  }
  return results;
}

// ---------------------------------------------------------------------------------------------------------------
// The local fake (DESIGN.md 12.1) holding a saved plan: a folder and one routine per active session posted over HTTP,
// as the engine's apply would post them, and a FakeControl wrapper that records every app-side call.

const ACCOUNT_CLOCK = '2026-11-30T09:00:00.000Z';
const CONTROL_OPS = ['logWorkout', 'editWorkout', 'deleteWorkout', 'appEdit', 'webEditorSave', 'deleteRoutine', 'deleteFolder', 'snapshot'];

let fakeServerModule;
async function fakeServer() {
  fakeServerModule ??= await import('../fake-hevy/server.mjs');
  return fakeServerModule;
}

async function openAccount(seedName = 'empty', clockStart = ACCOUNT_CLOCK) {
  const { startFakeHevy, createFakeClock } = await fakeServer();
  return startFakeHevy({ seed: seedName, clock: createFakeClock(clockStart) });
}

async function postJson(fake, pathname, body) {
  const response = await fetch(new URL(pathname, fake.url), {
    method: 'POST',
    headers: { 'api-key': fake.key, 'content-type': 'application/json; charset=utf-8' },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  assert.equal(response.status, 201, `POST ${pathname}: ${text}`);
  return JSON.parse(text);
}

async function putJson(fake, pathname, body) {
  const response = await fetch(new URL(pathname, fake.url), {
    method: 'PUT',
    headers: { 'api-key': fake.key, 'content-type': 'application/json; charset=utf-8' },
    body: JSON.stringify(body),
  });
  const text = await response.text();
  assert.equal(response.status, 200, `PUT ${pathname}: ${text}`);
  return JSON.parse(text);
}

function routineExercises(shape, sessionKey) {
  return shape.prescription.sessions.find((s) => s.key === sessionKey).slots.map((slot) => ({
    exercise_template_id: slot.templateId,
    superset_id: slot.supersetGroup,
    rest_seconds: slot.restSeconds,
    notes: `${slot.key}: plan note.`,
    sets: routineSets(slot, shape.prescription.tracks[slot.trackId]),
  }));
}

async function savePlan(fake, plan, shape = plan) {
  const { routine_folder: folder } = await postJson(fake, '/v1/routine_folders', { routine_folder: { title: plan.hevy.folderTitle } });
  plan.hevy.folderId = folder.id;
  for (const session of plan.prescription.sessions) {
    if (session.status === 'retired') continue;
    const exercises = routineExercises(shape, session.key);
    const { routine } = await postJson(fake, '/v1/routines', { routine: { title: session.title, folder_id: folder.id, notes: 'Warm up first.', exercises } });
    plan.hevy.bindings[session.key].routineId = routine.id;
  }
  return plan;
}

function recordingControl(control) {
  const calls = [];
  const proxy = { clock: control.clock };
  for (const op of CONTROL_OPS) {
    proxy[op] = (...args) => {
      const out = control[op](...args);
      if (op !== 'snapshot') calls.push({ op, at: control.clock.now(), args: jsonSafe(args), out: jsonSafe(out) });
      return out;
    };
  }
  return { control: proxy, calls };
}

function loggedOn(calls, startDate) {
  return calls.filter((c) => c.op === 'logWorkout').map((c) => {
    const [input] = c.args;
    return {
      ...normalise(input, startDate),
      id: c.out?.id ?? null,
      createdAt: c.out?.created_at ?? null,
      structure: input.structure ?? 'keep',
      updateRoutineValues: input.updateRoutineValues ?? true,
      rangedExempt: input.rangedExempt ?? true,
    };
  });
}

async function onAccount({ plan, shape = plan, behaviour: b, weeks, seed = 1, startDate = MONDAY, prepare } = {}) {
  const fake = await openAccount();
  try {
    await savePlan(fake, plan, shape);
    if (prepare) await prepare(fake.control);
    const { control, calls } = recordingControl(fake.control);
    const result = await simulate({ fake: control, plan, behaviour: b, startDate, weeks, seed });
    return { result, calls, plan, snapshot: fake.control.snapshot(), workouts: loggedOn(calls, startDate) };
  } finally {
    await fake.close();
  }
}

async function onAccountChained({ plan, behaviour: b, weeksEach, seed = 1, startDate = MONDAY } = {}) {
  const fake = await openAccount();
  try {
    await savePlan(fake, plan);
    const { control, calls } = recordingControl(fake.control);
    const results = await chainRuns(control, { plan, behaviour: b, startDate, weeksEach, seed });
    return { results, calls, plan, snapshot: fake.control.snapshot(), workouts: loggedOn(calls, startDate) };
  } finally {
    await fake.close();
  }
}

const routineIn = (snapshot, id) => snapshot.routines.find((r) => r.id === id);
const templatesOf = (exercises) => exercises.map((e) => e.exercise_template_id ?? e.templateId);
const editEvents = (result) => result.events.filter((e) => e.type === 'edit');
const eventDate = (event) => event.date ?? event.from;

function assertEventsInDateOrder(events) {
  const dates = events.map(eventDate);
  assert.ok(dates.every((date) => typeof date === 'string'), JSON.stringify(events.filter((e) => typeof eventDate(e) !== 'string')));
  assert.deepEqual(dates, [...dates].sort(), `events in date order: ${JSON.stringify(events.map((e) => [e.type, e.op ?? e.reason ?? null, eventDate(e)]))}`);
}

const opsNamed =(event) => [event.op, ...(Array.isArray(event.ops) ? event.ops.map((o) => o.op) : [])];
const nothingRanged = (set) => !Object.hasOwn(set, 'rep_range') || set.rep_range === null;
const onGrid = (grid, kg) => {
  const c = Math.round(kg * 100);
  if (Math.abs(kg * 100 - c) > 1e-6) return false;
  if (grid.kind === 'list') return grid.loads.includes(c);
  return c >= grid.base && (c - grid.base) % grid.step === 0 && (grid.max === null || c <= grid.max);
};

// ---------------------------------------------------------------------------------------------------------------

let tempState;
before(() => {
  tempState = makeTempState({ label: 'sim' });
});
after(() => {
  tempState.cleanup();
});

describe('mulberry32 (test/sim/prng.mjs)', () => {
  test('is exported and returns a generator of numbers', () => {
    assert.equal(typeof mulberry32, 'function');
    const next = mulberry32(1);
    assert.equal(typeof next, 'function');
    assert.equal(typeof next(), 'number');
  });

  test('reproduces the canonical mulberry32 sequence for seed 0', () => {
    const next = mulberry32(0);
    assert.deepEqual(Array.from({ length: 6 }, () => next()), [
      0.26642920868471265, 0.0003297457005828619, 0.2232720274478197, 0.1462021479383111, 0.46732782293111086,
      0.5450490827206522,
    ]);
  });

  test('reproduces the canonical sequence for other seeds (outputs times 2^32)', () => {
    const cases = [
      [1, [2693262067, 11749833, 2265367787, 4213581821, 4159151403, 1207330352]],
      [42, [2581720956, 1925393290, 3661312704, 2876485805, 750819978, 2261697747]],
      [2026, [1955961175, 1324980858, 2839649622, 2656330836, 654038057, 952809762]],
      [20261121, [2969524423, 1512158564, 2312278096, 4216257302, 2538219810, 1023872638]],
      [4294967295, [3850105811, 813802916, 3073704848, 4054706436, 3630262831, 2315588663]],
    ];
    for (const [seed, expected] of cases) {
      const next = mulberry32(seed);
      assert.deepEqual(Array.from({ length: 6 }, () => next() * 2 ** 32), expected, `seed ${seed}`);
    }
  });

  test('stays on the canonical sequence over long runs', () => {
    const nth = (seed, n) => {
      const next = mulberry32(seed);
      let value;
      for (let i = 0; i < n; i += 1) value = next();
      return value * 2 ** 32;
    };
    assert.equal(nth(7, 1000), 2242897539);
    assert.equal(nth(123456789, 100000), 3236054254);
  });

  test('gives the same sequence for the same seed, and two generators share no state', () => {
    const reference = mulberry32(99);
    const expected = Array.from({ length: 500 }, () => reference());
    const first = mulberry32(99);
    const second = mulberry32(99);
    const interleaved = [];
    for (let i = 0; i < 500; i += 1) {
      interleaved.push(first());
      second();
      second();
    }
    assert.deepEqual(interleaved, expected);
    const third = mulberry32(99);
    assert.deepEqual(Array.from({ length: 500 }, () => third()), expected);
  });

  test('returns numbers in [0, 1) on the 2^-32 grid', () => {
    for (const seed of [0, 1, 2 ** 31, 2 ** 32 - 1]) {
      const next = mulberry32(seed);
      let bad = 0;
      for (let i = 0; i < 20000; i += 1) {
        const x = next();
        if (!(x >= 0 && x < 1 && Number.isInteger(x * 2 ** 32))) bad += 1;
      }
      assert.equal(bad, 0, `seed ${seed}`);
    }
  });

  test('starts a different sequence for every seed from 0 to 99', () => {
    assert.equal(new Set(range(0, 99).map((seed) => mulberry32(seed)())).size, 100);
  });

  test('is close to uniform over 100,000 draws', () => {
    const next = mulberry32(12345);
    const deciles = new Array(10).fill(0);
    let sum = 0;
    for (let i = 0; i < 100000; i += 1) {
      const x = next();
      sum += x;
      deciles[Math.floor(x * 10)] += 1;
    }
    assert.ok(Math.abs(sum / 100000 - 0.5) < 0.005, `mean ${sum / 100000}`);
    for (const count of deciles) assert.ok(count > 9500 && count < 10500, `deciles ${deciles}`);
  });
});

// [PRO 2.9]'s back-off effort: the rules file's rx.topBackoff.backoffRir raised by the reserve the top set holds above
// rx.topBackoff.topRir (1-2, which no fixture entry's strength default narrows), that is the conservative and injury
// additions, capped at effort.rirCap. The top load moves to it.
const TOP_RIR = [1, 2];
const BACKOFF_RIR = [2, 3];
const RIR_CAP = 4;
function backoffEffortOf({ rirMin, rirMax }) {
  const add = Math.max(0, rirMax - TOP_RIR[1]);
  const lo = Math.min(RIR_CAP, Math.max(BACKOFF_RIR[0] + add, rirMin));
  return [lo, Math.min(RIR_CAP, Math.max(BACKOFF_RIR[1] + add, lo))];
}
function backoffLoadOf(track) {
  const { load, topSet, effort, backoff } = track.rx;
  const [backoffMin, backoffMax] = backoffEffortOf(effort);
  const num = 60 + 2 * topSet.target + effort.rirMin + effort.rirMax;
  const den = 60 + backoff.repRange[0] + backoff.repRange[1] + backoffMin + backoffMax;
  return Math.min(load, floorOnGrid(track.grid, Math.floor((load * num) / den)));
}

function fixturePlans() {
  const specs = {
    KG_SPEC, KG_TWO_SPEC, KG_RETIRED_SPEC, LB_SPEC, ONE_LIFT_SPEC, TOP_SPEC, TOP_CAL_SPEC, MIXED_SPEC, INTEGRATION_SPEC,
    E10_SPEC, E11_SPEC, CAL_SPEC, STALL_SPEC, LOADED_SPEC, TWO_TRACK_SPEC, EXACT_EFFORT_SPEC, SESSION_C_SPEC, BENCH_SPEC,
    INJURED_SPEC, INJURED_TOP_SPEC, INJURED_PRESS_SPEC,
    'timeSpec straight': timeSpec({ unilateral: true, superset: false }),
    'timeSpec pair': timeSpec({ unilateral: true, superset: true }),
    'timeSpec pair the user formed': timeSpec({ unilateral: true, superset: true, source: 'user' }),
    'timeSpec laid-out pair': timeSpec({ unilateral: true, superset: true, rests: [0, 90] }),
    'timeSpec group of three': timeSpec({ unilateral: true, superset: true, members: 3, source: 'user' }),
  };
  const plans = Object.entries(specs).map(([name, spec]) => [name, buildPlan(spec)]);
  plans.push(['E10 under an easy week and a pain reduction', withOverlays(E10_SPEC, { 'ov-0003': EASY_WEEK, 'ov-0004': painOn('tr-79D0BB3A-1') })]);
  plans.push(['TOP_SPEC under an easy week', withOverlays(TOP_SPEC, { 'ov-0003': EASY_WEEK })]);
  for (const rir of [[2, 3], [3, 4]]) plans.push([`PRESS_SPEC on RIR ${rir} under an easy week`, withOverlays(withTracks(PRESS_SPEC, { ohp: { rir } }), { 'ov-0003': EASY_WEEK })]);
  plans.push(['INJURED_PRESS_SPEC under an easy week', withOverlays(INJURED_PRESS_SPEC, { 'ov-0003': EASY_WEEK })]);
  return plans;
}

describe('the synthetic plans are valid plan files (schemas/plan.schema.json, profile.schema.json, DESIGN.md 6c)', () => {
  test('every plan these tests build passes plan.schema.json, and its profile profile.schema.json', () => {
    for (const [name, plan] of fixturePlans()) {
      assert.deepEqual(validateJson(PLAN_SCHEMA, plan), [], `${name} matches plan.schema.json`);
      assert.deepEqual(validateJson(PROFILE_SCHEMA, plan.profile), [], `${name}'s profile matches profile.schema.json`);
    }
  });

  test('every slot says who set its rest and who formed its pair: members share one supersetSource, "plan" outside a pair (C2-NEW-4)', () => {
    for (const [name, plan] of fixturePlans()) {
      for (const session of plan.prescription.sessions) {
        const sources = new Map();
        for (const slot of session.slots) {
          assert.ok(['plan', 'user'].includes(slot.restSource), `${name} ${slot.key} restSource`);
          if (slot.supersetGroup === null) assert.equal(slot.supersetSource, 'plan', `${name} ${slot.key} outside a pair`);
          else if (sources.has(slot.supersetGroup)) assert.equal(slot.supersetSource, sources.get(slot.supersetGroup), `${name} ${slot.key}`);
          else sources.set(slot.supersetGroup, slot.supersetSource);
        }
      }
    }
  });

  test('every top-set track carries no back-off share and the back-off load [PRO 2.9] derives from its top set (LET-08)', () => {
    let checked = 0;
    for (const [name, plan] of fixturePlans()) {
      for (const track of Object.values(plan.prescription.tracks)) {
        if (track.method !== 'top_backoff') continue;
        checked += 1;
        assert.deepEqual(Object.keys(track.rx.backoff).sort(), ['load', 'repRange', 'sets'], `${name} ${track.trackId}`);
        assert.equal(track.rx.backoff.load, track.rx.load === null ? null : backoffLoadOf(track), `${name} ${track.trackId}`);
      }
    }
    assert.ok(checked >= 3, `${checked} top-set tracks checked`);
    assert.equal(backoffLoadOf(buildPlan(TOP_SPEC).prescription.tracks['tr-C6272009-1']), 16750);
    assert.equal(backoffLoadOf(buildPlan(INJURED_TOP_SPEC).prescription.tracks['tr-C6272009-1']), 16750);
  });

  test('every injured slot is shaped as the engine shapes it ([GEN 2.7], C2): one extraRir per entry, a reported problem area and a caution behind every reserve, and the reserve inside the track\'s effort', () => {
    // The lowest RIR the rules file's row gives each method before any addition (rx.linear.rir, rx.topBackoff.topRir,
    // rx.doubleCompound.rirOther; every injured fixture slot is a compound), so C2's minimum is that plus the reserve.
    const baseLow = { linear: 2, top_backoff: 1, double: 1 };
    let injured = 0;
    for (const [name, plan] of fixturePlans()) {
      const byEntry = new Map();
      for (const slot of plan.prescription.sessions.flatMap((s) => s.slots)) {
        if (!byEntry.has(slot.entryId)) byEntry.set(slot.entryId, new Set());
        byEntry.get(slot.entryId).add(slot.extraRir);
        if (slot.extraRir === 0) continue;
        injured += 1;
        const track = plan.prescription.tracks[slot.trackId];
        assert.ok(plan.profile.injuries.length > 0, `${name} ${slot.key}: a reserve needs a reported problem area`);
        assert.ok(slot.cautionIds.length > 0, `${name} ${slot.key}: a reserve comes with the region's caution`);
        assert.deepEqual(track.base.effort, track.rx.effort, `${name} ${slot.key}: base and rx hold the same effort`);
        assert.ok(track.rx.effort.rirMin >= baseLow[slot.scheme] + slot.extraRir, `${name} ${slot.key}: effort ${track.rx.effort.rirMin}-${track.rx.effort.rirMax} holds the reserve of ${slot.extraRir}`);
      }
      for (const [entryId, values] of byEntry) assert.equal(values.size, 1, `${name}: every slot of ${entryId} has one extraRir, not ${[...values]}`);
    }
    assert.ok(injured >= 6, `${injured} injured slots checked`);
  });
});

describe('the simulator package (test/sim/)', () => {
  test('exports simulate and preHistory as functions', () => {
    assert.equal(typeof simulate, 'function', 'simulate.mjs exports simulate');
    assert.equal(typeof preHistory, 'function', 'simulate.mjs or behaviours.mjs exports preHistory');
  });
});

describe('simulate: result and determinism', () => {
  test('returns {workouts, events}: workouts counts the logged workouts and events is an array of objects', async () => {
    const { result, fake } = await runSim({ behaviour: behaviour({ adherence: 0.7 }), weeks: 6, seed: 3 });
    assert.ok(Number.isInteger(result.workouts), `workouts ${result.workouts}`);
    assert.equal(result.workouts, fake.logged().length);
    assert.ok(result.workouts > 0);
    assert.ok(Array.isArray(result.events));
    for (const event of result.events) assert.ok(event !== null && typeof event === 'object', JSON.stringify(event));
  });

  test('gives a byte-identical history and result for the same seed', async () => {
    const first = await runSim({ behaviour: rich(), weeks: 6, seed: 20261121 });
    const second = await runSim({ behaviour: rich(), weeks: 6, seed: 20261121 });
    assert.ok(first.workouts.length > 0);
    assert.equal(JSON.stringify(second.fake.calls), JSON.stringify(first.fake.calls));
    assert.equal(JSON.stringify(second.result), JSON.stringify(first.result));
    assert.deepEqual(second.fake.advances, first.fake.advances);
  });

  test('gives a different history for each seed', async () => {
    const histories = new Set();
    for (const seed of [1, 2, 3, 4, 5]) histories.add(JSON.stringify((await runSim({ behaviour: rich(), weeks: 6, seed })).fake.calls));
    assert.equal(histories.size, 5);
  });

  test('keeps no state between runs (seed 7, then 8, then 7 again)', async () => {
    const first = await runSim({ behaviour: rich(), weeks: 4, seed: 7 });
    await runSim({ behaviour: rich(), weeks: 4, seed: 8 });
    const again = await runSim({ behaviour: rich(), weeks: 4, seed: 7 });
    assert.equal(JSON.stringify(again.fake.calls), JSON.stringify(first.fake.calls));
    assert.equal(JSON.stringify(again.result), JSON.stringify(first.result));
  });

  test('leaves the plan and the behaviour it is given unchanged (deep-frozen inputs)', async () => {
    const plan = buildPlan(KG_SPEC);
    const b = rich();
    const before = JSON.stringify({ plan, b });
    deepFreeze(plan);
    deepFreeze(b);
    const { workouts } = await runSim({ plan, behaviour: b, weeks: 4, seed: 5 });
    assert.ok(workouts.length > 0);
    assert.equal(JSON.stringify({ plan, b }), before);
  });

  test('never calls Math.random or reads the wall clock', async () => {
    const plain = await runSim({ behaviour: rich(), weeks: 4, seed: 11 });
    const guarded = await withoutAmbientNondeterminism(() => runSim({ behaviour: rich(), weeks: 4, seed: 11 }));
    assert.equal(JSON.stringify(guarded.fake.calls), JSON.stringify(plain.fake.calls));
  });

  test('gives the same history in every time zone', async () => {
    const runs = await inEachZone(() => runSim({ behaviour: rich(), weeks: 4, seed: 13 }));
    const reference = JSON.stringify(runs[0].fake.calls);
    assert.ok(runs[0].workouts.length > 0);
    runs.forEach((run, i) => assert.equal(JSON.stringify(run.fake.calls), reference, `TZ=${ZONES[i]}`));
  });

  test('logs nothing for zero weeks', async () => {
    const { result, fake } = await runSim({ weeks: 0 });
    assert.equal(result.workouts, 0);
    assert.equal(fake.logged().length, 0);
  });
});

describe('simulate: calendar and attendance', () => {
  test('with full adherence logs one workout on every training day of the window, in date order', async () => {
    const { workouts, result } = await runSim({ weeks: 4 });
    assert.deepEqual(workouts.map((w) => w.date), [
      '2026-12-07', '2026-12-09', '2026-12-11', '2026-12-14', '2026-12-16', '2026-12-18',
      '2026-12-21', '2026-12-23', '2026-12-25', '2026-12-28', '2026-12-30', '2027-01-01',
    ]);
    assert.equal(result.workouts, 12);
  });

  test('runs the active sessions in plan order across the training days, each from its bound routine', async () => {
    const { workouts } = await runSim({ weeks: 3 });
    assert.deepEqual(workouts.map((w) => w.routineId), [ROUTINE.A, ROUTINE.B, ROUTINE.C, ROUTINE.A, ROUTINE.B, ROUTINE.C, ROUTINE.A, ROUTINE.B, ROUTINE.C]);
    assert.deepEqual(workouts.map((w) => w.weekday), [1, 3, 5, 1, 3, 5, 1, 3, 5]);
  });

  test('counts weeks as 7-day blocks from a startDate that is not a Monday', async () => {
    const { workouts } = await runSim({ startDate: '2026-12-02', weeks: 2 });
    assert.deepEqual(workouts.map((w) => w.date), ['2026-12-02', '2026-12-04', '2026-12-07', '2026-12-09', '2026-12-11', '2026-12-14']);
  });

  test('trains only on the given weekdays (Tuesday and Thursday)', async () => {
    const { workouts } = await runSim({ plan: buildPlan(KG_TWO_SPEC), behaviour: behaviour({ trainingDays: [2, 4] }), startDate: '2027-01-04', weeks: 3 });
    assert.deepEqual(workouts.map((w) => w.date), ['2027-01-05', '2027-01-07', '2027-01-12', '2027-01-14', '2027-01-19', '2027-01-21']);
    assert.deepEqual(workouts.map((w) => w.routineId), [ROUTINE.A, ROUTINE.B, ROUTINE.A, ROUTINE.B, ROUTINE.A, ROUTINE.B]);
  });

  test('with trainingDays left out, trains on the days of profile.schedule.days: 1 Wed; 2 Tue, Thu; 3 Mon, Wed, Fri; 4 Mon, Tue, Thu, Fri; 5 Mon to Fri; 6 Mon to Sat; 7 every day', async () => {
    const weekdaysFor = { 1: [3], 2: [2, 4], 3: [1, 3, 5], 4: [1, 2, 4, 5], 5: [1, 2, 3, 4, 5], 6: [1, 2, 3, 4, 5, 6], 7: [1, 2, 3, 4, 5, 6, 0] };
    for (const [days, weekdays] of Object.entries(weekdaysFor)) {
      const { workouts } = await runSim({ plan: buildPlan({ ...KG_SPEC, days: Number(days) }), behaviour: scheduleDays(), weeks: 2 });
      assert.deepEqual(workouts.map((w) => w.weekday), [...weekdays, ...weekdays], `${days} days a week`);
    }
  });

  test('takes trainingDays 0 and 7 both as Sunday', async () => {
    const zero = await runSim({ behaviour: behaviour({ trainingDays: [0] }), weeks: 2 });
    const seven = await runSim({ behaviour: behaviour({ trainingDays: [7] }), weeks: 2 });
    assert.deepEqual(zero.workouts.map((w) => [w.date, w.weekday]), [['2026-12-13', 0], ['2026-12-20', 0]]);
    assert.equal(JSON.stringify(seven.fake.calls), JSON.stringify(zero.fake.calls));
  });

  test('logs nothing with adherence 0', async () => {
    const { result, fake } = await runSim({ behaviour: behaviour({ adherence: 0 }), weeks: 6 });
    assert.equal(result.workouts, 0);
    assert.equal(fake.logged().length, 0);
  });

  test('misses every session of a missed week (weeks counted from 1)', async () => {
    const { workouts, result } = await runSim({ behaviour: behaviour({ missWeeks: [2] }), weeks: 4 });
    assert.deepEqual(workouts.map((w) => w.date), [
      '2026-12-07', '2026-12-09', '2026-12-11', '2026-12-21', '2026-12-23', '2026-12-25', '2026-12-28', '2026-12-30', '2027-01-01',
    ]);
    assert.equal(result.workouts, 9);
  });

  test('attends about the adherence share of planned sessions, only on training days', async () => {
    const trainingDates = new Set();
    for (let d = dayNumber(MONDAY); d < dayNumber(MONDAY) + 140; d += 1) {
      if ([1, 3, 5].includes(new Date(d * DAY_MS).getUTCDay())) trainingDates.add(isoDate(d));
    }
    const share = async (adherence) => {
      let attended = 0;
      for (const seed of range(1, 10)) {
        const { workouts } = await runSim({ behaviour: behaviour({ adherence }), weeks: 20, seed });
        for (const w of workouts) assert.ok(trainingDates.has(w.date), `workout on ${w.date}`);
        assert.equal(new Set(workouts.map((w) => w.date)).size, workouts.length, 'one workout a day at most');
        attended += workouts.length;
      }
      return attended / (10 * 20 * 3);
    };
    const high = await share(0.7);
    const low = await share(0.3);
    assert.ok(high >= 0.6 && high <= 0.8, `adherence 0.7 attended ${high}`);
    assert.ok(low >= 0.2 && low <= 0.4, `adherence 0.3 attended ${low}`);
  });

  test('never logs a retired session', async () => {
    const { workouts } = await runSim({ plan: buildPlan(KG_RETIRED_SPEC), weeks: 4 });
    assert.equal(workouts.length, 12);
    assert.deepEqual(workouts.map((w) => w.routineId), Array.from({ length: 4 }, () => [ROUTINE.A, ROUTINE.B, ROUTINE.C]).flat());
  });

  test('leaves a workout-free stretch of at least layoffDays inside the window', async () => {
    const usual = await runSim({ weeks: 8 });
    const { workouts } = await runSim({ behaviour: behaviour({ layoffDays: 14 }), weeks: 8 });
    assert.equal(usual.workouts.length, 24);
    assert.equal(longestRestDays(usual.workouts, MONDAY, 8), 2);
    assert.ok(longestRestDays(workouts, MONDAY, 8) >= 14, `longest stretch ${longestRestDays(workouts, MONDAY, 8)} days`);
    assert.ok(workouts.length <= 18, `${workouts.length} workouts`);
  });

  test('writes ISO-8601 start and end times; each workout ends after it starts and before the next one starts', async () => {
    const { fake, workouts } = await runSim({ behaviour: behaviour({ minutesNoiseBp: 1000 }), weeks: 4 });
    assert.equal(workouts.length, 12);
    for (const types of fake.timestampTypes) assert.deepEqual(types, ['string', 'string']);
    for (const call of fake.logged()) {
      assert.match(call.startTime, ISO_INSTANT);
      assert.match(call.endTime, ISO_INSTANT);
    }
    workouts.forEach((w, i) => {
      assert.ok(w.endMs > w.startMs, `${w.date} ends after it starts`);
      assert.ok(w.endMs - w.startMs < DAY_MS);
      if (i > 0) assert.ok(workouts[i - 1].endMs < w.startMs, `${w.date} starts after the previous workout ends`);
    });
    for (const delta of fake.advances) assert.ok(delta >= 0, 'the fake clock only moves forward');
  });
});

describe('simulate: what each workout holds', () => {
  test('logs Hevy workout exercises: exercise_template_id and sets with type, weight_kg and reps', async () => {
    const { fake } = await runSim({ weeks: 1 });
    const calls = fake.logged();
    assert.equal(calls.length, 3);
    for (const call of calls) {
      assert.ok(Array.isArray(call.exercises) && call.exercises.length > 0);
      for (const exercise of call.exercises) {
        assert.equal(typeof exercise.exercise_template_id, 'string');
        assert.ok(Array.isArray(exercise.sets) && exercise.sets.length > 0);
        for (const set of exercise.sets) {
          assert.ok(SET_TYPES.includes(set.type), `set type ${set.type}`);
          assert.equal(typeof set.weight_kg, 'number');
          assert.ok(Number.isInteger(set.reps), `reps ${set.reps}`);
          if (Object.hasOwn(set, 'rpe')) assert.equal(set.rpe, null);
        }
      }
    }
  });

  test('logs each session in slot order: warm-ups first at their loads, then the prescribed working sets', async () => {
    const { workouts } = await runSim({ behaviour: behaviour({ rpe: 'all', progressPerWeekBp: 300 }), weeks: 2 });
    const expected = {
      [ROUTINE.A]: [['D04AC939', [50, 70], [100, 100, 100]], ['79D0BB3A', [], [60, 60, 60]], ['422B08F1', [], [8, 8, 8]]],
      [ROUTINE.B]: [['2B4B7310', [], [80, 80, 80]], ['7B8D84E8', [], [40, 40, 40]], ['37FCC2BB', [], [10, 10, 10]]],
      [ROUTINE.C]: [['D04AC939', [60], [100, 100, 100]], ['55E6546F', [], [60, 60, 60]], ['94B7239B', [], [22.5, 22.5, 22.5]]],
    };
    assert.equal(workouts.length, 6);
    for (const w of workouts) {
      const actual = w.exercises.map((exercise) => {
        const firstWorking = exercise.sets.findIndex((s) => s.type !== 'warmup');
        const warmups = firstWorking === -1 ? exercise.sets : exercise.sets.slice(0, firstWorking);
        const rest = exercise.sets.slice(warmups.length);
        assert.ok(rest.every((s) => s.type === 'normal'), `${exercise.templateId} working sets: ${rest.map((s) => s.type)}`);
        return [exercise.templateId, warmups.map((s) => s.weightKg), rest.map((s) => s.weightKg)];
      });
      assert.deepEqual(actual, expected[w.routineId], `${w.date}`);
    }
  });

  test('logs one top set at the top load, then the back-off sets at the back-off load the routine shows, the one the plan stores (180 kg, then 3 x 167.5 kg)', async () => {
    const typed = await runSim({ plan: buildPlan(TOP_SPEC), behaviour: behaviour({ trainingDays: [3] }), weeks: 3 });
    assert.deepEqual(typed.workouts.map((w) => w.date), ['2026-12-09', '2026-12-16', '2026-12-23']);
    for (const w of typed.workouts) {
      const deadlift = w.exercises.find((e) => e.templateId === 'C6272009');
      assert.deepEqual(deadlift.sets.map((s) => [s.type, s.weightKg]), [['normal', 180], ['normal', 167.5], ['normal', 167.5], ['normal', 167.5]]);
      const bench = w.exercises.find((e) => e.templateId === '79D0BB3A');
      assert.deepEqual(bench.sets.map((s) => s.weightKg), [60, 60, 60]);
    }
    const ticked = await runSim({ plan: buildPlan(TOP_SPEC), behaviour: behaviour({ trainingDays: [3], tickWithoutTypingRate: 1 }), weeks: 2 });
    for (const w of ticked.workouts) {
      const deadlift = w.exercises.find((e) => e.templateId === 'C6272009');
      assert.deepEqual(deadlift.sets.map((s) => [s.weightKg, s.reps]), [[180, 3], [167.5, 5], [167.5, 5], [167.5, 5]]);
    }
  });

  test('performs the back-off sets at [PRO 2.9]\'s back-off effort, RIR 2-3, not the top set\'s 1-2: at progressPerWeekBp 0 every back-off set of 167.5 kg logs 5 or 6 reps, never the 7 of RIR 1-2', async () => {
    const { workouts } = await runSim({ plan: buildPlan(TOP_SPEC), behaviour: behaviour({ trainingDays: [1, 3, 5] }), weeks: 2 });
    assert.equal(workouts.length, 6);
    // Anchored at 180 kg x 4 at RIR 1-2: e1RM 180 x (30 + 4 + 1.5 + 0.5) / 30 = 216 kg, so 6 reps to failure at 180 kg,
    // 4 (5 only at exactly RIR 1) at RIR 1-2, and 30 x 216 / 167.5 - 30 = 8.69 at 167.5 kg: 5 or 6 at RIR 2-3 (3 RIR at 5
    // reps and 2 at 6, as [PRO 2.9] means them), where RIR 1-2 would give 6 or 7.
    const backoffReps = [];
    for (const w of workouts) {
      const [top, ...backoffs] = workingSets(w.exercises.find((e) => e.templateId === 'C6272009'));
      assert.equal(top.weightKg, 180, w.date);
      assert.ok(top.reps === 4 || top.reps === 5, `${w.date}: top set x ${top.reps}`);
      assert.deepEqual(backoffs.map((s) => s.weightKg), [167.5, 167.5, 167.5], w.date);
      backoffReps.push(...backoffs.map((s) => s.reps));
    }
    assert.ok(backoffReps.every((reps) => reps === 5 || reps === 6), `back-off reps ${backoffReps}`);
    assert.deepEqual([...new Set(backoffReps)].sort(), [5, 6], `both ends of RIR 2-3 over 18 back-off sets: ${backoffReps}`);
  });

  test('with an empty top load (calibrating, so no back-off load either), the lifter types one top-set load on the grid and back-off sets at the load [PRO 2.9] derives from it; ticked, no weight and each range start', async () => {
    const plan = buildPlan(TOP_CAL_SPEC);
    const track = plan.prescription.tracks['tr-C6272009-1'];
    const typed = await runSim({ plan, behaviour: behaviour({ trainingDays: [3], progressPerWeekBp: 200 }), weeks: 3 });
    assert.equal(typed.workouts.length, 3);
    const tops = new Set();
    for (const w of typed.workouts) {
      const [deadlift] = w.exercises;
      const loads = workingSets(deadlift).map((s) => s.weightKg);
      assert.equal(loads.length, 4, w.date);
      for (const kg of loads) assert.ok(typeof kg === 'number' && kg > 0 && onGrid(BARBELL_KG, kg), `${w.date}: ${kg} kg on the bar's grid`);
      // The typed top set of 4 at RIR 1-2 moved to 5-6 at RIR 2-3: min(L, the grid floor of floor(L x 71 / 76)).
      const backoffKg = backoffLoadOf({ ...track, rx: { ...track.rx, load: Math.round(loads[0] * 100) } }) / 100;
      assert.deepEqual(loads.slice(1), [backoffKg, backoffKg, backoffKg], `${w.date}: back-off sets after a ${loads[0]} kg top set`);
      for (const s of workingSets(deadlift)) assert.ok(Number.isInteger(s.reps) && s.reps >= 0 && s.reps <= 30, `${w.date}: reps ${s.reps}`);
      tops.add(loads[0]);
    }
    assert.equal(tops.size, 1, `one top-set load for the run, not ${[...tops]}`);
    const ticked = await runSim({ plan: buildPlan(TOP_CAL_SPEC), behaviour: behaviour({ trainingDays: [3], tickWithoutTypingRate: 1 }), weeks: 1 });
    assert.deepEqual(workingSets(ticked.workouts[0].exercises[0]).map((s) => [s.weightKg, s.reps]), [[null, 3], [null, 5], [null, 5], [null, 5]]);
  });

  test('a top set plus back-off lasts its top set on 3-5 and its back-off sets on 5-6 ([GEN 2.8]; 6.6: 120 + 27 + 3 x 31.5 + 3 x 180 = 781.5 s)', async () => {
    const spec = { ...TOP_SPEC, tracks: { deadlift: TOP_SPEC.tracks.deadlift }, sessions: [{ key: 'A', slots: [{ track: 'deadlift', rest: 180 }] }] };
    const { workouts } = await runSim({ plan: buildPlan(spec), behaviour: behaviour({ trainingDays: [3] }), weeks: 1 });
    assert.equal(workouts.length, 1);
    const seconds = workouts[0].minutes * 60;
    assert.ok(Math.abs(seconds - (300 + 781.5)) <= 0.5, `${seconds} s, expected ${300 + 781.5}`);
  });

  test('passes updateRoutineValues through to logWorkout and keeps the routine structure', async () => {
    for (const value of [true, false]) {
      const { fake } = await runSim({ behaviour: behaviour({ updateRoutineValues: value }), weeks: 2 });
      const calls = fake.logged();
      assert.equal(calls.length, 6);
      for (const call of calls) {
        assert.equal(call.updateRoutineValues ?? true, value);
        assert.equal(call.structure ?? 'keep', 'keep');
      }
    }
  });

  test('performs a session bound to a routine id the fake does not know from the plan, and logs it under that id', async () => {
    const plan = buildPlan(KG_SPEC);
    const fake = makeFake({ routines: buildRoutines(plan).filter((r) => r.id !== ROUTINE.B), folders: [folderOf(plan)], templates: catalog() });
    const result = await simulate({ fake: fake.control, plan, behaviour: behaviour(), startDate: MONDAY, weeks: 1, seed: 1 });
    const workouts = fake.logged().map((call) => normalise(call, MONDAY));
    assert.equal(result.workouts, 3);
    assert.deepEqual(workouts.map((w) => w.routineId), [ROUTINE.A, ROUTINE.B, ROUTINE.C]);
    assert.deepEqual(workouts[1].exercises.map((e) => [e.templateId, e.sets.map((s) => [s.type, s.weightKg])]), [
      ['2B4B7310', [['normal', 80], ['normal', 80], ['normal', 80]]],
      ['7B8D84E8', [['normal', 40], ['normal', 40], ['normal', 40]]],
      ['37FCC2BB', [['normal', 10], ['normal', 10], ['normal', 10]]],
    ]);
  });

  test('changes nothing in the account but workouts when the behaviour schedules no edit', async () => {
    const { fake, workouts } = await runSim({ behaviour: rich(), weeks: 6, seed: 9 });
    assert.ok(workouts.length > 0);
    assert.deepEqual(fake.mutations(), []);
  });

  test('logs duration, reps-only and assisted exercises in their own fields', async () => {
    const { workouts } = await runSim({ plan: buildPlan(MIXED_SPEC), behaviour: behaviour({ trainingDays: [2] }), weeks: 3 });
    assert.deepEqual(workouts.map((w) => w.date), ['2026-12-08', '2026-12-15', '2026-12-22']);
    for (const w of workouts) {
      assert.deepEqual(w.exercises.map((e) => e.templateId), ['D04AC939', 'C6C9B8A0', 'F8356514', '2C37EC5E']);
      const [, plank, legRaise, assisted] = w.exercises;
      assert.equal(plank.sets.length, 2);
      for (const s of plank.sets) {
        assert.ok(typeof s.durationSeconds === 'number' && s.durationSeconds > 0, `plank ${JSON.stringify(s)}`);
        assert.equal(s.weightKg, null);
        assert.equal(s.reps, null);
      }
      assert.equal(workingSets(legRaise).length, 3);
      for (const s of legRaise.sets) {
        assert.equal(s.weightKg, null);
        assert.ok(Number.isInteger(s.reps) && s.reps >= 0 && s.reps <= 30, `hanging leg raise ${JSON.stringify(s)}`);
      }
      assert.deepEqual(workingSets(assisted).map((s) => s.weightKg), [15, 15, 15]);
    }
  });
});

describe('simulate: reps and progress', () => {
  const oneLift = () => buildPlan(ONE_LIFT_SPEC);

  test('logs whole reps from 0 to 30 even when the latent e1RM grows far past the load', async () => {
    for (const seed of [1, 2, 3]) {
      const { workouts } = await runSim({ plan: oneLift(), behaviour: behaviour({ progressPerWeekBp: 5000 }), weeks: 8, seed });
      const sets = allSets(workouts);
      assert.equal(sets.length, 24 * 5);
      for (const s of sets) assert.ok(Number.isInteger(s.reps) && s.reps >= 0 && s.reps <= 30, `seed ${seed}: reps ${s.reps}`);
    }
  });

  test('lets reps pass the top of the range once the latent e1RM outgrows the load', async () => {
    const { workouts } = await runSim({ plan: oneLift(), behaviour: behaviour({ progressPerWeekBp: 1000 }), weeks: 8 });
    assert.ok(allSets(workouts).some((s) => s.type === 'normal' && s.reps > 10));
  });

  test('raises reps at a fixed load as the latent e1RM grows', async () => {
    const byWeek = repsByWeek(await runMany(range(1, 20), { plan: oneLift(), behaviour: behaviour({ progressPerWeekBp: 500 }), weeks: 8 }));
    const gain = weeksMean(byWeek, [8]) - weeksMean(byWeek, [1]);
    assert.ok(gain > 1.5, `week 1 to week 8 gained ${gain} reps`);
  });

  test('keeps reps level when progressPerWeekBp is 0', async () => {
    const byWeek = repsByWeek(await runMany(range(1, 20), { plan: oneLift(), behaviour: behaviour(), weeks: 8 }));
    const drift = weeksMean(byWeek, [5, 6, 7, 8]) - weeksMean(byWeek, [1, 2, 3, 4]);
    assert.ok(Math.abs(drift) < 1.5, `reps drifted by ${drift}`);
  });

  test('is anchored at startDate so the target reps fall at the middle of the effort range: at a one-value effort (RIR 2-2) every set logs the target', async () => {
    const { workouts } = await runSim({ plan: buildPlan(EXACT_EFFORT_SPEC), behaviour: behaviour(), weeks: 2 });
    assert.equal(workouts.length, 6);
    for (const w of workouts) assert.deepEqual(workingSets(w.exercises[0]).map((s) => s.reps), [8, 8, 8], w.date);
  });

  test('re-anchors each run without strength on the plan: after weeks of growth, the next run starts at the target again', async () => {
    const plan = buildPlan(EXACT_EFFORT_SPEC);
    const fake = makeFake({ routines: buildRoutines(plan), folders: [folderOf(plan)], templates: catalog() });
    const b = behaviour({ progressPerWeekBp: 1000 });
    await simulate({ fake: fake.control, plan, behaviour: b, startDate: MONDAY, weeks: 3, seed: 1 });
    await simulate({ fake: fake.control, plan, behaviour: b, startDate: isoDate(dayNumber(MONDAY) + 21), weeks: 1, seed: 1 });
    const mondays = fake.logged().map((call) => normalise(call, MONDAY)).filter((w) => w.weekday === 1);
    assert.deepEqual(mondays.map((w) => w.week), [1, 2, 3, 4]);
    assert.deepEqual(workingSets(mondays[0].exercises[0]).map((s) => s.reps), [8, 8, 8], 'the first run\'s first day');
    assert.ok(workingSets(mondays[2].exercises[0]).every((s) => s.reps > 8), 'two weeks of 10 % growth');
    assert.deepEqual(workingSets(mondays[3].exercises[0]).map((s) => s.reps), [8, 8, 8], 'the second run\'s first day');
  });

  test('keeps one latent strength per template: with strength given, a heavy and a light track of the squat follow one e1RM, and the strength event lists it once', async () => {
    const b = behaviour({ trainingDays: [1, 4], strength: { D04AC939: { e1rmKg: 120 } } });
    const { workouts, result } = await runSim({ plan: buildPlan(TWO_TRACK_SPEC), behaviour: b, weeks: 3 });
    assert.equal(workouts.length, 6);
    for (const w of workouts) {
      const sets = workingSets(w.exercises[0]);
      const heavy = w.routineId === ROUTINE.A;
      assert.deepEqual(sets.map((s) => s.weightKg), heavy ? [100, 100, 100] : [80, 80, 80], w.date);
      // 30 x 120 / 100 - 30 = 6 reps to failure, 4 or 5 at RIR 1-2; 30 x 120 / 80 - 30 = 15, so 13 or 14.
      const allowed = heavy ? [4, 5] : [13, 14];
      assert.ok(sets.every((s) => allowed.includes(s.reps)), `${w.date} ${heavy ? 'heavy' : 'light'} day: ${sets.map((s) => s.reps)}`);
    }
    const final = result.events.at(-1);
    assert.equal(final.type, 'strength');
    assert.deepEqual(final.templates, { D04AC939: { e1rmKg: 120 } });
  });

  test('holds reps level through a stall window and grows before and after it', async () => {
    const b = behaviour({ progressPerWeekBp: 500, stallFromWeek: 3, stallWeeks: 6 });
    const byWeek = repsByWeek(await runMany(range(1, 20), { plan: oneLift(), behaviour: b, weeks: 12 }));
    const before = weeksMean(byWeek, [2]) - weeksMean(byWeek, [1]);
    const during = weeksMean(byWeek, [7, 8]) - weeksMean(byWeek, [4, 5]);
    const after = weeksMean(byWeek, [12]) - weeksMean(byWeek, [8]);
    assert.ok(before > 0.5, `week 1 to 2 gained ${before}`);
    assert.ok(Math.abs(during) < 1.5, `weeks 4-5 to 7-8 moved ${during}`);
    assert.ok(after > 1, `week 8 to 12 gained ${after}`);
  });
});

describe('simulate: RPE, ticked sets, failure and drop sets, typos', () => {
  test('logs no RPE when rpe is "none"', async () => {
    const { workouts } = await runSim({ behaviour: behaviour({ rpe: 'none', failureSetRate: 0.3, dropSetRate: 0.3, progressPerWeekBp: 200 }), weeks: 4 });
    const sets = allSets(workouts);
    assert.ok(sets.length > 0);
    assert.ok(sets.every((s) => s.rpe === null), 'every rpe is null');
  });

  test('logs an RPE from Hevy\'s eight values on every typed working set when rpe is "all"', async () => {
    const { workouts } = await runSim({ behaviour: behaviour({ rpe: 'all', progressPerWeekBp: 200 }), weeks: 4 });
    const sets = allSets(workouts);
    const normal = sets.filter((s) => s.type === 'normal');
    assert.equal(normal.length, 12 * 9);
    for (const s of normal) assert.ok(HEVY_RPE.includes(s.rpe), `rpe ${s.rpe}`);
    for (const s of sets) assert.ok(s.rpe === null || HEVY_RPE.includes(s.rpe), `rpe ${s.rpe}`);
  });

  test('logs RPE on some working sets and not on others when rpe is "some"', async () => {
    const runs = await runMany([1, 2, 3], { behaviour: behaviour({ rpe: 'some' }), weeks: 8 });
    const normal = runs.flatMap((run) => allSets(run.workouts)).filter((s) => s.type === 'normal');
    assert.ok(normal.some((s) => s.rpe === null), 'some sets without RPE');
    assert.ok(normal.some((s) => s.rpe !== null), 'some sets with RPE');
    for (const s of normal) assert.ok(s.rpe === null || HEVY_RPE.includes(s.rpe), `rpe ${s.rpe}`);
  });

  test('logs ticked-without-typing sets at the range start and the target weight, RPE null', async () => {
    const { workouts } = await runSim({ behaviour: behaviour({ rpe: 'all', tickWithoutTypingRate: 1, progressPerWeekBp: 500 }), weeks: 3 });
    assert.equal(workouts.length, 9);
    for (const w of workouts) {
      for (const exercise of w.exercises) {
        const working = exercise.sets.filter((s) => s.type !== 'warmup');
        assert.deepEqual(
          working.map((s) => [s.type, s.weightKg, s.reps, s.rpe]),
          Array.from({ length: 3 }, () => ['normal', LOAD_KG[exercise.templateId], RANGE_START[exercise.templateId], null]),
          `${w.date} ${exercise.templateId}`,
        );
      }
    }
  });

  test('ticks about the tickWithoutTypingRate share of working sets; every untyped set shows the placeholders', async () => {
    const runs = await runMany(range(1, 10), { behaviour: behaviour({ rpe: 'all', tickWithoutTypingRate: 0.5 }), weeks: 8 });
    let ticked = 0;
    let total = 0;
    for (const s of runs.flatMap((run) => allSets(run.workouts))) {
      if (s.type !== 'normal') continue;
      total += 1;
      if (s.rpe !== null) continue;
      ticked += 1;
      assert.deepEqual([s.weightKg, s.reps], [LOAD_KG[s.templateId], RANGE_START[s.templateId]], `untyped ${s.templateId} set`);
    }
    assert.ok(total > 0);
    assert.ok(ticked / total >= 0.3 && ticked / total <= 0.7, `ticked share ${ticked / total}`);
  });

  test('logs no failure or drop sets when both rates are 0', async () => {
    const runs = await runMany([1, 2, 3], { behaviour: behaviour({ rpe: 'some', tickWithoutTypingRate: 0.3, progressPerWeekBp: 300 }), weeks: 8 });
    for (const s of runs.flatMap((run) => allSets(run.workouts))) assert.ok(s.type === 'warmup' || s.type === 'normal', `set type ${s.type}`);
  });

  test('logs a failure set in every workout at failureSetRate 1, at the prescribed load', async () => {
    const { workouts } = await runSim({ behaviour: behaviour({ failureSetRate: 1 }), weeks: 3 });
    assert.equal(workouts.length, 9);
    for (const w of workouts) {
      assert.ok(w.exercises.some((e) => e.sets.some((s) => s.type === 'failure')), `${w.date} has a failure set`);
      for (const e of w.exercises) {
        for (const s of e.sets) if (s.type === 'failure') assert.equal(s.weightKg, LOAD_KG[e.templateId]);
        assert.equal(workingSets(e).length + e.sets.filter((s) => s.type === 'dropset').length, 3);
      }
    }
  });

  test('logs a drop set in every workout at dropSetRate 1, lighter than the working load', async () => {
    const { workouts } = await runSim({ behaviour: behaviour({ dropSetRate: 1 }), weeks: 3 });
    assert.equal(workouts.length, 9);
    for (const w of workouts) {
      assert.ok(w.exercises.some((e) => e.sets.some((s) => s.type === 'dropset')), `${w.date} has a drop set`);
      for (const e of w.exercises) {
        for (const s of e.sets) {
          if (s.type === 'dropset') assert.ok(s.weightKg >= 0 && s.weightKg < LOAD_KG[e.templateId], `drop set ${s.weightKg} kg on ${e.templateId}`);
        }
        assert.ok(e.sets.filter((s) => s.type !== 'warmup').length >= 3);
      }
    }
  });

  test('logs more failure and drop sets at higher rates', async () => {
    const count = async (rates, type) => {
      let n = 0;
      for (const seed of range(1, 10)) n += allSets((await runSim({ behaviour: behaviour(rates), weeks: 8, seed })).workouts).filter((s) => s.type === type).length;
      return n;
    };
    const fewFailures = await count({ failureSetRate: 0.1 }, 'failure');
    const manyFailures = await count({ failureSetRate: 0.6 }, 'failure');
    const fewDrops = await count({ dropSetRate: 0.1 }, 'dropset');
    const manyDrops = await count({ dropSetRate: 0.6 }, 'dropset');
    assert.ok(fewFailures > 0 && manyFailures > fewFailures, `failure sets ${fewFailures} then ${manyFailures}`);
    assert.ok(fewDrops > 0 && manyDrops > fewDrops, `drop sets ${fewDrops} then ${manyDrops}`);
  });

  test('logs exactly the prescribed loads at typoRate 0', async () => {
    const runs = await runMany([1, 2, 3], { behaviour: behaviour({ rpe: 'some', tickWithoutTypingRate: 0.3, failureSetRate: 0.2, progressPerWeekBp: 300 }), weeks: 6 });
    for (const s of runs.flatMap((run) => allSets(run.workouts))) {
      if (s.type === 'normal' || s.type === 'failure') assert.equal(s.weightKg, LOAD_KG[s.templateId]);
      assert.ok(Number.isInteger(s.reps) && s.reps >= 0 && s.reps <= 30, `reps ${s.reps}`);
    }
  });

  test('logs probable typos at typoRate 1: loads outside the [PRO 2.4] typo band or more than 30 reps', async () => {
    const { workouts } = await runSim({ behaviour: behaviour({ typoRate: 1 }), weeks: 4 });
    const outliers = allSets(workouts).filter((s) => {
      if (s.type !== 'normal' && s.type !== 'failure') return false;
      const ref = LOAD_KG[s.templateId];
      const high = Math.max(ref + 2 * STEP_KG[s.templateId], ref * 1.3);
      return (typeof s.weightKg === 'number' && (s.weightKg > high || s.weightKg < ref * 0.5)) || s.reps > 30;
    });
    assert.ok(outliers.length > 0, 'at least one probable typo');
  });
});

describe('simulate: pounds', () => {
  const lbPlan = () => buildPlan(LB_SPEC);

  test('stores whole-pound loads as lb / 2.20462 with poundFactor "divide"', async () => {
    const { workouts } = await runSim({ plan: lbPlan(), behaviour: behaviour({ unit: 'lb', poundFactor: 'divide' }), weeks: 2 });
    assert.equal(workouts.length, 6);
    for (const w of workouts) assert.deepEqual([...poundFactorsOf(w)], ['divide'], w.date);
  });

  test('stores whole-pound loads as lb x 0.45359237 with poundFactor "multiply"', async () => {
    const { workouts } = await runSim({ plan: lbPlan(), behaviour: behaviour({ unit: 'lb', poundFactor: 'multiply' }), weeks: 2 });
    assert.equal(workouts.length, 6);
    for (const w of workouts) assert.deepEqual([...poundFactorsOf(w)], ['multiply'], w.date);
  });

  test('alternates the two factors workout by workout with poundFactor "alternate"', async () => {
    const { workouts } = await runSim({ plan: lbPlan(), behaviour: behaviour({ unit: 'lb', poundFactor: 'alternate' }), weeks: 4 });
    assert.equal(workouts.length, 12);
    const factors = workouts.map(onePoundFactor);
    for (let i = 1; i < factors.length; i += 1) assert.notEqual(factors[i], factors[i - 1], `workouts ${i} and ${i + 1}`);
  });
});

describe('simulate: durations and the time cap', () => {
  const planWithCap = (capMin) => buildPlan({ ...KG_SPEC, capMin });

  test('gives every workout of a session the same duration when minutesNoiseBp is 0', async () => {
    const { workouts } = await runSim({ plan: planWithCap(180), behaviour: behaviour({ tickWithoutTypingRate: 1 }), weeks: 6 });
    const byRoutine = minutesByRoutine(workouts);
    assert.equal(byRoutine.size, 3);
    for (const [routineId, minutes] of byRoutine) {
      assert.equal(minutes.length, 6);
      assert.equal(new Set(minutes).size, 1, `${routineId}: ${minutes}`);
      assert.ok(minutes[0] > 0);
    }
  });

  test('varies durations with minutesNoiseBp, within half to one and a half times the noise-free duration', async () => {
    const quiet = minutesByRoutine((await runSim({ plan: planWithCap(180), behaviour: behaviour({ tickWithoutTypingRate: 1 }), weeks: 8 })).workouts);
    const noisy = minutesByRoutine((await runSim({ plan: planWithCap(180), behaviour: behaviour({ tickWithoutTypingRate: 1, minutesNoiseBp: 1000 }), weeks: 8 })).workouts);
    let varied = false;
    for (const [routineId, minutes] of noisy) {
      const reference = quiet.get(routineId)[0];
      if (new Set(minutes).size > 1) varied = true;
      for (const m of minutes) assert.ok(m >= reference * 0.5 && m <= reference * 1.5, `${routineId}: ${m} min against ${reference}`);
    }
    assert.ok(varied, 'noise changes some durations');
  });

  test('runs sessions over the time cap in overCapWeeks and within it otherwise', async () => {
    const { workouts } = await runSim({ plan: planWithCap(60), behaviour: behaviour({ overCapWeeks: [2] }), weeks: 3 });
    assert.equal(workouts.length, 9);
    for (const w of workouts) {
      if (w.week === 2) assert.ok(w.minutes > 60, `${w.date} lasted ${w.minutes} min`);
      else assert.ok(w.minutes <= 60, `${w.date} lasted ${w.minutes} min`);
    }
  });

  test('makes over-cap sessions count for recalculation\'s overCap signal: over 1.10 x the cap, at most 3 x', async () => {
    const { workouts } = await runSim({ plan: planWithCap(60), behaviour: behaviour({ overCapWeeks: [2] }), weeks: 3 });
    const overCap = workouts.filter((w) => w.week === 2);
    assert.equal(overCap.length, 3);
    for (const w of overCap) assert.ok(w.minutes > 66 && w.minutes <= 180, `${w.date} lasted ${w.minutes} min`);
  });
});

describe('simulate: pain reports', () => {
  test('reports the scheduled pain once, in its week, with its region and quality; no pain without a painReport', async () => {
    const withPain = await runSim({ behaviour: behaviour({ painReport: { week: 2, region: 'elbow', quality: 'lingering' } }), weeks: 3 });
    const mentions = withPain.result.events.filter((event) => {
      const text = JSON.stringify(event);
      return text.includes('"elbow"') && text.includes('"lingering"');
    });
    assert.deepEqual(mentions, [{ type: 'pain', week: 2, date: '2026-12-14', region: 'elbow', quality: 'lingering' }]);
    assert.equal(withPain.workouts.length, 9, 'a pain report does not stop the training');
    const without = await runSim({ weeks: 3 });
    assert.ok(without.result.events.every((event) => event.type !== 'pain' && !JSON.stringify(event).includes('"elbow"')));
  });
});

describe('preHistory', () => {
  const ownTemplates = new Map(userRoutines().map((r) => [r.id, new Set(r.exercises.map((e) => e.exercise_template_id))]));
  const anyOwnTemplate = new Set([...ownTemplates.values()].flatMap((s) => [...s]));

  test('returns {workouts, strength}: the workouts it logged and the lifter\'s final latent strength per template, and no carry', async () => {
    const { result, fake, workouts } = await runPre({ behaviour: behaviour({ trainingDays: [2, 4], adherence: 0.7 }), weeks: 6, seed: 2 });
    assert.deepEqual(Object.keys(result).sort(), ['strength', 'workouts']);
    assert.ok(Number.isInteger(result.workouts));
    assert.equal(result.workouts, fake.logged().length);
    assert.ok(result.workouts > 0);
    const { strength } = result;
    assert.ok(strength !== null && typeof strength === 'object' && !Array.isArray(strength), JSON.stringify(strength));
    const repWork = new Set();
    const timedWork = new Set();
    for (const w of workouts) {
      for (const e of w.exercises) {
        for (const s of workingSets(e)) {
          if (s.reps !== null) repWork.add(e.templateId);
          else if (s.durationSeconds !== null) timedWork.add(e.templateId);
        }
      }
    }
    assert.ok(repWork.size >= 10 && timedWork.has('C6C9B8A0'), `rep work ${[...repWork]}, timed work ${[...timedWork]}`);
    for (const id of repWork) assert.ok(strength[id]?.e1rmKg > 0 && Number.isFinite(strength[id].e1rmKg), `${id}: ${JSON.stringify(strength[id])}`);
    for (const id of timedWork) assert.ok(strength[id]?.holdSec > 0 && Number.isFinite(strength[id].holdSec), `${id}: ${JSON.stringify(strength[id])}`);
    for (const [id, entry] of Object.entries(strength)) {
      assert.ok(repWork.has(id) || timedWork.has(id), `${id} was not performed`);
      for (const key of Object.keys(entry)) assert.ok(key === 'e1rmKg' || key === 'holdSec', `${id}.${key}`);
    }
  });

  test('the strength it returns is the starting strength grown by progressPerWeekBp a week, compounded, with no growth in a lift\'s stall window', async () => {
    const strength = { D04AC939: { e1rmKg: 120 }, '79D0BB3A': { e1rmKg: 91 } };
    const b = behaviour({ trainingDays: [2, 4], progressPerWeekBp: 400, stallFromWeek: 2, stallWeeks: 2, stallTracks: ['D04AC939'], strength });
    const { result } = await runPre({ behaviour: b, weeks: 4 });
    const bench = result.strength['79D0BB3A'].e1rmKg;
    const squat = result.strength.D04AC939.e1rmKg;
    assert.ok(Math.abs(bench - 91 * 1.04 ** 4) < 1e-3, `bench ${bench}, expected 91 x 1.04^4 = ${91 * 1.04 ** 4}`);
    assert.ok(Math.abs(squat - 120 * 1.04 ** 2) < 1e-3, `squat ${squat}, expected 120 x 1.04^2 = ${120 * 1.04 ** 2}`);
  });

  test('handed to simulate as behaviour.strength, the history\'s strength carries into the plan (R-11-089): reps at each prescribed load follow it; without it the run re-anchors on the plan\'s targets', async () => {
    const pre = await runPre({ behaviour: behaviour({ trainingDays: [2, 4], strength: { D04AC939: { e1rmKg: 140 } } }), weeks: 4 });
    const { strength } = pre.result;
    assert.equal(strength.D04AC939.e1rmKg, 140);
    const plan = buildPlan(KG_SPEC);
    const effortOf = new Map(Object.values(plan.prescription.tracks).map((track) => [track.templateId, track.rx.effort]));
    const clampReps = (reps) => Math.min(30, Math.max(0, reps));
    const carried = await runSim({ plan, behaviour: behaviour({ strength }), weeks: 2 });
    let checked = 0;
    for (const w of carried.workouts) {
      for (const e of w.exercises) {
        const e1rmKg = strength[e.templateId]?.e1rmKg;
        assert.ok(e1rmKg > 0, `${e.templateId} has strength from the history`);
        const { rirMin, rirMax } = effortOf.get(e.templateId);
        for (const s of workingSets(e)) {
          const toFailure = (30 * e1rmKg) / s.weightKg - 30;
          const [lo, hi] = [clampReps(Math.floor(toFailure - rirMax)), clampReps(Math.ceil(toFailure - rirMin))];
          assert.ok(s.reps >= lo && s.reps <= hi, `${w.date} ${e.templateId} at ${s.weightKg} kg: ${s.reps} reps, e1RM ${e1rmKg} gives ${lo} to ${hi}`);
          checked += 1;
        }
      }
    }
    assert.equal(checked, 6 * 9);
    const squatReps = (run) => run.workouts.flatMap((w) => w.exercises.filter((e) => e.templateId === 'D04AC939').flatMap((e) => workingSets(e).map((s) => s.reps)));
    assert.ok(squatReps(carried).every((reps) => reps === 10 || reps === 11), `30 x 140 / 100 - 30 = 12 to failure at 100 kg: ${squatReps(carried)}`);
    const fresh = await runSim({ plan, behaviour: behaviour(), weeks: 2 });
    assert.ok(squatReps(fresh).every((reps) => reps >= 7 && reps <= 9), `re-anchored on the target of 8: ${squatReps(fresh)}`);
  });

  test('with trainingDays left out it trains Mon, Wed and Fri, performing every live routine in Hevy\'s list order, round robin (user-kg, local fake)', async () => {
    const fake = await openAccount('user-kg', '2026-11-22T08:00:00.000Z');
    try {
      const order = fake.control.snapshot().routines.map((r) => r.id);
      assert.equal(order.length, 5);
      const { control, calls } = recordingControl(fake.control);
      const result = await preHistory({ fake: control, behaviour: scheduleDays(), startDate: PRE_START, weeks: 3, seed: 5 });
      const workouts = loggedOn(calls, PRE_START);
      assert.equal(result.workouts, 9);
      assert.deepEqual(workouts.map((w) => w.date), [
        '2026-11-23', '2026-11-25', '2026-11-27', '2026-11-30', '2026-12-02', '2026-12-04', '2026-12-07', '2026-12-09', '2026-12-11',
      ]);
      assert.deepEqual(workouts.map((w) => w.routineId), range(0, 8).map((k) => order[k % order.length]));
    } finally {
      await fake.close();
    }
  });

  test('takes the body weight from the latest measurement with a weight: a reps-only lift at a given e1RM does the reps that body weight allows', async () => {
    const bodyMeasurements = [
      { id: 3, fat_percent: 18, date: '2026-11-20', created_at: '2026-11-20T07:00:00.000Z' },
      { id: 2, weight_kg: 100, date: '2026-11-15', created_at: '2026-11-15T07:00:00.000Z' },
      { id: 1, weight_kg: 60, date: '2026-10-01', created_at: '2026-10-01T07:00:00.000Z' },
    ];
    const fake = makeFake({ routines: userRoutines(), templates: catalog(), bodyMeasurements });
    const b = behaviour({ trainingDays: [2, 4], strength: { F8356514: { e1rmKg: 150 } } });
    await preHistory({ fake: fake.control, behaviour: b, startDate: PRE_START, weeks: 2, seed: 1 });
    const raises = fake.logged().map((call) => normalise(call, PRE_START))
      .flatMap((w) => w.exercises.filter((e) => e.templateId === 'F8356514').flatMap((e) => workingSets(e).map((s) => s.reps)));
    assert.equal(raises.length, 6);
    // 30 x 150 / 100 - 30 = 15 reps to failure at 100 kg, so 11 to 15 at 0 to 4 in reserve; 60 kg would allow 45.
    assert.ok(raises.every((reps) => reps >= 11 && reps <= 15), `hanging leg raises: ${raises}`);
  });

  test('leaves out edits, painReport and overCapWeeks, which belong to a plan: the same calls and result as without them', async () => {
    const plain = behaviour({ trainingDays: [2, 4], rpe: 'some', minutesNoiseBp: 1000, progressPerWeekBp: 200 });
    const withPlanFields = {
      ...plain,
      edits: [{ week: 1, op: { op: 'deleteFolder' } }, { week: 2, op: { op: 'amendWorkout' } }, { week: 2, op: { op: 'setUpdateRoutineValues', value: false } }],
      painReport: { week: 2, region: 'knee', quality: 'mild' },
      overCapWeeks: [1, 2, 3],
    };
    const without = await runPre({ behaviour: plain, weeks: 3, seed: 8 });
    const withThem = await runPre({ behaviour: withPlanFields, weeks: 3, seed: 8 });
    assert.ok(without.workouts.length > 0);
    assert.deepEqual(withThem.fake.mutations(), []);
    assert.equal(JSON.stringify(withThem.fake.calls), JSON.stringify(without.fake.calls));
    assert.deepEqual(withThem.result, without.result);
  });

  test('logs from the user\'s own routines on every training day of the window', async () => {
    const { workouts, result } = await runPre({ weeks: 3 });
    assert.deepEqual(workouts.map((w) => w.date), ['2026-11-24', '2026-11-26', '2026-12-01', '2026-12-03', '2026-12-08', '2026-12-10']);
    assert.equal(result.workouts, 6);
    for (const w of workouts) {
      assert.ok(w.routineId === null || ownTemplates.has(w.routineId), `routine ${w.routineId}`);
      const allowed = w.routineId === null ? anyOwnTemplate : ownTemplates.get(w.routineId);
      assert.ok(w.exercises.length > 0);
      for (const e of w.exercises) assert.ok(allowed.has(e.templateId), `${w.date}: ${e.templateId}`);
      for (const s of allSets([w])) {
        assert.ok(SET_TYPES.includes(s.type), `set type ${s.type}`);
        assert.ok(s.reps === null || (Number.isInteger(s.reps) && s.reps >= 0 && s.reps <= 30), `reps ${s.reps}`);
        assert.ok(s.weightKg === null || (typeof s.weightKg === 'number' && s.weightKg >= 0), `weight ${s.weightKg}`);
      }
    }
    assert.ok(workouts.some((w) => w.routineId === UPPER || w.routineId === LOWER), 'the history uses the routines');
  });

  test('is byte-identical for the same seed and differs for another seed', async () => {
    const b = () => behaviour({ trainingDays: [2, 4], adherence: 0.6, rpe: 'some', progressPerWeekBp: 200 });
    const first = await runPre({ behaviour: b(), weeks: 8, seed: 3 });
    const again = await runPre({ behaviour: b(), weeks: 8, seed: 3 });
    const other = await runPre({ behaviour: b(), weeks: 8, seed: 4 });
    assert.ok(first.workouts.length > 0);
    assert.equal(JSON.stringify(again.fake.calls), JSON.stringify(first.fake.calls));
    assert.equal(JSON.stringify(again.result), JSON.stringify(first.result));
    assert.notEqual(JSON.stringify(other.fake.calls), JSON.stringify(first.fake.calls));
  });

  test('logs nothing with adherence 0, and nothing in a missed week', async () => {
    const none = await runPre({ behaviour: behaviour({ trainingDays: [2, 4], adherence: 0 }), weeks: 4 });
    assert.equal(none.result.workouts, 0);
    assert.equal(none.fake.logged().length, 0);
    const missed = await runPre({ behaviour: behaviour({ trainingDays: [2, 4], missWeeks: [2] }), weeks: 3 });
    assert.deepEqual(missed.workouts.map((w) => w.date), ['2026-11-24', '2026-11-26', '2026-12-08', '2026-12-10']);
  });

  test('logs no RPE when rpe is "none" and changes nothing in the account but workouts', async () => {
    const { workouts, fake } = await runPre({ behaviour: behaviour({ trainingDays: [2, 4], rpe: 'none', failureSetRate: 0.3, dropSetRate: 0.3 }), weeks: 4 });
    assert.ok(workouts.length > 0);
    assert.ok(allSets(workouts).every((s) => s.rpe === null));
    assert.deepEqual(fake.mutations(), []);
  });

  test('never calls Math.random or reads the wall clock, and leaves the behaviour unchanged', async () => {
    const b = deepFreeze(behaviour({ trainingDays: [2, 4], adherence: 0.8, rpe: 'some', typoRate: 0.05, tickWithoutTypingRate: 0.2 }));
    const plain = await runPre({ behaviour: b, weeks: 4, seed: 6 });
    const guarded = await withoutAmbientNondeterminism(() => runPre({ behaviour: b, weeks: 4, seed: 6 }));
    assert.ok(plain.workouts.length > 0);
    assert.equal(JSON.stringify(guarded.fake.calls), JSON.stringify(plain.fake.calls));
  });
});

describe('with the local fake API (test/fake-hevy/server.mjs, DESIGN.md 12.1)', () => {
  let startFakeHevy;
  before(async () => {
    ({ startFakeHevy } = await import('../fake-hevy/server.mjs'));
  });

  const preBehaviour = (adherence) => behaviour({ trainingDays: [2, 4], adherence, rpe: 'some', progressPerWeekBp: 200 });
  const simBehaviour = (adherence) => behaviour({
    adherence, rpe: 'some', progressPerWeekBp: 200, tickWithoutTypingRate: 0.2, typoRate: 0.05,
    failureSetRate: 0.1, dropSetRate: 0.1, minutesNoiseBp: 1000,
  });

  async function getJson(fake, pathAndQuery) {
    const response = await fetch(new URL(pathAndQuery, fake.url), { headers: { 'api-key': fake.key } });
    assert.equal(response.status, 200, `GET ${pathAndQuery}`);
    return response.json();
  }

  async function onFake(seed, adherence) {
    const { clock } = makeClock('2026-11-22T08:00:00.000Z');
    const fake = await startFakeHevy({ seed: 'user-kg', clock });
    try {
      const countBefore = (await getJson(fake, '/v1/workouts/count')).workout_count;
      const pre = await preHistory({ fake: fake.control, behaviour: preBehaviour(adherence), startDate: PRE_START, weeks: 2, seed });
      const sim = await simulate({ fake: fake.control, plan: buildPlan(INTEGRATION_SPEC), behaviour: simBehaviour(adherence), startDate: MONDAY, weeks: 2, seed: seed + 1 });
      const countAfter = (await getJson(fake, '/v1/workouts/count')).workout_count;
      const newest = (await getJson(fake, '/v1/workouts?page=1&pageSize=10')).workouts;
      return { pre, sim, snapshot: JSON.stringify(fake.control.snapshot()), countBefore, countAfter, newest };
    } finally {
      await fake.close();
    }
  }

  test('the same seed gives byte-identical account snapshots', async () => {
    const first = await onFake(31, 0.7);
    const second = await onFake(31, 0.7);
    assert.ok(first.pre.workouts + first.sim.workouts > 0);
    assert.deepEqual(second.pre, first.pre);
    assert.deepEqual(second.sim, first.sim);
    assert.equal(second.snapshot, first.snapshot);
  });

  test('a different seed gives a different account', async () => {
    const first = await onFake(31, 0.7);
    const other = await onFake(32, 0.7);
    assert.notEqual(other.snapshot, first.snapshot);
  });

  test('every logged workout reaches the account (GET /v1/workouts/count and the newest workout)', async () => {
    const { pre, sim, countBefore, countAfter, newest } = await onFake(41, 1);
    assert.equal(pre.workouts, 4);
    assert.equal(sim.workouts, 6);
    assert.equal(countAfter - countBefore, 10);
    const lastDay = newest.filter((w) => String(w.start_time).startsWith('2026-12-18'));
    assert.equal(lastDay.length, 1, 'the last simulated training day is among the newest workouts');
    assert.ok(Object.values(USER_KG_DAY).includes(lastDay[0].routine_id), 'it was logged from a plan routine');
  });
});

describe('simulate: scheduled edits on the local fake (DESIGN.md 12.1 and 12.2, R-11-092)', () => {
  const kgPlan = () => buildPlan(KG_SPEC);
  const idOf = (run, key) => run.plan.hevy.bindings[key].routineId;
  const fromRoutine = (run, key) => run.workouts.filter((w) => w.routineId === idOf(run, key));
  const onDate = (run, date) => run.workouts.find((w) => w.date === date);
  const storedWorkout = (run, id) => run.snapshot.workouts.find((w) => w.id === id);
  const repsOf = (exercises) => exercises.map((e) => e.sets.map((s) => s.reps));

  function assertEdit(event, expected, opName) {
    assert.equal(event.type, 'edit', JSON.stringify(event));
    for (const [key, value] of Object.entries(expected)) assert.deepEqual(event[key], value, `${key} of ${JSON.stringify(event)}`);
    if (!Object.hasOwn(expected, 'skipped')) assert.equal(event.skipped, undefined, `not skipped: ${JSON.stringify(event)}`);
    assert.ok(opsNamed(event).includes(opName), `${opName} in ${JSON.stringify(event)}`);
  }

  test('a reorder changes the routine in its week, before that week\'s workouts, and later sessions follow the new order', async () => {
    const b = behaviour({
      updateRoutineValues: false,
      edits: [
        { week: 2, op: { op: 'moveExercise', session: 'A', from: 0, to: 2 } },
        { week: 9, op: { op: 'rename', session: 'B', title: 'Outside the window' } },
      ],
    });
    const run = await onAccount({ plan: kgPlan(), behaviour: b, weeks: 3, seed: 5 });
    const routine = routineIn(run.snapshot, idOf(run, 'A'));
    assert.deepEqual(templatesOf(routine.exercises), ['79D0BB3A', '422B08F1', 'D04AC939']);
    assert.deepEqual(routine.exercises[2].sets.map((s) => s.type), ['warmup', 'warmup', 'normal', 'normal', 'normal']);
    assert.deepEqual(fromRoutine(run, 'A').map((w) => [w.date, templatesOf(w.exercises)]), [
      ['2026-12-07', ['D04AC939', '79D0BB3A', '422B08F1']],
      ['2026-12-14', ['79D0BB3A', '422B08F1', 'D04AC939']],
      ['2026-12-21', ['79D0BB3A', '422B08F1', 'D04AC939']],
    ]);
    assert.equal(routine.updated_at.slice(0, 10), '2026-12-14', 'the edit happens in week 2');
    assert.ok(instantMs(routine.updated_at) < run.workouts.find((w) => w.week === 2).startMs, 'before week 2\'s first workout');
    assert.equal(routineIn(run.snapshot, idOf(run, 'B')).title, 'B - Full Body', 'an edit for week 9 does not happen in a 3-week run');
    const edits = editEvents(run.result);
    assert.equal(edits.length, 1);
    assertEdit(edits[0], { week: 2, date: '2026-12-14', session: 'A', routineId: idOf(run, 'A') }, 'moveExercise');
  });

  test('an added and a removed set, a note edit and a rename reach the routine; the user\'s note survives later workouts', async () => {
    const note = 'Knees out on the way up.';
    const ops = [
      { op: 'addSet', exercise: 1 },
      { op: 'removeSet', exercise: 2, set: 0 },
      { op: 'editNote', exercise: 0, text: note },
      { op: 'rename', title: 'C - Legs and Pull' },
    ];
    const run = await onAccount({ plan: kgPlan(), behaviour: behaviour({ edits: [{ week: 2, op: { op: 'appEdit', session: 'C', ops } }] }), weeks: 3, seed: 6 });
    const routine = routineIn(run.snapshot, idOf(run, 'C'));
    assert.equal(routine.title, 'C - Legs and Pull');
    assert.equal(routine.exercises[0].notes, note);
    assert.deepEqual(routine.exercises.map((e) => e.sets.length), [4, 4, 2]);
    assert.deepEqual(fromRoutine(run, 'C').map((w) => [w.date, w.exercises.map((e) => workingSets(e).length)]), [
      ['2026-12-11', [3, 3, 3]],
      ['2026-12-18', [3, 4, 2]],
      ['2026-12-25', [3, 4, 2]],
    ]);
    const edits = editEvents(run.result);
    assert.equal(edits.length, 1);
    for (const name of ['addSet', 'removeSet', 'editNote', 'rename']) {
      assertEdit(edits[0], { week: 2, date: '2026-12-14', session: 'C', routineId: idOf(run, 'C') }, name);
    }
  });

  test('a swap puts the new exercise in the routine (notes null, rest kept); later sessions perform it at a load the lifter picks', async () => {
    const b = behaviour({ edits: [{ week: 2, op: { op: 'swap', session: 'B', exercise: 1, templateId: SHOULDER_PRESS_DB } }] });
    const run = await onAccount({ plan: kgPlan(), behaviour: b, weeks: 3, seed: 7 });
    const routine = routineIn(run.snapshot, idOf(run, 'B'));
    assert.deepEqual(templatesOf(routine.exercises), ['2B4B7310', SHOULDER_PRESS_DB, '37FCC2BB']);
    assert.equal(routine.exercises[1].notes, null);
    assert.equal(routine.exercises[1].rest_seconds, 150);
    const fromB = fromRoutine(run, 'B');
    assert.deepEqual(fromB.map((w) => [w.date, templatesOf(w.exercises)]), [
      ['2026-12-09', ['2B4B7310', '7B8D84E8', '37FCC2BB']],
      ['2026-12-16', ['2B4B7310', SHOULDER_PRESS_DB, '37FCC2BB']],
      ['2026-12-23', ['2B4B7310', SHOULDER_PRESS_DB, '37FCC2BB']],
    ]);
    for (const w of fromB.slice(1)) {
      const swapped = workingSets(w.exercises[1]);
      assert.equal(swapped.length, 3, w.date);
      for (const s of swapped) {
        assert.ok(typeof s.weightKg === 'number' && s.weightKg > 0, `${w.date}: weight ${s.weightKg}`);
        assert.ok(Number.isInteger(s.reps) && s.reps >= 0 && s.reps <= 30, `${w.date}: reps ${s.reps}`);
      }
    }
    assert.deepEqual(
      routine.exercises[1].sets.map((s) => [s.weight_kg, s.reps]),
      fromB[2].exercises[1].sets.map((s) => [s.weightKg, s.reps]),
      'the swapped-in sets are fixed, so Hevy\'s automatic update gives them the last logged values',
    );
    const edits = editEvents(run.result);
    assert.equal(edits.length, 1);
    assertEdit(edits[0], { week: 2, date: '2026-12-14', session: 'B', routineId: idOf(run, 'B') }, 'swap');
  });

  test('"Update Routine" saves the session\'s next performed workout with structure "update" (by default one more set on its first exercise)', async () => {
    const run = await onAccount({ plan: kgPlan(), behaviour: behaviour({ edits: [{ week: 2, op: { op: 'updateRoutine', session: 'A' } }] }), weeks: 3, seed: 8 });
    assert.deepEqual(run.workouts.map((w) => w.structure), ['keep', 'keep', 'keep', 'update', 'keep', 'keep', 'keep', 'keep', 'keep']);
    const fromA = fromRoutine(run, 'A');
    const updated = fromA[1];
    assert.equal(updated.date, '2026-12-14');
    assert.deepEqual(fromA.map((w) => w.exercises.map((e) => e.sets.length)), [[5, 3, 3], [6, 3, 3], [6, 3, 3]]);
    assert.deepEqual(fromA.map((w) => workingSets(w.exercises[0]).length), [3, 4, 4]);
    const routine = routineIn(run.snapshot, idOf(run, 'A'));
    assert.deepEqual(
      routine.exercises.map((e) => [e.exercise_template_id, e.sets.map((s) => s.type)]),
      updated.exercises.map((e) => [e.templateId, e.sets.map((s) => s.type)]),
      'the routine takes the structure of the workout saved with "Update Routine"',
    );
    const edits = editEvents(run.result);
    assert.equal(edits.length, 1);
    assertEdit(edits[0], { week: 2, date: '2026-12-14', session: 'A', routineId: idOf(run, 'A'), workoutId: updated.id }, 'updateRoutine');
  });

  test('an "Update Routine" with explicit changes performs and saves the workout as changed', async () => {
    const changes = [{ op: 'moveExercise', from: 2, to: 0 }, { op: 'removeSet', exercise: 1 }, { op: 'addExercise', templateId: '6A6C31A5', sets: 2 }];
    const run = await onAccount({ plan: kgPlan(), behaviour: behaviour({ edits: [{ week: 1, op: { op: 'updateRoutine', session: 'C', changes } }] }), weeks: 2, seed: 9 });
    const fromC = fromRoutine(run, 'C');
    assert.deepEqual(fromC.map((w) => [w.date, w.structure, templatesOf(w.exercises), w.exercises.map((e) => e.sets.length)]), [
      ['2026-12-11', 'update', ['94B7239B', 'D04AC939', '55E6546F', '6A6C31A5'], [3, 3, 3, 2]],
      ['2026-12-18', 'keep', ['94B7239B', 'D04AC939', '55E6546F', '6A6C31A5'], [3, 3, 3, 2]],
    ]);
    const routine = routineIn(run.snapshot, idOf(run, 'C'));
    assert.deepEqual(templatesOf(routine.exercises), ['94B7239B', 'D04AC939', '55E6546F', '6A6C31A5']);
    const edits = editEvents(run.result);
    assert.equal(edits.length, 1);
    assertEdit(edits[0], { week: 1, date: '2026-12-11', session: 'C', workoutId: fromC[0].id, changes }, 'updateRoutine');
  });

  test('an "Update Routine" whose session is not performed in the window is reported as skipped "not-performed"', async () => {
    const b = behaviour({ missWeeks: [2], edits: [{ week: 2, op: { op: 'updateRoutine', session: 'A', changes: [{ op: 'removeExercise', exercise: 2 }] } }] });
    const run = await onAccount({ plan: kgPlan(), behaviour: b, weeks: 2, seed: 10 });
    assert.equal(run.workouts.length, 3);
    assert.ok(run.workouts.every((w) => w.structure === 'keep'));
    assert.deepEqual(templatesOf(routineIn(run.snapshot, idOf(run, 'A')).exercises), ['D04AC939', '79D0BB3A', '422B08F1']);
    const edits = editEvents(run.result);
    assert.equal(edits.length, 1);
    assertEdit(edits[0], { week: 2, session: 'A', skipped: 'not-performed' }, 'updateRoutine');
    assert.deepEqual(run.result.events.filter((e) => e.type === 'missed').map((e) => [e.date, e.reason]), [
      ['2026-12-14', 'missWeek'], ['2026-12-16', 'missWeek'], ['2026-12-18', 'missWeek'],
    ]);
    assertEventsInDateOrder(run.result.events);
  });

  test('a routine deleted in the app turns its later sessions into free workouts from the plan; a later edit of it is skipped "no-routine"', async () => {
    const b = behaviour({
      edits: [
        { week: 2, op: { op: 'deleteRoutine', session: 'B' } },
        { week: 3, op: { op: 'rename', session: 'B', title: 'B - renamed' } },
      ],
    });
    const run = await onAccount({ plan: kgPlan(), behaviour: b, weeks: 3, seed: 11 });
    const idB = idOf(run, 'B');
    assert.equal(routineIn(run.snapshot, idB), undefined);
    assert.ok(run.snapshot.deleted.routines.includes(idB));
    const bWorkouts = ['2026-12-09', '2026-12-16', '2026-12-23'].map((date) => onDate(run, date));
    assert.deepEqual(bWorkouts.map((w) => w.routineId), [idB, null, null]);
    for (const w of bWorkouts) {
      assert.deepEqual(w.exercises.map((e) => [e.templateId, workingSets(e).map((s) => s.weightKg)]), [
        ['2B4B7310', [80, 80, 80]],
        ['7B8D84E8', [40, 40, 40]],
        ['37FCC2BB', [10, 10, 10]],
      ], w.date);
    }
    const edits = editEvents(run.result);
    assert.equal(edits.length, 2);
    assertEdit(edits[0], { week: 2, date: '2026-12-14', session: 'B', routineId: idB }, 'deleteRoutine');
    assertEdit(edits[1], { week: 3, date: '2026-12-21', session: 'B', skipped: 'no-routine' }, 'rename');
  });

  test('a folder deleted in the app leaves the account without it', async () => {
    const run = await onAccount({ plan: kgPlan(), behaviour: behaviour({ edits: [{ week: 2, op: { op: 'deleteFolder' } }] }), weeks: 2, seed: 12 });
    const folderId = run.plan.hevy.folderId;
    assert.ok(!run.snapshot.folders.some((f) => f.id === folderId));
    assert.ok(run.snapshot.deleted.folders.includes(folderId));
    const edits = editEvents(run.result);
    assert.equal(edits.length, 1);
    assertEdit(edits[0], { week: 2, date: '2026-12-14', folderId }, 'deleteFolder');
  });

  test('an amended workout: by default one rep fewer on the first working set of the newest workout before the edit, or the given sets of the nth newest of a session', async () => {
    const b = behaviour({
      edits: [
        { week: 2, op: { op: 'amendWorkout' } },
        { week: 3, op: { op: 'amendWorkout', session: 'A', nth: 2, sets: [{ exercise: 1, set: 0, reps: 3 }] } },
      ],
    });
    const run = await onAccount({ plan: kgPlan(), behaviour: b, weeks: 3, seed: 13 });
    const friday = onDate(run, '2026-12-11');
    const amended = storedWorkout(run, friday.id);
    assert.equal(amended.updated_at.slice(0, 10), '2026-12-14');
    assert.ok(instantMs(amended.updated_at) > instantMs(amended.created_at));
    const expected = repsOf(friday.exercises);
    expected[0][friday.exercises[0].sets.findIndex((s) => s.type !== 'warmup')] -= 1;
    assert.deepEqual(repsOf(amended.exercises), expected);
    const monday = onDate(run, '2026-12-07');
    const second = storedWorkout(run, monday.id);
    assert.equal(second.updated_at.slice(0, 10), '2026-12-21');
    const expectedSecond = repsOf(monday.exercises);
    expectedSecond[1][0] = 3;
    assert.deepEqual(repsOf(second.exercises), expectedSecond);
    const edits = editEvents(run.result);
    assert.equal(edits.length, 2);
    assertEdit(edits[0], { week: 2, date: '2026-12-14', workoutId: friday.id }, 'amendWorkout');
    assertEdit(edits[1], { week: 3, date: '2026-12-21', workoutId: monday.id }, 'amendWorkout');
  });

  test('a deleted workout leaves the account; with no workout before the edit it is skipped "no-workout"', async () => {
    const b = behaviour({
      edits: [
        { week: 1, op: { op: 'deleteWorkout' } },
        { week: 3, op: { op: 'deleteWorkout', session: 'B' } },
      ],
    });
    const run = await onAccount({ plan: kgPlan(), behaviour: b, weeks: 3, seed: 14 });
    const target = onDate(run, '2026-12-16');
    assert.equal(target.routineId, idOf(run, 'B'));
    assert.ok(!run.snapshot.workouts.some((w) => w.id === target.id));
    const gone = run.snapshot.deleted.workouts.find((d) => d.id === target.id);
    assert.ok(gone, 'listed as deleted');
    assert.equal(gone.deleted_at.slice(0, 10), '2026-12-21');
    assert.equal(run.snapshot.workouts.length, run.workouts.length - 1);
    const edits = editEvents(run.result);
    assert.equal(edits.length, 2);
    assertEdit(edits[0], { week: 1, date: '2026-12-07', skipped: 'no-workout' }, 'deleteWorkout');
    assertEdit(edits[1], { week: 3, date: '2026-12-21', workoutId: target.id }, 'deleteWorkout');
  });

  test('setUpdateRoutineValues turns Hevy\'s automatic update off from its week on', async () => {
    const run = await onAccount({ plan: kgPlan(), behaviour: behaviour({ edits: [{ week: 2, op: { op: 'setUpdateRoutineValues', value: false } }] }), weeks: 2, seed: 15 });
    assert.deepEqual(run.workouts.map((w) => [w.week, w.updateRoutineValues]), [[1, true], [1, true], [1, true], [2, false], [2, false], [2, false]]);
    const routineA = routineIn(run.snapshot, idOf(run, 'A'));
    assert.equal(routineA.updated_at, new Date(instantMs(run.workouts[0].createdAt) + 300).toISOString(), 'untouched since the week-1 update');
    const edits = editEvents(run.result);
    assert.equal(edits.length, 1);
    assertEdit(edits[0], { week: 2, date: '2026-12-14', value: false }, 'setUpdateRoutineValues');
  });

  test('a save from hevy.com\'s editor drops the notes and the ranges; the automatic update then fills the now fixed sets', async () => {
    const run = await onAccount({ plan: kgPlan(), behaviour: behaviour({ edits: [{ week: 2, op: { op: 'webEditorSave', session: 'A' } }] }), weeks: 2, seed: 16 });
    const routine = routineIn(run.snapshot, idOf(run, 'A'));
    assert.equal(routine.notes, null);
    for (const e of routine.exercises) {
      assert.equal(e.notes, null);
      for (const s of e.sets) assert.ok(nothingRanged(s), JSON.stringify(s));
    }
    const last = fromRoutine(run, 'A').at(-1);
    assert.equal(last.date, '2026-12-14');
    assert.deepEqual(routine.exercises.map((e) => e.sets.map((s) => [s.weight_kg, s.reps])), last.exercises.map((e) => e.sets.map((s) => [s.weightKg, s.reps])));
    const edits = editEvents(run.result);
    assert.equal(edits.length, 1);
    assertEdit(edits[0], { week: 2, date: '2026-12-14', session: 'A', routineId: idOf(run, 'A'), repRangeMode: false }, 'webEditorSave');
  });

  test('a run with every kind of edit is byte-identical for the same seed and differs for another', async () => {
    const edits = [
      { week: 1, op: { op: 'deleteWorkout' } },
      { week: 2, op: { op: 'moveExercise', session: 'A', from: 0, to: 1 } },
      { week: 2, op: { op: 'appEdit', session: 'C', ops: [{ op: 'addSet', exercise: 1 }, { op: 'editNote', exercise: 0, text: 'Slow down.' }] } },
      { week: 2, op: { op: 'swap', session: 'B', exercise: 1, templateId: SHOULDER_PRESS_DB } },
      { week: 2, op: { op: 'amendWorkout' } },
      { week: 3, op: { op: 'updateRoutine', session: 'C' } },
      { week: 3, op: { op: 'setUpdateRoutineValues', value: false } },
      { week: 3, op: { op: 'deleteWorkout', session: 'A' } },
      { week: 4, op: { op: 'webEditorSave', session: 'A', repRangeMode: true } },
      { week: 4, op: { op: 'deleteRoutine', session: 'B' } },
      { week: 4, op: { op: 'deleteFolder' } },
    ];
    const b = () => behaviour({ adherence: 0.9, rpe: 'some', progressPerWeekBp: 200, tickWithoutTypingRate: 0.2, minutesNoiseBp: 500, edits });
    const first = await onAccount({ plan: kgPlan(), behaviour: b(), weeks: 4, seed: 21 });
    const again = await onAccount({ plan: kgPlan(), behaviour: b(), weeks: 4, seed: 21 });
    const other = await onAccount({ plan: kgPlan(), behaviour: b(), weeks: 4, seed: 22 });
    assert.equal(editEvents(first.result).length, edits.length);
    assertEventsInDateOrder(first.result.events);
    assertEventsInDateOrder(other.result.events);
    assert.equal(JSON.stringify(again.calls), JSON.stringify(first.calls));
    assert.equal(JSON.stringify(again.result), JSON.stringify(first.result));
    assert.equal(JSON.stringify(again.snapshot), JSON.stringify(first.snapshot));
    assert.notEqual(JSON.stringify(other.snapshot), JSON.stringify(first.snapshot));
  });
});

describe('simulate: overlays rendered on the prescription ([PRO 2.14], E10, E11)', () => {
  const E10_RENDERED = { bench: { sets: 2, load: 5500 }, squat: { sets: 2, load: 9000 }, latRaise: { sets: 2, load: 800 }, latPulldown: { sets: 2, load: 5000 } };
  const working = (w) => Object.fromEntries(w.exercises.map((e) => [e.templateId, workingSets(e)]));
  const loadsOf = (w) => Object.fromEntries(Object.entries(working(w)).map(([id, sets]) => [id, sets.map((s) => s.weightKg)]));
  const tickedOf = (w) => Object.fromEntries(Object.entries(working(w)).map(([id, sets]) => [id, sets.map((s) => [s.weightKg, s.reps, s.rpe])]));
  const assertLighterEffort = (w) => {
    for (const s of Object.values(working(w)).flat()) assert.ok(s.rpe === 6 || s.rpe === 7, `${w.date}: RPE ${s.rpe} with 3 or more reps in reserve`);
  };

  test('E10: under an easy week the lifter logs bench 2 x 55, squat 2 x 90, lateral raise 2 x 8 and lat pulldown 2 x 50, at RPE 7 or lower', async () => {
    const plan = withOverlays(E10_SPEC, { 'ov-0003': EASY_WEEK });
    const shape = buildPlan(withTracks(E10_SPEC, E10_RENDERED));
    const { workouts } = await runSim({ plan, shape, behaviour: behaviour({ trainingDays: [3], rpe: 'all' }), weeks: 2 });
    assert.equal(workouts.length, 2);
    for (const w of workouts) {
      assert.deepEqual(loadsOf(w), { '79D0BB3A': [55, 55], D04AC939: [90, 90], '422B08F1': [8, 8], '6A6C31A5': [50, 50] }, w.date);
      assertLighterEffort(w);
    }
  });

  test('E10: ticked without typing under an easy week, each set shows the rendered weight and the range start', async () => {
    const plan = withOverlays(E10_SPEC, { 'ov-0003': EASY_WEEK });
    const shape = buildPlan(withTracks(E10_SPEC, E10_RENDERED));
    const { workouts } = await runSim({ plan, shape, behaviour: behaviour({ trainingDays: [3], rpe: 'all', tickWithoutTypingRate: 1 }), weeks: 1 });
    assert.equal(workouts.length, 1);
    assert.deepEqual(tickedOf(workouts[0]), {
      '79D0BB3A': [[55, 8, null], [55, 8, null]],
      D04AC939: [[90, 6, null], [90, 6, null]],
      '422B08F1': [[8, 10, null], [8, 10, null]],
      '6A6C31A5': [[50, 8, null], [50, 8, null]],
    });
  });

  test('E10: a pain reduction on bench composes with the easy week: bench 2 x 50, floored because of the pain', async () => {
    const plan = withOverlays(E10_SPEC, { 'ov-0003': EASY_WEEK, 'ov-0004': painOn('tr-79D0BB3A-1') });
    const shape = buildPlan(withTracks(E10_SPEC, { ...E10_RENDERED, bench: { sets: 2, load: 5000 } }));
    const { workouts } = await runSim({ plan, shape, behaviour: behaviour({ trainingDays: [3], rpe: 'all' }), weeks: 2 });
    assert.equal(workouts.length, 2);
    for (const w of workouts) {
      assert.deepEqual(loadsOf(w), { '79D0BB3A': [50, 50], D04AC939: [90, 90], '422B08F1': [8, 8], '6A6C31A5': [50, 50] }, w.date);
      assertLighterEffort(w);
    }
  });

  test('E11: a pain reduction on the press logs 3 x 40 kg at RPE 7 or lower; ticked, 40 kg x 6', async () => {
    const plan = withOverlays(E11_SPEC, { 'ov-0004': painOn('tr-7B8D84E8-1') });
    const shape = buildPlan(withTracks(E11_SPEC, { ohp: { load: 4000 } }));
    const typed = await runSim({ plan, shape, behaviour: behaviour({ trainingDays: [3], rpe: 'all' }), weeks: 2 });
    assert.equal(typed.workouts.length, 2);
    for (const w of typed.workouts) {
      assert.deepEqual(loadsOf(w), { '7B8D84E8': [40, 40, 40] }, w.date);
      assertLighterEffort(w);
    }
    const ticked = await runSim({ plan, shape, behaviour: behaviour({ trainingDays: [3], rpe: 'all', tickWithoutTypingRate: 1 }), weeks: 1 });
    assert.deepEqual(tickedOf(ticked.workouts[0]), { '7B8D84E8': [[40, 6, null], [40, 6, null], [40, 6, null]] });
  });

  test('an overlay\'s effort is capped at effort.rirCap at both ends (DESIGN.md 8.1 #82): an easy week on a base of 2-3 or of 3-4 renders 4-4, so every set of the press at 35 kg is done at exactly 4 in reserve', async () => {
    // Anchored at 40 kg x 5 at the middle of the base effort: e1RM 40 x (30 + 5 + 2.5 + 0.5) / 30 = 50.67 kg on 2-3 and
    // 40 x 39 / 30 = 52 kg on 3-4. The easy week takes 40 x 0.9 = 36 kg to the nearest bar load not above 40, 35 kg, with
    // 30 x 50.67 / 35 - 30 = 13.43 and 30 x 52 / 35 - 30 = 14.57 reps to failure: 9 and 10 reps at RIR 4, RPE 6 ("4+").
    // Uncapped, 4-5 would also log 8 and 5-6 only 8 or 9.
    for (const [rir, reps] of [[[2, 3], 9], [[3, 4], 10]]) {
      const spec = withTracks(PRESS_SPEC, { ohp: { rir } });
      const plan = withOverlays(spec, { 'ov-0003': EASY_WEEK });
      const shape = buildPlan(withTracks(spec, { ohp: { sets: 2, load: 3500 } }));
      const { workouts } = await runSim({ plan, shape, behaviour: behaviour({ rpe: 'all' }), weeks: 2 });
      assert.equal(workouts.length, 6);
      for (const w of workouts) {
        assert.deepEqual(working(w)['7B8D84E8'].map((s) => [s.weightKg, s.reps, s.rpe]), [[35, reps, 6], [35, reps, 6]], `base RIR ${rir}, ${w.date}`);
      }
    }
  });

  test('a pain reduction rounds down, never toward the painful load: 65 kg x 0.8 = 52 gives 50 kg, where an easy week rounds 65 x 0.9 = 58.5 to 57.5', async () => {
    const at65 = withTracks(E11_SPEC, { ohp: { load: 6500 } });
    const pain = await runSim({
      plan: withOverlays(at65, { 'ov-0004': painOn('tr-7B8D84E8-1') }),
      shape: buildPlan(withTracks(at65, { ohp: { load: 5000 } })),
      behaviour: behaviour({ trainingDays: [3] }),
      weeks: 1,
    });
    assert.deepEqual(loadsOf(pain.workouts[0]), { '7B8D84E8': [50, 50, 50] });
    const easy = await runSim({
      plan: withOverlays(at65, { 'ov-0003': EASY_WEEK }),
      shape: buildPlan(withTracks(at65, { ohp: { sets: 2, load: 5750 } })),
      behaviour: behaviour({ trainingDays: [3] }),
      weeks: 1,
    });
    assert.deepEqual(loadsOf(easy.workouts[0]), { '7B8D84E8': [57.5, 57.5] });
  });

  test('with the routine deleted in the app, the session is performed from the rendered prescription itself (E10, E10 with pain, pain at 65 kg)', async () => {
    const fromPlan = async (spec, overlays) => {
      const plan = withOverlays(spec, overlays);
      const run = await onAccount({ plan, behaviour: behaviour({ trainingDays: [3], rpe: 'all' }), weeks: 1, prepare: (control) => control.deleteRoutine(plan.hevy.bindings.A.routineId) });
      assert.equal(run.workouts.length, 1);
      assert.equal(run.workouts[0].routineId, null);
      assertLighterEffort(run.workouts[0]);
      return loadsOf(run.workouts[0]);
    };
    assert.deepEqual(await fromPlan(E10_SPEC, { 'ov-0003': EASY_WEEK }), { '79D0BB3A': [55, 55], D04AC939: [90, 90], '422B08F1': [8, 8], '6A6C31A5': [50, 50] });
    assert.deepEqual(await fromPlan(E10_SPEC, { 'ov-0003': EASY_WEEK, 'ov-0004': painOn('tr-79D0BB3A-1') }), { '79D0BB3A': [50, 50], D04AC939: [90, 90], '422B08F1': [8, 8], '6A6C31A5': [50, 50] });
    assert.deepEqual(await fromPlan(withTracks(E11_SPEC, { ohp: { load: 6500 } }), { 'ov-0004': painOn('tr-7B8D84E8-1') }), { '7B8D84E8': [50, 50, 50] });
  });

  test('a top set plus back-off performed from the rendered prescription (routine deleted): the top set at the rendered top load, the back-off sets at the load [PRO 2.9] derives from it and at RIR 4-4 (easy week 162.5 kg, then 150 kg x 9; pain 142.5 kg, then 3 x 130 kg x 15; 2.14)', async () => {
    const fromPlan = async (overlays) => {
      const plan = withOverlays(TOP_SPEC, overlays);
      const run = await onAccount({ plan, behaviour: behaviour({ trainingDays: [3], rpe: 'all' }), weeks: 1, prepare: (control) => control.deleteRoutine(plan.hevy.bindings.A.routineId) });
      assert.equal(run.workouts.length, 1);
      assert.equal(run.workouts[0].routineId, null);
      return working(run.workouts[0]);
    };
    const assertBackoffs = (sets, { topKg, backoffKg, backoffReps }, label) => {
      assert.equal(sets[0].weightKg, topKg, `${label}: the top set first`);
      assert.ok(sets.length >= 2, `${label}: back-off sets follow the top set`);
      for (const s of sets.slice(1)) assert.deepEqual([s.weightKg, s.reps], [backoffKg, backoffReps], `${label}: a back-off set`);
      for (const s of sets) assert.ok(s.rpe === 6 || s.rpe === 7, `${label}: RPE ${s.rpe} with 3 or more reps in reserve`);
    };
    // Both overlays render the top set at RIR 3-4 on target lo = 3. Its back-off sets are done at [PRO 2.9]'s RIR 2-3 plus
    // the 2 the top effort holds above the entry's top RIR, capped at 4: 4-4. Their load is the rendered top load L moved by
    // the relation, floor(L x (60 + 2 x 3 + 3 + 4) / (60 + 5 + 6 + 4 + 4)) = floor(L x 73 / 79), floored on the bar's grid,
    // and the lifter's e1RM, anchored on the base, is 180 x 36 / 30 = 216 kg.
    // An easy week: 180 x 0.9 = 162 to the nearest grid value not above 180, 162.5 kg; floor(16250 x 73 / 79) = 15015, so
    // 150 kg, with 30 x 216 / 150 - 30 = 13.2 reps to failure, 9 at RIR 4; bench 60 x 0.9 = 54 to 55 kg.
    const easy = await fromPlan({ 'ov-0003': EASY_WEEK });
    assertBackoffs(easy.C6272009, { topKg: 162.5, backoffKg: 150, backoffReps: 9 }, 'easy week');
    assert.deepEqual(easy['79D0BB3A'].map((s) => s.weightKg), [55, 55]);
    // A pain reduction on the deadlift: 180 x 0.8 = 144 rounded down to 142.5 kg, its sets kept; floor(14250 x 73 / 79) =
    // 13167, so 130 kg, with 30 x 216 / 130 - 30 = 19.85 reps to failure, 15 at RIR 4; the bench untouched.
    const pain = await fromPlan({ 'ov-0004': painOn('tr-C6272009-1') });
    assertBackoffs(pain.C6272009, { topKg: 142.5, backoffKg: 130, backoffReps: 15 }, 'pain reduction');
    assert.equal(pain.C6272009.length, 4, 'a pain reduction keeps the top set and its three back-off sets');
    assert.deepEqual(pain['79D0BB3A'].map((s) => s.weightKg), [60, 60, 60]);
  });

  test('without an overlay the same plan logs the base prescription', async () => {
    const { workouts } = await runSim({ plan: buildPlan(E10_SPEC), behaviour: behaviour({ trainingDays: [3] }), weeks: 1 });
    assert.deepEqual(loadsOf(workouts[0]), { '79D0BB3A': [62.5, 62.5, 62.5], D04AC939: [100, 100, 100], '422B08F1': [8, 8, 8], '6A6C31A5': [55, 55, 55] });
  });
});

describe('simulate: calibrating tracks with empty loads (P1)', () => {
  const GRID_OF = { D04AC939: BARBELL_KG, '422B08F1': PRO_DB };
  const RANGE_START_OF = { D04AC939: 6, '422B08F1': 12 };

  test('the lifter types one load on the track\'s grid for every working set, keeps it for the run and ramps the warm-ups below it', async () => {
    const { workouts } = await runSim({ plan: buildPlan(CAL_SPEC), behaviour: behaviour({ trainingDays: [1, 4], progressPerWeekBp: 200 }), weeks: 2 });
    assert.equal(workouts.length, 4);
    const chosen = {};
    for (const w of workouts) {
      for (const e of w.exercises) {
        const loads = workingSets(e).map((s) => s.weightKg);
        assert.equal(loads.length, 3, `${w.date} ${e.templateId}`);
        for (const kg of loads) assert.ok(typeof kg === 'number' && onGrid(GRID_OF[e.templateId], kg), `${w.date} ${e.templateId}: ${kg} kg on the grid`);
        assert.equal(new Set(loads).size, 1, `${w.date} ${e.templateId}: one working load, not ${loads}`);
        chosen[e.templateId] ??= loads[0];
        assert.equal(loads[0], chosen[e.templateId], `${w.date} ${e.templateId} keeps ${chosen[e.templateId]} kg`);
        for (const s of workingSets(e)) assert.ok(Number.isInteger(s.reps) && s.reps >= 1 && s.reps <= 30, `${w.date} ${e.templateId}: reps ${s.reps}`);
        for (const s of e.sets.filter((set) => set.type === 'warmup')) {
          assert.ok(typeof s.weightKg === 'number' && onGrid(GRID_OF[e.templateId], s.weightKg) && s.weightKg <= loads[0], `${w.date} warm-up ${s.weightKg} kg`);
        }
      }
    }
    assert.deepEqual(Object.keys(chosen).sort(), ['422B08F1', 'D04AC939']);
  });

  test('ticked without typing, with no earlier workout of the exercise, an empty-load set logs no weight and the range start', async () => {
    const { workouts } = await runSim({ plan: buildPlan(CAL_SPEC), behaviour: behaviour({ trainingDays: [1, 4], tickWithoutTypingRate: 1 }), weeks: 1 });
    assert.equal(workouts.length, 2);
    for (const w of workouts) {
      for (const e of w.exercises) {
        assert.deepEqual(workingSets(e).map((s) => [s.weightKg, s.reps]), Array.from({ length: 3 }, () => [null, RANGE_START_OF[e.templateId]]), `${w.date} ${e.templateId}`);
      }
    }
  });

  test('ticked without typing after an earlier workout, an empty-load set shows that workout\'s weight (PLATFORM-FACTS 4.4)', async () => {
    const prepare = (control) => {
      control.clock.advance(Date.parse('2026-12-02T19:00:00.000Z') - Date.parse(control.clock.now()));
      control.logWorkout({
        routineId: null,
        startTime: '2026-12-02T17:00:00Z',
        endTime: '2026-12-02T18:00:00Z',
        exercises: [{ exercise_template_id: 'D04AC939', sets: Array.from({ length: 3 }, () => ({ type: 'normal', weight_kg: 72.5, reps: 8 })) }],
        updateRoutineValues: false,
      });
    };
    const run = await onAccount({ plan: buildPlan(CAL_SPEC), behaviour: behaviour({ trainingDays: [1, 4], tickWithoutTypingRate: 1 }), weeks: 1, prepare });
    assert.equal(run.workouts.length, 2);
    for (const w of run.workouts) {
      const [squat, raise] = w.exercises;
      assert.deepEqual(workingSets(squat).map((s) => [s.weightKg, s.reps]), [[72.5, 6], [72.5, 6], [72.5, 6]], w.date);
      assert.deepEqual(workingSets(raise).map((s) => [s.weightKg, s.reps]), [[null, 12], [null, 12], [null, 12]], w.date);
    }
  });
});

describe('simulate: a stall on one lift, and strength carried between runs', () => {
  const SQUAT_TRACK = 'tr-D04AC939-1';
  const repsOfLift = (runs, templateId) => {
    const byWeek = new Map();
    for (const run of runs) {
      for (const w of run.workouts) {
        for (const e of w.exercises) {
          if (e.templateId !== templateId) continue;
          if (!byWeek.has(w.week)) byWeek.set(w.week, []);
          byWeek.get(w.week).push(...e.sets.filter((s) => s.type === 'normal').map((s) => s.reps));
        }
      }
    }
    return byWeek;
  };

  test('stallTracks holds only the named lift in the stall window while the other lift keeps growing (R-11-090)', async () => {
    const b = behaviour({ progressPerWeekBp: 500, stallFromWeek: 3, stallWeeks: 6, stallTracks: [SQUAT_TRACK] });
    const runs = await runMany(range(1, 20), { plan: buildPlan(STALL_SPEC), behaviour: b, weeks: 12 });
    const squat = repsOfLift(runs, 'D04AC939');
    const bench = repsOfLift(runs, '79D0BB3A');
    const squatDuring = weeksMean(squat, [7, 8]) - weeksMean(squat, [4, 5]);
    const benchDuring = weeksMean(bench, [7, 8]) - weeksMean(bench, [4, 5]);
    const squatAfter = weeksMean(squat, [12]) - weeksMean(squat, [8]);
    assert.ok(Math.abs(squatDuring) < 1, `stalled squat moved ${squatDuring} reps in weeks 4-5 to 7-8`);
    assert.ok(benchDuring > 2, `bench gained ${benchDuring} reps in weeks 4-5 to 7-8`);
    assert.ok(squatAfter > 1, `squat gained ${squatAfter} reps after the window`);
  });

  test('the final strength event: each lift grows by progressPerWeekBp a week, compounded, with no growth in its stall window', async () => {
    const strength = { D04AC939: { e1rmKg: 120 }, '79D0BB3A': { e1rmKg: 91 } };
    const b = behaviour({ progressPerWeekBp: 400, stallFromWeek: 2, stallWeeks: 2, stallTracks: [SQUAT_TRACK], strength });
    const { result } = await runSim({ plan: buildPlan(STALL_SPEC), behaviour: b, weeks: 4 });
    const finals = result.events.filter((e) => e.type === 'strength');
    assert.equal(finals.length, 1);
    assert.equal(result.events.at(-1), finals[0], 'the strength event comes last');
    assert.equal(finals[0].date, '2027-01-04');
    assert.deepEqual(Object.keys(finals[0].templates).sort(), ['79D0BB3A', 'D04AC939']);
    const bench = finals[0].templates['79D0BB3A'].e1rmKg;
    const squat = finals[0].templates.D04AC939.e1rmKg;
    assert.ok(Math.abs(bench - 91 * 1.04 ** 4) < 1e-3, `bench ${bench}, expected 91 x 1.04^4 = ${91 * 1.04 ** 4}`);
    assert.ok(Math.abs(squat - 120 * 1.04 ** 2) < 1e-3, `squat ${squat}, expected 120 x 1.04^2 = ${120 * 1.04 ** 2}`);
  });

  test('two one-week runs chained through the strength event, on one account, log what one two-week run logs and end where it ends', async () => {
    const b = behaviour({ progressPerWeekBp: 300 });
    const whole = await runSim({ behaviour: b, weeks: 2, seed: 4 });
    const chained = await runChained({ behaviour: b, weeksEach: [1, 1], seed: 4 });
    const middle = chained.results[0].events.at(-1);
    assert.equal(middle.date, '2026-12-14');
    assert.equal(chained.results[0].workouts + chained.results[1].workouts, 6);
    assert.deepEqual(appCalls(chained.fake), appCalls(whole.fake), 'the same workouts, payload for payload, at the same fake times');
    const endEvent = chained.results[1].events.at(-1);
    assert.equal(endEvent.type, 'strength');
    assert.equal(endEvent.date, '2026-12-21');
    const end = whole.result.events.at(-1).templates;
    const chainedEnd = endEvent.templates;
    assert.deepEqual(Object.keys(chainedEnd).sort(), Object.keys(end).sort());
    assert.ok(Object.keys(end).length >= 7, 'every lift of the plan');
    for (const [id, { e1rmKg }] of Object.entries(end)) {
      assert.ok(Math.abs(chainedEnd[id].e1rmKg - e1rmKg) < 1e-3, `${id}: chained ${chainedEnd[id].e1rmKg}, whole ${e1rmKg}`);
      assert.ok(Math.abs(e1rmKg - middle.templates[id].e1rmKg * 1.03) < 1e-3, `${id}: one week of 300 bp from ${middle.templates[id].e1rmKg} to ${e1rmKg}`);
    }
  });
});

// DESIGN.md 13.3's persona harness simulates one week, recalculates, and simulates the next; 12.2 has the lifter perform
// each planned session on a training day, and the routine note's rule (brief §8, "missed a day? just do the next
// session") has it work through the sessions in plan order. A run chained through the final strength event is the same
// lifter carrying on, so with nothing changed between the runs it logs what one longer run with the same seed logs.
describe('simulate: weekly runs of one lifter, chained through the strength event', () => {
  const sessionOf = { [ROUTINE.A]: 'A', [ROUTINE.B]: 'B', [ROUTINE.C]: 'C' };
  const sessionsByDate = (workouts) => workouts.map((w) => [w.date, sessionOf[w.routineId] ?? w.routineId]);
  const withoutStrength = (result) => result.events.filter((e) => e.type !== 'strength');

  test('each weekly run picks up the session rotation where the last one stopped: 3 sessions on 2 days, and 2 sessions on 3 days', async () => {
    const cases = [
      {
        spec: KG_SPEC,
        trainingDays: [2, 4],
        expected: [['2026-12-08', 'A'], ['2026-12-10', 'B'], ['2026-12-15', 'C'], ['2026-12-17', 'A'], ['2026-12-22', 'B'], ['2026-12-24', 'C']],
      },
      {
        spec: KG_TWO_SPEC,
        trainingDays: [1, 3, 5],
        expected: [
          ['2026-12-07', 'A'], ['2026-12-09', 'B'], ['2026-12-11', 'A'], ['2026-12-14', 'B'], ['2026-12-16', 'A'], ['2026-12-18', 'B'],
          ['2026-12-21', 'A'], ['2026-12-23', 'B'], ['2026-12-25', 'A'],
        ],
      },
    ];
    for (const { spec, trainingDays, expected } of cases) {
      const label = `${spec.sessions.length} sessions on weekdays ${trainingDays}`;
      const b = behaviour({ trainingDays, progressPerWeekBp: 300, rpe: 'some', minutesNoiseBp: 1000 });
      const whole = await runSim({ plan: buildPlan(spec), behaviour: b, weeks: 3, seed: 17 });
      const chained = await runChained({ plan: buildPlan(spec), behaviour: b, weeksEach: [1, 1, 1], seed: 17 });
      assert.deepEqual(sessionsByDate(whole.workouts), expected, `${label}: one three-week run`);
      assert.deepEqual(sessionsByDate(chained.workouts), expected, `${label}: three one-week runs`);
      assert.deepEqual(appCalls(chained.fake), appCalls(whole.fake), `${label}: the same workouts, payload for payload`);
      assert.deepEqual(chainedEvents(chained.results, [1, 1, 1]), withoutStrength(whole.result), `${label}: the same events`);
    }
  });

  test('"alternate" pounds keep alternating across each run boundary, as in one run (3 workouts a week, so a restart would repeat a factor)', async () => {
    const b = behaviour({ unit: 'lb', poundFactor: 'alternate', progressPerWeekBp: 200 });
    const whole = await runSim({ plan: buildPlan(LB_SPEC), behaviour: b, weeks: 3, seed: 2 });
    const chained = await runChained({ plan: buildPlan(LB_SPEC), behaviour: b, weeksEach: [1, 1, 1], seed: 2 });
    assert.equal(chained.workouts.length, 9);
    const factors = chained.workouts.map(onePoundFactor);
    for (let i = 1; i < factors.length; i += 1) {
      assert.notEqual(factors[i], factors[i - 1], `workouts ${i} (${chained.workouts[i - 1].date}) and ${i + 1} (${chained.workouts[i].date})`);
    }
    assert.deepEqual(factors, whole.workouts.map(onePoundFactor));
    assert.deepEqual(appCalls(chained.fake), appCalls(whole.fake), 'the same workouts, payload for payload');
  });

  test('on the local fake, with Hevy\'s automatic update copying the lifter\'s own values back, three weekly runs of a varied lifter make the calls one three-week run makes and leave the same account', async () => {
    const b = behaviour({
      adherence: 0.8, progressPerWeekBp: 300, rpe: 'some', tickWithoutTypingRate: 0.2, typoRate: 0.05,
      failureSetRate: 0.1, dropSetRate: 0.1, minutesNoiseBp: 1000, rangedExempt: false,
    });
    const whole = await onAccount({ plan: buildPlan(KG_SPEC), behaviour: b, weeks: 3, seed: 23 });
    const chained = await onAccountChained({ plan: buildPlan(KG_SPEC), behaviour: b, weeksEach: [1, 1, 1], seed: 23 });
    assert.ok(whole.workouts.length >= 5, `${whole.workouts.length} workouts`);
    const copiedBack = whole.snapshot.routines.filter((r) => r.folder_id === whole.plan.hevy.folderId).flatMap((r) => r.exercises.flatMap((e) => e.sets));
    assert.ok(copiedBack.some((s) => s.reps !== null && nothingRanged(s)), 'Hevy\'s automatic update wrote logged values into the routines, clearing their ranges');
    assert.equal(chained.results.reduce((n, r) => n + r.workouts, 0), whole.result.workouts);
    assert.deepEqual(chained.calls, whole.calls, 'every app-side call: payloads, fake times and what the fake returned');
    assert.equal(JSON.stringify(chained.snapshot), JSON.stringify(whole.snapshot), 'the same account afterwards');
    assert.deepEqual(chainedEvents(chained.results, [1, 1, 1]), withoutStrength(whole.result), 'the same events');
    const last = chained.results.at(-1).events.at(-1);
    const end = whole.result.events.at(-1);
    assert.equal(last.date, end.date);
    assert.deepEqual(Object.keys(last.templates).sort(), Object.keys(end.templates).sort());
    for (const [id, strength] of Object.entries(end.templates)) {
      for (const [key, value] of Object.entries(strength)) {
        assert.ok(Math.abs(last.templates[id][key] - value) < 1e-3, `${id} ${key}: chained ${last.templates[id][key]}, whole ${value}`);
      }
    }
    assert.deepEqual(last.carry, end.carry, 'the same lifter state to carry on with');
  });
});

describe('simulate: what the events report', () => {
  const SESSION_OF = { [ROUTINE.A]: 'A', [ROUTINE.B]: 'B', [ROUTINE.C]: 'C' };
  const ofType = (result, type) => result.events.filter((e) => e.type === type);
  const trainingDates = (startDate, weeks, weekdays) => range(0, 7 * weeks - 1)
    .map((offset) => dayNumber(startDate) + offset)
    .filter((day) => weekdays.includes(new Date(day * DAY_MS).getUTCDay()))
    .map(isoDate);

  test('one workout event per logged workout: week, date, session, routine, workout id, times, minutes, overCap, ticked, structure; all events in date order', async () => {
    const b = behaviour({ rpe: 'all', overCapWeeks: [2], tickWithoutTypingRate: 0.5, minutesNoiseBp: 1000, missWeeks: [3], painReport: { week: 2, region: 'knee', quality: 'mild' } });
    const { result, workouts } = await runSim({ plan: buildPlan({ ...KG_SPEC, capMin: 60 }), behaviour: b, weeks: 4, seed: 3 });
    const events = ofType(result, 'workout');
    assert.equal(events.length, workouts.length);
    assert.equal(result.workouts, workouts.length);
    events.forEach((event, i) => {
      const w = workouts[i];
      assert.deepEqual([event.week, event.date, event.routineId, event.session], [w.week, w.date, w.routineId, SESSION_OF[w.routineId]]);
      assert.equal(event.workoutId, `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`);
      assert.deepEqual([instantMs(event.startTime), instantMs(event.endTime)], [w.startMs, w.endMs]);
      assert.ok(Math.abs(event.minutes - w.minutes) < 0.01, `${event.minutes} and ${w.minutes} min`);
      assert.equal(event.overCap, w.week === 2);
      assert.equal(event.overCap, w.minutes > 60, `${w.date}: ${w.minutes} min`);
      assert.equal(event.ticked, w.exercises.every((e) => workingSets(e).every((s) => s.rpe === null)), w.date);
      assert.equal(event.structure, 'keep');
    });
    assert.ok(events.some((e) => e.ticked) && events.some((e) => !e.ticked));
    assertEventsInDateOrder(result.events);
  });

  test('a missed week gives one "missed" event per training day of it, with reason "missWeek"', async () => {
    const { result } = await runSim({ behaviour: behaviour({ missWeeks: [2] }), weeks: 3 });
    const missed = ofType(result, 'missed');
    assert.deepEqual(missed.map((e) => [e.week, e.date, e.reason]), [[2, '2026-12-14', 'missWeek'], [2, '2026-12-16', 'missWeek'], [2, '2026-12-18', 'missWeek']]);
    for (const e of missed) {
      assert.ok(['A', 'B', 'C'].includes(e.session), e.session);
      assert.equal(e.routineId, ROUTINE[e.session]);
    }
  });

  test('sessions missed by adherence carry reason "adherence"; workouts and missed events cover each training day once', async () => {
    const { result, workouts } = await runSim({ behaviour: behaviour({ adherence: 0.5 }), weeks: 6, seed: 2 });
    const missed = ofType(result, 'missed');
    assert.ok(missed.length > 0 && workouts.length > 0);
    assert.ok(missed.every((e) => e.reason === 'adherence'), JSON.stringify(missed));
    assert.deepEqual([...workouts.map((w) => w.date), ...missed.map((e) => e.date)].sort(), trainingDates(MONDAY, 6, [1, 3, 5]));
  });

  test('a layoff from layoffFromWeek: one "layoff" event (from, to, days), its training days missed with reason "layoff", training after it', async () => {
    const { result, workouts } = await runSim({ behaviour: behaviour({ layoffDays: 10, layoffFromWeek: 2 }), weeks: 4 });
    assert.deepEqual(ofType(result, 'layoff').map(({ type, ...rest }) => rest), [{ from: '2026-12-14', to: '2026-12-23', days: 10 }]);
    assert.deepEqual(ofType(result, 'missed').map((e) => [e.week, e.date, e.reason]), [
      [2, '2026-12-14', 'layoff'], [2, '2026-12-16', 'layoff'], [2, '2026-12-18', 'layoff'], [3, '2026-12-21', 'layoff'], [3, '2026-12-23', 'layoff'],
    ]);
    assert.deepEqual(workouts.map((w) => w.date), ['2026-12-07', '2026-12-09', '2026-12-11', '2026-12-25', '2026-12-28', '2026-12-30', '2027-01-01']);
  });
});

describe('simulate: durations from the time model ([GEN 2.8] and its hand-checked items in [GEN 6.6])', () => {
  const GENERAL = 300;
  const BENCH = 120 + 3 * (15 + 3 * 8) + 2 * 150;
  const LATERAL_RAISE = 60 + 3 * (15 + 3 * 16) + 2 * 75;
  const CURL = 60 + 3 * (15 + 3 * 12.5) + 2 * 90;
  const SPLIT_SQUAT = 60 + 3 * (15 + 3 * 8) + 2 * 150;
  const SPLIT_SQUAT_UNILATERAL = 60 + 3 * (15 + 3 * 8 * 2 + 10) + 2 * 150;
  const PLANK = 60 + 2 * (45 + 15) + 1 * 60;
  const ROUND_REST = 60;
  const PAIR = 60 + 60 + 3 * (15 + 3 * 16 + 15) + 3 * (15 + 3 * 12.5) + 2 * ROUND_REST;

  const secondsOf = async (spec) => {
    const { workouts } = await runSim({ plan: buildPlan(spec), behaviour: behaviour({ trainingDays: [3] }), weeks: 1 });
    assert.equal(workouts.length, 1);
    return workouts[0].minutes * 60;
  };

  test('the hand-checked items agree with [GEN 6.6]', () => {
    assert.deepEqual([BENCH, LATERAL_RAISE, CURL, SPLIT_SQUAT_UNILATERAL, PAIR, LATERAL_RAISE + CURL - PAIR], [537, 399, 397.5, 579, 631.5, 165]);
  });

  test('a straight session lasts 300 s plus single(x) of each exercise, the unilateral split squat counting both sides', async () => {
    const bilateral = await secondsOf(timeSpec({ unilateral: false, superset: false }));
    const unilateral = await secondsOf(timeSpec({ unilateral: true, superset: false }));
    const expectedBilateral = GENERAL + BENCH + LATERAL_RAISE + CURL + SPLIT_SQUAT + PLANK;
    const expectedUnilateral = GENERAL + BENCH + LATERAL_RAISE + CURL + SPLIT_SQUAT_UNILATERAL + PLANK;
    assert.ok(Math.abs(bilateral - expectedBilateral) <= 0.5, `${bilateral} s, expected ${expectedBilateral}`);
    assert.ok(Math.abs(unilateral - expectedUnilateral) <= 0.5, `${unilateral} s, expected ${expectedUnilateral}`);
  });

  test('a superset pair lasts pair(a, b) with the snapped round rest: lateral raise and curl save 165 s', async () => {
    const paired = await secondsOf(timeSpec({ unilateral: true, superset: true }));
    const expected = GENERAL + BENCH + PAIR + SPLIT_SQUAT_UNILATERAL + PLANK;
    assert.ok(Math.abs(paired - expected) <= 0.5, `${paired} s, expected ${expected}`);
  });

  test('a pair the user formed in the app (supersetSource and restSource "user") is performed and timed as the plan\'s own pair: the same calls (C2-NEW-4)', async () => {
    const run = (source) => runSim({
      plan: buildPlan(timeSpec({ unilateral: true, superset: true, source })),
      behaviour: behaviour({ trainingDays: [3], rpe: 'some', minutesNoiseBp: 1000, progressPerWeekBp: 200 }),
      weeks: 3,
      seed: 4,
    });
    const plans = await run('plan');
    const users = await run('user');
    assert.equal(plans.workouts.length, 3);
    assert.equal(JSON.stringify(users.fake.calls), JSON.stringify(plans.fake.calls));
    const quiet = await secondsOf(timeSpec({ unilateral: true, superset: true, source: 'user' }));
    const expected = GENERAL + BENCH + PAIR + SPLIT_SQUAT_UNILATERAL + PLANK;
    assert.ok(Math.abs(quiet - expected) <= 0.5, `${quiet} s, expected ${expected}`);
  });

  test('a pair laid out as [GEN 2.10] lays it out (0 s on the first member, the round rest on the last) rests that timer between rounds, as 4.10\'s pairSec times it', async () => {
    const laidOut = await secondsOf(timeSpec({ unilateral: true, superset: true, rests: [0, 90] }));
    const pairOn90 = 60 + 60 + 3 * (15 + 3 * 16 + 15) + 3 * (15 + 3 * 12.5) + 2 * 90;
    assert.equal(pairOn90, 691.5);
    const expected = GENERAL + BENCH + pairOn90 + SPLIT_SQUAT_UNILATERAL + PLANK;
    assert.ok(Math.abs(laidOut - expected) <= 0.5, `${laidOut} s, expected ${expected}`);
  });

  test('a superset group of three is timed as straight sets (12.2, unlike 4.10\'s sessionSec; DESIGN.md 8.1 #118)', async () => {
    const grouped = await secondsOf(timeSpec({ unilateral: true, superset: true, members: 3, source: 'user' }));
    const expected = GENERAL + BENCH + LATERAL_RAISE + CURL + SPLIT_SQUAT_UNILATERAL + PLANK;
    assert.ok(Math.abs(grouped - expected) <= 0.5, `${grouped} s, expected ${expected} (straight sets)`);
  });

  test('with the routine deleted in the app, a pair the plan records (the user\'s, supersetSource "user") is performed from the plan as a pair: superset_id from supersetGroup, timed by pair(a, b)', async () => {
    const plan = buildPlan(timeSpec({ unilateral: true, superset: true, source: 'user' }));
    const run = await onAccount({ plan, behaviour: behaviour({ trainingDays: [3] }), weeks: 1, prepare: (control) => control.deleteRoutine(plan.hevy.bindings.A.routineId) });
    assert.equal(run.workouts.length, 1);
    assert.equal(run.workouts[0].routineId, null);
    const [input] = run.calls.find((c) => c.op === 'logWorkout').args;
    assert.deepEqual(input.exercises.map((e) => [e.exercise_template_id, e.superset_id ?? null]), [
      ['79D0BB3A', null], ['422B08F1', 0], ['37FCC2BB', 0], ['B5D3A742', null], ['C6C9B8A0', null],
    ]);
    const seconds = run.workouts[0].minutes * 60;
    const expected = GENERAL + BENCH + PAIR + SPLIT_SQUAT_UNILATERAL + PLANK;
    assert.ok(Math.abs(seconds - expected) <= 0.5, `${seconds} s, expected ${expected}`);
  });

  test('a carry by distance works its metres at time.carrySecPerMetre, 1 s a metre, plus 15 s a set ([GEN 2.8], 6.6): 3 x 40 m lasts 60 s longer than 3 x 20 m', async () => {
    const long = await secondsOf(withTracks(LOADED_SPEC, { carry: { distanceM: 40 } }));
    const short = await secondsOf(withTracks(LOADED_SPEC, { carry: { distanceM: 20 } }));
    assert.ok(Math.abs(long - short - 3 * 20 * 1) <= 1, `40 m: ${long} s, 20 m: ${short} s; expected 60 s apart`);
  });

  test('each exercise\'s transition is its database entry\'s setup, not a guess from Hevy\'s equipment: session C lasts 1729.5 s with the barbell row\'s medium and the machine pushdown\'s low, not the 1789.5 s of high and medium', async () => {
    assert.deepEqual(['barbell_back_squat', 'barbell_bent_over_row', 'rope_pushdown'].map(databaseSetup), ['high', 'medium', 'low'], 'the database\'s setups');
    assert.deepEqual(['D04AC939', '55E6546F', '94B7239B'].map(equipmentOf), ['barbell', 'barbell', 'machine'], 'Hevy\'s equipment');
    const { workouts } = await runSim({ plan: buildPlan(SESSION_C_SPEC), behaviour: behaviour({ trainingDays: [3] }), weeks: 1 });
    assert.equal(workouts.length, 1);
    // Squat 3 x 6-10 after one warm-up, rest 150; row 3 x 8-12, rest 120; pushdown 3 x 10-15, rest 60.
    const squat = 120 + 90 + 3 * (15 + 3 * 8) + 2 * 150;
    const row = 90 + 3 * (15 + 3 * 10) + 2 * 120;
    const pushdown = 60 + 3 * (15 + 3 * 12.5) + 2 * 60;
    const expected = GENERAL + squat + row + pushdown;
    assert.equal(expected, 1729.5);
    const seconds = loggedSeconds(workouts[0]);
    assert.ok(Math.abs(seconds - expected) <= 0.5, `${seconds} s, expected ${expected}`);
  });

  test('an exercise outside the database is timed by a guess from Hevy\'s equipment (a custom barbell lift 120 s, a custom dumbbell lift 60 s); one the database has keeps its entry\'s setup though the plan does not prescribe it (a rope pushdown added in the app, 60 s, not a machine\'s 90 s)', async () => {
    const plan = buildPlan(BENCH_SPEC);
    const added = (templateId) => ({
      index: 1, title: 'Added in the app', notes: null, exercise_template_id: templateId, superset_id: null, rest_seconds: 90,
      sets: [0, 1].map((index) => ({ index, type: 'normal', weight_kg: 20, reps: null, distance_meters: null, duration_seconds: null, custom_metric: null, rep_range: { start: 8, end: 12 } })),
    });
    const secondsWith = async (templateId, templates = []) => {
      const [routine] = buildRoutines(plan);
      routine.exercises.push(added(templateId));
      const fake = makeFake({ routines: [routine], folders: [folderOf(plan)], templates: [...catalog(), ...templates] });
      await simulate({ fake: fake.control, plan, behaviour: behaviour({ trainingDays: [3] }), startDate: MONDAY, weeks: 1, seed: 1 });
      const workouts = fake.logged().map((call) => normalise(call, MONDAY));
      assert.equal(workouts.length, 1);
      assert.deepEqual(workouts[0].exercises.map((e) => e.templateId), ['79D0BB3A', templateId]);
      return loggedSeconds(workouts[0]);
    };
    const custom = (equipment, n) => ({
      id: `c0ffee00-0000-4000-8000-00000000000${n}`, title: `My ${equipment} lift`, type: 'weight_reps',
      primary_muscle_group: 'upper_back', secondary_muscle_groups: [], equipment, is_custom: true, thumbnail_url: null,
    });
    // Bench 3 x 8-12 at rest 120 (setup high), then the added exercise's transition and 2 x 8-12 at rest 90.
    const base = GENERAL + 120 + 3 * (15 + 3 * 10) + 2 * 120 + 2 * (15 + 3 * 10) + 90;
    const barbell = custom('barbell', 1);
    const dumbbell = custom('dumbbell', 2);
    assert.equal(await secondsWith(barbell.id, [barbell]), base + 120, 'a custom barbell lift');
    assert.equal(await secondsWith(dumbbell.id, [dumbbell]), base + 60, 'a custom dumbbell lift');
    assert.deepEqual([databaseSetup('rope_pushdown'), equipmentOf('94B7239B')], ['low', 'machine']);
    assert.equal(await secondsWith('94B7239B'), base + 60, 'the rope pushdown, a database entry outside the plan');
  });
});

describe('simulate: weighted bodyweight and carries (PLATFORM-FACTS H-EX-2)', () => {
  const nothing = (value) => value === null || value === undefined;

  test('a weighted dip logs its added load and reps; a farmers walk logs weight and distance', async () => {
    const { fake } = await runSim({ plan: buildPlan(LOADED_SPEC), behaviour: behaviour({ trainingDays: [3] }), weeks: 2 });
    const calls = fake.logged();
    assert.equal(calls.length, 2);
    for (const call of calls) {
      assert.deepEqual(templatesOf(call.exercises), ['29472BE1', '50C613D0']);
      const [dip, walk] = call.exercises;
      const dipWork = dip.sets.filter((s) => s.type === 'normal' || s.type === 'failure');
      assert.equal(dipWork.length, 3);
      for (const s of dipWork) {
        assert.equal(s.weight_kg, 10);
        assert.ok(Number.isInteger(s.reps) && s.reps >= 0 && s.reps <= 30, `dip reps ${s.reps}`);
        assert.ok(nothing(s.distance_meters) && nothing(s.duration_seconds), JSON.stringify(s));
      }
      assert.equal(walk.sets.length, 3);
      for (const s of walk.sets) {
        assert.deepEqual([s.type, s.weight_kg, s.distance_meters], ['normal', 24, 40]);
        assert.ok(nothing(s.reps) && nothing(s.duration_seconds), JSON.stringify(s));
      }
    }
  });

  test('ticked without typing, the dip shows 10 kg and the range start, the walk 24 kg over 40 m', async () => {
    const { fake } = await runSim({ plan: buildPlan(LOADED_SPEC), behaviour: behaviour({ trainingDays: [3], tickWithoutTypingRate: 1 }), weeks: 1 });
    const [call] = fake.logged();
    const [dip, walk] = call.exercises;
    assert.deepEqual(dip.sets.map((s) => [s.type, s.weight_kg, s.reps]), [['normal', 10, 6], ['normal', 10, 6], ['normal', 10, 6]]);
    assert.deepEqual(walk.sets.map((s) => [s.type, s.weight_kg, s.distance_meters]), [['normal', 24, 40], ['normal', 24, 40], ['normal', 24, 40]]);
  });
});

describe('simulate: rangedExempt', () => {
  const rangeView = (sets) => sets.map(({ type, weight_kg: weightKg, reps, rep_range: repRange }) => ({ type, weightKg, reps, repRange: repRange ?? null }));

  test('rangedExempt false reaches logWorkout, and Hevy\'s automatic update then overwrites the ranged sets and clears their ranges (H-APP-9)', async () => {
    const run = await onAccount({ plan: buildPlan(KG_SPEC), behaviour: behaviour({ rangedExempt: false }), weeks: 1, seed: 3 });
    assert.equal(run.workouts.length, 3);
    assert.ok(run.workouts.every((w) => w.rangedExempt === false));
    const routine = routineIn(run.snapshot, run.plan.hevy.bindings.A.routineId);
    const monday = run.workouts.find((w) => w.date === '2026-12-07');
    for (const e of routine.exercises) for (const s of e.sets) assert.ok(nothingRanged(s), JSON.stringify(s));
    assert.deepEqual(routine.exercises.map((e) => e.sets.map((s) => [s.weight_kg, s.reps])), monday.exercises.map((e) => e.sets.map((s) => [s.weightKg, s.reps])));
  });

  test('rangedExempt true (the default) leaves the ranged sets as the plan saved them', async () => {
    const run = await onAccount({ plan: buildPlan(KG_SPEC), behaviour: behaviour(), weeks: 1, seed: 3 });
    assert.ok(run.workouts.every((w) => w.rangedExempt === true));
    const { plan } = run;
    for (const session of plan.prescription.sessions) {
      const routine = routineIn(run.snapshot, plan.hevy.bindings[session.key].routineId);
      assert.deepEqual(
        routine.exercises.map((e) => rangeView(e.sets)),
        session.slots.map((slot) => rangeView(routineSets(slot, plan.prescription.tracks[slot.trackId]))),
        session.key,
      );
    }
  });

});

// A slot's extraRir records the injury reserve that G5 already added to its track's effort ([GEN 2.7]; C2 checks it
// there), and the note shows that effort, so the lifter works at it as it stands and the record changes nothing.
describe('simulate: an injured slot\'s reserve is already in its track\'s effort ([GEN 2.7], C2, [PRO 2.9], [PRO 2.14])', () => {
  const sameRun = (run, plain) => {
    assert.equal(JSON.stringify(run.fake.calls), JSON.stringify(plain.fake.calls), 'every call to the fake');
    assert.equal(JSON.stringify(run.result), JSON.stringify(plain.result), 'the result');
  };

  test('straight sets: the bench press at 2-3, its slots\' extraRir 1 inside it, logs the target 9 at 60 kg at the middle of the effort, RPE 7, in both sessions; every call, the calibrating pulldown\'s, equals the same plan\'s with extraRir 0', async () => {
    // Anchored at 60 kg x 9 at the middle of 2-3: e1RM 60 x (30 + 9 + 2.5 + 0.5) / 30 = 84 kg, 12 reps to failure at
    // 60 kg, so 9 reps (10 only at exactly RIR 2) with 3 left, RPE 7. The reserve added again, 3-4, would log 8 at RPE 6.
    const b = behaviour({ rpe: 'all' });
    const run = await runSim({ plan: buildPlan(INJURED_SPEC), behaviour: b, weeks: 2 });
    const plain = await runSim({ plan: buildPlan(withoutReserveRecord(INJURED_SPEC)), behaviour: b, weeks: 2 });
    assert.equal(run.workouts.length, 6);
    const bench = run.workouts.flatMap((w) => workingSets(w.exercises.find((e) => e.templateId === '79D0BB3A')).map((s) => [s.weightKg, s.reps, s.rpe]));
    assert.deepEqual(bench, Array.from({ length: 18 }, () => [60, 9, 7]));
    const pulldown = run.workouts.filter((w) => w.routineId === ROUTINE.B).flatMap((w) => workingSets(w.exercises.find((e) => e.templateId === '6A6C31A5')));
    assert.equal(pulldown.length, 9);
    for (const s of pulldown) assert.ok(onGrid(PRO_STACK, s.weightKg) && Number.isInteger(s.reps), JSON.stringify(s));
    sameRun(run, plain);
  });

  test('a top set plus back-off: the deadlift\'s top set at 2-3 and its back-off sets at [PRO 2.9]\'s 3-4, the reserve inside both, log 180 kg x 4 at RPE 7 and 167.5 kg x 5 or 6, never the x 4 of RIR 4-5 past effort.rirCap; every call equals the same plan\'s with extraRir 0', async () => {
    // Anchored at 180 kg x 4 at the middle of 2-3: e1RM 180 x (30 + 4 + 2.5 + 0.5) / 30 = 222 kg, 7 reps to failure at
    // 180 kg (4 at RIR 2-3, 5 only at exactly 2) and 30 x 222 / 167.5 - 30 = 9.76 at 167.5 kg: 5 or 6 at RIR 3-4, RPE 6.
    // The reserve added again would log the top set x 3 and the back-off sets x 4 or 5.
    const b = behaviour({ rpe: 'all' });
    const run = await runSim({ plan: buildPlan(INJURED_TOP_SPEC), behaviour: b, weeks: 2 });
    const plain = await runSim({ plan: buildPlan(withoutReserveRecord(INJURED_TOP_SPEC)), behaviour: b, weeks: 2 });
    assert.equal(run.workouts.length, 6);
    const backoffReps = [];
    for (const w of run.workouts) {
      const [top, ...backoffs] = workingSets(w.exercises.find((e) => e.templateId === 'C6272009'));
      assert.deepEqual([top.weightKg, top.reps, top.rpe], [180, 4, 7], w.date);
      assert.deepEqual(backoffs.map((s) => [s.weightKg, s.rpe]), [[167.5, 6], [167.5, 6], [167.5, 6]], w.date);
      backoffReps.push(...backoffs.map((s) => s.reps));
    }
    assert.ok(backoffReps.every((reps) => reps === 5 || reps === 6), `back-off reps ${backoffReps}`);
    assert.deepEqual([...new Set(backoffReps)].sort(), [5, 6], `both ends of RIR 3-4 over 18 back-off sets: ${backoffReps}`);
    sameRun(run, plain);
  });

  test('under an easy week the injured press, 3-4 with the reserve inside, renders 4-4, effort.rirCap at both ends (DESIGN.md 8.1 #82), so every set at 35 kg logs the RIR-4 reps, 10 at RPE 6, never the 9 of RIR 5; every call equals the same plan\'s with extraRir 0', async () => {
    // Anchored at 40 kg x 5 at the middle of 3-4: e1RM 40 x (30 + 5 + 3.5 + 0.5) / 30 = 52 kg, 30 x 52 / 35 - 30 = 14.57
    // reps to failure at the easy week's 35 kg: 10 at RIR 4 ("4+", RPE 6), where the reserve added past the cap, RIR 5,
    // would log 9.
    const b = behaviour({ rpe: 'all' });
    const shape = buildPlan(withTracks(INJURED_PRESS_SPEC, { ohp: { sets: 2, load: 3500 } }));
    const run = await runSim({ plan: withOverlays(INJURED_PRESS_SPEC, { 'ov-0003': EASY_WEEK }), shape, behaviour: b, weeks: 2 });
    const plain = await runSim({ plan: withOverlays(withoutReserveRecord(INJURED_PRESS_SPEC), { 'ov-0003': EASY_WEEK }), shape, behaviour: b, weeks: 2 });
    assert.equal(run.workouts.length, 6);
    for (const w of run.workouts) {
      assert.deepEqual(workingSets(w.exercises.find((e) => e.templateId === '7B8D84E8')).map((s) => [s.weightKg, s.reps, s.rpe]), [[35, 10, 6], [35, 10, 6]], w.date);
    }
    sameRun(run, plain);
  });
});

// 12.2: the lifter remembers per routine set what the routine showed, what was logged and what it meant, so a value
// Hevy's automatic update copied back from its own workout is not followed, while any other routine change is.
describe('simulate: which routine changes the lifter follows, on the local fake (12.2, R-11-092)', () => {
  const isLoad = (kg, reference) => Math.abs(kg - reference) < 1e-9;
  const nextWeek = isoDate(dayNumber(MONDAY) + 7);

  test('a typo Hevy\'s automatic update copied back into a routine is not followed: the next weekly run types the plan load again', async () => {
    const fake = await openAccount();
    try {
      const plan = await savePlan(fake, buildPlan(KG_SPEC));
      const { control, calls } = recordingControl(fake.control);
      const b = behaviour({ rangedExempt: false });
      const first = await simulate({ fake: control, plan, behaviour: { ...b, typoRate: 1 }, startDate: MONDAY, weeks: 1, seed: 3 });
      const shown = fake.control.snapshot().routines.filter((r) => r.folder_id === plan.hevy.folderId)
        .flatMap((r) => r.exercises.flatMap((e) => e.sets.filter((s) => s.type === 'normal').map((s) => [e.exercise_template_id, s.weight_kg])));
      assert.ok(shown.some(([id, kg]) => !isLoad(kg, LOAD_KG[id])), 'the automatic update wrote typo loads into the routines');
      await simulate({ fake: control, plan, behaviour: { ...b, typoRate: 0, ...carriedBy(first) }, startDate: nextWeek, weeks: 1, seed: 3 });
      const secondWeek = loggedOn(calls, MONDAY).filter((w) => w.week === 2);
      assert.equal(secondWeek.length, 3);
      for (const w of secondWeek) {
        for (const e of w.exercises) {
          for (const s of workingSets(e)) assert.ok(isLoad(s.weightKg, LOAD_KG[e.templateId]), `${w.date} ${e.templateId}: ${s.weightKg} kg, plan ${LOAD_KG[e.templateId]} kg`);
        }
      }
    } finally {
      await fake.close();
    }
  });

  test('within one run, what Hevy copies back from the lifter\'s own workouts changes nothing it does: the same workouts as when its ranged sets are left alone', async () => {
    const b = (rangedExempt) => behaviour({ rangedExempt, typoRate: 0.5, rpe: 'some', progressPerWeekBp: 200, minutesNoiseBp: 1000 });
    const leftAlone = await onAccount({ plan: buildPlan(KG_SPEC), behaviour: b(true), weeks: 3, seed: 4 });
    const copiedBack = await onAccount({ plan: buildPlan(KG_SPEC), behaviour: b(false), weeks: 3, seed: 4 });
    assert.equal(copiedBack.workouts.length, 9);
    const shown = copiedBack.snapshot.routines.filter((r) => r.folder_id === copiedBack.plan.hevy.folderId)
      .flatMap((r) => r.exercises.flatMap((e) => e.sets.filter((s) => s.type === 'normal').map((s) => [e.exercise_template_id, s.weight_kg])));
    assert.ok(shown.some(([id, kg]) => !isLoad(kg, LOAD_KG[id])), 'the automatic update wrote the lifter\'s typos into the routines');
    const performed = (w) => [w.date, w.startMs, w.endMs, w.exercises];
    assert.deepEqual(copiedBack.workouts.map(performed), leftAlone.workouts.map(performed));
  });

  test('a write by the engine (a PUT of the routine between two weekly runs) is followed: the next run logs the routine\'s new loads', async () => {
    const fake = await openAccount();
    try {
      const plan = await savePlan(fake, buildPlan(KG_SPEC));
      const { control, calls } = recordingControl(fake.control);
      const first = await simulate({ fake: control, plan, behaviour: behaviour(), startDate: MONDAY, weeks: 1, seed: 6 });
      const heavier = buildPlan(withTracks(KG_SPEC, { squat: { load: 10500 } }));
      const routineA = plan.hevy.bindings.A.routineId;
      await putJson(fake, `/v1/routines/${routineA}`, { routine: { title: 'A - Full Body', notes: 'Warm up first.', exercises: routineExercises(heavier, 'A') } });
      await simulate({ fake: control, plan, behaviour: behaviour(carriedBy(first)), startDate: nextWeek, weeks: 1, seed: 6 });
      const secondWeek = loggedOn(calls, MONDAY).filter((w) => w.week === 2);
      const squatIn = (routineId) => secondWeek.find((w) => w.routineId === routineId).exercises.find((e) => e.templateId === 'D04AC939');
      assert.deepEqual(squatIn(routineA).sets.map((s) => [s.type, s.weightKg]), [['warmup', 52.5], ['warmup', 72.5], ['normal', 105], ['normal', 105], ['normal', 105]]);
      assert.deepEqual(workingSets(squatIn(plan.hevy.bindings.C.routineId)).map((s) => s.weightKg), [100, 100, 100], 'routine C, not written, keeps its load');
    } finally {
      await fake.close();
    }
  });
});

describe('simulate: pounds, ticked', () => {
  test('ticked sets store the routine\'s weight, the engine\'s lb / 2.20462, whatever factor the lifter types with', async () => {
    for (const poundFactor of ['multiply', 'alternate']) {
      const { workouts } = await runSim({ plan: buildPlan(LB_SPEC), behaviour: behaviour({ unit: 'lb', poundFactor, tickWithoutTypingRate: 1 }), weeks: 2 });
      assert.equal(workouts.length, 6);
      for (const w of workouts) {
        for (const e of w.exercises) {
          for (const s of workingSets(e)) {
            assert.equal(factorOf(s.weightKg, LOAD_LB[e.templateId]), 'divide', `${poundFactor} ${w.date} ${e.templateId}: ${s.weightKg}`);
            assert.equal(s.reps, RANGE_START[e.templateId]);
          }
        }
      }
    }
  });
});

describe('preHistory: an account without routines (user-lbs, on the local fake)', () => {
  const BARBELL_LIFTS = ['79D0BB3A', 'D04AC939', 'C6272009', '7B8D84E8'];

  test('repeats the account\'s own workouts as free workouts, typed in pounds: whole plates on the barbell, stored by the factor', async () => {
    const fake = await openAccount('user-lbs', '2026-11-22T08:00:00.000Z');
    try {
      const before = fake.control.snapshot();
      assert.equal(before.routines.length, 0);
      const own = new Set(before.workouts.map((w) => templatesOf(w.exercises).join(',')));
      const { control, calls } = recordingControl(fake.control);
      const result = await preHistory({ fake: control, behaviour: behaviour({ trainingDays: [2, 4], unit: 'lb', poundFactor: 'divide' }), startDate: PRE_START, weeks: 3, seed: 2 });
      const workouts = loggedOn(calls, PRE_START);
      assert.equal(result.workouts, 6);
      assert.deepEqual(workouts.map((w) => w.date), ['2026-11-24', '2026-11-26', '2026-12-01', '2026-12-03', '2026-12-08', '2026-12-10']);
      for (const w of workouts) {
        assert.equal(w.routineId, null);
        assert.ok(own.has(templatesOf(w.exercises).join(',')), `${w.date}: ${templatesOf(w.exercises)}`);
        for (const e of w.exercises) {
          for (const s of e.sets) {
            if (s.weightKg === null) continue;
            const pounds = s.weightKg * LB_DIVISOR;
            assert.ok(Math.abs(pounds * 2 - Math.round(pounds * 2)) < 1e-6, `${w.date} ${e.templateId}: ${pounds} lb`);
            if (BARBELL_LIFTS.includes(e.templateId)) assert.ok(Math.abs(pounds / 5 - Math.round(pounds / 5)) < 1e-6, `${w.date} ${e.templateId}: ${pounds} lb`);
          }
        }
      }
      assert.ok(new Set(workouts.map((w) => templatesOf(w.exercises).join(','))).size > 1, 'more than one of the account\'s workouts');
      assert.deepEqual(calls.filter((c) => c.op !== 'logWorkout'), []);
    } finally {
      await fake.close();
    }
  });
});

describe('simulate and preHistory against the fake\'s clock (12.2 Timing)', () => {
  test('throw RangeError, logging nothing, when the fake\'s clock is already past a workout\'s save time', () => {
    const plan = buildPlan(KG_SPEC);
    const late = makeFake({ routines: buildRoutines(plan), folders: [folderOf(plan)], templates: catalog(), clockStart: '2026-12-08T00:00:00.000Z' });
    assert.throws(() => simulate({ fake: late.control, plan, behaviour: behaviour(), startDate: MONDAY, weeks: 1, seed: 1 }), RangeError);
    assert.deepEqual(late.logged(), []);
    const latePre = makeFake({ routines: userRoutines(), templates: catalog(), clockStart: '2026-11-24T00:00:00.000Z' });
    assert.throws(() => preHistory({ fake: latePre.control, behaviour: behaviour(), startDate: PRE_START, weeks: 1, seed: 1 }), RangeError);
    assert.deepEqual(latePre.logged(), []);
  });

  test('throws RangeError when a routine it would update automatically changed after the workout\'s save time; with the update off it runs', () => {
    const plan = buildPlan(KG_SPEC);
    const routines = buildRoutines(plan).map((r) => (r.id === ROUTINE.A ? { ...r, updated_at: '2026-12-07T23:00:00.000Z' } : r));
    const on = makeFake({ routines, folders: [folderOf(plan)], templates: catalog() });
    assert.throws(() => simulate({ fake: on.control, plan, behaviour: behaviour(), startDate: MONDAY, weeks: 1, seed: 1 }), RangeError);
    assert.deepEqual(on.logged(), []);
    const off = makeFake({ routines, folders: [folderOf(plan)], templates: catalog() });
    const result = simulate({ fake: off.control, plan, behaviour: behaviour({ updateRoutineValues: false }), startDate: MONDAY, weeks: 1, seed: 1 });
    assert.equal(result.workouts, 3);
  });
});

describe('input refusals (DESIGN.md 12.2 Behaviour, the simulator\'s documented checks)', () => {
  const validation = (pattern) => (err) => (err instanceof TypeError || err instanceof RangeError) && pattern.test(err.message);

  function refusedBeforeAnyCall(override, pattern) {
    const fake = makeFake({ routines: buildRoutines(buildPlan(KG_SPEC)), templates: catalog() });
    const args = { fake: fake.control, plan: buildPlan(KG_SPEC), behaviour: behaviour(), startDate: MONDAY, weeks: 2, seed: 1, ...override(fake.control) };
    assert.throws(() => simulate(args), validation(pattern), `${pattern}`);
    assert.deepEqual(fake.calls, [], `${pattern}: nothing reached the fake`);
  }

  test('refuses an unknown or misspelt behaviour field', () => {
    refusedBeforeAnyCall(() => ({ behaviour: { ...behaviour(), adherance: 0.5 } }), /adherance/);
    refusedBeforeAnyCall(() => ({ behaviour: { ...behaviour(), missWeek: [2] } }), /missWeek\b/);
  });

  test('refuses shares outside 0 to 1 and values outside their enums', () => {
    for (const [field, value] of [['adherence', 1.5], ['tickWithoutTypingRate', -0.1], ['typoRate', 2], ['failureSetRate', '0.1'], ['dropSetRate', Number.NaN]]) {
      refusedBeforeAnyCall(() => ({ behaviour: behaviour({ [field]: value }) }), new RegExp(field));
    }
    for (const [field, value] of [['rpe', 'often'], ['poundFactor', 'round'], ['unit', 'lbs']]) {
      refusedBeforeAnyCall(() => ({ behaviour: behaviour({ [field]: value }) }), new RegExp(field));
    }
  });

  test('refuses trainingDays outside 0 to 7 or not an array', () => {
    refusedBeforeAnyCall(() => ({ behaviour: behaviour({ trainingDays: [1, 8] }) }), /trainingDays/);
    refusedBeforeAnyCall(() => ({ behaviour: behaviour({ trainingDays: 'mon' }) }), /trainingDays/);
  });

  test('refuses an invalid startDate, negative or fractional weeks, and a seed that is not an integer', () => {
    for (const startDate of ['2026-02-30', '12/07/2026', '2026-12-7']) refusedBeforeAnyCall(() => ({ startDate }), /startDate/);
    for (const weeks of [-1, 1.5]) refusedBeforeAnyCall(() => ({ weeks }), /weeks/);
    for (const seed of [1.5, '7']) refusedBeforeAnyCall(() => ({ seed }), /seed/);
  });

  test('refuses a fake without logWorkout, snapshot or a clock', () => {
    refusedBeforeAnyCall((control) => ({ fake: { ...control, logWorkout: undefined } }), /fake/);
    refusedBeforeAnyCall((control) => ({ fake: { ...control, snapshot: undefined } }), /fake/);
    refusedBeforeAnyCall((control) => ({ fake: { ...control, clock: undefined } }), /clock/);
  });

  test('refuses a plan with no active session, an edit naming a session the plan lacks, and an unknown edit op', () => {
    const retired = buildPlan({ ...KG_SPEC, sessions: KG_SPEC.sessions.map((s) => ({ ...s, status: 'retired' })) });
    refusedBeforeAnyCall(() => ({ plan: retired }), /active session/);
    refusedBeforeAnyCall(() => ({ behaviour: behaviour({ edits: [{ week: 2, op: { op: 'rename', session: 'Z', title: 'Z' } }] }) }), /"Z"/);
    refusedBeforeAnyCall(() => ({ behaviour: behaviour({ edits: [{ week: 2, op: { op: 'reorder', session: 'A' } }] }) }), /edits\[0\]\.op/);
    refusedBeforeAnyCall(() => ({ behaviour: behaviour({ edits: [{ week: 2, op: { op: 'moveExercise', from: 0, to: 1 } }] }) }), /session/);
  });

  test('throws when an "Update Routine" change names an exercise the workout does not have, before logging that workout', () => {
    const fake = makeFake({ routines: buildRoutines(buildPlan(KG_SPEC)), templates: catalog() });
    const b = behaviour({ edits: [{ week: 1, op: { op: 'updateRoutine', session: 'A', changes: [{ op: 'removeExercise', exercise: 9 }] } }] });
    assert.throws(() => simulate({ fake: fake.control, plan: buildPlan(KG_SPEC), behaviour: b, startDate: MONDAY, weeks: 1, seed: 1 }), validation(/updateRoutine/));
    assert.deepEqual(fake.logged(), []);
  });

  test('preHistory refuses an account with neither routines nor workouts', () => {
    const fake = makeFake({ templates: catalog() });
    assert.throws(() => preHistory({ fake: fake.control, behaviour: behaviour(), startDate: PRE_START, weeks: 2, seed: 1 }), validation(/routines or workouts/));
    assert.deepEqual(fake.logged(), []);
  });

  test('mulberry32 refuses a seed that is not an integer', () => {
    for (const seed of [1.5, '7', Number.NaN]) assert.throws(() => mulberry32(seed), validation(/seed/), String(seed));
  });
});
