import path from 'node:path';
import { EngineError, fail } from '../util/errors.mjs';
import { readJson, writeJsonAtomic } from '../util/fsx.mjs';
import { parseInstant } from '../util/time.mjs';
import { normType } from './resolve.mjs';

/** Catalog age after which `syncCatalog` refreshes (DESIGN.md 7.3 "catalog age": templates change rarely). */
export const CATALOG_MAX_AGE_DAYS = 7;

const CATALOG_SCHEMA = 'catalog/1';
const CATALOG_FILE = ['hevy', 'catalog.json'];
const TEMPLATE_LIST = 'exercise_templates';
const DAY_MS = 86_400_000;
const ABSENT_OR_UNPARSEABLE = new Set(['INPUT_NOT_FOUND', 'INPUT_INVALID_JSON']);

/**
 * One template of the catalog: Hevy's eight read-side fields (H-EX-1) with `type` in its read-side name (D-015) and
 * `rawType` only where Hevy's name differed. Values are Hevy's; a field Hevy left out is null.
 * @typedef {object} Template
 * @property {string} id opaque, never format-checked (H-EX-5)
 * @property {any} title
 * @property {any} type
 * @property {string} [rawType]
 * @property {any} primary_muscle_group
 * @property {any} secondary_muscle_groups
 * @property {any} equipment
 * @property {any} is_custom
 * @property {any} thumbnail_url
 * @property {true} [unlisted] only in memory, on a template of the user's history that the list lacks (an archived
 *   built-in, for example), read by id by `fillMissingTemplates`: its metadata serves history attribution
 *   [TAX T7, T12], and it is never a resolution target [TAX T4]
 */

/**
 * @typedef {{fetchedAt: string, templates: Template[]}} Catalog templates sorted by id, one per id: the listed ones
 *   and the `unlisted` ones kept for history
 */

/**
 * Returns the user's template catalog, refreshing `.cache/hevy/catalog.json` when it is missing, unreadable, older
 * than `maxAgeDays` (strictly: a cache exactly that old is reused), dated after `nowMs`, or when `force` is set. A
 * refresh reads every page of `GET /v1/exercise_templates` through `client.listAll` and nothing else, keeps Hevy's
 * eight read-side fields of each template (custom templates included, R-05-074) with create-side type names stored by
 * their read-side names (D-015), and atomically replaces the cache (`{schema: "catalog/1", fetchedAt, templates}`,
 * plus the `unlisted` templates and `notFound` ids of `fillMissingTemplates`, which a refresh keeps except for ids the
 * new list holds). Unknown types, muscles and equipment values are kept as they are, never refused. A fresh cache is
 * returned without touching the client. A failed refresh leaves the previous cache as it was and writes none when
 * there was none.
 * @param {import('../hevy/client.mjs').HevyClient} client used only when a refresh is due
 * @param {{cache: string}} paths the state folders (`statePaths`)
 * @param {{nowMs: number, force?: boolean, maxAgeDays?: number}} opts `nowMs` is the command's clock (epoch ms), and
 *   `fetchedAt` is its ISO instant; `maxAgeDays` defaults to CATALOG_MAX_AGE_DAYS
 * @returns {Promise<{catalog: Catalog, refreshed: boolean}>}
 * @throws {EngineError} CATALOG_EMPTY (exit 3: the list has no built-in template, so it is not cached);
 *   READ_BUDGET_WAIT (exit 4: the request budget or the command's deadline stopped the list before its last page,
 *   `details: {waitSec, reason, resource}`; nothing is cached); the client's errors unchanged (the `HEVY_*` codes)
 */
export async function syncCatalog(client, paths, opts) {
  const nowMs = opts?.nowMs;
  if (typeof nowMs !== 'number' || !Number.isFinite(nowMs)) {
    throw new TypeError('syncCatalog needs opts.nowMs, the current time in epoch milliseconds');
  }
  const maxAgeDays = opts.maxAgeDays ?? CATALOG_MAX_AGE_DAYS;
  if (typeof maxAgeDays !== 'number' || Number.isNaN(maxAgeDays) || maxAgeDays < 0) {
    throw new TypeError('syncCatalog: maxAgeDays must be a number of days, 0 or more');
  }
  const file = catalogPath(paths);
  const force = opts.force === true;
  const previous = force ? storedOrNull(file) : readStored(file);
  if (!force && previous !== null && !isStale(previous.fetchedAt, nowMs, maxAgeDays)) {
    return { catalog: catalogOf(previous), refreshed: false };
  }
  const stored = await refreshStored(client, file, nowMs, previous);
  return { catalog: catalogOf(stored), refreshed: true };
}

