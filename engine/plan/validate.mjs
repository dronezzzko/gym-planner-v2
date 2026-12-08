import { createRequire } from 'node:module';
import { canonicalJson, contentHash } from '../util/canonical.mjs';
import { EngineError, fail } from '../util/errors.mjs';
import { addedLoadKit, indexTaxonomy, isAvailable, loadClassFor, normType, repClassOf } from '../db/load.mjs';
import { cToKg, hevyShows, isOnGrid, kgToC } from '../load/grid.mjs';
import { methodFor, topOfRange } from '../progress/decide.mjs';
import { renderTrack } from '../progress/overlays.mjs';
import { breathingRule, placeStopLine, renderExerciseNote, renderRoutineNote } from '../notes/render.mjs';
import { findPersonal, personalMarkers, phraseKey, phrasesNeeded, withDroppedPhrases } from '../notes/phrasebook.mjs';
import { budgetSec, sessionSec, snapRest } from './time.mjs';
import { checkedMuscles, countWeek, fullBodyCheck } from './volume.mjs';
import {
  CUSTOM_TEMPLATE_PREFIX, LEVEL, analysePool, compareKeys, creditedPrimaries, deriveProfileFlags, injuryModification, isMedical,
  isHarderSwap, isNoHarsher, noteSwapOptions, selectionKey, stressAt,
} from './select.mjs';
import { KIND_LABELS } from './structure.mjs';
import { competing, describedRampSets, routineCooldown, sharedJointStress, timedRepRange } from './layout.mjs';

/**
 * The plan validator (DESIGN.md 4.12 and section 9; BRIEF §11 "Plan validator"): every metric is recomputed from the
 * plan itself with the shared modules (grids 4.7, volume 4.9, time 4.10, the pool of [GEN 2.2], the note renderer of
 * 4.18), never taken from the generator; every check C1 to C27 is applied, each failure is a finding with its exact
 * scope and a plain-language line in `blocking`, and a passing plan is stamped. Pure: no clock, no I/O; the inputs
 * are never changed.
 *
 * @typedef {import('../rules/load.mjs').Rules} Rules
 * @typedef {{code: string, severity: 'block' | 'decision' | 'tradeoff' | 'info', scope: Record<string, any>,
 *   params: Record<string, any>, accepted: boolean}} Finding
 * @typedef {{planSha256: string, inputsSha256: string, validatorVersion: string, rulesVersion: string | null,
 *   databaseVersion: string | null}} StampFields
 * @typedef {StampFields & {passed: true, at: string | null}} Stamp
 * @typedef {{passed: boolean, findings: Finding[], blocking: string[], stamp: Stamp | null}} ValidationResult
 */

export const VALIDATOR_VERSION = '1.0.0';

const require = createRequire(import.meta.url);
const EN = require('../../data/notes/en.json');

const MODES = new Set(['build', 'recalc', 'rollback']);
const AVAILABLE = new Set(['available', 'available_unverified']);
const SEVERITY_RANK = { block: 0, decision: 1, tradeoff: 2, info: 3 };
const SCOPE_ORDER = ['session', 'slot', 'slots', 'pair', 'muscle', 'group', 'anchor', 'check', 'entryId', 'trackId', 'phrase'];
// H-LM-4: a free account holds at most 4 routines; H-LM-3: a routine holds at most 150 sets, warm-ups included.
const FREE_ROUTINE_LIMIT = 4;
const ROUTINE_SET_LIMIT = 150;
const TITLE_MAX_CHARS = 100;
const ANCHOR_OF_SLOT = { knee_dominant: 'knee', hip_dominant: 'hip', upper_push: 'push', upper_pull: 'pull' };
const REP_TYPES = new Set(['weight_reps', 'reps_only', 'bodyweight_weighted', 'bodyweight_assisted']);
const CARRY_TYPES = new Set(['short_distance_weight', 'weight_duration']);
const REP_METHODS = new Set(['linear', 'top_backoff', 'double']);
const HYPERTROPHY_METHODS = new Set(['double', 'duration']);
// `methodFor` tells a beginner from a trained (intermediate or advanced) lifter.
const METHOD_LEVELS = ['beginner', 'intermediate'];
const STABLE_CLASSES = new Set(['machine', 'smith', 'cable']);
const UNITS = new Set(['kg', 'lb']);
const NOTE_LABELS = ['DO', 'HOW', 'PROGRESS', 'SWAP'];
const STOP_LABEL = 'STOP';
const CARRIED = ['HOW', 'SWAP'];
// The SWAP line's separator between its two names and the phrases it may hold besides them (DESIGN.md 10.1, D-088),
// as the renderer writes them.
const SWAP_SEPARATOR = ' / ';
const SWAP_PHRASES = ['swap.none', 'swap.gentler', 'swap.noneGentler'];
// C14's NOTE_AT_CAP blocks only the write of the routine that holds the note (section 9), so `passed` and `blocking`
// leave it out and the preview holds that routine back.
const ROUTINE_WRITE_ONLY = new Set(['NOTE_AT_CAP']);
const SUPERSET_SOURCES = new Set(['plan', 'user']);
const APP_RENAME = 'APP_RENAME';
const STRUCTURAL_TYPES = new Set(['anchor', 'rotation']);
const SMALLEST_COUNT_TYPES = new Set(['anchor', 'rotation', 'pinned']);
// 8.4: the load class whose equipment answer sets the unit of an added load held as a dumbbell or a kettlebell.
const KIT_ANSWER_CLASS = { dumbbells: 'dumbbell', kettlebells: 'kettlebell' };
const LINE_BREAK = /[\r\n\p{Zl}\p{Zp}]/u;
const TOLERANCE = 1e-9;
const C_PER_UNIT = 100;
const SEC_PER_MINUTE = 60;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
// Section 9, accepted amounts: the decision findings that measure how far the plan is from their rule. A decision
// taken on one records that amount as its `value` (`decisionFor`) and relaxes the finding only while the amount stays
// at most that value (`decisionCovers`). `params` are the finding's params the amount reads, each a finite number;
// `amount` is null when no decision relaxes the finding (C5 past the cap itself); `withoutValue` says whether a
// decision recorded without a value still relaxes it by code and scope alone.
const AMOUNTS = Object.freeze({
  // C8: the weekly sets under the floor, or over the ceiling.
  VOLUME_BELOW_FLOOR: { params: ['sets', 'floor'], amount: (p) => p.floor - p.sets, withoutValue: true },
  VOLUME_ABOVE_CEILING: { params: ['sets', 'ceiling'], amount: (p) => p.sets - p.ceiling, withoutValue: true },
  // C5: the session's estimate, only while it stays within the cap itself (the accepted CAP_OVERRIDE's when there is
  // one); accepting CAP_TOO_SHORT without a value relaxes nothing.
  CAP_TOO_SHORT: {
    params: ['estimatedSec', 'capMin'],
    amount: (p) => (p.estimatedSec <= p.capMin * SEC_PER_MINUTE + TOLERANCE ? p.estimatedSec : null),
    withoutValue: false,
  },
});

/**
 * Validates a plan (DESIGN.md 4.12, section 9). `decision` findings are relaxed only by an accepted decision with the
 * same code and an equal scope (canonical JSON) that covers the finding's amount where it has one (`decisionCovers`:
 * C8's shortfall or excess, C5's estimate within the cap itself), C5's cap itself only through an accepted
 * `CAP_OVERRIDE` value; `block` findings are never relaxed. In recalc and rollback mode the notes are measured as the
 * note step writes them: a stored HOW or SWAP line (`pushed[session].generatedLines`) is carried while no trigger of
 * 10.6 renders it again (the exercise changed, the recorded caution ids differ from the slot's, a recorded swap no
 * longer passes the pool or is one the database ranks only as harder than the entry (select.mjs `isHarderSwap`), its
 * pain route is now harsher than the entry, or `ctx.refreshNotes`), and a line named in `userOwned` is not counted (10.2). The SWAP line's pain route, D-088's
 * option 2, is no harsher than a database slot's entry; its option 1 may be, and the line then says so (10.1).
 * With `written` (recalc, rollback, and build on a replace) C26 places the STOP line as the merge does, and C14 takes a
 * note whose refresh the hard cap skips (`capped`) as it is sent, but reports `NOTE_AT_CAP` when that skipped refresh
 * would hide a safety change: its stored DO line is missing or differs from this run's other than in its rep target
 * (the aim, 10.1: a progression goal inside the range the set rows hold, so a target-only difference is a skipped
 * refresh and nothing more), or its stored HOW or SWAP line's recorded inputs are no longer safe. `NOTE_AT_CAP` blocks
 * only the write of its routine: `passed` and `blocking` leave it out.
 * @param {object} plan a Prescription `{sessions, tracks, overlays, planState}`, or a DraftPlan or Plan holding one in
 *   `prescription` (`draft.loads[].instruction` gives the week-one note instructions by slot: a build's DraftPlan, or a
 *   Plan the recalculation preview and `apply` give its tracks' `weekOne` that way; a track's `weekOne` is not read
 *   here, so the caller decides which notes carry one, as its note step renders them; a Plan's
 *   `header.noteVersion` the routine-note version and its `changelog` the routine titles this version adopts from the
 *   app, `ADOPTED_EDIT` with reason `APP_RENAME`, C22)
 * @param {object} ctx
 * @param {object} ctx.profile the Profile (6c) the plan is checked against
 * @param {object} ctx.db the Database (`entries` a Map, or an array)
 * @param {Rules} ctx.rules
 * @param {object} ctx.taxonomy the taxonomy (loaded or raw)
 * @param {object} ctx.resolution the catalog resolution [TAX 4.4] (`entries`, `templateToEntry`)
 * @param {{isPro: boolean}} [ctx.account] absent in local-only mode (C20 then does not apply)
 * @param {object | null} ctx.phrasebook the plan's translated phrasebook, null for English
 * @param {number} [ctx.retiredCount] the routines in the account that hold no active session of this plan after the
 *   write (C20; the preview supplies it)
 * @param {'build' | 'recalc' | 'rollback'} ctx.mode
 * @param {Record<string, object>} [ctx.pushed] the head's `runtime.pushed` (recalc, rollback, and build on a replace)
 * @param {Record<string, Record<string, ('HOW' | 'SWAP')[]>>} [ctx.userOwned] the run's `userOwnedLabels` per slot
 * @param {Record<string, Record<string, {capped: boolean, hasStop: boolean, withStop: number}>> | Map<string,
 *   Map<string, object> | object>} [ctx.written] the merge's `NoteWritten` of every managed note by session and slot
 *   (4.18 `noteWritten`); absent at a build that creates its routines, where every note qualifies for the STOP line
 * @param {string[]} [ctx.held] the sessions whose routine the preview's first validation held back with
 *   `NOTE_AT_CAP`: C14 and C26 do not check their notes, and every other check covers their slots and tracks
 * @param {boolean} [ctx.refreshNotes] the run renders every HOW and SWAP again (`REFRESH_NOTES`, a new language)
 * @param {number} [ctx.noteVersion] the routine-note version label (default: the plan header's, else 1)
 * @param {{templates: object[]}} [ctx.catalog] the synced catalog, needed for a slot outside the database (C1)
 * @param {{overrides?: object, entries?: object, aliases?: object}} [ctx.links] the user's links (anatomy overrides)
 * @param {string} [ctx.runAt] the instant written as the stamp's `at` (else `asOf` at midnight UTC, else null)
 * @param {string} [ctx.asOf]
 * @returns {ValidationResult}
 * @throws {EngineError} INPUT_INVALID: a context without a known mode, profile, rules, database, taxonomy or
 *   resolution, or with a `written` or `held` of the wrong shape; a plan without its sessions and tracks; a profile
 *   whose experience, schedule, cap, exercise count or injuries list cannot be read; an unknown equipment item, injury
 *   region, muscle or neglected group in the profile. RULES_INVALID: a rules file whose `rest.grid` holds no usable value.
 *   NON_FINITE_NUMBER: a passing prescription holding a non-finite number, which has no content hash for the stamp.
 *   Problems in the plan itself are findings.
 */
export function validatePlan(plan, ctx) {
  const V = contextOf(plan, ctx);
  const sink = findingSink();
  checkDerivedFields(V, sink);
  checkTrainingDays(V, sink);
  checkFreeAccount(V, sink);
  checkPlanName(V, sink);
  checkSlotKeys(V, sink);
  for (const s of V.active) {
    checkRoutineTitle(V, s, sink);
    for (const x of s.items) checkSlot(V, s, x, sink);
    checkSupersets(V, s, sink);
    checkSessionTime(V, s, sink);
    checkSetTotal(V, s, sink);
    checkExerciseCount(V, s, sink);
    checkOrder(V, s, sink);
  }
  for (const t of V.checkedTracks) checkTrack(V, t, sink);
  checkVolume(V, sink);
  checkMustIncludes(V, sink);
  checkNotes(V, sink);
  checkPhrasebook(V, sink);
  return resultOf(V, ctx, sink);
}

/**
 * The inputs hash of the stamp (DESIGN.md 4.12, section 9 "Stamp"): `contentHash` of the profile, the rules and
 * database hashes, the taxonomy version, the phrasebook hash and `isPro`. The resolution of the plan's own templates
 * is not part of the hash, because this signature receives no plan; `stampMatches` checks it slot by slot against the
 * current resolution (and, for a slot outside the database, the synced catalog) instead, so a re-synced catalog
 * invalidates a stamp only through a template of the plan, never through one a SWAP line names.
 * @param {object} ctx the validator's context (missing parts hash as null)
 * @returns {string} `sha256:<hex>`
 */
export function inputsHash(ctx) {
  const c = isObject(ctx) ? ctx : {};
  return contentHash({
    profile: isObject(c.profile) ? c.profile : null,
    rulesHash: typeof c.rules?.hash === 'string' ? c.rules.hash : null,
    databaseHash: typeof c.db?.hash === 'string' ? c.db.hash : null,
    taxonomyVersion: typeof c.taxonomy?.taxonomyVersion === 'string' ? c.taxonomy.taxonomyVersion : null,
    phrasebookHash: phrasebookHash(c.phrasebook),
    isPro: typeof c.account?.isPro === 'boolean' ? c.account.isPro : null,
  });
}

/**
 * The stamp's checked fields for a prescription (DESIGN.md 4.12): its content hash, `inputsHash(ctx)` and the
 * validator, rules and database versions. A passing `validatePlan` adds `passed: true` and `at`.
 * @param {object} prescription the Prescription (a DraftPlan or Plan is read through its `prescription`)
 * @param {object} ctx the validator's context
 * @returns {StampFields}
 */
export function stampFor(prescription, ctx) {
  const p = isObject(prescription) && isObject(prescription.prescription) ? prescription.prescription : prescription;
  return {
    planSha256: contentHash(p),
    inputsSha256: inputsHash(ctx),
    validatorVersion: VALIDATOR_VERSION,
    rulesVersion: typeof ctx?.rules?.version === 'string' ? ctx.rules.version : null,
    databaseVersion: typeof ctx?.db?.version === 'string' ? ctx.db.version : null,
  };
}

/**
 * Whether a plan's stamp still holds (DESIGN.md 4.12, section 9): a passing stamp whose `planSha256` is the hash of
 * the plan's prescription and whose `inputsSha256` is `inputsHash(ctx)` of the current profile, rules, database,
 * taxonomy, phrasebook and account, while every slot of an active session still resolves, in the current resolution,
 * to the template it holds (status available, or available_unverified in local-only mode; a consented custom
 * exercise's `custom:<entryId>` placeholder while its resolution is unavailable `not_found`, 4.11 `buildPool`), and
 * every slot outside the database still has its template, with the slot's type, in the synced catalog (C1).
 * @param {object} plan the Plan (6c): `prescription` and `validation`
 * @param {object} ctx the validator's context with the current inputs (`catalog` for a slot outside the database)
 * @returns {boolean} false for a plan without a stamp, or any mismatch
 */
export function stampMatches(plan, ctx) {
  if (!isObject(plan) || !isObject(plan.validation) || plan.validation.passed !== true) return false;
  const prescription = plan.prescription;
  if (!isObject(prescription) || !Array.isArray(prescription.sessions)) return false;
  let planHash;
  let inputs;
  try {
    planHash = contentHash(prescription);
    inputs = inputsHash(ctx);
  } catch (error) {
    if (error instanceof EngineError) return false;
    throw error;
  }
  if (plan.validation.planSha256 !== planHash || plan.validation.inputsSha256 !== inputs) return false;
  const entries = isObject(ctx?.resolution?.entries) ? ctx.resolution.entries : null;
  const catalog = new Map(listOf(ctx?.catalog?.templates).filter((t) => isObject(t) && typeof t.id === 'string').map((t) => [t.id, t]));
  let ix = null;
  for (const session of prescription.sessions) {
    if (!isObject(session) || session.status === 'retired') continue;
    for (const slot of listOf(session.slots)) {
      if (!isObject(slot)) continue;
      if (slot.entryId !== null && slot.entryId !== undefined) {
        const res = entries === null || typeof slot.entryId !== 'string' ? null : entries[slot.entryId];
        const resolved = resolvedTemplateId(ctx?.profile, entryIn(ctx?.db, slot.entryId), res);
        if (resolved === null || resolved !== slot.templateId) return false;
        continue;
      }
      const template = catalog.get(slot.templateId);
      ix ??= indexTaxonomy(ctx?.taxonomy);
      if (template === undefined || normType(template.type, ix) !== normType(slot.templateType, ix)) return false;
    }
  }
  return true;
}

/**
 * C8's band for every checked major muscle (DESIGN.md 4.12, section 9 C8), in sets a week: `floor = round(2 × lo ×
 * bandFloorMultiplier[tier] × f) / 2` (`f` the medical floor factor for a medical conservative reason, else 1) and
 * `ceiling = round(2 × hi) / 2`, from the band of the band level (8.12: the returning level, or the medical one); the
 * same numbers `validatePlan` checks, so the plan file's Markdown twin and recalculation never compute the band
 * themselves. The checked majors leave out the excluded and opted-out muscles and, when `ctx.db` and
 * `ctx.resolution` are given, the muscles the pool excuses (C7); without them the excused muscles keep a band.
 * @param {object} profile the Profile (6c)
 * @param {{rules: Rules, taxonomy: object, db?: object, resolution?: object}} ctx
 * @returns {Record<string, {floor: number, ceiling: number, level: string}>} by muscle id, in code-unit order
 * @throws {EngineError} INPUT_INVALID: without the profile, the rules or the taxonomy, a confirmed experience with no
 *   band, or an unknown muscle or neglected group in the profile
 */
