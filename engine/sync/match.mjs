import { cToKg } from '../load/grid.mjs';
import { fail } from '../util/errors.mjs';
import { parseInstant } from '../util/time.mjs';
import { align, sameWeight } from './align.mjs';

/**
 * Workout transitions against a plan's ledger and the matching of performed work to planned slots [SYN 2.3.2,
 * 2.3.3]. Slots (`A0`) are the exposure unit and tracks the progression unit (DESIGN.md 8.1 change 4). Pure: no clock,
 * no I/O, inputs never modified.
 *
 * @typedef {import('./canonical.mjs').NWorkout} NWorkout
 * @typedef {{id: string, kind: 'NEW' | 'PRE_PLAN' | 'SAME' | 'AMENDED' | 'DELETED_AFTER_MATCH' | 'DELETED_IGNORED'
 *   | 'DELETED_UNSEEN', fingerprint?: string | null, workout?: NWorkout, deletedAt?: string | null,
 *   anomaly?: 'undeleted'}} Transition
 *   `workout` (a copy of the cached body) and `fingerprint` come with `NEW`, `PRE_PLAN` and `AMENDED`; `deletedAt`
 *   with the deletions; `anomaly` marks a workout live again after the ledger recorded it deleted
 * @typedef {{type: 'normal' | 'failure' | 'dropset', weightKg: number | null, reps: number | null, rpe: number | null,
 *   durationSeconds?: number, distanceMeters?: number}} ExposureSet
 * @typedef {{workoutId: string, slotKey: string, trackId: string, matchedBy: 'routine' | 'exercise',
 *   startTime: string, sets: ExposureSet[], extras: ExposureSet[], droppedSets: number,
 *   possiblePlaceholder: boolean, decisionId: string | null}} Exposure
 *   `schemas/plan.schema.json` `$defs/exposure`
 */

const WARMUP = 'warmup';
const EXPOSURE_SET_TYPES = new Set(['normal', 'failure', 'dropset']);
const TIMED_TYPES = new Set([
  'duration',
  'weight_duration',
  'distance_duration',
  'short_distance_weight',
  'floors_duration',
  'steps_duration',
]);
const PERCENT = 100;
const C_PER_UNIT = 100;

/**
 * The transitions of the workout cache against the plan's ledger [SYN 2.3.2], one per cached workout, in ascending
 * code-unit order of the ids. A live workout is `NEW` (`PRE_PLAN` when it started before `activeFrom`, instants
 * compared, never text) without a ledger entry, `SAME` when a matched or ignored entry holds its fingerprint,
 * `AMENDED` when a matched entry holds another fingerprint, and `NEW` when an ignored or deleted entry holds another
 * one (a deleted entry marks the anomaly `undeleted`). A tombstone is `DELETED_AFTER_MATCH` for a matched entry,
 * `DELETED_IGNORED` for an ignored one, `SAME` for a deleted one or, without an entry, when the cache kept the
 * workout's body (it was seen), and `DELETED_UNSEEN` for an id never seen.
 * @param {{workouts?: Record<string, {fingerprint: string | null, deleted: {at: string | null} | null,
 *   body: NWorkout | null}>}} cache a WorkoutCache (DESIGN.md 6d)
 * @param {Record<string, {status: 'matched' | 'ignored' | 'deleted', fingerprint: string}>} ledger
 * @param {string} activeFrom the plan's first apply
 * @returns {Transition[]}
 * @throws {TypeError} when `activeFrom` is not a timestamp
 */
