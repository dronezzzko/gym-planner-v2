import { canonicalJson, sha256Hex } from '../util/canonical.mjs';
import { parseInstant } from '../util/time.mjs';

/**
 * Weights closer than this are equal (DESIGN.md 7.3): it absorbs the two pound conversions and Hevy's two-decimal
 * storage [SYN 3].
 */
export const WEIGHT_TOL_KG = 0.01;

const FLOAT_SLACK_KG = 1e-9;
const NUMERIC_TEXT = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;
const TRAILING_BLANKS = /[ \t]+$/;

/**
 * @typedef {{start: number, end: number | null}} RepRange
 * @typedef {{type: string | null, weightKg: number | null, reps: number | null, repRange: RepRange | null,
 *   durationSeconds: number | null, distanceMeters: number | null}} NRoutineSet
 * @typedef {{templateId: string | null, trackKey: string | null, supersetId: number | null, restSeconds: number,
 *   note: string | null, sets: NRoutineSet[]}} NRoutineExercise
 * @typedef {{readable: false} | {readable: true, text: string | null}} RoutineNote
 * @typedef {{title: string | null, folderId: number | null, note: RoutineNote, updatedAt: string | null,
 *   exercises: NRoutineExercise[], nonIntegral?: string[]}} NRoutine
 *   [SYN 4.1]; `nonIntegral` (present only when non-empty) names the fields whose input was not an integer and was
 *   rounded, for example `ex0.s2.reps`.
 * @typedef {{index: number, type: string | null, weightKg: number | null, reps: number | null,
 *   durationSeconds: number | null, distanceMeters: number | null, rpe: number | null,
 *   customMetric: number | null}} NWorkoutSet
 * @typedef {{index: number, templateId: string | null, title: string | null, supersetId: number | null,
 *   sets: NWorkoutSet[]}} NWorkoutExercise
 * @typedef {{id: string | null, routineId: string | null, startTime: string | null, endTime: string | null,
 *   createdAt: string | null, updatedAt: string | null, exercises: NWorkoutExercise[],
 *   nonIntegral?: string[]}} NWorkout
 *   DESIGN.md 6d; `index` is the position after ordering. Workout titles, descriptions, notes and media are never kept.
 * @typedef {{path: string, desired: any, current: any}} DiffItem
 *   `path` names the differing field: `title`, `folderId`, `routineNote`, `exercises.length`, `ex<i>.templateId`,
 *   `ex<i>.restSeconds`, `ex<i>.supersetId`, `ex<i>.note`, `ex<i>.sets.length`, or `ex<i>.s<j>.<field>` for `type`,
 *   `repRange`, `weightKg`, `reps`, `durationSeconds` and `distanceMeters`.
 */

/**
 * The canonical form of a routine [SYN 2.3.1], from a GET body or a request payload alike (an enclosing `{routine}`
 * is unwrapped). Exercises and sets follow `index` when every one has it, else array order; `superset_id` (or
 * `supersets_id`) is relabelled 0, 1, 2 by first appearance; a null rest reads as 0; reps, range bounds, rest,
 * duration and distance are rounded to integers (each rounded input is listed in `nonIntegral`); weights become
 * finite numbers or null; a range is null when absent or without a start; notes are NFC with LF line ends, trailing
 * blanks removed and trimmed (empty is null); the routine note is readable exactly when the `notes` key exists;
 * titles are NFC and trimmed; timestamps are re-serialised with `toISOString()`. `custom_metric` and unknown keys are
 * left out. The input is not modified.
 * @param {object} src
 * @param {{trackKeys?: (string | null)[]}} [opts] the slot key of each exercise in canonical order (baselines only)
 * @returns {NRoutine}
 * @throws {TypeError} when `src` is not an object
 */
export function canonRoutine(src, opts = {}) {
  const routine = unwrapRoutine(src);
  const trackKeys = Array.isArray(opts?.trackKeys) ? opts.trackKeys : [];
  const nonIntegral = [];
  const rawExercises = ordered(arrayOf(routine.exercises));
  const labels = supersetLabels(rawExercises.map((exercise) => rawSupersetId(exercise)));
  const exercises = rawExercises.map((raw, i) => {
    const exercise = isPlainObject(raw) ? raw : {};
    const at = `ex${i}`;
    const rest = integerOrNull(exercise.rest_seconds, `${at}.restSeconds`, nonIntegral);
    return {
      templateId: idText(exercise.exercise_template_id),
      trackKey: typeof trackKeys[i] === 'string' ? trackKeys[i] : null,
      supersetId: labels[i],
      restSeconds: rest ?? 0,
      note: normalizeNote(exercise.notes),
      sets: ordered(arrayOf(exercise.sets)).map((set, j) => routineSet(set, `${at}.s${j}`, nonIntegral)),
    };
  });
  const out = {
    title: titleText(routine.title),
    folderId: finiteNumber(routine.folder_id),
    note: Object.hasOwn(routine, 'notes') ? { readable: true, text: normalizeNote(routine.notes) } : { readable: false },
    updatedAt: isoOrNull(routine.updated_at),
    exercises,
  };
  if (nonIntegral.length > 0) out.nonIntegral = nonIntegral;
  return out;
}

