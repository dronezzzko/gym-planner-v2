import { parseInstant } from '../util/time.mjs';
import { VALUE_FIELDS, align, assignKeys, itemId, sameValue, sameWeight, signature } from './align.mjs';
import { WEIGHT_TOL_KG } from './canonical.mjs';

/**
 * Candidates and classification of the reconciliation design [SYN 2.3.6, 2.3.7]: which workouts could have changed a
 * routine since its baseline, and, item by item, whether a difference between Hevy's routine `C` and the baseline `B`
 * is Hevy's automatic update, display data, the in-workout "Update Routine" choice, a stale layout, a deliberate edit
 * or something to ask about. Pure: no clock, no I/O, inputs never modified.
 *
 * @typedef {import('./canonical.mjs').NRoutine} NRoutine
 * @typedef {import('./canonical.mjs').NWorkout} NWorkout
 * @typedef {import('./align.mjs').DiffItem} DiffItem
 * @typedef {NWorkout & {variants?: NWorkout[]}} Candidate
 *   a workout; `variants` are its recorded bodies, the current (or, for a deleted workout, the last) body first, then
 *   earlier bodies newest first; without `variants` the workout is its only variant
 * @typedef {{managed?: boolean, templateType?: string, stepKg?: number | null}} SlotInfo
 *   what classification needs about a baseline exercise's slot (keyed by its slot key, the baseline's `trackKey`):
 *   whether it is managed, its read-side template type and its smallest load step in kg (null when it has none)
 * @typedef {DiffItem & {class: string, source?: string, reasons?: string[], residual?: string[],
 *   autoFields?: string[], autoSource?: string, displayFields?: string[]}} ClassifiedItem
 */

/** Margin between Hevy's server timestamps [SYN 3]; bounds candidates, feasibility and coincidence (DESIGN.md 7.3). */
export const SKEW_MS = 300_000;
/** Data-quality guard on adopted values: a new/old ratio below this is a possible typo (100 to 10) [SYN 3]. */
export const TYPO_RATIO_LOW = 0.5;
/** A new/old ratio above this is a possible typo (100 to 1000) [SYN 3]. */
export const TYPO_RATIO_HIGH = 1.5;

/** The V4 reasons [SYN 2.3.7], in the table's order. */
export const REASONS = Object.freeze([
  'workout-since-baseline',
  'unseen-deleted-workout',
  'value-cleared',
  'possible-typo',
  'large-harder-change',
]);

const STRUCTURAL = new Set(['moved', 'swap', 'removed', 'added', 'setAdded', 'setRemoved', 'setType']);
const PLAIN_EDITS = new Set(['rest', 'superset', 'title', 'folder']);
const NOTE_KINDS = new Set(['exerciseNote', 'routineNote']);
const ROUTINE_LEVEL = new Set(['title', 'folder', 'routineNote']);
const ASSISTANCE_TYPES = new Set(['bodyweight_assisted']);
const MAX_HARDER_KEY = 'sync.maxAdoptedHarderChange';
const WARMUP = 'warmup';
const CLASS_FIELDS = ['class', 'source', 'reasons', 'residual', 'autoFields', 'autoSource', 'displayFields'];

/**
 * The candidates of a routine [SYN 2.3.6]: `Kall` holds the cached workouts with a body (live, or deleted with its
 * last body) whose `routineId` is one of the routine's ids and that are new this run or were saved no earlier than
 * `SKEW_MS` before the baseline; `K` holds those of them saved no later than `SKEW_MS` after the routine's last
 * change, the ones that could have written `C`. Both are sorted by `createdAt` descending, then id descending, and each
 * member carries its variants. Timestamps are parsed, never compared as text.
 * @param {{workouts?: Record<string, {body: NWorkout | null, previous?: {body: NWorkout}[]}>}} cache a WorkoutCache
 * @param {{routineIds: Iterable<string>, newIds: Iterable<string>, baselineAt: string | null,
 *   currentAt: string | null}} x
 * @returns {{Kall: Candidate[], K: Candidate[]}}
 */
