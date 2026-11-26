/**
 * The seeded workout simulator (docs/DESIGN.md section 12.2). It drives the local fake's FakeControl the way a lifter
 * uses the Hevy app: workouts through `logWorkout` (so Hevy's automatic routine update happens as in the app), in-app
 * edits, deleted routines and amended or deleted workouts at their scheduled weeks. All randomness is mulberry32 seeded
 * from `seed`; every timestamp comes from the fake's clock, moved forward only; dates are UTC.
 *
 * DESIGN.md 12.2 records the calendar, the lifter model, the edits, the events and the timing; the readings it leaves
 * to this module:
 * - Training days are planned for the active sessions in plan order (round robin), each training day for the session
 *   after the previous day's, starting at the first active session or at a previous run's `carry.nextSession` (a
 *   retired one hands on to the next active session after it; a key the plan lacks starts at the first).
 * - The plan's prescription is rendered as [PRO 2.14] renders it, with `effort.rirCap` from data/rules.json, and the
 *   lifter works at the rendered effort as it stands. A slot's `extraRir` is the injury reserve its track's effort
 *   already holds (the generator adds it there and the validator's C2 checks it), so it reaches the lifter through
 *   that effort and is never added again; an overlay's effort therefore stays within the cap. The back-off sets of a
 *   top-set track are done at [PRO 2.9]'s back-off effort (from the rules' `rx.topBackoff` and the entry's strength
 *   RIR, as the engine computes it), and their load follows the top load by its relation wherever the plan does not
 *   hold it: under an overlay, and for a top load the lifter chose itself. Under an overlay the top set stays one set
 *   and the back-off sets are the rest of the scaled set count.
 * - A workout lasts the time model's estimate of what was performed, plus noise: the [GEN 2.8] formulas with the
 *   `time.*`, `superset.minRoundRestSec` and `rest.grid` values of data/rules.json, each exercise's transition from its
 *   database entry's `setup` (by the slot's entry, else by template id; Hevy's equipment gives a guess only for a
 *   template outside the database) and, outside the plan, the entry's `unilateral`. A pair laid out as [GEN 2.10] lays
 *   it out (exactly one member with a rest) rests that member's timer between rounds (4.10 `pairSec`); a superset
 *   group of three or more is timed as straight sets. With a session cap, noise never takes a workout past the longer
 *   of the estimate and the cap, so a session runs over the cap only in `overCapWeeks` (1.15 to 1.45 times the longer
 *   of the two, at most 2.9 times the cap) or when what was performed runs longer (sets or exercises added in the app).
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { deriveSeed, randomSource } from './prng.mjs';
import {
  DEFAULT_BODYWEIGHT_KG,
  DEFAULT_EFFORT,
  DEFAULT_TRAINING_DAYS,
  DEFAULT_UPDATE_CHANGES,
  DROP_SET_FATIGUE,
  DROP_SET_LOAD_SHARE,
  LB_DIVISOR,
  LB_TO_KG,
  MAX_REPS,
  SELF_PROGRESS_EXTRA_REPS,
  SOME_RPE_SHARE,
  anchorE1rm,
  anchorHold,
  defaultE1rmKg,
  defaultGrid,
  effectiveLoadFor,
  enteredFromKg,
  growthFactor,
  holdFor,
  kgOf,
  normaliseBehaviour,
  poundFactorFor,
  repsAt,
  repsTypo,
  rpeFor,
  stallsLift,
  storedKg,
  weightTypo,
} from './behaviours.mjs';

/**
 * @typedef {import('./behaviours.mjs').Behaviour} Behaviour
 * @typedef {{now(): string, advance(ms: number): void}} FakeClock
 * @typedef {{clock: FakeClock, logWorkout(x: object): object, snapshot(): object, appEdit?: Function,
 *   webEditorSave?: Function, deleteRoutine?: Function, deleteFolder?: Function, editWorkout?: Function,
 *   deleteWorkout?: Function}} FakeControl
 * @typedef {{type: 'workout', week: number, date: string, session: string, routineId: string | null,
 *   workoutId: string | null, startTime: string, endTime: string, minutes: number, overCap: boolean, ticked: boolean,
 *   structure: 'keep' | 'update'}
 *   | {type: 'missed', week: number, date: string, session: string, routineId: string | null,
 *     reason: 'adherence' | 'missWeek' | 'layoff'}
 *   | {type: 'layoff', from: string, to: string, days: number}
 *   | {type: 'pain', week: number, date: string, region: string, quality: string}
 *   | {type: 'edit', week: number, date: string, op: string, skipped?: string, [detail: string]: any}
 *   | {type: 'strength', date: string, templates: Record<string, {e1rmKg?: number, holdSec?: number}>,
 *     carry: import('./behaviours.mjs').Carry}} SimEvent
 */

const DAY_MS = 86_400_000;
const BP_ONE = 10_000;
const SESSION_START_SEC = 17 * 3600 + 30 * 60;
const START_JITTER_SEC = 1200;
const EDIT_TIME_SEC = 8 * 3600;
const SAVE_DELAY_SEC = [10, 59];
const DEFAULT_REST_SEC = 90;
const DEFAULT_REPS = 10;
const DEFAULT_WARMUP_REPS = 5;
const DEFAULT_ADDED_SETS = 3;
const DEFAULT_TIMED_SEC = 45;
const OVER_CAP_FACTOR = [1.15, 1.45];
const OVER_CAP_LIMIT = 2.9;
const MIN_WORKOUT_SEC = 60;
const MIN_ASSIST_SHARE = 0.1;
const MIN_EFFECTIVE_KG = 0.5;
const DATA_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'data');
const SLICE_NAME = /^[a-z][a-z0-9]*(-[a-z0-9]+)*$/;
const SETUP_BY_EQUIPMENT = Object.freeze({
  barbell: 'high', machine: 'medium', plate: 'medium', other: 'medium', suspension: 'medium', dumbbell: 'low',
  kettlebell: 'low', none: 'low', resistance_band: 'low',
});
const GUESSED_SETUP = 'medium';
const REP_TYPES = new Set(['weight_reps', 'reps_only', 'bodyweight_weighted', 'bodyweight_assisted']);
const LOADED_TYPES = new Set(['weight_reps', 'bodyweight_weighted', 'bodyweight_assisted', 'weight_duration',
  'short_distance_weight']);
const RAMP_TYPES = new Set(['weight_reps', 'bodyweight_weighted']);
const TIMED_TYPES = new Set(['duration', 'weight_duration']);
const CARRY_TYPES = new Set(['weight_duration', 'short_distance_weight']);
const SET_TYPES = new Set(['warmup', 'normal', 'failure', 'dropset']);
const WORKING_KINDS = new Set(['reps', 'hold', 'carry', 'plain']);

function dayNumberOf(ymd, what) {
  const ms = typeof ymd === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(ymd) ? Date.parse(`${ymd}T00:00:00Z`) : NaN;
  if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 10) !== ymd) {
    throw new RangeError(`${what} must be a date YYYY-MM-DD, got ${String(ymd)}`);
  }
  return ms / DAY_MS;
}

const isoDate = (day) => new Date(day * DAY_MS).toISOString().slice(0, 10);
const isoInstant = (ms) => `${new Date(ms).toISOString().slice(0, 19)}Z`;
const weekdayOf = (day) => (((day + 4) % 7) + 7) % 7;
const round2 = (x) => Math.round(x * 100) / 100;
const round4 = (x) => Math.round(x * 10000) / 10000;
const plainCopy = (value) => JSON.parse(JSON.stringify(value));

function clockMs(clock) {
  const ms = Date.parse(clock.now());
  if (!Number.isFinite(ms)) throw new RangeError('the fake clock returned something that is not an ISO instant');
  return ms;
}

function advanceTo(clock, ms) {
  const now = clockMs(clock);
  if (ms > now) clock.advance(ms - now);
}

let sharedData = null;

function readData(...parts) {
  try {
    return JSON.parse(fs.readFileSync(path.join(DATA_DIR, ...parts), 'utf8'));
  } catch (error) {
    throw new Error(`the simulator could not read ${['data', ...parts].join('/')}: ${error.message}`);
  }
}

function restGridOf(grid) {
  const values = new Set();
  for (const segment of Array.isArray(grid?.segments) ? grid.segments : []) {
    const [from, to, step] = Array.isArray(segment) ? segment : [];
    if (from < to && step > 0) {
      for (let value = from; value <= to; value += step) values.add(value);
    } else {
      values.add(from);
      values.add(to);
    }
  }
  const out = [...values].filter((value) => Number.isFinite(value) && value <= grid?.max).sort((a, b) => a - b);
  if (out.length === 0) throw new Error('data/rules.json rest.grid gives the simulator no rest value');
  return Object.freeze(out);
}

function readRules() {
  const parameters = readData('rules.json')?.parameters ?? {};
  const value = (key) => {
    const record = Object.hasOwn(parameters, key) ? parameters[key] : null;
    if (record === null || typeof record !== 'object' || record.value === undefined) {
      throw new Error(`data/rules.json has no ${key}, which the simulator reads`);
    }
    return record.value;
  };
  const amount = (x, key) => {
    if (typeof x !== 'number' || !Number.isFinite(x) || x < 0) {
      throw new Error(`data/rules.json ${key} must be a number of 0 or more, not ${JSON.stringify(x)}`);
    }
    return x;
  };
  const number = (key) => amount(value(key), key);
  const pair = (x, key) => {
    if (!Array.isArray(x) || x.length !== 2) throw new Error(`data/rules.json ${key} must be a pair of numbers`);
    return Object.freeze([amount(x[0], key), amount(x[1], key)]);
  };
  const transitionSec = value('time.transitionSec');
  const topBackoff = value('rx.topBackoff');
  return Object.freeze({
    generalWarmupSec: number('time.generalWarmupSec'),
    warmupSetSec: number('time.warmupSetSec'),
    setOverheadSec: number('time.setOverheadSec'),
    secPerRep: number('time.secPerRep'),
    unilateralSwitchSec: number('time.unilateralSwitchSec'),
    changeoverSec: number('time.changeoverSec'),
    carrySecPerMetre: number('time.carrySecPerMetre'),
    minRoundRestSec: number('superset.minRoundRestSec'),
    transitionSec: Object.freeze(Object.fromEntries(['low', 'medium', 'high']
      .map((setup) => [setup, amount(transitionSec?.[setup], `time.transitionSec.${setup}`)]))),
    restGrid: restGridOf(value('rest.grid')),
    rirCap: number('effort.rirCap'),
    epleyDivisor: number('strengthModel.epleyDivisor'),
    topRir: pair(topBackoff?.topRir, 'rx.topBackoff.topRir'),
    backoffRir: pair(topBackoff?.backoffRir, 'rx.topBackoff.backoffRir'),
  });
}

