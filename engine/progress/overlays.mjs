import { parseInstant } from '../util/time.mjs';
import { backoffLoad, nextStep, scaleTrackLoad } from './decide.mjs';

/**
 * Temporary states as overlays [PRO 2.14]: the rendered prescription is the base plus every overlay that covers the
 * track, composed by the largest number of sets taken off, then the minimum of the set and load factors, and the
 * maximum of the added reps in reserve; the base is never changed, so dropping an overlay restores the pre-overlay
 * rendering exactly (E10). Also the overlay records (easy week, the reactive set cut, pain reduction), their ids,
 * expiry and the build-back load of a pain hold. Pure.
 *
 * @typedef {import('../rules/load.mjs').Rules} Rules
 * @typedef {{id?: string, kind: 'EASY_WEEK' | 'VOLUME_DOWN' | 'PAIN_REDUCTION', scope: 'plan' | {tracks: string[]},
 *   effects: {setsBp: number, loadBp: number, rirAdd: number, setsLess?: number}, expires: {sessions: number, days:
 *   number} | null, progress: {sessions: number}, appliedIn: number, appliedAt: string, reason: {code: string, params:
 *   object}}} Overlay
 */

const BP_ONE = 10_000;
const MS_PER_DAY = 86_400_000;
/**
 * The overlays that run their course and end by themselves [PRO 2.14]: the easy week and the reactive set cut, each
 * reversed by the first run after it has expired. A pain reduction has no expiry: the lifter's report ends it.
 */
export const TIMED_OVERLAY_KINDS = Object.freeze(['EASY_WEEK', 'VOLUME_DOWN']);
/**
 * Deprecated: the DESIGN.md 6b default of `progression.volumeDownSetsLess`, the working sets the reactive set cut takes
 * off each covered track ([PRO 2.13] "SET_COUNT −1"; DESIGN.md 16.4 #28). `volumeDownOverlay` reads the rules key;
 * this binding stays only for the importers that do not read it yet (engine/progress/recalculate.mjs and
 * test/skills/requirement-wording.test.mjs, routed under R-06-001), and goes once they read
 * `R.get('progression.volumeDownSetsLess')`.
 */
export const VOLUME_DOWN_SETS_LESS = 1;
const OVERLAY_ID = /^ov-([0-9]{4,})$/;
const ID_DIGITS = 4;

/**
 * The rendered prescription of a track: its `rx` with every covering overlay applied [PRO 2.14] (sets =
 * `max(1, ceil(max(1, sets − setsLess) × setsBp / 10000))`, `setsLess` the most sets a covering overlay takes off, 0
 * when none does, and `setsBp` the smallest factor; load = `scale(L, loadBp, easier)` when a pain reduction covers the track,
 * else `scale(L, loadBp, nearest)`; effort `[min(cap, rirMin + rirAdd), min(cap, rirMax + rirAdd)]` with the cap
 * `effort.rirCap` at both ends, where a pain reduction's `rirAdd` counts less the reserve the track owes it
 * (`owedReserve`: a re-fit's injury reserve whose load cut the reduction stands in for), so the same complaint does not
 * add its reserve twice (Stage 6 finding P3-06); target `lo`; on a top-set track `sets` counts the top set and its
 * back-off sets, as `rx.sets` does, so the rendered back-off sets are the rendered sets less the top set (none when one set is left) and
 * their load follows the rendered top set by the e1RM relation [PRO 2.9]; exercises, rep range, duration, distance
 * and frequency unchanged), plus what the notes read
 * (DESIGN.md 4.18 RenderedRx): `next` [PRO 4.8] from the base, `grid`, `base` for a carry (with `ctx.entry`), and
 * under an overlay `lighter`, the covering `overlays` ids, `baseLoad` (the base's load, `rx.load`, or null: what the
 * rendered `load` is compared with, so a note says "lighter" only when the overlay lowered it) and `overlayKinds` (the
 * covering overlays' kinds, sorted and unique: a pain hold has no end date, so its note says "for now", not "this
 * week"; review finding p3-advanced/last/N9). Never changes its inputs. `ctx.medical` (decide's
 * DecideContext field, DESIGN.md 8.12 `medicalPrescription`) keeps a coarse jump's restart in `next` at the medical
 * floor or higher, as the COARSE_STEP proposal's jump is; `ctx.localOnly` (a local-only plan, `hevy.mode`
 * "local-only") restarts it at the shown range's floor, the step the lifter takes alone (`nextStep`; Stage 6 finding
 * p7-local-only/final/FR-02).
 * @param {object} track
 * @param {Overlay[] | Record<string, Overlay>} overlays the plan's overlays (any order; those that do not cover the
 *   track are ignored)
 * @param {Rules} R
 * @param {{entry?: object | null, bodyweightC?: number | null, baseDistanceM?: number, baseDurationSec?: number,
 *   medical?: {floor: number, double: [number, number] | null} | null, localOnly?: boolean}} [ctx]
 * @returns {object} RenderedRx
 */