export function transitions(cache, ledger, activeFrom) {
  const fromMs = parseInstant(activeFrom);
  if (!Number.isFinite(fromMs)) throw new TypeError('transitions needs the plan\'s activeFrom as a timestamp.');
  const workouts = isObject(cache?.workouts) ? cache.workouts : {};
  const entries = isObject(ledger) ? ledger : {};
  const out = [];
  for (const id of Object.keys(workouts).sort()) {
    const entry = workouts[id];
    if (!isObject(entry)) continue;
    const L = Object.hasOwn(entries, id) && isObject(entries[id]) ? entries[id] : null;
    const body = isObject(entry.body) ? entry.body : null;
    if (entry.deleted === null || entry.deleted === undefined) {
      if (body === null) continue;
      const fingerprint = entry.fingerprint ?? null;
      const started = parseInstant(body.startTime);
      const prePlan = !(Number.isFinite(started) && started >= fromMs);
      const status = L?.status ?? null;
      if (L === null) {
        out.push({ id, kind: prePlan ? 'PRE_PLAN' : 'NEW', fingerprint, workout: structuredClone(body) });
      } else if (L.fingerprint === fingerprint && status !== 'deleted') {
        out.push({ id, kind: 'SAME' });
      } else if (status === 'matched') {
        out.push({ id, kind: 'AMENDED', fingerprint, workout: structuredClone(body) });
      } else {
        const t = { id, kind: prePlan ? 'PRE_PLAN' : 'NEW', fingerprint, workout: structuredClone(body) };
        if (status === 'deleted') t.anomaly = 'undeleted';
        out.push(t);
      }
      continue;
    }
    const deletedAt = typeof entry.deleted?.at === 'string' ? entry.deleted.at : null;
    if (L !== null) {
      if (L.status === 'matched') out.push({ id, kind: 'DELETED_AFTER_MATCH', deletedAt });
      else if (L.status === 'ignored') out.push({ id, kind: 'DELETED_IGNORED', deletedAt });
      else out.push({ id, kind: 'SAME' });
    } else if (body !== null) {
      out.push({ id, kind: 'SAME' });
    } else {
      out.push({ id, kind: 'DELETED_UNSEEN', deletedAt });
    }
  }
  return out;
}

/**
 * Matches one workout's performed work to the planned slots of a plan version [SYN 2.3.3].
 *
 * 1. By routine first: when the workout's `routineId` is a session's current routine id or in its
 *    `routineIdHistory`, that session's slots (in order, with the sets their tracks prescribe) are aligned with the
 *    workout's exercises (2.3.4). A matched pair, moved or not, is an exposure (`matchedBy: "routine"`); a swap pair
 *    records `substituted {slotKey, by}`; a planned exercise missing from the workout, or logged with warm-ups only,
 *    is `skipped`. Unmanaged and retired slots are never exposures, substitutions or skips.
 * 2. Then by exercise: every exercise not yet attached goes to the extras of the workout's exposure of the same
 *    template when there is one (one exposure per template); otherwise to the best active managed slot of that
 *    template by `FIT_ORDER`: the distance of the median working reps to the slot's range (a fixed target r as
 *    [r, r]; timed types have distance 0), then the distance to its midpoint, then, for a workout no session matched
 *    by routine (a free workout, or one from a routine outside the plan), the session that plans the most of the
 *    workout's templates (the session the workout was done as), then the smallest difference between the working
 *    sets performed and the slot's planned working sets, then session order, then position; with no such slot its
 *    template is `unplanned`. Every key comes from the workout and the version alone, so a re-match is the same.
 * 3. An exposure holds the working sets (type not `warmup`, `reps > 0`, or for timed types a positive duration or
 *    distance), the count of other non-warm-up sets (`droppedSets`), and `possiblePlaceholder` when every working set
 *    equals its planned set's target weight and range start (or target duration or distance) with no RPE.
 * @param {NWorkout} w
 * @param {object} version the plan of the version in force at `w.startTime` (DESIGN.md 6c)
 * @param {{rules: {get(key: string): any}, runId?: string}} ctx the rules convert pound loads to kg
 * @returns {{session: string | null, exposures: Exposure[], substituted: {slotKey: string, by: string}[],
 *   skipped: string[], unplanned: string[]}} `session` is the key of the session matched by routine, or null
 */
