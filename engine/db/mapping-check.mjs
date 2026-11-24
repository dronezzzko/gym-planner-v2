import { entryList, indexTaxonomy, makeProblem, normTitle, normType } from './load.mjs';

const OVERLAP_SKIPPED_GROUPS = new Set(['full_body', 'other', 'cardio']);
const NON_PLANNABLE_HEVY_TYPES = ['distance_duration', 'floors_duration', 'steps_duration'];

/**
 * @typedef {object} MappingReport
 * @property {'consistency' | 'catalog'} mode catalog mode when a synced catalog is given
 * @property {boolean} pass no ERROR; catalog mode needs both the catalog and the library snapshot, so a run given only
 *   one of them never passes
 * @property {import('./load.mjs').Problem[]} errors
 * @property {import('./load.mjs').Problem[]} warnings never fail
 * @property {import('./load.mjs').Problem[]} info never fail
 * @property {number} entries entries checked
 */

/**
 * The build-time mapping check [TAX T3]. Consistency mode (no catalog) needs nothing outside the repository, so a
 * fresh clone can pass it; catalog mode compares every mapping with the maintainer's synced built-in list and Hevy's
 * web-library snapshot, and needs both: given only one, the checks that need the other cannot run, so the report
 * has an ERROR (LIBRARY_MISSING or CATALOG_MISSING) and never passes. Titles match exactly after NFC and trimming
 * (case-sensitive); create-side type names are read as their read-side names (D-015) wherever a catalog or library
 * type is compared.
 * @param {object} db a Database (entries as a Map or an array)
 * @param {object} taxonomy
 * @param {{catalog?: object | object[] | null, library?: object[] | {entries: object[]} | null}} [opts] `catalog`:
 *   `{fetchedAt, templates}` (the catalog cache) or a template array; `library`: the snapshot's entries, or the
 *   snapshot file's object with its `entries` list
 * @returns {MappingReport}
 */
export function mappingCheck(db, taxonomy, opts = {}) {
  const ix = indexTaxonomy(taxonomy);
  const catalog = templatesOf(opts?.catalog);
  const library = libraryOf(opts?.library);
  const mode = catalog === null ? 'consistency' : 'catalog';
  const report = { mode, pass: true, errors: [], warnings: [], info: [], entries: 0 };
  const say = (list, code, entry, message, details) => {
    list.push(makeProblem('V7', code, message, { entryId: entry?.id, details }));
  };
  if (catalog !== null && library === null) {
    say(report.errors, 'LIBRARY_MISSING', null, 'Catalog mode was asked for without the web-library snapshot, so the archived-template check, the alias membership check and the archived filter on exact-title matches cannot run; catalog mode needs both --catalog and --library.');
  }
  if (catalog === null && library !== null) {
    say(report.errors, 'CATALOG_MISSING', null, 'A web-library snapshot was given without the synced catalog, so catalog mode cannot run and only consistency mode ran; catalog mode needs both --catalog and --library.');
  }
  const entries = entryList(db);
  const context = buildContext(entries, ix, catalog, library);
  for (const entry of entries) checkEntry(entry, ix, context, report, say);
  report.entries = entries.length;
  report.pass = report.errors.length === 0;
  return report;
}

function buildContext(entries, ix, catalog, library) {
  const firstUser = new Map();
  const aliasListers = new Map();
  for (const entry of entries) {
    const hevy = entry.hevy;
    if (hevy?.status !== 'resolved') continue;
    if (typeof hevy.templateId === 'string' && !firstUser.has(hevy.templateId)) firstUser.set(hevy.templateId, entry.id);
    for (const alias of Array.isArray(hevy.aliases) ? new Set(hevy.aliases) : []) {
      aliasListers.set(alias, [...(aliasListers.get(alias) ?? []), entry.id]);
    }
  }
  const libraryById = new Map((library ?? []).filter((t) => typeof t?.id === 'string').map((t) => [t.id, t]));
  const catalogById = new Map((catalog ?? []).filter((t) => typeof t?.id === 'string').map((t) => [t.id, t]));
  const builtinsByTitle = new Map();
  for (const template of catalog ?? []) {
    if (template?.is_custom === true || libraryById.get(template?.id)?.is_archived === true) continue;
    const title = normTitle(template?.title);
    if (title !== null) builtinsByTitle.set(title, [...(builtinsByTitle.get(title) ?? []), template.id]);
  }
  const knownTypes = new Set([
    ...ix.plannableTypes,
    ...Object.keys(ix.typeAliases),
    ...Object.values(ix.typeAliases),
    ...NON_PLANNABLE_HEVY_TYPES,
  ]);
  return { firstUser, aliasListers, libraryById, catalogById, builtinsByTitle, knownTypes, catalog, library };
}

