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

const MS_PER_DAY = 86_400_000;
const WORKOUT_CACHE_FILE = ['hevy', 'workouts.json'];

/**
 * `doctor` (DESIGN.md 5.2, 2): Node, the data files, the key source, the plans and the caches in one call, reading
 * nothing from Hevy. It removes a key inbox an interrupted session left behind. A broken data file or cache is
 * reported, not thrown, so the skill can say what is wrong.
 * @param {Record<string, string | true>} _flags none
 * @param {import('./_context.mjs').CommandContext} ctx
 */
export async function run(_flags, ctx) {
  const { paths } = ctx;
  const inbox = ctx.wipeInbox();
  const loaded = ctx.loadKey();
  const plans = listPlans(paths);
  return {
    data: {
      node: process.versions.node,
      data: dataFiles(ctx),
      key: { source: loaded.source, masked: loaded.key === null ? null : maskKey(loaded.key), problem: loaded.problem },
      plans: plans.length,
      pendingApply: pendingApplies(paths),
      cache: cacheState(ctx),
      staleKeyInboxRemoved: inbox.removed,
    },
    warnings: inbox.warning === null ? [] : [inbox.warning],
  };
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
