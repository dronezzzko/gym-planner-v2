#!/usr/bin/env node
// Build-time, read-only Hevy probe (Stage 1b). It sends GET requests only, saves raw
// responses under the git-ignored .cache/live/<date>/ and prints shapes and aggregates,
// never raw workouts, free text or the API key. Superseded by the engine client in Stage 4.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const BASE = 'https://api.hevyapp.com';
const DATE = new Date().toISOString().slice(0, 10);
const OUT = join(ROOT, '.cache', 'live', DATE);
const ENUM_FIELDS = new Set([
  'type', 'weight_unit', 'distance_unit', 'body_measurement_unit', 'primary_muscle_group',
  'secondary_muscle_groups', 'equipment', 'is_custom', 'rpe', 'custom_metric',
]);

function loadKey() {
  const fromEnv = process.env.HEVY_API_KEY && process.env.HEVY_API_KEY.trim();
  if (fromEnv) return fromEnv;
  const file = join(ROOT, '.secrets', 'hevy.env');
  if (!existsSync(file)) throw new Error('No API key: set HEVY_API_KEY or create .secrets/hevy.env');
  for (const raw of readFileSync(file, 'utf8').split(/\r?\n/)) {
    const line = raw.trim();
    const m = line.match(/^(?:export\s+)?HEVY_API_KEY\s*=\s*["']?([^"'\s]+)["']?$/);
    if (m) return m[1];
    if (/^[0-9a-zA-Z-]{20,}$/.test(line)) return line;
  }
  throw new Error('.secrets/hevy.env holds no HEVY_API_KEY line');
}

const KEY = loadKey();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const headerLog = {};
let calls = 0;

async function get(path, { allowError = false } = {}) {
  for (let attempt = 0; attempt < 4; attempt++) {
    calls++;
    const res = await fetch(BASE + path, {
      method: 'GET',
      headers: { 'api-key': KEY, accept: 'application/json' },
      signal: AbortSignal.timeout(30000),
    });
    for (const [k, v] of res.headers) {
      if (/rate|limit|retry|remaining|reset/i.test(k)) headerLog[k] = v;
    }
    const text = await res.text();
    let body;
    try { body = JSON.parse(text); } catch { body = { non_json_body_chars: text.length } }
    if (res.status === 429 || res.status >= 500) { await sleep(1000 * 2 ** attempt); continue; }
    if (!res.ok && !allowError) throw new Error(`GET ${path.split('?')[0]} -> HTTP ${res.status}`);
    await sleep(120);
    return { status: res.status, body };
  }
  throw new Error(`GET ${path.split('?')[0]} kept failing (rate limited or server error)`);
}

function mergeShape(shape, value, key) {
  const t = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;
  shape.types = shape.types || {};
  shape.types[t] = (shape.types[t] || 0) + 1;
  if (t === 'array') {
    shape.items = shape.items || {};
    shape.lengths = shape.lengths || [];
    shape.lengths.push(value.length);
    for (const v of value) mergeShape(shape.items, v, key);
  } else if (t === 'object') {
    shape.fields = shape.fields || {};
    for (const [k, v] of Object.entries(value)) {
      shape.fields[k] = shape.fields[k] || {};
      mergeShape(shape.fields[k], v, k);
    }
  } else if (t === 'string') {
    shape.max_len = Math.max(shape.max_len || 0, value.length);
    if (ENUM_FIELDS.has(key)) {
      shape.values = shape.values || {};
      shape.values[value] = (shape.values[value] || 0) + 1;
    }
  } else if (t === 'number' && ENUM_FIELDS.has(key)) {
    shape.values = shape.values || {};
    shape.values[value] = (shape.values[value] || 0) + 1;
  } else if (t === 'boolean' && ENUM_FIELDS.has(key)) {
    shape.values = shape.values || {};
    shape.values[value] = (shape.values[value] || 0) + 1;
  }
  return shape;
}

function finishShape(shape) {
  if (shape.lengths) {
    const l = shape.lengths.sort((a, b) => a - b);
    shape.lengths = { min: l[0], median: l[Math.floor(l.length / 2)], max: l[l.length - 1], n: l.length };
  }
  if (shape.items) finishShape(shape.items);
  if (shape.fields) for (const f of Object.values(shape.fields)) finishShape(f);
  return shape;
}

const shapeOf = (values) => finishShape(values.reduce((s, v) => mergeShape(s, v, ''), {}));
const pct = (n, d) => (d ? Math.round((1000 * n) / d) / 10 : null);
const median = (a) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor(s.length / 2)] : null; };
const idClass = (id) => (/^[0-9A-F]{8}$/.test(id) ? '8-hex-upper'
  : /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id) ? 'uuid' : `other(len ${id.length})`);
const countBy = (arr, f) => arr.reduce((m, x) => { const k = String(f(x)); m[k] = (m[k] || 0) + 1; return m; }, {});

