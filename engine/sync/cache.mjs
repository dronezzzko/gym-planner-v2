import path from 'node:path';
import { canonicalJson } from '../util/canonical.mjs';
import { fail } from '../util/errors.mjs';
import { readJson, writeJsonAtomic } from '../util/fsx.mjs';
import { day, parseInstant } from '../util/time.mjs';
import { canonWorkout, fingerprint } from './canonical.mjs';

export const WORKOUT_CACHE_SCHEMA = 'workout-cache/1';
export const BODY_WEIGHT_SCHEMA = 'body-weight/1';

/** `since` semantics are undocumented (H-RD-4), so every feed read overlaps the last one by 7 days (DESIGN.md 7.3). */
export const EVENTS_OVERLAP_MS = 604_800_000;
/** Re-reads of a feed whose first page moved while it was read. */
export const SETTLE_RETRIES = 2;
/** Beyond 500 events a full pull is simpler. */
export const MAX_EVENT_PAGES = 50;
/** A full pull at least this often catches edits the feed misses. */
export const FULL_PULL_EVERY_DAYS = 14;
/** Earlier versions kept per workout, newest first. */
export const VERSIONS_KEEP = 3;
/** `trendCovered` (R-09-045): at least two weigh-ins at least 14 days apart within the last 28 days. */
export const BODY_WEIGHT_TREND = Object.freeze({ windowDays: 28, minMeasurements: 2, minSpanDays: 14 });

/**
 * @typedef {{eventsOverlapMs: number, settleRetries: number, maxEventPages: number, fullPullEveryDays: number,
 *   versionsKeep: number}} SyncParams
 */

/** @type {Readonly<SyncParams>} */
export const DEFAULT_SYNC_PARAMS = Object.freeze({
  eventsOverlapMs: EVENTS_OVERLAP_MS,
  settleRetries: SETTLE_RETRIES,
  maxEventPages: MAX_EVENT_PAGES,
  fullPullEveryDays: FULL_PULL_EVERY_DAYS,
  versionsKeep: VERSIONS_KEEP,
});

const DAY_MS = 86_400_000;
const HEVY_CACHE_DIR = 'hevy';
const WORKOUTS_FILE = 'workouts.json';
const BODY_WEIGHT_FILE = 'body-weight.json';
const DELETION_SOURCES = new Set(['feed', 'full-pull']);
const DATE_PREFIX = /^(\d{4}-\d{2}-\d{2})/;
const NUMERIC_TEXT = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/;

/**
 * @typedef {import('./canonical.mjs').NWorkout} NWorkout
 * @typedef {{fingerprint: string | null, deleted: {at: string | null, source: 'feed' | 'full-pull'} | null,
 *   body: NWorkout | null, previous: {fingerprint: string, body: NWorkout}[]}} CacheEntry
 *   A tombstone keeps the last body; a workout deleted before it was ever seen has `body` and `fingerprint` null.
 * @typedef {{startedAt: string, nextPage: number, fetchedIds: string[]}
 *   | {startedAt: string, confirmIds: string[]}} PullProgress
 *   A full pull the deadline stopped. While pages remain, the next sync resumes the list at `nextPage`; once every
 *   page was read, `confirmIds` are the cached live ids it did not fetch that still need `GET /v1/workouts/{id}`
 *   before they are tombstoned.
 * @typedef {{schema: 'workout-cache/1', since: string | null, lastFullPullAt: string | null, knownIds: string[],
 *   workouts: Record<string, CacheEntry>, pull?: PullProgress}} WorkoutCache
 *   DESIGN.md 6d. `knownIds` are the live (not tombstoned) ids, sorted; `pull` exists only while a full pull is
 *   unfinished.
 * @typedef {{workouts: number, newIds: string[], amendedIds: string[], deletedIds: string[], fullPull: boolean,
 *   countCheck: {remote: number | null, known: number}, feedUnsettled: boolean, complete: boolean,
 *   since: string | null, nextSince: string | null, eventPages: number,
 *   events: {updated: number, deleted: number, unknown: number}, waitSec?: number}} SyncReport
 *   `workouts` counts the live cached workouts; `newIds` became live, `amendedIds` changed their performance
 *   fingerprint and `deletedIds` were live and are now tombstoned (all sorted); `countCheck.known` is the number of
 *   live ids after the sync; `since` is the cursor the feed was read from and `nextSince` the stored one; `waitSec`
 *   (only when `complete` is false) is the client's suggested wait before the same command runs again.
 */

