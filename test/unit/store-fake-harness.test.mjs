// Shared harness of the apply tests (package S4-15T; DESIGN.md 4.14, 4.17, 5.2 "apply", 5.3, 7.3, 7.5, 12.1, 13.3;
// [SYN] 2.1, 2.6, 2.7, 4.4; [PRO] 2.17, 2.18). It holds no tests of its own: test/unit/store-apply*.test.mjs import it.
//
// A test's world is a fresh temporary state folder, the local fake of Hevy's API (test/fake-hevy, seed "empty": a Pro
// account holding Hevy's 41 built-in templates) and the engine's own HevyClient talking to it over loopback, so every
// write path runs against the fake and nothing can reach Hevy (BUILD-RULES 1; GYM_PLANNER_STATE_DIR is set, so the
// client refuses the real host). The plan is toy data: generatePlan and assembleDraft on the generator fixture database
// (test/fixtures/db/generator-fixture.json), the rules fixture with the two DESIGN.md 6b keys it lacks, and
// data/taxonomy.json; the catalog resolution offers only the entries whose template the fake's catalog holds, and the
// decisions the validator asks for are accepted in the profile, as the user would accept them. The plan is set-up
// input, not an expected value: every expectation in the test files comes from the design.
//
// Readings of points the design leaves open (each is listed in the package's test report):
// - A preview's run folder (DESIGN.md section 3, 4.17 `RunFolder`: `runs/<run-id>/preview.json`) is staged with
//   `stageRun` (4.14), as every preview stages it; the CLI previews (S4-16) are not used. stageRun's input names
//   that 4.14 does not spell (`sessions` for the note step's output per session, `reads` for the routines a preview
//   read, `userOwned`, `written`, `draftLoads`, `folderClash`) are the fields of the run record they fill (4.17).
// - A build preview records the draft's per-slot week-one note instructions (`draftLoads`, 4.12, 4.17): the toy
//   draft's `draft.loads`.
// - applyRun loads the current inputs from the state folders (DESIGN.md 4.14); unit tests may not read the real
//   database, so the toy inputs are given as `ctx.inputs` (4.14's `inputs`).
// - DESIGN.md 7.5 step 1 lets only `apply` build a write-enabled client, after verifyRun: the client is given as a
//   factory `({allowWrites}) => HevyClient` (4.14's form of `client`), and every call is recorded so a test can check
//   that no write-enabled client exists before the token was accepted.
// - The client's 30-second timeout (DESIGN.md 7.3) is shortened by a fetch wrapper for the one request a fault holds
//   open ("timeout", "applyThenTimeout" faults of 12.1), and the client's clock is virtual: its sleeps advance it, so
//   the 250 ms gaps and the read retries cost no real time.
// - The world's clock and the fake's clock start at the preview's instant; `w.advance` moves both, the client's own
//   sleeps only the world's.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { contentHash } from '../../engine/util/canonical.mjs';
import { loadTaxonomy } from '../../engine/db/load.mjs';
import { gridFor } from '../../engine/load/grid.mjs';
import { createHevyClient } from '../../engine/hevy/client.mjs';
import { memoryRequestBudget } from '../../engine/hevy/budget.mjs';
import { buildGeneratorInput, generatePlan } from '../../engine/plan/generate.mjs';
import { assembleDraft } from '../../engine/plan/assemble.mjs';
import { validatePlan } from '../../engine/plan/validate.mjs';
import { createFakeClock, loadSeed, startFakeHevy } from '../fake-hevy/server.mjs';
import { REPO, makeRules, store, tempState } from './store-harness.test.mjs';

export const PLAN_ID = 'full-body-3x';
export const PLAN_NAME = 'Full Body 3x';
export const AS_OF = '2026-11-24';
export const PREVIEW_AT = '2026-11-24T10:00:00.000Z';
export const PREVIEW_MS = Date.parse(PREVIEW_AT);
export const HOUR_MS = 3_600_000;

