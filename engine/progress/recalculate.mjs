import { addedLoadKit, indexTaxonomy, inventoryOf, loadClassFor } from '../db/load.mjs';
import { gapDiscount, isOlderAdult } from '../load/estimate.mjs';
import { gridFor, kgToC, toC } from '../load/grid.mjs';
import { buildStrengthInput, loadClassOfHevyEquipment, readSideType } from '../load/history.mjs';
import { startingLoads } from '../load/start.mjs';
import { competing, describedRampSets, heavyPair, routineCooldown, sharedJointStress, timedRepRange } from '../plan/layout.mjs';
import { buildPool, deriveProfileFlags, injuryModification, isHarderSwap, isMedical, isNoHarsher } from '../plan/select.mjs';
import { carryTrackEffort, doubleBase, medicalRange, slotMethod } from '../plan/structure.mjs';
import { budgetSec, loggedMinutes, sessionSec, snapRest } from '../plan/time.mjs';
import { decisionFor, stampMatches, validatePlan } from '../plan/validate.mjs';
import { checkedMuscles, countWeek, halfSets } from '../plan/volume.mjs';
import { canonicalJson, contentHash } from '../util/canonical.mjs';
import { fail } from '../util/errors.mjs';
import { day as dayOf, isoDay, parseInstant } from '../util/time.mjs';
import {
  ENGINE_VERSION, clearCeiling, compareExposures, createTrack, decide, exposureKey, loadSetSince, markPainBuildBack, newBlock,
  onGridEasier, painBuildBack, rangeCap, recordLoadSet, refreshBackoff, rpeStreakOf, scaleTrackLoad, setCeiling, shownRange,
} from './decide.mjs';
import {
  RESERVE_OWED_MARK, TIMED_OVERLAY_KINDS, coversTrack, easyWeekOverlay, nextOverlayId, overlayProgress, owedReserve, painOverlay, painReducedLoad, renderTrack, sparedTracks, volumeDownOverlay,
} from './overlays.mjs';
import { ALWAYS_SHOWN, compareTrackProposals, makeProposal, option, planPriority, proposalId, rankStall } from './proposals.mjs';
import { planSignals, planWorkouts, stalledTracks } from './signals.mjs';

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
const PLAN_PROPOSAL_KINDS = new Set(['EASY_WEEK', 'VOLUME_DOWN', 'RESTRUCTURE_SHORTER', 'RESTRUCTURE_FEWER_DAYS', 'RETURN_TO_LEVEL', 'VOLUME_UP']);
// The changelog kinds of the sync's rebase steps (steps 1 and 2: repairs and adopted edits), the only items that may
// explain a change between the head and the rebased plan ([PRO 2.17], `finish`).
const REBASE_ITEM_KINDS = new Set(['ADOPTED_EDIT', 'CORRECTION']);
// DESIGN.md section 9: the checks an accepted decision may relax ([PRO 2.22] step 5 KEEP_AS_IS); C7 (a major at zero)
// is block-class.
const DECISION_CLASS_CHECKS = new Set(['C5', 'C8', 'C9', 'C10', 'C11', 'C12', 'C21']);
// The volume and balance checks (DESIGN.md section 9) whose failure on a safety swap's DROP makes it
// DROP_AND_REDISTRIBUTE ([PRO 2.22] step 3).
const VOLUME_CHECKS = new Set(['C7', 'C8', 'C9', 'C10', 'C11', 'C12']);
// The pool causes (GEN 2.2 tests 5 and 6) and the pain cause (the PAIN proposal's SWAP and a swap requested for pain)
// for which joint-friendlier swaps come first ([PRO 2.12], 2.22 steps 3 and 6).
const INJURY_CAUSES = new Set(['injury_pattern', 'injury_stress', 'pain']);
// A catalog resolution status a slot's entry may stand on (DESIGN.md C1: `available_unverified` in local-only mode).
const USABLE_STATUSES = new Set(['available', 'available_unverified']);
const FREE_ROUTINE_CAP = 4;
const SMALL_PRIMARIES = new Set(['side_delts', 'rear_delts', 'calves']);
const MAX_ALTERNATIVES = 3;
const CHANGELOG_OF = {
  LOAD_UP: 'LOAD_UP', LOAD_UP_LINEAR: 'LOAD_UP', REPS_UP: 'REPS_UP', REBASED: 'REBASED', LOAD_DOWN: 'LOAD_DOWN',
  LINEAR_RESET: 'LINEAR_RESET', TOP_SET_AUTOREG: 'TOP_SET_AUTOREG', DURATION_UP: 'REPS_UP', DISTANCE_UP: 'REPS_UP',
};
const BODYWEIGHT_TYPES = new Set(['bodyweight_weighted', 'bodyweight_assisted']);
// DESIGN.md 4.7: the grid answer a held added load follows, by its kit.
const KIT_GRID_CLASS = Object.freeze({ dumbbells: 'dumbbell', kettlebells: 'kettlebell' });
const LOWER_SIDES = new Set(['knee', 'hip']);
const UPPER_SIDES = new Set(['push', 'pull']);
const RAMP_TYPES = new Set(['weight_reps', 'bodyweight_weighted']);
const RETURNING_BLOCK = 'RETURNING_BLOCK';
// The end of a track-scope easy week on each track it covered (`reverseOverlay`, `easyWeekAllowedFor`).
const EASY_WEEK_ENDED_MARK = 'EASY_WEEK_ENDED';
// The block of a stall's EASY_WEEK while an easy week is in force or ended within `easyWeek.minGapDays` (decide.mjs).
const RECENT_EASY_WEEK = 'RECENT_EASY_WEEK';
const SLOT_REFIT_FIELDS =['cautionIds', 'extraRir', 'restSeconds', 'restSource', 'supersetGroup', 'supersetSource', 'scheme'];
// The validator's finding codes by check (DESIGN.md section 9, "Finding scope"); COUNT_TOO_SMALL is C6's or C12's.
const CHECK_OF_CODE = Object.freeze({
  EXERCISE_UNRESOLVED: 'C1',
  INJURY_EXCLUDED: 'C2', INJURY_NOT_CLEARED: 'C2', INJURY_CAUTION_MISSING: 'C2', INJURY_RESERVE_MISSING: 'C2', CAUTION_UNKNOWN: 'C2',
  HEALTH_EXCLUDED: 'C3', HEALTH_EFFORT: 'C3',
  EXERCISE_EXCLUDED: 'C4', EQUIPMENT_UNAVAILABLE: 'C4',
  CAP_TOO_SHORT: 'C5', SESSION_TIME_UNKNOWN: 'C5',
  COUNT_MISMATCH: 'C6', NO_MANAGED_EXERCISE: 'C6', COUNT_REDUCED: 'C6', MUST_INCLUDE_OVER_COUNT: 'C6',
  MUSCLE_ZERO: 'C7', VOLUME_UNKNOWN: 'C7', MUSCLE_EXCUSED: 'C7',
  VOLUME_BELOW_FLOOR: 'C8', VOLUME_ABOVE_CEILING: 'C8',
  FREQUENCY_ONCE: 'C9',
  NEGLECTED_MISSING: 'C10',
  BALANCE_OUT_OF_TOLERANCE: 'C11', BALANCE_WAIVED: 'C11',
  PATTERN_WAIVED: 'C12', COVERAGE_GAP: 'C12',
  ROUTINE_OVER_150_SETS: 'C13',
  LOAD_NOT_ROUND: 'C15',
  REST_OFF_GRID: 'C16', REST_OUTSIDE_RANGE: 'C16',
  SUPERSET_NUMBERING: 'C17', SUPERSET_SINGLE: 'C17', SUPERSET_NOT_ADJACENT: 'C17', SUPERSET_RESTS: 'C17', SUPERSET_SOURCE: 'C17',
  SUPERSET_COMPETING: 'C17', SUPERSET_HEAVY: 'C17', SUPERSET_DECLINED: 'C17',
  REP_SCHEME: 'C18',
  EFFORT: 'C19',
  FREE_ACCOUNT_LIMIT: 'C20',
  MUST_INCLUDE_UNAVAILABLE: 'C21', MUST_INCLUDE_NO_SLOT: 'C21',
  PAYLOAD_SHAPE: 'C22', ROUTINE_TITLE: 'C22', FOLDER_TITLE: 'C22',
  PROGRESSION_INVARIANT: 'C23', RX_RENDER_FAILED: 'C23', TRACK_MISSING: 'C23', TRACK_RETIRED: 'C23', SCHEME_MISMATCH: 'C23',
  ORDER_STRENGTH_LATE: 'C24', ORDER_FOCUS_LATE: 'C24',
  SESSIONS_EXCEED_DAYS: 'C25', CUSTOM_SESSIONS_EXCEED_DAYS: 'C25',
  CONSERVATIVE_MISMATCH: 'C27',
});
// C14's and C26's codes: the notes are the note step's (DESIGN.md 4.15, 4.19), rendered and placed after the candidate.
const NOTE_STEP_CODES = new Set([
  'NOTE_OVER_BUDGET', 'NOTE_LAYOUT', 'NOTE_MARKUP', 'NOTE_RENDER_FAILED', 'NOTE_AT_CAP', 'ROUTINE_NOTE_OVER_BUDGET', 'ROUTINE_NOTE_MARKUP',
  'ROUTINE_NOTE_RENDER_FAILED', 'TITLE_MARKUP', 'PLAN_NAME_MARKUP', 'PLAN_NAME_PERSONAL', 'PHRASE_PERSONAL', 'SWAP_NONE', 'STOP_LINE_MISSING',
]);

/**
 * The recalculation run (DESIGN.md 4.15): [PRO 2.16] steps 1 to 9 and step 10's re-fit, invariants, changelog, version
 * header and no-silent-change check, with [PRO 2.22]. The rest of step 10 (the note step, the validator run on the
 * candidate, the write plan) is the preview command's (DESIGN.md 4.19); the candidate's `kind` reads the rendered
 * prescription without notes, and a REFRESH_NOTES run or a session pending a write ([SYN 2.7]) builds a `state`
 * candidate even when nothing else changes.
 *
 * `rebased` is 4.13's Rebased: `plan` (the head with this run's rebase), `exposures`, `pinned`, `adopted` (app
 * edits as changelog sources; a swap-in or addition with `needsTargets` gets its targets here), `adoptedSlots`,
 * `repairs` ([SYN 2.3.9]; a `corrected` result is applied as a CORRECTION), `skipped`, `evidenceOnly` and
 * `workouts` (the time-cap signal). `answered` holds this run's answered `validator` and `injury-check` questions,
 * applied to `profile'` right after 2.22 step 1 (`applyAnswered`); `answers` (also read from `decisions` keys starting
 * `q-`) the options chosen for progression's own questions and `freeText` an entered weight (5.4). `taxonomy` gives the
 * rep, rest and load classes, the pattern kinds, the pool and the volume; with it and `resolution`, every check of
 * 2.22 step 5's trial and every option's `validatorOk` come from `validatePlan` (mode recalc, C14 and C26 left to the
 * note step); without them only the checks of `localChecks` are made. `strength` gives new tracks their starting
 * loads (4.6); `account` (`{isPro, otherRoutines}`) gives C20 the preview's count; `phrasebook`, `catalog` and the
 * head's `pushed` complete the validator context. 2.22 step 4's gate is the head's stamp (`stampMatches`, 4.12) under
 * `profile'` and those inputs.
 *
 * `generator` (DESIGN.md 4.15 GeneratorApi, injected): `restructure` for a PROFILE_RESTRUCTURE (2.22 step 5; `failing`
 * the checks the re-fitted head fails on its own slots and values, `pinned` the continuing slots that still pass the
 * pool), and, when such a proposal is offered, for RESTRUCTURE_SHORTER, RESTRUCTURE_FEWER_DAYS (`days`),
 * RETURN_TO_LEVEL (the profile without `returning`) and SKIP's MOVE and DROP_AND_REDISTRIBUTE (`option`, `trackId`),
 * each with the continuing managed slots `pinned`; SKIP's DROP_AND_REDISTRIBUTE also lays out a safety swap's drop
 * that the validator needs the volume of elsewhere (`reason` SAFETY_SWAP, 2.22 step 3); an accepted option applies
 * exactly that option's prescription. Every kind but SKIP is asked with `profileEffects`, so its options are laid out
 * with the decisions the user may accept at build and list them in `effect.decisions`, with a priced option's profile
 * fields in `effect.profile`; taking the option records both in the candidate's profile (`takeOptionEffects`).
 * `buildPool` is read for an equipment change without the taxonomy, and
 * `selectForSlot` gives a safety swap the best pool entry for a slot.
 *
 * @param {object} x
 * @param {object} x.plan the head plan
 * @param {object} x.rebased
 * @param {object} x.checkin [PRO 4.5]
 * @param {object} x.profileChanges a partial profile: each present field replaces that field whole
 * @param {Record<string, {action: 'accept' | 'decline' | 'defer', option?: string}>} x.decisions
 * @param {{question: object, option: string}[]} [x.answered]
 * @param {Record<string, string>} [x.answers]
 * @param {Record<string, string>} [x.freeText]
 * @param {object[]} x.requests
 * @param {{date: string, weightKg: number} | null} x.bodyWeight
 * @param {string} x.runAt
 * @param {object} x.db
 * @param {Rules} x.rules
 * @param {object} x.taxonomy
 * @param {object} x.resolution
 * @param {object} [x.strength] `{account, cache, bodyWeights, catalog, history, links, overrides}`
 * @param {{isPro: boolean, otherRoutines: number}} [x.account]
 * @param {object | null} [x.phrasebook]
 * @param {object} [x.catalog]
 * @param {Record<string, object>} [x.pushed] the head's `runtime.pushed` (default: read from the head)
 * @param {object} x.generator
 * @returns {{plan: object, changelog: object[], proposals: Proposal[], questions: object[], suggestions: object[],
 *   kind: 'prescription' | 'state' | 'none', instructions: {slot: string, trackId: string, instruction: object}[]}}
 *   `instructions` are the week-one note instructions ([STR K3], DESIGN.md 4.6 `NoteInstruction`) of the active managed
 *   slots whose track holds one (`weekOne`): a track keeps the instruction its starting load came with (at the build, a
 *   swap-in, a swap request or a generator layout) through every run until its first exposure, while its load is still
 *   that start's; the note step renders their DO and PROGRESS lines with them (10.1), as a build's notes are rendered
 *   with `draft.loads`.
 * @throws {import('../util/errors.mjs').EngineError} INPUT_INVALID without `runAt`; VALIDATION_FAILED when a needed
 *   restructure has no option that passes (for example C20 with four other routines in the account), whose
 *   `details.findings` hold the blocking findings with their check, code, severity, scope and params; SILENT_CHANGE
 *   when the candidate changes a prescription path no changelog item explains (an engine bug, exit 70)
 * @throws {TypeError} without a plan, or when the generator lacks the member a restructure needs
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
  applyEnteredWeights(run);
  newBlocksForSetCounts(run);
  decideTracks(run);
  countSkips(run);
  progressOverlays(run);
  planLevel(run);
  priceOptions(run);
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

/**
 * The due temporary state of [PRO 2.16] "Nothing new" (DESIGN.md 4.15, for `recalc-sync`): a timed overlay (an easy week,
 * the reactive set cut) that has expired at `runAt` [PRO 2.14], the only state that makes a run with no new input build
 * a candidate, so the run reverses it.
 * @param {object} plan
 * @param {{runAt: string}} x
 * @returns {boolean}
 * @throws {import('../util/errors.mjs').EngineError} INPUT_INVALID without `runAt`
 */
export function dueState(plan, x) {
  if (!Number.isFinite(parseInstant(x?.runAt))) fail('INPUT_INVALID', 'dueState needs runAt, the instant of the run; there is no hidden clock.');
  return Object.values(plan?.prescription?.overlays ?? {}).some((o) => TIMED_OVERLAY_KINDS.includes(o?.kind)
    && overlayProgress(o, { runAt: x.runAt, sessions: 0 }).expired);
}

/**
 * A `state` candidate as a `prescription` version (DESIGN.md 4.19, [PRO 2.17]): the note step changed a rendered
 * payload (a REFRESH_NOTES run), so the version header's kind is `prescription` and its `noteVersion` this version. A
 * `prescription` candidate comes back as it is. The input is never changed.
 * @param {object} candidate the Candidate of `recalculate`
 * @returns {object} Candidate
 * @throws {TypeError} without a candidate, or for one of kind `none`, which has no version header
 */
export function asPrescriptionVersion(candidate) {
  if (!isObject(candidate) || !isObject(candidate.plan)) throw new TypeError('asPrescriptionVersion needs a candidate');
  if (candidate.kind === 'none' || !isObject(candidate.plan.header)) throw new TypeError('a candidate of kind none has no version to make a prescription version of');
  const out = structuredClone(candidate);
  if (out.kind === 'prescription') return out;
  out.kind = 'prescription';
  out.plan.header = { ...out.plan.header, kind: 'prescription', noteVersion: out.plan.header.version };
  return out;
}

/**
 * [PRO 2.22] step 4 alone on a whole plan ([PRO 2.19] step 4 at a rollback; DESIGN.md 4.15 `refitPlan`): nothing when
 * `stamp` still holds for `profile` and the current inputs (`stampMatches`, 4.12); otherwise every managed slot and its
 * track are brought to what the generator gives them under `profile` and the current rules file and database (cautions
 * and extra reserve, effort, under a medical conservative reason the method and ranges of DESIGN.md 8.12
 * `medicalPrescription`, the plan's straight-set rests in their class's range, C17's rests and the split of a pair
 * C17 rejects, ranges clamped, loads on the current grid, the load drop for added reserve), one REFIT item per changed
 * track. In mode `recalc` a rest the user set (`restSource` user), a pair the user formed (`supersetSource` user) and
 * what `adoptedSlots` and `pinned` name are left alone, apart from the split rule and the load drop for added reserve;
 * in mode `rollback`, which takes no answers, every restored pair C17 rejects is split, the user's included, and a
 * restored user rest the current `rest.ranges` reject is kept with an accepted REST_OUTSIDE_RANGE recorded in the
 * profile (a PROFILE_UPDATE item the preview lists). Deterministic and idempotent: a re-fitted plan re-fits to itself.
 * @param {object} plan a Plan (6c); not changed
 * @param {{profile: object, db: object, rules: Rules, resolution: object, taxonomy: object, stamp: object | null,
 *   mode: 'recalc' | 'rollback', runAt?: string, phrasebook?: object | null, account?: {isPro: boolean},
 *   catalog?: object, adoptedSlots?: string[], pinned?: string[]}} x `stamp` the head's `validation` (recalc) or the
 *   target version's (rollback); `phrasebook`, `account` and `catalog` complete the context the stamp was made with;
 *   `runAt` dates a decision a rollback records (else the stamp's `at`, else the plan's `createdAt`)
 * @returns {{plan: object, changelog: object[]}} the re-fitted plan, carrying `profile`, and its items
 * @throws {TypeError} without a plan, a profile or the rules
 */
export function refitPlan(plan, x) {
  if (!isObject(plan) || !isObject(plan.prescription) || !Array.isArray(plan.prescription.sessions)) throw new TypeError('refitPlan needs a plan with its prescription');
  if (!isObject(x) || !isObject(x.profile) || typeof x.rules?.get !== 'function') throw new TypeError('refitPlan needs {profile, db, rules, resolution, taxonomy, stamp, mode}');
  const db = isObject(x.db) ? x.db : { entries: new Map(), version: null, hash: null };
  const candidate = structuredClone(plan);
  candidate.profile = structuredClone(x.profile);
  const changedFields = changedProfileFields(plan.profile, candidate.profile);
  const at = [x.runAt, x.stamp?.at, plan.header?.createdAt].find((iso) => Number.isFinite(parseInstant(iso))) ?? null;
  const run = {
    x, R: x.rules, db, entries: db.entries instanceof Map ? db.entries : new Map(Object.entries(db.entries ?? {})),
    resolution: isObject(x.resolution) ? x.resolution : null, taxonomy: x.taxonomy ?? null, generator: null,
    head: plan, base: plan, plan: candidate, rebased: {}, stamp: isObject(x.stamp) ? x.stamp : null, stampPrescription: plan.prescription,
    refitMode: x.mode === 'rollback' ? 'rollback' : 'recalc', runAt: at, writeAt: at,
    profileChanged: changedFields.length > 0, changedFields, inputsChanged: false,
    adoptedSlots: new Set(strings(x.adoptedSlots)), pinned: new Set(strings(x.pinned)), swappedSlots: new Set(), swapTracks: new Map(),
    changelog: [], suggestions: [], questions: [], runProposals: new Map(), unswappable: [], generated: new Map(), answeredChange: false,
  };
  refit(run);
  return { plan: run.plan, changelog: run.changelog };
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
    stamp: isObject(head.validation) ? head.validation : null,
    stampPrescription: head.prescription,
    refitMode: 'recalc',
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
    adoptedItems: new Map(),
    restoredItems: new Set(),
    pinned: new Set(strings(rebased.pinned)),
    swappedSlots: new Set(),
    swapTracks: new Map(),
    weekOne: new Map(),
    keptReduced: new Map(),
    dropped: droppedOf(plan),
    userOrders: userOrdersOf(plan),
    unswappable: [],
    decided: new Map(),
    answeredChange: false,
    generated: new Map(),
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
    || arrayOf(x.answered).length > 0
    || pendingWrites(plan).length > 0
    || bodyWeightIsInput(run);
  run.dueState = dueState(plan, { runAt: run.runAt });
  return run;
}

// The sessions the last commit left unwritten [SYN 2.7]; while one is listed no run is "nothing new" [SYN 2.8].
function pendingWrites(plan) {
  return strings(plan?.runtime?.sync?.pendingWrites);
}

function nothingNew(run) {
  const proposals = [];
  const due = reentryProposal(run);
  if (due && run.plan.runtime.proposals[due.proposalId]?.status !== 'declined') proposals.push(due);
  for (const p of storedOpen(run)) {
    if (ALWAYS_SHOWN.includes(p.kind) && !proposals.some((q) => q.proposalId === p.proposalId)) proposals.push(p.kind === 'PAIN' ? shownPain(run, p) : p);
  }
  return {
    plan: structuredClone(run.base),
    changelog: [],
    proposals,
    questions: run.questions,
    suggestions: run.suggestions,
    kind: 'none',
    instructions: [],
  };
}

// A stored PAIN as a run that prices nothing lists it: its SWAP still held to the no-harsher rule under the database
// given (`painSwapBlocked`), so a release alone never shows a lifter in pain a harsher exercise; nothing is written.
function shownPain(run, p) {
  const shown = structuredClone(p);
  for (const o of shown.options) if (o.validatorOk) painSwapBlocked(run, shown, o);
  rerank(run, shown);
  return shown;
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
    run.adoptedItems.set(a, run.changelog.at(-1));
    if (a.reason?.code === 'APP_REORDER' && typeof a.scope?.session === 'string') noteUserOrder(run, a.scope.session);
  }
}

// Stage 6 finding P5-07: where an order came from. An exercise order the user set in the app and the sync adopted
// (APP_REORDER) is recorded as the session's database entries in that order (`runtime.snoozes.APP_ORDER`, runtime state
// under a key no proposal kind uses, as the returning block's dates), so a layout that reverses it says so
// (`orderChanges`: `byUser`) and the generator is told the order to keep where it can (`orders`). The record of a
// session lasts while its plan keeps that order (`recordUserOrders`): an accepted layout that changes it, or a later
// app order, ends or replaces it.
const ORDER_KEY = 'APP_ORDER';

function noteUserOrder(run, sessionKey) {
  const session = activeSessionsOf(run.plan).find((s) => s.key === sessionKey);
  const order = session ? session.slots.map((slot) => slot.entryId).filter((id) => typeof id === 'string') : [];
  if (order.length >= 2) run.userOrders.set(sessionKey, order);
}

function userOrdersOf(plan) {
  const out = new Map();
  const sessions = plan?.runtime?.snoozes?.[ORDER_KEY]?.sessions;
  if (!isObject(sessions)) return out;
  for (const [key, ids] of Object.entries(sessions)) if (strings(ids).length >= 2) out.set(key, strings(ids));
  return out;
}

// The entries of `order` that `ids` holds, in `order`'s order.
function orderOn(order, ids) {
  return order.filter((id) => ids.includes(id));
}

function userOrderList(run) {
  return [...run.userOrders].sort(([a], [b]) => cmp(a, b)).map(([session, entryIds]) => ({ session, entryIds: [...entryIds] }));
}

function recordUserOrders(run) {
  const sessions = {};
  for (const [key, order] of [...run.userOrders].sort(([a], [b]) => cmp(a, b))) {
    const session = activeSessionsOf(run.plan).find((s) => s.key === key);
    if (!session) continue;
    const now = session.slots.map((slot) => slot.entryId).filter((id) => typeof id === 'string');
    const kept = orderOn(order, now);
    if (kept.length >= 2 && canonicalJson(kept) === canonicalJson(orderOn(now, kept))) sessions[key] = kept;
  }
  if (Object.keys(sessions).length > 0) run.plan.runtime.snoozes[ORDER_KEY] = { sessions };
  else delete run.plan.runtime.snoozes[ORDER_KEY];
}

// "Put plan's back" on edits adopted this run (Stage 6 finding P2-03): the ADOPTED_EDIT item of each edit the answer
// undid, which reads "your change in the app, kept", is superseded in place (same id and paths) by an OPTION_APPLIED
// item with reason PUT_PLAN_BACK (the question, its codes and the edit's own reason code as `edit`), from the app's
// value back to the plan's, so the changelog, the preview's change list and a later rollback read the decision as it
// was made. The no-silent-change check still counts its paths as the rebase's, since the sync adopted the edit before
// the answer put it back.
function supersedeAdopted(run, it, records) {
  for (const a of records) {
    const item = run.adoptedItems.get(a);
    if (!item || item.kind !== 'ADOPTED_EDIT') continue;
    const { from, to } = item;
    item.kind = 'OPTION_APPLIED';
    item.from = to;
    item.to = from;
    item.reason = { code: 'PUT_PLAN_BACK', params: { questionId: it.id, codes: answerReason(it).params.codes, edit: item.reason.code } };
    item.rule = 'progression.answers.putBack';
    item.auto = false;
    run.restoredItems.add(item);
  }
}

// The edits adopted this run, as the rebase recorded them, for a slot (its `scope.slot`) or a track (`scope.trackId`).
function adoptedOf(run, { slot = null, trackId = null }) {
  return arrayOf(run.rebased.adopted).filter((a) => isObject(a) && isObject(a.scope)
    && (slot === null || (a.scope.slot ?? a.scope.slotKey) === slot) && (trackId === null || a.scope.trackId === trackId));
}

// The parts of an adopted edit's kind ('sets', 'range', 'values', 'rest', 'sets+range', ...).
function editParts(a) {
  return String(a?.kind ?? '').split('+').filter((k) => k !== '');
}

// ---------------------------------------------------------------------------------------------------------------
// Step 3: profile changes, changed inputs, safety swaps and restructures [PRO 2.22] steps 1 to 3 and 5

function applyProfileChanges(run) {
  const { plan } = run;
  if (Object.keys(run.profileChanges).length > 0) {
    const given = withFlags({ ...structuredClone(plan.profile), ...structuredClone(run.profileChanges) });
    const { profile: merged, dropped } = withoutStaleVolumeDecisions(run, plan.profile, given);
    const fields = changedProfileFields(plan.profile, merged);
    if (fields.length > 0) {
      plan.profile = merged;
      run.profileChanged = true;
      run.changedFields = fields;
      addItem(run, {
        kind: 'PROFILE_UPDATE', scope: { fields }, paths: [], from: null, to: null,
        reason: { code: 'CHECKIN_PROFILE_CHANGE', params: { fields, ...(dropped.length > 0 ? { decisionsDropped: dropped } : {}) } },
        rule: 'progression.profileChanges', auto: false,
      });
    }
  }
  applyAnswered(run);
  applyNeedsTargets(run);
  run.inputsChanged = inputsChanged(run);
  const deferred = storedOpen(run).find((p) => p.kind === 'PROFILE_RESTRUCTURE') ?? null;
  if (!run.profileChanged && !run.inputsChanged && !run.answeredChange && deferred === null) return;
  const mark = { plan: structuredClone(run.plan), changelog: run.changelog.length, weekOne: new Map(run.weekOne) };
  if (run.profileChanged || run.inputsChanged) safetySwaps(run);
  const chosen = restructureIfNeeded(run, mark, deferred);
  if (chosen?.id === 'UNDO_CHANGE') undoChange(run, mark, chosen.effect.fields);
}

// [PRO 2.16] step 3 (DESIGN.md 4.15 `answered`, [SYN 2.3.10]): this run's answered `validator` and `injury-check`
// questions, applied to `profile'` and the candidate's slots right after [PRO 2.22] step 1 and before its pool, safety
// swaps, trial and restructure, so every later step sees the answered values. A question carries `questionId`, `kind`,
// `session`, the `findings` it lists (`{code, scope}`, with the `value` "Keep my change" records for a finding that
// measures an amount) and `itemKeys` (an injury check's `INJURY_CHECK:{regions, slot}`
// key, or `regions`). Option ids: `use-plan` ("Put plan's back"), `keep-change` ("Keep my change"), `drop` ("Drop it"),
// `keep-unmanaged` ("Keep mine unmanaged"), `doesnt-bother` ("Doesn't bother it") and `not-now` ("Not now", which the
// preview applies by skipping the routine; nothing changes here). When two answers touch one exercise the more
// cautious applies (drop, put back, unmanaged, then keep and doesn't-bother), and a keep that does not apply records
// no decision. No answer changes a field this run's `profileChanges` set: an accepted SUPERSET_DECLINED sets
// `supersets` to `if_needed` only when this run's check-in did not set it to "no" (edge case 78).
function applyAnswered(run) {
  const items = arrayOf(run.x.answered).map((a) => answeredItem(run, a)).filter(Boolean);
  if (items.length === 0) return;
  const caution = new Map();
  for (const it of items) {
    if (it.rank === null) continue;
    for (const k of it.slots) caution.set(k, Math.min(caution.get(k) ?? Infinity, it.rank));
  }
  const keeps = [];
  let ifNeeded = false;
  for (const it of [...items].sort((a, b) => (a.rank ?? Infinity) - (b.rank ?? Infinity) || cmp(a.id, b.id))) {
    if (it.rank === null) continue;
    if (it.slots.some((k) => caution.get(k) < it.rank)) {
      run.suggestions.push({ code: 'ANSWER_SUPERSEDED', params: { questionId: it.id } });
      continue;
    }
    if (it.action === 'keep') {
      keeps.push(...it.findings);
      if (it.findings.some((f) => f.code === 'SUPERSET_DECLINED') && run.profileChanges.supersets !== 'no' && run.plan.profile.supersets === 'no') ifNeeded = true;
      continue;
    }
    const found = slotsOfAnswer(run, it);
    if (found.length === 0) {
      run.suggestions.push({ code: 'ANSWER_NOT_APPLIED', params: { questionId: it.id, cause: 'slot_not_found' } });
      continue;
    }
    run.answeredChange = true;
    if (it.action === 'drop') answerDrop(run, it, found);
    else if (it.action === 'unmanaged') answerUnmanaged(run, it, found);
    else if (it.action === 'clear') answerClear(run, it, found);
    else answerPutBack(run, it, found);
  }
  if (ifNeeded) run.plan.profile.supersets = 'if_needed';
  if (keeps.length > 0 || ifNeeded) {
    run.answeredChange = true;
    recordDecisions(run, keeps, { code: 'VALIDATOR_ANSWER', params: {} }, 'progression.answers.keep', ifNeeded ? ['acceptedDecisions', 'supersets'] : ['acceptedDecisions']);
  }
}

const ANSWER_ACTIONS = Object.freeze({
  'use-plan': 'put-back', 'put-plan-back': 'put-back', 'keep-change': 'keep', 'keep-mine': 'keep', 'keep-my-change': 'keep', drop: 'drop',
  'drop-it': 'drop', 'keep-unmanaged': 'unmanaged', 'doesnt-bother': 'clear', 'doesnt-bother-it': 'clear', 'not-now': 'not-now',
});
const ANSWER_RANK = Object.freeze({ drop: 0, 'put-back': 1, unmanaged: 2, keep: 3, clear: 3, 'not-now': null });

function answeredItem(run, a) {
  const q = isObject(a) ? a.question : null;
  if (!isObject(q)) return null;
  const kind = typeof q.kind === 'string' ? q.kind.toLowerCase().replace(/_/g, '-') : '';
  if (kind !== 'validator' && kind !== 'injury-check') return null;
  const action = typeof a.option === 'string' ? ANSWER_ACTIONS[a.option.toLowerCase().replace(/_/g, '-')] ?? null : null;
  const id = typeof q.questionId === 'string' ? q.questionId : '';
  if (action === null) {
    run.suggestions.push({ code: 'ANSWER_UNKNOWN', params: { questionId: id, option: typeof a.option === 'string' ? a.option : null } });
    return null;
  }
  // A finding listed with the `value` its accepted decision records ([SYN 2.3.10]: a question offering "Keep my
  // change" on a finding that measures an amount, such as C5's estimate within the cap) keeps it, so "Keep my change"
  // records a decision that relaxes exactly that finding (`decisionCovers`).
  const findings = arrayOf(q.findings).filter((f) => isObject(f) && typeof f.code === 'string' && isObject(f.scope))
    .map((f) => ({ code: f.code, scope: structuredClone(f.scope), ...(Number.isFinite(f.value) ? { value: f.value } : {}) }));
  const injury = strings(q.itemKeys).filter((k) => k.startsWith(INJURY_KEY)).map((k) => parseJsonObject(k.slice(INJURY_KEY.length))).find(Boolean) ?? null;
  const session = [q.session, q.scope?.session, ...findings.map((f) => f.scope.session)].find((s) => typeof s === 'string') ?? null;
  const slots = new Set();
  for (const s of [q.slot, q.scope?.slot, injury?.slot, ...findings.map((f) => f.scope.slot)]) if (typeof s === 'string') slots.add(s);
  for (const list of [q.slots, q.scope?.slots, ...findings.map((f) => f.scope.slots)]) for (const s of strings(list)) slots.add(s);
  const regions = [...new Set([...strings(q.regions), ...strings(q.scope?.regions), ...strings(injury?.regions)])].sort();
  const items = strings(q.itemKeys ?? q.items).filter((k) => !k.startsWith(INJURY_KEY));
  return { id, kind, action, rank: ANSWER_RANK[action], findings, session, slots: [...slots].sort(), regions, items };
}

const INJURY_KEY = 'INJURY_CHECK:';

function parseJsonObject(text) {
  try {
    const value = JSON.parse(text);
    return isObject(value) ? value : null;
  } catch {
    return null;
  }
}

function slotsOfAnswer(run, it) {
  return activeSlots(run).filter(({ session, slot }) => it.slots.includes(slot.key) && (it.session === null || session.key === it.session));
}

function answerReason(it) {
  const codes = it.kind === 'injury-check' ? ['INJURY_CHECK'] : [...new Set(it.findings.map((f) => f.code))].sort();
  return { code: 'VALIDATOR_ANSWER', params: { questionId: it.id, codes } };
}

function onlyManaged(session, slot) {
  return !session.slots.some((s) => s !== slot && s.managed === true);
}

// "Drop it": the exercise leaves its session and `agreedCount` follows; never the last managed exercise (C6, C26).
function answerDrop(run, it, found) {
  for (const { session, slot } of found) {
    if (onlyManaged(session, slot)) {
      run.suggestions.push({ code: 'ANSWER_NOT_APPLIED', params: { questionId: it.id, slot: slot.key, cause: 'C6' } });
      continue;
    }
    dropSlot(run, session, slot, answerReason(it), 'progression.answers.drop', false);
    run.adoptedSlots.delete(slot.key);
    if (typeof slot.entryId === 'string') noteDropped(run, session.key, slot.entryId);
  }
}

// Stage 6 finding s1/F1: "Drop it" (the validator's and the injury check's answer, "the exercise leaves this session")
// sticks. The run keeps the exercises the user dropped from each session (`run.dropped`, session key to entry ids):
// those of earlier runs, kept in `runtime.snoozes.DROPPED_BY_ANSWER` (runtime state under a key no proposal kind uses,
// as the returning block's dates), and this run's. Every layout the generator gives this run leaves them out of those
// sessions: the restructure is asked with them (`exclude`, `{session, entryId}`), and the profile it lays out under bans
// each one no continuing slot holds (`generatorProfile`); the ban is the generator's input only, never the plan's
// profile. The record of a session's exercise ends once it is in that session again (the user added it back in the
// app or asked for it), `recordDropped`.
const DROPPED_KEY = 'DROPPED_BY_ANSWER';

