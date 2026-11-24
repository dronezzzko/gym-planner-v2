/**
 * The simulated lifter (docs/DESIGN.md section 12.2): the Behaviour a scenario sets, and the body model the simulator
 * draws from (latent e1RM, reps by Epley inverted, RPE on Hevy's eight values, pound entry, typos, default strength
 * for loads the lifter has to choose). Pure functions; synthetic data only.
 */

export const HEVY_RPE = Object.freeze([6, 7, 7.5, 8, 8.5, 9, 9.5, 10]);
export const MAX_REPS = 30;
export const LB_DIVISOR = 2.20462;
export const LB_TO_KG = 0.45359237;
export const SOME_RPE_SHARE = 0.5;
export const HOLD_SEC_PER_RIR = 5;
export const MIN_HOLD_SEC = 5;
export const DROP_SET_FATIGUE = 0.8;
export const DROP_SET_LOAD_SHARE = 0.75;
export const SELF_PROGRESS_EXTRA_REPS = 3;
export const DEFAULT_BODYWEIGHT_KG = 75;
export const DEFAULT_EFFORT = Object.freeze({ rirMin: 1, rirMax: 3 });
export const DEFAULT_TRAINING_DAYS = Object.freeze({
  1: Object.freeze([3]), 2: Object.freeze([2, 4]), 3: Object.freeze([1, 3, 5]), 4: Object.freeze([1, 2, 4, 5]),
  5: Object.freeze([1, 2, 3, 4, 5]), 6: Object.freeze([1, 2, 3, 4, 5, 6]), 7: Object.freeze([0, 1, 2, 3, 4, 5, 6]),
});

const APP_EDIT_FIELDS = Object.freeze({
  swap: { exercise: 'index', templateId: 'text' },
  addExercise: { templateId: 'text', at: 'index?' },
  removeExercise: { exercise: 'index' },
  moveExercise: { from: 'index', to: 'index' },
  addSet: { exercise: 'index', at: 'index?' },
  removeSet: { exercise: 'index', set: 'index' },
  moveSet: { exercise: 'index', from: 'index', to: 'index' },
  editSet: { exercise: 'index', set: 'index' },
  setRest: { exercise: 'index' },
  setSuperset: { exercise: 'index' },
  editNote: { exercise: 'index', text: 'string' },
  clearNote: { exercise: 'index' },
  appendNote: { exercise: 'index', text: 'string' },
  rename: { title: 'text' },
  moveToFolder: {},
});
export const APP_EDIT_OPS = Object.freeze(Object.keys(APP_EDIT_FIELDS));
export const WORKOUT_CHANGE_OPS = Object.freeze(['moveExercise', 'removeExercise', 'addSet', 'removeSet', 'addExercise',
  'swap']);
const SESSION_OPS = ['appEdit', ...APP_EDIT_OPS, 'updateRoutine', 'webEditorSave', 'deleteRoutine'];
const ACCOUNT_OPS = ['deleteFolder', 'amendWorkout', 'deleteWorkout', 'setUpdateRoutineValues'];
export const EDIT_OPS = Object.freeze([...SESSION_OPS, ...ACCOUNT_OPS]);
export const DEFAULT_UPDATE_CHANGES = Object.freeze([Object.freeze({ op: 'addSet', exercise: 0 })]);