/**
 * Folds feed events into a cache [SYN 2.2 step 3]. Per workout id the event with the later timestamp wins
 * (`workout.updated_at`, or `deleted_at`); on equal or missing timestamps a deletion wins, so the result does not
 * depend on the order or on duplicates. An event with another type, no id or a timestamp that does not parse is counted
 * as unknown and skipped. An `updated` winner is stored in canonical form with its fingerprint: a new id is added, a
 * changed fingerprint moves the old body into `previous` (newest first, at most `versionsKeep`), the same fingerprint
 * keeps the stored body (a title, description or note edit, E16), and an update older than the cached version, or not
 * later than the cached deletion, changes nothing. A `deleted` winner tombstones the workout and keeps its last body;
 * an id never seen gets a tombstone with only `deleted_at`. Workouts of any age are kept (DESIGN.md 8.1 change 3).
 * Pure: the inputs are not modified, and `since` is left to `nextCursor`.
 * @param {WorkoutCache} cache
 * @param {object[]} events as the events feed returns them
 * @param {Partial<SyncParams>} [p] defaults to `DEFAULT_SYNC_PARAMS`
 * @returns {{cache: WorkoutCache, counts: {updated: number, deleted: number, unknown: number}}} `updated` and
 *   `deleted` count the ids whose winning event has that type
 */
export function applyEvents(cache, events, p) {
  const params = paramsOf(p);
  const winners = new Map();
  let unknown = 0;
  for (const raw of arrayOf(events)) {
    const event = readEvent(raw);
    if (event === null) {
      unknown += 1;
      continue;
    }
    if (event.kind === 'updated') {
      event.body = canonWorkout(event.workout);
      event.fingerprint = fingerprint(event.body);
    }
    const held = winners.get(event.id);
    if (held === undefined || beats(event, held)) winners.set(event.id, event);
  }
  const work = workingCopy(cache);
  let updated = 0;
  let deleted = 0;
  for (const id of [...winners.keys()].sort(codeUnitCompare)) {
    const event = winners.get(id);
    if (event.kind === 'updated') {
      updated += 1;
      applyUpdate(work, event, params);
    } else {
      deleted += 1;
      applyDeletion(work, event);
    }
  }
  return { cache: finish(work), counts: { updated, deleted, unknown } };
}

/**
 * The next events cursor [SYN 2.2 step 3]: the later of the stored `since` and the latest event time minus the
 * overlap, floored to the second, compared as instants.
 * @param {WorkoutCache} cache
 * @param {number} maxEventMs the latest event timestamp read, in epoch milliseconds
 * @param {Partial<SyncParams>} [p]
 * @returns {string | null} `YYYY-MM-DDTHH:MM:SSZ`; the stored cursor (null when none) if `maxEventMs` is not finite
 */
export function nextCursor(cache, maxEventMs, p) {
  const params = paramsOf(p);
  const previous = typeof cache?.since === 'string' ? parseInstant(cache.since) : NaN;
  if (typeof maxEventMs !== 'number' || !Number.isFinite(maxEventMs)) {
    return Number.isFinite(previous) ? cursorText(previous) : null;
  }
  const candidate = maxEventMs - params.eventsOverlapMs;
  return cursorText(Number.isFinite(previous) ? Math.max(previous, candidate) : candidate);
}

/**
 * Reads `.cache/hevy/workouts.json`. An absent file is an empty cache (`since` null, so the first sync is a full pull);
 * nothing is written.
 * @param {{cache: string}} paths `statePaths(env)`
 * @returns {WorkoutCache}
 * @throws {import('../util/errors.mjs').EngineError} CACHE_CORRUPT (exit 3) when the file is not a readable
 *   `workout-cache/1`; the file is left as it is, and `history-sync --full` rebuilds it
 */
export function loadWorkoutCache(paths) {
  let value;
  try {
    value = readJson(workoutCachePath(paths));
  } catch (error) {
    if (error?.code === 'INPUT_NOT_FOUND') return emptyCache();
    if (error?.code === 'INPUT_INVALID_JSON') workoutCacheCorrupt();
    throw error;
  }
  const cache = validCache(value);
  if (cache === null) workoutCacheCorrupt();
  return cache;
}

