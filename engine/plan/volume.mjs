import { fail } from '../util/errors.mjs';

const MODES = ['plan', 'history'];
const SIDE_IDS = ['push', 'pull', 'knee', 'hip'];
const NO_SIDE = 'none';
const BALANCE_CHECKS = {
  pushPull: { a: 'push', b: 'pull', aOverB: 'pushOverPull', bOverA: 'pullOverPush' },
  kneeHip: { a: 'knee', b: 'hip', aOverB: 'kneeOverHip', bOverA: 'hipOverKnee' },
};
const COUNTED_SOURCES = ['database', 'override', 'hevy_fallback'];
const UNATTRIBUTED = 'unattributed';
const MARK_EXCLUDED = '@excluded';
const MARK_UNATTRIBUTED = '@unattributed';
const INJURY_REASONS = new Set(['injury_pattern', 'injury_stress']);

// Credits that are not multiples of 0.5 are inexact in binary floating point (taxonomy-and-mapping.md T8).
const TOLERANCE = 1e-9;

/**
 * The contribution vector of one exercise [TAX T7]. `w` holds fine-muscle credits (a muscle listed twice keeps the
 * larger credit), `direct` the muscles credited as primary, `bucket` the `delts_unspecified` credit and the
 * `unattributed` share of the set count (1 for the whole set); `side` and `slot` come from the movement pattern and
 * are `none` and null for the Hevy fallback. An entry with `hardSets: false` (a control drill, DESIGN.md 6a) credits
 * no muscle: empty `w` and `direct`, side `none` (DESIGN.md 8.2).
 * @typedef {object} Vector
 * @property {'database' | 'override' | 'hevy_fallback' | 'excluded' | 'unattributed'} source
 * @property {string | null} entryId the database entry the exercise counts as
 * @property {string | null} pattern
 * @property {Record<string, number>} w
 * @property {string[]} direct sorted
 * @property {Record<string, number>} bucket
 * @property {'push' | 'pull' | 'knee' | 'hip' | 'none'} side
 * @property {string | null} slot
 * @property {string | null} reason why an exercise is excluded (`non_training`, or the Hevy group such as `cardio`)
 *   or wholly unattributed (`unknown_template`)
 */

/**
 * One session (plan) or workout (history) to count (DESIGN.md 4.9).
 * @typedef {object} CountSession
 * @property {string} id session key or workout id, unique in the list
 * @property {[number, number]} [timesPerWeek] a rational `[num, den]` (plan mode; `[1, 1]` when absent)
 * @property {{entryId?: string | null, templateId: string, title?: string | null,
 *   sets: {type: string, reps?: number | null, duration_seconds?: number | null, distance_meters?: number | null}[]}[]}
 *   exercises `durationSeconds` and `distanceMeters` (NWorkout, DESIGN.md 6d) are read too
 */

/**
 * The volume report [TAX 4.4]. Every value is scaled by `D` (the common denominator of the sessions' rates) except
 * `weekly`, which is `scaled / D` (history: `scaled / (D x weeks)`), and the per-session `muscles`, which are one
 * occurrence of that session.
 * @typedef {object} VolumeReport
 * @property {'plan' | 'history'} basis
 * @property {string | null} taxonomyVersion
 * @property {number} D
 * @property {number} weeks history mode's window in weeks (`ctx.weeks`), 1 in plan mode
 * @property {Record<string, {scaled: number, weekly: number, direct: number, sessionsTrained: number, role: string,
 *   source: {database: number, override: number, hevy_fallback: number}}>} muscles every fine muscle
 * @property {Record<string, number>} buckets `delts_unspecified` and the taxonomy's other buckets, and `unattributed`
 * @property {Record<string, number>} byRegion largest credit per set inside each region
 * @property {Record<string, number>} byHevyGroup largest credit per set inside each anatomical Hevy group
 * @property {Record<string, number>} directByGroup sets with a primary in each neglected group
 * @property {{push: number, pull: number, knee: number, hip: number}} sides
 * @property {{pushPull: string, kneeHip: string}} balance `balanceCheck` on `sides` with `ctx.restrictedSides`
 *   (else `ctx.pool.restrictedSides`, else none), the slack (sets a week) scaled by `D x weeks` rather than `D`:
 *   history sides are totals over `weeks` weeks, so the verdict is the one their weekly averages get
 * @property {{id: string, timesPerWeek: [number, number], k: number, exercises: number, slots: string[],
 *   muscles: Record<string, number>}[]} sessions in input order; `exercises` leaves out excluded ones
 * @property {{templateId: string | null, reason: string, sets: number}[]} excluded by template id
 * @property {{templateId: string | null, title: string | null, sets: number}[]} unattributed exercises with any
 *   unattributed share, by template id
 * @property {number} unknownSetTypes set rows whose type is not a key of `volume.setWeight` (they weigh 0)
 */