function readEntries() {
  const slices = readData('exercises', 'manifest.json')?.slices;
  const byId = new Map();
  const byTemplate = new Map();
  for (const slice of Array.isArray(slices) ? slices : []) {
    if (typeof slice !== 'string' || !SLICE_NAME.test(slice)) continue;
    if (!fs.existsSync(path.join(DATA_DIR, 'exercises', `${slice}.json`))) continue;
    const entries = readData('exercises', `${slice}.json`)?.entries;
    for (const entry of Array.isArray(entries) ? entries : []) {
      if (entry === null || typeof entry !== 'object') continue;
      const rir = entry.coaching?.defaults?.strength?.rir;
      const rirPair = Array.isArray(rir) && rir.length === 2 && rir.every(Number.isFinite);
      const info = Object.freeze({
        setup: typeof entry.setup === 'string' ? entry.setup : null,
        unilateral: entry.unilateral === true,
        strengthRir: rirPair ? Object.freeze([...rir]) : null,
      });
      if (typeof entry.id === 'string' && !byId.has(entry.id)) byId.set(entry.id, info);
      const templateId = entry.hevy?.templateId;
      if (typeof templateId === 'string' && !byTemplate.has(templateId)) byTemplate.set(templateId, info);
    }
  }
  return Object.freeze({ byId, byTemplate });
}

/** The rules values and database facts the simulator reads, loaded once per process. */
function dataModel() {
  if (sharedData === null) sharedData = Object.freeze({ rules: readRules(), entries: readEntries() });
  return sharedData;
}

function entryOf(ctx, entryId, templateId) {
  const { byId, byTemplate } = ctx.data.entries;
  return (typeof entryId === 'string' ? byId.get(entryId) : undefined) ?? byTemplate.get(templateId) ?? null;
}

function setupOf(ctx, entry, equipment) {
  if (typeof entry?.setup === 'string' && Object.hasOwn(ctx.data.rules.transitionSec, entry.setup)) return entry.setup;
  return SETUP_BY_EQUIPMENT[equipment] ?? GUESSED_SETUP;
}

function gridLoads(grid) {
  return [...grid.loads].sort((a, b) => a - b);
}

function gridFloor(grid, x) {
  if (!grid) return Math.max(0, Math.floor(x));
  if (grid.kind === 'list') {
    const loads = gridLoads(grid);
    let best = loads[0];
    for (const load of loads) if (load <= x + 1e-9) best = load;
    return best;
  }
  if (x <= grid.base) return grid.base;
  const value = grid.base + Math.floor((x - grid.base) / grid.step + 1e-9) * grid.step;
  return grid.max !== null && grid.max !== undefined ? Math.min(value, grid.max) : value;
}

function gridCeil(grid, x) {
  if (!grid) return Math.max(0, Math.ceil(x));
  if (grid.kind === 'list') {
    const loads = gridLoads(grid);
    return loads.find((load) => load >= x - 1e-9) ?? loads[loads.length - 1];
  }
  if (x <= grid.base) return grid.base;
  const value = grid.base + Math.ceil((x - grid.base) / grid.step - 1e-9) * grid.step;
  return grid.max !== null && grid.max !== undefined ? Math.min(value, grid.max) : value;
}

function gridAbove(grid, x) {
  const up = gridCeil(grid, x + 1e-6);
  return up > x + 1e-9 ? up : null;
}

function gridStep(grid) {
  if (!grid) return 100;
  if (grid.kind === 'list') {
    const loads = gridLoads(grid);
    return loads.length > 1 ? loads[1] - loads[0] : 100;
  }
  return grid.step;
}

function checkFake(fake) {
  const usable = fake !== null && typeof fake === 'object' && typeof fake.logWorkout === 'function'
    && typeof fake.snapshot === 'function';
  if (!usable) {
    throw new TypeError('fake must be the local fake\'s FakeControl (startFakeHevy(...).control)');
  }
  const clock = fake.clock;
  if (clock === null || typeof clock !== 'object' || typeof clock.now !== 'function'
    || typeof clock.advance !== 'function') {
    throw new TypeError('fake.clock must be the fake\'s FakeClock ({now(), advance(ms)})');
  }
}

function checkCommon({ fake, startDate, weeks, seed }) {
  checkFake(fake);
  const startDay = dayNumberOf(startDate, 'startDate');
  if (!Number.isInteger(weeks) || weeks < 0) {
    throw new RangeError(`weeks must be an integer of 0 or more, got ${String(weeks)}`);
  }
  if (!Number.isInteger(seed)) throw new TypeError(`seed must be an integer, got ${String(seed)}`);
  return startDay;
}

function checkPlan(plan, behaviour) {
  const sessions = plan?.prescription?.sessions;
  const tracks = plan?.prescription?.tracks;
  if (!Array.isArray(sessions) || tracks === null || typeof tracks !== 'object') {
    throw new TypeError('plan must be a plan file (prescription.sessions and prescription.tracks)');
  }
  const keys = new Set(sessions.map((session) => session.key));
  for (const { week, op } of behaviour.edits) {
    if (op.session !== undefined && !keys.has(op.session)) {
      throw new RangeError(
        `behaviour.edits: week ${week} names session ${JSON.stringify(op.session)}, which the plan does not have`,
      );
    }
  }
}

function readAccount(ctx) {
  const snap = ctx.fake.snapshot();
  ctx.routines = new Map((snap.routines ?? []).map((routine) => [routine.id, routine]));
  ctx.routineOrder = (snap.routines ?? []).map((routine) => routine.id);
  ctx.templates = new Map((snap.templates ?? []).map((template) => [template.id, template]));
  for (const id of snap.deleted?.routines ?? []) ctx.deletedRoutines.add(id);
  ctx.accountWorkouts = snap.workouts ?? [];
  ctx.measurements = snap.bodyMeasurements ?? [];
  ctx.structureStale = false;
  ctx.valuesStale = false;
}

function templateInfo(ctx, templateId, fallbackType) {
  const template = ctx.templates.get(templateId);
  return {
    type: template?.type ?? fallbackType ?? 'weight_reps',
    equipment: template?.equipment ?? 'other',
    muscle: template?.primary_muscle_group ?? 'other',
  };
}

function lastLoggedSets(ctx, templateId) {
  if (ctx.lastSets.has(templateId)) return ctx.lastSets.get(templateId);
  for (const workout of ctx.accountWorkouts) {
    const exercise = (workout.exercises ?? []).find((candidate) => candidate.exercise_template_id === templateId);
    if (exercise) {
      ctx.lastSets.set(templateId, exercise.sets ?? []);
      return exercise.sets ?? [];
    }
  }
  ctx.lastSets.set(templateId, []);
  return [];
}

function liveRoutine(ctx, routineId) {
  if (routineId === null || ctx.deletedRoutines.has(routineId)) return null;
  return ctx.routines.get(routineId) ?? null;
}

function trackBodyweightC(ctx, track) {
  if (Number.isFinite(track.bodyweight)) return track.bodyweight;
  return Math.round((track.unit === 'lb' ? ctx.bodyweightKg / LB_TO_KG : ctx.bodyweightKg) * 100);
}

function nearestNotHarder(grid, x, base, assisted) {
  if (assisted) {
    const up = gridCeil(grid, x);
    const down = gridFloor(grid, x);
    const candidates = [up, down].filter((value) => value >= base - 1e-9);
    if (candidates.length === 0) return base;
    return candidates.reduce((best, value) => {
      const gap = Math.abs(value - x) - Math.abs(best - x);
      return gap < -1e-9 || (Math.abs(gap) <= 1e-9 && value > best) ? value : best;
    });
  }
  const down = gridFloor(grid, x);
  const up = gridAbove(grid, x);
  if (up !== null && up <= base + 1e-9 && Math.abs(up - x) < Math.abs(down - x) - 1e-9) return up;
  return Math.min(down, base);
}

function scaleLoad(ctx, track, load, bp, mode) {
  if (load === null || load === undefined || bp >= BP_ONE) return load ?? null;
  const grid = track.grid ?? null;
  const type = track.templateType;
  const factor = bp / BP_ONE;
  if (type === 'bodyweight_weighted' || type === 'bodyweight_assisted') {
    const bodyweight = trackBodyweightC(ctx, track);
    if (type === 'bodyweight_weighted') {
      const x = (bodyweight + load) * factor - bodyweight;
      if (x <= 0) return 0;
      if (mode === 'easier') return x < gridFloor(grid, 0) ? 0 : gridFloor(grid, x);
      return nearestNotHarder(grid, x, load, false);
    }
    const x = bodyweight - (bodyweight - load) * factor;
    return mode === 'easier' ? gridCeil(grid, x) : nearestNotHarder(grid, x, load, true);
  }
  const x = load * factor;
  return mode === 'easier' ? gridFloor(grid, x) : nearestNotHarder(grid, x, load, false);
}

function overlaysCovering(plan, trackId) {
  return Object.values(plan.prescription.overlays ?? {}).filter((overlay) => {
    if (overlay === null || typeof overlay !== 'object') return false;
    if (overlay.scope === 'plan') return true;
    return Array.isArray(overlay.scope?.tracks) && overlay.scope.tracks.includes(trackId);
  });
}

function renderTrack(ctx, track) {
  if (ctx.rendered.has(track.trackId)) return ctx.rendered.get(track.trackId);
  const rx = track.rx ?? {};
  const effort = rx.effort ?? track.base?.effort ?? { rirMin: 1, rirMax: 2 };
  const out = {
    method: track.method ?? 'double',
    load: rx.load ?? null,
    sets: rx.sets ?? track.base?.sets ?? 3,
    repRange: rx.repRange ?? track.base?.repRange ?? null,
    target: rx.target ?? null,
    effort: { rirMin: effort.rirMin ?? 1, rirMax: effort.rirMax ?? effort.rirMin ?? 2 },
    durationSec: rx.durationSec ?? null,
    distanceM: rx.distanceM ?? null,
    topSet: rx.topSet ?? null,
    backoff: rx.backoff ?? null,
  };
  const overlays = overlaysCovering(ctx.plan, track.trackId);
  if (overlays.length > 0) {
    const effect = (key, pick, fallback) => pick(...overlays.map((overlay) => overlay.effects?.[key] ?? fallback));
    const setsBp = effect('setsBp', Math.min, BP_ONE);
    const loadBp = effect('loadBp', Math.min, BP_ONE);
    const rirAdd = effect('rirAdd', Math.max, 0);
    const mode = overlays.some((overlay) => overlay.kind === 'PAIN_REDUCTION') ? 'easier' : 'nearest';
    const cap = ctx.data.rules.rirCap;
    const scaledSets = (sets) => Math.max(1, Math.ceil((sets * setsBp) / BP_ONE));
    out.sets = scaledSets(out.sets);
    out.load = scaleLoad(ctx, track, out.load, loadBp, mode);
    out.effort = { rirMin: Math.min(cap, out.effort.rirMin + rirAdd),
      rirMax: Math.min(cap, out.effort.rirMax + rirAdd) };
    if (out.repRange) out.target = out.repRange[0];
    if (out.topSet) out.topSet = { ...out.topSet, target: out.topSet.repRange?.[0] ?? out.topSet.target };
    if (out.backoff) {
      out.backoff = { ...out.backoff, sets: scaledSets(1 + (out.backoff.sets ?? 0)) - 1,
        load: backoffLoadC(ctx, track, out.load, rxTarget(out), out.effort) };
    }
  }
  ctx.rendered.set(track.trackId, out);
  return out;
}