/** The DESIGN.md 6b values of the two keys test/fixtures/engine/rules-defaults.json lacks. */
export const RULES = makeRules({
  'superset.excludedMainClasses': { value: ['barbell'], unit: 'equipment classes', kind: 'evidence' },
  'time.carrySecPerMetre': { value: 1, unit: 's/m', kind: 'engineering' },
});
export const TAXONOMY = loadTaxonomy({ root: REPO });

const FIXTURE_ENTRIES = JSON.parse(fs.readFileSync(path.join(REPO, 'test', 'fixtures', 'db', 'generator-fixture.json'), 'utf8')).entries;
export const FAKE_TEMPLATES = new Set(loadSeed('empty').templates.map((t) => t.id));

/** A Database (DESIGN.md section 4 shared types) over the generator fixture's entries, built in memory. */
function toyDb() {
  const sorted = structuredClone(FIXTURE_ENTRIES).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const hash = contentHash(sorted);
  return {
    version: '1.0.0',
    hash,
    taxonomyVersion: TAXONOMY.taxonomyVersion,
    entries: new Map(sorted.map((e) => [e.id, e])),
    byTemplate: new Map(sorted.map((e) => [e.hevy.templateId, e.id])),
    slices: [],
    pending: [],
    manifest: { schemaVersion: 1, databaseVersion: '1.0.0', contentHash: hash },
    sliceOf: new Map(),
    sliceData: {},
    files: [],
  };
}
export const DB = toyDb();

/** The catalog resolution [TAX 4.4]: an entry is available exactly when the fake's catalog holds its template. */
function toyResolution(db) {
  const entries = {};
  const templateToEntry = {};
  for (const [id, e] of db.entries) {
    if (FAKE_TEMPLATES.has(e.hevy.templateId)) {
      entries[id] = { status: 'available', via: 'id', templateId: e.hevy.templateId, reason: null, titleDrift: null, candidates: [], keptBy: null };
      templateToEntry[e.hevy.templateId] = id;
    } else {
      entries[id] = { status: 'unavailable', via: null, templateId: null, reason: 'not_found', titleDrift: null, candidates: [], keptBy: null };
    }
  }
  return { taxonomyVersion: TAXONOMY.taxonomyVersion, dbVersion: db.version, catalogFetchedAt: '2026-11-20T00:00:00Z', entries, templateToEntry };
}
export const RESOLUTION = toyResolution(DB);
export const ACCOUNT = Object.freeze({ isPro: true });
const LINKS = Object.freeze({ schema: 'links/1', entries: {}, overrides: {}, aliases: {} });

/** The current inputs applyRun re-validates with (see the readings above); a local-only run ignores `account`. */
export function inputs(over = {}) {
  return { db: DB, taxonomy: TAXONOMY, resolution: RESOLUTION, catalog: null, links: structuredClone(LINKS), phrasebook: null, account: { ...ACCOUNT }, ...over };
}

const GYM_ITEMS = [...new Set(FIXTURE_ENTRIES.flatMap((e) => e.equipment.requires.flat()))].filter((i) => i !== 'floor').sort();

/** A confirmed profile/1 (DESIGN.md 6c): a beginner, three days, 45 minutes, full body, a commercial gym. */
export function toyProfile() {
  return {
    schema: 'profile/1',
    planName: PLAN_NAME,
    language: 'en',
    confirmedAt: AS_OF,
    experience: { stated: 'beginner', confirmed: 'beginner', returning: false },
    goals: ['mass'],
    schedule: { days: 3, reliable: true },
    sessionCapMin: 45,
    exercisesPerSession: 'auto',
    focus: null,
    injuries: [],
    health: {
      screen: { heartCondition: false, chestPainOrDizziness: false, advisedToLimit: false, pregnancy: false, recentSurgery: false },
      flag: false,
      clearance: 'not_needed',
    },
    population: { ageRange: null, ageYears: null },
    conservative: { value: false, reasons: [] },
    planType: 'full_body',
    customSessions: null,
    equipment: { location: 'commercial_gym', items: [...GYM_ITEMS], confirmed: [], exclude: [], grids: {}, dumbbellConvention: 'per_dumbbell', gymChanged: false },
    units: { weight: 'kg', perEntry: {} },
    bodyweight: { kg: null, source: null, date: null },
    preferences: { loved: [], disliked: [], mustInclude: [], mustExclude: [], notes: '' },
    warmupSets: false,
    supersets: 'if_needed',
    optOuts: [],
    excludedMuscles: [],
    knownLifts: [],
    lifestyle: { sleepStress: null, physicalJob: null, cardio: null },
    anythingElse: '',
    acceptedDecisions: [],
    overrides: { ban: [], pin: [], setsDelta: [], forcePair: [], forbidPair: [] },
    consents: { customExercises: [] },
  };
}

