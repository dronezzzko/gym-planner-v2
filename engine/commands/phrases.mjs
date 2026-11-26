import path from 'node:path';
import { phrasesNeeded } from '../notes/phrasebook.mjs';
import { PREVIEW_FILE, runDirOf } from '../store/versions.mjs';
import { EngineError } from '../util/errors.mjs';
import { readJson } from '../util/fsx.mjs';
import { warning } from './_output.mjs';
import { currentPlan, requirePlan } from './plan-new.mjs';
import { runIdFor } from './recalc-sync.mjs';

/**
 * `phrases --plan <id> [--lang <tag>]` (DESIGN.md 5.2, 10.4, 11.3 step 6, 11.4): the English phrases a translation of
 * this plan needs, `{lang, source, phrases: [{key, en, placeholders, maxLength}]}`, every one of them (the skill
 * translates each `en` text within its `maxLength`, keeping its placeholders, and writes the phrasebook with exactly
 * these keys, since `plan-generate` and `recalc-preview` refuse a key the plan does not ask for, `PHRASE_UNKNOWN`).
 * Nothing is written and nothing is read from or sent to Hevy.
 *
 * The list is `phrasesNeeded` of the plan the next validation of a phrasebook reads: the draft while a build is in
 * progress (`source: "draft"`, `currentPlan`); for a committed plan, the plan the current run staged on the head
 * (`source: "run"`, the latest `recalc-preview` or `rollback-preview` of that head, whose swaps and new injury regions
 * bring their own phrases), else the head itself (`source: "head"`). `--lang` defaults to the plan's language; English
 * needs no phrasebook, so its list is empty, and a language other than the plan's is reported (`LANGUAGE_NOT_PLAN`),
 * since a phrasebook for it would be refused.
 * @param {{plan: string, lang?: string}} flags
 * @param {import('./_context.mjs').CommandContext} ctx
 */
export async function run(flags, ctx) {
  const { paths } = ctx;
  const planId = flags.plan;
  requirePlan(paths, planId);
  const subject = currentPlan(paths, planId, 'phrases');
  const pending = subject.source === 'head' ? stagedOnHead(paths, planId, subject.head) : null;
  const plan = pending ?? subject;
  const planLang = plan.profile.language;
  const lang = typeof flags.lang === 'string' ? flags.lang : planLang;
  const warnings = [];
  if (lang !== planLang) {
    warnings.push(
      warning(
        'LANGUAGE_NOT_PLAN',
        `Plan ${planId} is written in ${JSON.stringify(planLang)}, so a phrasebook for ${JSON.stringify(lang)} would be refused; change the profile's language first, or list the phrases for ${JSON.stringify(planLang)}.`,
        { planId, planLanguage: planLang, lang },
      ),
    );
  }
  const requests = lang === ENGLISH ? [] : phrasesNeeded({ prescription: plan.prescription, profile: plan.profile }, ctx.database(), null);
  const data = {
    lang,
    source: pending === null ? subject.source : 'run',
    phrases: requests.map((r) => ({ key: r.key, en: r.en, placeholders: [...r.placeholders], maxLength: r.maxLength })),
  };
  if (pending !== null) data.runId = pending.runId;
  return { data, warnings };
}

const ENGLISH = 'en';

// The plan the current run of the head staged (`runs/<run>/preview.json`): its next version, which a phrasebook
// given to the same run's preview is validated against. A run staged on another version or head, or with nothing to
// apply, is not it.
function stagedOnHead(paths, planId, head) {
  const runId = runIdFor(head);
  let preview;
  try {
    preview = readJson(path.join(runDirOf(paths, planId, runId), PREVIEW_FILE));
  } catch (error) {
    if (error instanceof EngineError) return null;
    throw error;
  }
  const staged = preview?.staged;
  const current = preview?.fromVersion === head.header.version && preview?.headHash === head.header.contentHash && preview?.kind !== 'none';
  if (!current || !isObject(staged?.prescription) || !isObject(staged?.profile) || !Array.isArray(staged.profile.injuries)) return null;
  return { runId, profile: staged.profile, prescription: staged.prescription };
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
