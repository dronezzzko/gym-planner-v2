import { buildCustomTemplateBody } from '../hevy/payload.mjs';
import { displayLoad } from '../load/grid.mjs';
import { readSideType } from '../load/history.mjs';
import { backoffLoad, onGridEasier } from '../progress/decide.mjs';
import { coversTrack, owedReserve } from '../progress/overlays.mjs';
import { slotSets } from '../store/writeplan.mjs';

/**
 * Prescription views shared by the commands that describe a plan's routines (DESIGN.md 5.3): `plan-show`, the plan
 * summary of `plan-generate` and `plan-evaluate`, the previews' `changes` and the proposals' swap targets
 * (`swapTarget`). Each reads a slot through `slotSets`,
 * the function `desiredRoutine` builds the routine payload from, with the plan's overlays rendered, so what the user
 * is shown is what the write plan sends. Every load is text in the exercise's own unit ("62.5 kg", "25 kg per
 * dumbbell", "10 kg added", "30 kg assistance"), never a whole number of C (hundredths of the unit). Also the exercise
 * type a custom exercise is created with (`customTypeOf`, `customWriteType`), which the skill names when it asks for
 * consent (R-04-040).
 */

/** The keys whose whole-number values are loads in C wherever they appear in a shown value. */
export const LOAD_KEYS = Object.freeze(['load', 'topLoad', 'backoffLoad', 'ceiling']);

/** The keys of a track's prescription (`rx`) that the rendered routine carries. */
export const RX_KEYS = Object.freeze(['load', 'sets', 'repRange', 'target', 'effort', 'topSet', 'backoff', 'durationSec', 'distanceM']);

const LOADS = new Set(LOAD_KEYS);
const WORKING_PARTS = new Set(['top', 'work']);
// The schemes whose DO line states no RIR (DESIGN.md 10.1: "a hold or a carry states no RIR"; its injury reserve is
// said in words), so a view of one shows no effort: what the user is shown is what the routine says.
const NO_EFFORT_SCHEMES = new Set(['duration', 'carry']);

/**
 * How a load of a slot is shown: `displayLoad` in the track's unit with the field of its template type (`added` for
 * a weighted bodyweight exercise, `assistance` for an assisted one, `per_dumbbell` for a two-implement entry, else
 * `load`).
 * @param {{unit: string | null, field: string, perImplement: boolean}} planned a `slotSets` result
 * @param {'kg' | 'lb' | null} [fallbackUnit] the unit when the track names none (the profile's weight unit)
 * @returns {(c: number | null | undefined) => string | null} null for an empty load
 */
export function loadShower(planned, fallbackUnit = null) {
  const unit = planned?.unit === 'lb' || planned?.unit === 'kg' ? planned.unit : fallbackUnit === 'lb' ? 'lb' : 'kg';
  const field = planned?.field === 'added' || planned?.field === 'assistance' ? planned.field : planned?.perImplement ? 'per_dumbbell' : 'load';
  return (c) => (Number.isInteger(c) ? displayLoad(c, unit, field) : null);
}

/**
 * `loadShower` for a track outside any routine view (a changelog item's own values, a proposal's reason): the
 * track's unit and the field of its template type and entry.
 * @param {object | null | undefined} track
 * @param {{entries: Map<string, object>} | null | undefined} db
 * @param {object | null | undefined} plan for the profile's weight unit when the track names none
 * @returns {(c: number | null | undefined) => string | null}
 */
export function trackLoadShower(track, db, plan) {
  const entry = typeof track?.entryId === 'string' ? (db?.entries?.get(track.entryId) ?? null) : null;
  const type = track?.templateType ?? entry?.hevy?.type ?? null;
  const field = type === 'bodyweight_weighted' ? 'added' : type === 'bodyweight_assisted' ? 'assistance' : 'load';
  return loadShower({ unit: track?.unit ?? null, field, perImplement: entry?.implements === 2 }, profileUnit(plan));
}