const LOAD_CLASSES = ['barbell', 'ez_bar', 'plate_loaded', 'dumbbell', 'kettlebell', 'machine', 'added_load', 'assistance', 'plate_held'];
const GRIDS = Object.fromEntries([...LOAD_CLASSES.map((c) => [c, gridFor(c, 'kg', null, RULES)]), ['none', null]]);

/** The decisions a failing validation asks for, as the profile records accepted ones (DESIGN.md 6c). */
function acceptedFor(findings) {
  return findings
    .filter((f) => f.severity === 'decision' && f.accepted !== true)
    .map((f) => ({ code: f.code, scope: structuredClone(f.scope ?? {}), choice: 'accept', at: AS_OF }));
}

/** generatePlan then assembleDraft, accepting each decision the shared validator asks for (at most three rounds). */
function draftOf(mode) {
  const profile = toyProfile();
  const account = mode === 'local-only' ? undefined : { ...ACCOUNT };
  for (let round = 0; round < 3; round += 1) {
    const input = buildGeneratorInput({
      profile,
      asOf: AS_OF,
      resolution: RESOLUTION,
      history: null,
      versions: { database: DB.version, rules: RULES.version, taxonomy: TAXONOMY.taxonomyVersion },
    });
    const baseline = generatePlan(input, DB, RULES, TAXONOMY);
    const draft = assembleDraft({ baseline, loads: [], profile, db: DB, rules: RULES, taxonomy: TAXONOMY, grids: GRIDS, phrasebook: null, asOf: AS_OF, resolution: RESOLUTION, account });
    if (draft.validation) return { draft, profile };
    const more = acceptedFor(draft.draft?.findings ?? []);
    if (more.length === 0) break;
    profile.acceptedDecisions.push(...more);
  }
  throw new Error('test setup: the toy plan does not pass the validator');
}

const DRAFTS = new Map();

/**
 * Version 1 of the toy plan as `plan-preview` stages it (DESIGN.md 6c plan file, schema plan/1): the assembled
 * draft's prescription and stamp, no Hevy ids yet. `mode` "local-only" stages it for entry by hand (5.2).
 */
export function buildVersion(mode = 'hevy') {
  if (!DRAFTS.has(mode)) DRAFTS.set(mode, draftOf(mode));
  const { draft, profile } = structuredClone(DRAFTS.get(mode));
  const prescription = draft.prescription;
  return {
    schema: 'plan/1',
    planId: PLAN_ID,
    name: PLAN_NAME,
    header: {
      version: 1,
      parentVersion: null,
      kind: 'prescription',
      source: 'build',
      rollbackOf: null,
      createdAt: PREVIEW_AT,
      appliedAt: null,
      contentHash: contentHash(prescription),
      parentHash: null,
      engineVersion: '1.0.0',
      noteVersion: 1,
      verification: 'not_written',
    },
    versions: {
      database: { version: DB.version, hash: DB.hash },
      rules: { version: RULES.version, hash: RULES.hash },
      taxonomy: { version: TAXONOMY.taxonomyVersion },
      phrasebook: null,
    },
    profile,
    prescription,
    hevy: { mode, folderId: null, folderTitle: null, bindings: {}, retired: {}, customTemplates: {} },
    notes: { language: 'en', budgetChars: RULES.get('notes.exerciseBudgetChars'), phrasebookHash: null },
    runtime: {
      runCounter: 1,
      activeFrom: PREVIEW_AT,
      ledger: {},
      exposures: {},
      decisions: {},
      pushed: {},
      sync: { policy: { rangeClearedByAuto: null }, observations: {}, lastRunAt: null, lastWorkoutAt: null },
      proposals: {},
      questions: {},
      snoozes: {},
    },
    validation: draft.validation,
    changelog: [],
  };
}

