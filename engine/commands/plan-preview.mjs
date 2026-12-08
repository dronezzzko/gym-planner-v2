import fs from 'node:fs';
import path from 'node:path';
import { loadLinks } from '../catalog/links.mjs';
import { resolveEntries } from '../catalog/resolve.mjs';
import { loadCatalog } from '../catalog/sync.mjs';
import { kgToC } from '../load/grid.mjs';
import { noteWritten } from '../notes/merge.mjs';
import { personalMarkers } from '../notes/phrasebook.mjs';
import { breathingRule, placeStopLine, renderExerciseNote } from '../notes/render.mjs';
import { analysePool } from '../plan/select.mjs';
import { namedSwapIds, noteSwapsFor, validatePlan } from '../plan/validate.mjs';
import { ENGINE_VERSION } from '../progress/decide.mjs';
import { renderTrack } from '../progress/overlays.mjs';
import { applyCommand, journalSummary, readJournal } from '../store/journal.mjs';
import { findNameClash } from '../store/plan-store.mjs';
import { planDirOf, readHeadOrNull, runDirOf } from '../store/versions.mjs';
import { planWrites, stageRun } from '../store/writeplan.mjs';
import { assignKeys } from '../sync/align.mjs';
import { canonRoutine } from '../sync/canonical.mjs';
import { mergeNotes } from '../sync/reconcile.mjs';
import { canonicalJson, contentHash } from '../util/canonical.mjs';
import { EngineError, fail } from '../util/errors.mjs';
import { readJson, withLock, writeJsonAtomic } from '../util/fsx.mjs';
import { writeAccount } from './_hevy.mjs';
import { LIST_CAPS, capList, pausedResult, warning } from './_output.mjs';
import { customWriteType, exerciseSets } from './_view.mjs';
import { PLAN_PHRASEBOOK_FILE, entryTitle } from './plan-generate.mjs';
import { normName, profileHash, readDraftFile, requirePlan, versionName } from './plan-new.mjs';

/**
 * `plan-preview --plan <id> [--local-only] [--folder-clash same-name]` (DESIGN.md 5.2, 5.3 "preview", 4.19, 8.15,
 * 11.3 step 8): the dry run of a build's save. It stages the run folder `plans/<id>/runs/<run>/` with `stageRun`
 * (every request `apply --confirm` would send, the staged plan file and the token's inputs) and prints what would be
 * created or updated, with the token and the apply command once nothing is open. Nothing is sent to Hevy but reads.
 *
 * What it previews, from the plan folder: a first build (`kind: "create"`, source `build`) from the draft of
 * `plan-generate`; a rebuild in place of a committed plan whose new profile `plan-new --on-clash replace` staged
 * (`kind: "replace"`, source `rebuild`, [PRO 2.21]: sessions map onto the routines by key, tracks that continue
 * unchanged keep their state, their week one included, the notes go through the merge with the user's text); or the
 * first Hevy save of a committed local-only plan (`kind: "create"`). A draft whose profile changed since
 * `plan-generate` (other than its name) is refused (`INPUT_INVALID`, `details.need: "plan-generate"`). With an open
 * journal it stages nothing and returns `pendingApply`.
 *
 * Hevy mode reads the account (`GET /v1/user`, cached in `.cache/hevy/user.json` so `apply` re-validates with the
 * same Pro status), every page of the routine folders (the name clash of 8.15: a folder with the plan's name that is
 * not the plan's own raises the `name-clash` question, options `rename`, `version` with the suggested name and
 * `same-name`, unless `--folder-clash same-name` records those folders), every routine on a free account (C20's
 * count) and, on a rebuild, each of the plan's routines (the PUT targets' pre-write state and every managed note's
 * `written` measure). A paused read stages nothing (`continue: true`). `--local-only` reads nothing.
 *
 * The note step renders every managed note as `assembleDraft` does (on a rebuild merged into Hevy's current note,
 * `mergeNotes`), then `validatePlan` runs in build mode on the staged plan with its tracks' week-one note instructions
 * (`weekOneLoads`, recorded for `apply` as `draftLoads`), against the current profile, rules, database, resolution,
 * phrasebook and account. A failing plan stages nothing and exits 1 (`VALIDATION_FAILED`, `details.findings` its
 * blocking findings, at most 40). Files: only the run folder,
 * `preview.json` (`stageRun`) and, for a translated plan, `phrasebook.json`, the phrasebook the staged plan's
 * `versions.phrasebook` names, which `apply` commits as the plan's; the plan's own `phrasebook.json` is left as the
 * head has it. On a rebuild a routine C14's
 * `NOTE_AT_CAP` holds back is left out of the writes (warning `NOTE_AT_CAP`), and a note whose refresh the hard cap
 * skips is reported (`NOTE_REFRESH_SKIPPED`).
 * @param {{plan: string, 'local-only'?: true, 'folder-clash'?: 'same-name'}} flags
 * @param {import('./_context.mjs').CommandContext} ctx
 */
export async function run(flags, ctx) {
  const { paths } = ctx;
  const planId = flags.plan;
  requirePlan(paths, planId);
  const local = flags['local-only'] === true;
  const journal = readJournal(paths, planId);
  if (journal !== null) return pendingResult(planId, journal, local);
  return withLock(planDirOf(paths, planId), () => preview(ctx, { planId, local, sameName: flags['folder-clash'] === 'same-name' }));
}

const SESSION_REFRESH = Object.freeze(['HOW', 'SWAP']);
const STOP_LABEL = 'STOP';
const NAME_CLASH_ID = 'name-clash';
const REBUILD_RULE = 'build.rebuild';

