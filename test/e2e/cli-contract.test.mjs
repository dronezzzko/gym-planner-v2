// The CLI contract on what the user confirms (DESIGN.md 4.19 tests, 5.3 output shapes; BRIEF §7 "preview everything
// first" and "show each starting weight", §9 "a compact per-exercise diff (old -> new, with the reason) ... apply only
// after confirmation"), against the local fake with synthetic data (the `user-kg` seed, D-010):
// - the plan summary describes each routine exercise as the write plan sends it, a top set's back-off sets with their
//   own reps and load included (Stage 6 finding P6-04);
// - the recalculation preview's `changes` give, for every exercise the write plan changes, the load, sets, reps,
//   back-off sets and effort that the write plan sends, a pain hold's lighter rendering included (P3-02);
// - no load in the plan summary, a preview or plan-show is a whole number of hundredths: every load is text in the
//   exercise's unit, a nested back-off load included (P6-08).
// Expected values are read from writeplan.json, the requests `apply --confirm` would send, and the fake's routines;
// no engine module is imported.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';

import { applyArgs, effortPhrase, expectOk, makeProfile, openBuild, readAndGenerate } from './build-harness.test.mjs';
import { loadEntries } from './recalc-harness.test.mjs';

const LOAD_KEYS = new Set(['load', 'topLoad', 'backoffLoad', 'ceiling']);
const SHOWN_LOAD = /^(\d+(?:\.\d+)?) kg( per dumbbell| added| assistance)?$/;
const MAX_ROUNDS = 4;
const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const PROGRESSION_QUESTIONS = new Set(['TICKED_DEFAULTS', 'PROBABLE_TYPO', 'FIND_WORKING_WEIGHT']);

/** Every path in `value` where a load key holds a number: a raw value, never shown in the exercise's unit (P6-08). */
function rawLoads(value, at = '$', out = []) {
  if (Array.isArray(value)) value.forEach((v, i) => rawLoads(v, `${at}[${i}]`, out));
  else if (value !== null && typeof value === 'object') {
    for (const [k, v] of Object.entries(value)) {
      if (LOAD_KEYS.has(k) && typeof v === 'number') out.push(`${at}.${k} = ${v}`);
      rawLoads(v, `${at}.${k}`, out);
    }
  }
  return out;
}

/** The kilograms a shown load stands for in a kilogram plan, as the routine stores it (a pair total doubled). */
function kgOf(text, pairTotal) {
  if (text === null || text === undefined) return null;
  const m = SHOWN_LOAD.exec(text);
  assert.ok(m, `"${text}" is a load in kilograms as the preview shows it`);
  return m[2] === ' per dumbbell' && pairTotal ? 2 * Number(m[1]) : Number(m[1]);
}

const working = (exercise) => exercise.sets.filter((s) => s.type !== 'warmup');
const rangeOf = (set) => (set.rep_range ? [set.rep_range.start, set.rep_range.end] : null);
const rangeText = (r) => (r === null ? null : r[0] === r[1] ? `${r[0]}` : `${r[0]}-${r[1]}`);
const setsText = (set) => rangeText(rangeOf(set)) ?? (set.duration_seconds ? `${set.duration_seconds} s` : set.distance_meters ? `${set.distance_meters} m` : null);
const sameKg = (a, b) => (a === null || b === null ? a === b : Math.abs(a - b) < 1e-9);
const setRows = (exercise) => exercise.sets.map((s) => [s.type, s.weight_kg, s.rep_range, s.duration_seconds ?? null, s.distance_meters ?? null]);

