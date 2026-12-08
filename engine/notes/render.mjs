import { createRequire } from 'node:module';
import { aboveG, belowG, ceilG } from '../load/grid.mjs';
import { describedWarmup, routineCooldown } from '../plan/layout.mjs';
import { fail } from '../util/errors.mjs';
import { contextMarkers, findPersonal, phraseKey } from './phrasebook.mjs';

/**
 * Rendering of DESIGN.md section 10: the exercise note (10.1, 10.2, 10.6), the place of the STOP line (10.1) and the
 * routine-level note (10.3), in the user's language through the phrasebook (10.4).
 *
 * @typedef {import('../rules/load.mjs').Rules} Rules
 * @typedef {import('./phrasebook.mjs').Phrasebook} Phrasebook
 * @typedef {import('./phrasebook.mjs').Markers} Markers
 * @typedef {'DO' | 'HOW' | 'PROGRESS' | 'SWAP' | 'STOP'} Label
 * @typedef {object} RenderedRx the rendered prescription ([PRO 4.1] rx through `renderTrack`) plus the fields the note
 *   reads: `load` (C or null), `sets`, `repRange` [lo, hi], `target` (the rep target, which DO states as "(aim for
 *   N)" when it is above `lo`), `effort` {rirMin, rirMax} or null, `topSet` {repRange, target} and `backoff`
 *   {sets, repRange} for a top set, `durationSec`, `distanceM`, `base` (a carry's
 *   base prescription, {distanceM} or {durationSec}), `next` ([PRO 4.8] {allSetsAt, load, restartAt}, loads in C,
 *   with `coarse: 'JUMP_TOO_LARGE'` when the step is too coarse to take without asking; while the load is empty, `load`
 *   null and `step` {min, max}, the load a step adds on the grid in C, equal on an evenly spaced grid; null when no
 *   heavier load exists), `grid` (the track's grid), `restSeconds` (used when the slot has none), and
 *   `lighter: true` or a non-empty `overlays` list under an overlay, with, under an overlay, `baseLoad` (the base's load
 *   in C, or null: what the rendered `load` is compared with, so a note says "lighter" only when the overlay lowered
 *   it) and `overlayKinds` (the covering overlays' kinds, `EASY_WEEK` or `PAIN_REDUCTION`: an overlay other than an easy
 *   week has no end date, so its note says "for now", not "this week"); review finding p3-advanced N9
 * @typedef {{kind: 'find_working_weight', reps: number | null, rir: number | null, seconds?: number | null}
 *   | {kind: 'calibrate', upIfRepsAbove: number | null, downIfRepsBelow: number | null, rir: number | null,
 *   step: number | null, unit?: 'kg' | 'lb' | 's' | null}} NoteInstruction [STR K3], DESIGN.md 4.6: `step` in `unit`
 *   (the display unit of a load, seconds for a hold), null without a load step (a `reps_only` capacity, a carried
 *   nominal load)
 * @typedef {{lines: Partial<Record<Label, string>>, text: string, length: number, level: 0 | 1 | 2 | 3,
 *   overBudget: boolean, renderedAgain: ('HOW' | 'SWAP')[]}} RenderedNote `text` holds the counted lines joined by
 *   LF and `length` its UTF-16 length; a carried line the user owns stays in `lines` but is not counted
 */

const require = createRequire(import.meta.url);
const EN = deepFreeze(require('../../data/notes/en.json'));

const SAFETY_LABEL = 'STOP';
const CARRIED_LABELS = ['HOW', 'SWAP'];
const LEVELS = [0, 1, 2, 3];
const DEEPEST_LEVEL = 3;
const TWO_CUES_FROM_LEVEL = 1;
const SHORT_FORMS_FROM_LEVEL = 2;
const ONE_CAUTION_FROM_LEVEL = 3;
const FULL_CUES = 3;
const COMPACT_CUES = 2;
const MAX_SWAPS = 2;
const SWAP_SEPARATOR = ' / ';
const SECONDS_PER_MINUTE = 60;
const SECONDS_UNIT = 's';
const COARSE_JUMP = 'JUMP_TOO_LARGE';
const EASY_WEEK = 'EASY_WEEK';
const C_PER_UNIT = 100;
const IMPLEMENT_PAIR = 2;
const BP_ONE = 10000;
const BP_PER_PERCENT = 100;
// The forms of a local-only double line (`doubleBody`): in full, without its widening, without its step-back clause.
// Levels 0 and 1 take the full form; from the level before the one that drops a caution, each level tries all three in
// turn (`renderExerciseNote`; final coach finding P7-S7-04).
const FIT_FULL = 0;
const FIT_DOWN = 1;
const FIT_PLAIN = 2;
const FULL_FIT_ONLY = [FIT_FULL];
const ALL_FITS = [FIT_FULL, FIT_DOWN, FIT_PLAIN];
const CLAUSE_GIVES_WAY_FROM_LEVEL = ONE_CAUTION_FROM_LEVEL - 1;
const SAFETY_PLACEMENT = 'first_fitting_generated';
const REGION_ORDER = ['shoulder', 'elbow', 'wrist', 'neck', 'lower_back', 'hip', 'knee', 'ankle'];
const UNITS = new Set(['kg', 'lb']);
const SCHEMES = new Set(['linear', 'double', 'top_backoff', 'duration', 'carry']);
const CARRY_TYPES = new Set(['short_distance_weight', 'weight_duration']);
const LOAD_KIND = new Map([
  ['weight_reps', 'external'],
  ['short_distance_weight', 'external'],
  ['weight_duration', 'external'],
  ['bodyweight_weighted', 'added'],
  ['bodyweight_reps', 'added'],
  ['bodyweight_assisted', 'assistance'],
  ['bodyweight_assisted_reps', 'assistance'],
]);
const PLACEHOLDER = /\{([A-Za-z][A-Za-z0-9]*)\}/g;
const LINE_BREAK = /[\r\n\p{Zl}\p{Zp}]/u;
const SENTENCE_END = /\p{Sentence_Terminal}$/u;
const REPLACED_SETUP = 'setup';
const REPLACED_CUE = /^cue([1-9][0-9]*)$/;
// DESIGN.md 8.12 (D-052): the medical conservative reasons, as `isMedical` of engine/plan/select.mjs lists them (a unit
// test keeps the two lists equal; this module does not import the generator's).
const MEDICAL_REASONS = new Set(['health_flag', 'pregnancy', 'recent_surgery', 'minor', 'older_beginner']);
// 10.1 (Stage 6 P6F-01): a setup, cue or caution of the entry that tells the lifter to brace ("Brace, then unhook.",
// "back braced"), read in the database's English text, whatever language the note is written in.
const BRACING = /\bbrac(?:e|ed|es|ing)\b/i;

/**
 * Renders one exercise note (DESIGN.md 10.1, 10.2): DO, HOW, PROGRESS and SWAP, plus STOP last when `safetyLine` is
 * set, compacted in levels until the note fits `notes.exerciseBudgetChars` (level 1: two cues; level 2: the short
 * effort, reserve, find-your-working-weight, calibration, coarse-step, ceiling and aim forms, and a superset member's
 * rest of 0 s without its "go straight to the superset partner"; level 3: one caution, the region of highest stress,
 * ties by region order), never dropping the rest, a swap name or a cue below two. A hold or a carry whose slot carries
 * the injury reserve (`slot.extraRir` above 0) states it on DO with the reserve phrase, before any other extra (10.1,
 * 8.1 change 133). A loaded type whose grid holds one load (a kit of body weight alone, [0]; one implement) has no
 * weight to find and no load step: DO never says to find one, its week one calibrates the reps on PROGRESS, and its
 * ceiling is the rep cap, named without a weight for an added load of 0 (10.1, review finding p7-local-only N3). HOW
 * leaves out the parts of the entry's note (its setup, or a cue by position) that a caution of the
 * slot's caution set replaces (`caution.noteReplaces`, 10.1), whether or not that caution's own text is on the line,
 * so no setup or cue contradicts a caution. The note is measured as written: carried HOW and SWAP lines (`carried`) at
 * their written length, one the user owns (`userOwned`) not at all. A carried line
 * that cannot stay is rendered again and listed in `renderedAgain`: whether or not the user owns it, when a phrase it
 * used was dropped (`phrasebook.dropped`), when the current character rules (or the current label) reject it, or (HOW)
 * when it holds a setup or cue that a caution of the slot now replaces; when it
 * is counted, when the note does not fit at level 3 with it (HOW first, SWAP only when level 3 is still over with it),
 * after which the note takes the lowest level that fits. A local-only double line's step-back clause (`doubleBody`,
 * final coach finding P7-S7-04) takes the room of the third cue and the long phrases (levels 1 and 2), never a
 * caution or a carried line: from level 2, a note that does not fit leaves out the clause's widening, then the clause,
 * before the next level drops a caution or a carried line is rendered again, and level 3 takes the clause back when
 * the note fits with it there.
 * @param {object} slot the Slot (6c): `entryId`, `templateType`, `scheme`, `restSeconds`, `extraRir`, `alternatives`,
 *   `supersetGroup`
 * @param {object} ctx
 * @param {object | null} ctx.entry the database entry, null for a transient slot (8.11)
 * @param {RenderedRx} ctx.rx
 * @param {'kg' | 'lb'} ctx.unit the exercise's unit
 * @param {(string | {entryId: string, title: string})[] | {first: string | {entryId: string, title: string,
 *   gentle?: boolean} | null, second: string | {entryId: string, title: string} | null}} ctx.swaps the swaps of
 *   10.1, each as a name (used as given) or as {entryId, title} (the phrasebook's display name `name.<entryId>` when it
 *   has one): either a list (`noteSwapIds`, every one no harsher than the exercise), whose first two that hold no
 *   forbidden character or marker are named, or D-088's two options (`noteSwapOptions`): option 1 for a busy or missing
 *   station (`gentle: true` when it too is no harsher than the exercise) and the joint-friendly option 2, the only
 *   pain swap, which the line marks "gentler" unless option 1 is gentle, or replaces with "none gentler; if pain says
 *   stop, skip it today." when there is none
 * @param {NoteInstruction | null} ctx.instruction
 * @param {string[]} ctx.cautionIds the slot's caution set, in HOW order
 * @param {Record<string, number>} ctx.stressByRegion the entry's stress at each reported region (level 3's choice)
 * @param {boolean} ctx.safetyLine whether the STOP line goes on this note
 * @param {boolean} [ctx.breathing] the breathing rule (`breathingRule` of the current profile; Stage 6 P6F-01): the
 *   STOP line also says to breathe out as you lift and never hold the breath (`stop.lineBreathing`), and a note whose
 *   entry coaches bracing (its setup, a cue or a caution of the slot) states it on DO (`extra.breathe`, short from
 *   level 2), after the injury reserve and before the other extras
 * @param {boolean} [ctx.stopOutsideBudget] with `safetyLine`: the note of 10.1's second step, rendered at level 3
 *   with the STOP line written but not counted (left out of `text` and `length`)
 * @param {boolean} [ctx.localOnly] the plan is saved locally only (`hevy.mode` "local-only", or a build previewed with
 *   `--local-only`): recalculate-plan reads no logged sets there, so it never asks about a coarse step and never
 *   resets a linear track; the lifter takes the step alone, and its PROGRESS line says how to undo it
 *   (`progress.coarseLocal`; review finding p7-local-only FR-02), and a linear line with a load to take back says when
 *   to step back (`progress.linearLocal`, `progress.allSetsAtLocal`, from `progression.linear`; final coach finding
 *   P7-S7-01), and so does every other double step line with a load to take back, which also says to widen the range
 *   before the next step (`progress.doubleLocal`, `progress.doubleLocalDown`, from `progression.belowToReduce`,
 *   `progression.loadDownBp` and the entry's `repsCap`; final coach finding P7-S7-04)
 * @param {Partial<Record<'HOW' | 'SWAP', string>>} ctx.carried stored lines no other trigger of 10.6 renders again
 * @param {('HOW' | 'SWAP')[]} [ctx.userOwned] the slot's `userOwnedLabels`
 * @param {Phrasebook} ctx.phrasebook `data/notes/en.json`, or it merged with the plan's translations; a phrase it
 *   lacks, or whose text the current character rules reject (a character of `notes.forbiddenChars`, a marker of
 *   `notes.markupMarkers` or a line break), is the English one
 * @param {Rules} ctx.R
 * @returns {RenderedNote}
 * @throws {TypeError | RangeError} for input that cannot be rendered: no rx or rules, a rest, set count or range that
 *   is not a whole number, an entry without note text, a caution id the entry lacks, a caution whose `noteReplaces`
 *   names a part the entry's note does not have, a calibrate instruction whose step is neither null nor a positive
 *   number, or a load step without a unit of kg or lb
 */
