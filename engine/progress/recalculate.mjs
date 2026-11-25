import { indexTaxonomy, loadClassFor } from '../db/load.mjs';
import { gapDiscount, isOlderAdult } from '../load/estimate.mjs';
import { gridFor, kgToC } from '../load/grid.mjs';
import { buildStrengthInput, loadClassOfHevyEquipment, readSideType } from '../load/history.mjs';
import { startingLoads } from '../load/start.mjs';
import { buildPool, deriveProfileFlags, isMedical } from '../plan/select.mjs';
import { budgetSec, sessionSec, snapRest } from '../plan/time.mjs';
import { checkedMuscles, countWeek, fullBodyCheck, halfSets } from '../plan/volume.mjs';
import { canonicalJson, contentHash } from '../util/canonical.mjs';
import { fail } from '../util/errors.mjs';
import { day as dayOf, isoDay, parseInstant } from '../util/time.mjs';
import {
  ENGINE_VERSION, clearCeiling, compareExposures, createTrack, decide, exposureKey, loadSetSince, methodFor, newBlock,
  onGridEasier, recordLoadSet, refreshBackoff, rpeStreakOf, scaleTrackLoad, setCeiling, shownRange,
} from './decide.mjs';
import { coversTrack, easyWeekOverlay, easyWeekProgress, nextOverlayId, painOverlay, painReducedLoad, renderTrack } from './overlays.mjs';
import { ALWAYS_SHOWN, compareTrackProposals, makeProposal, option, planPriority, proposalId } from './proposals.mjs';
import { planSignals, planWorkouts } from './signals.mjs';

/**
 * The phase-4 run of [PRO 2.16] (DESIGN.md 4.15): from the rebased plan, this run's exposures, the check-in, profile
 * changes, proposal decisions and requests, the candidate plan with its semantic changelog, the proposals and
 * questions to show and the version kind. Steps: repairs and adopted edits; profile changes, changed inputs, safety
 * swaps and restructures [PRO 2.22]; re-entry [PRO 2.15]; check-in transitions (pain T14 to T16) and swap requests;
 * one decision per track; skips; overlay progress and expiry [PRO 2.14]; plan-level signals and proposals with their
 * budgets [PRO 2.13]; answers; the re-fit [PRO 2.22 step 4]; invariants, the version header and the no-silent-change
 * check [PRO 2.17]. Pure: `runAt` is the only clock, iteration is over sorted keys, and identical inputs give
 * byte-identical candidates.
 *
 * Inputs beyond DESIGN.md 4.15's list are optional and documented on `recalculate`.
 *
 * @typedef {import('../rules/load.mjs').Rules} Rules
 * @typedef {import('./proposals.mjs').Proposal} Proposal
 */

const MS_PER_DAY = 86_400_000;
const BP_ONE = 10_000;
const RUN_ID_DIGITS = 4;
const MAX_CAP_PROBE_MIN = 24 * 60;
const PLANNABLE = new Set(['weight_reps', 'reps_only', 'bodyweight_weighted', 'bodyweight_assisted', 'duration', 'weight_duration', 'short_distance_weight']);
const RESTRUCTURE_FIELDS = new Set(['schedule', 'planType', 'sessionCapMin', 'exercisesPerSession', 'goals', 'experience', 'focus', 'customSessions']);
const SAFETY_FIELDS = new Set(['injuries', 'health', 'population']);
const SWAP_FIRST_QUALITIES = new Set(['sharp', 'increasing', 'lingering']);
const SKILL_RANK = { low: 1, moderate: 2, medium: 2, high: 3 };
const FATIGUE_RANK = { low: 1, medium: 2, high: 3 };
const TRACK_PROPOSAL_KINDS = new Set(['STALL', 'COARSE_STEP', 'PROGRESS_BEYOND', 'AT_MINIMUM_LOAD', 'SKIP']);
const PLAN_PROPOSAL_KINDS = new Set(['EASY_WEEK', 'VOLUME_DOWN', 'RESTRUCTURE_SHORTER', 'RESTRUCTURE_FEWER_DAYS', 'VOLUME_UP']);
// DESIGN.md section 9: the checks an accepted decision may relax ([PRO 2.22] step 5 KEEP_AS_IS); C7 (a major at zero)
// is block-class.
const DECISION_CLASS_CHECKS = new Set(['C5', 'C8', 'C9', 'C10', 'C11', 'C12', 'C21']);
// A catalog resolution status a slot's entry may stand on (DESIGN.md C1: `available_unverified` in local-only mode).
const USABLE_STATUSES = new Set(['available', 'available_unverified']);
const FREE_ROUTINE_CAP = 4;
const SMALL_PRIMARIES = new Set(['side_delts', 'rear_delts', 'calves']);
const ANCHOR_OF_SLOT = { knee_dominant: 'knee', hip_dominant: 'hip', upper_push: 'push', upper_pull: 'pull' };
const CHANGELOG_OF = {
  LOAD_UP: 'LOAD_UP', LOAD_UP_LINEAR: 'LOAD_UP', REPS_UP: 'REPS_UP', REBASED: 'REBASED', LOAD_DOWN: 'LOAD_DOWN',
  LINEAR_RESET: 'LINEAR_RESET', TOP_SET_AUTOREG: 'TOP_SET_AUTOREG', DURATION_UP: 'REPS_UP', DISTANCE_UP: 'REPS_UP',
};
const BODYWEIGHT_TYPES = new Set(['bodyweight_weighted', 'bodyweight_assisted']);
const LOWER_SIDES = new Set(['knee', 'hip']);

/**
 * The recalculation run [PRO 2.16] steps 1 to 10 and [PRO 2.22].
 *
 * `rebased` (phase 3 of the sync design) is read as `{plan, exposures, pinned, adopted, questions}` plus, optionally,
 * `repairs` (the exactly-once repairs of [SYN 2.3.9]: `{decisionId, trackId, result, stateAfter?, from?, to?}`, a
 * `corrected` result applied as a CORRECTION), `skipped` (`{workoutId, startTime, slots: [slotKey]}` for planned
 * exercises a plan workout left out), `evidenceOnly` (exposure keys logged under an older, different prescription),
 * `adoptedSlots` (slot keys the user swapped in or added in the app this run) and `workouts` (`{id, startTime,
 * endTime, routineId}` of recent plan workouts, for the time-cap signal). `answers` (`{<questionId>: optionId}`,
 * also accepted inside `decisions`) answers engine questions; `strength` (`{account, cache, bodyWeights, catalog,
 * taxonomy, history, links, overrides}`) lets a swapped-in exercise take its starting load from the strength module
 * (without it the new track calibrates, T2); `taxonomy` gives rep classes, rest classes, pattern sides, load classes,
 * the generator's pool ([GEN 2.2] `buildPool`, else the subset of its tests one entry can be checked against) and the
 * weekly volume counted through `engine/plan/volume.mjs` (DESIGN.md 4.9): without it the checks C7 to C12 cannot be
 * made, so VOLUME_UP, the SKIP drop and the fewer-sets alternative are not offered and a band change withholds
 * KEEP_CURRENT. `account` (`{isPro, otherRoutines}`, the count the preview supplies) adds C20 (H-LM-4).
 *
 * `generator` (GeneratorApi, injected) is called only when a restructure is needed or applied: `restructure({plan,
 * profile, head, reason, kind, option?, failing, pinned, days?, trackId?, runAt, db, rules, resolution, taxonomy})`,
 * with `kind` PROFILE_RESTRUCTURE ([PRO 2.22] step 5; `failing` the checks the re-fitted head fails, `{code, scope,
 * finding?, session?, slot?, sec?}` with `scope` the finding's scope of DESIGN.md section 9 and `finding` the decision
 * code that may relax it), RESTRUCTURE_SHORTER, RESTRUCTURE_FEWER_DAYS (`days`) or SKIP (`option` MOVE or
 * DROP_AND_REDISTRIBUTE, `trackId`), and `pinned` the continuing managed slots `{session, slot, entryId}`, returns
 * `{options: [{id, prescription: {sessions, tracks}, validatorOk, blockedBy?, effect?}], recommended}` (priced
 * options, recommended first); `buildPool({profile, db, rules, resolution, taxonomy})` returns `{removed: [{entryId,
 * reason}]}` (read for an equipment change when no taxonomy is given; with one, `engine/plan/select.mjs` `buildPool`
 * is the pool); `selectForSlot({slot, session, profile, exclude, db, rules, resolution})`
 * returns an entry id or null (a safety swap with no database swap or alternative left).
 *
 * @param {object} x
 * @param {object} x.plan the head plan
 * @param {object} x.rebased
 * @param {object} x.checkin [PRO 4.5]
 * @param {object} x.profileChanges a partial profile: each present field replaces that field whole
 * @param {Record<string, {action: 'accept' | 'decline' | 'defer', option?: string}>} x.decisions
 * @param {object[]} x.requests
 * @param {{date: string, weightKg: number} | null} x.bodyWeight
 * @param {string} x.runAt
 * @param {object} x.db
 * @param {Rules} x.rules
 * @param {object} x.resolution
 * @param {object} x.generator
 * @returns {{plan: object, changelog: object[], proposals: Proposal[], questions: object[], suggestions: object[],
 *   kind: 'prescription' | 'state' | 'none'}}
 * @throws {import('../util/errors.mjs').EngineError} INPUT_INVALID without `runAt`; VALIDATION_FAILED when a needed
 *   restructure has no option that passes (for example C20 with four other routines in the account); SILENT_CHANGE
 *   when the candidate changes a prescription path no changelog item explains (an engine bug, exit 70)
 * @throws {TypeError} without a plan, or when a restructure is needed and the generator lacks `restructure`
 */
export function recalculate(x) {
  const run = setup(x);
  if (!run.hasInput && !run.dueState) return nothingNew(run);
  applyRepairs(run);
  applyAdopted(run);
  applyProfileChanges(run);
  applyBodyWeight(run);
  applyReentry(run);
  applyPain(run);
  applySwapRequests(run);
  applyNoteRequests(run);
  decideTracks(run);
  countSkips(run);
  progressOverlays(run);
  planLevel(run);
  applyAnswers(run);
  refit(run);
  return finish(run);
}

/**
 * The re-entry due before the lifter trains again [PRO 2.15], for the sync report's `reentryDue` (DESIGN.md 5.3): the
 * number of active tracks whose gap discount at `runAt` is above 0, the longest gap and the largest discount in
 * percent; null when there is none or this break's REENTRY proposal was declined. Call it for a run with no new
 * exposure.
 * @param {object} plan
 * @param {{runAt: string, db: object, rules: Rules, resolution?: object}} x
 * @returns {{tracks: number, gapDays: number, discountPct: number} | null}
 */