export function renderTrack(track, overlays, R, ctx = {}) {
  const rx = track.rx;
  const list = (Array.isArray(overlays) ? overlays : Object.values(overlays ?? {})).filter((o) => coversTrack(o, track.trackId));
  const options = isObject(ctx) ? ctx : {};
  const out = {
    load: rx.load,
    sets: rx.sets,
    repRange: Array.isArray(rx.repRange) ? [...rx.repRange] : null,
    target: rx.target,
    effort: { rirMin: rx.effort.rirMin, rirMax: rx.effort.rirMax },
    topSet: rx.topSet ? { repRange: [...rx.topSet.repRange], target: rx.topSet.target } : null,
    backoff: rx.backoff ? { ...rx.backoff, repRange: [...rx.backoff.repRange] } : null,
    durationSec: Number.isInteger(rx.durationSec) ? rx.durationSec : null,
    distanceM: Number.isInteger(rx.distanceM) ? rx.distanceM : null,
    next: nextStep(track, R, { bodyweightC: options.bodyweightC ?? null, entry: options.entry ?? null, medical: options.medical ?? null, localOnly: options.localOnly === true }),
    grid: track.grid ? structuredClone(track.grid) : null,
    lighter: false,
    overlays: [],
  };
  const base = carryBase(track, options, R);
  if (base !== null) out.base = base;
  if (list.length === 0) return out;
  const setsBp = Math.min(...list.map((o) => o.effects.setsBp));
  const setsLess = Math.max(0, ...list.map((o) => (Number.isInteger(o.effects.setsLess) ? o.effects.setsLess : 0)));
  const loadBp = Math.min(...list.map((o) => o.effects.loadBp));
  const owed = owedReserve(track);
  const rirAdd = Math.max(...list.map((o) => (o.kind === 'PAIN_REDUCTION' ? Math.max(0, o.effects.rirAdd - owed) : o.effects.rirAdd)));
  const pain = list.some((o) => o.kind === 'PAIN_REDUCTION');
  const cap = R.get('effort.rirCap');
  out.sets = scaledSets(Math.max(1, rx.sets - setsLess), setsBp);
  out.load = rx.load === null ? null : scaleTrackLoad(track, loadBp, pain ? 'easier' : 'nearest', R, { bodyweightC: options.bodyweightC ?? null });
  out.effort = { rirMin: Math.min(cap, rx.effort.rirMin + rirAdd), rirMax: Math.min(cap, rx.effort.rirMax + rirAdd) };
  const lo = Array.isArray(track.base?.repRange) ? track.base.repRange[0] : Array.isArray(rx.repRange) ? rx.repRange[0] : null;
  if (lo !== null) out.target = lo;
  if (out.topSet && lo !== null) out.topSet.target = lo;
  if (out.backoff && out.sets > 1) {
    out.backoff.sets = out.sets - 1;
    out.backoff.load = backoffLoad(track, R, { load: out.load, target: out.topSet?.target ?? out.target, effort: out.effort, entry: options.entry ?? null });
  } else if (out.backoff) {
    out.backoff = null;
  }
  out.lighter = true;
  out.overlays = list.map((o, i) => o.id ?? `#${i}`).sort();
  out.baseLoad = rx.load ?? null;
  out.overlayKinds = [...new Set(list.map((o) => o.kind))].sort();
  return out;
}

/** The `counters.loadDowns` mark of a reserve whose load cut a pain reduction stands in for (Stage 6 finding P3-06). */
export const RESERVE_OWED_MARK = 'RESERVE_OWED';

/**
 * The reps in reserve a track's base carries for a re-fit whose load cut is owed to a covering pain reduction (its
 * RESERVE_OWED mark, which `recalculate` sets while the reduction renders the track at or below that cut and spends
 * when the reduction ends): the base's effort already holds that reserve and the reduction's lower load stands in for
 * its cut, so the reduction's own added reserve counts only above it. 0 without a mark.
 * @param {object} track
 * @returns {number}
 */
export function owedReserve(track) {
  const marks = Array.isArray(track?.counters?.loadDowns) ? track.counters.loadDowns : [];
  const mark = marks.find((e) => e?.kind === RESERVE_OWED_MARK);
  return Number.isInteger(mark?.rir) && mark.rir > 0 ? mark.rir : 0;
}