export function volumeBands(profile, ctx) {
  if (!isObject(profile)) invalid('volumeBands needs the profile.');
  const R = ctx?.rules;
  if (!isObject(R) || typeof R.get !== 'function') invalid('volumeBands needs the Rules object of the rules file.');
  if (!isObject(ctx.taxonomy)) invalid('volumeBands needs the taxonomy.');
  const ix = indexTaxonomy(ctx.taxonomy);
  const pool = isObject(ctx.db) && isObject(ctx.resolution?.entries)
    ? analysePool({ profile, db: databaseOf(ctx.db), rules: R, taxonomy: ctx.taxonomy, resolution: ctx.resolution })
    : null;
  const band = bandOf(profile, R, (pool?.flags ?? deriveProfileFlags(profile)).conservative.reasons);
  const out = {};
  for (const m of checkedMuscles(profile, pool, ctx.taxonomy)) {
    const { floor, ceiling } = bandHalves(band, ix, m);
    out[m] = { floor: floor / 2, ceiling: ceiling / 2, level: band.level };
  }
  return out;
}

/**
 * Whether one accepted decision relaxes a `decision` finding (DESIGN.md section 9): the same code, an equal scope
 * (canonical JSON, every key) and, for a finding that measures how far the plan is from its rule, an amount at most
 * the one the decision recorded as its `value` when the user took it, so a deeper shortfall, a larger excess or a
 * longer session is a new decision the user is asked about again rather than one an old answer silently covers:
 * - C8 `VOLUME_BELOW_FLOOR`: the weekly sets under the floor (`floor - sets`), so a lower count or a higher floor (a
 *   band level that rises, as at `RETURN_TO_LEVEL`) asks again; `VOLUME_ABOVE_CEILING`: the weekly sets over the
 *   ceiling (`sets - ceiling`), so a higher count or a lower ceiling (a conservative or medical band) asks again. A
 *   decision recorded without a `value` (as before amounts were recorded) still relaxes the finding by code and scope.
 * - C5 `CAP_TOO_SHORT`: the session's estimate (`estimatedSec`), relaxed only while it stays within the cap itself
 *   (`capMin` minutes: `sessionCapMin`, or the accepted `CAP_OVERRIDE`'s value). The margin `budgetSec` keeps below
 *   the cap is the planner's allowance for error in its own estimate (BRIEF §6), which the user may give up for an
 *   edit of their own (§9: deliberate edits are the user's intent); the cap is the user's hard constraint (§1), which
 *   only a longer accepted cap moves. Without a `value` an accepted `CAP_TOO_SHORT` relaxes nothing.
 * Every other code relaxes its finding by code and scope alone. A `block`, `tradeoff` or `info` finding is never
 * relaxed. The generator's findings carry the same codes, scopes and params: it must read its acceptances through this
 * function too, or a plan it calls ok fails here (`assembleDraft`'s GENERATOR_SELF_CHECK) once a decision records an
 * amount.
 * @param {{code: string, scope?: object, value?: number}} decision an item of `profile.acceptedDecisions`
 * @param {{code: string, severity: string, scope: object, params?: object}} finding
 * @returns {boolean}
 */
export function decisionCovers(decision, finding) {
  if (!isObject(decision) || !isObject(finding) || finding.severity !== 'decision') return false;
  if (decision.code !== finding.code || canonicalJson(decision.scope ?? {}) !== canonicalJson(finding.scope ?? {})) return false;
  const spec = AMOUNTS[finding.code];
  if (spec === undefined) return true;
  const amount = amountOf(finding);
  if (amount === null) return false;
  if (!isFiniteNumber(decision.value)) return spec.withoutValue;
  return amount <= decision.value + TOLERANCE;
}

/**
 * The accepted decision to record when the user takes a `decision` finding as it is (DESIGN.md section 9; "Accept
 * this" at build, "Keep my change" at recalculation, `KEEP_AS_IS`, an option that relies on it): `{code, scope,
 * choice, value?, at}` with the finding's code and whole scope and, for a finding that measures an amount (see
 * `decisionCovers`), that amount as `value`, so the record relaxes exactly this finding and nothing deeper. Null when no
 * accepted decision can relax the finding: a block, trade-off or info finding, or `CAP_TOO_SHORT` past the cap itself,
 * which only a longer accepted cap (`CAP_OVERRIDE`) or a shorter session resolves.
 * @param {{code: string, severity: string, scope: object, params?: object}} finding a validator finding (the
 *   generator's has the same shape)
 * @param {{choice: string, at: string}} x the choice recorded (`accept`, `keep`) and the day it was taken (YYYY-MM-DD)
 * @returns {{code: string, scope: object, choice: string, value?: number, at: string} | null}
 * @throws {EngineError} INPUT_INVALID for a finding without a code or scope, an empty choice or a day not in
 *   YYYY-MM-DD form
 */
export function decisionFor(finding, x) {
  if (!isObject(finding) || typeof finding.code !== 'string' || !isObject(finding.scope)) invalid('decisionFor needs a finding with its code and scope.');
  if (typeof x?.choice !== 'string' || x.choice === '') invalid(`An accepted decision records the option chosen, not ${describe(x?.choice)}.`);
  if (typeof x.at !== 'string' || !DATE.test(x.at)) invalid(`An accepted decision records the day it was taken (YYYY-MM-DD), not ${describe(x.at)}.`);
  if (finding.severity !== 'decision') return null;
  const amount = AMOUNTS[finding.code] === undefined ? undefined : amountOf(finding);
  if (amount === null) return null;
  return { code: finding.code, scope: structuredClone(finding.scope), choice: x.choice, ...(amount === undefined ? {} : { value: amount }), at: x.at };
}

// The amount of a finding with one (AMOUNTS): a finite number, or null when no decision relaxes it, also when its
// params cannot give the amount (failing closed).
function amountOf(finding) {
  const spec = AMOUNTS[finding.code];
  const params = isObject(finding.params) ? finding.params : {};
  if (!spec.params.every((k) => isFiniteNumber(params[k]))) return null;
  const amount = spec.amount(params);
  return isFiniteNumber(amount) ? amount : null;
}

// ---------------------------------------------------------------------------------------------------------------
// The SWAP line's swaps (DESIGN.md 10.1, 10.6; D-088), shared by every note step and C14 so that they render, record
// and check the same line

/**
 * The swaps a slot's SWAP line names, as every note step passes them to `renderExerciseNote` (`ctx.swaps`; DESIGN.md
 * 10.1, BRIEF §8 "SWAP: <option 1> / <joint-friendly option 2>", D-088): select.mjs `noteSwapOptions`' option 1, for
 * a busy or missing station, and the joint-friendly option 2, the only swap for pain, each `{entryId, title}` with the
 * name the line gives it. Option 1 is marked `gentle` when it too is no harsher than the entry (`isNoHarsher`), so the
 * line reads "A / B" (either serves for pain); otherwise the line marks option 2 ("A / gentler: B") or says "none
 * gentler; if pain says stop, skip it today.". A transient slot (entry null, 8.11) has no joint profile to compare: its
 * candidates are taken as they come, as before, and its option 1 is named unmarked. The build's `assembleDraft`,
 * `plan-preview`, `recalc-preview` and C14 all take the line's swaps from here.
 * @param {object | null} entry the slot's database entry, null for a transient slot
 * @param {{selfId: string | null, alternatives: string[], sessionEntryIds: Iterable<string>, inPool: (id: string)
 *   => boolean, db: {entries: Map<string, object>}}} x as `noteSwapOptions`
 * @param {(id: string) => string} title the name the line gives an entry (the live Hevy title, else the resolved one)
 * @returns {{first: {entryId: string, title: string, gentle: boolean} | null, second: {entryId: string, title: string}
 *   | null}}
 */
export function noteSwapsFor(entry, x, title) {
  const { first, second } = noteSwapOptions(entry, x);
  const entries = x.db?.entries;
  return {
    first: first === null ? null : { entryId: first, title: title(first), gentle: !isObject(entry) || isNoHarsher(entries?.get(first), entry) },
    second: second === null ? null : { entryId: second, title: title(second) },
  };
}

/**
 * The ids a rendered SWAP line names, in the order it names them (DESIGN.md 10.6 `generatedInputs.swapIds`): of the
 * swaps the note step gave the renderer, a list (`noteSwapIds`) or D-088's options (`noteSwapsFor`), each whose name
 * the line holds (the phrasebook's `name.<entryId>`, else its title); option 1 only when its name differs from
 * option 2's, since the renderer names one exercise given as both options once, as option 2. A name the character
 * rules kept off the line is not recorded, so C14 never holds the line to a swap it does not name.
 * @param {string | null | undefined} line the SWAP line as rendered
 * @param {(string | {entryId: string, title: string})[] | {first: object | null, second: object | null}} swaps
 * @param {object | null} phrasebook the plan's phrasebook (null for English)
 * @returns {string[]}
 */
export function namedSwapIds(line, swaps, phrasebook) {
  if (typeof line !== 'string') return [];
  const names = (swap) => {
    if (!isObject(swap) || typeof swap.entryId !== 'string') return [];
    const own = phrasebook?.phrases?.[phraseKey.name(swap.entryId)];
    return [own, swap.title].filter((n) => typeof n === 'string').map(lineText).filter((n) => n !== '');
  };
  const onLine = (swap) => names(swap).some((n) => line.includes(n));
  const out = [];
  if (isObject(swaps) && !Array.isArray(swaps)) {
    const { first, second } = swaps;
    const same = isObject(first) && isObject(second) && (first.entryId === second.entryId || names(first).some((n) => names(second).includes(n)));
    if (!same && onLine(first)) out.push(first.entryId);
    if (onLine(second) && !out.includes(second.entryId)) out.push(second.entryId);
    return out;
  }
  for (const swap of listOf(swaps)) {
    if (out.length === 2) break;
    if (onLine(swap) && !out.includes(swap.entryId)) out.push(swap.entryId);
  }
  return out;
}

/**
 * The names a SWAP line offers a lifter in pain (DESIGN.md 10.1, 10.6; D-088), read from the line as it was written,
 * since the line itself tells the lifter which option pain takes: none when it ends in `swap.noneGentler` ("A / none
 * gentler; if pain says stop, skip it today.": option 1 only, and pain skips the exercise); only the last name when
 * it marks that one with `swap.gentler` ("A / gentler: B": option 1 may load a joint more); otherwise every name it
 * records (D-038's list, an option 1 no harsher than the entry "A / B", option 2 alone "B"). A phrase is recognised in
 * the phrasebook's text or the English one; a line whose marker matches neither (the phrase translated again since)
 * is read the strict way, every name a pain route, so the worst it costs is rendering the line again.
 * @param {string | null | undefined} line the SWAP line
 * @param {string[]} swapIds the ids it names, in line order (`namedSwapIds`, `generatedInputs.swapIds`)
 * @param {object | null} phrasebook the plan's phrasebook (null for English)
 * @returns {string[]}
 */
export function swapPainRoutes(line, swapIds, phrasebook) {
  const ids = listOf(swapIds).filter((id) => typeof id === 'string');
  if (typeof line !== 'string' || ids.length === 0) return ids;
  const text = lineText(line);
  const texts = (key) => [...new Set([EN.phrases[key], phrasebook?.phrases?.[key]].filter((t) => typeof t === 'string').map(lineText).filter((t) => t !== ''))];
  if (texts('swap.noneGentler').some((t) => text.endsWith(`${SWAP_SEPARATOR}${t}`))) return [];
  if (ids.length >= 2 && texts('swap.gentler').some((t) => marksLastName(text, t))) return [ids[ids.length - 1]];
  return ids;
}

/**
 * C14's test of a carried-over SWAP line (DESIGN.md 10.6, D-088), which `recalc-preview`'s note step applies too: every
 * name it records still passes the pool and is not one the database ranks only as harder than a database slot's entry
 * (select.mjs `isHarderSwap`, the test the note step names its swaps by: the entry lists it only as `harder`, or, one
 * it does not list, a chain of such rankings leads to it; D-071, Stage 7 P7-S7-05), and every name it offers for pain
 * (`swapPainRoutes`: option 2, every name of a D-038 list) is still no harsher than a database slot's entry; option 1
 * of a line that marks option 2 or says "none gentler" may load a joint more, so a line that names a harsher option 1
 * for a busy station stays. A transient slot has no joint profile, so its names need the pool only.
 * @param {string} line the stored SWAP line
 * @param {string[]} swapIds its recorded ids (`generatedInputs.swapIds`)
 * @param {{entry: object | null, inPool: (id: string) => boolean, db: {entries: Map<string, object>}, phrasebook:
 *   object | null}} x
 * @returns {boolean}
 */
export function carriedSwapSafe(line, swapIds, x) {
  const ids = listOf(swapIds);
  if (!ids.every((id) => typeof id === 'string' && x.inPool(id))) return false;
  if (!isObject(x.entry)) return true;
  if (ids.some((id) => isHarderSwap(id, x.entry, x.db?.entries))) return false;
  return swapPainRoutes(line, ids, x.phrasebook).every((id) => isNoHarsher(x.db.entries.get(id), x.entry));
}

// Whether a SWAP line ends in `swap.gentler` filled with a name after the separator: the template's text before and
// after `{name}` around a non-empty name. A translation that is `{name}` alone marks nothing.
function marksLastName(text, template) {
  const at = template.indexOf('{name}');
  if (at < 0) return false;
  const prefix = template.slice(0, at);
  const suffix = template.slice(at + '{name}'.length);
  if (prefix.trim() === '' && suffix.trim() === '') return false;
  const before = `${SWAP_SEPARATOR}${prefix}`;
  const start = text.lastIndexOf(before);
  return start > 0 && text.endsWith(suffix) && text.length - suffix.length > start + before.length;
}

// ---------------------------------------------------------------------------------------------------------------
// Context

function contextOf(plan, ctx) {
  if (!isObject(ctx)) invalid('validatePlan needs its context: {profile, db, rules, taxonomy, resolution, phrasebook, mode, ...}.');
  if (!MODES.has(ctx.mode)) invalid(`The validator runs in mode "build", "recalc" or "rollback", not ${describe(ctx.mode)}.`);
  const prescription = isObject(plan) && isObject(plan.prescription) ? plan.prescription : plan;
  if (!isObject(prescription) || !Array.isArray(prescription.sessions) || !isObject(prescription.tracks)) {
    invalid('The plan to validate needs its prescription: a list of sessions and the tracks record.');
  }
  const { profile, rules: R, taxonomy, resolution } = ctx;
  if (!isObject(profile)) invalid('The validator needs the profile the plan is checked against.');
  if (!isObject(R) || typeof R.get !== 'function') invalid('The validator needs the Rules object of the rules file.');
  if (!isObject(taxonomy)) invalid('The validator needs the taxonomy.');
  if (!isObject(resolution) || !isObject(resolution.entries)) invalid('The validator needs the catalog resolution of the database entries.');
  const db = databaseOf(ctx.db);
  const ix = indexTaxonomy(taxonomy);
  const experience = profile.experience?.confirmed;
  if (!Number.isInteger(profile.schedule?.days) || profile.schedule.days < 1) invalid('The profile needs its training days, a whole number of 1 or more.');
  if (!isFiniteNumber(profile.sessionCapMin) || profile.sessionCapMin <= 0) invalid('The profile needs its session cap in minutes.');
  if (!Array.isArray(profile.injuries)) invalid('The profile needs its injuries list (empty when none is reported); a missing one is never read as no reported injury.');
  const N = profile.exercisesPerSession;
  if (!(N === 'auto' || (Number.isInteger(N) && N >= 1))) invalid('The profile\'s exercise count must be "auto" or a whole number of 1 or more.');
  const written = writtenOf(ctx.written);
  const held = heldOf(ctx.held);

  const pool = analysePool({ profile, db, rules: R, taxonomy, resolution });
  const flags = pool.flags ?? deriveProfileFlags(profile);
  const reasons = flags.conservative.reasons;
  const band = bandOf(profile, R, reasons);

  const decisions = listOf(profile.acceptedDecisions).filter(isObject);
  const accepts = (finding) => decisions.some((d) => decisionCovers(d, finding));
  const override = decisions.find((d) => d.code === 'CAP_OVERRIDE' && canonicalJson(d.scope ?? {}) === '{}' && isFiniteNumber(d.value) && d.value > 0);
  const capMin = override ? override.value : profile.sessionCapMin;

  const sessions = prescription.sessions.map((session, index) => sessionOf(session, index, prescription, db));
  const active = sessions.filter((s) => s.session.status !== 'retired');
  const overlays = isObject(prescription.overlays) ? Object.values(prescription.overlays) : [];
  const phrasebook = isObject(ctx.phrasebook) ? ctx.phrasebook : null;
  const bodyweightKg = isFiniteNumber(profile.bodyweight?.kg) && profile.bodyweight.kg > 0 ? profile.bodyweight.kg : null;

  const V = {
    mode: ctx.mode,
    plan,
    prescription,
    profile,
    R,
    db,
    taxonomy,
    ix,
    resolution,
    pool,
    flags,
    level: experience,
    beginner: experience === 'beginner',
    conservative: flags.conservative.value === true,
    healthLimited: flags.health.flag === true || reasons.includes('minor'),
    medical: band.medical,
    band,
    bandLevel: band.level,
    accepts,
    capMin,
    sessions,
    active,
    overlays,
    phrasebook,
    bodyweightKg,
    isPro: typeof ctx.account?.isPro === 'boolean' ? ctx.account.isPro : null,
    retiredCount: Number.isInteger(ctx.retiredCount) && ctx.retiredCount >= 0 ? ctx.retiredCount : 0,
    pushed: isObject(ctx.pushed) ? ctx.pushed : {},
    userOwned: isObject(ctx.userOwned) ? ctx.userOwned : {},
    written,
    held,
    adoptedTitles: adoptedTitlesOf(plan),
    refreshNotes: ctx.refreshNotes === true,
    catalog: isObject(ctx.catalog) ? ctx.catalog : null,
    links: isObject(ctx.links) ? ctx.links : null,
    noteVersion: noteVersionOf(plan, ctx),
    instructions: instructionsOf(plan),
    text: textRules(R),
    fullBodyPlan: active.length > 0 && active.every((s) => s.session.kind === 'FB'),
    nonTraining: new Set(listOf(taxonomy.hevy?.nonTrainingTemplates)),
    markersCache: null,
    notePhrasebook: phrasebook,
    tracks: new Map(),
    checkedTracks: [],
  };
  V.notePhrasebook = phrasebookForNotes(V);
  indexTracks(V);
  return V;
}