/**
 * The injury and equipment outcome of the candidate pool ([GEN 2.2] `buildPool`).
 * @typedef {object} PoolInfo
 * @property {(object | string)[]} [pool] kept entries (or their ids)
 * @property {{entryId: string, reason: string}[]} [removed]
 * @property {string[]} [restrictedSides]
 * @property {string[]} [emptySides]
 * @property {string[]} [excused] major muscles with no pool entry that lists them as primary
 */

/**
 * The contribution vector of one planned or logged exercise [TAX T7]: its database entry (`entryId`, else the entry
 * the user's resolution maps its template to, `ctx.resolution.templateToEntry` [TAX T4], which alone decides when a
 * resolution is given; without one, the entry its template resolves to in the stored data: an entry's own template, a
 * template the user linked to an entry, an entry's archived-id alias, then a user alias, earlier sources winning),
 * else the user's confirmed override, else nothing for a non-training template, else the Hevy fallback from the
 * catalog's metadata, else unattributed. An entry with `hardSets: false` gives every muscle credit 0 and no balance
 * side (DESIGN.md 4.9, 8.2); `countWeek` still counts it as an exercise.
 * @param {{entryId?: string | null, templateId: string}} x
 * @param {{db: object, taxonomy: object, links?: object, catalog?: object | null, rules: object,
 *   resolution?: {templateToEntry: Record<string, string>} | null}} ctx
 * @returns {Vector}
 * @throws {import('../util/errors.mjs').EngineError} INPUT_INVALID: an `entryId`, or an entry the resolution maps the
 *   template to, that is not in the database; a resolution without a `templateToEntry` record; an entry or override
 *   naming an unknown muscle or pattern
 */
export function vectorFor(x, ctx) {
  const ix = taxonomyIndex(ctx?.taxonomy);
  return vectorOf(x, ix, makeResolver(ctx), ctx.rules.get('volume.credit'));
}

/**
 * Counts fractional sets per fine muscle [TAX T8]: each set weighs `volume.setWeight[type]` (an unknown type 0,
 * reported; in history mode a set with no reps, duration or distance above 0 weighs 0) and credits its vector. Plan
 * sessions run `timesPerWeek` times (default `[1, 1]`); `D` is the lcm of the reduced denominators and session `s`
 * counts `k_s = num x D / den` times. History counts every workout once, and `ctx.weeks` (default 1) turns the
 * totals into weekly averages; the balance verdicts compare per week too. A muscle is trained in a session at
 * `volume.trainedMin` fractional sets or more (D-018); `sessionsTrained` sums `k_s` over those sessions.
 * @param {CountSession[]} sessions
 * @param {'plan' | 'history'} mode
 * @param {{db: object, taxonomy: object, links?: object, catalog?: object | null, rules: object,
 *   resolution?: {templateToEntry: Record<string, string>} | null, weeks?: number, restrictedSides?: string[],
 *   pool?: PoolInfo}} ctx
 * @returns {VolumeReport}
 * @throws {import('../util/errors.mjs').EngineError} INPUT_INVALID: an unknown mode, a session without a unique id
 *   or exercise list, a malformed `timesPerWeek` or `weeks`, and as `vectorFor`
 */
