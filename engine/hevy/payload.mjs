import { fail } from '../util/errors.mjs';
import {
  CREATABLE_TYPES,
  CREATE_SIDE_TYPE,
  HEVY_EQUIPMENT,
  HEVY_MUSCLE_GROUPS,
  REQUEST_BODY_KEYS,
  SET_TYPES,
} from './config.mjs';

/**
 * @typedef {object} DesiredSet
 * @property {'warmup' | 'normal' | 'failure' | 'dropset'} type
 * @property {number | null} [weightKg] kilograms, already converted from the prescribed load (`cToKg`, unrounded)
 * @property {number | null} [reps]
 * @property {{start: number | null, end: number | null} | null} [repRange]
 * @property {number | null} [durationSeconds]
 * @property {number | null} [distanceMeters]
 */

/**
 * @typedef {object} DesiredExercise
 * @property {string} templateId
 * @property {number | string | null} [supersetId] any label shared by the members of one superset; `supersetGroup`
 *   is read when `supersetId` is absent
 * @property {number | null} [restSeconds]
 * @property {string | null} [note] the exercise note; `notes` is read when `note` holds no text
 * @property {DesiredSet[]} sets
 */

/**
 * The desired routine (the NRoutine of [SYN 4.1] with the note texts): unknown keys are ignored.
 * @typedef {object} DesiredRoutine
 * @property {string} title
 * @property {number | null} folderId
 * @property {string | null} [routineNote] the routine-level note; `notes`, then a string `note`, are read when it
 *   holds no text
 * @property {DesiredExercise[]} exercises
 */

const WRITE_SHAPES = Object.freeze({
  post_folder: { envelope: 'routine_folder', keys: REQUEST_BODY_KEYS.folder },
  post_routine: { envelope: 'routine', keys: REQUEST_BODY_KEYS.routine },
  put_routine: { envelope: 'routine', keys: REQUEST_BODY_KEYS.routine },
  post_template: { envelope: 'exercise', keys: REQUEST_BODY_KEYS.template },
});
const MAX_CUSTOM_TITLE_CHARS = 250;

/**
 * The routine request body (DESIGN.md 7.4; H-RT-4, H-RT-5, H-RT-7): every allow-listed field written explicitly and
 * nothing else, the same complete routine for POST and PUT. The routine-level `notes` is always a string (`""` when
 * the plan has none); `custom_metric` is `null`; superset ids are renumbered from 0 in order of first appearance; a
 * ranged set carries `rep_range: {start, end}` with `reps: null`, an unranged set omits `rep_range`, and in an
 * exercise with any ranged set an unranged set with `n` reps is sent as `{n, n}`, so no exercise mixes the two
 * (GEN 2.7). `weight_kg` is sent as given. The input is not changed.
 * @param {DesiredRoutine} desired
 * @param {'post' | 'put'} mode
 * @returns {{routine: {title: string, folder_id: number | null, notes: string, exercises: object[]}}}
 * @throws {import('../util/errors.mjs').EngineError} NON_FINITE_NUMBER (NaN or ±Infinity anywhere; exit 70),
 *   INVALID_PRESCRIPTION (an exercise mixes ranged sets with a set that has no reps)
 * @throws {TypeError} on input of the wrong shape (an engine bug)
 */
export function buildRoutineBody(desired, mode) {
  if (mode !== 'post' && mode !== 'put') throw new TypeError(`buildRoutineBody: mode must be "post" or "put", not ${String(mode)}`);
  if (!isPlainObject(desired)) throw new TypeError('buildRoutineBody: the desired routine must be an object');
  const title = requiredText(desired.title, 'the routine title');
  const folderId = integerOrNull(desired.folderId, '$.routine.folder_id');
  const notes = firstText(desired.routineNote, desired.notes, desired.note) ?? '';
  if (!Array.isArray(desired.exercises)) throw new TypeError('buildRoutineBody: exercises must be an array');
  const supersets = new Map();
  const exercises = desired.exercises.map((exercise, index) => exerciseBody(exercise, index, supersets));
  return { routine: { title, folder_id: folderId, notes, exercises } };
}

/**
 * @param {string} title the folder title, sent exactly as given
 * @returns {{routine_folder: {title: string}}}
 * @throws {TypeError} for a missing or blank title
 */