function checkEntry(entry, ix, context, report, say) {
  const hevy = entry.hevy;
  const error = (code, message, details) => say(report.errors, code, entry, message, details);
  const warn = (code, message, details) => say(report.warnings, code, entry, message, details);
  if (hevy === null || typeof hevy !== 'object' || Array.isArray(hevy)) {
    error('HEVY_MISSING', `${entry.id} has no hevy mapping: it must be resolved to a built-in or flagged unresolved.`);
    return;
  }
  if (!ix.plannableTypes.has(hevy.type)) {
    error('TYPE_NOT_PLANNABLE', `${entry.id} has the Hevy type ${String(hevy.type)}, which the planner cannot prescribe.`);
  }
  if (hevy.status === 'unresolved') {
    if (context.catalog !== null) {
      const hits = context.builtinsByTitle.get(normTitle(hevy.customTitle)) ?? [];
      if (hits.length === 1) {
        error('UNRESOLVED_HAS_BUILTIN', `${entry.id} is flagged unresolved, but the built-in ${hits[0]} has exactly its title "${hevy.customTitle}".`, { templateId: hits[0] });
      }
    }
    return;
  }
  if (hevy.status !== 'resolved') {
    error('HEVY_STATUS', `${entry.id} has the hevy status ${String(hevy.status)}; it must be resolved or unresolved.`);
    return;
  }
  const templateId = hevy.templateId;
  if (typeof templateId !== 'string' || templateId === '') {
    error('TEMPLATE_ID_MISSING', `${entry.id} is resolved but has no template id.`);
    return;
  }
  const firstUser = context.firstUser.get(templateId);
  if (firstUser !== entry.id) {
    error('TEMPLATE_REUSED', `${entry.id} maps to the template ${templateId}, which ${firstUser} already uses.`, { templateId, keptBy: firstUser });
  }
  checkAliases(entry, hevy, context, error, warn);
  const archived = ix.archivedBuiltins.has(templateId);
  if (archived) {
    error('ARCHIVED_TEMPLATE', `${entry.id} maps to the archived built-in ${templateId}; archived ids may only be aliases.`, { templateId });
  }
  let meta = snapshotMeta(hevy.snapshot);
  if (context.catalog !== null && !archived) {
    const template = context.catalogById.get(templateId);
    if (template === undefined) {
      const hits = context.builtinsByTitle.get(normTitle(hevy.title)) ?? [];
      if (hits.length === 1) {
        error('STALE_ID', `${entry.id}: the template ${templateId} is not in the catalog, and the built-in ${hits[0]} has exactly its title "${hevy.title}"; update templateId.`, { templateId, match: hits[0] });
      } else {
        error('ID_NOT_IN_CATALOG', `${entry.id}: the template ${templateId} is not in the catalog, and no single built-in has exactly its title "${hevy.title}".`, { templateId, matches: hits });
      }
      return;
    }
    meta = compareWithCatalog(entry, hevy, template, ix, context, error, warn);
  }
  crossCheck(entry, hevy, meta, ix, report, say);
}

function checkAliases(entry, hevy, context, error, warn) {
  for (const alias of Array.isArray(hevy.aliases) ? hevy.aliases : []) {
    if (context.firstUser.has(alias)) {
      error('ALIAS_IS_MAPPED', `${entry.id} lists the alias ${alias}, which is the template of ${context.firstUser.get(alias)}.`, { alias });
    }
    const others = (context.aliasListers.get(alias) ?? []).filter((id) => id !== entry.id);
    if (others.length > 0) {
      error('ALIAS_SHARED', `${entry.id} lists the alias ${alias}, which ${others.join(' and ')} also lists.`, { alias, entries: others });
    }
    if (context.library === null) continue;
    const record = context.libraryById.get(alias);
    if (record === undefined || record.is_custom === true) {
      error('ALIAS_NOT_BUILTIN', `${entry.id} lists the alias ${alias}, which is not a built-in of the web-library snapshot.`, { alias });
    } else if (record.is_archived !== true) {
      warn('ALIAS_ACTIVE', `${entry.id} lists the alias ${alias} ("${record.title}"), an active built-in: history under it counts as this entry.`, { alias });
    }
  }
}