function narrowed(range, limits) {
  if (!Array.isArray(limits)) return range;
  const lo = Math.max(range[0], limits[0]);
  const hi = Math.min(range[1], limits[1]);
  return lo <= hi ? [lo, hi] : range;
}

/**
 * [PRO 2.9]'s back-off effort for a top effort, as the engine computes it: the rules' `rx.topBackoff.backoffRir`
 * raised by what the top effort holds above the entry's top RIR, at least the top effort, capped at `effort.rirCap`.
 */
function backoffEffortOf(ctx, track, topEffort) {
  const rules = ctx.data.rules;
  const topHi = narrowed(rules.topRir, entryOf(ctx, track.entryId, track.templateId)?.strengthRir)[1];
  const add = Math.max(0, topEffort.rirMax - topHi);
  const rirMin = Math.min(rules.rirCap, Math.max(rules.backoffRir[0] + add, topEffort.rirMin));
  return { rirMin, rirMax: Math.min(rules.rirCap, Math.max(rules.backoffRir[1] + add, rirMin)) };
}

/**
 * The back-off load (C) that [PRO 2.9] gives a top load `topC`, as the engine computes it: the top load moved by the
 * shared relation from the top target at the middle of the top effort to the middle of the back-off range at the
 * middle of the back-off effort, floored on the grid and never above the top load.
 */
function backoffLoadC(ctx, track, topC, topTarget, topEffort) {
  const range = track.rx?.backoff?.repRange;
  if (topC === null || topC === undefined || !Array.isArray(range)) return null;
  const back = backoffEffortOf(ctx, track, topEffort);
  const twoD = 2 * ctx.data.rules.epleyDivisor;
  const num = twoD + 2 * topTarget + topEffort.rirMin + topEffort.rirMax;
  const den = twoD + range[0] + range[1] + back.rirMin + back.rirMax;
  if ((track.templateType ?? 'weight_reps') === 'weight_reps') {
    return Math.min(topC, gridFloor(track.grid ?? null, Math.floor((topC * num) / den)));
  }
  return scaleLoad(ctx, track, topC, Math.min(BP_ONE, (num * BP_ONE) / den), 'easier');
}

const mid = (range) => (range ? (range[0] + (range[1] ?? range[0])) / 2 : DEFAULT_REPS);
const rirMid = (effort) => (effort.rirMin + effort.rirMax) / 2;

function rxTarget(rx) {
  if (rx.method === 'top_backoff' && rx.topSet) return rx.topSet.target ?? rx.topSet.repRange?.[0] ?? DEFAULT_REPS;
  return rx.target ?? rx.repRange?.[0] ?? DEFAULT_REPS;
}

function effectiveKg(type, loadC, unit, bodyweightKg) {
  const kg = loadC === null || loadC === undefined ? 0 : kgOf(loadC / 100, unit);
  if (type === 'bodyweight_weighted') return bodyweightKg + kg;
  if (type === 'bodyweight_assisted') return Math.max(bodyweightKg * MIN_ASSIST_SHARE, bodyweightKg - kg);
  if (type === 'reps_only') return bodyweightKg;
  return Math.max(MIN_EFFECTIVE_KG, kg);
}

function stallIds(ctx, templateId) {
  return [templateId, ...(ctx.trackIdsByTemplate.get(templateId) ?? [])];
}

function setLatent(ctx, templateId, values, offset) {
  const known = ctx.behaviour.strength?.[templateId] ?? {};
  const entry = ctx.latent.get(templateId) ?? { stalled: stallsLift(ctx.behaviour, stallIds(ctx, templateId)) };
  const growth = growthFactor(ctx.behaviour, entry.stalled, offset);
  for (const key of ['e1rmKg', 'holdSec']) {
    if (entry[key] !== undefined) continue;
    if (known[key] !== undefined) entry[key] = known[key];
    else if (values[key] !== undefined) entry[key] = values[key] / growth;
  }
  ctx.latent.set(templateId, entry);
  return entry;
}

function latentNow(ctx, templateId, key, offset, fallback) {
  let entry = ctx.latent.get(templateId);
  if (!entry || entry[key] === undefined) entry = setLatent(ctx, templateId, { [key]: fallback() }, offset);
  return entry[key] * growthFactor(ctx.behaviour, entry.stalled, offset);
}

function anchorTrack(ctx, track) {
  const rx = renderTrack(ctx, track);
  const type = track.templateType ?? 'weight_reps';
  const base = track.rx ?? {};
  const baseEffort = base.effort ?? track.base?.effort ?? rx.effort;
  const middle = ((baseEffort.rirMin ?? 1) + (baseEffort.rirMax ?? baseEffort.rirMin ?? 2)) / 2;
  const unit = track.unit === 'lb' ? 'lb' : 'kg';
  const values = {};
  if (TIMED_TYPES.has(type) && !CARRY_TYPES.has(type)) {
    if (base.durationSec) values.holdSec = anchorHold(base.durationSec, middle);
  } else if (REP_TYPES.has(type)) {
    const load = base.load ?? null;
    if (load !== null || type === 'reps_only' || type === 'bodyweight_weighted') {
      const target = rxTarget({ ...rx, target: base.target ?? rx.target, topSet: base.topSet ?? rx.topSet });
      values.e1rmKg = anchorE1rm(effectiveKg(type, load, unit, ctx.bodyweightKg), target, middle);
    }
  }
  setLatent(ctx, track.templateId, values, 0);
}

function defaultStrength(ctx, templateId, type) {
  const info = templateInfo(ctx, templateId, type);
  return defaultE1rmKg({ type: info.type, equipment: info.equipment, muscle: info.muscle,
    bodyweightKg: ctx.bodyweightKg, experience: ctx.experience });
}

function chooseLoadC(ctx, type, e1rmKg, reps, rir, unit, grid) {
  const effective = effectiveLoadFor(e1rmKg, reps, rir);
  const toC = (kg) => (unit === 'kg' ? kg : kg / LB_TO_KG) * 100;
  if (type === 'reps_only') return null;
  if (type === 'bodyweight_weighted') {
    const added = effective - ctx.bodyweightKg;
    return added <= 0 ? null : gridFloor(grid, toC(added));
  }
  if (type === 'bodyweight_assisted') return gridCeil(grid, toC(Math.max(0, ctx.bodyweightKg - effective)));
  return gridFloor(grid, toC(effective));
}

function rampLoad(grid, loadC, pct) {
  return Math.min(loadC, gridFloor(grid, Math.floor((loadC * pct) / 100)));
}

function engineKg(loadC, unit) {
  if (loadC === null || loadC === undefined) return null;
  return unit === 'kg' ? loadC / 100 : loadC / 100 / LB_DIVISOR;
}

function cFromKg(weightKg, unit) {
  const value = enteredFromKg(weightKg, unit);
  return value === null ? null : Math.round(value * 100);
}

const isWorkingSet = (set) => set.type !== 'warmup' && set.type !== 'dropset';
const valuesOf = (set) => [set.weight_kg ?? null, set.reps ?? null, set.rep_range?.start ?? null,
  set.rep_range?.end ?? null, set.duration_seconds ?? null, set.distance_meters ?? null];

function sameValues(a, b) {
  if (!Array.isArray(a) || !Array.isArray(b)) return false;
  return a.every((value, i) => (value === null || b[i] === null ? value === b[i] : Math.abs(value - b[i]) < 1e-9));
}

/**
 * What the lifter means to do for each set of a routine exercise, `{loadC, durationSec, distanceM, target}`: the
 * routine's values, except where the routine still shows what it showed, or what was logged, at the lifter's last
 * workout from it (`key` names the routine, exercise occurrence and template); there the lifter keeps what it meant.
 */
function lifterView(ctx, key, routineSets, unit) {
  const remembered = key === null ? undefined : ctx.memory.get(key);
  return routineSets.map((set, k) => {
    const before = remembered?.[k];
    const shown = valuesOf(set);
    if (before && (sameValues(shown, before.shown) || sameValues(shown, before.logged))) {
      return { loadC: before.loadC, durationSec: before.durationSec, distanceM: before.distanceM,
        target: before.target };
    }
    return { loadC: weightC(set, unit), durationSec: set.duration_seconds ?? null,
      distanceM: set.distance_meters ?? null, target: targetOf(set) };
  });
}

function shownReps(set) {
  if (Number.isInteger(set?.rep_range?.start)) return set.rep_range.start;
  return Number.isInteger(set?.reps) ? set.reps : null;
}

function restOf(routineExercise, fallback) {
  if (Number.isFinite(routineExercise?.rest_seconds)) return routineExercise.rest_seconds;
  return Number.isFinite(fallback) ? fallback : DEFAULT_REST_SEC;
}

function placeholderC(ctx, templateId, type, unit, offset) {
  const set = lastLoggedSets(ctx, templateId).find((candidate) => isWorkingSet(candidate)
    && Number.isFinite(candidate.weight_kg));
  if (!set) return null;
  const loadC = cFromKg(set.weight_kg, unit);
  if (REP_TYPES.has(type) && Number.isInteger(set.reps) && set.reps > 0 && set.reps <= MAX_REPS) {
    const effective = effectiveKg(type, loadC, unit, ctx.bodyweightKg);
    setLatent(ctx, templateId, { e1rmKg: anchorE1rm(effective, set.reps, rirMid(DEFAULT_EFFORT)) }, offset);
  }
  return loadC;
}

function firstLoadC(ctx, templateId, type, unit, grid, reps, effort, offset) {
  const fromHistory = placeholderC(ctx, templateId, type, unit, offset);
  if (fromHistory !== null) return fromHistory;
  const e1rm = latentNow(ctx, templateId, 'e1rmKg', offset, () => defaultStrength(ctx, templateId, type));
  return chooseLoadC(ctx, type, e1rm, reps, rirMid(effort), unit, grid);
}

function routineOrder(sets) {
  return sets.every((set) => set.source !== null) ? [...sets].sort((a, b) => a.source - b.source) : sets;
}

