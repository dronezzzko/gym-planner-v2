import { listVersions } from '../store/versions.mjs';
import { committedHead } from './plan-show.mjs';

const PRESCRIPTION = 'prescription';

/**
 * `versions --plan <id> [--all]` (DESIGN.md 5.2, 4.14; [PRO 2.17], [PRO 2.19]): the committed versions of a plan,
 * oldest first, for choosing a rollback target: `{versions: [{version, kind, source, createdAt, appliedAt?,
 * summary}]}`. The default list holds the `prescription` versions; `--all` adds the `state` versions (runs that only
 * consumed workouts or opened a proposal, which change nothing in Hevy). A snapshot in `history/` that fails its own
 * check is listed with its `problem` (`{code, message}`) in either list, never silently left out. Reads only.
 * @param {{plan: string, all?: true}} flags
 * @param {import('./_context.mjs').CommandContext} ctx
 * @throws {import('../util/errors.mjs').EngineError} PLAN_NOT_FOUND (exit 2, also for a build never saved);
 *   PLAN_HASH_MISMATCH (exit 3, the head)
 */
export async function run(flags, ctx) {
  committedHead(ctx.paths, flags.plan);
  const all = flags.all === true;
  const versions = listVersions(ctx.paths, flags.plan)
    .filter((row) => all || row.problem !== undefined || row.kind === PRESCRIPTION)
    .map(versionRow);
  return { data: { versions } };
}

function versionRow(row) {
  if (row.problem !== undefined) return { version: row.version, problem: { code: row.problem.code, message: row.problem.message } };
  const out = { version: row.version, kind: row.kind, source: row.source, createdAt: row.createdAt };
  if (typeof row.appliedAt === 'string') out.appliedAt = row.appliedAt;
  out.summary = row.summary;
  return out;
}