// 10.7 and 4.18 `dropped`: after a later report a stored phrase that names a reported region its source does not
// concern is dropped, and so, while a phrasebook in another language than English lacks a reported region's label, is
// every stored phrase whose source does not concern that region, so the notes that used them are rendered again in
// English (in build mode the phrasebook was checked when supplied, and C14 checks it again below). Both rules need a
// reported region.
function phrasebookForNotes(V) {
  const pb = V.phrasebook;
  if (V.mode === 'build' || !isObject(pb?.phrases) || V.pool.injuries.length === 0) return pb;
  const requests = phrasesNeeded({ prescription: V.prescription, profile: V.profile }, V.db, null);
  return withDroppedPhrases(pb, requests, { markers: personalMarkers(V.profile, V.taxonomy, pb, V.db) });
}

function databaseOf(db) {
  if (!isObject(db)) invalid('The validator needs the exercise database.');
  if (db.entries instanceof Map) return db;
  if (Array.isArray(db.entries)) {
    const entries = new Map(db.entries.filter((e) => isObject(e) && typeof e.id === 'string').map((e) => [e.id, e]));
    return { ...db, entries };
  }
  return invalid('The exercise database needs its entries (a Map or a list).');
}

function sessionOf(session, index, prescription, db) {
  if (!isObject(session) || typeof session.key !== 'string' || !Array.isArray(session.slots)) {
    invalid(`Session ${index + 1} of the plan needs a key and its list of slots.`);
  }
  const items = session.slots.map((slot, i) => {
    if (!isObject(slot)) invalid(`Slot ${i + 1} of session ${session.key} is not an object.`);
    const entry = typeof slot.entryId === 'string' ? (db.entries.get(slot.entryId) ?? null) : null;
    const track = typeof slot.trackId === 'string' && Object.hasOwn(prescription.tracks, slot.trackId) ? prescription.tracks[slot.trackId] : null;
    return { slot, key: slot.key, index: i, entry, track, managed: slot.managed !== false };
  });
  return { session, key: session.key, index, kind: session.kind, items };
}

function indexTracks(V) {
  for (const s of V.active) {
    for (const x of s.items) {
      const id = x.slot.trackId;
      if (!usableTrack(x.track) || V.tracks.has(id)) continue;
      const anatomy = anatomyOf(V, x.entry, x.slot.templateId);
      V.tracks.set(id, { trackId: id, track: x.track, entry: x.entry, anatomy, rendered: renderedOf(V, x.track, x.entry), slots: [], managed: false });
    }
  }
  for (const s of V.active) {
    for (const x of s.items) {
      const t = V.tracks.get(x.slot.trackId);
      if (t === undefined || !usableTrack(x.track)) continue;
      t.slots.push({ session: s, item: x });
      if (x.managed) t.managed = true;
    }
  }
  V.checkedTracks = [...V.tracks.values()].filter((t) => t.managed).sort((a, b) => byCodeUnits(a.trackId, b.trackId));
}

function usableTrack(track) {
  return isObject(track) && isObject(track.rx) && isObject(track.base);
}

// 8.11: a slot outside the database takes its movement pattern and primary muscles from the user's confirmed anatomy
// override, which sets its rep class (C18, C23) and rest class (C16); null when it has none.
function anatomyOf(V, entry, templateId) {
  if (entry !== null && entry !== undefined) return entry;
  const override = typeof templateId === 'string' ? V.links?.overrides?.[templateId] : undefined;
  if (!isObject(override) || typeof override.pattern !== 'string') return null;
  return { movementPattern: override.pattern, muscles: { primary: listOf(override.primary) } };
}

function renderedOf(V, track, entry) {
  try {
    return { rx: renderTrack(track, V.overlays, V.R, { entry, bodyweightC: bodyweightC(V, track.unit) }), error: null };
  } catch (error) {
    if (error instanceof EngineError || error instanceof TypeError || error instanceof RangeError) return { rx: null, error: messageOf(error) };
    throw error;
  }
}

function bodyweightC(V, unit) {
  if (V.bodyweightKg === null || !UNITS.has(unit)) return null;
  return kgToC(V.bodyweightKg, unit, V.R);
}

function noteVersionOf(plan, ctx) {
  if (Number.isInteger(ctx.noteVersion) && ctx.noteVersion >= 1) return ctx.noteVersion;
  const header = isObject(plan) ? plan.header : null;
  return Number.isInteger(header?.noteVersion) && header.noteVersion >= 1 ? header.noteVersion : 1;
}

function instructionsOf(plan) {
  const out = new Map();
  const loads = isObject(plan) && isObject(plan.draft) ? listOf(plan.draft.loads) : [];
  for (const load of loads) {
    if (isObject(load) && typeof load.slot === 'string' && isObject(load.instruction)) out.set(load.slot, load.instruction);
  }
  return out;
}

// 4.12 `written`: the merge's NoteWritten by session, then by slot (a Map or a record at each level); null when absent.
function writtenOf(written) {
  if (written === undefined || written === null) return null;
  if (written instanceof Map) return written;
  if (isObject(written)) return new Map(Object.entries(written));
  return invalid('The validator\'s written must map each session key to the measures of its managed notes.');
}

function heldOf(held) {
  if (held === undefined || held === null) return new Set();
  if (!Array.isArray(held) || !held.every((key) => typeof key === 'string')) invalid('The validator\'s held must be a list of session keys.');
  return new Set(held);
}

function measureOf(sessionWritten, slotKey) {
  if (sessionWritten instanceof Map) return sessionWritten.get(slotKey);
  return isObject(sessionWritten) && Object.hasOwn(sessionWritten, slotKey) ? sessionWritten[slotKey] : undefined;
}

// C22: the routine titles this version adopts from the app ([SYN 2.4] E1), by session: its ADOPTED_EDIT changelog
// items with reason APP_RENAME, read from a Plan's changelog.
function adoptedTitlesOf(plan) {
  const out = new Map();
  for (const item of isObject(plan) ? listOf(plan.changelog) : []) {
    if (!isObject(item) || item.kind !== 'ADOPTED_EDIT' || item.reason?.code !== APP_RENAME) continue;
    const key = item.scope?.session;
    if (typeof key !== 'string' || typeof item.to !== 'string') continue;
    if (!out.has(key)) out.set(key, new Set());
    out.get(key).add(item.to);
  }
  return out;
}

// C8's band (8.12): the returning band level, or the medical one, whose floor is scaled by the medical floor factor.
function bandOf(profile, R, reasons) {
  const bands = R.get('volume.bands');
  const experience = profile.experience?.confirmed;
  if (typeof experience !== 'string' || !isObject(bands) || !Array.isArray(bands[experience])) {
    invalid(`The profile's confirmed experience ${describe(experience)} has no volume band in the rules file.`);
  }
  const medical = isMedical(reasons);
  let level = profile.experience?.returning === true ? R.get('volume.returningBandLevel') : experience;
  if (medical) level = R.get('volume.conservative').medicalBandLevel;
  const range = bands[level];
  if (!Array.isArray(range) || range.length !== 2 || !range.every(isFiniteNumber)) invalid(`The band level ${describe(level)} has no volume band in the rules file.`);
  return {
    level,
    lo: range[0],
    hi: range[1],
    multiplier: R.get('volume.bandFloorMultiplier'),
    factor: medical ? R.get('volume.conservative').medicalFloorFactor : 1,
    medical,
  };
}

// The band of one muscle in half-sets a week.
function bandHalves(band, ix, muscle) {
  const tier = ix.muscles.get(muscle)?.volumeTier ?? 'large';
  return { floor: Math.round(2 * band.lo * (band.multiplier?.[tier] ?? 1) * band.factor), ceiling: Math.round(2 * band.hi) };
}

// C1 and stampMatches: the template an entry's slot holds, or null when the entry resolves to none. A consented
// custom exercise whose template does not exist yet (`unavailable`, `not_found`, an entry with a custom title) holds
// `custom:<entryId>` until apply creates it (4.11 `buildPool`, 4.14); local-only mode never reports `not_found`.
function resolvedTemplateId(profile, entry, res) {
  if (!isObject(res)) return null;
  if (AVAILABLE.has(res.status)) return typeof res.templateId === 'string' ? res.templateId : null;
  return consentedCustom(profile, entry, res) ? `${CUSTOM_TEMPLATE_PREFIX}${entry.id}` : null;
}

function consentedCustom(profile, entry, res) {
  return isObject(entry) && typeof entry.id === 'string' && entry.hevy?.status === 'unresolved' && res.status === 'unavailable'
    && res.reason === 'not_found' && listOf(profile?.consents?.customExercises).includes(entry.id);
}

function entryIn(db, id) {
  if (!isObject(db) || typeof id !== 'string') return null;
  if (db.entries instanceof Map) return db.entries.get(id) ?? null;
  return listOf(db.entries).find((e) => isObject(e) && e.id === id) ?? null;
}

function markersOf(V) {
  if (V.markersCache === null) V.markersCache = personalMarkers(V.profile, V.taxonomy, V.phrasebook, V.db);
  return V.markersCache;
}

// ---------------------------------------------------------------------------------------------------------------
// Findings

function findingSink() {
  const list = [];
  const messages = new Map();
  return {
    list,
    messages,
    add(code, severity, scope, params, message) {
      const id = `${code}|${canonicalJson(scope)}`;
      if (messages.has(id)) return;
      list.push({ code, severity, scope, params: jsonSafe(params), accepted: false });
      messages.set(id, message);
    },
  };
}

function resultOf(V, ctx, sink) {
  const findings = sink.list.sort(compareFindings);
  for (const f of findings) f.accepted = f.severity === 'decision' && V.accepts(f);
  const blocking = findings
    .filter((f) => (f.severity === 'block' && !ROUTINE_WRITE_ONLY.has(f.code)) || (f.severity === 'decision' && !f.accepted))
    .map((f) => `${blockingKey(f)}: ${sink.messages.get(`${f.code}|${canonicalJson(f.scope)}`)}`);
  const passed = blocking.length === 0;
  const stamp = passed ? { ...stampFor(V.prescription, ctx), passed: true, at: stampTime(ctx) } : null;
  return { passed, findings, blocking, stamp };
}

function stampTime(ctx) {
  if (typeof ctx.runAt === 'string' && ctx.runAt !== '') return ctx.runAt;
  if (typeof ctx.asOf === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(ctx.asOf)) return `${ctx.asOf}T00:00:00Z`;
  return null;
}

function blockingKey(f) {
  const parts = SCOPE_ORDER.filter((k) => f.scope[k] !== undefined).map((k) => (Array.isArray(f.scope[k]) ? f.scope[k].join('+') : String(f.scope[k])));
  return parts.length > 0 ? `${f.code}:${parts.join(':')}` : f.code;
}

function compareFindings(a, b) {
  return (SEVERITY_RANK[a.severity] ?? 9) - (SEVERITY_RANK[b.severity] ?? 9) || byCodeUnits(a.code, b.code) || byCodeUnits(canonicalJson(a.scope), canonicalJson(b.scope));
}

// ---------------------------------------------------------------------------------------------------------------
// C27 derived profile fields, C25 training days, C20 free account

function checkDerivedFields(V, sink) {
  const derived = deriveProfileFlags(V.profile);
  const stored = isObject(V.profile.conservative) ? V.profile.conservative : {};
  const fields = [];
  const sameReasons = canonicalJson([...listOf(stored.reasons)].sort()) === canonicalJson([...derived.conservative.reasons].sort());
  if (stored.value !== derived.conservative.value || !sameReasons) fields.push('conservative');
  if (V.profile.health?.flag !== derived.health.flag) fields.push('health.flag');
  if (V.profile.health?.clearance !== derived.health.clearance) fields.push('health.clearance');
  if (fields.length > 0) {
    sink.add('CONSERVATIVE_MISMATCH', 'block', {}, { fields, derived }, `the profile's stored ${fields.join(', ')} differ from what its answers give (${derivedText(derived)}); derived fields are set by the engine, so the plan is checked against the answers.`);
  }
}

function derivedText(derived) {
  const reasons = derived.conservative.reasons.length > 0 ? derived.conservative.reasons.join(', ') : 'none';
  return `conservative reasons ${reasons}, health flag ${derived.health.flag}, clearance ${derived.health.clearance}`;
}

function checkTrainingDays(V, sink) {
  const days = V.profile.schedule.days;
  if (V.active.length > days) {
    sink.add('SESSIONS_EXCEED_DAYS', 'block', {}, { sessions: V.active.length, days }, `the plan has ${V.active.length} active sessions but the schedule has ${days} training days; each session runs once a week.`);
  }
  if (V.profile.planType === 'custom') {
    const custom = listOf(V.profile.customSessions).length;
    if (custom > days) {
      sink.add('CUSTOM_SESSIONS_EXCEED_DAYS', 'block', {}, { sessions: custom, days }, `the custom layout has ${custom} sessions but the schedule has ${days} training days.`);
    }
  }
}

