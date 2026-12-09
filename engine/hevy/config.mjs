// Constants of the Hevy client (DESIGN.md 7.1 to 7.4). They are build choices taken from Hevy's documented limits
// (PLATFORM-FACTS H-ACC-2, H-RD-2 to H-RD-8, H-RT-4, H-RT-5, H-EX-6), not coaching values (R-02-035).

/** The only host that ever receives the user's key outside the test suite (R-10-018). */
export const HEVY_ORIGIN = 'https://api.hevyapp.com';
export const HEVY_HOSTNAME = 'api.hevyapp.com';
/** Host names a test-mode base URL may use (DESIGN.md 4.3: `http://127.0.0.1:<port>` or `http://localhost:<port>`). */
export const LOOPBACK_HOSTNAMES = Object.freeze(['127.0.0.1', 'localhost']);

/** Per request, through `AbortSignal.timeout` (§11 timeouts). */
export const TIMEOUT_MS = 30_000;
/** Between two requests counted in the same request budget; spreads bursts, the budget below is the cap. */
export const MIN_GAP_MS = 250;
/** Requests (reads and writes together) per sliding window, 60 % of Hevy's 1,000 per 5 minutes per IP. */
export const REQUEST_BUDGET = 600;
export const BUDGET_WINDOW_MS = 300_000;
/** Length of a command's network phase, measured from the client's creation. */
export const COMMAND_DEADLINE_MS = 90_000;
/** Waits before the three retries of a read after a network error, a timeout or a 5xx. */
export const READ_RETRY_DELAYS_MS = Object.freeze([1_000, 2_000, 4_000]);
/** A 429 makes every request wait this long after it (Hevy's windows are fixed and 5 minutes long). */
export const RATE_LIMIT_WAIT_MS = 300_000;
/** Per-account write limits per sliding window; the template limit is not documented (engineering). */
export const WRITE_LIMITS = Object.freeze({ put_routine: 20, post_routine: 40, post_folder: 20, post_template: 20 });
/** A write waits inline at most this long for its budget; a longer wait stops the apply (exit 6). */
export const WRITE_WAIT_MAX_MS = 60_000;
/** The request kinds counted in `request-budget.json` (DESIGN.md 6d). */
export const REQUEST_KINDS = Object.freeze(['get', 'put_routine', 'post_routine', 'post_folder', 'post_template']);
/** The longest piece of Hevy's own error text an error message quotes. */
export const HEVY_TEXT_MAX_CHARS = 300;

/**
 * The method-and-path allow-list (DESIGN.md 7.1). `kind` is the request kind counted in the budget; `envelope` is
 * the single top-level key of a write's request body. Nothing else can be requested: no DELETE, no PATCH, no workout,
 * body-measurement, image or pinned-note write (H-LM-1, H-LM-6).
 */
export const ENDPOINTS = Object.freeze({
  userInfo: Object.freeze({ method: 'GET', template: '/v1/user/info', kind: 'get' }),
  workouts: Object.freeze({ method: 'GET', template: '/v1/workouts', kind: 'get' }),
  workoutCount: Object.freeze({ method: 'GET', template: '/v1/workouts/count', kind: 'get' }),
  workoutEvents: Object.freeze({ method: 'GET', template: '/v1/workouts/events', kind: 'get' }),
  workout: Object.freeze({ method: 'GET', template: '/v1/workouts/{id}', kind: 'get' }),
  exerciseTemplates: Object.freeze({ method: 'GET', template: '/v1/exercise_templates', kind: 'get' }),
  exerciseTemplate: Object.freeze({ method: 'GET', template: '/v1/exercise_templates/{id}', kind: 'get' }),
  exerciseHistory: Object.freeze({ method: 'GET', template: '/v1/exercise_history/{id}', kind: 'get' }),
  bodyMeasurements: Object.freeze({ method: 'GET', template: '/v1/body_measurements', kind: 'get' }),
  routines: Object.freeze({ method: 'GET', template: '/v1/routines', kind: 'get' }),
  routine: Object.freeze({ method: 'GET', template: '/v1/routines/{id}', kind: 'get' }),
  routineFolders: Object.freeze({ method: 'GET', template: '/v1/routine_folders', kind: 'get' }),
  routineFolder: Object.freeze({ method: 'GET', template: '/v1/routine_folders/{id}', kind: 'get' }),
  createRoutineFolder: Object.freeze({ method: 'POST', template: '/v1/routine_folders', kind: 'post_folder', envelope: 'routine_folder' }),
  createRoutine: Object.freeze({ method: 'POST', template: '/v1/routines', kind: 'post_routine', envelope: 'routine' }),
  updateRoutine: Object.freeze({ method: 'PUT', template: '/v1/routines/{id}', kind: 'put_routine', envelope: 'routine' }),
  createExerciseTemplate: Object.freeze({ method: 'POST', template: '/v1/exercise_templates', kind: 'post_template', envelope: 'exercise' }),
});

