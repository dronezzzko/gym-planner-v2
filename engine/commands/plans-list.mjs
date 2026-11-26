import { listPlans } from '../store/plan-store.mjs';

/**
 * `plans-list` (DESIGN.md 5.2): the committed local plans, `{planId, name, version, mode, lastRunAt?, sessions,
 * verification, pendingApply?}` each (`listPlans`, 4.14). A plan folder whose `plan.json` cannot be read is listed as
 * `{planId, problem: {code, message}}`, so it is not silently left out. A staged build that was never applied is not a
 * plan; `doctor` reports its open apply.
 * @param {Record<string, string | true>} _flags none
 * @param {import('./_context.mjs').CommandContext} ctx
 */
export async function run(_flags, ctx) {
  return { data: { plans: listPlans(ctx.paths) } };
}