export function renderExerciseNote(slot, ctx) {
  const input = noteInput(slot, ctx);
  const rules = textRules(ctx.R);
  const P = phraseSource(ctx.phrasebook, rules);
  const budget = positiveInteger(ctx.R.get('notes.exerciseBudgetChars'), 'notes.exerciseBudgetChars');
  const render = renderer(input, P, rules);
  const { keep, mustRender } = carriedLines(input, P, rules);
  const owned = new Set(listOf(ctx.userOwned).filter((label) => CARRIED_LABELS.includes(label) && keep[label] !== undefined));
  const stopOutside = input.safetyLine && ctx.stopOutsideBudget === true;
  const levels = stopOutside ? [DEEPEST_LEVEL] : LEVELS;

  const build = (level, again, fit = FIT_FULL) => {
    const lines = {
      DO: render.DO(level),
      HOW: keep.HOW !== undefined && !again.has('HOW') ? keep.HOW : render.HOW(level),
      PROGRESS: render.PROGRESS(level, fit),
      SWAP: keep.SWAP !== undefined && !again.has('SWAP') ? keep.SWAP : render.SWAP(),
    };
    if (input.safetyLine) lines[SAFETY_LABEL] = render.STOP();
    const counted = Object.keys(lines).filter((label) => {
      if (label === SAFETY_LABEL) return !stopOutside;
      return !(owned.has(label) && !again.has(label));
    });
    const text = counted.map((label) => lines[label]).join('\n');
    return { lines, text, length: text.length };
  };

  const attempts = [new Set()];
  const counts = (label) => keep[label] !== undefined && !owned.has(label);
  if (counts('HOW')) attempts.push(new Set(['HOW']));
  if (counts('SWAP')) attempts.push(new Set([...attempts.at(-1), 'SWAP']));
  // A local-only double line's step-back clause (final coach finding P7-S7-04) takes only the room that levels 1 and 2
  // free from this run's own lines (the third cue, the long phrases). From level 2 each level tries the line in full,
  // then without its widening, then without the clause (each form only when it changes the line), before the next
  // level drops a caution of a reported region or the next attempt renders a carried line again (10.6): the clause
  // never costs a caution or a carried line that the note keeps without it, and comes back at level 3 when the note
  // goes there anyway and fits with it. The hand-over states the rule for every such lift (docs/skills/local-only.md).
  let note = null;
  let again = attempts[0];
  for (const attempt of attempts) {
    again = attempt;
    for (const level of levels) {
      let tried = null;
      for (const fit of level >= CLAUSE_GIVES_WAY_FROM_LEVEL ? ALL_FITS : FULL_FIT_ONLY) {
        const form = build(level, attempt, fit);
        if (tried !== null && form.lines.PROGRESS === tried.lines.PROGRESS) continue;
        tried = form;
        if (fit === FIT_FULL) note = form;
        if (form.length <= budget) return result(form, level, false, mustRender, attempt);
      }
    }
  }
  return result(note, DEEPEST_LEVEL, true, mustRender, again);
}

/**
 * The managed slot that carries the STOP line (DESIGN.md 10.1, `notes.safetyLinePlacement`), in session order: the
 * first slot with `noteMode: "generated"` whose note rendered with the STOP line fits the budget (measured as
 * written); else the first generated slot, its note at level 3 with STOP outside the budget; else the first managed
 * slot in the user's note mode, STOP appended after the user's text. With `written`, at every step, the third
 * included, a slot qualifies only when its note can carry the line within `notes.hardCapChars`: it already carries our
 * intact STOP line (`hasStop`, which stays there at no cost, capped or not), or it is not `capped` and its `withStop`
 * is at most the cap, so a capped note without our copy never qualifies (10.2, C26). Without `written` (a build that
 * creates its routines, V8's trial render) every note qualifies, as no note holds user text; a slot `written` gives no
 * measure for is treated the same way, since the measure covers every note Hevy holds.
 * @param {object} session the SessionPrescription (`slots` in routine order)
 * @param {Map<string, {without: RenderedNote, with: RenderedNote}> | Record<string, {without: RenderedNote,
 *   with: RenderedNote}>} rendered each managed generated note by slot key, rendered without and with the STOP line
 * @param {Rules} R
 * @param {Map<string, import('./merge.mjs').NoteWritten> | Record<string, import('./merge.mjs').NoteWritten> | null}
 *   [written] the merge's measure (`noteWritten`) of every managed note of the session by slot key, generated and user
 *   mode alike: at recalculation, at rollback and at a build that replaces a plan in place
 * @returns {{slot: string, mode: 'fits' | 'overBudget' | 'appended'} | null} null for a session without a managed
 *   exercise or, with `written`, when no managed note qualifies (C26 then blocks)
 * @throws {TypeError} without a session or rules
 * @throws {RangeError} for a `notes.safetyLinePlacement` other than "first_fitting_generated"
 */
export function placeStopLine(session, rendered, R, written = null) {
  if (!isObject(session) || !Array.isArray(session.slots)) throw new TypeError('placeStopLine needs the session with its slots.');
  if (!isObject(R) || typeof R.get !== 'function') throw new TypeError('placeStopLine needs the Rules object.');
  const placement = R.get('notes.safetyLinePlacement');
  if (placement !== SAFETY_PLACEMENT) {
    throw new RangeError(`notes.safetyLinePlacement ${JSON.stringify(placement)} is not supported; this engine places the STOP line by "${SAFETY_PLACEMENT}".`);
  }
  const budget = positiveInteger(R.get('notes.exerciseBudgetChars'), 'notes.exerciseBudgetChars');
  const renderedFor = (key) => keyed(rendered, key);
  const qualifies = capQualifier(written, R);
  const managed = session.slots.filter((slot) => isObject(slot) && slot.managed === true);
  const generated = managed.filter((slot) => slot.noteMode === 'generated' && qualifies(slot.key));
  for (const slot of generated) {
    const withStop = renderedFor(slot.key)?.with;
    if (isObject(withStop) && withStop.overBudget !== true && measured(withStop) <= budget) return { slot: slot.key, mode: 'fits' };
  }
  if (generated.length > 0) return { slot: generated[0].key, mode: 'overBudget' };
  const userMode = managed.find((slot) => slot.noteMode === 'user' && qualifies(slot.key));
  return userMode === undefined ? null : { slot: userMode.key, mode: 'appended' };
}

// The hard-cap rule of 10.1 and 10.2 for placeStopLine: a note qualifies when it carries our intact STOP line, or when
// it is not capped and can take the line within notes.hardCapChars. A capped note is sent as Hevy holds it, so it never
// takes a new line, even when its `withStop` is within the cap (the render with STOP can be compacted deeper than the
// one `capped` is measured with). A measure that is present but unreadable never qualifies (fail closed).
function capQualifier(written, R) {
  if (written === null || written === undefined) return () => true;
  if (!(written instanceof Map) && !isObject(written)) throw new TypeError('placeStopLine needs written as a map of NoteWritten by slot key.');
  const cap = positiveInteger(R.get('notes.hardCapChars'), 'notes.hardCapChars');
  return (key) => {
    const measure = keyed(written, key);
    if (measure === undefined) return true;
    if (!isObject(measure)) return false;
    if (measure.hasStop === true) return true;
    return measure.capped === false && Number.isFinite(measure.withStop) && measure.withStop <= cap;
  };
}

function keyed(map, key) {
  if (map instanceof Map) return map.get(key);
  return isObject(map) && Object.hasOwn(map, key) ? map[key] : undefined;
}

/**
 * Whether the breathing rule applies (DESIGN.md 8.12, 10.1, 10.3; Stage 6 P6-03 and P6F-01): the profile's health flag
 * or a medical conservative reason (health flag, pregnancy, recent surgery, minor, older beginner; D-052) in its
 * `conservative.reasons`, which plan-new derives and validator C27 checks. Breath-holding under effort is what the
 * statements on heart health, older adults and youth behind `health.exclude` advise against (SRC-izquierdo-2025#3).
 * The routine note says it on its own line, the STOP line repeats it and a braced lift's DO line states it, so the
 * rule never lives only in the routine-level note, which a web-editor save wipes and the API cannot read back
 * (PLATFORM-FACTS H-APP-5, H-RT-9; D-016). Every note step passes it as `ctx.breathing` from the current profile.
 * @param {object | null | undefined} profile profile/1
 * @returns {boolean}
 */
export function breathingRule(profile) {
  if (!isObject(profile)) return false;
  if (isObject(profile.health) && profile.health.flag === true) return true;
  return listOf(profile.conservative?.reasons).some((reason) => MEDICAL_REASONS.has(reason));
}

