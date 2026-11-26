import { fillMissingTemplates } from '../catalog/sync.mjs';
import { liveBodies } from '../load/history.mjs';
import { loadWorkoutCache, syncBodyWeight, syncWorkouts } from '../sync/cache.mjs';
import { EngineError } from '../util/errors.mjs';
import { isoDay, parseInstant } from '../util/time.mjs';
import { pausedFromError, pausedResult } from './_output.mjs';

const MS_PER_DAY = 86_400_000;

/**
 * `history-sync [--full]` (DESIGN.md 5.2, 4.4, 4.5, 7.2, 7.3): GET requests only, in this order:
 *
 * 1. `syncWorkouts`: the shared workout cache `.cache/hevy/workouts.json` (events feed, count check, full pull when
 *    due; `--full` forces one and also rebuilds a corrupt cache);
 * 2. `syncBodyWeight`: `.cache/hevy/body-weight.json`;
 * 3. `fillMissingTemplates` with the template ids of the cached live workouts, so a history template the catalog
 *    lacks is read by id into `.cache/hevy/catalog.json` (`unlisted`, or `notFound` for a 404).
 *
 * `data`: `{workouts, new, amended, deleted, fullPull, complete, continue, lastWorkoutDate?}`: the live cached
 * workouts, the ids this run made live, changed and tombstoned, whether a full pull ran, and the UTC day of the latest
 * live workout (absent when there is none).
 *
 * Paused (5.1): when the deadline or the request budget stops any step, what was read stays checkpointed, the later
 * steps are left for the next run, and `data` holds the counts so far with `complete: false`, `continue: true` and
 * `waitSec` (plus `reason` when the client gave one), exit 0. `complete` and `continue` therefore always cover the
 * whole command: the skill runs it again while `continue` is true.
 * @param {{full?: true}} flags
 * @param {import('./_context.mjs').CommandContext} ctx
 * @throws {EngineError} the base-URL and key refusals of `ctx.hevy()`; CACHE_CORRUPT (exit 3, without `--full`);
 *   CATALOG_EMPTY (exit 3, from the catalog refresh of step 3); the client's `HEVY_*` errors
 */
export async function run(flags, ctx) {
  const client = ctx.hevy();
  const report = await syncWorkouts(client, ctx.paths, { nowMs: ctx.now(), full: flags.full === true });
  const counts = {
    workouts: report.workouts,
    new: report.newIds.length,
    amended: report.amendedIds.length,
    deleted: report.deletedIds.length,
    fullPull: report.fullPull,
  };
  const cache = storedCache(ctx.paths);
  const fields = { ...counts, complete: false, ...lastWorkoutDate(cache) };
  if (report.complete !== true) return pausedResult(fields, report.waitSec ?? 0);

  const bodyWeight = await syncBodyWeight(client, ctx.paths, { nowMs: ctx.now() });
  if (bodyWeight.complete !== true) return pausedResult(fields, bodyWeight.waitSec ?? 0);

  try {
    await fillMissingTemplates(client, ctx.paths, historyTemplateIds(cache), { nowMs: ctx.now() });
  } catch (error) {
    if (error instanceof EngineError && error.code === 'READ_BUDGET_WAIT') return pausedFromError(error, fields);
    throw error;
  }
  return { data: { ...counts, complete: true, continue: false, ...lastWorkoutDate(cache) } };
}

// A paused `--full` over a corrupt cache may leave the corrupt file in place (nothing new to write); the next run
// rebuilds it, so this run reports no latest workout and looks up no template.
function storedCache(paths) {
  try {
    return loadWorkoutCache(paths);
  } catch (error) {
    if (error instanceof EngineError && error.code === 'CACHE_CORRUPT') return null;
    throw error;
  }
}

function lastWorkoutDate(cache) {
  let latest = -Infinity;
  for (const body of liveBodies(cache)) {
    const startMs = parseInstant(body.startTime);
    if (Number.isFinite(startMs)) latest = Math.max(latest, startMs);
  }
  return Number.isFinite(latest) ? { lastWorkoutDate: isoDay(Math.floor(latest / MS_PER_DAY)) } : {};
}

function historyTemplateIds(cache) {
  const ids = new Set();
  for (const body of liveBodies(cache)) {
    for (const exercise of Array.isArray(body.exercises) ? body.exercises : []) {
      if (typeof exercise?.templateId === 'string' && exercise.templateId !== '') ids.add(exercise.templateId);
    }
  }
  return ids;
}