/**
 * What the build preview's note step gives each session ([SYN 2.5] step 3; stageRun's `sessions`): the assembled
 * draft's exercise notes per slot and their generated lines.
 */
export function buildSessions(mode = 'hevy') {
  if (!DRAFTS.has(mode)) DRAFTS.set(mode, draftOf(mode));
  const notes = DRAFTS.get(mode).draft.draft.notes ?? {};
  const out = {};
  for (const [session, slots] of Object.entries(notes)) {
    out[session] = {
      notes: Object.fromEntries(Object.entries(slots).map(([slot, n]) => [slot, n.text])),
      generatedLines: Object.fromEntries(Object.entries(slots).map(([slot, n]) => [slot, structuredClone(n.lines)])),
    };
  }
  return out;
}

/** The draft's per-slot week-one note instructions (`draft.loads`), which a build preview records (DESIGN.md 4.12, 4.17). */
export function buildDraftLoads(mode = 'hevy') {
  if (!DRAFTS.has(mode)) DRAFTS.set(mode, draftOf(mode));
  return structuredClone(DRAFTS.get(mode).draft.draft.loads ?? []);
}

/** The validator context `apply` re-checks a staged version with (DESIGN.md 4.12, 4.14): recalc mode for a version 2+. */
export function validationContext(plan, head, mode = 'recalc', over = {}) {
  const ctx = { profile: plan.profile, db: DB, rules: RULES, taxonomy: TAXONOMY, resolution: RESOLUTION, phrasebook: null, mode, runAt: plan.header.createdAt, links: structuredClone(LINKS) };
  if (plan.hevy?.mode !== 'local-only') ctx.account = { ...ACCOUNT };
  if (mode !== 'build') {
    ctx.pushed = head?.runtime?.pushed ?? {};
    ctx.userOwned = {};
  }
  return { ...ctx, ...over };
}

/**
 * The next version of `head` (DESIGN.md 6c header; [PRO 2.17]): `change(next)` edits the prescription (and may edit the
 * profile), `changelog` explains it; the stamp is the validator's, against the same inputs apply re-checks with. A
 * decision the validator asks for is accepted in the profile, as at a preview.
 */
export function nextVersion(head, change, changelog, { kind = 'prescription', source = 'recalc', createdAt = PREVIEW_AT } = {}) {
  const next = structuredClone(head);
  change(next);
  next.header = {
    ...next.header,
    version: head.header.version + 1,
    parentVersion: head.header.version,
    kind,
    source,
    rollbackOf: null,
    createdAt,
    appliedAt: null,
    contentHash: contentHash(next.prescription),
    parentHash: head.header.contentHash,
    noteVersion: kind === 'prescription' ? head.header.version + 1 : head.header.noteVersion,
  };
  next.runtime.runCounter = head.runtime.runCounter + 1;
  next.changelog = structuredClone(changelog);
  for (let round = 0; round < 3; round += 1) {
    const result = validatePlan(next, validationContext(next, head));
    if (result.passed === true) {
      next.validation = result.stamp;
      return next;
    }
    const more = acceptedFor(result.findings ?? []);
    if (more.length === 0) throw new Error(`test setup: the next version fails the validator: ${JSON.stringify(result.blocking)}`);
    next.profile.acceptedDecisions.push(...more);
  }
  throw new Error('test setup: the next version does not pass the validator');
}

// ---------------------------------------------------------------------------------------------------------------
// The world: state folder, fake, client.

/** How long a test waits for a request the fake holds open (a "timeout" or "applyThenTimeout" fault). */
export const HELD_MS = 300;

