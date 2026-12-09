import path from 'node:path';
import { applyRun } from '../store/apply.mjs';
import { MANUAL_ENTRY_FILE, PLAN_FILE, PLAN_MARKDOWN_FILE, PREVIEW_FILE, planFileLabel, runDirOf } from '../store/versions.mjs';
import { EngineError } from '../util/errors.mjs';
import { readJson } from '../util/fsx.mjs';

/**
 * `apply --plan <id> --run <run> --token <token> [--confirm | --discard]` (DESIGN.md 5.2, 5.3 "apply dry run", 4.14
 * `applyRun`, 7.5): the only subcommand that may write to Hevy.
 *
 * - Without `--confirm` it is a dry run: after every check `--confirm` makes before its journal (the token against the
 *   run folder, the head and the 24-hour limit, the stamp against the current inputs, the validator, the no-silent-change
 *   check) it writes only `runs/<run>/writeplan.json` and prints `{dryRun: true, writePlan, wouldWrite, localCommit,
 *   mode}`. No Hevy client is opened and no request is sent.
 * - With `--confirm`: the journal first, then the run's writes in order, each id recorded as its response arrives, a
 *   fresh read before every PUT, every written routine read back, then the commit; `{applied: true, version,
 *   verification, writes, retired, partial, mode, files}`. Running the same command again resumes an interrupted apply
 *   from its journal without writing anything twice, also after the 24-hour limit once part of it is in Hevy (a
 *   journal of which Hevy holds nothing gets the checks of a first apply, and a refusal names its discard). A
 *   local-only run sends nothing and commits the plan with `plan.md` and `hevy-entry.md` for entry by hand (`files`
 *   lists them). A translated plan is re-checked with the phrasebook its preview kept in the run folder, which the
 *   commit installs as `plans/<id>/phrasebook.json`.
 * - With `--discard`: deletes this run's open journal when nothing of it may have reached Hevy, `{discarded: true,
 *   runId}`; `{discarded: false, reason}` when no apply of this run is open.
 *
 * The Hevy client is the context's (`ctx.hevy`). `applyRun` asks for it only after `verifyRun` accepted the token, and
 * it is write-enabled only when `--confirm` was given. The read-only client a discard needs is opened on its first
 * request, so a journal whose entries were never sent is discarded without a key or a network.
 *
 * Errors (5.1): PLAN_NOT_FOUND, RUN_NOT_FOUND, PLAN_NAME_CLASH (exit 2); PLAN_HASH_MISMATCH, PLAN_LOCKED, the loaders'
 * and the base URL's codes (exit 3); HEVY_NO_KEY and the client's HEVY_* codes before any write (exit 4);
 * TOKEN_MISMATCH, RUN_STALE, RUN_SUPERSEDED, QUESTIONS_OPEN, VALIDATION_STAMP_MISSING, VALIDATION_FAILED, WRITE_GUARD,
 * JOURNAL_OPEN, JOURNAL_NOT_DISCARDABLE (exit 5, nothing written); PARTIAL_APPLY, WRITE_BUDGET_WAIT (exit 6, the
 * journal open, `details.command` resumes it); SILENT_CHANGE, INTERNAL (exit 70).
 * @param {{plan: string, run: string, token: string, confirm?: true, discard?: true}} flags
 * @param {import('./_context.mjs').CommandContext} ctx
 */
export async function run(flags, ctx) {
  const confirm = flags.confirm === true;
  const discard = flags.discard === true;
  const reader = { error: null };
  const client = (opts) =>
    opts?.allowWrites === true && confirm ? ctx.hevy({ allowWrites: true }) : lazyReadClient(() => ctx.hevy(), reader);
  let result;
  try {
    result = await applyRun({
      paths: ctx.paths,
      planId: flags.plan,
      runId: flags.run,
      token: flags.token,
      confirm,
      discard,
      client,
      nowMs: ctx.now(),
      now: ctx.clock,
      rules: ctx.rules(),
    });
  } catch (error) {
    throw discard ? withUncheckedHevy(error, reader.error) : error;
  }
  if (discard) return { data: result };
  const mode = runMode(ctx.paths, flags.plan, flags.run);
  if (result?.dryRun === true) return { data: { ...result, mode } };
  return { data: { ...result, mode, files: committedFiles(flags.plan, mode) } };
}

const CLIENT_METHODS = Object.freeze([
  'getUserInfo',
  'listAll',
  'getWorkoutCount',
  'getWorkoutEvents',
  'getWorkout',
  'getRoutine',
  'getFolder',
  'getTemplate',
  'getExerciseHistory',
  'createFolder',
  'createRoutine',
  'updateRoutine',
  'createCustomTemplate',
]);

/**
 * A client that is opened on its first request. A failure to open it (no key, a refused base URL) is kept in
 * `state.error` and thrown from that request.
 * @param {() => import('../hevy/client.mjs').HevyClient} open
 * @param {{error: Error | null}} state
 * @returns {import('../hevy/client.mjs').HevyClient}
 */
function lazyReadClient(open, state) {
  let client = null;
  const opened = () => {
    if (client === null) {
      try {
        client = open();
      } catch (error) {
        state.error = error;
        throw error;
      }
    }
    return client;
  };
  return Object.freeze(Object.fromEntries(CLIENT_METHODS.map((name) => [name, (...args) => opened()[name](...args)])));
}

// A discard checks Hevy for the entries that were sent; when Hevy could not be reached at all, the refusal says why.
function withUncheckedHevy(error, openError) {
  if (!(error instanceof EngineError) || error.code !== 'JOURNAL_NOT_DISCARDABLE' || !(openError instanceof EngineError)) return error;
  return new EngineError(
    error.code,
    `Hevy could not be checked (${openError.code}). ${error.message}`,
    { ...(error.details ?? {}), hevyCheck: { code: openError.code, message: openError.message } },
    error.exit,
  );
}

// The run's mode as its preview recorded it (`applyRun` reads the same file and refuses an unreadable one).
function runMode(paths, planId, runId) {
  let preview = null;
  try {
    preview = readJson(path.join(runDirOf(paths, planId, runId), PREVIEW_FILE));
  } catch (error) {
    if (!(error instanceof EngineError)) throw error;
  }
  return preview?.mode === 'local-only' ? 'local-only' : 'hevy';
}

function committedFiles(planId, mode) {
  const files = [planFileLabel(planId, PLAN_FILE), planFileLabel(planId, PLAN_MARKDOWN_FILE)];
  if (mode === 'local-only') files.push(planFileLabel(planId, MANUAL_ENTRY_FILE));
  return files;
}
