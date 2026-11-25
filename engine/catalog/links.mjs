import path from 'node:path';
import { EngineError, fail } from '../util/errors.mjs';
import { readJson, writeJsonAtomic } from '../util/fsx.mjs';

const LINKS_FILE = 'exercise-links.json';
const LINKS_DISPLAY = `plans/${LINKS_FILE}`;
const MAPS = ['entries', 'aliases', 'overrides'];

/**
 * The user's confirmed links [TAX 4.3], user data kept in `plans/exercise-links.json` so that clearing `.cache/`
 * keeps them. Template ids are opaque strings (H-EX-5) and live only in this per-user file, never in shared data.
 * @typedef {object} Links
 * @property {Record<string, string>} entries entry id -> the template (usually custom) the user created or confirmed
 *   for it
 * @property {Record<string, string>} aliases template id -> entry id: history under the user's own template counts as
 *   that entry
 * @property {Record<string, {primary: string[], secondary: string[], pattern: string, confirmedAt: string}>} overrides
 *   template id -> the user's confirmed anatomy for a template outside the database (validated against the taxonomy by
 *   its users, [TAX T2] E1 to E3)
 */

/**
 * Reads the links file; a state without one has empty links.
 * @param {{plans: string}} paths the state folders (`statePaths`)
 * @returns {Links} the three maps (a map missing from the file is empty); other top-level fields are not kept
 * @throws {EngineError} INPUT_INVALID_JSON (the file is not JSON), INPUT_INVALID (a top level that is not an object,
 *   a map that is not an object, an empty key, an entry or alias that is not a non-empty string, or an override that
 *   is not an object); the file is user data, so it is reported rather than replaced
 */
export function loadLinks(paths) {
  let raw;
  try {
    raw = readJson(linksPath(paths));
  } catch (error) {
    if (error instanceof EngineError && error.code === 'INPUT_NOT_FOUND') return { entries: {}, aliases: {}, overrides: {} };
    throw error;
  }
  const problem = linksProblem(raw);
  if (problem !== null) {
    fail(
      'INPUT_INVALID',
      `${LINKS_DISPLAY} ${problem} It holds the exercise links, aliases and overrides you confirmed: fix it, or delete ` +
        'it to start again without them.',
      { file: LINKS_DISPLAY },
    );
  }
  return Object.fromEntries(MAPS.map((name) => [name, { ...(raw[name] ?? {}) }]));
}

/**
 * Atomically replaces the links file with the three maps, keys sorted; the plans folder is created when missing.
 * @param {{plans: string}} paths the state folders (`statePaths`)
 * @param {Links} links left unchanged
 * @throws {TypeError} links of another shape (the checks of `loadLinks`), so a file it would refuse is never written
 */
export function saveLinks(paths, links) {
  const file = linksPath(paths);
  const problem = linksProblem(links);
  if (problem !== null) throw new TypeError(`saveLinks: the links object ${problem}`);
  const out = Object.fromEntries(MAPS.map((name) => [name, sortedKeys(links[name] ?? {})]));
  writeJsonAtomic(file, out);
}

function linksPath(paths) {
  if (typeof paths?.plans !== 'string' || paths.plans === '') throw new TypeError('the links file needs the state paths');
  return path.join(paths.plans, LINKS_FILE);
}

function linksProblem(value) {
  if (!isPlainObject(value)) return 'is not a JSON object.';
  for (const name of MAPS) {
    const map = value[name];
    if (map === undefined || map === null) continue;
    if (!isPlainObject(map)) return `has "${name}" that is not an object.`;
    for (const [key, item] of Object.entries(map)) {
      if (key === '') return `has an empty key in "${name}".`;
      const valid = name === 'overrides' ? isPlainObject(item) : typeof item === 'string' && item !== '';
      if (!valid) return `has an invalid value for "${key}" in "${name}".`;
    }
  }
  return null;
}

function sortedKeys(map) {
  return Object.fromEntries(Object.entries(map).sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)));
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object') return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}
