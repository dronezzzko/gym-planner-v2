import { ENGINE_VERSION, harderLoad, newBlock } from '../progress/decide.mjs';
import { canonicalJson, contentHash } from '../util/canonical.mjs';
import { fail } from '../util/errors.mjs';
import { pointerOf } from './versions.mjs';

/**
 * Rollback candidates [PRO 2.19 steps 1 to 3, 6 and 7; E17; edge cases 41 to 44 and 74; section 7 property 6]: a
 * rollback is a new forward version whose prescription is restored from an earlier snapshot while current safety
 * knowledge and history stay the head's. The re-fit and the validator of step 4 need the current rules, database and
 * profile inputs; the rollback preview runs them on this candidate.
 *
 * @typedef {{plan: object, changelog: object[], proposals: object[], questions: object[], suggestions: object[],
 *   kind: 'prescription', heavier: string[]}} Candidate
 */

const SCOPES = new Set(['all', 'structure', 'loads']);
const RESET_STATES = new Set(['STALLED', 'SKIP_REVIEW', 'PAIN_HOLD']);
const ITEM_RULE = 'versions.rollback';

/**
 * The rollback candidate from the head and the target version ([PRO 2.19]):
 * - **Structure**: sessions, slots and tracks from the target (`all`, `structure`) or from the head (`loads`).
 * - **Loads and targets** (each track's load, rep target, top-set target, back-off load, duration and distance, and its
 *   shown rep range when its base range is the same) for tracks in both versions: the target's (`all`; `loads`, or only
 *   `trackId` with `loads`) or the head's (`structure`); a track only one side holds keeps its own.
 * - **Kept from the head** for every track in both, in every scope: `lastExposureAt` and `reentryAt` (the dates a gap
 *   is measured from), a re-entry ceiling, its snooze and the remedies it tried. Every head pain hold stays with its
 *   overlay for the tracks the candidate holds; easy weeks end (recorded in the plan state's history); no other
 *   temporary state survives. A track under a re-entry ceiling or a carried pain hold takes the easier of the two load
 *   bundles (less assistance is harder), so neither a layoff's discount nor a pain hold's load is undone (`rx.load`
 *   never rises under `PAIN_HOLD`).
 * - **New block** for every track: the streak and no-progress counters reset, `STALLED` and `SKIP_REVIEW` (and a
 *   target's pain hold the head no longer has) become `PROGRESSING` (`CALIBRATING` while the load is empty), open
 *   proposals are cleared and no track waits on one.
 * - The plan is the head's with that prescription: profile, Hevy bindings, retired map, snoozes, ledger, exposures,
 *   decisions, pushed records and sync state stay the head's ([PRO 2.17]); the header is the next `prescription`
 *   version with `source: "rollback"` and `rollbackOf`; every prescription change is a `ROLLBACK` changelog item, so
 *   the no-silent-change check passes. A restored load harder than the head's for its track (heavier, or with less
 *   assistance) is listed in `heavier` and flagged in its item.
 * Pure: the head and the target are not changed.
 * @param {object} head the head plan
 * @param {object} target the committed version to roll back to
 * @param {{scope?: 'all' | 'structure' | 'loads', trackId?: string, runAt?: string}} opts `trackId` (with `loads`)
 *   restores one track's loads; `runAt` (the preview's instant) is the new version's `createdAt` and the end of an
 *   easy week it stops (default: the head's `createdAt`)
 * @returns {Candidate}
 * @throws {import('../util/errors.mjs').EngineError} INPUT_INVALID (an unknown scope, a track the plan does not hold,
 *   `trackId` with another scope, or a target that is not an earlier version of the head)
 */