/**
 * Whether an overlay covers a track: plan scope covers every track but those its reason spares
 * (`reason.params.spared`: a plan easy week leaves out a track whose own easy week is in force or ended within
 * `easyWeek.minGapDays`, which keeps or returns to its base; Stage 6 finding p2-intermediate N1); track scope its listed
 * tracks.
 * @param {Overlay} overlay
 * @param {string} trackId
 * @returns {boolean}
 */
export function coversTrack(overlay, trackId) {
  if (!isObject(overlay)) return false;
  if (overlay.scope === 'plan') return !sparedTracks(overlay).includes(trackId);
  return isObject(overlay.scope) && Array.isArray(overlay.scope.tracks) && overlay.scope.tracks.includes(trackId);
}

/**
 * The tracks a plan-scope overlay leaves out (`reason.params.spared`, sorted track ids): a plan easy week spares each
 * track whose own easy week is in force or ended within `easyWeek.minGapDays` when it starts, so no exercise has two
 * lighter weeks back to back (Stage 6 finding p2-intermediate N1; [PRO 2.14]). Empty for any other overlay.
 * @param {Overlay} overlay
 * @returns {string[]}
 */
export function sparedTracks(overlay) {
  if (!isObject(overlay) || overlay.scope !== 'plan') return [];
  const spared = overlay.reason?.params?.spared;
  return Array.isArray(spared) ? spared.filter((id) => typeof id === 'string') : [];
}

/**
 * The next free overlay id `ov-NNNN` of a prescription, after every id in `overlays` and `planState.overlayHistory`.
 * @param {{overlays?: object, planState?: {overlayHistory?: object[]}}} prescription
 * @returns {string}
 */
export function nextOverlayId(prescription) {
  let max = 0;
  const ids = [...Object.keys(prescription?.overlays ?? {}), ...(prescription?.planState?.overlayHistory ?? []).map((o) => o?.id)];
  for (const id of ids) {
    const m = typeof id === 'string' ? OVERLAY_ID.exec(id) : null;
    if (m) max = Math.max(max, Number(m[1]));
  }
  return `ov-${String(max + 1).padStart(ID_DIGITS, '0')}`;
}

/**
 * A plan-scope or track-scope easy week [PRO 2.14] (`easyWeek.effects`): it expires after `daysPerWeek` plan sessions
 * performed under it (`easyWeek.expires.sessions` of "daysPerWeek") or `easyWeek.expires.days` days.
 * @param {{id: string, scope: 'plan' | {tracks: string[]}, daysPerWeek: number, appliedIn: number, appliedAt: string,
 *   reason: {code: string, params?: object}}} x
 * @param {Rules} R
 * @returns {Overlay}
 */
export function easyWeekOverlay(x, R) {
  const expires = R.get('easyWeek.expires');
  const sessions = expires.sessions === 'daysPerWeek' ? x.daysPerWeek : expires.sessions;
  return {
    id: x.id,
    kind: 'EASY_WEEK',
    scope: x.scope,
    effects: { ...R.get('easyWeek.effects') },
    expires: { sessions: Math.max(1, Math.trunc(sessions)), days: expires.days },
    progress: { sessions: 0 },
    appliedIn: x.appliedIn,
    appliedAt: x.appliedAt,
    reason: { code: x.reason.code, params: x.reason.params ?? {} },
  };
}

/**
 * The reactive set cut on the affected tracks [PRO 2.13] `VOLUME_DOWN`, [PRO 2.14] (BRIEF §9 "propose an easy week or a
 * reduction, applied as a temporary state that the next run reverses"; Stage 7 audit R-09-071): the easy week's
 * alternative when a fatigue signal comes within `easyWeek.minGapDays` of one, so it lasts as the easy week it stands
 * in for does (`easyWeek.expires`: `daysPerWeek` plan sessions performed under it, or that many days) and takes
 * `progression.volumeDownSetsLess` working sets off each covered track (one by default), at its load and effort; the
 * base keeps its sets.
 * @param {{id: string, tracks: string[], daysPerWeek: number, appliedIn: number, appliedAt: string, reason: {code:
 *   string, params?: object}}} x
 * @param {Rules} R
 * @returns {Overlay}
 */