export function matchWorkout(w, version, ctx) {
  const rules = ctx?.rules ?? null;
  const performed = arrayOf(w?.exercises);
  const sessions = activeSessions(version);
  const session = sessionOfRoutine(version, sessions, w?.routineId ?? null);
  const resemblance = session === null ? sessionResemblance(sessions, performed) : null;
  const exposures = [];
  const byTemplate = new Map();
  const substituted = [];
  const skipped = [];
  const unplanned = [];
  const attached = new Set();
  const add = (exposure, template) => {
    exposures.push(exposure);
    if (!byTemplate.has(template)) byTemplate.set(template, exposure);
  };

  if (session !== null) {
    const planned = session.slots.map((slot) => plannedExercise(version, slot, rules));
    const al = align(planned, performed.map((e) => ({ templateId: e?.templateId ?? null, sets: arrayOf(e?.sets) })));
    const refPos = new Map(al.refKeys.map((key, i) => [key, i]));
    for (const j of al.matched) {
      const p = planned[refPos.get(al.otherKeys[j])];
      attached.add(j);
      if (!p.active) continue;
      const exposure = exposureOf(w, performed[j], p, 'routine');
      if (exposure === null) skipped.push(p.slotKey);
      else add(exposure, p.templateId);
    }
    for (const [i, j] of al.swaps) {
      if (planned[i].active) substituted.push({ slotKey: planned[i].slotKey, by: performed[j]?.templateId ?? null });
    }
    for (const i of al.removed) if (planned[i].active) skipped.push(planned[i].slotKey);
  }

  for (let j = 0; j < performed.length; j += 1) {
    if (attached.has(j)) continue;
    const e = performed[j];
    const template = e?.templateId ?? null;
    if (!arrayOf(e?.sets).some((s) => s?.type !== WARMUP)) continue;
    if (byTemplate.has(template)) {
      const host = byTemplate.get(template);
      host.extras.push(...workingSets(e, host.templateType).sets);
      continue;
    }
    const best = bestSlot(version, sessions, template, e, rules, resemblance);
    if (best === null) {
      if (!unplanned.includes(template)) unplanned.push(template);
      continue;
    }
    const exposure = exposureOf(w, e, best, 'exercise');
    if (exposure !== null) add(exposure, template);
  }

  for (const exposure of exposures) delete exposure.templateType;
  return { session: session?.key ?? null, exposures, substituted, skipped, unplanned };
}

/**
 * The plan version in force at an instant [SYN 2.3.3 step 1]: the latest version applied at or before it, found by
 * walking from the head through `header.parentVersion`; the first version when the instant precedes every apply.
 * @param {object} head the head plan
 * @param {Map<number, object> | Record<string, object>} versions the version index (plans by version number)
 * @param {string} startTime
 * @returns {object} that version's plan
 * @throws {import('../util/errors.mjs').EngineError} PLAN_VERSION_MISSING when a version on the way is not in the index
 */
export function versionAt(head, versions, startTime) {
  const t = parseInstant(startTime);
  let plan = head;
  const seen = new Set();
  for (;;) {
    const applied = parseInstant(plan?.header?.appliedAt);
    if (Number.isFinite(applied) && Number.isFinite(t) && applied <= t) return plan;
    const parent = plan?.header?.parentVersion ?? null;
    if (parent === null || seen.has(parent)) return plan;
    seen.add(parent);
    plan = versionNumbered(head, versions, parent);
  }
}

/**
 * A plan version by number: the head itself, or the index's entry.
 * @param {object} head
 * @param {Map<number, object> | Record<string, object>} versions
 * @param {number} n
 * @returns {object}
 * @throws {import('../util/errors.mjs').EngineError} PLAN_VERSION_MISSING when the index lacks it
 */
export function versionNumbered(head, versions, n) {
  if (head?.header?.version === n) return head;
  let found = null;
  if (versions instanceof Map) found = versions.get(n) ?? versions.get(String(n)) ?? null;
  else if (isObject(versions)) found = versions[String(n)] ?? null;
  if (!isObject(found)) {
    fail('PLAN_VERSION_MISSING', `Plan version ${n} is needed to match a workout, but its snapshot in the plan's history folder is missing.`, { version: n });
  }
  return found;
}