export function countWeek(sessions, mode, ctx) {
  if (!MODES.includes(mode)) invalid(`Volume is counted in "plan" or "history" mode, not ${describe(mode)}.`);
  if (!Array.isArray(sessions)) invalid('Volume counting needs a list of sessions.');
  const ix = taxonomyIndex(ctx?.taxonomy);
  const rules = ctx.rules;
  const credit = rules.get('volume.credit');
  const weights = rules.get('volume.setWeight');
  const trainedMin = rules.get('volume.trainedMin');
  const weeks = mode === 'history' ? weeksOf(ctx.weeks) : 1;
  const resolver = makeResolver(ctx);
  const rates = sessions.map((s) => rateOf(s, mode));
  const D = rates.reduce((acc, [, den]) => lcm(acc, den), 1);

  const scaled = zeros(ix.muscleIds);
  const direct = zeros(ix.muscleIds);
  const sessionsTrained = zeros(ix.muscleIds);
  const bySource = Object.fromEntries(ix.muscleIds.map((m) => [m, zeros(COUNTED_SOURCES)]));
  const buckets = zeros([...ix.buckets.keys(), UNATTRIBUTED]);
  const byRegion = zeros(ix.regions.map((r) => r.id));
  const byHevyGroup = zeros(ix.hevyGroups.map((g) => g.id));
  const directByGroup = zeros(ix.neglected.map((g) => g.id));
  const sides = zeros(SIDE_IDS);
  const excluded = new Map();
  const unattributed = new Map();
  const tally = { unknownSetTypes: 0 };
  const perSession = [];
  const ids = new Set();

  sessions.forEach((session, i) => {
    const id = sessionIdOf(session, ids);
    const [num, den] = rates[i];
    const k = (num * D) / den;
    const per = zeros(ix.muscleIds);
    const slots = new Set();
    let exercises = 0;
    for (const x of session.exercises) {
      const v = vectorOf(x, ix, resolver, credit);
      const n = setCount(x.sets, mode, weights, tally);
      const kn = k * n;
      const templateId = typeof x.templateId === 'string' ? x.templateId : null;
      if (v.source === 'excluded') {
        listed(excluded, templateId, () => ({ templateId, reason: v.reason, sets: 0 })).sets += kn;
        continue;
      }
      exercises += 1;
      if ((v.bucket[UNATTRIBUTED] ?? 0) > 0) {
        const title = typeof x.title === 'string' ? x.title : (resolver.template(templateId)?.title ?? null);
        const item = listed(unattributed, templateId, () => ({ templateId, title, sets: 0 }));
        if (item.title === null) item.title = title;
        item.sets += kn;
      }
      for (const [m, c] of Object.entries(v.w)) {
        per[m] += n * c;
        scaled[m] += kn * c;
        bySource[m][v.source] += kn * c;
      }
      for (const m of v.direct) direct[m] += kn;
      for (const group of ix.neglected) {
        if (group.muscles.some((m) => v.direct.includes(m))) directByGroup[group.id] += kn;
      }
      for (const [b, c] of Object.entries(v.bucket)) buckets[b] += kn * c;
      if (v.side !== NO_SIDE) sides[v.side] += kn;
      if (v.slot !== null) slots.add(v.slot);
      for (const region of ix.regions) byRegion[region.id] += kn * groupCredit(v, region);
      for (const group of ix.hevyGroups) byHevyGroup[group.id] += kn * groupCredit(v, group);
    }
    for (const m of ix.muscleIds) {
      if (atLeast(per[m], trainedMin)) sessionsTrained[m] += k;
    }
    perSession.push({ id, timesPerWeek: [num, den], k, exercises, slots: [...slots].sort(byCodeUnits), muscles: per });
  });

  const muscles = {};
  for (const m of ix.muscleIds) {
    muscles[m] = {
      scaled: scaled[m],
      weekly: scaled[m] / (D * weeks),
      direct: direct[m],
      sessionsTrained: sessionsTrained[m],
      role: ix.muscles.get(m).role,
      source: bySource[m],
    };
  }
  const restrictedSides = ctx.restrictedSides ?? ctx.pool?.restrictedSides ?? [];
  const balanceOf = (which) => balanceVerdict(sides, BALANCE_CHECKS[which], rules, D * weeks, restrictedSides);
  return {
    basis: mode,
    taxonomyVersion: ix.version,
    D,
    weeks,
    muscles,
    buckets,
    byRegion,
    byHevyGroup,
    directByGroup,
    sides,
    balance: {
      pushPull: balanceOf('pushPull'),
      kneeHip: balanceOf('kneeHip'),
    },
    sessions: perSession,
    excluded: sortedValues(excluded),
    unattributed: sortedValues(unattributed),
    unknownSetTypes: tally.unknownSetTypes,
  };
}

/**
 * Half-sets of a muscle [GEN 2.0]: twice its scaled weekly credit, or twice its credit in one occurrence of a
 * session. With the default credits (1 and 0.5) and `D = 1` (every generator plan) these are the generator's integer
 * half-sets; with `D > 1` they are scaled by `D`, like every comparison of the report.
 * @param {VolumeReport} report
 * @param {string} muscle
 * @param {string} [session] a session id of the report
 * @returns {number}
 * @throws {import('../util/errors.mjs').EngineError} INPUT_INVALID: a muscle or session the report does not hold
 */
export function halfSets(report, muscle, session) {
  if (session === undefined || session === null) {
    if (!isObject(report?.muscles) || !Object.hasOwn(report.muscles, muscle)) {
      invalid(`The volume report has no muscle ${describe(muscle)}.`);
    }
    return 2 * report.muscles[muscle].scaled;
  }
  const found = Array.isArray(report?.sessions) ? report.sessions.find((s) => s.id === session) : undefined;
  if (found === undefined) invalid(`The volume report has no session ${describe(session)}.`);
  if (!Object.hasOwn(found.muscles, muscle)) invalid(`The volume report has no muscle ${describe(muscle)}.`);
  return 2 * found.muscles[muscle];
}

