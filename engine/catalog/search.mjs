import { entryList } from '../db/load.mjs';
import { normType } from './resolve.mjs';

const USABLE = new Set(['available', 'available_unverified']);
const WORD_BREAK = /[^\p{L}\p{N}]+/u;
const COMBINING_MARKS = /\p{M}+/gu;
const NO_RANK = Object.freeze({ matched: 0, exact: 0 });

/**
 * @typedef {object} SearchHit
 * @property {string} entryId
 * @property {string | null} name
 * @property {string | null} pattern the entry's movement pattern
 * @property {string | null} class the entry's equipment class
 * @property {string | null} skill
 * @property {boolean} available true for `available` and `available_unverified` (local-only mode) in the resolution,
 *   false otherwise: the skill never proposes an unavailable entry as usable (R-05-076)
 */

/**
 * Filtered search over the database for the skills (`exercise-search`): a token match of `q.text` over the entry's
 * name and Hevy title (the `customTitle` of an unresolved entry, and the live title when it drifted), combined with
 * exact filters on the movement pattern, a primary muscle and the equipment class. Words are compared case- and
 * accent-insensitively and split on anything that is not a letter or digit (a CLI slug such as `incline-bench` is two
 * words); a query word matches a word of the entry that starts with it. Hits rank by how many query words they carry
 * (every word first), then by how many of those are whole words; ties put available entries first, then go by entry
 * id. A text that equals
 * one of the entry's template ids (its own, its database aliases, the templates the resolution maps to it) finds that
 * entry. Retired entries are not searched; unavailable ones are, flagged `available: false`. Unknown filter values
 * match nothing and never fail. Search proposes, the user confirms: it is never used to resolve a mapping. Pure.
 * @param {import('../db/load.mjs').Database} db
 * @param {import('./resolve.mjs').Resolution | null} resolution
 * @param {{text?: string, pattern?: string, muscle?: string, equipmentClass?: string}} q an empty or absent text
 *   leaves only the filters
 * @param {number} limit the most hits returned (`Infinity` for all)
 * @returns {SearchHit[]}
 * @throws {TypeError} a limit that is not a number of 0 or more
 */
export function searchEntries(db, resolution, q, limit) {
  const cap = capOf(limit, 'searchEntries');
  const query = queryOf(q?.text);
  const statuses = recordOf(resolution?.entries);
  const mappedTemplates = templatesByEntry(resolution);
  const hits = [];
  for (const entry of entryList(db)) {
    if (entry.status === 'retired' || !passesFilters(entry, q ?? {})) continue;
    const status = Object.hasOwn(statuses, entry.id) ? statuses[entry.id] : null;
    const rank = query.text === '' ? NO_RANK : rankEntry(entry, status, mappedTemplates.get(entry.id), query);
    if (rank === null) continue;
    hits.push({
      rank,
      hit: {
        entryId: entry.id,
        name: entry.name ?? null,
        pattern: entry.movementPattern ?? null,
        class: entry.equipment?.class ?? null,
        skill: entry.skill ?? null,
        available: USABLE.has(status?.status),
      },
    });
  }
  hits.sort(
    (a, b) =>
      compareRanks(a.rank, b.rank) || Number(b.hit.available) - Number(a.hit.available) || compareText(a.hit.entryId, b.hit.entryId),
  );
  return hits.slice(0, cap).map((x) => x.hit);
}

/**
 * Token search over the user's synced catalog, built-in and custom templates alike, and the templates kept for the
 * user's history (`exercise-search --templates`), for exercises outside the database. Matching and ranking are those of
 * `searchEntries` over the template title, then by title and id; a text that equals a template id finds that template.
 * `type` is the read-side name (D-015).
 * @param {{templates: object[]} | null} catalog the synced catalog (null in local-only mode: no hits)
 * @param {{text: string}} q
 * @param {number} limit the most hits returned (`Infinity` for all)
 * @param {{resolution?: import('./resolve.mjs').Resolution | null, db?: import('../db/load.mjs').Database | null}}
 *   [opts] what `inDatabase` is measured against: the resolution's `templateToEntry` (the user's held templates,
 *   database aliases and confirmed aliases), else the database's stored template ids and aliases. DESIGN.md 4.5's
 *   three-argument form has no such source, so `exercise-search --templates` must pass `{resolution}`: without either,
 *   `inDatabase` is false for every template, the database's own included
 * @returns {{templateId: string, title: any, type: string | null, isCustom: boolean, inDatabase: boolean}[]}
 * @throws {TypeError} a limit that is not a number of 0 or more
 */