async function pages(path, listKey, pageSize, maxPages = 10000) {
  const all = [];
  let pageCount = null;
  for (let page = 1; page <= maxPages; page++) {
    const sep = path.includes('?') ? '&' : '?';
    const { status, body } = await get(`${path}${sep}page=${page}&pageSize=${pageSize}`, { allowError: true });
    if (status === 404 && page > 1) break;
    if (status !== 200) throw new Error(`GET ${path} page ${page} -> HTTP ${status}`);
    pageCount = body.page_count;
    all.push(...(body[listKey] || []));
    if (!body.page_count || page >= body.page_count) break;
  }
  return { items: all, page_count: pageCount };
}

async function main() {
  mkdirSync(OUT, { recursive: true });
  const save = (name, data) => writeFileSync(join(OUT, name), JSON.stringify(data, null, 1));
  const summary = { date: DATE, base: BASE };

  const user = await get('/v1/user/info');
  save('user-info.json', user.body);
  const u = user.body.data || user.body;
  summary.user_info = {
    shape: shapeOf([user.body]),
    weight_unit: u.weight_unit ?? null,
    is_pro: u.is_pro ?? null,
  };

  const count = await get('/v1/workouts/count');
  summary.workouts_count = { body_shape: shapeOf([count.body]), value: count.body.workout_count ?? null };

  const limits = {};
  for (const [name, path] of [
    ['workouts pageSize=10', '/v1/workouts?page=1&pageSize=10'],
    ['workouts pageSize=11', '/v1/workouts?page=1&pageSize=11'],
    ['routines pageSize=10', '/v1/routines?page=1&pageSize=10'],
    ['routines pageSize=11', '/v1/routines?page=1&pageSize=11'],
    ['routine_folders pageSize=11', '/v1/routine_folders?page=1&pageSize=11'],
    ['exercise_templates pageSize=100', '/v1/exercise_templates?page=1&pageSize=100'],
    ['exercise_templates pageSize=101', '/v1/exercise_templates?page=1&pageSize=101'],
    ['body_measurements pageSize=11', '/v1/body_measurements?page=1&pageSize=11'],
    ['routine not found', '/v1/routines/00000000-0000-0000-0000-000000000000'],
  ]) {
    const r = await get(path, { allowError: true });
    limits[name] = { status: r.status, error_body_shape: r.status >= 400 ? shapeOf([r.body]) : undefined,
      error_text: r.status >= 400 && typeof r.body?.error === 'string' ? r.body.error.slice(0, 160) : undefined };
  }
  summary.page_size_and_error_probes = limits;

  const templates = await pages('/v1/exercise_templates', 'exercise_templates', 100);
  save('exercise-templates.json', templates.items);
  const builtIn = templates.items.filter((t) => !t.is_custom);
  const custom = templates.items.filter((t) => t.is_custom);
  summary.exercise_templates = {
    total: templates.items.length, page_count: templates.page_count,
    built_in: builtIn.length, custom: custom.length,
    id_format_built_in: countBy(builtIn, (t) => idClass(t.id)),
    id_format_custom: countBy(custom, (t) => idClass(t.id)),
    shape: shapeOf(templates.items),
    duplicate_titles_built_in: builtIn.length - new Set(builtIn.map((t) => t.title)).size,
  };

  const folders = await pages('/v1/routine_folders', 'routine_folders', 10);
  save('routine-folders.json', folders.items);
  const routines = await pages('/v1/routines', 'routines', 10);
  save('routines.json', routines.items);
  const rEx = routines.items.flatMap((r) => r.exercises || []);
  const rSets = rEx.flatMap((e) => e.sets || []);
  summary.routines = {
    folders: folders.items.length, folder_shape: shapeOf(folders.items),
    routines: routines.items.length, shape: shapeOf(routines.items),
    exercises: rEx.length, sets: rSets.length,
    sets_with_rep_range: rSets.filter((s) => s.rep_range && (s.rep_range.start != null || s.rep_range.end != null)).length,
    sets_weight_null: rSets.filter((s) => s.weight_kg == null).length,
    exercise_notes_nonempty: rEx.filter((e) => e.notes).length,
    exercise_notes_len: { max: Math.max(0, ...rEx.map((e) => (e.notes || '').length)), median: median(rEx.filter((e) => e.notes).map((e) => e.notes.length)) },
    routine_notes_len_max: Math.max(0, ...routines.items.map((r) => (r.notes || '').length)),
    superset_exercises: rEx.filter((e) => e.superset_id != null).length,
    rest_seconds_values: countBy(rEx, (e) => e.rest_seconds),
  };

  const workouts = await pages('/v1/workouts', 'workouts', 10);
  save('workouts.json', workouts.items);
  const ws = workouts.items;
  const ex = ws.flatMap((w) => w.exercises || []);
  const sets = ex.flatMap((e) => e.sets || []);
  const starts = ws.map((w) => Date.parse(w.start_time)).filter(Number.isFinite).sort((a, b) => a - b);
  const gaps = starts.slice(1).map((t, i) => (t - starts[i]) / 86400000);
  const durations = ws.map((w) => (Date.parse(w.end_time) - Date.parse(w.start_time)) / 60000).filter(Number.isFinite);
  const weights = sets.map((s) => s.weight_kg).filter((x) => typeof x === 'number' && x > 0);
  const isMult = (x, step) => Math.abs(x / step - Math.round(x / step)) < 1e-6;
  const usedIds = new Set(ex.map((e) => e.exercise_template_id));
  const customIds = new Set(custom.map((t) => t.id));
  const builtInIds = new Set(builtIn.map((t) => t.id));
  const lastYear = starts.filter((t) => t >= starts[starts.length - 1] - 365 * 86400000);
  summary.workouts = {
    fetched: ws.length, page_count: workouts.page_count, shape: shapeOf(ws),
    first_month: starts.length ? new Date(starts[0]).toISOString().slice(0, 7) : null,
    last_month: starts.length ? new Date(starts[starts.length - 1]).toISOString().slice(0, 7) : null,
    with_routine_id: ws.filter((w) => w.routine_id).length,
    sessions_per_week_last_365d: Math.round((lastYear.length / 52) * 10) / 10,
    duration_min_median: median(durations),
    gap_days: { median: median(gaps), max: gaps.length ? Math.max(...gaps) : null, gaps_over_28d: gaps.filter((g) => g > 28).length },
    exercises: ex.length, sets: sets.length,
    set_types: countBy(sets, (s) => s.type),
    sets_with_rpe: sets.filter((s) => s.rpe != null).length,
    rpe_values: countBy(sets.filter((s) => s.rpe != null), (s) => s.rpe),
    sets_weight_null: sets.filter((s) => s.weight_kg == null).length,
    sets_reps_null: sets.filter((s) => s.reps == null).length,
    sets_with_duration: sets.filter((s) => s.duration_seconds != null).length,
    sets_with_distance: sets.filter((s) => s.distance_meters != null).length,
    sets_reps_over_12: sets.filter((s) => s.reps > 12).length,
    weights_positive: weights.length,
    weights_multiple_of_0_5kg: weights.filter((x) => isMult(x, 0.5)).length,
    weights_multiple_of_1_25kg: weights.filter((x) => isMult(x, 1.25)).length,
    weights_close_to_whole_lb: weights.filter((x) => Math.abs(x / 0.45359237 - Math.round(x / 0.45359237)) < 0.02).length,
    weight_decimal_places: countBy(weights, (x) => (String(x).split('.')[1] || '').length),
    superset_exercises: ex.filter((e) => e.superset_id != null).length,
    exercise_notes_nonempty: ex.filter((e) => e.notes).length,
    distinct_templates_used: usedIds.size,
    templates_used_custom: [...usedIds].filter((id) => customIds.has(id)).length,
    templates_used_not_in_catalog: [...usedIds].filter((id) => !customIds.has(id) && !builtInIds.has(id)).length,
  };

  const since = new Date(Date.now() - 120 * 86400000).toISOString();
  const events = await get(`/v1/workouts/events?page=1&pageSize=10&since=${encodeURIComponent(since)}`, { allowError: true });
  save('workout-events-sample.json', events.body);
  summary.workout_events = { status: events.status, shape: shapeOf([events.body]),
    event_types: countBy((events.body && events.body.events) || [], (e) => e.type) };

  const freq = countBy(ex.filter((e) => builtInIds.has(e.exercise_template_id)), (e) => e.exercise_template_id);
  const top = Object.entries(freq).sort((a, b) => b[1] - a[1])[0];
  if (top) {
    const hist = await get(`/v1/exercise_history/${top[0]}`, { allowError: true });
    save('exercise-history-sample.json', hist.body);
    const histRange = await get(`/v1/exercise_history/${top[0]}?start_date=${encodeURIComponent(since)}`, { allowError: true });
    summary.exercise_history = { status: hist.status, shape: shapeOf([hist.body]),
      with_start_date_status: histRange.status,
      with_start_date_entries: Array.isArray(histRange.body?.exercise_history) ? histRange.body.exercise_history.length : null };
  }

  const bm = await get('/v1/body_measurements?page=1&pageSize=10', { allowError: true });
  save('body-measurements-sample.json', bm.body);
  const bms = (bm.body && bm.body.body_measurements) || [];
  summary.body_measurements = { status: bm.status, shape: shapeOf([bm.body]),
    entries_on_page: bms.length, with_weight_kg: bms.filter((b) => b.weight_kg != null).length };

  summary.rate_limit_like_headers = headerLog;
  summary.get_calls = calls;
  save('profile-summary.json', summary);
  process.stdout.write(JSON.stringify(summary, null, 1) + '\n');
}

main().catch((err) => {
  const msg = String(err && err.message ? err.message : err).split(KEY).join('***');
  process.stderr.write(`live-probe failed: ${msg}\n`);
  process.exit(1);
});
