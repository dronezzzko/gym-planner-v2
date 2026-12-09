import { loadLinks } from '../catalog/links.mjs';
import { resolveEntries } from '../catalog/resolve.mjs';
import { searchEntries, searchTemplates } from '../catalog/search.mjs';
import { loadCatalog } from '../catalog/sync.mjs';
import { fail } from '../util/errors.mjs';
import { LIST_CAPS, capList, warning } from './_output.mjs';
import { customTypeOf } from './_view.mjs';

const DATABASE_FILTERS = ['pattern', 'muscle', 'class'];

/**
 * `exercise-search --q <slug> [--pattern P] [--muscle M] [--class C] [--templates]` (DESIGN.md 5.2, 4.5): maps an
 * exercise the user names to database entries, from local files alone (no request): the database, the cached catalog
 * (`.cache/hevy/catalog.json`, none in local-only mode) and the user's links, resolved as `catalog-sync` resolves them,
 * so `available` always matches the database, links and catalog in use.
 *
 * `data`: `{hits: [{entryId, name, pattern, class, skill, available, customType?}]}` (`searchEntries`: the slug's
 * words matched against the entry's name and Hevy titles, with the exact filters on movement pattern, primary muscle
 * and equipment class; unknown filter values match nothing). A hit the plan may create as a custom exercise once the
 * user consents (`customTypeOf`: an unresolved entry whose resolution is `unavailable` with reason `not_found`) also
 * gives `customType`, the exercise type it would be created with, which can never be edited afterwards, so the skill
 * names it when it asks (R-04-040). With `--templates` it searches the user's own Hevy templates by title instead,
 * `{hits: [{templateId, title, type, isCustom, inDatabase}]}` (`searchTemplates` with the resolution), for an exercise
 * outside the database; without a synced catalog that search has nothing to look in, so it gives no hits and the
 * warning `CATALOG_MISSING`. Hits are capped at 10 (`truncated.hits`).
 * @param {{q: string, pattern?: string, muscle?: string, class?: string, templates?: true}} flags
 * @param {import('./_context.mjs').CommandContext} ctx
 * @throws {import('../util/errors.mjs').EngineError} USAGE (`--templates` with a database filter); TAXONOMY_INVALID,
 *   DB_INVALID (exit 3); INPUT_INVALID_JSON, INPUT_INVALID (exit 2, the links file)
 */
export async function run(flags, ctx) {
  const templates = flags.templates === true;
  const filters = DATABASE_FILTERS.filter((name) => Object.hasOwn(flags, name));
  if (templates && filters.length > 0) {
    fail(
      'USAGE',
      `exercise-search --templates searches your Hevy exercises by title only; --pattern, --muscle and --class filter the planner's database and cannot be combined with it (given: ${filters.map((n) => `--${n}`).join(', ')}).`,
      { subcommand: 'exercise-search', flags: ['--templates', ...filters.map((n) => `--${n}`)] },
    );
  }
  const taxonomy = ctx.taxonomy();
  const db = ctx.database();
  const catalog = loadCatalog(ctx.paths);
  const links = loadLinks(ctx.paths);
  const resolution = resolveEntries(db, catalog, links, taxonomy);
  const truncated = {};
  if (templates) {
    const hits = searchTemplates(catalog, { text: flags.q }, Infinity, { resolution });
    const warnings =
      catalog === null
        ? [warning('CATALOG_MISSING', 'Your Hevy exercise list has not been synced, so there are no templates to search; run catalog-sync first (local-only plans use the database only).')]
        : [];
    return { data: { hits: capList(hits, LIST_CAPS.search, 'hits', truncated) }, warnings, truncated };
  }
  const query = { text: flags.q };
  if (typeof flags.pattern === 'string') query.pattern = flags.pattern;
  if (typeof flags.muscle === 'string') query.muscle = flags.muscle;
  if (typeof flags.class === 'string') query.equipmentClass = flags.class;
  const hits = searchEntries(db, resolution, query, Infinity).map((hit) => {
    const customType = customTypeOf(db.entries.get(hit.entryId), resolution.entries[hit.entryId], taxonomy);
    return customType === null ? hit : { ...hit, customType };
  });
  return { data: { hits: capList(hits, LIST_CAPS.search, 'hits', truncated) }, truncated };
}
