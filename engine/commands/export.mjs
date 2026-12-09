import path from 'node:path';
import { loadLinks } from '../catalog/links.mjs';
import { resolveEntries } from '../catalog/resolve.mjs';
import { loadCatalog } from '../catalog/sync.mjs';
import { renderManualEntry, renderPlanMarkdown } from '../store/markdown.mjs';
import { readPlan } from '../store/plan-store.mjs';
import { MANUAL_ENTRY_FILE, PLAN_MARKDOWN_FILE, planDirOf, planFileLabel } from '../store/versions.mjs';
import { EngineError } from '../util/errors.mjs';
import { readJson, withLock, writeTextAtomic } from '../util/fsx.mjs';

const PHRASEBOOK_FILE = 'phrasebook.json';
const LOCAL_ONLY = 'local-only';

/**
 * `export --plan <id>` (DESIGN.md 5.2, 6c): rewrites the readable files of the plan's head from `plan.json`, the
 * Markdown twin `plan.md` and, for a local-only plan, the manual entry guide `hevy-entry.md`, with the inputs a commit
 * renders them with (the current taxonomy, database, rules, links, the plan's phrasebook and, in Hevy mode, the cached
 * catalog and the resolution against it), so they match what `apply --confirm` wrote for the same inputs. Read-only
 * towards Hevy: no client is opened and no request is sent. `plan.json`, the history and the runs are never changed.
 *
 * Every input is loaded and both texts are rendered before anything is written, so a failing input leaves the files
 * as they were. Each file is replaced atomically while the plan's lock is held, so an apply cannot commit between
 * reading the head and writing its twin.
 *
 * `data`: `{files: ["plans/<id>/plan.md", "plans/<id>/hevy-entry.md"?]}`.
 *
 * Errors (5.1): PLAN_NOT_FOUND (exit 2: no committed plan with that id, a build never applied included),
 * INPUT_INVALID, INPUT_INVALID_JSON (exit 2: the links file or the plan's phrasebook); PLAN_HASH_MISMATCH,
 * PLAN_LOCKED, TAXONOMY_INVALID, DB_INVALID, RULES_INVALID, RULES_VERSION_UNSUPPORTED (exit 3).
 * @param {{plan: string}} flags
 * @param {import('./_context.mjs').CommandContext} ctx
 */
export async function run(flags, ctx) {
  const { paths } = ctx;
  const planId = flags.plan;
  readPlan(paths, planId);
  return withLock(planDirOf(paths, planId), () => exportPlan(ctx, planId));
}

function exportPlan(ctx, planId) {
  const { paths } = ctx;
  const head = readPlan(paths, planId);
  const local = head.hevy?.mode === LOCAL_ONLY;
  const markdown = markdownContext(ctx, planId, local);
  const outputs = [[PLAN_MARKDOWN_FILE, renderPlanMarkdown(head, markdown)]];
  if (local) outputs.push([MANUAL_ENTRY_FILE, renderManualEntry(head, markdown)]);
  const dir = planDirOf(paths, planId);
  for (const [name, text] of outputs) writeTextAtomic(path.join(dir, name), text);
  return { data: { files: outputs.map(([name]) => planFileLabel(planId, name)) } };
}

function markdownContext(ctx, planId, local) {
  const taxonomy = ctx.taxonomy();
  const db = ctx.database();
  const R = ctx.rules();
  const catalog = local ? null : loadCatalog(ctx.paths);
  const links = loadLinks(ctx.paths);
  const resolution = resolveEntries(db, catalog, links, taxonomy);
  return { db, taxonomy, R, catalog, resolution, links, phrasebook: planPhrasebook(ctx.paths, planId) };
}

function planPhrasebook(paths, planId) {
  try {
    return readJson(path.join(planDirOf(paths, planId), PHRASEBOOK_FILE));
  } catch (error) {
    if (error instanceof EngineError && error.code === 'INPUT_NOT_FOUND') return null;
    throw error;
  }
}