function planItem(ctx, slot, routineExercise, offset, key = null) {
  const track = ctx.plan.prescription.tracks[slot.trackId];
  const info = templateInfo(ctx, slot.templateId, slot.templateType ?? track.templateType);
  const type = slot.templateType ?? track.templateType ?? info.type;
  const rx = renderTrack(ctx, track);
  const unit = track.unit === 'lb' ? 'lb' : 'kg';
  const grid = track.grid ?? (LOADED_TYPES.has(type) ? defaultGrid(info.equipment, unit) : null);
  const effort = rx.effort;
  const target = rxTarget(rx);
  let planC = rx.load;
  if (planC === null && LOADED_TYPES.has(type) && type !== 'bodyweight_weighted') {
    if (!ctx.chosen.has(slot.trackId)) {
      ctx.chosen.set(slot.trackId, firstLoadC(ctx, track.templateId, type, unit, grid, target, effort, offset));
    }
    planC = ctx.chosen.get(slot.trackId);
  }
  const routineSets = routineExercise ? routineExercise.sets : [];
  const view = lifterView(ctx, key, routineSets, unit);
  const sourcesOf = (wanted, plannedCount) => (routineExercise
    ? routineSets.map((set, k) => (wanted(set) ? k : -1)).filter((k) => k >= 0)
    : Array.from({ length: plannedCount }, () => null));
  const shown = (k) => (k === null ? null : routineSets[k]);
  const meant = (k) => (k === null ? { loadC: null, durationSec: null, distanceM: null, target: null } : view[k]);
  const tickOf = (k, planKg) => (routineExercise ? shown(k)?.weight_kg ?? null : planKg);
  const topBackoff = rx.method === 'top_backoff' && rx.topSet && rx.backoff;
  const plannedCount = topBackoff ? 1 + (rx.backoff.sets ?? Math.max(0, rx.sets - 1)) : rx.sets;
  const backoffC = topBackoff
    ? rx.backoff.load ?? backoffLoadC(ctx, track, planC, target, rx.effort) ?? planC : planC;
  const backoffEffort = topBackoff ? backoffEffortOf(ctx, track, rx.effort) : effort;
  const baseRange = track.base?.repRange ?? rx.repRange;
  const working = sourcesOf(isWorkingSet, plannedCount).map((k, i) => {
    const keep = meant(k);
    const common = { type: shown(k)?.type === 'failure' ? 'failure' : 'normal', customMetric: null, source: k, keep };
    if (TIMED_TYPES.has(type) && !CARRY_TYPES.has(type)) {
      const planSec = rx.durationSec ?? DEFAULT_TIMED_SEC;
      return { ...common, kind: 'hold', loadC: null, reps: null, target: null, tickKg: null, tickReps: null,
        durationSec: keep.durationSec ?? planSec, distanceM: null, tickSec: shown(k)?.duration_seconds ?? planSec,
        tickM: null, timeReps: 0 };
    }
    if (CARRY_TYPES.has(type)) {
      const planSec = type === 'weight_duration' ? (rx.durationSec ?? DEFAULT_TIMED_SEC) : null;
      const planM = type === 'short_distance_weight' ? (rx.distanceM ?? 40) : null;
      return { ...common, kind: 'carry', loadC: keep.loadC ?? planC, reps: null, target: null,
        tickKg: tickOf(k, engineKg(rx.load, unit)), tickReps: null,
        durationSec: planSec === null ? null : keep.durationSec ?? planSec,
        distanceM: planM === null ? null : keep.distanceM ?? planM,
        tickSec: planSec === null ? null : shown(k)?.duration_seconds ?? planSec,
        tickM: planM === null ? null : shown(k)?.distance_meters ?? planM, timeReps: 0 };
    }
    const top = topBackoff && i === 0;
    const range = topBackoff ? (top ? rx.topSet.repRange : rx.backoff.repRange) : rx.repRange;
    const planTick = topBackoff ? range?.[0] ?? null : rx.repRange?.[0] ?? rx.target ?? null;
    const backoff = topBackoff && !top;
    return { ...common, kind: 'reps', loadC: keep.loadC ?? (backoff ? backoffC : planC), reps: null,
      target: backoff ? range?.[0] ?? target : target, effort: backoff ? backoffEffort : effort,
      tickKg: tickOf(k, engineKg(backoff ? rx.backoff.load : rx.load, unit)),
      tickReps: shownReps(shown(k)) ?? planTick, durationSec: null, distanceM: null, tickSec: null, tickM: null,
      timeReps: mid(topBackoff ? range : baseRange) };
  });
  const workingC = working.find((plan) => plan.loadC !== null)?.loadC ?? planC;
  const warmups = sourcesOf((set) => set.type === 'warmup', (slot.warmups ?? []).length).map((k, i) => {
    const ramp = slot.warmups?.[i];
    const keep = meant(k);
    const ramped = ramp && workingC !== null && RAMP_TYPES.has(type) ? rampLoad(grid, workingC, ramp.loadPct) : null;
    const planKg = ramp && rx.load !== null && RAMP_TYPES.has(type)
      ? engineKg(rampLoad(grid, rx.load, ramp.loadPct), unit) : null;
    const reps = shownReps(shown(k)) ?? ramp?.reps ?? DEFAULT_WARMUP_REPS;
    return { kind: 'warmup', type: 'warmup', loadC: keep.loadC ?? ramped, reps, target: reps, tickKg: tickOf(k, planKg),
      tickReps: reps, durationSec: null, distanceM: null, tickSec: null, tickM: null, customMetric: null,
      timeReps: reps, source: k, keep };
  });
  const lastWorkingC = [...working].reverse().find((plan) => plan.loadC !== null)?.loadC ?? null;
  const drops = sourcesOf((set) => set.type === 'dropset', 0).map((k) => {
    const keep = meant(k);
    return { kind: 'drop', type: 'dropset', loadC: keep.loadC ?? dropLoadC(type, lastWorkingC, grid, ctx, unit),
      reps: null, target: null, tickKg: shown(k).weight_kg ?? null, tickReps: shownReps(shown(k)), durationSec: null,
      distanceM: null, tickSec: null, tickM: null, customMetric: null, timeReps: mid(baseRange), source: k, keep };
  });
  return {
    templateId: slot.templateId, key, routineSets: routineExercise ? routineSets : null,
    supersetId: routineExercise ? (routineExercise.superset_id ?? null) : (slot.supersetGroup ?? null),
    type, setup: setupOf(ctx, entryOf(ctx, slot.entryId ?? track.entryId, slot.templateId), info.equipment), unit, grid,
    effort, sets: routineOrder([...warmups, ...working, ...drops]), managed: true,
    restSec: restOf(routineExercise, slot.restSeconds), sides: track.unilateral ? 2 : 1,
  };
}

function targetOf(set) {
  if (Number.isInteger(set.reps)) return set.reps;
  if (set.rep_range && Number.isInteger(set.rep_range.start)) {
    return Math.floor(mid([set.rep_range.start, set.rep_range.end ?? set.rep_range.start]));
  }
  return DEFAULT_REPS;
}

function weightC(set, unit) {
  return set.weight_kg === null || set.weight_kg === undefined ? null : cFromKg(set.weight_kg, unit);
}

function anchorFromRoutine(ctx, templateId, type, unit, routineSets, offset) {
  const working = routineSets.filter(isWorkingSet);
  const reference = working.find((set) => weightC(set, unit) !== null) ?? null;
  const referenceC = reference ? weightC(reference, unit) : null;
  if (REP_TYPES.has(type) && (referenceC !== null || type === 'reps_only' || type === 'bodyweight_weighted')) {
    const effective = effectiveKg(type, referenceC, unit, ctx.bodyweightKg);
    const e1rmKg = anchorE1rm(effective, targetOf(reference ?? working[0] ?? {}), rirMid(DEFAULT_EFFORT));
    setLatent(ctx, templateId, { e1rmKg }, offset);
  }
  if (TIMED_TYPES.has(type) && !CARRY_TYPES.has(type)) {
    const longest = Math.max(0, ...working.map((set) => set.duration_seconds ?? 0));
    if (longest > 0) setLatent(ctx, templateId, { holdSec: anchorHold(longest, rirMid(DEFAULT_EFFORT)) }, offset);
  }
}

function freeItem(ctx, exercise, offset, key = null) {
  const templateId = exercise.exercise_template_id;
  const info = templateInfo(ctx, templateId);
  const type = info.type;
  const unit = ctx.behaviour.unit;
  const grid = LOADED_TYPES.has(type) ? defaultGrid(info.equipment, unit) : null;
  const routineSets = exercise.sets ?? [];
  anchorFromRoutine(ctx, templateId, type, unit, routineSets, offset);
  const view = lifterView(ctx, key, routineSets, unit);
  let workC = null;
  if (LOADED_TYPES.has(type)) {
    workC = view.find((meant, k) => isWorkingSet(routineSets[k]) && meant.loadC !== null)?.loadC ?? null;
    if (workC === null && type !== 'bodyweight_weighted') {
      workC = firstLoadC(ctx, templateId, type, unit, grid, targetOf(routineSets.find(isWorkingSet) ?? {}),
        DEFAULT_EFFORT, offset);
    }
  }
  const sets = routineSets.map((set, k) => {
    const setType = SET_TYPES.has(set.type) ? set.type : 'normal';
    const range = set.rep_range && Number.isInteger(set.rep_range.start)
      ? [set.rep_range.start, set.rep_range.end ?? set.rep_range.start] : null;
    const tickReps = shownReps(set);
    const meant = view[k];
    const base = {
      type: setType, loadC: LOADED_TYPES.has(type) ? meant.loadC ?? workC : null, reps: null, target: meant.target,
      tickKg: set.weight_kg ?? null, tickReps, durationSec: meant.durationSec, distanceM: meant.distanceM,
      tickSec: set.duration_seconds ?? null, tickM: set.distance_meters ?? null,
      customMetric: set.custom_metric ?? null, timeReps: range ? mid(range) : (tickReps ?? DEFAULT_REPS), source: k,
      keep: meant,
    };
    if (setType === 'warmup') {
      const reps = tickReps ?? DEFAULT_WARMUP_REPS;
      const ramped = workC !== null && RAMP_TYPES.has(type) ? rampLoad(grid, workC, 50) : null;
      return { ...base, kind: 'warmup', loadC: meant.loadC ?? ramped, reps, target: reps };
    }
    if (setType === 'dropset') {
      return { ...base, kind: 'drop', loadC: meant.loadC ?? dropLoadC(type, workC, grid, ctx, unit) };
    }
    const keep = { ...meant, loadC: base.loadC };
    if (REP_TYPES.has(type)) return { ...base, kind: 'reps', keep };
    if (TIMED_TYPES.has(type) && !CARRY_TYPES.has(type)) {
      return { ...base, kind: 'hold', durationSec: meant.durationSec ?? DEFAULT_TIMED_SEC,
        tickSec: set.duration_seconds ?? DEFAULT_TIMED_SEC, keep };
    }
    return { ...base, kind: CARRY_TYPES.has(type) ? 'carry' : 'plain', keep };
  });
  const entry = entryOf(ctx, null, templateId);
  return {
    templateId, key, routineSets, supersetId: exercise.superset_id ?? null, type,
    setup: setupOf(ctx, entry, info.equipment), unit, grid, effort: DEFAULT_EFFORT, sets, managed: false,
    restSec: restOf(exercise, DEFAULT_REST_SEC), sides: entry?.unilateral ? 2 : 1,
  };
}