/** The lists `listAll` pages through, with their list keys and page sizes (H-RD-2, H-RD-6 to H-RD-8). */
export const LISTS = Object.freeze({
  workouts: Object.freeze({ endpoint: ENDPOINTS.workouts, key: 'workouts', pageSize: 10 }),
  routines: Object.freeze({ endpoint: ENDPOINTS.routines, key: 'routines', pageSize: 10 }),
  routine_folders: Object.freeze({ endpoint: ENDPOINTS.routineFolders, key: 'routine_folders', pageSize: 10 }),
  exercise_templates: Object.freeze({ endpoint: ENDPOINTS.exerciseTemplates, key: 'exercise_templates', pageSize: 100 }),
  body_measurements: Object.freeze({ endpoint: ENDPOINTS.bodyMeasurements, key: 'body_measurements', pageSize: 10 }),
});

/** The events feed (H-RD-4). */
export const EVENTS_LIST = Object.freeze({ endpoint: ENDPOINTS.workoutEvents, key: 'events', pageSize: 10 });

/** Request-body keys Hevy accepts (H-RT-4, H-RT-5, H-RT-7, H-RT-2, H-EX-6); every other key is refused before sending. */
export const REQUEST_BODY_KEYS = Object.freeze({
  routine: Object.freeze(['title', 'folder_id', 'notes', 'exercises']),
  exercise: Object.freeze(['exercise_template_id', 'superset_id', 'rest_seconds', 'notes', 'sets']),
  set: Object.freeze(['type', 'weight_kg', 'reps', 'distance_meters', 'duration_seconds', 'custom_metric', 'rep_range']),
  repRange: Object.freeze(['start', 'end']),
  folder: Object.freeze(['title']),
  template: Object.freeze(['title', 'exercise_type', 'equipment_category', 'muscle_group', 'other_muscles']),
});

/** Routine set types (H-RT-5). */
export const SET_TYPES = Object.freeze(['warmup', 'normal', 'failure', 'dropset']);

/** The types a custom exercise can be created with: the create-side names (H-EX-2, D-015). */
export const CREATABLE_TYPES = Object.freeze([
  'weight_reps',
  'reps_only',
  'bodyweight_reps',
  'bodyweight_assisted_reps',
  'duration',
  'weight_duration',
  'distance_duration',
  'short_distance_weight',
]);

/** Read-side type names whose create-side name differs (D-015); every other creatable type keeps its name. */
export const CREATE_SIDE_TYPE = Object.freeze({
  bodyweight_weighted: 'bodyweight_reps',
  bodyweight_assisted: 'bodyweight_assisted_reps',
});

/** Hevy's MuscleGroup enum (H-EX-3). */
export const HEVY_MUSCLE_GROUPS = Object.freeze([
  'abdominals',
  'shoulders',
  'biceps',
  'triceps',
  'forearms',
  'quadriceps',
  'hamstrings',
  'calves',
  'glutes',
  'abductors',
  'adductors',
  'lats',
  'upper_back',
  'traps',
  'lower_back',
  'chest',
  'cardio',
  'neck',
  'full_body',
  'other',
]);

/** Hevy's EquipmentCategory enum (H-EX-4). */
export const HEVY_EQUIPMENT = Object.freeze([
  'none',
  'barbell',
  'dumbbell',
  'kettlebell',
  'machine',
  'plate',
  'resistance_band',
  'suspension',
  'other',
]);