function noteDropped(run, sessionKey, entryId) {
  if (!(run.dropped instanceof Map)) run.dropped = droppedOf(run.plan);
  if (!run.dropped.has(sessionKey)) run.dropped.set(sessionKey, new Set());
  run.dropped.get(sessionKey).add(entryId);
}

function droppedOf(plan) {
  const out = new Map();
  const sessions = plan?.runtime?.snoozes?.[DROPPED_KEY]?.sessions;
  if (!isObject(sessions)) return out;
  for (const [key, ids] of Object.entries(sessions)) if (strings(ids).length > 0) out.set(key, new Set(strings(ids)));
  return out;
}

function droppedList(run) {
  const dropped = run.dropped instanceof Map ? run.dropped : droppedOf(run.plan);
  return [...dropped].sort(([a], [b]) => cmp(a, b)).flatMap(([session, ids]) => [...ids].sort(cmp).map((entryId) => ({ session, entryId })));
}

// The profile a restructure is laid out under: the plan's, with each exercise the user dropped from a session that no
// pinned slot holds banned (`droppedList`). The bans are the call's input only, never the plan's profile.
function generatorProfile(run, profile, pinned) {
  const held = new Set(arrayOf(pinned).map((p) => p.entryId));
  const bans = [...new Set(droppedList(run).map((d) => d.entryId))].filter((id) => !held.has(id));
  if (bans.length === 0) return profile;
  const overrides = isObject(profile.overrides) ? profile.overrides : {};
  return { ...profile, overrides: { ...overrides, ban: [...new Set([...strings(overrides.ban), ...bans])].sort(cmp) } };
}

function recordDropped(run) {
  const dropped = run.dropped instanceof Map ? run.dropped : droppedOf(run.plan);
  const sessions = {};
  for (const [key, ids] of [...dropped].sort(([a], [b]) => cmp(a, b))) {
    const session = run.plan.prescription.sessions.find((s) => s.key === key && s.status === 'active');
    if (!session) continue;
    const back = new Set(session.slots.map((slot) => slot.entryId).filter((id) => typeof id === 'string'));
    const left = [...ids].filter((id) => !back.has(id)).sort(cmp);
    if (left.length > 0) sessions[key] = left;
  }
  if (Object.keys(sessions).length > 0) run.plan.runtime.snoozes[DROPPED_KEY] = { sessions };
  else delete run.plan.runtime.snoozes[DROPPED_KEY];
}

// "Keep mine unmanaged": the plan stops managing the exercise (copied unchanged into every write, its note the user's)
// and the session's `agreedCount` follows (C6).
function answerUnmanaged(run, it, found) {
  for (const { session, slot, index, sessionIndex } of found) {
    if (slot.managed !== true) continue;
    if (onlyManaged(session, slot)) {
      run.suggestions.push({ code: 'ANSWER_NOT_APPLIED', params: { questionId: it.id, slot: slot.key, cause: 'C6' } });
      continue;
    }
    slot.managed = false;
    slot.noteMode = 'user';
    session.agreedCount = Math.max(1, session.slots.filter((s) => s.managed === true).length);
    const at = `/sessions/${sessionIndex}`;
    addItem(run, {
      kind: 'OPTION_APPLIED', scope: { session: session.key, slot: slot.key }, paths: [`${at}/slots/${index}/managed`, `${at}/slots/${index}/noteMode`, `${at}/agreedCount`],
      from: { managed: true }, to: { managed: false }, reason: answerReason(it), rule: 'progression.answers.unmanaged', auto: false,
    });
  }
}

// "Doesn't bother it": every region the injury check names joins the slot's `clearedRegions` (DESIGN.md 8.11); the
// changelog counts regions, never names them.
function answerClear(run, it, found) {
  for (const { session, slot, index, sessionIndex } of found) {
    const before = strings(slot.clearedRegions);
    const after = [...new Set([...before, ...it.regions])].sort();
    if (after.length === before.length) continue;
    slot.clearedRegions = after;
    addItem(run, {
      kind: 'OPTION_APPLIED', scope: { session: session.key, slot: slot.key }, paths: [`/sessions/${sessionIndex}/slots/${index}/clearedRegions`],
      from: { regions: before.length }, to: { regions: after.length }, reason: answerReason(it), rule: 'progression.answers.cleared', auto: false,
    });
  }
}

// "Put plan's back": in the run that adopts an edit, the head's value; for a value the user set in an earlier run,
// the plan's: a rest snapped into its class's range (C16), a pair the user formed split by the split rule (C17), each
// in a REFIT item of its own (`auto: false`); for any other code (a safety or other block on an exercise swapped in
// or added in the app this run, on a value an app edit pins, or on a set structure, range or rest adopted this run,
// such as a set added in the app that takes the session past its cap), the head's exercise or values, and for a slot
// the rebase moved to a track of its own (`splitFrom`), the head's track (`putSplitBack`).
function answerPutBack(run, it, found) {
  const checks = new Set(it.findings.map(checkOf));
  if (it.kind === 'injury-check' || [...checks].some((c) => c !== 'C16' && c !== 'C17')) {
    for (const f of found) putSlotBack(run, it, f);
    return;
  }
  if (checks.has('C17')) putPairBack(run, it, found);
  if (checks.has('C16')) for (const f of slotsOfAnswer(run, it)) putRestBack(run, it, f);
}

function putRestBack(run, it, { session, slot, index, sessionIndex }) {
  const head = headSlotOf(run, session.key, slot.key);
  if (head && (head.restSeconds !== slot.restSeconds || (head.restSource ?? 'plan') !== slot.restSource)) {
    slot.restSeconds = head.restSeconds;
    slot.restSource = head.restSource ?? 'plan';
    supersedeAdopted(run, it, adoptedOf(run, { slot: slot.key }).filter((a) => canonicalJson(editParts(a)) === canonicalJson(['rest'])));
    return;
  }
  const track = run.plan.prescription.tracks[slot.trackId];
  if (!track) return;
  const entry = typeof slot.entryId === 'string' ? run.entries.get(slot.entryId) ?? null : null;
  const before = { restSeconds: slot.restSeconds, restSource: slot.restSource };
  slot.restSeconds = restRange(run, entry, track) !== null ? straightRest(run, entry, track, slot.restSeconds) : defaultRest(run, entry, track);
  slot.restSource = 'plan';
  const at = `/sessions/${sessionIndex}/slots/${index}`;
  addItem(run, {
    kind: 'REFIT', scope: trackScope(track), paths: [`${at}/restSeconds`, `${at}/restSource`], from: before,
    to: { restSeconds: slot.restSeconds, restSource: slot.restSource }, reason: answerRefitReason(run, it), rule: 'progression.answers.putBack', auto: false,
  });
}

function putPairBack(run, it, found) {
  const session = found[0].session;
  const members = found.filter((f) => f.session === session).map((f) => f.slot);
  const heads = members.map((m) => headSlotOf(run, session.key, m.key));
  const adoptedNow = heads.every(Boolean) && heads.some((h, i) => h.supersetGroup !== members[i].supersetGroup || (h.supersetSource ?? 'plan') !== members[i].supersetSource);
  if (adoptedNow) {
    const fresh = Math.max(-1, ...session.slots.filter(inPair).map((s) => s.supersetGroup)) + 1;
    members.forEach((m, i) => {
      m.supersetGroup = heads[i].supersetGroup === null || heads[i].supersetGroup === undefined ? null : fresh;
      m.supersetSource = heads[i].supersetSource ?? 'plan';
      m.restSeconds = heads[i].restSeconds;
      m.restSource = heads[i].restSource ?? 'plan';
    });
    renumberSupersets(session);
    // The pair edit is undone when every slot it regrouped is one of the members put back; each member's rest edit is.
    const keys = new Set(members.map((m) => m.key));
    supersedeAdopted(run, it, arrayOf(run.rebased.adopted).filter((a) => isObject(a) && a.kind === 'superset' && a.scope?.session === session.key
      && strings(a.scope?.slots).length > 0 && strings(a.scope.slots).every((k) => keys.has(k))));
    for (const m of members) supersedeAdopted(run, it, adoptedOf(run, { slot: m.key }).filter((a) => canonicalJson(editParts(a)) === canonicalJson(['rest'])));
    return;
  }
  const snapshot = new Map();
  const si = run.plan.prescription.sessions.indexOf(session);
  session.slots.forEach((s, j) => snapshot.set(s, { path: `/sessions/${si}/slots/${j}`, view: slotView(s) }));
  splitPair(run, members, members.map((m) => (typeof m.entryId === 'string' ? run.entries.get(m.entryId) ?? null : null)));
  renumberSupersets(session);
  addRefitItems(run, answerRefitReason(run, it), snapshot, new Map(), 'progression.answers.putBack', false);
}

function putSlotBack(run, it, { session, slot, index }) {
  const p = run.plan.prescription;
  const own = arrayOf(run.rebased.adopted).filter((a) => isObject(a) && (a.scope?.slot ?? a.scope?.slotKey) === slot.key);
  const adopted = own.find((a) => typeof a.replaces === 'string' || a.added === true || a.kind === 'add') ?? null;
  const headSlot = typeof adopted?.replaces === 'string' ? headSlotOf(run, session.key, adopted.replaces) : null;
  if (headSlot) {
    const standIn = p.tracks[slot.trackId] ?? null;
    session.slots[index] = structuredClone(headSlot);
    const headTrack = run.head.prescription.tracks[headSlot.trackId];
    const track = p.tracks[headSlot.trackId];
    if (headTrack && (!track || track.state === 'RETIRED')) p.tracks[headSlot.trackId] = { ...structuredClone(headTrack), slots: [...new Set([...strings(headTrack.slots), headSlot.key])] };
    else if (track) track.slots = [...new Set([...strings(track.slots), headSlot.key])];
    if (standIn && standIn.trackId !== headSlot.trackId) retireIfUnused(run, standIn, slot.key);
    run.adoptedSlots.delete(slot.key);
    supersedeAdopted(run, it, own);
    return;
  }
  if (adopted && (adopted.added === true || adopted.kind === 'add')) {
    const before = run.changelog.length;
    answerDrop(run, it, [{ session, slot }]);
    if (run.changelog.length > before) supersedeAdopted(run, it, own);
    return;
  }
  const head = headSlotOf(run, session.key, slot.key);
  // A slot the rebase moved off a track that other sessions' slots share ([SYN 2.4] step 3 `splitOff`): its edit's
  // record names the new track and `splitFrom`, the head's track, whose values are the plan's to put back.
  const split = head === null || !isObject(run.head.prescription.tracks[head.trackId]) ? null
    : own.find((a) => a.splitFrom === head.trackId && a.scope?.trackId === slot.trackId && slot.trackId !== head.trackId) ?? null;
  if (split !== null && rejoinHeadTrack(run, it, slot, head, own, split)) return;
  const headTrack = run.head.prescription.tracks[split === null ? slot.trackId : head.trackId];
  if (run.pinned.has(slot.trackId) && headTrack) {
    // A split track keeps its own id, and no pending proposal: that stays with the head's track.
    p.tracks[slot.trackId] = {
      ...structuredClone(headTrack), trackId: slot.trackId, slots: strings(p.tracks[slot.trackId]?.slots ?? headTrack.slots), ...(split === null ? {} : { pending: null }),
    };
    run.pinned.delete(slot.trackId);
    // The head's track brings back every track-level edit of this run on it (values, sets, ranges, in any of its
    // slots); a set-structure edit also gets its slot's warm-up sets back, so each such edit is undone in full.
    const undone = adoptedOf(run, { trackId: slot.trackId }).filter((a) => editParts(a).length > 0 && editParts(a).every((k) => TRACK_EDIT_PARTS.has(k)));
    for (const a of undone) {
      if (!editParts(a).includes('sets')) continue;
      const at = findSlot(run, a.scope.slot ?? a.scope.slotKey);
      const was = at ? headSlotOf(run, at.session.key, at.slot.key) : null;
      if (at && was) at.slot.warmups = structuredClone(was.warmups);
    }
    supersedeAdopted(run, it, undone);
    return;
  }
  const track = p.tracks[slot.trackId];
  const listed = own.filter((a) => answerLists(it, a));
  const parts = new Set(listed.flatMap(editParts).filter((k) => UNPINNED_EDIT_PARTS.has(k)));
  if (parts.size > 0 && head && headTrack && track) {
    putEditBack(slot, track, head, headTrack, parts);
    supersedeAdopted(run, it, listed.filter((a) => editParts(a).length > 0 && editParts(a).every((k) => parts.has(k))));
    return;
  }
  run.suggestions.push({ code: 'ANSWER_NOT_APPLIED', params: { questionId: it.id, slot: slot.key, cause: 'no_plan_value' } });
}

// "Put plan's back" on a slot this run's rebase moved off a track that other sessions' slots share onto a track of its
// own (`record`, its track-level edit, names the new track and `splitFrom`, the head's track): when the answer lists
// that edit, or the edit pins the new track (an adopted value, which the head's track brings back whole, as for a
// track no split made), and the head's track carries no edit of this run that stays (the slots the user left alone
// kept it; when the user edited every slot of it, the edit of the slots that kept its id must be put back first), the
// slot goes back onto the head's track as the run has it (its load, counters and state, a repair of this run) with the
// head slot's warm-up sets, so its prescription is the head's again, and its open exposures follow it, so this run's
// decision of the head's track takes them. The new track keeps any other slot the user edited alike (their sessions'
// questions answer for those edits); left with none, it is retired, its pin dropped, and the overlays the split
// extended to it no longer list it. A rest the answer lists comes back as on any other slot. Returns false when the
// slot cannot go back: `putSlotBack` then puts the head track's values back on the slot's own track.
function rejoinHeadTrack(run, it, slot, head, own, record) {
  const listed = own.filter((a) => answerLists(it, a));
  if (!run.pinned.has(slot.trackId) && !listed.includes(record)) return false;
  if (run.pinned.has(head.trackId) || adoptedOf(run, { trackId: head.trackId }).some((a) => run.adoptedItems.get(a)?.kind === 'ADOPTED_EDIT' && editParts(a).some((k) => TRACK_EDIT_PARTS.has(k)))) return false;
  const p = run.plan.prescription;
  const splitId = slot.trackId;
  const headTrack = run.head.prescription.tracks[head.trackId];
  if (!isObject(p.tracks[head.trackId])) p.tracks[head.trackId] = structuredClone(headTrack);
  const track = p.tracks[head.trackId];
  // The rebase retires the head's track when only unmanaged slots still hold it; the slot put back makes it the
  // head's again.
  if (track.state === 'RETIRED' && headTrack.state !== 'RETIRED') Object.assign(track, { state: headTrack.state, stateSince: headTrack.stateSince, pending: headTrack.pending ?? null });
  const order = strings(headTrack.slots);
  const rank = (k) => (order.includes(k) ? order.indexOf(k) : order.length);
  track.slots = [...new Set([...strings(track.slots), slot.key])].sort((a, b) => rank(a) - rank(b));
  slot.trackId = head.trackId;
  slot.warmups = structuredClone(head.warmups);
  run.exposures = run.exposures.map((x) => (x.slotKey === slot.key && x.trackId === splitId ? { ...x, trackId: head.trackId } : x));
  for (const e of Object.values(run.plan.runtime.exposures)) {
    if (isObject(e) && e.slotKey === slot.key && e.trackId === splitId && e.decisionId === null) e.trackId = head.trackId;
  }
  const rests = listed.filter((a) => canonicalJson(editParts(a)) === canonicalJson(['rest']));
  if (rests.length > 0) {
    slot.restSeconds = head.restSeconds;
    slot.restSource = head.restSource ?? 'plan';
  }
  supersedeAdopted(run, it, [record, ...rests]);
  const split = p.tracks[splitId];
  if (!isObject(split)) return true;
  retireIfUnused(run, split, slot.key);
  if (split.state !== 'RETIRED') return true;
  run.pinned.delete(splitId);
  if (run.head.prescription.tracks[splitId] !== undefined) return true;
  for (const o of Object.values(p.overlays ?? {})) {
    if (isObject(o?.scope) && strings(o.scope.tracks).includes(splitId)) o.scope = { ...o.scope, tracks: strings(o.scope.tracks).filter((t) => t !== splitId) };
  }
  return true;
}

// The parts of 4.13's `adopted` kinds ([SYN 2.4] steps 3 and 4) that pin no track: an adopted set structure (the
// working-set count and the warm-up sets), rep range or rest.
const UNPINNED_EDIT_PARTS = new Set(['sets', 'range', 'rest']);
// The parts that live on the track (a set-structure edit also moves its slot's warm-up sets).
const TRACK_EDIT_PARTS = new Set(['sets', 'range', 'values']);

// Whether an answered question was raised for an adopted edit: its diff items, or for an edit without items its
// `kind:scope` key, are among the question's `itemKeys`, as [SYN 2.3.10] names a question's sources; a question that
// lists no items is about every edit of its slots.
function answerLists(it, a) {
  if (it.items.length === 0) return true;
  const items = strings(a.items);
  return (items.length > 0 ? items : [`${a.kind}:${canonicalJson(a.scope ?? {})}`]).some((k) => it.items.includes(k));
}

// "Put plan's back" on an edit adopted this run that pins nothing: the head's set structure (working sets, back-off
// sets and the slot's warm-up sets), rep ranges and target, or rest come back; the rest of the track (its load,
// counters and state, a repair of this run) stays as the run has it.
function putEditBack(slot, track, head, headTrack, parts) {
  const rx = headTrack.rx;
  if (parts.has('sets')) {
    track.rx.sets = rx.sets;
    track.base.sets = headTrack.base.sets;
    if (isObject(track.rx.backoff) || isObject(rx.backoff)) {
      track.rx.backoff = isObject(rx.backoff) ? { ...structuredClone(isObject(track.rx.backoff) ? track.rx.backoff : rx.backoff), sets: rx.backoff.sets } : null;
    }
    slot.warmups = structuredClone(head.warmups);
  }
  if (parts.has('range')) {
    track.rx.repRange = structuredClone(rx.repRange);
    track.base.repRange = structuredClone(headTrack.base.repRange);
    track.rx.target = rx.target;
    if (isObject(track.rx.topSet) && isObject(rx.topSet)) track.rx.topSet = { ...track.rx.topSet, repRange: structuredClone(rx.topSet.repRange), target: rx.topSet.target };
    if (isObject(track.rx.backoff) && isObject(rx.backoff)) track.rx.backoff = { ...track.rx.backoff, repRange: structuredClone(rx.backoff.repRange) };
  }
  if (parts.has('rest')) {
    slot.restSeconds = head.restSeconds;
    slot.restSource = head.restSource ?? 'plan';
  }
}

// Targets for an exercise the user swapped in or added in the app (`needsTargets`, [SYN 2.4] step 2; [PRO 2.22]: the
// fields no app edit can set are the engine's, and a swapped-in or added exercise gets them under `profile'` when its
// track is created, T1 or T2). For a database entry: the method (`methodFor`), the generator's range and effort for
// it, the slot's cautions, extra reserve and up to three pool-safe alternatives, the grid, and the starting load of the
// strength module capped at the weights Hevy prefilled (history prefill is never a prescription, R-09-028); the set
// count, the rest (`restSource` user) and the pair stay as the rebase adopted them. Without the strength input the
// track calibrates (T2); an exercise of unknown or unplannable type, or outside the database, stays as the rebase made
// it. A CALIBRATED item covers the changes.
function applyNeedsTargets(run) {
  for (const a of arrayOf(run.rebased.adopted)) {
    if (!isObject(a) || a.needsTargets !== true || a.typeUnknown === true || a.unmanaged === true) continue;
    const key = a.scope?.slot ?? a.scope?.slotKey;
    const found = typeof key === 'string' ? findSlot(run, key) : null;
    if (!found || found.slot.managed !== true) continue;
    const { session, slot, index, sessionIndex } = found;
    const entryId = typeof a.to?.entryId === 'string' ? a.to.entryId : slot.entryId;
    const entry = typeof entryId === 'string' ? run.entries.get(entryId) ?? null : null;
    const standIn = run.plan.prescription.tracks[slot.trackId];
    if (!entry || !standIn || readSideType(entry.hevy?.type) !== readSideType(slot.templateType)) continue;
    const before = rxView(standIn);
    // D-091: an exercise swapped in in the app fills the anchor of the slot it replaced (the rebase gives its slot the
    // origin `adopted`), so a beginner's compound anchor lift gets the build's linear track.
    const replaced = typeof a.replaces === 'string' ? headSlotOf(run, session.key, a.replaces) : null;
    const rx = prescribeSwapIn(run, entry, standIn, anchorOf([slot, replaced]));
    const unit = unitFor(run, entry);
    const type = readSideType(entry.hevy?.type);
    const perImplement = entry.implements === 2 && run.plan.profile?.equipment?.dumbbellConvention === 'pair_total' ? 2 : 1;
    const start = cappedAtPrefill(startFor(run, entry, rx, slot.key), arrayOf(a.prefill).map((s) => ({ weightKg: typeof s?.weightKg === 'number' ? s.weightKg / perImplement : null })), type);
    run.plan.prescription.tracks[standIn.trackId] = createTrack({
      trackId: standIn.trackId, slots: strings(standIn.slots), rx: rx.rx, start, grid: gridForEntry(run, entry, unit), entry, unit,
      method: rx.method, version: run.version, repClass: repClassOf(run, entry), bodyweightC: BODYWEIGHT_TYPES.has(type) ? bodyweightC(run.plan.profile, unit, run.R) : null,
      lowerBody: lowerBodyOf(run, entry), loadSetAt: run.writeAt,
    }, run.R);
    noteWeekOne(run, standIn.trackId);
    const { cautionIds, extraRir } = cautionsFor(run, entry);
    const inSession = new Set(session.slots.map((s) => s.entryId).filter(Boolean));
    slot.entryId = entry.id;
    slot.scheme = rx.method;
    slot.cautionIds = cautionIds;
    slot.extraRir = extraRir;
    slot.alternatives = arrayOf(entry.swaps).map((s) => s?.entryId).filter((id) => typeof id === 'string' && !inSession.has(id))
      .filter((id) => run.entries.has(id) && poolFailure(run, run.entries.get(id)) === null).slice(0, MAX_ALTERNATIVES);
    const at = `/sessions/${sessionIndex}/slots/${index}`;
    addItem(run, {
      kind: 'CALIBRATED', scope: { session: session.key, slot: slot.key, trackId: standIn.trackId },
      paths: [...trackPaths(standIn.trackId), `/tracks/${standIn.trackId}/base`, `${at}/entryId`, `${at}/scheme`, `${at}/cautionIds`, `${at}/extraRir`, `${at}/alternatives`],
      from: before, to: rxView(run.plan.prescription.tracks[standIn.trackId]), reason: { code: 'APP_EXERCISE_TARGETS', params: { entryId: entry.id } },
      rule: 'progression.adopted.targets', auto: true,
    });
  }
}

// The strength module's starting load never above what Hevy prefilled for the exercise (for assistance, never less
// assistance than the least it prefilled): prefill is history, not a prescription.
function cappedAtPrefill(start, prefill, type) {
  const weights = arrayOf(prefill).map((s) => s?.weightKg).filter((w) => typeof w === 'number' && Number.isFinite(w));
  const kg = start?.start?.weightKg;
  if (weights.length === 0 || typeof kg !== 'number' || !Number.isFinite(kg)) return start;
  const capped = structuredClone(start);
  capped.start.weightKg = type === 'bodyweight_assisted' ? Math.max(kg, Math.min(...weights)) : Math.min(kg, Math.max(...weights));
  if (capped.start.weightKg !== kg && isObject(capped.start.display)) delete capped.start.display;
  return capped;
}

function headSlotOf(run, sessionKey, slotKey) {
  const session = arrayOf(run.head.prescription?.sessions).find((s) => s.key === sessionKey);
  return arrayOf(session?.slots).find((s) => s.key === slotKey) ?? null;
}

function answerRefitReason(run, it) {
  return { code: run.profileChanged ? 'PROFILE_CHANGE' : 'INPUT_CHANGE', params: { questionId: it.id, codes: answerReason(it).params.codes } };
}

// The inputs other than the profile changed since the head was validated: its stamp no longer holds for the head's
// own profile (a tuned rules file, a database or taxonomy release, a re-synced catalog that moves a template of the
// plan, a lapsed Pro subscription). APPLY_RULES only makes such a run one with input.
function inputsChanged(run) {
  return !stampHolds(run, run.base.profile);
}

// [PRO 2.22] step 4's test (DESIGN.md 4.15): the stamp holds for `profile` and the current inputs when `stampMatches`
// (4.12) accepts it: `inputsHash` of the profile, the rules and database hashes, the taxonomy version, the phrasebook
// hash and `isPro` equals the stamp's `inputsSha256`, and every active slot of the stamped prescription still resolves
// to the template it holds. The plan hash is not compared: the candidate holds this run's own changes.
function stampHolds(run, profile) {
  const stamp = run.stamp;
  if (!isObject(stamp) || stamp.passed !== true || !isObject(run.stampPrescription)) return false;
  let planSha256;
  try {
    planSha256 = contentHash(run.stampPrescription);
  } catch (error) {
    if (error?.code === 'NON_FINITE_NUMBER') return false;
    throw error;
  }
  return stampMatches({ prescription: run.stampPrescription, validation: { ...stamp, planSha256 } }, { ...stampContext(run), profile });
}

function stampContext(run) {
  return {
    rules: run.R, db: run.db, taxonomy: run.taxonomy, phrasebook: run.x.phrasebook ?? null, account: isObject(run.x.account) ? run.x.account : null,
    resolution: run.resolution, catalog: run.x.catalog ?? null,
  };
}

// [PRO 2.22] step 3: every head slot whose entry no longer passes the pool takes its best replacement; what the user
// swapped in or added in the app this run is the validator's question instead. Slots are settled one at a time in plan
// order, each on the candidate holding those before it (D-033), and the slots of one track that take the same swap
// share one new track ([PRO 2.1]); a layout the generator gives (DROP_AND_REDISTRIBUTE) replaces the sessions, so the
// slots are read again after each one.
function safetySwaps(run) {
  const handled = new Set();
  const redistributed = new Set();
  for (;;) {
    const next = activeSlots(run).find(({ session, slot }) => !handled.has(`${session.key}|${slot.key}|${slot.entryId}`) && needsSafetySwap(run, slot));
    if (!next) return;
    handled.add(`${next.session.key}|${next.slot.key}|${next.slot.entryId}`);
    safetySwap(run, next.session, next.slot, redistributed);
  }
}

function needsSafetySwap(run, slot) {
  if (!slot.managed || !slot.entryId || run.adoptedSlots.has(slot.key)) return false;
  const entry = run.entries.get(slot.entryId);
  return entry !== undefined && poolFailure(run, entry) !== null;
}

// One slot of [PRO 2.22] step 3. Its options are the pool-safe swaps in step 3's order, then DROP (blocked by C6 for a
// session's last managed exercise), each checked by the validator before it is offered (`validatorOk`, 2.22 "Every
// option above"): applied on a copy of the candidate and re-fitted as 2.16 step 10 re-fits, an option is blocked by
// the first check that no decision relaxes (a `block`, C7's MUSCLE_ZERO among them) failing there and not on the
// candidate without it. A `decision`-class check the option breaks (C5, C8 to C12, C21) is step 5's case (b), whose
// restructure or KEEP_AS_IS settles it, as after a database release. When no swap passes and a volume or balance
// check blocks the drop, DROP_AND_REDISTRIBUTE ("when the validator needs the volume elsewhere") is the generator's
// layout without the track (GeneratorApi.restructure, SKIP's member for a track's DROP_AND_REDISTRIBUTE), priced by
// the generator. The candidate holds the accepted option when it passes, else the first that passes; with none the
// slot stays, so step 5 restructures (C6 recorded for a session's last exercise; the slot's own block otherwise).
function safetySwap(run, session, slot, redistributed) {
  const entry = run.entries.get(slot.entryId);
  const cause = poolFailure(run, entry);
  const reasonCode = run.profileChanged ? 'PROFILE_CHANGE' : 'INPUT_CHANGE';
  const reason = { code: reasonCode, params: { cause } };
  const scope = { session: session.key, slot: slot.key };
  const trigger = { slot: slot.key, entryId: entry.id, cause };
  const id = proposalId('SAFETY_SWAP', scope, trigger);
  // D-091: the slots of the track that leave the pool with this one share the exercise swapped in (`swapSlot`), so the
  // anchor any of them fills decides its method for all of them, whichever is settled first.
  const anchor = anchorOf(slotsOfTrack(run, slot.trackId).filter((s) => s === slot || needsSafetySwap(run, s)));
  const options = swapCandidates(run, entry, session, slot, cause)
    .map((c, i) => option(i === 0 ? 'SWAP' : `SWAP_${i + 1}`, swapEffect(run, c, anchor, slot.trackId)));
  const last = onlyManaged(session, slot);
  options.push(option('DROP', {}, last ? 'C6' : null));
  const apply = (r, o) => {
    const at = findSlot(r, slot.key);
    if (!at) return;
    if (o.id === 'DROP') dropSlot(r, at.session, at.slot, reason, 'progression.safetySwap.drop', true);
    else swapSlot(r, at.session, at.slot, r.entries.get(o.effect.entryId), reason, 'progression.safetySwap', true, anchor);
  };
  let dropBlock = null;
  if (validatorReady(run)) {
    const base = candidateFailures(run);
    for (const o of options) {
      if (!o.validatorOk) continue;
      const blocked = optionFailure(run, (trial) => apply(trial, o), base, true);
      if (blocked === null) continue;
      o.validatorOk = false;
      o.blockedBy = blocked.code;
      if (o.id === 'DROP') dropBlock = blocked;
    }
  }
  let layout = null;
  if (dropBlock !== null && VOLUME_CHECKS.has(dropBlock.code) && !redistributed.has(slot.trackId) && !options.some((o) => o.validatorOk)) {
    redistributed.add(slot.trackId);
    const offered = redistributeOption(run, slot.trackId);
    layout = offered.layout;
    options.push(offered.option);
  }
  const decision = run.decisions[id];
  let chosen = options.find((o) => o.validatorOk) ?? null;
  if (decision?.action === 'accept' && typeof decision.option === 'string') {
    const picked = options.find((o) => o.id === decision.option);
    if (!picked) run.suggestions.push({ code: 'OPTION_UNKNOWN', params: { proposalId: id, option: decision.option } });
    else if (!picked.validatorOk) run.suggestions.push({ code: 'OPTION_BLOCKED', params: { proposalId: id, option: picked.id, blockedBy: picked.blockedBy ?? null } });
    else chosen = picked;
  }
  if (chosen === null) {
    if (last) run.unswappable.push(failure('C6', { session: session.key }, { slot: slot.key, detail: findingDetail('NO_MANAGED_EXERCISE', 'block', { session: session.key }, { slot: slot.key }) }));
    return;
  }
  if (chosen.id === 'DROP_AND_REDISTRIBUTE') adoptPrescription(run, layout.prescription, reason, 'progression.safetySwap.redistribute', layout.instructions);
  else apply(run, chosen);
  const proposal = makeProposal({ kind: 'SAFETY_SWAP', scope, trigger, reason: { code: cause.toUpperCase(), params: { reason: reasonCode } }, options, recommended: chosen.id, openedIn: run.version });
  proposal.status = 'accepted';
  run.runProposals.set(proposal.proposalId, proposal);
}