function syntheticExercise(ctx, templateId, setCount) {
  const { type } = templateInfo(ctx, templateId);
  const set = () => {
    if (TIMED_TYPES.has(type) && !CARRY_TYPES.has(type)) {
      return { type: 'normal', weight_kg: null, reps: null, duration_seconds: DEFAULT_TIMED_SEC };
    }
    if (type === 'short_distance_weight') return { type: 'normal', weight_kg: null, reps: null, distance_meters: 40 };
    return { type: 'normal', weight_kg: null, reps: null, rep_range: { start: 8, end: 12 } };
  };
  return { exercise_template_id: templateId, superset_id: null, rest_seconds: DEFAULT_REST_SEC,
    sets: Array.from({ length: setCount }, set) };
}

function itemsFromRoutine(ctx, session, routine, offset) {
  const slotsByTemplate = new Map();
  for (const slot of session.slots ?? []) {
    if (!slot || typeof slot.templateId !== 'string') continue;
    if (!slotsByTemplate.has(slot.templateId)) slotsByTemplate.set(slot.templateId, []);
    slotsByTemplate.get(slot.templateId).push(slot);
  }
  const items = [];
  for (const { exercise, key, seen } of occurrences(routine.id, routine.exercises)) {
    const templateId = exercise.exercise_template_id;
    const slot = slotsByTemplate.get(templateId)?.[seen];
    const track = slot ? ctx.plan.prescription.tracks[slot.trackId] : undefined;
    const matched = track && track.templateId === templateId;
    items.push(matched ? planItem(ctx, slot, exercise, offset, key) : freeItem(ctx, exercise, offset, key));
  }
  return items;
}

function occurrences(source, exercises) {
  const used = new Map();
  const out = [];
  for (const exercise of exercises ?? []) {
    if (!exercise.sets || exercise.sets.length === 0) continue;
    const templateId = exercise.exercise_template_id;
    const seen = used.get(templateId) ?? 0;
    used.set(templateId, seen + 1);
    out.push({ exercise, seen, key: `${source}|${templateId}|${seen}` });
  }
  return out;
}

function itemsFromPlan(ctx, session, offset) {
  const items = [];
  for (const slot of session.slots ?? []) {
    const track = slot ? ctx.plan.prescription.tracks[slot.trackId] : undefined;
    if (track && track.templateId === slot.templateId) items.push(planItem(ctx, slot, null, offset));
  }
  return items;
}

function dropLoadC(type, loadC, grid, ctx, unit) {
  if (loadC === null) return null;
  if (type === 'bodyweight_assisted') {
    const bodyweight = (unit === 'kg' ? ctx.bodyweightKg : ctx.bodyweightKg / LB_TO_KG) * 100;
    const more = gridCeil(grid, loadC + (bodyweight - loadC) * (1 - DROP_SET_LOAD_SHARE));
    return more > loadC ? more : null;
  }
  const lighter = gridFloor(grid, loadC * DROP_SET_LOAD_SHARE);
  if (lighter < loadC) return lighter;
  return type === 'bodyweight_weighted' && loadC > 0 ? 0 : null;
}

function payloadSet(type, fields) {
  return {
    type,
    weight_kg: fields.weightKg ?? null,
    reps: fields.reps ?? null,
    distance_meters: fields.distanceM ?? null,
    duration_seconds: fields.durationSec ?? null,
    rpe: fields.rpe ?? null,
    custom_metric: fields.customMetric ?? null,
  };
}

function previousWeightKg(ctx, templateId, index) {
  const sets = lastLoggedSets(ctx, templateId).filter((set) => set.type !== 'warmup');
  const set = sets[Math.min(index, sets.length - 1)];
  return set ? (set.weight_kg ?? null) : null;
}

function tickedSet(ctx, item, plan, workingIndex) {
  let weightKg = plan.tickKg;
  const placeholder = LOADED_TYPES.has(item.type) && plan.kind !== 'warmup' && item.type !== 'bodyweight_weighted';
  if (weightKg === null && placeholder) {
    weightKg = previousWeightKg(ctx, item.templateId, workingIndex);
  }
  return payloadSet(plan.type, {
    weightKg: LOADED_TYPES.has(item.type) || plan.kind === 'warmup' ? weightKg : null,
    reps: plan.kind === 'hold' || plan.kind === 'carry' ? null : plan.tickReps ?? plan.reps,
    durationSec: plan.tickSec,
    distanceM: plan.tickM,
    customMetric: plan.customMetric,
  });
}

function performItem(ctx, item, p) {
  const { rng, offset, ticked, factor } = p;
  const rpeMode = ctx.behaviour.rpe;
  const logsRpe = !ticked && (rpeMode === 'all' || (rpeMode === 'some' && rng.chance(SOME_RPE_SHARE)));
  const workingIndexes = item.sets.map((plan, i) => (WORKING_KINDS.has(plan.kind) ? i : -1)).filter((i) => i >= 0);
  const lastWorking = workingIndexes[workingIndexes.length - 1] ?? -1;
  const failureDraw = rng.chance(ctx.behaviour.failureSetRate);
  const dropDraw = rng.chance(ctx.behaviour.dropSetRate);
  const toFailure = !ticked && failureDraw && lastWorking >= 0 && item.sets[lastWorking].kind === 'reps';
  const hasDrop = item.sets.some((plan) => plan.kind === 'drop');
  const entered = (valueC) => (valueC === null || valueC === undefined ? null : valueC / 100);
  const store = (value) => storedKg(value, item.unit, factor);
  const fallback = () => defaultStrength(ctx, item.templateId, item.type);
  const e1rmNow = () => latentNow(ctx, item.templateId, 'e1rmKg', offset, fallback);
  const effortDraw = (plan) => {
    const effort = plan.effort ?? item.effort;
    return rng.uniform(effort.rirMin, effort.rirMax);
  };
  const sets = [];
  const typedReps = [];
  item.sets.forEach((plan, i) => {
    const workingIndex = workingIndexes.indexOf(i);
    if (ticked) {
      sets.push(tickedSet(ctx, item, plan, Math.max(0, workingIndex)));
      return;
    }
    if (plan.kind === 'warmup') {
      sets.push(payloadSet('warmup', { weightKg: store(entered(plan.loadC)), reps: plan.reps }));
      return;
    }
    if (plan.kind === 'hold') {
      const anchor = () => anchorHold(plan.durationSec ?? DEFAULT_TIMED_SEC, rirMid(item.effort));
      const hold = latentNow(ctx, item.templateId, 'holdSec', offset, anchor);
      const durationSec = plan.type === 'failure'
        ? Math.max(1, Math.floor(hold)) : holdFor(hold, effortDraw(plan), plan.durationSec);
      sets.push(payloadSet(plan.type, { durationSec }));
      return;
    }
    if (plan.kind === 'carry') {
      let value = entered(plan.loadC);
      if (value !== null && rng.chance(ctx.behaviour.typoRate)) {
        value = weightTypo(value, rng.pick(['extraDigit', 'droppedDigit']));
      }
      sets.push(payloadSet(plan.type, { weightKg: store(value), durationSec: plan.durationSec,
        distanceM: plan.distanceM }));
      return;
    }
    if (plan.kind === 'plain') {
      sets.push(payloadSet(plan.type, { weightKg: plan.tickKg, reps: plan.tickReps, durationSec: plan.durationSec,
        distanceM: plan.distanceM, customMetric: plan.customMetric }));
      return;
    }
    const isDrop = plan.kind === 'drop';
    const failure = plan.type === 'failure' || (toFailure && i === lastWorking);
    const type = isDrop ? 'dropset' : failure ? 'failure' : 'normal';
    const effective = effectiveKg(item.type, plan.loadC, item.unit, ctx.bodyweightKg);
    const e1rm = e1rmNow() * (isDrop ? DROP_SET_FATIGUE : 1);
    const rir = failure ? 0 : isDrop ? rng.uniform(0, 1) : effortDraw(plan);
    let reps = repsAt(e1rm, effective, rir);
    const rpe = logsRpe ? (failure ? 10 : rpeFor(e1rm, effective, reps)) : null;
    let value = LOADED_TYPES.has(item.type) ? entered(plan.loadC) : null;
    if (!isDrop && rng.chance(ctx.behaviour.typoRate)) {
      const kinds = value !== null && value > 0 ? ['extraDigit', 'droppedDigit', 'reps'] : ['reps'];
      const kind = rng.pick(kinds);
      if (kind === 'reps') reps = repsTypo(reps);
      else value = weightTypo(value, kind);
    }
    if (!isDrop) typedReps.push({ reps, target: plan.target });
    sets.push(payloadSet(type, { weightKg: store(value), reps, rpe }));
  });
  const canDrop = lastWorking >= 0 && item.sets[lastWorking].kind === 'reps' && LOADED_TYPES.has(item.type);
  if (!ticked && dropDraw && !hasDrop && canDrop) {
    const last = item.sets[lastWorking];
    const dropC = dropLoadC(item.type, last.loadC, item.grid, ctx, item.unit);
    if (dropC !== null) {
      const effective = effectiveKg(item.type, dropC, item.unit, ctx.bodyweightKg);
      const e1rm = e1rmNow() * DROP_SET_FATIGUE;
      const reps = repsAt(e1rm, effective, rng.uniform(0, 1));
      const weightKg = item.type === 'bodyweight_weighted' && dropC === 0 ? null : store(entered(dropC));
      sets.push(payloadSet('dropset', { weightKg, reps, rpe: logsRpe ? rpeFor(e1rm, effective, reps) : null }));
      item = { ...item, sets: [...item.sets, { ...last, kind: 'drop', type: 'dropset', loadC: dropC, source: null }] };
    }
  }
  const beatTargets = typedReps.length > 0 && typedReps.every(({ reps, target }) => target !== null
    && reps >= target + SELF_PROGRESS_EXTRA_REPS && reps <= MAX_REPS);
  const exercise = { exercise_template_id: item.templateId, superset_id: item.supersetId, sets };
  return { exercise, time: timePart(ctx, item, sets), item, progressed: !ticked && !item.managed && beatTargets };
}

/**
 * Remembers, for each set of the routine exercise just performed, what the routine showed, what was logged in its
 * place (Hevy's automatic update copies logged set k onto routine set k) and what the lifter meant, with the load
 * step of a self-progression added to the working sets.
 */