/**
 * Completes the catalog for the user's history [TAX T4, last paragraph; DESIGN.md 7.1]. A template id of the history
 * that the cache does not know triggers one forced refresh of the list (none when `opts.refreshed` says this command's
 * `syncCatalog` already refreshed it), so a custom template created since the last sync joins the listed ones. Each id
 * still missing is then read with `GET /v1/exercise_templates/{id}` (`client.getTemplate`, H-EX-7), in id order: a
 * template found that way (an archived built-in, for example) is cached as `unlisted`, and a 404 records the id as not
 * found, which leaves its history unattributed with the workout's title. Ids the cache already knows (listed, unlisted
 * or not found) send no request, so a later run over the same history sends none. Pass every template id of the
 * history; resolution never uses what this adds (`resolveEntries` skips `unlisted` templates).
 * @param {import('../hevy/client.mjs').HevyClient} client used only when an id is missing
 * @param {{cache: string}} paths the state folders (`statePaths`)
 * @param {Iterable<string>} templateIds the template ids of the user's history; ids are opaque (H-EX-5), and values
 *   that are not non-empty strings are ignored
 * @param {{nowMs: number, refreshed?: boolean}} opts `nowMs` as for `syncCatalog`
 * @returns {Promise<{catalog: Catalog | null, refreshed: boolean, fetched: string[], notFound: string[]}>} `refreshed`
 *   when this call refreshed the list; `fetched` and `notFound` are the ids this call read by id, sorted; `catalog` is
 *   null only when there is no cache and no id to look up
 * @throws {EngineError} the errors of `syncCatalog` for the refresh, and the client's errors from a read by id
 *   unchanged; the reads by id that finished before a failure are kept
 */
export async function fillMissingTemplates(client, paths, templateIds, opts) {
  const nowMs = opts?.nowMs;
  if (typeof nowMs !== 'number' || !Number.isFinite(nowMs)) {
    throw new TypeError('fillMissingTemplates needs opts.nowMs, the current time in epoch milliseconds');
  }
  const wanted = historyIds(templateIds);
  const file = catalogPath(paths);
  let stored = readStored(file);
  let missing = missingIds(stored, wanted);
  let refreshed = false;
  if (missing.length > 0 && (stored === null || opts.refreshed !== true)) {
    stored = await refreshStored(client, file, nowMs, stored);
    refreshed = true;
    missing = missingIds(stored, wanted);
  }
  if (missing.length === 0) {
    return { catalog: stored === null ? null : catalogOf(stored), refreshed, fetched: [], notFound: [] };
  }
  if (typeof client?.getTemplate !== 'function') {
    throw new TypeError('fillMissingTemplates needs a Hevy client to read templates by id');
  }
  const fetched = [];
  const notFound = [];
  let failure = null;
  for (const id of missing) {
    try {
      const template = await client.getTemplate(id);
      if (template === null || template === undefined) notFound.push(id);
      else if (isObject(template)) fetched.push(catalogTemplate({ ...template, id }, false));
      else throw new TypeError(`the Hevy client returned no template for ${id}`);
    } catch (error) {
      failure = error;
      break;
    }
  }
  if (fetched.length > 0 || notFound.length > 0) {
    stored = {
      ...stored,
      unlisted: [...stored.unlisted, ...fetched].sort(compareIds),
      notFound: [...stored.notFound, ...notFound].sort(compareText),
    };
    writeStored(file, stored);
  }
  if (failure !== null) throw failure;
  return { catalog: catalogOf(stored), refreshed, fetched: fetched.map((t) => t.id), notFound };
}

/**
 * The cached catalog as `syncCatalog` and `fillMissingTemplates` wrote it, without any request (local reads: `doctor`,
 * searches, generation).
 * @param {{cache: string}} paths the state folders (`statePaths`)
 * @returns {Catalog | null} null when there is no cache, or it cannot be parsed, is not `catalog/1`, has no valid
 *   `fetchedAt` or holds no built-in template
 */
export function loadCatalog(paths) {
  const stored = readStored(catalogPath(paths));
  return stored === null ? null : catalogOf(stored);
}

function catalogPath(paths) {
  if (typeof paths?.cache !== 'string' || paths.cache === '') throw new TypeError('the catalog needs the state paths');
  return path.join(paths.cache, ...CATALOG_FILE);
}

async function refreshStored(client, file, nowMs, previous) {
  if (typeof client?.listAll !== 'function') throw new TypeError('refreshing the catalog needs a Hevy client');
  const listed = await client.listAll(TEMPLATE_LIST);
  if (!isObject(listed) || !Array.isArray(listed.items)) throw new TypeError('the Hevy client returned no template list');
  if (listed.complete !== true) throw listStopped(listed);
  const templates = catalogTemplates(listed.items, false);
  if (!templates.some(isBuiltIn)) {
    fail(
      'CATALOG_EMPTY',
      "Hevy's exercise list came back without any of Hevy's built-in exercises, so it was not saved. Try again " +
        "later; if it keeps happening, Hevy's API may have changed and the planner may need an update.",
      { templates: templates.length },
    );
  }
  const listedIds = new Set(templates.map((t) => t.id));
  const stored = {
    fetchedAt: new Date(nowMs).toISOString(),
    listed: templates,
    unlisted: (previous?.unlisted ?? []).filter((t) => !listedIds.has(t.id)),
    notFound: (previous?.notFound ?? []).filter((id) => !listedIds.has(id)),
  };
  writeStored(file, stored);
  return stored;
}