/**
 * The exposure one workout gives one slot of a plan version by exercise [SYN 2.3.3 steps 4 to 6]: the workout's first
 * exercise of the slot's template with a non-warm-up set gives the working sets, and its later exercises of that
 * template are extras. The second matching pass uses it again when a workout that fed a slot created by an earlier
 * second pass is amended, since the version the ledger names predates that slot.
 * @param {NWorkout} w
 * @param {object} version the plan holding the slot (DESIGN.md 6c)
 * @param {string} slotKey
 * @param {{rules: {get(key: string): any}}} ctx
 * @returns {Exposure | null} null when the slot is not an active managed slot of the version, or the workout did not
 *   perform its template
 */
export function exposureForSlot(w, version, slotKey, ctx) {
  const rules = ctx?.rules ?? null;
  for (const session of activeSessions(version)) {
    const slot = session.slots.find((s) => s?.key === slotKey);
    if (!slot) continue;
    const p = plannedExercise(version, slot, rules);
    if (!p.active) return null;
    const performed = arrayOf(w?.exercises).filter((e) => e?.templateId === p.templateId && arrayOf(e?.sets).some((s) => isObject(s) && s.type !== WARMUP));
    if (performed.length === 0) return null;
    const exposure = exposureOf(w, performed[0], p, 'exercise');
    for (const e of performed.slice(1)) exposure.extras.push(...workingSets(e, p.templateType).sets);
    delete exposure.templateType;
    return exposure;
  }
  return null;
}

/**
 * A session's prescription as a canonical routine (`NRoutine`, [SYN 4.1]): the reference a routine without a
 * baseline is compared with. Each slot gives its exercise with its slot key as `trackKey` (null for an unmanaged
 * slot), its superset group, its rest and the sets its track prescribes: ramp sets first, then the working sets at the
 * target load, ranged unless the range holds one value (fixed reps then, warm-ups following the working sets' form, so
 * no exercise mixes ranged and fixed sets); notes are empty and `updatedAt` is null.
 * @param {object} version the plan (DESIGN.md 6c)
 * @param {object} session one of its sessions
 * @param {{rules: {get(key: string): any}}} ctx the rules convert pound loads to kg
 * @returns {object} an NRoutine
 */
export function plannedRoutine(version, session, ctx) {
  const rules = ctx?.rules ?? null;
  return {
    title: typeof session?.title === 'string' ? session.title : null,
    folderId: version?.hevy?.folderId ?? null,
    note: { readable: false },
    updatedAt: null,
    exercises: arrayOf(session?.slots).filter(isObject).map((slot) => {
      const p = plannedExercise(version, slot, rules);
      const working = p.sets.filter((s) => s.type !== WARMUP);
      const fixed = working.length > 0 && working.every((s) => s.repRange !== null && s.repRange.start === s.repRange.end);
      const rx = isObject(p.track?.rx) ? p.track.rx : {};
      return {
        templateId: slot.templateId,
        trackKey: slot.managed === false ? null : slot.key,
        supersetId: Number.isInteger(slot.supersetGroup) ? slot.supersetGroup : null,
        restSeconds: Number.isInteger(slot.restSeconds) ? slot.restSeconds : 0,
        note: null,
        sets: p.sets.map((s) => ({
          type: s.type,
          weightKg: s.weightKg,
          reps: fixed && s.repRange !== null ? s.repRange.start : null,
          repRange: fixed ? null : s.repRange,
          durationSeconds: s.type === WARMUP ? null : positiveInt(rx.durationSec),
          distanceMeters: s.type === WARMUP ? null : positiveInt(rx.distanceM),
        })),
      };
    }),
  };
}

/**
 * The working sets of a performed exercise and the count of its other non-warm-up sets, by template type.
 * @param {{sets?: object[]}} e
 * @param {string | null} templateType
 * @returns {{sets: ExposureSet[], dropped: number}}
 */
export function workingSets(e, templateType) {
  const sets = [];
  let dropped = 0;
  for (const s of arrayOf(e?.sets)) {
    if (!isObject(s) || s.type === WARMUP) continue;
    if (isWorking(s, templateType)) sets.push(exposureSet(s));
    else dropped += 1;
  }
  return { sets, dropped };
}