export function buildFolderBody(title) {
  return { routine_folder: { title: requiredText(title, 'the folder title') } };
}

/**
 * The custom-template request body of an unresolved database entry [TAX T13]: the entry's `customTitle`, the
 * create-side name of its type (D-015: `bodyweight_weighted` becomes `bodyweight_reps`, `bodyweight_assisted`
 * becomes `bodyweight_assisted_reps`), its equipment class's Hevy default, the Hevy group of its first primary muscle,
 * and the distinct Hevy groups of the other primaries and the secondaries, without that group, sorted by code units.
 * @param {object} entry a database entry (DESIGN.md 6a) whose `hevy.status` is `unresolved`
 * @param {object} taxonomy the loaded taxonomy (its `muscle(id)` lookup, or its `muscles` list, and its
 *   `equipmentClasses`)
 * @returns {{exercise: {title: string, exercise_type: string, equipment_category: string, muscle_group: string,
 *   other_muscles: string[]}}}
 * @throws {TypeError} for an entry or taxonomy that cannot be projected (a resolved entry, a type Hevy cannot create,
 *   an unknown muscle or equipment class)
 */
export function buildCustomTemplateBody(entry, taxonomy) {
  if (!isPlainObject(entry) || !isPlainObject(entry.hevy)) throw new TypeError('buildCustomTemplateBody: the entry has no hevy block');
  if (entry.hevy.status !== 'unresolved') {
    throw new TypeError(`buildCustomTemplateBody: entry ${String(entry.id)} is not unresolved, so it needs no custom exercise`);
  }
  if (taxonomy === null || typeof taxonomy !== 'object') throw new TypeError('buildCustomTemplateBody: a taxonomy is required');
  const title = requiredText(entry.hevy.customTitle, 'the custom exercise title');
  if (title.length > MAX_CUSTOM_TITLE_CHARS) {
    throw new TypeError(`buildCustomTemplateBody: a custom exercise title has at most ${MAX_CUSTOM_TITLE_CHARS} characters`);
  }
  const groups = new Set(listOr(taxonomy.hevy?.muscleGroups, HEVY_MUSCLE_GROUPS));
  const primary = Array.isArray(entry.muscles?.primary) ? entry.muscles.primary : [];
  const secondary = Array.isArray(entry.muscles?.secondary) ? entry.muscles.secondary : [];
  if (primary.length === 0) throw new TypeError(`buildCustomTemplateBody: entry ${String(entry.id)} has no primary muscle`);
  const muscleGroup = hevyGroupOf(primary[0], taxonomy, groups);
  const others = new Set([...primary.slice(1), ...secondary].map((id) => hevyGroupOf(id, taxonomy, groups)));
  others.delete(muscleGroup);
  return {
    exercise: {
      title,
      exercise_type: createSideType(entry.hevy.type, taxonomy),
      equipment_category: hevyEquipmentOf(entry.equipment?.class, taxonomy),
      muscle_group: muscleGroup,
      other_muscles: [...others].sort(),
    },
  };
}

/**
 * The write guard's check of a request body (R-11-044): the one envelope key of the write kind, only allow-listed
 * keys at every level (H-RT-7: Hevy refuses unknown keys), and only finite numbers. Values are not otherwise judged:
 * Hevy's own validation answers those with a 400.
 * @param {'post_folder' | 'post_routine' | 'put_routine' | 'post_template'} kind
 * @param {any} body
 * @param {{method: string, path: string}} where the endpoint, for the error's details
 * @throws {import('../util/errors.mjs').EngineError} WRITE_GUARD (a key outside the allow-list, or a body of the
 *   wrong shape; `details.field` names the key, never a value), NON_FINITE_NUMBER
 */
export function checkRequestBody(kind, body, where) {
  const shape = WRITE_SHAPES[kind];
  if (shape === undefined) throw new TypeError(`checkRequestBody: ${String(kind)} is not a write kind`);
  if (!isPlainObject(body)) refuseBody(where, '$');
  for (const name of Object.keys(body)) {
    if (name !== shape.envelope) refuseBody(where, `$.${name}`);
  }
  const root = body[shape.envelope];
  const at = `$.${shape.envelope}`;
  if (!isPlainObject(root)) refuseBody(where, at);
  checkKeys(root, shape.keys, at, where);
  if (shape.envelope === 'routine') checkRoutineParts(root, at, where);
  if (shape.envelope === 'exercise' && root.other_muscles !== undefined && !Array.isArray(root.other_muscles)) {
    refuseBody(where, `${at}.other_muscles`);
  }
  checkValues(body, '$', where);
}

