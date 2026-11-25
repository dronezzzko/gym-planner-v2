import { entryList, normTitle } from '../db/load.mjs';
import { CREATE_SIDE_TYPE } from '../hevy/config.mjs';

const READ_SIDE_TYPE = Object.freeze(
  Object.fromEntries(Object.entries(CREATE_SIDE_TYPE).map(([readSide, createSide]) => [createSide, readSide])),
);
const UNAVAILABLE = 'unavailable';

/**
 * @typedef {'available' | 'available_unverified' | 'unavailable'} ResolutionStatus
 * @typedef {'id' | 'user_link' | 'title_builtin' | 'title_custom'} ResolutionVia
 * @typedef {'type_changed' | 'not_found' | 'ambiguous_title' | 'type_mismatch' | 'duplicate_template' | 'no_catalog'}
 *   UnavailableReason
 */

/**
 * One entry's record in a Resolution [TAX 4.4]. Every record carries all seven fields.
 * @typedef {object} EntryResolution
 * @property {ResolutionStatus} status
 * @property {ResolutionVia | null} via how the template was found; null when unavailable
 * @property {string | null} templateId the template the entry is planned and counted with; null exactly when unavailable
 * @property {UnavailableReason | null} reason null unless unavailable
 * @property {{stored: string, live: string} | null} titleDrift set only on an id match whose live title differs from
 *   the stored one after NFC and trimming
 * @property {string[]} candidates the tied template ids of `ambiguous_title`, sorted; otherwise empty
 * @property {string | null} keptBy the entry that holds the template, for `duplicate_template`
 */

/**
 * The per-user resolution of the database against the user's catalog [TAX T4, 4.4]; plain JSON, as cached in
 * `.cache/hevy/resolution.json`.
 * @typedef {object} Resolution
 * @property {string | null} taxonomyVersion
 * @property {string | null} dbVersion
 * @property {string | null} catalogFetchedAt null in local-only mode
 * @property {Record<string, EntryResolution>} entries one record per database entry, in entry-id order
 * @property {Record<string, string>} templateToEntry template id -> entry id, for history attribution
 */

/**
 * A create-side template type name in its read-side form (D-015, PLATFORM-FACTS H-EX-2): `bodyweight_reps` reads as
 * `bodyweight_weighted` and `bodyweight_assisted_reps` as `bodyweight_assisted`; every other name is returned
 * unchanged, so an unknown name stays unknown (never plannable) instead of failing.
 * @param {string} t
 * @returns {string} `''` for a value that is not a string
 */
export function normType(t) {
  if (typeof t !== 'string') return '';
  return Object.hasOwn(READ_SIDE_TYPE, t) ? READ_SIDE_TYPE[t] : t;
}

/**
 * Run-time resolution of every database entry against the user's synced catalog [TAX T4]. In entry-id order, an
 * entry resolves (1) by its stored template id: available when the live type, read through `normType` and the
 * taxonomy's `hevy.typeAliases`, equals the stored type and is plannable, otherwise unavailable `type_changed` with no
 * fallthrough; (2) by a user link (`links.entries`) to a template of the catalog with that type; (3) by exact title
 * (NFC, outer whitespace trimmed, case-sensitive, never fuzzy; the stored title of a resolved entry, the `customTitle`
 * of an unresolved one), built-ins before custom templates: no hit `not_found`, several `ambiguous_title`, one of
 * another type `type_mismatch`. Archived built-ins (`hevy.archivedBuiltins`) and the templates the catalog keeps only
 * for history (`unlisted`: read by id because the list lacks them) are never a resolution target. When two resolved
 * entries hold one template, the entry resolved via id keeps it, then the smaller entry id; the other becomes
 * `duplicate_template`. `templateToEntry` takes the held templates, then the database aliases of entries holding a
 * template, then `links.aliases` whose entry exists, an earlier source always winning. With `catalog` null (local-only
 * mode) every entry with a stored template id is `available_unverified` on it, since built-in ids are global (H-EX-5),
 * and every other entry is unavailable `no_catalog`. Retired entries resolve like active ones (history attribution).
 * Pure: the inputs are left unchanged.
 * @param {import('../db/load.mjs').Database} db
 * @param {{fetchedAt: string, templates: object[]} | null} catalog the synced catalog, or null in local-only mode
 * @param {{entries?: Record<string, string>, aliases?: Record<string, string>, overrides?: object} | null} links
 * @param {object} taxonomy the loaded taxonomy; reads `taxonomyVersion` and `hevy.plannableTypes`, `hevy.typeAliases`,
 *   `hevy.archivedBuiltins`
 * @returns {Resolution}
 * @throws {TypeError} a catalog without a `templates` list, or a taxonomy without `hevy.plannableTypes`
 */