/**
 * Push against pull, or knee against hip, on working sets scaled by `D` [TAX T9]: with `ok(x over y, [n, d]) <=> d x
 * x <= max(d x (y + slack x D), n x y)` (`balance.slack`, `balance.ratios`), both directions must hold; `n/a` when
 * both sides are 0. A failing check whose deficient side (the side with fewer sets) is in `restrictedSides` is
 * `waived` while `balance.waiver` is true, otherwise `fail`.
 * @param {{push?: number, pull?: number, knee?: number, hip?: number}} sides
 * @param {'pushPull' | 'kneeHip'} which
 * @param {{rules: object, D?: number, restrictedSides?: Iterable<string>}} ctx `D` defaults to 1
 * @returns {'pass' | 'fail' | 'waived' | 'n/a'}
 * @throws {import('../util/errors.mjs').EngineError} INPUT_INVALID: an unknown check, a side that is not a number 0 or
 *   more, or a `D` that is not a positive whole number
 */
export function balanceCheck(sides, which, ctx) {
  if (!Object.hasOwn(BALANCE_CHECKS, which)) invalid(`The balance check must be "pushPull" or "kneeHip", not ${describe(which)}.`);
  const D = ctx.D ?? 1;
  if (!Number.isInteger(D) || D < 1) invalid(`The scale factor D must be a whole number, 1 or more, not ${describe(D)}.`);
  return balanceVerdict(sides, BALANCE_CHECKS[which], ctx.rules, D, ctx.restrictedSides);
}

/**
 * The full-body checks of [TAX T10] on a plan report. `slotsMissing` lists, per session, the full-body slots no
 * exercise fills (isolation patterns and the Hevy fallback fill none); `slotsWaived` the subset whose every pattern the
 * injury handling emptied (`ctx.pool`: no kept entry of the pattern, and an entry of it removed for `injury_pattern`
 * or `injury_stress`). `pairFailures` lists every unordered pair of sessions, in input order, that leaves a checked
 * muscle untrained in both (one session: that session alone, with `pair` of one id). `countBelowFour` is true when a
 * session holds fewer than `fullBody.minExercises` exercises (excluded ones not counted).
 * @param {VolumeReport} report `countWeek` over the same sessions in plan mode
 * @param {CountSession[] | null} sessions the sessions to check, in order (null: every session of the report)
 * @param {{rules: object, taxonomy: object, db?: object, checked?: string[], checkedMuscles?: string[],
 *   profile?: object, pool?: PoolInfo}} ctx the checked muscles: `checked`, else `checkedMuscles`, else derived with
 *   `checkedMuscles(profile, pool, taxonomy)`. `db` is required when the pool removed an entry for an injury: a
 *   removal names only its entry id, and the waiver needs that entry's pattern (and the pattern of each kept entry
 *   the pool lists by id)
 * @returns {{slotsMissing: Record<string, string[]>, slotsWaived: Record<string, string[]>,
 *   pairFailures: {pair: string[], missing: string[]}[], countBelowFour: boolean}}
 * @throws {import('../util/errors.mjs').EngineError} INPUT_INVALID: a session the report does not hold; a pool with an
 *   injury removal that names, or keeps by id, an entry `ctx.db` does not hold (no `db` at all included); and as
 *   `checkedMuscles`
 */
export function fullBodyCheck(report, sessions, ctx) {
  const ix = taxonomyIndex(ctx?.taxonomy);
  const trainedMin = ctx.rules.get('volume.trainedMin');
  const minExercises = ctx.rules.get('fullBody.minExercises');
  const checked = [...new Set(ctx.checked ?? ctx.checkedMuscles ?? checkedMuscles(ctx.profile ?? null, ctx.pool ?? null, ctx.taxonomy))]
    .sort(byCodeUnits);
  const reportSessions = Array.isArray(report?.sessions) ? report.sessions : [];
  const wanted = Array.isArray(sessions) ? sessions.map((s) => (isObject(s) ? s.id : s)) : reportSessions.map((s) => s.id);
  const rows = wanted.map((id) => reportSessions.find((s) => s.id === id) ?? invalid(`The volume report has no session ${describe(id)}.`));
  const emptied = injuryEmptiedPatterns(ctx.pool, ctx.db);

  const slotsMissing = {};
  const slotsWaived = {};
  for (const row of rows) {
    const missing = ix.slots.filter((slot) => !row.slots.includes(slot.id));
    slotsMissing[row.id] = missing.map((slot) => slot.id).sort(byCodeUnits);
    slotsWaived[row.id] = missing
      .filter((slot) => slot.patterns.length > 0 && slot.patterns.every((p) => emptied.has(p)))
      .map((slot) => slot.id)
      .sort(byCodeUnits);
  }

  const trained = (row, m) => atLeast(row.muscles[m] ?? 0, trainedMin);
  const pairFailures = [];
  if (rows.length === 1) {
    const missing = checked.filter((m) => !trained(rows[0], m));
    if (missing.length > 0) pairFailures.push({ pair: [rows[0].id], missing });
  }
  for (let i = 0; i < rows.length; i += 1) {
    for (let j = i + 1; j < rows.length; j += 1) {
      const missing = checked.filter((m) => !trained(rows[i], m) && !trained(rows[j], m));
      if (missing.length > 0) pairFailures.push({ pair: [rows[i].id, rows[j].id], missing });
    }
  }
  return { slotsMissing, slotsWaived, pairFailures, countBelowFour: rows.some((row) => row.exercises < minExercises) };
}