export function candidateLists(cache, x) {
  const routineIds = new Set(x.routineIds);
  const newIds = new Set(x.newIds);
  const baselineMs = parseInstant(x.baselineAt);
  const currentMs = parseInstant(x.currentAt);
  const Kall = [];
  for (const id of Object.keys(cache?.workouts ?? {}).sort()) {
    const entry = cache.workouts[id];
    const body = entry?.body ?? null;
    if (body === null || typeof body !== 'object' || !routineIds.has(body.routineId)) continue;
    const created = parseInstant(body.createdAt);
    if (!newIds.has(id) && !(created >= baselineMs - SKEW_MS)) continue;
    const previous = Array.isArray(entry.previous) ? entry.previous.map((p) => p?.body).filter((b) => b && typeof b === 'object') : [];
    Kall.push({ ...body, id: body.id ?? id, variants: [body, ...previous] });
  }
  const sorted = sortCandidates(Kall);
  return { Kall: sorted, K: sorted.filter((w) => parseInstant(w.createdAt) <= currentMs + SKEW_MS) };
}

/**
 * Whether a workout was saved at the routine's last change: `|createdAt - C.updatedAt| <= SKEW_MS` [SYN 2.3.6].
 * @param {{createdAt?: string | null}} w
 * @param {{updatedAt?: string | null}} C
 * @returns {boolean}
 */
export function coincident(w, C) {
  const d = Math.abs(parseInstant(w?.createdAt) - parseInstant(C?.updatedAt));
  return Number.isFinite(d) && d <= SKEW_MS;
}

/**
 * Whether a change of one value field is harder, easier or the same, by template type [SYN 2.3.7]: for
 * `bodyweight_assisted` less weight (assistance) is harder, for every other type more weight is harder; more reps,
 * duration or distance is harder. A change from or to null has no direction.
 * @param {string | null | undefined} templateType read-side type (D-015); unknown types count as loaded
 * @param {string} field one of `VALUE_FIELDS`
 * @param {number | null} from
 * @param {number | null} to
 * @returns {'harder' | 'easier' | 'same' | 'unknown'}
 */
export function changeDirection(templateType, field, from, to) {
  if (typeof from !== 'number' || typeof to !== 'number') return from === to ? 'same' : 'unknown';
  if (field === 'weightKg') {
    if (sameWeight(from, to)) return 'same';
    return (to > from) !== ASSISTANCE_TYPES.has(templateType ?? '') ? 'harder' : 'easier';
  }
  if (from === to) return 'same';
  return to > from ? 'harder' : 'easier';
}

/**
 * Classifies the diff items of `B` against `C` [SYN 2.3.7], the first applicable rule winning:
 *
 * - U1: any item on an exercise unmanaged in `B` (no slot key, or a slot marked unmanaged) is `unmanaged`.
 * - V1, V2: for a `value` item, the newest member of `K` with a corresponding set (same index when its exercise has as
 *   many sets as `C`'s, else the same ordinal among warm-up or among working sets, in any variant; the exercise found
 *   with `assignKeys(C.exercises, variant.exercises)`) explains it when that set equals `C`'s on every value field:
 *   `auto`, sourced to it. Otherwise the fields equal to that same candidate are automatic and the rest residual; an
 *   older workout never explains a value (R-09-025). An empty residual is `auto`.
 * - V3: residual reps on a set ranged in both `B` and `C` are display data (H-APP-7); nothing else left: `display`.
 * - V4: remaining residual fields with any reason (`workout-since-baseline`: a member of `Kall` holds the exercise's
 *   template with a set; `unseen-deleted-workout`; `value-cleared`; `possible-typo`: new/old outside
 *   `[TYPO_RATIO_LOW, TYPO_RATIO_HIGH]`; `large-harder-change`: a weight harder than `B`'s by more than
 *   `sync.maxAdoptedHarderChange` load steps) are `ambiguous`.
 * - V5: otherwise `edit`.
 * - R1: a range cleared on a set whose reps are automatic (its value item is `auto`, or `reps` is among its
 *   `autoFields` while the user changed another field, such as a weight typed after Hevy's copy) follows
 *   `policy.rangeClearedByAuto` (unset: `auto-range`; `restore`: `auto`; `adopt`: `edit`), sourced to the workout the
 *   reps came from; R2: any other `repRange` item is an `edit`.
 * - S1 to S3: structural items, when `C`'s structure signature differs from `B`'s and the first member of `K` with a
 *   variant of `C`'s signature started before `B` was written, are `stale`; when it started at or after, `mirror`
 *   (the "Update Routine" choice); otherwise `edit`.
 * - E1: `rest`, `superset`, `title` and `folder` are `edit`; N1: `exerciseNote` and a readable `routineNote` are
 *   `note`.
 *
 * Ranged and fixed sets are treated alike (D-016). Only content is used (R-09-027).
 * @param {DiffItem[]} items `diffItems(B, C)`
 * @param {{B: NRoutine, C: NRoutine, K: Candidate[], Kall: Candidate[], unseenDeletion: boolean,
 *   policy: {rangeClearedByAuto: null | 'restore' | 'adopt'}, rules: {get(key: string): any},
 *   slots?: Record<string, SlotInfo> | Map<string, SlotInfo>}} ctx `slots` (optional) gives each slot of the session
 *   its template type and load step for `large-harder-change`, and a baseline exercise whose slot key it lacks is
 *   unmanaged; without it a baseline exercise with a slot key is managed, loaded (more weight is harder) and has no
 *   known step, so any harder weight is a large change
 * @returns {ClassifiedItem[]} one classified copy per item, in the same order
 * @throws {TypeError} when the rules give no usable `sync.maxAdoptedHarderChange`
 */