/**
 * Brings the shared workout cache up to date with GET requests only [SYN 2.2 steps 2 to 4, 7; DESIGN.md 7.2]:
 *
 * 1. The first sync of an account (no cursor yet) is a full pull, and sets `since` to the pull's start minus the
 *    overlap.
 * 2. Otherwise the events feed is read from `since`, every page before anything is applied (R-09-009); page 1 is then
 *    read again and, while it holds an event not seen yet, the whole feed is read again, at most `SETTLE_RETRIES`
 *    times (`feedUnsettled` when it still moves). More than `MAX_EVENT_PAGES` pages: the feed is skipped for a full
 *    pull, after which `since` moves to the pull's start minus the overlap. The events are applied with `applyEvents`
 *    and the cursor advanced with `nextCursor`.
 * 3. `GET /v1/workouts/count`; a full pull runs when it differs from the live ids, when the last full pull is older
 *    than `FULL_PULL_EVERY_DAYS` (or unknown), with `opts.full`, after a skipped feed, or to finish a pull a deadline
 *    stopped. Fetched workouts are stored as by an `updated` event, and a fetched tombstone comes back to life. Only a
 *    pull that read every page and fetched exactly `workout_count` workouts tombstones the cached live ids it did not
 *    fetch (`deleted_at` null, source `full-pull`); a pull finished over several runs first confirms each of those ids
 *    with `GET /v1/workouts/{id}` (a 404 tombstones it, a body is stored). `lastFullPullAt` moves once the pull is
 *    finished, its confirmations included.
 *
 * The cache is written atomically, only when its content changed. A failed read throws before anything is written,
 * so the cache keeps its previous content ([SYN 1] item 10). When the client's deadline or request budget stops a read
 * (a paged read returning `complete: false`, or `READ_BUDGET_WAIT`), what was read is checkpointed and the report says
 * `complete: false` with `waitSec`, so the command reports `continue: true`: an unfinished feed is not applied; an
 * unfinished pull keeps its progress in `pull` (the next page, or the ids still to confirm), tombstones only ids a
 * `GET /v1/workouts/{id}` found gone, and leaves `lastFullPullAt`; the next sync finishes it.
 * @param {import('../hevy/client.mjs').HevyClient} client read methods only
 * @param {{cache: string}} paths `statePaths(env)`
 * @param {{nowMs: number, full?: boolean}} opts `nowMs` is the command's clock; `full` is `history-sync --full`, which
 *   also rebuilds a corrupt cache
 * @returns {Promise<SyncReport>}
 * @throws {import('../util/errors.mjs').EngineError} CACHE_CORRUPT (without `full`); the client's `HEVY_*` errors pass
 *   through
 */
export async function syncWorkouts(client, paths, opts) {
  const nowMs = requireNowMs(opts, 'syncWorkouts');
  const full = opts.full === true;
  let loaded;
  try {
    loaded = loadWorkoutCache(paths);
  } catch (error) {
    if (!(full && error?.code === 'CACHE_CORRUPT')) throw error;
    loaded = emptyCache();
  }
  const run = {
    cache: loaded,
    events: { updated: 0, deleted: 0, unknown: 0 },
    eventPages: 0,
    feedUnsettled: false,
    fullPull: false,
    remote: null,
    complete: true,
    waitSec: 0,
  };
  try {
    await runSync(client, run, { nowMs, full, params: DEFAULT_SYNC_PARAMS });
  } catch (error) {
    if (!isBudgetWait(error)) throw error;
    run.complete = false;
    run.waitSec = waitSecOf(error);
  }
  if (canonicalJson(run.cache) !== canonicalJson(loaded)) writeJsonAtomic(workoutCachePath(paths), run.cache);
  return syncReport(loaded, run);
}

/**
 * Reads every body measurement (`GET /v1/body_measurements`, all pages) into `.cache/hevy/body-weight.json` as
 * `{schema: "body-weight/1", fetchedAt, entries: [{date, weightKg}]}`, sorted by date: entries without a positive
 * `weight_kg` or a valid date are skipped, every other measurement field is dropped, and one entry is kept per date.
 * The file is rewritten only when its entries changed. `trendCovered` holds when at least two measurements dated
 * within the last 28 days (by UTC day of `nowMs`) lie at least 14 days apart (`BODY_WEIGHT_TREND`, R-09-045). When the
 * deadline stops the read, nothing is written and the result, from the stored file, says `complete: false`.
 * @param {import('../hevy/client.mjs').HevyClient} client
 * @param {{cache: string}} paths
 * @param {{nowMs: number}} opts the command's clock (DESIGN.md 4.4 leaves the argument out; the window needs it)
 * @returns {Promise<{latest: {date: string, weightKg: number} | null, entries: number, trendCovered: boolean,
 *   complete: boolean, waitSec?: number}>}
 * @throws {import('../util/errors.mjs').EngineError} the client's `HEVY_*` errors, with nothing written
 */
export async function syncBodyWeight(client, paths, opts) {
  const nowMs = requireNowMs(opts, 'syncBodyWeight');
  let result;
  try {
    result = await client.listAll('body_measurements');
  } catch (error) {
    if (!isBudgetWait(error)) throw error;
    result = { items: [], complete: false, waitSec: waitSecOf(error) };
  }
  const stored = storedBodyWeights(paths);
  if (result?.complete === false) {
    return { ...bodyWeightSummary(stored?.entries ?? [], nowMs), complete: false, waitSec: waitOf(result.waitSec) };
  }
  const entries = bodyWeightEntries(arrayOf(result?.items));
  if (stored === null || canonicalJson(stored.entries) !== canonicalJson(entries)) {
    writeJsonAtomic(bodyWeightPath(paths), { schema: BODY_WEIGHT_SCHEMA, fetchedAt: isoText(nowMs), entries });
  }
  return { ...bodyWeightSummary(entries, nowMs), complete: true };
}

/**
 * Reads `.cache/hevy/body-weight.json` (written by `syncBodyWeight`); an absent file has no entries.
 * @param {{cache: string}} paths
 * @returns {{schema: 'body-weight/1', fetchedAt: string | null, entries: {date: string, weightKg: number}[]}}
 * @throws {import('../util/errors.mjs').EngineError} CACHE_CORRUPT when the file is not a readable `body-weight/1`
 */