function exposureOf(w, e, p, matchedBy) {
  if (!arrayOf(e?.sets).some((s) => isObject(s) && s.type !== WARMUP)) return null;
  const { sets, dropped } = workingSets(e, p.templateType);
  const placeholder = sets.length > 0 && sets.every((s, k) => ticked(s, p.targets[k], p.templateType));
  return {
    workoutId: w.id,
    slotKey: p.slotKey,
    trackId: p.trackId,
    matchedBy,
    startTime: w.startTime,
    sets,
    extras: [],
    droppedSets: dropped,
    possiblePlaceholder: placeholder,
    decisionId: null,
    templateType: p.templateType,
  };
}

function ticked(set, target, templateType) {
  if (!target || (set.rpe ?? null) !== null || !sameWeight(set.weightKg, target.weightKg)) return false;
  if (TIMED_TYPES.has(templateType ?? '')) {
    return (set.durationSeconds ?? null) === target.durationSeconds && (set.distanceMeters ?? null) === target.distanceMeters;
  }
  return target.start !== null && set.reps === target.start;
}

function isWorking(s, templateType) {
  const reps = positive(s.reps);
  const timed = positive(s.durationSeconds) || positive(s.distanceMeters);
  if (TIMED_TYPES.has(templateType ?? '')) return timed;
  if (templateType === null || templateType === undefined) return reps || timed;
  return reps;
}

function exposureSet(s) {
  const out = {
    type: EXPOSURE_SET_TYPES.has(s.type) ? s.type : 'normal',
    weightKg: finiteOrNull(s.weightKg),
    reps: Number.isInteger(s.reps) && s.reps >= 0 ? s.reps : null,
    rpe: finiteOrNull(s.rpe),
  };
  if (Number.isInteger(s.durationSeconds) && s.durationSeconds >= 0) out.durationSeconds = s.durationSeconds;
  if (typeof s.distanceMeters === 'number' && Number.isFinite(s.distanceMeters) && s.distanceMeters >= 0) out.distanceMeters = s.distanceMeters;
  return out;
}

function plannedExercise(version, slot, rules) {
  const track = version?.prescription?.tracks?.[slot.trackId] ?? null;
  const active = slot.managed !== false && isObject(track) && track.state !== 'RETIRED';
  const templateType = slot.templateType ?? track?.templateType ?? null;
  const { sets, targets } = plannedSets(slot, track, rules);
  return { templateId: slot.templateId, slotKey: slot.key, trackId: slot.trackId, templateType, active, sets, targets, track };
}

function plannedSets(slot, track, rules) {
  const sets = [];
  const targets = [];
  if (!isObject(track) || !isObject(track.rx)) return { sets, targets };
  const rx = track.rx;
  const loadKg = kgOf(rx.load, track.unit, rules);
  for (const warm of arrayOf(slot.warmups)) {
    const weightKg = loadKg === null || typeof warm?.loadPct !== 'number' ? null : (loadKg * warm.loadPct) / PERCENT;
    sets.push({ type: WARMUP, weightKg, repRange: Number.isInteger(warm?.reps) ? { start: warm.reps, end: warm.reps } : null });
  }
  const timed = { durationSeconds: positiveInt(rx.durationSec), distanceMeters: positiveInt(rx.distanceM) };
  const push = (weightKg, range, count) => {
    for (let k = 0; k < count; k += 1) {
      sets.push({ type: 'normal', weightKg, repRange: range === null ? null : { start: range[0], end: range[1] } });
      targets.push({ weightKg, start: range === null ? positiveInt(rx.target) : range[0], ...timed });
    }
  };
  if (track.method === 'top_backoff' && isObject(rx.topSet) && isObject(rx.backoff)) {
    push(loadKg, rangeOf(rx.topSet.repRange) ?? rangeOf(rx.repRange), 1);
    push(kgOf(rx.backoff.load, track.unit, rules), rangeOf(rx.backoff.repRange), positiveInt(rx.backoff.sets) ?? 0);
  } else {
    push(loadKg, rangeOf(rx.repRange), positiveInt(rx.sets) ?? 0);
  }
  return { sets, targets };
}