export function reentryDue(plan, x) {
  const run = setup({
    plan, rebased: {}, checkin: {}, profileChanges: {}, decisions: {}, requests: [], bodyWeight: null, runAt: x.runAt,
    db: x.db, rules: x.rules, resolution: x.resolution ?? null, generator: null,
  });
  const due = reentryCandidates(run, false);
  if (due.list.length === 0) return null;
  const id = proposalId('REENTRY', {}, { kind: 'REENTRY', since: due.since });
  if (run.plan.runtime.proposals?.[id]?.status === 'declined') return null;
  return {
    tracks: due.list.length,
    gapDays: Math.max(...due.list.map((c) => c.gapDays)),
    discountPct: Math.round(Math.max(...due.list.map((c) => c.d)) * 1000) / 10,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Setup and "nothing new" [PRO 2.16]

function setup(x) {
  if (!isObject(x) || !isObject(x.plan)) throw new TypeError('recalculate needs {plan, rebased, runAt, rules, db, ...}');
  const R = x.rules;
  const runAtMs = parseInstant(x.runAt);
  if (!Number.isFinite(runAtMs)) fail('INPUT_INVALID', 'recalculate needs runAt, the instant of the run; there is no hidden clock.');
  const head = x.plan;
  const rebased = isObject(x.rebased) ? x.rebased : {};
  const base = isObject(rebased.plan) ? rebased.plan : head;
  const plan = structuredClone(base);
  plan.runtime.proposals = isObject(plan.runtime.proposals) ? plan.runtime.proposals : {};
  plan.runtime.questions = isObject(plan.runtime.questions) ? plan.runtime.questions : {};
  plan.runtime.snoozes = isObject(plan.runtime.snoozes) ? plan.runtime.snoozes : {};
  plan.runtime.decisions = isObject(plan.runtime.decisions) ? plan.runtime.decisions : {};
  plan.runtime.exposures = isObject(plan.runtime.exposures) ? plan.runtime.exposures : {};
  const db = isObject(x.db) ? x.db : { entries: new Map(), version: null, hash: null };
  const entries = db.entries instanceof Map ? db.entries : new Map(Object.entries(db.entries ?? {}));
  // [PRO 2.16] Determinism: time guards use max(runAt, the head's createdAt), so a skewed clock cannot move time
  // backwards (edge case 55); the instant written is the latest of them as given.
  const guard = [x.runAt, head.header?.createdAt, head.runtime?.sync?.lastRunAt]
    .filter((iso) => Number.isFinite(parseInstant(iso)))
    .reduce((a, b) => (parseInstant(b) > parseInstant(a) ? b : a));
  const guardMs = parseInstant(guard);
  const version = (head.header?.version ?? 0) + 1;
  const runCounter = (head.runtime?.runCounter ?? 0) + 1;
  const exposures = dedupeExposures(rebased.exposures);
  const decisions = isObject(x.decisions) ? x.decisions : {};
  const answers = { ...(isObject(x.answers) ? x.answers : {}) };
  for (const [id, d] of Object.entries(decisions)) {
    if (id.startsWith('q-')) answers[id] = typeof d === 'string' ? d : d?.option ?? null;
  }
  const run = {
    x,
    R,
    db,
    entries,
    resolution: isObject(x.resolution) ? x.resolution : null,
    generator: x.generator ?? null,
    taxonomy: x.taxonomy ?? x.strength?.taxonomy ?? null,
    head,
    base,
    plan,
    rebased,
    runAt: x.runAt,
    runAtMs,
    writeAt: guardMs === runAtMs ? x.runAt : guard,
    version,
    runId: `run-${String(runCounter).padStart(RUN_ID_DIGITS, '0')}`,
    runCounter,
    exposures,
    checkin: normalizeCheckin(x.checkin),
    profileChanges: isObject(x.profileChanges) ? x.profileChanges : {},
    decisions,
    answers,
    requests: Array.isArray(x.requests) ? x.requests.filter(isObject) : [],
    bodyWeight: isObject(x.bodyWeight) && Number.isFinite(x.bodyWeight.weightKg) ? x.bodyWeight : null,
    changelog: [],
    questions: Array.isArray(rebased.questions) ? structuredClone(rebased.questions) : [],
    suggestions: [],
    runProposals: new Map(),
    consumed: 0,
    profileChanged: false,
    changedFields: [],
    inputsChanged: false,
    reentryApplied: false,
    adoptedSlots: new Set(strings(rebased.adoptedSlots)),
    pinned: new Set(strings(rebased.pinned)),
    swappedSlots: new Set(),
    swapTracks: new Map(),
    unswappable: [],
    decided: new Map(),
  };
  for (const a of arrayOf(rebased.adopted)) {
    const slot = a?.scope?.slot ?? a?.scope?.slotKey;
    if (typeof slot === 'string' && (a.added === true || a.swapped === true || a.kind === 'swap' || a.kind === 'add')) run.adoptedSlots.add(slot);
  }
  run.hasInput = exposures.length > 0
    || run.pinned.size > 0
    || arrayOf(rebased.adopted).length > 0
    || arrayOf(rebased.repairs).length > 0
    || arrayOf(rebased.skipped).length > 0
    || checkinIsInput(run.checkin)
    || Object.keys(run.profileChanges).length > 0
    || run.requests.length > 0
    || Object.keys(decisions).length > 0
    || Object.keys(answers).length > 0
    || bodyWeightIsInput(run);
  run.dueState = Object.values(plan.prescription.overlays ?? {}).some((o) => o?.kind === 'EASY_WEEK'
    && easyWeekProgress(o, { runAt: run.runAt, sessions: 0 }).expired);
  return run;
}

function nothingNew(run) {
  const proposals = [];
  const due = reentryProposal(run);
  if (due && run.plan.runtime.proposals[due.proposalId]?.status !== 'declined') proposals.push(due);
  for (const p of storedOpen(run)) if (ALWAYS_SHOWN.includes(p.kind) && !proposals.some((q) => q.proposalId === p.proposalId)) proposals.push(p);
  return {
    plan: structuredClone(run.base),
    changelog: [],
    proposals,
    questions: run.questions,
    suggestions: run.suggestions,
    kind: 'none',
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Steps 1 and 2: repairs [PRO 2.20] and adopted edits (T17)

function applyRepairs(run) {
  for (const r of arrayOf(run.rebased.repairs)) {
    if (!isObject(r) || typeof r.trackId !== 'string') continue;
    const track = run.plan.prescription.tracks[r.trackId];
    if (r.result === 'corrected' && track && isObject(r.stateAfter)) {
      const before = rxView(track);
      run.plan.prescription.tracks[r.trackId] = structuredClone(r.stateAfter);
      addItem(run, {
        kind: 'CORRECTION', scope: trackScope(run.plan.prescription.tracks[r.trackId]), paths: trackPaths(r.trackId),
        from: r.from ?? before, to: r.to ?? rxView(run.plan.prescription.tracks[r.trackId]),
        reason: { code: 'WORKOUT_AMENDED', params: { decisionId: r.decisionId ?? null } }, rule: 'sync.repair', auto: true,
      });
    } else {
      run.suggestions.push({ code: `DECISION_${String(r.result ?? 'reported').toUpperCase().replace(/[^A-Z0-9]+/g, '_')}`, params: { decisionId: r.decisionId ?? null, trackId: r.trackId } });
    }
  }
}

function applyAdopted(run) {
  for (const a of arrayOf(run.rebased.adopted)) {
    if (!isObject(a)) continue;
    addItem(run, {
      kind: 'ADOPTED_EDIT', scope: isObject(a.scope) ? a.scope : {}, paths: strings(a.paths), from: a.from ?? null, to: a.to ?? null,
      reason: { code: a.reason?.code ?? 'USER_EDIT', params: a.reason?.params ?? {} }, rule: 'sync.adopt', auto: false,
    });
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Step 3: profile changes, changed inputs, safety swaps and restructures [PRO 2.22] steps 1 to 3 and 5

function applyProfileChanges(run) {
  const { plan } = run;
  if (Object.keys(run.profileChanges).length > 0) {
    const merged = withFlags({ ...structuredClone(plan.profile), ...structuredClone(run.profileChanges) });
    const fields = changedProfileFields(plan.profile, merged);
    if (fields.length > 0) {
      plan.profile = merged;
      run.profileChanged = true;
      run.changedFields = fields;
      addItem(run, {
        kind: 'PROFILE_UPDATE', scope: { fields }, paths: [], from: null, to: null,
        reason: { code: 'CHECKIN_PROFILE_CHANGE', params: { fields } }, rule: 'progression.profileChanges', auto: false,
      });
    }
  }
  run.inputsChanged = inputsChanged(run);
  const deferred = storedOpen(run).find((p) => p.kind === 'PROFILE_RESTRUCTURE') ?? null;
  if (!run.profileChanged && !run.inputsChanged && deferred === null) return;
  const mark = { plan: structuredClone(run.plan), changelog: run.changelog.length };
  if (run.profileChanged || run.inputsChanged) safetySwaps(run);
  const chosen = restructureIfNeeded(run, mark, deferred);
  if (chosen?.id === 'UNDO_CHANGE') undoChange(run, mark, chosen.effect.fields);
}

function inputsChanged(run) {
  const v = run.plan.versions ?? {};
  if (v.rules?.version !== run.R.version || (v.rules?.hash ?? null) !== (run.R.hash ?? null)) return true;
  if (run.db.version !== undefined && (v.database?.version !== run.db.version || (v.database?.hash ?? null) !== (run.db.hash ?? null))) return true;
  for (const { slot } of activeSlots(run)) {
    if (slot.entryId && run.resolution && !USABLE_STATUSES.has(resolutionStatus(run, slot.entryId))) return true;
  }
  return run.requests.some((r) => r.kind === 'APPLY_RULES');
}

// [PRO 2.22] step 3: every head slot whose entry no longer passes the pool takes its best pool-safe swap (or is
// dropped); what the user swapped in or added in the app this run is the validator's question instead. The slots of
// one track that take the same swap share one new track ([PRO 2.1]).
function safetySwaps(run) {
  for (const { session, slot } of activeSlots(run)) {
    if (!slot.managed || !slot.entryId || run.adoptedSlots.has(slot.key)) continue;
    const entry = run.entries.get(slot.entryId);
    if (!entry) continue;
    const cause = poolFailure(run, entry);
    if (cause === null) continue;
    const reasonCode = run.profileChanged ? 'PROFILE_CHANGE' : 'INPUT_CHANGE';
    const candidates = swapCandidates(run, entry, session, slot, cause);
    const trigger = { slot: slot.key, entryId: entry.id, cause };
    const id = proposalId('SAFETY_SWAP', { session: session.key, slot: slot.key }, trigger);
    const options = candidates.map((c, i) => option(i === 0 ? 'SWAP' : `SWAP_${i + 1}`, { entryId: c.id, templateId: c.hevy?.templateId ?? null }));
    options.push(option('DROP', {}, session.slots.filter((s) => s.managed).length <= 1 ? 'C6' : null));
    const decision = run.decisions[id];
    let chosen = options.find((o) => o.validatorOk) ?? options[0];
    if (decision?.action === 'accept' && typeof decision.option === 'string') {
      const picked = options.find((o) => o.id === decision.option);
      if (!picked) run.suggestions.push({ code: 'OPTION_UNKNOWN', params: { proposalId: id, option: decision.option } });
      else if (!picked.validatorOk) run.suggestions.push({ code: 'OPTION_BLOCKED', params: { proposalId: id, option: picked.id, blockedBy: picked.blockedBy ?? null } });
      else chosen = picked;
    }
    if (!chosen.validatorOk) {
      run.unswappable.push(failure('C6', { session: session.key }, { slot: slot.key }));
      continue;
    }
    if (chosen.id === 'DROP') {
      dropSlot(run, session, slot, { code: reasonCode, params: { cause } }, 'progression.safetySwap.drop', true);
    } else {
      swapSlot(run, session, slot, run.entries.get(chosen.effect.entryId), { code: reasonCode, params: { cause } }, 'progression.safetySwap', true);
    }
    const proposal = makeProposal({ kind: 'SAFETY_SWAP', scope: { session: session.key, slot: slot.key }, trigger, reason: { code: cause.toUpperCase(), params: { reason: reasonCode } }, options, recommended: chosen.id, openedIn: run.version });
    proposal.status = 'accepted';
    run.runProposals.set(proposal.proposalId, proposal);
  }
}

// Without the taxonomy the equipment test is the injected generator's: its pool for the run's profile, asked once per
// profile and only when the run changed the equipment.
function equipmentRemoved(run) {
  if (!(run.profileChanged && run.changedFields.includes('equipment')) || typeof run.generator?.buildPool !== 'function') return null;
  const key = canonicalJson(run.plan.profile);
  if (run.equipmentPool?.key !== key) {
    const out = new Map();
    const pool = run.generator.buildPool({ profile: run.plan.profile, db: run.db, rules: run.R, resolution: run.resolution, taxonomy: run.taxonomy });
    for (const r of arrayOf(pool?.removed)) if (r?.reason === 'equipment' && typeof r.entryId === 'string') out.set(r.entryId, r.reason);
    run.equipmentPool = { key, out };
  }
  return run.equipmentPool.out;
}

// [GEN 2.2] for one entry under the run's current profile: the generator's own pool (`buildPool`, DESIGN.md 4.11)
// when the taxonomy and the catalog resolution are given, the only form that can test equipment; otherwise the tests
// one entry can be checked against without them (plannable type, catalog availability, must-exclude and bans, injury
// tags and stress, health and beginner skill), in the pool's order.
function poolFailure(run, entry) {
  const removed = poolRemoved(run);
  if (removed !== null) return removed.get(entry.id) ?? null;
  const profile = run.plan.profile;
  const type = readSideType(entry.hevy?.type);
  if (!PLANNABLE.has(type)) return 'type_unsupported';
  if (run.resolution && !USABLE_STATUSES.has(resolutionStatus(run, entry.id))) return 'template_unavailable';
  if (strings(profile.preferences?.mustExclude).includes(entry.id) || strings(profile.overrides?.ban).includes(entry.id)) return 'must_exclude';
  if (equipmentRemoved(run)?.has(entry.id)) return 'equipment';
  const tags = new Set(strings(entry.tags));
  const maxStress = run.R.get('injury.maxStress');
  const defaultSeverity = run.R.get('injury.defaultSeverity');
  for (const injury of arrayOf(profile.injuries)) {
    if ([...strings(injury.aggravatingTags), ...strings(injury.restrictionTags)].some((t) => tags.has(t))) return 'injury_pattern';
    const severity = injury.severity ?? defaultSeverity;
    const stress = entry.joints?.[injury.region] ?? 0;
    if (Number.isFinite(maxStress[severity]) && stress > maxStress[severity]) return 'injury_stress';
  }
  const healthExclude = run.R.get('health.exclude');
  const minor = arrayOf(profile.conservative?.reasons).includes('minor');
  if ((profile.health?.flag === true || minor)
    && (SKILL_RANK[entry.skill] >= SKILL_RANK[healthExclude.skill] || FATIGUE_RANK[entry.fatigue] >= FATIGUE_RANK[healthExclude.fatigue])) return 'health';
  const mustInclude = strings(profile.preferences?.mustInclude).includes(entry.id);
  if (profile.experience?.confirmed === 'beginner' && !mustInclude && SKILL_RANK[entry.skill] > SKILL_RANK[run.R.get('beginner.maxSkill')]) return 'beginner_skill';
  return null;
}

function resolutionStatus(run, entryId) {
  return run.resolution?.entries?.[entryId]?.status ?? 'unavailable';
}

// The generator's pool for the run's current profile, by entry id the reason it was removed; computed once per
// profile. Null without the taxonomy or the resolution.
function poolRemoved(run) {
  return poolOf(run)?.removed ?? null;
}

function poolOf(run) {
  if (!isObject(run.taxonomy) || !isObject(run.resolution)) return null;
  const key = canonicalJson(run.plan.profile);
  if (run.pool?.key !== key) {
    const result = buildPool({ profile: run.plan.profile, db: run.db, rules: run.R, taxonomy: run.taxonomy, resolution: run.resolution });
    run.pool = { key, result, removed: new Map(arrayOf(result.removed).map((r) => [r.entryId, r.reason])) };
  }
  return run.pool;
}

// Candidates of [PRO 2.22] step 3, first passing wins: the entry's database swaps in order (joint-friendlier first for
// an injury or stress cause, same stimulus or home-minimal first for equipment), then the slot's alternatives, then the
// generator's best pool entry for the slot.
function swapCandidates(run, entry, session, slot, cause) {
  const inSession = new Set(session.slots.map((s) => s.entryId).filter(Boolean));
  const swaps = arrayOf(entry.swaps).filter((s) => typeof s?.entryId === 'string');
  const preferred = cause === 'equipment' ? ['same_stimulus_other_equipment', 'home_minimal'] : ['joint_friendlier'];
  const ordered = [
    ...swaps.filter((s) => strings(s.reasons).some((r) => preferred.includes(r))),
    ...swaps.filter((s) => !strings(s.reasons).some((r) => preferred.includes(r))),
  ].map((s) => s.entryId);
  const out = [];
  const consider = (id) => {
    const e = run.entries.get(id);
    if (!e || e.status === 'retired' || inSession.has(id) || out.some((c) => c.id === id)) return;
    if (poolFailure(run, e) !== null) return;
    out.push(e);
  };
  for (const id of ordered) consider(id);
  for (const id of strings(slot.alternatives)) consider(id);
  if (out.length === 0 && run.generator && typeof run.generator.selectForSlot === 'function') {
    const picked = run.generator.selectForSlot({
      slot, session, profile: run.plan.profile, exclude: [...inSession], db: run.db, rules: run.R, resolution: run.resolution,
    });
    if (typeof picked === 'string') consider(picked);
  }
  return out;
}

// [PRO 2.22] step 5: a restructure for schedule, time, goal, experience, focus or conservative-reason changes (case
// a), or for checks the head still fails on its own slots and values after the safety swaps and a trial of the re-fit
// (case b, `planChecks`: C5 after a tuned time model, C6 when step 3 found no replacement for a session's last
// exercise, C7 to C12 and C21 after a database release, C8 under new bands, C20 after a lapsed Pro subscription, C25).
// A restructure the user deferred stays open, with its id, and is built again in every later run until it is
// answered, unless a run needs a restructure of its own, which replaces it. Returns the option the candidate holds, or
// null when none is needed.
function restructureIfNeeded(run, mark, pending) {
  const fresh = run.profileChanged
    && (run.changedFields.some((f) => RESTRUCTURE_FIELDS.has(f)) || reasonsChanged(run.base.profile, run.plan.profile));
  const checks = refittedChecks(run);
  const failing = [...run.unswappable, ...checks.failing];
  const deferred = !fresh && failing.length === 0 ? pending : null;
  if (pending && !deferred) withdrawStored(run, pending.proposalId);
  const fields = deferred ? strings(deferred.trigger?.fields) : run.changedFields;
  const byFields = deferred ? deferred.reason?.code === 'PROFILE_CHANGE' : fresh;
  if (!byFields && failing.length === 0) return null;
  const inputsAlone = !byFields && causedByInputs(run, mark, failing);
  const reason = inputsAlone ? 'INPUT_CHANGE' : 'PROFILE_CHANGE';
  const result = callGenerator(run, 'restructure', {
    plan: run.plan, profile: run.plan.profile, head: run.head, reason, kind: 'PROFILE_RESTRUCTURE', failing,
    pinned: pinnedSlots(run), runAt: run.runAt, db: run.db, rules: run.R, resolution: run.resolution, taxonomy: run.taxonomy,
  });
  const generated = generatedOptions(result);
  const options = generated.map((o) => option(o.id, { ...(isObject(o.effect) ? o.effect : {}), generated: true }, o.validatorOk === false ? (o.blockedBy ?? 'VALIDATION') : null));
  // KEEP_CURRENT (and with it decline and defer) only when the current plan, re-fitted, passes every check under
  // profile' and the current inputs; never when this run adds a medical conservative reason, whose beginner band must
  // lower the volume (edge case 65, R-10-053), and not when the band changed while the volume could not be counted.
  const keepCurrent = byFields && failing.length === 0 && !addsMedicalReason(run.base.profile, run.plan.profile)
    && (checks.volumeCounted || !bandChanged(run, run.base.profile, run.plan.profile));
  if (keepCurrent) options.push(option('KEEP_CURRENT', {}));
  const undoable = deferred ? [] : fields.filter((f) => !SAFETY_FIELDS.has(f) && f !== 'conservative');
  if (undoable.length > 0 && checksUnder(run, mark.plan, undoneProfile(run, undoable)).length === 0) {
    options.push(option('UNDO_CHANGE', { fields: undoable }));
  }
  if (inputsAlone && failing.every((f) => DECISION_CLASS_CHECKS.has(f.code))) {
    options.push(option('KEEP_AS_IS', { failing: failing.map(failureKey), decisions: keepAsIsDecisions(run, failing) }));
  }
  if (!options.some((o) => o.validatorOk)) {
    fail('VALIDATION_FAILED', 'No restructure option passes the checks under the changed profile or inputs.', {
      failing, blockedBy: [...new Set(options.map((o) => o.blockedBy).filter(Boolean))].sort(),
    });
  }
  const trigger = deferred ? deferred.trigger : { reason, fields, failing: failing.map(failureKey) };
  const proposal = makeProposal({
    kind: 'PROFILE_RESTRUCTURE', scope: {}, trigger, reason: { code: reason, params: { fields, failing } }, options,
    recommended: typeof result?.recommended === 'string' ? result.recommended : null, openedIn: deferred?.openedIn ?? run.version,
  });
  const decision = run.decisions[proposal.proposalId];
  const kept = keepCurrent && (decision?.action === 'decline' || decision?.action === 'defer' || (deferred !== null && !decision));
  if (!keepCurrent && (decision?.action === 'decline' || decision?.action === 'defer')) {
    run.suggestions.push({ code: 'DECLINE_NOT_OFFERED', params: { proposalId: proposal.proposalId } });
  }
  let chosen = proposal.options.find((o) => o.id === proposal.recommended);
  if (decision?.action === 'accept' && typeof decision.option === 'string') {
    const picked = proposal.options.find((o) => o.id === decision.option);
    if (!picked) run.suggestions.push({ code: 'OPTION_UNKNOWN', params: { proposalId: proposal.proposalId, option: decision.option } });
    else if (!picked.validatorOk) run.suggestions.push({ code: 'OPTION_BLOCKED', params: { proposalId: proposal.proposalId, option: picked.id, blockedBy: picked.blockedBy ?? null } });
    else chosen = picked;
  }
  if (kept) chosen = proposal.options.find((o) => o.id === 'KEEP_CURRENT');
  applyRestructureChoice(run, chosen, generated, { code: reason, params: { fields } });
  proposal.status = !kept ? 'accepted' : decision?.action === 'decline' ? 'declined' : 'open';
  run.runProposals.set(proposal.proposalId, proposal);
  return chosen;
}

function applyRestructureChoice(run, chosen, generated, reason) {
  if (!chosen || chosen.id === 'KEEP_CURRENT' || chosen.id === 'UNDO_CHANGE') return;
  if (chosen.id === 'KEEP_AS_IS') {
    keepAsIs(run, chosen.effect.decisions);
    return;
  }
  const picked = generated.find((o) => o.id === chosen.id);
  if (picked) adoptPrescription(run, picked.prescription, reason, 'progression.restructure');
}

// KEEP_AS_IS [PRO 2.22] step 5: the accepted decisions that relax exactly the failing checks, as the user may at build
// (DESIGN.md section 9): one plan-wide CAP_OVERRIDE (scope {}) at the smallest whole-minute cap every session fits
// (C5), a VOLUME_* decision per muscle (C8), and the decision of each other decision-class finding with its scope.
function keepAsIsDecisions(run, failing) {
  const out = new Map();
  const timed = failing.filter((f) => f.code === 'C5');
  if (timed.length > 0) out.set('CAP_OVERRIDE:{}', { code: 'CAP_OVERRIDE', scope: {}, value: capToFit(run, timed) });
  for (const f of failing) {
    if (f.code === 'C5' || typeof f.finding !== 'string') continue;
    out.set(`${f.finding}:${canonicalJson(f.scope)}`, { code: f.finding, scope: f.scope });
  }
  return [...out.entries()].sort(([a], [b]) => cmp(a, b)).map(([, d]) => d);
}

function keepAsIs(run, decisions) {
  const profile = run.plan.profile;
  const list = arrayOf(decisions);
  const same = (a, b) => a?.code === b.code && canonicalJson(a?.scope ?? {}) === canonicalJson(b.scope);
  profile.acceptedDecisions = [
    ...arrayOf(profile.acceptedDecisions).filter((d) => !list.some((x) => same(d, x))),
    ...list.map((d) => ({ code: d.code, scope: d.scope, choice: 'keep', ...(Number.isFinite(d.value) ? { value: d.value } : {}), at: isoDay(dayOf(run.writeAt)) })),
  ];
  addItem(run, {
    kind: 'PROFILE_UPDATE', scope: { fields: ['acceptedDecisions'] }, paths: [], from: null, to: null,
    reason: { code: 'KEEP_AS_IS', params: { decisions: [...new Set(list.map((d) => d.code))].sort() } }, rule: 'progression.restructure.keepAsIs', auto: false,
  });
}

function capToFit(run, failing) {
  const need = Math.max(...failing.map((f) => f.sec ?? 0));
  let cap = Math.max(1, Math.ceil(sessionCap(run.plan.profile)));
  for (let probes = 0; probes < MAX_CAP_PROBE_MIN && budgetSec(cap, run.R) < need; probes += 1) cap += 1;
  return cap;
}

// KEEP_AS_IS needs a breach that the changed inputs alone cause: each failure (code and scope) also occurs when the
// same trial (the safety swaps and the re-fit) runs under the head's own profile [PRO 2.22] step 5, edge case 66.
function causedByInputs(run, mark, failing) {
  if (!run.profileChanged) return true;
  const underHead = new Set(checksUnder(run, mark.plan, run.base.profile).map(failureKey));
  return failing.every((f) => underHead.has(failureKey(f)));
}

// UNDO_CHANGE [PRO 2.22] step 5: the head's values for the undone fields and the current plan. Step 3 runs again from
// the state before it under that profile, so only the safety effects of injuries, health and age (and of changed
// inputs) stay, and no PROFILE_UPDATE names the undone fields.
function undoChange(run, mark, fields) {
  const profile = undoneProfile(run, fields);
  run.plan.prescription = structuredClone(mark.plan.prescription);
  run.plan.profile = profile;
  run.changelog.length = mark.changelog;
  for (const [id, p] of [...run.runProposals]) if (p.kind === 'SAFETY_SWAP') run.runProposals.delete(id);
  run.swappedSlots = new Set();
  run.swapTracks = new Map();
  run.unswappable = [];
  run.changedFields = changedProfileFields(run.base.profile, profile);
  run.profileChanged = run.changedFields.length > 0;
  const item = run.changelog.find((c) => c.kind === 'PROFILE_UPDATE');
  if (item && run.profileChanged) {
    item.scope = { fields: run.changedFields };
    item.reason = { code: item.reason.code, params: { fields: run.changedFields } };
  } else if (item) {
    run.changelog.splice(run.changelog.indexOf(item), 1);
  }
  if (run.profileChanged || run.inputsChanged) safetySwaps(run);
}

function undoneProfile(run, fields) {
  const profile = structuredClone(run.plan.profile);
  for (const f of fields) {
    if (Object.hasOwn(run.base.profile, f)) profile[f] = structuredClone(run.base.profile[f]);
    else delete profile[f];
  }
  return withFlags(profile);
}

// The checks a copy of `snapshot` fails under `profile` after the safety swaps and a trial of the re-fit.
function checksUnder(run, snapshot, profile) {
  const plan = structuredClone(snapshot);
  plan.profile = structuredClone(profile);
  const trial = trialRun(run, plan, changedProfileFields(run.base.profile, plan.profile), new Set());
  safetySwaps(trial);
  refit(trial);
  return [...trial.unswappable, ...planChecks(trial).failing];
}

// The checks the current candidate fails after a trial of the re-fit [PRO 2.22] step 5 (b), on a copy.
function refittedChecks(run) {
  const trial = trialRun(run, structuredClone(run.plan), run.changedFields, new Set(run.swappedSlots));
  refit(trial);
  return planChecks(trial);
}

function trialRun(run, plan, fields, swappedSlots) {
  return {
    ...run, plan, profileChanged: fields.length > 0, changedFields: fields, changelog: [], suggestions: [],
    runProposals: new Map(), swappedSlots, swapTracks: new Map(), unswappable: [],
  };
}

function callGenerator(run, member, args) {
  if (typeof run.generator?.[member] !== 'function') {
    throw new TypeError(`recalculate needs the injected generator's ${member} (GeneratorApi) for this restructure`);
  }
  return run.generator[member](args);
}

function generatedOptions(result) {
  return arrayOf(result?.options).filter((o) => isObject(o) && typeof o.id === 'string' && isObject(o.prescription));
}

function pinnedSlots(run) {
  return activeSlots(run)
    .filter(({ slot }) => slot.managed && slot.entryId)
    .map(({ session, slot }) => ({ session: session.key, slot: slot.key, entryId: slot.entryId }));
}

// A failing check `{code, scope, ...}`: `scope` identifies the finding (DESIGN.md section 9 "Finding scope"); `finding`
// names the decision code that may relax a decision-class check; `session`, `slot` and `sec` stay for the generator.
function failure(code, scope, extra = {}) {
  return { code, scope, ...(typeof scope.session === 'string' ? { session: scope.session } : {}), ...extra };
}

function failureKey(f) {
  return `${f.code}:${canonicalJson(f.scope ?? (f.session ? { session: f.session } : {}))}`;
}

function reasonsChanged(before, after) {
  const a = new Set(arrayOf(before?.conservative?.reasons));
  const b = new Set(arrayOf(after?.conservative?.reasons));
  return a.size !== b.size || [...b].some((r) => !a.has(r));
}

function addsMedicalReason(before, after) {
  const had = new Set(arrayOf(before?.conservative?.reasons));
  return arrayOf(after?.conservative?.reasons).some((r) => !had.has(r) && isMedical([r]));
}

function bandChanged(run, before, after) {
  return canonicalJson(bandOf(run, before)) !== canonicalJson(bandOf(run, after));
}

function changedProfileFields(before, after) {
  const keys = new Set([...Object.keys(before ?? {}), ...Object.keys(after ?? {})]);
  return [...keys].filter((k) => canonicalJson(before?.[k] ?? null) !== canonicalJson(after?.[k] ?? null)).sort();
}

// DESIGN.md 8.12 through the one derivation the generator, recalculation and validator C27 share (4.11).
function withFlags(profile) {
  const flags = deriveProfileFlags(profile);
  return {
    ...profile,
    conservative: flags.conservative,
    health: { ...(isObject(profile.health) ? profile.health : {}), flag: flags.health.flag, clearance: flags.health.clearance },
  };
}

// A generated prescription replaces the sessions [PRO 2.22] step 5, 2.21. Each generated track that continues an
// active track (same template, method and base range) keeps that track's state under its id, one generated track to
// one continuing track, the one holding its slots first; the other generated tracks come as the generator built them,
// under ids no track of the plan holds, their loads set now; tracks no session references retire.
function adoptPrescription(run, prescription, reason, rule) {
  const p = run.plan.prescription;
  const before = new Map(Object.entries(p.tracks));
  const keyOf = (t) => `${t.templateId}|${t.method}|${canonicalJson(t.base?.repRange ?? null)}`;
  const continuing = new Map();
  for (const t of [...before.values()].sort((a, b) => cmp(a.trackId, b.trackId))) {
    if (t.state === 'RETIRED') continue;
    if (!continuing.has(keyOf(t))) continuing.set(keyOf(t), []);
    continuing.get(keyOf(t)).push(t);
  }
  const generated = Object.values(prescription.tracks ?? {}).filter(isObject).sort((a, b) => cmp(a.trackId, b.trackId));
  const tracks = {};
  const remap = new Map();
  const fresh = [];
  for (const t of generated) {
    const candidates = continuing.get(keyOf(t)) ?? [];
    if (candidates.length === 0) {
      fresh.push(t);
      continue;
    }
    const own = new Set(strings(t.slots));
    const i = Math.max(0, candidates.findIndex((old) => strings(old.slots).some((k) => own.has(k))));
    const [old] = candidates.splice(i, 1);
    tracks[old.trackId] = { ...structuredClone(old), slots: [...own] };
    remap.set(t.trackId, old.trackId);
  }
  for (const t of fresh) {
    const id = before.has(t.trackId) || Object.hasOwn(tracks, t.trackId) ? nextTrackIdOf([...before.keys(), ...Object.keys(tracks)], t.templateId) : t.trackId;
    tracks[id] = { ...structuredClone(t), trackId: id };
    if (!loadSetSince(tracks[id]) && tracks[id].lastExposureAt === null) recordLoadSet(tracks[id], run.writeAt);
    remap.set(t.trackId, id);
  }
  const sessions = structuredClone(prescription.sessions ?? []);
  for (const s of sessions) for (const slot of s.slots ?? []) if (remap.has(slot.trackId)) slot.trackId = remap.get(slot.trackId);
  for (const [id, t] of before) {
    if (tracks[id]) continue;
    if (t.state !== 'RETIRED') withdrawStored(run, t.pending);
    tracks[id] = { ...t, slots: [], state: 'RETIRED', stateSince: t.state === 'RETIRED' ? t.stateSince : run.version, pending: null };
  }
  p.sessions = sessions;
  p.tracks = sortedObject(tracks);
  addItem(run, {
    kind: 'RESTRUCTURE', scope: { sessions: sessions.map((s) => s.key) }, paths: ['/sessions', '/tracks'], from: null, to: { sessions: sessions.length },
    reason, rule, auto: false,
  });
}

// The checks of DESIGN.md section 9 that a change of profile or inputs can break on the head's own slots and values
// and that the run can make itself [PRO 2.22] step 5 (b): C25 days, C6 a managed exercise per session, C5 time, C20
// the free-account cap (with `account`), C21 must-includes and, through the shared volume counter (with the taxonomy),
// C7 a major at zero, C8 the band, C10 neglected groups, C11 balance and C12 the full-body rule. C9 needs each
// session's allowance per muscle, which is the generator's and the validator's. A failure an accepted decision relaxes
// (same code, equal scope) is left out. `volumeCounted` is false without the taxonomy.
function planChecks(run) {
  const failing = [];
  const profile = run.plan.profile;
  const sessions = activeSessionsOf(run.plan);
  if (Number.isInteger(profile.schedule?.days) && sessions.length > profile.schedule.days) failing.push(failure('C25', {}));
  for (const s of sessions) if (!s.slots.some((slot) => slot.managed)) failing.push(failure('C6', { session: s.key }));
  const cap = sessionCap(profile);
  if (Number.isFinite(cap) && cap > 0) {
    const budget = budgetSec(cap, run.R);
    for (const s of sessions) {
      const sec = timedSec(run, s);
      if (sec !== null && sec > budget) failing.push(failure('C5', { session: s.key }, { sec, finding: 'CAP_OVERRIDE' }));
    }
  }
  const routines = freeAccountRoutines(run);
  if (routines !== null && routines > FREE_ROUTINE_CAP) failing.push(failure('C20', {}, { routines }));
  for (const entryId of [...new Set(strings(profile.preferences?.mustInclude))].sort()) {
    if (sessions.some((s) => s.slots.some((slot) => slot.entryId === entryId))) continue;
    if (accepted(profile, 'MUST_INCLUDE_UNAVAILABLE', { entryId }) || accepted(profile, 'MUST_INCLUDE_NO_SLOT', { entryId })) continue;
    const entry = run.entries.get(entryId);
    const finding = !entry || poolFailure(run, entry) !== null ? 'MUST_INCLUDE_UNAVAILABLE' : 'MUST_INCLUDE_NO_SLOT';
    failing.push(failure('C21', { entryId }, { finding }));
  }
  const volume = volumeChecks(run, run.plan);
  if (volume !== null) failing.push(...volume);
  return { failing, volumeCounted: volume !== null };
}

// C7, C8, C10, C11 and C12 on the shared volume report (DESIGN.md section 9, 4.9); null without the taxonomy.
function volumeChecks(run, plan, change = null) {
  const v = volumeOf(run, plan, change);
  if (v === null) return null;
  const { report, checked } = v;
  const profile = plan.profile;
  const out = [];
  for (const m of checked) {
    const half = halfSets(report, m);
    if (!(half > 0)) out.push(failure('C7', { muscle: m }));
    const band = bandLimits(run, profile, m);
    if (band === null) continue;
    if (half < band.floorHalf * report.D) {
      if (!accepted(profile, 'VOLUME_BELOW_FLOOR', { muscle: m })) out.push(failure('C8', { muscle: m }, { finding: 'VOLUME_BELOW_FLOOR' }));
    } else if (half > band.ceilingHalf * report.D && !accepted(profile, 'VOLUME_ABOVE_CEILING', { muscle: m })) {
      out.push(failure('C8', { muscle: m }, { finding: 'VOLUME_ABOVE_CEILING' }));
    }
  }
  const optedOut = new Set(strings(profile.optOuts));
  const directMin = run.R.get('volume.neglectedDirectMin');
  for (const g of arrayOf(run.taxonomy.neglectedGroups)) {
    if (!isObject(g) || typeof g.id !== 'string' || optedOut.has(g.id) || !strings(g.muscles).some((m) => checked.includes(m))) continue;
    if ((report.directByGroup?.[g.id] ?? 0) < directMin * report.D && !accepted(profile, 'NEGLECTED_MISSING', { group: g.id })) {
      out.push(failure('C10', { group: g.id }, { finding: 'NEGLECTED_MISSING' }));
    }
  }
  for (const check of ['pushPull', 'kneeHip']) {
    if (report.balance?.[check] === 'fail' && !accepted(profile, 'BALANCE_OUT_OF_TOLERANCE', { check })) {
      out.push(failure('C11', { check }, { finding: 'BALANCE_OUT_OF_TOLERANCE' }));
    }
  }
  const sessions = activeSessionsOf(plan);
  if (sessions.length > 0 && sessions.every((s) => s.kind === 'FB')) {
    const fb = fullBodyCheck(report, null, { rules: run.R, taxonomy: run.taxonomy, db: run.db, checked, pool: v.pool });
    for (const s of sessions) {
      const waived = new Set(arrayOf(fb.slotsWaived?.[s.key]));
      for (const slotId of arrayOf(fb.slotsMissing?.[s.key])) {
        if (waived.has(slotId)) continue;
        const scope = { session: s.key, anchor: ANCHOR_OF_SLOT[slotId] ?? slotId };
        if (!accepted(profile, 'PATTERN_WAIVED', scope)) out.push(failure('C12', scope, { finding: 'PATTERN_WAIVED' }));
      }
    }
    for (const gap of arrayOf(fb.pairFailures)) {
      for (const m of gap.missing) {
        const scope = { muscle: m, pair: [...gap.pair] };
        if (!accepted(profile, 'COVERAGE_GAP', scope)) out.push(failure('C12', scope, { finding: 'COVERAGE_GAP' }));
      }
    }
    if (fb.countBelowFour && !accepted(profile, 'COUNT_TOO_SMALL', {})) out.push(failure('C12', {}, { finding: 'COUNT_TOO_SMALL' }));
  }
  return out;
}

// The plan's weekly volume through `engine/plan/volume.mjs` (DESIGN.md 4.9: the generator, the validator and
// recalculation count through it): every active session once a week, each slot with its track's working sets on the
// base prescription (a top set and its back-off sets), `change` adding sets per track (`add`, a Map of track id to a
// set delta) or leaving tracks out (`drop`, a Set). With the checked muscles of [TAX T10] for the plan's profile and
// the pool. Null without the taxonomy, or when the counter rejects the plan's inputs.
function volumeOf(run, plan, change = null) {
  if (!isObject(run.taxonomy)) return null;
  const p = plan.prescription;
  const sessions = activeSessionsOf(plan).map((s) => ({
    id: s.key,
    exercises: s.slots.filter((slot) => !change?.drop?.has(slot.trackId)).map((slot) => {
      const n = Math.max(0, workingSets(p.tracks[slot.trackId]) + (change?.add?.get(slot.trackId) ?? 0));
      return { entryId: slot.entryId ?? null, templateId: slot.templateId, sets: Array.from({ length: n }, () => ({ type: 'normal' })) };
    }),
  }));
  const poolInfo = plan === run.plan ? poolOf(run)?.result ?? null : poolOf({ ...run, plan })?.result ?? null;
  const resolution = isObject(run.resolution?.templateToEntry) ? run.resolution : null;
  try {
    const report = countWeek(sessions, 'plan', { db: run.db, taxonomy: run.taxonomy, rules: run.R, resolution, ...(poolInfo ? { pool: poolInfo } : {}) });
    return { report, checked: checkedMuscles(plan.profile, poolInfo, run.taxonomy), pool: poolInfo };
  } catch (error) {
    if (error?.code === 'INPUT_INVALID') return null;
    throw error;
  }
}

function workingSets(track) {
  if (!isObject(track)) return 0;
  const sets = Number.isInteger(track.rx?.sets) ? track.rx.sets : 0;
  return track.method === 'top_backoff' && isObject(track.rx?.backoff) ? sets + (track.rx.backoff.sets ?? 0) : sets;
}

// The band of the profile's band level [GEN 2.1]: beginner for a returning lifter, the medical band level for a
// medical conservative reason (floors × `medicalFloorFactor`), else the confirmed level.
function bandOf(run, profile) {
  const bands = run.R.get('volume.bands');
  const cons = run.R.get('volume.conservative');
  const medical = isMedical(profile?.conservative?.reasons);
  let level = profile?.experience?.confirmed;
  if (profile?.experience?.returning === true) level = run.R.get('volume.returningBandLevel');
  else if (medical) level = cons.medicalBandLevel;
  if (!Array.isArray(bands?.[level])) return null;
  return { level, lo: bands[level][0], hi: bands[level][1], floorFactor: medical ? cons.medicalFloorFactor : 1 };
}

// C8's limits for a muscle in half-sets: floor `round(2 × lo × bandFloorMultiplier[tier] × f)`, ceiling `round(2 × hi)`.
function bandLimits(run, profile, muscle) {
  const band = bandOf(run, profile);
  if (band === null) return null;
  const tier = taxonomyMuscle(run, muscle)?.volumeTier ?? 'large';
  const multiplier = run.R.get('volume.bandFloorMultiplier')?.[tier] ?? 1;
  return { floorHalf: Math.round(2 * band.lo * multiplier * band.floorFactor), ceilingHalf: Math.round(2 * band.hi) };
}

function accepted(profile, code, scope) {
  const key = canonicalJson(scope);
  return arrayOf(profile?.acceptedDecisions).some((d) => d?.code === code && canonicalJson(d.scope ?? {}) === key);
}

// C20 (H-LM-4) with `account`: on a free account, the routines the plan holds after this run (routines are never
// deleted, so at least the head's bound and retired ones) plus the account's other routines; null otherwise.
function freeAccountRoutines(run) {
  const account = run.x.account;
  if (!isObject(account) || account.isPro !== false) return null;
  const other = Number.isInteger(account.otherRoutines) && account.otherRoutines >= 0 ? account.otherRoutines : 0;
  const held = new Set(Object.keys(run.head.hevy?.retired ?? {}));
  for (const b of Object.values(run.head.hevy?.bindings ?? {})) if (typeof b?.routineId === 'string') held.add(b.routineId);
  return Math.max(held.size, activeSessionsOf(run.plan).length) + other;
}

// ---------------------------------------------------------------------------------------------------------------
// Body weight [PRO 2.16] step 3

function applyBodyWeight(run) {
  if (!run.bodyWeight) return;
  for (const track of Object.values(run.plan.prescription.tracks)) {
    if (!BODYWEIGHT_TYPES.has(readSideType(track.templateType)) || track.state === 'RETIRED') continue;
    const c = kgToC(run.bodyWeight.weightKg, track.unit, run.R);
    if (track.bodyweight === c) continue;
    const before = rxView(track);
    track.bodyweight = c;
    track.rx.repRange = shownRange(track, track.rx.load, ctxForTrack(run, track), run.R);
    clampTarget(track);
    if (canonicalJson(rxView(track)) !== canonicalJson(before)) {
      addItem(run, {
        kind: 'BODYWEIGHT_UPDATE', scope: trackScope(track), paths: trackPaths(track.trackId), from: before, to: rxView(track),
        reason: { code: 'BODYWEIGHT_CHANGED', params: { date: run.bodyWeight.date ?? null } }, rule: 'progression.bodyweight', auto: true,
      });
    }
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Step 4: re-entry after a gap [PRO 2.15]

function applyReentry(run) {
  const hasNew = run.exposures.length > 0;
  const due = reentryCandidates(run, hasNew);
  if (due.list.length === 0) return;
  if (hasNew) {
    for (const c of due.list) discountTrack(run, c, c.gapEnd, true);
    run.reentryApplied = true;
    endEasyWeekForReentry(run);
    return;
  }
  const proposal = reentryProposalFrom(run, due);
  const stored = run.plan.runtime.proposals[proposal.proposalId];
  const decision = run.decisions[proposal.proposalId];
  const requested = run.requests.some((r) => r.kind === 'REENTRY');
  if (stored?.status === 'declined' && !requested) return;
  if (decision?.action === 'accept' || requested) {
    for (const c of due.list) discountTrack(run, c, run.writeAt, false);
    run.reentryApplied = true;
    endEasyWeekForReentry(run);
    proposal.status = 'accepted';
  } else if (decision?.action === 'decline') {
    proposal.status = 'declined';
  }
  run.runProposals.set(proposal.proposalId, proposal);
}

function reentryProposal(run) {
  const due = reentryCandidates(run, false);
  return due.list.length === 0 ? null : reentryProposalFrom(run, due);
}

function reentryProposalFrom(run, due) {
  const effect = {};
  for (const c of due.list) effect[c.track.trackId] = { from: c.track.rx.load, to: c.load, gapDays: c.gapDays };
  return makeProposal({
    kind: 'REENTRY',
    scope: {},
    trigger: { kind: 'REENTRY', since: due.since },
    reason: {
      code: 'GAP',
      params: {
        tracks: due.list.length,
        gapDays: Math.max(...due.list.map((c) => c.gapDays)),
        discountPct: Math.round(Math.max(...due.list.map((c) => c.d)) * 1000) / 10,
      },
    },
    options: [option('RESTART_LIGHTER', { tracks: effect })],
    recommended: 'RESTART_LIGHTER',
    openedIn: run.version,
  });
}

// Per active track with a load: the gap from the later of its last exposure and its reentryAt to its first exposure in
// this run (or runAt), and the shared gap discount [STR 2.7]; `since` is the latest gap start of any active track.
function reentryCandidates(run, hasNew) {
  const R = run.R;
  const olderAdult = isOlderAdult(run.plan.profile?.population, R);
  const firstByTrack = new Map();
  for (const x of run.exposures) if (!firstByTrack.has(x.trackId)) firstByTrack.set(x.trackId, x.startTime);
  const tracks = activeTracks(run);
  const activeFrom = run.plan.runtime?.activeFrom ?? null;
  let sinceMs = -Infinity;
  const list = [];
  for (const track of tracks) {
    const start = gapStart(track, activeFrom);
    if (start === null) continue;
    sinceMs = Math.max(sinceMs, parseInstant(start));
    if (track.rx.load === null || !isObject(track.grid)) continue;
    const gapEnd = hasNew && firstByTrack.has(track.trackId) ? firstByTrack.get(track.trackId) : run.writeAt;
    const gapDays = dayOf(gapEnd) - dayOf(start);
    if (!Number.isFinite(gapDays) || gapDays <= 0) continue;
    const pattern = patternRecently(run, track, gapEnd, tracks);
    const raw = gapDiscount(gapDays, pattern, olderAdult, R);
    const d = raw === null ? R.get('startingLoad.maxGapDiscount') : raw;
    if (!(d > 0)) continue;
    const load = scaleTrackLoad(track, (1 - d) * BP_ONE, 'easier', R);
    list.push({ track, gapDays, d, load, gapEnd });
  }
  const since = Number.isFinite(sinceMs) ? new Date(sinceMs).toISOString() : null;
  return { list, since };
}

// [PRO 2.15] the gap start: the later of the last exposure (if the track was never performed, when its current load
// was set: the run that created it after the plan's first apply, else the first apply) and `reentryAt`.
function gapStart(track, activeFrom) {
  const performed = typeof track.lastExposureAt === 'string' && Number.isFinite(parseInstant(track.lastExposureAt));
  const loadSet = performed ? track.lastExposureAt : (loadSetSince(track) ?? (typeof activeFrom === 'string' && Number.isFinite(parseInstant(activeFrom)) ? activeFrom : null));
  const a = parseInstant(loadSet);
  const b = parseInstant(track.reentryAt);
  if (Number.isFinite(b) && (!Number.isFinite(a) || b > a)) return track.reentryAt;
  return Number.isFinite(a) ? loadSet : null;
}

function patternRecently(run, track, gapEnd, tracks) {
  const entry = run.entries.get(track.entryId);
  const pattern = entry?.movementPattern;
  if (!pattern) return false;
  const endMs = parseInstant(gapEnd);
  const windowMs = run.R.get('startingLoad.patternActive').days * MS_PER_DAY;
  const near = (iso) => {
    const t = parseInstant(iso);
    return Number.isFinite(t) && t <= endMs && endMs - t <= windowMs;
  };
  for (const other of tracks) {
    if (other.trackId === track.trackId || run.entries.get(other.entryId)?.movementPattern !== pattern) continue;
    if (near(other.lastExposureAt)) return true;
  }
  return run.exposures.some((x) => x.trackId !== track.trackId && run.entries.get(run.plan.prescription.tracks[x.trackId]?.entryId)?.movementPattern === pattern && near(x.startTime));
}

function discountTrack(run, c, reentryAt, auto) {
  const track = run.plan.prescription.tracks[c.track.trackId];
  const before = rxView(track);
  const L = track.rx.load;
  const to = c.load ?? L;
  setCeiling(track, L, reentryAt);
  track.rx.load = to;
  track.reentryAt = reentryAt;
  setLoTarget(track);
  newBlock(track);
  track.rx.repRange = shownRange(track, to, ctxForTrack(run, track), run.R);
  clampTarget(track);
  setBackoff(run, track);
  addItem(run, {
    kind: 'REENTRY', scope: trackScope(track), paths: trackPaths(track.trackId), from: before, to: { ...rxView(track), ceiling: track.ceiling },
    reason: { code: 'GAP', params: { gapDays: c.gapDays, discountBp: Math.round(c.d * BP_ONE) } }, rule: 'progression.reentry', auto,
  });
}

function endEasyWeekForReentry(run) {
  for (const [id, o] of Object.entries(run.plan.prescription.overlays)) {
    if (o.kind === 'EASY_WEEK') reverseOverlay(run, id, { code: 'REENTRY', params: {} }, true);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Step 5: the check-in (pain, T14 to T16) and swap requests [PRO 2.22] step 6

function applyPain(run) {
  for (const report of run.checkin.pain) {
    const status = report.status;
    if (status === 'better' || status === 'gone') {
      endPain(run, report);
      continue;
    }
    const holds = painOverlaysFor(run, report.region);
    if (status === 'new' || (status === 'worse' && holds.length === 0)) startPain(run, report);
    if (status === 'worse' || status === 'same') {
      for (const [, o] of holds) {
        for (const trackId of o.scope.tracks) {
          const track = run.plan.prescription.tracks[trackId];
          if (track && track.state !== 'RETIRED') offerPain(run, track, report, o.reason?.params?.checkinVersion ?? o.appliedIn);
        }
      }
    }
  }
}

function startPain(run, report) {
  const p = run.plan.prescription;
  const covered = new Set(Object.values(p.overlays).filter((o) => o.kind === 'PAIN_REDUCTION').flatMap((o) => o.scope.tracks ?? []));
  const affected = [];
  for (const track of activeTracks(run)) {
    if (covered.has(track.trackId)) continue;
    const entry = run.entries.get(track.entryId);
    const named = report.exercises.includes(track.templateId) || (track.entryId !== null && report.exercises.includes(track.entryId));
    const stressed = (entry?.joints?.[report.region] ?? 0) >= 2;
    if (!named && !stressed) continue;
    if (entry && poolFailure(run, entry) !== null) continue;
    affected.push(track);
  }
  if (affected.length === 0) return;
  const id = nextOverlayId(p);
  p.overlays[id] = painOverlay({ id, tracks: affected.map((t) => t.trackId), region: report.region, appliedIn: run.version, appliedAt: run.writeAt }, run.R);
  p.overlays = sortedObject(p.overlays);
  addItem(run, {
    kind: 'OVERLAY_ADDED', scope: { overlay: id, tracks: affected.map((t) => t.trackId) }, paths: [`/overlays/${id}`], from: null, to: { kind: 'PAIN_REDUCTION' },
    reason: { code: 'PAIN_REPORTED', params: { region: report.region } }, rule: 'progression.pain.reduction', auto: true,
  });
  for (const track of affected) {
    const before = track.state;
    setState(run, track, 'PAIN_HOLD');
    addItem(run, {
      kind: 'PAIN_HOLD', scope: trackScope(track), paths: [], from: { state: before }, to: { state: 'PAIN_HOLD' },
      reason: { code: 'PAIN_REPORTED', params: { region: report.region } }, rule: 'progression.pain.hold', auto: true,
    });
    offerPain(run, track, report, run.version);
  }
}

function offerPain(run, track, report, checkinVersion) {
  const entry = run.entries.get(track.entryId);
  const session = sessionsOfTrack(run, track.trackId)[0]?.session ?? null;
  const swap = entry && session ? swapCandidates(run, entry, session, slotsOfTrack(run, track.trackId)[0] ?? {}, 'injury')[0] ?? null : null;
  const failsPool = entry ? poolFailure(run, entry) !== null : false;
  const reduced = painReducedLoad(track, Object.values(run.plan.prescription.overlays), run.R);
  const options = [
    swap ? option('SWAP', { entryId: swap.id, templateId: swap.hevy?.templateId ?? null }) : option('SWAP', {}, 'NO_ELIGIBLE_SWAP'),
    option('KEEP_REDUCED', { load: reduced }, failsPool ? 'C2' : null),
    option('DROP', {}, lastManaged(run, track) ? 'C6' : null),
  ];
  const swapFirst = report.status === 'worse' || SWAP_FIRST_QUALITIES.has(report.quality);
  const order = swapFirst ? ['SWAP', 'DROP', 'KEEP_REDUCED'] : ['KEEP_REDUCED', 'SWAP', 'DROP'];
  const recommended = order.find((id) => options.some((o) => o.id === id && o.validatorOk)) ?? order[0];
  const proposal = makeProposal({
    kind: 'PAIN', scope: { trackId: track.trackId }, trigger: { checkinVersion },
    reason: { code: 'PAIN_REPORTED', params: { region: report.region, status: report.status, quality: report.quality } },
    options, recommended, openedIn: run.version,
  });
  track.pending = proposal.proposalId;
  run.runProposals.set(proposal.proposalId, proposal);
}

function endPain(run, report) {
  const p = run.plan.prescription;
  for (const [id, overlay] of painOverlaysFor(run, report.region)) {
    const tracks = strings(overlay.scope.tracks);
    delete p.overlays[id];
    p.planState.overlayHistory = [...arrayOf(p.planState.overlayHistory), { ...structuredClone(overlay), id }];
    addItem(run, {
      kind: 'OVERLAY_REVERSED', scope: { overlay: id, tracks }, paths: [`/overlays/${id}`], from: { kind: 'PAIN_REDUCTION' }, to: null,
      reason: { code: `PAIN_${report.status.toUpperCase()}`, params: { region: report.region } }, rule: 'progression.pain.end', auto: false,
    });
    for (const trackId of tracks) {
      const track = p.tracks[trackId];
      if (!track || track.state === 'RETIRED') continue;
      // Another pain reduction still covers the track: its base, ceiling and hold stay until the last one ends, so a
      // report of improvement never lowers what it renders (T15).
      if (Object.values(p.overlays).some((o) => o.kind === 'PAIN_REDUCTION' && coversTrack(o, trackId))) continue;
      const before = rxView(track);
      const L = track.rx.load;
      const reduced = painReducedLoad(track, [overlay], run.R);
      if (L !== null && reduced !== null) {
        setCeiling(track, L, run.writeAt);
        track.rx.load = reduced;
      }
      setLoTarget(track);
      newBlock(track);
      track.rx.repRange = shownRange(track, track.rx.load, ctxForTrack(run, track), run.R);
      clampTarget(track);
      setBackoff(run, track);
      withdrawStored(run, track.pending, 'PAIN');
      track.pending = null;
      setState(run, track, 'PROGRESSING');
      addItem(run, {
        kind: 'PAIN_HOLD', scope: trackScope(track), paths: trackPaths(trackId), from: before, to: { ...rxView(track), ceiling: track.ceiling },
        reason: { code: `PAIN_${report.status.toUpperCase()}`, params: { region: report.region } }, rule: 'progression.pain.buildBack', auto: false,
      });
    }
  }
}

function painOverlaysFor(run, region) {
  return Object.entries(run.plan.prescription.overlays)
    .filter(([, o]) => o.kind === 'PAIN_REDUCTION')
    .filter(([, o]) => {
      const recorded = o.reason?.params?.region;
      if (typeof recorded === 'string') return recorded === region;
      return strings(o.scope?.tracks).some((id) => (run.entries.get(run.plan.prescription.tracks[id]?.entryId)?.joints?.[region] ?? 0) >= 2);
    })
    .sort(([a], [b]) => cmp(a, b));
}

function applySwapRequests(run) {
  for (const req of run.requests.filter((r) => r.kind === 'SWAP')) {
    const found = findSlot(run, req.slot);
    if (!found) {
      run.suggestions.push({ code: 'NO_ELIGIBLE_SWAP', params: { slot: req.slot ?? null, cause: 'slot_not_found' } });
      continue;
    }
    const { session, slot } = found;
    const entry = run.entries.get(slot.entryId);
    let target = null;
    if (typeof req.entryId === 'string') {
      const e = run.entries.get(req.entryId);
      if (e && poolFailure(run, e) === null && !session.slots.some((s) => s.entryId === e.id)) target = e;
    }
    if (target === null && entry) target = swapCandidates(run, entry, session, slot, req.reason === 'pain' ? 'injury' : req.reason === 'equipment' ? 'equipment' : 'preference')[0] ?? null;
    if (target === null) {
      run.suggestions.push({ code: 'NO_ELIGIBLE_SWAP', params: { slot: slot.key, cause: entry ? 'no_pool_safe_swap' : 'not_in_database' } });
      continue;
    }
    swapSlot(run, session, slot, target, { code: 'USER_REQUEST', params: { reason: req.reason ?? 'other' } }, 'progression.swapRequest', false);
  }
}

// [PRO 2.22] step 7: RESTORE_ROUTINE_NOTE drops the session's pasted lines (`userRoutineLines`, DESIGN.md 10.3), so its
// routine note is the generated one again. REFRESH_NOTES belongs to the note step (DESIGN.md 10.6) and changes no
// prescription here. The changelog names the session and counts lines, never their text.
function applyNoteRequests(run) {
  const sessions = run.plan.prescription.sessions;
  for (const req of run.requests.filter((r) => r.kind === 'RESTORE_ROUTINE_NOTE')) {
    const i = sessions.findIndex((s) => s.key === req.session && s.status === 'active');
    if (i < 0) {
      run.suggestions.push({ code: 'SESSION_NOT_FOUND', params: { session: typeof req.session === 'string' ? req.session : null } });
      continue;
    }
    const lines = arrayOf(sessions[i].userRoutineLines).length;
    if (lines === 0) continue;
    sessions[i].userRoutineLines = [];
    addItem(run, {
      kind: 'OPTION_APPLIED', scope: { session: sessions[i].key }, paths: [`/sessions/${i}/userRoutineLines`], from: { lines }, to: { lines: 0 },
      reason: { code: 'RESTORE_ROUTINE_NOTE', params: {} }, rule: 'notes.restoreRoutineNote', auto: false,
    });
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Step 6: one decision per track over its open exposures, then skips [PRO 2.11]

function decideTracks(run) {
  const byTrack = new Map();
  for (const x of run.exposures) {
    if (!run.plan.prescription.tracks[x.trackId]) continue;
    if (!byTrack.has(x.trackId)) byTrack.set(x.trackId, []);
    byTrack.get(x.trackId).push(x);
  }
  for (const trackId of [...byTrack.keys()].sort()) {
    const exposures = byTrack.get(trackId);
    const stateBefore = run.plan.prescription.tracks[trackId];
    let ctx = decideContext(run, stateBefore, exposures);
    let result = decide(stateBefore, exposures, ctx, run.R);
    const refined = answeredContext(run, ctx, result);
    if (refined !== null) {
      ctx = refined;
      result = decide(stateBefore, exposures, ctx, run.R);
    }
    const pinned = run.pinned.has(trackId);
    const after = result.stateAfter;
    if (pinned) {
      newBlock(after);
      if (after.state === 'CALIBRATING' && after.rx.load !== null) setState(run, after, 'PROGRESSING');
    }
    run.plan.prescription.tracks[trackId] = after;
    run.decided.set(trackId, result);
    recordDecision(run, trackId, stateBefore, exposures, ctx, result, pinned);
    itemsForDecision(run, stateBefore, after, result);
    for (const q of result.questions) if (!run.answers[q.questionId]) addQuestion(run, q);
    for (const o of result.observations) run.suggestions.push({ code: o.code, params: o.params ?? {} });
    for (const id of result.withdrawn) withdrawStored(run, id);
    for (const p of result.proposals) run.runProposals.set(p.proposalId, p);
  }
}

function decideContext(run, track, exposures) {
  const entry = run.entries.get(track.entryId) ?? null;
  const evidence = new Set(strings(run.rebased.evidenceOnly));
  const overlays = Object.values(run.base.prescription?.overlays ?? {});
  for (const x of exposures) {
    const t = parseInstant(x.startTime);
    if (overlays.some((o) => coversTrack(o, track.trackId) && parseInstant(o.appliedAt) <= t)) evidence.add(exposureKey(x));
  }
  const ctx = {
    runId: run.runId,
    runAt: run.runAt,
    version: run.version,
    goals: strings(run.plan.profile?.goals),
    level: run.plan.profile?.experience?.confirmed ?? null,
    repClass: repClassOf(run, entry),
    bodyweightC: track.bodyweight ?? null,
    checkin: { sessionsFelt: run.checkin.sessionsFelt, recovery: run.checkin.recovery },
    entry: entry ? compactEntry(entry) : null,
    evidenceOnly: [...evidence].sort(),
    pinned: run.pinned.has(track.trackId),
    realSets: [],
    tickedAnswer: null,
    workoutTimes: workoutTimes(run, track),
    pairTotal: entry?.implements === 2 && run.plan.profile?.equipment?.dumbbellConvention === 'pair_total',
    swaps: swapOptions(run, track, entry),
    ranking: rankingInputs(run, track, entry),
    setCount: { plus: setCountBlock(run, track, 1), minus: null },
    typoRef: run.base.prescription?.tracks?.[track.trackId]?.rx?.load ?? null,
    rpeStreak: rpeStreakOf(track, Object.values(run.base.runtime?.exposures ?? {}).filter((x) => x?.trackId === track.trackId)),
  };
  return ctx;
}

// Answers given in this run to the questions the first decision raised: "It was real" re-admits a probable typo,
// "Real reps" makes ticked sets count; the decision is then made again with them [PRO 2.4, 2.11].
function answeredContext(run, ctx, result) {
  let changed = false;
  const next = structuredClone(ctx);
  for (const q of result.questions) {
    const answer = run.answers[q.questionId];
    if (!answer) continue;
    if (q.kind === 'PROBABLE_TYPO' && answer === 'IT_WAS_REAL' && q.scope.workoutId) {
      next.realSets = [...new Set([...next.realSets, q.scope.workoutId])].sort();
      changed = true;
    } else if (q.kind === 'TICKED_DEFAULTS' && answer === 'REAL_REPS') {
      next.tickedAnswer = 'REAL_REPS';
      changed = true;
    }
  }
  return changed ? next : null;
}

function recordDecision(run, trackId, stateBefore, exposures, ctx, result, pinned) {
  const decisionId = `${run.runId}/${trackId}`;
  const basis = exposures.map(exposureKey);
  const outcome = { ...result.outcome };
  if (pinned) outcome.kind = 'USER_EDIT';
  run.plan.runtime.decisions[decisionId] = {
    trackId,
    runId: run.runId,
    source: pinned ? 'user-edit' : 'rule',
    rulesVersion: run.R.version,
    engineVersion: ENGINE_VERSION,
    context: ctx,
    stateBefore: structuredClone(stateBefore),
    basis: [...new Set(basis)],
    outcome,
    stateAfter: structuredClone(result.stateAfter),
    reason: result.reason,
    repairs: [],
  };
  for (const x of exposures) run.plan.runtime.exposures[exposureKey(x)] = { ...structuredClone(x), decisionId };
  run.consumed += exposures.length;
}

function itemsForDecision(run, before, after, result) {
  const changed = canonicalJson(rxView(before)) !== canonicalJson(rxView(after));
  const kind = result.outcome.kind;
  if (changed) {
    let itemKind = CHANGELOG_OF[kind] ?? (run.inputsChanged ? 'RULES_UPDATE' : 'REBASED');
    if (kind === 'REBASED' && result.reason.code === 'CALIBRATED') itemKind = 'CALIBRATED';
    addItem(run, {
      kind: itemKind, scope: trackScope(after), paths: trackPaths(after.trackId), from: rxView(before), to: rxView(after),
      reason: { code: result.reason.code, params: withoutBasis(result.reason.params) }, rule: result.rule, auto: true,
    });
  }
  for (const e of result.events) {
    if (e.kind === 'CEILING_CLEARED') {
      addItem(run, {
        kind: 'CEILING_CLEARED', scope: trackScope(after), paths: [], from: { ceiling: before.ceiling }, to: { ceiling: null },
        reason: { code: e.reason, params: {} }, rule: 'progression.ceiling', auto: true,
      });
    }
  }
  for (const p of result.proposals) {
    if (run.plan.runtime.proposals[p.proposalId]?.status === 'open') continue;
    addItem(run, {
      kind: 'PROPOSAL_OPENED', scope: { trackId: after.trackId, proposalId: p.proposalId }, paths: [], from: null, to: { kind: p.kind },
      reason: { code: p.reason.code, params: {} }, rule: `progression.proposal.${p.kind.toLowerCase()}`, auto: true,
    });
  }
}

// [PRO 2.11] skips: a planned slot a plan workout left out adds 1 to its track's streak unless the track was performed
// elsewhere in that workout or is in a pain hold; any exposure resets it; at the streak length SKIP opens.
function countSkips(run) {
  const skipped = arrayOf(run.rebased.skipped).filter((s) => isObject(s) && typeof s.workoutId === 'string').sort((a, b) => compareExposures(a, b));
  if (skipped.length === 0) return;
  const slotTrack = new Map();
  for (const s of run.plan.prescription.sessions) for (const slot of s.slots) slotTrack.set(slot.key, slot.trackId);
  const rules = run.R.get('progression.skip');
  const byTrack = new Map();
  for (const s of skipped) {
    for (const key of strings(s.slots)) {
      const trackId = slotTrack.get(key);
      if (!trackId) continue;
      const performed = run.exposures.some((x) => x.workoutId === s.workoutId && x.trackId === trackId);
      if (performed) continue;
      if (!byTrack.has(trackId)) byTrack.set(trackId, []);
      if (!byTrack.get(trackId).some((e) => e.workoutId === s.workoutId)) byTrack.get(trackId).push(s);
    }
  }
  for (const trackId of [...byTrack.keys()].sort()) {
    const track = run.plan.prescription.tracks[trackId];
    if (!track || track.state === 'PAIN_HOLD' || track.state === 'RETIRED') continue;
    const lastMs = Math.max(-Infinity, ...run.exposures.filter((x) => x.trackId === trackId).map((x) => parseInstant(x.startTime)));
    const counted = byTrack.get(trackId).filter((s) => parseInstant(s.startTime) > lastMs);
    if (counted.length === 0) continue;
    track.counters.skipStreak += counted.length;
    const snooze = isObject(track.snooze?.SKIP) ? track.snooze.SKIP : null;
    const snoozed = snooze && parseInstant(snooze.until) > run.runAtMs;
    if (track.counters.skipStreak < rules.streak || snoozed || track.pending !== null) continue;
    const proposal = skipProposal(run, track, counted[0].workoutId);
    track.pending = proposal.proposalId;
    setState(run, track, 'SKIP_REVIEW');
    run.runProposals.set(proposal.proposalId, proposal);
  }
}

function skipProposal(run, track, since) {
  const entry = run.entries.get(track.entryId);
  const slot = slotsOfTrack(run, track.trackId)[0];
  const session = sessionsOfTrack(run, track.trackId)[0]?.session;
  const swap = entry && session ? swapCandidates(run, entry, session, slot, 'preference')[0] ?? null : null;
  const options = [
    swap ? option('SWAP', { entryId: swap.id, templateId: swap.hevy?.templateId ?? null }) : option('SWAP', {}, 'NO_ELIGIBLE_SWAP'),
    option('MOVE', {}),
    dropKeepsFloor(run, track) ? option('DROP', {}, lastManaged(run, track) ? 'C6' : null) : option('DROP_AND_REDISTRIBUTE', {}),
  ];
  return makeProposal({
    kind: 'SKIP', scope: { trackId: track.trackId }, trigger: { since },
    reason: { code: 'SKIPPED', params: { times: track.counters.skipStreak } }, options, openedIn: run.version,
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Step 7: overlay progress and expiry [PRO 2.14]

function progressOverlays(run) {
  const p = run.plan.prescription;
  const ended = run.requests.some((r) => r.kind === 'END_EASY_WEEK');
  const workouts = [...planWorkouts(run.plan, run.exposures, run.R).values()].filter((w) => w.planSession);
  for (const [id, o] of Object.entries(p.overlays).sort(([a], [b]) => cmp(a, b))) {
    if (o.kind !== 'EASY_WEEK') continue;
    if (ended) {
      reverseOverlay(run, id, { code: 'USER_REQUEST', params: {} }, false);
      continue;
    }
    const from = parseInstant(o.appliedAt);
    const added = workouts.filter((w) => run.exposures.some((x) => x.workoutId === w.workoutId) && w.ms >= from).length;
    const state = easyWeekProgress(o, { runAt: run.runAt, sessions: added });
    if (state.expired) {
      o.progress = { sessions: state.sessions };
      reverseOverlay(run, id, { code: 'EASY_WEEK_EXPIRED', params: { by: state.by } }, true);
    } else if (state.sessions !== o.progress.sessions) {
      const before = o.progress.sessions;
      o.progress = { sessions: state.sessions };
      addItem(run, {
        kind: 'OVERLAY_ADDED', scope: { overlay: id }, paths: [`/overlays/${id}/progress`], from: { sessions: before }, to: { sessions: state.sessions },
        reason: { code: 'OVERLAY_PROGRESS', params: { of: o.expires?.sessions ?? null } }, rule: 'progression.easyWeek.progress', auto: true,
      });
    }
  }
}

function reverseOverlay(run, id, reason, auto) {
  const p = run.plan.prescription;
  const o = p.overlays[id];
  if (!o) return;
  delete p.overlays[id];
  p.planState.overlayHistory = [...arrayOf(p.planState.overlayHistory), { ...structuredClone(o), id }];
  if (o.kind === 'EASY_WEEK') p.planState.lastEasyWeekEnd = run.writeAt;
  for (const track of Object.values(p.tracks)) {
    if (track.state !== 'RETIRED' && coversTrack(o, track.trackId)) newBlock(track);
  }
  addItem(run, {
    kind: 'OVERLAY_REVERSED', scope: { overlay: id }, paths: [`/overlays/${id}`, '/planState'], from: { kind: o.kind }, to: null,
    reason, rule: o.kind === 'EASY_WEEK' ? 'progression.easyWeek.reverse' : 'progression.overlay.reverse', auto,
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Step 8: plan-level signals and proposals [PRO 2.13]

function planLevel(run) {
  const R = run.R;
  const profile = run.plan.profile;
  const exposures = Object.values(run.plan.runtime.exposures);
  const signals = planSignals(run.plan, { runAt: run.runAt, exposures, workouts: run.rebased.workouts }, R);
  run.signals = signals;
  const found = [];
  const prop = R.get('progression.proposals');
  const easyActive = easyWeekActive(run);
  const recentEasy = easyWeekRecent(run);
  const firstApply = parseInstant(run.plan.runtime.activeFrom);
  const windowIndex = Number.isFinite(firstApply) ? Math.floor((run.runAtMs - firstApply) / MS_PER_DAY / R.get('signals.window').minAgeDays) : 0;
  const poor = run.checkin.recovery === 'poor';
  const reactive = poor ? 'POOR_RECOVERY' : signals.broadDrop.holds ? 'BROAD_DROP' : (signals.stalledShare ?? 0) >= R.get('signals.stalledShareForEasyWeek') ? 'MANY_STALLS' : null;
  if (reactive && !easyActive) {
    if (recentEasy) {
      run.suggestions.push({ code: 'FATIGUE_AFTER_RECENT_EASY_WEEK', params: { reason: reactive } });
      const fewer = fewerSetsProposal(run, reactive, signals);
      if (fewer) found.push(fewer);
    } else {
      found.push(makeProposal({
        kind: 'EASY_WEEK', scope: {}, trigger: { reason: reactive, headVersion: run.head.header.version },
        reason: { code: reactive, params: { regressing: signals.broadDrop.regressing, eligible: signals.broadDrop.eligible } },
        options: [option('EASY_WEEK', { scope: 'plan' })], recommended: 'EASY_WEEK', openedIn: run.version,
      }));
    }
  }
  if (signals.overCap !== null && signals.overCap >= R.get('signals.timeCap').share) {
    found.push(makeProposal({
      kind: 'RESTRUCTURE_SHORTER', scope: {}, trigger: { kind: 'RESTRUCTURE_SHORTER', window: windowIndex },
      reason: { code: 'OVER_TIME_CAP', params: { share: signals.overCap } },
      options: [option('SHORTER_SESSIONS', { capMin: sessionCap(profile) })], recommended: 'SHORTER_SESSIONS', openedIn: run.version,
    }));
  }
  const adh = R.get('signals.adherence');
  if (!run.reentryApplied && signals.adherence !== null && signals.adherence < adh.threshold && signals.missed >= adh.minMissed) {
    const days = Math.max(1, Math.round((signals.performed * 7) / signals.window.days));
    if (days < (profile.schedule?.days ?? Infinity)) {
      found.push(makeProposal({
        kind: 'RESTRUCTURE_FEWER_DAYS', scope: {}, trigger: { kind: 'RESTRUCTURE_FEWER_DAYS', window: windowIndex },
        reason: { code: 'MISSED_SESSIONS', params: { missed: signals.missed, days } },
        options: [option('FEWER_DAYS', { days })], recommended: 'FEWER_DAYS', openedIn: run.version,
      }));
    }
  }
  const volume = volumeUpProposal(run, signals, windowIndex);
  if (volume) found.push(volume);
  if (signals.plannedEasyDue && !reactive && !easyActive) {
    run.suggestions.push({ code: 'PLANNED_EASY_WEEK_DUE', params: {} });
    found.push(makeProposal({
      kind: 'EASY_WEEK', scope: {}, trigger: { kind: 'EASY_WEEK', window: windowIndex },
      reason: { code: 'PLANNED', params: {} }, options: [option('EASY_WEEK', { scope: 'plan' })], recommended: 'EASY_WEEK', openedIn: run.version,
    }));
  }
  const suppressVolume = found.some((p) => p.kind === 'EASY_WEEK' || p.kind === 'VOLUME_DOWN' || p.kind.startsWith('RESTRUCTURE'));
  const offered = found
    .filter((p) => !(suppressVolume && p.kind === 'VOLUME_UP'))
    .filter((p) => !planSnoozed(run, p, signals))
    .sort((a, b) => planPriority(a) - planPriority(b) || cmp(a.proposalId, b.proposalId));
  run.planProposals = offered.slice(0, prop.maxPlanPerRun);
  for (const p of run.planProposals) run.runProposals.set(p.proposalId, p);
  // A deferred plan proposal is re-evaluated at the next run [PRO 2.13]: one this run did not offer again is withdrawn
  // (its decline, if any, and its snooze stay).
  const offeredIds = new Set(run.planProposals.map((p) => p.proposalId));
  for (const p of storedOpen(run)) if (PLAN_PROPOSAL_KINDS.has(p.kind) && !offeredIds.has(p.proposalId)) withdrawStored(run, p.proposalId);
}

// The reactive easy week's alternative when one ended within `easyWeek.minGapDays` [PRO 2.13]: one set fewer on the
// affected tracks (every active track for poor recovery, the regressing ones for a broad drop, the stalled ones for
// many stalls), leaving at least `sets.min` sets and every muscle within the volume checks it passes now (its band
// floor, balance), counted through the shared volume module with the picks so far; none without the taxonomy.
function fewerSetsProposal(run, reason, signals) {
  const setsMin = run.R.get('sets.min');
  const tracks = activeTracks(run);
  let affected = null;
  if (reason === 'BROAD_DROP') affected = new Set(signals.broadDrop.tracks);
  else if (reason === 'MANY_STALLS') affected = new Set(tracks.filter((t) => t.state === 'STALLED').map((t) => t.trackId));
  const add = new Map();
  const picks = [];
  for (const track of tracks) {
    if (affected !== null && !affected.has(track.trackId)) continue;
    if (!Number.isInteger(track.rx.sets) || track.rx.sets - 1 < setsMin) continue;
    const trial = new Map([...add, [track.trackId, -1]]);
    if (newVolumeFailures(run, trial)?.length !== 0) continue;
    add.set(track.trackId, -1);
    picks.push({ trackId: track.trackId, sets: track.rx.sets - 1 });
  }
  if (picks.length === 0) return null;
  return makeProposal({
    kind: 'VOLUME_DOWN', scope: {}, trigger: { reason, headVersion: run.head.header.version },
    reason: { code: reason, params: { tracks: picks.length } }, options: [option('REMOVE_SETS', { tracks: picks })],
    recommended: 'REMOVE_SETS', openedIn: run.version,
  });
}

function easyWeekActive(run) {
  return Object.values(run.plan.prescription.overlays).some((o) => o.kind === 'EASY_WEEK');
}

function easyWeekRecent(run) {
  const lastEnd = parseInstant(run.plan.prescription.planState.lastEasyWeekEnd);
  return Number.isFinite(lastEnd) && run.runAtMs - lastEnd < run.R.get('easyWeek.minGapDays') * MS_PER_DAY;
}

function volumeUpProposal(run, signals, windowIndex) {
  const R = run.R;
  const profile = run.plan.profile;
  const gates = R.get('signals.volumeUp');
  if (!strings(profile.goals).includes('mass') || run.checkin.recovery !== 'good') return null;
  if (signals.adherence === null || signals.adherence < gates.adherence || signals.broadDrop.holds) return null;
  if ((signals.regressingShare ?? 0) > gates.maxRegressing || (signals.progressShare ?? 0) < gates.minProgress) return null;
  if (run.checkin.pain.length > 0 || Object.values(run.plan.prescription.overlays).some((o) => o.kind === 'PAIN_REDUCTION')) return null;
  const lastChange = parseInstant(run.plan.prescription.planState.lastVolumeChange);
  if (Number.isFinite(lastChange) && run.runAtMs - lastChange < gates.cooldownDays * MS_PER_DAY) return null;
  const focus = profile.focus?.kind === 'muscle' ? strings(profile.focus.muscles) : [];
  const inc = R.get('volume.upIncrement');
  const picks = [];
  const add = new Map();
  for (const muscle of focus.slice(0, inc.maxMuscles)) {
    const candidates = activeTracks(run)
      .filter((t) => strings(run.entries.get(t.entryId)?.muscles?.primary).includes(muscle) && !add.has(t.trackId))
      .sort((a, b) => (FATIGUE_RANK[run.entries.get(a.entryId)?.fatigue] ?? 2) - (FATIGUE_RANK[run.entries.get(b.entryId)?.fatigue] ?? 2) || cmp(a.trackId, b.trackId));
    const fits = (t) => {
      const next = new Map([...add, [t.trackId, inc.sets]]);
      return withinCeiling(run, muscle, next) && newVolumeFailures(run, next)?.length === 0 && setCountBlock(run, t, inc.sets) === null;
    };
    const pick = candidates.find(fits);
    if (!pick) continue;
    add.set(pick.trackId, inc.sets);
    picks.push({ trackId: pick.trackId, muscle, sets: pick.rx.sets + inc.sets });
  }
  if (picks.length === 0) return null;
  return makeProposal({
    kind: 'VOLUME_UP', scope: { muscles: picks.map((p) => p.muscle) }, trigger: { kind: 'VOLUME_UP', window: windowIndex },
    reason: { code: 'GOING_WELL', params: { adherence: signals.adherence, progressShare: signals.progressShare } },
    options: [option('ADD_SETS', { tracks: picks })], recommended: 'ADD_SETS', openedIn: run.version,
  });
}

// A declined plan proposal's snooze [PRO 2.13] belongs to its signal: a planned easy week and a reactive one (poor
// recovery, a broad drop, many stalls) are different signals, so declining one never snoozes the other.
function snoozeKey(p) {
  if (p.kind !== 'EASY_WEEK') return p.kind;
  return p.reason?.code === 'PLANNED' ? 'EASY_WEEK:PLANNED' : 'EASY_WEEK:REACTIVE';
}

function planSnoozed(run, p, signals) {
  const sn = run.plan.runtime.snoozes[snoozeKey(p)];
  if (!isObject(sn) || !(parseInstant(sn.until) > run.runAtMs)) return false;
  const worse = run.checkin.pain.some((r) => r.status === 'new')
    || (signals.regressingShare ?? 0) - (sn.regressingShare ?? 0) >= run.R.get('progression.proposals').worsenShare;
  return !worse;
}

// ---------------------------------------------------------------------------------------------------------------
// Step 9: answers to proposals (accept, decline, defer) [PRO 2.12, 2.13, 2.3 T8, T9, T13, T16]

function applyAnswers(run) {
  for (const id of Object.keys(run.decisions).sort()) {
    if (id.startsWith('q-')) continue;
    const d = run.decisions[id];
    if (!isObject(d)) continue;
    const p = run.runProposals.get(id) ?? (run.plan.runtime.proposals[id]?.status === 'open' ? structuredClone(run.plan.runtime.proposals[id]) : null);
    if (!p) {
      run.suggestions.push({ code: 'PROPOSAL_NOT_OPEN', params: { proposalId: id } });
      continue;
    }
    if (p.kind === 'REENTRY' || p.kind === 'SAFETY_SWAP' || p.kind === 'PROFILE_RESTRUCTURE') continue;
    if (d.action === 'accept') {
      const chosen = p.options.find((o) => o.id === (d.option ?? p.recommended));
      if (!chosen) {
        run.suggestions.push({ code: 'OPTION_UNKNOWN', params: { proposalId: id, option: d.option ?? null } });
        continue;
      }
      if (!chosen.validatorOk) {
        run.suggestions.push({ code: 'OPTION_BLOCKED', params: { proposalId: id, option: chosen?.id ?? null, blockedBy: chosen?.blockedBy ?? null } });
        continue;
      }
      const before = p.scope?.trackId ? run.plan.prescription.tracks[p.scope.trackId] : null;
      if (before && p.kind === 'SKIP') before.counters.skipStreak = 0;
      applyOption(run, p, chosen);
      const after = p.scope?.trackId ? run.plan.prescription.tracks[p.scope.trackId] : null;
      if (after && after.state !== 'RETIRED' && after.pending === p.proposalId) resolveTrack(run, after);
      p.status = 'accepted';
    } else if (d.action === 'decline') {
      declineProposal(run, p);
      p.status = 'declined';
    } else {
      p.status = 'open';
    }
    run.runProposals.set(id, p);
  }
}

function applyOption(run, p, chosen) {
  const track = p.scope?.trackId ? run.plan.prescription.tracks[p.scope.trackId] : null;
  const reason = { code: `${p.kind}_${chosen.id}`, params: { proposalId: p.proposalId } };
  if (track) {
    track.remediesTried = [...new Set([...strings(track.remediesTried), chosen.id])];
    clearReductions(track);
  }
  switch (chosen.id) {
    case 'CHANGE_REP_RANGE': return changeRange(run, track, chosen.effect, reason);
    case 'SET_COUNT': return changeSets(run, track, chosen.effect.sets, reason);
    case 'SWAP_VARIATION':
    case 'SWAP': return swapTrack(run, track, chosen.effect, reason, p);
    case 'DROP': return dropTrack(run, track, reason);
    case 'EASY_WEEK': return addEasyWeek(run, chosen.effect.scope === 'track' && track ? { tracks: [track.trackId] } : 'plan', reason, track);
    case 'SWITCH_TO_DOUBLE': return switchToDouble(run, track, chosen.effect, reason);
    case 'TAKE_THE_JUMP': return takeTheJump(run, track, chosen.effect, reason);
    case 'KEEP_REDUCED': return keepReduced(run, track, reason);
    case 'MOVE':
    case 'DROP_AND_REDISTRIBUTE':
    case 'SHORTER_SESSIONS':
    case 'FEWER_DAYS': return generatorOption(run, p, chosen, reason);
    case 'ADD_SETS':
    case 'REMOVE_SETS': return setCounts(run, chosen.effect, reason);
    default:
      run.suggestions.push({ code: 'OPTION_UNKNOWN', params: { proposalId: p.proposalId, option: chosen.id } });
      return undefined;
  }
}

function declineProposal(run, p) {
  const R = run.R;
  const track = p.scope?.trackId ? run.plan.prescription.tracks[p.scope.trackId] : null;
  if (track && TRACK_PROPOSAL_KINDS.has(p.kind)) {
    const snooze = isObject(track.snooze) ? { ...track.snooze } : {};
    if (p.kind === 'STALL') {
      snooze.STALL = { proposalId: p.proposalId, exposuresLeft: R.get('progression.stall').snoozeExposures };
      track.counters.noProgress = 0;
      track.counters.noProgressSince = null;
      track.counters.loadDowns = arrayOf(track.counters.loadDowns).filter((e) => e?.kind !== 'NO_PROGRESS_SINCE');
      clearReductions(track);
    } else if (p.kind === 'SKIP') {
      snooze.SKIP = { proposalId: p.proposalId, until: new Date(run.runAtMs + R.get('progression.skip').snoozeDays * MS_PER_DAY).toISOString() };
      track.counters.skipStreak = 0;
    } else {
      snooze[p.kind] = { proposalId: p.proposalId, load: p.trigger?.load ?? track.rx.load };
    }
    track.snooze = snooze;
    if (track.pending === p.proposalId) track.pending = null;
    if (track.state === 'STALLED' || track.state === 'SKIP_REVIEW') setState(run, track, 'PROGRESSING');
    return;
  }
  if (PLAN_PROPOSAL_KINDS.has(p.kind)) {
    run.plan.runtime.snoozes[snoozeKey(p)] = {
      proposalId: p.proposalId,
      until: new Date(run.runAtMs + R.get('progression.proposals').planSnoozeDays * MS_PER_DAY).toISOString(),
      regressingShare: run.signals?.regressingShare ?? 0,
    };
  }
}

function changeRange(run, track, effect, reason) {
  if (!track || !Array.isArray(effect.repRange)) return;
  const before = rxView(track);
  track.base.repRange = [...effect.repRange];
  if (effect.load !== null && effect.load !== undefined) track.rx.load = onGridEasier(track, effect.load);
  newBlock(track);
  track.rx.repRange = shownRange(track, track.rx.load, ctxForTrack(run, track), run.R);
  track.rx.target = effect.target ?? effect.repRange[0];
  clampTarget(track);
  resolveTrack(run, track);
  addItem(run, {
    kind: 'RANGE_CHANGE', scope: trackScope(track), paths: [...trackPaths(track.trackId), `/tracks/${track.trackId}/base`], from: before, to: rxView(track),
    reason, rule: 'progression.stall.rangeChange', auto: false,
  });
}

function changeSets(run, track, sets, reason) {
  if (!track || !Number.isInteger(sets) || sets < 1) return;
  const before = rxView(track);
  track.base.sets = sets;
  track.rx.sets = sets;
  newBlock(track);
  resolveTrack(run, track);
  addItem(run, {
    kind: 'SETS_CHANGE', scope: trackScope(track), paths: [...trackPaths(track.trackId), `/tracks/${track.trackId}/base`], from: before, to: rxView(track),
    reason, rule: 'progression.setCount', auto: false,
  });
}

function switchToDouble(run, track, effect, reason) {
  if (!track || !Array.isArray(effect.repRange)) return;
  const before = rxView(track);
  track.method = 'double';
  delete track.linearSteps;
  track.base.repRange = [...effect.repRange];
  newBlock(track);
  track.counters.resets = 0;
  track.rx.repRange = shownRange(track, track.rx.load, ctxForTrack(run, track), run.R);
  track.rx.target = effect.repRange[0];
  clampTarget(track);
  for (const { slot } of slotsWithSessions(run, track.trackId)) slot.scheme = 'double';
  resolveTrack(run, track);
  addItem(run, {
    kind: 'METHOD_SWITCH', scope: trackScope(track), paths: [...trackPaths(track.trackId), `/tracks/${track.trackId}/base`, '/sessions'], from: { ...before, method: 'linear' },
    to: { ...rxView(track), method: 'double' }, reason, rule: 'progression.linear.switchToDouble', auto: false,
  });
}

function takeTheJump(run, track, effect, reason) {
  if (!track || !Number.isInteger(effect.load)) return;
  const before = rxView(track);
  track.rx.load = effect.load;
  setLoTarget(track);
  track.counters.noProgress = 0;
  track.counters.noProgressSince = null;
  track.rx.repRange = shownRange(track, track.rx.load, ctxForTrack(run, track), run.R);
  clampTarget(track);
  setBackoff(run, track);
  resolveTrack(run, track);
  addItem(run, { kind: 'LOAD_UP', scope: trackScope(track), paths: trackPaths(track.trackId), from: before, to: rxView(track), reason, rule: 'progression.coarseStep.takeTheJump', auto: false });
}

function keepReduced(run, track, reason) {
  if (!track) return;
  const before = rxView(track);
  const overlays = Object.entries(run.plan.prescription.overlays).filter(([, o]) => o.kind === 'PAIN_REDUCTION' && coversTrack(o, track.trackId));
  const reduced = painReducedLoad(track, overlays.map(([, o]) => o), run.R);
  if (reduced !== null) track.rx.load = reduced;
  for (const [id, o] of overlays) removeFromOverlay(run, id, o, track.trackId);
  clearCeiling(track);
  setLoTarget(track);
  newBlock(track);
  track.rx.repRange = shownRange(track, track.rx.load, ctxForTrack(run, track), run.R);
  clampTarget(track);
  setBackoff(run, track);
  track.pending = null;
  setState(run, track, 'PROGRESSING');
  addItem(run, { kind: 'OPTION_APPLIED', scope: trackScope(track), paths: trackPaths(track.trackId), from: before, to: rxView(track), reason, rule: 'progression.pain.keepReduced', auto: false });
}

function removeFromOverlay(run, id, o, trackId) {
  const rest = strings(o.scope?.tracks).filter((t) => t !== trackId);
  if (rest.length === 0) {
    reverseOverlay(run, id, { code: 'KEEP_REDUCED', params: {} }, false);
  } else {
    o.scope = { tracks: rest };
    addItem(run, {
      kind: 'OVERLAY_REVERSED', scope: { overlay: id, tracks: [trackId] }, paths: [`/overlays/${id}`], from: { tracks: [...rest, trackId] }, to: { tracks: rest },
      reason: { code: 'KEEP_REDUCED', params: {} }, rule: 'progression.pain.keepReduced', auto: false,
    });
  }
}

function swapTrack(run, track, effect, reason, p) {
  if (!track) return;
  const target = typeof effect?.entryId === 'string' ? run.entries.get(effect.entryId) : null;
  if (!target) {
    run.suggestions.push({ code: 'NO_ELIGIBLE_SWAP', params: { trackId: track.trackId, proposalId: p.proposalId } });
    return;
  }
  for (const { session, slot } of slotsWithSessions(run, track.trackId)) {
    swapSlot(run, session, slot, target, reason, `progression.${p.kind.toLowerCase()}.swap`, false);
  }
  withdrawOverlaysOf(run, track.trackId);
}

function dropTrack(run, track, reason) {
  if (!track) return;
  for (const { session, slot } of slotsWithSessions(run, track.trackId)) dropSlot(run, session, slot, reason, 'progression.drop', false);
  withdrawOverlaysOf(run, track.trackId);
}

function withdrawOverlaysOf(run, trackId) {
  for (const [id, o] of Object.entries(run.plan.prescription.overlays)) {
    if (o.kind === 'PAIN_REDUCTION' && coversTrack(o, trackId)) removeFromOverlay(run, id, o, trackId);
  }
}

function addEasyWeek(run, scope, reason, track) {
  const p = run.plan.prescription;
  const id = nextOverlayId(p);
  p.overlays[id] = easyWeekOverlay({
    id, scope, daysPerWeek: run.plan.profile.schedule?.days ?? 1, appliedIn: run.version, appliedAt: run.writeAt, reason,
  }, run.R);
  p.overlays = sortedObject(p.overlays);
  if (track) {
    track.pending = null;
    if (track.state === 'STALLED') setState(run, track, 'PROGRESSING');
  }
  addItem(run, {
    kind: 'OVERLAY_ADDED', scope: { overlay: id, ...(scope === 'plan' ? {} : { tracks: scope.tracks }) }, paths: [`/overlays/${id}`], from: null,
    to: { kind: 'EASY_WEEK' }, reason, rule: 'progression.easyWeek', auto: false,
  });
}

function setCounts(run, effect, reason) {
  for (const pick of arrayOf(effect?.tracks)) {
    const track = run.plan.prescription.tracks[pick.trackId];
    if (track) changeSets(run, track, pick.sets, reason);
  }
  run.plan.prescription.planState.lastVolumeChange = run.writeAt;
}

// An accepted MOVE, DROP_AND_REDISTRIBUTE, SHORTER_SESSIONS or FEWER_DAYS: the generator lays the plan out again with
// the continuing exercises pinned and the candidate takes its recommended option that passes [PRO 2.12, 2.13].
function generatorOption(run, p, chosen, reason) {
  const result = callGenerator(run, 'restructure', {
    plan: run.plan, profile: run.plan.profile, head: run.head, reason: p.kind, kind: p.kind, option: chosen.id, failing: [],
    pinned: pinnedSlots(run), days: chosen.effect?.days ?? null, trackId: p.scope?.trackId ?? null, runAt: run.runAt, db: run.db,
    rules: run.R, resolution: run.resolution, taxonomy: run.taxonomy,
  });
  const options = generatedOptions(result).filter((o) => o.validatorOk !== false);
  const picked = options.find((o) => o.id === result?.recommended) ?? options[0];
  if (!picked) {
    run.suggestions.push({ code: 'OPTION_BLOCKED', params: { proposalId: p.proposalId, option: chosen.id, blockedBy: 'NO_FITTING_RESTRUCTURE' } });
    return;
  }
  adoptPrescription(run, picked.prescription, reason, `progression.${p.kind.toLowerCase()}`);
}

// ---------------------------------------------------------------------------------------------------------------
// Step 10: the re-fit [PRO 2.22] step 4, only when the profile or an input changed since the head was validated

function refit(run) {
  if (!run.profileChanged && !run.inputsChanged) return;
  const R = run.R;
  const reasonCode = run.profileChanged ? 'PROFILE_CHANGE' : 'INPUT_CHANGE';
  const reasonParams = run.profileChanged ? { fields: run.changedFields } : { rules: R.version, database: run.db.version ?? null };
  const changedTracks = new Map();
  const slotPaths = new Map();
  const done = new Set();
  const grids = gridInputsChanged(run);
  for (const { slot, index, sessionIndex } of activeSlots(run)) {
    if (!slot.managed || !slot.entryId || run.adoptedSlots.has(slot.key) || run.swappedSlots.has(slot.key)) continue;
    const entry = run.entries.get(slot.entryId);
    const track = run.plan.prescription.tracks[slot.trackId];
    if (!entry || !track || track.state === 'RETIRED') continue;
    const before = canonicalJson(slotView(slot));
    const oldExtra = slot.extraRir ?? 0;
    const { cautionIds, extraRir } = cautionsFor(run, entry);
    slot.cautionIds = cautionIds;
    slot.extraRir = extraRir;
    if (slot.restSource === 'plan' && slot.supersetGroup === null) slot.restSeconds = straightRest(run, entry, track, slot.restSeconds);
    if (canonicalJson(slotView(slot)) !== before) {
      slotPaths.set(slot.key, `/sessions/${sessionIndex}/slots/${index}`);
      if (!changedTracks.has(track.trackId)) changedTracks.set(track.trackId, rxView(track));
    }
    if (done.has(track.trackId)) continue;
    done.add(track.trackId);
    const view = rxView(track);
    const was = canonicalJson({ rx: track.rx, base: track.base, grid: track.grid });
    refitTrack(run, track, entry, extraRir, oldExtra, grids);
    if (canonicalJson({ rx: track.rx, base: track.base, grid: track.grid }) !== was && !changedTracks.has(track.trackId)) changedTracks.set(track.trackId, view);
  }
  refitSupersets(run, slotPaths, changedTracks);
  for (const [trackId, before] of changedTracks) {
    const track = run.plan.prescription.tracks[trackId];
    const paths = [...trackPaths(trackId), `/tracks/${trackId}/base`, `/tracks/${trackId}/grid`];
    for (const { slot } of slotsWithSessions(run, trackId)) if (slotPaths.has(slot.key)) paths.push(slotPaths.get(slot.key));
    addItem(run, {
      kind: 'REFIT', scope: trackScope(track), paths: [...new Set(paths)], from: before, to: rxView(track),
      reason: { code: reasonCode, params: reasonParams }, rule: 'progression.refit', auto: true,
    });
  }
}

// One continuing track brought to what the generator would give it under the run's profile and inputs [PRO 2.22]
// step 4: its effort (base and rx) the generator's for its method, category and entry with the conservative, injury and
// health adjustments, the load dropped by the shared relation where the lower bound rose, the grid rebuilt from the
// current equipment answers and default grids, the range clamped to C18 and the track's cap, the load back on the grid
// in the easier direction and `top(L)` recomputed. An adopted load (a track pinned by an app edit this run) keeps its
// grid, range and load, apart from the drop for added reserve, which starts from it.
function refitTrack(run, track, entry, extraRir, oldExtra, grids) {
  const R = run.R;
  const before = { ...track.rx.effort };
  const effort = generatorEffort(run, track, entry, extraRir) ?? constrainedEffort(run, track, entry, {
    rirMin: before.rirMin + extraRir - oldExtra + conservativeDelta(run),
    rirMax: before.rirMax + extraRir - oldExtra + conservativeDelta(run),
  });
  track.base.effort = { ...effort };
  track.rx.effort = { ...effort };
  const k = effort.rirMin - before.rirMin;
  if (k > 0 && track.rx.load !== null && Number.isInteger(track.rx.target)) {
    const D = R.get('strengthModel.epleyDivisor');
    const t = track.rx.target;
    const raw = Math.floor((track.rx.load * (D + t + before.rirMin)) / (D + t + before.rirMin + k));
    track.rx.load = onGridEasier(track, assistedRaw(track, raw, k, before.rirMin, D, t));
  }
  const adopted = run.pinned.has(track.trackId);
  if (!adopted && grids) {
    const grid = gridOfTrack(run, track, entry);
    if (grid !== undefined && canonicalJson(grid) !== canonicalJson(track.grid ?? null)) track.grid = grid;
  }
  const limit = Math.min(track.repsCap, R.get(repClassOf(run, entry) === 'smallIsolation' ? 'loadReps.smallIsolationMaxReps' : 'loadReps.maxReps'));
  if (!adopted && Array.isArray(track.base.repRange) && track.base.repRange[1] > limit) {
    track.base.repRange = [Math.min(track.base.repRange[0], limit), limit];
  }
  if (!adopted && track.rx.load !== null) track.rx.load = onGridEasier(track, track.rx.load);
  track.rx.repRange = shownRange(track, track.rx.load, ctxForTrack(run, track), R);
  clampTarget(track);
  if (adopted) setBackoff(run, track);
  else refreshBackoff(track, R, { entry });
}

// [GEN 2.7] the effort the generator gives a slot of the track's method and category under the run's profile: the
// rules file's RIR for them (linear, top set, carry; double by the pattern's kind: compound, isolation or
// failure-low-risk isolation for non-beginners without a health flag or the reason `minor`, trunk), narrowed by the
// entry's per-goal default, then the conservative, injury and health additions, the heavy-compound minimum and the cap
// at both ends (structure.mjs `prescribeSlot`). Null for a double or duration track whose pattern kind is unknown
// (no taxonomy), which `constrainedEffort` covers.
function generatorEffort(run, track, entry, extraRir, defaultKind = null) {
  const R = run.R;
  const profile = run.plan.profile;
  const beginner = profile.experience?.confirmed === 'beginner';
  const limited = healthLimited(profile);
  const comp = R.get('rx.doubleCompound');
  let rir;
  let strengthMain = false;
  if (track.method === 'linear') {
    const lin = R.get('rx.linear');
    rir = lin.rir;
    strengthMain = arrayOf(track.base?.repRange)[0] === lin.repsStrength;
  } else if (track.method === 'top_backoff') {
    rir = R.get('rx.topBackoff').topRir;
    strengthMain = true;
  } else if (track.method === 'carry') {
    rir = beginner ? comp.rirBeginner : comp.rirOther;
  } else {
    const kind = taxonomyPattern(run, entry.movementPattern)?.kind ?? defaultKind;
    if (kind === null) return null;
    const iso = R.get('rx.doubleIsolation');
    const trunk = R.get('rx.trunk');
    if (kind === 'trunk') rir = beginner ? trunk.rirBeginner : trunk.rirOther;
    else if (kind === 'isolation') rir = beginner ? iso.rirBeginner : entry.failure?.lowRisk === true && !limited ? iso.rirFailureLowRisk : iso.rirOther;
    else rir = beginner ? comp.rirBeginner : comp.rirOther;
  }
  let [lo, hi] = narrowed(rir, entry.coaching?.defaults?.[strengthMain ? 'strength' : 'hypertrophy']?.rir);
  if (profile.conservative?.value === true) {
    lo += R.get('effort.conservativeRirAdd');
    hi += R.get('effort.conservativeRirAdd');
  }
  lo += extraRir;
  hi += extraRir;
  return constrainedEffort(run, track, entry, { rirMin: lo, rirMax: hi }, strengthMain);
}

// C3 and C19 on an effort target: with a health flag or the reason `minor` both ends at least `effort.healthMinRir`; a
// heavy compound (a strength main lift, every linear and top-set track, every `main` entry) at least
// `effort.heavyCompoundMinRir`; a 0 lower bound only on a failure-low-risk entry for a non-beginner without a health
// flag or the reason `minor`; both ends at most `effort.rirCap`, the upper never below the lower.
function constrainedEffort(run, track, entry, effort, strengthMain = false) {
  const R = run.R;
  const profile = run.plan.profile;
  let lo = effort.rirMin;
  let hi = effort.rirMax;
  if (healthLimited(profile)) {
    lo = Math.max(lo, R.get('effort.healthMinRir'));
    hi = Math.max(hi, R.get('effort.healthMinRir'));
  }
  if (strengthMain || track.method === 'linear' || track.method === 'top_backoff' || entry.role === 'main') lo = Math.max(lo, R.get('effort.heavyCompoundMinRir'));
  const zeroAllowed = entry.failure?.lowRisk === true && profile.experience?.confirmed !== 'beginner' && !healthLimited(profile);
  if (lo <= 0 && !zeroAllowed) lo = 1;
  const cap = R.get('effort.rirCap');
  lo = clampInt(lo, 0, cap);
  hi = clampInt(Math.max(hi, lo), lo, cap);
  return { rirMin: lo, rirMax: hi };
}

function conservativeDelta(run) {
  const add = run.R.get('effort.conservativeRirAdd');
  return (run.plan.profile.conservative?.value === true ? add : 0) - (run.base.profile?.conservative?.value === true ? add : 0);
}

function healthLimited(profile) {
  return profile?.health?.flag === true || arrayOf(profile?.conservative?.reasons).includes('minor');
}

function narrowed(range, limits) {
  if (!Array.isArray(limits) || limits.length !== 2) return [range[0], range[1]];
  const lo = Math.max(range[0], limits[0]);
  const hi = Math.min(range[1], limits[1]);
  return lo <= hi ? [lo, hi] : [range[0], range[1]];
}

// The grid inputs changed since the head was validated: the user's equipment grids, or the rules file (which holds the
// default grids).
function gridInputsChanged(run) {
  if (canonicalJson(run.plan.profile.equipment?.grids ?? null) !== canonicalJson(run.base.profile?.equipment?.grids ?? null)) return true;
  const v = run.plan.versions ?? {};
  return v.rules?.version !== run.R.version || (v.rules?.hash ?? null) !== (run.R.hash ?? null);
}

// The track's grid under the current answers and rules (`gridFor` of its load class, DESIGN.md 4.7, with the answer
// for that class only when it is in the track's unit, as the strength module reads it); undefined when its load class
// cannot be told (no taxonomy and no stated class) or the answer is not a grid.
function gridOfTrack(run, track, entry) {
  const loadClass = loadClassOfEntry(run, entry);
  if (loadClass === null) return undefined;
  const answer = run.plan.profile?.equipment?.grids?.[loadClass];
  try {
    return gridFor(loadClass, track.unit, isObject(answer) && answer.unit === track.unit ? { [loadClass]: answer } : null, run.R);
  } catch (error) {
    if (error?.code === 'GRID_INVALID') return undefined;
    throw error;
  }
}

function loadClassOfEntry(run, entry) {
  const type = readSideType(entry.hevy?.type);
  if (type === 'bodyweight_weighted') return 'added_load';
  if (type === 'bodyweight_assisted') return 'assistance';
  if (type === 'reps_only' || type === 'duration') return 'none';
  if (typeof entry.equipment?.loadClass === 'string') return entry.equipment.loadClass;
  if (isObject(run.taxonomy)) return loadClassFor(entry, indexTaxonomy(run.taxonomy)) ?? null;
  return null;
}

// A plan rest of a straight set in its class's `rest.ranges` on Hevy's grid (C16); unchanged when the class is unknown.
function straightRest(run, entry, track, rest) {
  const range = run.R.get('rest.ranges')?.[restClassOf(run, entry, track)];
  if (!Array.isArray(range)) return rest;
  const snapped = snapRest(Math.min(Math.max(rest, range[0]), range[1]), run.R);
  return Math.min(Math.max(snapped, range[0]), range[1]);
}

// The default straight-set rest of the slot's category [GEN 2.7] (the table's default column), snapped to Hevy's grid
// and inside its class's range; the entry's per-goal rest when the category is unknown.
function defaultRest(run, entry, track) {
  const R = run.R;
  const kind = taxonomyPattern(run, entry.movementPattern)?.kind ?? null;
  let rest = null;
  if (track.method === 'linear') {
    const lin = R.get('rx.linear');
    rest = (arrayOf(track.base?.repRange)[0] === lin.repsStrength ? lin.restSec.reps5 : lin.restSec.other)[0];
  } else if (track.method === 'top_backoff') rest = R.get('rx.topBackoff').restSec[0];
  else if (track.method === 'carry' || kind === 'carry') rest = R.get('rx.doubleIsolation').restSec[0];
  else if (kind === 'trunk') rest = R.get('rx.trunk').restSec[0];
  else if (kind === 'isolation') {
    const small = repClassOf(run, entry) === 'smallIsolation' && strings(entry.muscles?.primary).some((m) => SMALL_PRIMARIES.has(m));
    rest = (small ? R.get('rx.doubleSmall') : R.get('rx.doubleIsolation')).restSec[0];
  } else if (kind !== null) rest = R.get('rx.doubleCompound').restSec[0];
  if (rest === null) rest = entry.coaching?.defaults?.hypertrophy?.restSec ?? R.get('rx.doubleCompound').restSec[0];
  return straightRest(run, entry, track, snapRest(rest, R));
}

// [PRO 2.22] step 4 for supersets (C16, C17): an engine-made pair that C17 no longer allows (supersets declined in the
// profile, a pair the user forbade, members that now compete or share a stressed joint region) is split into straight
// sets by the split rule: every member but the last takes its class's plan rest (`restSource` plan, whoever set it),
// the last keeps its round rest and source, then a plan rest is put in its class's range; a pair that stays gets C17's
// rests on its plan rests (0 for the members before the last, at least `superset.minRoundRestSec` for the last).
// Groups are numbered 0, 1, ... in order of appearance again. A pair the user made or kept (an accepted
// SUPERSET_COMPETING or SUPERSET_DECLINED decision for its slots, `forcePair`, or a member adopted in this run) is the
// validator's to ask about.
function refitSupersets(run, slotPaths, changedTracks) {
  const profile = run.plan.profile;
  const minRound = run.R.get('superset.minRoundRestSec');
  activeSessionsOf(run.plan).forEach((session) => {
    const sessionIndex = run.plan.prescription.sessions.indexOf(session);
    const groups = new Map();
    session.slots.forEach((slot) => {
      if (slot.supersetGroup === null || slot.supersetGroup === undefined) return;
      if (!groups.has(slot.supersetGroup)) groups.set(slot.supersetGroup, []);
      groups.get(slot.supersetGroup).push(slot);
    });
    const touched = new Set();
    for (const members of groups.values()) {
      if (members.length < 2 || members.some((m) => !m.managed)) continue;
      const entries = members.map((m) => run.entries.get(m.entryId) ?? null);
      if (userPair(run, session, members, entries)) continue;
      const last = members.at(-1);
      if (pairAllowed(run, profile, entries)) {
        for (const m of members) {
          if (m.restSource !== 'plan') continue;
          const want = m === last ? Math.max(m.restSeconds, minRound) : 0;
          if (m.restSeconds !== want) {
            m.restSeconds = want;
            touched.add(m);
          }
        }
        continue;
      }
      members.forEach((m, i) => {
        m.supersetGroup = null;
        touched.add(m);
        const entry = entries[i];
        const track = run.plan.prescription.tracks[m.trackId];
        if (!entry || !track) return;
        if (m !== last) {
          m.restSeconds = defaultRest(run, entry, track);
          m.restSource = 'plan';
        } else if (m.restSource === 'plan') {
          m.restSeconds = straightRest(run, entry, track, m.restSeconds);
        }
      });
    }
    const order = [];
    for (const slot of session.slots) if (slot.supersetGroup !== null && slot.supersetGroup !== undefined && !order.includes(slot.supersetGroup)) order.push(slot.supersetGroup);
    for (const slot of session.slots) {
      if (slot.supersetGroup === null || slot.supersetGroup === undefined) continue;
      const n = order.indexOf(slot.supersetGroup);
      if (n !== slot.supersetGroup) {
        slot.supersetGroup = n;
        touched.add(slot);
      }
    }
    session.slots.forEach((slot, index) => {
      if (!touched.has(slot)) return;
      slotPaths.set(slot.key, `/sessions/${sessionIndex}/slots/${index}`);
      const track = run.plan.prescription.tracks[slot.trackId];
      if (track && !changedTracks.has(track.trackId)) changedTracks.set(track.trackId, rxView(track));
    });
  });
}

// C17's tests for a pair (DESIGN.md section 9, R-06-030): supersets not declined, the pair not forbidden, no primary
// muscle of one a primary or secondary muscle of another, and no joint region above `superset.maxSharedJointStress` in
// two members.
function pairAllowed(run, profile, entries) {
  if (profile.supersets === 'no') return false;
  if (entries.some((e) => e === null)) return true;
  const ids = entries.map((e) => e.id);
  const forbidden = arrayOf(profile.overrides?.forbidPair).some((pair) => Array.isArray(pair) && pair.every((id) => ids.includes(id)));
  if (forbidden) return false;
  const maxShared = run.R.get('superset.maxSharedJointStress');
  for (let i = 0; i < entries.length; i += 1) {
    for (let j = 0; j < entries.length; j += 1) {
      if (i === j) continue;
      const a = entries[i];
      const b = entries[j];
      const trained = new Set([...strings(b.muscles?.primary), ...strings(b.muscles?.secondary)]);
      if (strings(a.muscles?.primary).some((m) => trained.has(m))) return false;
      if (i < j && Object.keys(a.joints ?? {}).some((r) => (a.joints[r] ?? 0) > maxShared && (b.joints?.[r] ?? 0) > maxShared)) return false;
    }
  }
  return true;
}

function userPair(run, session, members, entries) {
  const keys = members.map((m) => m.key);
  const scope = { session: session.key, slots: keys };
  if (accepted(run.plan.profile, 'SUPERSET_COMPETING', scope) || accepted(run.plan.profile, 'SUPERSET_DECLINED', scope)) return true;
  const ids = entries.filter(Boolean).map((e) => e.id);
  if (arrayOf(run.plan.profile.overrides?.forcePair).some((pair) => Array.isArray(pair) && pair.length > 0 && pair.every((id) => ids.includes(id)))) return true;
  if (members.some((m) => run.adoptedSlots.has(m.key))) return true;
  return arrayOf(run.rebased.adopted).some((a) => keys.includes(a?.scope?.slot ?? a?.scope?.slotKey));
}

function slotView(slot) {
  return { c: slot.cautionIds, e: slot.extraRir, r: slot.restSeconds, s: slot.restSource, g: slot.supersetGroup };
}

// [PRO 2.22] step 4 for assisted work: more reserve means more assistance, so the drop runs on the effective load.
function assistedRaw(track, raw, k, rirOld, D, t) {
  if (readSideType(track.templateType) !== 'bodyweight_assisted' || !Number.isFinite(track.bodyweight)) return raw;
  const effective = track.bodyweight - track.rx.load;
  const scaled = Math.floor((effective * (D + t + rirOld)) / (D + t + rirOld + k));
  return track.bodyweight - scaled;
}

function cautionsFor(run, entry) {
  const R = run.R;
  const injuries = arrayOf(run.plan.profile.injuries);
  const extra = R.get('effort.injuryExtraRir');
  const cautionIds = [];
  let extraRir = 0;
  for (const injury of injuries) {
    const stress = entry.joints?.[injury.region] ?? 0;
    if (stress <= 0) continue;
    const caution = arrayOf(entry.cautions).find((c) => c?.region === injury.region);
    if (caution && (stress >= 2 || stress === 1) && !cautionIds.includes(caution.id)) cautionIds.push(caution.id);
    if (stress >= extra.atStress) extraRir = extra.add;
  }
  return { cautionIds, extraRir };
}

// ---------------------------------------------------------------------------------------------------------------
// The candidate: plan state, kind, header and the no-silent-change check [PRO 2.17]

function finish(run) {
  const p = run.plan.prescription;
  const R = run.R;
  for (const track of Object.values(p.tracks)) {
    if (track.state === 'RETIRED') continue;
    clampTarget(track);
    setBackoff(run, track);
  }
  syncStoredProposals(run);
  const shown = shownProposals(run);
  const easy = Object.values(p.overlays).some((o) => o.kind === 'EASY_WEEK' && o.scope === 'plan');
  const reentry = Object.values(p.tracks).some((t) => t.state !== 'RETIRED' && t.ceiling !== null && t.reentryAt !== null);
  p.planState.state = easy ? 'EASY_WEEK' : reentry ? 'REENTRY' : 'ACTIVE';
  p.tracks = sortedObject(p.tracks);
  p.overlays = sortedObject(p.overlays);
  run.plan.runtime.proposals = sortedObject(run.plan.runtime.proposals);
  // [PRO 2.17] the diff runs between the parent's (the head's) prescription and the candidate's, so a change the
  // sync's rebase made is explained by its ADOPTED_EDIT item or rejected (E17).
  const adopted = run.changelog.filter((c) => c.kind === 'ADOPTED_EDIT');
  const uncovered = [...new Set([
    ...uncoveredPrescriptionPaths(run.head.prescription, run.base.prescription, adopted),
    ...uncoveredPrescriptionPaths(run.head.prescription, p, run.changelog),
  ])].sort();
  if (uncovered.length > 0) {
    fail('SILENT_CHANGE', 'Recalculation changed the plan in a way its changelog does not explain; nothing was saved.', { paths: uncovered });
  }
  const changed = canonicalJson(p) !== canonicalJson(run.head.prescription)
    || canonicalJson(run.plan.profile) !== canonicalJson(run.base.profile)
    || canonicalJson(run.plan.runtime.proposals) !== canonicalJson(run.base.runtime?.proposals ?? {})
    || canonicalJson(run.plan.runtime.snoozes) !== canonicalJson(run.base.runtime?.snoozes ?? {})
    || canonicalJson(run.plan.runtime.questions) !== canonicalJson(run.base.runtime?.questions ?? {})
    || run.consumed > 0
    || run.changelog.length > 0;
  if (!changed) {
    return { plan: structuredClone(run.base), changelog: [], proposals: shown, questions: run.questions, suggestions: run.suggestions, kind: 'none' };
  }
  const kind = renderedView(run.head, run) !== renderedView(run.plan, run) ? 'prescription' : 'state';
  const head = run.head.header ?? {};
  run.plan.header = {
    version: run.version,
    parentVersion: head.version ?? null,
    kind,
    source: 'recalc',
    rollbackOf: null,
    createdAt: run.writeAt,
    appliedAt: null,
    contentHash: contentHash(p),
    parentHash: head.contentHash ?? null,
    engineVersion: ENGINE_VERSION,
    noteVersion: kind === 'prescription' ? run.version : (head.noteVersion ?? head.version ?? run.version),
    verification: 'not_written',
  };
  run.plan.versions = {
    ...(run.plan.versions ?? {}),
    rules: { version: R.version, hash: R.hash },
    ...(run.db.version !== undefined && run.db.version !== null ? { database: { version: run.db.version, hash: run.db.hash ?? null } } : {}),
  };
  run.plan.runtime.runCounter = run.runCounter;
  run.plan.changelog = run.changelog;
  return { plan: run.plan, changelog: run.changelog, proposals: shown, questions: run.questions, suggestions: run.suggestions, kind };
}

// Stores every proposal of this run with its status: open and declined proposals are kept (a decline sticks), accepted
// and withdrawn ones leave the store; an open track proposal whose track no longer waits on it is withdrawn. A proposal
// already stored open keeps its `openedIn` ("the version that opened it"), and the stored copy when the re-offer
// changes nothing the user decides on, so a check-in that changes nothing is nothing new [PRO 2.22]. An open REENTRY
// is computed again in every run from the gaps, so only its decline is stored [PRO 2.15].
function syncStoredProposals(run) {
  const stored = run.plan.runtime.proposals;
  for (const [id, p] of run.runProposals) {
    const old = stored[id];
    if (p.status === 'accepted' || p.status === 'withdrawn') {
      delete stored[id];
      continue;
    }
    if (old?.status === 'declined' && p.status !== 'declined') continue;
    if (p.kind === 'REENTRY' && p.status === 'open') continue;
    if (old?.status === 'open' && p.status === 'open' && canonicalJson(decisionView(old)) === canonicalJson(decisionView(p))) continue;
    stored[id] = old ? { ...p, openedIn: old.openedIn } : p;
  }
  for (const [id, p] of Object.entries(stored)) if (p?.kind === 'REENTRY' && p.status === 'open') delete stored[id];
  for (const [id, p] of Object.entries(stored)) {
    if (p.status !== 'open' || !p.scope?.trackId || !TRACK_PROPOSAL_KINDS.has(p.kind) && p.kind !== 'PAIN') continue;
    const track = run.plan.prescription.tracks[p.scope.trackId];
    if (!track || track.pending !== id) delete stored[id];
  }
  for (const id of Object.keys(stored)) {
    const status = stored[id].status;
    if (status !== 'open' && status !== 'declined') delete stored[id];
  }
}

// What the user decides on: a re-offered proposal that differs only in its reason's wording parameters (a pain
// report "same" after "new") or the version it is shown in is the one already stored.
function decisionView(p) {
  return { kind: p.kind, scope: p.scope, trigger: p.trigger, options: p.options, recommended: p.recommended };
}

// The proposals shown this run [PRO 2.12, 2.13] "Budgets": every PAIN, REENTRY, SAFETY_SWAP and PROFILE_RESTRUCTURE;
// at most `maxTrackPerRun` other track proposals (STALLs opened this run wait while a plan easy week is offered); at
// most `maxPlanPerRun` plan proposals.
function shownProposals(run) {
  const prop = run.R.get('progression.proposals');
  const all = new Map();
  for (const p of Object.values(run.plan.runtime.proposals)) if (p.status === 'open') all.set(p.proposalId, p);
  for (const [id, p] of run.runProposals) if (p.status === 'open' || ALWAYS_SHOWN.includes(p.kind)) all.set(id, p);
  const list = [...all.values()];
  const always = list.filter((p) => ALWAYS_SHOWN.includes(p.kind));
  const planEasy = (run.planProposals ?? []).some((p) => p.kind === 'EASY_WEEK');
  const track = list
    .filter((p) => TRACK_PROPOSAL_KINDS.has(p.kind))
    .filter((p) => !(planEasy && p.kind === 'STALL' && p.openedIn === run.version))
    .sort(compareTrackProposals)
    .slice(0, prop.maxTrackPerRun);
  const plan = list.filter((p) => PLAN_PROPOSAL_KINDS.has(p.kind)).sort((a, b) => planPriority(a) - planPriority(b) || cmp(a.proposalId, b.proposalId)).slice(0, prop.maxPlanPerRun);
  return [...always.sort((a, b) => cmp(a.kind, b.kind) || cmp(a.proposalId, b.proposalId)), ...track, ...plan];
}

function uncoveredPrescriptionPaths(before, after, changelog) {
  const diffs = [];
  const walk = (a, b, at) => {
    if (canonicalJson(a ?? null) === canonicalJson(b ?? null)) return;
    const objects = a !== null && b !== null && typeof a === 'object' && typeof b === 'object' && Array.isArray(a) === Array.isArray(b);
    if (!objects) {
      diffs.push(at);
      return;
    }
    for (const k of new Set([...Object.keys(a), ...Object.keys(b)])) walk(a[k], b[k], `${at}/${k}`);
  };
  const ids = new Set([...Object.keys(before.tracks ?? {}), ...Object.keys(after.tracks ?? {})]);
  for (const id of ids) walk(before.tracks?.[id]?.rx, after.tracks?.[id]?.rx, `/tracks/${id}/rx`);
  walk(before.sessions, after.sessions, '/sessions');
  walk(before.overlays, after.overlays, '/overlays');
  const covered = (path) => changelog.some((item) => item.paths.some((q) => path === q || path.startsWith(`${q}/`)));
  return diffs.filter((path) => !covered(path));
}

// What reaches Hevy: per active session its exercises, rests, supersets, notes inputs and each track's rendered
// prescription (base plus overlays, the target excluded: routines carry ranges, never targets).
function renderedView(plan, run) {
  const p = plan.prescription;
  const overlays = Object.values(p.overlays ?? {});
  const sessions = p.sessions.filter((s) => s.status === 'active').map((s) => ({
    key: s.key,
    title: s.title,
    lines: s.userRoutineLines,
    slots: s.slots.map((slot) => {
      const track = p.tracks[slot.trackId];
      let rendered = null;
      if (track && slot.managed) {
        const r = renderTrack(track, overlays, run.R, { entry: run.entries.get(track.entryId) ?? null });
        rendered = {
          load: r.load, sets: r.sets, repRange: r.repRange, effort: r.effort, topSet: r.topSet?.repRange ?? null,
          backoff: r.backoff ? { sets: r.backoff.sets, repRange: r.backoff.repRange, load: r.backoff.load } : null,
          durationSec: r.durationSec, distanceM: r.distanceM, base: r.base ?? null, next: r.next, lighter: r.lighter,
        };
      }
      return {
        key: slot.key, templateId: slot.templateId, managed: slot.managed, noteMode: slot.noteMode, warmups: slot.warmups,
        rest: slot.restSeconds, superset: slot.supersetGroup, cautions: slot.cautionIds, alternatives: slot.alternatives, rendered,
      };
    }),
  }));
  return canonicalJson(sessions);
}

// ---------------------------------------------------------------------------------------------------------------
// Swaps and drops of slots

function swapSlot(run, session, slot, entry, reason, rule, auto) {
  if (!entry) return;
  const R = run.R;
  const profile = run.plan.profile;
  const p = run.plan.prescription;
  const oldTrack = p.tracks[slot.trackId] ?? null;
  const rx = prescribeSwapIn(run, entry, oldTrack);
  const newKey = nextSlotKey(session);
  const type = readSideType(entry.hevy?.type);
  const shareKey = oldTrack ? `${oldTrack.trackId}>${entry.id}` : null;
  let trackId = shareKey !== null ? (run.swapTracks.get(shareKey) ?? null) : null;
  if (trackId !== null && p.tracks[trackId]) {
    p.tracks[trackId].slots = [...new Set([...strings(p.tracks[trackId].slots), newKey])];
  } else {
    trackId = nextTrackId(p, entry.hevy?.templateId ?? entry.id);
    const unit = unitFor(profile, entry);
    p.tracks[trackId] = createTrack({
      trackId, slots: [newKey], rx: rx.rx, start: startFor(run, entry, rx, newKey), grid: gridForEntry(run, entry, unit), entry, unit,
      method: rx.method, version: run.version, repClass: repClassOf(run, entry),
      bodyweightC: BODYWEIGHT_TYPES.has(type) ? bodyweightC(profile, unit, R) : null, lowerBody: lowerBodyOf(run, entry), loadSetAt: run.writeAt,
    }, R);
    if (shareKey !== null) run.swapTracks.set(shareKey, trackId);
  }
  const inPair = slot.supersetGroup !== null && slot.supersetGroup !== undefined;
  const { cautionIds, extraRir } = cautionsFor(run, entry);
  const newSlot = {
    ...structuredClone(slot),
    key: newKey,
    entryId: entry.id,
    templateId: entry.hevy?.templateId ?? slot.templateId,
    templateType: type,
    trackId,
    managed: true,
    noteMode: 'generated',
    scheme: rx.method,
    warmups: [],
    restSeconds: inPair ? slot.restSeconds : (rx.restSeconds ?? slot.restSeconds),
    restSource: 'plan',
    cautionIds,
    extraRir,
    alternatives: strings(slot.alternatives).filter((id) => id !== entry.id && id !== slot.entryId),
    because: auto ? 'safety_swap' : 'swap',
    clearedRegions: [],
  };
  const index = session.slots.indexOf(slot);
  session.slots[index] = newSlot;
  run.swappedSlots.add(newKey);
  if (oldTrack) retireIfUnused(run, oldTrack, slot.key);
  addItem(run, {
    kind: 'SWAP', scope: { session: session.key, slot: slot.key, newSlot: newKey, trackId },
    paths: ['/sessions', `/tracks/${trackId}`, ...(oldTrack ? [`/tracks/${oldTrack.trackId}`] : [])],
    from: { entryId: slot.entryId, templateId: slot.templateId }, to: { entryId: entry.id, templateId: newSlot.templateId },
    reason, rule, auto,
  });
}

function dropSlot(run, session, slot, reason, rule, auto) {
  const p = run.plan.prescription;
  const index = session.slots.indexOf(slot);
  if (index < 0) return;
  session.slots.splice(index, 1);
  session.agreedCount = Math.max(1, session.slots.filter((s) => s.managed).length);
  const track = p.tracks[slot.trackId];
  if (track) retireIfUnused(run, track, slot.key);
  addItem(run, {
    kind: 'RETIRED', scope: { session: session.key, slot: slot.key, trackId: slot.trackId }, paths: ['/sessions', `/tracks/${slot.trackId}`],
    from: { entryId: slot.entryId }, to: null, reason, rule, auto,
  });
}

function retireIfUnused(run, track, slotKey) {
  track.slots = strings(track.slots).filter((k) => k !== slotKey);
  const stillUsed = run.plan.prescription.sessions.some((s) => s.status === 'active' && s.slots.some((x) => x.trackId === track.trackId));
  if (stillUsed) return;
  withdrawStored(run, track.pending);
  track.pending = null;
  setState(run, track, 'RETIRED');
}

// A swapped-in exercise's prescription for its slot [GEN 2.7] (structure.mjs `prescribeSlot`, which needs the
// generator's whole input): the method shared with the generator; the rules file's range for the method and category
// (linear `[R, R]`, the top set and its back-off, compound, isolation, small isolation, trunk, duration, carry),
// narrowed by the entry's per-goal default and kept inside C18; the effort of `generatorEffort`; the category's default
// rest on Hevy's grid inside its class's range; and the replaced track's working sets, a top set's back-off sets
// included and converted between methods by that total (the slot's volume stays).
function prescribeSwapIn(run, entry, oldTrack) {
  const R = run.R;
  const profile = run.plan.profile;
  const level = profile.experience?.confirmed ?? 'intermediate';
  const beginner = level === 'beginner';
  const goals = strings(profile.goals);
  const type = readSideType(entry.hevy?.type);
  const method = methodFor({ level, goals, entry, perf: null, strengthMain: false, templateType: type }, R);
  const kind = taxonomyPattern(run, entry.movementPattern)?.kind ?? 'compound';
  const small = repClassOf(run, entry) === 'smallIsolation' && strings(entry.muscles?.primary).some((m) => SMALL_PRIMARIES.has(m));
  const lin = R.get('rx.linear');
  const linearReps = goals.includes('strength') ? lin.repsStrength : lin.repsOther;
  const strengthMain = method === 'top_backoff' || (method === 'linear' && linearReps === lin.repsStrength);
  const defaults = entry.coaching?.defaults?.[strengthMain ? 'strength' : 'hypertrophy'];
  const setsMax = R.get('sets.max')[beginner ? 'beginner' : 'other'];
  const total = Math.min(setsMax, Math.max(R.get('sets.min'), oldTrack ? workingSets(oldTrack) : R.get('sets.min')));
  const rx = { sets: total, repRange: null, target: null, effort: null, topSet: null, backoff: null };
  if (method === 'linear') {
    rx.repRange = [linearReps, linearReps];
  } else if (method === 'top_backoff') {
    const tb = R.get('rx.topBackoff');
    rx.sets = 1;
    rx.repRange = narrowed(tb.top, defaults?.repRange);
    rx.topSet = { repRange: [...rx.repRange], target: rx.repRange[0] };
    rx.backoff = { sets: Math.max(1, total - 1), repRange: narrowed(tb.backoff, defaults?.repRange), load: null };
  } else if (method === 'duration') {
    const trunk = R.get('rx.trunk');
    rx.durationSec = Math.min(entry.durationCapSec ?? trunk.seconds[0], trunk.seconds[0]);
  } else if (method === 'carry') {
    const carry = R.get('progression.carry');
    if (type === 'weight_duration') rx.durationSec = Math.max(carry.durationStepSec, Math.floor((entry.durationCapSec ?? 60) / 2 / carry.durationStepSec) * carry.durationStepSec);
    else rx.distanceM = Math.max(carry.distanceStepM, Math.floor((entry.distanceCapM ?? 40) / 2 / carry.distanceStepM) * carry.distanceStepM);
  } else {
    let range = beginner ? R.get('rx.doubleCompound').beginner : R.get('rx.doubleCompound').other;
    if (kind === 'trunk') range = R.get('rx.trunk').reps;
    else if (small) range = R.get('rx.doubleSmall').reps;
    else if (kind === 'isolation') range = R.get('rx.doubleIsolation').reps;
    rx.repRange = narrowed(range, defaults?.repRange);
  }
  const limit = Math.min(entry.repsCap ?? R.get('loadReps.maxReps'), R.get(repClassOf(run, entry) === 'smallIsolation' ? 'loadReps.smallIsolationMaxReps' : 'loadReps.maxReps'));
  if (Array.isArray(rx.repRange)) {
    rx.repRange = [Math.min(rx.repRange[0], limit), Math.min(rx.repRange[1], limit)];
    rx.target = rx.repRange[0];
  }
  const shape = { method, base: { repRange: rx.repRange }, rx: { effort: { rirMin: 1, rirMax: 2 } } };
  rx.effort = generatorEffort(run, shape, entry, cautionsFor(run, entry).extraRir, 'compound');
  return { method, rx, restSeconds: defaultRest(run, entry, shape) };
}

function startFor(run, entry, rx, key) {
  const s = run.x.strength;
  if (!isObject(s) || !isObject(s.cache)) return null;
  const prescription = {
    key,
    templateId: entry.hevy?.templateId,
    entryId: entry.id,
    sets: rx.rx.sets,
    repRange: Array.isArray(rx.rx.repRange) ? rx.rx.repRange : null,
    rir: rx.rx.effort ? [rx.rx.effort.rirMin, rx.rx.effort.rirMax] : null,
    durationSeconds: rx.rx.durationSec ?? null,
    distanceMeters: rx.rx.distanceM ?? null,
  };
  const input = buildStrengthInput({
    asOf: isoDay(dayOf(run.runAt)), account: s.account ?? null, profile: run.plan.profile, cache: s.cache,
    bodyWeights: s.bodyWeights ?? null, catalog: s.catalog ?? null, resolution: run.resolution, db: run.db, prescriptions: [prescription],
    taxonomy: run.taxonomy, rules: run.R, history: s.history ?? null, links: s.links ?? null, overrides: s.overrides ?? undefined,
  });
  return startingLoads(input, run.R)[0] ?? null;
}

function gridForEntry(run, entry, unit) {
  const type = readSideType(entry.hevy?.type);
  let loadClass = entry.equipment?.loadClass ?? null;
  if (type === 'bodyweight_weighted') loadClass = 'added_load';
  else if (type === 'bodyweight_assisted') loadClass = 'assistance';
  else if (type === 'reps_only' || type === 'duration') loadClass = 'none';
  if (loadClass === null) loadClass = taxonomyLoadClass(run, entry.equipment?.class) ?? loadClassOfHevyEquipment(entry.hevy?.snapshot?.equipment);
  return gridFor(loadClass, unit, run.plan.profile?.equipment?.grids ?? null, run.R);
}

// ---------------------------------------------------------------------------------------------------------------
// Ranking, set-count and option inputs for decide

function swapOptions(run, track, entry) {
  if (!entry) return undefined;
  const session = sessionsOfTrack(run, track.trackId)[0]?.session;
  if (!session) return undefined;
  const pick = (test, preferFiner) => {
    const list = arrayOf(entry.swaps)
      .filter((s) => typeof s?.entryId === 'string' && test(strings(s.reasons)))
      .map((s) => run.entries.get(s.entryId))
      .filter((e) => e && e.status !== 'retired' && !session.slots.some((x) => x.entryId === e.id) && poolFailure(run, e) === null);
    if (preferFiner) list.sort((a, b) => stepOf(a, track.unit) - stepOf(b, track.unit));
    const e = list[0];
    return e ? { entryId: e.id, templateId: e.hevy?.templateId ?? null } : null;
  };
  const finer = pick((r) => r.includes('same_stimulus_other_equipment') || r.includes('joint_friendlier'), true);
  return {
    same: pick((r) => r.includes('same_stimulus_other_equipment'), true),
    finer: finer && stepOf(run.entries.get(finer.entryId), track.unit) < stepOf(entry, track.unit) ? finer : null,
    harder: pick((r) => r.includes('harder'), false),
    easier: pick((r) => r.includes('easier'), false),
  };
}

function stepOf(entry, unit) {
  const v = entry?.smallestStep?.[unit === 'lb' ? 'lb' : 'kg'];
  return Number.isFinite(v) ? v : Infinity;
}

function rankingInputs(run, track, entry) {
  const tracks = activeTracks(run);
  const stalled = tracks.filter((t) => t.state === 'STALLED').length;
  const first = Object.values(run.plan.runtime.exposures).filter((x) => x.trackId === track.trackId).map((x) => parseInstant(x.startTime)).filter(Number.isFinite);
  const earliest = first.length > 0 ? Math.min(...first) : NaN;
  return {
    stalledShare: tracks.length > 0 ? stalled / tracks.length : null,
    volumeLow: volumeLow(run, entry),
    trackAgeWeeks: Number.isFinite(earliest) ? (run.runAtMs - earliest) / (7 * MS_PER_DAY) : null,
    easyWeekAllowed: !easyWeekActive(run) && !easyWeekRecent(run),
  };
}

// The primary muscle's weekly fractional sets against its band [PRO 2.12] rule 4 (`stallRanking.lowVolumePosition`),
// counted through the shared volume module; false when they cannot be counted.
function volumeLow(run, entry) {
  const muscle = strings(entry?.muscles?.primary)[0];
  if (!muscle) return false;
  const v = volumeOf(run, run.plan);
  const band = bandLimits(run, run.plan.profile, muscle);
  if (v === null || band === null || !Object.hasOwn(v.report.muscles, muscle)) return false;
  const half = halfSets(v.report, muscle) / v.report.D;
  const position = (half - band.floorHalf) / Math.max(1, band.ceilingHalf - band.floorHalf);
  return position < run.R.get('progression.stallRanking').lowVolumePosition;
}

// [PRO 2.12] SKIP: DROP only while volume and balance still pass without the track (no check of C7, C8, C10, C11 or
// C12 fails that does not already fail); otherwise DROP_AND_REDISTRIBUTE. Unknown without the taxonomy.
function dropKeepsFloor(run, track) {
  const now = volumeChecks(run, run.plan);
  const after = volumeChecks(run, run.plan, { drop: new Set([track.trackId]) });
  if (now === null || after === null) return false;
  const had = new Set(now.map(failureKey));
  return after.every((f) => had.has(failureKey(f)));
}

// Whether a muscle's weekly half-sets stay at or below its band ceiling after a set-count change [PRO 2.13] VOLUME_UP
// ("only where weekly sets stay within the band"), an accepted VOLUME_ABOVE_CEILING notwithstanding.
function withinCeiling(run, muscle, add) {
  const v = volumeOf(run, run.plan, { add });
  const band = bandLimits(run, run.plan.profile, muscle);
  if (v === null || band === null || !Object.hasOwn(v.report.muscles, muscle)) return false;
  return halfSets(v.report, muscle) <= band.ceilingHalf * v.report.D;
}

// The checks of a set-count change on tracks (`add`: track id to a set delta per slot) that `volumeChecks` would add:
// none when the change keeps every muscle within the checks it passes now [PRO 2.13] VOLUME_UP, the fewer-sets
// alternative. Null without the taxonomy.
function newVolumeFailures(run, add) {
  const now = volumeChecks(run, run.plan);
  const after = volumeChecks(run, run.plan, { add });
  if (now === null || after === null) return null;
  const had = new Set(now.map(failureKey));
  return after.filter((f) => !had.has(failureKey(f)));
}

function setCountBlock(run, track, add) {
  const cap = sessionCap(run.plan.profile);
  if (!Number.isFinite(cap) || cap <= 0) return null;
  const budget = budgetSec(cap, run.R);
  for (const { session } of sessionsOfTrack(run, track.trackId)) {
    const sec = timedSec(run, session, { trackId: track.trackId, add });
    if (sec !== null && sec > budget) return 'TIME_CAP';
  }
  return null;
}

// The session estimate of the shared time model (DESIGN.md 8.3) on the base ranges; null when it cannot be timed.
function timedSec(run, session, change = null) {
  const exercises = [];
  for (const slot of session.slots) {
    const track = run.plan.prescription.tracks[slot.trackId];
    if (!track) continue;
    const entry = run.entries.get(slot.entryId);
    const extra = change && change.trackId === track.trackId ? change.add : 0;
    const top = track.method === 'top_backoff' && track.rx.backoff;
    exercises.push({
      setup: entry?.setup ?? 'medium',
      unilateral: entry?.unilateral === true,
      workingSets: (top ? 1 + track.rx.backoff.sets : track.rx.sets) + extra,
      warmupSets: arrayOf(slot.warmups).length,
      repRange: Array.isArray(track.base?.repRange) ? track.base.repRange : null,
      backoff: top ? { repRange: track.rx.backoff.repRange } : null,
      durationSec: Number.isInteger(track.rx.durationSec) ? track.rx.durationSec : null,
      distanceM: Number.isInteger(track.rx.distanceM) ? track.rx.distanceM : null,
      restSeconds: slot.restSeconds,
      supersetGroup: slot.supersetGroup,
    });
  }
  try {
    return sessionSec({ key: session.key, exercises }, run.R);
  } catch (error) {
    if (error?.code === 'INPUT_INVALID' || error?.code === 'RULES_INVALID') return null;
    throw error;
  }
}

function workoutTimes(run, track) {
  const id = track.counters?.noProgressSince;
  if (typeof id !== 'string') return {};
  const fromLedger = run.plan.runtime.ledger?.[id]?.startTime;
  if (typeof fromLedger === 'string') return { [id]: fromLedger };
  const exposure = Object.values(run.plan.runtime.exposures).find((x) => x.workoutId === id);
  return exposure ? { [id]: exposure.startTime } : {};
}

function compactEntry(entry) {
  return {
    id: entry.id,
    durationCapSec: entry.durationCapSec ?? null,
    distanceCapM: entry.distanceCapM ?? null,
    coaching: {
      rangeAlternatives: arrayOf(entry.coaching?.rangeAlternatives),
      defaults: entry.coaching?.defaults ?? null,
    },
  };
}

function ctxForTrack(run, track) {
  return { repClass: repClassOf(run, run.entries.get(track.entryId) ?? null), bodyweightC: track.bodyweight ?? null };
}

// ---------------------------------------------------------------------------------------------------------------
// The taxonomy, when given: rep class (6a), rest class (rest.ranges) and pattern side

function taxonomyPattern(run, id) {
  const t = run.taxonomy;
  if (!t || typeof id !== 'string') return null;
  if (typeof t.pattern === 'function') return t.pattern(id) ?? null;
  return arrayOf(t.patterns).find((p) => p?.id === id) ?? null;
}

function taxonomyMuscle(run, id) {
  const t = run.taxonomy;
  if (!t || typeof id !== 'string') return null;
  if (typeof t.muscle === 'function') return t.muscle(id) ?? null;
  return arrayOf(t.muscles).find((m) => m?.id === id) ?? null;
}

function taxonomyLoadClass(run, cls) {
  const t = run.taxonomy;
  if (!t || typeof cls !== 'string') return null;
  const found = arrayOf(t.equipmentClasses).find((c) => c?.id === cls);
  return typeof found?.defaultLoadClass === 'string' ? found.defaultLoadClass : null;
}

function repClassOf(run, entry) {
  if (!entry) return null;
  const pattern = taxonomyPattern(run, entry.movementPattern);
  if (!pattern) return null;
  if (pattern.kind !== 'isolation' && pattern.kind !== 'trunk') return 'compound';
  const small = strings(entry.muscles?.primary).every((m) => taxonomyMuscle(run, m)?.volumeTier === 'small');
  return small ? 'smallIsolation' : 'isolation';
}

function restClassOf(run, entry, track) {
  const pattern = taxonomyPattern(run, entry.movementPattern);
  if (!pattern) return null;
  if (track.method === 'top_backoff') return 'heavyStrength';
  return pattern.kind === 'isolation' || pattern.kind === 'trunk' ? 'isolation' : 'compound';
}

function lowerBodyOf(run, entry) {
  const pattern = taxonomyPattern(run, entry?.movementPattern);
  return pattern ? LOWER_SIDES.has(pattern.side) : null;
}

// ---------------------------------------------------------------------------------------------------------------
// Small helpers

function addItem(run, item) {
  run.changelog.push({
    id: `c${run.changelog.length + 1}`,
    kind: item.kind,
    scope: item.scope ?? {},
    paths: item.paths ?? [],
    from: item.from ?? null,
    to: item.to ?? null,
    reason: { code: item.reason.code, params: item.reason.params ?? {} },
    rule: item.rule,
    auto: item.auto === true,
  });
}

function addQuestion(run, q) {
  if (!run.questions.some((x) => x.questionId === q.questionId)) run.questions.push(q);
  run.plan.runtime.questions[q.questionId] = q;
}

function withdrawStored(run, id, kind = null) {
  if (typeof id !== 'string') return;
  const stored = run.plan.runtime.proposals[id];
  if (stored && (kind === null || stored.kind === kind)) stored.status = 'withdrawn';
  const inRun = run.runProposals.get(id);
  if (inRun && (kind === null || inRun.kind === kind)) inRun.status = 'withdrawn';
}

function storedOpen(run) {
  return Object.values(run.plan.runtime.proposals ?? {}).filter((p) => p?.status === 'open').sort((a, b) => cmp(a.proposalId, b.proposalId));
}

function resolveTrack(run, track) {
  if (track.pending !== null) withdrawStored(run, track.pending);
  track.pending = null;
  if (track.state === 'STALLED' || track.state === 'SKIP_REVIEW') setState(run, track, 'PROGRESSING');
}

function clearReductions(track) {
  track.counters.loadDowns = arrayOf(track.counters.loadDowns).filter((e) => e?.kind !== 'LOAD_DOWN' && e?.kind !== 'LINEAR_RESET');
}

function setState(run, track, state) {
  if (track.state === state) return;
  track.state = state;
  track.stateSince = run.version;
}

function setLoTarget(track) {
  const lo = Array.isArray(track.base?.repRange) ? track.base.repRange[0] : null;
  if (lo === null) return;
  track.rx.target = lo;
  if (isObject(track.rx.topSet)) track.rx.topSet.target = lo;
}

function clampTarget(track) {
  const range = track.rx.repRange;
  if (!Array.isArray(range)) return;
  const t = Number.isInteger(track.rx.target) ? track.rx.target : range[0];
  track.rx.target = Math.min(Math.max(t, range[0]), range[1]);
  if (isObject(track.rx.topSet)) track.rx.topSet.target = track.rx.target;
}

// [PRO 2.9] the back-off load follows the top set: computed again once this run has moved the top set away from the
// track the run started from, so a back-off load the user set in the app stays until then.
function setBackoff(run, track) {
  refreshBackoff(track, run.R, { entry: run.entries.get(track.entryId) ?? null, before: run.base.prescription?.tracks?.[track.trackId] ?? null });
}

function rxView(track) {
  return structuredClone(track.rx);
}

function trackScope(track) {
  return { trackId: track.trackId, slots: [...strings(track.slots)] };
}

function trackPaths(trackId) {
  return [`/tracks/${trackId}/rx`];
}

function withoutBasis(params) {
  const rest = isObject(params) ? { ...params } : {};
  delete rest.basis;
  return rest;
}

function activeSlots(run) {
  const out = [];
  run.plan.prescription.sessions.forEach((session, sessionIndex) => {
    if (session.status !== 'active') return;
    session.slots.forEach((slot, index) => out.push({ session, slot, index, sessionIndex }));
  });
  return out;
}

function activeTracks(run) {
  const referenced = new Set(activeSlots(run).map(({ slot }) => slot.trackId));
  return Object.values(run.plan.prescription.tracks)
    .filter((t) => t.state !== 'RETIRED' && referenced.has(t.trackId))
    .sort((a, b) => cmp(a.trackId, b.trackId));
}

function slotsOfTrack(run, trackId) {
  return activeSlots(run).filter(({ slot }) => slot.trackId === trackId).map(({ slot }) => slot);
}

function sessionsOfTrack(run, trackId) {
  const seen = new Set();
  const out = [];
  for (const { session, slot } of activeSlots(run)) {
    if (slot.trackId !== trackId || seen.has(session.key)) continue;
    seen.add(session.key);
    out.push({ session });
  }
  return out;
}

function slotsWithSessions(run, trackId) {
  return activeSlots(run).filter(({ slot }) => slot.trackId === trackId).map(({ session, slot }) => ({ session, slot }));
}

function findSlot(run, key) {
  return activeSlots(run).find(({ slot }) => slot.key === key) ?? null;
}

function lastManaged(run, track) {
  return sessionsOfTrack(run, track.trackId).some(({ session }) => session.slots.filter((s) => s.managed && s.trackId !== track.trackId).length === 0);
}

function nextTrackId(prescription, templateId) {
  return nextTrackIdOf(Object.keys(prescription.tracks), templateId);
}

function nextTrackIdOf(ids, templateId) {
  let n = 1;
  const prefix = `tr-${templateId}-`;
  for (const id of ids) {
    if (!id.startsWith(prefix)) continue;
    const k = Number(id.slice(prefix.length));
    if (Number.isInteger(k) && k >= n) n = k + 1;
  }
  return `${prefix}${n}`;
}

function activeSessionsOf(plan) {
  return arrayOf(plan.prescription?.sessions).filter((s) => s.status === 'active');
}

function nextSlotKey(session) {
  let max = -1;
  for (const slot of session.slots) {
    const k = Number(slot.key.slice(1));
    if (Number.isInteger(k)) max = Math.max(max, k);
  }
  return `${session.key}${max + 1}`;
}

function unitFor(profile, entry) {
  const own = profile.units?.perEntry?.[entry.id];
  if (own === 'kg' || own === 'lb') return own;
  return profile.units?.weight === 'lb' ? 'lb' : 'kg';
}

function bodyweightC(profile, unit, R) {
  const kg = profile.bodyweight?.kg;
  return Number.isFinite(kg) && kg > 0 ? kgToC(kg, unit, R) : null;
}

function sessionCap(profile) {
  const override = arrayOf(profile?.acceptedDecisions).find((d) => d?.code === 'CAP_OVERRIDE' && Number.isFinite(d.value));
  return override ? override.value : profile?.sessionCapMin;
}

function normalizeCheckin(c) {
  const src = isObject(c) ? c : {};
  const pain = arrayOf(src.pain).filter((p) => isObject(p) && typeof p.region === 'string').map((p) => ({
    region: p.region,
    status: ['new', 'same', 'better', 'gone', 'worse'].includes(p.status) ? p.status : 'new',
    quality: typeof p.quality === 'string' ? p.quality : 'mild',
    exercises: strings(p.exercises),
  }));
  return {
    pain,
    recovery: typeof src.recovery === 'string' ? src.recovery : 'skipped',
    sessionsFelt: typeof src.sessionsFelt === 'string' ? src.sessionsFelt : 'skipped',
    bodyWeightTrend: typeof src.bodyWeightTrend === 'string' ? src.bodyWeightTrend : 'skipped',
  };
}

// Check-in answers that can change a prescription or open a proposal; "ok", "about right", "too easy" and skipped
// answers are not input, so such a check-in alone is still "nothing new".
function checkinIsInput(c) {
  return c.pain.length > 0 || c.recovery === 'poor' || c.recovery === 'good' || c.sessionsFelt === 'too_hard';
}

function bodyWeightIsInput(run) {
  if (!run.bodyWeight) return false;
  return Object.values(run.plan.prescription.tracks).some((t) => BODYWEIGHT_TYPES.has(readSideType(t.templateType))
    && t.state !== 'RETIRED' && t.bodyweight !== kgToC(run.bodyWeight.weightKg, t.unit, run.R));
}

function dedupeExposures(list) {
  const byKey = new Map();
  for (const x of arrayOf(list)) {
    if (!isObject(x) || typeof x.workoutId !== 'string' || typeof x.slotKey !== 'string' || typeof x.trackId !== 'string') continue;
    byKey.set(exposureKey(x), x);
  }
  return [...byKey.values()].sort(compareExposures);
}

function sortedObject(obj) {
  return Object.fromEntries(Object.entries(obj).sort(([a], [b]) => cmp(a, b)));
}

function clampInt(v, lo, hi) {
  return Math.min(Math.max(v, lo), hi);
}

function cmp(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function arrayOf(v) {
  return Array.isArray(v) ? v : [];
}

function strings(v) {
  return arrayOf(v).filter((s) => typeof s === 'string');
}

function isObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}