export function loadBodyWeights(paths) {
  let value;
  try {
    value = readJson(bodyWeightPath(paths));
  } catch (error) {
    if (error?.code === 'INPUT_NOT_FOUND') return { schema: BODY_WEIGHT_SCHEMA, fetchedAt: null, entries: [] };
    if (error?.code === 'INPUT_INVALID_JSON') bodyWeightCorrupt();
    throw error;
  }
  const valid = validBodyWeights(value);
  if (valid === null) bodyWeightCorrupt();
  return valid;
}

// ---------------------------------------------------------------------------------------------------------------
// The sync run

async function runSync(client, run, ctx) {
  const firstSync = run.cache.since === null;
  let feedSkipped = firstSync;
  if (!firstSync) {
    const feed = await readSettledFeed(client, run.cache.since, ctx.params);
    run.eventPages = feed.pages;
    if (feed.tooMany) {
      feedSkipped = true;
    } else if (!feed.complete) {
      run.complete = false;
      run.waitSec = feed.waitSec;
      return;
    } else {
      const applied = applyEvents(run.cache, feed.events, ctx.params);
      run.events = applied.counts;
      run.feedUnsettled = feed.unsettled;
      const latest = latestEventMs(feed.events);
      run.cache = Number.isFinite(latest)
        ? { ...applied.cache, since: nextCursor(applied.cache, latest, ctx.params) }
        : applied.cache;
      if (feed.interrupted) {
        run.complete = false;
        run.waitSec = feed.waitSec;
        return;
      }
    }
  }
  run.remote = countOf(await client.getWorkoutCount());
  const pullDue =
    ctx.full ||
    feedSkipped ||
    run.cache.pull !== undefined ||
    run.remote === null ||
    run.remote !== run.cache.knownIds.length ||
    fullPullIsOld(run.cache.lastFullPullAt, ctx.nowMs, ctx.params);
  if (!pullDue) return;
  run.fullPull = true;
  await fullPull(client, run, ctx, feedSkipped);
}

async function fullPull(client, run, ctx, feedSkipped) {
  const progress = run.cache.pull ?? { startedAt: isoText(ctx.nowMs), nextPage: 1, fetchedIds: [] };
  if (progress.confirmIds !== undefined) {
    await confirmUnfetched(client, run, progress.startedAt, progress.confirmIds, ctx);
    return;
  }
  const resumed = run.cache.pull !== undefined && progress.nextPage > 1;
  const fetched = new Set(progress.fetchedIds);
  let result;
  try {
    result = await client.listAll('workouts', { startPage: progress.nextPage });
  } catch (error) {
    if (isBudgetWait(error)) run.cache = { ...run.cache, pull: progress };
    throw error;
  }
  const work = workingCopy(run.cache);
  for (const raw of arrayOf(result?.items)) {
    if (!isPlainObject(raw)) continue;
    const body = canonWorkout(raw);
    if (body.id === null) continue;
    storePulled(work, body, ctx.params);
    fetched.add(body.id);
  }
  if (result?.complete === false) {
    work.pull = {
      startedAt: progress.startedAt,
      nextPage: Number.isSafeInteger(result.nextPage) && result.nextPage >= 1 ? result.nextPage : progress.nextPage,
      fetchedIds: [...fetched].sort(codeUnitCompare),
    };
    run.cache = finish(work);
    run.complete = false;
    run.waitSec = waitOf(result.waitSec);
    return;
  }
  delete work.pull;
  if (feedSkipped) {
    const pullCursor = parseInstant(progress.startedAt) - ctx.params.eventsOverlapMs;
    const previous = work.since === null ? NaN : parseInstant(work.since);
    work.since = cursorText(Number.isFinite(previous) ? Math.max(previous, pullCursor) : pullCursor);
  }
  const unfetched = run.remote !== null && fetched.size === run.remote ? unfetchedLiveIds(work, fetched) : [];
  if (resumed) {
    run.cache = finish(work);
    await confirmUnfetched(client, run, progress.startedAt, unfetched, ctx);
    return;
  }
  for (const id of unfetched) tombstoneFromPull(work, id);
  work.lastFullPullAt = isoText(ctx.nowMs);
  run.cache = finish(work);
}

async function confirmUnfetched(client, run, startedAt, ids, ctx) {
  const work = workingCopy(run.cache);
  const pending = [...new Set(ids)]
    .filter((id) => work.workouts.has(id) && isLive(work.workouts.get(id)))
    .sort(codeUnitCompare);
  for (const [i, id] of pending.entries()) {
    let found;
    try {
      found = await client.getWorkout(id);
    } catch (error) {
      if (!isBudgetWait(error)) throw error;
      work.pull = { startedAt, confirmIds: pending.slice(i) };
      run.cache = finish(work);
      run.complete = false;
      run.waitSec = waitSecOf(error);
      return;
    }
    if (isPlainObject(found)) storePulled(work, canonWorkout({ ...found, id }), ctx.params);
    else tombstoneFromPull(work, id);
  }
  delete work.pull;
  work.lastFullPullAt = isoText(ctx.nowMs);
  run.cache = finish(work);
}