/**
 * Every whole-number load at one of `LOAD_KEYS` in a value, at any depth (a change's nested `backoff.load`, a
 * proposal's `jumpFailed.load`), as text through `show`; everything else is copied unchanged.
 * @param {any} value
 * @param {(c: number) => string | null} show
 * @returns {any}
 */
export function shownLoads(value, show) {
  if (Array.isArray(value)) return value.map((v) => shownLoads(v, show));
  if (!isObject(value)) return value === undefined ? null : value;
  const out = {};
  for (const [k, v] of Object.entries(value)) out[k] = LOADS.has(k) && Number.isInteger(v) ? show(v) : shownLoads(v, show);
  return out;
}

/**
 * A managed slot's routine exercise in the words of `plan-show` and the plan summary: the working sets as the
 * routine holds them (a top set, or the straight sets), their reps, load and effort (null for a hold or a carry, whose
 * note states none), the ramp sets, the back-off sets after a top set (`{sets, reps, load}`: their own reps and their
 * own, lighter load) and `lighter` under an easy week or a pain hold.
 * @param {object} plan a plan or a draft carrying `prescription` (and `profile`, for the dumbbell convention and the
 *   body weight that the payload uses)
 * @param {object} slot
 * @param {{R?: object, db?: object}} ctx the rules (overlays are rendered with them) and the database
 * @returns {{sets: number, reps: string | null, load: string | null, effort: string | null, warmups: number,
 *   backoff?: {sets: number, reps: string | null, load: string | null}, lighter?: true}}
 */
export function exerciseSets(plan, slot, ctx) {
  const planned = slotSets(plan, slot, { R: ctx.R, db: ctx.db, lenient: true });
  const show = loadShower(planned, profileUnit(plan));
  const working = planned.sets.filter((s) => WORKING_PARTS.has(s.part));
  const backoff = planned.sets.filter((s) => s.part === 'backoff');
  const out = {
    sets: working.length,
    reps: repsText(working[0]),
    load: show(working[0]?.c),
    effort: statesNoEffort(plan, slot) ? null : effortText(planned.rendered?.effort),
    warmups: planned.sets.filter((s) => s.part === 'warmup').length,
  };
  if (backoff.length > 0) out.backoff = { sets: backoff.length, reps: repsText(backoff[0]), load: show(backoff[0].c) };
  if (planned.rendered?.lighter === true) out.lighter = true;
  return out;
}

/**
 * A managed slot's prescription as its routine renders it (the base plus every covering overlay, [PRO 2.14]), in the
 * track's `rx` form: `load`, `sets` (on a top-set track the top set and its back-off sets, as `rx.sets` counts them),
 * `repRange`, `target`, `effort` `{rirMin, rirMax}` (the effort its notes' DO line reads, so null for a hold or a
 * carry, whose DO line states no RIR, 10.1), `topSet` `{repRange, target}` and `backoff` `{sets, repRange,
 * load}` (null without a top set), `durationSec` and `distanceM` for a timed or distance exercise, plus `lighter: true`
 * under an overlay. `shown` has the loads as text, `raw` in
 * C, for comparing two renderings without reading their display. With `base`, the overlays are left out: the plan's
 * own prescription, which comes back when they end. An easy week's end gives the base back as it stands; a pain
 * reduction's does not (Stage 6 finding p3 N2): when the pain is better the load builds back one step at a time from
 * the lighter one toward a ceiling, the base load less the cut a re-fit's injury reserve still owes the reduction
 * (`owedReserve`, the RESERVE_OWED mark, [PRO 2.14]), restarting at the bottom of the range. So under a pain reduction
 * the base view gives that ceiling as `load` (its back-off load with it), `target` the range's `lo`, and `buildsBack:
 * true`: the lifter reaches that load from this week's lighter one, it does not return at once.
 * @param {object} plan
 * @param {object | null | undefined} slot
 * @param {{R?: object, db?: object}} ctx
 * @param {{base?: boolean}} [opts]
 * @returns {{shown: object, raw: object} | null} null for a missing or unmanaged slot or a slot without a track
 */