/**
 * A fresh world for one test. `w.hold({method, path, body})`, when set, names the request a fault holds open: that
 * request alone gets the short timeout `HELD_MS` instead of the client's 30 seconds. `w.onWriteError` runs after a
 * write's fetch failed (as when Hevy applied it and the answer was lost). `w.writeSnapshots` holds, for every write
 * request, the journal file as it was on disk when the request left.
 */
export async function world(t, label, { seed = 'empty', variants, start = PREVIEW_AT } = {}) {
  const ts = tempState(t, label);
  const fake = await startFakeHevy({ seed, clock: createFakeClock(start), variants });
  t.after(() => fake.close());
  let clock = Date.parse(start);
  const now = () => clock;
  const sleep = async (ms) => {
    clock += ms;
  };
  const budget = memoryRequestBudget(now);
  const journalFile = path.join(ts.planDir(PLAN_ID), 'journal.json');
  const w = {
    ts,
    fake,
    budget,
    journalFile,
    hold: null,
    onWriteError: null,
    writeSnapshots: [],
    factoryCalls: [],
    now,
    advance(ms) {
      clock += ms;
      fake.control.clock.advance(ms);
    },
    get clock() {
      return clock;
    },
  };
  const fetchImpl = async (url, init = {}) => {
    const method = String(init.method ?? 'GET').toUpperCase();
    const where = new URL(url).pathname;
    if (method !== 'GET') w.writeSnapshots.push({ method, path: where, journal: readJsonOrNull(journalFile) });
    let body = null;
    try {
      body = typeof init.body === 'string' ? JSON.parse(init.body) : null;
    } catch {
      body = null;
    }
    const signals = init.signal ? [init.signal] : [];
    if (typeof w.hold === 'function' && w.hold({ method, path: where, body })) signals.push(AbortSignal.timeout(HELD_MS));
    try {
      return await fetch(url, { ...init, signal: signals.length > 0 ? AbortSignal.any(signals) : undefined });
    } catch (error) {
      if (method !== 'GET' && typeof w.onWriteError === 'function') await w.onWriteError({ method, path: where });
      throw error;
    }
  };
  const open = (allowWrites) => createHevyClient({ key: fake.key, baseUrl: fake.url, testMode: true, allowWrites, fetchImpl, sleep, now, budget });
  /** The factory applyRun gets as `client`. */
  w.client = (opts) => {
    w.factoryCalls.push(structuredClone(opts ?? null));
    return open(opts?.allowWrites === true);
  };
  /** A read-only client, for what a preview reads. */
  w.reader = () => open(false);
  w.writeEnabledClients = () => w.factoryCalls.filter((o) => o?.allowWrites === true).length;
  /** The requests the fake received, as `METHOD /path`. */
  w.lines = () => fake.requests.map((r) => `${r.method} ${r.path}`);
  w.writes = () => fake.requests.filter((r) => r.method !== 'GET');
  /** stageRun with the toy inputs (see the readings above). */
  w.stage = (x) =>
    store('stageRun')(ts.paths, {
      planId: PLAN_ID,
      createdAt: PREVIEW_AT,
      rules: RULES,
      db: DB,
      taxonomy: TAXONOMY,
      resolution: RESOLUTION,
      phrasebook: null,
      account: x.mode === 'local-only' || x.staged?.hevy?.mode === 'local-only' ? null : { ...ACCOUNT },
      userOwned: {},
      ...x,
    });
  /** The build preview of version 1 (DESIGN.md 5.2 `plan-preview`). */
  w.stageBuild = (runId = 'run-0001', over = {}) => {
    const mode = over.mode ?? 'hevy';
    return w.stage({ runId, source: 'build', kind: 'create', head: null, staged: buildVersion(mode), sessions: buildSessions(mode), draftLoads: buildDraftLoads(mode), ...over });
  };
  /** applyRun with the world's client factory, clock and toy inputs. */
  w.apply = (over = {}) =>
    store('applyRun')({
      paths: ts.paths,
      planId: PLAN_ID,
      runId: 'run-0001',
      confirm: true,
      client: w.client,
      nowMs: clock,
      now,
      rules: RULES,
      inputs: inputs(),
      ...over,
    });
  /** The routines a preview reads before a recalculation (the PUT targets' pre-write state). */
  w.read = async (ids) => {
    const reader = w.reader();
    const out = {};
    for (const id of ids) {
      const got = await reader.getRoutine(id);
      assert.equal(got?.status, 'present', `test setup: routine ${id} is in the fake`);
      out[id] = got.routine;
    }
    return out;
  };
  w.head = () => readJsonOrNull(ts.planFile(PLAN_ID));
  w.journal = () => readJsonOrNull(journalFile);
  return w;
}