function unfetchedLiveIds(work, fetched) {
  return [...work.workouts]
    .filter(([id, entry]) => isLive(entry) && !fetched.has(id))
    .map(([id]) => id)
    .sort(codeUnitCompare);
}

function tombstoneFromPull(work, id) {
  work.workouts.set(id, { ...work.workouts.get(id), deleted: { at: null, source: 'full-pull' } });
}

async function readSettledFeed(client, since, params) {
  const first = await readFeed(client, since, params);
  if (first.tooMany || !first.complete) return first;
  const seen = new Set(first.events.map(eventKey));
  let events = first.events;
  let pages = first.pages;
  let unsettled = false;
  for (let retry = 0; ; retry += 1) {
    const top = await readFirstPage(client, since);
    if (!top.complete) return { complete: true, events, pages, unsettled, interrupted: true, waitSec: top.waitSec };
    if (top.events.every((event) => seen.has(eventKey(event)))) break;
    if (retry >= params.settleRetries) {
      unsettled = true;
      break;
    }
    const again = await readFeed(client, since, params);
    if (again.tooMany) return again;
    if (!again.complete) return { complete: true, events, pages, unsettled, interrupted: true, waitSec: again.waitSec };
    events = events.concat(again.events);
    for (const event of again.events) seen.add(eventKey(event));
    pages = again.pages;
  }
  return { complete: true, events, pages, unsettled, interrupted: false, waitSec: 0 };
}

/** Thrown from an `onPage` callback to stop a feed read early; never leaves this module. */
class FeedStop extends Error {
  constructor(pages) {
    super('feed read stopped by the sync');
    this.name = 'FeedStop';
    this.pages = pages;
  }
}

async function readFeed(client, since, params) {
  try {
    const result = await client.getWorkoutEvents(since, {
      onPage: (_items, page, pageCount) => {
        const count = typeof pageCount === 'number' && Number.isFinite(pageCount) ? pageCount : page;
        if (count > params.maxEventPages || page > params.maxEventPages) throw new FeedStop(count);
      },
    });
    const pages = pageCountOf(result?.pages);
    if (pages > params.maxEventPages) return { tooMany: true, complete: true, events: [], pages };
    if (result?.complete === false) return { complete: false, events: [], pages, waitSec: waitOf(result.waitSec) };
    return { complete: true, events: arrayOf(result?.events), pages };
  } catch (error) {
    if (error instanceof FeedStop) return { tooMany: true, complete: true, events: [], pages: error.pages };
    if (isBudgetWait(error)) return { complete: false, events: [], pages: 0, waitSec: waitSecOf(error) };
    throw error;
  }
}

async function readFirstPage(client, since) {
  let captured = null;
  try {
    const result = await client.getWorkoutEvents(since, {
      onPage: (items) => {
        captured = arrayOf(items);
        throw new FeedStop(null);
      },
    });
    if (result?.complete === false) return { complete: false, waitSec: waitOf(result.waitSec) };
    return { complete: true, events: arrayOf(result?.events) };
  } catch (error) {
    if (error instanceof FeedStop) return { complete: true, events: captured ?? [] };
    if (isBudgetWait(error)) return { complete: false, waitSec: waitSecOf(error) };
    throw error;
  }
}

function syncReport(before, run) {
  const prior = liveFingerprints(before);
  const after = liveFingerprints(run.cache);
  const newIds = [];
  const amendedIds = [];
  const deletedIds = [];
  for (const [id, print] of after) {
    if (!prior.has(id)) newIds.push(id);
    else if (prior.get(id) !== print) amendedIds.push(id);
  }
  for (const id of prior.keys()) if (!after.has(id)) deletedIds.push(id);
  const report = {
    workouts: after.size,
    newIds: newIds.sort(codeUnitCompare),
    amendedIds: amendedIds.sort(codeUnitCompare),
    deletedIds: deletedIds.sort(codeUnitCompare),
    fullPull: run.fullPull,
    countCheck: { remote: run.remote, known: run.cache.knownIds.length },
    feedUnsettled: run.feedUnsettled,
    complete: run.complete,
    since: before.since,
    nextSince: run.cache.since,
    eventPages: run.eventPages,
    events: run.events,
  };
  if (!run.complete) report.waitSec = run.waitSec;
  return report;
}

// ---------------------------------------------------------------------------------------------------------------
// Events and cache entries