export function renderedRx(plan, slot, ctx, opts = {}) {
  if (!isObject(slot) || slot.managed === false) return null;
  const buildsBack = opts.base === true && painCovers(plan, slot.trackId);
  const source = opts.base === true ? withoutOverlays(buildsBack ? atBuildBack(plan, slot, ctx) : plan) : plan;
  const planned = slotSets(source, slot, { R: ctx.R, db: ctx.db, lenient: true });
  const r = planned.rendered;
  if (!isObject(r)) return null;
  const raw = {
    load: wholeOrNull(r.load),
    sets: wholeOrNull(r.sets),
    repRange: rangeOrNull(r.repRange),
    target: wholeOrNull(r.target),
    effort: isObject(r.effort) && !statesNoEffort(source, slot) ? { rirMin: r.effort.rirMin ?? null, rirMax: r.effort.rirMax ?? null } : null,
    topSet: isObject(r.topSet) ? { repRange: rangeOrNull(r.topSet.repRange), target: wholeOrNull(r.topSet.target) } : null,
    backoff: isObject(r.backoff) ? { sets: wholeOrNull(r.backoff.sets), repRange: rangeOrNull(r.backoff.repRange), load: wholeOrNull(r.backoff.load) } : null,
  };
  if (Number.isInteger(r.durationSec)) raw.durationSec = r.durationSec;
  if (Number.isInteger(r.distanceM)) raw.distanceM = r.distanceM;
  if (r.lighter === true) raw.lighter = true;
  if (buildsBack) raw.buildsBack = true;
  return { raw, shown: shownLoads(raw, loadShower(planned, profileUnit(plan))) };
}

function painCovers(plan, trackId) {
  const overlays = isObject(plan?.prescription?.overlays) ? Object.values(plan.prescription.overlays) : [];
  return typeof trackId === 'string' && overlays.some((o) => o?.kind === 'PAIN_REDUCTION' && coversTrack(o, trackId));
}

// The plan with the slot's track as a pain reduction's end leaves it at the top of its build-back (`renderedRx`): its
// load the ceiling, its target `lo`, a top-set track's back-off load following that top load ([PRO 2.9]).
function atBuildBack(plan, slot, ctx) {
  const track = plan.prescription.tracks[slot.trackId];
  if (!isObject(track) || !isObject(track.rx)) return plan;
  const lo = Array.isArray(track.base?.repRange) ? track.base.repRange[0] : null;
  const rx = { ...track.rx, load: buildBackLoad(track, ctx.R) };
  if (Number.isInteger(lo)) {
    rx.target = lo;
    if (isObject(rx.topSet)) rx.topSet = { ...rx.topSet, target: lo };
  }
  const at = { ...track, rx };
  if (isObject(rx.backoff) && rx.load !== track.rx.load) {
    rx.backoff = { ...rx.backoff, load: backoffLoad(at, ctx.R, { entry: ctx.db?.entries?.get(track.entryId) ?? null }) };
  }
  return { ...plan, prescription: { ...plan.prescription, tracks: { ...plan.prescription.tracks, [track.trackId]: at } } };
}

// The ceiling a pain reduction's end builds back to: the base load less the cut its owed reserve stands for, by the
// shared relation from the effort that reserve raised, on the grid in the easier direction (the build-back's own
// computation, [PRO 2.14] with Stage 6 finding P3-06's owed cut); the base load when nothing is owed.
function buildBackLoad(track, R) {
  const L = track.rx.load;
  const k = owedReserve(track);
  if (!Number.isInteger(L) || k === 0 || !Number.isInteger(track.rx.target) || !isObject(track.rx.effort)) return L;
  const D = R.get('strengthModel.epleyDivisor');
  const t = track.rx.target;
  const rirOld = track.rx.effort.rirMin - k;
  const scaled = (x) => Math.floor((x * (D + t + rirOld)) / (D + t + rirOld + k));
  const assisted = readSideType(track.templateType) === 'bodyweight_assisted' && Number.isFinite(track.bodyweight);
  return onGridEasier(track, assisted ? track.bodyweight - scaled(track.bodyweight - L) : scaled(L));
}

