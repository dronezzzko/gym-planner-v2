// Client tests for syncCatalog of engine/catalog/ (DESIGN.md 4.5, 6d `catalog.json`, 7.1, 7.2, 7.3 "catalog age";
// taxonomy-and-mapping.md T4 and 4.3; DECISIONS D-015; REQUIREMENTS R-04-027, R-04-032, R-05-073 to R-05-077).
// Expected values come from the recorded fixtures of test/fixtures/hevy/user-kg/ and the design, never from running
// the implementation.
//
// Two drivers. (1) A recorded-fixture client: an object with HevyClient.listAll (DESIGN.md 4.3) that serves the
// `user-kg` template pages, and fails any other method, so these tests pin syncCatalog's own contract without
// depending on the client package. (2) The real client (engine/hevy/client.mjs, package S4-03) against the local fake
// of the Hevy API (test/fake-hevy/), which records every request; those tests fail, rather than skip, while the
// client module is missing.
//
// Readings where the design is silent, each derived from it: the cache lives at `<cache>/hevy/catalog.json` (DESIGN.md
// 3); "older than maxAgeDays" is strict, so a cache exactly that old is reused; `fetchedAt` is the ISO instant of
// `nowMs`; a failed sync (CATALOG_EMPTY or a client error) leaves the previous cache byte for byte, and writes no cache
// when there was none; a cache that cannot be parsed is rebuilt rather than reported, since syncCatalog documents no
// cache error and DESIGN.md 6d makes the caches rebuildable.
//
// A list the deadline or the request budget stopped before its last page (`listAll` returns `complete: false`, DESIGN.md
// 4.3, 7.3) is never cached, even when the pages read hold built-ins: the entries on the unread pages would otherwise
// resolve `not_found` until the next refresh. The sync fails with READ_BUDGET_WAIT, exit 4 ("nothing written", 5.1),
// whose `details` carry the client's `waitSec` (0 when the deadline stopped it, the case DESIGN.md 4.3 names; a
// `listAll` result without `waitSec` is that case), the list's resource name and a reason ("deadline" for no wait; the
// client's list result does not say whether a wait came from the request window or a 429, so either is accepted), so the
// skill re-runs the command (7.3).