export function buildRollbackCandidate(head, target, opts = {}) {
  const scope = opts?.scope ?? 'all';
  if (!SCOPES.has(scope)) invalid(`A rollback scope is all, structure or loads, not ${JSON.stringify(scope)}.`);
  const trackId = opts?.trackId ?? null;
  if (trackId !== null && scope !== 'loads') invalid('--track restores the loads of one track, so it goes with --scope loads.');
  if (!isObject(head?.prescription) || !isObject(target?.prescription) || !isObject(head?.header) || !isObject(target?.header)) {
    invalid('A rollback needs the head and the target version as complete plan files.');
  }
  if (!Number.isInteger(target.header.version) || target.header.version >= head.header.version) {
    invalid(`Version ${String(target.header.version)} is not an earlier version of this plan (the head is version ${head.header.version}).`);
  }
  const H = head.prescription;
  const T = target.prescription;
  if (trackId !== null && !(isObject(H.tracks?.[trackId]) && isObject(T.tracks?.[trackId]))) {
    invalid(`Track ${trackId} is not in both the current plan and version ${target.header.version}, so its loads cannot be restored.`);
  }
  const version = head.header.version + 1;
  const runAt = typeof opts?.runAt === 'string' ? opts.runAt : head.header.createdAt;
  const structure = scope === 'loads' ? H : T;

  const sessions = structuredClone(listOf(structure.sessions));
  const referenced = new Set(sessions.filter((s) => s?.status !== 'retired').flatMap((s) => listOf(s.slots).map((slot) => slot?.trackId)));
  const { overlays, ended, painTracks } = carriedOverlays(H, structure.tracks ?? {});
  const tracks = {};
  const heavier = [];
  for (const [id, base] of Object.entries(structure.tracks ?? {})) {
    const h = H.tracks?.[id] ?? null;
    const t = T.tracks?.[id] ?? null;
    let track = structuredClone(base);
    if (isObject(h) && isObject(t)) {
      const loadSource = scope === 'structure' ? h : scope === 'loads' && trackId !== null && trackId !== id ? h : t;
      track = withLoads(track, loadSource);
      track.lastExposureAt = h.lastExposureAt ?? null;
      track.reentryAt = h.reentryAt ?? null;
      track.snooze = structuredClone(h.snooze ?? null);
      track.remediesTried = structuredClone(listOf(h.remediesTried));
      const ceilinged = h.ceiling !== null && h.ceiling !== undefined;
      track.ceiling = ceilinged ? h.ceiling : null;
      if ((ceilinged || painTracks.has(id)) && harderLoad(track, track.rx?.load, h.rx?.load)) track = withLoads(track, h);
      if (harderLoad(track, track.rx?.load, h.rx?.load)) heavier.push(id);
    } else {
      track.ceiling = isObject(h) ? (h.ceiling ?? null) : null;
    }
    tracks[id] = track;
  }

  for (const [id, track] of Object.entries(tracks)) {
    const h = H.tracks?.[id] ?? null;
    const t = T.tracks?.[id] ?? null;
    const sourceState = (scope === 'loads' ? h : t)?.state ?? track.state;
    newBlock(track);
    track.counters.placeholderStreak = 0;
    track.counters.skipStreak = 0;
    track.pending = null;
    let state;
    if (!referenced.has(id) && sourceState === 'RETIRED') state = 'RETIRED';
    else if (painTracks.has(id)) state = 'PAIN_HOLD';
    else if (track.rx?.load === null && sourceState === 'CALIBRATING') state = 'CALIBRATING';
    else if (RESET_STATES.has(sourceState) || sourceState === 'RETIRED' || sourceState === 'CALIBRATING') state = 'PROGRESSING';
    else state = sourceState;
    track.state = state;
    track.stateSince = isObject(h) && h.state === state && Number.isInteger(h.stateSince) ? h.stateSince : version;
  }

  const planState = plannedState(H, tracks, overlays, ended, runAt);
  const prescription = { sessions, tracks: sortedObject(tracks), overlays: sortedObject(overlays), planState };
  const changelog = rollbackItems(H, prescription, target.header.version, scope, trackId, heavier);

  const plan = structuredClone(head);
  plan.prescription = prescription;
  plan.header = {
    version,
    parentVersion: head.header.version,
    kind: 'prescription',
    source: 'rollback',
    rollbackOf: target.header.version,
    createdAt: runAt,
    appliedAt: null,
    contentHash: contentHash(prescription),
    parentHash: head.header.contentHash,
    engineVersion: ENGINE_VERSION,
    noteVersion: version,
    verification: 'not_written',
  };
  plan.changelog = changelog;
  const proposals = isObject(plan.runtime?.proposals) ? plan.runtime.proposals : {};
  for (const [id, p] of Object.entries(proposals)) if (p?.status === 'open') delete proposals[id];
  const suggestions = heavier.map((id) => ({ code: 'ROLLBACK_HEAVIER_LOAD', params: { trackId: id } }));
  return { plan, changelog: structuredClone(changelog), proposals: [], questions: [], suggestions, kind: 'prescription', heavier };
}