/**
 * The routine-level note (DESIGN.md 10.3), rendered at payload time: the plan name and version, the warm-up (its easy
 * minutes `time.generalWarmupSec` in whole minutes, the time every session estimate counts for it, D-097; at 0 the
 * ramp sets alone, and no line when the session has none either), the range of motion (D-093: "Range: full, but only
 * as far as you control without pain.", on every note), the missed-day rule, the pain rule and the disclaimer, one
 * sentence per line, then the session's `userRoutineLines`, which are not counted. Under the breathing rule
 * (`breathingRule` of `ctx.profile`) the note also says to breathe out on each lift and never hold the breath (after
 * the warm-up, before the range line), and under the profile's health flag
 * (`ctx.profile.health.flag`, 8.12; `layout.mjs` `routineCooldown`) to cool down for `time.cooldownSec` in whole
 * minutes (after the pain rule), the time every session estimate counts for it (D-081, Stage 6 P6L-01): a heart
 * condition, chest pain or dizziness with exertion, or medical advice to limit exercise are among the flag's causes,
 * and breath-holding under effort is what the health exclusions guard against (`health.exclude`;
 * SRC-izquierdo-2025#3; review findings P6-03, P6F-01). Both
 * lines are general wording that names no condition (D-012), and every caller passes the current profile. The first line reads `Plan` for the name when the name contains a
 * personal marker of the current profile (10.7, D-012) or something the current character rules reject (a character of
 * `notes.forbiddenChars`, a marker of `notes.markupMarkers`, a line break), as the folder title keeps a name that
 * cannot be changed (H-RT-8).
 * @param {object} session the SessionPrescription (`userRoutineLines`, and `slots` in their Hevy order, whose entries
 *   the warm-up line reads)
 * @param {object} ctx
 * @param {string} ctx.planName
 * @param {number} ctx.noteVersion `header.noteVersion`
 * @param {boolean} ctx.fullBodyPlan
 * @param {boolean} ctx.warmupSets whether ramp sets are written into the routine; when not, the warm-up line is
 *   `describedWarmupLine`'s: the easy minutes and the ramp sets every session estimate counts, before the lifts it
 *   counts them before
 * @param {Phrasebook} ctx.phrasebook its `region.<id>` labels join the markers
 * @param {Rules} ctx.R `time.generalWarmupSec` gives the warm-up's minutes, `time.cooldownSec` the cool-down's (under
 *   the health flag), `notes.routineBudgetChars` the budget
 * @param {Markers} [ctx.markers] the current profile's markers (`personalMarkers`, built with the database); the name
 *   check cannot run without them, so the call is refused without them or `ctx.profile` and `ctx.taxonomy` (4.18)
 * @param {object} [ctx.profile] the current profile: `breathingRule` adds the breathing line and its `health.flag`
 *   the cool-down line (`routineCooldown`), its session cap (`layout.mjs` `planCapMin`: an accepted plan-wide
 *   `CAP_OVERRIDE`, else `sessionCapMin`) sets the described ramp sets per region (D-074), and with `ctx.taxonomy` the
 *   markers are built from it when `ctx.markers` is absent
 * @param {object} [ctx.taxonomy] the taxonomy (or `ctx.ix`, indexed), which tells the warm-up line's compounds and
 *   regions; needed without written ramp sets
 * @param {object} [ctx.ix]
 * @param {object} [ctx.db] the Database: each slot's entry for the warm-up line (needed without written ramp sets) and,
 *   with `ctx.profile`, the English text that joins the markers' allow-list, as in the markers C14 checks the name with
 *   (4.18 `personalMarkers`)
 * @param {object} [ctx.resolution] the catalog resolution: a lift's live Hevy title when Hevy renamed it
 *   (`titleDrift.live`), the name the SWAP line also gives it
 * @returns {{lines: string[], text: string, length: number, overBudget: boolean}} `lines` and `length` cover the
 *   generated lines only; `overBudget` compares them with `notes.routineBudgetChars`
 * @throws {TypeError} without a session, rules, plan name, a whole note version of 1 or more, or the current
 *   profile's markers (or its profile and taxonomy); without written ramp sets, also without the database or the
 *   taxonomy; under the health flag, when `time.cooldownSec` is not a whole number of minutes, 1 or more
 * @throws {import('../util/errors.mjs').EngineError} RULES_INVALID when `time.generalWarmupSec` is not a whole number
 *   of minutes, 0 or more (the line cannot state what the estimate counts; D-097), and as `layout.mjs`
 *   `describedWarmup` (RULES_INVALID without `warmup.ramp.default`)
 */
export function renderRoutineNote(session, ctx) {
  if (!isObject(session)) throw new TypeError('renderRoutineNote needs the session.');
  if (!isObject(ctx) || !isObject(ctx.R) || typeof ctx.R.get !== 'function') throw new TypeError('renderRoutineNote needs ctx.R, the Rules object.');
  const planName = typeof ctx.planName === 'string' ? oneLine(ctx.planName) : '';
  if (planName === '') throw new TypeError('renderRoutineNote needs the plan name.');
  if (!Number.isInteger(ctx.noteVersion) || ctx.noteVersion < 1) throw new TypeError('renderRoutineNote needs noteVersion, a whole number of 1 or more.');
  const markers = contextMarkers(ctx, isObject(ctx.phrasebook) ? ctx.phrasebook : null);
  if (markers === null) {
    throw new TypeError('renderRoutineNote needs the current profile for the plan-name check of 10.7: ctx.markers (personalMarkers), or ctx.profile and ctx.taxonomy.');
  }
  const rules = textRules(ctx.R);
  const P = phraseSource(ctx.phrasebook, rules);
  const minutes = easyWarmupMinutes(ctx.R);
  const forms = minutes > 0 ? WARMUP_FORMS.easy : WARMUP_FORMS.rampOnly;
  const warmup = ctx.warmupSets === true ? fill(P.template(forms.written), { minutes }) : describedWarmupLine(session, ctx, P, forms, minutes);
  const writable = !LINE_BREAK.test(planName) && breaks(planName, rules).length === 0;
  const personal = findPersonal(planName, markers, { name: true }).length > 0;
  // D-081: the cool-down line states time.cooldownSec, the time every session estimate counts for it, in minutes.
  const cooldownMinutes = () => positiveInteger(ctx.R.get('time.cooldownSec') / SECONDS_PER_MINUTE, 'time.cooldownSec in minutes');
  const cooldown = routineCooldown(ctx.profile) ? [fill(P.template('routine.cooldown'), { minutes: cooldownMinutes() })] : [];
  const lines = [
    fill(P.template('routine.title'), { name: writable && !personal ? planName : P.template('routine.plan'), version: ctx.noteVersion }),
    ...(warmup !== null ? [warmup] : []),
    ...(breathingRule(ctx.profile) ? [P.template('routine.breathing')] : []),
    // D-093 (R-05-063; BRIEF §5 "a range of motion the user owns"): on every note, so it reaches every session without
    // touching §8's HOW layout; the entries' coaching.rom stays the source for the skills' explanations.
    P.template('routine.range'),
    P.template(ctx.fullBodyPlan === true ? 'routine.missedFullBody' : 'routine.missedSplit'),
    P.template('routine.pain'),
    ...cooldown,
    P.template('routine.disclaimer'),
  ].map(oneLine);
  const generated = lines.join('\n');
  const own = listOf(session.userRoutineLines).filter((line) => typeof line === 'string');
  const budget = positiveInteger(ctx.R.get('notes.routineBudgetChars'), 'notes.routineBudgetChars');
  return {
    lines,
    text: own.length > 0 ? `${generated}\n${own.join('\n')}` : generated,
    length: generated.length,
    overBudget: generated.length > budget,
  };
}

// 10.3 (D-055, D-062, D-074; Stage 6 P1L-01, P1F-04, P4L-01): without written ramp sets the warm-up line describes
// exactly the warm-up every session estimate counts, read from the session itself by the helper the estimates use
// (`layout.mjs` `describedWarmup`, the reading `describedRampSets` gives them): the ramp sets per region at the plan's
// cap (`warmup.ramp.default`'s length, 2 as shipped, or `warmup.shortCap.rampSets`, 1, at a cap of 30 minutes or less)
// before each lift that takes them in this session's order, every slot
// included (the first loaded compound of each region: an isolation lift such as a lateral raise, or an unloaded
// compound such as a bodyweight back extension, before it takes none), named as the SWAP line names an exercise (the
// phrasebook's `name.<entryId>`, else its Hevy title). A session with no such lift asks for no ramp set
// (`routine.warmupEasy`). Because every path that writes or checks a routine note calls `renderRoutineNote` (the
// build's assembly, C14, the payload builder of every preview and apply, "Paste my note"), they all write this line.
// Languages inflect "1 light ramp set" and "2 light ramp sets" differently, so 1 and 2 have their own phrases; any
// larger number the rules give (`warmup.ramp.default` may hold any number of sets, R-06-003) reads through
// `routine.warmupMany`, which states it ("3 light ramp sets"). A count below 1 describes no ramp set.
// D-097 (R-06-001, R-06-003): every form states `time.generalWarmupSec`, the easy minutes every session estimate counts
// (`time.mjs` `sessionSec`), as `{minutes}`, so a rules change alone changes the note and the note never contradicts its
// own estimate (the cool-down line does the same with `time.cooldownSec`, D-081). At 0 the estimate counts no easy
// warm-up, so the line names the ramp sets alone (`routine.ramp*`: "Warm-up: 2 light ramp sets before {lifts}.",
// "Warm-up: ramp sets are in the routine.") and a session without a ramp set has no warm-up line at all.
const WARMUP_FORMS = Object.freeze({
  easy: Object.freeze({ sets: new Map([[1, 'routine.warmupOne'], [2, 'routine.warmup']]), many: 'routine.warmupMany', none: 'routine.warmupEasy', written: 'routine.warmupSets' }),
  rampOnly: Object.freeze({ sets: new Map([[1, 'routine.rampOne'], [2, 'routine.ramp']]), many: 'routine.rampMany', none: null, written: 'routine.rampSets' }),
});
const GENERAL_WARMUP_KEY = 'time.generalWarmupSec';

// The easy minutes of the warm-up line: `time.generalWarmupSec` in whole minutes, 0 or more. A time the line cannot
// state as the estimate counts it (90 s, a negative or missing value) is refused, never rounded (D-097).
function easyWarmupMinutes(R) {
  const sec = R.get(GENERAL_WARMUP_KEY);
  const minutes = typeof sec === 'number' ? sec / SECONDS_PER_MINUTE : NaN;
  if (!Number.isInteger(minutes) || minutes < 0) {
    fail(
      'RULES_INVALID',
      `The rules file's ${GENERAL_WARMUP_KEY} must be a whole number of minutes in seconds, 0 or more, not ${JSON.stringify(sec ?? null)}: `
        + 'the routine note states the easy warm-up every session estimate counts in minutes (DESIGN.md 10.3, D-097).',
      { key: GENERAL_WARMUP_KEY },
    );
  }
  return minutes;
}

function describedWarmupLine(session, ctx, P, forms, minutes) {
  const lookup = entryLookup(ctx.db);
  if (lookup === null) throw new TypeError('renderRoutineNote needs ctx.db, the Database, to name the lifts the warm-up\'s ramp sets go before.');
  const ix = isObject(ctx.ix) && ctx.ix.patterns instanceof Map ? ctx.ix : null;
  if (ix === null && !isObject(ctx.taxonomy)) throw new TypeError('renderRoutineNote needs ctx.taxonomy (or ctx.ix) to find the lifts the warm-up\'s ramp sets go before.');
  const entries = listOf(session.slots).map((slot) => (isObject(slot) && typeof slot.entryId === 'string' ? lookup(slot.entryId) : null));
  const { sets, places } = describedWarmup({ warmupSets: false, R: ctx.R, ...(ix !== null ? { ix } : { taxonomy: ctx.taxonomy }), profile: ctx.profile }, entries);
  if (places.length === 0 || !Number.isInteger(sets) || sets < 1) return forms.none === null ? null : fill(P.template(forms.none), { minutes });
  const names = places.map((i) => liftName(entries[i], ctx.resolution, P));
  const lifts = names.length === 1 ? names[0] : fill(P.template('routine.warmupLifts'), { first: names[0], second: names[1] });
  return fill(P.template(forms.sets.get(sets) ?? forms.many), { lifts, sets, minutes });
}

// The name the user sees for a lift (10.1's SWAP rule): the phrasebook's display name when it supplies one (10.4),
// else the live Hevy title when Hevy renamed the template, else the resolved title, else the custom title, else the
// entry's name.
function liftName(entry, resolution, P) {
  const named = (value) => typeof value === 'string' && oneLine(value) !== '';
  const live = resolution?.entries?.[entry.id]?.titleDrift?.live;
  let title = entry.id;
  if (named(live)) title = live;
  else if (entry.hevy?.status === 'resolved' && named(entry.hevy.title)) title = entry.hevy.title;
  else if (named(entry.hevy?.customTitle)) title = entry.hevy.customTitle;
  else if (named(entry.name)) title = entry.name;
  return P.text(phraseKey.name(entry.id), title);
}