function compareWithCatalog(entry, hevy, template, ix, context, error, warn) {
  const templateId = hevy.templateId;
  if (template.is_custom === true) {
    error('CUSTOM_TEMPLATE', `${entry.id} maps to ${templateId}, a custom template; shared data holds only built-in ids.`, { templateId });
  }
  if (context.libraryById.get(templateId)?.is_archived === true) {
    error('ARCHIVED_IN_LIBRARY', `${entry.id} maps to ${templateId}, which the web-library snapshot marks archived.`, { templateId });
  }
  const liveType = normType(template.type, ix);
  if (liveType !== hevy.type) {
    error('TYPE_DIFFERS', `${entry.id}: the template ${templateId} has the type ${String(liveType)}, not the stored ${String(hevy.type)}.`, { templateId, stored: hevy.type, live: liveType });
  }
  if (template.title !== hevy.title) {
    error('TITLE_DRIFT', `${entry.id}: the template ${templateId} is titled "${template.title}", not the stored "${hevy.title}"; keep the id and update the stored title.`, { templateId, stored: hevy.title, live: template.title });
  }
  const live = {
    equipment: template.equipment,
    primary: template.primary_muscle_group,
    secondary: Array.isArray(template.secondary_muscle_groups) ? template.secondary_muscle_groups : [],
  };
  const stored = snapshotMeta(hevy.snapshot);
  if (stored === null || !sameMeta(stored, live)) {
    warn('SNAPSHOT_CHANGED', `${entry.id}: Hevy's metadata for ${templateId} differs from the stored snapshot; re-verify, then update snapshot and verifiedAt.`, { templateId, stored: hevy.snapshot ?? null, live });
  }
  const unknown = [
    ...[live.primary, ...live.secondary].filter((group) => !ix.muscleGroups.has(group)).map((group) => `muscle group ${String(group)}`),
    ...(ix.hevyEquipment.has(live.equipment) ? [] : [`equipment ${String(live.equipment)}`]),
    ...(context.knownTypes.has(template.type) ? [] : [`type ${String(template.type)}`]),
  ];
  if (unknown.length > 0) {
    warn('UNKNOWN_HEVY_VALUE', `${entry.id}: the template ${templateId} uses a Hevy value the taxonomy does not know (${unknown.join(', ')}).`, { templateId, values: unknown });
  }
  return live;
}

function crossCheck(entry, hevy, meta, ix, report, say) {
  const reviewed = new Set((Array.isArray(hevy.reviewOk) ? hevy.reviewOk : []).map((r) => r?.check));
  if (meta === null) {
    say(report.errors, 'SNAPSHOT_MISSING', entry, `${entry.id} is resolved but has no Hevy metadata snapshot to cross-check.`);
    return;
  }
  if (!reviewed.has('muscles')) {
    if (OVERLAP_SKIPPED_GROUPS.has(meta.primary)) {
      say(report.info, 'OVERLAP_SKIPPED', entry, `${entry.id}: Hevy files ${hevy.templateId} under ${meta.primary}, so the muscle overlap check is skipped.`);
    } else {
      const primary = hevyGroups(entry.muscles?.primary, ix);
      const all = new Set([...primary, ...hevyGroups(entry.muscles?.secondary, ix)]);
      const hevyMuscles = new Set([meta.primary, ...meta.secondary]);
      if (![...primary].some((group) => hevyMuscles.has(group))) {
        say(report.errors, 'NO_MUSCLE_OVERLAP', entry, `${entry.id}: no primary muscle's Hevy group (${[...primary].join(', ') || 'none'}) is among Hevy's groups for ${hevy.templateId} (${[...hevyMuscles].join(', ')}); probably the wrong template, or acknowledge it with reviewOk.`, { templateId: hevy.templateId });
      } else if (!all.has(meta.primary)) {
        say(report.warnings, 'HEVY_PRIMARY_NOT_AMONG', entry, `${entry.id}: Hevy's primary group ${meta.primary} for ${hevy.templateId} is not among the entry's muscles.`, { templateId: hevy.templateId });
      }
    }
  }
  if (!reviewed.has('equipment')) {
    const cls = ix.classes.get(entry.equipment?.class);
    if (cls !== undefined && !(Array.isArray(cls.hevyAccepted) && cls.hevyAccepted.includes(meta.equipment))) {
      say(report.warnings, 'EQUIPMENT_NOT_ACCEPTED', entry, `${entry.id}: Hevy files ${hevy.templateId} as ${meta.equipment}, which the class ${cls.id} does not accept.`, { templateId: hevy.templateId });
    }
  }
}

function snapshotMeta(snapshot) {
  if (snapshot === null || typeof snapshot !== 'object' || Array.isArray(snapshot)) return null;
  return {
    equipment: snapshot.equipment,
    primary: snapshot.primary,
    secondary: Array.isArray(snapshot.secondary) ? snapshot.secondary : [],
  };
}

function sameMeta(a, b) {
  const setA = new Set(a.secondary);
  const setB = new Set(b.secondary);
  return a.equipment === b.equipment && a.primary === b.primary && setA.size === setB.size && [...setA].every((x) => setB.has(x));
}

function hevyGroups(muscles, ix) {
  return new Set((Array.isArray(muscles) ? muscles : []).map((id) => ix.muscles.get(id)?.hevyGroup).filter((g) => typeof g === 'string'));
}

function templatesOf(catalog) {
  if (catalog === null || catalog === undefined) return null;
  if (Array.isArray(catalog)) return catalog;
  if (Array.isArray(catalog.templates)) return catalog.templates;
  throw new TypeError('mappingCheck: the catalog must be {fetchedAt, templates} or an array of templates');
}

function libraryOf(library) {
  if (library === null || library === undefined) return null;
  if (Array.isArray(library)) return library;
  if (Array.isArray(library.entries)) return library.entries;
  throw new TypeError('mappingCheck: the library must be an array of snapshot entries or {entries}');
}