async function preview(ctx, x) {
  const { paths } = ctx;
  const { planId, local } = x;
  const journal = readJournal(paths, planId);
  if (journal !== null) return pendingResult(planId, journal, local);
  const head = readHeadOrNull(paths, planId);
  const job = jobOf(ctx, planId, head, local);
  if (job.kind === 'none') return nothingToPreview(planId, head, local);

  const R = ctx.rules();
  const taxonomy = ctx.taxonomy();
  const db = ctx.database();
  const catalog = local ? null : loadCatalog(paths);
  if (!local && catalog === null) {
    fail('CATALOG_EMPTY', 'There is no synced exercise catalog, so the plan\'s exercises cannot be checked against your Hevy account; run catalog-sync, then plan-generate and the preview again. Nothing was read or staged.', { planId, need: 'catalog-sync' });
  }
  const links = loadLinks(paths);
  const resolution = resolveEntries(db, catalog, links, taxonomy);
  const profile = job.profile;
  const phrasebook = profile.language === 'en' ? null : job.phrasebook;
  const createdAt = ctx.nowIso();
  const runCounter = (head?.runtime?.runCounter ?? 0) + 1;
  const runId = `run-${String(runCounter).padStart(4, '0')}`;

  const clashLocal = findNameClash(paths, profile.planName, [], { planId });
  if (clashLocal !== null) {
    fail('PLAN_NAME_CLASH', `Another local plan (${clashLocal.planId}) is already named "${clashLocal.name}"; rename this plan or replace that one.`, {
      planId,
      clash: clashLocal,
    });
  }

  const reads = local ? { account: null, folders: [], routines: null, current: {}, deleted: [] } : await readHevy(ctx, head, job);
  if (reads.paused) return reads.paused;
  const mode = local ? 'local-only' : 'hevy';

  const { staged, continued } = stagedPlan({ job, head, profile, phrasebook, mode, createdAt, runCounter, R, db, taxonomy, planId });
  const draftLoads = weekOneLoads(staged, job.draftLoads, continued);
  const instructions = new Map(draftLoads.map((l) => [l.slot, l.instruction]));
  const step = renderNotes(staged, { db, R, taxonomy, resolution, profile, phrasebook, instructions, localOnly: mode === 'local-only' });
  const replace = job.kind === 'replace' && mode === 'hevy';
  const merged = replace ? mergeStep(staged, head, step, reads, R) : null;
  const written = merged === null ? null : merged.written;

  const entries0 = planWrites(head, staged, reads.deleted, { mode, rules: R, resolution, isPro: reads.account?.isPro });
  const retiredCount = reads.routines === null ? null : retiredCountOf(staged, entries0, reads.routines);
  const vctx = {
    profile,
    db,
    rules: R,
    taxonomy,
    resolution,
    phrasebook,
    mode: 'build',
    runAt: createdAt,
  };
  if (catalog !== null) vctx.catalog = catalog;
  vctx.links = links;
  if (reads.account !== null) vctx.account = { isPro: reads.account.isPro };
  if (retiredCount !== null) vctx.retiredCount = retiredCount;
  if (job.kind === 'replace') vctx.pushed = head.runtime?.pushed ?? {};
  if (written !== null) vctx.written = written;
  const plan = draftLoads.length > 0 ? { ...staged, draft: { loads: draftLoads } } : staged;
  const result = validatePlan(plan, vctx);
  const truncated = {};
  const blocking = listOf(result.blocking);
  if (result.passed !== true) {
    const findings = listOf(result.findings)
      .filter((f) => (f.severity === 'block' || f.severity === 'decision') && f.accepted !== true && f.code !== 'NOTE_AT_CAP')
      .map((f) => ({ code: f.code, severity: f.severity, scope: f.scope ?? {}, params: f.params ?? {} }));
    const data = previewData({ runId: null, token: null, mode, kind: job.kind, changes: [], notes: [], questions: [], preview: null, passed: false, blocking, truncated, planId });
    return {
      data,
      truncated,
      failure: {
        code: 'VALIDATION_FAILED',
        message: `The plan does not pass the validator (${blocking.length} blocking finding${blocking.length === 1 ? '' : 's'}), so nothing was staged; fix them and run the preview again.`,
        details: { findings: findings.slice(0, LIST_CAPS.findings), count: findings.length },
      },
    };
  }

  const warnings = [];
  const held = replace ? heldSessions(result.findings, warnings) : [];
  if (merged !== null) refreshSkipped(merged.sessions, held, warnings);
  const questions = [...(merged?.questions ?? [])];
  const folderIds = local ? [] : clashingFolders(reads.folders, profile.planName, head?.hevy?.folderId ?? null);
  if (folderIds.length > 0 && !x.sameName) questions.unshift(nameClashQuestion(paths, profile.planName, reads.folders));
  if (questions.length === 0) staged.validation = result.stamp;

  const sessions = sessionNotes(step, merged, R);
  stageRunPhrasebook(paths, planId, runId, phrasebook);
  const stagedRun = stageRun(paths, {
    planId,
    runId,
    createdAt,
    source: job.source,
    kind: job.kind,
    mode,
    head,
    staged,
    rules: R,
    sessions,
    reads: reads.current,
    deleted: reads.deleted,
    held,
    db,
    taxonomy,
    resolution,
    phrasebook,
    markers: personalMarkers(profile, taxonomy, phrasebook, db),
    userOwned: {},
    ...(written === null ? {} : { written }),
    draftLoads,
    account: reads.account === null ? null : { isPro: reads.account.isPro },
    retiredCount,
    folderClash: folderIds.length > 0 && x.sameName ? { choice: 'same-name', folderIds } : null,
    questions,
  });
  const changes = job.kind === 'replace' ? changesOf(head, staged, { db, R, resolution }) : [];
  const notes = merged === null ? [] : noteChanges(head, staged, merged.sessions);
  const data = previewData({
    runId,
    token: stagedRun.token,
    mode,
    kind: job.kind,
    changes: capList(changes, LIST_CAPS.findings, 'changes', truncated),
    notes: capList(notes, LIST_CAPS.findings, 'notes', truncated),
    questions,
    preview: stagedRun.preview,
    passed: true,
    blocking,
    truncated,
    planId,
  });
  return { data, warnings, truncated };
}