/** The load bundle of `source` on the structure of `track` (see `buildRollbackCandidate`). */
function withLoads(track, source) {
  const out = structuredClone(track);
  const rx = isObject(out.rx) ? out.rx : {};
  const from = isObject(source?.rx) ? source.rx : {};
  rx.load = from.load ?? null;
  if ('target' in from) rx.target = from.target ?? null;
  if ('durationSec' in from || 'durationSec' in rx) rx.durationSec = from.durationSec ?? null;
  if ('distanceM' in from || 'distanceM' in rx) rx.distanceM = from.distanceM ?? null;
  if (isObject(rx.topSet) && isObject(from.topSet)) rx.topSet.target = from.topSet.target;
  if (isObject(rx.backoff) && isObject(from.backoff)) {
    rx.backoff.load = from.backoff.load ?? null;
  }
  const sameBase = canonicalJson(out.base?.repRange ?? null) === canonicalJson(source?.base?.repRange ?? null);
  if (out.method === 'double' && source?.method === 'double' && sameBase && Array.isArray(from.repRange)) rx.repRange = [...from.repRange];
  if (Array.isArray(rx.repRange) && Number.isInteger(rx.target)) rx.target = Math.min(Math.max(rx.target, rx.repRange[0]), rx.repRange[1]);
  out.rx = rx;
  return out;
}

function carriedOverlays(H, tracks) {
  const overlays = {};
  const ended = [];
  const painTracks = new Set();
  for (const [id, o] of Object.entries(H.overlays ?? {})) {
    if (!isObject(o)) continue;
    if (o.kind !== 'PAIN_REDUCTION') {
      ended.push({ ...structuredClone(o), id });
      continue;
    }
    if (o.scope === 'plan') {
      overlays[id] = structuredClone(o);
      for (const trackId of Object.keys(tracks)) painTracks.add(trackId);
      continue;
    }
    const kept = listOf(o.scope?.tracks).filter((t) => Object.hasOwn(tracks, t));
    if (kept.length === 0) {
      ended.push({ ...structuredClone(o), id });
      continue;
    }
    overlays[id] = { ...structuredClone(o), scope: { ...structuredClone(o.scope), tracks: kept } };
    for (const t of kept) painTracks.add(t);
  }
  return { overlays, ended, painTracks };
}

function plannedState(H, tracks, overlays, ended, runAt) {
  const before = isObject(H.planState) ? H.planState : {};
  const reentry = Object.values(tracks).some((t) => t.state !== 'RETIRED' && t.ceiling !== null && t.ceiling !== undefined && t.reentryAt !== null && t.reentryAt !== undefined);
  const easyEnded = ended.some((o) => o.kind === 'EASY_WEEK');
  return {
    state: reentry ? 'REENTRY' : 'ACTIVE',
    lastEasyWeekEnd: easyEnded ? runAt : (before.lastEasyWeekEnd ?? null),
    lastVolumeChange: before.lastVolumeChange ?? null,
    overlayHistory: [...structuredClone(listOf(before.overlayHistory)), ...ended],
  };
}

