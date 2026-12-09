import path from 'node:path';
import { loadLinks } from '../catalog/links.mjs';
import { resolveEntries } from '../catalog/resolve.mjs';
import { syncCatalog } from '../catalog/sync.mjs';
import { entryList } from '../db/load.mjs';
import { EngineError } from '../util/errors.mjs';
import { writeJsonAtomic } from '../util/fsx.mjs';
import { LIST_CAPS, capList, pausedFromError } from './_output.mjs';
import { customTypeOf } from './_view.mjs';

const RESOLUTION_FILE = ['hevy', 'resolution.json'];
const RETIRED = 'retired';
const AVAILABLE = 'available';
const UNAVAILABLE = 'unavailable';

/**
 * `catalog-sync [--force]` (DESIGN.md 5.2, 4.5, 6d; [TAX T4]): brings `.cache/hevy/catalog.json` up to date with
 * `GET /v1/exercise_templates` (`syncCatalog`: only when the cache is missing, older than 7 days or `--force` is
 * given), then resolves the database against it and writes `.cache/hevy/resolution.json` (`resolveEntries` with the
 * user's links), on every successful run, so the file always matches the database, the links and the catalog in use.
 *
 * `data`: `{refreshed, templates, builtIn, custom, available, unavailable: [{entryId, reason, customType?}],
 * titleDrift}`. `templates`, `builtIn` and `custom` count the templates Hevy lists (not those kept only for history);
 * `available` counts the active database entries that resolve, `unavailable` lists the active ones that do not, in
 * entry-id order (capped at 20, `truncated.unavailable`), and `titleDrift` counts the active entries resolved by id
 * whose live title differs from the stored one. Retired entries are never planned, so they are left out of all three.
 * An unavailable entry the plan may create as a custom exercise once the user consents (`customTypeOf`: an unresolved
 * entry with reason `not_found`) also gives `customType`, the exercise type it would be created with, which can never
 * be edited afterwards, so the skill names it when it asks (R-04-040).
 *
 * Paused (5.1): when the deadline or the request budget stops the list, nothing is cached and `data` is
 * `{refreshed: false, continue: true, waitSec, reason?}`, exit 0. The local inputs (taxonomy, database, links) are
 * loaded before the client is opened, so a broken data or links file sends no request.
 * @param {{force?: true}} flags
 * @param {import('./_context.mjs').CommandContext} ctx
 * @throws {EngineError} TAXONOMY_INVALID, DB_INVALID (exit 3); INPUT_INVALID_JSON, INPUT_INVALID (exit 2, the links
 *   file); the base-URL and key refusals of `ctx.hevy()`; CATALOG_EMPTY (exit 3); the client's `HEVY_*` errors
 */
export async function run(flags, ctx) {
  const taxonomy = ctx.taxonomy();
  const db = ctx.database();
  const links = loadLinks(ctx.paths);
  const client = ctx.hevy();
  let synced;
  try {
    synced = await syncCatalog(client, ctx.paths, { nowMs: ctx.now(), force: flags.force === true });
  } catch (error) {
    if (error instanceof EngineError && error.code === 'READ_BUDGET_WAIT') return pausedFromError(error, { refreshed: false });
    throw error;
  }
  const resolution = resolveEntries(db, synced.catalog, links, taxonomy);
  writeJsonAtomic(path.join(ctx.paths.cache, ...RESOLUTION_FILE), resolution);

  const listed = synced.catalog.templates.filter((t) => t.unlisted !== true);
  const custom = listed.filter((t) => t.is_custom === true).length;
  const records = entryList(db)
    .filter((entry) => entry.status !== RETIRED && Object.hasOwn(resolution.entries, entry.id))
    .map((entry) => [entry.id, resolution.entries[entry.id], entry]);
  const truncated = {};
  const unavailable = records
    .filter(([, record]) => record.status === UNAVAILABLE)
    .map(([entryId, record, entry]) => {
      const customType = customTypeOf(entry, record, taxonomy);
      return { entryId, reason: record.reason, ...(customType === null ? {} : { customType }) };
    });
  return {
    data: {
      refreshed: synced.refreshed,
      templates: listed.length,
      builtIn: listed.length - custom,
      custom,
      available: records.filter(([, record]) => record.status === AVAILABLE).length,
      unavailable: capList(unavailable, LIST_CAPS.unavailable, 'unavailable', truncated),
      titleDrift: records.filter(([, record]) => record.titleDrift !== null && record.titleDrift !== undefined).length,
    },
    truncated,
  };
}