export function searchTemplates(catalog, q, limit, opts = {}) {
  const cap = capOf(limit, 'searchTemplates');
  const query = queryOf(q?.text);
  if (query.text === '') return [];
  const inDatabase = membershipOf(opts);
  const seen = new Set();
  const hits = [];
  for (const t of Array.isArray(catalog?.templates) ? catalog.templates : []) {
    if (!isObject(t) || typeof t.id !== 'string' || t.id === '' || seen.has(t.id)) continue;
    seen.add(t.id);
    const rank = t.id.toLowerCase() === query.key ? idRank(query) : wordRank(query, wordSet([t.title]));
    if (rank === null) continue;
    hits.push({
      rank,
      sortTitle: typeof t.title === 'string' ? fold(t.title) : '',
      hit: {
        templateId: t.id,
        title: t.title ?? null,
        type: typeof t.type === 'string' ? normType(t.type) : null,
        isCustom: t.is_custom === true,
        inDatabase: inDatabase(t.id),
      },
    });
  }
  hits.sort(
    (a, b) =>
      compareRanks(a.rank, b.rank) || compareText(a.sortTitle, b.sortTitle) || compareText(a.hit.templateId, b.hit.templateId),
  );
  return hits.slice(0, cap).map((x) => x.hit);
}

function queryOf(text) {
  const trimmed = typeof text === 'string' ? text.normalize('NFC').trim() : '';
  return { text: trimmed, key: trimmed.toLowerCase(), words: [...new Set(wordsOf(trimmed))] };
}

function passesFilters(entry, q) {
  if (isFilter(q.pattern) && entry.movementPattern !== q.pattern) return false;
  if (isFilter(q.muscle) && !(Array.isArray(entry.muscles?.primary) && entry.muscles.primary.includes(q.muscle))) return false;
  if (isFilter(q.equipmentClass) && entry.equipment?.class !== q.equipmentClass) return false;
  return true;
}

function rankEntry(entry, status, mapped, query) {
  const hevy = isObject(entry.hevy) ? entry.hevy : {};
  const ids = [hevy.templateId, ...(Array.isArray(hevy.aliases) ? hevy.aliases : []), ...(mapped ?? [])];
  if (ids.some((id) => typeof id === 'string' && id.toLowerCase() === query.key)) return idRank(query);
  const titles = [entry.name, hevy.title, hevy.customTitle, status?.titleDrift?.live];
  return wordRank(query, wordSet(titles));
}

function idRank(query) {
  const all = Math.max(query.words.length, 1);
  return { matched: all, exact: all };
}

function wordRank(query, words) {
  let matched = 0;
  let exact = 0;
  for (const word of query.words) {
    if (words.has(word)) {
      matched += 1;
      exact += 1;
    } else if ([...words].some((candidate) => candidate.startsWith(word))) {
      matched += 1;
    }
  }
  return matched === 0 ? null : { matched, exact };
}

function compareRanks(a, b) {
  return b.matched - a.matched || b.exact - a.exact;
}

function templatesByEntry(resolution) {
  const out = new Map();
  for (const [templateId, entryId] of Object.entries(recordOf(resolution?.templateToEntry))) {
    if (typeof entryId !== 'string') continue;
    const list = out.get(entryId);
    if (list === undefined) out.set(entryId, [templateId]);
    else list.push(templateId);
  }
  return out;
}

function membershipOf(opts) {
  if (isObject(opts?.resolution)) {
    const templateToEntry = recordOf(opts.resolution.templateToEntry);
    return (templateId) => Object.hasOwn(templateToEntry, templateId);
  }
  if (opts?.db !== undefined && opts?.db !== null) {
    const known = new Set();
    for (const entry of entryList(opts.db)) {
      const hevy = isObject(entry.hevy) ? entry.hevy : {};
      if (hevy.status === 'resolved' && typeof hevy.templateId === 'string') known.add(hevy.templateId);
      for (const alias of Array.isArray(hevy.aliases) ? hevy.aliases : []) known.add(alias);
    }
    return (templateId) => known.has(templateId);
  }
  return () => false;
}

function wordSet(texts) {
  return new Set(texts.flatMap((text) => wordsOf(text)));
}

function wordsOf(text) {
  return typeof text === 'string' ? fold(text).split(WORD_BREAK).filter((word) => word !== '') : [];
}

function fold(text) {
  return text.normalize('NFD').replace(COMBINING_MARKS, '').toLowerCase();
}

function capOf(limit, name) {
  if (typeof limit !== 'number' || Number.isNaN(limit) || limit < 0) {
    throw new TypeError(`${name}: limit must be a number of 0 or more`);
  }
  return limit === Infinity ? Infinity : Math.floor(limit);
}

function isFilter(value) {
  return typeof value === 'string' && value !== '';
}

function recordOf(value) {
  return isObject(value) ? value : {};
}

function compareText(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