export function classify(items, ctx) {
  const B = ctx.B;
  const C = ctx.C;
  const K = sortCandidates(ctx.K);
  const Kall = sortCandidates(ctx.Kall);
  const bx = arrayOf(B?.exercises);
  const cx = arrayOf(C?.exercises);
  const al = align(bx, cx);
  const bIndex = new Map(al.refKeys.map((key, i) => [key, i]));
  const cIndex = new Map();
  al.otherKeys.forEach((key, j) => {
    if (bIndex.has(key)) cIndex.set(key, j);
  });
  const steps = harderSteps(ctx.rules);
  const keyCache = new Map();
  const keysFor = (variant) => {
    if (!keyCache.has(variant)) keyCache.set(variant, assignKeys(cx, arrayOf(variant?.exercises)));
    return keyCache.get(variant);
  };
  const slotOf = (key) => {
    const i = bIndex.get(key);
    if (i === undefined) return null;
    const slotKey = bx[i]?.trackKey ?? null;
    if (slotKey === null) return { managed: false };
    const found = slotInfo(ctx.slots, slotKey);
    if (found === null && ctx.slots !== undefined && ctx.slots !== null) return { managed: false };
    return { managed: found?.managed !== false, templateType: found?.templateType ?? null, stepKg: found?.stepKg ?? null };
  };

  const out = arrayOf(items).map((x) => {
    const copy = { ...structuredClone(x), id: x.id ?? itemId(x) };
    for (const field of CLASS_FIELDS) delete copy[field];
    return copy;
  });
  for (const x of out) {
    if (!ROUTINE_LEVEL.has(x.kind) && slotOf(x.key)?.managed === false) x.class = 'unmanaged';
  }
  for (const x of out) {
    if (x.class !== undefined || x.kind !== 'value') continue;
    classifyValue(x, { bx, cx, bIndex, cIndex, K, Kall, keysFor, unseenDeletion: ctx.unseenDeletion === true, slot: slotOf(x.key), steps });
  }
  const policy = ctx.policy?.rangeClearedByAuto ?? null;
  for (const x of out) {
    if (x.class !== undefined || x.kind !== 'repRange') continue;
    const value = out.find((v) => v.kind === 'value' && v.key === x.key && v.set === x.set);
    const bSet = setAt(bx, bIndex.get(x.key), x.set);
    const cSet = setAt(cx, cIndex.get(x.key), x.set);
    const cleared = (bSet?.repRange ?? null) !== null && (cSet?.repRange ?? null) === null;
    const source = automaticRepsSource(value);
    if (cleared && source !== null) {
      x.class = policy === 'restore' ? 'auto' : policy === 'adopt' ? 'edit' : 'auto-range';
      if (source !== undefined) x.source = source;
    } else {
      x.class = 'edit';
    }
  }
  const structure = structureClass(B, C, K);
  for (const x of out) {
    if (x.class !== undefined) continue;
    if (STRUCTURAL.has(x.kind)) {
      x.class = structure.cls;
      if (structure.source !== null) x.source = structure.source;
    } else if (NOTE_KINDS.has(x.kind)) {
      x.class = 'note';
    } else if (PLAIN_EDITS.has(x.kind)) {
      x.class = 'edit';
    } else {
      x.class = 'edit';
    }
  }
  return out;
}