// ---------------------------------------------------------------------------------------------------------------
// What the run previews

function jobOf(ctx, planId, head, local) {
  const { paths } = ctx;
  const draft = readDraftFile(paths, planId, 'draft');
  const build = readDraftFile(paths, planId, 'build');
  const staged = readDraftFile(paths, planId, 'profile');
  const rebuildStaged = head !== null && isObject(build) && build.headVersion === head.header.version;
  if (head === null || rebuildStaged) {
    if (!isObject(draft) || !isObject(build) || !isObject(staged) || typeof build.profileSha256 !== 'string') {
      needGenerate(planId, 'no draft has been generated from its staged profile yet');
    }
    if (build.profileSha256 !== profileHash(staged)) needGenerate(planId, 'its profile changed since the draft was generated');
    if (head !== null && head.hevy?.mode !== 'local-only' && local) localOnlyRefused(planId);
    return {
      kind: head === null ? 'create' : 'replace',
      source: head === null ? 'build' : 'rebuild',
      profile: staged,
      prescription: draft.prescription,
      draftLoads: listOf(draft.draft?.loads).filter(isObject),
      phrasebook: readDraftFile(paths, planId, 'phrasebook'),
    };
  }
  if (head.hevy?.mode === 'local-only' && !local) {
    const loads = isObject(draft) && contentHash(draft.prescription ?? null) === contentHash(head.prescription) ? listOf(draft.draft?.loads).filter(isObject) : [];
    const renamed = isObject(staged) && profileHash(staged) === profileHash(head.profile);
    return {
      kind: 'create',
      source: 'build',
      profile: renamed ? staged : head.profile,
      prescription: head.prescription,
      draftLoads: loads,
      phrasebook: committedPhrasebook(paths, planId),
    };
  }
  if (head.hevy?.mode !== 'local-only' && local) localOnlyRefused(planId);
  return { kind: 'none' };
}

function needGenerate(planId, why) {
  fail('INPUT_INVALID', `Plan ${planId} cannot be previewed: ${why}. Run plan-generate --plan ${planId} first.`, { planId, need: 'plan-generate' });
}

function localOnlyRefused(planId) {
  fail('INPUT_INVALID', `Plan ${planId} is saved in Hevy, so it cannot be saved locally only; preview it without --local-only.`, { planId, flag: '--local-only' });
}

// The committed head's phrasebook, which `apply` installed at its commit.
function committedPhrasebook(paths, planId) {
  try {
    return readJson(path.join(planDirOf(paths, planId), PLAN_PHRASEBOOK_FILE));
  } catch (error) {
    if (error instanceof EngineError && error.code === 'INPUT_NOT_FOUND') return null;
    throw error;
  }
}

function pendingResult(planId, journal, local) {
  const pendingApply = journalSummary(planId, journal);
  return { data: { runId: null, mode: local ? 'local-only' : 'hevy', kind: 'none', pendingApply } };
}