/**
 * The canonical form of a workout (DESIGN.md 6d, [SYN 2.3.1]) with the same ordering, superset relabelling, integer
 * rounding and number rules as `canonRoutine`; `rpe` and `custom_metric` become finite numbers or null. It keeps the
 * exercise `title` (for templates the database does not know) and drops the workout title, description, exercise notes
 * and media. The input is not modified.
 * @param {object} w a workout as Hevy returns it
 * @returns {NWorkout}
 * @throws {TypeError} when `w` is not an object
 */
export function canonWorkout(w) {
  if (!isPlainObject(w)) throw new TypeError('canonWorkout expects a workout object');
  const nonIntegral = [];
  const rawExercises = ordered(arrayOf(w.exercises));
  const labels = supersetLabels(rawExercises.map((exercise) => rawSupersetId(exercise)));
  const exercises = rawExercises.map((raw, i) => {
    const exercise = isPlainObject(raw) ? raw : {};
    return {
      index: i,
      templateId: idText(exercise.exercise_template_id),
      title: titleText(exercise.title),
      supersetId: labels[i],
      sets: ordered(arrayOf(exercise.sets)).map((rawSet, j) => {
        const set = isPlainObject(rawSet) ? rawSet : {};
        const at = `ex${i}.s${j}`;
        return {
          index: j,
          type: typeof set.type === 'string' ? set.type : null,
          weightKg: finiteNumber(set.weight_kg),
          reps: integerOrNull(set.reps, `${at}.reps`, nonIntegral),
          durationSeconds: integerOrNull(set.duration_seconds, `${at}.durationSeconds`, nonIntegral),
          distanceMeters: integerOrNull(set.distance_meters, `${at}.distanceMeters`, nonIntegral),
          rpe: finiteNumber(set.rpe),
          customMetric: finiteNumber(set.custom_metric),
        };
      }),
    };
  });
  const out = {
    id: idText(w.id),
    routineId: idText(w.routine_id),
    startTime: isoOrNull(w.start_time),
    endTime: isoOrNull(w.end_time),
    createdAt: isoOrNull(w.created_at),
    updatedAt: isoOrNull(w.updated_at),
    exercises,
  };
  if (nonIntegral.length > 0) out.nonIntegral = nonIntegral;
  return out;
}

/**
 * The fingerprint of a workout's performance [SYN 2.3.1]: the SHA-256 hex digest of the canonical JSON of
 * `{routineId, startTime, endTime, exercises: [{templateId, supersetId, sets: [{type, weightKg, reps,
 * durationSeconds, distanceMeters, rpe, customMetric}]}]}`. The id, the created and updated times, titles and notes
 * are outside it, so a title, description, note or media edit keeps it (E16).
 * @param {NWorkout} w
 * @returns {string} 64 lowercase hex digits
 */
export function fingerprint(w) {
  const view = {
    routineId: w?.routineId ?? null,
    startTime: w?.startTime ?? null,
    endTime: w?.endTime ?? null,
    exercises: arrayOf(w?.exercises).map((exercise) => ({
      templateId: exercise?.templateId ?? null,
      supersetId: exercise?.supersetId ?? null,
      sets: arrayOf(exercise?.sets).map((set) => ({
        type: set?.type ?? null,
        weightKg: set?.weightKg ?? null,
        reps: set?.reps ?? null,
        durationSeconds: set?.durationSeconds ?? null,
        distanceMeters: set?.distanceMeters ?? null,
        rpe: set?.rpe ?? null,
        customMetric: set?.customMetric ?? null,
      })),
    })),
  };
  return sha256Hex(canonicalJson(view));
}