/**
 * Asserts a refusal (DESIGN.md 5.1 exit 5 or 70, "nothing written"): the EngineError's code and exit, no write request
 * at the fake, no write-enabled client (7.5 step 1), no journal, and every file of the plan folder as it was.
 */
export async function assertRefused(w, run, code, exit) {
  const before = w.ts.planHashes(PLAN_ID);
  const writes = w.writes().length;
  const clients = w.writeEnabledClients();
  await assert.rejects(run, (error) => {
    assert.equal(error?.name, 'EngineError', `expected EngineError ${code}, got ${error?.name}: ${error?.message}`);
    assert.equal(error.code, code, `expected ${code}, got ${error.code}: ${error.message}`);
    assert.equal(error.exit, exit, `${code} exits ${exit}`);
    return true;
  });
  assert.equal(w.writes().length, writes, 'no write request reached Hevy');
  assert.equal(w.writeEnabledClients(), clients, 'no write-enabled client was made (7.5 step 1)');
  assert.equal(w.journal(), null, 'no journal');
  assert.deepEqual(w.ts.planHashes(PLAN_ID), before, 'every file of the plan folder as it was');
}

export function readJsonOrNull(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (error) {
    if (error?.code === 'ENOENT') return null;
    throw error;
  }
}

/** Builds and applies version 1 (a clean build), returning the committed head and the run's token. */
export async function committedBuild(w) {
  const staged = w.stageBuild('run-0001');
  const result = await w.apply({ runId: 'run-0001', token: staged.token });
  assert.equal(result?.applied, true, `test setup: the build applies: ${JSON.stringify(result)}`);
  return { head: w.head(), token: staged.token, staged };
}

/**
 * Stages the recalculation preview of `next` on the committed `head` (DESIGN.md 5.2 `recalc-preview`): the routines
 * the PUTs target are read from the fake first, as the preview reads them.
 */
export async function stageNext(w, head, next, runId, over = {}) {
  const ids = Object.values(head.hevy.bindings)
    .filter((b) => b.status === 'active' || b.status === 'retired')
    .map((b) => b.routineId);
  const reads = await w.read(ids);
  return w.stage({ runId, source: 'recalc', kind: next.header.kind, head, staged: next, reads, ...over });
}

/** A changelog item of [PRO 4.6] covering `paths` (ids `c1`, `c2`, ... as plan.schema.json wants them). */
export function item(kind, paths, scope = {}, n = 1) {
  return { id: `c${n}`, kind, scope, paths, from: null, to: null, reason: { code: kind, params: {} }, rule: 'test', auto: false };
}

/** The first track with a load grid (a loaded exercise), with the slots that use it. */
export function loadedTrack(plan) {
  const [trackId, track] = Object.entries(plan.prescription.tracks).find(([, t]) => t.grid && t.grid.kind === 'linear');
  return { trackId, track };
}

/** A next version that sets a first working load on `trackId` (a calibration, explained by a CALIBRATED item). */
export function calibrated(head, trackId = loadedTrack(head).trackId) {
  const track = head.prescription.tracks[trackId];
  const load = track.grid.base + 4 * track.grid.step;
  return nextVersion(head, (n) => {
    n.prescription.tracks[trackId].rx.load = load;
  }, [item('CALIBRATED', [`/tracks/${trackId}/rx`], { trackId, slots: track.slots })]);
}

/** The routine id of each session of `plan`. */
export function idsOf(plan) {
  return Object.fromEntries(plan.prescription.sessions.map((s) => [s.key, plan.hevy.bindings[s.key]?.routineId ?? null]));
}

