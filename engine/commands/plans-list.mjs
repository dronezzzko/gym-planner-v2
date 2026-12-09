import { listPlans } from '../store/plan-store.mjs';
import { LIST_CAPS, pageNumber, pageOf } from './_output.mjs';

/**
 * `plans-list [--page N]` (DESIGN.md 5.2): the committed local plans, `{planId, name, version, mode, lastRunAt?,
 * sessions, verification, pendingApply?}` each (`listPlans`, 4.14), in plan-id order. A plan folder whose `plan.json`
 * cannot be read is listed as `{planId, problem: {code, message}}`, so it is not silently left out. A staged build that
 * was never applied is not a plan; `doctor` reports its open apply. The list is paged (R-02-016): `LIST_CAPS.plans`
 * plans a page, page 1 by default, with `page`, `pages` and `truncated.plans` (the plans on other pages).
 * @param {{page?: string}} flags
 * @param {import('./_context.mjs').CommandContext} ctx
 */
export async function run(flags, ctx) {
  const truncated = {};
  const { items, page, pages } = pageOf(listPlans(ctx.paths), LIST_CAPS.plans, pageNumber(flags.page), 'plans', truncated);
  return { data: { plans: items, page, pages }, truncated };
}
