import fs from 'node:fs';
import path from 'node:path';
import { loadCatalog } from '../catalog/sync.mjs';
import { maskKey } from '../hevy/key.mjs';
import { journalSummary, readJournal } from '../store/journal.mjs';
import { listPlans } from '../store/plan-store.mjs';
import { PLAN_ID_PATTERN } from '../store/versions.mjs';
import { loadWorkoutCache } from '../sync/cache.mjs';
import { EngineError } from '../util/errors.mjs';
import { parseInstant } from '../util/time.mjs';
import { LIST_CAPS, capList } from './_output.mjs';

const MS_PER_DAY = 86_400_000;
const WORKOUT_CACHE_FILE = ['hevy', 'workouts.json'];

/** The sentence BRIEF §10 asks each conversation to say once, briefly; every opener ends with it. */
export const GENERAL_GUIDANCE_SENTENCE = 'This is general fitness guidance, not medical advice.';

/**
 * The opener of each skill's first message (D-063, BRIEF §10; Stage 6 P8-F03, LR-01): a short outline of the
 * conversation, then the general-guidance sentence. `doctor` is the first command both skills run on every path, so
 * it prints these as `data.opener` and each SKILL.md begins its first message with its own, word for word. They are
 * constants here, not data files, so a broken data file cannot take them away.
 */
export const OPENERS = Object.freeze({
  'build-plan':
    'Here is how this works: I ask you some questions, build your plan and explain it, then show you a preview of ' +
    `what will be saved. Nothing reaches Hevy until you say so. ${GENERAL_GUIDANCE_SENTENCE}`,
  'recalculate-plan':
    "Here is how this works: I look at what is new since your plan's last update and ask a short check-in, then " +
    `show you every change as a preview. I change nothing until you say so. ${GENERAL_GUIDANCE_SENTENCE}`,
});

/**
 * `doctor` (DESIGN.md 5.2, 2): the skills' openers, Node, the data files, the key source, the plans and the caches in
 * one call, reading nothing from Hevy. It removes a key inbox an interrupted session left behind. A broken data file
 * or cache is reported, not thrown, so the skill can say what is wrong. `data.opener` comes first and is printed on
 * every outcome: an EngineError raised by the checks still ends the command with that error's code and exit, but as
 * a failed check that keeps `data` (`{opener, node, staleKeyInboxRemoved}`), so the skill can open its first message
 * even then. `pendingApply` lists at most `LIST_CAPS.plans` open saves, in plan-id order, and `truncated.pendingApply`
 * counts the rest, which come up once those are settled, so the output stays bounded (R-02-016).
 * @param {Record<string, string | true>} _flags none
 * @param {import('./_context.mjs').CommandContext} ctx
 */
export async function run(_flags, ctx) {
  const { paths } = ctx;
  const opener = { ...OPENERS };
  const inbox = ctx.wipeInbox();
  const warnings = inbox.warning === null ? [] : [inbox.warning];
  try {
    const loaded = ctx.loadKey();
    const masked = loaded.key === null ? null : maskKey(loaded.key);
    const plans = listPlans(paths);
    const truncated = {};
    return {
      data: {
        opener,
        node: process.versions.node,
        data: dataFiles(ctx),
        key: { source: loaded.source, masked, problem: loaded.problem },
        plans: plans.length,
        pendingApply: capList(pendingApplies(paths), LIST_CAPS.plans, 'pendingApply', truncated),
        cache: cacheState(ctx),
        staleKeyInboxRemoved: inbox.removed,
      },
      warnings,
      truncated,
    };
  } catch (error) {
    if (!(error instanceof EngineError)) throw error;
    return {
      data: { opener, node: process.versions.node, staleKeyInboxRemoved: inbox.removed },
      warnings,
      failure: { code: error.code, message: error.message, details: error.details, exit: error.exit },
    };
  }
}

function dataFiles(ctx) {
  const taxonomy = attempt(() => ctx.taxonomy());
  const database = taxonomy.ok
    ? fileState(attempt(() => ctx.database()), (db) => db.version, (db) => ({ entries: db.entries.size }))
    : { version: null, ok: false, problem: 'TAXONOMY_INVALID', message: 'The database was not loaded, because the taxonomy does not load.' };
  return {
    taxonomy: fileState(taxonomy, (t) => t.taxonomyVersion),
    database,
    rules: fileState(attempt(() => ctx.rules()), (r) => r.version),
  };
}

function attempt(load) {
  try {
    return { ok: true, value: load(), error: null };
  } catch (error) {
    if (!(error instanceof EngineError)) throw error;
    return { ok: false, value: null, error };
  }
}

function fileState(result, versionOf, extra = () => ({})) {
  if (result.ok) return { version: versionOf(result.value) ?? null, ok: true, problem: null, ...extra(result.value) };
  return { version: null, ok: false, problem: result.error.code, message: result.error.message };
}

function pendingApplies(paths) {
  const out = [];
  for (const planId of planFolders(paths)) {
    const journal = readJournal(paths, planId);
    if (journal === null) continue;
    const summary = journalSummary(planId, journal);
    out.push({ planId, ...summary });
  }
  return out;
}

function planFolders(paths) {
  let names;
  try {
    names = fs.readdirSync(paths.plans, { withFileTypes: true });
  } catch (error) {
    if (error?.code === 'ENOENT' || error?.code === 'ENOTDIR') return [];
    throw error;
  }
  return names
    .filter((entry) => entry.isDirectory() && PLAN_ID_PATTERN.test(entry.name))
    .map((entry) => entry.name)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
}

function cacheState(ctx) {
  const out = {};
  const catalog = loadCatalog(ctx.paths);
  const fetchedMs = catalog === null ? NaN : parseInstant(catalog.fetchedAt);
  if (Number.isFinite(fetchedMs)) out.catalogAgeDays = Math.max(0, Math.floor((ctx.now() - fetchedMs) / MS_PER_DAY));
  if (fs.existsSync(path.join(ctx.paths.cache, ...WORKOUT_CACHE_FILE))) {
    try {
      const cache = loadWorkoutCache(ctx.paths);
      out.workouts = Object.values(cache.workouts).filter((w) => w.deleted === null || w.deleted === undefined).length;
    } catch (error) {
      if (!(error instanceof EngineError)) throw error;
      out.workoutsProblem = error.code;
    }
  }
  return out;
}