export function resolveEntries(db, catalog, links, taxonomy) {
  const types = typeRules(taxonomy);
  const entries = entryList(db);
  const linkEntries = recordOf(links?.entries);
  const linkAliases = recordOf(links?.aliases);
  const localOnly = catalog === null || catalog === undefined;
  if (!localOnly && !Array.isArray(catalog?.templates)) {
    throw new TypeError('resolveEntries: the catalog must be {fetchedAt, templates} or null for local-only mode');
  }
  const index = localOnly ? null : indexCatalog(catalog.templates, types);
  const records = new Map();
  for (const entry of entries) {
    records.set(entry.id, localOnly ? resolveLocally(entry) : resolveEntry(entry, index, linkEntries, types));
  }
  settleDuplicates(records);
  return {
    taxonomyVersion: typeof taxonomy?.taxonomyVersion === 'string' ? taxonomy.taxonomyVersion : null,
    dbVersion: typeof db?.version === 'string' ? db.version : null,
    catalogFetchedAt: !localOnly && typeof catalog.fetchedAt === 'string' ? catalog.fetchedAt : null,
    entries: Object.fromEntries(records),
    templateToEntry: templateToEntryOf(entries, records, linkAliases),
  };
}

function typeRules(taxonomy) {
  const hevy = isObject(taxonomy?.hevy) ? taxonomy.hevy : {};
  if (!Array.isArray(hevy.plannableTypes)) {
    throw new TypeError('resolveEntries: the taxonomy has no hevy.plannableTypes list');
  }
  const aliases = isObject(hevy.typeAliases) ? hevy.typeAliases : {};
  const plannable = new Set(hevy.plannableTypes);
  const archived = new Set(Array.isArray(hevy.archivedBuiltins) ? hevy.archivedBuiltins : []);
  const liveType = (type) => {
    const name = normType(type);
    return Object.hasOwn(aliases, name) && typeof aliases[name] === 'string' ? aliases[name] : name;
  };
  return { plannable, archived, liveType };
}

function indexCatalog(templates, types) {
  const byId = new Map();
  const byTitle = new Map();
  for (const t of templates) {
    if (!isObject(t) || !isTemplateId(t.id) || t.unlisted === true) continue;
    if (byId.has(t.id) || types.archived.has(t.id)) continue;
    const template = { id: t.id, title: t.title, type: types.liveType(t.type), builtIn: t.is_custom !== true };
    byId.set(t.id, template);
    const title = normTitle(t.title);
    if (title === null || title === '') continue;
    const sameTitle = byTitle.get(title);
    if (sameTitle === undefined) byTitle.set(title, [template]);
    else sameTitle.push(template);
  }
  return { byId, byTitle };
}