/** `runtime.sync.pendingWrites` of a committed plan, sorted; absent means empty ([SYN] 2.7, plan.schema.json). */
export function pendingOf(plan) {
  return [...(plan?.runtime?.sync?.pendingWrites ?? [])].sort();
}

export const WORKOUT_AT = '2026-11-23T18:00:00.000Z';

/**
 * A next version of `head` whose run (`runId`, from the head's runCounter) decided each of `trackIds` ([PRO] 2.16 step
 * 6, 4.2; DESIGN.md 6c `runtime.decisions` and `exposures`): one workout's exposure on every slot of the track,
 * consumed by the decision `<runId>/<trackId>`, whose `stateBefore` is the head's track and whose `stateAfter` is the
 * track with a first working load (grid base plus four steps, or the fifth load of a list grid), with a CALIBRATED
 * item. The track's sessions each get a label PUT, as in every `prescription` version. Set-up input, as a
 * recalculation would hand it to its preview.
 */
export function decidedVersion(head, trackIds) {
  const runId = `run-${String(head.runtime.runCounter + 1).padStart(4, '0')}`;
  const after = {};
  const decisions = {};
  const exposures = {};
  const items = [];
  trackIds.forEach((trackId, i) => {
    const before = head.prescription.tracks[trackId];
    const track = structuredClone(before);
    track.rx.load = before.grid.kind === 'linear' ? before.grid.base + 4 * before.grid.step : before.grid.loads[4];
    track.state = 'PROGRESSING';
    track.stateSince = head.header.version + 1;
    track.lastExposureAt = WORKOUT_AT;
    after[trackId] = track;
    const decisionId = `${runId}/${trackId}`;
    for (const slot of before.slots) {
      exposures[`w-0001@${slot}`] = {
        workoutId: 'w-0001',
        slotKey: slot,
        trackId,
        matchedBy: 'routine',
        startTime: WORKOUT_AT,
        sets: [{ type: 'normal', weightKg: track.rx.load / 100, reps: 8, rpe: null }],
        extras: [],
        droppedSets: 0,
        possiblePlaceholder: false,
        decisionId,
      };
    }
    decisions[decisionId] = {
      trackId,
      runId,
      source: 'rule',
      rulesVersion: RULES.version,
      engineVersion: '1.0.0',
      context: {},
      stateBefore: structuredClone(before),
      basis: before.slots.map((slot) => `w-0001@${slot}`),
      outcome: { kind: 'CALIBRATED', load: track.rx.load },
      stateAfter: structuredClone(track),
      reason: { code: 'CALIBRATED', params: {} },
      repairs: [],
    };
    items.push({ ...item('CALIBRATED', [`/tracks/${trackId}`], { trackId, slots: before.slots }, i + 1), auto: true, rule: 'progression.calibration' });
  });
  return nextVersion(head, (n) => {
    Object.assign(n.prescription.tracks, structuredClone(after));
    Object.assign(n.runtime.decisions, structuredClone(decisions));
    Object.assign(n.runtime.exposures, structuredClone(exposures));
  }, items);
}

/** The sessions whose slots use `trackId`, in session order. */
export function sessionsUsing(plan, trackId) {
  return plan.prescription.sessions.filter((s) => s.slots.some((slot) => slot.trackId === trackId)).map((s) => s.key);
}

/** Every string anywhere in `value`. */
export function stringsIn(value, out = []) {
  if (typeof value === 'string') out.push(value);
  else if (typeof value === 'number') out.push(String(value));
  else if (Array.isArray(value)) value.forEach((v) => stringsIn(v, out));
  else if (value !== null && typeof value === 'object') Object.values(value).forEach((v) => stringsIn(v, out));
  return out;
}

/** Whether `id` (a routine or folder id) appears anywhere in a parsed journal. */
export function journalHolds(journal, id) {
  return journal !== null && stringsIn(journal).includes(String(id));
}

/** The routine POSTs the fake received with this title. */
export function postsTitled(w, title) {
  return w.fake.requests.filter((r) => r.method === 'POST' && r.path === '/v1/routines' && r.body?.routine?.title === title);
}