/**
 * @typedef {{op: string, session?: string, [field: string]: any}} EditOp
 * @typedef {{week: number, op: EditOp}} Edit
 * @typedef {{e1rmKg?: number, holdSec?: number}} Strength
 * @typedef {(number | null)[]} SetValues
 *   `[weight_kg, reps, rep_range.start, rep_range.end, duration_seconds, distance_meters]`
 * @typedef {{shown: SetValues, logged: SetValues | null, loadC: number | null, durationSec: number | null,
 *   distanceM: number | null, target: number | null}} CarriedSet
 *   what a routine set showed, what was logged in its place, and what the lifter meant (load, duration, distance and
 *   target reps)
 * @typedef {{workouts: number, nextSession: string | null, chosen: Record<string, number | null>,
 *   exercises: Record<string, CarriedSet[]>}} Carry
 *   the lifter's state after a run: workouts logged so far, the plan session its next training day is planned for
 *   (`simulate` goes on with the rotation from there), loads chosen per plan track, and per routine exercise
 *   occurrence (`routineId|templateId|n`) its sets
 * @typedef {{
 *   adherence: number, trainingDays: number[] | null, progressPerWeekBp: number,
 *   stallFromWeek: number | null, stallWeeks: number | null, stallTracks: string[] | null,
 *   missWeeks: number[], layoffDays: number | null, layoffFromWeek: number | null,
 *   unit: 'kg' | 'lb', poundFactor: 'divide' | 'multiply' | 'alternate', rpe: 'none' | 'some' | 'all',
 *   tickWithoutTypingRate: number, typoRate: number, failureSetRate: number, dropSetRate: number,
 *   minutesNoiseBp: number, overCapWeeks: number[], edits: Edit[],
 *   painReport: {week: number, region: string, quality: string} | null,
 *   updateRoutineValues: boolean, rangedExempt: boolean, strength: Record<string, Strength> | null,
 *   carry: Carry | null
 * }} Behaviour
 */

/**
 * The defaults used for a field a scenario leaves out. `trainingDays: null` means "from the plan's schedule"
 * (`DEFAULT_TRAINING_DAYS`), and Monday, Wednesday and Friday without a plan.
 * @type {Readonly<Behaviour>}
 */
export const DEFAULT_BEHAVIOUR = Object.freeze({
  adherence: 1,
  trainingDays: null,
  progressPerWeekBp: 0,
  stallFromWeek: null,
  stallWeeks: null,
  stallTracks: null,
  missWeeks: Object.freeze([]),
  layoffDays: null,
  layoffFromWeek: null,
  unit: 'kg',
  poundFactor: 'divide',
  rpe: 'none',
  tickWithoutTypingRate: 0,
  typoRate: 0,
  failureSetRate: 0,
  dropSetRate: 0,
  minutesNoiseBp: 0,
  overCapWeeks: Object.freeze([]),
  edits: Object.freeze([]),
  painReport: null,
  updateRoutineValues: true,
  rangedExempt: true,
  strength: null,
  carry: null,
});

const FIELDS = new Set(Object.keys(DEFAULT_BEHAVIOUR));