/**
 * `checked(m)` of [TAX T10]: the major muscles plus the muscles a muscle focus names (a focused minor is promoted for
 * the profile), less the muscles the user excluded, the muscles of the neglected groups the user opted out of, and
 * the muscles the pool excused. A performance focus names a lift and adds nothing.
 * @param {object | null} profile `focus`, `excludedMuscles` and `optOuts` are read
 * @param {PoolInfo | null} pool `excused` is read
 * @param {object} taxonomy
 * @returns {string[]} sorted muscle ids
 * @throws {import('../util/errors.mjs').EngineError} INPUT_INVALID: an unknown muscle or neglected-group id
 */
export function checkedMuscles(profile, pool, taxonomy) {
  const ix = taxonomyIndex(taxonomy);
  const out = new Set(ix.majors);
  if (profile?.focus?.kind === 'muscle') {
    for (const m of knownMuscles(ix, profile.focus.muscles, 'focus muscle')) out.add(m);
  }
  for (const m of knownMuscles(ix, profile?.excludedMuscles, 'excluded muscle')) out.delete(m);
  for (const m of knownMuscles(ix, pool?.excused, 'excused muscle')) out.delete(m);
  for (const groupId of listOf(profile?.optOuts)) {
    const group = ix.neglected.find((g) => g.id === groupId);
    if (group === undefined) invalid(`The opt-out ${describe(groupId)} is not a neglected group of the taxonomy.`);
    for (const m of group.muscles) out.delete(m);
  }
  return [...out].sort(byCodeUnits);
}

function vectorOf(x, ix, resolver, credit) {
  if (!isObject(x)) invalid(`An exercise to count must be an object, not ${describe(x)}.`);
  const templateId = typeof x.templateId === 'string' ? x.templateId : null;
  const named = x.entryId ?? null;
  if (named !== null) {
    if (typeof named !== 'string' || resolver.entry(named) === null) {
      invalid(`The exercise names the entry ${describe(named)}, which is not in the exercise database.`);
    }
    return entryVector(resolver.entry(named), ix, credit);
  }
  const entryId = resolver.entryIdOf(templateId);
  if (entryId !== null) return entryVector(resolver.entry(entryId), ix, credit);
  const override = resolver.override(templateId);
  if (override !== undefined && override !== null) return overrideVector(override, templateId, ix, credit);
  if (templateId !== null && ix.nonTraining.has(templateId)) return emptyVector('excluded', 'non_training');
  const template = resolver.template(templateId);
  if (template !== null) return fallbackVector(template, ix, credit);
  return { ...emptyVector(UNATTRIBUTED, 'unknown_template'), bucket: { [UNATTRIBUTED]: 1 } };
}

function entryVector(entry, ix, credit) {
  const where = `the entry ${entry.id}`;
  const muscles = isObject(entry.muscles) ? entry.muscles : {};
  const v = anatomyVector(ix, credit, muscles.primary, muscles.secondary ?? [], entry.movementPattern, where, {
    source: 'database',
    entryId: entry.id,
  });
  return entry.hardSets === false ? { ...v, w: {}, direct: [], side: NO_SIDE } : v;
}

function overrideVector(override, templateId, ix, credit) {
  if (!isObject(override)) invalid(`The anatomy override of template ${templateId} must be an object.`);
  return anatomyVector(ix, credit, override.primary, override.secondary ?? [], override.pattern ?? null,
    `the anatomy override of template ${templateId}`, { source: 'override', entryId: null });
}

function anatomyVector(ix, credit, primary, secondary, patternId, where, origin) {
  if (!Array.isArray(primary) || !Array.isArray(secondary)) invalid(`The muscles of ${where} must be lists of muscle ids.`);
  const w = {};
  for (const m of primary) {
    knownMuscle(ix, m, where);
    w[m] = Math.max(w[m] ?? 0, credit.direct);
  }
  for (const m of secondary) {
    knownMuscle(ix, m, where);
    w[m] = Math.max(w[m] ?? 0, credit.indirect);
  }
  let pattern = null;
  if (patternId !== null && patternId !== undefined) {
    pattern = typeof patternId === 'string' ? (ix.patterns.get(patternId) ?? null) : null;
    if (pattern === null) invalid(`The movement pattern ${describe(patternId)} of ${where} is not in the taxonomy.`);
  }
  return {
    source: origin.source,
    entryId: origin.entryId,
    pattern: pattern === null ? null : pattern.id,
    w,
    direct: [...new Set(primary)].sort(byCodeUnits),
    bucket: {},
    side: SIDE_IDS.includes(pattern?.side) ? pattern.side : NO_SIDE,
    slot: typeof pattern?.slot === 'string' ? pattern.slot : null,
    reason: null,
  };
}