function readEvent(raw) {
  if (!isPlainObject(raw)) return null;
  if (raw.type === 'updated') {
    if (!isPlainObject(raw.workout)) return null;
    const id = idText(raw.workout.id);
    const timeMs = eventTime(raw.workout.updated_at);
    if (id === null || timeMs === undefined) return null;
    return { kind: 'updated', id, timeMs, workout: raw.workout };
  }
  if (raw.type === 'deleted') {
    const id = idText(raw.id);
    const timeMs = eventTime(raw.deleted_at);
    if (id === null || timeMs === undefined) return null;
    return { kind: 'deleted', id, timeMs };
  }
  return null;
}

function eventTime(value) {
  if (value === undefined || value === null) return null;
  const ms = parseInstant(value);
  return Number.isFinite(ms) ? ms : undefined;
}

function eventKey(raw) {
  const event = readEvent(raw);
  if (event !== null) return `${event.kind}|${event.id}|${event.timeMs ?? '-'}`;
  const type = isPlainObject(raw) ? String(raw.type) : typeof raw;
  const id = isPlainObject(raw) ? String(raw.id ?? raw.workout?.id) : '';
  return `other|${type}|${id}`;
}

function latestEventMs(events) {
  let latest = -Infinity;
  for (const raw of arrayOf(events)) {
    const event = readEvent(raw);
    if (event !== null && event.timeMs !== null && event.timeMs > latest) latest = event.timeMs;
  }
  return latest;
}

function beats(event, held) {
  const a = rankTime(event);
  const b = rankTime(held);
  if (a !== b) return a > b;
  if (event.kind !== held.kind) return event.kind === 'deleted';
  if (event.kind === 'deleted') return false;
  if (event.fingerprint !== held.fingerprint) return event.fingerprint > held.fingerprint;
  return canonicalJson(event.body) > canonicalJson(held.body);
}

function rankTime(event) {
  if (event.timeMs !== null) return event.timeMs;
  return event.kind === 'deleted' ? Infinity : -Infinity;
}

function applyUpdate(work, event, params) {
  const entry = work.workouts.get(event.id);
  if (entry !== undefined && entry.deleted !== null) {
    const deletedMs = timeOrNull(entry.deleted.at);
    if (event.timeMs === null || deletedMs === null || event.timeMs <= deletedMs) return;
  } else if (entry !== undefined) {
    const cachedMs = timeOrNull(entry.body?.updatedAt);
    if (event.timeMs !== null && cachedMs !== null && event.timeMs < cachedMs) return;
  }
  work.workouts.set(event.id, withBody(entry, event.body, event.fingerprint, params));
}

function applyDeletion(work, event) {
  const entry = work.workouts.get(event.id);
  const deleted = { at: event.timeMs === null ? null : isoText(event.timeMs), source: 'feed' };
  if (entry === undefined) {
    work.workouts.set(event.id, { fingerprint: null, deleted, body: null, previous: [] });
    return;
  }
  if (entry.deleted !== null) return;
  work.workouts.set(event.id, { ...entry, deleted });
}

function storePulled(work, body, params) {
  const entry = work.workouts.get(body.id);
  if (entry !== undefined && entry.deleted === null) {
    const cachedMs = timeOrNull(entry.body?.updatedAt);
    const pulledMs = timeOrNull(body.updatedAt);
    if (pulledMs !== null && cachedMs !== null && pulledMs < cachedMs) return;
  }
  work.workouts.set(body.id, withBody(entry, body, fingerprint(body), params));
}

function withBody(entry, body, print, params) {
  if (entry === undefined) return { fingerprint: print, deleted: null, body, previous: [] };
  const earlier = arrayOf(entry.previous);
  if (isPlainObject(entry.body) && entry.fingerprint === print) {
    return entry.deleted === null ? entry : { ...entry, deleted: null, previous: earlier };
  }
  const keepOld = isPlainObject(entry.body) && typeof entry.fingerprint === 'string';
  const previous = keepOld
    ? [{ fingerprint: entry.fingerprint, body: entry.body }, ...earlier].slice(0, params.versionsKeep)
    : earlier;
  return { fingerprint: print, deleted: null, body, previous };
}

function isLive(entry) {
  return entry.deleted === null && isPlainObject(entry.body);
}

function liveFingerprints(cache) {
  const out = new Map();
  for (const [id, entry] of Object.entries(cache.workouts)) if (isLive(entry)) out.set(id, entry.fingerprint);
  return out;
}

function workingCopy(cache) {
  const work = {
    since: typeof cache?.since === 'string' ? cache.since : null,
    lastFullPullAt: typeof cache?.lastFullPullAt === 'string' ? cache.lastFullPullAt : null,
    workouts: new Map(Object.entries(isPlainObject(cache?.workouts) ? cache.workouts : {})),
  };
  if (cache?.pull !== undefined) work.pull = cache.pull;
  return work;
}