/**
 * The reps of a set row as the routine holds them: "8-12", "5", "30 s" or "40 m".
 * @param {{repRange?: number[] | null, durationSec?: number | null, distanceM?: number | null} | undefined} row
 * @returns {string | null}
 */
export function repsText(row) {
  if (!isObject(row)) return null;
  if (Array.isArray(row.repRange)) return row.repRange[0] === row.repRange[1] ? `${row.repRange[0]}` : `${row.repRange[0]}-${row.repRange[1]}`;
  if (Number.isInteger(row.durationSec)) return `${row.durationSec} s`;
  if (Number.isInteger(row.distanceM)) return `${row.distanceM} m`;
  return null;
}

/**
 * An effort in reps in reserve: "1-2 RIR" or "2 RIR".
 * @param {{rirMin?: number, rirMax?: number} | null | undefined} effort
 * @returns {string | null}
 */
export function effortText(effort) {
  if (!isObject(effort) || !Number.isInteger(effort.rirMin)) return null;
  return effort.rirMin === effort.rirMax || !Number.isInteger(effort.rirMax) ? `${effort.rirMin} RIR` : `${effort.rirMin}-${effort.rirMax} RIR`;
}

// The options that put another exercise in the exercise's place: a track's swap to a variation (`SWAP_VARIATION`), a
// pain or skip proposal's `SWAP`, and a safety swap's candidates in order (`SWAP`, `SWAP_2`, ...).
const SWAP_OPTION = /^SWAP(?:_VARIATION|_\d+)?$/;

/**
 * The exercise a swap option puts in the exercise's place (DESIGN.md 5.3 `swapTo`; Stage 6 finding p2 N6), so the
 * skill names it before the user chooses, not in the next preview: `{entryId, name}`, `name` the exact Hevy title as
 * `nameOf` gives it, and `method: {from, to}` when the option's effect gives the progression method the exercise
 * swapped in gets (`effect.method`, recalculation's `swapInMethod`) and it differs from the replaced track's (a top set
 * with back-off sets that becomes straight sets; a beginner's rep range that becomes fixed reps on a main lift, Stage 6
 * finding P1F-03). Null for any other option, a swap with no eligible exercise and a generated layout.
 * @param {{id?: string, effect?: object} | null | undefined} o a proposal option as the plan stores it
 * @param {{method?: string} | null | undefined} track the track the option swaps out, when known: a track proposal's
 *   own, a safety swap's the head's at its slot (`slotTrack` with the exercise it replaces), never the candidate's
 *   swapped-in one
 * @param {(entryId: string, templateId: string | null) => string} nameOf
 * @returns {{entryId: string, name: string, method?: {from: string, to: string}} | null}
 */
export function swapTarget(o, track, nameOf) {
  const effect = isObject(o?.effect) ? o.effect : {};
  if (typeof o?.id !== 'string' || !SWAP_OPTION.test(o.id) || effect.generated === true || typeof effect.entryId !== 'string') return null;
  const out = { entryId: effect.entryId, name: nameOf(effect.entryId, typeof effect.templateId === 'string' ? effect.templateId : null) };
  const from = isObject(track) ? track.method : undefined;
  if (typeof effect.method === 'string' && typeof from === 'string' && effect.method !== from) out.method = { from, to: effect.method };
  return out;
}

