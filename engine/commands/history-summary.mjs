import path from 'node:path';
import { loadLinks } from '../catalog/links.mjs';
import { resolveEntries } from '../catalog/resolve.mjs';
import { loadCatalog } from '../catalog/sync.mjs';
import { summarizeHistory } from '../history/summary.mjs';
import { fingerprint } from '../sync/canonical.mjs';
import { loadBodyWeights, loadWorkoutCache } from '../sync/cache.mjs';
import { contentHash } from '../util/canonical.mjs';
import { writeJsonAtomic } from '../util/fsx.mjs';
import { readAccount } from './_hevy.mjs';

const SUMMARY_FILE = ['hevy', 'history-summary.json'];

/**
 * `history-summary [--as-of D]` (DESIGN.md 5.2, 4.6, 8.13, 6d): the interview's pre-fill, aggregates only, from the
 * caches alone (no request): the workout cache, the body weights, the account's unit from `user.json` (kg when there
 * is none), the cached catalog and its resolution with the user's links (local-only resolution when there is no
 * catalog). `asOf` is `--as-of` or today. Without cached workouts (local-only mode, or before the first
 * `history-sync`) it is the empty summary: no workouts and every estimate null.
 *
 * It writes `.cache/hevy/history-summary.json`: the whole `HistorySummary`, `byEntry` included (the generator's
 * familiarity input), plus `cacheFingerprint` (`workoutCacheFingerprint`), the workout cache it was computed from.
 * `data` is the summary without `byEntry`, which is never printed.
 * @param {{'as-of'?: string}} flags
 * @param {import('./_context.mjs').CommandContext} ctx
 * @throws {import('../util/errors.mjs').EngineError} USAGE (an `--as-of` that is not a calendar day); CACHE_CORRUPT
 *   (exit 3: a workout or body-weight cache that cannot be read; `history-sync` rebuilds it); TAXONOMY_INVALID,
 *   DB_INVALID, RULES_INVALID (exit 3); INPUT_INVALID_JSON, INPUT_INVALID (exit 2, the links file)
 */
export async function run(flags, ctx) {
  const asOf = ctx.asOf(flags['as-of']);
  const { summary, cache } = historySummaryOf(ctx, asOf);
  writeJsonAtomic(path.join(ctx.paths.cache, ...SUMMARY_FILE), { ...summary, cacheFingerprint: workoutCacheFingerprint(cache) });
  const { byEntry: _byEntry, ...printed } = summary;
  return { data: printed };
}

/**
 * The `HistorySummary` of the caches as of a day, computed in memory with no request and nothing written: the input
 * `history-summary` writes, and the one `plan-show --handover` reads its `rpe` from (4.6, R-07-180).
 * @param {import('./_context.mjs').CommandContext} ctx
 * @param {string} asOf `YYYY-MM-DD`
 * @returns {{summary: object, cache: import('../sync/cache.mjs').WorkoutCache}}
 * @throws {import('../util/errors.mjs').EngineError} the errors `run` lists, apart from USAGE
 */
export function historySummaryOf(ctx, asOf) {
  const { paths } = ctx;
  const cache = loadWorkoutCache(paths);
  const bodyWeights = loadBodyWeights(paths);
  const taxonomy = ctx.taxonomy();
  const db = ctx.database();
  const rules = ctx.rules();
  const catalog = loadCatalog(paths);
  const links = loadLinks(paths);
  const resolution = resolveEntries(db, catalog, links, taxonomy);
  const account = readAccount(paths);
  const summary = summarizeHistory(cache, {
    asOf,
    user: account === null ? null : { weightUnit: account.weightUnit },
    catalog,
    resolution,
    db,
    taxonomy,
    rules,
    bodyWeights,
    links,
  });
  return { summary, cache };
}

/**
 * The fingerprint of the workout history a summary was computed from: the content hash of each live workout's
 * performance fingerprint by id [SYN 2.3.1], so a title or note edit keeps it and any change to a performance, a new
 * workout or a deletion changes it. A reader of `history-summary.json` compares it with the current cache's.
 * @param {import('../sync/cache.mjs').WorkoutCache} cache
 * @returns {string} `sha256:` and 64 hex digits
 */
export function workoutCacheFingerprint(cache) {
  const live = {};
  for (const [id, record] of Object.entries(cache?.workouts ?? {})) {
    if (record === null || typeof record !== 'object' || (record.deleted !== null && record.deleted !== undefined)) continue;
    if (record.body === null || typeof record.body !== 'object') continue;
    live[id] = typeof record.fingerprint === 'string' && record.fingerprint !== '' ? record.fingerprint : fingerprint(record.body);
  }
  return contentHash(live);
}