function finish(work) {
  const ids = [...work.workouts.keys()].sort(codeUnitCompare);
  const workouts = {};
  for (const id of ids) workouts[id] = work.workouts.get(id);
  const cache = {
    schema: WORKOUT_CACHE_SCHEMA,
    since: work.since,
    lastFullPullAt: work.lastFullPullAt,
    knownIds: ids.filter((id) => isLive(workouts[id])),
    workouts,
  };
  if (work.pull !== undefined) cache.pull = work.pull;
  return cache;
}

function emptyCache() {
  return { schema: WORKOUT_CACHE_SCHEMA, since: null, lastFullPullAt: null, knownIds: [], workouts: {} };
}

function validCache(value) {
  if (!isPlainObject(value) || value.schema !== WORKOUT_CACHE_SCHEMA) return null;
  const since = value.since ?? null;
  if (since !== null && !(typeof since === 'string' && Number.isFinite(parseInstant(since)))) return null;
  const lastFullPullAt = value.lastFullPullAt ?? null;
  if (lastFullPullAt !== null && typeof lastFullPullAt !== 'string') return null;
  if (!Array.isArray(value.knownIds) || !value.knownIds.every((id) => typeof id === 'string')) return null;
  if (!isPlainObject(value.workouts)) return null;
  const workouts = {};
  for (const id of Object.keys(value.workouts).sort(codeUnitCompare)) {
    const entry = validEntry(value.workouts[id]);
    if (entry === null) return null;
    workouts[id] = entry;
  }
  const cache = { schema: WORKOUT_CACHE_SCHEMA, since, lastFullPullAt, knownIds: [...value.knownIds], workouts };
  const pull = validPull(value.pull);
  if (pull !== null) cache.pull = pull;
  return cache;
}

function validEntry(entry) {
  if (!isPlainObject(entry)) return null;
  const deleted = entry.deleted ?? null;
  if (deleted !== null) {
    if (!isPlainObject(deleted) || !DELETION_SOURCES.has(deleted.source)) return null;
    if (deleted.at !== undefined && deleted.at !== null && typeof deleted.at !== 'string') return null;
  }
  const body = entry.body ?? null;
  if (body !== null && !(isPlainObject(body) && Array.isArray(body.exercises))) return null;
  if (deleted === null && body === null) return null;
  const print = entry.fingerprint ?? null;
  if (print !== null && typeof print !== 'string') return null;
  const previous = entry.previous ?? [];
  const validPrevious = (item) => isPlainObject(item) && typeof item.fingerprint === 'string' && isPlainObject(item.body);
  if (!Array.isArray(previous) || !previous.every(validPrevious)) return null;
  return {
    fingerprint: print,
    deleted: deleted === null ? null : { at: deleted.at ?? null, source: deleted.source },
    body,
    previous,
  };
}

function validPull(pull) {
  if (!isPlainObject(pull)) return null;
  if (typeof pull.startedAt !== 'string' || !Number.isFinite(parseInstant(pull.startedAt))) return null;
  if (pull.confirmIds !== undefined) {
    if (!Array.isArray(pull.confirmIds) || !pull.confirmIds.every((id) => typeof id === 'string')) return null;
    return { startedAt: pull.startedAt, confirmIds: [...pull.confirmIds] };
  }
  if (!Number.isSafeInteger(pull.nextPage) || pull.nextPage < 1) return null;
  if (!Array.isArray(pull.fetchedIds) || !pull.fetchedIds.every((id) => typeof id === 'string')) return null;
  return { startedAt: pull.startedAt, nextPage: pull.nextPage, fetchedIds: [...pull.fetchedIds] };
}

function fullPullIsOld(lastFullPullAt, nowMs, params) {
  const last = typeof lastFullPullAt === 'string' ? parseInstant(lastFullPullAt) : NaN;
  return !Number.isFinite(last) || nowMs - last > params.fullPullEveryDays * DAY_MS;
}

// ---------------------------------------------------------------------------------------------------------------
// Body weights

function bodyWeightEntries(items) {
  const byDate = new Map();
  for (const item of items) {
    if (!isPlainObject(item)) continue;
    const date = dateText(item.date);
    const weightKg = finiteNumber(item.weight_kg);
    if (date === null || weightKg === null || weightKg <= 0) continue;
    const candidate = { date, weightKg, createdMs: parseInstant(item.created_at), id: finiteNumber(item.id) };
    const held = byDate.get(date);
    if (held === undefined || laterMeasurement(candidate, held)) byDate.set(date, candidate);
  }
  return [...byDate.values()]
    .sort((a, b) => day(a.date) - day(b.date))
    .map(({ date, weightKg }) => ({ date, weightKg }));
}

function laterMeasurement(a, b) {
  const createdA = Number.isFinite(a.createdMs) ? a.createdMs : -Infinity;
  const createdB = Number.isFinite(b.createdMs) ? b.createdMs : -Infinity;
  if (createdA !== createdB) return createdA > createdB;
  const idA = a.id ?? -Infinity;
  const idB = b.id ?? -Infinity;
  if (idA !== idB) return idA > idB;
  return a.weightKg > b.weightKg;
}