function entryLookup(db) {
  const entries = db?.entries;
  if (entries instanceof Map) return (id) => (isObject(entries.get(id)) ? entries.get(id) : null);
  if (Array.isArray(entries)) {
    const byId = new Map(entries.filter((e) => isObject(e) && typeof e.id === 'string').map((e) => [e.id, e]));
    return (id) => byId.get(id) ?? null;
  }
  return null;
}

/**
 * The routine-level note of a retired routine ([PRO 2.18]: "Retired by recalculate-plan. Delete this routine in the
 * Hevy app."), from the template `routine.retired` in the plan's language (10.4): the English text when the
 * phrasebook lacks the phrase, dropped it, or holds a translation the current character rules reject.
 * @param {{phrasebook?: Phrasebook | null, R: Rules}} ctx
 * @returns {string}
 * @throws {TypeError} without the Rules object
 */
export function renderRetiredNote(ctx) {
  if (!isObject(ctx) || !isObject(ctx.R) || typeof ctx.R.get !== 'function') throw new TypeError('renderRetiredNote needs ctx.R, the Rules object.');
  return oneLine(phraseSource(ctx.phrasebook, textRules(ctx.R)).template('routine.retired'));
}

function noteInput(slot, ctx) {
  if (!isObject(slot)) throw new TypeError('renderExerciseNote needs the slot.');
  if (!isObject(ctx) || !isObject(ctx.rx)) throw new TypeError('renderExerciseNote needs ctx.rx, the rendered prescription.');
  if (!isObject(ctx.R) || typeof ctx.R.get !== 'function') throw new TypeError('renderExerciseNote needs ctx.R, the Rules object.');
  const entry = isObject(ctx.entry) ? ctx.entry : null;
  const type = typeof slot.templateType === 'string' ? slot.templateType : typeof entry?.hevy?.type === 'string' ? entry.hevy.type : null;
  const scheme = SCHEMES.has(slot.scheme) ? slot.scheme : schemeForType(type);
  const restSeconds = Number.isInteger(slot.restSeconds) ? slot.restSeconds : ctx.rx.restSeconds;
  if (!Number.isInteger(restSeconds) || restSeconds < 0) throw new TypeError('renderExerciseNote needs the rest in whole seconds (slot.restSeconds).');
  const rx = ctx.rx;
  const loadKind = LOAD_KIND.get(type) ?? null;
  const fixedLoad = loadKind === null ? null : onlyLoad(rx.grid);
  if (ctx.localOnly !== undefined && typeof ctx.localOnly !== 'boolean') throw new TypeError('renderExerciseNote\'s localOnly is true or false.');
  return {
    slot,
    entry,
    rx,
    type,
    scheme,
    restSeconds,
    loadKind,
    fixedLoad,
    load: Number.isFinite(rx.load) ? rx.load : fixedLoad,
    unit: UNITS.has(ctx.unit) ? ctx.unit : UNITS.has(rx.grid?.unit) ? rx.grid.unit : null,
    unilateral: entry?.unilateral === true,
    perImplement: entry !== null && entry.implements === IMPLEMENT_PAIR ? (entry.equipment?.class === 'dumbbell' ? 'load.perDumbbell' : 'load.perHand') : null,
    overlay: overlayState(rx, loadKind, fixedLoad),
    localOnly: ctx.localOnly === true,
    superset: slot.supersetGroup !== null && slot.supersetGroup !== undefined,
    reserve: (scheme === 'duration' || scheme === 'carry') && Number.isFinite(slot.extraRir) && slot.extraRir > 0,
    instruction: isObject(ctx.instruction) ? ctx.instruction : null,
    cautionIds: listOf(Array.isArray(ctx.cautionIds) ? ctx.cautionIds : slot.cautionIds).filter((id) => typeof id === 'string'),
    stressByRegion: isObject(ctx.stressByRegion) ? ctx.stressByRegion : {},
    swaps: listOf(ctx.swaps),
    swapOptions: swapOptionsOf(ctx.swaps),
    safetyLine: ctx.safetyLine === true,
    breathing: ctx.breathing === true,
    carried: isObject(ctx.carried) ? ctx.carried : {},
    R: ctx.R,
  };
}

function schemeForType(type) {
  if (type === 'duration') return 'duration';
  if (CARRY_TYPES.has(type)) return 'carry';
  return 'double';
}

// 10.1 (review finding p3-advanced N9): what an overlay ([PRO 2.14]: an easy week, a pain hold) did to this note's
// prescription, null without one. `lighter` holds only when the rendered load is easier than the base's (`baseLoad`):
// lower for an external or added load, more assistance for an assisted one. An overlay scales the load by its factor,
// but on a coarse grid the scaled load can round back to the base's (7.5 kg dumbbells at 90 % stay 7.5 kg), and an
// exercise without a weight, or whose grid holds one load, has none to lower, so those notes never say "lighter"
// while their set rows keep the weight. The rule needs the RenderedRx to state its base: one without `baseLoad` (4.15's
// renderTrack before N9, which the persona checks still read so) is read as before N9, every overlay "lighter", so
// the producer's fields and the checks of the phrase change together. `forNow` holds when an overlay other than an
// easy week covers the track: a pain hold ends only by the lifter's report, so its note says "for now", never "this
// week".
function overlayState(rx, loadKind, fixedLoad) {
  if (rx.lighter !== true && listOf(rx.overlays).length === 0) return null;
  if (rx.overlayKinds !== undefined && (!Array.isArray(rx.overlayKinds) || rx.overlayKinds.some((kind) => typeof kind !== 'string'))) {
    throw new TypeError('the rendered prescription\'s overlayKinds is a list of overlay kinds.');
  }
  if (rx.baseLoad !== undefined && rx.baseLoad !== null && !Number.isFinite(rx.baseLoad)) {
    throw new TypeError('the rendered prescription\'s baseLoad is a load in C or null.');
  }
  return {
    lighter: lowered(rx, loadKind, fixedLoad),
    forNow: listOf(rx.overlayKinds).some((kind) => kind !== EASY_WEEK),
  };
}

function lowered(rx, loadKind, fixedLoad) {
  if (rx.baseLoad === undefined) return true;
  if (loadKind === null || fixedLoad !== null || !Number.isFinite(rx.load) || rx.baseLoad === null) return false;
  return loadKind === 'assistance' ? rx.load > rx.baseLoad : rx.load < rx.baseLoad;
}

// 10.1 (review finding p7-local-only N3): the one load of a grid that holds a single load, else null. Such a track has
// no weight to find and no load step: its load is that one, whatever the start left in `rx.load`. An added load whose
// kit is body weight alone has the grid [0] (4.7 `gridFor`, D-040: body weight only, 0 added), and so has an
// assistance grid of no assistance only; an external grid of one implement holds that implement's load. Null without a
// grid (no grid, no answer to read the ends from).
function onlyLoad(grid) {
  if (!isObject(grid)) return null;
  const lowest = ceilG(grid, 0);
  return lowest !== null && aboveG(grid, lowest) === null ? lowest : null;
}

function renderer(input, P, rules) {
  const cache = new Map();
  const memo = (key, make) => {
    if (!cache.has(key)) cache.set(key, make());
    return cache.get(key);
  };
  return {
    DO: (level) => memo(`DO${level >= SHORT_FORMS_FROM_LEVEL}`, () => labelled(P, 'DO', [doBody(input, P, level >= SHORT_FORMS_FROM_LEVEL), ...doExtras(input, P, level >= SHORT_FORMS_FROM_LEVEL)].join(' '))),
    HOW: (level) => memo(`HOW${Math.min(level, DEEPEST_LEVEL)}`, () => labelled(P, 'HOW', howBody(input, P, level))),
    PROGRESS: (level, fit) => memo(`PROGRESS${level >= SHORT_FORMS_FROM_LEVEL}${fit}`, () => labelled(P, 'PROGRESS', progressBody(input, P, level >= SHORT_FORMS_FROM_LEVEL, fit))),
    SWAP: () => memo('SWAP', () => labelled(P, 'SWAP', swapBody(input, P, rules))),
    STOP: () => memo('STOP', () => labelled(P, SAFETY_LABEL, P.template(input.breathing ? 'stop.lineBreathing' : 'stop.line'))),
  };
}

function result(note, level, overBudget, mustRender, again) {
  const renderedAgain = CARRIED_LABELS.filter((label) => mustRender.has(label) || again.has(label));
  return { lines: note.lines, text: note.text, length: note.length, level, overBudget, renderedAgain };
}

// Carried lines (10.6) that cannot stay whoever owns them: a dropped phrase, the character rules, a changed label, and
// for HOW a setup or cue that a caution of the slot now replaces (a database release that added the replacement, with
// the caution set unchanged, leaves such a line in Hevy; it contradicts the caution, so it is rendered again).
function carriedLines(input, P, rules) {
  const keep = {};
  const mustRender = new Set();
  for (const label of CARRIED_LABELS) {
    const raw = input.carried[label];
    if (typeof raw !== 'string') continue;
    const line = raw.normalize('NFC').trim();
    if (line === '') continue;
    const stays =
      !LINE_BREAK.test(line) &&
      breaks(line, rules).length === 0 &&
      line.startsWith(`${P.template(phraseKey.label(label))} `) &&
      !usesDropped(line, label === 'HOW' ? howKeys(input) : swapKeys(input), P) &&
      !(label === 'HOW' && holdsReplaced(line, input, P));
    if (stays) keep[label] = line;
    else mustRender.add(label);
  }
  return { keep, mustRender };
}

// Whether a carried HOW line holds, as one of its sentences, a part of the entry's note that a caution of the slot
// replaces: in the phrasebook's current text, in English, or in the text of a dropped phrase. A sentence that this
// run's own HOW line also holds (a kept part that contains it) is not one, so the check never renders a line again
// that the fresh render would write the same.
function holdsReplaced(line, input, P) {
  const { entry } = input;
  if (entry === null) return false;
  const replaced = replacedParts(input);
  if (!replaced.setup && replaced.cues.size === 0) return false;
  const parts = [];
  if (replaced.setup) parts.push([phraseKey.setup(entry.id), entry.note.setup]);
  for (const i of replaced.cues) parts.push([phraseKey.cue(entry.id, i), entry.note.cues[i]]);
  const fresh = ` ${labelled(P, 'HOW', howBody(input, P, 0))}`;
  const carried = ` ${line}`;
  for (const [key, english] of parts) {
    const texts = new Set([P.text(key, english), oneLine(english)]);
    if (P.dropped.has(key) && P.dropped.get(key) !== null) texts.add(P.dropped.get(key));
    for (const text of texts) {
      const part = ` ${sentence(text)}`;
      if (carried.includes(part) && !fresh.includes(part)) return true;
    }
  }
  return false;
}

function usesDropped(line, keys, P) {
  for (const key of keys) {
    if (!P.dropped.has(key)) continue;
    const text = P.dropped.get(key);
    if (text === null || line.includes(text)) return true;
  }
  return false;
}