/**
 * Sorts candidates by `createdAt` descending (unparseable last), then id descending, without changing the input.
 * @param {Candidate[]} list
 * @returns {Candidate[]}
 */
export function sortCandidates(list) {
  return arrayOf(list)
    .filter((w) => w !== null && typeof w === 'object')
    .slice()
    .sort((a, b) => {
      const ta = parseInstant(a.createdAt);
      const tb = parseInstant(b.createdAt);
      const fa = Number.isFinite(ta);
      const fb = Number.isFinite(tb);
      if (fa && fb && ta !== tb) return tb - ta;
      if (fa !== fb) return fa ? -1 : 1;
      const ia = String(a.id ?? '');
      const ib = String(b.id ?? '');
      return ia < ib ? 1 : ia > ib ? -1 : 0;
    });
}

/**
 * The variants of a candidate: its `variants`, or the workout itself.
 * @param {Candidate} w
 * @returns {NWorkout[]}
 */
export function variantsOf(w) {
  return Array.isArray(w?.variants) && w.variants.length > 0 ? w.variants : [w];
}

function classifyValue(x, env) {
  const { bx, cx, bIndex, cIndex, K, Kall, keysFor, unseenDeletion, slot, steps } = env;
  const bSet = setAt(bx, bIndex.get(x.key), x.set) ?? {};
  const ci = cIndex.get(x.key);
  const cSet = setAt(cx, ci, x.set) ?? {};
  const fields = Array.isArray(x.fields) && x.fields.length > 0
    ? x.fields.filter((f) => VALUE_FIELDS.includes(f))
    : VALUE_FIELDS.filter((f) => !sameValue(f, bSet[f], cSet[f]));
  let residual = fields;
  let autoFields = [];
  let source = null;
  const candidate = ci === undefined ? null : newestWithSet(K, cx, ci, x.set, keysFor);
  if (candidate !== null) {
    source = candidate.w.id ?? null;
    if (candidate.found.some((vSet) => VALUE_FIELDS.every((f) => sameValue(f, cSet[f], vSet[f])))) {
      x.class = 'auto';
      if (source !== null) x.source = source;
      return;
    }
    for (const vSet of candidate.found) {
      const equal = fields.filter((f) => sameValue(f, cSet[f], vSet[f]));
      if (equal.length > autoFields.length) autoFields = equal;
    }
    residual = fields.filter((f) => !autoFields.includes(f));
  }
  if (residual.length === 0) {
    x.class = 'auto';
    if (source !== null) x.source = source;
    return;
  }
  if (autoFields.length > 0) {
    x.autoFields = autoFields;
    if (source !== null) x.autoSource = source;
  }
  if (residual.includes('reps') && (bSet.repRange ?? null) !== null && (cSet.repRange ?? null) !== null) {
    x.displayFields = ['reps'];
    residual = residual.filter((f) => f !== 'reps');
  }
  if (residual.length === 0) {
    x.class = 'display';
    return;
  }
  const template = cx[ci]?.templateId ?? null;
  const reasons = [];
  if (performedBy(Kall, template)) reasons.push('workout-since-baseline');
  if (unseenDeletion) reasons.push('unseen-deleted-workout');
  if (residual.some((f) => (bSet[f] ?? null) !== null && (cSet[f] ?? null) === null)) reasons.push('value-cleared');
  if (residual.some((f) => possibleTypo(bSet[f], cSet[f]))) reasons.push('possible-typo');
  if (residual.includes('weightKg') && largeHarder(slot, bSet.weightKg, cSet.weightKg, steps)) reasons.push('large-harder-change');
  x.residual = residual;
  x.reasons = reasons;
  x.class = reasons.length > 0 ? 'ambiguous' : 'edit';
}

