import { applyEdits, evaluatePlan } from '../plan/generate.mjs';
import { planDirOf } from '../store/versions.mjs';
import { contentHash } from '../util/canonical.mjs';
import { fail } from '../util/errors.mjs';
import { withLock, writeJsonAtomic } from '../util/fsx.mjs';
import { buildInputs, catalogWarnings, draftFor, loadsFor, planSummary, writeDraft } from './plan-generate.mjs';
import { draftFile, profileHash, readDraftFile, requirePlan } from './plan-new.mjs';

/**
 * `plan-evaluate --plan <id> --edits plans/_inbox/edits.json` (DESIGN.md 5.2, 5.4 `edits/1`, 4.11 `applyEdits`, [GEN
 * 2.14] route 2, 11.3 step 6): applies the skill's edits to the plan's current draft and prints the plan summary of
 * the edited draft (5.3). Nothing is read from or sent to Hevy.
 *
 * The edits must name this plan and the draft they were made on (`draftHash`, the plan summary's own); an edits file
 * for another plan or an older draft is refused (`INPUT_INVALID`), as is a draft whose profile changed since
 * `plan-generate` (`details.need: "plan-generate"`). `applyEdits` then swaps, changes sets, moves, pairs and unpairs
 * on the baseline (an entry outside the pool, an unknown slot or a pair across sessions is `INPUT_INVALID` with its
 * reason), the starting loads of the edited baseline are computed by slot key, and the draft is assembled again with
 * the shared validator (`assembleDraft`), in the plan's language. Files: `draft/baseline.json`, `loads.json`,
 * `draft.json` (the edited draft, which `plan-preview` saves), `evaluation.json` (`evaluatePlan`'s report) and
 * `edits.json` (the consumed edits).
 * @param {{plan: string, edits: string}} flags
 * @param {import('./_context.mjs').CommandContext} ctx
 */
export async function run(flags, ctx) {
  const { paths } = ctx;
  const planId = flags.plan;
  const edits = ctx.readInput(flags.edits, { schema: 'edits' });
  requirePlan(paths, planId);
  return withLock(planDirOf(paths, planId), () => evaluate(ctx, planId, edits));
}

function evaluate(ctx, planId, edits) {
  const { paths } = ctx;
  if (edits.planId !== planId) {
    fail('INPUT_INVALID', `The edits are for plan ${edits.planId}, not ${planId}; write them for the plan you are editing.`, { field: 'planId', planId });
  }
  const profile = readDraftFile(paths, planId, 'profile');
  const input = readDraftFile(paths, planId, 'input');
  const baseline = readDraftFile(paths, planId, 'baseline');
  const current = readDraftFile(paths, planId, 'draft');
  const build = readDraftFile(paths, planId, 'build');
  if (profile === null || input === null || baseline === null || current === null || typeof build?.profileSha256 !== 'string') {
    needGenerate(planId, 'no draft has been generated from its staged profile yet');
  }
  if (build.profileSha256 !== profileHash(profile) || profileHash(input.profile) !== profileHash(profile)) {
    needGenerate(planId, 'its profile changed since the draft was generated');
  }
  const draftHash = contentHash(current);
  if (edits.draftHash !== draftHash) {
    fail('INPUT_INVALID', `The edits were made on another version of plan ${planId}'s draft; take draftHash from the latest plan-generate or plan-evaluate output and write them again.`, {
      field: 'draftHash',
      planId,
      draftHash,
    });
  }
  const asOf = input.asOf;
  const inputs = buildInputs(ctx, asOf);
  const { R, taxonomy, db, resolution } = inputs;
  const edited = applyEdits(baseline, edits, { input, profile, db, rules: R, taxonomy, resolution, asOf });
  const loads = loadsFor(inputs, profile, edited, asOf);
  const { draft, requests, phrasebook } = draftFor(ctx, inputs, { planId, profile, asOf, baseline: edited, loads, phrasebookInput: null });
  writeDraft(paths, planId, { baseline: edited, loads, draft, phrasebook });
  writeJsonAtomic(draftFile(paths, planId, 'evaluation'), evaluatePlan(input, edited, db, R, taxonomy));
  writeJsonAtomic(draftFile(paths, planId, 'edits'), edits);
  const truncated = {};
  const data = planSummary({ baseline: edited, draft, loads, profile, db, R, resolution, phrasebook, requests, asOf, truncated });
  return { data, warnings: catalogWarnings(inputs), truncated };
}

function needGenerate(planId, why) {
  fail('INPUT_INVALID', `Plan ${planId} cannot be evaluated: ${why}. Run plan-generate --plan ${planId} first.`, { planId, need: 'plan-generate' });
}