function howKeys(input) {
  const keys = [phraseKey.label('HOW')];
  const { entry } = input;
  if (entry === null) return [...keys, 'how.general'];
  keys.push(phraseKey.setup(entry.id));
  listOf(entry.note?.cues).forEach((_, i) => keys.push(phraseKey.cue(entry.id, i)));
  for (const id of input.cautionIds) keys.push(phraseKey.caution(entry.id, id));
  return keys;
}

function swapKeys(input) {
  const given = input.swapOptions === null ? input.swaps : [input.swapOptions.first, input.swapOptions.second];
  const ids = new Set([
    ...listOf(input.entry?.swaps).map((swap) => swap?.entryId),
    ...listOf(input.slot.alternatives),
    ...given.map((swap) => (isObject(swap) ? swap.entryId ?? swap.id : null)),
  ]);
  return [phraseKey.label('SWAP'), ...SWAP_PHRASES, ...[...ids].filter((id) => typeof id === 'string').map((id) => phraseKey.name(id))];
}

// ---------------------------------------------------------------------------------------------------------------
// DO

function doBody(input, P, short) {
  const { rx } = input;
  const perSide = input.unilateral ? ` ${P.template('do.perSide')}` : '';
  const rest = restText(input.restSeconds, P, input.superset && !short);
  const sets = wholeNumber(rx.sets, 'rx.sets', 1);
  if (input.scheme === 'duration' || input.scheme === 'carry') {
    if (byDistance(input)) return fill(P.template('do.meters'), { sets, meters: wholeNumber(rx.distanceM, 'rx.distanceM', 1), perSide, rest });
    return fill(P.template('do.seconds'), { sets, seconds: wholeNumber(rx.durationSec, 'rx.durationSec', 1), perSide, rest });
  }
  const effort = effortText(rx.effort, P, short);
  if (input.scheme === 'top_backoff' && isObject(rx.topSet) && isObject(rx.backoff) && effort !== null) {
    return fill(P.template('do.topBackoff'), {
      topReps: aimedReps(input, P, rx.topSet.repRange ?? rx.repRange, rx.topSet.target, short),
      backoffSets: wholeNumber(rx.backoff.sets, 'rx.backoff.sets', 1),
      backoffReps: repsText(rx.backoff.repRange, null),
      perSide,
      effort,
      rest,
    });
  }
  const reps = aimedReps(input, P, rx.repRange, rx.target, short);
  if (effort === null) return fill(P.template('do.setsNoEffort'), { sets, reps, perSide, rest });
  return fill(P.template('do.sets'), { sets, reps, perSide, effort, rest });
}

// §1 and §9: a recalculation raises the rep target within the range, and the target must reach Hevy, whose routine
// sets hold only the range (`rep_range` with `reps` null, H-APP-7). So DO states it after the range, "8-14 (aim for
// 13)" (short form from level 2: "8-14 (aim 13)"), wherever it says more than the range does: a target above the
// bottom of a real range. A target at the bottom (a fresh build, the restart after a load increase, an overlay) is
// the range's own first number, which PROGRESS's "restart at" already names, so the line stays as before. Week one
// states none: its instruction (find your working weight, or calibrate from set 1) is what the lifter follows, and
// so does an empty load on a loaded type, whose DO line carries the find-your-working-weight phrase instead. The
// phrase wraps the range, so a translated do.sets keeps working and only do.aim falls back to English until it is
// translated (10.4). From level 2 it adds at most 9 characters (a two-digit target), less than the shortest
// find-your-working-weight extra (34) that V8's worst case of a loaded type carries on the same line instead.
function aimedReps(input, P, range, target, short) {
  const reps = repsText(range, target);
  if (input.instruction !== null || (input.loadKind !== null && !Number.isFinite(input.rx.load))) return reps;
  if (!isRange(range) || !Number.isInteger(target) || target <= range[0] || target > range[1]) return reps;
  return fill(P.template(`do.aim${short ? '.short' : ''}`), { reps, target });
}

// 10.1 and 8.1 change 133: a hold or a carry states no RIR, so the injury reserve its slot carries (`extraRir` above
// 0, C2) is said in words, ahead of every other extra and without naming the cause (D-012). An overlay's phrase says
// what the lifter sees in the set rows (review finding p3-advanced N9): "Lighter" only when the load went down, else
// "Easier" (fewer sets or more in reserve, which DO states), and "this week" only for an easy week, else "for now".
function doExtras(input, P, short) {
  const suffix = short ? '.short' : '';
  const extras = [];
  if (input.reserve) extras.push(P.template(`extra.reserve${suffix}`));
  if (input.breathing && braces(input)) extras.push(P.template(`extra.breathe${suffix}`));
  if (input.overlay !== null) {
    const { lighter, forNow } = input.overlay;
    extras.push(P.template(`extra.${lighter ? 'lighter' : 'easier'}${forNow ? 'ForNow' : ''}`));
  }
  const findWeight = findWeightText(input, P, short);
  if (findWeight !== null) extras.push(findWeight);
  return extras;
}

// R-08-010: an empty weight always comes with the find-your-working-weight instruction, on every loaded type (10.1:
// external, added and assistance loads alike); a type without a weight (reps_only, duration) has none to find, whatever
// its instruction says, and nor has a loaded type whose grid holds one load (`fixedLoad`: body weight alone, no
// assistance, one implement; review finding p7-local-only N3), whose week one calibrates the reps on PROGRESS instead
// (`fixedWeekOneBody`). Without an instruction, the reps and reserve are week one's [STR 2.10, K3]: the middle of the
// range and max(startingLoad.weekOne.minRir, rirMax).
function findWeightText(input, P, short) {
  const { instruction, rx } = input;
  if (input.loadKind === null || input.fixedLoad !== null) return null;
  const suffix = short ? '.short' : '';
  let reps = null;
  let rir = null;
  if (instruction?.kind === 'find_working_weight') {
    reps = instruction.reps;
    rir = instruction.rir;
  } else if (!Number.isFinite(rx.load)) {
    if (isRange(rx.repRange)) {
      reps = Math.floor((rx.repRange[0] + rx.repRange[1]) / 2);
      rir = weekOneReserve(input);
    }
  } else {
    return null;
  }
  if (Number.isInteger(reps) && Number.isInteger(rir)) return fill(P.template(`extra.findWeight${suffix}`), { mid: reps, rir });
  return P.template(`extra.findWeightAny${suffix}`);
}

function weekOneReserve(input) {
  const weekOne = input.R.get('startingLoad.weekOne');
  const minRir = wholeNumber(weekOne?.minRir, 'The rules value startingLoad.weekOne.minRir', 0);
  const { effort } = input.rx;
  if (isObject(effort) && Number.isInteger(effort.rirMax)) {
    return Math.max(minRir, Number.isInteger(effort.rirMin) ? Math.max(effort.rirMin, effort.rirMax) : effort.rirMax);
  }
  return Math.max(minRir, wholeNumber(weekOne?.defaultTargetRir, 'The rules value startingLoad.weekOne.defaultTargetRir', 0));
}

function effortText(effort, P, short) {
  if (!isObject(effort) || !Number.isInteger(effort.rirMin) || !Number.isInteger(effort.rirMax)) return null;
  const lo = Math.min(effort.rirMin, effort.rirMax);
  const hi = Math.max(effort.rirMin, effort.rirMax);
  if (lo <= 0) return P.template('effort.failure');
  const suffix = short ? '.short' : '';
  if (lo === 1 && hi === 1) return P.template(`effort.stopOne${suffix}`);
  return fill(P.template(`effort.stop${suffix}`), { rir: lo === hi ? `${lo}` : `${lo}-${hi}` });
}

// A superset member's rest of 0 s means "go straight to the partner", not "no rest between your own sets" (H-APP-8: the
// first member rests 0 s, the round rest comes after the last; review finding P5R-07), so its long form says so. The
// short form, from level 2, is the plain "0 s": it is never longer than the rest V8's worst case renders for the entry
// (its default rest, never below "0 s"), so a note V8 lets fit at level 3 still fits.
function restText(seconds, P, superset = false) {
  if (superset && seconds === 0) return P.template('rest.superset');
  if (seconds < SECONDS_PER_MINUTE) return fill(P.template('rest.seconds'), { sec: seconds });
  const min = Math.floor(seconds / SECONDS_PER_MINUTE);
  const sec = seconds % SECONDS_PER_MINUTE;
  return sec === 0 ? fill(P.template('rest.minutes'), { min }) : fill(P.template('rest.minutesSeconds'), { min, sec });
}

function repsText(range, target) {
  if (isRange(range)) return range[0] === range[1] ? `${range[0]}` : `${range[0]}-${range[1]}`;
  if (Number.isInteger(target) && target > 0) return `${target}`;
  throw new TypeError('the rendered prescription needs its rep range [lo, hi] of whole numbers.');
}

// ---------------------------------------------------------------------------------------------------------------
// HOW

function howBody(input, P, level) {
  const { entry } = input;
  if (entry === null) return P.template('how.general');
  const note = noteOf(entry);
  const replaced = replacedParts(input);
  const cautions = cautionsFor(input, level >= ONE_CAUTION_FROM_LEVEL).map((caution) => P.text(phraseKey.caution(entry.id, caution.id), caution.noteText));
  const setup = replaced.setup ? [] : [P.text(phraseKey.setup(entry.id), note.setup)];
  const cues = note.cues
    .map((cue, i) => ({ cue, i }))
    .filter(({ i }) => !replaced.cues.has(i))
    .slice(0, level >= TWO_CUES_FROM_LEVEL ? COMPACT_CUES : FULL_CUES)
    .map(({ cue, i }) => P.text(phraseKey.cue(entry.id, i), cue));
  return [...cautions, ...setup, ...cues].map(sentence).join(' ');
}

function noteOf(entry) {
  const note = entry.note;
  if (!isObject(note) || typeof note.setup !== 'string' || !Array.isArray(note.cues) || note.cues.some((cue) => typeof cue !== 'string')) {
    throw new TypeError(`The entry ${entry.id} has no note text (note.setup and note.cues).`);
  }
  return note;
}

// 10.1 (review finding P3-05): the parts of the entry's note (its setup, "setup", or a cue by its position from 1,
// "cue2") that a caution of the slot's caution set replaces (`noteReplaces`). The entry's setup and cues coach the full
// range or load for every lifter; a caution narrows them for a reported region ("Shorter bend, smooth reps." against
// "Pause near full bend"), so the part it replaces is never on the same note. Every caution of the set counts, also
// one that level 3 leaves off the line: the caution still applies to the lifter, and the replaced part would still
// contradict it. The cues left keep their order, and compaction keeps the first two of them; none is ever put back to
// make two (V8 keeps an entry's replacements from leaving fewer than two cues, R-08-011).
function replacedParts(input) {
  const { entry } = input;
  const replaced = { setup: false, cues: new Set() };
  if (entry === null) return replaced;
  const note = noteOf(entry);
  for (const caution of slotCautions(input)) {
    if (caution.noteReplaces === undefined) continue;
    if (!Array.isArray(caution.noteReplaces)) {
      throw new RangeError(`The caution ${caution.id} of the entry ${entry.id} has a noteReplaces that is not a list of note parts.`);
    }
    for (const part of caution.noteReplaces) {
      const cue = typeof part === 'string' ? REPLACED_CUE.exec(part) : null;
      if (part === REPLACED_SETUP) {
        replaced.setup = true;
      } else if (cue !== null && Number(cue[1]) <= note.cues.length) {
        replaced.cues.add(Number(cue[1]) - 1);
      } else {
        throw new RangeError(`The caution ${caution.id} of the entry ${entry.id} replaces ${JSON.stringify(part)}, which is not "setup" or one of its ${note.cues.length} cues ("cue1" to "cue${note.cues.length}").`);
      }
    }
  }
  return replaced;
}

