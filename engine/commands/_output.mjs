/**
 * Shared output helpers for the command modules (DESIGN.md 5.1, 5.3): the stdout list caps with their `truncated`
 * counts, warnings, and the paused result of a read stopped by its deadline or the request budget.
 */

/** Stdout list caps (DESIGN.md 5.1, 7.3; R-02-016): longer lists are cut and `truncated` counts what was left out. */
export const LIST_CAPS = Object.freeze({ search: 10, shortlist: 8, unavailable: 20, findings: 40, errors: 50 });

/**
 * The first `limit` items of `list`; when items are left out, `truncated[name]` records how many.
 * @template T
 * @param {T[] | null | undefined} list
 * @param {number} limit one of LIST_CAPS
 * @param {string} name the key in `truncated`: the list's dotted path inside `data`, such as `errors` or
 *   `coverage.failing`
 * @param {Record<string, number>} truncated the result's `truncated` object, filled in place
 * @returns {T[]}
 */
export function capList(list, limit, name, truncated) {
  const items = Array.isArray(list) ? list : [];
  if (!Number.isInteger(limit) || limit < 0) throw new TypeError('capList needs a whole-number limit');
  if (items.length <= limit) return items;
  truncated[name] = items.length - limit;
  return items.slice(0, limit);
}

/**
 * A warning for the result's `warnings` list: `{code, message, ...extra}`.
 * @param {string} code
 * @param {string} message plain language
 * @param {object} [extra] more fields, such as `{session, slot}`
 * @returns {{code: string, message: string}}
 */
export function warning(code, message, extra = {}) {
  return { code, message, ...extra };
}

/**
 * The paused result of a read subcommand (DESIGN.md 5.1 "Paused reads"): exit 0, `data` holding what the command
 * finished plus `continue: true` and `waitSec` (0: run the same command again at once; more: wait that long first).
 * @param {object} [fields] what the command finished, such as `{refreshed: false}` or a sync's counts
 * @param {number} [waitSec]
 * @param {string | null} [reason] `deadline`, `window` or `rate-limited`, when known
 * @returns {{data: object}}
 */
export function pausedResult(fields = {}, waitSec = 0, reason = null) {
  const wait = Number.isFinite(waitSec) && waitSec > 0 ? Math.ceil(waitSec) : 0;
  const data = { ...fields, continue: true, waitSec: wait };
  if (typeof reason === 'string' && reason !== '') data.reason = reason;
  return { data };
}

/**
 * The paused result for a `READ_BUDGET_WAIT` error, reading its `details.waitSec` and `details.reason`.
 * @param {{details?: {waitSec?: number, reason?: string} | null}} error
 * @param {object} [fields]
 * @returns {{data: object}}
 */
export function pausedFromError(error, fields = {}) {
  return pausedResult(fields, Number(error?.details?.waitSec ?? 0), error?.details?.reason ?? null);
}