function fail(Kind, field, message) {
  throw new Kind(`behaviour.${field} ${message}`);
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function share(value, field) {
  if (typeof value !== 'number' || !(value >= 0 && value <= 1)) fail(RangeError, field, 'must be a number from 0 to 1');
  return value;
}

function integer(value, field, { min = -Infinity, nullable = false } = {}) {
  if (value === null && nullable) return null;
  if (!Number.isInteger(value) || value < min) {
    fail(RangeError, field, `must be an integer${min > -Infinity ? ` of at least ${min}` : ''}`);
  }
  return value;
}

function integers(value, field) {
  if (!Array.isArray(value)) fail(TypeError, field, 'must be an array of integers');
  return Object.freeze(value.map((item, i) => integer(item, `${field}[${i}]`)));
}

function oneOf(value, field, allowed) {
  if (!allowed.includes(value)) {
    fail(RangeError, field, `must be one of ${allowed.map((v) => JSON.stringify(v)).join(', ')}`);
  }
  return value;
}

function plainCopy(value) {
  return JSON.parse(JSON.stringify(value));
}

function deepFreeze(value) {
  if (value !== null && typeof value === 'object') {
    Object.freeze(value);
    for (const inner of Object.values(value)) deepFreeze(inner);
  }
  return value;
}

function checkIndex(op, key, field, { optional = false } = {}) {
  if (op[key] === undefined && optional) return;
  integer(op[key], `${field}.${key}`, { min: 0 });
}

function checkAppEditOp(op, field) {
  if (!isObject(op)) fail(TypeError, field, 'must be an object');
  oneOf(op.op, `${field}.op`, APP_EDIT_OPS);
  for (const [key, kind] of Object.entries(APP_EDIT_FIELDS[op.op])) {
    if (kind === 'index' || kind === 'index?') checkIndex(op, key, field, { optional: kind === 'index?' });
    else if (typeof op[key] !== 'string' || (kind === 'text' && op[key] === '')) {
      fail(TypeError, `${field}.${key}`, kind === 'text' ? 'must be a non-empty string' : 'must be a string');
    }
  }
}

function checkWorkoutChange(change, field) {
  if (!isObject(change)) fail(TypeError, field, 'must be an object');
  oneOf(change.op, `${field}.op`, WORKOUT_CHANGE_OPS);
  if (change.op === 'moveExercise') {
    checkIndex(change, 'from', field);
    checkIndex(change, 'to', field);
  } else if (change.op === 'addExercise' || change.op === 'swap') {
    if (typeof change.templateId !== 'string' || change.templateId === '') {
      fail(TypeError, `${field}.templateId`, 'must be a template id');
    }
    if (change.op === 'swap') checkIndex(change, 'exercise', field);
    else checkIndex(change, 'at', field, { optional: true });
    if (change.sets !== undefined) integer(change.sets, `${field}.sets`, { min: 1 });
  } else {
    checkIndex(change, 'exercise', field);
    if (change.op === 'removeSet') checkIndex(change, 'set', field, { optional: true });
  }
}

function checkEditOp(op, field) {
  if (!isObject(op)) {
    fail(TypeError, field, 'must be an object such as {op: "swap", session: "A", exercise: 1, templateId: "..."}');
  }
  oneOf(op.op, `${field}.op`, EDIT_OPS);
  if (SESSION_OPS.includes(op.op) && (typeof op.session !== 'string' || op.session === '')) {
    fail(TypeError, `${field}.session`, `must name the plan session that ${op.op} changes`);
  }
  if (op.op === 'appEdit') {
    if (!Array.isArray(op.ops) || op.ops.length === 0) {
      fail(TypeError, `${field}.ops`, 'must be a non-empty array of appEdit ops');
    }
    op.ops.forEach((inner, i) => checkAppEditOp(inner, `${field}.ops[${i}]`));
  }
  if (APP_EDIT_OPS.includes(op.op)) checkAppEditOp(op, field);
  if (op.op === 'updateRoutine' && op.changes !== undefined) {
    if (!Array.isArray(op.changes) || op.changes.length === 0) {
      fail(TypeError, `${field}.changes`, 'must be a non-empty array');
    }
    op.changes.forEach((change, i) => checkWorkoutChange(change, `${field}.changes[${i}]`));
  }
  if (op.op === 'webEditorSave' && op.repRangeMode !== undefined && typeof op.repRangeMode !== 'boolean') {
    fail(TypeError, `${field}.repRangeMode`, 'must be a boolean');
  }
  if (op.op === 'setUpdateRoutineValues' && typeof op.value !== 'boolean') {
    fail(TypeError, `${field}.value`, 'must be a boolean');
  }
  if (op.op === 'amendWorkout' || op.op === 'deleteWorkout') {
    if (op.workoutId !== undefined && (typeof op.workoutId !== 'string' || op.workoutId === '')) {
      fail(TypeError, `${field}.workoutId`, 'must be a workout id');
    }
    if (op.session !== undefined && (typeof op.session !== 'string' || op.session === '')) {
      fail(TypeError, `${field}.session`, 'must be a session key');
    }
    if (op.nth !== undefined) integer(op.nth, `${field}.nth`, { min: 1 });
  }
  if (op.op === 'amendWorkout' && op.sets !== undefined) {
    if (!Array.isArray(op.sets) || op.sets.length === 0) fail(TypeError, `${field}.sets`, 'must be a non-empty array');
    op.sets.forEach((change, i) => {
      if (!isObject(change)) fail(TypeError, `${field}.sets[${i}]`, 'must be an object');
      checkIndex(change, 'exercise', `${field}.sets[${i}]`);
      checkIndex(change, 'set', `${field}.sets[${i}]`);
    });
  }
}

function checkEdits(value) {
  if (!Array.isArray(value)) fail(TypeError, 'edits', 'must be an array of {week, op}');
  return value.map((edit, i) => {
    if (!isObject(edit)) fail(TypeError, `edits[${i}]`, 'must be {week, op}');
    integer(edit.week, `edits[${i}].week`);
    checkEditOp(edit.op, `edits[${i}].op`);
    return { week: edit.week, op: plainCopy(edit.op) };
  });
}

function checkPainReport(value) {
  if (value === null) return null;
  if (!isObject(value)) fail(TypeError, 'painReport', 'must be {week, region, quality} or null');
  integer(value.week, 'painReport.week');
  for (const key of ['region', 'quality']) {
    if (typeof value[key] !== 'string' || value[key] === '') {
      fail(TypeError, `painReport.${key}`, 'must be a non-empty string');
    }
  }
  return plainCopy(value);
}

function checkStrength(value) {
  if (value === null) return null;
  if (!isObject(value)) fail(TypeError, 'strength', 'must map template ids to {e1rmKg?, holdSec?}');
  const out = {};
  for (const [templateId, entry] of Object.entries(value)) {
    if (!isObject(entry)) fail(TypeError, `strength.${templateId}`, 'must be {e1rmKg?, holdSec?}');
    const kept = {};
    for (const key of ['e1rmKg', 'holdSec']) {
      if (entry[key] === undefined) continue;
      if (typeof entry[key] !== 'number' || !(entry[key] > 0) || !Number.isFinite(entry[key])) {
        fail(RangeError, `strength.${templateId}.${key}`, 'must be a positive number');
      }
      kept[key] = entry[key];
    }
    out[templateId] = kept;
  }
  return out;
}

function numberOrNull(value, field) {
  if (value !== null && (typeof value !== 'number' || !Number.isFinite(value))) {
    fail(TypeError, field, 'must be a finite number or null');
  }
  return value;
}

function setValues(value, field) {
  if (!Array.isArray(value) || value.length !== 6) {
    fail(TypeError, field, 'must be [weight_kg, reps, rep_range.start, rep_range.end, duration_seconds, '
      + 'distance_meters]');
  }
  return value.map((item, i) => numberOrNull(item, `${field}[${i}]`));
}

function carriedSet(value, field) {
  if (!isObject(value)) fail(TypeError, field, 'must be {shown, logged, loadC, durationSec, distanceM, target}');
  return {
    shown: setValues(value.shown, `${field}.shown`),
    logged: value.logged === null ? null : setValues(value.logged, `${field}.logged`),
    loadC: numberOrNull(value.loadC ?? null, `${field}.loadC`),
    durationSec: numberOrNull(value.durationSec ?? null, `${field}.durationSec`),
    distanceM: numberOrNull(value.distanceM ?? null, `${field}.distanceM`),
    target: numberOrNull(value.target ?? null, `${field}.target`),
  };
}

function checkCarry(value) {
  if (value === null) return null;
  if (!isObject(value)) {
    fail(TypeError, 'carry', 'must be the `carry` of a previous run\'s final strength event, or null');
  }
  const known = ['workouts', 'nextSession', 'chosen', 'exercises'];
  const unknown = Object.keys(value).find((key) => !known.includes(key));
  if (unknown !== undefined) fail(TypeError, `carry.${unknown}`, `is not a known field (known: ${known.join(', ')})`);
  const nextSession = value.nextSession ?? null;
  const chosen = value.chosen ?? {};
  const exercises = value.exercises ?? {};
  if (nextSession !== null && (typeof nextSession !== 'string' || nextSession === '')) {
    fail(TypeError, 'carry.nextSession', 'must be a plan session key or null');
  }
  if (!isObject(chosen)) fail(TypeError, 'carry.chosen', 'must map track ids to loads');
  if (!isObject(exercises)) fail(TypeError, 'carry.exercises', 'must map routine exercises to their sets');
  return {
    workouts: integer(value.workouts ?? 0, 'carry.workouts', { min: 0 }),
    nextSession,
    chosen: Object.fromEntries(Object.entries(chosen)
      .map(([id, loadC]) => [id, numberOrNull(loadC, `carry.chosen.${id}`)])),
    exercises: Object.fromEntries(Object.entries(exercises).map(([key, sets]) => {
      if (!Array.isArray(sets)) fail(TypeError, `carry.exercises.${key}`, 'must be an array of sets');
      return [key, sets.map((set, k) => carriedSet(set, `carry.exercises.${key}[${k}]`))];
    })),
  };
}

/**
 * Checks a scenario's Behaviour and fills the fields it leaves out from `DEFAULT_BEHAVIOUR`. The input is never
 * changed; the result is a deep-frozen copy. Unknown fields are refused, so a misspelt field cannot pass unnoticed.
 *
 * Fields beyond DESIGN.md 12.2 (each optional, with the design's behaviour as default): `stallTracks` limits the stall
 * window to the listed track ids, template ids or entry ids (one stalled lift); `layoffFromWeek` is the week whose
 * first day starts the layoff (default the middle week, `floor(weeks / 2) + 1`); `rangedExempt` is passed to
 * `logWorkout` (false reproduces the H-APP-9 failure case); `strength` sets the latent strength per template at
 * `startDate` and `carry` the rest of the lifter's state (a previous run's final `strength` event: its `templates` and
 * its `carry`), so weekly runs continue one lifter. Week numbers count from each run's own `startDate`, so a weekly
 * harness shifts them by the weeks already run (`simulate` says how).
 * @param {Partial<Behaviour>} input
 * @returns {Readonly<Behaviour>}
 */
export function normaliseBehaviour(input) {
  if (!isObject(input)) throw new TypeError('behaviour must be an object');
  for (const key of Object.keys(input)) {
    if (!FIELDS.has(key)) {
      throw new TypeError(`behaviour.${key} is not a known field (known: ${[...FIELDS].join(', ')})`);
    }
  }
  const value = (key) => (input[key] === undefined ? DEFAULT_BEHAVIOUR[key] : input[key]);
  const trainingDays = value('trainingDays');
  if (trainingDays !== null) {
    if (!Array.isArray(trainingDays)) fail(TypeError, 'trainingDays', 'must be an array of weekday numbers');
    trainingDays.forEach((day, i) => {
      if (!Number.isInteger(day) || day < 0 || day > 7) {
        fail(RangeError, `trainingDays[${i}]`, 'must be a weekday number from 0 to 7 (0 and 7 are Sunday)');
      }
    });
  }
  const progress = value('progressPerWeekBp');
  if (typeof progress !== 'number' || !Number.isFinite(progress) || progress <= -10000) {
    fail(RangeError, 'progressPerWeekBp', 'must be a number above -10000');
  }
  const noise = value('minutesNoiseBp');
  if (typeof noise !== 'number' || !(noise >= 0 && noise < 10000)) {
    fail(RangeError, 'minutesNoiseBp', 'must be a number from 0 to 9999');
  }
  const stallTracks = value('stallTracks');
  const badStallIds = Array.isArray(stallTracks) && stallTracks.some((id) => typeof id !== 'string' || id === '');
  if (stallTracks !== null && (!Array.isArray(stallTracks) || badStallIds)) {
    fail(TypeError, 'stallTracks', 'must be an array of track, template or entry ids, or null');
  }
  for (const key of ['updateRoutineValues', 'rangedExempt']) {
    if (typeof value(key) !== 'boolean') fail(TypeError, key, 'must be a boolean');
  }
  const out = {
    adherence: share(value('adherence'), 'adherence'),
    trainingDays: trainingDays === null ? null : [...new Set(trainingDays.map((day) => day % 7))].sort((a, b) => a - b),
    progressPerWeekBp: progress,
    stallFromWeek: integer(value('stallFromWeek'), 'stallFromWeek', { nullable: true }),
    stallWeeks: integer(value('stallWeeks'), 'stallWeeks', { min: 1, nullable: true }),
    stallTracks: stallTracks === null ? null : [...stallTracks],
    missWeeks: integers(value('missWeeks'), 'missWeeks'),
    layoffDays: integer(value('layoffDays'), 'layoffDays', { min: 0, nullable: true }),
    layoffFromWeek: integer(value('layoffFromWeek'), 'layoffFromWeek', { min: 1, nullable: true }),
    unit: oneOf(value('unit'), 'unit', ['kg', 'lb']),
    poundFactor: oneOf(value('poundFactor'), 'poundFactor', ['divide', 'multiply', 'alternate']),
    rpe: oneOf(value('rpe'), 'rpe', ['none', 'some', 'all']),
    tickWithoutTypingRate: share(value('tickWithoutTypingRate'), 'tickWithoutTypingRate'),
    typoRate: share(value('typoRate'), 'typoRate'),
    failureSetRate: share(value('failureSetRate'), 'failureSetRate'),
    dropSetRate: share(value('dropSetRate'), 'dropSetRate'),
    minutesNoiseBp: noise,
    overCapWeeks: integers(value('overCapWeeks'), 'overCapWeeks'),
    edits: checkEdits(value('edits')),
    painReport: checkPainReport(value('painReport')),
    updateRoutineValues: value('updateRoutineValues'),
    rangedExempt: value('rangedExempt'),
    strength: checkStrength(value('strength')),
    carry: checkCarry(value('carry')),
  };
  return deepFreeze(out);
}

/**
 * Whether the stall window applies to a lift, given the ids it goes by (template id, track ids, entry id).
 * @param {Readonly<Behaviour>} behaviour
 * @param {string[]} ids
 */
export function stallsLift(behaviour, ids) {
  if (behaviour.stallFromWeek === null) return false;
  if (behaviour.stallTracks === null) return true;
  return ids.some((id) => behaviour.stallTracks.includes(id));
}

/**
 * The latent strength multiplier `dayOffset` days after the start: `(1 + progressPerWeekBp / 10000)` per week,
 * accrued day by day, with no growth on the days of a stall window (weeks numbered from 1 at the start).
 * @param {Readonly<Behaviour>} behaviour
 * @param {boolean} stalled whether the stall window applies to this lift
 * @param {number} dayOffset days since the start (0 on the first day)
 */
export function growthFactor(behaviour, stalled, dayOffset) {
  const bp = behaviour.progressPerWeekBp;
  if (bp === 0 || dayOffset <= 0) return 1;
  let days = dayOffset;
  if (stalled && behaviour.stallFromWeek !== null) {
    const from = 7 * (behaviour.stallFromWeek - 1);
    const to = behaviour.stallWeeks === null ? Infinity : from + 7 * behaviour.stallWeeks;
    days -= Math.max(0, Math.min(dayOffset, to) - Math.max(0, from));
  }
  return (1 + bp / 10000) ** (days / 7);
}

/** Reps to failure at an effective load (Epley inverted, continuous). */
export function repsToFailure(e1rmKg, effectiveKg) {
  return (30 * e1rmKg) / effectiveKg - 30;
}

/**
 * The whole reps a lifter does at an effective load leaving `rir` reps in reserve: 0 to 30.
 * @param {number} e1rmKg
 * @param {number} effectiveKg
 * @param {number} rir
 */
export function repsAt(e1rmKg, effectiveKg, rir) {
  const reps = Math.floor(repsToFailure(e1rmKg, effectiveKg) - rir);
  return Math.min(MAX_REPS, Math.max(0, reps));
}

/**
 * The latent e1RM at which `reps` at `rir` reps in reserve is what the lifter does on average (the shared relation
 * `e1RM = E × (30 + reps + RIR) / 30`, half a rep up so that whole reps floor to `reps`).
 */
export function anchorE1rm(effectiveKg, reps, rir) {
  return (effectiveKg * (30 + reps + rir + 0.5)) / 30;
}

/** The effective load at which a lifter with this e1RM does `reps` at `rir` in reserve. */
export function effectiveLoadFor(e1rmKg, reps, rir) {
  return (e1rmKg * 30) / (30 + reps + rir);
}

/**
 * The nearest of Hevy's eight RPE values (6 also stands for "4+" in reserve); ties go to the lower value.
 * @param {number} rpe
 */
export function snapRpe(rpe) {
  let best = HEVY_RPE[0];
  for (const candidate of HEVY_RPE) {
    if (Math.abs(candidate - rpe) < Math.abs(best - rpe)) best = candidate;
  }
  return best;
}

/** The RPE a lifter logs for `reps` done at this effective load: 10 minus the reps left in reserve, snapped. */
export function rpeFor(e1rmKg, effectiveKg, reps) {
  return snapRpe(10 - Math.max(0, repsToFailure(e1rmKg, effectiveKg) - reps));
}

/**
 * The hold a lifter manages leaving `rir` "reps" in reserve, at most the prescribed time when one is given.
 * @param {number} holdSec seconds the lifter can hold to failure
 * @param {number} rir
 * @param {number | null} prescribedSec
 */
export function holdFor(holdSec, rir, prescribedSec) {
  const held = Math.max(MIN_HOLD_SEC, Math.floor(holdSec - HOLD_SEC_PER_RIR * rir));
  return prescribedSec === null ? held : Math.min(prescribedSec, held);
}

/** The hold capacity at which a prescribed time is just met at `rir` in reserve. */
export function anchorHold(prescribedSec, rir) {
  return prescribedSec + HOLD_SEC_PER_RIR * (rir + 0.5);
}

/**
 * The pound factor of the n-th workout a run logs (0-based): "alternate" starts with "divide".
 * @param {Readonly<Behaviour>} behaviour
 * @param {number} workoutIndex
 * @returns {'divide' | 'multiply'}
 */
export function poundFactorFor(behaviour, workoutIndex) {
  if (behaviour.poundFactor === 'alternate') return workoutIndex % 2 === 0 ? 'divide' : 'multiply';
  return behaviour.poundFactor;
}

/**
 * The `weight_kg` Hevy stores for a typed value in the lifter's unit.
 * @param {number | null} value kilograms or pounds as typed
 * @param {'kg' | 'lb'} unit
 * @param {'divide' | 'multiply'} factor
 */
export function storedKg(value, unit, factor) {
  if (value === null) return null;
  if (unit === 'kg') return value;
  return factor === 'multiply' ? value * LB_TO_KG : value / LB_DIVISOR;
}

/** The value in the lifter's unit for a stored `weight_kg` (pounds to the nearest half pound). */
export function enteredFromKg(weightKg, unit) {
  if (weightKg === null || weightKg === undefined) return null;
  if (unit === 'kg') return Math.round(weightKg * 1000) / 1000;
  return Math.round(weightKg * LB_DIVISOR * 2) / 2;
}

/** Kilograms of a value in the lifter's unit (pounds converted exactly). */
export function kgOf(value, unit) {
  return unit === 'kg' ? value : value * LB_TO_KG;
}

/** A reps typo: the last digit typed twice, or an extra leading 1, so the count is always above 30. */
export function repsTypo(reps) {
  const doubled = Number(`${reps}${reps % 10}`);
  return doubled > MAX_REPS ? doubled : reps + 100;
}

/** A weight typo: an extra digit (x 10) or a dropped one (/ 10). */
export function weightTypo(value, kind) {
  return kind === 'extraDigit' ? value * 10 : value / 10;
}

const MUSCLE_CLASS = Object.freeze({
  quadriceps: 'lower', glutes: 'lower', hamstrings: 'lower', adductors: 'lower', abductors: 'lower',
  lower_back: 'lower',
  calves: 'calves', chest: 'upper', lats: 'upper', upper_back: 'upper', traps: 'upper', shoulders: 'shoulders',
  biceps: 'arms', triceps: 'arms', forearms: 'arms', abdominals: 'core', neck: 'core',
});

const E1RM_PER_BODYWEIGHT = Object.freeze({
  barbell: { lower: 1.3, calves: 1.0, upper: 0.9, shoulders: 0.55, arms: 0.45, core: 0.4, other: 0.8 },
  dumbbell: { lower: 0.35, calves: 0.35, upper: 0.35, shoulders: 0.18, arms: 0.18, core: 0.2, other: 0.3 },
  kettlebell: { lower: 0.35, calves: 0.3, upper: 0.3, shoulders: 0.18, arms: 0.15, core: 0.2, other: 0.35 },
  machine: { lower: 1.8, calves: 1.2, upper: 0.9, shoulders: 0.45, arms: 0.45, core: 0.5, other: 0.8 },
  plate: { lower: 0.5, calves: 0.4, upper: 0.4, shoulders: 0.25, arms: 0.2, core: 0.3, other: 0.4 },
  other: { lower: 0.8, calves: 0.6, upper: 0.5, shoulders: 0.3, arms: 0.25, core: 0.3, other: 0.5 },
});

const BODYWEIGHT_REPS = Object.freeze({ reps_only: 12, bodyweight_weighted: 8, bodyweight_assisted: 3 });
const EXPERIENCE_FACTOR = Object.freeze({ beginner: 0.75, intermediate: 1, advanced: 1.25 });

/**
 * A plausible latent e1RM (kg of effective load) for a lift the lifter has no number for: a share of bodyweight by
 * equipment and muscle group, scaled by experience; bodyweight types from a typical rep count at bodyweight.
 * @param {{type: string, equipment?: string, muscle?: string, bodyweightKg: number, experience?: string}} lift
 */
export function defaultE1rmKg({ type, equipment, muscle, bodyweightKg, experience }) {
  if (Object.hasOwn(BODYWEIGHT_REPS, type)) return anchorE1rm(bodyweightKg, BODYWEIGHT_REPS[type], 2);
  const table = E1RM_PER_BODYWEIGHT[equipment] ?? E1RM_PER_BODYWEIGHT.other;
  const ratio = table[MUSCLE_CLASS[muscle] ?? 'other'];
  return bodyweightKg * ratio * (EXPERIENCE_FACTOR[experience] ?? 1);
}

const DEFAULT_GRIDS = Object.freeze({
  kg: {
    barbell: { base: 2000, step: 250 }, dumbbell: { base: 200, step: 200 }, kettlebell: { base: 400, step: 400 },
    machine: { base: 500, step: 500 }, plate: { base: 250, step: 250 }, other: { base: 250, step: 250 },
  },
  lb: {
    barbell: { base: 4500, step: 500 }, dumbbell: { base: 500, step: 500 }, kettlebell: { base: 1000, step: 500 },
    machine: { base: 1000, step: 1000 }, plate: { base: 500, step: 500 }, other: { base: 500, step: 500 },
  },
});

/**
 * The whole-plate grid (in C, hundredths of the unit) a lifter picks loads from when the plan gives none.
 * @param {string | undefined} equipment
 * @param {'kg' | 'lb'} unit
 */
export function defaultGrid(equipment, unit) {
  const grid = DEFAULT_GRIDS[unit][equipment] ?? DEFAULT_GRIDS[unit].other;
  return { kind: 'linear', unit, base: grid.base, step: grid.step, max: null };
}