function slotCautions(input) {
  const { entry } = input;
  return input.cautionIds.map((id) => {
    const caution = listOf(entry.cautions).find((c) => c?.id === id);
    if (!isObject(caution) || typeof caution.noteText !== 'string') throw new RangeError(`The entry ${entry.id} has no caution ${id} with a noteText.`);
    return caution;
  });
}

// 10.1 (Stage 6 P6F-01): whether the entry's note coaches bracing in its setup, a cue or a caution of the slot's
// caution set, every part counted whether or not compaction or a caution's `noteReplaces` keeps it on the line, and a
// carried HOW line came from the same text. Under the breathing rule such a note's DO line says to breathe out as you
// lift, so a braced lift never reads as a held breath (SRC-izquierdo-2025#3).
function braces(input) {
  const { entry } = input;
  if (entry === null) return false;
  const note = noteOf(entry);
  return [note.setup, ...note.cues, ...slotCautions(input).map((caution) => caution.noteText)].some((text) => BRACING.test(text));
}

function cautionsFor(input, one) {
  const { entry } = input;
  const cautions = slotCautions(input);
  if (!one || cautions.length <= 1) return cautions;
  const stress = (caution) => {
    const given = input.stressByRegion[caution.region];
    if (Number.isFinite(given)) return given;
    const own = entry.joints?.[caution.region];
    return Number.isFinite(own) ? own : 0;
  };
  const order = (region) => {
    const i = REGION_ORDER.indexOf(region);
    return i === -1 ? REGION_ORDER.length : i;
  };
  let best = cautions[0];
  for (const caution of cautions.slice(1)) {
    if (stress(caution) > stress(best) || (stress(caution) === stress(best) && order(caution.region) < order(best.region))) best = caution;
  }
  return [best];
}

// ---------------------------------------------------------------------------------------------------------------
// PROGRESS

// Under an overlay (an easy week or a pain reduction, [PRO 2.14]) the base is never changed and every exposure is
// evidence only ([PRO 2.4] step 5; a pain hold never raises the load), so this week's sets earn no step: PROGRESS says
// to hold, whatever the scheme. A step read off `next` would be wrong as well as unearned: `next` is the base's [PRO
// 4.8] while `rx.load` is the lighter load, so their difference is the overlay's cut plus a step (review findings
// P2-01, P3-01 and P4-04: "add 12.5 kg" in an easy week, "add 22.5 kg" on a deadlift during a pain hold). The week-one
// calibration waits too, since its "add" would undo the lighter load; DO's overlay phrase gives the reason without the
// cause (D-012), and the run that ends the overlay renders the base's own line again. The held line says "while
// lighter" only when the overlay lowered the load, else "while easier" (review finding p3-advanced N9).
function progressBody(input, P, short, fit) {
  if (input.overlay !== null) return P.template(input.overlay.lighter ? 'progress.paused' : 'progress.pausedEasier');
  if (input.instruction?.kind === 'calibrate') return calibrateBody(input, P, short);
  if (fixedWeekOne(input)) return fixedWeekOneBody(input, P, short);
  switch (input.scheme) {
    case 'duration':
      return durationBody(input, P, short);
    case 'carry':
      return carryBody(input, P, short);
    case 'top_backoff':
      return topSetBody(input, P, short);
    case 'linear':
      return linearBody(input, P, short);
    default:
      return doubleBody(input, P, short, fit);
  }
}

// A step too coarse to take automatically ([PRO 2.2] `JUMP_TOO_LARGE`; `next.coarse`, [PRO 4.8]) still names the
// heavier load, the `COARSE_STEP` proposal's `TAKE_THE_JUMP`, and says that recalculate-plan asks before taking it.
// A local-only plan gives recalculate-plan no logged sets, so that question never comes (review finding p7-local-only
// FR-02): its line is the step the lifter takes alone, restarting where `next` says, with the down rule ([PRO 2.7]:
// `progression.belowToReduce` exposures in a row below the range take the load back) as the protection a big step
// needs: "all sets at 15 -> add 2.5 kg, restart at 8; a big step: under 8 twice -> step back.", its count in the short
// words at both levels ("twice", "3 times"; `belowCount`). Short forms come from level 2, and at either level each adds
// less to the step line than the find-your-working-weight extra adds to the DO line of V8's worst case, also with
// DO's aim (at most 9 more characters, `aimedReps`), so a note V8 lets fit still fits: the local short form adds at
// most 24 characters with a two-digit restart at the shipped count of two, the shortest such extra 34. With no heavier
// load the line states the ceiling instead (`ceilingText`, 10.1).
//
// Every other step line of a local-only plan with a load to take back (`resettable`) carries the down rule too (final
// coach finding P7-S7-04): recalculate-plan applies [PRO 2.7]'s `LOAD_DOWN` from logged sets, which it never sees
// there, and while the load is empty, as it stays in a local-only plan without known lifts, it cannot tell whether the
// step is coarse at the weight the lifter finds, so it cannot widen the range before the step either ([PRO 2.2]
// `top(L)`; BRIEF §6 widens the range before adding load where the smallest step is a large relative jump, §9 reduces
// the load below the range in consecutive sessions). So the line says both in plain words, the count from
// `progression.belowToReduce` and the drop from `progression.loadDownBp` (the easier of that share and one step,
// [PRO 2.7] `reduced`), and, while the top of the range is below the entry's `repsCap` (the cap `top(L)` widens to,
// within its rep class's limit by V3), that the lifter works up to that cap at the lighter weight before stepping up
// again, the widening a step that left them under the range shows was needed: "all sets at 20 -> add 2.5 kg per
// dumbbell, restart at 12; under 12 twice in a row -> drop about 10%, then work up to 30 reps before the next step."
// (short from level 2: "...; under 12 twice -> drop 10%, up to 30 reps first."). With the top at the cap or no entry
// to read the cap from, and at the easiest load of the grid (where the drop is an easier exercise, [PRO 2.7]
// `AT_MINIMUM_LOAD`), the line states the down rule alone ("...; under 12 twice in a row -> drop about 10%."). Those
// lines are longer than the connected ones V8 measures: a note that does not fit at level 2 with them leaves out the
// widening (`fit` FIT_DOWN), then the whole clause (FIT_PLAIN, the connected line), before level 3 drops a caution or
// a carried line is rendered again, as `renderExerciseNote` tries them, and test/unit/notes-double-local.test.mjs
// renders the worst case of every shipped entry a double track can take against the budget.
function doubleBody(input, P, short, fit) {
  const { rx } = input;
  const next = isObject(rx.next) ? rx.next : null;
  const top = wholeNumber(next?.allSetsAt ?? rx.repRange?.[1], 'the top of the rep range', 1);
  const change = loadChange(input, P, short);
  if (change.kind === 'ceiling') return fill(P.template('progress.allSetsAt'), { top, change: change.text });
  const lo = wholeNumber(next?.restartAt ?? rx.repRange?.[0], 'the bottom of the rep range', 1);
  const suffix = short ? '.short' : '';
  const values = { top, change: change.text, lo };
  if (change.kind === 'step' && next?.coarse === COARSE_JUMP) {
    if (!input.localOnly) return fill(P.template(`progress.coarse${suffix}`), values);
    return fill(P.template(`progress.coarseLocal${suffix}`), { ...values, count: belowCount(input, P, true) });
  }
  if (!input.localOnly || !resettable(input) || fit >= FIT_PLAIN) return fill(P.template('progress.double'), values);
  const down = { ...values, count: belowCount(input, P, short), reset: dropText(input, P, short, input.R.get('progression.loadDownBp'), 'progression.loadDownBp') };
  const cap = widenCap(input, top);
  if (fit >= FIT_DOWN || cap === null || atEasiest(input)) return fill(P.template('progress.doubleLocalDown'), down);
  return fill(P.template(`progress.doubleLocal${suffix}`), { ...down, cap });
}

// `progression.belowToReduce` exposures in a row, in words ([PRO 2.7] down rule; `countText`).
function belowCount(input, P, short) {
  return countText(wholeNumber(input.R.get('progression.belowToReduce'), 'The rules value progression.belowToReduce', 1), P, short);
}

// The top of the range a local-only lifter may widen to before stepping up again: the entry's `repsCap` ([PRO 2.2]
// `cap`, which V3 keeps within its rep class's value of `progression.repsCap` and the C18 limit: 15 for compounds and
// large-muscle isolation, 30 for small isolation, BRIEF §6), when it lies above the line's top; null otherwise, and
// without an entry (a transient slot, 8.11), whose cap the note cannot read.
function widenCap(input, top) {
  const cap = input.entry?.repsCap;
  return Number.isInteger(cap) && cap > top ? cap : null;
}

// [PRO 2.8]: a linear track steps up after each session with every set at the reps, however large the step, and its
// protection is `LINEAR_RESET` (progression-and-versions.md 2.8, A16): `failsToReset` sessions in a row short of the
// reps take the load back to `resetBp` of it, at least one step lighter. recalculate-plan applies that reset from
// logged sets, which a local-only plan never gives it (final coach finding P7-S7-01), so there every linear line with
// a load to take back says it, in plain words and from `progression.linear`'s values: "all sets at 8 -> add 2.5 kg
// per dumbbell next time; under 8 twice in a row -> drop about 10%.", and at a ceiling "all sets at 8 -> heaviest
// weight, so stay there; recalculate-plan looks for a next step; under 8 twice in a row -> drop about 10%.". From
// level 2 the step form leaves out "next time", the count "in a row" and the drop "about" ("all sets at 8 -> add 2.5 kg
// per dumbbell; under 8 twice -> drop 10%."). V8's proof does not cover that line (V8 renders an entry's coached
// method, not the linear track D-091 gives a beginner's anchor), so test/unit/notes-linear-local.test.mjs renders the
// worst case of every shipped entry a beginner's linear track can take against the budget.
function linearBody(input, P, short) {
  const { rx } = input;
  const reps = wholeNumber((isObject(rx.next) ? rx.next.allSetsAt : null) ?? rx.repRange?.[0] ?? rx.target, 'the linear rep target', 1);
  const change = loadChange(input, P, short);
  const ceiling = change.kind === 'ceiling';
  if (!input.localOnly || !resettable(input)) {
    return ceiling ? fill(P.template('progress.allSetsAt'), { top: reps, change: change.text }) : fill(P.template('progress.linear'), { reps, change: change.text });
  }
  const linear = input.R.get('progression.linear');
  const count = countText(wholeNumber(linear?.failsToReset, 'The rules value progression.linear.failsToReset', 1), P, short);
  const values = { reps, change: change.text, count, reset: dropText(input, P, short, linear?.resetBp, 'progression.linear.resetBp') };
  return fill(P.template(ceiling ? 'progress.allSetsAtLocal' : `progress.linearLocal${short ? '.short' : ''}`), values);
}

// A load the linear reset or the double down rule can take back ([PRO 2.7, 2.8] `reduced`): a loaded type whose grid
// holds more than one load. An exercise without a weight, or a kit of one load (body weight alone, one implement), has
// none, so its line keeps the connected form.
function resettable(input) {
  return input.loadKind !== null && input.fixedLoad === null;
}