import { before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';

import { makeTempState, REPO_ROOT } from '../helpers/temp-state.mjs';
import { startFakeHevy } from '../fake-hevy/server.mjs';
import { statePaths } from '../../engine/util/fsx.mjs';
import { EngineError } from '../../engine/util/errors.mjs';

const CATALOG_MODULES = ['sync', 'resolve', 'links', 'search'];

async function catalogExport(name, first) {
  const problems = [];
  for (const file of [first, ...CATALOG_MODULES.filter((m) => m !== first)]) {
    try {
      const mod = await import(`../../engine/catalog/${file}.mjs`);
      if (typeof mod[name] === 'function') return mod[name];
      problems.push(`${file}.mjs does not export ${name}`);
    } catch (error) {
      problems.push(`${file}.mjs: ${error.message}`);
    }
  }
  throw new Error(`no engine/catalog module exports ${name}: ${problems.join('; ')}`);
}

const syncCatalog = await catalogExport('syncCatalog', 'sync');
const resolveEntries = await catalogExport('resolveEntries', 'resolve');

const DAY_MS = 86_400_000;
const T0 = Date.parse('2026-11-17T10:00:00.000Z');
const CATALOG_FILE = '.cache/hevy/catalog.json';
const TEMPLATE_KEYS = ['equipment', 'id', 'is_custom', 'primary_muscle_group', 'secondary_muscle_groups', 'thumbnail_url', 'title', 'type'];

const FIXTURE_DIR = path.join(REPO_ROOT, 'test', 'fixtures', 'hevy', 'user-kg');
const fixturePage = (file) => JSON.parse(readFileSync(path.join(FIXTURE_DIR, file), 'utf8')).response.body.exercise_templates;
const PAGE_ONE_TEMPLATES = Object.freeze(fixturePage('exercise-templates-page-1.json'));
const FIXTURE_TEMPLATES = Object.freeze([...PAGE_ONE_TEMPLATES, ...fixturePage('exercise-templates-page-2.json')]);
const FIXTURE_IDS = FIXTURE_TEMPLATES.map((x) => x.id).sort();
const CUSTOM_IDS = ['b58f93c5-e752-4fa3-bb84-89e5dc516822', 'bfda897f-3734-4a6b-838e-d7128c2388de'];
const fixtureTemplates = () => structuredClone(FIXTURE_TEMPLATES);
const customOnly = () => fixtureTemplates().filter((x) => x.is_custom);

// ---------------------------------------------------------------------------------------------------------------
// The recorded-fixture client: HevyClient.listAll over scripted responses (pages of 100, as for templates, 7.2). A step
// with `stopped` ends the list early: `templates` are the pages read before the stop, and `stopped` is merged into the
// `{complete: false, nextPage}` result (`{}` is DESIGN.md 4.3's shape, `{waitSec}` adds the client's wait).

function stubClient(script) {
  const steps = [...script];
  const calls = [];
  const target = {
    async listAll(resource, opts = {}) {
      calls.push({ method: 'listAll', resource });
      const step = steps.shift() ?? { error: new Error('the recorded-fixture client was asked for more lists than the test expects') };
      if (step.error) throw step.error;
      if (resource !== 'exercise_templates') throw new Error(`unexpected list ${resource}`);
      const items = structuredClone(step.templates);
      const pagesRead = Math.ceil(items.length / 100);
      const pageCount = step.stopped ? pagesRead + 1 : pagesRead;
      for (let page = 1; page <= pagesRead; page += 1) {
        opts?.onPage?.(structuredClone(items.slice((page - 1) * 100, page * 100)), page, pageCount);
      }
      if (step.stopped) return { items, complete: false, nextPage: pagesRead + 1, ...step.stopped };
      return { items, complete: true, nextPage: null };
    },
  };
  const client = new Proxy(target, {
    get(obj, prop) {
      if (typeof prop === 'symbol' || prop in obj || prop === 'then' || prop === 'toJSON') return obj[prop];
      return () => {
        calls.push({ method: String(prop) });
        throw new Error(`syncCatalog called client.${String(prop)}; a catalog sync only lists the templates`);
      };
    },
  });
  return { client, calls };
}

const LIST_CALL = { method: 'listAll', resource: 'exercise_templates' };

function withState(t) {
  const state = makeTempState({ label: 'catalog-sync' });
  t.after(() => state.cleanup());
  return { state, paths: statePaths(state.env) };
}

function byId(templates) {
  assert.ok(Array.isArray(templates), 'templates is a list');
  return Object.fromEntries(templates.map((x) => [x.id, x]));
}

function idsOf(catalog) {
  return catalog.templates.map((x) => x.id).sort();
}

function assertSameTemplate(actual, source, label) {
  assert.ok(actual, `${label} is in the catalog`);
  for (const key of TEMPLATE_KEYS) assert.deepEqual(actual[key], source[key], `${label}.${key}`);
  const extra = Object.keys(actual).filter((k) => !TEMPLATE_KEYS.includes(k) && k !== 'rawType' && actual[k] !== undefined);
  assert.deepEqual(extra, [], `${label} carries only the documented fields`);
  assert.equal(actual.rawType ?? null, null, `${label} has no rawType (its type is already a read-side name)`);
}

function sameInstant(iso, ms, label = 'fetchedAt') {
  assert.equal(typeof iso, 'string', `${label} is an ISO string`);
  assert.equal(Date.parse(iso), ms, `${label} is ${new Date(ms).toISOString()}`);
}

async function seed(paths, nowMs = T0, templates = fixtureTemplates()) {
  const { client } = stubClient([{ templates }]);
  return syncCatalog(client, paths, { nowMs, maxAgeDays: 7 });
}

function expectListStopped(waitSec, secret = null) {
  return (error) => {
    assert.ok(error instanceof EngineError, `an EngineError, got ${error?.name}: ${error?.message}`);
    assert.equal(error.code, 'READ_BUDGET_WAIT');
    assert.equal(error.exit, 4);
    assert.equal(error.details?.waitSec, waitSec, 'details.waitSec');
    assert.equal(error.details?.resource, 'exercise_templates', 'details.resource');
    if (waitSec === 0) assert.equal(error.details?.reason, 'deadline', 'details.reason');
    else assert.ok(['window', 'rate-limited'].includes(error.details?.reason), `details.reason ${error.details?.reason}`);
    assert.match(error.message, /again/i, 'the message tells the user to run the command again');
    if (secret !== null) {
      const text = `${error.message} ${JSON.stringify(error.details ?? null)} ${error.stack ?? ''}`;
      assert.ok(!text.includes(secret), 'the key never appears in the error');
    }
    return true;
  };
}

// ---------------------------------------------------------------------------------------------------------------
// A toy taxonomy and database for the resolution check (taxonomy-and-mapping.md 4.1 hevy block, verbatim).

const PLANNABLE = ['weight_reps', 'reps_only', 'bodyweight_weighted', 'bodyweight_assisted', 'duration', 'short_distance_weight', 'weight_duration'];
const TAXONOMY = (() => {
  const raw = {
    schemaVersion: 1,
    taxonomyVersion: '1.0.0',
    muscles: [],
    patterns: [],
    equipmentClasses: [],
    items: [],
    hevy: {
      muscleGroups: [
        'abdominals', 'shoulders', 'biceps', 'triceps', 'forearms', 'quadriceps', 'hamstrings', 'calves', 'glutes',
        'abductors', 'adductors', 'lats', 'upper_back', 'traps', 'lower_back', 'chest', 'cardio', 'neck', 'full_body', 'other',
      ],
      equipment: ['none', 'barbell', 'dumbbell', 'kettlebell', 'machine', 'plate', 'resistance_band', 'suspension', 'other'],
      typeAliases: { bodyweight_reps: 'bodyweight_weighted', bodyweight_assisted_reps: 'bodyweight_assisted' },
      plannableTypes: [...PLANNABLE],
      fallback: {
        shoulders: '@delts_unspecified', lower_back: 'erectors', abdominals: 'abs', quadriceps: 'quads',
        cardio: '@excluded', full_body: '@unattributed', other: '@unattributed',
      },
      equipmentToItem: {
        barbell: 'barbell', dumbbell: 'dumbbells', kettlebell: 'kettlebells', resistance_band: 'resistance_bands',
        suspension: 'suspension_trainer', plate: 'weight_plates', machine: '@machine', none: null, other: null,
      },
      nonTrainingTemplates: ['79EF4E4F'],
      archivedBuiltins: ['4377A52A', '50C613D9', '7757171F', 'F2FCE72D'],
      titleMatch: { normalize: 'NFC', trim: true, caseSensitive: true },
    },
  };
  return { ...raw, muscle: () => null, pattern: () => null, item: () => null };
})();

function toyEntry(id, hevy) {
  return {
    id, name: id, status: 'active', hevy, muscles: { primary: ['chest'], secondary: [], emphasis: [] },
    movementPattern: 'push_horizontal', unilateral: false, liftFamily: null,
    equipment: { class: 'machine', requires: [['floor']], loadClass: null }, skill: 'low',
    joints: { shoulder: 0, elbow: 0, wrist: 0, neck: 0, lower_back: 0, hip: 0, knee: 0, ankle: 0 },
  };
}
const resolvedEntry = (id, templateId, title, type) => toyEntry(id, {
  status: 'resolved', templateId, title, type, verifiedAt: '2026-11-20',
  snapshot: { equipment: 'none', primary: 'other', secondary: [] }, aliases: [], reviewOk: [],
});
const unresolvedEntry = (id, customTitle, type) => toyEntry(id, { status: 'unresolved', customTitle, type, reason: 'no built-in' });

function makeDb(entries) {
  const sorted = [...entries].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return {
    version: '0.9.0-toy', hash: 'sha256:toy', taxonomyVersion: '1.0.0',
    entries: new Map(sorted.map((e) => [e.id, e])),
    byTemplate: new Map(sorted.filter((e) => e.hevy.status === 'resolved').map((e) => [e.hevy.templateId, e.id])),
    slices: [],
  };
}

const record = (value) => (value instanceof Map ? Object.fromEntries(value) : value);

// ---------------------------------------------------------------------------------------------------------------

describe('syncCatalog: the first sync (DESIGN.md 4.5, 6d)', () => {
  test('reads the template list once and returns every template with refreshed: true', async (t) => {
    const { paths } = withState(t);
    const { client, calls } = stubClient([{ templates: fixtureTemplates() }]);
    const result = await syncCatalog(client, paths, { nowMs: T0, maxAgeDays: 7 });
    assert.equal(result.refreshed, true);
    assert.deepEqual(calls, [LIST_CALL]);
    assert.deepEqual(idsOf(result.catalog), FIXTURE_IDS);
    sameInstant(result.catalog.fetchedAt, T0);
  });

  test('caches the list at .cache/hevy/catalog.json in the catalog/1 shape, and writes no other file', async (t) => {
    const { state, paths } = withState(t);
    await seed(paths);
    assert.deepEqual(state.listFiles(), [CATALOG_FILE]);
    const file = state.readJson(CATALOG_FILE);
    assert.equal(file.schema, 'catalog/1');
    sameInstant(file.fetchedAt, T0);
    assert.deepEqual(file.templates.map((x) => x.id).sort(), FIXTURE_IDS);
  });

  test('every template keeps the eight read-side fields with Hevy\'s values, in memory and on disk (R-04-032)', async (t) => {
    const { state, paths } = withState(t);
    const { catalog } = await seed(paths);
    const memory = byId(catalog.templates);
    const disk = byId(state.readJson(CATALOG_FILE).templates);
    for (const source of FIXTURE_TEMPLATES) {
      assertSameTemplate(memory[source.id], source, `${source.id} in the returned catalog`);
      assert.deepEqual(disk[source.id], source, `${source.id} in catalog.json`);
    }
  });

  test('custom templates are synced along with the built-ins (R-05-074)', async (t) => {
    const { paths } = withState(t);
    const { catalog } = await seed(paths);
    const customs = catalog.templates.filter((x) => x.is_custom === true).map((x) => x.id).sort();
    assert.deepEqual(customs, CUSTOM_IDS);
    assert.equal(catalog.templates.filter((x) => x.is_custom === false).length, 41);
  });

  test('create-side type names are stored by their read-side names, with rawType kept only where it differed (D-015)', async (t) => {
    const { state, paths } = withState(t);
    const templates = fixtureTemplates();
    byId(templates)['729237D1'].type = 'bodyweight_reps';
    byId(templates)['2C37EC5E'].type = 'bodyweight_assisted_reps';
    const { catalog } = await seed(paths, T0, templates);
    const memory = byId(catalog.templates);
    assert.equal(memory['729237D1'].type, 'bodyweight_weighted');
    assert.equal(memory['2C37EC5E'].type, 'bodyweight_assisted');
    const disk = byId(state.readJson(CATALOG_FILE).templates);
    assert.equal(disk['729237D1'].type, 'bodyweight_weighted');
    assert.equal(disk['729237D1'].rawType, 'bodyweight_reps');
    assert.equal(disk['2C37EC5E'].type, 'bodyweight_assisted');
    assert.equal(disk['2C37EC5E'].rawType, 'bodyweight_assisted_reps');
    for (const [id, t2] of Object.entries(disk)) {
      if (id === '729237D1' || id === '2C37EC5E') continue;
      assert.equal(Object.hasOwn(t2, 'rawType'), false, `${id} keeps no rawType`);
    }
  });

  test('fields outside the eight read-side fields are not cached', async (t) => {
    const { state, paths } = withState(t);
    const templates = fixtureTemplates().map((x) => ({ ...x, is_archived: false, priority: 3 }));
    await seed(paths, T0, templates);
    for (const cached of state.readJson(CATALOG_FILE).templates) {
      assert.deepEqual(Object.keys(cached).sort(), TEMPLATE_KEYS, `${cached.id} keys`);
    }
  });

  test('unknown type, muscle and equipment values and missing optional fields never fail the sync (R-04-032, R-05-077)', async (t) => {
    const { paths } = withState(t);
    const templates = [
      ...fixtureTemplates(),
      {
        id: 'ODD00001', title: 'Odd Thing', type: 'mystery_type', primary_muscle_group: 'tentacles',
        secondary_muscle_groups: ['wings'], equipment: 'hoverboard', is_custom: false, thumbnail_url: null,
      },
      { id: 'BARE0001', title: 'Bare Template', type: 'weight_reps', primary_muscle_group: 'chest', is_custom: false },
      {
        id: 'c0ffee00-5c5c-4000-8000-000000000001', title: 'Null Lists', type: 'reps_only', primary_muscle_group: 'other',
        secondary_muscle_groups: null, equipment: null, is_custom: true, thumbnail_url: null,
      },
    ];
    const result = await seed(paths, T0, templates);
    assert.equal(result.refreshed, true);
    const memory = byId(result.catalog.templates);
    assert.equal(memory.ODD00001?.title, 'Odd Thing');
    assert.equal(memory.BARE0001?.title, 'Bare Template');
    assert.equal(memory['c0ffee00-5c5c-4000-8000-000000000001']?.title, 'Null Lists');
    assert.equal(result.catalog.templates.length, FIXTURE_TEMPLATES.length + 3);
  });
});

describe('syncCatalog: cache age, maxAgeDays and force (DESIGN.md 4.5, 7.3 "catalog age"; R-05-075)', () => {
  test('a cache younger than maxAgeDays is returned without a request', async (t) => {
    const { state, paths } = withState(t);
    const first = await seed(paths);
    const bytes = state.readText(CATALOG_FILE);
    const { client, calls } = stubClient([]);
    const second = await syncCatalog(client, paths, { nowMs: T0 + 3 * DAY_MS, maxAgeDays: 7 });
    assert.equal(second.refreshed, false);
    assert.deepEqual(calls, []);
    sameInstant(second.catalog.fetchedAt, T0);
    assert.deepEqual(idsOf(second.catalog), idsOf(first.catalog));
    const cached = byId(second.catalog.templates);
    for (const source of FIXTURE_TEMPLATES) assertSameTemplate(cached[source.id], source, `${source.id} from the cache`);
    assert.equal(state.readText(CATALOG_FILE), bytes);
  });

  test('a cache exactly maxAgeDays old is not older than maxAgeDays and is reused', async (t) => {
    const { paths } = withState(t);
    await seed(paths);
    const { client, calls } = stubClient([]);
    const result = await syncCatalog(client, paths, { nowMs: T0 + 7 * DAY_MS, maxAgeDays: 7 });
    assert.equal(result.refreshed, false);
    assert.deepEqual(calls, []);
  });

  test('a cache older than maxAgeDays is refreshed with the new list and the new fetch time', async (t) => {
    const { state, paths } = withState(t);
    await seed(paths);
    const changed = fixtureTemplates();
    byId(changed)['422B08F1'].title = 'Lateral Raise (Dumbbells)';
    changed.push({
      id: 'NEW00001', title: 'New Built-in Lift', type: 'weight_reps', primary_muscle_group: 'chest',
      secondary_muscle_groups: [], equipment: 'machine', is_custom: false, thumbnail_url: null,
    });
    const { client, calls } = stubClient([{ templates: changed }]);
    const later = T0 + 8 * DAY_MS;
    const result = await syncCatalog(client, paths, { nowMs: later, maxAgeDays: 7 });
    assert.equal(result.refreshed, true);
    assert.deepEqual(calls, [LIST_CALL]);
    sameInstant(result.catalog.fetchedAt, later);
    assert.equal(byId(result.catalog.templates)['422B08F1'].title, 'Lateral Raise (Dumbbells)');
    assert.equal(byId(result.catalog.templates).NEW00001.title, 'New Built-in Lift');
    const disk = state.readJson(CATALOG_FILE);
    sameInstant(disk.fetchedAt, later, 'catalog.json fetchedAt');
    assert.equal(byId(disk.templates).NEW00001.title, 'New Built-in Lift');
  });

  test('maxAgeDays is the caller\'s: 1 day refreshes a 2-day-old cache, 30 days keeps an 8-day-old one', async (t) => {
    const short = withState(t);
    await seed(short.paths);
    const refresher = stubClient([{ templates: fixtureTemplates() }]);
    const refreshed = await syncCatalog(refresher.client, short.paths, { nowMs: T0 + 2 * DAY_MS, maxAgeDays: 1 });
    assert.equal(refreshed.refreshed, true);
    assert.deepEqual(refresher.calls, [LIST_CALL]);

    const long = withState(t);
    await seed(long.paths);
    const idle = stubClient([]);
    const kept = await syncCatalog(idle.client, long.paths, { nowMs: T0 + 8 * DAY_MS, maxAgeDays: 30 });
    assert.equal(kept.refreshed, false);
    assert.deepEqual(idle.calls, []);
  });

  test('force refreshes a cache that is still fresh', async (t) => {
    const { state, paths } = withState(t);
    await seed(paths);
    const { client, calls } = stubClient([{ templates: fixtureTemplates() }]);
    const soon = T0 + 3_600_000;
    const result = await syncCatalog(client, paths, { nowMs: soon, maxAgeDays: 7, force: true });
    assert.equal(result.refreshed, true);
    assert.deepEqual(calls, [LIST_CALL]);
    sameInstant(state.readJson(CATALOG_FILE).fetchedAt, soon, 'catalog.json fetchedAt');
  });

  test('a cache written in the documented catalog/1 shape is read back as the catalog', async (t) => {
    const { state, paths } = withState(t);
    const lateral = byId(fixtureTemplates())['422B08F1'];
    const weighted = { ...byId(fixtureTemplates())['729237D1'], type: 'bodyweight_weighted', rawType: 'bodyweight_reps' };
    state.writeFile(CATALOG_FILE, { schema: 'catalog/1', fetchedAt: '2026-11-20T08:00:00.000Z', templates: [lateral, weighted] });
    const { client, calls } = stubClient([]);
    const result = await syncCatalog(client, paths, { nowMs: Date.parse('2026-11-24T10:00:00.000Z'), maxAgeDays: 7 });
    assert.equal(result.refreshed, false);
    assert.deepEqual(calls, []);
    sameInstant(result.catalog.fetchedAt, Date.parse('2026-11-20T08:00:00.000Z'));
    const memory = byId(result.catalog.templates);
    assert.deepEqual(Object.keys(memory).sort(), ['422B08F1', '729237D1']);
    for (const key of TEMPLATE_KEYS) assert.deepEqual(memory['422B08F1'][key], lateral[key], `422B08F1.${key}`);
    assert.equal(memory['729237D1'].type, 'bodyweight_weighted');
  });

  test('a cache that cannot be parsed is rebuilt from Hevy rather than failing', async (t) => {
    const { state, paths } = withState(t);
    state.writeFile(CATALOG_FILE, '{"schema": "catalog/1", "fetchedAt": ');
    const { client, calls } = stubClient([{ templates: fixtureTemplates() }]);
    const result = await syncCatalog(client, paths, { nowMs: T0, maxAgeDays: 7 });
    assert.equal(result.refreshed, true);
    assert.deepEqual(calls, [LIST_CALL]);
    assert.deepEqual(state.readJson(CATALOG_FILE).templates.map((x) => x.id).sort(), FIXTURE_IDS);
  });
});

describe('syncCatalog: failures (DESIGN.md 4.5 "Throws")', () => {
  const CATALOG_EMPTY = { name: 'EngineError', code: 'CATALOG_EMPTY', exit: 3 };

  test('CATALOG_EMPTY: an empty template list is refused and nothing is cached', async (t) => {
    const { state, paths } = withState(t);
    const { client } = stubClient([{ templates: [] }]);
    await assert.rejects(syncCatalog(client, paths, { nowMs: T0, maxAgeDays: 7 }), CATALOG_EMPTY);
    assert.equal(state.exists(CATALOG_FILE), false);
  });

  test('CATALOG_EMPTY: a list of custom templates only has no built-ins', async (t) => {
    const { state, paths } = withState(t);
    const { client } = stubClient([{ templates: customOnly() }]);
    await assert.rejects(syncCatalog(client, paths, { nowMs: T0, maxAgeDays: 7 }), CATALOG_EMPTY);
    assert.equal(state.exists(CATALOG_FILE), false);
  });

  test('CATALOG_EMPTY on a refresh keeps the previous cache byte for byte', async (t) => {
    const { state, paths } = withState(t);
    await seed(paths);
    const bytes = state.readText(CATALOG_FILE);
    const { client } = stubClient([{ templates: customOnly() }]);
    await assert.rejects(syncCatalog(client, paths, { nowMs: T0 + 3_600_000, maxAgeDays: 7, force: true }), CATALOG_EMPTY);
    assert.equal(state.readText(CATALOG_FILE), bytes);
  });

  test('a client error passes through with its code and exit; the stale cache stays as it was', async (t) => {
    const { state, paths } = withState(t);
    await seed(paths);
    const bytes = state.readText(CATALOG_FILE);
    const error = new EngineError('HEVY_UNREACHABLE', 'Hevy could not be reached (offline or blocked).', {
      method: 'GET', path: '/v1/exercise_templates', status: null, localOnlyAvailable: true,
    });
    const { client } = stubClient([{ error }]);
    await assert.rejects(syncCatalog(client, paths, { nowMs: T0 + 8 * DAY_MS, maxAgeDays: 7 }), {
      name: 'EngineError', code: 'HEVY_UNREACHABLE', exit: 4,
    });
    assert.equal(state.readText(CATALOG_FILE), bytes);
  });

  test('a client error on the first sync writes no cache', async (t) => {
    const { state, paths } = withState(t);
    const error = new EngineError('HEVY_KEY_INVALID', 'Hevy rejected the API key: it is wrong or was revoked.', {
      method: 'GET', path: '/v1/exercise_templates', status: 401, localOnlyAvailable: true,
    });
    const { client } = stubClient([{ error }]);
    await assert.rejects(syncCatalog(client, paths, { nowMs: T0, maxAgeDays: 7 }), { code: 'HEVY_KEY_INVALID', exit: 4 });
    assert.equal(state.exists(CATALOG_FILE), false);
  });

  test('a fresh cache is served without touching a client that would fail', async (t) => {
    const { paths } = withState(t);
    await seed(paths);
    const { client, calls } = stubClient([{ error: new EngineError('HEVY_UNREACHABLE', 'Hevy could not be reached.') }]);
    const result = await syncCatalog(client, paths, { nowMs: T0 + DAY_MS, maxAgeDays: 7 });
    assert.equal(result.refreshed, false);
    assert.deepEqual(calls, []);
  });
});

describe('syncCatalog: a list stopped before its last page is never cached (DESIGN.md 4.3 `complete: false`, 5.1, 7.3)', () => {
  const pageOne = () => structuredClone(PAGE_ONE_TEMPLATES);

  test('first sync stopped by the deadline (no waitSec): READ_BUDGET_WAIT, waitSec 0, and nothing is written although page 1 holds built-ins', async (t) => {
    const { state, paths } = withState(t);
    assert.ok(PAGE_ONE_TEMPLATES.some((x) => x.is_custom === false), 'the pages read hold built-ins');
    const { client, calls } = stubClient([{ templates: pageOne(), stopped: {} }]);
    await assert.rejects(syncCatalog(client, paths, { nowMs: T0, maxAgeDays: 7 }), expectListStopped(0));
    assert.deepEqual(calls, [LIST_CALL]);
    assert.deepEqual(state.listFiles(), []);
  });

  test('first sync stopped before any page was read: READ_BUDGET_WAIT, not CATALOG_EMPTY, and nothing is written', async (t) => {
    const { state, paths } = withState(t);
    const { client } = stubClient([{ templates: [], stopped: { waitSec: 0 } }]);
    await assert.rejects(syncCatalog(client, paths, { nowMs: T0, maxAgeDays: 7 }), expectListStopped(0));
    assert.deepEqual(state.listFiles(), []);
  });

  test('first sync stopped to wait for the request budget: READ_BUDGET_WAIT carries the 200-second wait, and nothing is written', async (t) => {
    const { state, paths } = withState(t);
    const { client, calls } = stubClient([{ templates: pageOne(), stopped: { waitSec: 200 } }]);
    await assert.rejects(syncCatalog(client, paths, { nowMs: T0, maxAgeDays: 7 }), expectListStopped(200));
    assert.deepEqual(calls, [LIST_CALL]);
    assert.deepEqual(state.listFiles(), []);
  });

  test('a refresh of a stale cache stopped by the deadline keeps the previous cache byte for byte', async (t) => {
    const { state, paths } = withState(t);
    await seed(paths);
    const before = state.fileHashes();
    const { client, calls } = stubClient([{ templates: pageOne(), stopped: { waitSec: 0 } }]);
    await assert.rejects(syncCatalog(client, paths, { nowMs: T0 + 8 * DAY_MS, maxAgeDays: 7 }), expectListStopped(0));
    assert.deepEqual(calls, [LIST_CALL]);
    assert.deepEqual(state.fileHashes(), before);
  });

  test('a forced refresh stopped to wait for the request budget keeps the previous cache byte for byte', async (t) => {
    const { state, paths } = withState(t);
    await seed(paths);
    const before = state.fileHashes();
    const { client } = stubClient([{ templates: pageOne(), stopped: { waitSec: 200 } }]);
    await assert.rejects(
      syncCatalog(client, paths, { nowMs: T0 + 3_600_000, maxAgeDays: 7, force: true }),
      expectListStopped(200),
    );
    assert.deepEqual(state.fileHashes(), before);
  });
});

describe('syncCatalog feeds resolveEntries (taxonomy-and-mapping.md T4; R-05-073, R-05-074, R-05-076, R-05-077)', () => {
  test('built-ins resolve by id, a custom template by its exact title; missing and floors-typed entries are unavailable', async (t) => {
    const { paths } = withState(t);
    const { catalog } = await seed(paths);
    const db = makeDb([
      resolvedEntry('bench_press_barbell', '79D0BB3A', 'Bench Press (Barbell)', 'weight_reps'),
      resolvedEntry('walking_lunge', '32HKJ34K', 'Walking Lunge', 'reps_only'),
      unresolvedEntry('incline_y_raise', 'Incline Cable Y Raise', 'weight_reps'),
      unresolvedEntry('adductor_side_plank', 'Adductor Side Plank', 'duration'),
      resolvedEntry('stair_machine_floors', '4377A52B', 'Stair Machine (Floors)', 'duration'),
    ]);
    const res = resolveEntries(db, catalog, { entries: {}, aliases: {}, overrides: {} }, TAXONOMY);
    const entries = record(res.entries);
    assert.equal(entries.bench_press_barbell.status, 'available');
    assert.equal(entries.bench_press_barbell.via, 'id');
    assert.equal(entries.walking_lunge.status, 'available');
    assert.equal(entries.incline_y_raise.status, 'available');
    assert.equal(entries.incline_y_raise.via, 'title_custom');
    assert.equal(entries.incline_y_raise.templateId, CUSTOM_IDS[0]);
    assert.equal(entries.adductor_side_plank.status, 'unavailable');
    assert.equal(entries.adductor_side_plank.reason, 'not_found');
    assert.equal(entries.stair_machine_floors.status, 'unavailable');
    assert.equal(entries.stair_machine_floors.reason, 'type_changed');
    assert.equal(record(res.templateToEntry)[CUSTOM_IDS[0]], 'incline_y_raise');
    assert.equal(res.catalogFetchedAt, catalog.fetchedAt);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// The real client against the local fake. The fake records every request; it never reaches Hevy (BUILD-RULES 1).

describe('syncCatalog through the Hevy client and the local fake (DESIGN.md 4.3, 7.1, 7.2, 12.1)', () => {
  let createHevyClient = null;

  before(async () => {
    let mod;
    try {
      mod = await import('../../engine/hevy/client.mjs');
    } catch (error) {
      throw new Error(`engine/hevy/client.mjs (package S4-03) could not be loaded, so syncCatalog cannot be driven through the real client: ${error.message}`);
    }
    assert.equal(typeof mod.createHevyClient, 'function', 'engine/hevy/client.mjs exports createHevyClient');
    createHevyClient = mod.createHevyClient;
  });

  function clientFor(fake, extra = {}) {
    let clock = T0;
    return createHevyClient({
      key: fake.key,
      baseUrl: fake.url,
      testMode: true,
      sleep: async (ms) => {
        clock += ms;
      },
      now: () => clock,
      ...extra,
    });
  }

  async function withFake(t, clientOptions = {}) {
    const { state, paths } = withState(t);
    const fake = await startFakeHevy({ seed: 'user-kg' });
    t.after(() => fake.close());
    return { state, paths, fake, client: clientFor(fake, clientOptions) };
  }

  function syntheticBuiltIns(count) {
    return Array.from({ length: count }, (_, i) => ({
      id: `SYN${String(i).padStart(5, '0')}`, title: `Synthetic Lift ${String(i).padStart(3, '0')}`, type: 'weight_reps',
      primary_muscle_group: 'chest', secondary_muscle_groups: [], equipment: 'barbell', is_custom: false, thumbnail_url: null,
    }));
  }

  function injectPage(fake, page, pageCount, templates) {
    fake.control.inject({
      method: 'GET', path: '/v1/exercise_templates',
      outcome: { status: 200, body: { page, page_count: pageCount, exercise_templates: templates } },
    });
  }

  function assertTemplateReadsOnly(requests) {
    assert.ok(requests.length >= 1, 'at least one request was sent');
    for (const r of requests) {
      assert.equal(r.method, 'GET', `${r.method} ${r.path}`);
      assert.equal(r.path, '/v1/exercise_templates');
      const size = Number(r.query.pageSize);
      assert.ok(Number.isInteger(size) && size >= 1 && size <= 100, `pageSize ${r.query.pageSize} is 1 to 100`);
      assert.equal(r.apiKey, 'present');
    }
  }

  test('every template is read with GET /v1/exercise_templates at pageSize 100 or less, and nothing else (R-04-027)', async (t) => {
    const { fake, client, paths } = await withFake(t);
    const result = await syncCatalog(client, paths, { nowMs: T0, maxAgeDays: 7 });
    assert.equal(result.refreshed, true);
    assert.deepEqual(idsOf(result.catalog), FIXTURE_IDS);
    const memory = byId(result.catalog.templates);
    for (const source of FIXTURE_TEMPLATES) assertSameTemplate(memory[source.id], source, source.id);
    assertTemplateReadsOnly(fake.requests);
  });

  test('a second sync within maxAgeDays sends no request at all (R-05-075)', async (t) => {
    const { fake, client, paths } = await withFake(t);
    await syncCatalog(client, paths, { nowMs: T0, maxAgeDays: 7 });
    fake.requests.length = 0;
    const second = await syncCatalog(client, paths, { nowMs: T0 + 2 * DAY_MS, maxAgeDays: 7 });
    assert.equal(second.refreshed, false);
    assert.deepEqual(fake.requests, []);
  });

  test('force reads the list again', async (t) => {
    const { fake, client, paths } = await withFake(t);
    await syncCatalog(client, paths, { nowMs: T0, maxAgeDays: 7 });
    fake.requests.length = 0;
    const again = await syncCatalog(client, paths, { nowMs: T0 + 60_000, maxAgeDays: 7, force: true });
    assert.equal(again.refreshed, true);
    assertTemplateReadsOnly(fake.requests);
  });

  test('a list longer than one page of 100 is collected in full (R-04-027)', async (t) => {
    const { fake, client, paths } = await withFake(t);
    const many = syntheticBuiltIns(150);
    injectPage(fake, 1, 2, many.slice(0, 100));
    injectPage(fake, 2, 2, many.slice(100));
    const result = await syncCatalog(client, paths, { nowMs: T0, maxAgeDays: 7 });
    assert.deepEqual(idsOf(result.catalog), many.map((x) => x.id).sort());
    assertTemplateReadsOnly(fake.requests);
  });

  test('a deadline between page 1 and page 2 stops the first sync after one request with nothing cached; the next run reads the whole list', async (t) => {
    const { state, fake, client, paths } = await withFake(t, { deadlineMs: 100 });
    const many = syntheticBuiltIns(150);
    injectPage(fake, 1, 2, many.slice(0, 100));
    injectPage(fake, 2, 2, many.slice(100));
    await assert.rejects(syncCatalog(client, paths, { nowMs: T0, maxAgeDays: 7 }), expectListStopped(0, fake.key));
    assertTemplateReadsOnly(fake.requests);
    assert.deepEqual(fake.requests.map((r) => r.query.page), ['1'], 'one request: page 1');
    assert.deepEqual(state.listFiles(), []);

    fake.control.clearFaults();
    fake.requests.length = 0;
    injectPage(fake, 1, 2, many.slice(0, 100));
    injectPage(fake, 2, 2, many.slice(100));
    const rerun = await syncCatalog(clientFor(fake), paths, { nowMs: T0 + 60_000, maxAgeDays: 7 });
    assert.equal(rerun.refreshed, true);
    assert.deepEqual(idsOf(rerun.catalog), many.map((x) => x.id).sort());
    assert.deepEqual(state.readJson(CATALOG_FILE).templates.map((x) => x.id).sort(), many.map((x) => x.id).sort());
    assertTemplateReadsOnly(fake.requests);
  });

  test('a 429 on page 2 stops a forced refresh with Hevy\'s 300-second wait (7.3); the previous cache stays byte for byte', async (t) => {
    const { state, fake, client, paths } = await withFake(t);
    await syncCatalog(client, paths, { nowMs: T0, maxAgeDays: 7 });
    const before = state.fileHashes();
    const many = syntheticBuiltIns(150);
    injectPage(fake, 1, 2, many.slice(0, 100));
    fake.control.inject({ method: 'GET', path: '/v1/exercise_templates', outcome: { status: 429 } });
    fake.requests.length = 0;
    await assert.rejects(
      syncCatalog(client, paths, { nowMs: T0 + 60_000, maxAgeDays: 7, force: true }),
      expectListStopped(300, fake.key),
    );
    assertTemplateReadsOnly(fake.requests);
    assert.deepEqual(state.fileHashes(), before);
  });

  test('an invalid key fails with HEVY_KEY_INVALID; the key never shows, and the cache stays as it was', async (t) => {
    const { state, fake, client, paths } = await withFake(t);
    await syncCatalog(client, paths, { nowMs: T0, maxAgeDays: 7 });
    const bytes = state.readText(CATALOG_FILE);
    fake.control.revokeKey();
    await assert.rejects(syncCatalog(client, paths, { nowMs: T0 + 8 * DAY_MS, maxAgeDays: 7 }), (error) => {
      assert.equal(error.code, 'HEVY_KEY_INVALID');
      assert.equal(error.exit, 4);
      const text = `${error.message} ${JSON.stringify(error.details ?? null)} ${error.stack ?? ''}`;
      assert.ok(!text.includes(fake.key), 'the key never appears in the error');
      return true;
    });
    assert.equal(state.readText(CATALOG_FILE), bytes);
  });
});