function resolveEntry(entry, index, linkEntries, types) {
  const hevy = isObject(entry.hevy) ? entry.hevy : {};
  const typeOk = (template) => template.type === hevy.type && types.plannable.has(template.type);
  const storedId = storedTemplateId(hevy);
  const byId = storedId === null ? undefined : index.byId.get(storedId);
  if (byId !== undefined) {
    if (!typeOk(byId)) return unavailable('type_changed');
    const drift = normTitle(byId.title) === normTitle(hevy.title) ? null : { stored: hevy.title, live: byId.title };
    return available('available', 'id', byId.id, drift);
  }
  const linkedId = Object.hasOwn(linkEntries, entry.id) ? linkEntries[entry.id] : undefined;
  const linked = isTemplateId(linkedId) ? index.byId.get(linkedId) : undefined;
  if (linked !== undefined && typeOk(linked)) return available('available', 'user_link', linked.id, null);
  const wanted = normTitle(hevy.status === 'resolved' ? hevy.title : hevy.customTitle);
  const hits = wanted === null || wanted === '' ? [] : (index.byTitle.get(wanted) ?? []);
  const builtIns = hits.filter((template) => template.builtIn);
  const pool = builtIns.length > 0 ? builtIns : hits;
  if (pool.length === 0) return unavailable('not_found');
  if (pool.length > 1) return unavailable('ambiguous_title', { candidates: pool.map((t) => t.id).sort(compareText) });
  const [match] = pool;
  if (!typeOk(match)) return unavailable('type_mismatch');
  return available('available', match.builtIn ? 'title_builtin' : 'title_custom', match.id, null);
}

function resolveLocally(entry) {
  const storedId = storedTemplateId(isObject(entry.hevy) ? entry.hevy : {});
  return storedId === null ? unavailable('no_catalog') : available('available_unverified', 'id', storedId, null);
}

function settleDuplicates(records) {
  const holders = new Map();
  for (const [entryId, record] of records) {
    if (record.status === UNAVAILABLE) continue;
    const list = holders.get(record.templateId);
    if (list === undefined) holders.set(record.templateId, [entryId]);
    else list.push(entryId);
  }
  for (const entryIds of holders.values()) {
    if (entryIds.length < 2) continue;
    const viaIdFirst = (id) => (records.get(id).via === 'id' ? 0 : 1);
    const keeper = [...entryIds].sort((a, b) => viaIdFirst(a) - viaIdFirst(b) || compareText(a, b))[0];
    for (const entryId of entryIds) {
      if (entryId !== keeper) records.set(entryId, unavailable('duplicate_template', { keptBy: keeper }));
    }
  }
}

function templateToEntryOf(entries, records, linkAliases) {
  const map = new Map();
  const holding = entries.filter((entry) => records.get(entry.id).status !== UNAVAILABLE);
  for (const entry of holding) map.set(records.get(entry.id).templateId, entry.id);
  for (const entry of holding) {
    const aliases = Array.isArray(entry.hevy?.aliases) ? entry.hevy.aliases : [];
    for (const alias of aliases) if (isTemplateId(alias) && !map.has(alias)) map.set(alias, entry.id);
  }
  for (const templateId of Object.keys(linkAliases).sort(compareText)) {
    const entryId = linkAliases[templateId];
    if (isTemplateId(templateId) && records.has(entryId) && !map.has(templateId)) map.set(templateId, entryId);
  }
  return Object.fromEntries([...map].sort((a, b) => compareText(a[0], b[0])));
}

function storedTemplateId(hevy) {
  return hevy.status === 'resolved' && isTemplateId(hevy.templateId) ? hevy.templateId : null;
}

function available(status, via, templateId, titleDrift) {
  return { status, via, templateId, reason: null, titleDrift, candidates: [], keptBy: null };
}

function unavailable(reason, extra = {}) {
  return {
    status: UNAVAILABLE,
    via: null,
    templateId: null,
    reason,
    titleDrift: null,
    candidates: extra.candidates ?? [],
    keptBy: extra.keptBy ?? null,
  };
}

function recordOf(value) {
  return isObject(value) ? value : {};
}

function isTemplateId(value) {
  return typeof value === 'string' && value !== '';
}

function compareText(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