// The load in force is the easiest of its grid: no lighter load, or no more assistance, to reset to.
function atEasiest(input) {
  const { load, rx } = input;
  if (load === null || !isObject(rx.grid)) return false;
  return (input.loadKind === 'assistance' ? aboveG(rx.grid, load) : belowG(rx.grid, load)) === null;
}

// A number of sessions in a row, in words: "once", "twice in a row", "3 times in a row" (short forms "twice", "3
// times"); the linear reset's `progression.linear.failsToReset` and the double down rule's
// `progression.belowToReduce`.
function countText(times, P, short) {
  const suffix = short ? '.short' : '';
  if (times === 1) return P.template('count.once');
  if (times === 2) return P.template(`count.twice${suffix}`);
  return fill(P.template(`count.times${suffix}`), { n: times });
}

// A drop in plain words from its share in basis points (`progression.linear.resetBp` for the linear reset, [PRO 2.8];
// `progression.loadDownBp` for the double down rule, [PRO 2.7]; `rulesKey` names the value in the error): the load goes
// to that share of itself, rounded to the easier grid load and at least one step easier (`reduced`), so "drop about
// 10%" at 9000. An added load scales with the body weight it rides on (`scaleLoad`: the share of body weight plus the
// added load), so its line counts the body weight ("drop about 10%, counting body weight"); assisted work gets easier
// with more assistance. A share that rounds to no whole percent (above 9950) leaves the one step ("drop one weight
// step"). With the load in force at the easiest load of its grid there is none to drop to, and the engine asks for an
// easier exercise instead ([PRO 2.7, 2.8] `AT_MINIMUM_LOAD`, 2.12), so the line says so ("ask for an easier one").
function dropText(input, P, short, bp, rulesKey) {
  if (!Number.isInteger(bp) || bp < 0 || bp > BP_ONE) throw new RangeError(`The rules value ${rulesKey} must be a whole number of basis points from 0 to ${BP_ONE}, not ${JSON.stringify(bp)}.`);
  const pct = Math.round((BP_ONE - bp) / BP_PER_PERCENT);
  const assistance = input.loadKind === 'assistance';
  if (atEasiest(input)) return P.template(`change.easier${short ? '.short' : ''}`);
  if (pct === 0) return P.template(assistance ? 'reset.stepAssistance' : 'reset.step');
  const phrase = assistance ? 'reset.moreAssistance' : input.loadKind === 'added' ? 'reset.dropCounting' : 'reset.drop';
  return fill(P.template(`${phrase}${short ? '.short' : ''}`), { pct });
}

function topSetBody(input, P, short) {
  const { rx } = input;
  const hi = wholeNumber((isObject(rx.next) ? rx.next.allSetsAt : null) ?? rx.topSet?.repRange?.[1] ?? rx.repRange?.[1], 'the top of the top-set range', 1);
  const rir = rx.effort?.rirMin;
  const change = loadChange(input, P, short);
  if (Number.isInteger(rir) && rir > 0) return fill(P.template('progress.topSet'), { hi, rir, change: change.text });
  return fill(P.template('progress.topSetAny'), { hi, change: change.text });
}

function durationBody(input, P, short) {
  const seconds = wholeNumber(input.rx.durationSec, 'rx.durationSec', 1);
  const cap = input.entry?.durationCapSec;
  const step = wholeNumber(input.R.get('progression.durationStepSec'), 'progression.durationStepSec', 1);
  if (Number.isFinite(cap) && seconds >= cap) return fill(P.template('progress.seconds'), { seconds, change: ceilingText(input, P, short) });
  const add = Number.isFinite(cap) ? Math.min(step, cap - seconds) : step;
  return fill(P.template('progress.seconds'), { seconds, change: fill(P.template('change.add'), { step: fill(P.template('rest.seconds'), { sec: add }) }) });
}

function carryBody(input, P, short) {
  const { rx, entry } = input;
  const distance = byDistance(input);
  const amount = wholeNumber(distance ? rx.distanceM : rx.durationSec, distance ? 'rx.distanceM' : 'rx.durationSec', 1);
  const carry = input.R.get('progression.carry');
  const step = wholeNumber(distance ? carry?.distanceStepM : carry?.durationStepSec, 'progression.carry', 1);
  const cap = distance ? entry?.distanceCapM : entry?.durationCapSec;
  const base = isObject(rx.base) ? (distance ? rx.base.distanceM : rx.base.durationSec) : null;
  const measure = (value) => (distance ? `${value} m` : fill(P.template('rest.seconds'), { sec: value }));
  if (!Number.isFinite(cap)) return fill(P.template('progress.carryOpen'), { amount: measure(step) });
  const change = loadChange(input, P, short);
  const withBase = Number.isFinite(base) && change.kind !== 'ceiling';
  if (amount >= cap) {
    return withBase
      ? fill(P.template('progress.carryAtCap'), { change: change.text, base: measure(base) })
      : fill(P.template('progress.carryAtCapNoBase'), { change: change.text });
  }
  const values = { amount: measure(Math.min(step, cap - amount)), cap: measure(cap), change: change.text };
  return withBase ? fill(P.template('progress.carry'), { ...values, base: measure(base) }) : fill(P.template('progress.carryNoBase'), values);
}

function calibrateBody(input, P, short) {
  const { instruction } = input;
  const suffix = short ? '.short' : '';
  const { up, down } = calibrationChanges(input, P, suffix);
  if (Number.isInteger(instruction.upIfRepsAbove) && Number.isInteger(instruction.downIfRepsBelow)) {
    return fill(P.template(`progress.calibrate${suffix}`), { hi: instruction.upIfRepsAbove, lo: instruction.downIfRepsBelow, up, down });
  }
  return fill(P.template(`progress.calibrateAny${suffix}`), { up, down });
}

// Week one of a track with one load (`fixedLoad`, review finding p7-local-only N3) whose start found nothing to carry:
// a find-your-working-weight instruction, or an empty load, which R-08-010 reads as one. There is no weight to find,
// so week one calibrates the reps on the rep schemes: the double progression's lever at the only load is reps ([PRO
// 2.2]: with no heavier load the top of the range rises to the cap), and reps that fall short at the easiest load lead
// to an easier exercise ([PRO 2.12] `AT_MINIMUM_LOAD`). A carry, which has no reps, keeps its own line.
function fixedWeekOne(input) {
  if (input.fixedLoad === null || input.scheme === 'duration' || input.scheme === 'carry') return false;
  return input.instruction?.kind === 'find_working_weight' || (input.instruction === null && !Number.isFinite(input.rx.load));
}

// 10.1's calibration line over the range DO shows (a top set's own range): "week 1 = calibration: set 1 over {hi} ->
// keep it, add reps; under {lo} -> ask for an easier one." From level 2 its short form adds no more to PROGRESS than the
// find-your-working-weight extra this note leaves off DO, against the step line of V8's find-your-working-weight
// variant of a double or top-set prescription; a linear one with a load step of 4 characters ("add 5 lb next time")
// comes out at most 2 characters longer (10.2).
function fixedWeekOneBody(input, P, short) {
  const { rx } = input;
  const suffix = short ? '.short' : '';
  const range = isRange(rx.topSet?.repRange) ? rx.topSet.repRange : rx.repRange;
  const hi = wholeNumber(range?.[1], 'the top of the rep range', 1);
  const lo = wholeNumber(range?.[0], 'the bottom of the rep range', 1);
  return fill(P.template(`progress.calibrate${suffix}`), { hi, lo, up: P.template(`change.keep${suffix}`), down: P.template(`change.easier${suffix}`) });
}

// [STR K3] and 4.6: without a load step (`step` null, a carried nominal load; a reps_only exercise, which has no weight
// whatever its instruction says) set 1 picks the variation, except at the heaviest load of the grid (no assistance
// left), where the lever is reps, as with a step (`atGridEnd`); a hold's step is in seconds (`unit` "s", or a duration
// exercise, which has no weight either); a load step is in the instruction's unit, else the exercise's.
function calibrationChanges(input, P, suffix) {
  const { step, unit } = input.instruction;
  const hold = unit === SECONDS_UNIT || (input.loadKind === null && input.scheme === 'duration');
  if (input.loadKind === null && !hold) return { up: P.template(`change.harder${suffix}`), down: P.template(`change.easier${suffix}`) };
  if (step === null) return { up: P.template(`${atGridEnd(input, true) ? 'change.keep' : 'change.harder'}${suffix}`), down: P.template(`change.easier${suffix}`) };
  if (!Number.isFinite(step) || step <= 0) {
    throw new TypeError('A calibrate instruction needs its step [STR K3]: a positive number in its unit, or null when there is no load step.');
  }
  if (hold) {
    const seconds = fill(P.template('rest.seconds'), { sec: step });
    return { up: fill(P.template(`change.add${suffix}`), { step: seconds }), down: fill(P.template(`change.drop${suffix}`), { step: seconds }) };
  }
  const assisted = input.loadKind === 'assistance';
  const text = loadText(input, P, step, UNITS.has(unit) ? unit : input.unit);
  const up = fill(P.template(`${assisted ? 'change.less' : 'change.add'}${suffix}`), { step: text });
  const down = fill(P.template(`${assisted ? 'change.more' : 'change.drop'}${suffix}`), { step: text });
  return {
    up: atGridEnd(input, true) ? P.template(`change.keep${suffix}`) : up,
    down: atGridEnd(input, false) ? P.template(`change.easier${suffix}`) : down,
  };
}

// Whether the starting load is already the hardest (heaviest, or no assistance left) or the easiest load of its grid,
// so a calibration step that way cannot be set up (review finding P4-07: "set 1 over 10 -> add 5 lb" on the 50 lb
// dumbbell of a 5-50 lb set). There the double progression's lever is reps ([PRO 2.2]: no heavier load lets the top of
// the range reach the cap), so "keep it, add reps"; at the easiest load, an easier exercise ([PRO 2.12]
// `AT_MINIMUM_LOAD`), the line 10.1 gives a calibration without a load step. A grid of one load is at both ends. False
// when the load or the grid is not known, which leaves the step as the instruction gives it.
function atGridEnd(input, harder) {
  const { rx, loadKind, load } = input;
  if (loadKind === null || load === null || !isObject(rx.grid)) return false;
  const heavier = loadKind === 'assistance' ? !harder : harder;
  return (heavier ? aboveG(rx.grid, load) : belowG(rx.grid, load)) === null;
}

// The real next step [PRO 4.8]: one grid step of load (less assistance for assisted work; at a coarse step the jump
// the lifter is asked about); while the load is still empty, the step the grid gives from any load (`next.step`, R-08-012
// and R-08-013): its one size on an evenly spaced grid ("add 2.5 kg", "add 5 lb per dumbbell"), the range of its sizes
// on an uneven one ("add 2-4 kg" on kettlebells), in the exercise's unit either way (an empty added load too: it means
// 0, and harder is one step more, [PRO 2.10]); "add one weight step" only when nothing tells the step (no grid); or the
// ceiling when no heavier load exists, which is always so on a grid of one load (`fixedLoad`, its load in force even
// while `rx.load` is empty).
function loadChange(input, P, short) {
  const kind = input.loadKind;
  const ceiling = () => ({ kind: 'ceiling', text: ceilingText(input, P, short) });
  if (kind === null) return ceiling();
  const { rx } = input;
  const next = isObject(rx.next) ? rx.next : null;
  const change = (text) => ({ kind: 'step', text: fill(P.template(kind === 'assistance' ? 'change.less' : 'change.add'), { step: text }) });
  if (next !== null && Number.isFinite(next.load)) {
    const stepC = nextStepC(input, next.load);
    if (stepC !== null) return change(loadText(input, P, stepC / C_PER_UNIT));
  } else if (next !== null && input.load === null && stepRange(next.step) !== null) {
    const { min, max } = stepRange(next.step);
    return change(min === max ? loadText(input, P, min / C_PER_UNIT) : loadRangeText(input, P, min / C_PER_UNIT, max / C_PER_UNIT));
  } else if (next !== null || input.load !== null) {
    return ceiling();
  }
  return { kind: 'smallest', text: P.template(kind === 'assistance' ? 'change.lessSmallest' : 'change.smallest') };
}