function remember(ctx, { item, exercise, progressed }) {
  if (!item.key || !item.routineSets) return;
  const step = progressed ? gridStep(item.grid) : 0;
  ctx.memory.set(item.key, item.routineSets.map((set, k) => {
    const plan = item.sets.find((candidate) => candidate.source === k);
    const keep = { loadC: plan?.keep.loadC ?? null, durationSec: plan?.keep.durationSec ?? null,
      distanceM: plan?.keep.distanceM ?? null, target: plan?.keep.target ?? null };
    if (step > 0 && plan?.kind === 'reps' && keep.loadC !== null) {
      keep.loadC = item.type === 'bodyweight_assisted' ? Math.max(0, keep.loadC - step) : keep.loadC + step;
    }
    const logged = exercise.sets[k];
    return { shown: valuesOf(set), logged: logged ? valuesOf(logged) : null, ...keep };
  }));
}

function snapRest(t, sec) {
  let best = t.restGrid[0];
  for (const value of t.restGrid) if (Math.abs(value - sec) < Math.abs(best - sec)) best = value;
  return best;
}

function workSec(t, item, plan) {
  const timed = (sec) => sec * item.sides + t.setOverheadSec;
  if (plan.kind === 'hold' || plan.kind === 'plain') return timed(plan.durationSec ?? DEFAULT_TIMED_SEC);
  if (plan.kind === 'carry') {
    return timed(plan.distanceM !== null ? plan.distanceM * t.carrySecPerMetre : plan.durationSec ?? DEFAULT_TIMED_SEC);
  }
  return t.setOverheadSec + t.secPerRep * plan.timeReps * item.sides + (item.sides === 2 ? t.unilateralSwitchSec : 0);
}

function timePart(ctx, item, sets) {
  const t = ctx.data.rules;
  const plans = item.sets;
  const part = { transition: t.transitionSec[item.setup], warmups: 0, works: [], drops: [],
    rest: item.restSec ?? DEFAULT_REST_SEC, supersetId: item.supersetId };
  sets.forEach((set, i) => {
    const plan = plans[i] ?? plans[plans.length - 1];
    if (set.type === 'warmup') part.warmups += 1;
    else if (set.type === 'dropset') part.drops.push(workSec(t, item, plan));
    else part.works.push(workSec(t, item, plan));
  });
  return part;
}

const sum = (xs) => xs.reduce((a, b) => a + b, 0);

function singleSec(t, x) {
  return x.transition + t.warmupSetSec * x.warmups + sum(x.works) + Math.max(0, x.works.length - 1) * x.rest
    + sum(x.drops);
}

function pairSec(t, first, second) {
  const [a, b] = second.works.length < first.works.length ? [second, first] : [first, second];
  const holders = [first, second].filter((x) => x.rest !== 0);
  const round = holders.length === 1 ? snapRest(t, holders[0].rest)
    : snapRest(t, Math.max(t.minRoundRestSec, a.rest - (b.works[0] + t.changeoverSec),
      b.rest - (a.works[0] + t.changeoverSec)));
  return a.transition + b.transition + t.warmupSetSec * (a.warmups + b.warmups)
    + sum(a.works) + a.works.length * t.changeoverSec + sum(b.works)
    + Math.max(0, b.works.length - 1) * round + sum(a.drops) + sum(b.drops);
}

function sessionSec(t, parts) {
  let total = t.generalWarmupSec;
  for (let i = 0; i < parts.length;) {
    const id = parts[i].supersetId;
    let end = i + 1;
    while (id !== null && end < parts.length && parts[end].supersetId === id) end += 1;
    const group = parts.slice(i, end);
    if (group.length === 2 && group.every((part) => part.works.length > 0)) total += pairSec(t, group[0], group[1]);
    else for (const part of group) total += singleSec(t, part);
    i = end;
  }
  return total;
}

function applyWorkoutChanges(ctx, performed, changes, p) {
  const out = [...performed];
  const at = (index, what) => {
    if (!Number.isInteger(index) || index < 0 || index >= out.length) {
      throw new RangeError(`updateRoutine ${what}: no exercise at index ${String(index)} in the workout as performed`);
    }
    return out[index];
  };
  const fresh = (templateId, setCount) => {
    if (!ctx.templates.has(templateId)) {
      throw new RangeError(`updateRoutine: no exercise template ${templateId} in this account`);
    }
    return performItem(ctx, freeItem(ctx, syntheticExercise(ctx, templateId, setCount), p.offset), p);
  };
  for (const change of changes) {
    if (change.op === 'moveExercise') {
      const moved = at(change.from, 'moveExercise');
      out.splice(change.from, 1);
      if (!Number.isInteger(change.to) || change.to < 0 || change.to > out.length) {
        throw new RangeError(`updateRoutine moveExercise: bad target ${String(change.to)}`);
      }
      out.splice(change.to, 0, moved);
    } else if (change.op === 'removeExercise') {
      at(change.exercise, 'removeExercise');
      out.splice(change.exercise, 1);
    } else if (change.op === 'addSet' || change.op === 'removeSet') {
      const entry = at(change.exercise, change.op);
      const sets = [...entry.exercise.sets];
      const time = { ...entry.time, works: [...entry.time.works], drops: [...entry.time.drops] };
      if (change.op === 'addSet') {
        const copy = { ...sets[sets.length - 1] };
        sets.push(copy);
        const work = () => workSec(ctx.data.rules, entry.item, { kind: 'reps', timeReps: DEFAULT_REPS });
        if (copy.type === 'warmup') time.warmups += 1;
        else if (copy.type === 'dropset') time.drops.push(time.drops[time.drops.length - 1] ?? 0);
        else time.works.push(time.works[time.works.length - 1] ?? work());
      } else {
        const index = change.set ?? sets.length - 1;
        if (!Number.isInteger(index) || index < 0 || index >= sets.length || sets.length === 1) {
          throw new RangeError(`updateRoutine removeSet: no removable set ${String(index)}`);
        }
        const [removed] = sets.splice(index, 1);
        if (removed.type === 'warmup') time.warmups -= 1;
        else if (removed.type === 'dropset') time.drops.pop();
        else time.works.pop();
      }
      out[change.exercise] = { ...entry, exercise: { ...entry.exercise, sets }, time };
    } else if (change.op === 'addExercise') {
      const position = change.at ?? out.length;
      if (!Number.isInteger(position) || position < 0 || position > out.length) {
        throw new RangeError(`updateRoutine addExercise: bad position ${String(change.at)}`);
      }
      out.splice(position, 0, fresh(change.templateId, change.sets ?? DEFAULT_ADDED_SETS));
    } else if (change.op === 'swap') {
      const entry = at(change.exercise, 'swap');
      const working = entry.exercise.sets.filter((set) => set.type !== 'warmup' && set.type !== 'dropset').length;
      out[change.exercise] = fresh(change.templateId, change.sets ?? Math.max(1, working));
    }
  }
  return out;
}

function openSession(ctx, day) {
  const rng = randomSource(deriveSeed(ctx.seed, ctx.label, 'session', day));
  const draws = {
    rng,
    startSec: SESSION_START_SEC + Math.round(rng.uniform(-START_JITTER_SEC, START_JITTER_SEC)),
    saveDelaySec: rng.int(SAVE_DELAY_SEC[0], SAVE_DELAY_SEC[1]),
    noise: rng.uniform(-1, 1),
    overDraw: rng.uniform(OVER_CAP_FACTOR[0], OVER_CAP_FACTOR[1]),
    ticked: rng.chance(ctx.behaviour.tickWithoutTypingRate),
  };
  if (ctx.structureStale || ctx.valuesStale) readAccount(ctx);
  return draws;
}

function logSession(ctx, draws, { routineId, items, day, week, offset, sessionKey, structureChanges }) {
  const { rng, startSec, saveDelaySec, noise, overDraw, ticked } = draws;
  const factor = poundFactorFor(ctx.behaviour, ctx.carriedWorkouts + ctx.logged);
  const p = { rng, offset, ticked, factor };
  let performed = items.map((item) => performItem(ctx, item, p));
  const structure = structureChanges && routineId !== null ? 'update' : 'keep';
  if (structure === 'update') performed = applyWorkoutChanges(ctx, performed, structureChanges, p);
  performed = performed.filter((entry) => entry.exercise.sets.length > 0);
  if (performed.length === 0) return null;
  const estimate = sessionSec(ctx.data.rules, performed.map((entry) => entry.time));
  const capSec = ctx.capMin === null ? null : ctx.capMin * 60;
  let seconds = estimate * (1 + (noise * ctx.behaviour.minutesNoiseBp) / BP_ONE);
  if (capSec !== null) {
    const longer = Math.max(estimate, capSec);
    seconds = ctx.behaviour.overCapWeeks.includes(week)
      ? Math.min(longer * overDraw, capSec * OVER_CAP_LIMIT) : Math.min(seconds, longer);
  }
  const durationSec = Math.max(MIN_WORKOUT_SEC, Math.round(seconds));
  const overCap = capSec !== null && durationSec > capSec;
  const startMs = day * DAY_MS + startSec * 1000;
  const endMs = startMs + durationSec * 1000;
  const saveMs = endMs + saveDelaySec * 1000;
  if (saveMs < clockMs(ctx.clock)) {
    throw new RangeError(`the workout of ${isoDate(day)} is saved at ${isoInstant(saveMs)}, but the fake's clock is `
      + `already at ${ctx.clock.now()}; start the fake's clock before startDate ${isoDate(ctx.startDay)}`);
  }
  const changedAt = Date.parse(liveRoutine(ctx, routineId)?.updated_at);
  if ((ctx.updateRoutineValues || structure === 'update') && changedAt > saveMs) {
    throw new RangeError(`routine ${routineId} was last changed at ${isoInstant(changedAt)}, after the workout of `
      + `${isoDate(day)} is saved (${isoInstant(saveMs)}), so Hevy's automatic update would stamp it later still; `
      + 'simulate a window that starts after the last change to the routines it uses');
  }
  advanceTo(ctx.clock, saveMs);
  const exercises = performed.map((entry) => entry.exercise);
  const logged = ctx.fake.logWorkout({
    routineId,
    startTime: isoInstant(startMs),
    endTime: isoInstant(endMs),
    exercises,
    updateRoutineValues: ctx.updateRoutineValues,
    rangedExempt: ctx.behaviour.rangedExempt,
    structure,
  });
  ctx.logged += 1;
  for (const exercise of exercises) ctx.lastSets.set(exercise.exercise_template_id, exercise.sets);
  for (const entry of performed) remember(ctx, entry);
  if (routineId !== null && structure === 'update') ctx.structureStale = true;
  if (routineId !== null && ctx.updateRoutineValues) ctx.valuesStale = true;
  const event = {
    type: 'workout', week, date: isoDate(day), session: sessionKey, routineId,
    workoutId: typeof logged?.id === 'string' ? logged.id : null, startTime: isoInstant(startMs),
    endTime: isoInstant(endMs), minutes: round2(durationSec / 60), overCap, ticked, structure,
  };
  ctx.events.push(event);
  return event;
}