function exerciseBody(exercise, index, supersets) {
  const at = `$.routine.exercises[${index}]`;
  if (!isPlainObject(exercise)) throw new TypeError(`buildRoutineBody: ${at} must be an object`);
  const templateId = requiredText(exercise.templateId, `the template id of ${at}`);
  const group = exercise.supersetId !== undefined ? exercise.supersetId : exercise.supersetGroup;
  const supersetId = supersetNumber(group, supersets, `${at}.superset_id`);
  const restSeconds = integerOrNull(exercise.restSeconds, `${at}.rest_seconds`);
  const note = firstText(exercise.note, exercise.notes);
  if (!Array.isArray(exercise.sets)) throw new TypeError(`buildRoutineBody: ${at}.sets must be an array`);
  const ranged = exercise.sets.some((set) => isPlainObject(set) && set.repRange !== undefined && set.repRange !== null);
  const sets = exercise.sets.map((set, k) => setBody(set, ranged, `${at}.sets[${k}]`, index));
  return { exercise_template_id: templateId, superset_id: supersetId, rest_seconds: restSeconds, notes: note, sets };
}

function setBody(set, ranged, at, exerciseIndex) {
  if (!isPlainObject(set)) throw new TypeError(`buildRoutineBody: ${at} must be an object`);
  if (!SET_TYPES.includes(set.type)) throw new TypeError(`buildRoutineBody: ${at}.type must be one of ${SET_TYPES.join(', ')}`);
  const weightKg = finiteOrNull(set.weightKg, `${at}.weight_kg`);
  const reps = integerOrNull(set.reps, `${at}.reps`);
  let range = rangeOf(set.repRange, `${at}.rep_range`);
  const distanceMeters = integerOrNull(set.distanceMeters, `${at}.distance_meters`);
  const durationSeconds = integerOrNull(set.durationSeconds, `${at}.duration_seconds`);
  const body = { type: set.type, weight_kg: weightKg, reps, distance_meters: distanceMeters, duration_seconds: durationSeconds, custom_metric: null };
  if (!ranged) return body;
  if (range === null) {
    if (reps === null) {
      fail(
        'INVALID_PRESCRIPTION',
        `Exercise ${exerciseIndex + 1} of the routine has sets with a rep range and a set without reps, which Hevy ` +
          'would show as a mixed exercise, so the routine was not built; nothing was sent.',
        { exercise: exerciseIndex },
      );
    }
    range = { start: reps, end: reps };
  }
  return { ...body, reps: null, rep_range: range };
}

function rangeOf(value, at) {
  if (value === undefined || value === null) return null;
  if (!isPlainObject(value)) throw new TypeError(`buildRoutineBody: ${at} must be {start, end} or null`);
  return { start: integerOrNull(value.start, `${at}.start`), end: integerOrNull(value.end, `${at}.end`) };
}

function supersetNumber(group, supersets, at) {
  if (group === undefined || group === null) return null;
  if (typeof group === 'number') nonFiniteCheck(group, at);
  else if (typeof group !== 'string') throw new TypeError(`buildRoutineBody: ${at} must be a number, a string or null`);
  if (!supersets.has(group)) supersets.set(group, supersets.size);
  return supersets.get(group);
}

function integerOrNull(value, at) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number') throw new TypeError(`buildRoutineBody: ${at} must be a number or null`);
  nonFiniteCheck(value, at);
  if (!Number.isInteger(value)) throw new TypeError(`buildRoutineBody: ${at} must be an integer`);
  return value;
}

function finiteOrNull(value, at) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'number') throw new TypeError(`buildRoutineBody: ${at} must be a number or null`);
  nonFiniteCheck(value, at);
  return value;
}

function nonFiniteCheck(value, at) {
  if (!Number.isFinite(value)) {
    fail('NON_FINITE_NUMBER', `A number at ${at} is not finite (${value}); nothing was built or sent.`, { path: at });
  }
}