/** Where a plan summary exercise line differs from the routine exercise the build's write plan sends for its slot. */
function summaryMismatches(line, exercise, pairTotal) {
  const out = [];
  const sets = working(exercise);
  const backoff = line.backoff ?? null;
  const top = backoff === null ? sets : sets.slice(0, sets.length - backoff.sets);
  if (line.sets !== sets.length) out.push(`sets ${line.sets}, the routine has ${sets.length} working sets`);
  if (top.some((s) => !sameKg(s.weight_kg, kgOf(line.load, pairTotal)))) out.push(`load ${line.load}, the routine sends ${top.map((s) => s.weight_kg).join(', ')} kg`);
  if (top.length > 0 && setsText(top[0]) !== line.reps) out.push(`reps ${line.reps}, the routine sends ${setsText(top[0])}`);
  if (backoff !== null) {
    const rest = sets.slice(top.length);
    if (top.length !== 1) out.push(`a back-off line after ${top.length} top sets`);
    if (rest.some((s) => !sameKg(s.weight_kg, kgOf(backoff.load, pairTotal)))) out.push(`back-off load ${backoff.load}, the routine sends ${rest.map((s) => s.weight_kg).join(', ')} kg`);
    if (rest.some((s) => setsText(s) !== backoff.reps)) out.push(`back-off reps ${backoff.reps}, the routine sends ${rest.map(setsText).join(', ')}`);
  }
  return out;
}

/** Where a preview row's `to` differs from the routine exercise the write plan sends for its slot (P3-02). */
function rowMismatches(to, exercise, pairTotal) {
  const out = [];
  const sets = working(exercise);
  if (to.sets !== sets.length) out.push(`sets ${to.sets}, the write plan sends ${sets.length}`);
  const split = to.topSet !== null && to.backoff !== null;
  const top = split ? sets.slice(0, 1) : sets;
  const want = split ? to.topSet.repRange : to.repRange;
  for (const s of top) {
    if (!sameKg(s.weight_kg, kgOf(to.load, pairTotal))) out.push(`load ${to.load}, the write plan sends ${s.weight_kg} kg`);
    if (want !== null && JSON.stringify(rangeOf(s)) !== JSON.stringify(want)) out.push(`reps ${JSON.stringify(want)}, the write plan sends ${JSON.stringify(rangeOf(s))}`);
  }
  if (split) {
    const rest = sets.slice(1);
    if (rest.length !== to.backoff.sets) out.push(`back-off sets ${to.backoff.sets}, the write plan sends ${rest.length}`);
    for (const s of rest) {
      if (!sameKg(s.weight_kg, kgOf(to.backoff.load, pairTotal))) out.push(`back-off load ${to.backoff.load}, the write plan sends ${s.weight_kg} kg`);
      if (JSON.stringify(rangeOf(s)) !== JSON.stringify(to.backoff.repRange)) out.push(`back-off reps ${JSON.stringify(to.backoff.repRange)}, the write plan sends ${JSON.stringify(rangeOf(s))}`);
    }
  }
  const doLine = (exercise.notes ?? '').split('\n').find((l) => l.startsWith('DO:')) ?? null;
  if (to.effort && to.effort.rirMin !== null && doLine !== null && !doLine.includes(effortPhrase(to.effort)) && !doLine.includes(effortPhrase(to.effort, true))) {
    out.push(`effort ${JSON.stringify(to.effort)}, the note's DO line reads "${doLine}"`);
  }
  return out;
}

/** The routine bodies of a write plan by session key: build POSTs in session order, recalculation PUTs by binding. */
function bodiesBySession(writePlan, plan, staged) {
  const out = {};
  const sessions = staged.prescription.sessions.filter((s) => s.status === 'active');
  const posts = writePlan.requests.filter((r) => r.method === 'POST' && r.path === '/v1/routines');
  const byRoutine = Object.fromEntries(Object.entries(plan?.hevy?.bindings ?? {}).map(([key, b]) => [b.routineId, key]));
  for (const r of writePlan.requests) {
    const m = /^\/v1\/routines\/(.+)$/.exec(r.path);
    if (r.method === 'PUT' && m && byRoutine[m[1]]) out[byRoutine[m[1]]] = r.body;
  }
  if (plan === null) posts.forEach((r, i) => { out[sessions[i].key] = r.body; });
  return out;
}