function checkFreeAccount(V, sink) {
  if (V.isPro !== false) return;
  const routines = V.active.length + V.retiredCount;
  if (routines > FREE_ROUTINE_LIMIT) {
    sink.add('FREE_ACCOUNT_LIMIT', 'block', {}, { routines, planRoutines: V.active.length, otherRoutines: V.retiredCount, limit: FREE_ROUTINE_LIMIT }, `a free Hevy account holds at most ${FREE_ROUTINE_LIMIT} routines; this plan's ${V.active.length} plus the ${V.retiredCount} already in the account make ${routines}.`);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// C14 and C22: the plan name, folder and routine titles

function checkPlanName(V, sink) {
  if (V.mode !== 'build') return;
  const name = V.profile.planName;
  if (typeof name !== 'string' || name.trim() === '') {
    sink.add('FOLDER_TITLE', 'block', {}, { length: 0, max: TITLE_MAX_CHARS }, 'the plan has no name, which the routine folder needs as its title.');
    return;
  }
  if (name.length > TITLE_MAX_CHARS) {
    sink.add('FOLDER_TITLE', 'block', {}, { length: name.length, max: TITLE_MAX_CHARS }, `the plan name, the folder title, has ${name.length} characters; titles hold at most ${TITLE_MAX_CHARS}.`);
  }
  const found = breaksOf(name, V.text);
  if (found.length > 0 || LINE_BREAK.test(name)) {
    const what = LINE_BREAK.test(name) ? [...found, 'a line break'] : found;
    sink.add('PLAN_NAME_MARKUP', 'block', {}, { found: what }, `the plan name contains ${what.map((w) => JSON.stringify(w)).join(', ')}, which titles and notes never contain; choose a plain name.`);
  }
  const words = findPersonal(name, markersOf(V), { name: true });
  if (words.length > 0) {
    sink.add('PLAN_NAME_PERSONAL', 'block', {}, { words }, `the plan name repeats something personal from the profile (${words.join(', ')}); Hevy shows it to anyone the routines are shared with, so choose a neutral name.`);
  }
}

// C22: a routine is titled `<key> - <kind label>` (8.15) unless the title is the user's own, set in the app and adopted
// by reconciliation ([SYN 2.4] E1): in the run that adopts it (this version's APP_RENAME item) and later (the head's
// pushed baseline title). The user's title is exempt from that form and from C14's characters and markers, but not
// from Hevy's title shape (at most 100 characters, one line).
function checkRoutineTitle(V, s, sink) {
  const title = s.session.title;
  const expected = `${s.key} - ${KIND_LABELS[s.kind] ?? s.kind}`;
  const usersOwn = V.mode !== 'build' && typeof title === 'string'
    && (title === V.pushed[s.key]?.baseline?.title || V.adoptedTitles.get(s.key)?.has(title) === true);
  const misshapen = typeof title === 'string' && (title.length > TITLE_MAX_CHARS || LINE_BREAK.test(title));
  if (typeof title !== 'string' || (!usersOwn && title !== expected)) {
    sink.add('ROUTINE_TITLE', 'block', { session: s.key }, { title: typeof title === 'string' ? title : null, expected }, `routine ${s.key} must be titled "${expected}" (at most ${TITLE_MAX_CHARS} characters), not ${describe(title)}.`);
  } else if (usersOwn && misshapen) {
    sink.add('ROUTINE_TITLE', 'block', { session: s.key }, { title, expected, max: TITLE_MAX_CHARS }, `the title you gave routine ${s.key} in the app has ${title.length} characters${LINE_BREAK.test(title) ? ' and a line break' : ''}; Hevy titles hold at most ${TITLE_MAX_CHARS} characters on one line.`);
  }
  if (typeof title === 'string' && !usersOwn) {
    const found = breaksOf(title, V.text);
    if (found.length > 0 || LINE_BREAK.test(title)) {
      sink.add('TITLE_MARKUP', 'block', { session: s.key }, { found }, `the title of routine ${s.key} contains ${found.length > 0 ? found.map((w) => JSON.stringify(w)).join(', ') : 'a line break'}, which titles never contain.`);
    }
  }
}

function checkSlotKeys(V, sink) {
  const seen = new Map();
  const sessionKeys = new Set();
  for (const s of V.sessions) {
    if (sessionKeys.has(s.key)) sink.add('PAYLOAD_SHAPE', 'block', { session: s.key }, { problem: 'session_key_twice' }, `the session key ${s.key} is used twice; every routine needs its own key.`);
    sessionKeys.add(s.key);
  }
  for (const s of V.active) {
    for (const x of s.items) {
      if (typeof x.key !== 'string' || x.key === '') {
        sink.add('PAYLOAD_SHAPE', 'block', { session: s.key }, { problem: 'slot_key' }, `an exercise of routine ${s.key} has no slot key.`);
        continue;
      }
      if (seen.has(x.key)) {
        sink.add('PAYLOAD_SHAPE', 'block', { session: s.key, slot: x.key }, { problem: 'slot_key_twice', other: seen.get(x.key) }, `the slot key ${x.key} is used twice; every exercise needs its own key.`);
      } else {
        seen.set(x.key, s.key);
      }
    }
  }
}

// ---------------------------------------------------------------------------------------------------------------
// Per slot: C1 resolution, C2 injuries, C3 health, C4 exclusions, C16 rests, C22 whole numbers, C23 tracks

function checkSlot(V, s, x, sink) {
  const scope = { session: s.key, slot: x.key };
  const name = exerciseName(V, x);
  checkResolution(V, s, x, scope, name, sink);
  checkExclusions(V, x, scope, name, sink);
  checkInjuries(V, x, scope, name, sink);
  checkHealthEntry(V, x, scope, name, sink);
  checkRest(V, x, scope, name, sink);
  if (!x.managed) return;
  checkSlotTrack(V, x, scope, name, sink);
  checkCautions(V, x, scope, name, sink);
}

function checkResolution(V, s, x, scope, name, sink) {
  const { slot, entry } = x;
  const add = (reason, params, message) => sink.add('EXERCISE_UNRESOLVED', 'block', scope, { entryId: slot.entryId ?? null, templateId: slot.templateId ?? null, reason, ...params }, message);
  if (typeof slot.templateId !== 'string' || slot.templateId === '') {
    add('no_template', {}, `${name} in routine ${s.key} has no Hevy template id.`);
    return;
  }
  if (V.ix.archivedBuiltins.has(slot.templateId)) {
    add('archived_template', {}, `${name} in routine ${s.key} uses the Hevy template ${slot.templateId}, a built-in exercise Hevy has archived.`);
  }
  if (slot.entryId === null || slot.entryId === undefined) {
    checkOutsideDatabase(V, s, x, add, name);
    return;
  }
  if (entry === null) {
    add('not_in_database', {}, `routine ${s.key} names the exercise ${describe(slot.entryId)}, which is not in the exercise database.`);
    return;
  }
  const res = V.resolution.entries[entry.id];
  const resolved = resolvedTemplateId(V.profile, entry, res);
  if (resolved === null) {
    add('template_unavailable', { status: isObject(res) ? (res.status ?? null) : null, cause: isObject(res) ? (res.reason ?? null) : null }, `${name} in routine ${s.key} does not resolve to a template in your Hevy catalog (${isObject(res) ? (res.reason ?? res.status ?? 'unknown') : 'not resolved'}).`);
    return;
  }
  if (resolved !== slot.templateId) {
    add('template_mismatch', { resolvedTemplateId: resolved }, `${name} in routine ${s.key} holds template ${slot.templateId}, but the entry resolves to ${describe(resolved)} in your catalog.`);
  }
  if (x.track !== null && isObject(x.track) && typeof x.track.templateId === 'string' && x.track.templateId !== slot.templateId) {
    add('track_template_mismatch', { trackId: slot.trackId, trackTemplateId: x.track.templateId }, `${name} in routine ${s.key} and its track ${slot.trackId} name different templates.`);
  }
  const type = normType(entry.hevy?.type, V.ix);
  if (!V.ix.plannableTypes.has(type)) {
    add('type_unsupported', { type: type ?? null }, `${name} has the Hevy type ${describe(type)}, which plans never use.`);
  }
  const slotType = normType(slot.templateType, V.ix);
  if (slotType !== type) {
    add('type_mismatch', { type: type ?? null, slotType: slotType ?? null }, `${name} in routine ${s.key} is typed ${describe(slotType)}, but its template's type is ${describe(type)}.`);
  }
  if (isObject(x.track) && x.track.templateType !== undefined && normType(x.track.templateType, V.ix) !== type) {
    add('track_type_mismatch', { trackId: slot.trackId, type: type ?? null, trackType: x.track.templateType ?? null }, `the track of ${name} in routine ${s.key} is typed ${describe(x.track.templateType)}, but its template's type is ${describe(type)}.`);
  }
}

function checkOutsideDatabase(V, s, x, add, name) {
  const { slot } = x;
  const template = listOf(V.catalog?.templates).find((t) => isObject(t) && t.id === slot.templateId) ?? null;
  if (template === null) {
    add('catalog_unknown', {}, `${name} in routine ${s.key} is outside the exercise database, and its template ${slot.templateId} cannot be confirmed in your synced Hevy catalog.`);
    return;
  }
  const type = normType(template.type, V.ix);
  if (!V.ix.plannableTypes.has(type)) add('type_unsupported', { type: type ?? null }, `${name} has the Hevy type ${describe(type)}, which plans never use.`);
  if (normType(slot.templateType, V.ix) !== type) {
    add('type_mismatch', { type: type ?? null, slotType: slot.templateType ?? null }, `${name} in routine ${s.key} is typed ${describe(slot.templateType)}, but the catalog types its template ${describe(type)}.`);
  }
  if (x.managed && !isObject(V.links?.overrides?.[slot.templateId])) {
    add('no_anatomy_override', {}, `${name} in routine ${s.key} is outside the exercise database and has no confirmed muscles and movement pattern, which a planned exercise needs.`);
  }
}

function checkExclusions(V, x, scope, name, sink) {
  const { slot, entry } = x;
  const mustExclude = new Set(listOf(V.profile.preferences?.mustExclude));
  const banned = new Set(listOf(V.profile.overrides?.ban));
  const id = entry !== null ? entry.id : slot.templateId;
  if (typeof id !== 'string') return;
  if (mustExclude.has(id)) {
    sink.add('EXERCISE_EXCLUDED', 'block', scope, { entryId: slot.entryId ?? null, templateId: slot.templateId ?? null, reason: 'must_exclude' }, `${name} in routine ${scope.session} is on your must-exclude list.`);
  } else if (banned.has(id)) {
    sink.add('EXERCISE_EXCLUDED', 'block', scope, { entryId: slot.entryId ?? null, templateId: slot.templateId ?? null, reason: 'banned' }, `${name} in routine ${scope.session} is banned in the profile's overrides.`);
  }
  if (entry !== null && x.managed && !isAvailable(entry, V.pool.inventory)) {
    const missing = listOf(entry.equipment?.requires).filter((clause) => !(Array.isArray(clause) && clause.some((item) => V.pool.inventory.has(item))));
    sink.add('EQUIPMENT_UNAVAILABLE', 'block', scope, { entryId: entry.id, missing }, `${name} in routine ${scope.session} needs equipment your profile does not list (${missing.map((c) => listOf(c).join(' or ')).join('; ')}).`);
  }
}

function checkInjuries(V, x, scope, name, sink) {
  const injuries = V.pool.injuries;
  if (injuries.length === 0) return;
  const { slot, entry } = x;
  if (entry === null) {
    const cleared = new Set(listOf(slot.clearedRegions));
    const regions = [...new Set(injuries.map((i) => i.region))].filter((r) => !cleared.has(r));
    if (regions.length > 0) {
      sink.add('INJURY_NOT_CLEARED', 'block', scope, { templateId: slot.templateId ?? null, regions }, `${name} in routine ${scope.session} is outside the exercise database, so it needs your confirmation that it does not bother each reported problem area.`);
    }
    return;
  }
  const maxStress = V.R.get('injury.maxStress');
  const tags = new Set(listOf(entry.tags));
  for (const injury of injuries) {
    const hit = [...injury.tags].filter((t) => tags.has(t));
    if (hit.length > 0) {
      sink.add('INJURY_EXCLUDED', 'block', scope, { entryId: entry.id, reason: 'injury_pattern', tags: hit.sort(byCodeUnits) }, `${name} in routine ${scope.session} uses a movement your injury answers rule out.`);
      return;
    }
  }
  for (const injury of injuries) {
    const stress = stressAt(entry, injury.region);
    if (stress > maxStress[injury.severity]) {
      sink.add('INJURY_EXCLUDED', 'block', scope, { entryId: entry.id, reason: 'injury_stress', stress, limit: maxStress[injury.severity] }, `${name} in routine ${scope.session} loads a reported problem area more than its severity allows.`);
      return;
    }
  }
}

function checkCautions(V, x, scope, name, sink) {
  const { slot, entry } = x;
  if (entry === null) return;
  const own = new Set(listOf(entry.cautions).filter(isObject).map((c) => c.id));
  const carried = listOf(slot.cautionIds);
  const unknown = carried.filter((id) => !own.has(id));
  if (unknown.length > 0) {
    sink.add('CAUTION_UNKNOWN', 'block', scope, { entryId: entry.id, cautionIds: unknown }, `${name} in routine ${scope.session} carries cautions its database entry does not have (${unknown.join(', ')}).`);
  }
  const injuries = V.pool.injuries;
  if (injuries.length === 0) return;
  const mod = injuryModification(entry, injuries, V.R, V.ix);
  const missing = mod.modifications.filter((id) => !carried.includes(id));
  const extra = V.R.get('effort.injuryExtraRir');
  const lacking = [...new Set(injuries.map((i) => i.region))].filter((r) => stressAt(entry, r) >= extra.atStress && !listOf(entry.cautions).some((c) => c?.region === r));
  if (missing.length > 0 || lacking.length > 0) {
    sink.add('INJURY_CAUTION_MISSING', 'block', scope, { entryId: entry.id, required: mod.modifications, cautionIds: [...carried], noCautionInDatabase: lacking.length }, `${name} in routine ${scope.session} loads a reported problem area and must carry its caution in the note${lacking.length > 0 ? ', which the database entry lacks' : ''}.`);
  }
  if (mod.extraRir <= 0 || !usableTrack(x.track)) return;
  const effort = x.track.rx.effort;
  const conservativeAdd = V.conservative ? V.R.get('effort.conservativeRirAdd') : 0;
  const minimum = Math.min(V.R.get('effort.rirCap'), baseRirLow(V, x.track, entry) + conservativeAdd + extra.add);
  const extraRir = Number.isInteger(slot.extraRir) ? slot.extraRir : 0;
  if (extraRir < extra.add || !isObject(effort) || !Number.isInteger(effort.rirMin) || effort.rirMin < minimum) {
    sink.add('INJURY_RESERVE_MISSING', 'block', scope, { entryId: entry.id, extraRir, required: extra.add, rirMin: isObject(effort) ? (effort.rirMin ?? null) : null, minimum }, `${name} in routine ${scope.session} loads a reported problem area at stress ${extra.atStress} or more, so its effort target keeps ${extra.add} more rep in reserve (at least ${minimum}).`);
  }
}

// The RIR lower bound G5 gives the slot before the conservative, injury and health additions ([GEN 2.7]): the rules
// row of the track's method and category for this lifter, narrowed by the entry's per-goal default (the strength one
// for the strengthMain category, else the hypertrophy one), as the generator and the re-fit narrow it; a carry's
// stored effort is the compound row as it stands (6c). The plan file records no lock, so a double or duration track
// that a strength-main or heavy-focus lock could hold may also be of the strengthMain category (the compound row under
// the strength default), and the lower of the two bounds is the one required.
function baseRirLow(V, track, entry) {
  const R = V.R;
  const comp = R.get('rx.doubleCompound');
  const compound = V.beginner ? comp.rirBeginner : comp.rirOther;
  const low = (row, goal) => narrowedLow(row, entry.coaching?.defaults?.[goal]?.rir);
  if (track.method === 'carry') return compound[0];
  if (track.method === 'linear') return low(R.get('rx.linear').rir, isStrengthMain(V, track) ? 'strength' : 'hypertrophy');
  if (track.method === 'top_backoff') return low(R.get('rx.topBackoff').topRir, 'strength');
  const own = low(ownCategoryRir(V, entry, compound), 'hypertrophy');
  return strengthLockable(V, track, entry) ? Math.min(own, low(compound, 'strength')) : own;
}

// The rules row of a double or duration slot outside the strengthMain category ([GEN 2.7]): trunk, isolation (small
// isolation included) or compound.
function ownCategoryRir(V, entry, compound) {
  const kind = V.ix.patterns.get(entry.movementPattern)?.kind;
  if (kind === 'trunk') {
    const trunk = V.R.get('rx.trunk');
    return V.beginner ? trunk.rirBeginner : trunk.rirOther;
  }
  if (kind === 'isolation') {
    const iso = V.R.get('rx.doubleIsolation');
    return V.beginner ? iso.rirBeginner : zeroAllowed(V, entry) ? iso.rirFailureLowRisk : iso.rirOther;
  }
  return compound;
}

// A strength-main or heavy-focus lock ([GEN 2.4] step 3) holds a `main` entry, one with a lift family (a swap keeps
// the lock within the family) or the profile's performance focus, and puts a double or duration slot in the
// strengthMain category only where the method that lock gives the entry at some level is the track's (`methodFor`):
// never on a `main` `weight_reps` lift, which a lock puts on a top set or a linear track.
function strengthLockable(V, track, entry) {
  const focus = V.profile.focus;
  const holds = entry.role === 'main' || (typeof entry.liftFamily === 'string' && entry.liftFamily !== '')
    || (isObject(focus) && focus.kind === 'performance' && focus.entryId === entry.id);
  if (!holds) return false;
  return METHOD_LEVELS.some((level) => methodFor({ level, goals: [], entry, perf: 'heavy' }, V.R) === track.method);
}

// [GEN 2.7] an entry's per-goal default narrows a rules row and never leaves it: the overlap when there is one, else
// the row (structure.mjs `prescribeSlot`).
function narrowedLow(row, limits) {
  if (!Array.isArray(limits) || limits.length !== 2) return row[0];
  const lo = Math.max(row[0], limits[0]);
  return lo <= Math.min(row[1], limits[1]) ? lo : row[0];
}

function checkHealthEntry(V, x, scope, name, sink) {
  if (!V.healthLimited || x.entry === null) return;
  const rule = V.R.get('health.exclude');
  const { entry } = x;
  if (entry.skill === rule.skill || entry.fatigue === rule.fatigue) {
    sink.add('HEALTH_EXCLUDED', 'block', scope, { entryId: entry.id, skill: entry.skill ?? null, fatigue: entry.fatigue ?? null }, `${name} in routine ${scope.session} is a ${entry.skill === rule.skill ? 'high-skill' : 'high-fatigue'} exercise, which the health answers rule out until a professional clears you.`);
  }
}

function checkRest(V, x, scope, name, sink) {
  const { slot } = x;
  const rest = slot.restSeconds;
  if (!isFiniteNumber(rest)) {
    sink.add('PAYLOAD_SHAPE', 'block', scope, { entryId: slot.entryId ?? null, problem: 'rest_missing', restSeconds: rest ?? null }, `${name} in routine ${scope.session} has no rest timer in seconds.`);
    return;
  }
  if (!Number.isInteger(rest)) {
    sink.add('PAYLOAD_SHAPE', 'block', scope, { entryId: slot.entryId ?? null, problem: 'rest_not_whole', restSeconds: rest }, `${name} in routine ${scope.session} rests ${rest} s; Hevy takes rest timers in whole seconds.`);
  }
  const max = V.R.get('rest.grid').max;
  if (rest < 0 || rest > max || snapRest(rest, V.R) !== rest) {
    sink.add('REST_OFF_GRID', 'block', scope, { entryId: slot.entryId ?? null, restSeconds: rest, max }, `${name} in routine ${scope.session} rests ${rest} s, which is not a value Hevy's rest timer offers (its picker steps, at most ${max} s).`);
    return;
  }
  if (!x.managed || slot.supersetGroup !== null && slot.supersetGroup !== undefined || !usableTrack(x.track)) return;
  const cls = restClass(V, x.track, anatomyOf(V, x.entry, slot.templateId));
  const range = V.R.get('rest.ranges')[cls];
  if (!Array.isArray(range)) return;
  if (rest < range[0] || rest > range[1]) {
    sink.add('REST_OUTSIDE_RANGE', 'decision', scope, { entryId: slot.entryId ?? null, restSeconds: rest, range: [...range], restClass: cls, restSource: slot.restSource ?? null }, `${name} in routine ${scope.session} rests ${rest} s, outside the ${range[0]} to ${range[1]} s range for ${restClassText(cls)}.`);
  }
}

function restClass(V, track, anatomy) {
  if (isStrengthMain(V, track)) return 'heavyStrength';
  if (track.method === 'carry') return 'isolation';
  const kind = anatomy === null ? null : V.ix.patterns.get(anatomy.movementPattern)?.kind;
  if (kind === 'isolation' || kind === 'trunk' || kind === 'carry') return 'isolation';
  if (track.method === 'duration') return 'isolation';
  return 'compound';
}

function restClassText(cls) {
  if (cls === 'heavyStrength') return 'heavy strength sets';
  if (cls === 'isolation') return 'isolation, trunk and carry work';
  return 'compound lifts';
}

function isStrengthMain(V, track) {
  if (track.method === 'top_backoff') return true;
  if (track.method !== 'linear') return false;
  const base = intRange(track.base?.repRange);
  return base !== null && base[0] === base[1] && base[0] === V.R.get('rx.linear').repsStrength;
}

function checkSlotTrack(V, x, scope, name, sink) {
  const { slot, track } = x;
  if (track === null) {
    sink.add('TRACK_MISSING', 'block', scope, { entryId: slot.entryId ?? null, trackId: slot.trackId ?? null }, `${name} in routine ${scope.session} references the track ${describe(slot.trackId)}, which the plan does not hold.`);
    return;
  }
  if (!usableTrack(track)) {
    sink.add('TRACK_MISSING', 'block', scope, { entryId: slot.entryId ?? null, trackId: slot.trackId, problem: 'malformed' }, `the track of ${name} in routine ${scope.session} has no prescription.`);
    return;
  }
  if (track.state === 'RETIRED') {
    sink.add('TRACK_RETIRED', 'block', scope, { entryId: slot.entryId ?? null, trackId: slot.trackId }, `${name} in routine ${scope.session} references the retired track ${slot.trackId}; an active exercise needs an active track.`);
  }
  if (slot.scheme !== track.method) {
    sink.add('SCHEME_MISMATCH', 'block', scope, { entryId: slot.entryId ?? null, trackId: slot.trackId, scheme: slot.scheme ?? null, method: track.method ?? null }, `${name} in routine ${scope.session} is prescribed as ${describe(slot.scheme)}, but its track progresses by ${describe(track.method)}.`);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// C17 supersets

// C17 (6c `supersetSource`): who formed a pair. A missing value reads as the plan's, as every module that sets it
// reads it; any other value than plan or user fails closed.
function supersetSourceOf(slot) {
  return slot.supersetSource === undefined || slot.supersetSource === null ? 'plan' : slot.supersetSource;
}

function checkSupersets(V, s, sink) {
  const groups = new Map();
  const order = [];
  s.items.forEach((x, i) => {
    const g = x.slot.supersetGroup;
    if (g === null || g === undefined) {
      const source = supersetSourceOf(x.slot);
      if (source !== 'plan') {
        sink.add('SUPERSET_SOURCE', 'block', { session: s.key, slots: [x.key] }, { sources: [typeof source === 'string' ? source : null] }, `${exerciseName(V, x)} in routine ${s.key} is in no superset, so its pair source must be the plan's, not ${describe(source)}.`);
      }
      return;
    }
    if (!groups.has(g)) {
      groups.set(g, []);
      order.push(g);
    }
    groups.get(g).push(i);
  });
  if (order.length === 0) return;
  const numbered = order.every((g, i) => g === i);
  if (!numbered) {
    sink.add('SUPERSET_NUMBERING', 'block', { session: s.key }, { groups: order.map((g) => (typeof g === 'number' && Number.isFinite(g) ? g : String(g))) }, `the supersets of routine ${s.key} must be numbered 0, 1, 2 ... in order of appearance.`);
  }
  for (const g of order) {
    const idx = groups.get(g);
    const members = idx.map((i) => s.items[i]);
    const slots = members.map((x) => x.key);
    const scope = { session: s.key, slots };
    if (idx.length < 2) {
      sink.add('SUPERSET_SINGLE', 'block', scope, { group: g }, `superset ${describe(g)} of routine ${s.key} has one exercise; a superset needs at least two.`);
      continue;
    }
    if (idx.some((i, k) => k > 0 && i !== idx[k - 1] + 1)) {
      sink.add('SUPERSET_NOT_ADJACENT', 'block', scope, { group: g }, `the exercises of superset ${describe(g)} in routine ${s.key} must stand next to each other.`);
    }
    const sources = members.map((x) => supersetSourceOf(x.slot));
    if (sources.some((source) => !SUPERSET_SOURCES.has(source)) || new Set(sources).size > 1) {
      sink.add('SUPERSET_SOURCE', 'block', scope, { group: g, sources: sources.map((source) => (typeof source === 'string' ? source : null)) }, `the exercises of superset ${describe(g)} in routine ${s.key} must share one pair source, the plan's or yours (${sources.map((source) => describe(source)).join(', ')}).`);
    }
    // A pair the user formed in the app keeps the user's rests (C16's grid and cap still apply); the rest rule is for
    // the pairs the plan formed.
    const planFormed = sources.every((source) => source === 'plan');
    const minRound = V.R.get('superset.minRoundRestSec');
    const last = members[members.length - 1];
    if (planFormed && (members.slice(0, -1).some((x) => x.slot.restSeconds !== 0) || !(isFiniteNumber(last.slot.restSeconds) && last.slot.restSeconds >= minRound))) {
      sink.add('SUPERSET_RESTS', 'block', scope, { group: g, minRoundRestSec: minRound }, `in superset ${describe(g)} of routine ${s.key}, a pair the plan formed, every exercise but the last rests 0 s and the last at least ${minRound} s.`);
    }
    supersetDecisions(V, s, members, scope, sink);
  }
}

function supersetDecisions(V, s, members, scope, sink) {
  const names = members.map((x) => exerciseName(V, x)).join(' and ');
  let compete = false;
  let unknown = false;
  for (let i = 0; i < members.length; i += 1) {
    for (let j = i + 1; j < members.length; j += 1) {
      const a = members[i].entry;
      const b = members[j].entry;
      if (a === null || b === null) unknown = true;
      else if (competing(a, b) || sharedJointStress(a, b, V.R.get('superset.maxSharedJointStress'))) compete = true;
    }
  }
  if (compete || unknown) {
    sink.add('SUPERSET_COMPETING', 'decision', scope, { reason: unknown && !compete ? 'unknown_anatomy' : 'competing' }, `${names} in routine ${s.key} compete for the same muscles or joints, which a superset avoids.`);
  }
  const heavy = heavyReasons(V, members);
  if (heavy.length > 0) {
    sink.add('SUPERSET_HEAVY', 'decision', scope, { reasons: heavy }, `${names} in routine ${s.key} make a superset the safety rules advise against (${heavy.join(', ')}).`);
  }
  if (V.profile.supersets === 'no') {
    sink.add('SUPERSET_DECLINED', 'decision', scope, {}, `${names} in routine ${s.key} are a superset, and the profile says no supersets.`);
  }
}

// C17's safety conditions of [GEN 2.9]'s compatibility test: each member's own, whatever its partner (no database-main
// entry of a class in `superset.excludedMainClasses`, none above `superset.maxFatigue`), and for a beginner each pair's
// (two compounds only as `superset.beginnerCompoundPairs` allows). A slot outside the database (8.11) has no fatigue
// level or stability, and without an anatomy override no movement pattern, so these fail closed (§1): its fatigue
// reads as high, as a missing one does (`unknown_fatigue`), it is never stable, and an unknown pattern may be a
// compound's.
function heavyReasons(V, members) {
  const reasons = new Set();
  const excludedMain = listOf(V.R.get('superset.excludedMainClasses'));
  const maxFatigue = LEVEL[V.R.get('superset.maxFatigue')] ?? LEVEL.medium;
  for (const { entry } of members) {
    if (entry === null) {
      if (LEVEL.high > maxFatigue) reasons.add('unknown_fatigue');
      continue;
    }
    if (entry.role === 'main' && excludedMain.includes(entry.equipment?.class)) reasons.add('main_class');
    if ((LEVEL[entry.fatigue] ?? LEVEL.high) > maxFatigue) reasons.add('fatigue');
  }
  if (V.beginner) {
    for (let i = 0; i < members.length; i += 1) {
      for (let j = i + 1; j < members.length; j += 1) {
        if (beginnerPairFails(V, members[i], members[j])) reasons.add('beginner_compounds');
      }
    }
  }
  return [...reasons].sort(byCodeUnits);
}

function beginnerPairFails(V, a, b) {
  const pa = memberPattern(V, a);
  const pb = memberPattern(V, b);
  const mayBeCompound = (p) => p === null || p.kind === 'compound';
  if (!mayBeCompound(pa) || !mayBeCompound(pb)) return false;
  const sides = new Set([pa?.side, pb?.side]);
  if (!(sides.has('push') && sides.has('pull'))) return true;
  return V.R.get('superset.beginnerCompoundPairs') === 'push_pull_stable_only' && !(stable(a.entry) && stable(b.entry));
}

function memberPattern(V, x) {
  const anatomy = anatomyOf(V, x.entry, x.slot.templateId);
  return anatomy === null ? null : (V.ix.patterns.get(anatomy.movementPattern) ?? null);
}

function stable(entry) {
  return entry !== null && (STABLE_CLASSES.has(entry.equipment?.class) || entry.stability === 'high');
}

// ---------------------------------------------------------------------------------------------------------------
// C5 session time, C13 sets per routine, C6 exercise count, C24 order

function timedItems(V, s) {
  const out = [];
  for (const x of s.items) {
    const t = V.tracks.get(x.slot.trackId);
    if (t === undefined || t.track !== x.track) continue;
    out.push({ x, t });
  }
  return out;
}

// 8.3: sets are timed on the slot's base prescription, never on what progression has added since (C5 agrees with the
// generator, so automatic progression cannot push a session over the cap): the base rep range; for a duration slot
// G5's seconds range (`rx.trunk.seconds`, [GEN 2.7]), which the track does not keep and progression never moves; for a
// carry its base distance or duration (half the entry's cap on the step, [PRO 2.23]), the one its load step returns
// to. Without a base the current prescription is timed. One base range is not the one timed: a `reps_only` entry's
// `double` track shows `[lo, cap]` from week one and never narrows (no load makes it heavier, [PRO 2.2]), so its sets
// are timed on that range, as every estimate times them (`layout.mjs` `timedRepRange`; Stage 6 P8-F01: crunches
// prescribed 12-30 and timed at 12-15 put a 60-minute session past its cap at the top of the range their PROGRESS line
// says to stay at); a malformed base range is passed on as it is, so the time model refuses it (SESSION_TIME_UNKNOWN).
// `described` is the ramp sets the routine note describes before the exercise and the routine does not write
// (`describedRamps`, D-062 as amended by D-074).
function timedExercise(V, x, t, described) {
  const { track } = t;
  const rx = track.rx;
  const type = track.templateType;
  const out = {
    setup: x.entry?.setup ?? 'high',
    unilateral: x.entry !== null ? x.entry.unilateral === true : track.unilateral === true,
    workingSets: rx.sets,
    warmupSets: listOf(x.slot.warmups).length,
    describedWarmupSets: described,
    restSeconds: x.slot.restSeconds,
    supersetGroup: x.slot.supersetGroup ?? null,
  };
  if (track.method === 'duration' || type === 'duration') {
    out.durationSec = intRange(V.R.get('rx.trunk')?.seconds) ?? rx.durationSec;
  } else if (track.method === 'carry' || CARRY_TYPES.has(type)) {
    const carryBase = t.rendered.rx?.base;
    if (type === 'short_distance_weight') out.distanceM = carryBase?.distanceM ?? rx.distanceM;
    else out.durationSec = carryBase?.durationSec ?? rx.durationSec;
  } else {
    const base = track.base.repRange;
    out.repRange = intRange(base) === null ? base : timedRepRange(x.entry, track.method, base, { R: V.R, ix: V.ix });
    if (track.method === 'top_backoff' && isObject(rx.backoff) && rx.backoff.repRange != null) out.backoff = { repRange: rx.backoff.repRange };
  }
  return out;
}

// DESIGN.md 8.3 and 8.5, D-062 as amended by D-074: the session's estimate holds the warm-up the lifter is told to do.
// When the routine writes no ramp sets (`profile.warmupSets` not true, the reading the routine note's warm-up line
// takes), the note describes them, and C5 counts them from the helper every session estimate uses (`layout.mjs`
// `describedRampSets`), read on the session's Hevy order (its slot order) with every exercise in it, the user's own
// included, since the lifter warms up before the first loaded compound of each region whoever chose it; an exercise
// outside the database is no compound for the rule. The count per region is the one the note states at the plan's cap
// (C5's own `capMin`: an accepted CAP_OVERRIDE, else `sessionCapMin`): 2, or 1 at a cap of 30 minutes or less (D-074),
// so C5 and the generator time the same warm-up. The time model adds described ramp sets to written ones, so a slot
// that writes ramp sets of its own (a ramp adopted from the app) is described only those it does not write
// (`max(0, n - written)`, the helper's `written`). They are never sets of the plan (C13 counts written sets only).
// Likewise the cool-down the routine note prescribes under the current profile's health flag (D-081, `layout.mjs`
// `routineCooldown`) counts once in C5's estimate at `time.cooldownSec`, as in the generator's.
function describedRamps(V, s) {
  const ctx = { warmupSets: V.profile.warmupSets === true, R: V.R, ix: V.ix, capMin: V.capMin };
  const counts = describedRampSets(ctx, s.items.map((x) => x.entry), s.items.map((x) => listOf(x.slot.warmups).length));
  return new Map(s.items.map((x, i) => [x, counts[i]]));
}

// Section 9 "Unmanaged slots": the user's own exercise counts toward C5's time, C13's sets and C7 to C12's volume
// through its track, and C23 does not apply to it, so an unmanaged slot without a usable track leaves its session's
// time unknown.
function checkSessionTime(V, s, sink) {
  const untracked = s.items.filter((x) => !x.managed && !usableTrack(x.track));
  if (untracked.length > 0) {
    const names = untracked.map((x) => `${exerciseName(V, x)} (${x.key})`).join(', ');
    sink.add('SESSION_TIME_UNKNOWN', 'block', { session: s.key }, { reason: 'track_missing', slots: untracked.map((x) => x.key), trackIds: untracked.map((x) => x.slot.trackId ?? null) }, `the length of routine ${s.key} cannot be estimated: your own exercise ${names} has no usable track in the plan, so its sets cannot be counted toward the session's time, its set total or the weekly volume.`);
    return;
  }
  const items = timedItems(V, s);
  let sec;
  try {
    const described = describedRamps(V, s);
    sec = sessionSec({ key: s.key, cooldown: routineCooldown(V.profile), exercises: items.map(({ x, t }) => timedExercise(V, x, t, described.get(x))) }, V.R);
  } catch (error) {
    if (!(error instanceof EngineError)) throw error;
    sink.add('SESSION_TIME_UNKNOWN', 'block', { session: s.key }, { reason: messageOf(error) }, `the length of routine ${s.key} cannot be estimated: ${messageOf(error)}`);
    return;
  }
  const budget = budgetSec(V.capMin, V.R);
  if (sec > budget) {
    const params = { estimatedSec: sec, budgetSec: budget, capMin: V.capMin };
    const resolves = amountOf({ code: 'CAP_TOO_SHORT', params }) === null
      ? 'and past the cap itself; only a longer accepted cap (CAP_OVERRIDE) or a shorter session resolves it.'
      : 'though within the cap itself; a shorter session, a longer accepted cap (CAP_OVERRIDE) or your choice to keep this session as it is (an accepted CAP_TOO_SHORT recording its estimate) resolves it.';
    sink.add('CAP_TOO_SHORT', 'decision', { session: s.key }, params, `routine ${s.key} is estimated at ${minutesText(sec)}, over the ${minutesText(budget)} that a ${V.capMin}-minute cap leaves after its margin, ${resolves}`);
  }
}

function checkSetTotal(V, s, sink) {
  let sets = 0;
  for (const { x, t } of timedItems(V, s)) {
    const working = Math.max(wholeOr(t.track.rx.sets, 0), wholeOr(t.rendered.rx?.sets, 0));
    sets += working + listOf(x.slot.warmups).length;
  }
  if (sets > ROUTINE_SET_LIMIT) {
    sink.add('ROUTINE_OVER_150_SETS', 'block', { session: s.key }, { sets, limit: ROUTINE_SET_LIMIT }, `routine ${s.key} holds ${sets} sets, warm-ups included; Hevy holds at most ${ROUTINE_SET_LIMIT} per routine.`);
  }
}

function checkExerciseCount(V, s, sink) {
  const managed = s.items.filter((x) => x.managed && !V.nonTraining.has(x.slot.templateId));
  const agreed = s.session.agreedCount;
  if (managed.length === 0) {
    sink.add('NO_MANAGED_EXERCISE', 'block', { session: s.key }, {}, `routine ${s.key} has no exercise the plan manages; every active routine needs at least one.`);
  }
  if (!Number.isInteger(agreed) || agreed < 1) {
    sink.add('COUNT_MISMATCH', 'block', { session: s.key }, { count: managed.length, agreed: agreed ?? null }, `routine ${s.key} has no agreed exercise count.`);
    return;
  }
  if (managed.length !== agreed) {
    sink.add('COUNT_MISMATCH', 'block', { session: s.key }, { count: managed.length, agreed }, `routine ${s.key} holds ${managed.length} planned exercises, but ${agreed} were agreed.`);
  }
  if (V.mode !== 'build') return;
  const N = V.profile.exercisesPerSession;
  const smallest = slotCount(V, SMALLEST_COUNT_TYPES);
  if (N === 'auto') {
    const limit = Math.max(V.R.get('generator.countAutoMax')[V.bandLevel], smallest);
    if (agreed > limit) {
      sink.add('COUNT_REDUCED', 'decision', { session: s.key }, { agreed, limit }, `routine ${s.key} holds ${agreed} exercises; for "you decide" a ${V.bandLevel} plan holds at most ${limit}.`);
    }
    return;
  }
  if (agreed < N) {
    sink.add('COUNT_REDUCED', 'decision', { session: s.key }, { agreed, requested: N }, `routine ${s.key} holds ${agreed} exercises instead of the agreed ${N}.`);
  } else if (agreed > N) {
    // [GEN 2.6] as the generator classifies it: with N at least the structure's anchor and rotation slots, a session's
    // excess is its extra must-include slots; below that N is too small for the structure.
    if (N >= slotCount(V, STRUCTURAL_TYPES)) {
      sink.add('MUST_INCLUDE_OVER_COUNT', 'decision', { session: s.key }, { agreed, requested: N }, `routine ${s.key} holds ${agreed} exercises, more than the agreed ${N}, to fit your must-include exercises.`);
    } else if (N < smallest) {
      sink.add('COUNT_TOO_SMALL', 'decision', {}, { requested: N, smallestCount: smallest }, `${N} exercises a session cannot hold the plan's structure; the smallest count that does is ${smallest}.`);
    } else {
      sink.add('COUNT_REDUCED', 'decision', { session: s.key }, { agreed, requested: N }, `routine ${s.key} holds ${agreed} exercises instead of the agreed ${N}.`);
    }
  }
}

// The largest number of managed slots of the given origins in an active session: with anchor, rotation and pinned the
// plan's smallestCount (it carries no kStruct), with anchor and rotation the structure without extra must-includes.
function slotCount(V, types) {
  let max = 0;
  for (const s of V.active) {
    const n = s.items.filter((x) => x.managed && types.has(x.slot.origin?.slotType)).length;
    max = Math.max(max, n);
  }
  return max;
}

function checkOrder(V, s, sink) {
  const items = s.items.filter((x) => x.managed && usableTrack(x.track));
  const strength = items.map((x) => isStrengthMain(V, x.track) || isPerfHeavy(V, x));
  const firstOther = strength.indexOf(false);
  if (firstOther >= 0) {
    for (let i = firstOther + 1; i < items.length; i += 1) {
      if (strength[i]) sink.add('ORDER_STRENGTH_LATE', 'info', { session: s.key, slot: items[i].key }, { entryId: items[i].slot.entryId ?? null }, `${exerciseName(V, items[i])} in routine ${s.key} is a strength main lift placed after other exercises.`);
    }
  }
  if (V.profile.focus?.kind !== 'muscle') return;
  const focus = new Set(listOf(V.profile.focus.muscles));
  const first = items.findIndex((x) => listOf(x.entry?.muscles?.primary).some((m) => focus.has(m)));
  if (first <= 0) return;
  if (items.slice(0, first).some((x, i) => !strength[i])) {
    sink.add('ORDER_FOCUS_LATE', 'info', { session: s.key, slot: items[first].key }, { entryId: items[first].slot.entryId ?? null }, `the first exercise for your focus in routine ${s.key} comes after other work; the focus gets the freshest slot.`);
  }
}

function isPerfHeavy(V, x) {
  const focus = V.profile.focus;
  return focus?.kind === 'performance' && x.slot.entryId === focus.entryId && (x.track.method === 'top_backoff' || x.track.method === 'linear');
}

// ---------------------------------------------------------------------------------------------------------------
// Per track: C18 rep schemes, C19 effort, C3 health effort, C15 loads, C23 invariants, C22 set counts

function checkTrack(V, t, sink) {
  const scope = { trackId: t.trackId };
  const base = { entryId: t.entry?.id ?? t.track.entryId ?? null, slots: t.slots.map((s) => s.item.key) };
  const name = t.entry !== null ? entryTitle(V, t.entry) : (t.track.templateId ?? t.trackId);
  if (t.rendered.error !== null) {
    sink.add('RX_RENDER_FAILED', 'block', scope, { ...base, reason: t.rendered.error }, `the prescription of ${name} cannot be rendered: ${t.rendered.error}`);
  }
  checkSetCounts(V, t, scope, base, name, sink);
  checkRepScheme(V, t, scope, base, name, sink);
  checkEffort(V, t, scope, base, name, sink);
  checkLoads(V, t, scope, base, name, sink);
  checkInvariants(V, t, scope, base, name, sink);
}

function checkSetCounts(V, t, scope, base, name, sink) {
  const { track } = t;
  const bad = [];
  if (!positiveInt(track.rx.sets)) bad.push('rx.sets');
  if (!positiveInt(track.base.sets)) bad.push('base.sets');
  if (track.method === 'top_backoff' && isObject(track.rx.backoff) && !positiveInt(track.rx.backoff.sets)) bad.push('rx.backoff.sets');
  if (bad.length > 0) {
    sink.add('PAYLOAD_SHAPE', 'block', scope, { ...base, problem: 'sets_not_whole', fields: bad }, `${name} needs whole numbers of sets (${bad.join(', ')}).`);
  }
}

function checkRepScheme(V, t, scope, base, name, sink) {
  const { track, entry } = t;
  const R = V.R;
  const rx = track.rx;
  const type = normType(track.templateType ?? entry?.hevy?.type, V.ix);
  const method = track.method;
  const problems = [];
  const warmups = t.slots.some((s) => listOf(s.item.slot.warmups).length > 0);
  const limit = repClassOf(t.anatomy, V.ix) === 'smallIsolation' ? R.get('loadReps.smallIsolationMaxReps') : R.get('loadReps.maxReps');
  const strengthReps = R.get('loadReps.strengthReps');
  if (method === 'duration' || type === 'duration') {
    if (method !== 'duration' || type !== 'duration') problems.push('method_type');
    if (!positiveInt(rx.durationSec)) problems.push('no_seconds');
    if (rx.repRange != null || track.base.repRange != null) problems.push('reps_on_duration');
    if (warmups) problems.push('mixed_sets');
  } else if (method === 'carry' || CARRY_TYPES.has(type)) {
    if (method !== 'carry' || !CARRY_TYPES.has(type)) problems.push('method_type');
    const amount = type === 'short_distance_weight' ? rx.distanceM : rx.durationSec;
    if (!positiveInt(amount)) problems.push(type === 'short_distance_weight' ? 'no_distance' : 'no_seconds');
    if (rx.repRange != null || track.base.repRange != null) problems.push('reps_on_carry');
    if (warmups) problems.push('mixed_sets');
  } else {
    if (!REP_TYPES.has(type)) problems.push('type_unsupported');
    if (!REP_METHODS.has(method)) problems.push('method_unknown');
    const ranges = [['base', track.base.repRange], ['shown', rx.repRange]];
    if (method === 'top_backoff') {
      if (!isObject(rx.topSet)) problems.push('no_top_set');
      else ranges.push(['topSet', rx.topSet.repRange]);
      if (isObject(rx.backoff)) ranges.push(['backoff', rx.backoff.repRange]);
    }
    for (const [what, range] of ranges) {
      const r = intRange(range);
      if (r === null) {
        problems.push(`${what}_invalid`);
        continue;
      }
      if (what !== 'base' && r[1] > limit) problems.push(`${what}_above_${limit}`);
    }
    const strength = (range) => {
      const r = intRange(range);
      return r === null || (r[0] >= strengthReps[0] && r[1] <= strengthReps[1]);
    };
    if (method === 'top_backoff') {
      if (isObject(rx.topSet) && !strength(rx.topSet.repRange)) problems.push('top_set_not_strength');
      if (isObject(rx.backoff) && !strength(rx.backoff.repRange)) problems.push('backoff_not_strength');
    }
    if (method === 'linear' && isStrengthMain(V, track) && !strength(rx.repRange)) problems.push('linear_not_strength');
    for (const s of t.slots) {
      if (listOf(s.item.slot.warmups).some((w) => !isObject(w) || !positiveInt(w.reps))) problems.push('warmup_reps');
    }
  }
  const medical = V.medical ? medicalRepProblems(V, t, limit) : { problems: [], floor: null };
  if (problems.length > 0 || medical.problems.length > 0) {
    const unique = [...new Set(problems)];
    const reasons = [...new Set(unique.map((p) => repSchemeText(p, limit, strengthReps)))];
    if (medical.problems.length > 0) reasons.push(`the health answers or your age keep every exercise moderate until a professional clears you: ${medical.problems.map((p) => medicalRepText(p, medical.floor)).join(', ')}`);
    const params = { ...base, problems: [...unique, ...medical.problems], repRange: rx.repRange ?? null, limit, ...(medical.problems.length > 0 ? { medicalFloor: medical.floor } : {}) };
    sink.add('REP_SCHEME', 'block', scope, params, `${name} has a rep scheme the rules do not allow: ${reasons.join('; ')}.`);
  }
}

// C18 under DESIGN.md 8.12 `medicalPrescription` (D-052; Stage 6 P6-01): with a medical conservative reason (health
// flag, pregnancy, recent surgery, minor, older beginner) every slot stays moderate until a professional clears the
// lifter, as the generator's self-check, recalculation's swap-in prescription and its re-fit give it: no top set, no
// linear track at the strength reps (`rx.linear.repsStrength`), and no base or shown range of a linear or double track
// starting below `floor`, the low end of `rx.doubleCompound.beginner`, or as near it as the exercise's cap allows
// (structure.mjs `medicalRange`: a linear track's fixed reps at the cap, a double range's two highest counts). The cap
// is the lowest of the rep class's limit, the entry's `repsCap` and the track's, as the re-fit reads it. A timed track
// has no reps to check.
function medicalRepProblems(V, t, limit) {
  const { track, entry } = t;
  const floor = V.R.get('rx.doubleCompound').beginner[0];
  if (track.method === 'top_backoff') return { problems: ['medical_top_set'], floor };
  if (track.method !== 'linear' && track.method !== 'double') return { problems: [], floor };
  const problems = [];
  if (track.method === 'linear' && isStrengthMain(V, track)) problems.push('medical_strength_reps');
  const caps = [limit, entry?.repsCap, track.repsCap].filter(positiveInt);
  const cap = Math.min(...caps);
  const start = Math.max(1, Math.min(floor, track.method === 'linear' ? cap : cap - 1));
  const below = [track.base.repRange, track.rx.repRange].map(intRange).some((r) => r !== null && r[0] < start);
  if (below) problems.push('medical_below_floor');
  return { problems, floor };
}

function checkEffort(V, t, scope, base, name, sink) {
  const { track, entry } = t;
  if (track.method === 'carry') return;
  const R = V.R;
  const cap = R.get('effort.rirCap');
  const sources = [['base', track.base.effort], ['rx', track.rx.effort], ['rendered', t.rendered.rx?.effort ?? null]];
  const problems = [];
  let lowest = null;
  for (const [what, effort] of sources) {
    if (effort === null && what === 'rendered') continue;
    if (!isObject(effort) || !Number.isInteger(effort.rirMin) || !Number.isInteger(effort.rirMax)) {
      problems.push(`${what}_missing`);
      continue;
    }
    if (!(effort.rirMin >= 0 && effort.rirMin <= effort.rirMax && effort.rirMax <= cap)) problems.push(`${what}_outside_0_${cap}`);
    lowest = lowest === null ? effort.rirMin : Math.min(lowest, effort.rirMin);
  }
  const heavy = heavyTrack(track, entry);
  if (lowest !== null && lowest <= 0 && (!zeroAllowed(V, entry) || heavy)) problems.push('failure_not_allowed');
  const heavyMin = R.get('effort.heavyCompoundMinRir');
  if (lowest !== null && heavy && lowest < heavyMin) problems.push('heavy_compound');
  if (HYPERTROPHY_METHODS.has(track.method)) {
    const [hLo, hHi] = R.get('effort.hypertrophyRir');
    const adds = (V.conservative ? R.get('effort.conservativeRirAdd') : 0) + Math.max(0, ...t.slots.map((s) => wholeOr(s.item.slot.extraRir, 0)));
    const floor = reserveHeld(V) ? R.get('effort.healthMinRir') : 0;
    const low = Math.min(cap, Math.max(floor, hLo + adds));
    const high = Math.min(cap, Math.max(floor, hHi + adds));
    for (const [what, effort] of sources.slice(0, 2)) {
      if (!isObject(effort) || !Number.isInteger(effort.rirMin) || !Number.isInteger(effort.rirMax)) continue;
      if (effort.rirMin < low || effort.rirMax > high) problems.push(`${what}_outside_hypertrophy`);
    }
  }
  if (problems.length > 0) {
    const shown = isObject(track.rx.effort) ? `${track.rx.effort.rirMin}-${track.rx.effort.rirMax}` : 'none';
    const unique = [...new Set(problems)];
    const why = [...new Set(unique.map((p) => effortText(p, cap, heavyMin, R.get('effort.hypertrophyRir'))))].join('; ');
    sink.add('EFFORT', 'block', scope, { ...base, problems: unique, effort: isObject(track.rx.effort) ? { ...track.rx.effort } : null, rendered: t.rendered.rx?.effort ?? null }, `${name} has an effort target of ${shown} reps in reserve that the rules do not allow: ${why}.`);
  }
  if (reserveHeld(V) && lowest !== null) {
    const minimum = R.get('effort.healthMinRir');
    if (lowest < minimum) {
      const why = V.healthLimited ? 'with the health answers' : 'until a professional clears you, your age keeps the plan moderate:';
      sink.add('HEALTH_EFFORT', 'block', scope, { ...base, rirMin: lowest, minimum }, `${name} targets ${lowest} reps in reserve; ${why} every set keeps at least ${minimum} in reserve and none goes to failure.`);
    }
  }
}

// C3 and C19 (DESIGN.md 8.12): every set keeps `effort.healthMinRir` in reserve and none goes to failure with a health
// flag or the reason `minor`, and under `medicalPrescription` (D-052) for every medical conservative reason, an older
// beginner's included, as the generator and recalculation prescribe it.
function reserveHeld(V) {
  return V.healthLimited || V.medical;
}

function effortText(problem, cap, heavyMin, [hLo, hHi]) {
  if (problem.endsWith('_missing')) return 'every set needs an effort target';
  if (problem.includes('_outside_0_')) return `reps in reserve run from 0 to at most ${cap}, the low end first`;
  if (problem === 'failure_not_allowed') return 'only a failure-safe isolation or machine exercise goes to failure, never for a beginner, a heavy compound or with health limits';
  if (problem === 'heavy_compound') return `heavy compound lifts stay at least ${heavyMin} rep${heavyMin === 1 ? '' : 's'} short of failure`;
  if (problem.endsWith('_outside_hypertrophy')) return `hypertrophy sets end ${hLo} to ${hHi} reps from failure before the conservative, injury and health additions`;
  return problem;
}

function medicalRepText(problem, floor) {
  if (problem === 'medical_top_set') return 'no heavy top set';
  if (problem === 'medical_strength_reps') return 'no strength-range reps';
  if (problem === 'medical_below_floor') return `every rep range starts at ${floor} reps or more (fewer only where the exercise cannot reach them)`;
  return problem;
}

function repSchemeText(problem, limit, [sLo, sHi]) {
  if (problem === 'method_type') return 'the progression method does not fit the exercise type';
  if (problem === 'no_seconds') return 'timed work needs whole seconds per set';
  if (problem === 'no_distance') return 'a carry by distance needs whole metres per set';
  if (problem === 'reps_on_duration' || problem === 'reps_on_carry') return 'timed work and carries carry no reps';
  if (problem === 'mixed_sets') return 'ramp sets with reps cannot precede timed sets';
  if (problem === 'type_unsupported') return 'the exercise type is not one plans use';
  if (problem === 'method_unknown') return 'the progression method is unknown';
  if (problem === 'no_top_set') return 'a top-set scheme needs its top set';
  if (problem.endsWith('_invalid')) return 'rep ranges are whole numbers from 1, the low end first';
  if (problem.includes('_above_')) return `the range ends above ${limit} reps, the limit for this kind of exercise`;
  if (problem.endsWith('_not_strength')) return `strength sets stay within ${sLo} to ${sHi} reps`;
  if (problem === 'warmup_reps') return 'ramp sets need whole reps';
  return problem;
}

function heavyTrack(track, entry) {
  return track.method === 'top_backoff' || track.method === 'linear' || entry?.role === 'main' || track.role === 'main';
}

// A 0 RIR lower bound (C19) and the failure-low-risk isolation row ([GEN 2.7]): a failure-low-risk entry for a
// non-beginner, never with a health flag, the reason `minor` or another medical reason (8.12 `medicalPrescription`).
function zeroAllowed(V, entry) {
  return entry !== null && entry !== undefined && entry.failure?.lowRisk === true && !V.beginner && !reserveHeld(V);
}

function checkLoads(V, t, scope, base, name, sink) {
  const { track, entry } = t;
  const R = V.R;
  const unit = unitFor(V, entry);
  const loads = [
    ['load', track.rx.load],
    ['backoff', track.rx.backoff?.load],
    ['rendered', t.rendered.rx?.load],
    ['renderedBackoff', t.rendered.rx?.backoff?.load],
  ];
  for (const [field, c] of loads) {
    if (c === null || c === undefined) continue;
    const problems = [];
    const grid = isObject(track.grid) ? track.grid : null;
    if (!UNITS.has(track.unit)) problems.push('unit_invalid');
    else if (unit !== null && track.unit !== unit) problems.push('not_user_unit');
    if (grid === null) {
      problems.push('no_grid');
    } else {
      if (grid.unit !== undefined && grid.unit !== track.unit) problems.push('grid_unit');
      if (!Number.isInteger(c)) {
        problems.push('not_whole');
      } else {
        let onGrid = false;
        try {
          onGrid = isOnGrid(grid, c);
        } catch (error) {
          if (!(error instanceof EngineError)) throw error;
          problems.push('grid_invalid');
        }
        if (!onGrid && !problems.includes('grid_invalid')) problems.push('off_grid');
      }
    }
    if (UNITS.has(track.unit) && Number.isInteger(c)) {
      const kg = cToKg(c, track.unit, R);
      if (!isFiniteNumber(kg)) problems.push('weight_not_finite');
      else {
        if (kgToC(kg, track.unit, R) !== c) problems.push('round_trip');
        if (track.unit === 'lb' && Math.round(hevyShows(kg, 'lb', R) * C_PER_UNIT) !== c) problems.push('display');
      }
    }
    if (problems.length > 0) {
      sink.add('LOAD_NOT_ROUND', 'block', scope, { ...base, field, load: c, unit: track.unit ?? null, userUnit: unit, problems }, `${name} is prescribed ${loadText(c, track.unit)}, which is not a load on its equipment steps in your unit (${unit ?? 'unknown'}): ${problems.join(', ')}.`);
    }
  }
}

// 8.4: the equipment answer's unit for the load class (for an added load with no answer of its own, the answer of the
// class its kit holds, dumbbell or kettlebell), else the exercise's unit vote, else the account's.
function unitFor(V, entry) {
  const p = V.profile;
  if (entry !== null && entry !== undefined) {
    const loadClass = loadClassFor(entry, V.ix);
    const answer = loadClass === null ? null : p.equipment?.grids?.[loadClass];
    if (isObject(answer) && UNITS.has(answer.unit)) return answer.unit;
    const kitClass = loadClass === 'added_load' ? KIT_ANSWER_CLASS[addedLoadKit(entry, V.pool.inventory, V.ix)] : undefined;
    const kitAnswer = kitClass === undefined ? null : p.equipment?.grids?.[kitClass];
    if (isObject(kitAnswer) && UNITS.has(kitAnswer.unit)) return kitAnswer.unit;
    const per = unitName(p.units?.perEntry?.[entry.id]);
    if (per !== null) return per;
  }
  return unitName(p.units?.weight) ?? 'kg';
}

function unitName(u) {
  if (u === 'kg') return 'kg';
  if (u === 'lb' || u === 'lbs') return 'lb';
  return null;
}

function checkInvariants(V, t, scope, base, name, sink) {
  const { track } = t;
  const rx = track.rx;
  if (!REP_METHODS.has(track.method)) return;
  const problems = [];
  const params = { ...base, repRange: rx.repRange ?? null, target: rx.target ?? null };
  const shown = intRange(rx.repRange);
  if (track.method === 'double') {
    const b = intRange(track.base.repRange);
    if (b !== null) {
      const { top, error } = rangeTop(V, t);
      if (error !== null) {
        problems.push('top_unknown');
        params.reason = error;
      } else {
        params.expected = [b[0], top];
        if (shown === null || shown[0] !== b[0] || shown[1] !== top) problems.push('range_not_top');
      }
    }
  }
  const target = track.method === 'top_backoff' && isObject(rx.topSet) && rx.topSet.target !== undefined ? rx.topSet.target : rx.target;
  if (shown !== null && !(Number.isInteger(target) && target >= shown[0] && target <= shown[1])) problems.push('target_outside');
  if (problems.length > 0) {
    const expected = Array.isArray(params.expected) ? ` (here ${params.expected[0]}-${params.expected[1]})` : '';
    const unknown = params.reason !== undefined ? ` The top of its range cannot be computed: ${params.reason}` : '';
    sink.add('PROGRESSION_INVARIANT', 'block', scope, { ...params, problems }, `${name} breaks a progression invariant (${problems.join(', ')}): a double-progression range runs from its low end to the top its load gives${expected}, and the rep target lies inside the range.${unknown}`);
  }
}

// [PRO 2.2] top(L), capped at C18's limit for the same rep class C18 uses (the compound limit when none is known, as
// G5 assumes), so the two checks never contradict each other; a grid or load the shared modules cannot read is the
// plan's problem, reported rather than thrown.
function rangeTop(V, t) {
  const { track } = t;
  const bw = isFiniteNumber(track.bodyweight) && track.bodyweight > 0 ? track.bodyweight : bodyweightC(V, track.unit);
  const repClass = repClassOf(t.anatomy, V.ix) ?? 'compound';
  try {
    return { top: topOfRange(track, track.rx.load ?? null, { repClass, bodyweightC: bw }, V.R).top, error: null };
  } catch (error) {
    if (error instanceof EngineError || error instanceof TypeError || error instanceof RangeError) return { top: null, error: messageOf(error) };
    throw error;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// C7 to C12 volume, frequency, neglected areas, balance and the full-body rule

function checkVolume(V, sink) {
  const R = V.R;
  const sessions = V.active.map((s) => ({
    id: s.key,
    exercises: timedItems(V, s).map(({ x, t }) => ({
      entryId: x.entry !== null ? x.entry.id : null,
      templateId: typeof x.slot.templateId === 'string' ? x.slot.templateId : '',
      sets: [...listOf(x.slot.warmups).map(() => ({ type: 'warmup' })), ...Array.from({ length: wholeOr(t.track.rx.sets, 0) }, () => ({ type: 'normal' }))],
    })),
  }));
  const ctx = { db: V.db, taxonomy: V.taxonomy, rules: R, restrictedSides: V.pool.restrictedSides };
  if (isObject(V.resolution.templateToEntry)) ctx.resolution = V.resolution;
  if (V.links !== null) ctx.links = V.links;
  if (V.catalog !== null) ctx.catalog = V.catalog;
  let report;
  try {
    report = countWeek(sessions, 'plan', ctx);
  } catch (error) {
    if (!(error instanceof EngineError)) throw error;
    sink.add('VOLUME_UNKNOWN', 'block', {}, { reason: messageOf(error) }, `the weekly sets per muscle cannot be counted: ${messageOf(error)}`);
    return;
  }
  const D = report.D;
  const checked = checkedMuscles(V.profile, V.pool, V.taxonomy);
  for (const m of checked) {
    const row = report.muscles[m];
    const half = 2 * row.scaled;
    const { floor, ceiling } = bandHalves(V.band, V.ix, m);
    const sets = row.scaled / D;
    if (row.scaled <= TOLERANCE) {
      sink.add('MUSCLE_ZERO', 'block', { muscle: m }, { sets: 0 }, `${muscleText(m)} get no working sets in the week; a major muscle is trained unless you exclude it.`);
    }
    if (half < floor * D - TOLERANCE) {
      sink.add('VOLUME_BELOW_FLOOR', 'decision', { muscle: m }, { sets, floor: floor / 2 }, `${muscleText(m)} get ${setsText(sets)} a week, below the floor of ${setsText(floor / 2)} for this profile.`);
    }
    if (half > ceiling * D + TOLERANCE) {
      sink.add('VOLUME_ABOVE_CEILING', 'decision', { muscle: m }, { sets, ceiling: ceiling / 2 }, `${muscleText(m)} get ${setsText(sets)} a week, above the ceiling of ${setsText(ceiling / 2)} for this profile.`);
    }
  }
  excusedFindings(V, sink);
  checkFrequency(V, report, checked, sink);
  checkNeglected(V, report, checked, sink);
  checkBalance(V, report, sink);
  if (V.fullBodyPlan) checkFullBody(V, report, checked, sink);
}

function excusedFindings(V, sink) {
  const excluded = new Set(listOf(V.profile.excludedMuscles));
  const optedOut = new Set(listOf(V.profile.optOuts));
  for (const g of listOf(V.taxonomy.neglectedGroups)) if (optedOut.has(g?.id)) for (const m of listOf(g.muscles)) excluded.add(m);
  for (const m of V.pool.excused) {
    if (!excluded.has(m)) sink.add('MUSCLE_EXCUSED', 'tradeoff', { muscle: m }, {}, `${muscleText(m)} have no safe direct exercise with your equipment and injury answers, so they are trained only through other exercises.`);
  }
}

function checkFrequency(V, report, checked, sink) {
  if (V.profile.schedule.days < 2) return;
  const minSessions = V.R.get('frequency.minSessions');
  for (const m of checked) {
    const trained = report.muscles[m].sessionsTrained;
    if (trained >= minSessions * report.D - TOLERANCE) continue;
    const may = maySessions(V, m);
    const severity = may < minSessions ? 'tradeoff' : 'decision';
    sink.add('FREQUENCY_ONCE', severity, { muscle: m }, { sessions: trained / report.D, maySessions: may, minSessions }, `${muscleText(m)} are trained in ${trained / report.D} session${trained / report.D === 1 ? '' : 's'} a week; the aim is at least ${minSessions}${severity === 'tradeoff' ? ', which this split cannot give' : ''}.`);
  }
}

function maySessions(V, m) {
  let n = 0;
  for (const s of V.active) {
    const allowed = allowedMuscles(V, s);
    if (allowed !== null && !allowed.has(m)) continue;
    const fits = V.pool.pool.some((e) => creditedPrimaries(e).includes(m)
      && (allowed === null || listOf(e.muscles?.primary).every((p) => allowed.has(p))));
    if (fits) n += 1;
  }
  return n;
}

function allowedMuscles(V, s) {
  if (s.kind === 'CUSTOM') {
    const spec = listOf(V.profile.customSessions)[s.index];
    return isObject(spec) && Array.isArray(spec.muscles) ? new Set(spec.muscles) : null;
  }
  const kinds = optionalRule(V.R, 'split.kinds');
  const rule = isObject(kinds) ? kinds[s.kind] : undefined;
  if (!isObject(rule) || rule.muscles === 'all' || !Array.isArray(rule.muscles)) return null;
  return new Set(rule.muscles);
}

function checkNeglected(V, report, checked, sink) {
  const ids = new Set(listOf(V.R.get('volume.neglectedGroups')));
  const optedOut = new Set(listOf(V.profile.optOuts));
  const min = V.R.get('volume.neglectedDirectMin');
  for (const g of listOf(V.taxonomy.neglectedGroups)) {
    if (!isObject(g) || !ids.has(g.id) || optedOut.has(g.id)) continue;
    if (!listOf(g.muscles).some((m) => checked.includes(m))) continue;
    const direct = report.directByGroup[g.id] ?? 0;
    if (direct < min * report.D - TOLERANCE) {
      sink.add('NEGLECTED_MISSING', 'decision', { group: g.id }, { direct: direct / report.D, min }, `the commonly neglected area ${muscleText(g.id)} gets ${setsText(direct / report.D)} of direct work a week, below ${setsText(min)}.`);
    }
  }
}

function checkBalance(V, report, sink) {
  const pairs = { pushPull: ['push', 'pull'], kneeHip: ['knee', 'hip'] };
  for (const check of ['pushPull', 'kneeHip']) {
    const verdict = report.balance[check];
    const [a, b] = pairs[check];
    const sides = { [a]: report.sides[a] / report.D, [b]: report.sides[b] / report.D };
    const deficient = report.sides[a] < report.sides[b] ? a : b;
    if (verdict === 'fail') {
      sink.add('BALANCE_OUT_OF_TOLERANCE', 'decision', { check }, { sides, deficient }, `${a} and ${b} work are out of balance (${setsText(sides[a])} ${a} against ${setsText(sides[b])} ${b} a week).`);
    } else if (verdict === 'waived') {
      sink.add('BALANCE_WAIVED', 'tradeoff', { check }, { sides, deficient, reason: 'injury' }, `${a} and ${b} work are out of balance because the injury handling limits the ${deficient} side; the healthy side is not cut to match.`);
    }
  }
}

function checkFullBody(V, report, checked, sink) {
  const check = fullBodyCheck(report, null, { rules: V.R, taxonomy: V.taxonomy, checked, db: V.db, pool: V.pool });
  for (const s of V.active) {
    const waived = new Set(listOf(check.slotsWaived[s.key]));
    for (const slot of listOf(check.slotsMissing[s.key])) {
      const anchor = ANCHOR_OF_SLOT[slot] ?? slot;
      if (waived.has(slot)) {
        sink.add('PATTERN_WAIVED', 'tradeoff', { session: s.key, anchor }, { reason: 'injury' }, `routine ${s.key} has no ${anchor} exercise because the injury handling removed every one; safety comes before the full-body rule.`);
      } else {
        sink.add('PATTERN_WAIVED', 'decision', { session: s.key, anchor }, { reason: 'no_exercise' }, `routine ${s.key} has no ${anchor} exercise, which every full-body session needs.`);
      }
    }
  }
  for (const failure of check.pairFailures) {
    for (const m of failure.missing) {
      sink.add('COVERAGE_GAP', 'decision', { muscle: m, pair: [...failure.pair] }, {}, `${failure.pair.length > 1 ? `sessions ${failure.pair.join(' and ')} together leave` : `session ${failure.pair[0]} leaves`} ${muscleText(m)} untrained, so a missed day would skip them.`);
    }
  }
  if (check.countBelowFour) {
    const minimum = V.R.get('fullBody.minExercises');
    sink.add('COUNT_TOO_SMALL', 'decision', {}, { minimumForPatterns: minimum }, `a full-body session needs at least ${minimum} exercises to cover the knee, hip, push and pull patterns.`);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// C21 must-includes

function checkMustIncludes(V, sink) {
  const present = new Set(V.active.flatMap((s) => s.items.map((x) => x.slot.entryId)));
  const removed = new Map(V.pool.removed.map((r) => [r.entryId, r.reason]));
  for (const id of [...new Set(listOf(V.profile.preferences?.mustInclude))].sort(byCodeUnits)) {
    if (present.has(id)) continue;
    const entry = V.db.entries.get(id) ?? null;
    if (entry === null || !V.pool.byId.has(id)) {
      const reason = entry === null ? 'not_in_database' : (removed.get(id) ?? 'not_in_pool');
      sink.add('MUST_INCLUDE_UNAVAILABLE', 'decision', { entryId: id }, { reason }, `your must-include ${entry === null ? id : entryTitle(V, entry)} cannot be planned (${reason}).`);
    } else {
      sink.add('MUST_INCLUDE_NO_SLOT', 'decision', { entryId: id }, {}, `your must-include ${entryTitle(V, entry)} is not in the plan.`);
    }
  }
}

// ---------------------------------------------------------------------------------------------------------------
// C14 notes and C26 the pain rule

// C14 and C26 on every active session but those `held` names, whose notes this run does not send. The STOP line is
// placed as the merge places it (`written`, 4.18), and a note whose refresh the hard cap skips is taken as it is sent:
// only NOTE_AT_CAP is derived for it.
function checkNotes(V, sink) {
  for (const s of V.active) {
    if (V.held.has(s.key)) continue;
    const written = V.written === null ? undefined : V.written.get(s.key);
    const rendered = new Map();
    const contexts = new Map();
    for (const x of s.items) {
      if (!x.managed || x.slot.noteMode !== 'generated') continue;
      const t = V.tracks.get(x.slot.trackId);
      if (t === undefined || t.track !== x.track || t.rendered.rx === null) continue;
      const scope = { session: s.key, slot: x.key };
      try {
        const nctx = noteContextOf(V, s, x, t);
        rendered.set(x.key, { without: renderExerciseNote(x.slot, nctx), with: renderExerciseNote(x.slot, { ...nctx, safetyLine: true }) });
        contexts.set(x.key, nctx);
      } catch (error) {
        if (!(error instanceof EngineError || error instanceof TypeError || error instanceof RangeError)) throw error;
        sink.add('NOTE_RENDER_FAILED', 'block', scope, { entryId: x.slot.entryId ?? null, reason: messageOf(error) }, `the note of ${exerciseName(V, x)} in routine ${s.key} cannot be written: ${messageOf(error)}`);
      }
    }
    let placed = null;
    let failed = false;
    try {
      placed = placeStopLine(s.session, rendered, V.R, written);
    } catch (error) {
      if (!(error instanceof TypeError || error instanceof RangeError)) throw error;
      failed = true;
      sink.add('STOP_LINE_MISSING', 'block', { session: s.key }, { reason: messageOf(error) }, `the pain rule cannot be placed in routine ${s.key}: ${messageOf(error)}`);
    }
    if (placed === null && !failed) stopLineMissing(V, s, written, sink);
    for (const [key, pair] of rendered) {
      const x = s.items.find((item) => item.key === key);
      const nctx = contexts.get(key);
      const here = placed !== null && placed.slot === key;
      let note = here ? pair.with : pair.without;
      if (here && placed.mode === 'overBudget') note = renderExerciseNote(x.slot, { ...nctx, safetyLine: true, stopOutsideBudget: true });
      if (measureOf(written, key)?.capped === true) checkCappedNote(V, s, x, note, nctx, sink);
      else checkNote(V, s, x, note, nctx, here, sink);
    }
    checkRoutineNote(V, s, sink);
  }
}

// C26: with `written`, a routine whose managed notes all lie at the hard cap without our intact STOP line cannot carry
// the pain rule; the finding names the notes to shorten in the app (5.1). Without it, the session has no managed
// exercise (C6 blocks too).
function stopLineMissing(V, s, written, sink) {
  const managed = s.items.filter((x) => x.managed).map((x) => x.key);
  if (written !== undefined && managed.length > 0) {
    const cap = V.R.get('notes.hardCapChars');
    sink.add('STOP_LINE_MISSING', 'block', { session: s.key }, { reason: 'hard_cap', slots: managed, hardCapChars: cap }, `no exercise note of routine ${s.key} can take the pain rule (STOP line) within the ${cap}-character limit of a note, and none carries it; shorten one of its notes in the app (${managed.join(', ')}).`);
    return;
  }
  sink.add('STOP_LINE_MISSING', 'block', { session: s.key }, {}, `routine ${s.key} has no planned exercise whose note can carry the pain rule (STOP line).`);
}

// C14, 10.2: a note whose refresh the hard cap skips is sent as Hevy holds it, so none of its lines is checked against
// a fresh render or the budget; NOTE_AT_CAP holds back its routine when the skipped refresh would hide a safety change:
// the stored DO line, the only carrier of the effort target, is missing or differs from this run's DO line other than
// in its rep target (`doLinesOf`), or a stored HOW or SWAP line's recorded inputs are no longer safe (10.6).
function checkCappedNote(V, s, x, note, nctx, sink) {
  const pushed = V.pushed[s.key];
  const stored = isObject(pushed?.generatedLines?.[x.key]) ? pushed.generatedLines[x.key] : {};
  const inputs = isObject(pushed?.generatedInputs?.[x.key]) ? pushed.generatedInputs[x.key] : null;
  const labels = [];
  if (typeof stored.DO !== 'string' || !doLinesOf(V, x, note, nctx).has(lineText(stored.DO))) labels.push('DO');
  if (storedHowUnsafe(V, x, stored.HOW, inputs)) labels.push('HOW');
  if (storedSwapUnsafe(V, x, stored.SWAP, inputs)) labels.push('SWAP');
  if (labels.length === 0) return;
  sink.add('NOTE_AT_CAP', 'block', { session: s.key, slot: x.key }, { labels }, `the note of ${exerciseName(V, x)} in routine ${s.key} is at Hevy's note limit, so this run cannot refresh its ${labels.join(', ')} line${labels.length === 1 ? '' : 's'}, which ${labels.length === 1 ? 'carries' : 'carry'} a safety change; routine ${s.key} waits until the note is shortened in the app.`);
}

// This run's DO line in both of its compaction forms (10.2: levels 0 and 1 keep the long effort and find-weight
// phrases, levels 2 and 3 the short ones), so a change of level alone, from a longer PROGRESS line or a STOP line that
// moved, is no change of what DO prescribes; the forms come from renders that only the budget separates. Each form is
// also rendered at every rep target its range allows (`repTargets`), so a stored DO that differs from this run's only
// in its aim ("8-12 (aim for 10)", 10.1), written before the target moved or before DO stated one, matches: the target
// is the progression's next rep goal inside the range that the set rows already hold, never an effort, a reserve, a
// set count, a range or a rest, so a skipped refresh that leaves it stale hides no safety change (C14, 10.2) and is
// the preview's NOTE_REFRESH_SKIPPED, not NOTE_AT_CAP, which would otherwise hold back the routine at every run that
// raises the target (Stage 6 finding N4).
function doLinesOf(V, x, note, nctx) {
  const lines = new Set([lineText(note.lines.DO)]);
  const rxs = repTargets(nctx.rx, Math.max(V.R.get('loadReps.maxReps'), V.R.get('loadReps.smallIsolationMaxReps')));
  for (const budget of [Number.MAX_SAFE_INTEGER, 1]) {
    const R = Object.freeze({ ...V.R, get: (key) => (key === 'notes.exerciseBudgetChars' ? budget : V.R.get(key)) });
    for (const rx of rxs) {
      try {
        lines.add(lineText(renderExerciseNote(x.slot, { ...nctx, rx, R }).lines.DO));
      } catch (error) {
        if (!(error instanceof EngineError || error instanceof TypeError || error instanceof RangeError)) throw error;
      }
    }
  }
  return lines;
}

// The rendered prescription at each rep target of its ranges: the straight sets' `target` across `repRange`, the top
// set's across its own range (`topSet.repRange`, else `repRange`), each only where that range is a real range that
// ends within C18's highest limit (`maxReps`): a target that is the prescribed reps itself (no range) is never varied,
// and a range past the limit, which C18 blocks, is compared as given. The prescription as given comes first.
function repTargets(rx, maxReps) {
  if (!isObject(rx)) return [rx];
  const top = isObject(rx.topSet) ? rx.topSet : null;
  const straight = wholeRange(rx.repRange, maxReps);
  const topRange = top === null ? null : wholeRange(top.repRange ?? rx.repRange, maxReps);
  const targets = new Set();
  for (const range of [straight, topRange]) {
    if (range !== null) for (let t = range[0]; t <= range[1]; t += 1) targets.add(t);
  }
  const out = [rx];
  for (const t of targets) {
    out.push({ ...rx, target: straight === null ? rx.target : t, topSet: topRange === null ? rx.topSet : { ...top, target: t } });
  }
  return out;
}

function wholeRange(range, maxReps) {
  const whole = Array.isArray(range) && range.length === 2 && Number.isInteger(range[0]) && Number.isInteger(range[1]);
  return whole && range[0] >= 1 && range[0] <= range[1] && Number.isFinite(maxReps) && range[1] <= maxReps ? range : null;
}

// A stored HOW is unsafe when its recorded caution set differs from the slot's, its inputs were not recorded, or it
// used a dropped phrase; with no stored HOW at all, a slot that must carry a caution has none of ours in Hevy (C2).
function storedHowUnsafe(V, x, line, inputs) {
  const cautions = listOf(x.slot.cautionIds);
  if (typeof line !== 'string') return cautions.length > 0;
  if (inputs === null || !Array.isArray(inputs.cautionIds)) return true;
  if (!sameMembers(inputs.cautionIds, cautions)) return true;
  return usesDroppedPhrase(V, line, howPhraseKeys(x.entry, [...new Set([...inputs.cautionIds, ...cautions])]));
}

// A stored SWAP is unsafe when its inputs were not recorded, `carriedSwapSafe` fails (a swap it names no longer passes
// the pool or is one the database ranks only as harder than the entry, `isHarderSwap`, or a swap it offers for pain is
// now harsher than the entry), or it used a dropped phrase.
function storedSwapUnsafe(V, x, line, inputs) {
  if (typeof line !== 'string') return false;
  if (inputs === null || !Array.isArray(inputs.swapIds)) return true;
  if (!swapLineSafe(V, x, line, inputs.swapIds)) return true;
  return usesDroppedPhrase(V, line, swapPhraseKeys(x.entry, x.slot, inputs.swapIds));
}

// 10.1 and 10.6 (D-088): `carriedSwapSafe` with this run's pool, database and phrasebook.
function swapLineSafe(V, x, line, swapIds) {
  return carriedSwapSafe(line, swapIds, { entry: x.entry, inPool: (id) => V.pool.byId.has(id), db: V.db, phrasebook: V.notePhrasebook });
}

// The phrase keys a HOW or SWAP line can have been rendered from (4.18): the label, the entry's setup, cues and
// cautions (a transient slot's general HOW), the names of its swaps and alternatives and the swap phrases.
function howPhraseKeys(entry, cautionIds) {
  const keys = [phraseKey.label('HOW')];
  if (entry === null) return [...keys, 'how.general'];
  keys.push(phraseKey.setup(entry.id));
  listOf(entry.note?.cues).forEach((_, i) => keys.push(phraseKey.cue(entry.id, i)));
  for (const id of cautionIds) if (typeof id === 'string') keys.push(phraseKey.caution(entry.id, id));
  return keys;
}

function swapPhraseKeys(entry, slot, swapIds) {
  const ids = new Set([...listOf(entry?.swaps).map((w) => w?.entryId), ...listOf(slot.alternatives), ...swapIds]);
  return [phraseKey.label('SWAP'), ...SWAP_PHRASES, ...[...ids].filter((id) => typeof id === 'string').map((id) => phraseKey.name(id))];
}

// 10.7: a phrase dropped after a later report taints every line that holds its text (a dropped key without its text,
// every line that could have used it), as the renderer reads `phrasebook.dropped`.
function usesDroppedPhrase(V, line, keys) {
  const dropped = droppedPhrases(V.notePhrasebook);
  for (const key of keys) {
    if (!dropped.has(key)) continue;
    const text = dropped.get(key);
    if (text === null || line.includes(text)) return true;
  }
  return false;
}

function droppedPhrases(phrasebook) {
  const out = new Map();
  const given = phrasebook?.dropped;
  if (Array.isArray(given)) {
    for (const key of given) if (typeof key === 'string') out.set(key, null);
  } else if (isObject(given)) {
    for (const [key, text] of Object.entries(given)) out.set(key, typeof text === 'string' && lineText(text) !== '' ? lineText(text) : null);
  }
  return out;
}

function lineText(text) {
  return typeof text === 'string' ? text.normalize('NFC').trim() : '';
}

function sameMembers(a, b) {
  const left = new Set(a);
  const right = new Set(b);
  return left.size === right.size && [...left].every((v) => right.has(v));
}

function noteContextOf(V, s, x, t) {
  const { slot, entry } = x;
  return {
    entry,
    rx: t.rendered.rx,
    unit: t.track.unit,
    swaps: swapsOf(V, s, x),
    instruction: V.instructions.get(x.key) ?? null,
    cautionIds: listOf(slot.cautionIds).filter((id) => typeof id === 'string'),
    stressByRegion: entry === null ? {} : (V.pool.mods.get(entry.id)?.stressByRegion ?? injuryModification(entry, V.pool.injuries, V.R, V.ix).stressByRegion),
    safetyLine: false,
    breathing: breathingRule(V.profile),
    carried: carriedOf(V, s, x),
    userOwned: listOf(V.userOwned[s.key]?.[x.key]).filter((label) => CARRIED.includes(label)),
    phrasebook: V.notePhrasebook,
    R: V.R,
  };
}

// 10.6: a stored HOW or SWAP stays unless the exercise changed, the slot's caution set differs from the one HOW was
// rendered from, or SWAP fails `carriedSwapSafe` (a swap it names no longer passes the pool or is one the database
// ranks only as harder than the entry, `isHarderSwap`, or its pain route, D-088's option 2 or every name of a D-038
// list, is now harsher than the entry); the renderer applies the remaining triggers.
function carriedOf(V, s, x) {
  if (V.mode === 'build' || V.refreshNotes) return {};
  const pushed = V.pushed[s.key];
  const stored = pushed?.generatedLines?.[x.key];
  const inputs = pushed?.generatedInputs?.[x.key];
  if (!isObject(stored) || !isObject(inputs)) return {};
  const head = listOf(pushed?.baseline?.exercises).find((e) => isObject(e) && e.trackKey === x.key);
  if (!isObject(head) || head.templateId !== x.slot.templateId) return {};
  const carried = {};
  const recorded = listOf(inputs.cautionIds);
  const current = listOf(x.slot.cautionIds);
  const sameCautions = recorded.length === current.length && recorded.every((id) => current.includes(id));
  if (typeof stored.HOW === 'string' && sameCautions) carried.HOW = stored.HOW;
  if (typeof stored.SWAP === 'string' && Array.isArray(inputs.swapIds) && swapLineSafe(V, x, stored.SWAP, inputs.swapIds)) carried.SWAP = stored.SWAP;
  return carried;
}

// 10.1 through the shared `noteSwapsFor` (D-088): option 1, any available swap, same stimulus on other equipment
// first, and the joint-friendly option 2, no harsher than the entry, the slot's alternatives filling in, and for a
// transient slot after them the pool-safe entries of its override's pattern (8.11); available means passing the pool
// and not already in the session (read from `db`).
function swapsOf(V, s, x) {
  const alternatives = [...listOf(x.slot.alternatives), ...(x.entry === null ? transientCandidates(V, x) : [])];
  return noteSwapsFor(x.entry, {
    selfId: typeof x.slot.entryId === 'string' ? x.slot.entryId : null,
    alternatives,
    sessionEntryIds: s.items.map((item) => item.slot.entryId),
    inPool: (id) => V.pool.byId.has(id),
    db: V.db,
  }, (id) => entryTitle(V, V.db.entries.get(id)));
}

function transientCandidates(V, x) {
  const override = V.links?.overrides?.[x.slot.templateId];
  if (!isObject(override) || typeof override.pattern !== 'string') return [];
  const primary = new Set(listOf(override.primary));
  const candidates = V.pool.pool.filter((e) => e.movementPattern === override.pattern && listOf(e.muscles?.primary).some((m) => primary.has(m)));
  const keyCtx = {
    rules: V.R,
    ix: V.ix,
    injuries: V.pool.injuries,
    loved: new Set(listOf(V.profile.preferences?.loved)),
    disliked: new Set(listOf(V.profile.preferences?.disliked)),
    fit: V.beginner || V.conservative,
    conservative: V.conservative,
    history: new Map(),
    usage: new Map(),
    beginner: V.beginner,
  };
  const spec = { family: override.pattern, groups: [override.pattern] };
  return candidates
    .map((e) => ({ id: e.id, key: selectionKey(e, spec, keyCtx) }))
    .sort((a, b) => compareKeys(a.key, b.key))
    .map((c) => c.id);
}

function checkNote(V, s, x, note, nctx, carriesStop, sink) {
  const scope = { session: s.key, slot: x.key };
  const name = exerciseName(V, x);
  const budget = V.R.get('notes.exerciseBudgetChars');
  if (note.overBudget) {
    sink.add('NOTE_OVER_BUDGET', 'block', scope, { entryId: x.slot.entryId ?? null, length: note.length, budget, level: note.level }, `the note of ${name} in routine ${s.key} is ${note.length} characters even at its shortest; notes hold at most ${budget}.`);
  }
  const expected = carriesStop ? [...NOTE_LABELS, STOP_LABEL] : NOTE_LABELS;
  const labels = Object.keys(note.lines);
  const wrong = labels.length !== expected.length || expected.some((label, i) => labels[i] !== label)
    || expected.some((label) => typeof note.lines[label] !== 'string' || LINE_BREAK.test(note.lines[label]) || !note.lines[label].startsWith(`${labelText(V, label)} `));
  if (wrong) {
    sink.add('NOTE_LAYOUT', 'block', scope, { entryId: x.slot.entryId ?? null, labels, expected }, `the note of ${name} in routine ${s.key} must hold exactly ${expected.join(', ')}, one line each, in that order.`);
  }
  const owned = new Set(nctx.userOwned.filter((label) => nctx.carried[label] !== undefined && !listOf(note.renderedAgain).includes(label)));
  const found = new Set();
  for (const label of labels) {
    if (owned.has(label) || typeof note.lines[label] !== 'string') continue;
    for (const banned of breaksOf(note.lines[label], V.text)) found.add(banned);
  }
  if (found.size > 0) {
    sink.add('NOTE_MARKUP', 'block', scope, { entryId: x.slot.entryId ?? null, found: [...found].sort(byCodeUnits) }, `the note of ${name} in routine ${s.key} would contain ${[...found].map((c) => JSON.stringify(c)).join(', ')}, which notes never contain.`);
  }
  if (nctx.carried.SWAP === undefined && namesNoSwap(nctx.swaps)) {
    sink.add('SWAP_NONE', 'info', scope, { entryId: x.slot.entryId ?? null }, `the note of ${name} names no swap: the exercise has no available swap at all (DESIGN.md 10.1, D-088).`);
  }
}

// SWAP_NONE's test of the swaps the note step renders (DESIGN.md 10.1, D-088): `noteSwapsFor` names option 1 whenever
// the exercise has any available swap, so the line names none only when both options are missing; a note that names a
// swap for a busy station but none gentler is no SWAP_NONE, as its line still names an exercise and says "none
// gentler".
function namesNoSwap(swaps) {
  return !isObject(swaps?.first) && !isObject(swaps?.second);
}

function checkRoutineNote(V, s, sink) {
  const scope = { session: s.key };
  let note;
  try {
    note = renderRoutineNote(s.session, {
      planName: V.profile.planName,
      noteVersion: V.noteVersion,
      fullBodyPlan: V.fullBodyPlan,
      warmupSets: V.profile.warmupSets === true,
      phrasebook: V.notePhrasebook,
      R: V.R,
      markers: markersOf(V),
      profile: V.profile,
      taxonomy: V.taxonomy,
      ix: V.ix,
      db: V.db,
      resolution: V.resolution,
    });
  } catch (error) {
    if (!(error instanceof TypeError || error instanceof RangeError || error instanceof EngineError)) throw error;
    sink.add('ROUTINE_NOTE_RENDER_FAILED', 'block', scope, { reason: messageOf(error) }, `the routine note of ${s.key} cannot be written: ${messageOf(error)}`);
    return;
  }
  const budget = V.R.get('notes.routineBudgetChars');
  if (note.overBudget) {
    sink.add('ROUTINE_NOTE_OVER_BUDGET', 'block', scope, { length: note.length, budget }, `the routine note of ${s.key} is ${note.length} characters; it holds at most ${budget}.`);
  }
  const found = new Set();
  for (const line of note.lines) for (const banned of breaksOf(line, V.text)) found.add(banned);
  if (found.size > 0) {
    sink.add('ROUTINE_NOTE_MARKUP', 'block', scope, { found: [...found].sort(byCodeUnits) }, `the routine note of ${s.key} would contain ${[...found].map((c) => JSON.stringify(c)).join(', ')}, which notes never contain.`);
  }
}

// In build mode every translated phrase this plan uses must pass the personal-text check of 10.7 (D-012).
function checkPhrasebook(V, sink) {
  if (V.mode !== 'build' || !isObject(V.phrasebook?.phrases)) return;
  const requests = new Map(phrasesNeeded({ prescription: V.prescription, profile: V.profile }, V.db, null).map((r) => [r.key, r]));
  const markers = markersOf(V);
  for (const key of Object.keys(V.phrasebook.phrases).sort(byCodeUnits)) {
    const text = V.phrasebook.phrases[key];
    const request = requests.get(key);
    if (typeof text !== 'string' || request === undefined) continue;
    const words = findPersonal(text, markers, { phraseKey: key, concerns: listOf(request.concerns) });
    if (words.length > 0) {
      sink.add('PHRASE_PERSONAL', 'block', { phrase: key }, { words }, `the translated phrase ${key} repeats something personal from the profile (${words.join(', ')}); reword it in general terms.`);
    }
  }
}

function labelText(V, label) {
  const key = `label.${label}`;
  const english = EN.phrases[key];
  const own = V.notePhrasebook?.phrases?.[key];
  const dropped = V.notePhrasebook?.dropped;
  const isDropped = Array.isArray(dropped) ? dropped.includes(key) : isObject(dropped) && Object.hasOwn(dropped, key);
  if (typeof own !== 'string' || isDropped) return english;
  const text = own.normalize('NFC').trim();
  return text === '' || LINE_BREAK.test(text) || breaksOf(text, V.text).length > 0 ? english : text;
}

// ---------------------------------------------------------------------------------------------------------------
// Small helpers

function textRules(R) {
  const strings = (key) => listOf(R.get(key)).filter((v) => typeof v === 'string' && v !== '');
  return { forbidden: strings('notes.forbiddenChars'), markers: strings('notes.markupMarkers') };
}

function breaksOf(text, rules) {
  return [...rules.forbidden, ...rules.markers].filter((banned) => text.includes(banned));
}

function phrasebookHash(pb) {
  if (!isObject(pb)) return null;
  if (typeof pb.hash === 'string' && pb.hash !== '') return pb.hash;
  return contentHash(pb);
}

function entryTitle(V, entry) {
  if (!isObject(entry)) return 'an exercise';
  const live = V.resolution.entries[entry.id]?.titleDrift?.live;
  if (typeof live === 'string' && live !== '') return live;
  if (entry.hevy?.status === 'resolved' && typeof entry.hevy.title === 'string') return entry.hevy.title;
  if (typeof entry.hevy?.customTitle === 'string') return entry.hevy.customTitle;
  return typeof entry.name === 'string' ? entry.name : entry.id;
}

function exerciseName(V, x) {
  if (x.entry !== null) return entryTitle(V, x.entry);
  return typeof x.slot.templateId === 'string' ? `the exercise with template ${x.slot.templateId}` : `exercise ${x.key}`;
}

function muscleText(id) {
  return String(id).replaceAll('_', ' ');
}

function setsText(n) {
  const rounded = Math.round(n * 10) / 10;
  return `${rounded} set${rounded === 1 ? '' : 's'}`;
}

function minutesText(sec) {
  return `${Math.round((sec / 60) * 10) / 10} min`;
}

function loadText(c, unit) {
  return Number.isFinite(c) ? `${c / C_PER_UNIT} ${UNITS.has(unit) ? unit : ''}`.trim() : String(c);
}

function optionalRule(R, key) {
  try {
    return R.get(key);
  } catch {
    return undefined;
  }
}

function intRange(range) {
  if (!Array.isArray(range) || range.length !== 2) return null;
  const [lo, hi] = range;
  return Number.isInteger(lo) && Number.isInteger(hi) && lo >= 1 && lo <= hi ? [lo, hi] : null;
}

function positiveInt(v) {
  return Number.isInteger(v) && v >= 1;
}

function wholeOr(v, fallback) {
  return Number.isInteger(v) && v >= 0 ? v : fallback;
}

function isFiniteNumber(v) {
  return typeof v === 'number' && Number.isFinite(v);
}

// Finding params may quote plan values; a non-finite number among them becomes null, so findings stay JSON.
function jsonSafe(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (Array.isArray(value)) return value.map(jsonSafe);
  if (isObject(value)) return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, jsonSafe(v)]));
  return value;
}

function isObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

function listOf(v) {
  return Array.isArray(v) ? v : [];
}

function byCodeUnits(a, b) {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

function describe(value) {
  if (value === undefined) return 'nothing';
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}

function messageOf(error) {
  return typeof error?.message === 'string' ? error.message : String(error);
}

function invalid(message) {
  return fail('INPUT_INVALID', message);
}