/**
 * The exercise type the plan would create a database entry's custom exercise with (H-EX-6, R-04-040): the
 * `exercise_type` of its `POST /v1/exercise_templates` body (`buildCustomTemplateBody`, D-015's create-side name, so
 * `bodyweight_reps` for a weighted bodyweight entry), which can never be edited afterwards, not even in the app. Null
 * when the plan cannot create one: the entry is not an unresolved one (`hevy.status`, no Hevy template of its own)
 * whose resolution is `unavailable` with reason `not_found` (the custom templates `planWrites` creates, building.md
 * section 7), or its body cannot be built (a type Hevy cannot create, no primary muscle, no Hevy equipment category).
 * @param {object | null | undefined} entry the database entry
 * @param {object | null | undefined} record its resolution record ([TAX 4.4])
 * @param {object} taxonomy
 * @returns {string | null}
 */
export function customTypeOf(entry, record, taxonomy) {
  if (entry?.hevy?.status !== 'unresolved' || record?.status !== 'unavailable' || record.reason !== 'not_found') return null;
  try {
    return buildCustomTemplateBody(entry, taxonomy).exercise.exercise_type;
  } catch (error) {
    if (error instanceof TypeError) return null;
    throw error;
  }
}

/**
 * The `type` of a custom-exercise write in a preview's `writes[]` (DESIGN.md 5.3; R-04-040): the `exercise_type` the
 * staged request body sends, the type Hevy locks in for good, so the skill names it in the consent it asks for.
 * @param {{body?: {exercise?: {exercise_type?: string}}} | null | undefined} request the write's staged request
 * @returns {string | null} null for a request that creates no custom exercise
 */
export function customWriteType(request) {
  const type = request?.body?.exercise?.exercise_type;
  return typeof type === 'string' ? type : null;
}

/**
 * The track of the slot a slot-scoped proposal names (a safety swap's `{session, slot}`), in the plan's active sessions.
 * @param {object} plan
 * @param {{session?: string, slot?: string} | null | undefined} scope
 * @param {string | null} [entryId] the exercise the slot must hold, when the proposal names it (a safety swap's
 *   `trigger.entryId`, the exercise it replaces), so a slot key now held by another exercise gives no track
 * @returns {object | null} null when the scope names no slot of an active session, the slot no track, or the slot holds
 *   another exercise than `entryId`
 */
export function slotTrack(plan, scope, entryId = null) {
  if (typeof scope?.session !== 'string' || typeof scope?.slot !== 'string') return null;
  const sessions = Array.isArray(plan?.prescription?.sessions) ? plan.prescription.sessions : [];
  const session = sessions.find((s) => isObject(s) && s.status !== 'retired' && s.key === scope.session);
  const slot = (Array.isArray(session?.slots) ? session.slots : []).find((x) => x?.key === scope.slot);
  if (typeof entryId === 'string' && slot?.entryId !== entryId) return null;
  return typeof slot?.trackId === 'string' ? (plan.prescription?.tracks?.[slot.trackId] ?? null) : null;
}

/**
 * Whether a slot's DO line says the injury reserve in words (10.1, 8.1 change 133): a hold or a carry whose slot
 * carries `extraRir` above 0. Its view shows no effort, so a comparison of what is written reads this instead.
 * @param {object} plan
 * @param {object | null | undefined} slot
 * @returns {boolean}
 */
export function reserveInWords(plan, slot) {
  return statesNoEffort(plan, slot) && Number.isFinite(slot?.extraRir) && slot.extraRir > 0;
}

// A hold or a carry: by the slot's scheme or its track's method (the same value in a valid plan, 6c).
function statesNoEffort(plan, slot) {
  return NO_EFFORT_SCHEMES.has(slot?.scheme) || NO_EFFORT_SCHEMES.has(plan?.prescription?.tracks?.[slot?.trackId]?.method);
}

function withoutOverlays(plan) {
  return { ...plan, prescription: { ...(isObject(plan?.prescription) ? plan.prescription : {}), overlays: {} } };
}

function profileUnit(plan) {
  const unit = plan?.profile?.units?.weight;
  return unit === 'lb' || unit === 'kg' ? unit : null;
}

function wholeOrNull(value) {
  return Number.isInteger(value) ? value : null;
}

function rangeOrNull(range) {
  return Array.isArray(range) && range.length === 2 ? [range[0], range[1]] : null;
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