/**
 * What a write would change, or what a read-back does not show [SYN 2.5 step 5]: title, folder, the routine note
 * (only when both sides can read it), exercise count, order and templates, rest (null equal to 0), superset grouping
 * (compared through partners, so a renumbering is no difference), exercise notes, set count, and each set's type,
 * range, weight (within `tol.weightKg`), reps, duration and distance, by position. `updatedAt`, `trackKey` and
 * `nonIntegral` are ignored. One tolerance applies: on a desired set with a range and `reps` null, numeric reps in
 * `current` are accepted when `baseline` is null (a read-back right after the write) or equal `baseline`'s reps at the
 * same position (the server filled them at the last write and nothing changed them since, E19).
 * @param {NRoutine} desired
 * @param {NRoutine} current
 * @param {NRoutine | null} baseline
 * @param {{weightKg: number}} [tol] defaults to `{weightKg: WEIGHT_TOL_KG}`
 * @returns {DiffItem[]} empty when nothing differs
 */
export function writeDiffs(desired, current, baseline, tol) {
  const weightTol = typeof tol?.weightKg === 'number' && Number.isFinite(tol.weightKg) && tol.weightKg >= 0
    ? tol.weightKg
    : WEIGHT_TOL_KG;
  const items = [];
  const add = (path, want, have) => items.push({ path, desired: want, current: have });

  if ((desired.title ?? null) !== (current.title ?? null)) add('title', desired.title ?? null, current.title ?? null);
  if ((desired.folderId ?? null) !== (current.folderId ?? null)) {
    add('folderId', desired.folderId ?? null, current.folderId ?? null);
  }
  if (desired.note?.readable === true && current.note?.readable === true) {
    const want = desired.note.text ?? null;
    const have = current.note.text ?? null;
    if (want !== have) add('routineNote', want, have);
  }

  const wantExercises = arrayOf(desired.exercises);
  const haveExercises = arrayOf(current.exercises);
  const baseExercises = baseline === null || baseline === undefined ? null : arrayOf(baseline.exercises);
  if (wantExercises.length !== haveExercises.length) {
    add('exercises.length', wantExercises.length, haveExercises.length);
  }
  const wantPartners = supersetPartners(wantExercises);
  const havePartners = supersetPartners(haveExercises);

  for (let i = 0; i < Math.min(wantExercises.length, haveExercises.length); i += 1) {
    const want = wantExercises[i] ?? {};
    const have = haveExercises[i] ?? {};
    const at = `ex${i}`;
    if ((want.templateId ?? null) !== (have.templateId ?? null)) {
      add(`${at}.templateId`, want.templateId ?? null, have.templateId ?? null);
    }
    if ((want.restSeconds ?? 0) !== (have.restSeconds ?? 0)) {
      add(`${at}.restSeconds`, want.restSeconds ?? 0, have.restSeconds ?? 0);
    }
    if (wantPartners[i] !== havePartners[i]) add(`${at}.supersetId`, want.supersetId ?? null, have.supersetId ?? null);
    if ((want.note ?? null) !== (have.note ?? null)) add(`${at}.note`, want.note ?? null, have.note ?? null);

    const wantSets = arrayOf(want.sets);
    const haveSets = arrayOf(have.sets);
    const baseSets = baseExercises === null ? null : arrayOf(baseExercises[i]?.sets);
    if (wantSets.length !== haveSets.length) add(`${at}.sets.length`, wantSets.length, haveSets.length);
    for (let j = 0; j < Math.min(wantSets.length, haveSets.length); j += 1) {
      const wantSet = wantSets[j] ?? {};
      const haveSet = haveSets[j] ?? {};
      const baseSet = baseSets === null ? undefined : (baseSets[j] ?? null);
      const sp = `${at}.s${j}`;
      if ((wantSet.type ?? null) !== (haveSet.type ?? null)) add(`${sp}.type`, wantSet.type ?? null, haveSet.type ?? null);
      if (!sameRange(wantSet.repRange, haveSet.repRange)) {
        add(`${sp}.repRange`, wantSet.repRange ?? null, haveSet.repRange ?? null);
      }
      if (!sameWeight(wantSet.weightKg, haveSet.weightKg, weightTol)) {
        add(`${sp}.weightKg`, wantSet.weightKg ?? null, haveSet.weightKg ?? null);
      }
      if (!sameReps(wantSet, haveSet, baseSet)) add(`${sp}.reps`, wantSet.reps ?? null, haveSet.reps ?? null);
      if ((wantSet.durationSeconds ?? null) !== (haveSet.durationSeconds ?? null)) {
        add(`${sp}.durationSeconds`, wantSet.durationSeconds ?? null, haveSet.durationSeconds ?? null);
      }
      if ((wantSet.distanceMeters ?? null) !== (haveSet.distanceMeters ?? null)) {
        add(`${sp}.distanceMeters`, wantSet.distanceMeters ?? null, haveSet.distanceMeters ?? null);
      }
    }
  }
  return items;
}