function readStored(file) {
  let raw;
  try {
    raw = readJson(file);
  } catch (error) {
    if (error instanceof EngineError && ABSENT_OR_UNPARSEABLE.has(error.code)) return null;
    throw error;
  }
  if (
    !isObject(raw) ||
    raw.schema !== CATALOG_SCHEMA ||
    !Number.isFinite(parseInstant(raw.fetchedAt)) ||
    !Array.isArray(raw.templates)
  ) {
    return null;
  }
  const listed = catalogTemplates(raw.templates, true);
  if (!listed.some(isBuiltIn)) return null;
  const known = new Set(listed.map((t) => t.id));
  const kept = catalogTemplates(Array.isArray(raw.unlisted) ? raw.unlisted : [], true);
  const unlisted = kept.filter((t) => !known.has(t.id));
  for (const t of unlisted) known.add(t.id);
  const notFound = historyIds(Array.isArray(raw.notFound) ? raw.notFound : []).filter((id) => !known.has(id));
  return { fetchedAt: raw.fetchedAt, listed, unlisted, notFound };
}

function storedOrNull(file) {
  try {
    return readStored(file);
  } catch {
    return null;
  }
}

function writeStored(file, stored) {
  const out = { schema: CATALOG_SCHEMA, fetchedAt: stored.fetchedAt, templates: stored.listed };
  if (stored.unlisted.length > 0) out.unlisted = stored.unlisted;
  if (stored.notFound.length > 0) out.notFound = stored.notFound;
  writeJsonAtomic(file, out);
}

function catalogOf(stored) {
  if (stored.unlisted.length === 0) return { fetchedAt: stored.fetchedAt, templates: stored.listed };
  const unlisted = stored.unlisted.map((t) => ({ ...t, unlisted: true }));
  return { fetchedAt: stored.fetchedAt, templates: [...stored.listed, ...unlisted].sort(compareIds) };
}

function historyIds(templateIds) {
  if (typeof templateIds === 'string' || typeof templateIds?.[Symbol.iterator] !== 'function') {
    throw new TypeError('fillMissingTemplates needs the template ids of the history as a list');
  }
  const ids = new Set();
  for (const id of templateIds) if (typeof id === 'string' && id !== '') ids.add(id);
  return [...ids].sort(compareText);
}

function missingIds(stored, wanted) {
  if (stored === null) return wanted;
  const known = new Set([...stored.listed.map((t) => t.id), ...stored.unlisted.map((t) => t.id), ...stored.notFound]);
  return wanted.filter((id) => !known.has(id));
}

function isStale(fetchedAt, nowMs, maxAgeDays) {
  const ageMs = nowMs - parseInstant(fetchedAt);
  return !Number.isFinite(ageMs) || ageMs < 0 || ageMs > maxAgeDays * DAY_MS;
}

function catalogTemplates(items, fromCache) {
  const byId = new Map();
  for (const item of items) {
    const template = catalogTemplate(item, fromCache);
    if (template !== null && !byId.has(template.id)) byId.set(template.id, template);
  }
  return [...byId.values()].sort(compareIds);
}

function compareIds(a, b) {
  return compareText(a.id, b.id);
}

function compareText(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function catalogTemplate(source, fromCache) {
  if (!isObject(source) || typeof source.id !== 'string' || source.id === '') return null;
  const sourceType = source.type ?? null;
  const type = typeof sourceType === 'string' ? normType(sourceType) : sourceType;
  const hevyType = fromCache && typeof source.rawType === 'string' ? source.rawType : sourceType;
  const template = { id: source.id, title: source.title ?? null, type };
  if (typeof hevyType === 'string' && hevyType !== type) template.rawType = hevyType;
  const secondary = source.secondary_muscle_groups;
  template.primary_muscle_group = source.primary_muscle_group ?? null;
  template.secondary_muscle_groups = Array.isArray(secondary) ? [...secondary] : (secondary ?? null);
  template.equipment = source.equipment ?? null;
  template.is_custom = source.is_custom ?? null;
  template.thumbnail_url = source.thumbnail_url ?? null;
  return template;
}

function isBuiltIn(template) {
  return template.is_custom !== true;
}

function listStopped(listed) {
  const waitSec = typeof listed.waitSec === 'number' && Number.isFinite(listed.waitSec) && listed.waitSec > 0
    ? Math.ceil(listed.waitSec)
    : 0;
  const reason = typeof listed.reason === 'string' ? listed.reason : waitSec > 0 ? 'window' : 'deadline';
  const message = waitSec > 0
    ? "The planner paused to stay within Hevy's request limits before it had read the whole exercise list, so " +
      `nothing was saved. Run the same command again ${inAbout(waitSec)}.`
    : 'The planner paused before the command ran out of time, before it had read the whole exercise list, so ' +
      'nothing was saved. Run the same command again to continue.';
  return new EngineError('READ_BUDGET_WAIT', message, { waitSec, reason, resource: TEMPLATE_LIST });
}

function inAbout(waitSec) {
  if (waitSec === 1) return 'in about 1 second';
  if (waitSec < 120) return `in about ${waitSec} seconds`;
  return `in about ${Math.ceil(waitSec / 60)} minutes`;
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