function bindingOf(ctx, sessionKey) {
  return ctx.plan.hevy?.bindings?.[sessionKey]?.routineId ?? null;
}

function findWorkoutId(ctx, op, nowMs) {
  readAccount(ctx);
  if (op.workoutId !== undefined) {
    return ctx.accountWorkouts.some((workout) => workout.id === op.workoutId) ? op.workoutId : null;
  }
  const routineId = op.session === undefined ? undefined : bindingOf(ctx, op.session);
  const candidates = ctx.accountWorkouts.filter((workout) => Date.parse(workout.start_time) < nowMs
    && (routineId === undefined || workout.routine_id === routineId));
  return candidates[(op.nth ?? 1) - 1]?.id ?? null;
}

function amendment(changes) {
  return (workout) => {
    if (changes === null) {
      for (const exercise of workout.exercises) {
        const set = exercise.sets.find((candidate) => candidate.type !== 'warmup' && Number.isInteger(candidate.reps)
          && candidate.reps > 0);
        if (set) {
          set.reps -= 1;
          return workout;
        }
      }
      return workout;
    }
    for (const change of changes) {
      const set = workout.exercises[change.exercise]?.sets?.[change.set];
      if (!set) throw new RangeError(`amendWorkout: no set ${change.set} in exercise ${change.exercise}`);
      for (const key of ['type', 'weight_kg', 'reps', 'rpe', 'duration_seconds', 'distance_meters']) {
        if (change[key] !== undefined) set[key] = change[key];
      }
    }
    return workout;
  };
}

function requireControl(ctx, name) {
  if (typeof ctx.fake[name] !== 'function') throw new TypeError(`fake.${name} is needed for a scheduled ${name}`);
  return ctx.fake[name].bind(ctx.fake);
}

function applyEdit(ctx, op, week, day) {
  const base = { type: 'edit', week, date: isoDate(day), op: op.op };
  const nowMs = clockMs(ctx.clock);
  if (op.op === 'setUpdateRoutineValues') {
    ctx.updateRoutineValues = op.value;
    ctx.events.push({ ...base, value: op.value });
    return;
  }
  if (op.op === 'deleteFolder') {
    const folderId = ctx.plan.hevy?.folderId ?? null;
    if (folderId === null) {
      ctx.events.push({ ...base, skipped: 'no-folder' });
      return;
    }
    requireControl(ctx, 'deleteFolder')(folderId);
    ctx.events.push({ ...base, folderId });
    return;
  }
  if (op.op === 'amendWorkout' || op.op === 'deleteWorkout') {
    const workoutId = findWorkoutId(ctx, op, nowMs);
    if (workoutId === null) {
      ctx.events.push({ ...base, skipped: 'no-workout' });
      return;
    }
    if (op.op === 'deleteWorkout') requireControl(ctx, 'deleteWorkout')(workoutId);
    else requireControl(ctx, 'editWorkout')(workoutId, amendment(op.sets ?? null));
    ctx.lastSets.clear();
    readAccount(ctx);
    ctx.events.push({ ...base, workoutId });
    return;
  }
  const routineId = bindingOf(ctx, op.session);
  if (routineId === null || ctx.deletedRoutines.has(routineId) || !ctx.routines.has(routineId)) {
    ctx.events.push({ ...base, session: op.session, routineId, skipped: 'no-routine' });
    return;
  }
  if (op.op === 'updateRoutine') {
    if (!ctx.pendingUpdates.has(op.session)) ctx.pendingUpdates.set(op.session, []);
    ctx.pendingUpdates.get(op.session).push({ week, day, at: ctx.events.length, order: ctx.updatesQueued,
      changes: op.changes ?? DEFAULT_UPDATE_CHANGES });
    ctx.updatesQueued += 1;
    return;
  }
  if (op.op === 'webEditorSave') {
    requireControl(ctx, 'webEditorSave')(routineId, { repRangeMode: op.repRangeMode ?? false });
    ctx.events.push({ ...base, session: op.session, routineId, repRangeMode: op.repRangeMode ?? false });
  } else if (op.op === 'deleteRoutine') {
    requireControl(ctx, 'deleteRoutine')(routineId);
    ctx.deletedRoutines.add(routineId);
    ctx.events.push({ ...base, session: op.session, routineId });
  } else {
    const inline = Object.fromEntries(Object.entries(op).filter(([key]) => key !== 'session'));
    const ops = op.op === 'appEdit' ? op.ops : [inline];
    requireControl(ctx, 'appEdit')(routineId, plainCopy(ops));
    ctx.events.push({ ...base, op: 'appEdit', session: op.session, routineId, ops: plainCopy(ops) });
  }
  ctx.structureStale = true;
}

function weekStart(ctx, week, day) {
  const report = ctx.behaviour.painReport;
  if (report !== null && report.week === week) {
    ctx.events.push({ type: 'pain', date: isoDate(day), ...plainCopy(report) });
  }
  const edits = ctx.behaviour.edits.filter((edit) => edit.week === week);
  if (edits.length === 0) return;
  advanceTo(ctx.clock, day * DAY_MS + EDIT_TIME_SEC * 1000);
  for (const edit of edits) applyEdit(ctx, edit.op, week, day);
}

function layoffWindow(behaviour, weeks) {
  if (!behaviour.layoffDays) return null;
  const fromWeek = behaviour.layoffFromWeek ?? Math.floor(weeks / 2) + 1;
  const from = 7 * (fromWeek - 1);
  if (from >= 7 * weeks) return null;
  return { from, to: from + behaviour.layoffDays };
}

function runCalendar(ctx, hooks) {
  const trainingDays = new Set(ctx.trainingDays);
  const layoff = layoffWindow(ctx.behaviour, ctx.weeks);
  let planned = 0;
  for (let offset = 0; offset < 7 * ctx.weeks; offset += 1) {
    const day = ctx.startDay + offset;
    const week = Math.floor(offset / 7) + 1;
    if (offset % 7 === 0) hooks.weekStart(week, day);
    if (layoff && offset === layoff.from) {
      ctx.events.push({ type: 'layoff', from: isoDate(day), to: isoDate(ctx.startDay + layoff.to - 1),
        days: ctx.behaviour.layoffDays });
    }
    if (!trainingDays.has(weekdayOf(day))) continue;
    const k = planned;
    planned += 1;
    const attends = randomSource(deriveSeed(ctx.seed, ctx.label, 'attend', day)).next() < ctx.behaviour.adherence;
    let reason = null;
    if (ctx.behaviour.missWeeks.includes(week)) reason = 'missWeek';
    else if (layoff && offset >= layoff.from && offset < layoff.to) reason = 'layoff';
    else if (!attends) reason = 'adherence';
    hooks.trainingDay({ k, day, week, offset, reason });
  }
  return planned;
}

function baseContext({ fake, behaviour, startDay, weeks, seed, label }) {
  const carry = behaviour.carry;
  return {
    fake, clock: fake.clock, behaviour, startDay, weeks, seed, label, plan: null, events: [], logged: 0,
    carriedWorkouts: carry?.workouts ?? 0,
    routines: new Map(), routineOrder: [], templates: new Map(), deletedRoutines: new Set(), accountWorkouts: [],
    measurements: [], structureStale: true, valuesStale: true, rendered: new Map(), latent: new Map(),
    chosen: new Map(Object.entries(carry?.chosen ?? {})),
    memory: new Map(Object.entries(plainCopy(carry?.exercises ?? {}))),
    lastSets: new Map(), pendingUpdates: new Map(), updatesQueued: 0, nextSession: null,
    trackIdsByTemplate: new Map(), updateRoutineValues: behaviour.updateRoutineValues,
    bodyweightKg: DEFAULT_BODYWEIGHT_KG, experience: 'intermediate', capMin: null, trainingDays: [1, 3, 5],
    data: dataModel(),
  };
}

const sortedEntries = (map) => Object.fromEntries([...map.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)));

/** The lifter's latent strength per template at the end of the window, in template id order. */
function finalStrength(ctx) {
  const offset = 7 * ctx.weeks;
  const templates = {};
  const known = ctx.behaviour.strength ?? {};
  const ids = [...new Set([...Object.keys(known), ...ctx.latent.keys()])].sort();
  for (const id of ids) {
    const stalled = ctx.latent.get(id)?.stalled ?? stallsLift(ctx.behaviour, stallIds(ctx, id));
    const out = {};
    for (const key of ['e1rmKg', 'holdSec']) {
      const start = ctx.latent.get(id)?.[key] ?? known[id]?.[key];
      if (start !== undefined) out[key] = round4(start * growthFactor(ctx.behaviour, stalled, offset));
    }
    if (Object.keys(out).length > 0) templates[id] = out;
  }
  return templates;
}

function strengthEvent(ctx) {
  const carry = { workouts: ctx.carriedWorkouts + ctx.logged, nextSession: ctx.nextSession,
    chosen: sortedEntries(ctx.chosen), exercises: plainCopy(sortedEntries(ctx.memory)) };
  return { type: 'strength', date: isoDate(ctx.startDay + 7 * ctx.weeks), templates: finalStrength(ctx), carry };
}

function rotationStart(plan, sessions, key) {
  const all = plan.prescription.sessions;
  const from = key === null ? -1 : all.findIndex((session) => session?.key === key);
  if (from < 0) return 0;
  for (let step = 0; step < all.length; step += 1) {
    const index = sessions.indexOf(all[(from + step) % all.length]);
    if (index >= 0) return index;
  }
  return 0;
}

function reportUnperformedUpdates(ctx) {
  const left = [...ctx.pendingUpdates].flatMap(([session, queue]) => queue.map((pending) => ({ session, pending })));
  left.sort((a, b) => b.pending.at - a.pending.at || b.pending.order - a.pending.order);
  for (const { session, pending } of left) {
    ctx.events.splice(pending.at, 0, { type: 'edit', week: pending.week, date: isoDate(pending.day),
      op: 'updateRoutine', session, routineId: bindingOf(ctx, session), skipped: 'not-performed' });
  }
}