function requiredText(value, what) {
  if (typeof value !== 'string' || value.trim() === '') throw new TypeError(`${what} must be a non-empty string`);
  return value;
}

function firstText(...values) {
  for (const value of values) if (typeof value === 'string') return value;
  return null;
}

function createSideType(type, taxonomy) {
  const createSide = { ...CREATE_SIDE_TYPE };
  const aliases = taxonomy.hevy?.typeAliases;
  if (isPlainObject(aliases)) {
    for (const [createName, readName] of Object.entries(aliases)) createSide[readName] = createName;
  }
  const name = typeof type === 'string' && Object.hasOwn(createSide, type) ? createSide[type] : type;
  if (!CREATABLE_TYPES.includes(name)) {
    throw new TypeError(`buildCustomTemplateBody: Hevy cannot create a custom exercise of type ${String(type)}`);
  }
  return name;
}

function hevyEquipmentOf(classId, taxonomy) {
  const classes = Array.isArray(taxonomy.equipmentClasses) ? taxonomy.equipmentClasses : [];
  const cls = classes.find((candidate) => candidate?.id === classId);
  const equipment = cls?.hevyDefault;
  if (!listOr(taxonomy.hevy?.equipment, HEVY_EQUIPMENT).includes(equipment)) {
    throw new TypeError(`buildCustomTemplateBody: equipment class ${String(classId)} has no Hevy equipment category`);
  }
  return equipment;
}

function hevyGroupOf(muscleId, taxonomy, groups) {
  const record =
    (typeof taxonomy.muscle === 'function' ? taxonomy.muscle(muscleId) : null) ??
    findById(taxonomy.muscles, muscleId) ??
    findById(taxonomy.buckets, muscleId);
  const group = record?.hevyGroup;
  if (!groups.has(group)) throw new TypeError(`buildCustomTemplateBody: muscle ${String(muscleId)} has no Hevy muscle group`);
  return group;
}

function findById(list, id) {
  return Array.isArray(list) ? (list.find((item) => item?.id === id) ?? null) : null;
}

function listOr(value, fallback) {
  return Array.isArray(value) && value.length > 0 ? value : fallback;
}

function checkRoutineParts(routine, at, where) {
  if (routine.exercises === undefined) return;
  if (!Array.isArray(routine.exercises)) refuseBody(where, `${at}.exercises`);
  routine.exercises.forEach((exercise, i) => {
    const exerciseAt = `${at}.exercises[${i}]`;
    if (!isPlainObject(exercise)) refuseBody(where, exerciseAt);
    checkKeys(exercise, REQUEST_BODY_KEYS.exercise, exerciseAt, where);
    if (exercise.sets === undefined) return;
    if (!Array.isArray(exercise.sets)) refuseBody(where, `${exerciseAt}.sets`);
    exercise.sets.forEach((set, k) => {
      const setAt = `${exerciseAt}.sets[${k}]`;
      if (!isPlainObject(set)) refuseBody(where, setAt);
      checkKeys(set, REQUEST_BODY_KEYS.set, setAt, where);
      if (set.rep_range === undefined || set.rep_range === null) return;
      if (!isPlainObject(set.rep_range)) refuseBody(where, `${setAt}.rep_range`);
      checkKeys(set.rep_range, REQUEST_BODY_KEYS.repRange, `${setAt}.rep_range`, where);
    });
  });
}

function checkKeys(object, allowed, at, where) {
  for (const name of Object.keys(object)) {
    if (!allowed.includes(name)) refuseBody(where, `${at}.${name}`);
  }
}

function checkValues(value, at, where) {
  if (typeof value === 'number') {
    nonFiniteCheck(value, at);
    return;
  }
  if (value === null || value === undefined || typeof value === 'string' || typeof value === 'boolean') return;
  if (Array.isArray(value)) {
    value.forEach((item, i) => checkValues(item, `${at}[${i}]`, where));
    return;
  }
  if (!isPlainObject(value)) refuseBody(where, at);
  for (const [name, item] of Object.entries(value)) checkValues(item, `${at}.${name}`, where);
}

function refuseBody(where, field) {
  fail(
    'WRITE_GUARD',
    `The request to ${where.method} ${where.path} has a field Hevy does not accept, or a part of the wrong shape ` +
      `(${field}), so nothing was sent.`,
    { method: where.method, path: where.path, field },
  );
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