// R1's test on the same set's value item: whether Hevy's copy of a workout wrote the set's reps, which is what clears a
// range (H-APP-7: the copy writes fixed reps). True when the item is `auto` (V1, V2) or when `reps` is among its
// automatic fields while another field is residual (a weight the user typed after the copy): the range follows the
// policy, and only the residual field is the user's. Returns the workout the reps came from (undefined when the item
// names none), or null when the reps are not automatic (no value item, or reps residual or display).
function automaticRepsSource(value) {
  if (value === undefined) return null;
  if (value.class === 'auto') return value.source ?? undefined;
  if (arrayOf(value.autoFields).includes('reps')) return value.autoSource ?? undefined;
  return null;
}

function newestWithSet(K, cx, ci, setIndex, keysFor) {
  for (const w of K) {
    const found = [];
    for (const variant of variantsOf(w)) {
      const set = correspondingSet(cx, ci, setIndex, variant, keysFor);
      if (set !== null) found.push(set);
    }
    if (found.length > 0) return { w, found };
  }
  return null;
}

function correspondingSet(cx, ci, j, variant, keysFor) {
  const { refKeys, otherKeys } = keysFor(variant);
  const vi = otherKeys.indexOf(refKeys[ci]);
  if (vi < 0) return null;
  const cs = arrayOf(cx[ci]?.sets);
  const vs = arrayOf(arrayOf(variant?.exercises)[vi]?.sets);
  if (vs.length === cs.length) return vs[j] ?? null;
  const warm = cs[j]?.type === WARMUP;
  const ordinal = cs.slice(0, j).filter((s) => (s?.type === WARMUP) === warm).length;
  return vs.filter((s) => (s?.type === WARMUP) === warm)[ordinal] ?? null;
}

function performedBy(Kall, template) {
  return Kall.some((w) => variantsOf(w).some((v) => arrayOf(v?.exercises).some((e) => (e?.templateId ?? null) === template && arrayOf(e?.sets).length > 0)));
}

function possibleTypo(from, to) {
  if (typeof from !== 'number' || typeof to !== 'number' || from === 0) return false;
  const ratio = to / from;
  return ratio < TYPO_RATIO_LOW || ratio > TYPO_RATIO_HIGH;
}

function largeHarder(slot, from, to, steps) {
  if (typeof from !== 'number' || typeof to !== 'number') return false;
  if (changeDirection(slot?.templateType ?? null, 'weightKg', from, to) !== 'harder') return false;
  const stepKg = typeof slot?.stepKg === 'number' && Number.isFinite(slot.stepKg) && slot.stepKg > 0 ? slot.stepKg : 0;
  return Math.abs(to - from) > steps * stepKg + WEIGHT_TOL_KG;
}

function structureClass(B, C, K) {
  const target = signature(C);
  if (signature(B) === target) return { cls: 'edit', source: null };
  const baselineMs = parseInstant(B?.updatedAt);
  for (const w of K) {
    for (const variant of variantsOf(w)) {
      if (signature(variant) !== target) continue;
      const started = parseInstant(variant?.startTime ?? w.startTime);
      const before = !(Number.isFinite(started) && Number.isFinite(baselineMs)) || started < baselineMs;
      return { cls: before ? 'stale' : 'mirror', source: w.id ?? null };
    }
  }
  return { cls: 'edit', source: null };
}

function harderSteps(rules) {
  const value = typeof rules?.get === 'function' ? rules.get(MAX_HARDER_KEY) : undefined;
  const steps = value?.steps;
  if (typeof steps !== 'number' || !Number.isFinite(steps) || steps < 0) {
    throw new TypeError(`classify needs the rules key ${MAX_HARDER_KEY} as {steps: number}.`);
  }
  return steps;
}

function slotInfo(slots, key) {
  if (slots instanceof Map) return slots.get(key) ?? null;
  if (slots !== null && typeof slots === 'object' && Object.hasOwn(slots, key)) return slots[key];
  return null;
}

function setAt(exercises, index, j) {
  if (index === undefined || index === null) return null;
  return arrayOf(exercises[index]?.sets)[j] ?? null;
}

function arrayOf(value) {
  return Array.isArray(value) ? value : [];
}