function bodyWeightSummary(entries, nowMs) {
  const last = entries.length > 0 ? entries[entries.length - 1] : null;
  const today = Math.floor(nowMs / DAY_MS);
  const days = entries.map((entry) => day(entry.date)).filter((d) => today - d <= BODY_WEIGHT_TREND.windowDays);
  const span = days.length > 0 ? Math.max(...days) - Math.min(...days) : 0;
  return {
    latest: last === null ? null : { date: last.date, weightKg: last.weightKg },
    entries: entries.length,
    trendCovered: days.length >= BODY_WEIGHT_TREND.minMeasurements && span >= BODY_WEIGHT_TREND.minSpanDays,
  };
}

function storedBodyWeights(paths) {
  try {
    const stored = loadBodyWeights(paths);
    return stored.fetchedAt === null && stored.entries.length === 0 ? null : stored;
  } catch (error) {
    if (error?.code === 'CACHE_CORRUPT') return null;
    throw error;
  }
}

function validBodyWeights(value) {
  if (!isPlainObject(value) || value.schema !== BODY_WEIGHT_SCHEMA || !Array.isArray(value.entries)) return null;
  const entries = [];
  for (const entry of value.entries) {
    if (!isPlainObject(entry)) return null;
    const date = dateText(entry.date);
    if (date === null || date !== entry.date) return null;
    if (typeof entry.weightKg !== 'number' || !Number.isFinite(entry.weightKg)) return null;
    entries.push({ date, weightKg: entry.weightKg });
  }
  return { schema: BODY_WEIGHT_SCHEMA, fetchedAt: typeof value.fetchedAt === 'string' ? value.fetchedAt : null, entries };
}

function dateText(value) {
  if (typeof value !== 'string') return null;
  const match = DATE_PREFIX.exec(value);
  return match !== null && Number.isFinite(parseInstant(match[1])) ? match[1] : null;
}

// ---------------------------------------------------------------------------------------------------------------
// Small helpers

function workoutCachePath(paths) {
  return path.join(cacheRoot(paths), HEVY_CACHE_DIR, WORKOUTS_FILE);
}

function bodyWeightPath(paths) {
  return path.join(cacheRoot(paths), HEVY_CACHE_DIR, BODY_WEIGHT_FILE);
}

function cacheRoot(paths) {
  if (typeof paths?.cache !== 'string' || paths.cache === '') throw new TypeError('the sync cache needs statePaths(env)');
  return paths.cache;
}

function workoutCacheCorrupt() {
  fail(
    'CACHE_CORRUPT',
    'The local workout cache (.cache/hevy/workouts.json) cannot be read. Run history-sync with --full to rebuild it ' +
      'from Hevy; nothing was changed.',
    { file: '.cache/hevy/workouts.json' },
  );
}

function bodyWeightCorrupt() {
  fail(
    'CACHE_CORRUPT',
    'The local body-weight cache (.cache/hevy/body-weight.json) cannot be read. Run history-sync again to rebuild it ' +
      'from Hevy; nothing was changed.',
    { file: '.cache/hevy/body-weight.json' },
  );
}

function requireNowMs(opts, name) {
  const nowMs = opts?.nowMs;
  if (typeof nowMs !== 'number' || !Number.isFinite(nowMs)) {
    throw new TypeError(`${name} needs opts.nowMs, the command's clock in epoch milliseconds`);
  }
  return nowMs;
}

function paramsOf(p) {
  if (p === undefined || p === null) return DEFAULT_SYNC_PARAMS;
  const out = { ...DEFAULT_SYNC_PARAMS };
  for (const key of Object.keys(DEFAULT_SYNC_PARAMS)) {
    const value = p[key];
    if (typeof value === 'number' && Number.isFinite(value) && value >= 0) out[key] = value;
  }
  return out;
}

function cursorText(ms) {
  const floored = Math.floor(ms / 1000) * 1000;
  return `${new Date(floored).toISOString().slice(0, 19)}Z`;
}

function isoText(ms) {
  return new Date(ms).toISOString();
}

function timeOrNull(value) {
  const ms = parseInstant(value);
  return Number.isFinite(ms) ? ms : null;
}

function countOf(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function pageCountOf(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
}

function waitOf(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 0;
}

function isBudgetWait(error) {
  return error?.code === 'READ_BUDGET_WAIT';
}

function waitSecOf(error) {
  return waitOf(error?.details?.waitSec);
}

function idText(value) {
  if (typeof value === 'string') return value === '' ? null : value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return null;
}

function finiteNumber(value) {
  let n = null;
  if (typeof value === 'number') n = value;
  else if (typeof value === 'string' && NUMERIC_TEXT.test(value.trim())) n = Number(value.trim());
  if (n === null || !Number.isFinite(n)) return null;
  return n === 0 ? 0 : n;
}

function arrayOf(value) {
  return Array.isArray(value) ? value : [];
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function codeUnitCompare(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}