function fallbackVector(template, ix, credit) {
  const primaryGroup = template.primary_muscle_group;
  const primary = hevyTarget(ix, primaryGroup);
  if (primary.kind === 'excluded') return emptyVector('excluded', String(primaryGroup));
  const w = {};
  const bucket = {};
  const direct = [];
  if (primary.kind === 'muscle') {
    w[primary.id] = credit.direct;
    direct.push(primary.id);
  } else if (primary.kind === 'bucket') {
    bucket[primary.id] = credit.direct;
  } else {
    bucket[UNATTRIBUTED] = 1;
  }
  for (const group of new Set(listOf(template.secondary_muscle_groups))) {
    const target = hevyTarget(ix, group);
    if (target.kind === 'muscle') w[target.id] = Math.max(w[target.id] ?? 0, credit.indirect);
    else if (target.kind === 'bucket') bucket[target.id] = Math.max(bucket[target.id] ?? 0, credit.indirect);
  }
  return { source: 'hevy_fallback', entryId: null, pattern: null, w, direct, bucket, side: NO_SIDE, slot: null, reason: null };
}

function emptyVector(source, reason) {
  return { source, entryId: null, pattern: null, w: {}, direct: [], bucket: {}, side: NO_SIDE, slot: null, reason };
}

function hevyTarget(ix, group) {
  if (typeof group !== 'string') return { kind: UNATTRIBUTED };
  if (!Object.hasOwn(ix.fallback, group)) {
    const sameName = ix.muscles.get(group);
    return sameName?.hevyGroup === group ? { kind: 'muscle', id: group } : { kind: UNATTRIBUTED };
  }
  const mapped = ix.fallback[group];
  if (mapped === MARK_EXCLUDED) return { kind: 'excluded' };
  if (mapped === MARK_UNATTRIBUTED || typeof mapped !== 'string') return { kind: UNATTRIBUTED };
  if (mapped.startsWith('@')) return ix.buckets.has(mapped.slice(1)) ? { kind: 'bucket', id: mapped.slice(1) } : { kind: UNATTRIBUTED };
  return ix.muscles.has(mapped) ? { kind: 'muscle', id: mapped } : { kind: UNATTRIBUTED };
}

function groupCredit(v, group) {
  let best = 0;
  for (const m of group.muscles) best = Math.max(best, v.w[m] ?? 0);
  for (const b of group.buckets) best = Math.max(best, v.bucket[b] ?? 0);
  return best;
}

function setCount(sets, mode, weights, tally) {
  let n = 0;
  for (const set of listOf(sets)) {
    const type = isObject(set) ? set.type : undefined;
    if (typeof type !== 'string' || !Object.hasOwn(weights, type)) {
      tally.unknownSetTypes += 1;
      continue;
    }
    if (mode === 'history' && !performed(set)) continue;
    n += weights[type];
  }
  return n;
}

function performed(set) {
  return [set.reps, set.duration_seconds ?? set.durationSeconds, set.distance_meters ?? set.distanceMeters].some(
    (value) => typeof value === 'number' && value > 0,
  );
}

function makeResolver(ctx) {
  const entries = entryMap(ctx?.db);
  const resolved = templateToEntryOf(ctx.resolution);
  const byTemplate = ctx.db?.byTemplate instanceof Map ? ctx.db.byTemplate : templatesOfEntries(entries);
  const links = isObject(ctx.links) ? ctx.links : {};
  let linked = null;
  let aliases = null;
  let catalog = null;
  return {
    entry: (id) => (typeof id === 'string' ? (entries.get(id) ?? null) : null),
    entryIdOf(templateId) {
      if (templateId === null) return null;
      if (resolved !== null) return resolvedEntryId(resolved, templateId, entries);
      if (byTemplate.has(templateId)) return byTemplate.get(templateId);
      linked ??= linkedTemplates(links, entries);
      if (linked.has(templateId)) return linked.get(templateId);
      aliases ??= aliasTemplates(entries);
      if (aliases.has(templateId)) return aliases.get(templateId);
      const userAlias = ownValue(links.aliases, templateId);
      return typeof userAlias === 'string' && entries.has(userAlias) ? userAlias : null;
    },
    override: (templateId) => (templateId === null ? undefined : ownValue(links.overrides, templateId)),
    template(templateId) {
      if (templateId === null) return null;
      catalog ??= catalogIndex(ctx.catalog);
      return catalog.get(templateId) ?? null;
    },
  };
}

