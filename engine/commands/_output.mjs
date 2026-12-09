/**
 * Shared output helpers for the command modules (DESIGN.md 5.1, 5.3): the stdout size bound, the list caps with
 * their `truncated` counts and pages, warnings, and the paused result of a read stopped by its deadline or the request
 * budget.
 */

/**
 * Stdout list caps (DESIGN.md 5.1, 7.3; R-02-016): longer lists are cut and `truncated` counts what was left out.
 * `workouts` caps recalc-sync's workout rows (they grow with the workouts logged since the last run); `versions` and
 * `plans` are the page sizes of `versions` and `plans-list` (they grow with time), and `plans` also caps doctor's
 * `pendingApply`.
 */
export const LIST_CAPS = Object.freeze({
  search: 10, shortlist: 8, unavailable: 20, findings: 40, errors: 50, workouts: 40, versions: 20, plans: 20,
});

/**
 * The size bound of every command's stdout document, in bytes (R-02-016; BRIEF §2: compact summaries, never raw
 * data). Nothing in an output grows with the length of the history or the age of the plan: every list that would is
 * capped (`LIST_CAPS`, `truncated`) or paged (`pageOf`), and the rest is bounded by the plan itself (at most 7 sessions
 * of at most 12 exercises, profile.schema.json). Measured documents run from about 0.1 to 30 kB, the largest a
 * seven-day plan's summary; test/unit/cli-output-bound.test.mjs runs every subcommand on a large synthetic history and
 * holds each one under this bound.
 */
export const STDOUT_MAX_BYTES = 65_536;

/**
 * One page of `list` for a paged subcommand (`--page N`, DESIGN.md 5.2): `size` items, `page` 1 the first of them, or
 * with `fromEnd` the last of them (the newest of a list kept oldest first), each page in the list's own order. When
 * items are left out, `truncated[name]` records how many; `pages` is at least 1, and a page past the last one is
 * empty.
 * @template T
 * @param {T[] | null | undefined} list
 * @param {number} size one of LIST_CAPS
 * @param {number} page 1 or more
 * @param {string} name the key in `truncated`
 * @param {Record<string, number>} truncated the result's `truncated` object, filled in place
 * @param {{fromEnd?: boolean}} [opts]
 * @returns {{items: T[], page: number, pages: number}}
 */
export function pageOf(list, size, page, name, truncated, opts = {}) {
  const items = Array.isArray(list) ? list : [];
  if (!Number.isInteger(size) || size < 1) throw new TypeError('pageOf needs a page size of 1 or more');
  if (!Number.isInteger(page) || page < 1) throw new TypeError('pageOf needs a page number of 1 or more');
  const pages = Math.max(1, Math.ceil(items.length / size));
  const first = (page - 1) * size;
  const last = Math.min(items.length, page * size);
  const [start, end] = opts.fromEnd === true ? [items.length - last, items.length - first] : [first, last];
  const shown = start < end ? items.slice(Math.max(0, start), end) : [];
  if (shown.length < items.length) truncated[name] = items.length - shown.length;
  return { items: shown, page, pages };
}

/**
 * The page a `--page` flag names (1 when it is absent); the flag's pattern already holds it to a whole number.
 * @param {string | true | undefined} value
 * @returns {number}
 */
export function pageNumber(value) {
  return typeof value === 'string' ? Number(value) : 1;
}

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