export function volumeDownOverlay(x, R) {
  const expires = R.get('easyWeek.expires');
  const sessions = expires.sessions === 'daysPerWeek' ? x.daysPerWeek : expires.sessions;
  return {
    id: x.id,
    kind: 'VOLUME_DOWN',
    scope: { tracks: [...x.tracks].sort() },
    effects: { setsBp: BP_ONE, loadBp: BP_ONE, rirAdd: 0, setsLess: R.get('progression.volumeDownSetsLess') },
    expires: { sessions: Math.max(1, Math.trunc(sessions)), days: expires.days },
    progress: { sessions: 0 },
    appliedIn: x.appliedIn,
    appliedAt: x.appliedAt,
    reason: { code: x.reason.code, params: x.reason.params ?? {} },
  };
}

/**
 * A pain reduction on the affected tracks [PRO 2.14] (`pain.reduction`): no expiry; it ends only by the user's
 * report ("better" or "gone") or an accepted option. The region stays in the local plan file only (D-012).
 * @param {{id: string, tracks: string[], region: string, appliedIn: number, appliedAt: string}} x
 * @param {Rules} R
 * @returns {Overlay}
 */
export function painOverlay(x, R) {
  return {
    id: x.id,
    kind: 'PAIN_REDUCTION',
    scope: { tracks: [...x.tracks].sort() },
    effects: { ...R.get('pain.reduction') },
    expires: null,
    progress: { sessions: 0 },
    appliedIn: x.appliedIn,
    appliedAt: x.appliedAt,
    reason: { code: 'PAIN_REPORTED', params: { checkinVersion: x.appliedIn, region: x.region } },
  };
}

/**
 * A timed overlay's progress and expiry [PRO 2.14] (`TIMED_OVERLAY_KINDS`: an easy week, the reactive set cut): plan
 * sessions performed at or after `appliedAt` add to its progress; it has expired once that reaches `expires.sessions`
 * or `expires.days` days have passed since it was applied. Any other overlay never expires.
 * @param {Overlay} overlay
 * @param {{runAt: string, sessions: number}} x the plan sessions this run adds
 * @returns {{sessions: number, expired: boolean, by: 'sessions' | 'days' | null}}
 */
export function overlayProgress(overlay, x) {
  const sessions = (overlay.progress?.sessions ?? 0) + Math.max(0, x.sessions ?? 0);
  if (!TIMED_OVERLAY_KINDS.includes(overlay.kind) || !isObject(overlay.expires)) return { sessions, expired: false, by: null };
  if (sessions >= overlay.expires.sessions) return { sessions, expired: true, by: 'sessions' };
  const days = (parseInstant(x.runAt) - parseInstant(overlay.appliedAt)) / MS_PER_DAY;
  if (Number.isFinite(days) && days >= overlay.expires.days) return { sessions, expired: true, by: 'days' };
  return { sessions, expired: false, by: null };
}

/**
 * The load a track renders at under its pain reductions alone [PRO 2.14]: `scale(L, loadBp, easier)`, the minimum
 * `loadBp` of the pain overlays covering it; the base load when none covers it. Used when a pain hold ends with a
 * build-back (T15) or is kept reduced (T16).
 * @param {object} track
 * @param {Overlay[]} overlays
 * @param {Rules} R
 * @param {{bodyweightC?: number | null}} [ctx]
 * @returns {number | null}
 */
export function painReducedLoad(track, overlays, R, ctx = {}) {
  const pain = (Array.isArray(overlays) ? overlays : Object.values(overlays ?? {}))
    .filter((o) => o?.kind === 'PAIN_REDUCTION' && coversTrack(o, track.trackId));
  if (pain.length === 0 || track.rx.load === null) return track.rx.load;
  const loadBp = Math.min(...pain.map((o) => o.effects.loadBp));
  return scaleTrackLoad(track, loadBp, 'easier', R, ctx);
}

function scaledSets(sets, setsBp) {
  return Math.max(1, Math.ceil((sets * setsBp) / BP_ONE));
}

// The carry's base prescription [GEN 2.7]: the given base, else half the entry's cap rounded down to the step.
function carryBase(track, ctx, R) {
  if (track.method !== 'carry') return null;
  const byTime = track.templateType === 'weight_duration';
  const carry = R.get('progression.carry');
  const step = byTime ? carry.durationStepSec : carry.distanceStepM;
  const given = byTime ? ctx.baseDurationSec : ctx.baseDistanceM;
  const cap = byTime ? ctx.entry?.durationCapSec : ctx.entry?.distanceCapM;
  let value = Number.isInteger(given) && given > 0 ? given : null;
  if (value === null && Number.isFinite(cap) && cap > 0) value = Math.max(step, Math.floor(cap / 2 / step) * step);
  if (value === null) return null;
  return byTime ? { durationSec: value } : { distanceM: value };
}

function isObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}