function templateToEntryOf(resolution) {
  if (resolution === undefined || resolution === null) return null;
  if (!isObject(resolution) || !isObject(resolution.templateToEntry)) {
    invalid('The catalog resolution must be an object holding a templateToEntry record.');
  }
  return resolution.templateToEntry;
}

function resolvedEntryId(templateToEntry, templateId, entries) {
  const entryId = ownValue(templateToEntry, templateId);
  if (entryId === undefined) return null;
  if (typeof entryId !== 'string' || !entries.has(entryId)) {
    invalid(`The catalog resolution maps template ${templateId} to the entry ${describe(entryId)}, `
      + 'which is not in the exercise database.');
  }
  return entryId;
}

function entryMap(db) {
  if (db?.entries instanceof Map) return db.entries;
  const list = Array.isArray(db?.entries) ? db.entries : [];
  return new Map(list.filter((e) => isObject(e) && typeof e.id === 'string').map((e) => [e.id, e]));
}

function sortedEntries(entries) {
  return [...entries.keys()].sort(byCodeUnits).map((id) => entries.get(id));
}

function templatesOfEntries(entries) {
  const out = new Map();
  for (const entry of sortedEntries(entries)) {
    const templateId = entry.hevy?.status === 'resolved' ? entry.hevy.templateId : null;
    if (typeof templateId === 'string' && !out.has(templateId)) out.set(templateId, entry.id);
  }
  return out;
}

function linkedTemplates(links, entries) {
  const out = new Map();
  const linkedEntries = isObject(links.entries) ? links.entries : {};
  for (const entryId of Object.keys(linkedEntries).sort(byCodeUnits)) {
    const templateId = linkedEntries[entryId];
    if (typeof templateId === 'string' && entries.has(entryId) && !out.has(templateId)) out.set(templateId, entryId);
  }
  return out;
}

function aliasTemplates(entries) {
  const out = new Map();
  for (const entry of sortedEntries(entries)) {
    for (const alias of listOf(entry.hevy?.aliases)) {
      if (typeof alias === 'string' && !out.has(alias)) out.set(alias, entry.id);
    }
  }
  return out;
}

function catalogIndex(catalog) {
  const out = new Map();
  for (const template of listOf(catalog?.templates)) {
    if (isObject(template) && typeof template.id === 'string' && !out.has(template.id)) out.set(template.id, template);
  }
  return out;
}

function taxonomyIndex(taxonomy) {
  if (!isObject(taxonomy)) invalid('Volume counting needs the taxonomy.');
  const muscleList = listOf(taxonomy.muscles).filter((m) => isObject(m) && typeof m.id === 'string');
  const muscles = new Map(muscleList.map((m) => [m.id, m]));
  const buckets = new Map(listOf(taxonomy.buckets).filter(isObject).map((b) => [b.id, b]));
  const groupIds = [];
  for (const record of [...muscleList, ...buckets.values()]) {
    if (typeof record.hevyGroup === 'string' && !groupIds.includes(record.hevyGroup)) groupIds.push(record.hevyGroup);
  }
  return {
    version: typeof taxonomy.taxonomyVersion === 'string' ? taxonomy.taxonomyVersion : null,
    muscles,
    muscleIds: muscleList.map((m) => m.id),
    majors: muscleList.filter((m) => m.role === 'major').map((m) => m.id),
    patterns: new Map(listOf(taxonomy.patterns).filter(isObject).map((p) => [p.id, p])),
    buckets,
    regions: Object.entries(isObject(taxonomy.regions) ? taxonomy.regions : {}).map(([id, region]) => ({
      id,
      muscles: listOf(region?.muscles),
      buckets: listOf(region?.buckets),
    })),
    hevyGroups: groupIds.map((id) => ({
      id,
      muscles: muscleList.filter((m) => m.hevyGroup === id).map((m) => m.id),
      buckets: [...buckets.values()].filter((b) => b.hevyGroup === id).map((b) => b.id),
    })),
    neglected: listOf(taxonomy.neglectedGroups).filter(isObject).map((g) => ({ id: g.id, muscles: listOf(g.muscles) })),
    slots: Object.entries(isObject(taxonomy.fullBodySlots) ? taxonomy.fullBodySlots : {}).map(([id, patterns]) => ({
      id,
      patterns: listOf(patterns),
    })),
    fallback: isObject(taxonomy.hevy?.fallback) ? taxonomy.hevy.fallback : {},
    nonTraining: new Set(listOf(taxonomy.hevy?.nonTrainingTemplates)),
  };
}

