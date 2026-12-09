/** @typedef {1 | 2 | 3 | 4 | 5 | 6 | 70} ExitCode */

const INTERNAL_EXIT = 70;

// Section 5.1, completed with the codes section 4 modules throw. VALIDATION_FAILED is exit 1 (plan-preview); the
// apply-time re-check, which section 5.1 lists under exit 5, passes that exit explicitly.
const CODES_BY_EXIT = {
  1: ['VALIDATION_FAILED'],
  2: [
    'USAGE',
    'INPUT_NOT_FOUND',
    'INPUT_INVALID_JSON',
    'INPUT_SCHEMA',
    'INPUT_OUTSIDE_PLANS',
    'INPUT_INVALID',
    'ASOF_MISSING',
    'INVALID_PRESCRIPTION',
    'PLAN_NOT_FOUND',
    'RUN_NOT_FOUND',
    'PLAN_NAME_PERSONAL',
    'PLAN_NAME_MARKUP',
    'PLAN_NAME_CLASH',
    'PLAN_IN_HEVY',
    'PHRASE_PERSONAL',
    'CUSTOM_SESSIONS_EXCEED_DAYS',
    'CONSERVATIVE_MISMATCH',
    'KEY_INBOX_MISSING',
    'KEY_IMPLAUSIBLE',
  ],
  3: [
    'NODE_TOO_OLD',
    'RULES_INVALID',
    'RULES_VERSION_UNSUPPORTED',
    'DB_INVALID',
    'TAXONOMY_INVALID',
    'CATALOG_EMPTY',
    'GRID_INVALID',
    'PLAN_HASH_MISMATCH',
    'PLAN_VERSION_MISSING',
    'CACHE_CORRUPT',
    'PLAN_LOCKED',
    'BASE_URL_REFUSED',
    'TEST_MODE_REAL_HOST',
    'STATE_DIR_INVALID',
    'TEST_CLOCK_INVALID',
  ],
  4: [
    'HEVY_NO_KEY',
    'HEVY_KEY_INVALID',
    'HEVY_NOT_PRO',
    'HEVY_ROUTINE_LIMIT',
    'HEVY_CUSTOM_EXERCISE_LIMIT',
    'HEVY_FORBIDDEN',
    'HEVY_ROUTINE_NOT_FOUND',
    'HEVY_NOT_FOUND',
    'HEVY_ENDPOINT_CHANGED',
    'HEVY_REQUEST_REJECTED',
    'HEVY_RATE_LIMITED',
    'HEVY_SERVER_ERROR',
    'HEVY_UNREACHABLE',
    'READ_BUDGET_WAIT',
  ],
  5: [
    'TOKEN_MISMATCH',
    'RUN_STALE',
    'RUN_SUPERSEDED',
    'QUESTIONS_OPEN',
    'VALIDATION_STAMP_MISSING',
    'WRITE_GUARD',
    'ENDPOINT_NOT_ALLOWED',
    'KEY_FILE_EXISTS',
    'JOURNAL_OPEN',
    'JOURNAL_NOT_DISCARDABLE',
  ],
  6: ['PARTIAL_APPLY', 'WRITE_BUDGET_WAIT'],
  70: ['INTERNAL', 'GENERATOR_SELF_CHECK', 'SILENT_CHANGE', 'NON_FINITE_NUMBER'],
};

/** @type {Readonly<Record<string, ExitCode>>} */
export const EXIT_CODES = Object.freeze(
  Object.fromEntries(
    Object.entries(CODES_BY_EXIT).flatMap(([exit, codes]) => codes.map((code) => [code, Number(exit)])),
  ),
);

const VALID_EXITS = new Set([1, 2, 3, 4, 5, 6, INTERNAL_EXIT]);

/**
 * The exit code of an error code (section 5.1); a code missing from the table is a bug and maps to 70.
 * @param {string} code
 * @returns {ExitCode}
 */
export function exitCodeFor(code) {
  return Object.hasOwn(EXIT_CODES, code) ? EXIT_CODES[code] : INTERNAL_EXIT;
}

export class EngineError extends Error {
  /**
   * @param {string} code stable error code
   * @param {string} message plain-language message
   * @param {object | null} [details]
   * @param {ExitCode} [exit] overrides the table's exit code
   */
  constructor(code, message, details = null, exit = undefined) {
    super(typeof message === 'string' && message !== '' ? message : String(code));
    this.name = 'EngineError';
    /** @type {string} */
    this.code = String(code);
    /** @type {ExitCode} */
    this.exit = VALID_EXITS.has(exit) ? exit : exitCodeFor(this.code);
    /** @type {object | null} */
    this.details = details ?? null;
  }
}

/**
 * Throws an EngineError whose exit code comes from the code table.
 * @param {string} code
 * @param {string} message
 * @param {object | null} [details]
 * @param {ExitCode} [exit] overrides the table's exit code
 * @returns {never}
 */
export function fail(code, message, details = null, exit = undefined) {
  throw new EngineError(code, message, details, exit);
}