/**
 * Simulates a lifter following a plan for `weeks` weeks from `startDate` (DESIGN.md 12.2), through the fake's
 * FakeControl. Deterministic: the same inputs, seed and fake state give the same calls, byte for byte.
 *
 * Behaviour `edits` are `{week, op}`. Each is applied at 08:00 UTC on the first day of its week (or at the fake's
 * current time when that is later), before that day's workout; weeks outside this run's window are left alone, so a
 * weekly harness can shift one list. `op` is one of:
 * - `{op: "appEdit", session, ops}`: FakeControl.appEdit ops on the session's routine; or one such op written inline
 *   with `session`, e.g. `{op: "swap", session: "A", exercise: 1, templateId}` (also `addExercise`, `removeExercise`,
 *   `moveExercise`, `addSet`, `removeSet`, `moveSet`, `editSet`, `setRest`, `setSuperset`, `editNote`, `clearNote`,
 *   `appendNote`, `rename`, `moveToFolder`);
 * - `{op: "updateRoutine", session, changes?}`: the session's next workout is performed with `changes` (indexes into
 *   the workout as performed: `moveExercise {from, to}`, `removeExercise {exercise}`, `addSet {exercise}`,
 *   `removeSet {exercise, set?}`, `addExercise {templateId, at?, sets?}`, `swap {exercise, templateId, sets?}`;
 *   default one added set on the first exercise) and saved with "Update Routine", `logWorkout({structure: "update"})`;
 * - `{op: "webEditorSave", session, repRangeMode?}`, `{op: "deleteRoutine", session}` (later sessions of it become
 *   free workouts) and `{op: "deleteFolder"}` (the plan's folder);
 * - `{op: "amendWorkout", workoutId? | session? and nth?, sets?}` (default: one rep fewer on the first working set)
 *   and `{op: "deleteWorkout", workoutId? | session? and nth?}`, on the nth most recent workout before the edit;
 * - `{op: "setUpdateRoutineValues", value}`: Hevy's toggle from then on.
 * An edit that finds no routine or workout becomes a `skipped` edit event, and an "Update Routine" whose session is not
 * performed by the end of the window a `skipped: "not-performed"` one, dated and placed where it was scheduled; an edit
 * with a missing or mistyped field throws before anything runs; one whose indexes do not fit the routine throws (from
 * the fake) when it is applied.
 *
 * The lifter follows each routine as the app shows it, including in-app edits to weights, durations and rest timers,
 * and corrects values that Hevy's automatic update copied back from its own typos. A set the plan prescribes is done
 * at an effort drawn in the RIR range of the prescription rendered with its overlays ([PRO 2.14], capped at
 * `effort.rirCap`), a top-set track's back-off sets at [PRO 2.9]'s back-off effort; a slot's `extraRir` is already in
 * its track's effort and is not added again. The fake's clock must not be past the save time of any workout of the
 * window (RangeError otherwise, so start the fake's clock before `startDate`).
 *
 * Weekly runs of one lifter: pass the final `strength` event's `templates` as `behaviour.strength` and its `carry` as
 * `behaviour.carry` (latent strength; the loads, durations and distances it meant for each routine set; the loads it
 * chose for plan tracks without one; the workouts logged so far, which "alternate" pounds follow; the session its next
 * training day is planned for, so the session rotation goes on where the last run left it), and shift every
 * week number by the weeks already run (`edits`, `missWeeks`, `overCapWeeks`, `painReport.week`, `stallFromWeek`,
 * which may then be 0 or below for a stall that began earlier, and `layoffFromWeek`; a layoff that began earlier
 * continues as `layoffFromWeek` 1 with the days left).
 *
 * @param {{fake: FakeControl, plan: object, behaviour: Partial<Behaviour>, startDate: string, weeks: number,
 *   seed: number}} x
 * @returns {{workouts: number, events: SimEvent[]}} the number of workouts logged, and what happened in date order
 *   (workouts, missed sessions, the layoff, edits, the pain report, then the lifter's final `strength` with its
 *   `carry`)
 */
export function simulate(x) {
  const startDay = checkCommon(x ?? {});
  const behaviour = normaliseBehaviour(x.behaviour);
  const plan = x.plan;
  checkPlan(plan, behaviour);
  const ctx = baseContext({ fake: x.fake, behaviour, startDay, weeks: x.weeks, seed: x.seed, label: 'simulate' });
  ctx.plan = plan;
  const profile = plan.profile ?? {};
  ctx.capMin = Number.isFinite(profile.sessionCapMin) ? profile.sessionCapMin : null;
  ctx.experience = profile.experience?.confirmed ?? 'intermediate';
  const tracks = Object.values(plan.prescription.tracks)
    .filter((track) => track && typeof track.templateId === 'string');
  const trackWithBodyweight = tracks.find((track) => Number.isFinite(track.bodyweight));
  ctx.bodyweightKg = Number.isFinite(profile.bodyweight?.kg) && profile.bodyweight.kg > 0 ? profile.bodyweight.kg
    : trackWithBodyweight ? kgOf(trackWithBodyweight.bodyweight / 100, trackWithBodyweight.unit === 'lb' ? 'lb' : 'kg')
      : DEFAULT_BODYWEIGHT_KG;
  ctx.trainingDays = behaviour.trainingDays ?? DEFAULT_TRAINING_DAYS[profile.schedule?.days] ?? [1, 3, 5];
  const sessions = plan.prescription.sessions.filter((session) => session && session.status !== 'retired'
    && plan.hevy?.bindings?.[session.key]?.status !== 'retired');
  if (sessions.length === 0) throw new RangeError('the plan has no active session to simulate');
  for (const track of tracks) {
    for (const id of [track.trackId, track.entryId].filter((value) => typeof value === 'string')) {
      if (!ctx.trackIdsByTemplate.has(track.templateId)) ctx.trackIdsByTemplate.set(track.templateId, []);
      ctx.trackIdsByTemplate.get(track.templateId).push(id);
    }
  }
  if (x.weeks === 0) return { workouts: 0, events: [] };
  readAccount(ctx);
  for (const session of sessions) {
    for (const slot of session.slots ?? []) {
      const track = slot ? plan.prescription.tracks[slot.trackId] : undefined;
      if (track && track.templateId === slot.templateId && !ctx.latent.has(track.templateId)) anchorTrack(ctx, track);
    }
  }
  const first = rotationStart(plan, sessions, behaviour.carry?.nextSession ?? null);
  const planned = runCalendar(ctx, {
    weekStart: (week, day) => weekStart(ctx, week, day),
    trainingDay: ({ k, day, week, offset, reason }) => {
      const session = sessions[(first + k) % sessions.length];
      const boundId = bindingOf(ctx, session.key);
      const deleted = boundId !== null && ctx.deletedRoutines.has(boundId);
      const routineId = deleted ? null : boundId;
      if (reason !== null) {
        ctx.events.push({ type: 'missed', week, date: isoDate(day), session: session.key, routineId, reason });
        return;
      }
      const draws = openSession(ctx, day);
      const routine = liveRoutine(ctx, routineId);
      const items = routine ? itemsFromRoutine(ctx, session, routine, offset) : itemsFromPlan(ctx, session, offset);
      const pending = ctx.pendingUpdates.get(session.key)?.[0];
      const event = logSession(ctx, draws, { routineId, items, day, week, offset, sessionKey: session.key,
        structureChanges: pending && routine ? pending.changes : null });
      if (pending && routine && event) {
        ctx.pendingUpdates.get(session.key).shift();
        ctx.events.push({ type: 'edit', week, date: isoDate(day), op: 'updateRoutine', session: session.key, routineId,
          workoutId: event.workoutId, changes: plainCopy(pending.changes), scheduledWeek: pending.week });
      }
    },
  });
  reportUnperformedUpdates(ctx);
  ctx.nextSession = sessions[(first + planned) % sessions.length].key;
  ctx.events.push(strengthEvent(ctx));
  return { workouts: ctx.logged, events: ctx.events };
}

/**
 * Logs the history a lifter builds before any plan exists (DESIGN.md 12.2): workouts from the routines the "user"
 * made in the app (every live routine of the account, in Hevy's list order, round robin over the training days); an
 * account without routines repeats its most recent workouts as free workouts. The same behaviour model as
 * `simulate` (adherence, missed weeks, layoff, progress and stalls, RPE, ticked sets, typos, failure and drop sets,
 * pounds); the lifter keeps each routine's own loads for each of its exercises (a heavy and a light day stay apart)
 * and adds a load step there once every typed working set beats its reps by 3. `edits`, `painReport` and
 * `overCapWeeks` belong to a plan and are not used here; `strength` and `carry` are read as in `simulate` (except
 * `carry.nextSession`, a plan session), but no carry is returned, so run it over the whole history window at once. The
 * fake's clock must not be past any workout's save time (RangeError otherwise).
 *
 * `strength` is the lifter's latent strength at the end of the window, per template it performed or was given (the
 * `templates` of `simulate`'s final strength event): pass it as `simulate`'s `behaviour.strength`, so the planned
 * lifter keeps the strength its history shows and a starting load that is too heavy or too light shows in its reps.
 * @param {{fake: FakeControl, behaviour: Partial<Behaviour>, startDate: string, weeks: number, seed: number}} x
 * @returns {{workouts: number, strength: Record<string, {e1rmKg?: number, holdSec?: number}>}}
 */
export function preHistory(x) {
  const startDay = checkCommon(x ?? {});
  const behaviour = normaliseBehaviour(x.behaviour);
  const ctx = baseContext({ fake: x.fake, behaviour, startDay, weeks: x.weeks, seed: x.seed, label: 'preHistory' });
  ctx.trainingDays = behaviour.trainingDays ?? [1, 3, 5];
  if (x.weeks === 0) return { workouts: 0, strength: finalStrength(ctx) };
  readAccount(ctx);
  const weight = ctx.measurements.find((entry) => Number.isFinite(entry.weight_kg) && entry.weight_kg > 0);
  if (weight) ctx.bodyweightKg = weight.weight_kg;
  let sources = ctx.routineOrder.map((id) => ({ routineId: id }));
  if (sources.length === 0) {
    const seen = new Set();
    const recent = [];
    for (const workout of ctx.accountWorkouts) {
      const key = (workout.exercises ?? []).map((exercise) => exercise.exercise_template_id).join(',');
      if (key === '' || seen.has(key)) continue;
      seen.add(key);
      recent.push(workout);
      if (recent.length === 3) break;
    }
    sources = recent.reverse().map((workout) => ({ routineId: null, exercises: workout.exercises }));
  }
  if (sources.length === 0) throw new RangeError('preHistory needs routines or workouts in the account to repeat');
  runCalendar(ctx, {
    weekStart: () => {},
    trainingDay: ({ k, day, week, offset, reason }) => {
      if (reason !== null) return;
      const index = k % sources.length;
      const source = sources[index];
      const draws = openSession(ctx, day);
      const routine = source.routineId === null ? null : liveRoutine(ctx, source.routineId);
      const exercises = routine ? routine.exercises : (source.exercises ?? []);
      const prefix = routine ? source.routineId : `free-${index}`;
      const items = occurrences(prefix, exercises).map(({ exercise, key }) => freeItem(ctx, exercise, offset, key));
      if (items.length === 0) return;
      logSession(ctx, draws, { routineId: routine ? source.routineId : null, items, day, week, offset, sessionKey: null,
        structureChanges: null });
    },
  });
  return { workouts: ctx.logged, strength: finalStrength(ctx) };
}