function unwrapRoutine(src) {
  if (!isPlainObject(src)) throw new TypeError('canonRoutine expects a routine object');
  if (!Object.hasOwn(src, 'exercises') && Object.hasOwn(src, 'routine')) {
    const inner = src.routine;
    if (isPlainObject(inner)) return inner;
    if (Array.isArray(inner) && inner.length === 1 && isPlainObject(inner[0])) return inner[0];
  }
  return src;
}

function routineSet(raw, at, nonIntegral) {
  const set = isPlainObject(raw) ? raw : {};
  return {
    type: typeof set.type === 'string' ? set.type : null,
    weightKg: finiteNumber(set.weight_kg),
    reps: integerOrNull(set.reps, `${at}.reps`, nonIntegral),
    repRange: repRangeOf(set.rep_range, at, nonIntegral),
    durationSeconds: integerOrNull(set.duration_seconds, `${at}.durationSeconds`, nonIntegral),
    distanceMeters: integerOrNull(set.distance_meters, `${at}.distanceMeters`, nonIntegral),
  };
}

function repRangeOf(range, at, nonIntegral) {
  if (!isPlainObject(range)) return null;
  const start = integerOrNull(range.start, `${at}.repRange.start`, nonIntegral);
  if (start === null) return null;
  return { start, end: integerOrNull(range.end, `${at}.repRange.end`, nonIntegral) };
}

function rawSupersetId(exercise) {
  if (!isPlainObject(exercise)) return null;
  return finiteNumber(exercise.superset_id ?? exercise.supersets_id);
}

function supersetLabels(rawIds) {
  const labels = new Map();
  return rawIds.map((raw) => {
    if (raw === null) return null;
    if (!labels.has(raw)) labels.set(raw, labels.size);
    return labels.get(raw);
  });
}

function supersetPartners(exercises) {
  const members = new Map();
  exercises.forEach((exercise, i) => {
    const id = exercise?.supersetId;
    if (id === null || id === undefined) return;
    if (!members.has(id)) members.set(id, []);
    members.get(id).push(i);
  });
  return exercises.map((exercise, i) => {
    const id = exercise?.supersetId;
    if (id === null || id === undefined) return '';
    return members.get(id).filter((j) => j !== i).join(',');
  });
}

function sameRange(a, b) {
  const left = a ?? null;
  const right = b ?? null;
  if (left === null || right === null) return left === right;
  return (left.start ?? null) === (right.start ?? null) && (left.end ?? null) === (right.end ?? null);
}

function sameWeight(a, b, tol) {
  const left = a ?? null;
  const right = b ?? null;
  if (left === null || right === null) return left === right;
  return Math.abs(left - right) <= tol + FLOAT_SLACK_KG;
}

function sameReps(want, have, baseSet) {
  const wantReps = want.reps ?? null;
  const haveReps = have.reps ?? null;
  if (wantReps === haveReps) return true;
  const serverFillable = wantReps === null && (want.repRange ?? null) !== null && haveReps !== null;
  if (!serverFillable) return false;
  if (baseSet === undefined) return true;
  return baseSet !== null && (baseSet.reps ?? null) === haveReps;
}

function ordered(list) {
  const indexes = list.map((item) => (isPlainObject(item) ? finiteNumber(item.index) : null));
  if (list.length === 0 || indexes.some((index) => index === null)) return [...list];
  return list
    .map((item, position) => ({ item, index: indexes[position], position }))
    .sort((a, b) => a.index - b.index || a.position - b.position)
    .map((entry) => entry.item);
}

function normalizeNote(text) {
  if (typeof text !== 'string') return null;
  const lines = text.normalize('NFC').replace(/\r\n?/g, '\n').split('\n');
  const joined = lines.map((line) => line.replace(TRAILING_BLANKS, '')).join('\n').trim();
  return joined === '' ? null : joined;
}

function titleText(value) {
  return typeof value === 'string' ? value.normalize('NFC').trim() : null;
}

function idText(value) {
  if (typeof value === 'string') return value === '' ? null : value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

function isoOrNull(value) {
  const ms = parseInstant(value);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

function finiteNumber(value) {
  let n = null;
  if (typeof value === 'number') n = value;
  else if (typeof value === 'string' && NUMERIC_TEXT.test(value.trim())) n = Number(value.trim());
  if (n === null || !Number.isFinite(n)) return null;
  return n === 0 ? 0 : n;
}

function integerOrNull(value, path, nonIntegral) {
  const n = finiteNumber(value);
  if (n === null) return null;
  const rounded = Math.round(n);
  if (rounded !== n) nonIntegral.push(path);
  return rounded === 0 ? 0 : rounded;
}

function arrayOf(value) {
  return Array.isArray(value) ? value : [];
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