// A safety swap's DROP_AND_REDISTRIBUTE: the generator's recommended passing layout without the track (as SKIP's,
// `skipLayout`), kept so that choosing the option applies the layout offered. Like SKIP's (`skipGeneratorOption`; D-071,
// final coach finding P11L-01), it names each exercise the layout puts in a session that does not hold it now
// (`added`, `layoutAdded`) beside those it takes out (`removed`), and, when no layout passes, is blocked by the plan
// check a layout would break or NO_FITTING_RESTRUCTURE (`layoutBlock`), never the generator's own failure code.
function redistributeOption(run, trackId) {
  if (typeof run.generator?.restructure !== 'function') return { option: option('DROP_AND_REDISTRIBUTE', { generated: true }, 'NO_GENERATOR'), layout: null };
  const generated = callRestructure(run, { kind: 'SKIP', reason: 'SAFETY_SWAP', option: 'DROP_AND_REDISTRIBUTE', trackId, poolSafe: true });
  const layout = skipLayout(generated, null);
  if (!layout) return { option: option('DROP_AND_REDISTRIBUTE', { generated: true }, layoutBlock(generated.options)), layout: null };
  return { option: option('DROP_AND_REDISTRIBUTE', { ...(isObject(layout.effect) ? layout.effect : {}), generated: true, generatorOption: layout.id, added: layoutAdded(run, layout) }), layout };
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
// an injury cause, a stress past a reported injury's limit included, and for `pain`; same stimulus or home-minimal
// first for equipment; the database's own order for any other cause, an archived template, a must-exclude, a health
// limit or a preference), then the slot's alternatives, then the generator's best pool entry for the slot. For `pain`
// (the PAIN proposal's SWAP and a swap requested for pain, [PRO 2.12] and 2.22 step 6) each candidate must also be no
// harsher than the entry (DESIGN.md 6a, 8.1 change 122), so a floor entry may have none.
// `held`: the entry ids no candidate may be, by default those of the slot's session; a track-wide swap (PAIN, SKIP)
// passes those of every session that holds the track (`heldWithTrack`), since it replaces the exercise in all of them.
// For `pain` an exercise the database ranks only as harder than the entry (select.mjs `isHarderSwap`: the entry lists
// it only as `harder`, or, one it does not list, a chain of such rankings leads to it, such as an exercise that lists
// the entry as `easier` with no tie by equipment) is never a candidate, from the swaps, the alternatives or the
// generator's pick (D-071; Stage 6 P7-04: a lifter stopping for pain on the negative pull-up was offered the full
// pull-up; Stage 7 P7-S7-05: the test is symmetric), as the SWAP line never names one (`noteSwapIds`,
// `noteSwapOptions`).
function swapCandidates(run, entry, session, slot, cause, held = null) {
  const inSession = held ?? new Set(session.slots.map((s) => s.entryId).filter(Boolean));
  const swaps = arrayOf(entry.swaps).filter((s) => typeof s?.entryId === 'string');
  const preferred = cause === 'equipment' ? ['same_stimulus_other_equipment', 'home_minimal'] : INJURY_CAUSES.has(cause) ? ['joint_friendlier'] : [];
  const ordered = [
    ...swaps.filter((s) => strings(s.reasons).some((r) => preferred.includes(r))),
    ...swaps.filter((s) => !strings(s.reasons).some((r) => preferred.includes(r))),
  ].map((s) => s.entryId);
  const out = [];
  const consider = (id) => {
    const e = run.entries.get(id);
    if (!e || e.status === 'retired' || inSession.has(id) || out.some((c) => c.id === id)) return;
    if (cause === 'pain' && (isHarderSwap(id, entry, run.entries) || !isNoHarsher(e, entry))) return;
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

// [PRO 2.12] PAIN's recommendation order: stop and swap, else stop, for sharp, increasing or lingering pain or pain
// that got worse; otherwise keep it reduced first.
function painOrder(report) {
  return report?.status === 'worse' || SWAP_FIRST_QUALITIES.has(report?.quality) ? ['SWAP', 'DROP', 'KEEP_REDUCED'] : ['KEEP_REDUCED', 'SWAP', 'DROP'];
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
  const inputsAlone = !byFields && run.inputsChanged && causedByInputs(run, mark, failing);
  const reason = restructureReason(run, byFields, inputsAlone);
  const pinned = pinnedSlots(run, { poolSafe: true });
  const result = callGenerator(run, 'restructure', {
    plan: run.plan, profile: generatorProfile(run, run.plan.profile, pinned), head: run.head, reason, kind: 'PROFILE_RESTRUCTURE', failing: failing.map(publicFailure),
    pinned, exclude: droppedList(run), orders: userOrderList(run), profileEffects: true, runAt: run.runAt, db: run.db, rules: run.R, resolution: run.resolution, taxonomy: run.taxonomy,
  });
  const generated = generatedOptions(result);
  const before = weeklyVolume(run, run.plan);
  const options = generated.map((o) => {
    const effect = { ...(isObject(o.effect) ? o.effect : {}), generated: true };
    const volume = before === null ? null : volumeChange(run, before, o.prescription);
    if (volume !== null) effect.volume = volume;
    const reordered = orderChanges(run, o.prescription);
    if (reordered.length > 0) effect.reordered = reordered;
    return option(o.id, effect, o.validatorOk === false ? (o.blockedBy ?? 'VALIDATION') : null);
  });
  // KEEP_CURRENT (and with it decline and defer) only when the current plan, re-fitted, passes every check under
  // profile' and the current inputs; never when this run adds a medical conservative reason, whose beginner band must
  // lower the volume (edge case 65, R-10-053), and not when the band changed while the volume could not be counted.
  const keepCurrent = byFields && failing.length === 0 && !addsMedicalReason(run.base.profile, run.plan.profile)
    && (checks.volumeCounted || !bandChanged(run, run.base.profile, run.plan.profile));
  if (keepCurrent) options.push(option('KEEP_CURRENT', {}));
  // `conservative` and `acceptedDecisions` follow from the other fields (withFlags; an accepted volume decision without
  // its amount dropped with a band change, `withoutStaleVolumeDecisions`), so undoing a field restores them with it.
  const undoable = deferred ? [] : fields.filter((f) => !SAFETY_FIELDS.has(f) && f !== 'conservative' && f !== 'acceptedDecisions');
  if (undoable.length > 0 && checksUnder(run, mark.plan, undoneProfile(run, undoable)).length === 0) {
    options.push(option('UNDO_CHANGE', { fields: undoable }));
  }
  if (inputsAlone && failing.every((f) => DECISION_CLASS_CHECKS.has(f.code))) {
    options.push(option('KEEP_AS_IS', { failing: failing.map(failureKey), decisions: keepAsIsDecisions(run, failing) }));
  }
  if (!options.some((o) => o.validatorOk)) {
    const blockedBy = [...new Set(options.map((o) => o.blockedBy).filter(Boolean))].sort();
    fail('VALIDATION_FAILED', 'No restructure option passes the checks under the changed profile or inputs.', {
      failing: failing.map(publicFailure), blockedBy, findings: blockingFindings(run, failing, generated),
    });
  }
  const trigger = deferred ? deferred.trigger : { reason, fields, failing: failing.map(failureKey) };
  const proposal = makeProposal({
    kind: 'PROFILE_RESTRUCTURE', scope: {}, trigger, reason: { code: reason, params: { fields, failing: failing.map(publicFailure) } }, options,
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

// The reason a PROFILE_RESTRUCTURE gives [PRO 2.22] step 5: INPUT_CHANGE only for a breach that the changed inputs
// alone cause, PROFILE_CHANGE for a case (a) change or any other breach in a run that changed the profile, and
// VALIDATOR_ANSWER for a breach of the plan's own values that only this run's answers brought (2.16 step 3).
function restructureReason(run, byFields, inputsAlone) {
  if (inputsAlone) return 'INPUT_CHANGE';
  return byFields || run.profileChanged ? 'PROFILE_CHANGE' : 'VALIDATOR_ANSWER';
}

// VALIDATION_FAILED's `details.findings` (DESIGN.md 5.1, 8.1 change 108): the blocking findings of 4.12 with their
// code, severity, scope and params and their check, one per code and scope: those the re-fitted head fails on its own
// slots and values, then those of each generated option the validator blocks, laid out on a copy of the candidate as
// an accepted option would be.
function blockingFindings(run, failing, generated) {
  const out = new Map();
  const add = (f) => {
    const d = f.detail;
    if (!isObject(d)) return;
    const key = `${d.code}|${canonicalJson(d.scope)}`;
    if (!out.has(key)) out.set(key, { check: f.code, ...structuredClone(d) });
  };
  for (const f of failing) add(f);
  for (const o of generated) {
    if (o.validatorOk !== false || !validatorReady(run)) continue;
    const trial = optionTrial(run);
    adoptPrescription(trial, o.prescription, { code: 'VALIDATION_TRIAL', params: {} }, 'progression.restructure.trial', o.instructions);
    refit(trial);
    for (const f of validatorFailures(trial, trial.plan)) add(f);
  }
  return [...out.values()].sort((a, b) => checkNumber(a.check) - checkNumber(b.check) || cmp(a.code, b.code) || cmp(canonicalJson(a.scope), canonicalJson(b.scope)));
}

function applyRestructureChoice(run, chosen, generated, reason) {
  if (!chosen || chosen.id === 'KEEP_CURRENT' || chosen.id === 'UNDO_CHANGE') return;
  if (chosen.id === 'KEEP_AS_IS') {
    keepAsIs(run, chosen.effect.decisions);
    return;
  }
  const picked = generated.find((o) => o.id === chosen.id);
  if (!picked) return;
  takeOptionEffects(run, picked, reason, 'progression.restructure.profile');
  adoptPrescription(run, picked.prescription, reason, 'progression.restructure', picked.instructions);
}

// The profile fields a generator option changes: a priced option's ([GEN 2.12]; DESIGN.md 5.3, an option's `change`),
// and the schedule a fewer-days layout was laid out for (`fewerDaysEffect`).
const OPTION_PROFILE_FIELDS = Object.freeze(['exercisesPerSession', 'sessionCapMin', 'supersets', 'schedule']);

// The profile side of a generator option the run takes (DESIGN.md 4.15 GeneratorApi, asked with `profileEffects`): the
// priced fields of `effect.profile`, where a new cap drops an accepted CAP_OVERRIDE (C5), and the decisions of
// `effect.decisions` that the option's layout relies on, accepted as the user may at build (11.3 step 6, section 9),
// in one PROFILE_UPDATE item; a decision the profile already holds keeps its record. The preview lists both with the
// option, so the user takes them with it. No option overrides the cap: a CAP_OVERRIDE among the decisions is not
// recorded ([PRO 2.22] step 5, "never overridden").
function takeOptionEffects(run, picked, reason, rule) {
  const effect = isObject(picked?.effect) ? picked.effect : {};
  const change = isObject(effect.profile) ? effect.profile : {};
  const fields = OPTION_PROFILE_FIELDS.filter((k) => Object.hasOwn(change, k));
  const decisions = arrayOf(effect.decisions).filter((d) => isObject(d) && typeof d.code === 'string' && d.code !== 'CAP_OVERRIDE');
  if (fields.length === 0 && decisions.length === 0) return;
  const before = run.plan.profile;
  const profile = structuredClone(before);
  for (const k of fields) profile[k] = structuredClone(change[k]);
  const same = (a, b) => a?.code === b.code && canonicalJson(a?.scope ?? {}) === canonicalJson(b.scope ?? {});
  // An option's decision with an amount deeper than the one the profile holds for the same code and scope (a shortfall
  // accepted at the build that the option's layout deepens, Stage 6 finding P5-06) replaces it, so the record covers
  // what the user takes with the option; a held one that already covers it keeps its record.
  const deeper = (held, d) => Number.isFinite(d.value) && Number.isFinite(held?.value) && d.value > held.value;
  const unique = decisions.filter((d, i) => decisions.findIndex((x) => same(x, d)) === i);
  const replaced = arrayOf(profile.acceptedDecisions).filter((h) => unique.some((d) => same(h, d) && deeper(h, d)));
  const kept = arrayOf(profile.acceptedDecisions)
    .filter((d) => !(fields.includes('sessionCapMin') && d?.code === 'CAP_OVERRIDE') && !replaced.includes(d));
  const added = unique.filter((d) => !kept.some((k) => same(k, d)));
  if (added.length > 0 && !Number.isFinite(parseInstant(run.writeAt))) fail('INPUT_INVALID', 'Recording an accepted decision needs the instant of the run (runAt).');
  const at = added.length > 0 ? isoDay(dayOf(run.writeAt)) : null;
  profile.acceptedDecisions = [
    ...kept,
    ...added.map((d) => ({ code: d.code, scope: structuredClone(isObject(d.scope) ? d.scope : {}), choice: 'accept', ...(Number.isFinite(d.value) ? { value: d.value } : {}), at })),
  ];
  run.plan.profile = withFlags(profile);
  const changed = changedProfileFields(before, run.plan.profile);
  if (changed.length === 0) return;
  run.profileChanged = true;
  run.changedFields = [...new Set([...run.changedFields, ...changed])].sort();
  addItem(run, {
    kind: 'PROFILE_UPDATE', scope: { fields: changed }, paths: [], from: null, to: null,
    reason: { code: reason.code, params: { ...(reason.params ?? {}), option: picked.id, fields: changed, decisions: [...new Set(added.map((d) => d.code))].sort() } },
    rule, auto: false,
  });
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
  recordDecisions(run, arrayOf(decisions), { code: 'KEEP_AS_IS', params: {} }, 'progression.restructure.keepAsIs');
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
  run.weekOne = new Map(mark.weekOne);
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
  // Back on the head's band, the volume decisions the band change dropped hold again (P5-06).
  if (!bandChanged(run, run.base.profile, profile)) {
    const list = arrayOf(profile.acceptedDecisions);
    const same = (a, b) => a?.code === b?.code && canonicalJson(a?.scope ?? {}) === canonicalJson(b?.scope ?? {});
    const merged = [...list];
    arrayOf(run.base.profile.acceptedDecisions).forEach((d, i) => {
      if (VOLUME_DECISION_CODES.has(d?.code) && !list.some((x) => same(x, d))) merged.splice(Math.min(i, merged.length), 0, structuredClone(d));
    });
    if (merged.length > list.length) profile.acceptedDecisions = merged;
  }
  return withFlags(profile);
}

// The checks a copy of `snapshot` fails under `profile` after the safety swaps and a trial of the re-fit, on its own
// slots and values (`ownFailures`).
function checksUnder(run, snapshot, profile) {
  const fields = changedProfileFields(run.base.profile, profile);
  const failing = swappedTrialFailures(run, structuredClone(snapshot), profile, fields);
  const reverted = revertAdopted(run, snapshot);
  if (reverted === null) return failing;
  return ownFailures(failing, swappedTrialFailures(run, reverted, profile, fields));
}

function swappedTrialFailures(run, plan, profile, fields) {
  plan.profile = structuredClone(profile);
  const trial = trialRun(run, plan, fields, new Set());
  safetySwaps(trial);
  refit(trial);
  return [...trial.unswappable, ...planChecks(trial).failing];
}

// The checks the current candidate fails after a trial of the re-fit [PRO 2.22] step 5 (b), on a copy, on its own
// slots and values: a failure counts only when it also occurs with this run's adopted app edits taken back out
// (`revertAdopted`, then step 3 for the head exercises that brings back), since what the user changed in the app this
// run is the validator's question (DESIGN.md 8.17, section 9 "At recalculation"; R-09-029), however a session-wide or
// muscle-wide check (C5, C7 to C12) reports it.
function refittedChecks(run) {
  const trial = trialRun(run, structuredClone(run.plan), run.changedFields, new Set(run.swappedSlots));
  refit(trial);
  const checks = planChecks(trial);
  const reverted = revertAdopted(run, run.plan);
  if (reverted === null) return checks;
  const own = trialRun(run, reverted, run.changedFields, new Set(run.swappedSlots));
  if (run.profileChanged || run.inputsChanged) safetySwaps(own);
  refit(own);
  return { failing: ownFailures(checks.failing, [...own.unswappable, ...planChecks(own).failing]), volumeCounted: checks.volumeCounted };
}

function ownFailures(failing, withoutEdits) {
  const keys = new Set(withoutEdits.map(failureKey));
  return failing.filter((f) => keys.has(failureKey(f)));
}

// A copy of `plan` with this run's adopted app edits (the sync's rebase, [SYN 2.4]: the head's prescription against the
// rebased one) taken back to the head's values wherever the run has not changed them since: an exercise the user swapped
// in or added leaves, a head exercise the app removed or swapped away comes back (unless this run's answer dropped the
// exercise that replaced it), and every slot, session field and track the rebase changed returns to the head's. This
// run's answers, safety swaps and other changes stay. Null when the rebase adopted nothing.
function revertAdopted(run, plan) {
  const adopted = arrayOf(run.rebased.adopted).filter(isObject);
  if (adopted.length === 0) return null;
  const head = run.head.prescription;
  const base = run.base.prescription;
  const same = (a, b) => canonicalJson(a ?? null) === canonicalJson(b ?? null);
  const out = structuredClone(plan);
  const p = out.prescription;
  for (const [id, h] of Object.entries(head.tracks ?? {})) {
    const b = base.tracks?.[id];
    if (same(h, b) || !(p.tracks[id] === undefined || same(p.tracks[id], b))) continue;
    p.tracks[id] = structuredClone(h);
  }
  const replacedBy = new Map();
  for (const a of adopted) {
    const slot = a.scope?.slot ?? a.scope?.slotKey;
    if (typeof a.replaces === 'string' && typeof slot === 'string') replacedBy.set(a.replaces, slot);
  }
  for (const session of p.sessions) {
    const hs = arrayOf(head.sessions).find((s) => s.key === session.key);
    const bs = arrayOf(base.sessions).find((s) => s.key === session.key);
    if (!hs || !bs || same(hs, bs)) continue;
    for (const k of new Set([...Object.keys(hs), ...Object.keys(bs)])) {
      if (k === 'slots' || same(hs[k], bs[k]) || !same(session[k], bs[k])) continue;
      if (Object.hasOwn(hs, k)) session[k] = structuredClone(hs[k]);
      else delete session[k];
    }
    const headSlots = new Map(hs.slots.map((s) => [s.key, s]));
    const baseSlots = new Map(bs.slots.map((s) => [s.key, s]));
    const slots = [];
    for (const s of session.slots) {
      const h = headSlots.get(s.key);
      const b = baseSlots.get(s.key);
      if (!h && b) continue;
      slots.push(h && b && same(s, b) && !same(h, b) ? structuredClone(h) : s);
    }
    hs.slots.forEach((h, i) => {
      if (baseSlots.has(h.key) || slots.some((s) => s.key === h.key)) return;
      const by = replacedBy.get(h.key);
      if (by !== undefined && !session.slots.some((s) => s.key === by)) return;
      slots.splice(Math.min(i, slots.length), 0, structuredClone(h));
    });
    session.slots = slots;
  }
  return out;
}

function trialRun(run, plan, fields, swappedSlots) {
  return {
    ...run, plan, profileChanged: fields.length > 0, changedFields: fields, changelog: [], suggestions: [],
    runProposals: new Map(), swappedSlots, swapTracks: new Map(), weekOne: new Map(run.weekOne), keptReduced: new Map(run.keptReduced ?? []), unswappable: [],
  };
}

// A copy of the run on which an option is tried: the candidate and the run state an option changes are copied, so the
// run itself is never touched.
function optionTrial(run) {
  return {
    ...run, plan: structuredClone(run.plan), changelog: [], suggestions: [], questions: [], runProposals: new Map(),
    swappedSlots: new Set(run.swappedSlots), swapTracks: new Map(run.swapTracks), weekOne: new Map(run.weekOne),
    keptReduced: new Map(run.keptReduced ?? []), unswappable: [...run.unswappable],
  };
}

// The check that blocks an option on the candidate as [PRO 2.16] step 10 builds it ([PRO 2.12] options, 2.16 step 9,
// DESIGN.md section 9): `apply` makes the option's change on a trial copy, which is re-fitted when step 10 re-fits
// ([PRO 2.22] step 4, as step 5's trial re-fits the head); the option is blocked by the first check that fails there
// and does not fail on the same candidate without it. Null when it passes, or when the validator cannot run (the run's
// own guards then stand).
function optionBlock(run, apply, base = null) {
  return optionFailure(run, apply, base)?.code ?? null;
}

// The failing check `optionBlock` names, as a failure with its finding; with `blockOnly`, only a finding no accepted
// decision can relax (severity `block`) counts.
function optionFailure(run, apply, base = null, blockOnly = false) {
  if (!validatorReady(run)) return null;
  return optionFailures(run, apply, base, blockOnly)[0] ?? null;
}

// Every failing check the option brings, in check order (`optionFailure` names the first); empty when it passes, or
// when the validator cannot run.
function optionFailures(run, apply, base = null, blockOnly = false) {
  if (!validatorReady(run)) return [];
  const before = base ?? candidateFailures(run);
  const trial = optionTrial(run);
  apply(trial);
  refit(trial);
  return validatorFailures(trial, trial.plan)
    .filter((f) => !before.has(failureKey(f)) && (!blockOnly || f.detail?.severity === 'block'))
    .sort((a, b) => checkNumber(a.code) - checkNumber(b.code));
}

function checkNumber(code) {
  const n = /^C(\d+)$/.exec(code);
  return n ? Number(n[1]) : Infinity;
}

// The failures of the candidate as step 10 builds it now (re-fitted on a copy), by key.
function candidateFailures(run) {
  const trial = optionTrial(run);
  refit(trial);
  return new Set(arrayOf(validatorFailures(trial, trial.plan)).map(failureKey));
}

// Options whose change the run makes itself ([PRO 2.12], 2.13), and which the validator therefore prices; a
// generator option comes priced by the generator, and REENTRY's lighter loads and a SAFETY_SWAP's pool-safe swaps are
// checked where they are made.
const PRICED_OPTIONS = new Set(['CHANGE_REP_RANGE', 'SET_COUNT', 'SWAP_VARIATION', 'SWAP', 'DROP', 'EASY_WEEK', 'SWITCH_TO_DOUBLE', 'TAKE_THE_JUMP', 'KEEP_REDUCED', 'ADD_SETS', 'REMOVE_SETS']);

// Every open proposal's options checked on their own on the candidate [PRO 2.12] ("each checked by the validator when
// it is offered"): an option that fails gets `validatorOk: false` and `blockedBy`, and the recommendation is ranked
// again (`rerank`). Runs after the plan-level step (2.16 step 8), on the candidate holding every decision, so the
// answers of step 9 meet the options as offered. A PAIN's SWAP is also held to the no-harsher rule
// (`painSwapBlocked`), and every swap to a target no session of the track holds (`swapHeldBlocked`); neither needs the
// validator. A SKIP's SWAP names the first of its candidates the validator accepts (`skipSwapFailure`), and a SKIP
// none of whose options passes gets a plain DROP that does (`skipFallbackDrop`), also when the validator cannot run.
function priceOptions(run) {
  const ready = validatorReady(run);
  const base = ready ? candidateFailures(run) : null;
  const open = new Map();
  for (const p of storedOpen(run)) if (!SKIP_PRICING.has(p.kind)) open.set(p.proposalId, { p, stored: true });
  for (const [id, p] of run.runProposals) if (p.status === 'open' && !SKIP_PRICING.has(p.kind)) open.set(id, { p, stored: false });
  for (const id of [...open.keys()].sort()) {
    const { p, stored } = open.get(id);
    if (!ready && p.kind !== 'PAIN' && p.kind !== 'SKIP') continue;
    const priced = structuredClone(p);
    for (const o of priced.options) {
      if (priced.kind === 'PAIN' && o.id === 'KEEP_REDUCED') priceKeptLoad(run, priced, o);
      if (!PRICED_OPTIONS.has(o.id) || o.effect?.generated === true || !(o.validatorOk || repriceable(o))) continue;
      const skipSwap = priced.kind === 'SKIP' && o.id === 'SWAP';
      if (painSwapBlocked(run, priced, o) || (!skipSwap && swapHeldBlocked(run, priced, o)) || medicalRangeBlocked(run, o) || easyWeekBlocked(run, priced, o) || !ready) continue;
      const failed = skipSwap ? skipSwapFailure(run, priced, o, base) : optionFailure(run, (trial) => applyOption(trial, priced, o), base);
      if (failed !== null) {
        o.validatorOk = false;
        o.blockedBy = failed.code;
      } else if (!o.validatorOk) {
        o.validatorOk = true;
        delete o.blockedBy;
      }
      overBudgetOf(o, failed?.code === 'C5' ? failed.detail : null);
    }
    if (priced.kind === 'SKIP') skipFallbackDrop(run, priced, base);
    rerank(run, priced);
    if (canonicalJson(priced) === canonicalJson(p)) continue;
    if (stored && !run.runProposals.has(id)) run.plan.runtime.proposals[id] = priced;
    else run.runProposals.set(id, priced);
  }
}

// Stage 6 finding P5F-04 (§6 Time budget: the cap wins unless the user decides otherwise; D-066 stays open, so the
// margin is never spent on an option): an option blocked by the session's time (C5, or recalculation's own TIME_CAP)
// carries the estimate that blocks it in `effect.overBudget` `{session, estimatedSec, budgetSec, capMin, withinCap}`:
// `budgetSec` is what the planner plans for, the cap less its margin, and `withinCap` says the estimate still fits the
// user's cap itself, so the option is past the planner's margin, never past the user's limit; the skill words it from
// these numbers. Removed when the option passes, or is blocked by another check. `detail` is the C5 finding's detail
// (its scope and params) or an `overBudget` value; null clears it.
function overBudgetOf(o, detail) {
  const params = isObject(detail?.params) ? detail.params : detail;
  const session = detail?.scope?.session ?? detail?.session ?? null;
  const known = isObject(params) && Number.isFinite(params.estimatedSec) && Number.isFinite(params.budgetSec) && Number.isFinite(params.capMin);
  if (!known || o.validatorOk) {
    if (isObject(o.effect) && Object.hasOwn(o.effect, 'overBudget')) {
      const { overBudget, ...rest } = o.effect;
      o.effect = rest;
    }
    return;
  }
  o.effect = {
    ...(isObject(o.effect) ? o.effect : {}),
    overBudget: { session, estimatedSec: params.estimatedSec, budgetSec: params.budgetSec, capMin: params.capMin, withinCap: params.estimatedSec <= params.capMin * 60 },
  };
}

// A PAIN's KEEP_REDUCED quotes the load the run gives the track when it is taken: `keepReduced` and the re-fit on a
// trial copy, the path the accepted option takes, so a reserve the re-fit adds in the same run (p7 N5) is priced in
// and the option's load is the load applied (DESIGN.md 5.3: the skill quotes an option's own prescription).
function priceKeptLoad(run, p, o) {
  const trackId = p.scope?.trackId;
  const track = typeof trackId === 'string' ? run.plan.prescription.tracks[trackId] : null;
  if (!track || track.state === 'RETIRED' || painHoldsOf(run, trackId).length === 0) return;
  const trial = optionTrial(run);
  keepReduced(trial, trial.plan.prescription.tracks[trackId], { code: 'PAIN_KEEP_REDUCED', params: { proposalId: p.proposalId } });
  refit(trial);
  const load = trial.plan.prescription.tracks[trackId]?.rx.load ?? null;
  if (load !== (o.effect?.load ?? null)) o.effect = { ...o.effect, load };
}

const SKIP_PRICING = new Set(['REENTRY', 'SAFETY_SWAP', 'PROFILE_RESTRUCTURE', 'RETURN_TO_LEVEL', 'RESTRUCTURE_SHORTER', 'RESTRUCTURE_FEWER_DAYS']);
// The options that set a track's base range (`medicalRangeBlocked`).
const RANGE_OPTIONS = new Set(['CHANGE_REP_RANGE', 'TAKE_THE_JUMP', 'SWITCH_TO_DOUBLE']);

// An option blocked by a check of an earlier offer (a validator check, or the decision's own time estimate) is checked
// again whenever it is offered; a block the option carries for itself (no swap left, the set limits, no harder load) and
// KEEP_REDUCED's pool test stay.
function repriceable(o) {
  return o.id !== 'KEEP_REDUCED' && typeof o.blockedBy === 'string' && (/^C\d+$/.test(o.blockedBy) || o.blockedBy === 'TIME_CAP' || o.blockedBy === RECENT_EASY_WEEK);
}

// A track proposal's EASY_WEEK checked again whenever it is priced or accepted, as `painSwapBlocked` is ([PRO 2.13]
// `easyWeek.minGapDays`; Stage 6 finding P2F-03): blocked (`RECENT_EASY_WEEK`) while a plan easy week or one covering
// the track is in force, the run's accepted plan easy week included, or within `minGapDays` of the end of one
// (`easyWeekAllowedFor`); a stored option so blocked is priced again once that has passed (`repriceable`). True when it
// blocked it.
function easyWeekBlocked(run, p, o) {
  if (o.id !== 'EASY_WEEK' || o.effect?.scope !== 'track' || typeof p.scope?.trackId !== 'string') return false;
  const track = run.plan.prescription.tracks[p.scope.trackId];
  if (!track || easyWeekAllowedFor(run, track)) return false;
  o.validatorOk = false;
  o.blockedBy = RECENT_EASY_WEEK;
  return true;
}

// A PAIN's SWAP checked again against the database as it is now, whenever it is priced or accepted (8.1 change 122;
// [PRO 2.16] step 9, its own guard): a release may have changed either exercise's joints, or removed one, since it was
// offered. A target that is no longer no harsher than the exercise, or whose stress can no longer be compared, blocks
// the option (`NO_ELIGIBLE_SWAP`, cause `harsher` or `not_in_database`); true when it did.
function painSwapBlocked(run, p, o) {
  if (p.kind !== 'PAIN' || o.id !== 'SWAP') return false;
  const track = run.plan.prescription.tracks[p.scope?.trackId];
  const own = track ? run.entries.get(track.entryId) : undefined;
  const target = typeof o.effect?.entryId === 'string' ? run.entries.get(o.effect.entryId) : undefined;
  if (own && target && isNoHarsher(target, own)) return false;
  o.validatorOk = false;
  o.blockedBy = 'NO_ELIGIBLE_SWAP';
  o.effect = { ...o.effect, cause: own && target ? 'harsher' : 'not_in_database' };
  return true;
}

// DESIGN.md 8.12 `medicalPrescription` (Stage 6 P6-01), checked whenever a range option is priced or accepted, as
// `painSwapBlocked` is: under a medical conservative reason a CHANGE_REP_RANGE, a TAKE_THE_JUMP carrying a range or a
// SWITCH_TO_DOUBLE whose range starts below the rule's floor is blocked by C18, the rep-range check the rule belongs to,
// so an option offered before the reason, on a proposal still open, is never applied (decide offers none under the
// rule, `ctx.medical`); one the reason has since ended for is priced again (`repriceable`). True when it blocked it.
function medicalRangeBlocked(run, o) {
  const range = RANGE_OPTIONS.has(o.id) ? optionBase(o.effect) : null;
  if (range === null) return false;
  const floor = swapInRule(run, null).floor;
  if (floor === null || range[0] >= floor) return false;
  o.validatorOk = false;
  o.blockedBy = 'C18';
  return true;
}

// [PRO 2.12]: a priced proposal never recommends a blocked option while another passes, and a PAIN recommends the first
// passing option of its order whenever it is priced, so an option that passes again takes its place back. A STALL is
// ranked again whenever it is priced as well, so a stall stored before the ranking's own rules changed (a swap away from
// a lift the user keeps, Stage 6 finding P2F-04) is recommended as the rows rank it now.
function rerank(run, p) {
  if (p.kind === 'PAIN' || p.kind === 'STALL' || !p.options.some((o) => o.id === p.recommended && o.validatorOk)) p.recommended = recommendedAfterPricing(run, p);
}

// The recommendation over the priced options: a STALL is ranked again by [PRO 2.12]'s rows (the first matching rule
// whose option passes; fatigue is what made its set option −1), a PAIN takes the first passing option of its order (a
// blocked SWAP under sharp pain gives DROP, never KEEP_REDUCED while DROP passes), any other proposal recommends its
// first passing option.
function recommendedAfterPricing(run, p) {
  if (p.kind === 'PAIN') {
    const order = painOrder(p.reason?.params);
    return order.find((id) => p.options.some((o) => o.id === id && o.validatorOk)) ?? order[0];
  }
  const first = (p.options.find((o) => o.validatorOk) ?? p.options[0]).id;
  const track = p.kind === 'STALL' && typeof p.scope?.trackId === 'string' ? run.plan.prescription.tracks[p.scope.trackId] : null;
  if (!track) return first;
  const R = run.R;
  const entry = run.entries.get(track.entryId) ?? null;
  const ranking = rankingInputs(run, track, entry);
  const top = track.rx.repRange?.[1] ?? null;
  const cap = rangeCap(track, repClassOf(run, entry), R);
  return rankStall({
    reason: p.reason?.code,
    options: p.options,
    fatigue: p.reason?.code === 'REPEATED_REDUCTIONS' || p.options.some((o) => o.id === 'SET_COUNT' && o.effect?.direction === -1),
    stalledShare: Number.isFinite(ranking.stalledShare) ? ranking.stalledShare : null,
    easyWeekAllowed: ranking.easyWeekAllowed !== false,
    nearCap: track.method === 'double' && top !== null && cap - top <= R.get('progression.stallRanking').nearCapReps,
    oldTrack: Number.isFinite(ranking.trackAgeWeeks) && ranking.trackAgeWeeks >= R.get('progression.stall').variationAfterWeeks,
    lowVolume: ranking.volumeLow === true,
    recoveryPoor: run.checkin.recovery === 'poor',
    remediesTried: strings(track.remediesTried),
    keepExercise: ranking.keepExercise === true,
  }, R);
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

// The continuing managed slots the generator keeps in their sessions (DESIGN.md 4.15 `pinned`); with `poolSafe`, as
// [PRO 2.22] step 5 pins them, a slot of the head whose entry no longer passes the pool is left out (step 3 found it
// nothing that passes), while an exercise the user swapped in or added in the app this run stays pinned: it is the
// validator's question, never the restructure's.
function pinnedSlots(run, { poolSafe = false } = {}) {
  const keeps = (slot) => !poolSafe || run.adoptedSlots.has(slot.key) || !run.entries.has(slot.entryId) || poolFailure(run, run.entries.get(slot.entryId)) === null;
  return activeSlots(run)
    .filter(({ slot }) => slot.managed && slot.entryId && keeps(slot))
    .map(({ session, slot }) => ({ session: session.key, slot: slot.key, entryId: slot.entryId }));
}

// A failing check `{code, scope, ...}`: `scope` identifies the finding (DESIGN.md section 9 "Finding scope"); `finding`
// names the decision code that may relax a decision-class check; `session`, `slot` and `sec` stay for the generator.
function failure(code, scope, extra = {}) {
  return { code, scope, ...(typeof scope.session === 'string' ? { session: scope.session } : {}), ...extra };
}

function failureKey(f) {
  return `${f.code}:${f.finding ?? ''}:${canonicalJson(f.scope ?? (f.session ? { session: f.session } : {}))}`;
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

// Stage 6 finding P5-06 (the lead's rule): an accepted volume decision recorded without its amount (one taken before
// accepted decisions carried values) relaxes any shortfall or excess of its muscle (validate.mjs `decisionCovers`,
// `withoutValue`), whatever band it was taken under. When the profile's band changes (RETURN_TO_LEVEL, a changed level,
// a medical reason added or ended: `bandOf`), every such decision is dropped from `after`, so the validator and the
// generator report the muscle against the new band and the user is asked again; one with a value covers only that
// amount and stays. Returns the profile and the dropped decisions' codes with their muscles, sorted.
const VOLUME_DECISION_CODES = new Set(['VOLUME_BELOW_FLOOR', 'VOLUME_ABOVE_CEILING']);

function withoutStaleVolumeDecisions(run, before, after) {
  if (!bandChanged(run, before, after)) return { profile: after, dropped: [] };
  const list = arrayOf(after.acceptedDecisions);
  const stale = (d) => VOLUME_DECISION_CODES.has(d?.code) && !Number.isFinite(d?.value);
  if (!list.some(stale)) return { profile: after, dropped: [] };
  const dropped = list.filter(stale).map((d) => `${d.code}:${d.scope?.muscle ?? canonicalJson(d.scope ?? {})}`).sort(cmp);
  return { profile: { ...after, acceptedDecisions: list.filter((d) => !stale(d)) }, dropped };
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
// under ids no track of the plan holds, their loads set now, each with the week-one note instruction its starting load
// came with (`weekOne`, else the layout's `instructions` for its first slot); tracks no session references retire.
// A continuing track keeps its own `weekOne`.
function adoptPrescription(run, prescription, reason, rule, instructions = null) {
  const p = run.plan.prescription;
  const before = new Map(Object.entries(p.tracks));
  const keyOf = (t, range = t.base?.repRange) => `${t.templateId}|${t.method}|${canonicalJson(range ?? null)}`;
  // A track continues under its own range, or under the range its layout gave it before an accepted range change
  // (`layoutRange`), so a restructure that lays the exercise out as before keeps its progression state.
  const continuing = new Map();
  const byLayout = new Map();
  for (const t of [...before.values()].sort((a, b) => cmp(a.trackId, b.trackId))) {
    if (t.state === 'RETIRED') continue;
    if (!continuing.has(keyOf(t))) continuing.set(keyOf(t), []);
    continuing.get(keyOf(t)).push(t);
    const layout = layoutRange(t);
    if (layout !== null) {
      if (!byLayout.has(keyOf(t, layout))) byLayout.set(keyOf(t, layout), []);
      byLayout.get(keyOf(t, layout)).push(t);
    }
  }
  const generated = Object.values(prescription.tracks ?? {}).filter(isObject).sort((a, b) => cmp(a.trackId, b.trackId));
  const tracks = {};
  const remap = new Map();
  const origin = new Map();
  const fresh = [];
  const taken = new Set();
  for (const t of generated) {
    const open = (list) => arrayOf(list).filter((old) => !taken.has(old.trackId));
    let candidates = open(continuing.get(keyOf(t)));
    if (candidates.length === 0) candidates = open(byLayout.get(keyOf(t)));
    if (candidates.length === 0) {
      fresh.push(t);
      continue;
    }
    const own = new Set(strings(t.slots));
    const i = Math.max(0, candidates.findIndex((old) => strings(old.slots).some((k) => own.has(k))));
    const old = candidates[i];
    taken.add(old.trackId);
    tracks[old.trackId] = continuedTrack(old, t, [...own]);
    remap.set(t.trackId, old.trackId);
    origin.set(old.trackId, old.trackId);
  }
  const extended = new Set();
  for (const t of fresh) {
    const id = before.has(t.trackId) || Object.hasOwn(tracks, t.trackId) ? nextTrackIdOf([...before.keys(), ...Object.keys(tracks)], t.templateId) : t.trackId;
    // Stage 6 finding p7-local-only N2: a shared track the layout splits (one exercise given different set counts in
    // two sessions, so the generator makes a track per count) continues on both sides. The split-off track carries the
    // head track's progression state (load, target, counters, ceiling, history) with the layout's set count, as
    // `continuedTrack` gives the other side, but no pending proposal (that stays with the head track's id), and every
    // overlay that covers the head track covers it too, so a pain reduction or an easy week still renders it lighter.
    const split = splitSource(t, keyOf, continuing, byLayout);
    if (split !== null) {
      tracks[id] = { ...continuedTrack(split, t, strings(t.slots)), trackId: id, pending: null };
      remap.set(t.trackId, id);
      origin.set(id, split.trackId);
      for (const [oid, o] of Object.entries(p.overlays ?? {})) {
        if (o?.scope === 'plan') {
          // A plan easy week that spares the head track (Stage 6 finding p2-intermediate N1) spares its split-off side too.
          const spared = sparedTracks(o);
          if (spared.includes(split.trackId) && !spared.includes(id)) {
            o.reason = { ...o.reason, params: { ...(o.reason?.params ?? {}), spared: [...spared, id].sort(cmp) } };
            extended.add(oid);
          }
          continue;
        }
        if (!strings(o?.scope?.tracks).includes(split.trackId)) continue;
        o.scope = { ...o.scope, tracks: [...new Set([...strings(o.scope.tracks), id])].sort(cmp) };
        extended.add(oid);
      }
      noteWeekOne(run, id, tracks[id]);
      continue;
    }
    tracks[id] = { ...structuredClone(t), trackId: id };
    if (!loadSetSince(tracks[id]) && tracks[id].lastExposureAt === null) recordLoadSet(tracks[id], run.writeAt);
    remap.set(t.trackId, id);
    const given = strings(t.slots).sort(cmp).map((k) => instructions?.[k]).find(isObject);
    if (!isObject(tracks[id].weekOne) && given !== undefined && tracks[id].lastExposureAt === null) tracks[id].weekOne = structuredClone(given);
    noteWeekOne(run, id, tracks[id]);
  }
  const sessions = structuredClone(prescription.sessions ?? []);
  for (const s of sessions) for (const slot of s.slots ?? []) if (remap.has(slot.trackId)) slot.trackId = remap.get(slot.trackId);
  carryAlternatives(run, p.sessions, sessions);
  for (const [id, t] of before) {
    if (tracks[id]) continue;
    if (t.state !== 'RETIRED') withdrawStored(run, t.pending);
    tracks[id] = { ...t, slots: [], state: 'RETIRED', stateSince: t.state === 'RETIRED' ? t.stateSince : run.version, pending: null };
  }
  const headSessions = structuredClone(p.sessions);
  const headTracks = before;
  p.sessions = sessions;
  p.tracks = sortedObject(tracks);
  addItem(run, {
    kind: 'RESTRUCTURE', scope: { sessions: sessions.map((s) => s.key) }, paths: ['/sessions', '/tracks', ...[...extended].sort(cmp).map((id) => `/overlays/${id}`)],
    from: null, to: { sessions: sessions.length }, reason, rule, auto: false,
  });
  addSlotItems(run, headSessions, headTracks, reason, rule, origin);
}

// The head track a generated track with no open match splits off from: a head track of its key (its own range, or its
// layout range) that another generated track already continues, the one sharing a slot key with it first. Null when the
// key has no head track, so the track is new.
function splitSource(t, keyOf, continuing, byLayout) {
  const list = [...arrayOf(continuing.get(keyOf(t))), ...arrayOf(byLayout.get(keyOf(t)))];
  if (list.length === 0) return null;
  const own = new Set(strings(t.slots));
  return list.find((old) => strings(old.slots).some((k) => own.has(k))) ?? list[0];
}

// Stage 6 finding P7-08 (DESIGN.md 10.1: a SWAP line names the entry's swaps, then the slot's `alternatives`): an
// exercise that continues through a restructure keeps the alternatives its slot had, so its SWAP line does not change
// because the layout moved it. Per new slot whose entry a head slot held (the same session first, else any), the head
// slot's alternatives that still pass the pool come first, then the layout's own, without the exercise itself or a
// repeat, at most three, as the generator lists them.
function carryAlternatives(run, headSessions, sessions) {
  const heads = arrayOf(headSessions).filter((s) => s?.status === 'active');
  const headSlot = (sessionKey, entryId) => {
    const own = arrayOf(heads.find((s) => s.key === sessionKey)?.slots).find((x) => x?.entryId === entryId);
    return own ?? heads.flatMap((s) => arrayOf(s.slots)).find((x) => x?.entryId === entryId) ?? null;
  };
  const passes = (id) => {
    const entry = run.entries.get(id);
    return isObject(entry) && poolFailure(run, entry) === null;
  };
  for (const session of sessions) {
    for (const slot of arrayOf(session.slots)) {
      if (!isObject(slot) || typeof slot.entryId !== 'string') continue;
      const was = headSlot(session.key, slot.entryId);
      if (was === null) continue;
      const kept = strings(was.alternatives).filter(passes);
      const merged = [...new Set([...kept, ...strings(slot.alternatives)])].filter((id) => id !== slot.entryId).slice(0, MAX_ALTERNATIVES);
      if (canonicalJson(merged) !== canonicalJson(strings(slot.alternatives))) slot.alternatives = merged;
    }
  }
}

// Stage 6 finding P7-01 ([PRO 2.17]; §9 "Preview. Show a compact per-exercise diff (old -> new, with the reason)"): a
// restructure lists, after its RESTRUCTURE item, one OPTION_APPLIED item per exercise it changes, so the preview's change
// list and the plan's changelog carry the per-exercise diff the user confirms. Per session, an exercise that stays (its
// track continues in that session, also as the split-off track `origin` maps to the head track it continues, Stage 6
// finding p7-local-only N2) gets an item when its working sets, rest, superset group or place in the session
// change, with only those fields in `from` and `to` (`position` counts from 1); an exercise new to the session gets one
// from null, and one the session no longer holds one to null, each with its `entryId`, `templateId`, sets, rest,
// superset group and place. Scope: the session, the slot (the new slot, or the old one for a removed exercise) and the
// track; paths: the slot and, for a set change, the track's rx.
function addSlotItems(run, headSessions, headTracks, reason, rule, origin = new Map()) {
  const p = run.plan.prescription;
  const view = (slot, index, track) => ({
    entryId: slot.entryId ?? null, templateId: slot.templateId ?? null, sets: workingSets(track), restSeconds: slot.restSeconds ?? null,
    supersetGroup: slot.supersetGroup ?? null, position: index + 1,
  });
  p.sessions.forEach((session, si) => {
    if (session.status !== 'active') return;
    const old = arrayOf(headSessions.find((s) => s.key === session.key && s.status === 'active')?.slots);
    const seen = new Set();
    arrayOf(session.slots).forEach((slot, j) => {
      const track = p.tracks[slot.trackId];
      const now = view(slot, j, track);
      const from = origin.get(slot.trackId) ?? slot.trackId;
      const i = old.findIndex((o, k) => !seen.has(k) && o.trackId === from);
      const at = `/sessions/${si}/slots/${j}`;
      if (i < 0) {
        addItem(run, { kind: 'OPTION_APPLIED', scope: { session: session.key, slot: slot.key, trackId: slot.trackId }, paths: [at], from: null, to: now, reason, rule: `${rule}.slot`, auto: false });
        return;
      }
      seen.add(i);
      const was = view(old[i], i, headTracks.get(old[i].trackId));
      const fields = ['sets', 'restSeconds', 'supersetGroup', 'position'].filter((k) => was[k] !== now[k]);
      if (fields.length === 0) return;
      addItem(run, {
        kind: 'OPTION_APPLIED', scope: { session: session.key, slot: slot.key, trackId: slot.trackId },
        paths: [at, ...(fields.includes('sets') ? [`/tracks/${slot.trackId}/rx`] : [])],
        from: Object.fromEntries(fields.map((k) => [k, was[k]])), to: Object.fromEntries(fields.map((k) => [k, now[k]])), reason, rule: `${rule}.slot`, auto: false,
      });
    });
    old.forEach((slot, k) => {
      if (seen.has(k)) return;
      addItem(run, {
        kind: 'OPTION_APPLIED', scope: { session: session.key, slot: slot.key, trackId: slot.trackId }, paths: [`/sessions/${si}/slots`],
        from: view(slot, k, headTracks.get(slot.trackId)), to: null, reason, rule: `${rule}.slot`, auto: false,
      });
    });
  });
}

// A track that continues into a restructure option keeps its progression state (load, target, counters, ceiling,
// history), as a rebuild does [PRO 2.21], and takes the option's set counts, which are what an option such as "fewer
// sets" changes [GEN 2.12]. A changed working-set count starts a new block [PRO 2.11], as an accepted set change does
// (`changeSets`): the block best is a total over the prescribed sets, so a 4-set best would call every 2-set session
// after a cut "no progress" however the reps rose, and a cut the other way would count as progress with no gain
// (Stage 6 finding P5L-01: a rear-delt fly cut from 4 to 2 sets by RETURN_TO_LEVEL was called stalled and swapped away
// while its reps rose each session).
function continuedTrack(old, generated, slots) {
  const track = { ...structuredClone(old), slots };
  const sets = (v, fallback) => (Number.isInteger(v) && v >= 1 ? v : fallback);
  track.base = { ...track.base, sets: sets(generated.base?.sets, track.base?.sets) };
  track.rx = { ...track.rx, sets: sets(generated.rx?.sets, track.rx.sets) };
  if (track.method === 'top_backoff') {
    const n = track.rx.sets;
    if (n <= 1) track.rx.backoff = null;
    else if (isObject(track.rx.backoff)) track.rx.backoff = { ...track.rx.backoff, sets: n - 1 };
    else if (isObject(generated.rx?.backoff)) track.rx.backoff = { ...structuredClone(generated.rx.backoff), sets: n - 1, load: null };
  }
  if (workingSets(track) !== workingSets(old)) newBlock(track);
  return track;
}

// Stage 6 finding P5L-01 ([PRO 2.11]: the block best is a total over the prescribed sets): before the run's decisions,
// every active track whose working-set count differs from the head's starts a new block, so the improvement walk never
// compares sessions of one count with a best of another. This covers a count the sync adopted from an app edit
// ([SYN 2.4] step 3; also on slots it moved to a track of their own, whose adopted record names `splitFrom`, the head's
// track they left) that no "Put plan's back" answer took back, besides the restructures `continuedTrack` already
// restarts. A track the head does not hold (a new or swapped-in exercise) has no block to compare.
function newBlocksForSetCounts(run) {
  const head = isObject(run.head.prescription?.tracks) ? run.head.prescription.tracks : {};
  const splitFrom = new Map();
  for (const a of arrayOf(run.rebased.adopted)) {
    if (isObject(a) && typeof a.splitFrom === 'string' && typeof a.scope?.trackId === 'string') splitFrom.set(a.scope.trackId, a.splitFrom);
  }
  for (const track of Object.values(run.plan.prescription.tracks)) {
    if (track.state === 'RETIRED') continue;
    const was = Object.hasOwn(head, track.trackId) ? head[track.trackId] : head[splitFrom.get(track.trackId)];
    if (isObject(was) && workingSets(was) !== workingSets(track)) newBlock(track);
  }
}

// The checks of DESIGN.md section 9 that the run's plan fails under its profile and the current inputs, on the
// head's own slots and values ([PRO 2.22] step 5 (b), every option's `validatorOk`): `validatePlan` (4.12, mode
// recalc), so recalculation and the preview's validator cannot disagree. Without the taxonomy or the resolution,
// which the validator needs (DESIGN.md 4.15 always passes both), only the checks the run can make on its own: C25
// days, C6 a managed exercise per session, C5 time through the shared time model, C20 the free-account cap (with
// `account`) and C21 must-includes; `volumeCounted` is then false.
function planChecks(run) {
  const validated = validatorFailures(run, run.plan);
  if (validated !== null) return { failing: validated, volumeCounted: true };
  return { failing: localChecks(run), volumeCounted: false };
}

function localChecks(run) {
  const failing = [];
  const profile = run.plan.profile;
  const sessions = activeSessionsOf(run.plan);
  if (Number.isInteger(profile.schedule?.days) && sessions.length > profile.schedule.days) {
    failing.push(failure('C25', {}, { detail: findingDetail('SESSIONS_EXCEED_DAYS', 'block', {}, { sessions: sessions.length, days: profile.schedule.days }) }));
  }
  for (const s of sessions) {
    if (!s.slots.some((slot) => slot.managed)) failing.push(failure('C6', { session: s.key }, { detail: findingDetail('NO_MANAGED_EXERCISE', 'block', { session: s.key }) }));
  }
  const cap = sessionCap(profile);
  if (Number.isFinite(cap) && cap > 0) {
    const budget = budgetSec(cap, run.R);
    for (const s of sessions) {
      const sec = timedSec(run, s);
      if (sec === null || sec <= budget) continue;
      const detail = findingDetail('CAP_TOO_SHORT', 'decision', { session: s.key }, { estimatedSec: sec, budgetSec: budget, capMin: cap });
      failing.push(failure('C5', { session: s.key }, { sec, finding: 'CAP_OVERRIDE', detail }));
    }
  }
  const account = run.x.account;
  if (isObject(account) && account.isPro === false) {
    const other = Number.isInteger(account.otherRoutines) && account.otherRoutines >= 0 ? account.otherRoutines : 0;
    if (sessions.length + other > FREE_ROUTINE_CAP) {
      const params = { routines: sessions.length + other, planRoutines: sessions.length, otherRoutines: other, limit: FREE_ROUTINE_CAP };
      failing.push(failure('C20', {}, { routines: params.routines, detail: findingDetail('FREE_ACCOUNT_LIMIT', 'block', {}, params) }));
    }
  }
  for (const entryId of [...new Set(strings(profile.preferences?.mustInclude))].sort()) {
    if (sessions.some((s) => s.slots.some((slot) => slot.entryId === entryId))) continue;
    if (accepted(profile, 'MUST_INCLUDE_UNAVAILABLE', { entryId }) || accepted(profile, 'MUST_INCLUDE_NO_SLOT', { entryId })) continue;
    const entry = run.entries.get(entryId);
    const finding = !entry || poolFailure(run, entry) !== null ? 'MUST_INCLUDE_UNAVAILABLE' : 'MUST_INCLUDE_NO_SLOT';
    failing.push(failure('C21', { entryId }, { finding, detail: findingDetail(finding, 'decision', { entryId }) }));
  }
  return failing;
}

function validatorReady(run) {
  return isObject(run.taxonomy) && isObject(run.resolution) && isObject(run.resolution.entries);
}

// The validator's context for a recalculation (DESIGN.md 4.12 mode recalc, 4.15): the run's inputs, the head's
// `pushed`, and the account's count of other routines for C20.
function validatorContext(run, profile) {
  const x = run.x;
  const account = isObject(x.account) ? x.account : null;
  return {
    profile, db: run.db, rules: run.R, taxonomy: run.taxonomy, resolution: run.resolution, mode: 'recalc',
    phrasebook: x.phrasebook ?? null, catalog: x.catalog ?? null, links: x.strength?.links ?? null,
    pushed: isObject(x.pushed) ? x.pushed : (run.head.runtime?.pushed ?? {}),
    ...(typeof account?.isPro === 'boolean' ? { account: { isPro: account.isPro } } : {}),
    ...(Number.isInteger(account?.otherRoutines) && account.otherRoutines >= 0 ? { retiredCount: account.otherRoutines } : {}),
    ...(Number.isFinite(parseInstant(run.runAt)) ? { runAt: run.runAt } : {}),
  };
}

// `validatePlan` on `plan` under its own profile: every blocking finding (a block, or a decision no accepted decision
// relaxes) as a failure, leaving out C14's and C26's notes (the note step's, DESIGN.md 4.15) and what is the user's
// own: a finding on a slot swapped in or added in the app in this run, C16 on a rest the user set (`restSource` user),
// C17 on a pair the user formed (`supersetSource` user), a load or range of a track an app edit pins this run (C15,
// C18) and C2's missing clearance on an exercise outside the database (8.11, whichever run added it). Those are the
// validator's and `injury-check` questions, never a restructure (DESIGN.md section 9 "At recalculation"; [SYN 2.3.10,
// 2.5 step 2]). Null when the validator cannot run.
function validatorFailures(run, plan) {
  if (!validatorReady(run)) return null;
  const result = validatePlan(plan, validatorContext(run, plan.profile));
  const out = [];
  for (const f of result.findings) {
    if (f.accepted || (f.severity !== 'block' && f.severity !== 'decision')) continue;
    if (NOTE_STEP_CODES.has(f.code) || usersOwn(run, plan, f)) continue;
    out.push(failureOfFinding(f));
  }
  return out;
}

function usersOwn(run, plan, f) {
  const scope = isObject(f.scope) ? f.scope : {};
  const keys = typeof scope.slot === 'string' ? [scope.slot] : strings(scope.slots);
  if (keys.some((k) => run.adoptedSlots.has(k))) return true;
  const check = checkOf(f);
  if (typeof scope.trackId === 'string' && run.pinned.has(scope.trackId) && (check === 'C15' || check === 'C18')) return true;
  const uncleared = f.code === 'INJURY_NOT_CLEARED';
  if (keys.length === 0 || (check !== 'C16' && check !== 'C17' && !uncleared)) return false;
  const session = activeSessionsOf(plan).find((s) => s.key === scope.session);
  const members = arrayOf(session?.slots).filter((s) => keys.includes(s.key));
  if (uncleared) return members.length > 0 && members.every((s) => typeof s.entryId !== 'string');
  return members.some((s) => (check === 'C16' ? s.restSource === 'user' : s.supersetSource === 'user'));
}

// A validator finding as a failing check `{code, scope, finding?, session?, slot?, sec?}` (DESIGN.md 4.15
// GeneratorApi): `code` the check, `finding` the decision code that may relax it (CAP_OVERRIDE for C5's cap), `sec`
// C5's estimate; `detail` keeps the finding itself (4.12: code, severity, scope, params) for VALIDATION_FAILED's
// `details.findings` (DESIGN.md 5.1) and never leaves the run in another form (`publicFailure`).
function failureOfFinding(f) {
  const scope = isObject(f.scope) ? structuredClone(f.scope) : {};
  const extra = {};
  if (typeof scope.slot === 'string') extra.slot = scope.slot;
  if (f.code === 'CAP_TOO_SHORT') {
    extra.finding = 'CAP_OVERRIDE';
    if (Number.isFinite(f.params?.estimatedSec)) extra.sec = f.params.estimatedSec;
  } else if (f.severity === 'decision') {
    extra.finding = f.code;
  }
  return failure(checkOf(f), scope, { ...extra, detail: findingDetail(f.code, f.severity, scope, f.params) });
}

function findingDetail(code, severity, scope, params = {}) {
  return { code, severity, scope: structuredClone(scope), params: isObject(params) ? structuredClone(params) : {} };
}

// A failing check as the generator receives it and a proposal stores it (DESIGN.md 4.15 GeneratorApi `failing`).
function publicFailure(f) {
  const { detail, ...rest } = f;
  return rest;
}

function checkOf(f) {
  if (f.code === 'COUNT_TOO_SMALL') return f.params?.minimumForPatterns !== undefined ? 'C12' : 'C6';
  return CHECK_OF_CODE[f.code] ?? f.code;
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

// Every working set of the track, as the generator and the validator count them (C5, C8): `rx.sets`, which on a top-set
// track holds the top set and its back-off sets (`rx.backoff.sets` = `rx.sets` − 1).
function workingSets(track) {
  return isObject(track) && Number.isInteger(track.rx?.sets) ? track.rx.sets : 0;
}

// The band of the profile's band level [GEN 2.1] as the validator's C8 and the generator read it: the medical band
// level for a medical conservative reason (floors × `medicalFloorFactor`), else `volume.returningBandLevel` for a
// returning lifter, else the confirmed level.
function bandOf(run, profile) {
  const bands = run.R.get('volume.bands');
  const cons = run.R.get('volume.conservative');
  const medical = isMedical(profile?.conservative?.reasons);
  let level = profile?.experience?.returning === true ? run.R.get('volume.returningBandLevel') : profile?.experience?.confirmed;
  if (medical) level = cons.medicalBandLevel;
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
    endTimedOverlaysForReentry(run);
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
    endTimedOverlaysForReentry(run);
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
  // A re-entry's ceiling builds back one step at a time, also over a pain build-back it interrupts (D-096 (2), [PRO 2.14]).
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

// A re-entry's discount follows a gap that already gave the rest a lighter week or a set cut is for, so both end with
// it [PRO 2.14], [PRO 2.15]; a pain reduction stays until the lifter's report ends it.
function endTimedOverlaysForReentry(run) {
  for (const [id, o] of Object.entries(run.plan.prescription.overlays)) {
    if (TIMED_OVERLAY_KINDS.includes(o.kind)) reverseOverlay(run, id, { code: 'REENTRY', params: {} }, true);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Step 5: the check-in (pain, T14 to T16) and swap requests [PRO 2.22] step 6

// T14 to T16 over the check-in's pain reports: every new or worse report, and every report that keeps a hold, before
// any report of improvement, so the order of the reports never decides whether a track is still held or how far its
// load is cut; then one PAIN proposal per held track that this run's reports touch, covering all its regions.
function applyPain(run) {
  const offers = new Map();
  const offer = (track, report) => {
    if (!offers.has(track.trackId)) offers.set(track.trackId, []);
    offers.get(track.trackId).push(report);
  };
  const improved = (report) => report.status === 'better' || report.status === 'gone';
  for (const report of run.checkin.pain) {
    if (improved(report)) continue;
    const holds = painOverlaysFor(run, report.region);
    if (report.status === 'new' || (report.status === 'worse' && holds.length === 0)) {
      for (const track of startPain(run, report)) offer(track, report);
    }
    if (report.status === 'worse' || report.status === 'same') {
      for (const [, o] of holds) {
        for (const trackId of o.scope.tracks) {
          const track = run.plan.prescription.tracks[trackId];
          if (track && track.state !== 'RETIRED') offer(track, report);
        }
      }
    }
  }
  for (const report of run.checkin.pain) if (improved(report)) endPain(run, report);
  for (const trackId of [...offers.keys()].sort()) {
    const track = run.plan.prescription.tracks[trackId];
    if (track && track.state !== 'RETIRED' && painHoldsOf(run, trackId).length > 0) offerPain(run, track, offers.get(trackId));
  }
}

// A new pain report covers every active track whose entry stresses the region at 2 or more or that the user names,
// also one already held for another region (T14 "any active"; [PRO 2.14]: overlays compose by the minimum of `setsBp`
// and `loadBp` and the maximum of `rirAdd`, so a second region never deepens the cut); a track already held for this
// region is not covered twice. Returns the tracks it covers.
function startPain(run, report) {
  const p = run.plan.prescription;
  const covered = new Set(painOverlaysFor(run, report.region).flatMap(([, o]) => strings(o.scope?.tracks)));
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
  if (affected.length === 0) return [];
  const id = nextOverlayId(p);
  p.overlays[id] = painOverlay({ id, tracks: affected.map((t) => t.trackId), region: report.region, appliedIn: run.version, appliedAt: run.writeAt }, run.R);
  p.overlays = sortedObject(p.overlays);
  addItem(run, {
    kind: 'OVERLAY_ADDED', scope: { overlay: id, tracks: affected.map((t) => t.trackId) }, paths: [`/overlays/${id}`], from: null, to: { kind: 'PAIN_REDUCTION' },
    reason: { code: 'PAIN_REPORTED', params: { region: report.region } }, rule: 'progression.pain.reduction', auto: true,
  });
  for (const track of affected) {
    // An empty load takes the reduction through its week-one instruction (P7-02), as keepReduced does.
    if (track.rx.load === null) raiseWeekOneReserve(run, track, (track.rx.effort?.rirMax ?? 0) + (p.overlays[id].effects?.rirAdd ?? 0));
    const before = track.state;
    if (before === 'PAIN_HOLD') continue;
    setState(run, track, 'PAIN_HOLD');
    addItem(run, {
      kind: 'PAIN_HOLD', scope: trackScope(track), paths: [], from: { state: before }, to: { state: 'PAIN_HOLD' },
      reason: { code: 'PAIN_REPORTED', params: { region: report.region } }, rule: 'progression.pain.hold', auto: true,
    });
  }
  return affected;
}

// The pain reductions covering a track.
function painHoldsOf(run, trackId) {
  return Object.values(run.plan.prescription.overlays).filter((o) => o.kind === 'PAIN_REDUCTION' && coversTrack(o, trackId));
}

// The one PAIN proposal of a held track ([PRO 2.12], 2.13 "PAIN (per track)"), over every pain reduction covering it:
// its trigger is the latest of their check-in versions, so a region added later is a new episode with a new id;
// KEEP_REDUCED keeps the load all of them render (their minimum `loadBp`); SWAP takes only a no-harsher candidate, and a
// track outside the database, whose stress is unknown, has none (cause `not_in_database`); the recommendation is the
// first passing option of `painOrder` for the lead report, the first of this run's reports that is worse or sharp,
// increasing or lingering (§10's pain rule).
function offerPain(run, track, reports) {
  const entry = run.entries.get(track.entryId);
  const session = sessionsOfTrack(run, track.trackId)[0]?.session ?? null;
  const swap = entry && session ? swapCandidates(run, entry, session, slotsOfTrack(run, track.trackId)[0] ?? {}, 'pain', heldWithTrack(run, track.trackId))[0] ?? null : null;
  const failsPool = entry ? poolFailure(run, entry) !== null : false;
  const holds = painHoldsOf(run, track.trackId);
  const reduced = painReducedLoad(track, holds, run.R);
  const options = [
    swap ? option('SWAP', swapEffect(run, swap, anchorOf(slotsOfTrack(run, track.trackId)))) : option('SWAP', entry ? {} : { cause: 'not_in_database' }, 'NO_ELIGIBLE_SWAP'),
    option('KEEP_REDUCED', { load: reduced }, failsPool ? 'C2' : null),
    option('DROP', {}, lastManaged(run, track) ? 'C6' : null),
  ];
  const lead = reports.find((r) => painOrder(r)[0] === 'SWAP') ?? reports[0];
  const order = painOrder(lead);
  const recommended = order.find((id) => options.some((o) => o.id === id && o.validatorOk)) ?? order[0];
  const versions = holds.map((o) => o.reason?.params?.checkinVersion ?? o.appliedIn).filter(Number.isInteger);
  const checkinVersion = versions.length > 0 ? Math.max(...versions) : run.version;
  const regions = [...new Set(holds.map((o) => o.reason?.params?.region).filter((r) => typeof r === 'string'))].sort();
  const proposal = makeProposal({
    kind: 'PAIN', scope: { trackId: track.trackId }, trigger: { checkinVersion },
    reason: { code: 'PAIN_REPORTED', params: { region: lead.region, status: lead.status, quality: lead.quality, ...(regions.length > 1 ? { regions } : {}) } },
    options, recommended, openedIn: run.version,
  });
  if (track.pending !== null && track.pending !== proposal.proposalId) withdrawStored(run, track.pending, 'PAIN');
  track.pending = proposal.proposalId;
  run.runProposals.set(proposal.proposalId, proposal);
}

// T15 for one region's reports of "better" or "gone". A reduction this run's own check-in applied for the region (a
// contradictory "new" or "worse" report for it) stays: safety first (§1).
function endPain(run, report) {
  const p = run.plan.prescription;
  for (const [id, overlay] of painOverlaysFor(run, report.region)) {
    if (overlay.appliedIn === run.version) continue;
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
      const ceiling = settleOwedCut(run, track, L);
      if (L !== null && reduced !== null) {
        // D-096 (2): a pain build-back's ceiling, below which each step up closes half the remaining gap [PRO 2.14].
        setCeiling(track, ceiling, run.writeAt, { pain: true });
        track.rx.load = Math.min(reduced, ceiling);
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

// [PRO 2.22] step 6: the requested entry when it passes the pool, then step 3's candidates in order (joint-friendlier
// first for pain), and of those the first whose swap the validator accepts on the candidate as 2.16 step 10 builds it
// (`optionBlock`, as every option of 2.22 is checked), so a swap request never brings the candidate a failure it did
// not have. A requested entry that the validator blocks is reported (`SWAP_ENTRY_BLOCKED`, its blocking check); with
// no candidate left, nothing changes and NO_ELIGIBLE_SWAP carries the cause (the first blocking check, or why there
// was no candidate). For pain every candidate is no harsher than the exercise (8.1 change 122): a requested entry that
// is harsher changes nothing (cause `harsher`; the user picked it, so no other takes its place), and a slot outside the
// database has no pain swap (cause `not_in_database`).
function applySwapRequests(run) {
  for (const req of run.requests.filter((r) => r.kind === 'SWAP')) {
    const found = findSlot(run, req.slot);
    if (!found) {
      run.suggestions.push({ code: 'NO_ELIGIBLE_SWAP', params: { slot: req.slot ?? null, cause: 'slot_not_found' } });
      continue;
    }
    const { session, slot } = found;
    const entry = run.entries.get(slot.entryId);
    const pain = req.reason === 'pain';
    if (pain && !entry) {
      run.suggestions.push({ code: 'NO_ELIGIBLE_SWAP', params: { slot: slot.key, cause: 'not_in_database' } });
      continue;
    }
    const requested = typeof req.entryId === 'string' ? run.entries.get(req.entryId) : undefined;
    if (pain && requested && !isNoHarsher(requested, entry)) {
      run.suggestions.push({ code: 'NO_ELIGIBLE_SWAP', params: { slot: slot.key, cause: 'harsher', entryId: requested.id } });
      continue;
    }
    const candidates = [];
    if (requested && poolFailure(run, requested) === null && !session.slots.some((s) => s.entryId === requested.id)) candidates.push(requested);
    const cause = pain ? 'pain' : req.reason === 'equipment' ? 'equipment' : 'preference';
    if (entry) for (const e of swapCandidates(run, entry, session, slot, cause)) if (!candidates.includes(e)) candidates.push(e);
    if (candidates.length === 0) {
      run.suggestions.push({ code: 'NO_ELIGIBLE_SWAP', params: { slot: slot.key, cause: entry ? 'no_pool_safe_swap' : 'not_in_database' } });
      continue;
    }
    const reason = { code: 'USER_REQUEST', params: { reason: req.reason ?? 'other' } };
    const swapIn = (r, target) => {
      const at = findSlot(r, slot.key);
      if (at) swapSlot(r, at.session, at.slot, target, reason, 'progression.swapRequest', false);
    };
    const base = validatorReady(run) ? candidateFailures(run) : null;
    let target = null;
    let blockedBy = null;
    for (const e of candidates) {
      const blocked = optionBlock(run, (trial) => swapIn(trial, e), base);
      if (blocked === null) {
        target = e;
        break;
      }
      blockedBy ??= blocked;
      if (e.id === req.entryId) run.suggestions.push({ code: 'SWAP_ENTRY_BLOCKED', params: { slot: slot.key, entryId: e.id, blockedBy: blocked } });
    }
    if (target === null) {
      run.suggestions.push({ code: 'NO_ELIGIBLE_SWAP', params: { slot: slot.key, cause: blockedBy } });
      continue;
    }
    swapIn(run, target);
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

// T3 for an answered FIND_WORKING_WEIGHT question ([PRO 2.11]; DESIGN.md 5.4): ENTER_A_WEIGHT with a readable
// `freeText` value (a decimal number in the exercise's unit as the user logs it: per dumbbell or the pair's total by
// the dumbbell convention, the added weight or the assistance for bodyweight types) becomes the track's load on its
// grid in the easier direction, and the calibration ends with a new block and a CALIBRATED item; KEEP_CALIBRATING
// closes the question; an unreadable value leaves it open. Runs before the decisions, so this run's exposures build on
// the entered load.
function applyEnteredWeights(run) {
  const freeText = isObject(run.x.freeText) ? run.x.freeText : {};
  const questions = Object.values(run.plan.runtime.questions).filter((q) => q?.kind === 'FIND_WORKING_WEIGHT').sort((a, b) => cmp(a.questionId, b.questionId));
  for (const q of questions) {
    const answer = run.answers[q.questionId];
    const track = run.plan.prescription.tracks[q.scope?.trackId];
    if (answer === 'KEEP_CALIBRATING') {
      delete run.plan.runtime.questions[q.questionId];
      continue;
    }
    if (answer !== 'ENTER_A_WEIGHT' || !track || track.state === 'RETIRED') continue;
    const assisted = readSideType(track.templateType) === 'bodyweight_assisted';
    const value = enteredWeight(freeText[q.questionId], assisted);
    if (value === null || !isObject(track.grid)) {
      run.suggestions.push({ code: 'ENTERED_WEIGHT_UNREADABLE', params: { questionId: q.questionId, trackId: track.trackId } });
      continue;
    }
    const entry = run.entries.get(track.entryId) ?? null;
    const pair = entry?.implements === 2 && run.plan.profile?.equipment?.dumbbellConvention === 'pair_total';
    const before = rxView(track);
    track.rx.load = onGridEasier(track, toC(pair ? value / 2 : value));
    track.confidence = 'medium';
    track.counters.calibrationRuns = 0;
    setLoTarget(track);
    newBlock(track);
    track.rx.repRange = shownRange(track, track.rx.load, ctxForTrack(run, track), run.R);
    clampTarget(track);
    setBackoff(run, track);
    setState(run, track, 'PROGRESSING');
    delete run.plan.runtime.questions[q.questionId];
    addItem(run, {
      kind: 'CALIBRATED', scope: trackScope(track), paths: trackPaths(track.trackId), from: before, to: rxView(track),
      reason: { code: 'ENTERED_WEIGHT', params: { questionId: q.questionId } }, rule: 'progression.calibration.enteredWeight', auto: false,
    });
  }
}

function enteredWeight(text, zeroAllowed) {
  const raw = typeof text === 'number' ? String(text) : typeof text === 'string' ? text.trim() : '';
  if (!/^\d+(?:[.,]\d+)?$/.test(raw)) return null;
  const value = Number(raw.replace(',', '.'));
  return Number.isFinite(value) && (value > 0 || (zeroAllowed && value === 0)) ? value : null;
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
    for (const p of result.proposals) {
      // P5F-04: decide's own time gate (TIME_CAP) gives its SET_COUNT the estimate that blocks it (`overBudgetOf`).
      for (const o of p.options) if (o.id === 'SET_COUNT' && o.blockedBy === 'TIME_CAP') overBudgetOf(o, timeOverBudget(run, after, o.effect?.direction ?? 1));
      run.runProposals.set(p.proposalId, p);
    }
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
    reserved: injuryReserved(run, track),
  };
  const medical = medicalContext(run, entry);
  if (medical !== null) ctx.medical = medical;
  return ctx;
}

// decide's `ctx.medical` (DESIGN.md 8.12 `medicalPrescription`, Stage 6 P6-01): under a medical conservative reason the
// floor no range option may start below, and the range a SWITCH_TO_DOUBLE takes, the generator's double range for the
// entry under the rule (`swapInRange`), as a swap-in to it would get; null without a medical reason.
function medicalContext(run, entry) {
  if (!isMedical(run.plan.profile?.conservative?.reasons)) return null;
  const rule = swapInRule(run, entry);
  return { floor: rule.floor, double: entry ? swapInRange(run, entry, 'double', rule) : null };
}

// Whether the track works around a reported injury: a slot carries a caution for a reported region or the injury
// reserve (`cautionIds`, `extraRir` > 0), or its entry would under this run's profile (`injuryModification`, C2), so an
// injury reported in this run counts before the re-fit writes the slot fields.
function injuryReserved(run, track) {
  if (slotsOfTrack(run, track.trackId).some((slot) => strings(slot.cautionIds).length > 0 || (Number.isInteger(slot.extraRir) && slot.extraRir > 0))) return true;
  const entry = run.entries.get(track.entryId);
  if (!entry) return false;
  const { cautionIds, extraRir } = cautionsFor(run, entry);
  return strings(cautionIds).length > 0 || extraRir > 0;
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

// [PRO 2.12] SKIP: SWAP, MOVE, and DROP or DROP_AND_REDISTRIBUTE. The SWAP names the track's first swap candidate
// (`skipSwapCandidates`) here; pricing names the first one the validator accepts (`skipSwapFailure`), as a swap request
// is priced, before the options are offered.
function skipProposal(run, track, since) {
  const swap = skipSwapCandidates(run, track)[0] ?? null;
  const last = lastManaged(run, track);
  let drop;
  if (last) drop = option('DROP', {}, 'C6');
  else if (dropPasses(run, track)) drop = option('DROP', {});
  else drop = skipGeneratorOption(run, track, 'DROP_AND_REDISTRIBUTE');
  const options = [
    swap ? option('SWAP', swapEffect(run, swap, anchorOf(slotsOfTrack(run, track.trackId)))) : option('SWAP', {}, 'NO_ELIGIBLE_SWAP'),
    skipGeneratorOption(run, track, 'MOVE'),
    drop,
  ];
  return makeProposal({
    kind: 'SKIP', scope: { trackId: track.trackId }, trigger: { since },
    reason: { code: 'SKIPPED', params: { times: track.counters.skipStreak } }, options, openedIn: run.version,
  });
}

// The candidates of a SKIP's SWAP in order ([PRO 2.22] step 3, `swapCandidates` for a preference): the exercise's
// database swaps, the slot's alternatives, then the generator's pick, none of them held in a session that holds the
// track, since the swap replaces the exercise in all of them. Empty for a track outside the database or in no session.
function skipSwapCandidates(run, track) {
  const entry = run.entries.get(track.entryId);
  const slot = slotsOfTrack(run, track.trackId)[0];
  const session = sessionsOfTrack(run, track.trackId)[0]?.session;
  return entry && session ? swapCandidates(run, entry, session, slot, 'preference', heldWithTrack(run, track.trackId)) : [];
}

// A SKIP's SWAP priced as a swap request is ([PRO 2.22] step 6, `applySwapRequests`; final coach finding P11F-01): of the
// track's candidates in order (`skipSwapCandidates`), the first whose swap the validator accepts on the candidate is
// the target, so a first candidate that fails (a machine's swap over the time cap) never blocks the option while a
// later one passes, and the option names the target it prices (`swapEffect`, D-071). With none accepted the option
// names the first candidate and is blocked by that candidate's failing check; with no candidate left (the pool or the
// sessions changed since it was offered) its own target is priced, blocked when a session of the track now holds it
// (`swapHeldBlocked`). Returns the failure that blocks it, else null; sets `o.effect` to the target it names.
function skipSwapFailure(run, p, o, base) {
  const track = run.plan.prescription.tracks[p.scope?.trackId];
  const candidates = isObject(track) && track.state !== 'RETIRED' ? skipSwapCandidates(run, track) : [];
  if (candidates.length === 0) {
    if (swapHeldBlocked(run, p, o)) return { code: o.blockedBy, detail: null };
    return optionFailure(run, (trial) => applyOption(trial, p, o), base);
  }
  const anchor = anchorOf(slotsOfTrack(run, track.trackId));
  let first = null;
  for (const e of candidates) {
    const effect = swapEffect(run, e, anchor);
    const failed = optionFailure(run, (trial) => applyOption(trial, p, { ...o, effect }), base);
    if (failed === null) {
      o.effect = effect;
      return null;
    }
    first ??= { effect, failed };
  }
  o.effect = first.effect;
  return first.failed;
}

// A SKIP always keeps an answer that passes (R-09-065: the exercise is swapped, moved or dropped after the answer;
// final coach finding P11L-01): when none of its options passes (the SWAP over the time cap with every candidate, no
// layout for MOVE or DROP_AND_REDISTRIBUTE), it offers a plain DROP, which takes the exercise out of every session that
// holds it and gives its sets to no other exercise. The DROP passes with the decisions it needs, each listed on it
// (`effect.decisions`, `{code, scope, value?}`, as `decisionFor` records a decision-class finding the drop brings: a
// muscle below its weekly floor, C8, for example), which the user accepts by taking it (`dropOption`; BRIEF §1 puts
// the user's adherence above the theoretical optimum, so the floor gives way to a drop the user chooses). A finding no
// decision relaxes (a session left without a planned exercise, C6; a major muscle at zero, C7) leaves it blocked by its
// check. Without the validator only C6 is known (`lastManaged`). The option is appended, or a DROP already listed is
// priced again this way.
function skipFallbackDrop(run, p, base) {
  if (p.options.some((o) => o.validatorOk)) return;
  const track = run.plan.prescription.tracks[p.scope?.trackId];
  if (!isObject(track) || track.state === 'RETIRED') return;
  let drop = p.options.find((o) => o.id === 'DROP');
  if (!drop) {
    drop = option('DROP', {});
    p.options.push(drop);
  }
  const settle = (blockedBy, effect = {}) => {
    drop.effect = effect;
    if (blockedBy === null) {
      drop.validatorOk = true;
      delete drop.blockedBy;
    } else {
      drop.validatorOk = false;
      drop.blockedBy = blockedBy;
    }
  };
  if (lastManaged(run, track)) return settle('C6');
  if (!validatorReady(run)) return settle(null);
  const reason = { code: 'SKIP_DROP', params: { proposalId: p.proposalId } };
  const at = isoDay(dayOf(run.runAt));
  const decisions = [];
  for (const f of optionFailures(run, (trial) => dropTrack(trial, trial.plan.prescription.tracks[track.trackId], reason), base)) {
    const record = f.code !== 'C5' && f.detail?.severity === 'decision' ? decisionFor(f.detail, { choice: 'accept', at }) : null;
    if (record === null) return settle(f.code);
    decisions.push({ code: record.code, scope: record.scope, ...(Number.isFinite(record.value) ? { value: record.value } : {}) });
  }
  const effect = decisions.length > 0 ? { decisions } : {};
  const failed = optionFailure(run, (trial) => applyOption(trial, p, { ...drop, effect }), base);
  return settle(failed === null ? null : failed.code, effect);
}

// SKIP's MOVE ("the generator finds room in another session within the time cap") and DROP_AND_REDISTRIBUTE [PRO
// 2.12] are generator runs [GEN 2.14]: the option is the generator's recommended passing layout for it, priced, and
// the layout's id is kept so that an accepted option applies the layout offered while it still passes. The layout is
// the generator's own, which can fill the room it frees with an exercise a session does not hold now (the skipped
// exercise MOVE moves, or a new one): the option names each one in `added` (`layoutAdded`, `{session, entryId}`) beside
// the exercises it takes out (`removed`), so the user knows every exercise it puts in before choosing (D-071; final
// coach findings P11F-02 and P11L-01), and an accepted option applies only a layout that adds exactly those
// (`addsAsOffered`). A MOVE's layout takes the exercise out of a session that holds it now (`movesOut`): the generator
// can pick the same exercise again for the room the move frees, which moves nothing. With no passing layout the option
// is blocked by the plan check a layout would break, or `NO_FITTING_RESTRUCTURE` (`layoutBlock`).
function skipGeneratorOption(run, track, id) {
  if (typeof run.generator?.restructure !== 'function') return option(id, { generated: true }, 'NO_GENERATOR');
  const generated = callRestructure(run, { kind: 'SKIP', option: id, trackId: track.trackId });
  const picked = skipLayout(generated, null, skipAdmits(run, id, track.trackId));
  if (!picked) return option(id, { generated: true }, layoutBlock(generated.options));
  return option(id, { ...(isObject(picked.effect) ? picked.effect : {}), generated: true, generatorOption: picked.id, added: layoutAdded(run, picked) });
}

// The generator's layout of a SKIP option: the one with the `offered` id while it passes, otherwise the recommended
// passing one, otherwise the first passing one; null when none passes. `admits` narrows the passing layouts
// (`skipAdmits`).
function skipLayout({ options, recommended }, offered, admits = () => true) {
  const passing = options.filter((o) => o.validatorOk !== false && admits(o));
  return passing.find((o) => o.id === offered) ?? passing.find((o) => o.id === recommended) ?? passing[0] ?? null;
}

// The layouts a SKIP's option may be: any for DROP_AND_REDISTRIBUTE, one that moves the exercise for MOVE
// (`movesOut`), and for an accepted option also one that adds what it named (`addsAsOffered`, given `chosen`).
function skipAdmits(run, id, trackId, chosen = null) {
  const moves = id === 'MOVE' ? movesOut(run, trackId) : () => true;
  const named = chosen === null ? () => true : addsAsOffered(run, chosen, trackId);
  return (layout) => moves(layout) && named(layout);
}

// Whether a MOVE's layout takes the track's exercise out of at least one active session that holds the track now (the
// layout's session of that key does not hold the exercise, or is gone).
function movesOut(run, trackId) {
  const entryId = run.plan.prescription.tracks[trackId]?.entryId ?? null;
  const own = sessionsOfTrack(run, trackId).map(({ session }) => session.key);
  return (layout) => {
    const sessions = arrayOf(layout?.prescription?.sessions).filter((s) => isObject(s) && s.status !== 'retired');
    return own.some((key) => !arrayOf(sessions.find((s) => s.key === key)?.slots).some((slot) => slot?.entryId === entryId && slot.managed !== false));
  };
}

// The exercises a layout puts in a session that the plan's active session of that key does not hold now, each
// `{session, entryId}`, in the layout's session and slot order: every database exercise of a managed slot of an active
// session of the layout (a session the plan does not have lists all of them), once per session. The mirror of the
// generator's `removed` (recalc-preview.mjs `withRemoved`); the preview names each one (`optionView`).
function layoutAdded(run, layout) {
  const held = new Map(activeSessionsOf(run.plan).map((s) => [s.key, new Set(arrayOf(s.slots).map((slot) => slot?.entryId).filter((id) => typeof id === 'string'))]));
  const out = [];
  for (const s of arrayOf(layout?.prescription?.sessions)) {
    if (!isObject(s) || s.status === 'retired') continue;
    const seen = new Set();
    for (const slot of arrayOf(s.slots)) {
      const id = slot?.entryId;
      if (!isObject(slot) || slot.managed === false || typeof id !== 'string' || seen.has(id) || held.get(s.key)?.has(id)) continue;
      seen.add(id);
      out.push({ session: s.key, entryId: id });
    }
  }
  return out;
}

// Whether a layout laid out again for an accepted SKIP option adds exactly the exercises the option named before the
// user chose it (its `added`; D-071, final coach finding P11L-01), so the user never gets an exercise the option did
// not name. An option offered before options named their additions promised none but the skipped exercise MOVE moves.
function addsAsOffered(run, chosen, trackId) {
  const key = (list) => list.map((a) => `${a.session}|${a.entryId}`).sort(cmp).join(',');
  const offered = Array.isArray(chosen.effect?.added) ? key(chosen.effect.added.filter(isObject)) : null;
  const own = run.plan.prescription.tracks[trackId]?.entryId ?? null;
  return (layout) => {
    const adds = layoutAdded(run, layout);
    return offered === null ? adds.every((a) => a.entryId === own) : key(adds) === offered;
  };
}

// Why a SKIP's MOVE or DROP_AND_REDISTRIBUTE, or a safety swap's DROP_AND_REDISTRIBUTE (`redistributeOption`), is
// blocked when no layout for it passes (final coach finding P11L-01): the plan check the first layout the validator
// blocks would break (`checkOf` its finding: C5 the session's time, C8 a muscle's weekly sets, ...), else
// `NO_FITTING_RESTRUCTURE`: no layout was made (a MOVE with no other session) or the generator could not lay one out,
// or every layout that passes keeps the exercise where it is (a MOVE, `movesOut`). The generator's own failure codes
// (INPUT_INVALID for a pin a session refuses, INFEASIBLE, VALIDATION) never reach the user.
function layoutBlock(options) {
  if (arrayOf(options).some((o) => o?.validatorOk !== false)) return 'NO_FITTING_RESTRUCTURE';
  for (const o of arrayOf(options)) {
    if (typeof o?.blockedBy !== 'string') continue;
    const check = checkOf({ code: o.blockedBy });
    if (/^C\d+$/.test(check)) return check;
  }
  return 'NO_FITTING_RESTRUCTURE';
}

// SKIP's DROP only while volume and balance still pass the validator without the track [PRO 2.12]; unknown (so
// DROP_AND_REDISTRIBUTE) when the validator cannot run.
function dropPasses(run, track) {
  if (!validatorReady(run)) return false;
  return optionBlock(run, (trial) => dropTrack(trial, track, { code: 'SKIP_DROP', params: {} })) === null;
}

// A set-count change on tracks (`picks`, `{trackId, sets}`) that the validator accepts on the candidate (VOLUME_UP's
// time cap and band, the fewer-sets alternative's floors and balance, [PRO 2.13]); false when it cannot run.
function setsPass(run, picks, base) {
  if (!validatorReady(run)) return false;
  return optionBlock(run, (trial) => setCounts(trial, { tracks: picks }, { code: 'SETS_TRIAL', params: {} }), base) === null;
}

// ---------------------------------------------------------------------------------------------------------------
// Step 7: overlay progress and expiry [PRO 2.14]

// The timed overlays (an easy week, the reactive set cut, `TIMED_OVERLAY_KINDS`) count the plan sessions performed under
// them and are reversed automatically by the first run after they expire (§9 "a temporary state that the next run
// reverses"; R-09-072, R-09-071). END_EASY_WEEK ends an easy week early; a set cut runs its week.
function progressOverlays(run) {
  const p = run.plan.prescription;
  const ended = run.requests.some((r) => r.kind === 'END_EASY_WEEK');
  const workouts = [...planWorkouts(run.plan, run.exposures, run.R).values()].filter((w) => w.planSession);
  for (const [id, o] of Object.entries(p.overlays).sort(([a], [b]) => cmp(a, b))) {
    if (!TIMED_OVERLAY_KINDS.includes(o.kind)) continue;
    const easy = o.kind === 'EASY_WEEK';
    if (ended && easy) {
      reverseOverlay(run, id, { code: 'USER_REQUEST', params: {} }, false);
      continue;
    }
    const from = parseInstant(o.appliedAt);
    const added = workouts.filter((w) => run.exposures.some((x) => x.workoutId === w.workoutId) && w.ms >= from).length;
    const state = overlayProgress(o, { runAt: run.runAt, sessions: added });
    if (state.expired) {
      o.progress = { sessions: state.sessions };
      reverseOverlay(run, id, { code: easy ? 'EASY_WEEK_EXPIRED' : 'VOLUME_DOWN_EXPIRED', params: { by: state.by } }, true);
    } else if (state.sessions !== o.progress.sessions) {
      const before = o.progress.sessions;
      o.progress = { sessions: state.sessions };
      addItem(run, {
        kind: 'OVERLAY_ADDED', scope: { overlay: id }, paths: [`/overlays/${id}/progress`], from: { sessions: before }, to: { sessions: state.sessions },
        reason: { code: 'OVERLAY_PROGRESS', params: { of: o.expires?.sessions ?? null } }, rule: easy ? 'progression.easyWeek.progress' : 'progression.volumeDown.progress', auto: true,
      });
    }
  }
}

// The end of an overlay [PRO 2.14]: into `overlayHistory`, and every covered track starts a new block. Only the plan's
// easy week (plan scope) sets `lastEasyWeekEnd`, from which the planned easy week counts its weeks and the reactive one
// its `easyWeek.minGapDays` (Stage 6 finding P5F-05); a track-scope easy week leaves its end on each covered track as
// an EASY_WEEK_ENDED mark (`counters.loadDowns`, whose element shape [PRO 4.1] leaves open), so the stall of that track
// is not offered another one within `minGapDays` (`easyWeekAllowedFor`).
function reverseOverlay(run, id, reason, auto) {
  const p = run.plan.prescription;
  const o = p.overlays[id];
  if (!o) return;
  delete p.overlays[id];
  p.planState.overlayHistory = [...arrayOf(p.planState.overlayHistory), { ...structuredClone(o), id }];
  const easy = o.kind === 'EASY_WEEK';
  if (easy && o.scope === 'plan') p.planState.lastEasyWeekEnd = run.writeAt;
  for (const track of Object.values(p.tracks)) {
    if (track.state === 'RETIRED' || !coversTrack(o, track.trackId)) continue;
    newBlock(track);
    if (easy && o.scope !== 'plan') {
      track.counters.loadDowns = [...arrayOf(track.counters.loadDowns).filter((e) => e?.kind !== EASY_WEEK_ENDED_MARK), { kind: EASY_WEEK_ENDED_MARK, at: run.writeAt }];
    }
  }
  addItem(run, {
    kind: 'OVERLAY_REVERSED', scope: { overlay: id }, paths: [`/overlays/${id}`, '/planState'], from: { kind: o.kind }, to: null,
    reason, rule: o.kind === 'EASY_WEEK' ? 'progression.easyWeek.reverse' : o.kind === 'VOLUME_DOWN' ? 'progression.volumeDown.reverse' : 'progression.overlay.reverse', auto,
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Step 8: plan-level signals and proposals [PRO 2.13]

function planLevel(run) {
  const R = run.R;
  const profile = run.plan.profile;
  const exposures = Object.values(run.plan.runtime.exposures);
  const proposals = { ...run.plan.runtime.proposals, ...Object.fromEntries(run.runProposals) };
  const signals = planSignals(run.plan, { runAt: run.runAt, exposures, workouts: run.rebased.workouts, proposals }, R);
  run.signals = signals;
  const found = [];
  const prop = R.get('progression.proposals');
  const easyActive = easyWeekActive(run);
  const recentEasy = easyWeekRecent(run);
  const firstApply = parseInstant(run.plan.runtime.activeFrom);
  const windowIndex = Number.isFinite(firstApply) ? Math.floor((run.runAtMs - firstApply) / MS_PER_DAY / R.get('signals.window').minAgeDays) : 0;
  const poor = run.checkin.recovery === 'poor';
  const reactive = poor ? 'POOR_RECOVERY' : signals.broadDrop.holds ? 'BROAD_DROP' : (signals.stalledShare ?? 0) >= R.get('signals.stalledShareForEasyWeek') ? 'MANY_STALLS' : null;
  // Stage 6 finding p2-intermediate N1: a plan easy week leaves out each track whose own easy week is in force or ended
  // within `easyWeek.minGapDays` (`easyWeekSpared`); its reason names them (`params.spared`), so the skill says those
  // exercises have had their lighter week and stay on their plan. When it would leave out every active track it is no
  // easy week at all: the reactive one is then answered as one within the gap is (a set cut), and the planned one waits.
  const spared = easyWeekSpared(run);
  const sparedParams = spared.length > 0 ? { spared } : {};
  const coversNone = spared.length > 0 && spared.length >= activeTracks(run).length;
  if (reactive && !easyActive) {
    if (recentEasy || coversNone) {
      run.suggestions.push({ code: 'FATIGUE_AFTER_RECENT_EASY_WEEK', params: { reason: reactive } });
      found.push(planShell('VOLUME_DOWN', { reason: reactive, headVersion: run.head.header.version }, { code: reactive, params: {} }, () => fewerSetsProposal(run, reactive, signals)));
    } else {
      // The STALLs this run opened wait behind a reactive easy week ([PRO 2.12] "Budgets"): `held` names their tracks,
      // so the easy week's reason says which stalls it answers (§9; Stage 6 finding P4-06).
      found.push(planShell('EASY_WEEK', { reason: reactive, headVersion: run.head.header.version }, { code: reactive, params: {} }, () => {
        const held = newStalls(run);
        return makeProposal({
          kind: 'EASY_WEEK', scope: {}, trigger: { reason: reactive, headVersion: run.head.header.version },
          reason: {
            code: reactive,
            params: {
              regressing: signals.broadDrop.regressing, eligible: signals.broadDrop.eligible, ...(reactive === 'MANY_STALLS' ? { stalled: signals.stalled } : {}),
              ...(held.length > 0 ? { held } : {}), ...sparedParams,
            },
          },
          options: [option('EASY_WEEK', { scope: 'plan' })], recommended: 'EASY_WEEK', openedIn: run.version,
        });
      }));
    }
  }
  if (signals.overCap !== null && signals.overCap >= R.get('signals.timeCap').share) {
    const trigger = { kind: 'RESTRUCTURE_SHORTER', window: windowIndex };
    // Stage 6 finding p3-advanced/final/N8: the lifter's logged pace (`loggedPace`) goes with the reason, so the logged
    // minutes are told beside the estimate (DESIGN.md section 9), and to the generator, which lays the plan out to fit
    // the cap at that pace while holding the volume: a shorter layout keeps the sets and leaves the time it frees as
    // margin, never refilling it with more sets.
    const paced = loggedPace(run);
    const reason = { code: 'OVER_TIME_CAP', params: { share: signals.overCap, ...(paced ? { pace: paced.pace, sessions: paced.sessions } : {}) } };
    const restructure = { holdVolume: true, pace: paced?.pace ?? 1 };
    found.push(planShell('RESTRUCTURE_SHORTER', trigger, reason, () => generatorProposal(run, { kind: 'RESTRUCTURE_SHORTER', trigger, reason, restructure, pace: paced?.pace ?? null })));
  }
  // [PRO 2.13] row 3: the shortfall counts outside the window's longest break, since one block of missed sessions (a
  // holiday, an ill week) says nothing about whether the schedule fits; the suggestion is the days a week kept there.
  const adh = R.get('signals.adherence');
  const kept = signals.adherenceOutsideBreak;
  if (!run.reentryApplied && kept !== null && kept < adh.threshold && signals.missedOutsideBreak >= adh.minMissed) {
    const days = Math.max(1, Math.round(profile.schedule.days * kept));
    if (days < (profile.schedule?.days ?? Infinity)) {
      const trigger = { kind: 'RESTRUCTURE_FEWER_DAYS', window: windowIndex };
      const reason = { code: 'MISSED_SESSIONS', params: { missed: signals.missed, days } };
      found.push(planShell('RESTRUCTURE_FEWER_DAYS', trigger, reason, () => generatorProposal(run, { kind: 'RESTRUCTURE_FEWER_DAYS', trigger, reason, days })));
    }
  }
  const back = returnToLevelShell(run, signals);
  if (back) found.push(back);
  found.push(planShell('VOLUME_UP', { kind: 'VOLUME_UP', window: windowIndex }, { code: 'GOING_WELL', params: {} }, () => volumeUpProposal(run, signals, windowIndex)));
  if (signals.plannedEasyDue && !reactive && !easyActive && !coversNone) {
    // The reason says how long the lifter has trained since the last recovery (Stage 6 finding CR-01): `weeks` of
    // training since `since` (easy_week, returning_block, break or plan_start; signals.mjs `trainingSince`).
    const planned = { code: 'PLANNED', params: { weeks: signals.trainingSince.weeks, since: signals.trainingSince.from, ...sparedParams } };
    run.suggestions.push({ code: 'PLANNED_EASY_WEEK_DUE', params: {} });
    found.push(planShell('EASY_WEEK', { kind: 'EASY_WEEK', window: windowIndex }, planned, () => makeProposal({
      kind: 'EASY_WEEK', scope: {}, trigger: { kind: 'EASY_WEEK', window: windowIndex },
      reason: planned, options: [option('EASY_WEEK', { scope: 'plan' })], recommended: 'EASY_WEEK', openedIn: run.version,
    })));
  }
  // An easy week or a restructure suppresses VOLUME_UP: one offered this run, an easy week still in force, this run's
  // PROFILE_RESTRUCTURE (held by the candidate or left open) or a layout step 3 already applied; at most
  // `maxPlanPerRun` plan proposals are offered, the highest priority first, and only those are built (a restructure's
  // options are the generator's, [PRO 2.13]).
  const suppressVolume = anyEasyWeekActive(run) || [...run.runProposals.values()].some((p) => p.kind === 'PROFILE_RESTRUCTURE')
    || run.changelog.some((c) => c.kind === 'RESTRUCTURE')
    || found.some((s) => s.kind === 'EASY_WEEK' || s.kind === 'VOLUME_DOWN' || s.kind.startsWith('RESTRUCTURE'));
  const ordered = found
    .filter((s) => !(suppressVolume && s.kind === 'VOLUME_UP'))
    .filter((s) => !planSnoozed(run, s, signals))
    .sort((a, b) => planPriority(a) - planPriority(b) || cmp(a.proposalId, b.proposalId));
  run.planProposals = [];
  for (const shell of ordered) {
    if (run.planProposals.length >= prop.maxPlanPerRun) break;
    const p = shell.build();
    if (p) run.planProposals.push(p);
  }
  const planned = ordered.find(isPlannedEasyWeek);
  if (planned && plannedEasyWeekExtra(run.planProposals, planned)) {
    const p = planned.build();
    if (p) run.planProposals.push(p);
  }
  for (const p of run.planProposals) run.runProposals.set(p.proposalId, p);
  // A deferred plan proposal is re-evaluated at the next run [PRO 2.13]: one this run did not offer again is withdrawn
  // (its decline, if any, and its snooze stay).
  const offeredIds = new Set(run.planProposals.map((p) => p.proposalId));
  for (const p of storedOpen(run)) if (PLAN_PROPOSAL_KINDS.has(p.kind) && !offeredIds.has(p.proposalId)) withdrawStored(run, p.proposalId);
}

// The tracks of the open STALL proposals this run opened, in track-id order: those a reactive easy week holds back.
function newStalls(run) {
  return [...run.runProposals.values()]
    .filter((p) => p.kind === 'STALL' && p.status === 'open' && p.openedIn === run.version && typeof p.scope?.trackId === 'string')
    .map((p) => p.scope.trackId)
    .sort(cmp);
}

// Stage 6 finding P3-07 (§6 Recovery: a planned easy week roughly every 4 to 8 weeks for intermediate and advanced
// lifters): a due planned easy week is not counted against `progression.proposals.maxPlanPerRun`. It has the lowest
// plan priority, so a restructure or another plan proposal offered in every run (sessions that keep running over the
// cap, a declined restructure whose snooze ends) would otherwise defer it run after run; it is offered beside the
// run's plan proposal unless that one already manages load (an easy week or a volume cut). Its own decline snoozes it
// as before.
function isPlannedEasyWeek(p) {
  return p?.kind === 'EASY_WEEK' && p.reason?.code === 'PLANNED';
}

function plannedEasyWeekExtra(chosen, planned) {
  return !chosen.some((p) => p.proposalId === planned.proposalId || p.kind === 'EASY_WEEK' || p.kind === 'VOLUME_DOWN');
}

// A plan proposal before it is built: its kind, reason and trigger order and snooze it; `build` makes it (null when it
// has no option to offer).
function planShell(kind, trigger, reason, build) {
  return { kind, reason, proposalId: proposalId(kind, {}, trigger), build };
}

// A plan proposal whose options the generator builds [PRO 2.13] (RESTRUCTURE_SHORTER: supersets, fewer sets or fewer
// exercises; RESTRUCTURE_FEWER_DAYS; RETURN_TO_LEVEL under the profile without `returning`): `GeneratorApi.restructure`
// with the continuing managed slots pinned, its priced options listed with `validatorOk` and `blockedBy`, recommended
// first. The run keeps the generated prescriptions, so an accepted option applies exactly that option's. Null when the
// generator gives no option.
function generatorProposal(run, x) {
  const generated = callRestructure(run, { kind: x.kind, profile: x.profile, days: x.days, trackId: x.trackId, option: x.option, restructure: x.restructure });
  if (generated.options.length === 0) return null;
  const before = weeklyVolume(run, run.plan);
  const cap = sessionCap(run.plan.profile);
  const options = generated.options.map((o) => {
    const effect = { ...(isObject(o.effect) ? o.effect : {}), generated: true };
    const volume = before === null ? null : volumeChange(run, before, o.prescription);
    if (volume !== null) effect.volume = volume;
    const reordered = orderChanges(run, o.prescription);
    if (reordered.length > 0) effect.reordered = reordered;
    const pairs = pairChanges(run, o.prescription);
    if (pairs.length > 0) effect.pairs = pairs;
    const paced = Number.isFinite(x.pace) ? pacedMinutes(effect, x.pace, cap) : null;
    if (paced !== null) effect.paced = paced;
    return option(o.id, effect, o.validatorOk === false ? (o.blockedBy ?? 'VALIDATION') : null);
  });
  const p = makeProposal({ kind: x.kind, scope: x.scope ?? {}, trigger: x.trigger, reason: x.reason, options, recommended: recommendedLayout(options, generated.recommended), openedIn: run.version });
  run.generated.set(p.proposalId, generated.options);
  return p;
}

// Stage 6 findings P3-08 and P5-05 (§1: the user's hard constraints and stated preferences rank above optimality; §6
// Time budget: supersets, fewer sets or fewer exercises when time is short): the recommended layout of a plan
// restructure is the first passing option, in the generator's order, that needs no accepted trade-off (no
// `effect.decisions`, such as a muscle below its weekly floor) and lowers no muscle's weekly sets; else the first
// passing one that needs no trade-off; else the generator's pick. So, where the rules below leave a choice, a superset
// layout that the profile allows when time is short (`supersets` "if needed") and that keeps every floor is recommended
// before fewer exercises that drop arms below their floor, and a layout that takes sets from some muscles is never
// recommended over one that does not.
//
// Stage 6 finding p3-advanced/final/N8 (§1: the cap is a hard constraint; §9: restructure to fit real life): when the
// options carry their minutes at the lifter's logged pace (`effect.paced`, RESTRUCTURE_SHORTER), a layout is recommended
// only when every session fits the cap at that pace, before the rules above; when none fits, every option says it does
// not fit (`paced.fits` false), so the skill never presents one as the answer to sessions that run long.
//
// D-084 (Stage 6 finding p3-advanced/closeout/N16; BRIEF §1: the time cap, a hard constraint, ranks above volume
// minimums): when none fits, the passing layout whose longest session comes closest to the cap at that pace is
// recommended, whatever it costs, since it is the one that comes nearest to the hard constraint; the rules above only
// break a tie (a layout that needs no trade-off and lowers no muscle, then one that needs no trade-off, then the rest),
// and then the generator's order. Its costs are in its effect (`decisions`, the muscles it takes below their weekly
// minimum; `volume`; `removed`, the exercises it takes out), and every option's `paced.fits` false tells the skill to
// state them and ask the cap question beside it (raise the cap, or keep it); the plan as it is, which runs past the
// cap, is never the recommendation over a layout that comes closer.
//
// D-086 (Stage 6 finding p3-advanced/tail/N18; BRIEF §6 states frequency and neglected areas as rules and the volume
// band as "roughly"; §1: a preference for supersets when time is short allows the pairing, not the removal of
// exercises): among the layouts that fit at the pace, one that removes no exercise (`effect.removed` empty) and whose
// decisions are only VOLUME_BELOW_FLOOR, so every muscle is still trained as often and every neglected area still
// worked, ranks before one that removes an exercise or brings FREQUENCY_ONCE, NEGLECTED_MISSING or any other decision;
// the tiers above, then the generator's order, break ties within each. Before it the fitting layouts were ranked by the
// tiers alone, so supersets that took exercises out, trained three muscles once a week and dropped the rear delts' only
// direct exercise were recommended over "Fewer sets", which kept every exercise, because the generator lists them
// first. It ranks only layouts that fit: when none fits, D-084 and its tie-break above stand unchanged.
function recommendedLayout(options, given) {
  // A longer session cap is the user's call (§1: the cap is a hard constraint), so a layout that raises it is offered
  // but never recommended over one that keeps it.
  const passing = options.filter((o) => o.validatorOk && !Number.isFinite(o.effect?.profile?.sessionCapMin));
  const tiers = (list) => {
    const free = list.filter((o) => arrayOf(o.effect?.decisions).length === 0);
    const keeps = free.filter((o) => !isObject(o.effect?.volume) || arrayOf(o.effect.volume.lowered).length === 0);
    return [keeps, free.filter((o) => !keeps.includes(o)), list.filter((o) => !free.includes(o))];
  };
  const ranked = (list) => tiers(list).flat();
  if (passing.some((o) => isObject(o.effect?.paced))) {
    const fitting = passing.filter((o) => o.effect?.paced?.fits === true);
    if (fitting.length > 0) {
      const keepsEvery = fitting.filter(keepsEveryExercise);
      return [...ranked(keepsEvery), ...ranked(fitting.filter((o) => !keepsEvery.includes(o)))][0].id;
    }
    const longest = (o) => (isObject(o.effect?.paced?.minutes) ? Math.max(...Object.values(o.effect.paced.minutes)) : Infinity);
    const order = ranked(passing);
    const closest = order.reduce((a, b) => (longest(b) < longest(a) ? b : a), order[0]);
    if (closest) return closest.id;
  }
  const free = passing.filter((o) => arrayOf(o.effect?.decisions).length === 0);
  const keeps = free.filter((o) => !isObject(o.effect?.volume) || arrayOf(o.effect.volume.lowered).length === 0);
  return keeps[0]?.id ?? free[0]?.id ?? given;
}

// D-086 (N18): a layout that takes no exercise out of a session (`effect.removed` empty) and whose decisions, if any,
// are all VOLUME_BELOW_FLOOR: it costs weekly sets only, never a muscle's second weekly session (FREQUENCY_ONCE) or a
// neglected area's direct work (NEGLECTED_MISSING).
function keepsEveryExercise(o) {
  return arrayOf(o.effect?.removed).length === 0 && arrayOf(o.effect?.decisions).every((d) => d?.code === 'VOLUME_BELOW_FLOOR');
}

// The superset pairs a generated layout makes (`effect.pairs`; D-086, Stage 6 finding p3-advanced/tail/N18: a
// preference the user stated for supersets covers the pairing alone, so the skill cites it beside the pairs, naming
// them): per active session of the layout, in its order, each superset group of its exercises (the slots sharing a
// `supersetGroup`, at least two, each with its database `entryId`), by entry id in slot order, that the plan's active
// session of that key does not already make (the same exercises in one group); empty when the layout pairs nothing new.
function pairChanges(run, prescription) {
  const groupsOf = (session) => {
    const groups = new Map();
    for (const slot of arrayOf(session?.slots)) {
      if (!isObject(slot) || !Number.isInteger(slot.supersetGroup)) continue;
      if (!groups.has(slot.supersetGroup)) groups.set(slot.supersetGroup, []);
      groups.get(slot.supersetGroup).push(slot.entryId);
    }
    return [...groups.values()].filter((ids) => ids.length >= 2 && ids.every((id) => typeof id === 'string'));
  };
  const keyOf = (ids) => canonicalJson([...ids].sort(cmp));
  const out = [];
  for (const next of arrayOf(prescription?.sessions)) {
    if (!isObject(next) || next.status !== 'active') continue;
    const had = new Set(groupsOf(activeSessionsOf(run.plan).find((s) => s.key === next.key)).map(keyOf));
    for (const ids of groupsOf(next)) if (!had.has(keyOf(ids))) out.push({ session: next.key, entryIds: ids });
  }
  return out;
}

// A generated layout's session estimates (`effect.minutes`, whole minutes by session key, from the generator) at the
// lifter's logged pace (`loggedPace`): each estimate times the pace, to a tenth of a minute, and whether every session
// then fits the cap (`fits`); null without the estimates.
function pacedMinutes(effect, pace, cap) {
  const minutes = isObject(effect?.minutes) ? Object.entries(effect.minutes).filter(([, m]) => Number.isFinite(m)) : [];
  if (minutes.length === 0 || !Number.isFinite(cap)) return null;
  const at = Object.fromEntries(minutes.map(([k, m]) => [k, Math.round(m * pace * 10) / 10]));
  return { pace, minutes: at, fits: Object.values(at).every((m) => m <= cap) };
}

// Stage 6 finding p3-advanced/final/N8 ([PRO 2.13] row 2; DESIGN.md section 9: recalculation compares the estimate with
// logged durations and reports both): the lifter's pace, the median over the plan workouts `overCap` counts (the last
// `signals.timeCap.lastSessions` with a duration, none past `ignoreOverFactor` times the cap) of each one's logged
// minutes over the estimate of the session it was done as (its routine's binding), on the head the lifter trained on,
// at least 1 (a layout is never fitted to a pace faster than the estimate), to a hundredth; and per session the median
// logged minutes and the estimate, to a tenth of a minute. Null with fewer than `minSessions` such workouts.
function loggedPace(run) {
  const cap = sessionCap(run.plan.profile);
  if (!Number.isFinite(cap) || cap <= 0) return null;
  const rules = run.R.get('signals.timeCap');
  const sessionOf = new Map();
  for (const [key, b] of Object.entries(run.head.hevy?.bindings ?? {})) {
    for (const id of [b?.routineId, ...arrayOf(b?.routineIdHistory)]) if (typeof id === 'string' && !sessionOf.has(id)) sessionOf.set(id, key);
  }
  const sessions = new Map(activeSessionsOf(run.head).map((s) => [s.key, s]));
  const estimates = new Map();
  const estimate = (key) => {
    if (!estimates.has(key)) {
      const sec = sessions.has(key) ? timedSec(run, sessions.get(key), null, run.head) : null;
      estimates.set(key, sec === null ? null : sec / 60);
    }
    return estimates.get(key);
  };
  const logged = arrayOf(run.rebased.workouts)
    .map((w) => ({ id: w?.workoutId ?? w?.id, startTime: w?.startTime, endTime: w?.endTime, session: sessionOf.get(w?.routineId) ?? null }))
    .filter((w) => typeof w.id === 'string' && w.session !== null && Number.isFinite(parseInstant(w.startTime)))
    .sort((a, b) => parseInstant(b.startTime) - parseInstant(a.startTime) || cmp(a.id, b.id))
    .slice(0, rules.lastSessions)
    .map((w) => ({ ...w, minutes: loggedMinutes(w), estimate: estimate(w.session) }))
    .filter((w) => w.minutes !== null && w.minutes <= cap * rules.ignoreOverFactor && Number.isFinite(w.estimate) && w.estimate > 0);
  if (logged.length < rules.minSessions) return null;
  const median = (values) => {
    const v = [...values].sort((a, b) => a - b);
    const mid = Math.floor(v.length / 2);
    return v.length % 2 === 1 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
  };
  const tenth = (m) => Math.round(m * 10) / 10;
  const pace = Math.max(1, Math.round(median(logged.map((w) => w.minutes / w.estimate)) * 100) / 100);
  const byKey = {};
  for (const key of [...new Set(logged.map((w) => w.session))].sort(cmp)) {
    byKey[key] = { loggedMin: tenth(median(logged.filter((w) => w.session === key).map((w) => w.minutes))), estimatedMin: tenth(estimate(key)) };
  }
  return { pace, sessions: byKey };
}

// Stage 6 finding P5-07 (§9: deliberate app edits are the user's intent, R-09-029): the order changes a generated
// layout makes, so the user sees them before accepting it. Per active session of the plan whose key the layout keeps,
// the exercises both hold, in the plan's order (`from`, which holds any order the user set in the app and the sync
// adopted) and in the layout's (`to`), when the two differ; empty when the layout keeps every such order. The plan
// records no provenance of an order, so every change is listed, the user's and the planner's alike.
function orderChanges(run, prescription) {
  const out = [];
  for (const session of activeSessionsOf(run.plan)) {
    const next = arrayOf(prescription?.sessions).find((x) => isObject(x) && x.key === session.key && x.status === 'active');
    if (!next) continue;
    const after = arrayOf(next.slots).map((x) => x?.entryId).filter((id) => typeof id === 'string');
    const from = arrayOf(session.slots).map((x) => x?.entryId).filter((id) => typeof id === 'string' && after.includes(id));
    const to = after.filter((id) => from.includes(id));
    if (canonicalJson(from) === canonicalJson(to)) continue;
    // `byUser` (P5-07): the order the layout changes is the user's own app order (`run.userOrders`), at least two of
    // its exercises held by both and put in another order.
    const own = orderOn(run.userOrders?.get(session.key) ?? [], from);
    const byUser = own.length >= 2 && canonicalJson(own) === canonicalJson(orderOn(from, own)) && canonicalJson(own) !== canonicalJson(orderOn(to, own));
    out.push({ session: session.key, from, to, ...(byUser ? { byUser: true } : {}) });
  }
  return out;
}

// Weekly working sets per checked muscle of a plan (the shared volume count, [PRO 2.13] 4.9), as half sets; null
// without a taxonomy.
function weeklyVolume(run, plan) {
  const v = volumeOf(run, plan);
  if (v === null) return null;
  const muscles = {};
  for (const muscle of Object.keys(v.report.muscles).sort()) muscles[muscle] = halfSets(v.report, muscle) / v.report.D;
  let sets = 0;
  for (const s of activeSessionsOf(plan)) for (const slot of arrayOf(s.slots)) sets += workingSets(plan.prescription.tracks[slot.trackId]);
  return { muscles, sets };
}

// What a generated layout does to the weekly volume (P5-05, P7-01): working sets a week before and after, the muscles
// whose weekly fractional sets rise or fall, and for each of them its weekly sets before and after (`weekly`, muscle to
// [before, after]), so a layout that mostly changes effort or rest is not presented as "more sets" and a trade-off
// can be given in numbers.
function volumeChange(run, before, prescription) {
  if (!isObject(prescription) || !Array.isArray(prescription.sessions) || !isObject(prescription.tracks)) return null;
  const after = weeklyVolume(run, { ...run.plan, prescription: { ...run.plan.prescription, sessions: prescription.sessions, tracks: prescription.tracks } });
  if (after === null) return null;
  const muscles = [...new Set([...Object.keys(before.muscles), ...Object.keys(after.muscles)])].sort();
  const delta = (m) => (after.muscles[m] ?? 0) - (before.muscles[m] ?? 0);
  const changed = muscles.filter((m) => delta(m) !== 0);
  return {
    setsBefore: before.sets,
    setsAfter: after.sets,
    raised: changed.filter((m) => delta(m) > 0),
    lowered: changed.filter((m) => delta(m) < 0),
    weekly: Object.fromEntries(changed.map((m) => [m, [(before.muscles[m] ?? 0) / 2, (after.muscles[m] ?? 0) / 2]])),
  };
}

function callRestructure(run, x) {
  const pinned = pinnedSlots(run, { poolSafe: x.poolSafe === true });
  const result = callGenerator(run, 'restructure', {
    plan: run.plan, profile: generatorProfile(run, x.profile ?? run.plan.profile, pinned), head: run.head, reason: x.reason ?? x.kind, kind: x.kind,
    ...(typeof x.option === 'string' ? { option: x.option } : {}), failing: [], pinned, exclude: droppedList(run), orders: userOrderList(run),
    ...(x.kind !== 'SKIP' ? { profileEffects: true } : {}),
    ...(Number.isInteger(x.days) ? { days: x.days } : {}), ...(typeof x.trackId === 'string' ? { trackId: x.trackId } : {}),
    ...(isObject(x.restructure) ? { restructure: { ...x.restructure } } : {}),
    runAt: run.runAt, db: run.db, rules: run.R, resolution: run.resolution, taxonomy: run.taxonomy,
  });
  return { options: generatedOptions(result), recommended: typeof result?.recommended === 'string' ? result.recommended : null };
}

// [PRO 2.13] RETURN_TO_LEVEL (priority 4, before VOLUME_UP): a returning profile, at least `reentry.ceilingMaxDays`
// days since it became returning (`returningSince`), adherence of at least `signals.adherence.threshold`, no broad
// drop, no pain, no active easy week and no track under a re-entry ceiling. Its options are 2.22 step 5's restructure
// under the profile with `experience.returning` false; decline and defer keep the current plan, which still passes.
// The trigger's `since` is that date, so a new layoff that sets the flag again gets a new id.
function returnToLevelShell(run, signals) {
  const R = run.R;
  const profile = run.plan.profile;
  if (profile.experience?.returning !== true) return null;
  const since = returningSince(run);
  const sinceMs = parseInstant(since);
  if (!Number.isFinite(sinceMs) || (run.runAtMs - sinceMs) / MS_PER_DAY < R.get('reentry.ceilingMaxDays')) return null;
  if (signals.adherence === null || signals.adherence < R.get('signals.adherence').threshold || signals.broadDrop.holds) return null;
  if (run.checkin.pain.length > 0 || Object.values(run.plan.prescription.overlays).some((o) => o.kind === 'PAIN_REDUCTION')) return null;
  if (easyWeekActive(run) || activeTracks(run).some((t) => t.ceiling !== null && t.reentryAt !== null)) return null;
  const trigger = { kind: 'RETURN_TO_LEVEL', since };
  const reason = { code: 'RETURNING_BLOCK_DONE', params: { adherence: signals.adherence } };
  const target = returnedProfile(run, profile).profile;
  return planShell('RETURN_TO_LEVEL', trigger, reason, () => generatorProposal(run, { kind: 'RETURN_TO_LEVEL', trigger, reason, profile: target }));
}

// [PRO 2.13] "since the profile became returning (the plan's first apply, or the version whose check-in set the
// flag)": this run's instant when this run's profile sets the flag; else the instant of the run whose check-in set it,
// recorded then (`recordReturningBlock`); else the plan's first apply. Null for a profile that is not returning.
function returningSince(run) {
  if (run.plan.profile?.experience?.returning !== true) return null;
  if (run.base.profile?.experience?.returning !== true) return run.writeAt;
  const recorded = run.plan.runtime.snoozes?.[RETURNING_BLOCK]?.since;
  return Number.isFinite(parseInstant(recorded)) ? recorded : run.plan.runtime?.activeFrom ?? null;
}

// The run that sets the returning flag records its instant (`since`); the run that clears it records the block's end
// (`ended`), from which a planned easy week counts its weeks of training (signals.mjs `trainingSince`, Stage 6 finding
// CR-01: the lighter block already gave the recovery). The plan file names no field for these dates, so they are kept
// in `runtime.snoozes` under a key no proposal kind uses: runtime state, never rolled back, like the profile they date
// ([PRO 2.17], 2.19).
function recordReturningBlock(run) {
  const snoozes = run.plan.runtime.snoozes;
  const returning = run.plan.profile?.experience?.returning === true;
  const was = run.base.profile?.experience?.returning === true;
  if (returning && !was) snoozes[RETURNING_BLOCK] = { since: run.writeAt };
  else if (!returning && was) {
    const since = snoozes[RETURNING_BLOCK]?.since;
    snoozes[RETURNING_BLOCK] = { ...(Number.isFinite(parseInstant(since)) ? { since } : {}), ended: run.writeAt };
  } else if (!returning && !Number.isFinite(parseInstant(snoozes[RETURNING_BLOCK]?.ended))) delete snoozes[RETURNING_BLOCK];
}

// The profile RETURN_TO_LEVEL moves to: `experience.returning` false, its flags derived again, and an accepted volume
// decision without an amount dropped, since the band rises (`withoutStaleVolumeDecisions`, Stage 6 finding P5-06): the
// generator lays the options out against it, and accepting one records it.
function returnedProfile(run, profile) {
  const target = withFlags({ ...structuredClone(profile), experience: { ...profile.experience, returning: false } });
  return withoutStaleVolumeDecisions(run, profile, target);
}

// An accepted RETURN_TO_LEVEL option is that profile change ([PRO 2.22] step 1, a PROFILE_UPDATE item) with the option.
function applyReturnToLevel(run, p, chosen) {
  const before = run.plan.profile;
  const { profile, dropped } = returnedProfile(run, before);
  run.plan.profile = profile;
  const fields = changedProfileFields(before, run.plan.profile);
  run.profileChanged = true;
  run.changedFields = [...new Set([...run.changedFields, ...fields])].sort();
  addItem(run, {
    kind: 'PROFILE_UPDATE', scope: { fields }, paths: [], from: null, to: null,
    reason: { code: 'RETURN_TO_LEVEL', params: { fields, proposalId: p.proposalId, ...(dropped.length > 0 ? { decisionsDropped: dropped } : {}) } },
    rule: 'progression.returnToLevel', auto: false,
  });
  generatorOption(run, p, chosen, { code: `${p.kind}_${chosen.id}`, params: { proposalId: p.proposalId } });
}

// The reactive easy week's alternative when one ended within `easyWeek.minGapDays` [PRO 2.13]: the rules file's
// `progression.volumeDownSetsLess` sets fewer (one by default; R-06-001) on the affected tracks (every active track for
// poor recovery, the regressing ones for a broad drop, the stalled ones for many stalls), leaving at least `sets.min`
// sets and every muscle within the volume checks it passes now (its band floor, balance), counted through the shared
// volume module with the picks so far; none without the taxonomy. The option's `tracks` give each pick's set count
// while the cut lasts, the count `volumeDownOverlay` renders; taking it adds a temporary overlay (`addVolumeDown`), so
// the base keeps its sets and the run after the cut has run its course reverses it (BRIEF §9; Stage 7 audit R-09-071).
function fewerSetsProposal(run, reason, signals) {
  const setsMin = run.R.get('sets.min');
  const setsLess = run.R.get('progression.volumeDownSetsLess');
  const tracks = activeTracks(run);
  let affected = null;
  if (reason === 'BROAD_DROP') affected = new Set(signals.broadDrop.tracks);
  else if (reason === 'MANY_STALLS') affected = new Set(tracks.filter((t) => t.state === 'STALLED').map((t) => t.trackId));
  const picks = [];
  const base = validatorReady(run) ? candidateFailures(run) : null;
  for (const track of tracks) {
    if (affected !== null && !affected.has(track.trackId)) continue;
    if (!Number.isInteger(track.rx.sets) || track.rx.sets - setsLess < setsMin) continue;
    const pick = { trackId: track.trackId, sets: track.rx.sets - setsLess };
    if (!setsPass(run, [...picks, pick], base)) continue;
    picks.push(pick);
  }
  if (picks.length === 0) return null;
  return makeProposal({
    kind: 'VOLUME_DOWN', scope: {}, trigger: { reason, headVersion: run.head.header.version },
    reason: { code: reason, params: { tracks: picks.length } }, options: [option('REMOVE_SETS', { tracks: picks })],
    recommended: 'REMOVE_SETS', openedIn: run.version,
  });
}

// The plan's easy week is the plan-scope one (Stage 6 finding P5F-05): a stall's easy week on one exercise is that
// exercise's lighter week, which neither restarts the planned easy-week count (`lastEasyWeekEnd`, `reverseOverlay`),
// nor holds back a reactive plan easy week or RETURN_TO_LEVEL while it runs, nor blocks one for `easyWeek.minGapDays`
// after it ends. `planState.state` counts the plan scope only as well (`finish`).
function easyWeekActive(run) {
  return Object.values(run.plan.prescription.overlays).some((o) => o.kind === 'EASY_WEEK' && o.scope === 'plan');
}

// An easy week of any scope in force: VOLUME_UP waits for it ([PRO 2.13] "An easy week ... suppresses VOLUME_UP"), so
// no set is added to an exercise during its lighter week.
function anyEasyWeekActive(run) {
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
  const base = validatorReady(run) ? candidateFailures(run) : null;
  for (const muscle of focus.slice(0, inc.maxMuscles)) {
    const candidates = activeTracks(run)
      .filter((t) => strings(run.entries.get(t.entryId)?.muscles?.primary).includes(muscle) && !add.has(t.trackId))
      .sort((a, b) => (FATIGUE_RANK[run.entries.get(a.entryId)?.fatigue] ?? 2) - (FATIGUE_RANK[run.entries.get(b.entryId)?.fatigue] ?? 2) || cmp(a.trackId, b.trackId));
    const fits = (t) => {
      const next = new Map([...add, [t.trackId, inc.sets]]);
      return withinCeiling(run, muscle, next) && setsPass(run, [...picks, { trackId: t.trackId, muscle, sets: t.rx.sets + inc.sets }], base);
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

// Accepted options are applied one at a time on the cumulative candidate in the order the run ranks their proposals
// [PRO 2.16] step 9: the always-shown kinds first (PAIN; REENTRY, SAFETY_SWAP and PROFILE_RESTRUCTURE are answered at
// steps 3 and 4), then the plan proposals by priority, then the track proposals in [PRO 2.12]'s budget order, ties by
// proposal id. Each is checked again there by its own guards and by the validator on the candidate as step 10 builds
// it, with the options applied before it; one that no longer passes is not applied, and its proposal stays open under
// the same id with that option's `validatorOk: false` and `blockedBy` (edge cases 80 and 81).
function applyAnswers(run) {
  const items = [];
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
    items.push({ id, d, p });
  }
  items.sort((a, b) => compareAnswered(a.p, b.p));
  for (const { id, d, p } of items) {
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
      const blocked = acceptedBlock(run, p, chosen);
      if (blocked !== null) {
        chosen.validatorOk = false;
        chosen.blockedBy = blocked;
        rerank(run, p);
        p.status = 'open';
        run.runProposals.set(id, p);
        run.suggestions.push({ code: 'OPTION_BLOCKED', params: { proposalId: id, option: chosen.id, blockedBy: blocked } });
        continue;
      }
      if (p.kind === 'RETURN_TO_LEVEL') {
        applyReturnToLevel(run, p, chosen);
        p.status = 'accepted';
        run.runProposals.set(id, p);
        continue;
      }
      const before = p.scope?.trackId ? run.plan.prescription.tracks[p.scope.trackId] : null;
      const streak = before?.counters.skipStreak;
      if (before && p.kind === 'SKIP') before.counters.skipStreak = 0;
      if (applyOption(run, p, chosen) === false) {
        // A generator's layout no longer fits (`generatorOption`): nothing was applied, so the proposal stays open.
        if (before && p.kind === 'SKIP') before.counters.skipStreak = streak;
        chosen.validatorOk = false;
        chosen.blockedBy = 'NO_FITTING_RESTRUCTURE';
        if (p.kind === 'SKIP') skipFallbackDrop(run, p, null);
        rerank(run, p);
        p.status = 'open';
        run.runProposals.set(id, p);
        continue;
      }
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

function compareAnswered(a, b) {
  const rank = (p) => (ALWAYS_SHOWN.includes(p.kind) ? 0 : PLAN_PROPOSAL_KINDS.has(p.kind) ? 1 : 2);
  const ra = rank(a);
  const rb = rank(b);
  if (ra !== rb) return ra - rb;
  if (ra === 1) return planPriority(a) - planPriority(b) || cmp(a.proposalId, b.proposalId);
  if (ra === 2) return compareTrackProposals(a, b);
  return cmp(a.proposalId, b.proposalId);
}

// An accepted option checked on the cumulative candidate [PRO 2.16] step 9: a PAIN's SWAP by the no-harsher rule
// (`painSwapBlocked`), a swap's target against the sessions that hold the track (`swapHeldBlocked`), a range under the
// medical rule (`medicalRangeBlocked`), VOLUME_UP's own band guard (weekly sets stay within the band, 2.13), then the
// validator (`optionBlock`, which covers the time cap). A generator's option comes priced by the generator.
function acceptedBlock(run, p, chosen) {
  if (chosen.effect?.generated === true || !PRICED_OPTIONS.has(chosen.id)) return null;
  if (painSwapBlocked(run, p, chosen) || swapHeldBlocked(run, p, chosen) || medicalRangeBlocked(run, chosen) || easyWeekBlocked(run, p, chosen)) return chosen.blockedBy;
  if (chosen.id === 'ADD_SETS') {
    const add = new Map();
    for (const pick of arrayOf(chosen.effect?.tracks)) {
      const track = run.plan.prescription.tracks[pick.trackId];
      if (track && Number.isInteger(pick.sets)) add.set(pick.trackId, pick.sets - track.rx.sets);
    }
    for (const pick of arrayOf(chosen.effect?.tracks)) {
      if (typeof pick.muscle === 'string' && validatorReady(run) && !withinCeiling(run, pick.muscle, add)) return 'C8';
    }
  }
  return optionBlock(run, (trial) => applyOption(trial, p, chosen));
}

function applyOption(run, p, chosen) {
  const track = p.scope?.trackId ? run.plan.prescription.tracks[p.scope.trackId] : null;
  const reason = { code: `${p.kind}_${chosen.id}`, params: { proposalId: p.proposalId } };
  if (track) {
    track.remediesTried = [...new Set([...strings(track.remediesTried), chosen.id])];
    clearReductions(track);
  }
  if (chosen.effect?.generated === true) return generatorOption(run, p, chosen, reason);
  switch (chosen.id) {
    case 'CHANGE_REP_RANGE': return changeRange(run, track, chosen.effect, reason);
    case 'SET_COUNT': return changeSets(run, track, chosen.effect.sets, reason);
    case 'SWAP_VARIATION':
    case 'SWAP': return swapTrack(run, track, chosen.effect, reason, p);
    case 'DROP': return dropOption(run, p, chosen, track, reason);
    case 'EASY_WEEK': return addEasyWeek(run, chosen.effect.scope === 'track' && track ? { tracks: [track.trackId] } : 'plan', reason, track);
    case 'SWITCH_TO_DOUBLE': return switchToDouble(run, track, chosen.effect, reason);
    case 'TAKE_THE_JUMP': return takeTheJump(run, track, chosen.effect, reason);
    case 'KEEP_REDUCED': return keepReduced(run, track, reason);
    case 'MOVE':
    case 'DROP_AND_REDISTRIBUTE':
    case 'SHORTER_SESSIONS':
    case 'FEWER_DAYS': return generatorOption(run, p, chosen, reason);
    case 'ADD_SETS': return setCounts(run, chosen.effect, reason);
    case 'REMOVE_SETS': return addVolumeDown(run, chosen.effect, reason);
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

// The base range a range option sets: its `baseRange` (its `repRange` is the range shown at its load, Stage 6 findings
// N7 and P1R-04), or, on an option stored before options carried both, its `repRange`.
function optionBase(effect) {
  if (Array.isArray(effect?.baseRange) && effect.baseRange.length === 2) return effect.baseRange;
  return Array.isArray(effect?.repRange) && effect.repRange.length === 2 ? effect.repRange : null;
}

function changeRange(run, track, effect, reason) {
  const range = optionBase(effect);
  if (!track || range === null) return;
  const before = rxView(track);
  rememberLayoutRange(track);
  track.base.repRange = [...range];
  if (effect.load !== null && effect.load !== undefined) track.rx.load = onGridEasier(track, effect.load);
  newBlock(track);
  track.rx.repRange = shownRange(track, track.rx.load, ctxForTrack(run, track), run.R);
  track.rx.target = effect.target ?? range[0];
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
  if (track.method === 'top_backoff') {
    topBackoffSets(run, track, sets);
    setBackoff(run, track);
  }
  newBlock(track);
  resolveTrack(run, track);
  addItem(run, {
    kind: 'SETS_CHANGE', scope: trackScope(track), paths: [...trackPaths(track.trackId), `/tracks/${track.trackId}/base`], from: before, to: rxView(track),
    reason, rule: 'progression.setCount', auto: false,
  });
}

// A set count is every working set; a top set is laid out as the generator lays it out (assemble.mjs): one top set and
// `sets` − 1 back-off sets, none for a single set. Back-off sets added to a lone top set take the rules file's range
// narrowed by the entry's strength default; their load follows the top set ([PRO 2.9], `setBackoff`).
function topBackoffSets(run, track, sets) {
  if (sets <= 1) {
    track.rx.backoff = null;
  } else if (isObject(track.rx.backoff)) {
    track.rx.backoff.sets = sets - 1;
  } else {
    const defaults = run.entries.get(track.entryId)?.coaching?.defaults?.strength;
    track.rx.backoff = { sets: sets - 1, repRange: narrowed(run.R.get('rx.topBackoff').backoff, defaults?.repRange), load: null };
  }
}

function switchToDouble(run, track, effect, reason) {
  const range = optionBase(effect);
  if (!track || range === null) return;
  const before = rxView(track);
  track.method = 'double';
  delete track.linearSteps;
  track.base.repRange = [...range];
  newBlock(track);
  track.counters.resets = 0;
  track.rx.repRange = shownRange(track, track.rx.load, ctxForTrack(run, track), run.R);
  track.rx.target = range[0];
  clampTarget(track);
  const schemePaths = [];
  for (const { slot, index, sessionIndex } of activeSlots(run)) {
    if (slot.trackId !== track.trackId) continue;
    slot.scheme = 'double';
    schemePaths.push(`/sessions/${sessionIndex}/slots/${index}/scheme`);
  }
  resolveTrack(run, track);
  addItem(run, {
    kind: 'METHOD_SWITCH', scope: trackScope(track), paths: [...trackPaths(track.trackId), `/tracks/${track.trackId}/base`, ...schemePaths], from: { ...before, method: 'linear' },
    to: { ...rxView(track), method: 'double' }, reason, rule: 'progression.linear.switchToDouble', auto: false,
  });
}

function takeTheJump(run, track, effect, reason) {
  if (!track || !Number.isInteger(effect.load)) return;
  const before = rxView(track);
  track.rx.load = effect.load;
  // A jump that carries a range the lifter can reach at the heavier load (P9-02) takes it as its base range and starts a
  // new block, as a range change does; the target is the new floor.
  const range = optionBase(effect);
  if (range !== null) {
    rememberLayoutRange(track);
    track.base.repRange = [...range];
    newBlock(track);
    track.rx.target = effect.target ?? range[0];
  } else setLoTarget(track);
  track.counters.noProgress = 0;
  track.counters.noProgressSince = null;
  track.rx.repRange = shownRange(track, track.rx.load, ctxForTrack(run, track), run.R);
  clampTarget(track);
  setBackoff(run, track);
  resolveTrack(run, track);
  addItem(run, { kind: 'LOAD_UP', scope: trackScope(track), paths: trackPaths(track.trackId), from: before, to: rxView(track), reason, rule: 'progression.coarseStep.takeTheJump', auto: false });
}

// The range the layout gave a track before an accepted range change (a stall's CHANGE_REP_RANGE, a COARSE_STEP's lower
// range or re-based jump), kept as a LAYOUT_RANGE mark in `counters.loadDowns` (whose element shape [PRO 4.1] leaves
// open), so a later restructure that lays the exercise out with that range again continues the track (adoptPrescription)
// instead of starting a fresh one without its progression state. The first range change records it; later ones keep it.
const LAYOUT_RANGE_MARK = 'LAYOUT_RANGE';

function rememberLayoutRange(track) {
  if (layoutRange(track) !== null || !Array.isArray(track.base?.repRange)) return;
  track.counters.loadDowns = [...arrayOf(track.counters.loadDowns), { kind: LAYOUT_RANGE_MARK, repRange: [...track.base.repRange] }];
}

function layoutRange(track) {
  const mark = arrayOf(track?.counters?.loadDowns).find((e) => e?.kind === LAYOUT_RANGE_MARK);
  return Array.isArray(mark?.repRange) && mark.repRange.length === 2 ? mark.repRange : null;
}

// T16 "keep reduced": the base load becomes the load the covering pain reductions render, with no ceiling, and a cut
// an earlier run's re-fit owed them is spent (`settleOwedCut`, also on an empty load, so no mark outlives the hold).
// The track's load and rep target before the keep and the reductions it left are recorded for this run's re-fit
// (`keptUnderReserve`): a new injury reported in the same run is the same complaint (Stage 6 P3-06, p7 N5).
function keepReduced(run, track, reason) {
  if (!track) return;
  const before = rxView(track);
  const overlays = Object.entries(run.plan.prescription.overlays).filter(([, o]) => o.kind === 'PAIN_REDUCTION' && coversTrack(o, track.trackId));
  run.keptReduced?.set(track.trackId, { load: track.rx.load, target: track.rx.target, overlays: overlays.map(([, o]) => structuredClone(o)) });
  const reduced = painReducedLoad(track, overlays.map(([, o]) => o), run.R);
  const ceiling = settleOwedCut(run, track, track.rx.load);
  if (reduced !== null) track.rx.load = Math.min(reduced, ceiling);
  // An empty load keeps the reduction through its week-one instruction (P7-02): the lifter finds the weight with the
  // reduction's added reserve, the reserve every covering reduction renders (the most of their rirAdd).
  else if (track.rx.load === null) {
    const add = Math.max(0, ...overlays.map(([, o]) => o.effects?.rirAdd).filter(Number.isInteger));
    raiseWeekOneReserve(run, track, (track.rx.effort?.rirMax ?? 0) + add);
  }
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
  const anchor = anchorOf(slotsOfTrack(run, track.trackId));
  for (const { session, slot } of slotsWithSessions(run, track.trackId)) {
    swapSlot(run, session, slot, target, reason, `progression.${p.kind.toLowerCase()}.swap`, false, anchor);
  }
  withdrawOverlaysOf(run, track.trackId);
}

// An accepted DROP: the exercise leaves every session that holds it (`dropTrack`). A SKIP's DROP also records the
// decisions it lists (`effect.decisions`, `skipDropFallback`), the shortfalls the user accepts by taking it, as a
// generator option's are recorded (`takeOptionEffects`).
function dropOption(run, p, chosen, track, reason) {
  dropTrack(run, track, reason);
  if (p.kind === 'SKIP') takeOptionEffects(run, { id: chosen.id, effect: { decisions: arrayOf(chosen.effect?.decisions) } }, reason, 'progression.skip.drop');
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

// An accepted EASY_WEEK [PRO 2.14]. Taken as the answer to a track's proposal (a stall's), it starts the track's new
// block now, as every other answer to a stall does (a decline snoozes and clears the streak; a range, set, method or
// exercise change starts a block): the streak that opened the stall is answered, so the run that ends the easy week
// cannot reopen the stall from the count that began before it (Stage 6 finding P5F-02: a plank's easy week ended and
// the same stall came back at once, from the sessions before it).
//
// The plan's easy week (plan scope) spares every track whose own easy week is in force or ended within
// `easyWeek.minGapDays` (`easyWeekSpared`, Stage 6 finding p2-intermediate N1): its reason lists them
// (`params.spared`), so it does not cover them (`coversTrack`) and each keeps or returns to its base prescription, and
// the OVERLAY_ADDED item names them, so the changelog says which exercises stay on their plan.
function addEasyWeek(run, scope, reason, track) {
  const p = run.plan.prescription;
  const id = nextOverlayId(p);
  const spared = scope === 'plan' ? easyWeekSpared(run) : [];
  const why = spared.length > 0 ? { code: reason.code, params: { ...(reason.params ?? {}), spared } } : reason;
  p.overlays[id] = easyWeekOverlay({
    id, scope, daysPerWeek: run.plan.profile.schedule?.days ?? 1, appliedIn: run.version, appliedAt: run.writeAt, reason: why,
  }, run.R);
  p.overlays = sortedObject(p.overlays);
  if (track) {
    newBlock(track);
    track.pending = null;
    if (track.state === 'STALLED') setState(run, track, 'PROGRESSING');
  }
  addItem(run, {
    kind: 'OVERLAY_ADDED', scope: { overlay: id, ...(scope === 'plan' ? {} : { tracks: scope.tracks }) }, paths: [`/overlays/${id}`], from: null,
    to: { kind: 'EASY_WEEK', ...(spared.length > 0 ? { spared } : {}) }, reason: why, rule: 'progression.easyWeek', auto: false,
  });
}

// Stage 6 finding p2-intermediate N1 ([PRO 2.14]; `easyWeek.minGapDays`: "a fatigue signal within 14 days of an easy
// week gets a set cut ..., not a second easy week"): the active tracks, in track-id order, that a plan easy week
// starting now leaves out: each one a track-scope easy week covers now (its own lighter week, which runs its course
// and ends as it would) or whose own easy week ended within `easyWeek.minGapDays` (its EASY_WEEK_ENDED mark,
// `reverseOverlay`). A stalled squat's easy week ended in the run that started the planned one, and the squat had four
// light weeks in a row.
function easyWeekSpared(run) {
  const own = Object.values(run.plan.prescription.overlays).filter((o) => o?.kind === 'EASY_WEEK' && o.scope !== 'plan');
  return activeTracks(run)
    .filter((t) => own.some((o) => coversTrack(o, t.trackId)) || ownEasyWeekRecent(run, t))
    .map((t) => t.trackId);
}

// Whether the last easy week that covered this track alone (its EASY_WEEK_ENDED mark) ended within
// `easyWeek.minGapDays` of the run.
function ownEasyWeekRecent(run, track) {
  const ended = parseInstant(arrayOf(track.counters?.loadDowns).find((e) => e?.kind === EASY_WEEK_ENDED_MARK)?.at);
  return Number.isFinite(ended) && run.runAtMs - ended < run.R.get('easyWeek.minGapDays') * MS_PER_DAY;
}

// VOLUME_DOWN's REMOVE_SETS taken [PRO 2.13], [PRO 2.14] (BRIEF §9 "propose an easy week or a reduction, applied as a
// temporary state that the next run reverses"; Stage 7 audit R-09-071): a `VOLUME_DOWN` overlay on the picked tracks
// (`volumeDownOverlay`: the rules file's `progression.volumeDownSetsLess` working sets fewer, the load and effort kept,
// for as long as an easy week lasts), in one OVERLAY_ADDED item, which records the overlay's own `setsLess`; each base
// keeps its sets, so the run after it expires reverses it with an OVERLAY_REVERSED item and the payloads return to the
// base's, and every covered track then starts a new block (`reverseOverlay`). A volume change all the same: VOLUME_UP
// waits its cooldown from it (`lastVolumeChange`).
function addVolumeDown(run, effect, reason) {
  const p = run.plan.prescription;
  const tracks = [...new Set(arrayOf(effect?.tracks).map((pick) => pick?.trackId))]
    .filter((id) => typeof id === 'string' && isObject(p.tracks[id]) && p.tracks[id].state !== 'RETIRED')
    .sort();
  if (tracks.length === 0) return;
  const id = nextOverlayId(p);
  p.overlays[id] = volumeDownOverlay({
    id, tracks, daysPerWeek: run.plan.profile.schedule?.days ?? 1, appliedIn: run.version, appliedAt: run.writeAt, reason,
  }, run.R);
  p.overlays = sortedObject(p.overlays);
  p.planState.lastVolumeChange = run.writeAt;
  addItem(run, {
    kind: 'OVERLAY_ADDED', scope: { overlay: id, tracks }, paths: [`/overlays/${id}`], from: null,
    to: { kind: 'VOLUME_DOWN', setsLess: p.overlays[id].effects.setsLess }, reason, rule: 'progression.volumeDown', auto: false,
  });
}

function setCounts(run, effect, reason) {
  for (const pick of arrayOf(effect?.tracks)) {
    const track = run.plan.prescription.tracks[pick.trackId];
    if (track) changeSets(run, track, pick.sets, reason);
  }
  run.plan.prescription.planState.lastVolumeChange = run.writeAt;
}

// An accepted option the generator built. RESTRUCTURE_SHORTER, RESTRUCTURE_FEWER_DAYS and RETURN_TO_LEVEL list the
// generator's own options, so the chosen one is applied exactly: from this run's generator call, or from the same call
// made again (the generator is deterministic) for a proposal opened in an earlier run, and never another in its place.
// SKIP's MOVE and DROP_AND_REDISTRIBUTE are the engine's options, which the generator lays out again on the cumulative
// candidate [PRO 2.12, 2.16 step 9]: the layout offered while it still passes, otherwise the recommended one, of those
// that add exactly the exercises the option named (`skipAdmits`). False when no layout is left to apply (an
// OPTION_BLOCKED suggestion, and the proposal stays open, `applyAnswers`), else true.
function generatorOption(run, p, chosen, reason) {
  const want = typeof chosen.effect?.generatorOption === 'string' ? chosen.effect.generatorOption : chosen.id;
  let picked;
  if (p.kind === 'SKIP') {
    picked = skipLayout(callRestructure(run, { kind: 'SKIP', option: chosen.id, trackId: p.scope?.trackId }), want, skipAdmits(run, chosen.id, p.scope?.trackId, chosen));
  } else {
    let list = run.generated.get(p.proposalId) ?? null;
    if (!arrayOf(list).some((o) => o.id === want)) {
      list = callRestructure(run, {
        kind: p.kind, trackId: p.scope?.trackId, days: p.reason?.params?.days,
        profile: p.kind === 'RETURN_TO_LEVEL' ? run.plan.profile : undefined,
      }).options;
    }
    picked = arrayOf(list).find((o) => o.id === want && o.validatorOk !== false) ?? null;
  }
  if (!picked) {
    run.suggestions.push({ code: 'OPTION_BLOCKED', params: { proposalId: p.proposalId, option: chosen.id, blockedBy: 'NO_FITTING_RESTRUCTURE' } });
    return false;
  }
  if (p.kind !== 'SKIP') takeOptionEffects(run, fewerDaysEffect(run, p, picked), reason, `progression.${p.kind.toLowerCase()}.profile`);
  adoptPrescription(run, picked.prescription, reason, `progression.${p.kind.toLowerCase()}`, picked.instructions);
  return true;
}

// [PRO 2.13] RESTRUCTURE_FEWER_DAYS (BRIEF §9 "propose restructuring to fit real life (fewer days ...)"): the generator
// lays its options out under the profile with `schedule.days` at the proposal's days, so taking one is that profile
// change together with the layout, as RETURN_TO_LEVEL's is: the option's effect gains `profile.schedule` with those
// days (the rest of the schedule kept), which `takeOptionEffects` records in its PROFILE_UPDATE item. Without it the
// profile kept the old count, the next run measured adherence against days the lifter had given up, and offered the
// same restructure again (Stage 7 audit R-11-091). Every other option is returned as it is.
function fewerDaysEffect(run, p, picked) {
  const days = p.reason?.params?.days;
  if (p.kind !== 'RESTRUCTURE_FEWER_DAYS' || !Number.isInteger(days) || days < 1) return picked;
  const effect = isObject(picked.effect) ? picked.effect : {};
  const profile = isObject(effect.profile) ? effect.profile : {};
  const schedule = isObject(run.plan.profile.schedule) ? run.plan.profile.schedule : {};
  return { ...picked, effect: { ...effect, profile: { ...profile, schedule: { ...schedule, days } } } };
}

// ---------------------------------------------------------------------------------------------------------------
// Step 10: the re-fit [PRO 2.22] step 4, only when the profile or an input changed since the head was validated

function refit(run) {
  if (!refitDue(run)) return;
  const snapshot = slotSnapshot(run);
  const trackBefore = new Map();
  const grids = gridInputsChanged(run);
  for (const { slot } of activeSlots(run)) {
    if (!refittable(run, slot)) continue;
    const entry = run.entries.get(slot.entryId);
    const track = run.plan.prescription.tracks[slot.trackId];
    if (!entry || !track || track.state === 'RETIRED') continue;
    const first = !trackBefore.has(track.trackId);
    if (first) {
      trackBefore.set(track.trackId, { view: rxView(track), json: trackJson(track) });
      // Before the rests: a top set made double progression rests in the compound class.
      medicalRefit(run, track, entry);
    }
    const oldExtra = slot.extraRir ?? 0;
    const { cautionIds, extraRir } = cautionsFor(run, entry);
    slot.cautionIds = cautionIds;
    slot.extraRir = extraRir;
    if (slot.restSource === 'plan' && !inPair(slot)) slot.restSeconds = straightRest(run, entry, track, slot.restSeconds);
    if (!first) continue;
    refitTrack(run, track, entry, extraRir, oldExtra, grids);
  }
  refitSupersets(run);
  if (run.refitMode === 'rollback') keepRestoredRests(run);
  addRefitItems(run, refitReason(run), snapshot, trackBefore);
}

// [PRO 2.22] step 4's gate: the head's stamp no longer matches the candidate's profile and the current inputs
// (`stampMatches`, DESIGN.md 4.12; the target version's stamp at a rollback, [PRO 2.19] step 4).
function refitDue(run) {
  return !stampHolds(run, run.plan.profile);
}

function refittable(run, slot) {
  return slot.managed === true && typeof slot.entryId === 'string' && !run.adoptedSlots.has(slot.key) && !run.swappedSlots.has(slot.key);
}

function refitReason(run) {
  if (run.profileChanged) return { code: 'PROFILE_CHANGE', params: { fields: run.changedFields } };
  return { code: 'INPUT_CHANGE', params: { rules: run.R.version, database: run.db.version ?? null } };
}

function trackJson(track) {
  return canonicalJson({ rx: track.rx, base: track.base, grid: track.grid });
}

// The slot fields the re-fit may change [PRO 2.22] step 4, recorded per slot object before it runs.
function slotSnapshot(run) {
  const out = new Map();
  for (const { slot, index, sessionIndex } of activeSlots(run)) out.set(slot, { path: `/sessions/${sessionIndex}/slots/${index}`, view: slotView(slot) });
  return out;
}

// One REFIT item per changed track, in the order its first slot appears: `paths` cover `/tracks/<id>/rx`, `base` and
// `grid` and each changed slot field of its slots (`/sessions/<i>/slots/<j>/cautionIds`, `extraRir`, `restSeconds`,
// `restSource`, `supersetGroup`, `supersetSource`, and `scheme` for a method the medical re-fit changed).
function addRefitItems(run, reason, snapshot, trackBefore, rule = 'progression.refit', auto = true) {
  const fieldPaths = new Map();
  for (const [slot, { path, view }] of snapshot) {
    const now = slotView(slot);
    const changed = SLOT_REFIT_FIELDS.filter((f) => canonicalJson(view[f]) !== canonicalJson(now[f]));
    if (changed.length === 0) continue;
    if (!fieldPaths.has(slot.trackId)) fieldPaths.set(slot.trackId, []);
    fieldPaths.get(slot.trackId).push(...changed.map((f) => `${path}/${f}`));
  }
  const touched = new Set(fieldPaths.keys());
  for (const [trackId, before] of trackBefore) {
    const track = run.plan.prescription.tracks[trackId];
    if (track && trackJson(track) !== before.json) touched.add(trackId);
  }
  const position = new Map();
  activeSlots(run).forEach(({ slot }, i) => { if (!position.has(slot.trackId)) position.set(slot.trackId, i); });
  const order = [...touched].sort((a, b) => (position.get(a) ?? Infinity) - (position.get(b) ?? Infinity) || cmp(a, b));
  for (const trackId of order) {
    const track = run.plan.prescription.tracks[trackId];
    if (!track) continue;
    const paths = [...trackPaths(trackId), `/tracks/${trackId}/base`, `/tracks/${trackId}/grid`, ...(fieldPaths.get(trackId) ?? [])];
    addItem(run, {
      kind: 'REFIT', scope: trackScope(track), paths: [...new Set(paths)], from: trackBefore.get(trackId)?.view ?? rxView(track), to: rxView(track),
      reason, rule, auto,
    });
  }
}

// [PRO 2.19] step 4: after the split rule, a restored rest the user set that the current `rest.ranges` reject keeps
// its value with an accepted REST_OUTSIDE_RANGE for its slot, which the rollback records (it takes no answers).
function keepRestoredRests(run) {
  const kept = [];
  for (const { session, slot } of activeSlots(run)) {
    if (slot.managed !== true || slot.restSource !== 'user' || inPair(slot) || typeof slot.entryId !== 'string') continue;
    const track = run.plan.prescription.tracks[slot.trackId];
    const range = track ? restRange(run, run.entries.get(slot.entryId) ?? null, track) : null;
    if (range === null || (slot.restSeconds >= range[0] && slot.restSeconds <= range[1])) continue;
    const scope = { session: session.key, slot: slot.key };
    if (!accepted(run.plan.profile, 'REST_OUTSIDE_RANGE', scope)) kept.push(scope);
  }
  if (kept.length === 0) return;
  recordDecisions(run, kept.map((scope) => ({ code: 'REST_OUTSIDE_RANGE', scope })), { code: 'ROLLBACK_REST_KEPT', params: { slots: kept.map((s) => s.slot) } }, 'progression.rollback.restKept');
}

// Accepted decisions (DESIGN.md section 9) recorded in the candidate's profile, each replacing an earlier one of the
// same code and scope, with one PROFILE_UPDATE item.
function recordDecisions(run, list, reason, rule, fields = ['acceptedDecisions']) {
  if (list.length === 0 && fields.length === 1) return;
  if (!Number.isFinite(parseInstant(run.writeAt))) fail('INPUT_INVALID', 'Recording an accepted decision needs the instant of the run (runAt).');
  const profile = run.plan.profile;
  const same = (a, b) => a?.code === b.code && canonicalJson(a?.scope ?? {}) === canonicalJson(b.scope);
  const unique = list.filter((d, i) => list.findIndex((x) => same(x, d)) === i);
  profile.acceptedDecisions = [
    ...arrayOf(profile.acceptedDecisions).filter((d) => !unique.some((x) => same(d, x))),
    ...unique.map((d) => ({ code: d.code, scope: d.scope, choice: 'keep', ...(Number.isFinite(d.value) ? { value: d.value } : {}), at: isoDay(dayOf(run.writeAt)) })),
  ];
  addItem(run, {
    kind: 'PROFILE_UPDATE', scope: { fields }, paths: [], from: null, to: null,
    reason: { code: reason.code, params: { decisions: [...new Set(unique.map((d) => d.code))].sort(), ...(reason.params ?? {}) } }, rule, auto: false,
  });
}

// DESIGN.md 8.12 `medicalPrescription` at the re-fit [PRO 2.22] step 4 (Stage 6 P6-01): under a medical conservative
// reason a continuing track is brought to the rule the generator and a swap-in apply, whatever version or layout it
// comes from (a rollback to a version built before the reason, a restructure that continues a track under the range its
// layout gave it before a range change): a top set becomes double progression at the generator's double range for its
// entry (`swapInRange`), its working sets kept as straight sets, and a linear or double range that starts below the
// rule's floor moves up (structure.mjs `medicalRange`: fixed reps at the floor, a double range keeping its width within
// the cap). A moved range starts a new block at its floor, its load and a re-entry ceiling follow by the shared relation
// of a range change [PRO 2.12] (`movedLoad`, never heavier), a week-one instruction is restated for the new range ([STR
// K3]), and every slot of the track takes the method (`scheme`). A track an app edit pins this run keeps its method and
// range (the validator's question, as `refitTrack` keeps its range).
function medicalRefit(run, track, entry) {
  if (!isMedical(run.plan.profile?.conservative?.reasons) || run.pinned.has(track.trackId)) return;
  const base = arrayOf(track.base?.repRange);
  if (base.length !== 2) return;
  const rule = swapInRule(run, entry);
  let method = track.method;
  let range;
  if (method === 'top_backoff') {
    method = 'double';
    range = swapInRange(run, entry, 'double', rule);
  } else if (method === 'linear' || method === 'double') {
    const cap = Math.min(Number.isInteger(track.repsCap) ? track.repsCap : Infinity, swapInLimit(run, entry));
    range = [...medicalRange(base, rule.floor, cap, method === 'linear')];
  } else {
    return;
  }
  if (method === track.method && range[0] === base[0] && range[1] === base[1]) return;
  const from = track.method === 'top_backoff' ? (track.rx.topSet?.target ?? track.rx.target) : track.rx.target;
  track.rx.load = movedLoad(run, track, track.rx.load, from, range[0]);
  if (Number.isFinite(track.ceiling)) {
    // A pain build-back's ceiling moves with the load and stays one (D-096 (2), [PRO 2.14]).
    const pain = painBuildBack(track);
    track.ceiling = movedLoad(run, track, track.ceiling, from, range[0]);
    if (pain) markPainBuildBack(track);
  }
  if (method !== track.method) {
    track.method = method;
    track.rx.topSet = null;
    track.rx.backoff = null;
    for (const { slot } of activeSlots(run)) if (slot.trackId === track.trackId) slot.scheme = method;
  }
  track.base.repRange = range;
  newBlock(track);
  track.rx.target = range[0];
  if (isObject(track.weekOne)) track.weekOne = weekOneFor(track.weekOne, range);
}

// A load `L` of a track whose range moves to start at `lo` (`medicalRefit`), from the reps `t` it targets: as a range
// change re-anchors [PRO 2.12], floor(L x (D + t + rirMin) / (D + lo + buffer + rirMin)) with buffer
// `progression.rangeChangeBufferReps` (an assisted load by its effective load), never heavier than `L`, on the grid in
// the easier direction. An empty load stays empty, and a load without a rep target stays.
function movedLoad(run, track, L, t, lo) {
  if (L === null || L === undefined || !Number.isInteger(t)) return L ?? null;
  const D = run.R.get('strengthModel.epleyDivisor');
  const r = Number.isInteger(track.rx.effort?.rirMin) ? track.rx.effort.rirMin : 0;
  const num = D + t + r;
  const den = D + lo + run.R.get('progression.rangeChangeBufferReps') + r;
  if (den <= num) return L;
  if (readSideType(track.templateType) === 'bodyweight_assisted' && Number.isFinite(track.bodyweight)) {
    return onGridEasier(track, track.bodyweight - Math.floor(((track.bodyweight - L) * num) / den));
  }
  return onGridEasier(track, Math.floor((L * num) / den));
}

// A week-one instruction ([STR K3]) restated for a track's new base range: `find_working_weight` at the range's middle
// count, `calibrate` up above its top and down below its floor; an instruction without rep counts (a hold, a carry)
// stays as it is.
function weekOneFor(weekOne, range) {
  if (weekOne.kind === 'find_working_weight' && Number.isInteger(weekOne.reps)) return { ...weekOne, reps: Math.floor((range[0] + range[1]) / 2) };
  if (weekOne.kind === 'calibrate' && Number.isInteger(weekOne.upIfRepsAbove) && Number.isInteger(weekOne.downIfRepsBelow)) {
    return { ...weekOne, upIfRepsAbove: range[1], downIfRepsBelow: range[0] };
  }
  return weekOne;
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
  const kept = run.keptReduced?.get(track.trackId) ?? null;
  if (k > 0 && kept !== null) {
    // The pain reduction was kept in this run (p7 N5): the reserve is settled as if this re-fit had come before the
    // keep, so its cut is owed to the reduction and the keep spends it, never a second cut on the kept load.
    track.rx.load = keptUnderReserve(run, track, kept, k, before.rirMin);
  } else if (k > 0 && track.rx.load !== null && Number.isInteger(track.rx.target)) {
    const cut = reserveCut(run, track, track.rx.load, k, before.rirMin);
    // A pain reduction covering the track already renders it lighter than this cut: the reserve's load drop waits
    // until the reduction ends (`owedCut`), so the same complaint does not lower the load twice (Stage 6 P3-06).
    if (painRendersAtOrBelow(run, track, cut)) oweCut(track, k);
    else track.rx.load = cut;
  } else if (k > 0 && painHoldsOf(run, track.trackId).length > 0) {
    // A held track the reserve has no load cut for (an empty load, or no rep target): the reduction's own reserve
    // stands in for it all the same, so the hold renders the pre-report effort plus the reduction's (P3-06).
    oweCut(track, k);
  } else if (k < 0 && owedCut(track) > 0) {
    // A reserve taken off again before its owed cut was made (the injury no longer calls for it) is owed no more.
    oweCut(track, Math.max(-owedCut(track), k));
  }
  const adopted = run.pinned.has(track.trackId);
  // An added load's grid also follows its kit (DESIGN.md 8.1 change 125), which the equipment, the entry's `requires`
  // and the taxonomy's items decide, so it is rebuilt at every re-fit: lost plates move a weighted crunch onto the
  // dumbbell grid. Under unchanged inputs it is the grid the build gave it.
  if (!adopted && (grids || loadClassOfEntry(run, entry) === 'added_load')) {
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
  if (track.rx.load === null) raiseWeekOneReserve(run, track, effort.rirMax);
}

// DESIGN.md 8.17 REFIT "a load lowered to match any added reserve", [STR K3]: an empty load has no number to lower, so
// the week-one instruction's reserve, the only thing that sets the load the lifter picks ("find a weight for about N
// reps with R left"), carries the added reserve instead. It rises to the start module's rule for the track's effort
// now, max(startingLoad.weekOne.minRir, rirMax) [STR 2.10 targetInfo], and never falls: a looser effort later leaves the
// first session's pick conservative, and the instruction ends at the first exposure anyway. Stage 6 finding P7-02.
function raiseWeekOneReserve(run, track, rirMax) {
  const w = track.weekOne;
  if (!isObject(w) || !Number.isInteger(w.rir) || !Number.isInteger(rirMax)) return;
  const want = Math.min(run.R.get('effort.rirCap'), Math.max(run.R.get('startingLoad.weekOne').minRir, rirMax));
  if (want > w.rir) track.weekOne = { ...w, rir: want };
}

// [GEN 2.7] the effort the generator gives a slot of the track's method and category under the run's profile: the
// rules file's RIR for them (linear, top set; double by the pattern's kind: compound, isolation or failure-low-risk
// isolation for non-beginners without a health flag, the reason `minor` or another medical reason, trunk), narrowed by
// the entry's per-goal default, then the conservative, injury and health additions, the heavy-compound minimum and the
// cap at both ends (structure.mjs `prescribeSlot`); a carry's stored effort is the generator's own `carryTrackEffort`.
// Null for a double or duration track whose pattern kind is unknown (no taxonomy), which `constrainedEffort` covers.
function generatorEffort(run, track, entry, extraRir, defaultKind = null) {
  const R = run.R;
  const profile = run.plan.profile;
  const beginner = profile.experience?.confirmed === 'beginner';
  const limited = reserveHeld(profile);
  const comp = R.get('rx.doubleCompound');
  let rir;
  let strengthMain = false;
  if (track.method === 'carry') {
    const c = { R, beginner, conservative: profile.conservative?.value === true, healthLimited: healthLimited(profile), medical: isMedical(profile.conservative?.reasons) };
    const [lo, hi] = carryTrackEffort(c, entry, extraRir);
    return { rirMin: lo, rirMax: hi };
  }
  if (track.method === 'linear') {
    const lin = R.get('rx.linear');
    rir = lin.rir;
    strengthMain = arrayOf(track.base?.repRange)[0] === lin.repsStrength;
  } else if (track.method === 'top_backoff') {
    rir = R.get('rx.topBackoff').topRir;
    strengthMain = true;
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

// C3 and C19 on an effort target: with a health flag, the reason `minor` or another medical reason (DESIGN.md 8.12
// `medicalPrescription`, `reserveHeld`) both ends at least `effort.healthMinRir`; a heavy compound (a strength main lift,
// every linear and top-set track, every `main` entry) at least `effort.heavyCompoundMinRir`; a 0 lower bound only on a
// failure-low-risk entry for a non-beginner without any of them; both ends at most `effort.rirCap`, the upper never
// below the lower.
function constrainedEffort(run, track, entry, effort, strengthMain = false) {
  const R = run.R;
  const profile = run.plan.profile;
  let lo = effort.rirMin;
  let hi = effort.rirMax;
  if (reserveHeld(profile)) {
    lo = Math.max(lo, R.get('effort.healthMinRir'));
    hi = Math.max(hi, R.get('effort.healthMinRir'));
  }
  if (strengthMain || track.method === 'linear' || track.method === 'top_backoff' || entry.role === 'main') lo = Math.max(lo, R.get('effort.heavyCompoundMinRir'));
  const zeroAllowed = entry.failure?.lowRisk === true && profile.experience?.confirmed !== 'beginner' && !reserveHeld(profile);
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

// Every set keeps `effort.healthMinRir` in reserve and no failure-low-risk row is used: with a health flag or the reason
// `minor` (C3, C19) and for every medical conservative reason (DESIGN.md 8.12 `medicalPrescription`: pregnancy, recent
// surgery and an older beginner too), as the generator's `prescribeSlot` gives them.
function reserveHeld(profile) {
  return healthLimited(profile) || isMedical(profile?.conservative?.reasons);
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
// for that class only when it is in the track's unit, as the strength module reads it, and an added load's kit);
// undefined when its load class cannot be told (no taxonomy and no stated class) or the answer is not a grid.
function gridOfTrack(run, track, entry) {
  const loadClass = loadClassOfEntry(run, entry);
  if (loadClass === null) return undefined;
  try {
    return gridInUnit(run, entry, loadClass, track.unit);
  } catch (error) {
    if (error?.code === 'GRID_INVALID') return undefined;
    throw error;
  }
}

// `gridFor` with the answer for a class only when it is in `unit`; an added load without an `added_load` answer of any
// unit is gridded by its kit, a held dumbbell or kettlebell on that class's answer (8.1 change 125).
function gridInUnit(run, entry, loadClass, unit) {
  const grids = run.plan.profile?.equipment?.grids;
  const inUnit = (cls) => (isObject(grids?.[cls]) && grids[cls].unit === unit ? { [cls]: grids[cls] } : null);
  if (loadClass !== 'added_load' || isObject(grids?.added_load)) return gridFor(loadClass, unit, inUnit(loadClass), run.R);
  const kit = kitOf(run, entry);
  const held = KIT_GRID_CLASS[kit];
  return gridFor(loadClass, unit, held === undefined ? null : inUnit(held), run.R, kit);
}

// DESIGN.md 4.16 `addedLoadKit` under the run's profile; undefined without the taxonomy (which gives the items), so the
// default step grid applies, as for an exercise outside the database (4.7).
function kitOf(run, entry) {
  if (!isObject(run.taxonomy)) return undefined;
  const ix = taxonomyIndex(run);
  return addedLoadKit(entry, inventoryOf(run.plan.profile, ix), ix) ?? undefined;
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
  const range = restRange(run, entry, track);
  if (range === null) return rest;
  const snapped = snapRest(Math.min(Math.max(rest, range[0]), range[1]), run.R);
  return Math.min(Math.max(snapped, range[0]), range[1]);
}

function restRange(run, entry, track) {
  const cls = restClassOf(run, entry, track);
  const range = cls === null ? null : run.R.get('rest.ranges')?.[cls];
  return Array.isArray(range) ? range : null;
}

// The default straight-set rest of the slot's category [GEN 2.7] (the table's default column), snapped to Hevy's grid
// and inside its class's range; the entry's per-goal rest when the category is unknown.
function defaultRest(run, entry, track) {
  const R = run.R;
  const kind = taxonomyPattern(run, entry?.movementPattern)?.kind ?? null;
  let rest = null;
  if (track.method === 'linear') {
    const lin = R.get('rx.linear');
    rest = (linearStrength(run, track) ? lin.restSec.reps5 : lin.restSec.other)[0];
  } else if (track.method === 'top_backoff') rest = R.get('rx.topBackoff').restSec[0];
  else if (track.method === 'carry' || kind === 'carry') rest = R.get('rx.doubleIsolation').restSec[0];
  else if (kind === 'trunk' || (kind === null && track.method === 'duration')) rest = R.get('rx.trunk').restSec[0];
  else if (kind === 'isolation') {
    const small = repClassOf(run, entry) === 'smallIsolation' && strings(entry?.muscles?.primary).some((m) => SMALL_PRIMARIES.has(m));
    rest = (small ? R.get('rx.doubleSmall') : R.get('rx.doubleIsolation')).restSec[0];
  } else if (kind !== null) rest = R.get('rx.doubleCompound').restSec[0];
  if (rest === null) rest = entry?.coaching?.defaults?.hypertrophy?.restSec ?? R.get('rx.doubleCompound').restSec[0];
  return straightRest(run, entry, track, snapRest(rest, R));
}

// [PRO 2.22] step 4 for supersets (C16, C17). A pair the plan formed (`supersetSource` plan) that C17 rejects under the
// run's profile and inputs with no accepted decision for its slots (`pairRejections`), or that the profile forbids
// (`overrides.forbidPair`), is split into straight sets by the split rule (`splitPair`); a pair the plan formed that
// stays gets C17's rests on its plan rests (0 for the members before the last, at least `superset.minRoundRestSec` for
// the last). A pair the user formed in the app (`supersetSource` user) or one with a member adopted in this run is never
// split or changed here, its rests included (the validator asks about it), except at a rollback, which takes no
// answers and splits every restored pair C17 rejects [PRO 2.19] step 4. Groups are numbered 0, 1, ... in order of
// appearance again.
function refitSupersets(run) {
  const profile = run.plan.profile;
  const minRound = run.R.get('superset.minRoundRestSec');
  const rollback = run.refitMode === 'rollback';
  for (const session of activeSessionsOf(run.plan)) {
    for (const members of supersetGroups(session).values()) {
      if (members.some((m) => m.managed !== true)) continue;
      const userFormed = members.some((m) => m.supersetSource === 'user');
      if (!rollback && (userFormed || members.some((m) => run.adoptedSlots.has(m.key)))) continue;
      const entries = members.map((m) => (typeof m.entryId === 'string' ? run.entries.get(m.entryId) ?? null : null));
      const keep = members.length >= 2 && pairRejections(run, session, members, entries).length === 0 && !pairForbidden(profile, entries);
      if (!keep) {
        splitPair(run, members, entries);
        continue;
      }
      if (userFormed) continue;
      const last = members.at(-1);
      for (const m of members) {
        if (m.restSource !== 'plan') continue;
        m.restSeconds = m === last ? Math.max(m.restSeconds, minRound) : 0;
      }
    }
    renumberSupersets(session);
  }
}

function supersetGroups(session) {
  const groups = new Map();
  for (const slot of session.slots) {
    if (!inPair(slot)) continue;
    if (!groups.has(slot.supersetGroup)) groups.set(slot.supersetGroup, []);
    groups.get(slot.supersetGroup).push(slot);
  }
  return groups;
}

function renumberSupersets(session) {
  const order = [];
  for (const slot of session.slots) if (inPair(slot) && !order.includes(slot.supersetGroup)) order.push(slot.supersetGroup);
  for (const slot of session.slots) if (inPair(slot)) slot.supersetGroup = order.indexOf(slot.supersetGroup);
}

// The split rule (DESIGN.md 6c, [PRO 2.22] step 4): every member's rest served the pair (the first member's 0 s, the
// last member's round rest), so each member gets the plan's straight-set rest for its class, its rest snapped into its
// class's `rest.ranges` on `rest.grid`, with `restSource` and `supersetSource` plan, whoever set it.
function splitPair(run, members, entries) {
  members.forEach((m, i) => {
    const track = run.plan.prescription.tracks[m.trackId];
    m.supersetGroup = null;
    m.supersetSource = 'plan';
    if (track) m.restSeconds = restRange(run, entries[i], track) !== null ? straightRest(run, entries[i], track, m.restSeconds) : defaultRest(run, entries[i], track);
    m.restSource = 'plan';
  });
}

// C17's decision findings for a pair that no accepted decision for its `{session, slots}` relaxes (DESIGN.md section
// 9, the validator's own tests through engine/plan/layout.mjs): SUPERSET_DECLINED with `supersets` "no";
// SUPERSET_COMPETING when a primary muscle of one member is a primary or secondary muscle of another, a joint region is
// above `superset.maxSharedJointStress` in both, or a member's anatomy is unknown; SUPERSET_HEAVY for the safety
// conditions (a database-main entry of a class in `superset.excludedMainClasses`, a member above
// `superset.maxFatigue`, a beginner's compound pair that `superset.beginnerCompoundPairs` does not allow).
function pairRejections(run, session, members, entries) {
  const profile = run.plan.profile;
  const codes = new Set();
  if (profile.supersets === 'no') codes.add('SUPERSET_DECLINED');
  const G = { excludedMainClasses: strings(optionalRule(run.R, 'superset.excludedMainClasses')), R: run.R, beginner: profile.experience?.confirmed === 'beginner', ix: taxonomyIndex(run) };
  const limit = run.R.get('superset.maxSharedJointStress');
  for (let i = 0; i < entries.length; i += 1) {
    for (let j = i + 1; j < entries.length; j += 1) {
      const a = entries[i];
      const b = entries[j];
      if (a === null || b === null) {
        codes.add('SUPERSET_COMPETING');
        continue;
      }
      if (competing(a, b) || sharedJointStress(a, b, limit)) codes.add('SUPERSET_COMPETING');
      if (heavyPair(G, a, b) !== null) codes.add('SUPERSET_HEAVY');
    }
  }
  const scope = { session: session.key, slots: members.map((m) => m.key) };
  return [...codes].filter((code) => !accepted(profile, code, scope)).sort();
}

function pairForbidden(profile, entries) {
  const ids = entries.filter(Boolean).map((e) => e.id);
  return arrayOf(profile.overrides?.forbidPair).some((pair) => Array.isArray(pair) && pair.length > 0 && pair.every((id) => ids.includes(id)));
}

function inPair(slot) {
  return slot.supersetGroup !== null && slot.supersetGroup !== undefined;
}

function slotView(slot) {
  return Object.fromEntries(SLOT_REFIT_FIELDS.map((f) => [f, structuredClone(slot[f] ?? null)]));
}

// [PRO 2.22] step 4 for assisted work: more reserve means more assistance, so the drop runs on the effective load.
// The load drop for `k` more reps in reserve [PRO 2.22] step 4: by the shared relation at the track's rep target, from
// a lower bound of `rirOld`, on the grid in the easier direction (an assisted load by its effective load).
function reserveCut(run, track, load, k, rirOld) {
  const D = run.R.get('strengthModel.epleyDivisor');
  const t = track.rx.target;
  const raw = Math.floor((load * (D + t + rirOld)) / (D + t + rirOld + k));
  return onGridEasier(track, assistedRaw({ ...track, rx: { ...track.rx, load } }, raw, k, rirOld, D, t));
}

// Stage 6 P3-06: a new injury reported together with pain in the same region is one complaint, so the re-fit's added
// reserve and the pain reduction do not both cut the load. While a PAIN_REDUCTION covers the track and renders it at or
// below the re-fit's cut load, the base keeps its load (the reserve's effort still applies, which C2 requires on the
// base), and the cut is owed: a RESERVE_OWED mark in `counters.loadDowns` (whose element shape [PRO 4.1] leaves open,
// as decide's marks) records the reps in reserve it is for. When the reduction ends with a build-back, the ceiling is
// the base load less that cut (`settleOwedCut`); a kept reduction or a retired track has nothing more to cut. While
// the mark stands, the reduction's own added reserve renders only above the reserve it records (`renderTrack`), so the
// effort is not raised twice either.
function painRendersAtOrBelow(run, track, cut) {
  const holds = painHoldsOf(run, track.trackId);
  if (holds.length === 0) return false;
  const reduced = painReducedLoad(track, holds, run.R);
  return reduced !== null && cut !== null && reduced <= cut;
}

// The load of a track whose pain reduction this run kept (`kept`: its load and rep target before the keep and the
// reductions it left) under `k` more reps in reserve (p7 N5), as if the re-fit had come first: while the reductions
// rendered the pre-keep load at or below the reserve's cut of it, the cut was owed to them and the keep spent it, so the
// kept load stays; otherwise the reductions apply to the cut load, never above the kept one.
function keptUnderReserve(run, track, kept, k, rirOld) {
  if (kept.load === null || track.rx.load === null || !Number.isInteger(kept.target)) return track.rx.load;
  const pre = { ...track, rx: { ...track.rx, load: kept.load, target: kept.target } };
  const cut = reserveCut(run, pre, kept.load, k, rirOld);
  const reduced = painReducedLoad(pre, kept.overlays, run.R);
  if (cut === null || (reduced !== null && reduced <= cut)) return track.rx.load;
  const under = painReducedLoad({ ...pre, rx: { ...pre.rx, load: cut } }, kept.overlays, run.R);
  return under === null ? track.rx.load : Math.min(track.rx.load, under);
}

function oweCut(track, k) {
  const owed = owedCut(track) + k;
  const rest = arrayOf(track.counters.loadDowns).filter((e) => e?.kind !== RESERVE_OWED_MARK);
  track.counters.loadDowns = owed > 0 ? [...rest, { kind: RESERVE_OWED_MARK, rir: owed }] : rest;
}

function owedCut(track) {
  return owedReserve(track);
}

// The build-back's ceiling for a load whose reserve cut was owed: the load less that cut, from the effort the reserve
// raised; the mark is spent either way.
function settleOwedCut(run, track, load) {
  const k = owedCut(track);
  track.counters.loadDowns = arrayOf(track.counters.loadDowns).filter((e) => e?.kind !== RESERVE_OWED_MARK);
  if (k === 0 || load === null || !Number.isInteger(track.rx.target)) return load;
  return reserveCut(run, track, load, k, track.rx.effort.rirMin - k);
}

function assistedRaw(track, raw, k, rirOld, D, t) {
  if (readSideType(track.templateType) !== 'bodyweight_assisted' || !Number.isFinite(track.bodyweight)) return raw;
  const effective = track.bodyweight - track.rx.load;
  const scaled = Math.floor((effective * (D + t + rirOld)) / (D + t + rirOld + k));
  return track.bodyweight - scaled;
}

// A slot's caution ids and extra reserve under the run's profile: the generator's own `injuryModification` (C2;
// generator.md 2.2), so the caution order is the taxonomy's region order the generator writes.
function cautionsFor(run, entry) {
  const injuries = arrayOf(run.plan.profile.injuries).filter((i) => typeof i?.region === 'string');
  const { modifications, extraRir } = injuryModification(entry, injuries, run.R, taxonomyIndex(run));
  return { cautionIds: modifications, extraRir };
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
  settleWeekOne(run);
  recordReturningBlock(run);
  recordDropped(run);
  recordUserOrders(run);
  syncStoredProposals(run);
  const shown = shownProposals(run);
  const easy = Object.values(p.overlays).some((o) => o.kind === 'EASY_WEEK' && o.scope === 'plan');
  const reentry = Object.values(p.tracks).some((t) => t.state !== 'RETIRED' && t.ceiling !== null && t.reentryAt !== null);
  p.planState.state = easy ? 'EASY_WEEK' : reentry ? 'REENTRY' : 'ACTIVE';
  p.tracks = sortedObject(p.tracks);
  p.overlays = sortedObject(p.overlays);
  run.plan.runtime.proposals = sortedObject(run.plan.runtime.proposals);
  // [PRO 2.17] the diff runs between the parent's (the head's) prescription and the candidate's, so a change the
  // sync's rebase made is explained by the item of the rebase step that made it or rejected (E17): an adopted app edit
  // by its ADOPTED_EDIT item, a repair to an easier outcome ([SYN 2.3.9]: a processed workout deleted or amended, whose
  // re-decided track the rebase writes) by its CORRECTION item. No other item may explain a rebase change.
  const rebaseItems = run.changelog.filter((c) => REBASE_ITEM_KINDS.has(c.kind) || run.restoredItems.has(c));
  const uncovered = [...new Set([
    ...uncoveredPrescriptionPaths(run.head.prescription, run.base.prescription, rebaseItems),
    ...uncoveredPrescriptionPaths(run.head.prescription, p, run.changelog),
  ])].sort();
  if (uncovered.length > 0) {
    fail('SILENT_CHANGE', 'Recalculation changed the plan in a way its changelog does not explain; nothing was saved.', { paths: uncovered });
  }
  const changed = canonicalJson(p) !== canonicalJson(run.head.prescription)
    || canonicalJson(run.plan.profile) !== canonicalJson(run.base.profile)
    || canonicalJson(liveProposals(run.plan.runtime.proposals)) !== canonicalJson(liveProposals(run.base.runtime?.proposals))
    || canonicalJson(run.plan.runtime.snoozes) !== canonicalJson(run.base.runtime?.snoozes ?? {})
    || canonicalJson(run.plan.runtime.questions) !== canonicalJson(run.base.runtime?.questions ?? {})
    || run.consumed > 0
    || run.changelog.length > 0
    || run.requests.some((r) => r.kind === 'REFRESH_NOTES')
    || pendingWrites(run.base).length > 0;
  if (!changed) {
    return { plan: structuredClone(run.base), changelog: [], proposals: shown, questions: run.questions, suggestions: run.suggestions, kind: 'none', instructions: [] };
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
  return { plan: run.plan, changelog: run.changelog, proposals: shown, questions: run.questions, suggestions: run.suggestions, kind, instructions: weekOneInstructions(run) };
}

// Stores every proposal of this run with its status: open and declined proposals are kept (a decline sticks), accepted
// and withdrawn ones leave the store; an open track proposal whose track no longer waits on it is withdrawn. A proposal
// already stored open keeps its `openedIn` ("the version that opened it"), and the stored copy when the re-offer
// changes nothing the user decides on, so a check-in that changes nothing is nothing new [PRO 2.22]. An open REENTRY
// is computed again in every run from the gaps, so only its decline is stored [PRO 2.15]. A SKIP accepted in this run
// stays in the version it was accepted in (`acceptedSkip`), as the record of the choice that plan.md words the changes
// its layout made to other exercises by (store/markdown.mjs `otherExercise`: "part of the new layout for your choice on
// <exercise>"; final coach findings P11F-02, P11L-01); the next run's store leaves it out, and a run that changes
// nothing else is still nothing new (`liveProposals`).
function syncStoredProposals(run) {
  const stored = run.plan.runtime.proposals;
  for (const [id, p] of run.runProposals) {
    const old = stored[id];
    if (acceptedSkip(p)) {
      stored[id] = p;
      continue;
    }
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
    if (status !== 'open' && status !== 'declined' && !acceptedSkip(run.runProposals.get(id))) delete stored[id];
  }
}

function acceptedSkip(p) {
  return p?.kind === 'SKIP' && p.status === 'accepted';
}

// The stored proposals a version is compared by: every one but the record of a SKIP accepted in an earlier run
// (`syncStoredProposals`), which only words that run's changelog.
function liveProposals(proposals) {
  return Object.fromEntries(Object.entries(isObject(proposals) ? proposals : {}).filter(([, p]) => !acceptedSkip(p)));
}

// What the user decides on: a re-offered proposal that differs only in its reason's wording parameters (a pain
// report "same" after "new") or the version it is shown in is the one already stored.
function decisionView(p) {
  return { kind: p.kind, scope: p.scope, trigger: p.trigger, options: p.options, recommended: p.recommended };
}

// The proposals shown this run [PRO 2.12, 2.13] "Budgets": every PAIN, REENTRY, SAFETY_SWAP and PROFILE_RESTRUCTURE;
// at most `maxTrackPerRun` other track proposals (STALLs opened this run wait while a reactive plan easy week is
// offered, which answers them and names them in `held`; a planned easy week is due by the calendar, answers no stall,
// and holds none back: Stage 6 finding P4-06); at most `maxPlanPerRun` plan proposals, and beside them a due planned
// easy week (P3-07).
function shownProposals(run) {
  const prop = run.R.get('progression.proposals');
  const all = new Map();
  for (const p of Object.values(run.plan.runtime.proposals)) if (p.status === 'open') all.set(p.proposalId, p);
  for (const [id, p] of run.runProposals) if (p.status === 'open' || ALWAYS_SHOWN.includes(p.kind)) all.set(id, p);
  const list = [...all.values()];
  const always = list.filter((p) => ALWAYS_SHOWN.includes(p.kind));
  const planEasy = (run.planProposals ?? []).some((p) => p.kind === 'EASY_WEEK' && !isPlannedEasyWeek(p));
  const track = list
    .filter((p) => TRACK_PROPOSAL_KINDS.has(p.kind))
    .filter((p) => !(planEasy && p.kind === 'STALL' && p.openedIn === run.version))
    .sort(compareTrackProposals)
    .slice(0, prop.maxTrackPerRun);
  const planAll = list.filter((p) => PLAN_PROPOSAL_KINDS.has(p.kind)).sort((a, b) => planPriority(a) - planPriority(b) || cmp(a.proposalId, b.proposalId));
  const plan = planAll.slice(0, prop.maxPlanPerRun);
  const planned = planAll.find(isPlannedEasyWeek);
  if (planned && plannedEasyWeekExtra(plan, planned)) plan.push(planned);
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
        const r = renderTrack(track, overlays, run.R, { entry: run.entries.get(track.entryId) ?? null, localOnly: plan.hevy?.mode === 'local-only' });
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

function swapSlot(run, session, slot, entry, reason, rule, auto, anchor = anchorOf([slot])) {
  if (!entry) return;
  const R = run.R;
  const profile = run.plan.profile;
  const p = run.plan.prescription;
  const oldTrack = p.tracks[slot.trackId] ?? null;
  const rx = prescribeSwapIn(run, entry, oldTrack, anchor);
  const newKey = nextSlotKey(session);
  const type = readSideType(entry.hevy?.type);
  const shareKey = oldTrack ? `${oldTrack.trackId}>${entry.id}` : null;
  let trackId = shareKey !== null ? (run.swapTracks.get(shareKey) ?? null) : null;
  if (trackId !== null && p.tracks[trackId]) {
    p.tracks[trackId].slots = [...new Set([...strings(p.tracks[trackId].slots), newKey])];
  } else {
    trackId = nextTrackId(p, entry.hevy?.templateId ?? entry.id);
    const unit = unitFor(run, entry);
    const start = startFor(run, entry, rx, newKey);
    p.tracks[trackId] = createTrack({
      trackId, slots: [newKey], rx: rx.rx, start, grid: gridForEntry(run, entry, unit), entry, unit,
      method: rx.method, version: run.version, repClass: repClassOf(run, entry),
      bodyweightC: BODYWEIGHT_TYPES.has(type) ? bodyweightC(profile, unit, R) : null, lowerBody: lowerBodyOf(run, entry), loadSetAt: run.writeAt,
    }, R);
    noteWeekOne(run, trackId);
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
    // The track's method: a track this swap shares with an earlier slot keeps the method it was created with.
    scheme: p.tracks[trackId].method,
    warmups: [],
    restSeconds: inPair ? slot.restSeconds : (rx.restSeconds ?? slot.restSeconds),
    restSource: 'plan',
    supersetSource: inPair ? (slot.supersetSource ?? 'plan') : 'plan',
    cautionIds,
    extraRir,
    alternatives: strings(slot.alternatives).filter((id) => id !== entry.id && id !== slot.entryId),
    because: auto ? 'safety_swap' : 'swap',
    clearedRegions: [],
  };
  const index = session.slots.indexOf(slot);
  const si = p.sessions.indexOf(session);
  const snapshot = new Map();
  if (inPair) session.slots.forEach((s, j) => { if (s !== slot) snapshot.set(s, { path: `/sessions/${si}/slots/${j}`, view: slotView(s) }); });
  const firsts = regionFirsts(run, session);
  session.slots[index] = newSlot;
  run.swappedSlots.add(newKey);
  if (oldTrack) retireIfUnused(run, oldTrack, slot.key);
  const split = inPair ? settleSwappedPair(run, session, newSlot, slot) : null;
  const ramps = settleWarmups(run, session, firsts).filter((s) => s !== newSlot).map((s) => `/sessions/${si}/slots/${session.slots.indexOf(s)}/warmups`);
  addItem(run, {
    kind: 'SWAP', scope: { session: session.key, slot: slot.key, newSlot: newKey, trackId },
    paths: [`/sessions/${si}/slots/${index}`, ...ramps, `/tracks/${trackId}`, ...(oldTrack ? [`/tracks/${oldTrack.trackId}`] : [])],
    from: { entryId: slot.entryId, templateId: slot.templateId }, to: { entryId: entry.id, templateId: newSlot.templateId },
    reason, rule, auto,
  });
  if (split !== null) addRefitItems(run, { code: 'SWAP_SPLIT', params: { slot: newKey, codes: split } }, snapshot, new Map(), 'progression.swap.split', true);
}

// DESIGN.md 6c: an exercise swapped in takes the replaced slot's pair and source. In a pair the plan formed (no member
// the user formed in the app or adopted this run), C17 judges the pair again with its new member, as the re-fit would
// ([PRO 2.22] step 4), also in a run that does not re-fit: a pair it now rejects, or that the profile forbids, splits
// by the split rule, and a pair that stays gives the new member C17's plan rest (0 before the last member; on the last
// the pair's round rest, at least `superset.minRoundRestSec`). In a pair the user formed, the new member keeps the
// rest it took over and that rest's source; the validator asks about such a pair when C17 rejects it. Returns the C17
// codes of a split (`[]` for a forbidden pair), else null.
function settleSwappedPair(run, session, newSlot, oldSlot) {
  const members = supersetGroups(session).get(newSlot.supersetGroup) ?? [];
  if (members.some((m) => m.supersetSource === 'user' || run.adoptedSlots.has(m.key))) {
    newSlot.restSource = oldSlot.restSource === 'user' ? 'user' : 'plan';
    return null;
  }
  const entries = members.map((m) => (typeof m.entryId === 'string' ? run.entries.get(m.entryId) ?? null : null));
  const codes = members.length < 2 ? ['SUPERSET_SINGLE'] : pairRejections(run, session, members, entries);
  if (codes.length > 0 || pairForbidden(run.plan.profile, entries)) {
    splitPair(run, members, entries);
    renumberSupersets(session);
    return codes;
  }
  const minRound = run.R.get('superset.minRoundRestSec');
  newSlot.restSeconds = newSlot === members.at(-1) ? Math.max(oldSlot.restSeconds ?? 0, minRound) : 0;
  newSlot.restSource = 'plan';
  return null;
}

// A slot leaves its session (the slots after it move up) and the session's agreed count follows (C6), so the item
// names the session's slot list and `agreedCount`.
function dropSlot(run, session, slot, reason, rule, auto) {
  const p = run.plan.prescription;
  const index = session.slots.indexOf(slot);
  if (index < 0) return;
  const firsts = regionFirsts(run, session);
  session.slots.splice(index, 1);
  settleWarmups(run, session, firsts);
  session.agreedCount = Math.max(1, session.slots.filter((s) => s.managed).length);
  const track = p.tracks[slot.trackId];
  if (track) retireIfUnused(run, track, slot.key);
  const si = p.sessions.indexOf(session);
  addItem(run, {
    kind: 'RETIRED', scope: { session: session.key, slot: slot.key, trackId: slot.trackId },
    paths: [`/sessions/${si}/slots`, `/sessions/${si}/agreedCount`, `/tracks/${slot.trackId}`],
    from: { entryId: slot.entryId }, to: null, reason, rule, auto,
  });
}

// DESIGN.md 8.5, [GEN 2.10] step 3: with warm-up sets wanted, ramp sets stand before the first compound of each
// region (upper: push or pull side; lower: knee or hip side) in session order. The first managed compound of each
// region, by region; empty without the taxonomy, which gives the pattern's kind and side.
function regionFirsts(run, session) {
  const out = new Map();
  if (run.plan.profile?.warmupSets !== true || !isObject(run.taxonomy)) return out;
  for (const slot of session.slots) {
    if (slot.managed !== true || typeof slot.entryId !== 'string') continue;
    const pattern = taxonomyPattern(run, run.entries.get(slot.entryId)?.movementPattern);
    if (pattern?.kind !== 'compound') continue;
    const region = UPPER_SIDES.has(pattern.side) ? 'upper' : LOWER_SIDES.has(pattern.side) ? 'lower' : null;
    if (region !== null && !out.has(region)) out.set(region, slot);
  }
  return out;
}

// The ramp sets the generator gives a slot as its region's first compound (`warmup.ramp`): three before a strength
// main lift (a heavyStrength track, C16's class rule, as the plan file records no lock), else two; none for a type
// other than weight_reps and bodyweight_weighted.
function rampFor(run, slot) {
  if (!RAMP_TYPES.has(readSideType(run.entries.get(slot.entryId)?.hevy?.type ?? slot.templateType))) return [];
  const track = run.plan.prescription.tracks[slot.trackId];
  const ramp = run.R.get('warmup.ramp');
  const scheme = isObject(track) && (track.method === 'top_backoff' || linearStrength(run, track)) ? ramp.strengthMain : ramp.default;
  return scheme.map(([reps, loadPct]) => ({ reps, loadPct }));
}

// After an engine swap or drop changed a session (`firsts`, `regionFirsts` before it): a region whose first compound
// changed has its ramp sets on its new first compound, unless that is an exercise the user swapped in or added in the
// app this run or already carries ramp sets, and the earlier first, when still in the session, gives up the ramp sets
// the rule gave it (a ramp the user edited stays). Returns the slots whose ramp sets changed.
function settleWarmups(run, session, firsts) {
  if (run.plan.profile?.warmupSets !== true || !isObject(run.taxonomy)) return [];
  const now = regionFirsts(run, session);
  const changed = [];
  for (const region of ['upper', 'lower']) {
    const was = firsts.get(region) ?? null;
    const next = now.get(region) ?? null;
    if (was === next) continue;
    if (was !== null && session.slots.includes(was) && arrayOf(was.warmups).length > 0 && canonicalJson(was.warmups) === canonicalJson(rampFor(run, was))) {
      was.warmups = [];
      changed.push(was);
    }
    if (next === null || run.adoptedSlots.has(next.key) || arrayOf(next.warmups).length > 0) continue;
    const ramp = rampFor(run, next);
    if (ramp.length === 0) continue;
    next.warmups = ramp;
    changed.push(next);
  }
  return changed;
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
// narrowed by the entry's per-goal default (on a double track by the build's own rule, structure.mjs `doubleBase`, 8.1
// change 134) and kept inside C18 and the entry's `repsCap`; the effort of `generatorEffort`; the category's default
// rest on Hevy's grid inside its class's range; and the replaced track's working sets, so the slot's volume stays. A
// top set is stored as the generator stores it: `rx.sets` every working set, `rx.backoff.sets` = `rx.sets` − 1.
// Under a medical conservative reason (DESIGN.md 8.12 `medicalPrescription`, Stage 6 P6-01) the method, linear reps,
// compound row and floor are the generator's own (`slotMethod`), so a swap-in is never a top set or strength-range
// linear reps and its range starts at the floor (`swapInRange`), as a slot the build lays out. An exercise that fills a
// knee, hip, push or pull anchor (`anchor`, `anchorOf` the slots it takes) is, for a beginner, a compound anchor lift on
// a linear track whatever its database role (D-091), as the build's `prescribeSlot` gives it.
function prescribeSwapIn(run, entry, oldTrack, anchor = null) {
  const R = run.R;
  const profile = run.plan.profile;
  const level = profile.experience?.confirmed ?? 'intermediate';
  const beginner = level === 'beginner';
  const type = readSideType(entry.hevy?.type);
  const rule = swapInRule(run, entry, anchor);
  const method = rule.scheme;
  const setsMax = R.get('sets.max')[beginner ? 'beginner' : 'other'];
  const total = Math.min(setsMax, Math.max(R.get('sets.min'), oldTrack ? workingSets(oldTrack) : R.get('sets.min')));
  const rx = { sets: total, repRange: null, target: null, effort: null, topSet: null, backoff: null };
  if (method === 'linear' || method === 'double') {
    rx.repRange = swapInRange(run, entry, method, rule);
  } else if (method === 'top_backoff') {
    const tb = R.get('rx.topBackoff');
    const defaults = entry.coaching?.defaults?.strength;
    rx.repRange = narrowed(tb.top, defaults?.repRange);
    rx.topSet = { repRange: [...rx.repRange], target: rx.repRange[0] };
    rx.backoff = total > 1 ? { sets: total - 1, repRange: narrowed(tb.backoff, defaults?.repRange), load: null } : null;
    const limit = swapInLimit(run, entry);
    rx.repRange = [Math.min(rx.repRange[0], limit), Math.min(rx.repRange[1], limit)];
  } else if (method === 'duration') {
    const trunk = R.get('rx.trunk');
    rx.durationSec = Math.min(entry.durationCapSec ?? trunk.seconds[0], trunk.seconds[0]);
  } else if (method === 'carry') {
    const carry = R.get('progression.carry');
    if (type === 'weight_duration') rx.durationSec = halfCap(entry.durationCapSec, carry.durationStepSec);
    else rx.distanceM = halfCap(entry.distanceCapM, carry.distanceStepM);
  }
  if (Array.isArray(rx.repRange)) rx.target = rx.repRange[0];
  const shape = { method, base: { repRange: rx.repRange }, rx: { effort: { rirMin: 1, rirMax: 2 } } };
  rx.effort = generatorEffort(run, shape, entry, cautionsFor(run, entry).extraRir, 'compound');
  return { method, rx, restSeconds: defaultRest(run, entry, shape) };
}

// The method choice a swapped-in exercise gets under the run's profile: structure.mjs `slotMethod`, the generator's
// own (a slot without a lock), with DESIGN.md 8.12 `medicalPrescription` under a medical conservative reason, and with
// the anchor the exercise fills (`anchor`, null for any other slot), so a beginner's compound anchor lift is linear
// whatever its database role (D-091, structure.mjs `compoundAnchor`), as in the build. A lift is loaded only with a
// load step in the user's kit (D-102 (b)): the rule reads the grid the exercise's new track gets (`gridForEntry` in
// `unitFor`'s unit, as `swapSlot` creates it), so a negative pull-up whose added-load kit is body weight alone keeps
// double progression.
function swapInRule(run, entry, anchor = null) {
  const profile = run.plan.profile;
  return slotMethod({
    level: profile.experience?.confirmed ?? 'intermediate', goals: strings(profile.goals), medical: isMedical(profile.conservative?.reasons),
    entry, templateType: readSideType(entry?.hevy?.type), anchor, patternKind: taxonomyPattern(run, entry?.movementPattern)?.kind ?? null,
    ...(isObject(entry) ? { grid: gridForEntry(run, entry, unitFor(run, entry)) } : {}),
  }, run.R);
}

// The anchor that slots fill (D-091; plan.schema.json `origin`): the first of them whose origin is a knee, hip, push or
// pull anchor of its session (`slotType` anchor), else null. An exercise swapped in for those slots takes that anchor's
// rule (`swapInRule`): the slots of the replaced track for a swap of the whole track, the slot and the other slots of
// its track that leave the pool with it for a safety swap, the slot for a swap request, and the slot an app swap
// replaced for the exercise swapped in in the app.
function anchorOf(slots) {
  for (const slot of arrayOf(slots)) {
    const origin = slot?.origin;
    if (isObject(origin) && origin.slotType === 'anchor' && typeof origin.anchor === 'string') return origin.anchor;
  }
  return null;
}

// The base range of a linear or double track for an exercise swapped in or re-fitted under the run's profile [GEN
// 2.7]: linear `[R, R]` at the rule's reps; double the rules file's row for the pattern's kind (the rule's compound
// row, trunk, small isolation, isolation) with the entry's hypertrophy default by the build's own rule (structure.mjs
// `doubleBase`, 8.1 change 134); then inside C18 and the entry's `repsCap` (`swapInLimit`), and under a medical
// conservative reason moved up to start at the rule's floor (structure.mjs `medicalRange`, DESIGN.md 8.12).
function swapInRange(run, entry, method, rule) {
  const R = run.R;
  let range;
  if (method === 'linear') {
    range = [rule.linearReps, rule.linearReps];
  } else {
    const kind = taxonomyPattern(run, entry.movementPattern)?.kind ?? 'compound';
    const small = repClassOf(run, entry) === 'smallIsolation' && strings(entry.muscles?.primary).some((m) => SMALL_PRIMARIES.has(m));
    range = rule.compound;
    if (kind === 'trunk') range = R.get('rx.trunk').reps;
    else if (small) range = R.get('rx.doubleSmall').reps;
    else if (kind === 'isolation') range = R.get('rx.doubleIsolation').reps;
    range = doubleBase(range, entry.coaching?.defaults?.hypertrophy?.repRange);
  }
  const limit = swapInLimit(run, entry);
  range = [Math.min(range[0], limit), Math.min(range[1], limit)];
  return rule.floor === null ? range : [...medicalRange(range, rule.floor, limit, method === 'linear')];
}

// The most reps a range of the entry may reach: its `repsCap` within its rep class's C18 limit.
function swapInLimit(run, entry) {
  const R = run.R;
  return Math.min(entry.repsCap ?? R.get('loadReps.maxReps'), R.get(repClassOf(run, entry) === 'smallIsolation' ? 'loadReps.smallIsolationMaxReps' : 'loadReps.maxReps'));
}

// A carry's base distance or duration [GEN 2.7] as structure.mjs gives it: half the entry's cap rounded down to the
// step, at least one step; one step without a cap.
function halfCap(cap, step) {
  if (!Number.isInteger(cap) || cap <= 0) return step;
  return Math.max(step, Math.floor(cap / 2 / step) * step);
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

// [STR K3]: the load a track this run created was given with its week-one note instruction (`weekOne`, set by
// `createTrack`), the load `settleWeekOne` holds the instruction to.
function noteWeekOne(run, trackId, track = run.plan.prescription.tracks[trackId]) {
  if (isObject(track) && isObject(track.weekOne)) run.weekOne.set(trackId, { load: track.rx?.load ?? null });
  else run.weekOne.delete(trackId);
}

// [STR K3], 8.1 change 18: a track keeps its week-one note instruction (`weekOne`) from its creation until its first
// exposure (`decide` removes it then), and only while its load is the one the instruction was given for: the load this
// run created the track with, else the head's. A retired track, or one whose load anything moved (an entered weight, an
// adopted app edit, a re-entry discount, a re-fit), loses it.
function settleWeekOne(run) {
  const head = isObject(run.head.prescription?.tracks) ? run.head.prescription.tracks : {};
  for (const [id, track] of Object.entries(run.plan.prescription.tracks)) {
    if (!isObject(track) || !Object.hasOwn(track, 'weekOne')) continue;
    const made = run.weekOne.get(id);
    const held = isObject(head[id]) && isObject(head[id].weekOne);
    const given = made !== undefined ? made.load : held ? (head[id].rx?.load ?? null) : undefined;
    const load = track.rx?.load ?? null;
    if (!isObject(track.weekOne) || track.state === 'RETIRED' || track.lastExposureAt !== null || given === undefined || load !== given) delete track.weekOne;
  }
}

// The result's `instructions`: per active managed slot, the week-one note instruction its track holds (`weekOne`,
// after `settleWeekOne`).
function weekOneInstructions(run) {
  const p = run.plan.prescription;
  const out = [];
  for (const s of activeSessionsOf(run.plan)) {
    for (const slot of arrayOf(s.slots)) {
      if (!isObject(slot) || slot.managed !== true || typeof slot.trackId !== 'string') continue;
      const weekOne = p.tracks[slot.trackId]?.weekOne;
      if (isObject(weekOne)) out.push({ slot: slot.key, trackId: slot.trackId, instruction: structuredClone(weekOne) });
    }
  }
  return out.sort((a, b) => cmp(a.slot, b.slot));
}

// A new track's grid in its unit (DESIGN.md 4.7, [STR J3]): the equipment answer for its load class only when the
// answer is in that unit, as `gridOfTrack` reads it, else the default grid, or for an added load its kit's.
function gridForEntry(run, entry, unit) {
  return gridInUnit(run, entry, newTrackLoadClass(run, entry), unit);
}

// [TAX T6] for a new track: the read-side type first, then the stated load class, then the class default, else the
// class of Hevy's equipment.
function newTrackLoadClass(run, entry) {
  const type = readSideType(entry.hevy?.type);
  if (type === 'bodyweight_weighted') return 'added_load';
  if (type === 'bodyweight_assisted') return 'assistance';
  if (type === 'reps_only' || type === 'duration') return 'none';
  return entry.equipment?.loadClass ?? taxonomyLoadClass(run, entry.equipment?.class) ?? loadClassOfHevyEquipment(entry.hevy?.snapshot?.equipment);
}

// ---------------------------------------------------------------------------------------------------------------
// Ranking, set-count and option inputs for decide

// The database swaps a track proposal offers (`ctx.swaps`, [PRO 2.12]), by direction: `same` (same stimulus, the
// finest load step first), `finer` (same stimulus or joint-friendlier, only with a strictly finer step), `harder`,
// `easier`, and `loaded` (for PROGRESS_BEYOND when no harder swap passes: a same-stimulus swap whose load can go past
// this track's ceiling, `passesCeiling`). Every candidate passes the pool and is held in no session that holds the
// track: an accepted swap replaces the exercise in every one of them (`swapTrack`), so a candidate one of them already
// holds would appear there twice (Stage 6 finding p2-intermediate N1). On a strength main lift (a top-set or linear
// track) `same` and `finer` put a candidate that keeps the track's method first, so the swap keeps the main lift and its
// set layout. Steps compare per working side (`sideStep`, Stage 6 finding p1-beginner N-4).
function swapOptions(run, track, entry) {
  if (!entry) return undefined;
  const held = heldWithTrack(run, track.trackId);
  if (held === null) return undefined;
  const anchor = anchorOf(slotsOfTrack(run, track.trackId));
  const keeps = track.method === 'top_backoff' || track.method === 'linear' ? (e) => swapInMethod(run, e, anchor) === track.method : null;
  const pick = (test, { finest = false, accept = null } = {}) => {
    const list = arrayOf(entry.swaps)
      .filter((s) => typeof s?.entryId === 'string' && test(strings(s.reasons)))
      .map((s) => run.entries.get(s.entryId))
      .filter((e) => e && e.status !== 'retired' && !held.has(e.id) && poolFailure(run, e) === null && (accept === null || accept(e)));
    if (finest) {
      const rank = (e) => (keeps !== null && !keeps(e) ? 1 : 0);
      list.sort((a, b) => rank(a) - rank(b) || sideStep(a, track.unit) - sideStep(b, track.unit));
    }
    const e = list[0];
    return e ? swapEffect(run, e, anchor) : null;
  };
  const sameStimulus = (r) => r.includes('same_stimulus_other_equipment');
  const finer = pick((r) => sameStimulus(r) || r.includes('joint_friendlier'), { finest: true });
  return {
    same: pick(sameStimulus, { finest: true }),
    finer: finer && sideStep(run.entries.get(finer.entryId), track.unit) < sideStep(entry, track.unit) ? finer : null,
    harder: pick((r) => r.includes('harder')),
    easier: pick((r) => r.includes('easier')),
    loaded: pick(sameStimulus, { accept: (e) => passesCeiling(run, track, entry, e) }),
  };
}

// The entry ids held in any active session that holds a slot of the track (null when no active session does): a
// track-wide swap must not bring an exercise one of those sessions already holds.
function heldWithTrack(run, trackId) {
  const sessions = sessionsOfTrack(run, trackId);
  if (sessions.length === 0) return null;
  return new Set(sessions.flatMap(({ session }) => session.slots.map((s) => s.entryId)).filter((id) => typeof id === 'string'));
}

// A swap target already held in a session that holds the track (`heldWithTrack`), checked again whenever a SWAP or
// SWAP_VARIATION is priced or accepted ([PRO 2.16] step 9): an app edit or another accepted option may have put it there
// since it was offered. Blocks the option (`NO_ELIGIBLE_SWAP`, cause `in_session`); true when it did.
function swapHeldBlocked(run, p, o) {
  if ((o.id !== 'SWAP' && o.id !== 'SWAP_VARIATION') || typeof o.effect?.entryId !== 'string' || typeof p.scope?.trackId !== 'string') return false;
  const track = run.plan.prescription.tracks[p.scope.trackId];
  const held = track ? heldWithTrack(run, track.trackId) : null;
  if (held === null || o.effect.entryId === track.entryId || !held.has(o.effect.entryId)) return false;
  o.validatorOk = false;
  o.blockedBy = 'NO_ELIGIBLE_SWAP';
  o.effect = { ...o.effect, cause: 'in_session' };
  return true;
}

// The progression method an exercise swapped in would get ([PRO 2.3] `methodFor` through the generator's method choice,
// `swapInRule`, as `prescribeSwapIn` gives it): never a top set under a medical conservative reason (DESIGN.md 8.12),
// and linear for a beginner's compound anchor lift (`anchor`, D-091).
function swapInMethod(run, entry, anchor = null) {
  return swapInRule(run, entry, anchor).scheme;
}

// A swap option's target (D-071; Stage 6 finding P1F-03): the entry, its Hevy template and the progression method it
// gets when swapped in (`swapInMethod`, the method `swapSlot` gives it), so the preview's `swapTo` can say a method
// change (double progression to linear, a top set to straight sets) before the user chooses. Every swap option carries
// it: a stall's or another track proposal's SWAP_VARIATION (`swapOptions`), a PAIN's and a SKIP's SWAP and a safety
// swap's candidates. `anchor` is the anchor the swapped-in exercise would fill (`anchorOf`, D-091); a swap to an
// exercise that an earlier slot of the same track has already taken in this run shares that track (`swapSlot`), so it
// carries that track's method (`fromTrackId`, the replaced track).
function swapEffect(run, entry, anchor = null, fromTrackId = null) {
  const effect = { entryId: entry.id, templateId: entry.hevy?.templateId ?? null };
  const shared = typeof fromTrackId === 'string' ? run.plan.prescription.tracks[run.swapTracks?.get(`${fromTrackId}>${entry.id}`)] : undefined;
  const method = isObject(shared) && shared.state !== 'RETIRED' ? shared.method : swapInMethod(run, entry, anchor);
  if (typeof method === 'string') effect.method = method;
  return effect;
}

// The smallest load step compared on one basis, the load both sides move together: the database step (`smallestStep`,
// per implement) times 2 for a pair of implements (each hand's dumbbell steps up) and times 2 for a one-sided exercise
// (each side carries the whole load in turn), so a two-handed bar, stack or machine keeps its step. A 5 kg stack plate
// and a 2.5 kg step per dumbbell are then the same step, as they are at the lifter's loads (15 to 20 kg is +33 %, and so
// is 7.5 to 10 kg per hand). Infinity without a step.
// The load step both sides of an exercise move (D-058, Stage 6 finding N-4): the entry's smallest step on each
// implement (`implements` 2, a pair of dumbbells), each loaded stack (`smallestStep.stacks`, Stage 6 finding N-7: an
// entry whose prescribed weight is per stack on two stacks, as the cable lateral raise and the cable reverse fly
// prescribe theirs, while `implements` stays 1 because strength design 2.3 reads 2 as dumbbell logging) and each side of
// a one-sided exercise. Infinity without a step.
function sideStep(entry, unit) {
  const v = entry?.smallestStep?.[unit === 'lb' ? 'lb' : 'kg'];
  if (!Number.isFinite(v)) return Infinity;
  const stacks = Number.isInteger(entry.smallestStep.stacks) && entry.smallestStep.stacks > 1 ? entry.smallestStep.stacks : 1;
  return v * (entry.implements === 2 ? 2 : 1) * stacks * (entry.unilateral === true ? 2 : 1);
}

// Whether a same-stimulus candidate can progress past the track's ceiling (PROGRESS_BEYOND, Stage 6 findings P3-11 and
// P4-02): an exercise that carries a load (its load class is neither none nor assistance), and for a loaded track one
// of another load class, which has its own heaviest load (the pool has already checked the lifter has it). An unloaded
// track (reps only, a hold) thereby gets a loaded exercise of the same stimulus; a dumbbell track at the heaviest
// dumbbell a barbell, cable or machine one.
function passesCeiling(run, track, entry, candidate) {
  const cls = newTrackLoadClass(run, candidate);
  if (cls === null || cls === undefined || cls === 'none' || cls === 'assistance' || !Number.isFinite(sideStep(candidate, track.unit))) return false;
  const own = newTrackLoadClass(run, entry);
  return own === 'none' || own === null || own === undefined || cls !== own;
}

function rankingInputs(run, track, entry) {
  const tracks = activeTracks(run);
  const proposals = { ...run.plan.runtime.proposals, ...Object.fromEntries(run.runProposals) };
  const stalled = stalledTracks(run.plan, tracks, Object.values(run.plan.runtime.exposures), proposals, run.R).length;
  const first = Object.values(run.plan.runtime.exposures).filter((x) => x.trackId === track.trackId).map((x) => parseInstant(x.startTime)).filter(Number.isFinite);
  const earliest = first.length > 0 ? Math.min(...first) : NaN;
  return {
    stalledShare: tracks.length > 0 ? stalled / tracks.length : null,
    volumeLow: volumeLow(run, entry),
    trackAgeWeeks: Number.isFinite(earliest) ? (run.runAtMs - earliest) / (7 * MS_PER_DAY) : null,
    easyWeekAllowed: easyWeekAllowedFor(run, track),
    keepExercise: keptExercise(run, track),
  };
}

// Whether a stall may offer the track an easy week [PRO 2.13] `easyWeek.minGapDays` (Stage 6 findings P2F-03 and
// P5F-05): not while a plan easy week or one covering the track is in force, nor within `minGapDays` of the end of the
// plan's last easy week (`lastEasyWeekEnd`) or of the last easy week that covered this track alone (its
// EASY_WEEK_ENDED mark, `reverseOverlay`).
function easyWeekAllowedFor(run, track) {
  if (easyWeekActive(run) || easyWeekRecent(run)) return false;
  if (Object.values(run.plan.prescription.overlays).some((o) => o.kind === 'EASY_WEEK' && coversTrack(o, track.trackId))) return false;
  return !ownEasyWeekRecent(run, track);
}

// Stage 6 finding P2F-04 (§1: stated preferences rank above optimality; §6 Goals: a strength goal trains its main
// lifts): an exercise the user loves (`preferences.loved`), or a strength goal's main lift (a top-set or linear track,
// [PRO 2.12] "Swap candidates"), which a stall's ranking never recommends swapping away before
// `progression.stall.variationAfterWeeks` (proposals.mjs `rankStall`).
function keptExercise(run, track) {
  const profile = run.plan.profile;
  if (typeof track.entryId === 'string' && strings(profile?.preferences?.loved).includes(track.entryId)) return true;
  return strings(profile?.goals).includes('strength') && (track.method === 'top_backoff' || track.method === 'linear');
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

// Whether a muscle's weekly half-sets stay at or below its band ceiling after a set-count change [PRO 2.13] VOLUME_UP
// ("only where weekly sets stay within the band"), an accepted VOLUME_ABOVE_CEILING notwithstanding.
function withinCeiling(run, muscle, add) {
  const v = volumeOf(run, run.plan, { add });
  const band = bandLimits(run, run.plan.profile, muscle);
  if (v === null || band === null || !Object.hasOwn(v.report.muscles, muscle)) return false;
  return halfSets(v.report, muscle) <= band.ceilingHalf * v.report.D;
}

function setCountBlock(run, track, add) {
  return timeOverBudget(run, track, add) === null ? null : 'TIME_CAP';
}

// The first session of the track (in session order) whose estimate with `add` more sets of the track passes the
// planner's budget (the cap less its margin): `{session, estimatedSec, budgetSec, capMin}`, or null when every one fits
// or the plan has no cap (P5F-04: an option so blocked says by how much, `overBudgetOf`).
function timeOverBudget(run, track, add) {
  const cap = sessionCap(run.plan.profile);
  if (!Number.isFinite(cap) || cap <= 0) return null;
  const budget = budgetSec(cap, run.R);
  for (const { session } of sessionsOfTrack(run, track.trackId)) {
    const sec = timedSec(run, session, { trackId: track.trackId, add });
    if (sec !== null && sec > budget) return { session: session.key, estimatedSec: sec, budgetSec: budget, capMin: cap };
  }
  return null;
}

// The session estimate of the shared time model (DESIGN.md 8.3) on the base ranges, a `reps_only` entry's `double`
// track on the range its DO line shows (`timedRepRange`; Stage 6 finding p8-name-clash/final/P8-F01: its top is the cap
// from week one, so the base range under-timed the crunches the note tells to take to 30), as the generator and the
// validator's C5 time it; `plan` is the run's candidate unless given (the head the lifter trained on, for the logged
// pace). D-081 (Stage 6 finding P6L-01): the cool-down the routine note prescribes under the health flag counts once,
// at `time.cooldownSec`, read from the timed plan's own profile through the predicate the note and every other
// estimate share (`layout.mjs` `routineCooldown`), so the time gate `setCountBlock`, the local C5 of `localChecks`
// (and with it the re-fit's trial and `capToFit`) and the logged pace hold the minutes the lifter is told to spend;
// the head is timed under the head's profile, the note the lifter trained on. Null when it cannot be timed.
function timedSec(run, session, change = null, plan = run.plan) {
  const exercises = [];
  const described = describedRamps(run, session);
  session.slots.forEach((slot, i) => {
    const track = plan.prescription.tracks[slot.trackId];
    if (!track) return;
    const entry = run.entries.get(slot.entryId);
    const extra = change && change.trackId === track.trackId ? change.add : 0;
    const top = track.method === 'top_backoff' && track.rx.backoff;
    exercises.push({
      setup: entry?.setup ?? 'medium',
      unilateral: entry?.unilateral === true,
      workingSets: track.rx.sets + extra,
      warmupSets: arrayOf(slot.warmups).length,
      describedWarmupSets: described[i],
      repRange: timedRange(run, track, entry),
      backoff: top ? { repRange: track.rx.backoff.repRange } : null,
      durationSec: Number.isInteger(track.rx.durationSec) ? track.rx.durationSec : null,
      distanceM: Number.isInteger(track.rx.distanceM) ? track.rx.distanceM : null,
      restSeconds: slot.restSeconds,
      supersetGroup: slot.supersetGroup,
    });
  });
  const profile = isObject(plan.profile) ? plan.profile : run.plan.profile;
  try {
    return sessionSec({ key: session.key, cooldown: routineCooldown(profile), exercises }, run.R);
  } catch (error) {
    if (error?.code === 'INPUT_INVALID' || error?.code === 'RULES_INVALID') return null;
    throw error;
  }
}

// The range a track's working sets are timed on (DESIGN.md 8.3): its base range, and for a `reps_only` entry's `double`
// track the range its DO line shows, `[lo, cap]` (`layout.mjs` `timedRepRange`, the rule every estimate shares; P8-F01).
// Without the taxonomy, which the shared rule reads the entry's type and rep class from, such a track's own shown range
// stands in (2.2: its top is the cap from the start).
function timedRange(run, track, entry) {
  const base = Array.isArray(track.base?.repRange) ? track.base.repRange : null;
  if (base === null || track.method !== 'double') return base;
  if (entry && run.taxonomy) return timedRepRange(entry, track.method, base, { R: run.R, ix: taxonomyIndex(run) });
  const shown = Array.isArray(track.rx?.repRange) ? track.rx.repRange : null;
  return readSideType(track.templateType) === 'reps_only' && shown !== null && shown[0] === base[0] && shown[1] >= base[1] ? shown : base;
}

// DESIGN.md 8.3 and 8.5, D-062 (Stage 6 finding P8-03): the ramp sets the routine note describes instead of writing
// (`profile.warmupSets` not true) count in recalculation's session estimates (the time gate `setCountBlock`, the local
// C5 of `localChecks` and the cap `capToFit` reads) as the validator's C5 counts them, from the shared helper
// (`layout.mjs` `describedRampSets`) over every slot of the session in its order, the user's own included, less the
// ramp sets a slot writes itself. D-074: as many per region as the routine note describes at the plan's session cap
// (`planCapMin` of the profile: 1 at a cap of 30 minutes or less, else 2). Without the taxonomy no compound can be told,
// so none are counted (the validator cannot run then either).
function describedRamps(run, session) {
  const none = session.slots.map(() => 0);
  if (!run.taxonomy) return none;
  const entries = session.slots.map((slot) => (typeof slot.entryId === 'string' ? run.entries.get(slot.entryId) ?? null : null));
  const written = session.slots.map((slot) => arrayOf(slot.warmups).length);
  return describedRampSets({ warmupSets: run.plan.profile?.warmupSets === true, R: run.R, ix: taxonomyIndex(run), profile: run.plan.profile }, entries, written);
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

// C16's one class rule, read from the plan file (DESIGN.md section 9, 6b): heavyStrength for a top_backoff track and a
// linear track at `[R, R]` with R = `rx.linear.repsStrength`; isolation for a carry or duration track and for a pattern
// kind isolation, trunk or carry; compound for every other track (a strengthMain slot on a double track included).
// Null when the pattern cannot be read without the taxonomy.
function restClassOf(run, entry, track) {
  if (track.method === 'top_backoff' || linearStrength(run, track)) return 'heavyStrength';
  if (track.method === 'carry' || track.method === 'duration') return 'isolation';
  if (!isObject(run.taxonomy)) return null;
  const kind = taxonomyPattern(run, entry?.movementPattern)?.kind ?? null;
  return kind === 'isolation' || kind === 'trunk' || kind === 'carry' ? 'isolation' : 'compound';
}

function linearStrength(run, track) {
  if (track.method !== 'linear') return false;
  const range = arrayOf(track.base?.repRange);
  return range.length === 2 && range[0] === range[1] && range[0] === run.R.get('rx.linear').repsStrength;
}

function taxonomyIndex(run) {
  if (run.ix === undefined) run.ix = indexTaxonomy(run.taxonomy);
  return run.ix;
}

function optionalRule(R, key) {
  try {
    return R.get(key);
  } catch {
    return undefined;
  }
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

// [STR J2] (DESIGN.md 8.4), as assemble.mjs and the validator's C15 read it: the unit of the equipment answer for the
// entry's load class (for an added load with no answer of its own, the answer of the class its kit holds), else the
// entry's history vote (`units.perEntry`), else the account's.
function unitFor(run, entry) {
  const profile = run.plan.profile;
  const grids = profile?.equipment?.grids;
  const loadClass = newTrackLoadClass(run, entry);
  let answer = loadClass === 'none' ? null : grids?.[loadClass];
  if (loadClass === 'added_load' && !isObject(answer)) answer = grids?.[KIT_GRID_CLASS[kitOf(run, entry)]];
  return [answer?.unit, profile?.units?.perEntry?.[entry.id], profile?.units?.weight].find((u) => u === 'kg' || u === 'lb') ?? 'kg';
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
