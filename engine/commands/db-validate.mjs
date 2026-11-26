import { runDbValidate } from '../db/validate.mjs';
import { capList, LIST_CAPS } from './_output.mjs';

/**
 * `db-validate [--catalog P --library P] [--checks V1:V3]` (DESIGN.md 5.2, 4.16, 6a "Validation"): the §5 validation
 * script. Consistency mode needs nothing outside the repository; `--catalog` and `--library` (paths inside `plans/`
 * or `.cache/`) run the mapping check in catalog mode, which needs both. `--checks` runs a subset for a slice author:
 * slices not yet written and swap targets that may lie in them are `pending`, and a subset never passes a release.
 * `data` = `{pass, release, errors (at most 50), warnings: n, pending (at most 50), coverage: {units: n, pass,
 * failing} | null (null when V6 did not run), counts, ran, status}`. A failing run still prints its report, with the
 * error `VALIDATION_FAILED` and exit 1 (5.1: a check failed).
 * @param {{catalog?: string, library?: string, checks?: string}} flags
 * @param {import('./_context.mjs').CommandContext} ctx
 */
export async function run(flags, ctx) {
  const opts = {};
  if (typeof flags.checks === 'string') opts.checks = flags.checks;
  if (typeof flags.catalog === 'string') opts.catalogFile = ctx.input(flags.catalog, { allowCache: true });
  if (typeof flags.library === 'string') opts.libraryFile = ctx.input(flags.library, { allowCache: true });
  const report = runDbValidate(ctx.paths, opts);
  const truncated = {};
  const coverage = report.coverage === null || report.coverage === undefined
    ? null
    : {
        units: Array.isArray(report.coverage.units) ? report.coverage.units.length : 0,
        pass: report.coverage.pass === true,
        failing: capList(report.coverage.failing, LIST_CAPS.errors, 'coverage.failing', truncated),
      };
  const data = {
    pass: report.pass === true,
    release: report.release === true,
    errors: capList(report.errors, LIST_CAPS.errors, 'errors', truncated),
    warnings: Array.isArray(report.warnings) ? report.warnings.length : 0,
    pending: capList(report.pending, LIST_CAPS.errors, 'pending', truncated),
    coverage,
    counts: report.counts,
    ran: report.ran,
    status: report.status,
  };
  if (data.pass) return { data, truncated };
  const failed = Object.entries(report.status ?? {}).filter(([, s]) => s !== 'pass').map(([check]) => check);
  const errors = Array.isArray(report.errors) ? report.errors.length : 0;
  const pending = Array.isArray(report.pending) ? report.pending.length : 0;
  return {
    data,
    truncated,
    failure: {
      code: 'VALIDATION_FAILED',
      message:
        `The exercise database fails validation: ${errors} error${errors === 1 ? '' : 's'}` +
        `${pending > 0 ? ` and ${pending} pending item${pending === 1 ? '' : 's'}` : ''}` +
        `${failed.length > 0 ? ` (${failed.join(', ')})` : ''}.`,
      details: { errors, pending, checks: failed },
    },
  };
}