function injuryEmptiedPatterns(pool, db) {
  const out = new Set();
  if (!isObject(pool)) return out;
  const entries = entryMap(db);
  const injured = listOf(pool.removed).filter((removal) => INJURY_REASONS.has(removal?.reason));
  if (injured.length === 0) return out;
  const removedPatterns = injured.map((removal) => poolEntryPattern(entries, removal.entryId));
  const keptPattern = (e) => (typeof e === 'string' ? poolEntryPattern(entries, e) : e?.movementPattern);
  const kept = new Set(listOf(pool.pool).map(keptPattern));
  for (const pattern of removedPatterns) {
    if (typeof pattern === 'string' && !kept.has(pattern)) out.add(pattern);
  }
  return out;
}

function poolEntryPattern(entries, entryId) {
  const entry = typeof entryId === 'string' ? entries.get(entryId) : undefined;
  if (entry === undefined) {
    invalid(`The candidate pool names the entry ${describe(entryId)}, which is not in the exercise database (ctx.db), `
      + 'so the full-body slot waiver cannot find its movement pattern.');
  }
  return entry.movementPattern;
}

function rateOf(session, mode) {
  if (!isObject(session)) invalid(`A session to count must be an object, not ${describe(session)}.`);
  if (!Array.isArray(session.exercises)) invalid(`The session ${describe(session.id)} needs a list of exercises.`);
  const rate = session.timesPerWeek;
  if (mode === 'history' || rate === undefined || rate === null) return [1, 1];
  const valid = Array.isArray(rate) && rate.length === 2 && Number.isInteger(rate[0]) && Number.isInteger(rate[1])
    && rate[0] >= 0 && rate[1] >= 1;
  if (!valid) {
    invalid(`The session ${describe(session.id)} runs timesPerWeek [num, den] (whole numbers, den 1 or more), not ${describe(rate)}.`);
  }
  const divisor = gcd(rate[0], rate[1]);
  return [rate[0] / divisor, rate[1] / divisor];
}

function sessionIdOf(session, seen) {
  const id = session.id;
  if (typeof id !== 'string' || id === '') invalid(`Every session to count needs an id, not ${describe(id)}.`);
  if (seen.has(id)) invalid(`The session id ${id} is used twice.`);
  seen.add(id);
  return id;
}

function weeksOf(weeks) {
  if (weeks === undefined || weeks === null) return 1;
  if (typeof weeks !== 'number' || !Number.isFinite(weeks) || weeks <= 0) {
    invalid(`A history window must be a positive number of weeks, not ${describe(weeks)}.`);
  }
  return weeks;
}

function balanceVerdict(sides, check, rules, scale, restrictedSides) {
  const slack = rules.get('balance.slack');
  const ratios = rules.get('balance.ratios');
  const a = sideValue(sides, check.a);
  const b = sideValue(sides, check.b);
  if (a === 0 && b === 0) return 'n/a';
  if (within(a, b, ratios[check.aOverB], slack, scale) && within(b, a, ratios[check.bOverA], slack, scale)) return 'pass';
  const deficient = a < b ? check.a : check.b;
  const restricted = new Set(restrictedSides ?? []);
  return rules.get('balance.waiver') === true && restricted.has(deficient) ? 'waived' : 'fail';
}

function sideValue(sides, side) {
  const value = isObject(sides) ? (sides[side] ?? 0) : 0;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    invalid(`The ${side} side must be a number of sets, 0 or more, not ${describe(value)}.`);
  }
  return value;
}

function within(x, y, ratio, slack, scale) {
  const [n, d] = ratio;
  return d * x <= Math.max(d * (y + slack * scale), n * y) + TOLERANCE;
}

function atLeast(x, y) {
  return x >= y - TOLERANCE;
}

function knownMuscles(ix, list, what) {
  return listOf(list).map((m) => knownMuscle(ix, m, `the ${what} list`));
}

function knownMuscle(ix, m, where) {
  if (typeof m !== 'string' || !ix.muscles.has(m)) invalid(`The muscle ${describe(m)} in ${where} is not a muscle of the taxonomy.`);
  return m;
}

function listed(map, templateId, create) {
  const key = templateId ?? '';
  if (!map.has(key)) map.set(key, create());
  return map.get(key);
}

function sortedValues(map) {
  return [...map.keys()].sort(byCodeUnits).map((key) => map.get(key));
}

function zeros(keys) {
  return Object.fromEntries([...keys].map((key) => [key, 0]));
}

function gcd(a, b) {
  let x = Math.abs(a);
  let y = Math.abs(b);
  while (y !== 0) [x, y] = [y, x % y];
  return x === 0 ? 1 : x;
}

function lcm(a, b) {
  return (a / gcd(a, b)) * b;
}

function ownValue(record, key) {
  return isObject(record) && typeof key === 'string' && Object.hasOwn(record, key) ? record[key] : undefined;
}

function listOf(value) {
  return Array.isArray(value) ? value : [];
}

function byCodeUnits(a, b) {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function describe(value) {
  if (value === undefined) return 'nothing';
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

function invalid(message) {
  return fail('INPUT_INVALID', message);
}
