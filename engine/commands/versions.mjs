import { listVersions } from '../store/versions.mjs';
import { LIST_CAPS, pageNumber, pageOf } from './_output.mjs';
import { committedHead } from './plan-show.mjs';

const PRESCRIPTION = 'prescription';

/**
 * `versions --plan <id> [--all] [--page N]` (DESIGN.md 5.2, 4.14; [PRO 2.17], [PRO 2.19]): the committed versions of a
 * plan, for choosing a rollback target: `{versions: [{version, kind, source, createdAt, appliedAt?, summary}], page,
 * pages}`. The default list holds the `prescription` versions; `--all` adds the `state` versions (runs that only
 * consumed workouts or opened a proposal, which change nothing in Hevy). A snapshot in `history/` that fails its own
 * check is listed with its `problem` (`{code, message}`) in either list, never silently left out. The list grows with
 * every run, so it is paged (R-02-016): page 1 (the default) holds the newest `LIST_CAPS.versions` versions, page 2 the
 * ones before them, and so on, each page oldest first; `truncated.versions` counts the versions on other pages and
 * `pages` says how many pages there are. Reads only.
 * @param {{plan: string, all?: true, page?: string}} flags
 * @param {import('./_context.mjs').CommandContext} ctx
 * @throws {import('../util/errors.mjs').EngineError} PLAN_NOT_FOUND (exit 2, also for a build never saved);
 *   PLAN_HASH_MISMATCH (exit 3, the head)
 */
export async function run(flags, ctx) {
  committedHead(ctx.paths, flags.plan);
  const all = flags.all === true;
  const rows = listVersions(ctx.paths, flags.plan).filter((row) => all || row.problem !== undefined || row.kind === PRESCRIPTION);
  const truncated = {};
  const { items, page, pages } = pageOf(rows, LIST_CAPS.versions, pageNumber(flags.page), 'versions', truncated, { fromEnd: true });
  return { data: { versions: items.map(versionRow), page, pages }, truncated };
}

function versionRow(row) {
  if (row.problem !== undefined) return { version: row.version, problem: { code: row.problem.code, message: row.problem.message } };
  const out = { version: row.version, kind: row.kind, source: row.source, createdAt: row.createdAt };
  if (typeof row.appliedAt === 'string') out.appliedAt = row.appliedAt;
  out.summary = row.summary;
  return out;
}