// `next.step` of an empty load ([PRO 4.8] `nextStep`): {min, max}, whole numbers of C above 0 with min <= max; null
// otherwise.
function stepRange(step) {
  if (!isObject(step) || !Number.isInteger(step.min) || !Number.isInteger(step.max) || step.min <= 0 || step.max < step.min) return null;
  return { min: step.min, max: step.max };
}

// 10.1 (review findings P4-07 and P3-11): at a ceiling (no heavier load, no assistance left to take away, the rep cap
// of an exercise without a weight, a hold's cap) the plan holds and recalculate-plan's PROGRESS_BEYOND looks for a
// next step ([PRO 2.2, 2.7, 2.12]), which may find none that passes the pool (no harder variation in the database or
// none the equipment allows, no room for another set). So the line states the ceiling and that the lifter stays there,
// and names no option the planner may not have: "all sets at 15 -> heaviest weight, so stay there; recalculate-plan
// looks for a next step." It names "heaviest weight" (or "least assistance") only when a load is in force, the one case
// where that is the ceiling, and never for an added load of 0: that is body weight alone, the only load of a kit of
// body weight alone (review finding p7-local-only N3), so the exercise has no weight, as at a reps_only cap. The short
// form, from level 2, is shorter than the step line V8's worst case renders with the find-your-working-weight extra, so
// a note V8 lets fit still fits.
function ceilingText(input, P, short) {
  const suffix = short ? '.short' : '';
  const { loadKind, load } = input;
  if (loadKind === null || load === null || (loadKind === 'added' && load === 0)) return P.template(`change.ceiling${suffix}`);
  return P.template(`${loadKind === 'assistance' ? 'change.leastAssistance' : 'change.heaviest'}${suffix}`);
}

function nextStepC(input, nextLoad) {
  const { rx, loadKind, load } = input;
  let step = null;
  if (load !== null) {
    step = loadKind === 'assistance' ? load - nextLoad : nextLoad - load;
  } else if (isObject(rx.grid)) {
    if (loadKind === 'assistance') {
      const upper = aboveG(rx.grid, nextLoad);
      step = upper === null ? null : upper - nextLoad;
    } else {
      const lower = belowG(rx.grid, nextLoad);
      step = lower === null ? (loadKind === 'added' ? nextLoad : null) : nextLoad - lower;
    }
  } else if (loadKind === 'added') {
    step = nextLoad;
  }
  return step !== null && step > 0 ? step : null;
}

function loadText(input, P, value, unit = input.unit) {
  if (unit === null) throw new TypeError('A load step needs the exercise\'s unit, kg or lb.');
  const perImplement = input.perImplement === null ? '' : ` ${P.template(input.perImplement)}`;
  return `${amountText(value)} ${unit}${perImplement}`;
}

// A range of load steps in the exercise's unit, "2-4 kg" ("2-4 kg per hand" for two implements).
function loadRangeText(input, P, low, high) {
  if (input.unit === null) throw new TypeError('A load step needs the exercise\'s unit, kg or lb.');
  const perImplement = input.perImplement === null ? '' : ` ${P.template(input.perImplement)}`;
  return `${amountText(low)}-${amountText(high)} ${input.unit}${perImplement}`;
}

function amountText(value) {
  const amount = Math.round(value * C_PER_UNIT) / C_PER_UNIT;
  return `${Object.is(amount, -0) ? 0 : amount}`;
}

function byDistance(input) {
  if (input.type === 'short_distance_weight') return true;
  if (input.type === 'weight_duration' || input.scheme === 'duration') return false;
  return Number.isFinite(input.rx.distanceM);
}

// ---------------------------------------------------------------------------------------------------------------
// SWAP

// The phrases a SWAP line may use besides the names (10.1, D-088).
const SWAP_PHRASES = ['swap.none', 'swap.gentler', 'swap.noneGentler'];

// 10.1. A list of swaps (`noteSwapIds`, every one no harsher than the exercise, D-038) names the first two that can be
// written, "A / B", or reads `swap.none`. D-088's two options (`noteSwapOptions`) name option 1, for a busy or missing
// station, then the joint-friendly option 2, which is the only one a lifter in pain may take (the STOP line's "stop and
// swap"): BRIEF §8's "SWAP: <option 1> / <joint-friendly option 2>". So that no pain swap ever leads to option 1, the
// line marks option 2 whenever option 1 is not known to be no harsher than the exercise ("A / gentler: B"), and says so
// when there is no option 2 ("A / none gentler; if pain says stop, skip it today."); an option 1 marked `gentle` (no
// harsher, so either option serves for pain) reads as a D-038 line. Option 2 alone reads "B"; neither reads `swap.none`.
function swapBody(input, P, rules) {
  if (input.swapOptions !== null) return swapOptionsBody(input.swapOptions, P, rules);
  const names = [];
  for (const swap of input.swaps) {
    const name = swapName(swap, P, rules);
    if (name === null || names.includes(name)) continue;
    names.push(name);
    if (names.length === MAX_SWAPS) break;
  }
  return names.length === 0 ? P.template('swap.none') : names.join(SWAP_SEPARATOR);
}

// The same name given as both options is option 2 alone: the name is the gentle one, so it is never shown as option 1.
function swapOptionsBody(options, P, rules) {
  const second = swapName(options.second, P, rules);
  const named = swapName(options.first, P, rules);
  const first = named !== null && named !== second ? named : null;
  const firstGentle = isObject(options.first) && options.first.gentle === true;
  if (first === null && second === null) return P.template('swap.none');
  if (first === null) return second;
  if (second === null) return firstGentle ? first : `${first}${SWAP_SEPARATOR}${P.template('swap.noneGentler')}`;
  return `${first}${SWAP_SEPARATOR}${firstGentle ? second : fill(P.template('swap.gentler'), { name: second })}`;
}

// A swap's name as the line writes it (10.1): a name given as text, or the phrasebook's display name of {entryId,
// title} (its title when the phrasebook has none); null for an empty name or one the character rules reject.
function swapName(swap, P, rules) {
  let name = null;
  if (typeof swap === 'string') {
    name = oneLine(swap);
  } else if (isObject(swap) && typeof swap.title === 'string') {
    const id = swap.entryId ?? swap.id;
    name = typeof id === 'string' ? P.text(phraseKey.name(id), swap.title) : oneLine(swap.title);
  }
  if (name === null || name === '' || LINE_BREAK.test(name) || breaks(name, rules).length > 0) return null;
  return name;
}

// D-088's options form of `ctx.swaps` ({first, second}, each a name, {entryId, title, gentle?} or null), else null.
function swapOptionsOf(swaps) {
  if (!isObject(swaps)) return null;
  if (!Object.hasOwn(swaps, 'first') && !Object.hasOwn(swaps, 'second')) return null;
  const option = (value) => (typeof value === 'string' || isObject(value) ? value : null);
  return { first: option(swaps.first), second: option(swaps.second) };
}

// ---------------------------------------------------------------------------------------------------------------
// Phrases and text

// A stored translation is used only while the current character rules accept it (10.6: they may have tightened since
// it was validated); otherwise the English text stands in, as for a dropped phrase.
function phraseSource(phrasebook, rules) {
  const own = isObject(phrasebook?.phrases) ? phrasebook.phrases : {};
  const dropped = droppedPhrases(phrasebook);
  const ownText = (key) => {
    if (dropped.has(key) || !Object.hasOwn(own, key) || typeof own[key] !== 'string') return null;
    const text = oneLine(own[key]);
    return text === '' || LINE_BREAK.test(text) || breaks(text, rules).length > 0 ? null : text;
  };
  return {
    dropped,
    template(key) {
      const english = EN.phrases[key];
      if (typeof english !== 'string') throw new Error(`data/notes/en.json has no phrase ${key}.`);
      const text = ownText(key);
      return text !== null && samePlaceholders(text, english) ? text : english;
    },
    text(key, english) {
      const text = ownText(key);
      if (text !== null) return text;
      if (typeof english !== 'string' || oneLine(english) === '') throw new TypeError(`No text for the phrase ${key}.`);
      return oneLine(english);
    },
  };
}

function droppedPhrases(phrasebook) {
  const dropped = new Map();
  const given = phrasebook?.dropped;
  if (Array.isArray(given)) {
    for (const key of given) if (typeof key === 'string') dropped.set(key, null);
  } else if (isObject(given)) {
    for (const [key, text] of Object.entries(given)) dropped.set(key, typeof text === 'string' && oneLine(text) !== '' ? oneLine(text) : null);
  }
  return dropped;
}

function samePlaceholders(text, english) {
  const names = (s) => [...new Set([...s.matchAll(PLACEHOLDER)].map((m) => m[1]))].sort().join('\u0000');
  return names(text) === names(english);
}

function fill(template, values) {
  return template.replace(PLACEHOLDER, (match, name) => {
    if (!Object.hasOwn(values, name) || values[name] === null || values[name] === undefined) {
      throw new Error(`The phrase "${template}" has the placeholder {${name}}, which the renderer does not fill.`);
    }
    return String(values[name]);
  });
}

function labelled(P, label, body) {
  return oneLine(`${P.template(phraseKey.label(label))} ${body}`);
}

function sentence(text) {
  const trimmed = oneLine(text);
  return SENTENCE_END.test(trimmed) ? trimmed : `${trimmed}.`;
}

function oneLine(text) {
  return String(text).normalize('NFC').trim();
}

function textRules(R) {
  const strings = (key) => listOf(R.get(key)).filter((value) => typeof value === 'string' && value !== '');
  return { forbidden: strings('notes.forbiddenChars'), markers: strings('notes.markupMarkers') };
}

function breaks(text, rules) {
  return [...rules.forbidden, ...rules.markers].filter((banned) => text.includes(banned));
}

function measured(note) {
  if (Number.isFinite(note.length)) return note.length;
  return typeof note.text === 'string' ? note.text.length : Infinity;
}

function wholeNumber(value, what, min) {
  if (!Number.isInteger(value) || value < min) throw new TypeError(`${what} must be a whole number of ${min} or more, not ${JSON.stringify(value)}.`);
  return value;
}

function positiveInteger(value, key) {
  return wholeNumber(value, `The rules value ${key}`, 1);
}

function isRange(range) {
  return Array.isArray(range) && range.length === 2 && Number.isInteger(range[0]) && Number.isInteger(range[1]) && range[0] >= 1 && range[0] <= range[1];
}

function listOf(value) {
  return Array.isArray(value) ? value : [];
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function deepFreeze(value) {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const item of Object.values(value)) deepFreeze(item);
    Object.freeze(value);
  }
  return value;
}