function nothingToPreview(planId, head, local) {
  return {
    data: { runId: null, mode: local ? 'local-only' : head?.hevy?.mode ?? 'hevy', kind: 'none', changes: [], notes: [], proposals: [], questions: [], writes: [], retire: [], validation: { passed: true, blocking: [] } },
    warnings: [
      warning(
        'NOTHING_TO_PREVIEW',
        `Plan ${planId} is already saved and no rebuild is staged: run recalculate-plan to update it, or plan-new --on-clash replace and plan-generate to rebuild it.`,
        { planId },
      ),
    ],
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Hevy reads

async function readHevy(ctx, head, job) {
  const client = ctx.hevy();
  const account = await client.getUserInfo();
  writeAccount(ctx.paths, account, ctx.now());
  const folders = await client.listAll('routine_folders');
  if (!folders.complete) return { paused: pausedResult({}, folders.waitSec, folders.reason ?? null) };
  let routines = null;
  if (account.isPro !== true) {
    const all = await client.listAll('routines');
    if (!all.complete) return { paused: pausedResult({}, all.waitSec, all.reason ?? null) };
    routines = all.items.map((r) => String(r?.id ?? '')).filter((id) => id !== '');
  }
  const current = {};
  const deleted = [];
  if (job.kind === 'replace') {
    for (const id of planRoutineIds(head)) {
      const got = await client.getRoutine(id);
      if (got.status === 'present') current[id] = got.routine;
      else deleted.push(id);
    }
  }
  return { account, folders: listOf(folders.items).filter(isObject), routines, current, deleted };
}

function planRoutineIds(head) {
  const ids = new Set();
  for (const b of Object.values(head?.hevy?.bindings ?? {})) {
    if (isObject(b) && typeof b.routineId === 'string' && b.routineId !== '' && (b.status === 'active' || b.status === 'retired')) ids.add(b.routineId);
  }
  for (const id of Object.keys(head?.hevy?.retired ?? {})) ids.add(id);
  return [...ids].sort();
}

function clashingFolders(folders, name, ownFolderId) {
  const want = normName(name);
  return folders
    .filter((f) => typeof f.title === 'string' && normName(f.title) === want && !(ownFolderId !== null && f.id === ownFolderId) && Number.isSafeInteger(f.id))
    .map((f) => f.id)
    .sort((a, b) => a - b);
}

// DESIGN.md 8.15 and 5.3: the question asked before any token is issued while a folder that is not the plan's own
// carries its name; each option is a defined command sequence of the skill.
function nameClashQuestion(paths, name, folders) {
  const versioned = versionName(paths, name, folders);
  return {
    id: NAME_CLASH_ID,
    kind: NAME_CLASH_ID,
    header: 'Plan name',
    text: `Your Hevy account already has a routine folder named "${name}". Hevy cannot rename folders later, so choose how to save this plan.`,
    options: [
      { id: 'rename', label: 'Rename plan', description: 'Give the plan a new name before saving.' },
      { id: 'version', label: 'Version it', description: `Save it as "${versioned}".`, name: versioned },
      { id: 'same-name', label: 'Use same name', description: 'Save it in a second folder with the same name.' },
    ],
    recommended: 'rename',
  };
}

// C20's count (DESIGN.md 4.12 `retiredCount`): the routines of the account that will hold no active session of this
// plan after the write.
function retiredCountOf(staged, entries, routineIds) {
  const ours = new Set();
  const bindings = staged.hevy?.bindings ?? {};
  for (const s of listOf(staged.prescription?.sessions)) {
    const b = bindings[s.key];
    if (s.status !== 'retired' && isObject(b) && b.status === 'active' && typeof b.routineId === 'string') ours.add(b.routineId);
  }
  for (const e of entries) if ((e.kind === 'unretire' || e.kind === 'reuse') && typeof e.routineId === 'string') ours.add(e.routineId);
  return routineIds.filter((id) => !ours.has(id)).length;
}

// ---------------------------------------------------------------------------------------------------------------
// The staged plan file

// The staged plan file, and the ids of the tracks it continues from the head (a rebuild's, `rebuildPrescription`;
// none otherwise).
function stagedPlan(c) {
  const { job, head, profile, phrasebook, mode, createdAt, runCounter, R, db, taxonomy, planId } = c;
  const version = head === null ? 1 : head.header.version + 1;
  const { prescription, changelog, continued } = job.kind === 'replace'
    ? rebuildPrescription(head, job.prescription, version)
    : { prescription: structuredClone(job.prescription), changelog: [], continued: new Set() };
  const pbHash = phrasebook === null ? null : phrasebookHash(phrasebook);
  const runtime = head === null ? freshRuntime(createdAt) : structuredClone(head.runtime);
  runtime.runCounter = runCounter;
  const hevy = head === null
    ? { mode, folderId: null, folderTitle: null, bindings: {}, retired: {}, customTemplates: {} }
    : { ...structuredClone(head.hevy), mode };
  const staged = {
    schema: 'plan/1',
    planId,
    name: profile.planName,
    header: {
      version,
      parentVersion: head === null ? null : head.header.version,
      kind: 'prescription',
      source: job.source,
      rollbackOf: null,
      createdAt,
      appliedAt: null,
      contentHash: contentHash(prescription),
      parentHash: head === null ? null : head.header.contentHash,
      engineVersion: ENGINE_VERSION,
      noteVersion: version,
      verification: 'not_written',
    },
    versions: {
      database: { version: db.version, hash: db.hash },
      rules: { version: R.version, hash: R.hash },
      taxonomy: { version: taxonomy.taxonomyVersion },
      phrasebook: phrasebook === null ? null : { lang: phrasebook.lang, hash: pbHash },
    },
    profile: structuredClone(profile),
    prescription,
    hevy,
    notes: { language: profile.language, budgetChars: R.get('notes.exerciseBudgetChars'), phrasebookHash: pbHash },
    runtime,
    validation: null,
    changelog,
  };
  return { staged, continued };
}

function freshRuntime(at) {
  return {
    runCounter: 0,
    activeFrom: at,
    ledger: {},
    exposures: {},
    decisions: {},
    pushed: {},
    sync: { policy: { rangeClearedByAuto: null }, observations: {}, lastRunAt: null, lastWorkoutAt: null },
    proposals: {},
    questions: {},
    snoozes: {},
  };
}

/**
 * The prescription of a rebuild ([PRO 2.21]): the draft's sessions and slots, under their own keys; a draft track
 * that continues a live track of the head unchanged (same template, method, base rep range, unit and grid) keeps that
 * track's id and progression state, taking the draft's sets and effort; every other draft track starts fresh under an
 * id the head never used; a head track that does not continue is retired (kept for history and rollback, no slots).
 * Pain reductions on continuing tracks stay; other temporary states end. One `RESTRUCTURE` item explains the change.
 * `continued`: the ids of the head's tracks that continue.
 */
function rebuildPrescription(head, drafted, version) {
  const headTracks = isObject(head.prescription?.tracks) ? head.prescription.tracks : {};
  const draftTracks = isObject(drafted?.tracks) ? drafted.tracks : {};
  const live = Object.values(headTracks).filter((t) => isObject(t) && t.state !== 'RETIRED');
  const idOf = new Map();
  const tracks = {};
  for (const id of Object.keys(draftTracks).sort()) {
    const t = draftTracks[id];
    const match = live.find((h) => !Object.hasOwn(tracks, h.trackId) && continues(h, t));
    if (match === undefined) continue;
    idOf.set(id, match.trackId);
    tracks[match.trackId] = continuedTrack(match, t);
  }
  const taken = new Set([...Object.keys(headTracks), ...Object.keys(tracks)]);
  for (const id of Object.keys(draftTracks).sort()) {
    if (idOf.has(id)) continue;
    const t = draftTracks[id];
    let fresh = id;
    for (let n = 2; taken.has(fresh); n += 1) fresh = `tr-${t.templateId}-${n}`;
    taken.add(fresh);
    idOf.set(id, fresh);
    tracks[fresh] = { ...structuredClone(t), trackId: fresh, stateSince: version };
  }
  for (const [id, h] of Object.entries(headTracks)) {
    if (Object.hasOwn(tracks, id)) continue;
    tracks[id] = h.state === 'RETIRED' ? structuredClone(h) : { ...structuredClone(h), slots: [], state: 'RETIRED', stateSince: version, pending: null };
  }
  const sessions = structuredClone(listOf(drafted?.sessions));
  for (const s of sessions) for (const slot of listOf(s.slots)) if (idOf.has(slot.trackId)) slot.trackId = idOf.get(slot.trackId);
  const continued = new Set([...idOf.values()].filter((id) => Object.hasOwn(headTracks, id)));
  const overlays = {};
  for (const [id, o] of Object.entries(head.prescription?.overlays ?? {})) {
    const scoped = listOf(o?.scope?.tracks);
    if (o?.kind === 'PAIN_REDUCTION' && scoped.length > 0 && scoped.every((t) => continued.has(t))) overlays[id] = structuredClone(o);
  }
  const planState = { ...structuredClone(head.prescription?.planState ?? {}), state: 'ACTIVE' };
  const prescription = { sessions, tracks: sortedObject(tracks), overlays, planState };
  const changelog = [{
    id: 'c1',
    kind: 'RESTRUCTURE',
    scope: { sessions: sessions.map((s) => s.key) },
    paths: ['/sessions', '/tracks', '/overlays'],
    from: { sessions: listOf(head.prescription?.sessions).filter((s) => s?.status !== 'retired').length },
    to: { sessions: sessions.length },
    reason: { code: 'REBUILD', params: {} },
    rule: REBUILD_RULE,
    auto: false,
  }];
  return { prescription, changelog, continued };
}

function continues(h, t) {
  return h.templateId === t.templateId && h.method === t.method && canonicalJson(baseRange(h)) === canonicalJson(baseRange(t))
    && h.unit === t.unit && canonicalJson(h.grid ?? null) === canonicalJson(t.grid ?? null);
}

function baseRange(track) {
  return track?.base?.repRange ?? track?.rx?.repRange ?? null;
}

// A continuing track keeps its state (load, target, counters, ceiling, history) and takes the rebuild's sets and
// effort, the only base values that may differ while its template, method and range stay.
function continuedTrack(old, generated) {
  const track = { ...structuredClone(old), slots: [...listOf(generated.slots)] };
  track.base = { ...structuredClone(old.base ?? {}), sets: generated.base?.sets ?? old.base?.sets, effort: structuredClone(generated.base?.effort ?? old.base?.effort) };
  track.rx = { ...track.rx, sets: generated.rx?.sets ?? track.rx.sets, effort: structuredClone(generated.rx?.effort ?? track.rx.effort) };
  if (track.method === 'top_backoff') {
    const n = track.rx.sets;
    if (n <= 1) track.rx.backoff = null;
    else if (isObject(track.rx.backoff)) track.rx.backoff = { ...track.rx.backoff, sets: n - 1 };
    else if (isObject(generated.rx?.backoff)) track.rx.backoff = { ...structuredClone(generated.rx.backoff), sets: n - 1, load: null };
  }
  return track;
}

// The phrasebook the staged plan is rendered and stamped with (`versions.phrasebook`), kept in the run folder for
// `apply` to re-validate with and commit beside `plan.json`: a preview changes nothing outside its run folder (5.2),
// so an unapplied rebuild in another language leaves the head's own phrasebook in place. A run re-staged in English
// keeps no phrasebook of an earlier preview of the same run. Written before `stageRun`, which records its hash in
// preview.json for the token (`readRunPhrasebook`).
function stageRunPhrasebook(paths, planId, runId, phrasebook) {
  const file = path.join(runDirOf(paths, planId, runId), PLAN_PHRASEBOOK_FILE);
  if (phrasebook === null) fs.rmSync(file, { force: true });
  else writeJsonAtomic(file, phrasebook);
}

// ---------------------------------------------------------------------------------------------------------------
// The note step

/**
 * The run's week-one note instructions by slot (4.12, 4.17 `draftLoads`), which the note step renders, the validator
 * checks and `apply` re-validates with: for each managed slot of an active session of the staged plan, its track's own
 * `weekOne` ([STR K3]; `decide` removes it at the track's first exposure), as `assembleDraft` records a draft's and
 * every later run renders it, with the track's load, unit, state and confidence. A first build's list is the draft's
 * `draft.loads`. A track a rebuild continues ([PRO 2.21], `continued`) keeps its own week one, or none, never the
 * draft's: the draft knows nothing of the head, so with the known lifts cleared it would tell the lifter to find the
 * weight of a load the plan already holds (routed follow-up of the Stage 7 suite fix: a continuing load never gets the
 * find-your-weight instruction); such a slot has no starting-load `status` or `flags`, and every other slot keeps those
 * of the draft's entry for it. The first Hevy save of a plan kept locally only renders its committed tracks' week one
 * too, also once a check-in has moved the plan on from its draft (`drafted` empty).
 * @param {object} staged the staged plan
 * @param {object[]} drafted the draft's `draft.loads` (empty when the draft does not describe the staged tracks)
 * @param {Set<string>} continued
 * @returns {{slot: string, trackId: string, load: number | null, unit: string, state: string, status: string | null,
 *   confidence: string | null, instruction: object | null, flags: string[]}[]}
 */
function weekOneLoads(staged, drafted, continued) {
  const fromDraft = new Map(drafted.filter((l) => typeof l.slot === 'string').map((l) => [l.slot, l]));
  const tracks = isObject(staged.prescription?.tracks) ? staged.prescription.tracks : {};
  const out = [];
  for (const s of listOf(staged.prescription?.sessions)) {
    if (s.status === 'retired') continue;
    for (const slot of listOf(s.slots)) {
      const track = tracks[slot.trackId];
      if (slot.managed === false || !isObject(track)) continue;
      const own = continued.has(slot.trackId) ? null : fromDraft.get(slot.key) ?? null;
      out.push({
        slot: slot.key,
        trackId: slot.trackId,
        load: track.rx?.load ?? null,
        unit: track.unit,
        state: track.state,
        status: own?.status ?? null,
        confidence: track.confidence ?? null,
        instruction: isObject(track.weekOne) ? structuredClone(track.weekOne) : null,
        flags: [...listOf(own?.flags)],
      });
    }
  }
  return out;
}

/**
 * Every managed note of the staged plan rendered as `assembleDraft` renders it (DESIGN.md 8.16, 10.1): without and
 * with the STOP line, from the rendered track, the SWAP line's two options (`noteSwapsFor`, D-088), the slot's
 * cautions, the joint stress at the reported regions and the slot's week-one note instruction (`weekOneLoads`); and the
 * inputs each HOW and SWAP line is rendered from (10.6 `generatedInputs`, the SWAP line's named swaps in line order). A
 * plan saved locally only (`c.localOnly`: `--local-only`) gives recalculate-plan no logged sets, so no big step is ever
 * asked about: its PROGRESS line restarts at the shown range's floor with the down rule (`renderTrack` and
 * `renderExerciseNote` `localOnly`; Stage 6 finding p7-local-only/final/FR-02).
 */
function renderNotes(plan, c) {
  const { db, R, profile } = c;
  const pool = analysePool({ profile, db, rules: R, taxonomy: c.taxonomy, resolution: c.resolution });
  const bodyweightKg = Number.isFinite(profile?.bodyweight?.kg) ? profile.bodyweight.kg : null;
  const overlays = plan.prescription.overlays ?? {};
  const localOnly = c.localOnly === true;
  const out = new Map();
  for (const s of listOf(plan.prescription.sessions)) {
    if (s.status === 'retired') continue;
    const rendered = new Map();
    const contexts = new Map();
    const inputs = {};
    for (const slot of listOf(s.slots)) {
      if (slot.managed === false || slot.noteMode === 'user') continue;
      const entry = db.entries.get(slot.entryId) ?? null;
      const track = plan.prescription.tracks[slot.trackId];
      const swaps = noteSwapsFor(entry, {
        selfId: slot.entryId,
        alternatives: slot.alternatives,
        sessionEntryIds: s.slots.map((y) => y.entryId),
        inPool: (id) => pool.byId.has(id),
        db,
      }, (id) => entryTitle(db.entries.get(id), c.resolution, id));
      const bodyweightC = bodyweightKg === null ? null : kgToC(bodyweightKg, track.unit, R);
      const nctx = {
        entry,
        rx: renderTrack(track, overlays, R, { entry, bodyweightC, localOnly }),
        unit: track.unit,
        swaps,
        instruction: c.instructions.get(slot.key) ?? null,
        cautionIds: [...listOf(slot.cautionIds)],
        stressByRegion: entry === null ? {} : (pool.mods.get(entry.id)?.stressByRegion ?? {}),
        safetyLine: false,
        breathing: breathingRule(profile),
        localOnly,
        carried: {},
        userOwned: [],
        phrasebook: c.phrasebook,
        R,
      };
      contexts.set(slot.key, nctx);
      const without = renderExerciseNote(slot, nctx);
      rendered.set(slot.key, { without, with: renderExerciseNote(slot, { ...nctx, safetyLine: true }) });
      const swapIds = namedSwapIds(without.lines.SWAP, swaps, c.phrasebook);
      inputs[slot.key] = { cautionIds: [...listOf(slot.cautionIds)], swapIds, databaseVersion: db.version ?? null, phrasebookHash: c.phrasebook === null ? null : phrasebookHash(c.phrasebook) };
    }
    out.set(s.key, { session: s, rendered, contexts, inputs });
  }
  return out;
}

// The note of each slot once the STOP line is placed (10.1): the note with the line, or at level 3 with the line
// outside the budget, on the slot `placeStopLine` names.
function finalLines(entry, placed) {
  const out = {};
  for (const [key, r] of entry.rendered) {
    let note = r.without;
    if (placed && placed.slot === key) {
      note = placed.mode === 'overBudget' ? renderExerciseNote(slotOf(entry.session, key), { ...entry.contexts.get(key), safetyLine: true, stopOutsideBudget: true }) : r.with;
    }
    out[key] = note;
  }
  return out;
}

function sessionNotes(step, merged, R) {
  const out = {};
  for (const [key, entry] of step) {
    const m = merged?.sessions?.[key];
    if (isObject(m) && m.status === 'merged') {
      out[key] = {
        notes: Object.fromEntries(Object.entries(m.notes).map(([slot, n]) => [slot, n.note])),
        generatedLines: structuredClone(m.generatedLines),
        generatedInputs: structuredClone(entry.inputs),
      };
      continue;
    }
    if (isObject(m)) {
      out[key] = { generatedInputs: structuredClone(entry.inputs) };
      continue;
    }
    const lines = finalLines(entry, placeStopLine(entry.session, entry.rendered, R));
    out[key] = {
      notes: Object.fromEntries(Object.entries(lines).map(([slot, n]) => [slot, n.text])),
      generatedLines: Object.fromEntries(Object.entries(lines).map(([slot, n]) => [slot, structuredClone(n.lines)])),
      generatedInputs: structuredClone(entry.inputs),
    };
  }
  return out;
}

/**
 * The rebuild's merge with Hevy's current notes ([PRO 2.18, 2.21]; [SYN 2.3.8]): for each session bound to a
 * routine the preview read, Hevy's exercises are keyed to the head's slots by aligning them with its last pushed
 * baseline; a slot key the head's session had takes that exercise's note and the head's stored lines (when the
 * exercise changed, its new lines replace ours there and the user's text stays), and a new slot key starts empty. Each
 * managed note gets its `NoteWritten` measure (4.18 `noteWritten`), the STOP line is placed with it, and `mergeNotes`
 * gives the notes to send and the lines to store. HOW and SWAP are rendered fresh at a build, so every label is
 * refreshed where our line is intact.
 */
function mergeStep(staged, head, step, reads, R) {
  const bindings = head.hevy?.bindings ?? {};
  const refreshableLabels = listOf(R.get('notes.refreshableLabels'));
  const safetyLabels = listOf(R.get('notes.safetyLabels'));
  const report = { routines: [] };
  const rebased = { routines: [], adoptedSlots: [], adopted: [] };
  const written = {};
  const lines = {};
  const refreshable = {};
  const writes = [];
  for (const [key, entry] of step) {
    const b = bindings[key];
    const routineId = isObject(b) && b.status === 'active' ? b.routineId : null;
    const read = routineId === null ? null : reads.current[routineId];
    if (!isObject(read)) continue;
    const C = canonRoutine(read);
    const pushed = head.runtime?.pushed?.[key] ?? {};
    const ack = acknowledged(pushed.baseline, C);
    const headSlots = new Set(listOf(sessionOfPlan(head, key)?.slots).map((slot) => slot.key));
    const noteByKey = new Map();
    ack.forEach((e, j) => {
      if (typeof e.trackKey === 'string' && !noteByKey.has(e.trackKey)) noteByKey.set(e.trackKey, C.exercises[j]?.note ?? null);
    });
    const baselineNote = new Map(listOf(pushed.baseline?.exercises).filter((e) => typeof e?.trackKey === 'string').map((e) => [e.trackKey, e.note ?? null]));
    const stored = isObject(pushed.generatedLines) ? pushed.generatedLines : {};
    written[key] = {};
    refreshable[key] = {};
    for (const [slotKey, r] of entry.rendered) {
      const known = headSlots.has(slotKey);
      if (!known) rebased.adoptedSlots.push(slotKey);
      const current = known ? (noteByKey.has(slotKey) ? noteByKey.get(slotKey) : baselineNote.get(slotKey) ?? null) : null;
      const last = known ? (isObject(stored[slotKey]) ? stored[slotKey] : {}) : {};
      const refresh = [...new Set([...refreshableLabels, ...SESSION_REFRESH])];
      refreshable[key][slotKey] = [...SESSION_REFRESH];
      written[key][slotKey] = noteWritten(
        { last, current, next: { without: r.without.lines, with: r.with.lines }, stop: r.with.lines[STOP_LABEL], refreshable: known ? refresh : Object.keys(r.with.lines), safetyLabels, answers: {} },
        R,
      );
    }
    const placed = placeStopLine(entry.session, entry.rendered, R, written[key]);
    lines[key] = Object.fromEntries(Object.entries(finalLines(entry, placed)).map(([slotKey, n]) => [slotKey, n.lines]));
    report.routines.push({ session: key, routineId, current: C, unexplained: false });
    rebased.routines.push({ session: key, status: 'resolved', routineId, acknowledge: { exercises: ack } });
    writes.push(key);
  }
  const result = mergeNotes(staged, report, rebased, { lines, refreshable, writes, rules: R, written });
  return { written, sessions: result.sessions, questions: result.questions };
}

// Hevy's current exercises keyed to the slots of the routine as last pushed (the baseline's `trackKey`s), by
// template and order [SYN 2.3.4]: what the merge reads each managed note from.
function acknowledged(baseline, C) {
  const B = listOf(baseline?.exercises);
  const cx = listOf(C?.exercises);
  if (B.length === 0) return cx.map(() => ({ trackKey: null }));
  const { refKeys, otherKeys } = assignKeys(B, cx);
  return cx.map((_, j) => {
    const i = refKeys.indexOf(otherKeys[j]);
    return { trackKey: i < 0 ? null : (B[i].trackKey ?? null) };
  });
}

function heldSessions(findings, warnings) {
  const held = new Set();
  for (const f of listOf(findings)) {
    if (f.code !== 'NOTE_AT_CAP' || typeof f.scope?.session !== 'string') continue;
    held.add(f.scope.session);
    warnings.push(
      warning(
        'NOTE_AT_CAP',
        `Routine ${f.scope.session} is held back: the note of ${f.scope.slot} is at Hevy's note limit and its ${listOf(f.params?.labels).join(', ')} line carries a safety change; shorten that note in the app, then preview again.`,
        { session: f.scope.session, slot: f.scope.slot ?? null, labels: [...listOf(f.params?.labels)] },
      ),
    );
  }
  return [...held].sort();
}

function refreshSkipped(sessions, held, warnings) {
  for (const [session, m] of Object.entries(sessions ?? {})) {
    if (held.includes(session) || !isObject(m?.notes)) continue;
    for (const [slot, n] of Object.entries(m.notes)) {
      const labels = listOf(n?.skipped);
      if (n?.hardCap !== true || labels.length === 0) continue;
      warnings.push(
        warning('NOTE_REFRESH_SKIPPED', `The note of ${slot} in routine ${session} is at Hevy's note limit, so its ${labels.join(', ')} line is sent as Hevy holds it.`, {
          session,
          slot,
          labels: [...labels],
        }),
      );
    }
  }
}

// ---------------------------------------------------------------------------------------------------------------
// The preview's data (DESIGN.md 5.3). A custom-exercise write (`kind` "template") also gives `type`, the exercise type
// its POST creates and Hevy never lets anyone change, so the skill names it when it asks for consent (R-04-040).

function previewData(x) {
  const writes = [];
  const retire = [];
  const p = x.preview;
  if (isObject(p)) {
    p.entries.forEach((e, i) => {
      const title = p.requests[i]?.title ?? e.title ?? null;
      writes.push({ op: e.op, kind: e.kind, title, permanent: e.op === 'POST', ...(e.kind === 'template' ? { type: customWriteType(p.requests[i]) } : {}) });
      if (e.kind === 'retire') retire.push(title);
    });
  }
  const data = { runId: x.runId };
  if (typeof x.token === 'string') data.token = x.token;
  Object.assign(data, {
    mode: x.mode,
    kind: x.kind,
    changes: x.changes,
    notes: x.notes,
    proposals: [],
    questions: x.questions,
    writes,
    retire,
    validation: { passed: x.passed, blocking: capList([...x.blocking], LIST_CAPS.findings, 'validation.blocking', x.truncated) },
  });
  if (typeof x.token === 'string') data.command = applyCommand(x.planId, x.runId, x.token);
  return data;
}

// A rebuild's per-exercise changes (5.3 `changes`): each slot whose exercise or routine exercise differs from the
// head's slot of the same key, old to new, as the routine holds it (`_view.mjs` `exerciseSets`, the set rows the
// payload is built from), in the plan summary's terms: `sets` every working set (a top set's back-off sets included,
// as `rx.sets` counts them), `reps`, `load` and `effort` the first working set's, `backoff` `{sets, reps, load}` the
// back-off sets among them with their own reps and lighter load, then the ramp sets, the rest and the superset
// group; loads in the exercise's unit.
function changesOf(head, staged, c) {
  const out = [];
  const before = new Map();
  for (const s of listOf(head.prescription?.sessions)) if (s.status !== 'retired') for (const slot of listOf(s.slots)) before.set(slot.key, { slot, plan: head });
  const after = new Map();
  for (const s of listOf(staged.prescription?.sessions)) if (s.status !== 'retired') for (const slot of listOf(s.slots)) after.set(slot.key, { slot, plan: staged });
  const keys = [...new Set([...before.keys(), ...after.keys()])].sort(compareSlotKeys);
  for (const key of keys) {
    const from = before.has(key) ? exerciseView(before.get(key), c) : null;
    const to = after.has(key) ? exerciseView(after.get(key), c) : null;
    if (canonicalJson(from) === canonicalJson(to)) continue;
    out.push({ slot: key, name: (to ?? from).name, from, to, reason: 'REBUILD' });
  }
  return out;
}

function exerciseView({ slot, plan }, c) {
  const name = entryTitle(c.db.entries.get(slot.entryId), c.resolution, slot.entryId ?? slot.templateId);
  if (slot.managed === false) return { name, managed: false, restSec: slot.restSeconds ?? null };
  const view = exerciseSets(plan, slot, { R: c.R, db: c.db });
  return {
    name,
    sets: view.sets + (view.backoff?.sets ?? 0),
    reps: view.reps,
    load: view.load,
    effort: view.effort,
    warmups: view.warmups,
    ...(view.backoff ? { backoff: view.backoff } : {}),
    restSec: slot.restSeconds ?? null,
    ...(Number.isInteger(slot.supersetGroup) ? { superset: slot.supersetGroup } : {}),
    ...(view.lighter === true ? { lighter: true } : {}),
  };
}

// A rebuild's note lines that differ from the lines stored for the slot (5.3 `notes`).
function noteChanges(head, staged, sessions) {
  const out = [];
  for (const s of listOf(staged.prescription?.sessions)) {
    const m = sessions?.[s.key];
    if (!isObject(m) || m.status !== 'merged') continue;
    const stored = head.runtime?.pushed?.[s.key]?.generatedLines ?? {};
    for (const slot of listOf(s.slots)) {
      const next = m.generatedLines?.[slot.key];
      if (!isObject(next)) continue;
      const last = isObject(stored[slot.key]) ? stored[slot.key] : {};
      for (const [label, line] of Object.entries(next)) {
        if (last[label] === line) continue;
        const change = { slot: slot.key, label };
        if (typeof last[label] === 'string') change.before = last[label];
        change.after = line;
        out.push(change);
      }
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Helpers

function phrasebookHash(pb) {
  return typeof pb?.hash === 'string' && pb.hash !== '' ? pb.hash : contentHash(pb);
}

function sessionOfPlan(plan, key) {
  return listOf(plan?.prescription?.sessions).find((s) => s?.key === key) ?? null;
}

function slotOf(session, key) {
  return listOf(session.slots).find((slot) => slot.key === key);
}

function sortedObject(obj) {
  return Object.fromEntries(Object.keys(obj).sort().map((k) => [k, obj[k]]));
}

function compareSlotKeys(a, b) {
  const sa = a.slice(0, 1);
  const sb = b.slice(0, 1);
  if (sa !== sb) return sa < sb ? -1 : 1;
  return Number(a.slice(1)) - Number(b.slice(1));
}

function listOf(value) {
  return Array.isArray(value) ? value : [];
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