/**
 * Where a recalculation or rollback preview's `changes` differ from its write plan (P3-02): each row of an exercise in a
 * written routine gives in `to` the load, sets, reps, back-off sets and effort the write plan sends for that slot, and
 * every exercise whose set rows the write plan changes (against `held`, the routines as Hevy holds them) has a row.
 * @returns {{problems: string[], rows: object[]}} `rows` the rows checked against a written routine
 */
function changeMismatches(preview, staged, bodies, held, pairTotal) {
  const problems = [];
  const checked = [];
  const rowsBySlot = new Map();
  for (const row of preview.changes) if (row.slot !== null) rowsBySlot.set(row.slot, [...(rowsBySlot.get(row.slot) ?? []), row]);
  for (const session of staged.prescription.sessions.filter((s) => s.status === 'active')) {
    const body = bodies[session.key];
    if (!body) continue;
    session.slots.forEach((slot, index) => {
      const exercise = body.routine.exercises[index];
      const rows = rowsBySlot.get(slot.key) ?? [];
      const before = held(session.key, slot.key);
      if (before !== null && JSON.stringify(setRows(before)) !== JSON.stringify(setRows(exercise)) && rows.length === 0) {
        problems.push(`${slot.key}: the write plan changes its sets and the preview lists no change for it`);
      }
      for (const row of rows) {
        if (row.to === null || typeof row.to !== 'object' || !('load' in row.to)) {
          problems.push(`${slot.key} ${row.kind}: the row does not carry what the routine is written with`);
          continue;
        }
        checked.push(row);
        for (const m of rowMismatches(row.to, exercise, pairTotal)) problems.push(`${slot.key} ${row.name} (${row.kind}): ${m}`);
      }
    });
  }
  return { problems, rows: checked };
}

/** The exercise of `bodies` at a slot key, the slots ordered as `plan` holds them; null when the slot is not there. */
function exerciseAt(bodies, plan) {
  return (sessionKey, slotKey) => {
    const index = plan.prescription.sessions.find((s) => s.key === sessionKey)?.slots.findIndex((slot) => slot.key === slotKey) ?? -1;
    return index < 0 ? null : (bodies[sessionKey]?.routine.exercises[index] ?? null);
  };
}