function rollbackItems(H, P, to, scope, trackId, heavier) {
  const items = [];
  const add = (item) => items.push({ id: `c${items.length + 1}`, kind: 'ROLLBACK', rule: ITEM_RULE, auto: false, ...item });
  const reason = (extra = {}) => ({ code: 'ROLLBACK', params: { toVersion: to, scope, ...(trackId ? { trackId } : {}), ...extra } });
  if (canonicalJson(H.sessions ?? null) !== canonicalJson(P.sessions ?? null)) {
    const before = new Map(listOf(H.sessions).map((s) => [s.key, canonicalJson(s)]));
    const after = new Map(listOf(P.sessions).map((s) => [s.key, canonicalJson(s)]));
    const keys = [...new Set([...before.keys(), ...after.keys()])].filter((k) => before.get(k) !== after.get(k)).sort();
    add({
      scope: { sessions: keys },
      paths: sessionPaths(H.sessions, P.sessions, keys),
      from: { sessions: listOf(H.sessions).map((s) => s.key) },
      to: { sessions: listOf(P.sessions).map((s) => s.key) },
      reason: reason(),
    });
  }
  const ids = [...new Set([...Object.keys(H.tracks ?? {}), ...Object.keys(P.tracks ?? {})])].sort();
  for (const id of ids) {
    const h = H.tracks?.[id] ?? null;
    const p = P.tracks?.[id] ?? null;
    if (canonicalJson(view(h)) === canonicalJson(view(p))) continue;
    add({
      scope: { trackId: id, slots: listOf((p ?? h)?.slots) },
      paths: [`/tracks/${id}`],
      from: rxView(h),
      to: rxView(p),
      reason: reason(heavier.includes(id) ? { heavier: true } : {}),
    });
  }
  const overlayIds = [...new Set([...Object.keys(H.overlays ?? {}), ...Object.keys(P.overlays ?? {})])].sort();
  for (const id of overlayIds) {
    const h = H.overlays?.[id] ?? null;
    const p = P.overlays?.[id] ?? null;
    if (canonicalJson(h) === canonicalJson(p)) continue;
    add({
      scope: { overlay: id },
      paths: [`/overlays/${id}`],
      from: h === null ? null : { kind: h.kind, tracks: listOf(h.scope?.tracks) },
      to: p === null ? null : { kind: p.kind, tracks: listOf(p.scope?.tracks) },
      reason: reason(),
    });
  }
  return items;
}

// DESIGN.md 4.14: an item names its paths down to the session (`/sessions/<key>`), since `/sessions` covers every
// session change of the run and would void the no-silent-change check for the re-fit that follows. The item takes
// `/sessions` only for what no session's path covers: a new order of the sessions (the diff's `order: true` replace
// at /sessions) or a session list the diff cannot key.
function sessionPaths(before, after, keys) {
  const paths = keys.map((key) => pointerOf(['sessions', key]));
  if (!keyedList(before) || !keyedList(after) || reordered(before, after)) paths.unshift('/sessions');
  return paths;
}

function keyedList(list) {
  if (!Array.isArray(list)) return false;
  const seen = new Set();
  for (const item of list) {
    if (!isObject(item) || typeof item.key !== 'string' || item.key === '' || seen.has(item.key)) return false;
    seen.add(item.key);
  }
  return true;
}

function reordered(before, after) {
  const inBefore = new Set(before.map((s) => s.key));
  const inAfter = new Set(after.map((s) => s.key));
  const kept = before.map((s) => s.key).filter((key) => inAfter.has(key));
  const placed = after.map((s) => s.key).filter((key) => inBefore.has(key));
  return kept.some((key, i) => key !== placed[i]);
}

function view(track) {
  if (!isObject(track)) return null;
  return { rx: track.rx ?? null, base: track.base ?? null, method: track.method ?? null, grid: track.grid ?? null, slots: track.slots ?? null, templateId: track.templateId ?? null };
}

function rxView(track) {
  if (!isObject(track?.rx)) return null;
  const rx = track.rx;
  const out = { load: rx.load ?? null, sets: rx.sets ?? null, repRange: rx.repRange ?? null, target: rx.target ?? null };
  if (isObject(rx.backoff)) out.backoff = { sets: rx.backoff.sets, repRange: rx.backoff.repRange, load: rx.backoff.load ?? null };
  if (Number.isInteger(rx.durationSec)) out.durationSec = rx.durationSec;
  if (Number.isInteger(rx.distanceM)) out.distanceM = rx.distanceM;
  return out;
}

function sortedObject(object) {
  return Object.fromEntries(Object.keys(object).sort().map((k) => [k, object[k]]));
}

function invalid(message) {
  return fail('INPUT_INVALID', message);
}

function listOf(value) {
  return Array.isArray(value) ? value : [];
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