// The best active managed slot of a template for a performed exercise by `FIT_ORDER` (matchWorkout step 2).
// `resemblance` (null for a workout matched by routine) is, per active session in order, how many of the workout's
// templates it plans: two slots that fit the reps alike go to the session the workout was done as.
function bestSlot(version, sessions, template, e, rules, resemblance) {
  const candidates = [];
  sessions.forEach((session, si) => {
    session.slots.forEach((slot, pi) => {
      if (slot.templateId !== template) return;
      const p = plannedExercise(version, slot, rules);
      if (p.active) candidates.push({ p, si, pi });
    });
  });
  if (candidates.length === 0) return null;
  const { sets } = workingSets(e, candidates[0].p.templateType);
  const reps = sets.map((s) => s.reps).filter((r) => typeof r === 'number').sort((a, b) => a - b);
  const median = reps.length === 0 ? null : reps.length % 2 === 1 ? reps[(reps.length - 1) / 2] : (reps[reps.length / 2 - 1] + reps[reps.length / 2]) / 2;
  const fit = ({ p }) => {
    const range = TIMED_TYPES.has(p.templateType ?? '') ? null : fitRange(p.track);
    if (range === null || median === null) return [0, 0];
    const [lo, hi] = range;
    const d = median < lo ? lo - median : median > hi ? median - hi : 0;
    return [d, Math.abs(median - (lo + hi) / 2)];
  };
  const shared = ({ si }) => (resemblance === null ? 0 : resemblance[si]);
  const setGap = ({ p }) => Math.abs(sets.length - p.targets.length);
  candidates.sort((a, b) => {
    const [da, ma] = fit(a);
    const [db, mb] = fit(b);
    return da - db || ma - mb || shared(b) - shared(a) || setGap(a) - setGap(b) || a.si - b.si || a.pi - b.pi;
  });
  return candidates[0].p;
}

// Per active session (in order), how many distinct templates of the workout, among those performed with a set that
// is not a warm-up, its slots hold, managed or not: the session a free workout most resembles plans the most of them.
function sessionResemblance(sessions, performed) {
  const templates = new Set(performed
    .filter((e) => arrayOf(e?.sets).some((s) => isObject(s) && s.type !== WARMUP))
    .map((e) => e?.templateId ?? null)
    .filter((t) => t !== null));
  return sessions.map((session) => [...new Set(session.slots.filter(isObject).map((slot) => slot.templateId))].filter((t) => templates.has(t)).length);
}

function fitRange(track) {
  const range = rangeOf(track?.rx?.repRange);
  if (range !== null) return range;
  const target = positiveInt(track?.rx?.target);
  return target === null ? null : [target, target];
}

function activeSessions(version) {
  return arrayOf(version?.prescription?.sessions).filter((s) => isObject(s) && s.status !== 'retired' && Array.isArray(s.slots));
}

function sessionOfRoutine(version, sessions, routineId) {
  if (routineId === null || routineId === undefined) return null;
  const bindings = isObject(version?.hevy?.bindings) ? version.hevy.bindings : {};
  for (const session of sessions) {
    const binding = bindings[session.key];
    if (!isObject(binding)) continue;
    if (binding.routineId === routineId || arrayOf(binding.routineIdHistory).includes(routineId)) return session;
  }
  return null;
}

function kgOf(c, unit, rules) {
  if (c === null || c === undefined || typeof c !== 'number') return null;
  if (unit === 'lb') return cToKg(c, 'lb', rules);
  return c / C_PER_UNIT;
}

function rangeOf(range) {
  return Array.isArray(range) && range.length === 2 && Number.isInteger(range[0]) && Number.isInteger(range[1]) ? [range[0], range[1]] : null;
}

function positive(v) {
  return typeof v === 'number' && Number.isFinite(v) && v > 0;
}

function positiveInt(v) {
  return Number.isInteger(v) && v > 0 ? v : null;
}

function finiteOrNull(v) {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function arrayOf(value) {
  return Array.isArray(value) ? value : [];
}