describe('the CLI contract: what the user confirms is what is sent', { concurrency: false }, () => {
  let h;
  let planId;
  let summary;
  let entries;
  const runs = {};

  before(async () => {
    entries = loadEntries();
    h = await openBuild({ seed: 'user-kg', label: 'e2e-cli-contract' });
    const profile = makeProfile('intermediateUpperLowerKg', { goals: ['strength'], planName: 'Contract Strength' });
    const steps = await readAndGenerate(h, profile);
    planId = steps.planNew.planId;
    summary = steps.generate;
    for (let round = 0; summary.status === 'needsDecision' && round < MAX_ROUNDS; round += 1) {
      const option = summary.options.find((o) => o.recommended);
      assert.ok(option, `plan-generate needs a decision and recommends no option: ${JSON.stringify(summary.findings)}`);
      Object.assign(profile, structuredClone(option.change));
      h.state.writeInbox('profile.json', profile);
      summary = expectOk(await h.cli(['plan-generate', '--plan', planId, '--profile', 'plans/_inbox/profile.json']));
    }
    assert.equal(summary.status, 'ok', JSON.stringify(summary.validation));
  });
  after(async () => {
    await h?.close();
  });

  /** The dry run of a staged run: the staged plan, its write plan's routine bodies by session and the dumbbell convention. */
  async function dryRun(runId, token, plan) {
    const staged = h.state.readJson(`plans/${planId}/runs/${runId}/preview.json`).staged;
    const dry = expectOk(await h.cli(applyArgs(planId, runId, token)));
    return { staged, bodies: bodiesBySession(h.state.readJson(dry.writePlan), plan, staged), pairTotal: staged.profile.equipment.dumbbellConvention === 'pair_total' };
  }

  test('build: the plan summary shows each exercise as the write plan sends it, back-off sets with their own load (P6-04)', async () => {
    assert.deepEqual(rawLoads(summary.sessions), [], 'no load of the summary is a raw number (P6-08)');
    const p = expectOk(await h.cli(['plan-preview', '--plan', planId]));
    assert.ok(p.token, `plan-preview gave no token: ${JSON.stringify(p.questions)}`);
    assert.deepEqual(rawLoads(p), [], 'no load of the build preview is a raw number');
    const { staged, bodies, pairTotal } = await dryRun(p.runId, p.token, null);
    const problems = [];
    let backoffs = 0;
    for (const s of summary.sessions) {
      const session = staged.prescription.sessions.find((x) => x.key === s.key);
      for (const line of s.exercises) {
        const index = session.slots.findIndex((slot) => slot.key === line.slot);
        if (line.backoff) backoffs += 1;
        for (const m of summaryMismatches(line, bodies[s.key].routine.exercises[index], pairTotal)) problems.push(`${line.slot} ${line.name}: ${m}`);
      }
    }
    assert.deepEqual(problems, []);
    assert.ok(backoffs > 0, 'the strength plan writes at least one top set with back-off sets, so the summary shows them');
    const applied = expectOk(await h.cli(applyArgs(planId, p.runId, p.token, '--confirm')));
    assert.equal(applied.applied, true);
    runs.build = { plan: h.state.readJson(`plans/${planId}/plan.json`), bodies };
  });

  /**
   * One workout per routine over the next days, every working set logged at the weight the routine holds with the top
   * of its range (or its time or distance), so the tracks progress, then the clock a day past the last one.
   */
  function logWeek(plan, bodies) {
    const sessions = plan.prescription.sessions.filter((s) => s.status === 'active');
    let at = Date.parse(h.fake.control.clock.now());
    for (const session of sessions) {
      const start = at + DAY_MS;
      const end = start + HOUR_MS;
      h.fake.control.clock.advance(end + HOUR_MS - Date.parse(h.fake.control.clock.now()));
      h.fake.control.logWorkout({
        routineId: plan.hevy.bindings[session.key].routineId,
        startTime: new Date(start).toISOString(),
        endTime: new Date(end).toISOString(),
        exercises: bodies[session.key].routine.exercises.map((e) => ({
          exercise_template_id: e.exercise_template_id,
          sets: working(e).map((set) => ({
            weight_kg: set.weight_kg,
            reps: set.rep_range ? set.rep_range.end : null,
            duration_seconds: set.duration_seconds ?? null,
            distance_meters: set.distance_meters ?? null,
          })),
        })),
      });
      at = end;
    }
    h.fake.control.clock.advance(DAY_MS);
  }

  test('recalculation: a pain hold\'s changes give the lighter load, back-off sets and effort the write plan sends (P3-02, P6-08)', async () => {
    assert.ok(runs.build, 'the build was applied');
    const head = runs.build.plan;
    const topSets = Object.values(head.prescription.tracks).filter((t) => t.method === 'top_backoff' && t.rx.load !== null && t.rx.backoff);
    const region = ['lower_back', 'knee', 'shoulder', 'elbow', 'hip', 'wrist']
      .find((r) => topSets.some((t) => (entries.get(t.entryId)?.joints?.[r] ?? 0) >= 2));
    assert.ok(region, 'a loaded top-set lift stresses a joint region, so a pain report there holds a lift with back-off sets');
    logWeek(runs.build.plan, runs.build.bodies);
    let sync;
    do sync = expectOk(await h.cli(['recalc-sync', '--plan', planId]));
    while (sync.continue === true);
    const answers = {
      schema: 'answers/1',
      planId,
      runId: sync.runId,
      reconcile: {},
      checkin: { recovery: 'good', sessionsFelt: 'about_right', pain: [{ region, status: 'new', quality: 'mild' }] },
      profileChanges: { injuries: { upsert: [{ region, severity: 'mild', aggravatingTags: [], restrictionTags: [], adviceUnmapped: false, description: 'Aches after heavy sets', professionalAdvice: null }] } },
      answers: {},
      decisions: {},
      freeText: {},
    };
    let preview;
    for (let round = 0; round < MAX_ROUNDS; round += 1) {
      h.state.writeInbox('answers.json', answers);
      preview = expectOk(await h.cli(['recalc-preview', '--plan', planId, '--run', sync.runId, '--answers', 'plans/_inbox/answers.json']));
      const open = preview.questions.filter((q) => !Object.hasOwn(answers.answers, q.id) && !Object.hasOwn(answers.reconcile, q.id));
      if (open.length === 0) break;
      for (const q of open) (PROGRESSION_QUESTIONS.has(q.kind) ? answers.answers : answers.reconcile)[q.id] = q.recommended ?? q.options[0].id;
    }
    assert.ok(preview.token, `recalc-preview gave no token: ${JSON.stringify(preview.questions).slice(0, 800)}`);
    assert.deepEqual(rawLoads(preview), [], 'no load of the recalculation preview is a raw number (P6-08)');
    const { staged, bodies, pairTotal } = await dryRun(sync.runId, preview.token, head);
    const { problems, rows } = changeMismatches(preview, staged, bodies, exerciseAt(runs.build.bodies, head), pairTotal);
    assert.deepEqual(problems, []);
    assert.ok(rows.some((r) => r.to.lighter === true && r.to.backoff), 'a held top-set lift shows its lighter back-off sets');
    assert.ok(rows.some((r) => r.kind !== 'OVERLAY_ADDED' && r.kind !== 'PAIN_HOLD' && r.to.lighter === true),
      'a progression row of a held lift shows the lighter values that are written, not its new base (P3-02)');
    for (const row of preview.changes.filter((r) => r.to?.lighter === true)) {
      assert.ok(row.base?.to, `${row.slot}: the plan's own values, which come back after the hold, come with a lighter row`);
      assert.equal(row.base.to.lighter, undefined, `${row.slot}: base is the prescription without the hold`);
    }
    const applied = expectOk(await h.cli(applyArgs(planId, sync.runId, preview.token, '--confirm')));
    assert.equal(applied.applied, true);
    runs.recalc = { plan: h.state.readJson(`plans/${planId}/plan.json`), bodies };
    const show = expectOk(await h.cli(['plan-show', '--plan', planId]));
    assert.deepEqual(rawLoads(show), [], 'no load of plan-show is a raw number');
    assert.ok(show.sessions.some((s) => s.exercises.some((e) => e.lighter === true && e.backoff)), 'plan-show marks the held top-set lift lighter with its back-off sets');
  });

  test('rollback: undoing the progression under the pain hold lists every exercise it changes with what its write plan sends', async () => {
    assert.ok(runs.recalc, 'the recalculation was applied');
    const head = runs.recalc.plan;
    const preview = expectOk(await h.cli(['rollback-preview', '--plan', planId, '--to', '1']));
    assert.ok(preview.token, `rollback-preview gave no token: ${JSON.stringify(preview).slice(0, 800)}`);
    assert.deepEqual(rawLoads(preview), [], 'no load of the rollback preview is a raw number');
    const { staged, bodies, pairTotal } = await dryRun(preview.runId, preview.token, head);
    const { problems, rows } = changeMismatches(preview, staged, bodies, exerciseAt(runs.recalc.bodies, head), pairTotal);
    assert.deepEqual(problems, []);
    assert.ok(rows.some((r) => r.kind === 'ROLLBACK' && r.to.lighter === true && r.base),
      'a held lift rolled back shows the lighter values its routine gets, with the restored base');
  });
});
