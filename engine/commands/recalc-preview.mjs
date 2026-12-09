import fs from 'node:fs';
import path from 'node:path';
import { loadCatalog } from '../catalog/sync.mjs';
import { loadLinks } from '../catalog/links.mjs';
import { resolveEntries } from '../catalog/resolve.mjs';
import { indexTaxonomy, loadSchema } from '../db/load.mjs';
import { buildRoutineBody } from '../hevy/payload.mjs';
import { gridFor, kgToC } from '../load/grid.mjs';
import { buildStrengthInput } from '../load/history.mjs';
import { startingLoads } from '../load/start.mjs';
import { normText, noteWritten, userOwnedLabels } from '../notes/merge.mjs';
import { findPersonal, personalMarkers, phrasesNeeded, validatePhrasebook, withDroppedPhrases } from '../notes/phrasebook.mjs';
import { breathingRule, placeStopLine, renderExerciseNote, renderRoutineNote } from '../notes/render.mjs';
import { assembleDraft } from '../plan/assemble.mjs';
import { buildGeneratorInput, generatePlan } from '../plan/generate.mjs';
import {
  analysePool, buildPool, compareKeys, injuryModification, rankCandidates, selectionKey,
} from '../plan/select.mjs';
import { carriedSwapSafe, decisionCovers, decisionFor, namedSwapIds, noteSwapsFor, validatePlan } from '../plan/validate.mjs';
import { coversTrack, renderTrack } from '../progress/overlays.mjs';
import { asPrescriptionVersion, recalculate } from '../progress/recalculate.mjs';
import { withholdDecisions } from '../store/apply.mjs';
import { applyCommand, journalSummary, readJournal } from '../store/journal.mjs';
import { readPlan } from '../store/plan-store.mjs';
import { PREVIEW_FILE, planDirOf, runDirOf } from '../store/versions.mjs';
import { desiredRoutine, planWrites, stageRun } from '../store/writeplan.mjs';
import { assignKeys } from '../sync/align.mjs';
import { loadBodyWeights, loadWorkoutCache } from '../sync/cache.mjs';
import { canonRoutine, writeDiffs } from '../sync/canonical.mjs';
import { plannedRoutine } from '../sync/match.mjs';
import { mergeNotes, questionId, rebase, validatorQuestions } from '../sync/reconcile.mjs';
import { canonicalJson, contentHash } from '../util/canonical.mjs';
import { EngineError, fail } from '../util/errors.mjs';
import { readJson, writeJsonAtomic } from '../util/fsx.mjs';
import { validateJson } from '../util/json-schema.mjs';
import { inputLabel } from './_context.mjs';
import { readAccount } from './_hevy.mjs';
import { LIST_CAPS, capList, warning } from './_output.mjs';
import { RX_KEYS, customWriteType, renderedRx, reserveInWords, shownLoads, slotTrack, swapTarget, trackLoadShower } from './_view.mjs';
import { PLAN_PHRASEBOOK_FILE } from './plan-generate.mjs';
import { withDerivedKilograms } from './plan-new.mjs';
import { readReport, runIdFor } from './recalc-sync.mjs';

/**
 * `recalc-preview --plan <id> --run <run> --answers plans/_inbox/answers.json [--phrasebook F]` (DESIGN.md 4.19, 5.2,
 * 5.3 "preview", 11.4 step 6; [SYN 2.4, 2.5]; [PRO 2.16]): the rebase on the answers, `recalculate` with the generator
 * entry points of 4.15 (`GeneratorApi`, built here on `generatePlan` and `assembleDraft`), the note step (each managed
 * note's `userOwned` and `written` measured from the routines the sync read, the renders of 10.1, 10.2 and 10.6,
 * `placeStopLine`, `mergeNotes`), `validatePlan` in mode `recalc`; when C14's `NOTE_AT_CAP` holds routines back, the plan
 * in its committed form (`withholdDecisions`) validated again with that `held` set; the `validator` and
 * `injury-check` questions; then `stageRun`, whose token comes only when no question is open. Read-only towards Hevy:
 * one GET per routine the write plan touches, to see whether it changed since the sync. A routine that did is staged
 * with the sync's state as its pre-write state, so `apply` skips it (`changed-during-run`) and the next run reconciles
 * it (warning `ROUTINE_CHANGED_SINCE_SYNC`).
 *
 * `profileChanges` reach `recalculate` as whole fields (`withResolvedProfileChanges`, 5.4): a list field written as
 * `{upsert, remove}` merged into the stored list, weights given in the user's unit in kilograms. The run folder keeps
 * the answers file as given.
 *
 * `data` is 5.3's preview: `{runId, token?, mode, kind, changes, notes, proposals, questions, writes, retire, warnings,
 * validation, command?, notesOutdated, suggestions}` (`suggestionsOf`: what the run did not do and why, such as a swap
 * request with no eligible swap, R-09-042), or with an open journal `{runId, kind: "none", pendingApply}` and nothing
 * written. Kind `none` (no token, no run record) when nothing changes; its `proposals` still list a due `REENTRY`, and
 * its `suggestions` say why a request changed nothing.
 * Errors: PLAN_NOT_FOUND, RUN_NOT_FOUND, INPUT_* (the answers or phrasebook), RUN_SUPERSEDED (exit 5: an apply
 * moved the head since the sync), VALIDATION_FAILED (exit 1, `details.findings`), the loaders' and Hevy's codes.
 * @param {{plan: string, run: string, answers: string, phrasebook?: string}} flags
 * @param {import('./_context.mjs').CommandContext} ctx
 */
export async function run(flags, ctx) {
  const { paths } = ctx;
  const planId = flags.plan;
  const runId = flags.run;
  const head = readPlan(paths, planId);
  const journal = readJournal(paths, planId);
  if (journal !== null) return pendingResult(head, runId, journal);
  const report = readReport(paths, planId, runId);
  if (report.head.contentHash !== head.header.contentHash || runIdFor(head) !== runId) {
    fail('RUN_SUPERSEDED', `The plan changed since ${runId} was synced, so this preview would be out of date. Run recalc-sync --plan ${planId} again.`, { planId, runId }, 5);
  }
  const answersFile = ctx.input(flags.answers);
  const given = ctx.readInput(flags.answers, { schema: 'answers' });
  if (given.planId !== planId || given.runId !== runId) {
    fail('INPUT_INVALID', `${inputLabel(paths, answersFile)} answers ${given.planId} ${given.runId}, not ${planId} ${runId}; write the answers of this run.`, { file: inputLabel(paths, answersFile), planId: given.planId, runId: given.runId });
  }
  const I = runInputs(ctx, head);
  const answers = withResolvedProfileChanges(head, given, inputLabel(paths, answersFile), I.R);
  const givenPhrasebook = typeof flags.phrasebook === 'string' ? ctx.readInput(flags.phrasebook, { schema: 'phrasebook' }) : null;
  if (givenPhrasebook !== null) I.phrasebook = givenPhrasebook;
  const runAt = ctx.nowIso();
  const chosen = chosenAnswers(answers);
  const earlier = runQuestions(paths, planId, runId);
  const rebased = rebase(head, report, answers);
  const strength = strengthInputs(ctx, I, head);
  const account = I.local ? undefined : { isPro: I.account?.isPro === true, otherRoutines: otherRoutineCount(head, report) };
  const candidate0 = recalculate({
    plan: head,
    rebased,
    checkin: isObject(answers.checkin) ? answers.checkin : {},
    profileChanges: isObject(answers.profileChanges) ? answers.profileChanges : {},
    decisions: isObject(answers.decisions) ? answers.decisions : {},
    answered: answeredQuestions(earlier, chosen),
    answers: chosen,
    freeText: isObject(answers.freeText) ? answers.freeText : {},
    requests: Array.isArray(answers.requests) ? answers.requests : [],
    bodyWeight: latestBodyWeight(strength.bodyWeights),
    runAt,
    db: I.db,
    rules: I.R,
    taxonomy: I.taxonomy,
    resolution: I.resolution,
    strength,
    ...(account ? { account } : {}),
    phrasebook: I.phrasebook,
    ...(I.catalog ? { catalog: I.catalog } : {}),
    pushed: head.runtime?.pushed ?? {},
    generator: generatorApi(I, strength),
  });
  if (givenPhrasebook !== null) checkPhrasebook(givenPhrasebook, candidate0.plan, I, inputLabel(paths, ctx.input(flags.phrasebook)));
  if (candidate0.kind === 'none') {
    dropStalePreview(paths, planId, runId);
    return noneResult(head, runId, candidate0, I);
  }

  const refreshNotes = answers.requests?.some?.((r) => r?.kind === 'REFRESH_NOTES') === true
    || (typeof answers.profileChanges?.language === 'string' && answers.profileChanges.language !== head.profile?.language);
  const fresh = I.local ? { changedSince: [] } : await freshReads(ctx, head, report);
  let candidate = candidate0;
  let staged = structuredClone(candidate.plan);
  let step = notesAndMerge({ plan: staged, head, I, report, rebased, answers, refreshNotes, mode: 'recalc', draftLoads: weekOneLoads(staged) });
  if (step.noteModes.length > 0) {
    staged = withNoteModes(staged, step.noteModes);
    step = notesAndMerge({ plan: staged, head, I, report, rebased, answers, refreshNotes, mode: 'recalc', draftLoads: weekOneLoads(staged) });
  }
  const changedNotes = sessionsWithNewNotes(staged, head, step, report, rebased, I);
  if (candidate.kind === 'state' && changedNotes.length > 0) {
    candidate = asPrescriptionVersion({ ...candidate, plan: staged });
    staged = candidate.plan;
  }
  let routines = routinesAfterMerge(rebased.routines, step.merged);
  const writesNow = (held) => planWrites(head, staged, fresh.deleted ?? [], { mode: I.mode, rules: I.R, resolution: I.resolution, isPro: I.account?.isPro, held, routines, changed: payloadChanges(staged, head, step, report, I) });
  let entries = writesNow([]);
  const unexplainedWritten = unexplainedSessions(report).filter((s) => entries.some((e) => e.session === s && e.kind !== 'retire'));
  if (unexplainedWritten.length > 0) {
    step = notesAndMerge({ plan: staged, head, I, report, rebased, answers, refreshNotes, mode: 'recalc', writes: unexplainedWritten, draftLoads: weekOneLoads(staged) });
    routines = routinesAfterMerge(rebased.routines, step.merged);
    entries = writesNow([]);
  }
  const retiredCount = retiredCountOf(head, staged, entries, report);
  const vbase = { I, head, userOwned: step.userOwned, written: step.written, refreshNotes, retiredCount, runAt, mode: 'recalc' };
  const first = validatePlan(withDraftLoads(staged, weekOneLoads(staged)), validationContext(staged, vbase));
  const held = [...new Set(first.findings.filter((f) => f.code === 'NOTE_AT_CAP' && typeof f.scope?.session === 'string').map((f) => f.scope.session))].sort();
  let heldTracks = [];
  let result = first;
  if (held.length > 0) {
    const withheld = withholdDecisions(staged, head, {
      sessions: held,
      runId,
      db: I.db,
      rules: I.R,
      resolution: I.resolution,
      taxonomy: I.taxonomy,
      phrasebook: I.phrasebook,
      ...(I.local ? {} : { account: { isPro: I.account?.isPro === true } }),
      ...(I.catalog ? { catalog: I.catalog } : {}),
      runAt,
      adoptedSlots: rebased.adoptedSlots,
      pinned: rebased.pinned,
    });
    staged = withheld.plan;
    heldTracks = withheld.tracks;
    result = validatePlan(withDraftLoads(staged, weekOneLoads(staged, held)), validationContext(staged, { ...vbase, held }));
  }
  const vQuestions = validatorQuestions(staged, report, rebased, first.findings, { profileChanges: answers.profileChanges ?? {}, volume: volumeContext(I) });
  try {
    failUncovered(result, vQuestions);
  } catch (error) {
    dropStalePreview(paths, planId, runId);
    throw error;
  }
  const questions = [...step.questions, ...vQuestions, ...candidate.questions.map(progressionQuestion)];
  staged.validation = result.passed === true && questions.length === 0 ? result.stamp : null;
  entries = writesNow(held);
  const reads = await writeTargetReads(ctx, head, report, entries, fresh, I.local);
  copyInputs(paths, planId, runId, given, I.phrasebook);
  keepRunQuestions(paths, planId, runId, earlier, vQuestions);
  const staging = stageRun(paths, {
    planId,
    runId,
    createdAt: runAt,
    source: 'recalc',
    kind: candidate.kind,
    mode: I.mode,
    head,
    staged,
    rules: I.R,
    sessions: step.sessions,
    reads,
    deleted: fresh.deleted ?? [],
    entries,
    held,
    routines,
    adoptedSlots: rebased.adoptedSlots,
    db: I.db,
    taxonomy: I.taxonomy,
    resolution: I.resolution,
    phrasebook: step.phrasebook ?? null,
    userOwned: step.userOwned,
    written: step.written,
    draftLoads: weekOneLoads(staged, held),
    account: I.local ? null : { isPro: I.account?.isPro === true },
    retiredCount,
    refreshNotes,
    questions,
  });
  const warnings = [...step.warnings, ...heldWarnings(first.findings, staged, I), ...changedSinceWarnings(fresh.changedSince)];
  return previewResult({
    staging, staged, head, I, step, candidate, entries, held, heldTracks, questions, result, warnings, notesOutdated: step.notesOutdated, recalc: true,
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Inputs shared with rollback-preview

/**
 * The current inputs of a preview, loaded as `apply` loads them for its re-check (DESIGN.md 4.14 `applyRun`), so the
 * stamp the preview writes is the one `apply` recomputes: the taxonomy, database and rules; the catalog (none for a
 * local-only plan) and the user's links; the resolution; the plan's stored phrasebook; the cached account.
 * @param {import('./_context.mjs').CommandContext} ctx
 * @param {object} head
 * @returns {object}
 */
export function runInputs(ctx, head) {
  const local = head.hevy?.mode === 'local-only';
  const taxonomy = ctx.taxonomy();
  const db = ctx.database();
  const R = ctx.rules();
  const catalog = local ? null : loadCatalog(ctx.paths);
  const links = loadLinks(ctx.paths);
  const resolution = resolveEntries(db, catalog, links, taxonomy);
  const account = local ? null : readAccount(ctx.paths);
  return { local, mode: local ? 'local-only' : 'hevy', taxonomy, db, R, catalog, links, resolution, account, phrasebook: storedPhrasebook(ctx.paths, head.planId) };
}

/**
 * The validator context of a preview (DESIGN.md 4.12), built exactly as `apply` rebuilds it from the run folder.
 * @param {object} staged
 * @param {{I: object, head: object, userOwned: object, written: object, refreshNotes: boolean, retiredCount: number
 *   | null, runAt: string, mode: 'recalc' | 'rollback', held?: string[]}} x
 * @returns {object}
 */
export function validationContext(staged, x) {
  const { I } = x;
  const v = {
    profile: staged.profile,
    db: I.db,
    rules: I.R,
    taxonomy: I.taxonomy,
    resolution: I.resolution,
    phrasebook: I.phrasebook ?? null,
    mode: x.mode,
    runAt: x.runAt,
    links: I.links,
    pushed: x.head?.runtime?.pushed ?? {},
    written: x.written,
    userOwned: x.userOwned,
  };
  if (I.catalog) v.catalog = I.catalog;
  if (!I.local && isObject(I.account)) v.account = { isPro: I.account.isPro === true };
  if (Number.isInteger(x.retiredCount)) v.retiredCount = x.retiredCount;
  if (Array.isArray(x.held) && x.held.length > 0) v.held = [...x.held].sort();
  if (x.refreshNotes === true) v.refreshNotes = true;
  return v;
}

// 4.9's `vectorFor` context as the validator counts the week with it (C7 to C12), so a question about a muscle's
// weekly sets blames only the app edits whose exercises train that muscle (Stage 6 finding p9 R-02).
function volumeContext(I) {
  return {
    db: I.db,
    taxonomy: I.taxonomy,
    rules: I.R,
    ...(isObject(I.resolution?.templateToEntry) ? { resolution: I.resolution } : {}),
    ...(I.links ? { links: I.links } : {}),
    ...(I.catalog ? { catalog: I.catalog } : {}),
  };
}

// 4.12, 4.17 `draftLoads`: the week-one note instructions of `plan` by slot, for every managed slot of an active session
// that is not held back whose track holds one (`weekOne`, which `recalculate` keeps until the track's first exposure),
// so the note step, both validations and `apply` render the same DO and PROGRESS lines.
function weekOneLoads(plan, held = []) {
  const holding = new Set(held);
  const tracks = isObject(plan.prescription?.tracks) ? plan.prescription.tracks : {};
  const out = [];
  for (const s of activeSessions(plan)) {
    if (holding.has(s.key)) continue;
    for (const slot of listOf(s.slots)) {
      if (!isObject(slot) || slot.managed !== true || typeof slot.key !== 'string' || typeof slot.trackId !== 'string') continue;
      const weekOne = tracks[slot.trackId]?.weekOne;
      if (isObject(weekOne)) out.push({ slot: slot.key, trackId: slot.trackId, instruction: structuredClone(weekOne) });
    }
  }
  return out;
}

// The plan as `validatePlan` reads a build's DraftPlan (4.12): `draft.loads` gives the DO and PROGRESS renders of C14
// and C26 the slots' week-one instructions; the stamp covers the prescription alone.
function withDraftLoads(plan, loads) {
  return loads.length > 0 ? { ...plan, draft: { loads } } : plan;
}

function storedPhrasebook(paths, planId) {
  try {
    return readJson(path.join(planDirOf(paths, planId), PLAN_PHRASEBOOK_FILE));
  } catch (error) {
    if (error instanceof EngineError && error.code === 'INPUT_NOT_FOUND') return null;
    throw error;
  }
}

function strengthInputs(ctx, I, head) {
  let history = null;
  try {
    const stored = readJson(path.join(ctx.paths.cache, 'hevy', 'history-summary.json'));
    if (isObject(stored) && isObject(stored.experience)) history = stored;
  } catch (error) {
    if (!(error instanceof EngineError)) throw error;
  }
  return {
    account: readAccount(ctx.paths),
    cache: loadWorkoutCache(ctx.paths),
    bodyWeights: loadBodyWeights(ctx.paths),
    catalog: I.catalog,
    history,
    links: I.links,
    overrides: isObject(head.profile?.strengthOverrides) ? head.profile.strengthOverrides : undefined,
    taxonomy: I.taxonomy,
  };
}

function latestBodyWeight(file) {
  const last = Array.isArray(file?.entries) ? file.entries.at(-1) : null;
  return isObject(last) && typeof last.date === 'string' && Number.isFinite(last.weightKg) ? { date: last.date, weightKg: last.weightKg } : null;
}

/**
 * The list fields of the profile that `profileChanges` may merge into the stored list (DESIGN.md 5.4), each with the
 * field that identifies an item, or null where the item is its own key.
 */
const PROFILE_MERGE_KEYS = Object.freeze({ injuries: 'region', knownLifts: 'entryId', goals: null, optOuts: null, excludedMuscles: null });
const MERGE_PARTS = Object.freeze(['upsert', 'remove']);

// 5.2, 5.4: the answers with `profileChanges` as `recalculate` reads them, whole fields. A list field of
// `PROFILE_MERGE_KEYS` written as `{upsert, remove}` is merged into the stored list; the merged profile is checked
// against its schema and the `equipment.grids` answers as plan-new checks them, so a malformed check-in answer is an
// input error the skill fixes where it wrote it (an upserted item's error names its place in `upsert`); then known
// lifts and a body weight given in the user's unit get their kilograms (`withDerivedKilograms`).
function withResolvedProfileChanges(head, answers, label, R) {
  if (!isObject(answers.profileChanges)) return answers;
  const errors = [];
  const { changes, origins } = mergedProfileChanges(head.profile, answers.profileChanges, errors);
  checkProfileChanges(head, changes, origins, errors, R);
  if (errors.length > 0) {
    fail('INPUT_SCHEMA', `${label} does not match its format (answers.schema.json): ${errors[0].path} ${errors[0].message}${errors.length > 1 ? ` (and ${errors.length - 1} more)` : ''}.`, {
      file: label, schema: 'answers', count: errors.length, errors: errors.slice(0, LIST_CAPS.errors),
    });
  }
  return { ...answers, profileChanges: withDerivedKilograms(changes, R) };
}

// A field whose merge is malformed is left out of `changes`, with its errors in `errors`. `origins[field][i]` says
// where item i of a merged list came from: `{part: "stored" | "upsert", index}`.
function mergedProfileChanges(stored, given, errors) {
  const changes = {};
  const origins = {};
  for (const [field, value] of Object.entries(given)) {
    if (!Object.hasOwn(PROFILE_MERGE_KEYS, field) || !isObject(value)) {
      changes[field] = value;
      continue;
    }
    const merged = mergedList(field, PROFILE_MERGE_KEYS[field], listOf(stored?.[field]), value, errors);
    if (merged === null) continue;
    changes[field] = merged.items;
    origins[field] = merged.origins;
  }
  return { changes, origins };
}

// The stored list in order without the removed keys; an upserted item whose key is stored takes the place of every
// stored item with that key (several upserted items with one key share it), and the others follow at the end.
function mergedList(field, keyName, stored, value, errors) {
  const at = `profileChanges.${field}`;
  const before = errors.length;
  const parts = Object.keys(value);
  const unknown = parts.filter((p) => !MERGE_PARTS.includes(p));
  if (parts.length === 0 || unknown.length > 0) {
    const not = unknown.length > 0 ? ` (not ${unknown.join(', ')})` : '';
    errors.push({ path: at, message: `must be the whole list, or {upsert, remove} to merge into the stored list${not}` });
    return null;
  }
  const upsert = value.upsert ?? [];
  const remove = value.remove ?? [];
  if (!Array.isArray(upsert)) errors.push({ path: `${at}.upsert`, message: 'must be a list' });
  if (!Array.isArray(remove)) errors.push({ path: `${at}.remove`, message: 'must be a list' });
  if (errors.length > before) return null;
  const keyOf = (item) => (keyName === null ? item : isObject(item) ? item[keyName] : undefined);
  const storedKeys = new Set(stored.map(keyOf).filter((k) => typeof k === 'string'));
  const upserted = new Set(upsert.map(keyOf));
  const removing = new Set();
  remove.forEach((key, i) => {
    const where = `${at}.remove[${i}]`;
    const what = keyName === null ? 'a value' : `a ${keyName}`;
    if (typeof key !== 'string') errors.push({ path: where, message: `must be ${what} of the stored ${field}` });
    else if (removing.has(key)) errors.push({ path: where, message: `repeats ${JSON.stringify(key)}` });
    else if (upserted.has(key)) errors.push({ path: where, message: `removes ${JSON.stringify(key)}, which upsert also gives` });
    else if (!storedKeys.has(key)) errors.push({ path: where, message: `removes ${JSON.stringify(key)}, which the stored ${field} do not hold` });
    removing.add(key);
  });
  if (errors.length > before) return null;

  const items = [];
  const origins = [];
  const put = (item, part, index) => {
    items.push(structuredClone(item));
    origins.push({ part, index });
  };
  if (keyName === null) {
    stored.forEach((item, i) => {
      if (!removing.has(item)) put(item, 'stored', i);
    });
    upsert.forEach((item, j) => {
      if (!items.includes(item)) put(item, 'upsert', j);
    });
    return { items, origins };
  }
  const replacing = new Map();
  upsert.forEach((item, j) => {
    const key = keyOf(item);
    if (storedKeys.has(key)) replacing.set(key, [...(replacing.get(key) ?? []), j]);
  });
  const placed = new Set();
  stored.forEach((item, i) => {
    const key = keyOf(item);
    if (removing.has(key) || placed.has(key)) return;
    if (!replacing.has(key)) {
      put(item, 'stored', i);
      return;
    }
    placed.add(key);
    for (const j of replacing.get(key)) put(upsert[j], 'upsert', j);
  });
  upsert.forEach((item, j) => {
    if (!storedKeys.has(keyOf(item))) put(item, 'upsert', j);
  });
  return { items, origins };
}

// The merged profile against its schema (errors of the changed fields only, an upserted item's at its place in
// `upsert`) and the `equipment.grids` answers through `gridFor`.
function checkProfileChanges(head, changes, origins, errors, R) {
  errors.push(...validateJson(loadSchema('profile'), { ...head.profile, ...changes }, { rootPath: 'profileChanges' })
    .filter((e) => Object.keys(changes).some((k) => e.path === `profileChanges.${k}` || e.path.startsWith(`profileChanges.${k}.`) || e.path.startsWith(`profileChanges.${k}[`)))
    .map((e) => ({ ...e, path: upsertPath(e.path, origins) })));
  const grids = changes.equipment?.grids;
  if (isObject(grids)) {
    for (const [cls, answer] of Object.entries(grids)) {
      if (!isObject(answer)) continue;
      try {
        gridFor(cls, answer.unit, grids, R);
      } catch (error) {
        if (!(error instanceof RangeError) && !(error instanceof EngineError && error.code === 'GRID_INVALID')) throw error;
        errors.push({ path: `profileChanges.equipment.grids.${cls}`, message: error.message });
      }
    }
  }
}

function upsertPath(errorPath, origins) {
  const m = /^profileChanges\.([A-Za-z]+)\[(\d+)\](.*)$/s.exec(errorPath);
  const origin = m === null ? null : origins[m[1]]?.[Number(m[2])];
  return origin?.part === 'upsert' ? `profileChanges.${m[1]}.upsert[${origin.index}]${m[3]}` : errorPath;
}

function checkPhrasebook(pb, plan, I, label) {
  const requests = phrasesNeeded({ prescription: plan.prescription, profile: plan.profile }, I.db, null);
  const problems = validatePhrasebook(pb, requests, { R: I.R, profile: plan.profile, taxonomy: I.taxonomy });
  if (problems.length === 0) return;
  const personal = problems.find((p) => p.code === 'PHRASE_PERSONAL');
  const first = personal ?? problems[0];
  fail(personal ? 'PHRASE_PERSONAL' : 'INPUT_INVALID', `${label}: ${first.message ?? first.code}`, {
    file: label, count: problems.length, problems: problems.slice(0, LIST_CAPS.errors).map((p) => ({ code: p.code, key: p.key ?? p.phraseKey ?? null, message: p.message ?? null })),
  });
}

function chosenAnswers(answers) {
  const out = { ...(isObject(answers.reconcile) ? answers.reconcile : {}), ...(isObject(answers.answers) ? answers.answers : {}) };
  for (const [k, v] of Object.entries(isObject(answers.decisions) ? answers.decisions : {})) {
    if (!k.startsWith('q-')) continue;
    if (typeof v === 'string') out[k] = v;
    else if (isObject(v) && typeof v.option === 'string') out[k] = v.option;
  }
  return out;
}

// The `validator` and `injury-check` questions this run's previews raised (4.15 `answered`): the last preview's open
// ones, and every one an earlier preview of the run raised, kept in `runs/<run>/questions.json`, so a question stays
// answered when the preview runs again after the one that applied its answer (its own run record lists no open
// question). A run's questions keep their ids: they are built from the sync's state, which the run never changes.
function runQuestions(paths, planId, runId) {
  const dir = runDirOf(paths, planId, runId);
  const byId = new Map();
  for (const file of [RUN_QUESTIONS_FILE, PREVIEW_FILE]) {
    let doc = null;
    try {
      doc = readJson(path.join(dir, file));
    } catch (error) {
      if (!(error instanceof EngineError)) throw error;
    }
    if (file === PREVIEW_FILE && doc?.source !== 'recalc') continue;
    for (const q of listOf(doc?.questions)) if (isAnswerable(q)) byId.set(q.id, q);
  }
  return [...byId.values()];
}

function keepRunQuestions(paths, planId, runId, earlier, raised) {
  const byId = new Map(earlier.map((q) => [q.id, q]));
  for (const q of raised) if (isAnswerable(q)) byId.set(q.id, q);
  writeJsonAtomic(path.join(runDirOf(paths, planId, runId), RUN_QUESTIONS_FILE), { schema: 'run-questions/1', questions: [...byId.values()] });
}

function isAnswerable(q) {
  return isObject(q) && typeof q.id === 'string' && (q.kind === 'validator' || q.kind === 'injury-check');
}

// 4.15 `answered`: the run's `validator` and `injury-check` questions that the answers file answers, each with the
// option it gives.
function answeredQuestions(earlier, chosen) {
  const out = [];
  for (const q of listOf(earlier)) {
    if (!isObject(q) || (q.kind !== 'validator' && q.kind !== 'injury-check')) continue;
    const option = chosen[q.id];
    if (typeof option === 'string' && (q.options ?? []).some((o) => o?.id === option)) out.push({ question: q, option });
  }
  return out;
}

function otherRoutineCount(head, report) {
  if (!Array.isArray(report.accountRoutineIds)) return 0;
  const bound = new Set(activeSessions(head).map((s) => head.hevy?.bindings?.[s.key]?.routineId).filter((id) => typeof id === 'string'));
  return report.accountRoutineIds.filter((id) => !bound.has(id)).length;
}

// C20's count (DESIGN.md 4.12 `retiredCount`): the account's routines that hold no active session of this plan after
// the write (other plans', the user's own, and this plan's retired routines the write plan does not reuse).
export function retiredCountOf(head, staged, entries, report) {
  if (!Array.isArray(report?.accountRoutineIds)) return null;
  const after = new Set();
  const retiring = new Set(entries.filter((e) => e.kind === 'retire').map((e) => e.routineId));
  for (const s of activeSessions(staged)) {
    const taken = entries.find((e) => e.session === s.key && (e.kind === 'unretire' || e.kind === 'reuse'));
    const bound = head.hevy?.bindings?.[s.key];
    if (taken && typeof taken.routineId === 'string') after.add(taken.routineId);
    else if (bound?.status === 'active' && typeof bound.routineId === 'string' && !retiring.has(bound.routineId)) after.add(bound.routineId);
  }
  return report.accountRoutineIds.filter((id) => !after.has(id)).length;
}

// The run's last preview is the one whose token works: one that stages nothing removes an earlier run record of the
// same run, so its token cannot apply a plan the latest preview no longer proposes.
function dropStalePreview(paths, planId, runId) {
  fs.rmSync(path.join(runDirOf(paths, planId, runId), PREVIEW_FILE), { force: true });
}

function copyInputs(paths, planId, runId, answers, phrasebook) {
  writeJsonAtomic(path.join(runDirOf(paths, planId, runId), 'answers.json'), answers);
  writeRunPhrasebook(paths, planId, runId, phrasebook);
}

/**
 * Keeps in the run folder the phrasebook the staged plan was validated and stamped with (`--phrasebook`'s, else the
 * plan's stored one), for `apply` to re-validate with and commit beside `plan.json`: a preview changes nothing outside
 * its run folder (5.2). A run staged without one keeps no copy an earlier preview of the same run left.
 * @param {{plans: string}} paths
 * @param {string} planId
 * @param {string} runId
 * @param {object | null} phrasebook
 */
export function writeRunPhrasebook(paths, planId, runId, phrasebook) {
  const file = path.join(runDirOf(paths, planId, runId), PLAN_PHRASEBOOK_FILE);
  if (isObject(phrasebook)) writeJsonAtomic(file, phrasebook);
  else fs.rmSync(file, { force: true });
}

// ---------------------------------------------------------------------------------------------------------------
// Fresh state

async function freshReads(ctx, head, report) {
  const client = ctx.hevy();
  const reads = {};
  const deleted = [];
  const changedSince = [];
  for (const s of activeSessions(head)) {
    const b = head.hevy?.bindings?.[s.key];
    if (!isObject(b) || b.status !== 'active' || typeof b.routineId !== 'string') continue;
    const got = await client.getRoutine(b.routineId);
    if (got?.status === 'deleted') {
      deleted.push(b.routineId);
      continue;
    }
    const synced = (report.routines ?? []).find((r) => r.routineId === b.routineId)?.current ?? null;
    const now = canonRoutine(got.routine);
    if (isObject(synced) && sameRoutine(now, synced)) reads[b.routineId] = got.routine;
    else {
      if (isObject(synced)) reads[b.routineId] = synced;
      changedSince.push(s.key);
    }
  }
  return { client, reads, deleted, changedSince };
}

function sameRoutine(a, b) {
  return (a.updatedAt ?? null) === (b.updatedAt ?? null) && canonicalJson(stripKeys(a)) === canonicalJson(stripKeys(b));
}

function stripKeys(r) {
  return { ...r, exercises: (r.exercises ?? []).map((e) => ({ ...e, trackKey: null })) };
}

async function writeTargetReads(ctx, head, report, entries, fresh, local) {
  if (local) return {};
  const reads = { ...(fresh.reads ?? {}) };
  const client = fresh.client ?? null;
  for (const e of entries) {
    if (e.op !== 'PUT' || typeof e.routineId !== 'string' || isObject(reads[e.routineId])) continue;
    const got = await (client ?? ctx.hevy()).getRoutine(e.routineId);
    if (got?.status === 'present') reads[e.routineId] = got.routine;
  }
  return reads;
}

function changedSinceWarnings(sessions) {
  return (sessions ?? []).map((session) => warning(
    'ROUTINE_CHANGED_SINCE_SYNC',
    `Session ${session}'s routine changed in Hevy after the sync, so it is not written this run; the next run reads the change.`,
    { session },
  ));
}

// ---------------------------------------------------------------------------------------------------------------
// The note step [SYN 2.5 step 3; DESIGN.md 10.1, 10.2, 10.5, 10.6, 4.18]

/**
 * The note step of a recalculation or rollback preview, then the merge: every managed note's `userOwned`
 * (`userOwnedLabels`) and `written` measure (`noteWritten`) from Hevy's current notes; the notes rendered as the
 * validator's C14 renders them (the same swaps, cautions, carried HOW and SWAP lines, phrasebook with its `dropped`
 * set and STOP placement); `mergeNotes` of this run's lines into Hevy's notes; and per session the `SessionNotes`
 * `stageRun` writes (notes, generated lines and their inputs, the unmanaged exercises as Hevy holds them).
 * `draftLoads` are the plan's week-one note instructions by slot (`weekOneLoads`): a slot listed there renders its DO
 * and PROGRESS lines with its instruction (10.1, 4.6 `NoteInstruction`), as the validator does with them; every other
 * slot renders without one.
 * @param {{plan: object, head: object, I: object, report: object, rebased: object, answers: object, refreshNotes:
 *   boolean, mode: 'recalc' | 'rollback', writes?: string[], draftLoads?: {slot: string, trackId: string,
 *   instruction: object}[]}} x
 * @returns {object}
 */
export function notesAndMerge(x0) {
  const x = { ...x0, rebased: withExerciseChanges(x0.plan, x0.head, x0.rebased) };
  const step = noteStep(x);
  const R = x.I.R;
  const merged = mergeNotes(x.plan, x.report, x.rebased, {
    lines: step.lines,
    refreshable: step.refreshable,
    writes: x.writes ?? [],
    answers: x.answers ?? {},
    rules: R,
    written: step.written,
  });
  const sessions = {};
  const warnings = [];
  const noteModes = [];
  for (const s of activeSessions(x.plan)) {
    const m = merged.sessions[s.key];
    const own = step.sessions[s.key];
    if (!own) continue;
    const out = { current: own.current, generatedInputs: own.inputs };
    if (isObject(m) && m.status === 'merged') {
      out.notes = Object.fromEntries(Object.entries(m.notes).map(([slot, n]) => [slot, n.note ?? null]));
      out.generatedLines = structuredClone(m.generatedLines);
      for (const [slot, n] of Object.entries(m.notes)) {
        if (n.hardCap === true && Array.isArray(n.skipped) && n.skipped.length > 0) {
          warnings.push(warning('NOTE_REFRESH_SKIPPED', `The note of ${own.names[slot] ?? slot} in session ${s.key} is at Hevy's note limit, so its ${n.skipped.join(', ')} line${n.skipped.length === 1 ? ' was' : 's were'} not refreshed; shorten it in the app.`, { session: s.key, slot, labels: [...n.skipped] }));
          if (isObject(own.recorded[slot])) out.generatedInputs[slot] = structuredClone(own.recorded[slot]);
        }
      }
      for (const [slot, mode] of Object.entries(m.noteModes ?? {})) if (mode === 'user') noteModes.push({ session: s.key, slot });
      if (Array.isArray(m.userRoutineLines) && m.userRoutineLines.length > 0) Object.assign(out, pastedRoutineNote(x.plan, s, m.userRoutineLines, step, x.I));
    } else if (!isObject(m) && step.unmerged.has(s.key)) {
      out.notes = Object.fromEntries(Object.entries(step.lines[s.key] ?? {}).map(([slot, lines]) => [slot, joinLines(lines)]));
      out.generatedLines = structuredClone(step.lines[s.key] ?? {});
    }
    sessions[s.key] = out;
  }
  return {
    sessions,
    merged: merged.sessions,
    questions: merged.questions,
    userOwned: step.userOwned,
    written: step.written,
    lines: step.lines,
    notesOutdated: step.notesOutdated,
    phrasebook: step.phrasebook,
    names: step.names,
    stored: step.stored,
    warnings,
    noteModes,
  };
}

function noteStep(x) {
  const { plan, head, I, report, rebased } = x;
  const R = I.R;
  const profile = plan.profile;
  const ix = indexTaxonomy(I.taxonomy);
  const pool = analysePool({ profile, db: I.db, rules: R, taxonomy: I.taxonomy, resolution: I.resolution });
  const pb = notePhrasebook(I, plan, pool);
  const pbHash = isObject(I.phrasebook?.phrases) && I.phrasebook.lang !== 'en' ? contentHash(I.phrasebook) : null;
  const overlays = Object.values(plan.prescription.overlays ?? {});
  const bodyweightKg = Number.isFinite(profile?.bodyweight?.kg) && profile.bodyweight.kg > 0 ? profile.bodyweight.kg : null;
  const given = givenAnswers(x.answers);
  const refreshableLabels = listOf(R.get('notes.refreshableLabels'));
  const safetyLabels = listOf(R.get('notes.safetyLabels'));
  const created = new Set(listOf(rebased?.adoptedSlots));
  const instructions = new Map(listOf(x.draftLoads).filter((l) => isObject(l) && typeof l.slot === 'string' && isObject(l.instruction)).map((l) => [l.slot, l.instruction]));
  // A local-only plan (`hevy.mode` "local-only") gives recalculate-plan no logged sets, so it never asks about a big
  // step: its PROGRESS line restarts at the shown range's floor with the down rule (`renderTrack` and
  // `renderExerciseNote` `localOnly`), as plan-show renders it (Stage 6 finding p7-local-only/final/FR-02).
  const localOnly = plan.hevy?.mode === 'local-only';
  const env = { I, R, ix, pool, pb, overlays, bodyweightKg, profile, mode: x.mode, refreshNotes: x.refreshNotes === true, instructions, localOnly };
  const out = { userOwned: {}, written: {}, lines: {}, refreshable: {}, sessions: {}, notesOutdated: 0, unmerged: new Set(), phrasebook: pb, names: {}, stored: {} };

  for (const session of activeSessions(plan)) {
    const key = session.key;
    const status = listOf(rebased?.routines).find((r) => r?.session === key) ?? null;
    const rr = listOf(report?.routines).find((r) => r?.session === key) ?? null;
    if (status === null) out.unmerged.add(key);
    const C = status?.status === 'recreate' ? null : (isObject(rr?.current) ? rr.current : null);
    const routineId = rr?.routineId ?? head?.hevy?.bindings?.[key]?.routineId ?? null;
    const hevyNote = hevyNotesOf(plan, session, C, status, R);
    const pushed = head?.runtime?.pushed?.[key] ?? {};
    const stored = isObject(pushed.generatedLines) ? pushed.generatedLines : {};
    const recorded = isObject(pushed.generatedInputs) ? pushed.generatedInputs : {};
    const baselineNote = new Map(listOf(pushed.baseline?.exercises).filter((e) => typeof e?.trackKey === 'string').map((e) => [e.trackKey, e.note ?? null]));
    const replacedOf = replacedSlots(plan, rebased, key);
    const scoped = (slotKey, local) => questionId({ kind: local.split(':')[0], routineId, itemKeys: [`${slotKey}:${local}`], current: C });
    const items = [];
    const names = {};
    for (const slot of listOf(session.slots)) {
      if (!isObject(slot) || slot.managed === false) continue;
      const replaced = replacedOf.get(slot.key) ?? null;
      const fresh = created.has(slot.key) || replaced !== null;
      const inHevy = hevyNote.has(slot.key) || (replaced !== null && hevyNote.has(replaced));
      const current = hevyNote.has(slot.key) ? hevyNote.get(slot.key) : replaced !== null && hevyNote.has(replaced) ? hevyNote.get(replaced) : baselineNote.get(slot.key) ?? null;
      let last = fresh ? linesRecord(replaced !== null ? stored[replaced] : null) : linesRecord(stored[slot.key]);
      if (fresh && normText(current) === null) last = {};
      const userMode = slot.noteMode === 'user';
      if (!userMode && slot.noteMode !== 'generated') continue;
      if (userMode) last = Object.fromEntries(Object.entries(last).filter(([label]) => safetyLabels.includes(label)));
      const merging = inHevy || !fresh ? current : null;
      const entry = typeof slot.entryId === 'string' ? (I.db.entries.get(slot.entryId) ?? null) : null;
      names[slot.key] = entryTitle(I, entry) ?? slot.templateId ?? slot.key;
      const answers = {};
      const labels = new Set([...Object.keys(last), 'DO', 'HOW', 'PROGRESS', 'SWAP', 'STOP']);
      for (const local of ['note-cleared', ...[...labels].flatMap((label) => [`note-line:${label}`, `note-safety:${label}`])]) {
        const a = given[scoped(slot.key, local)];
        if (typeof a === 'string') answers[local] = a;
      }
      items.push({ slot, entry, fresh, last, merging, userMode, answers });
    }
    out.names[key] = names;

    const ownedRecord = {};
    for (const it of items) {
      if (it.userMode) continue;
      ownedRecord[it.slot.key] = it.fresh ? [] : userOwnedLabels(linesRecord(stored[it.slot.key]), it.merging);
    }
    out.userOwned[key] = ownedRecord;

    const rendered = new Map();
    let stop = null;
    for (const it of items) {
      const track = plan.prescription.tracks?.[it.slot.trackId];
      if (!usableTrack(track)) continue;
      let rx;
      try {
        rx = renderTrack(track, overlays, R, { entry: it.entry, bodyweightC: bodyweightC(env, track.unit), localOnly: env.localOnly });
      } catch (error) {
        if (error instanceof EngineError || error instanceof TypeError || error instanceof RangeError) continue;
        throw error;
      }
      const nctx = noteContext(env, session, it, track, rx, ownedRecord[it.slot.key] ?? [], pushed, head);
      try {
        const without = renderExerciseNote(it.slot, nctx);
        const withStop = renderExerciseNote(it.slot, { ...nctx, safetyLine: true });
        if (stop === null && typeof withStop.lines.STOP === 'string') stop = withStop.lines.STOP;
        if (!it.userMode) rendered.set(it.slot.key, { without, with: withStop });
        it.nctx = nctx;
      } catch (error) {
        if (error instanceof EngineError || error instanceof TypeError || error instanceof RangeError) continue;
        throw error;
      }
    }

    const writtenRecord = {};
    const refreshableRecord = {};
    for (const it of items) {
      const pair = rendered.get(it.slot.key);
      if (it.userMode) {
        writtenRecord[it.slot.key] = noteWritten({ last: it.last, current: it.merging, next: null, stop: stop ?? '', refreshable: [], safetyLabels, answers: it.answers }, R);
        continue;
      }
      if (!pair) continue;
      const again = new Set([...listOf(pair.without.renderedAgain), ...listOf(pair.with.renderedAgain)]);
      const carried = it.nctx.carried;
      const rendersAgain = ['HOW', 'SWAP'].filter((label) => carried[label] === undefined || again.has(label));
      refreshableRecord[it.slot.key] = rendersAgain;
      const refreshable = it.fresh ? Object.keys(pair.with.lines) : [...new Set([...refreshableLabels, ...rendersAgain])];
      const without = Object.fromEntries(Object.entries(pair.without.lines).filter(([label]) => label !== 'STOP'));
      writtenRecord[it.slot.key] = noteWritten({ last: it.last, current: it.merging, next: { without, with: pair.with.lines }, stop: stop ?? pair.with.lines.STOP, refreshable, safetyLabels, answers: it.answers }, R);
    }
    out.written[key] = writtenRecord;
    out.refreshable[key] = refreshableRecord;

    let placed = null;
    try {
      placed = placeStopLine(session, rendered, R, writtenRecord);
    } catch (error) {
      if (!(error instanceof TypeError || error instanceof RangeError)) throw error;
    }
    const linesRecordOut = {};
    const inputs = {};
    const currentRecord = {};
    for (const it of items) {
      const here = placed !== null && placed.slot === it.slot.key;
      if (it.userMode) {
        linesRecordOut[it.slot.key] = here && typeof stop === 'string' ? { STOP: stop } : {};
        continue;
      }
      const pair = rendered.get(it.slot.key);
      if (!pair) continue;
      const placement = here ? { safetyLine: true, ...(placed.mode === 'overBudget' ? { stopOutsideBudget: true } : {}) } : { safetyLine: false };
      let note = here ? pair.with : pair.without;
      if (here && placed.mode === 'overBudget') note = renderExerciseNote(it.slot, { ...it.nctx, ...placement });
      linesRecordOut[it.slot.key] = { ...note.lines };
      inputs[it.slot.key] = generatedInputsOf(it, note, recorded[it.slot.key], I, pbHash, pb);
      if (outdated(it, note, placement)) out.notesOutdated += 1;
    }
    for (const slot of listOf(session.slots)) {
      if (!isObject(slot) || slot.managed !== false) continue;
      currentRecord[slot.key] = unmanagedCurrent(slot, status, C, pushed);
    }
    if (items.every((it) => it.userMode || isObject(linesRecordOut[it.slot.key]))) out.lines[key] = linesRecordOut;
    out.stored[key] = stored;
    out.sessions[key] = { inputs, recorded: structuredClone(recorded), current: currentRecord, names };
  }
  return out;
}

// 10.7, 4.18 `dropped`, as the validator derives it in recalc and rollback mode.
function notePhrasebook(I, plan, pool) {
  const pb = I.phrasebook;
  if (!isObject(pb?.phrases) || pool.injuries.length === 0) return pb ?? null;
  const requests = phrasesNeeded({ prescription: plan.prescription, profile: plan.profile }, I.db, null);
  return withDroppedPhrases(pb, requests, { markers: personalMarkers(plan.profile, I.taxonomy, pb, I.db) });
}

function noteContext(env, session, it, track, rx, owned, pushed, head) {
  const { slot, entry } = it;
  return {
    entry,
    rx,
    unit: track.unit,
    swaps: swapsOf(env, session, it),
    instruction: env.instructions.get(slot.key) ?? null,
    cautionIds: listOf(slot.cautionIds).filter((id) => typeof id === 'string'),
    stressByRegion: entry === null ? {} : (env.pool.mods.get(entry.id)?.stressByRegion ?? injuryModification(entry, env.pool.injuries, env.R, env.ix).stressByRegion),
    safetyLine: false,
    breathing: breathingRule(env.profile),
    localOnly: env.localOnly,
    carried: carriedOf(env, it, pushed),
    userOwned: owned.filter((label) => label === 'HOW' || label === 'SWAP'),
    phrasebook: env.pb,
    R: env.R,
  };
}

// 10.6, as C14 reads it: a stored HOW or SWAP stays unless the exercise changed, the slot's caution set differs from
// the one HOW was rendered from, or SWAP fails the validator's `carriedSwapSafe` (a swap it names no longer passes the
// pool or is one the database ranks only as harder than the entry, select.mjs `isHarderSwap`, or its pain route,
// D-088's option 2 or every name of a D-038 list, is now harsher than the entry).
function carriedOf(env, it, pushed) {
  if (env.refreshNotes) return {};
  const stored = pushed?.generatedLines?.[it.slot.key];
  const inputs = pushed?.generatedInputs?.[it.slot.key];
  if (!isObject(stored) || !isObject(inputs)) return {};
  const base = listOf(pushed?.baseline?.exercises).find((e) => isObject(e) && e.trackKey === it.slot.key);
  if (!isObject(base) || base.templateId !== it.slot.templateId) return {};
  const carried = {};
  const recorded = listOf(inputs.cautionIds);
  const current = listOf(it.slot.cautionIds);
  if (typeof stored.HOW === 'string' && recorded.length === current.length && recorded.every((id) => current.includes(id))) carried.HOW = stored.HOW;
  const now = { entry: it.entry, inPool: (id) => env.pool.byId.has(id), db: env.I.db, phrasebook: env.pb };
  if (typeof stored.SWAP === 'string' && Array.isArray(inputs.swapIds) && carriedSwapSafe(stored.SWAP, inputs.swapIds, now)) carried.SWAP = stored.SWAP;
  return carried;
}

// 10.1 through the shared `noteSwapsFor` (D-088's two options), with a transient slot's pool-safe entries of its
// override's pattern.
function swapsOf(env, session, it) {
  const alternatives = [...listOf(it.slot.alternatives), ...(it.entry === null ? transientCandidates(env, it) : [])];
  return noteSwapsFor(it.entry, {
    selfId: typeof it.slot.entryId === 'string' ? it.slot.entryId : null,
    alternatives,
    sessionEntryIds: listOf(session.slots).map((s) => s?.entryId),
    inPool: (id) => env.pool.byId.has(id),
    db: env.I.db,
  }, (id) => entryTitle(env.I, env.I.db.entries.get(id)) ?? id);
}

function transientCandidates(env, it) {
  const override = env.I.links?.overrides?.[it.slot.templateId];
  if (!isObject(override) || typeof override.pattern !== 'string') return [];
  const primary = new Set(listOf(override.primary));
  const candidates = env.pool.pool.filter((e) => e.movementPattern === override.pattern && listOf(e.muscles?.primary).some((m) => primary.has(m)));
  const keyCtx = selectionContext(env, env.profile);
  const spec = { family: override.pattern, groups: [override.pattern] };
  return candidates.map((e) => ({ id: e.id, key: selectionKey(e, spec, keyCtx) })).sort((a, b) => compareKeys(a.key, b.key)).map((c) => c.id);
}

function selectionContext(env, profile) {
  const flags = env.pool.flags;
  const beginner = profile?.experience?.confirmed === 'beginner';
  const conservative = flags?.conservative?.value === true;
  return {
    rules: env.R,
    ix: env.ix,
    injuries: env.pool.injuries,
    loved: new Set(listOf(profile?.preferences?.loved)),
    disliked: new Set(listOf(profile?.preferences?.disliked)),
    fit: beginner || conservative,
    conservative,
    history: new Map(),
    usage: new Map(),
    beginner,
  };
}

// 10.6 `generatedInputs`: the caution ids and named swaps (in line order, `namedSwapIds`) of the lines this run's note
// step gives, with this run's database version and phrasebook hash when both were rendered here, else the ones already
// recorded.
function generatedInputsOf(it, note, recorded, I, pbHash, pb) {
  const again = new Set(listOf(note.renderedAgain));
  const howCarried = it.nctx.carried.HOW !== undefined && !again.has('HOW');
  const swapCarried = it.nctx.carried.SWAP !== undefined && !again.has('SWAP');
  const old = isObject(recorded) ? recorded : null;
  const keepOld = (howCarried || swapCarried) && old !== null;
  return {
    cautionIds: howCarried && old ? [...listOf(old.cautionIds)] : [...listOf(it.slot.cautionIds)],
    swapIds: swapCarried && old ? [...listOf(old.swapIds)] : namedSwapIds(note.lines.SWAP, it.nctx.swaps, pb),
    databaseVersion: keepOld && typeof old.databaseVersion === 'string' ? old.databaseVersion : String(I.db.version),
    phrasebookHash: keepOld && Object.hasOwn(old, 'phrasebookHash') ? old.phrasebookHash : pbHash,
  };
}

// `notesOutdated` (10.6): a carried HOW or SWAP that would read differently rendered from the current inputs, as a
// refresh (`REFRESH_NOTES`) would write it: with nothing carried, on a note with the same STOP line placement as the
// note it judges (`placement`: `safetyLine` on the STOP holder, with `stopOutsideBudget` when the line is placed over
// the budget). A STOP holder's HOW compacted only to make room for the STOP line is compacted the same way by the
// refresh, so it is never counted (final coach findings P2X-01, P4S7-01, P5S7-01, P6S-01).
function outdated(it, note, placement) {
  const carried = it.nctx.carried;
  if (carried.HOW === undefined && carried.SWAP === undefined) return false;
  try {
    const freshNote = renderExerciseNote(it.slot, { ...it.nctx, ...placement, carried: {}, userOwned: [] });
    return ['HOW', 'SWAP'].some((label) => carried[label] !== undefined && !listOf(note.renderedAgain).includes(label) && freshNote.lines[label] !== carried[label]);
  } catch (error) {
    if (error instanceof EngineError || error instanceof TypeError || error instanceof RangeError) return false;
    throw error;
  }
}

// Hevy's note of each managed slot, as `mergeNotes` reads it: through the rebase's acknowledged state, else by
// aligning the routine with the plan's own version of the session.
function hevyNotesOf(plan, session, C, status, R) {
  const out = new Map();
  if (!isObject(C)) return out;
  const cx = listOf(C.exercises);
  const ack = listOf(status?.acknowledge?.exercises);
  if (ack.length === cx.length && ack.length > 0) {
    ack.forEach((e, j) => {
      if (typeof e?.trackKey === 'string' && !out.has(e.trackKey)) out.set(e.trackKey, cx[j]?.note ?? null);
    });
    return out;
  }
  const planned = listOf(plannedRoutine(plan, session, { rules: R }).exercises);
  const { refKeys, otherKeys } = assignKeys(planned, cx);
  otherKeys.forEach((k, j) => {
    const i = refKeys.indexOf(k);
    const slotKey = i < 0 ? null : planned[i].trackKey;
    if (typeof slotKey === 'string' && !out.has(slotKey)) out.set(slotKey, cx[j]?.note ?? null);
  });
  return out;
}

// 10.6: a slot whose exercise changed regenerates every line, merged with the replaced exercise's lines. Beyond the
// app swaps and swaps the rebase and the progression record, a restructure or a rollback can put another exercise
// under a slot key the head used: such a slot is merged against the head's slot of the same session that held its
// exercise (`replaces`), or as a new exercise when the head's session had none of it.
function withExerciseChanges(plan, head, rebased) {
  const adopted = [...listOf(rebased?.adopted)];
  const adoptedSlots = new Set(listOf(rebased?.adoptedSlots));
  const rekeys = new Map();
  for (const session of activeSessions(plan)) {
    const rekey = new Map();
    rekeys.set(session.key, rekey);
    const known = replacedSlots(plan, rebased, session.key);
    const before = listOf(head?.runtime?.pushed?.[session.key]?.baseline?.exercises).filter((e) => typeof e?.trackKey === 'string');
    if (before.length === 0) continue;
    const templateAt = new Map(before.map((e) => [e.trackKey, e.templateId]));
    const claimed = new Set();
    const slots = listOf(session.slots).filter((slot) => isObject(slot) && slot.managed !== false);
    for (const slot of slots) if (templateAt.get(slot.key) === slot.templateId) claimed.add(slot.key);
    for (const slot of slots) {
      if (known.has(slot.key) || adoptedSlots.has(slot.key) || templateAt.get(slot.key) === slot.templateId) continue;
      const from = before.find((e) => e.templateId === slot.templateId && !claimed.has(e.trackKey));
      if (templateAt.has(slot.key) && !rekey.has(slot.key)) rekey.set(slot.key, null);
      if (from) {
        claimed.add(from.trackKey);
        adopted.push({ kind: 'NOTE_SOURCE', scope: { session: session.key, slot: slot.key }, replaces: from.trackKey });
        rekey.set(from.trackKey, slot.key);
      } else {
        adoptedSlots.add(slot.key);
      }
    }
  }
  // Hevy's note of an exercise is read through the acknowledged state's slot keys, which are the head's: they follow
  // the exercise to its slot here, and a head key whose exercise left it no longer names a note.
  const routines = listOf(rebased?.routines).map((r) => {
    const rekey = rekeys.get(r?.session);
    if (!isObject(r?.acknowledge) || !rekey || rekey.size === 0) return r;
    const exercises = listOf(r.acknowledge.exercises).map((e) => (typeof e?.trackKey === 'string' && rekey.has(e.trackKey) ? { ...e, trackKey: rekey.get(e.trackKey) } : e));
    return { ...r, acknowledge: { ...r.acknowledge, exercises } };
  });
  return { ...(isObject(rebased) ? rebased : {}), adopted, adoptedSlots: [...adoptedSlots].sort(), routines };
}

function replacedSlots(plan, rebased, sessionKey) {
  const out = new Map();
  for (const a of listOf(rebased?.adopted)) {
    if (a?.scope?.session === sessionKey && typeof a.replaces === 'string' && typeof a.scope.slot === 'string' && a.unmanaged !== true) out.set(a.scope.slot, a.replaces);
  }
  for (const c of listOf(plan?.changelog)) {
    if (c?.kind === 'SWAP' && c.scope?.session === sessionKey && typeof c.scope.newSlot === 'string' && typeof c.scope.slot === 'string') out.set(c.scope.newSlot, c.scope.slot);
  }
  return out;
}

// An unmanaged exercise is copied from Hevy unchanged ([SYN 2.5] step 4): its form in Hevy's routine (by the
// rebase's slot keys), else the last pushed baseline's.
function unmanagedCurrent(slot, status, C, pushed) {
  const ack = listOf(status?.acknowledge?.exercises);
  const cx = listOf(C?.exercises);
  const i = ack.findIndex((e) => e?.trackKey === slot.key);
  if (i >= 0 && isObject(cx[i])) return structuredClone(cx[i]);
  if (i >= 0) return structuredClone(ack[i]);
  const kept = listOf(pushed?.baseline?.exercises).find((e) => e?.trackKey === slot.key);
  if (isObject(kept)) return structuredClone(kept);
  const byTemplate = cx.find((e) => e?.templateId === slot.templateId);
  return isObject(byTemplate) ? structuredClone(byTemplate) : undefined;
}

// "Paste my note" (`session-note`): the generated routine note followed by the user's lines, rendered as the payload
// builder renders it.
function pastedRoutineNote(plan, session, userLines, step, I) {
  const active = activeSessions(plan);
  const note = renderRoutineNote({ ...session, userRoutineLines: [...userLines] }, {
    planName: plan.profile?.planName ?? plan.name,
    noteVersion: Number.isInteger(plan.header?.noteVersion) && plan.header.noteVersion >= 1 ? plan.header.noteVersion : 1,
    fullBodyPlan: active.length > 0 && active.every((s) => s.kind === 'FB'),
    warmupSets: plan.profile?.warmupSets === true,
    phrasebook: step.phrasebook ?? null,
    R: I.R,
    markers: personalMarkers(plan.profile, I.taxonomy, I.phrasebook ?? null, I.db),
    profile: plan.profile,
    taxonomy: I.taxonomy,
    db: I.db,
  });
  return { routineNote: note.text, routineNoteLines: [...note.lines] };
}

// "Leave it empty" (`note-cleared`) puts the slot in the user's note mode; the note step then runs again.
function withNoteModes(plan, modes) {
  const out = structuredClone(plan);
  out.changelog = listOf(out.changelog);
  let n = Math.max(0, ...out.changelog.map((c) => Number(/^c([1-9][0-9]*)$/.exec(c?.id ?? '')?.[1] ?? 0)));
  for (const { session, slot } of modes) {
    const s = activeSessions(out).find((x) => x.key === session);
    const target = listOf(s?.slots).find((x) => x?.key === slot);
    if (!isObject(target) || target.noteMode === 'user') continue;
    target.noteMode = 'user';
    n += 1;
    out.changelog.push({
      id: `c${n}`,
      kind: 'ADOPTED_EDIT',
      scope: { session, slot },
      paths: [`/sessions/${session}/slots/${slot}/noteMode`],
      from: { noteMode: 'generated' },
      to: { noteMode: 'user' },
      reason: { code: 'NOTE_CLEARED', params: {} },
      rule: 'sync.noteCleared',
      auto: false,
    });
  }
  out.header = { ...out.header, contentHash: contentHash(out.prescription) };
  return out;
}

function routinesAfterMerge(routines, merged) {
  return listOf(routines).map((r) => {
    const m = merged?.[r.session];
    if (r.status !== 'skipped' && isObject(m) && m.status === 'skipped') return { session: r.session, routineId: r.routineId ?? null, status: 'skipped', questions: [...listOf(m.questions)] };
    return r;
  });
}

function unexplainedSessions(report) {
  return listOf(report?.routines).filter((r) => r?.unexplained === true).map((r) => r.session);
}

// [SYN 2.5] step 5 `changed`: sessions whose desired routine differs from Hevy's (`writeDiffs(canon(D), C, B)`), a
// session the last commit left pending a write included.
function payloadChanges(staged, head, step, report, I) {
  const out = new Set(listOf(head.runtime?.sync?.pendingWrites));
  for (const s of activeSessions(staged)) {
    const C = listOf(report?.routines).find((r) => r?.session === s.key)?.current;
    const notes = step.sessions[s.key];
    if (!isObject(C) || !isObject(notes) || !isObject(notes.notes)) continue;
    try {
      const { desired } = desiredRoutine(staged, s.key, { ...notes, R: I.R, db: I.db, taxonomy: I.taxonomy, phrasebook: step.phrasebook ?? null, resolution: I.resolution });
      const canon = canonRoutine(buildRoutineBody(desired, 'put'));
      if (writeDiffs(canon, C, head.runtime?.pushed?.[s.key]?.baseline ?? null).length > 0) out.add(s.key);
    } catch (error) {
      if (!(error instanceof TypeError || error instanceof EngineError)) throw error;
    }
  }
  return [...out].filter((k) => activeSessions(staged).some((s) => s.key === k)).sort();
}

// The sessions whose notes as sent differ from Hevy's, each note compared with its own exercise's in Hevy (the
// acknowledged state's keys following the exercises as the note step reads them, `withExerciseChanges`).
function sessionsWithNewNotes(staged, head, step, report, rebased, I) {
  const keyed = withExerciseChanges(staged, head, rebased);
  const out = [];
  for (const s of activeSessions(staged)) {
    const notes = step.sessions[s.key]?.notes;
    if (!isObject(notes)) continue;
    const C = listOf(report?.routines).find((r) => r?.session === s.key)?.current;
    const status = listOf(keyed.routines).find((r) => r?.session === s.key) ?? null;
    const have = hevyNotesOf(staged, s, C, status, I.R);
    if (Object.entries(notes).some(([slot, note]) => normText(note) !== normText(have.get(slot) ?? null))) out.push(s.key);
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Results

function failUncovered(result, questions) {
  const covered = new Set(questions.flatMap((q) => listOf(q.findings).map((f) => `${f.code}|${canonicalJson(f.scope ?? {})}`)));
  const blocking = listOf(result.findings).filter((f) => ((f.severity === 'block' && f.code !== 'NOTE_AT_CAP') || (f.severity === 'decision' && f.accepted !== true)) && !covered.has(`${f.code}|${canonicalJson(f.scope ?? {})}`));
  if (blocking.length === 0) return;
  const findings = blocking.map((f) => ({ code: f.code, severity: f.severity, scope: f.scope, params: f.params ?? {} }));
  fail('VALIDATION_FAILED', `The new plan does not pass the plan check: ${findings.slice(0, 3).map((f) => f.code).join(', ')}${findings.length > 3 ? ` and ${findings.length - 3} more` : ''}. Nothing was staged.`, {
    findings: findings.slice(0, LIST_CAPS.findings),
    count: findings.length,
  }, 1);
}

function heldWarnings(findings, staged, I) {
  return listOf(findings).filter((f) => f.code === 'NOTE_AT_CAP').map((f) => {
    const slot = activeSessions(staged).find((s) => s.key === f.scope.session)?.slots?.find((x) => x?.key === f.scope.slot);
    const name = entryTitle(I, I.db.entries.get(slot?.entryId)) ?? f.scope.slot;
    const labels = listOf(f.params?.labels);
    return warning('NOTE_AT_CAP', `Session ${f.scope.session} is not updated this run: the note of ${name} is at Hevy's note limit, and its ${labels.join(', ')} line${labels.length === 1 ? ' carries' : 's carry'} a change for your safety. Shorten that note in the app; the next run writes the session.`, { session: f.scope.session, slot: f.scope.slot, labels });
  });
}

/**
 * The 5.3 preview of a staged run, shared with rollback-preview: `changes` and `notes` capped at
 * `LIST_CAPS.findings` (5.1), and for a recalculation (`x.recalc`) `notesOutdated` and the run's `suggestions`
 * (`suggestionsOf`).
 * @param {object} x
 * @returns {{data: object, warnings: object[], truncated: object}}
 */
export function previewResult(x) {
  const { staging, staged, head, I, step, entries } = x;
  const truncated = {};
  const token = staging.token ?? null;
  const warnings = [...listOf(x.warnings), ...folderNameWarnings(staged, I, entries)];
  const data = {
    runId: staging.preview.runId,
    ...(token ? { token } : {}),
    mode: I.mode,
    kind: staging.preview.kind,
    changes: changesOf(staged, head, I),
    notes: noteChanges(staged, head, step, entries, x.held, I.local === true),
    proposals: proposalsOf(x.candidate?.proposals ?? [], staged, I, x.heldTracks ?? [], head),
    questions: x.questions,
    writes: entries.map((e) => writeRow(e, staged, head, listOf(staging.preview.requests))),
    retire: entries.filter((e) => e.kind === 'retire').map((e) => e.title ?? sessionTitle(head, head, e.session)),
    warnings,
    validation: { passed: x.result.passed === true, blocking: capList(listOf(x.result.blocking), LIST_CAPS.findings, 'validation.blocking', truncated) },
    ...(token ? { command: applyCommand(staged.planId, staging.preview.runId, token) } : {}),
    ...(x.recalc ? { notesOutdated: x.notesOutdated ?? 0, suggestions: suggestionsOf(x.candidate?.suggestions, head, I, truncated) } : {}),
  };
  data.changes = capList(data.changes, LIST_CAPS.findings, 'changes', truncated);
  data.notes = capList(data.notes, LIST_CAPS.findings, 'notes', truncated);
  return { data, warnings, truncated };
}

// One row of the preview's `writes[]` (5.3): `{op, kind, title, permanent, session?}`, and for a custom-exercise POST
// (`kind` "template", which names no session) the custom exercise's title and `type`, the exercise type its staged
// body creates and Hevy never lets anyone change, so the skill names both when it asks for consent (R-04-040).
function writeRow(e, staged, head, requests) {
  if (e.kind === 'template') {
    const request = requests.find((r) => isObject(r) && r.entryId === e.entryId && isObject(r.body?.exercise)) ?? null;
    return { op: e.op, kind: e.kind, title: request?.title ?? null, permanent: e.op === 'POST', type: customWriteType(request) };
  }
  return { op: e.op, kind: e.kind, title: e.title ?? sessionTitle(staged, head, e.session), permanent: e.op === 'POST', ...(typeof e.session === 'string' ? { session: e.session } : {}) };
}

/**
 * The run's suggestions as recalc-preview prints them (DESIGN.md 5.3 preview `suggestions`; [PRO 4.8] "preview
 * lines"; R-09-042): what recalculation did not do and why, which the skill tells the user, `{code, params, name?,
 * entryName?}` each in the run's order, capped at `LIST_CAPS.findings` (`truncated.suggestions`). Among them a swap
 * request that changed nothing (`NO_ELIGIBLE_SWAP` with its `cause`: `slot_not_found`, `not_in_database`, `harsher`,
 * `no_pool_safe_swap` or the first validator check that blocked every candidate) and an exercise the user picked that
 * the validator blocks (`SWAP_ENTRY_BLOCKED` with `blockedBy`), so a request whose candidates all fail is never
 * dropped in silence. `name` is the Hevy title of the exercise the suggestion is about (the head's exercise at
 * `params.slot`, else on `params.trackId`), `entryName` that of `params.entryId` (the exercise the user picked); each
 * is absent when the plan or the database does not name one.
 * @param {object[] | null | undefined} suggestions `recalculate`'s `suggestions`
 * @param {object} head the plan the answers refer to
 * @param {object} I the preview's inputs (`db`, `resolution`)
 * @param {Record<string, number>} truncated
 * @returns {object[]}
 */
export function suggestionsOf(suggestions, head, I, truncated) {
  const titleOf = (entryId) => (typeof entryId === 'string' ? entryTitle(I, I.db.entries.get(entryId)) : null);
  const rows = listOf(suggestions).filter((s) => isObject(s) && typeof s.code === 'string').map((s) => {
    const params = isObject(s.params) ? structuredClone(s.params) : {};
    const row = { code: s.code, params };
    const name = titleOf(slotEntryId(head, params.slot) ?? head?.prescription?.tracks?.[params.trackId]?.entryId);
    if (typeof name === 'string') row.name = name;
    const entryName = titleOf(params.entryId);
    if (typeof entryName === 'string') row.entryName = entryName;
    return row;
  });
  return capList(rows, LIST_CAPS.findings, 'suggestions', truncated);
}

function slotEntryId(plan, key) {
  if (typeof key !== 'string') return null;
  for (const s of activeSessions(plan)) {
    const slot = listOf(s.slots).find((x) => x?.key === key);
    if (typeof slot?.entryId === 'string') return slot.entryId;
  }
  return null;
}

// 10.7: a name chosen before a later report is not checked again at recalculation or rollback, and Hevy cannot rename
// a folder (H-RT-8), so the plan's folder keeps a name that now holds a personal marker of the current profile, while
// the routine notes name the plan `Plan v{noteVersion}.` instead (10.3). A folder this run creates takes the same
// title, so the preview names that one.
function folderNameWarnings(staged, I, entries) {
  const hevy = staged?.hevy;
  if (I.local || !isObject(hevy) || !isObject(staged.profile)) return [];
  const post = listOf(entries).find((e) => e?.op === 'POST' && e.kind === 'folder') ?? null;
  if (post === null && !Number.isFinite(hevy.folderId)) return [];
  const kept = typeof hevy.folderTitle === 'string' && hevy.folderTitle !== '' ? hevy.folderTitle : staged.name;
  const title = post !== null && typeof post.title === 'string' && post.title !== '' ? post.title : kept;
  if (typeof title !== 'string' || title === '') return [];
  const markers = personalMarkers(staged.profile, I.taxonomy, I.phrasebook ?? null, I.db);
  const words = findPersonal(title, markers, { name: true });
  if (words.length === 0) return [];
  const planName = staged.profile.planName ?? staged.name;
  const noteVersion = Number.isInteger(staged.header?.noteVersion) && staged.header.noteVersion >= 1 ? staged.header.noteVersion : 1;
  const notesRenamed = typeof planName === 'string' && findPersonal(planName, markers, { name: true }).length > 0;
  const quoted = words.map((w) => `"${w}"`).join(', ');
  const folder = post !== null
    ? `The new Hevy folder this run creates is titled "${title}", the plan's name, which contains ${quoted}, matching what you reported; Hevy cannot rename or delete folders through the planner, and anyone you share the folder or its routines with can see the title.`
    : `The Hevy folder "${title}" keeps its name, because Hevy cannot rename folders, and the name contains ${quoted}, matching what you reported; anyone you share the folder or its routines with can see it.`;
  return [warning(
    'FOLDER_NAME_KEPT',
    `${folder}${notesRenamed ? ` The routine notes name the plan "Plan v${noteVersion}." instead.` : ''} You can rename the folder in the Hevy app.`,
    { folderTitle: title, words, created: post !== null, ...(notesRenamed ? { noteVersion } : {}) },
  )];
}

function pendingResult(head, runId, journal) {
  return {
    data: { runId, mode: head.hevy?.mode === 'local-only' ? 'local-only' : 'hevy', kind: 'none', pendingApply: journalSummary(head.planId, journal), changes: [], notes: [], proposals: [], questions: [], writes: [], retire: [], warnings: [], validation: null },
  };
}

function noneResult(head, runId, candidate, I) {
  const truncated = {};
  return {
    data: {
      runId,
      mode: I.mode,
      kind: 'none',
      changes: [],
      notes: [],
      proposals: proposalsOf(candidate.proposals ?? [], head, I, []),
      questions: (candidate.questions ?? []).map(progressionQuestion),
      writes: [],
      retire: [],
      warnings: [],
      validation: null,
      notesOutdated: 0,
      suggestions: suggestionsOf(candidate.suggestions, head, I, truncated),
    },
    truncated,
  };
}

// ---------------------------------------------------------------------------------------------------------------
// The change list (5.3 `changes`)

/**
 * The preview's per-exercise diff (DESIGN.md 5.3 `changes`, BRIEF §9), read from the staged plan's changelog: one row
 * per changelog item and exercise slot it touches, `{slot, name, kind, from, to, reason, base?}`, `kind` the item's
 * and `reason` its code. A row of a slot carries what the slot's routine exercise holds before this run (the head
 * rendered with its overlays) and after it (the staged plan rendered with its overlays): `load`, `sets`, `repRange`,
 * `target`, `effort`, `topSet` and `backoff`, plus `lighter: true` under an easy week or a pain hold, merged over the
 * item's own values of other kinds (a rest, an exercise, a state, a ceiling). So `to` is what the write plan sends for
 * that slot, the effort and target its notes' DO line reads, and every row of one exercise shows the same values.
 * When an overlay renders either side, `base` `{from, to}` gives the plan's own prescription without it, the one that
 * comes back once it ends. An item names its slots by its scope (`slot`, `slots`, `newSlot`, else `trackId`); an
 * item naming none (an overlay added or ended, a session or plan change) is one row with `slot` null. Every active
 * slot whose routine exercise changes and that no row shows gets one from each overlay item whose overlay covers it
 * (an easy week's sets, loads and effort), else from the items of its session (a restructure), else from the
 * plan-wide items (a profile change), else one row with `kind` null and reason `RENDERED` (its routine is written
 * differently with no item naming it, such as a new body weight under an overlay), so no change of what is written
 * is left out, and an exercise a pain hold covers keeps the rows of its own items (`PAIN_HOLD`, a decision, a
 * re-fit), each showing the lighter values, so the list stays compact (5.1's cap). Every load is text in the
 * exercise's unit, a nested back-off load included (`_view.mjs`).
 *
 * A row's two sides are one exercise (Stage 6 findings p7 N1, P5-08): a restructure lays a session out again and keys
 * its slots by position, so a key can name one exercise in the head and another in the staged plan. Each session's
 * slots are paired by exercise (`slotPairs`): the head's slot of the same track, else of the same exercise (a track the
 * layout split or created again for it), never by key alone; a slot with no partner is an exercise added (`from` null)
 * or removed (`to` null). A key an item names is read on the side its scope says (`refOf`: the slot holding the item's
 * track, else the staged slot, or the head's for a removal), and the row carries the exercise's key in the staged plan
 * (the head's for a removed one), so every row of one exercise has one key, its name and that exercise's own values.
 * @param {object} staged
 * @param {object} head
 * @param {object} I the preview's inputs (`R`, `db`)
 * @returns {object[]}
 */
export function changesOf(staged, head, I) {
  const ctx = { R: I.R, db: I.db };
  const items = listOf(staged.changelog).filter(isObject);
  const pairs = slotPairs(head, staged);
  const views = new Map();
  const viewOf = (ref) => {
    if (!views.has(ref)) views.set(ref, slotChange(staged, head, ref, ctx));
    return views.get(ref);
  };
  const refsOf = items.map((c) => refsOfItem(c, pairs));
  const carried = new Set();
  items.forEach((c, i) => {
    if (!carriesViews(c)) return;
    for (const ref of refsOf[i]) if (viewOf(ref) !== null) carried.add(ref);
  });
  const changed = pairs.refs.filter((ref) => ref.after !== null && viewOf(ref)?.changed === true);
  const extra = items.map(() => new Set());
  const explained = new Set();
  const overlays = items.map((c) => overlayOfItem(staged, head, c));
  const picks = [
    (c, i, ref) => overlays[i] !== null && coversTrack(overlays[i], ref.after.trackId),
    (c, i, ref) => sessionsOfScope(c).includes(ref.session),
    (c) => isPlanWide(c),
  ];
  for (const pick of picks) {
    const open = changed.filter((ref) => !carried.has(ref) && !explained.has(ref));
    items.forEach((c, i) => {
      for (const ref of open) {
        if (!pick(c, i, ref)) continue;
        extra[i].add(ref);
        explained.add(ref);
      }
    });
  }
  const out = [];
  items.forEach((c, i) => {
    const refs = [...new Set([...refsOf[i], ...extra[i]])].sort((a, b) => compareText(a.key, b.key) || compareText(a.session, b.session));
    if (refs.length === 0) out.push(changeRow(c, null, null, staged, head, I));
    for (const ref of refs) out.push(changeRow(c, ref, viewOf(ref), staged, head, I));
  });
  for (const ref of changed) {
    if (carried.has(ref) || explained.has(ref)) continue;
    out.push(changeRow({ kind: null, reason: { code: 'RENDERED' }, scope: { slot: ref.key }, from: null, to: null }, ref, viewOf(ref), staged, head, I));
  }
  return out;
}

/**
 * The slots of the head and the staged plan paired by exercise, session by session (`changesOf`): each staged slot
 * with the head's first unpaired slot of the same session holding its track, then the rest with one holding the same
 * exercise (`entryId`, else `templateId`). `refs` lists one `{session, key, before, after}` per pair and per unpaired
 * slot (the staged sessions in order, then the head's sessions the staged plan no longer has), `key` the staged slot's
 * key, else the head's; `staged` and `head` map each side's slot keys to them.
 * @param {object} head
 * @param {object} staged
 * @returns {{refs: object[], staged: Map<string, object>, head: Map<string, object>}}
 */
function slotPairs(head, staged) {
  const out = { refs: [], staged: new Map(), head: new Map() };
  const slotsOf = (plan, key) => listOf(activeSessions(plan).find((s) => s.key === key)?.slots).filter((slot) => isObject(slot) && typeof slot.key === 'string');
  const keys = [...new Set([...activeSessions(staged), ...activeSessions(head)].map((s) => s.key).filter((k) => typeof k === 'string'))];
  for (const session of keys) {
    const after = slotsOf(staged, session);
    const before = slotsOf(head, session);
    const partner = new Map();
    const taken = new Set();
    const match = (same) => {
      for (const a of after) {
        if (partner.has(a)) continue;
        const b = before.find((x) => !taken.has(x) && same(a, x));
        if (b === undefined) continue;
        partner.set(a, b);
        taken.add(b);
      }
    };
    match((a, b) => typeof a.trackId === 'string' && a.trackId === b.trackId);
    match((a, b) => (typeof a.entryId === 'string' && a.entryId === b.entryId) || (!a.entryId && !b.entryId && typeof a.templateId === 'string' && a.templateId === b.templateId));
    const add = (ref) => {
      out.refs.push(ref);
      if (ref.after !== null) out.staged.set(ref.after.key, ref);
      if (ref.before !== null) out.head.set(ref.before.key, ref);
    };
    for (const a of after) add({ session, key: a.key, before: partner.get(a) ?? null, after: a });
    for (const b of before) if (!taken.has(b)) add({ session, key: b.key, before: b, after: null });
  }
  return out;
}

// The pairs an item names: each key of its scope (`slots`, `slot`, `newSlot`) read on its side (`refOf`), else (no key,
// or none that either plan holds) the slots of its track, in the staged plan or, when it holds none, in the head.
function refsOfItem(c, pairs) {
  const s = isObject(c?.scope) ? c.scope : {};
  const keys = [...listOf(s.slots), s.slot, s.newSlot].filter((k) => typeof k === 'string');
  const out = new Set();
  for (const key of keys) {
    const ref = refOf(c, key, pairs);
    if (ref !== null) out.add(ref);
  }
  if (out.size === 0 && typeof s.trackId === 'string') {
    const holding = (side) => pairs.refs.filter((ref) => ref[side]?.trackId === s.trackId);
    const found = holding('after');
    for (const ref of found.length > 0 ? found : holding('before')) out.add(ref);
  }
  return [...out];
}

// The pair a key of an item's scope names. A key both plans hold for different exercises (a restructure keyed the
// session again) is read on the side whose slot holds the item's track (`scope.trackId`, the exercise the item is
// about), else in the staged plan, or in the head for an item that removes its exercise (`to` null).
function refOf(c, key, pairs) {
  const after = pairs.staged.get(key) ?? null;
  const before = pairs.head.get(key) ?? null;
  if (after === null || before === null || after === before) return after ?? before;
  const trackId = c?.scope?.trackId;
  if (typeof trackId === 'string') {
    if (after.after?.trackId === trackId) return after;
    if (before.before?.trackId === trackId) return before;
    if (after.before?.trackId === trackId) return after;
    if (before.after?.trackId === trackId) return before;
  }
  return (c.to === null || c.to === undefined) && c.from !== null && c.from !== undefined ? before : after;
}

// A pair's routine exercise before (its head slot) and after (its staged slot), rendered with their overlays;
// `changed` compares what is written (the loads in C, the exercise, and for a hold or a carry, whose view shows no
// effort, the injury reserve its DO line says in words), never the display.
function slotChange(staged, head, ref, ctx) {
  const { before, after } = ref;
  const from = renderedRx(head, before, ctx);
  const to = renderedRx(staged, after, ctx);
  if (from === null && to === null) return null;
  const identity = (plan, slot, view) => (view === null ? null : { entryId: slot.entryId ?? null, templateId: slot.templateId ?? null, rx: view.raw, reserve: reserveInWords(plan, slot) });
  const out = {
    from: from?.shown ?? null,
    to: to?.shown ?? null,
    changed: canonicalJson(identity(head, before, from)) !== canonicalJson(identity(staged, after, to)),
  };
  if (from?.raw.lighter === true || to?.raw.lighter === true) {
    out.base = { from: renderedRx(head, before, ctx, { base: true })?.shown ?? null, to: renderedRx(staged, after, ctx, { base: true })?.shown ?? null };
  }
  return out;
}

function changeRow(c, ref, change, staged, head, I) {
  const show = trackLoadShower(trackOf(staged, head, c) ?? trackOfRef(staged, head, ref), I.db, staged);
  const row = {
    slot: ref === null ? null : ref.key,
    name: ref === null ? null : slotName(ref, I),
    kind: c.kind ?? null,
    from: shownLoads(c.from ?? null, show),
    to: shownLoads(c.to ?? null, show),
    reason: c.reason?.code ?? c.kind ?? null,
  };
  if (ref === null || change === null || !carriesViews(c)) return row;
  row.from = withView(row.from, change.from);
  row.to = withView(row.to, change.to);
  if (change.base) row.base = change.base;
  return row;
}

// The item's own values of other kinds (a rest, an exercise, a state, a ceiling) with the rendered prescription over
// them; its own prescription values are the plan's steps, never what is written, so the rendered ones replace them.
function withView(own, view) {
  const out = {};
  if (isObject(own)) for (const [k, v] of Object.entries(own)) if (!RX_KEYS.includes(k)) out[k] = v;
  if (view === null) return Object.keys(out).length > 0 ? out : null;
  return { ...out, ...view };
}

// Rows carry the slot's views when the item's own values are objects (or absent), so they can be merged.
function carriesViews(c) {
  return (c.from === null || c.from === undefined || isObject(c.from)) && (c.to === null || c.to === undefined || isObject(c.to));
}

// The overlay an item adds, ends or changes (its scope's `overlay`), as the staged plan, the head or the staged plan's
// overlay history holds it.
function overlayOfItem(staged, head, c) {
  const id = c?.scope?.overlay;
  if (typeof id !== 'string') return null;
  const found = staged.prescription?.overlays?.[id] ?? head.prescription?.overlays?.[id]
    ?? listOf(staged.prescription?.planState?.overlayHistory).find((o) => o?.id === id) ?? null;
  return isObject(found) ? found : null;
}

function sessionsOfScope(c) {
  const s = isObject(c?.scope) ? c.scope : {};
  return [...(typeof s.session === 'string' ? [s.session] : []), ...listOf(s.sessions).filter((k) => typeof k === 'string')];
}

const ITEM_TARGET_KEYS = Object.freeze(['slot', 'slots', 'newSlot', 'trackId', 'tracks', 'overlay', 'session', 'sessions']);

function isPlanWide(c) {
  const s = isObject(c?.scope) ? c.scope : {};
  return !ITEM_TARGET_KEYS.some((k) => s[k] !== undefined && s[k] !== null);
}

function trackOf(staged, head, c) {
  const id = c?.scope?.trackId;
  if (typeof id !== 'string') return null;
  return staged.prescription.tracks?.[id] ?? head.prescription.tracks?.[id] ?? null;
}

function trackOfRef(staged, head, ref) {
  if (ref === null) return null;
  const track = (plan, slot) => (isObject(slot) && isObject(plan.prescription?.tracks?.[slot.trackId]) ? plan.prescription.tracks[slot.trackId] : null);
  return track(staged, ref.after) ?? track(head, ref.before);
}

function slotName(ref, I) {
  const slot = ref.after ?? ref.before;
  return entryTitle(I, I.db.entries.get(slot.entryId)) ?? slot.templateId ?? ref.key;
}

function compareText(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * The preview's note changes (DESIGN.md 5.3 `notes`, BRIEF §9 "the note changes"): `{slot, label, before?, after}`
 * for each generated line this run gives an exercise that differs from the line the head stored for that exercise
 * (`runtime.pushed` `generatedLines`, 10.5), `slot` the exercise's key in the staged plan and `before` absent for a
 * line the exercise did not have. The notes listed are those of every routine the run writes, but a session
 * `NOTE_AT_CAP` holds back and a note the hard cap sends as Hevy holds it. A local-only plan has no writes: every
 * active session is listed as if written, since the user types its changed lines into Hevy by hand from this list and
 * `hevy-entry.md` (Stage 6 finding p7 N6).
 *
 * The head's line is its own exercise's (finding p7 N6): a restructure keys a session's slots by position, so a key can
 * name another exercise in the head. Each staged slot is paired with the head's slot of its session that holds its
 * track, else its exercise (`slotPairs`, as `changesOf` pairs them), never by key alone; a slot with no partner is an
 * exercise new to its session, all of whose lines are listed without `before`.
 * @param {object} staged
 * @param {object} head
 * @param {object} step the note step's result (`notesAndMerge`): `merged`, `sessions` and `stored` by session
 * @param {object[]} entries the write plan's entries
 * @param {string[]} held the sessions `NOTE_AT_CAP` holds back
 * @param {boolean} local a local-only plan
 * @returns {{slot: string, label: string, before?: string, after: string}[]}
 */
export function noteChanges(staged, head, step, entries, held, local) {
  const writes = new Set(listOf(entries).filter((e) => e.kind !== 'retire').map((e) => e.session));
  const pairs = slotPairs(head, staged);
  const out = [];
  for (const s of activeSessions(staged)) {
    if ((local !== true && !writes.has(s.key)) || listOf(held).includes(s.key)) continue;
    const m = step.merged?.[s.key];
    const lines = isObject(m) && m.status === 'merged' ? m.generatedLines : step.sessions?.[s.key]?.generatedLines;
    if (!isObject(lines)) continue;
    const stored = step.stored?.[s.key] ?? {};
    for (const [slot, record] of Object.entries(lines)) {
      if (isObject(m?.notes?.[slot]) && m.notes[slot].hardCap === true) continue;
      const partner = pairs.staged.get(slot)?.before ?? null;
      const last = partner === null ? {} : linesRecord(stored[partner.key]);
      for (const [label, after] of Object.entries(record ?? {})) {
        const before = last[label];
        if (typeof after !== 'string' || after === before) continue;
        out.push({ slot, label, ...(typeof before === 'string' ? { before } : {}), after });
      }
    }
  }
  return out;
}

/**
 * The preview's `proposals` (DESIGN.md 5.3): each `{id, kind, scope, slots?, name?, reason, options, recommended,
 * held?, capQuestion?}`, the slots and name of a track's proposal from `plan`, every load as text in the exercise's
 * unit, the options as `optionView` gives them, a swap option with the exercise it swaps to (`swapTo`, named as the
 * user sees it in Hevy; Stage 6 finding p2 N6), and a time restructure that no layout fits at the lifter's pace with
 * the cap question to ask beside it (`withCapQuestion`, D-084). A swap's method change (`swapTo.method`) compares with the exercise the option
 * replaces: a track proposal's track in `plan`; a slot proposal's (a safety swap's `{session, slot}`) in `head`, the
 * plan the user trains now, since the candidate already holds the swap under a new slot key and a redistributed layout
 * can give the key to another exercise (Stage 6 finding P1F-03).
 * @param {object[]} proposals the candidate's proposals
 * @param {object} plan the plan the preview is read from
 * @param {object} I the preview's inputs (`db`, `resolution`)
 * @param {string[]} heldTracks the tracks of routines `NOTE_AT_CAP` holds back
 * @param {object} [head] the head the run started from; `plan` when the preview is read from the head itself
 * @returns {object[]}
 */
export function proposalsOf(proposals, plan, I, heldTracks, head = plan) {
  const held = new Set(heldTracks);
  const nameOf = (entryId) => entryTitle(I, I.db.entries.get(entryId)) ?? entryId;
  return listOf(proposals).map((p) => {
    const trackId = p.scope?.trackId;
    const slots = [];
    let entryId = null;
    if (typeof trackId === 'string') {
      for (const s of activeSessions(plan)) {
        for (const slot of listOf(s.slots)) {
          if (slot?.trackId !== trackId) continue;
          slots.push(slot.key);
          entryId ??= slot.entryId ?? null;
        }
      }
    }
    const track = typeof trackId === 'string' ? (plan.prescription?.tracks?.[trackId] ?? null) : null;
    const show = trackLoadShower(track, I.db, plan);
    const swapped = track ?? slotTrack(head, p.scope, p.trigger?.entryId);
    return {
      id: p.proposalId,
      kind: p.kind,
      scope: structuredClone(p.scope ?? {}),
      ...(slots.length > 0 ? { slots, name: entryTitle(I, I.db.entries.get(entryId)) ?? null } : {}),
      reason: shownLoads(p.reason ?? null, show),
      options: listOf(p.options).map((o) => optionView(o, show, swapTarget(o, swapped, nameOf), nameOf)),
      recommended: p.recommended ?? null,
      ...(typeof trackId === 'string' && held.has(trackId) ? { held: true } : {}),
      ...withCapQuestion(p, plan),
    };
  });
}

// The interview's time-cap granularity (DESIGN.md 7.3 `MINUTES_ROUNDING`, the generator's cap steps) and the longest cap
// a profile holds (profile.schema.json `sessionCapMin`).
const CAP_STEP_MIN = 5;
const CAP_MAX_MIN = 180;

/**
 * D-084 (Stage 6 finding p3-advanced/closeout/N16; BRIEF §1 the time cap is a hard constraint and the user's own, §6
 * "the time cap wins unless the user decides otherwise"): when sessions run long (`RESTRUCTURE_SHORTER`) and no layout
 * that passes fits the cap at the lifter's logged pace (every such option's `paced.fits` false, or none passes), the
 * proposal carries the cap question to ask beside the recommended layout: raise the limit, or keep it. `{capQuestion:
 * {kind: "SESSION_CAP", header, text, capMin, pace, layoutMin, planMin, options: [{id: "RAISE_CAP", label, description,
 * profileChanges: {sessionCapMin}}, {id: "KEEP_CAP", label, description}], recommended: null}}`: `capMin` the cap the
 * options were measured against (an accepted `CAP_OVERRIDE`'s, else `sessionCapMin`, as recalculation's `paced`);
 * `layoutMin` the recommended layout's longest session at the pace (null when no passing layout is recommended) and
 * `planMin` the plan's as it is (the reason's estimates times its pace), each to a tenth of a minute; `RAISE_CAP` the
 * limit at which the recommended layout fits at that pace (the plan as it is when none is), rounded up to the
 * interview's 5-minute step and at most 180, as the check-in's `profileChanges` take it, after which the skill previews
 * again. A longer session is the user's call, so neither answer is recommended. Empty when a passing layout fits, the
 * options carry no pace (too few timed workouts) or no longer limit is needed or possible.
 * @param {object} p the proposal as recalculation gives it
 * @param {object} plan the plan the preview is read from
 * @returns {{capQuestion?: object}}
 */
function withCapQuestion(p, plan) {
  if (p?.kind !== 'RESTRUCTURE_SHORTER') return {};
  const timed = listOf(p.options).filter((o) => isObject(o?.effect?.paced) && isObject(o.effect.paced.minutes));
  if (timed.length === 0) return {};
  const passing = timed.filter((o) => o.validatorOk !== false && !Number.isFinite(o.effect?.profile?.sessionCapMin));
  if (passing.some((o) => o.effect.paced.fits === true)) return {};
  const cap = capOf(plan?.profile);
  const pace = Number.isFinite(p.reason?.params?.pace) ? p.reason.params.pace : timed[0].effect.paced.pace;
  if (!Number.isFinite(cap) || cap >= CAP_MAX_MIN || !Number.isFinite(pace)) return {};
  const tenth = (m) => Math.round(m * 10) / 10;
  const longest = (values) => {
    const list = values.filter(Number.isFinite);
    return list.length === 0 ? null : Math.max(...list);
  };
  const chosen = passing.find((o) => o.id === p.recommended) ?? null;
  const layoutMin = chosen === null ? null : longest(Object.values(chosen.effect.paced.minutes));
  const sessions = isObject(p.reason?.params?.sessions) ? Object.values(p.reason.params.sessions) : [];
  const planAt = longest(sessions.map((s) => (Number.isFinite(s?.estimatedMin) ? s.estimatedMin * pace : null)));
  const planMin = planAt === null ? null : tenth(planAt);
  const need = layoutMin ?? planMin;
  if (need === null) return {};
  const raiseTo = Math.min(CAP_MAX_MIN, Math.ceil(need / CAP_STEP_MIN) * CAP_STEP_MIN);
  if (raiseTo <= cap) return {};
  return {
    capQuestion: {
      kind: 'SESSION_CAP',
      header: 'Time limit',
      text: `No layout fits your ${cap}-minute limit at the pace your sessions run. Raise the limit, or keep it?`,
      capMin: cap,
      pace,
      layoutMin,
      planMin,
      options: [
        {
          id: 'RAISE_CAP',
          label: `Raise to ${raiseTo} minutes`,
          description: layoutMin === null
            ? `Your limit becomes ${raiseTo} minutes, and the planner lays the plan out again for it.`
            : `At your pace the recommended layout's longest session takes about ${Math.round(layoutMin)} minutes; the planner lays the plan out again for ${raiseTo}.`,
          profileChanges: { sessionCapMin: raiseTo },
        },
        { id: 'KEEP_CAP', label: `Keep ${cap} minutes`, description: `The layouts above still run past ${cap} minutes at your pace.` },
      ],
      recommended: null,
    },
  };
}

// The cap a session is measured against: an accepted CAP_OVERRIDE's value, else `sessionCapMin` (recalculation's
// `sessionCap`, which `paced.fits` compares with).
function capOf(profile) {
  const override = listOf(profile?.acceptedDecisions).find((d) => d?.code === 'CAP_OVERRIDE' && Number.isFinite(d.value));
  return override ? override.value : profile?.sessionCapMin;
}

/** An option's own prescription for its track that the preview shows (Stage 6 finding P9R-03). */
const OPTION_RX_KEYS = Object.freeze(['load', 'repRange', 'target', 'expectedReps', 'sets']);

/**
 * A proposal option as the preview lists it (5.3): `{id, label, validatorOk, blockedBy?}`, plus what taking it
 * changes, so the skill states the option's own numbers and never derives them (Stage 6 findings P9R-03, P5-05):
 * - an option of a track's proposal, its prescription from the next session on: `load` (text in the exercise's unit,
 *   as `show` gives it), `repRange`, `target` (the reps the lifter restarts at), `expectedReps` (the reps the shared
 *   relation expects at a jump's load, when they fall below the range) and `sets` (a set-count option's new count);
 *   TAKE_THE_JUMP and CHANGE_REP_RANGE re-base the range, so these are the values to quote, not the current range's;
 * - a generated option (a restructure), the profile fields it changes (`profile`), the decisions accepting it
 *   records (`decisions`), the weekly volume before and after it (`volume`: `{setsBefore, setsAfter, raised,
 *   lowered, weekly}`, `weekly` the changed muscles' `[before, after]` weekly sets), each session's estimated minutes
 *   under its layout (`minutes`, by session key), the exercises it moves within a session (`reordered`) and the
 *   superset pairs it makes that the plan does not already have (`pairs`, `pairsView`), so the skill can say what the
 *   user gains and gives up for it; a SKIP's `MOVE` and `DROP_AND_REDISTRIBUTE`, and a safety swap's
 *   `DROP_AND_REDISTRIBUTE`, also give the exercises the layout takes out of a session (`removed`) and puts in one that
 *   does not hold it now (`added`, `addedView`: the skipped exercise `MOVE` moves, or another exercise the layout brings
 *   in), so the skill names every one before the user chooses (D-071; final coach finding P11L-01);
 * - a SKIP's `DROP`, the decisions taking it records (`decisions`: a muscle it leaves below its weekly floor, for
 *   example), offered when no other option of the SKIP passes (recalculate.mjs `skipFallbackDrop`);
 * - a swap option (`SWAP_VARIATION`, `SWAP`, a safety swap's `SWAP_n`), the exercise it swaps to (`swapTo`: `{entryId,
 *   name, method?}`, `_view.mjs` `swapTarget`), so the skill names it before the user chooses (Stage 6 finding p2 N6).
 * @param {object} o
 * @param {(c: number) => string | null} show the proposal's track's load shower (`trackLoadShower`)
 * @param {object | null} swapTo the option's swap target (`swapTarget`), null for an option that swaps nothing in
 * @param {(entryId: string) => string} nameOf an exercise's Hevy title by entry id (`proposalsOf`'s)
 * @returns {object}
 */
function optionView(o, show, swapTo, nameOf) {
  const effect = isObject(o.effect) ? o.effect : {};
  const label = typeof effect.label === 'string' && effect.label !== '' ? effect.label[0].toUpperCase() + effect.label.slice(1) : labelOf(o.id);
  const rx = {};
  if (effect.generated !== true) {
    for (const k of OPTION_RX_KEYS) {
      const v = effect[k];
      if (k === 'load' && Number.isInteger(v)) rx.load = show(v);
      else if (k === 'repRange' && Array.isArray(v) && v.length === 2) rx.repRange = [v[0], v[1]];
      else if (k !== 'load' && k !== 'repRange' && Number.isInteger(v)) rx[k] = v;
    }
  }
  return {
    id: o.id,
    label,
    validatorOk: o.validatorOk !== false,
    ...(o.blockedBy ? { blockedBy: o.blockedBy } : {}),
    ...(swapTo ? { swapTo } : {}),
    ...rx,
    ...(isObject(effect.profile) ? { profile: structuredClone(effect.profile) } : {}),
    ...(effect.generated === true && listOf(effect.decisions).length > 0 ? { decisions: decisionsOf(effect.decisions) } : {}),
    ...(effect.generated === true && isObject(effect.volume) ? { volume: structuredClone(effect.volume) } : {}),
    ...(effect.generated === true && isObject(effect.minutes) ? { minutes: structuredClone(effect.minutes) } : {}),
    ...(effect.generated === true && listOf(effect.reordered).length > 0 ? { reordered: structuredClone(effect.reordered) } : {}),
    ...(effect.generated === true && isObject(effect.paced) ? { paced: structuredClone(effect.paced) } : {}),
    ...(effect.generated === true && Array.isArray(effect.removed) ? { removed: structuredClone(effect.removed) } : {}),
    ...(effect.generated === true && Array.isArray(effect.added) ? { added: addedView(effect.added, nameOf) } : {}),
    ...(effect.generated === true && listOf(effect.pairs).length > 0 ? { pairs: pairsView(effect.pairs, nameOf) } : {}),
    ...(effect.generated !== true && o.id === 'DROP' && listOf(effect.decisions).length > 0 ? { decisions: decisionsOf(effect.decisions) } : {}),
  };
}

// A SKIP or safety-swap layout's `added` as the preview lists it (final coach finding P11L-01; D-071): each exercise the
// layout puts in a session that does not hold it now, `{session, entryId, name}` in the layout's order, `name` its Hevy
// title, named the way `removed` names an exercise, so the skill never resolves an entry id itself.
function addedView(added, nameOf) {
  return listOf(added).filter((a) => isObject(a) && typeof a.entryId === 'string').map((a) => ({ session: a.session, entryId: a.entryId, name: nameOf(a.entryId) }));
}

// Stage 6 finding p3-advanced/verify/N20 (D-086: the skill names each pair a layout makes by exercise and routine): a
// generated option's superset pairs as recalculation gives them (`effect.pairs`, `pairChanges`: `[{session,
// entryIds}]`, per active session of the layout each superset group it makes that the plan's session of that key does
// not, by entry id in slot order), each with `names`, the exercises' Hevy titles in the order of `entryIds`, named the
// way `removed` names an exercise, so the skill never resolves an entry id itself.
function pairsView(pairs, nameOf) {
  return listOf(pairs).filter(isObject).map((p) => ({ ...structuredClone(p), names: listOf(p.entryIds).map((id) => nameOf(id)) }));
}

const RUN_QUESTIONS_FILE = 'questions.json';
const PROGRESSION_QUESTIONS = Object.freeze({
  TICKED_DEFAULTS: { header: 'Logged reps', text: 'Some sets were logged with exactly the numbers the app filled in. Were those the reps you did?' },
  PROBABLE_TYPO: { header: 'Typo?', text: 'One logged weight is far from the others for this exercise. Was it a typo?' },
  FIND_WORKING_WEIGHT: { header: 'Weight', text: 'This exercise has no working weight yet. Did you find one?' },
});

// A progression question [PRO 4.4] in the AskUserQuestion form of the other questions.
function progressionQuestion(q) {
  if (typeof q?.id === 'string' && Array.isArray(q.options) && isObject(q.options[0])) return q;
  const known = PROGRESSION_QUESTIONS[q?.kind] ?? { header: labelOf(q?.kind ?? 'Question').slice(0, 12), text: labelOf(q?.kind ?? 'question') };
  return {
    id: q.questionId,
    kind: q.kind,
    header: known.header,
    text: known.text,
    options: listOf(q.options).map((id) => ({ id, label: labelOf(id), description: '' })),
    recommended: q.default ?? listOf(q.options)[0] ?? null,
    scope: structuredClone(q.scope ?? {}),
  };
}

function labelOf(id) {
  const words = String(id).toLowerCase().split(/[_\s-]+/).filter(Boolean);
  if (words.length === 0) return String(id);
  const text = words.join(' ');
  return text[0].toUpperCase() + text.slice(1);
}

function sessionTitle(plan, head, key) {
  for (const p of [plan, head]) {
    const s = listOf(p?.prescription?.sessions).find((x) => x?.key === key);
    if (typeof s?.title === 'string') return s.title;
  }
  return key ?? null;
}

// ---------------------------------------------------------------------------------------------------------------
// GeneratorApi (DESIGN.md 4.15; [GEN 2.14]: generator runs with the continuing exercises pinned)

/**
 * The generator entry points `recalculate` is given: `buildPool` (the generator's own pool), `selectForSlot` (the
 * best pool entry for a slot by [GEN 2.5]'s key, same pattern first, then a shared primary muscle) and `restructure`
 * (`generatePlan` on the given profile with the continuing managed slots pinned, assembled with starting loads by
 * `assembleDraft`, which validates each layout; for `SKIP`, `DROP_AND_REDISTRIBUTE` bans the track's exercise and
 * `MOVE` pins it to each other session in turn; `RESTRUCTURE_FEWER_DAYS` takes `days`; `RESTRUCTURE_SHORTER` lays out
 * "Supersets" (when the profile allows them if needed), "Fewer sets" (every exercise kept where it is, its working
 * sets trimmed evenly until each session fits, `fewerSetsVariant`, D-083) and then "Fewer exercises" (one exercise
 * fewer per session as the count), §6's time-budget order, each with the continuing exercises pinned and with the
 * restructure modes recalculation gives (`x.restructure`, `{holdVolume, pace}`: each pinned exercise keeps its current
 * working-set count, and the layout is fitted to the lifter's logged pace; Stage 6 findings p3-advanced/last/N8 and
 * N16), and a layout that leaves every session as it is, or that an earlier option already gives, is not offered).
 * Each laid-out option carries `instructions`, the week-one note instructions of its starting loads by slot key
 * ([STR K3], `draft.loads`), and `effect.removed`, the exercises it takes out of a session (`withRemoved`).
 *
 * With `x.profileEffects` (the caller applies an option's `effect.profile`, dropping an accepted `CAP_OVERRIDE` when
 * it sets `sessionCapMin` (section 9, C5), and records its `effect.decisions` in `acceptedDecisions` when it takes the
 * option), every kind but `SKIP` decides as the user may at build (11.3 step 6, section 9): a layout that fails only
 * on decision-class checks is generated again with those decisions accepted, never `CAP_TOO_SHORT` and never a block,
 * and passes with them in `effect.decisions` when the validator then accepts it (BRIEF §6: the cap wins unless the
 * user decides otherwise, and volume floors rank below it, §1); and the generated layout of a profile restructure
 * (`PROFILE_RESTRUCTURE`, `RETURN_TO_LEVEL`) is followed by the generator's priced options ([GEN 2.12]: allow
 * supersets, an exercise count, a longer cap), each laid out the same way with its change in `effect.profile`. The
 * recommended option is the first that passes: the layout that keeps every input first, since the cap and the
 * user's preferences rank above volume (§1). Without the flag a layout that needs a decision is blocked by it.
 * @param {object} I the preview's inputs
 * @param {object} S the strength inputs
 * @returns {object}
 */
export function generatorApi(I, S) {
  return {
    buildPool: (x) => buildPool({ profile: x.profile, db: x.db ?? I.db, rules: x.rules ?? I.R, taxonomy: x.taxonomy ?? I.taxonomy, resolution: x.resolution ?? I.resolution }),
    selectForSlot: (x) => selectForSlot(I, x),
    restructure: (x) => restructure(I, S, x),
  };
}

function selectForSlot(I, x) {
  const entry = I.db.entries.get(x?.slot?.entryId);
  if (!isObject(entry)) return null;
  const pool = analysePool({ profile: x.profile, db: I.db, rules: I.R, taxonomy: I.taxonomy, resolution: x.resolution ?? I.resolution });
  const exclude = new Set([...listOf(x.exclude), entry.id]);
  const primary = new Set(listOf(entry.muscles?.primary));
  const open = pool.pool.filter((e) => !exclude.has(e.id) && e.status !== 'retired');
  const same = open.filter((e) => e.movementPattern === entry.movementPattern && listOf(e.muscles?.primary).some((m) => primary.has(m)));
  const candidates = same.length > 0 ? same : open.filter((e) => listOf(e.muscles?.primary).some((m) => primary.has(m)));
  if (candidates.length === 0) return null;
  const env = { R: I.R, ix: indexTaxonomy(I.taxonomy), pool };
  const ranked = rankCandidates(candidates, { family: entry.movementPattern, groups: [entry.movementPattern] }, selectionContext(env, x.profile));
  return ranked[0]?.entry?.id ?? null;
}

function restructure(I, S, x) {
  const decide = x.profileEffects === true && x.kind !== 'SKIP';
  const modes = restructureModes(x);
  const options = [];
  const current = x.kind === 'RESTRUCTURE_SHORTER' ? layoutKey({ prescription: x.plan?.prescription }) : null;
  const offer = (option) => {
    if (options.some((o) => sameLayout(o, option))) return;
    if (current !== null && layoutKey(option) === current) return;
    options.push(withRemoved(I, x.plan, option));
  };
  for (const variant of layoutVariants(x)) {
    const laid = tryLayout(I, S, variant, x.runAt, decide, variant.modes ?? modes);
    offer(laid.option);
    if (!decide || variant.priced !== true) continue;
    const priced = pricedVariant(variant, laid.priced, laid.option.blockedBy === 'INFEASIBLE');
    if (priced && !options.some((o) => o.id === priced.id)) offer(tryLayout(I, S, priced, x.runAt, priced.decide, modes).option);
  }
  const recommended = options.find((o) => o.validatorOk === true)?.id ?? options[0]?.id ?? null;
  return { options, recommended };
}

// Stage 6 finding p3-advanced/last/N16 (§9: the user sees what an option changes before choosing): each laid-out
// option names the exercises it takes out of a session (`effect.removed`, `[{session, entryId, name}]`): every
// database exercise a managed slot of an active session of the plan holds that the option's session of that key does
// not (a session the option no longer has loses all of them), in the plan's session and slot order, `name` its Hevy
// title, so the skill names each one before the user chooses. Empty when the option keeps every exercise where it was.
function withRemoved(I, plan, option) {
  if (!isObject(option.prescription) || listOf(option.prescription.sessions).length === 0) return option;
  const removed = [];
  for (const session of activeSessions(plan)) {
    const next = listOf(option.prescription.sessions).find((s) => isObject(s) && s.key === session.key && s.status !== 'retired');
    const kept = new Set(listOf(next?.slots).map((slot) => slot?.entryId).filter((id) => typeof id === 'string'));
    const seen = new Set();
    for (const slot of listOf(session.slots)) {
      const id = slot?.entryId;
      if (slot?.managed === false || typeof id !== 'string' || kept.has(id) || seen.has(id)) continue;
      seen.add(id);
      removed.push({ session: session.key, entryId: id, name: entryTitle(I, I.db.entries.get(id)) ?? id });
    }
  }
  return { ...option, effect: { ...(isObject(option.effect) ? option.effect : {}), removed } };
}

// Two laid-out options that would give the plan the same sessions (each session's exercises with their working sets,
// rep ranges, rests and superset groups, in order) and change the same profile fields offer the user one choice under
// two names, so only the first in the variants' order is offered (Stage 6 finding p3-advanced/last/N16: a layout
// fitted to the lifter's pace can come out the same with supersets preferred and with one exercise fewer). A layout
// offered because sessions run long (RESTRUCTURE_SHORTER) that gives the plan its current sessions shortens nothing,
// so it is not offered either. An option with no layout (blocked before the generator laid one out) is never the same
// as another.
function sameLayout(a, b) {
  const key = layoutKey(a);
  return key !== null && key === layoutKey(b);
}

// The layout an option gives, as `sameLayout` compares it: per active session its managed exercises in order, each with
// its working sets, base rep range (the range a layout prescribes, not the one a load shows), rest and superset partner
// (the position of the first exercise of its pair, so group numbers do not matter), plus the profile fields it changes.
function layoutKey(option) {
  const sessions = listOf(option?.prescription?.sessions);
  if (sessions.length === 0) return null;
  const tracks = isObject(option.prescription.tracks) ? option.prescription.tracks : {};
  return canonicalJson({
    profile: isObject(option.effect?.profile) ? option.effect.profile : null,
    sessions: sessions.filter((s) => isObject(s) && s.status !== 'retired').map((s) => {
      const slots = listOf(s.slots).filter((slot) => isObject(slot) && slot.managed !== false);
      const pairOf = (slot) => (Number.isInteger(slot.supersetGroup) ? slots.findIndex((y) => y.supersetGroup === slot.supersetGroup) : null);
      return {
        key: s.key,
        slots: slots.map((slot) => {
          const track = tracks[slot.trackId];
          return [slot.entryId ?? slot.templateId ?? null, track?.rx?.sets ?? null, track?.base?.repRange ?? track?.rx?.repRange ?? null, slot.restSeconds ?? null, pairOf(slot)];
        }),
      };
    }),
  });
}

// The restructure modes recalculation asks the layouts for (`x.restructure`, DESIGN.md 4.15 GeneratorApi; the
// generator input's `restructure`, generator.md 4.1): RESTRUCTURE_SHORTER's `{holdVolume: true, pace}` when sessions
// run long, so a shorter layout keeps the current sets and fits the cap at the lifter's logged pace (Stage 6 finding
// p3-advanced/last/N8); null for every other restructure, which lays the plan out as a build does.
function restructureModes(x) {
  return isObject(x.restructure) ? structuredClone(x.restructure) : null;
}

function tryLayout(I, S, variant, runAt, decide, modes = null) {
  try {
    const { priced, ...laid } = layoutOf(I, S, variant.profile, runAt, decide, modes);
    const decisions = [...listOf(variant.effect?.decisions), ...listOf(laid.effect?.decisions)];
    const effect = { ...(variant.effect ?? {}), ...laid.effect, ...(decisions.length > 0 ? { decisions } : {}) };
    return { option: { id: variant.id, ...laid, effect }, priced };
  } catch (error) {
    if (!(error instanceof EngineError)) throw error;
    return { option: { id: variant.id, prescription: { sessions: [], tracks: {} }, validatorOk: false, blockedBy: error.code }, priced: [] };
  }
}

const PRICED_FIELDS = ['supersets', 'exercisesPerSession', 'sessionCapMin'];

// The generator's own pick among [GEN 2.12]'s priced options of the generated layout, as a variant with its change
// applied on top of the pinned profile: the recommended one (the `ok` option with the fewest changed inputs, then the
// smallest cap), which needs no decision; with none recommended and a cap too short for the layout, the first option
// that fits (status not `infeasible`: the shortest cap the generator found), laid out with its decisions. One at most,
// so the skill's four choices keep room for keeping or undoing (`KEEP_CURRENT`, `UNDO_CHANGE`). An option that
// changes another field (the "keep N" option that excludes muscles, which C7 leaves to the user's own confirmation at
// build) is not offered.
function pricedVariant(variant, priced, infeasible) {
  const usable = listOf(priced).filter((o) => {
    const fields = Object.keys(isObject(o?.change) ? o.change : {}).filter((k) => k !== 'acceptedDecisions');
    return fields.length > 0 && fields.every((k) => PRICED_FIELDS.includes(k));
  });
  const recommended = usable.find((o) => o.recommended === true && o.status === 'ok');
  const o = recommended ?? (infeasible ? usable.find((x) => x.status !== 'infeasible') : undefined);
  if (!o) return null;
  const change = o.change;
  const fields = Object.keys(change).filter((k) => k !== 'acceptedDecisions').sort();
  const had = listOf(variant.profile.acceptedDecisions);
  const added = listOf(change.acceptedDecisions)
    .filter((d) => d?.code !== 'CAP_OVERRIDE' && !had.some((h) => sameDecision(h, d)));
  const decisions = decisionsOf(added);
  return {
    id: pricedId(change, decisions.length > 0),
    profile: { ...structuredClone(variant.profile), ...structuredClone(change) },
    decide: !recommended,
    effect: {
      ...(typeof o.label === 'string' ? { label: o.label } : {}),
      profile: Object.fromEntries(fields.map((k) => [k, structuredClone(change[k])])),
      ...(decisions.length > 0 ? { decisions } : {}),
    },
  };
}

function pricedId(change, keeps) {
  const parts = [];
  if (change.supersets !== undefined) parts.push('ALLOW_SUPERSETS');
  if (Number.isInteger(change.exercisesPerSession)) parts.push(`${keeps ? 'KEEP_' : ''}EXERCISES_${change.exercisesPerSession}`);
  if (Number.isFinite(change.sessionCapMin)) parts.push(`CAP_${change.sessionCapMin}`);
  return parts.join('_');
}

function sameDecision(a, b) {
  return a?.code === b?.code && canonicalJson(a?.scope ?? {}) === canonicalJson(b?.scope ?? {});
}

// The decisions an option lists, which the profile records when the user takes it (DESIGN.md 5.3 `decisions`), each as
// `decisionOf` gives it, without the findings no accepted decision relaxes.
function decisionsOf(list, at) {
  return listOf(list).map((d) => decisionOf(d, at)).filter((d) => d !== null);
}

// A decision as an option lists it and the profile records it, `{code, scope, value?}`. For a validator finding
// (`severity` given) the value is the amount section 9's `decisionFor` records on day `at` (C8's weekly sets under the
// floor or over the ceiling, C5's estimate within the cap), so taking the option relaxes exactly that finding and a
// deeper one is asked again (Stage 6 finding P5-06); null for a finding no accepted decision relaxes. A decision
// record keeps the value it holds.
function decisionOf(d, at) {
  if (!isObject(d) || typeof d.code !== 'string') return null;
  const scope = isObject(d.scope) ? d.scope : {};
  if (typeof d.severity !== 'string') return { code: d.code, scope: structuredClone(scope), ...(Number.isFinite(d.value) ? { value: d.value } : {}) };
  const record = decisionFor({ ...d, scope }, { choice: 'accept', at });
  return record === null ? null : { code: record.code, scope: record.scope, ...(Number.isFinite(record.value) ? { value: record.value } : {}) };
}

// The profiles the generator lays each option out under: the plan's profile with the continuing managed slots pinned
// (`x.pinned`, [GEN 2.14] route 1), and the variant's change. A restructure that holds the volume
// (`x.restructure.holdVolume`, RESTRUCTURE_SHORTER) also pins each pinned exercise's current working-set count
// (`overrides.setsDelta`, the plan's own count, the track's base `rx.sets`, which an app edit the run adopted has
// already set), the counts the generator then keeps (generator.md 4.1 `restructure`; Stage 6 finding
// p3-advanced/last/N8: without them a superset layout refilled the time it freed, from 92 to 99 weekly sets).
function layoutVariants(x) {
  const base = structuredClone(x.profile);
  base.overrides = { ban: [], pin: [], setsDelta: [], forcePair: [], forbidPair: [], ...(isObject(base.overrides) ? base.overrides : {}) };
  const pins = listOf(x.pinned).filter((p) => typeof p?.session === 'string' && typeof p?.entryId === 'string');
  const holdVolume = x.restructure?.holdVolume === true;
  const withPins = (profile, list, bans = [], hold = holdVolume) => {
    const out = structuredClone(profile);
    const days = Number.isInteger(out.schedule?.days) ? out.schedule.days : 7;
    const keys = new Set(Array.from({ length: days }, (_, i) => String.fromCharCode(65 + i)));
    const seen = new Set();
    const kept = [...listOf(out.overrides.pin), ...list].filter((p) => keys.has(p.session) && !seen.has(`${p.session}|${p.entryId}`) && seen.add(`${p.session}|${p.entryId}`));
    out.overrides.pin = kept.map((p) => ({ session: p.session, entryId: p.entryId }));
    out.overrides.ban = [...new Set([...listOf(out.overrides.ban), ...bans])].sort();
    if (hold) out.overrides.setsDelta = heldSetCounts(x.plan, out.overrides.setsDelta, kept);
    return out;
  };
  if (x.kind === 'SKIP') {
    const slots = trackSlots(x.plan, x.trackId);
    const entryId = x.plan?.prescription?.tracks?.[x.trackId]?.entryId ?? slots[0]?.entryId ?? null;
    const others = pins.filter((p) => !slots.some((s) => s.slot === p.slot));
    if (x.option === 'DROP_AND_REDISTRIBUTE') return [{ id: 'DROP_AND_REDISTRIBUTE', profile: withPins(base, others, entryId ? [entryId] : []) }];
    if (x.option === 'MOVE' && typeof entryId === 'string') {
      const own = new Set(slots.map((s) => s.session));
      return activeSessions(x.plan).filter((s) => !own.has(s.key)).map((s) => ({ id: `MOVE_${s.key}`, profile: withPins(base, [...others, { session: s.key, entryId }]) }));
    }
    return [];
  }
  if (x.kind === 'RESTRUCTURE_FEWER_DAYS' && Number.isInteger(x.days)) {
    const p = structuredClone(base);
    p.schedule = { ...p.schedule, days: x.days };
    return [{ id: 'FEWER_DAYS', profile: withPins(p, pins) }];
  }
  if (x.kind === 'RESTRUCTURE_SHORTER') {
    const counts = activeSessions(x.plan).map((s) => listOf(s.slots).filter((slot) => slot?.managed !== false).length);
    const fewer = Math.max(1, Math.min(...counts, Number.MAX_SAFE_INTEGER) - 1);
    const out = [];
    if (base.supersets === 'if_needed') out.push({ id: 'SUPERSETS', profile: withPins({ ...base, supersets: 'preferred' }, pins) });
    if (counts.length > 0) out.push(fewerSetsVariant(x, base, pins, withPins));
    if (Number.isFinite(fewer) && counts.length > 0) out.push({ id: 'FEWER_EXERCISES', profile: withPins({ ...base, exercisesPerSession: fewer }, pins) });
    return out;
  }
  return [{ id: 'GENERATED', profile: withPins(base, pins), priced: true }];
}

// "Fewer sets" (`FEWER_SETS`, D-083; Stage 6 finding p3-advanced/closeout/N17; BRIEF §6 Time budget names fewer sets
// among the trade-offs, and §6 Frequency and Balance favour keeping every exercise): every continuing exercise pinned
// in its session with its current working-set count, whatever the proposal's own modes say, the plan's superset pairs
// kept as they are (`currentPairs`, forced; none when the profile now declines supersets), and the generator's
// `trimSets` mode (allocate.mjs `trimsSets`), which trims working sets evenly across each session, never below
// `sets.min` and never adding one, until the session fits the cap's budget at the lifter's pace (`restructure.pace`, 1
// when it is unknown), with no exercise dropped and no pair of its own. Like the other layouts it carries `removed`
// (empty when every exercise stays) and the decisions its shortfalls need, and recalculation adds `paced`.
function fewerSetsVariant(x, base, pins, withPins) {
  const profile = withPins(base, pins, [], true);
  const given = listOf(profile.overrides.forcePair).filter((p) => Array.isArray(p) && p.length === 2);
  const has = (a, b) => given.some(([p, q]) => (p === a && q === b) || (p === b && q === a));
  const kept = profile.supersets === 'no' ? [] : currentPairs(x.plan, profile.overrides.pin).filter(([a, b]) => !has(a, b));
  profile.overrides.forcePair = [...given, ...kept];
  const modes = { ...(isObject(x.restructure) ? structuredClone(x.restructure) : {}), holdVolume: true, trimSets: true };
  return { id: 'FEWER_SETS', profile, modes };
}

// The plan's superset pairs that "Fewer sets" keeps (`overrides.forcePair`, `[entryId, entryId]` in slot order): each
// pair of managed, pinned exercises of an active session that share a superset group, when every active session holding
// both exercises pairs them with each other. A forced pair applies in every session holding both, so a pair the plan
// makes in one session only is not forced: forcing it would pair them in another session as well.
function currentPairs(plan, pinned) {
  const pinnedIn = new Set(listOf(pinned).map((p) => `${p.session}|${p.entryId}`));
  const pairs = new Map();
  const sessions = [];
  for (const s of activeSessions(plan)) {
    const slots = listOf(s.slots).filter((slot) => isObject(slot) && slot.managed !== false && typeof slot.entryId === 'string');
    const groups = new Map();
    for (const slot of slots) {
      if (!Number.isInteger(slot.supersetGroup)) continue;
      if (!groups.has(slot.supersetGroup)) groups.set(slot.supersetGroup, []);
      groups.get(slot.supersetGroup).push(slot);
    }
    // Each exercise's partners in this session (null for a slot outside a pair of two).
    const partners = new Map();
    for (const slot of slots) {
      const group = Number.isInteger(slot.supersetGroup) ? groups.get(slot.supersetGroup) : [];
      const partner = group.length === 2 ? group.find((y) => y !== slot).entryId : null;
      if (!partners.has(slot.entryId)) partners.set(slot.entryId, new Set());
      partners.get(slot.entryId).add(partner);
    }
    sessions.push(partners);
    for (const group of groups.values()) {
      if (group.length !== 2 || group[0].entryId === group[1].entryId) continue;
      if (!group.every((slot) => pinnedIn.has(`${s.key}|${slot.entryId}`))) continue;
      const pair = [group[0].entryId, group[1].entryId];
      const id = [...pair].sort().join('|');
      if (!pairs.has(id)) pairs.set(id, pair);
    }
  }
  const pairedIn = (partners, a, b) => [...partners.get(a)].every((p) => p === b) && [...partners.get(b)].every((p) => p === a);
  return [...pairs.values()].filter(([a, b]) => sessions.every((partners) => !(partners.has(a) && partners.has(b)) || pairedIn(partners, a, b)));
}

// `overrides.setsDelta` with each pinned exercise's current working-set count in its session: the count of the track
// its pinned slot holds (`rx.sets`, the base prescription, never an overlay's rendered count), in place of a count the
// profile already pins for that exercise there; a pin without a slot of the plan keeps the profile's own entries.
function heldSetCounts(plan, given, pins) {
  const counts = new Map();
  for (const p of pins) {
    const key = `${p.session}|${p.entryId}`;
    if (typeof p.slot !== 'string' || counts.has(key)) continue;
    const slot = listOf(activeSessions(plan).find((s) => s.key === p.session)?.slots).find((y) => y?.key === p.slot && y.entryId === p.entryId);
    const sets = plan?.prescription?.tracks?.[slot?.trackId]?.rx?.sets;
    if (Number.isInteger(sets) && sets >= 1) counts.set(key, { session: p.session, entryId: p.entryId, sets });
  }
  const kept = listOf(given).filter((o) => isObject(o) && !counts.has(`${o.session}|${o.entryId}`));
  return [...kept, ...counts.values()];
}

function trackSlots(plan, trackId) {
  const out = [];
  for (const s of activeSessions(plan)) for (const slot of listOf(s.slots)) if (slot?.trackId === trackId) out.push({ session: s.key, slot: slot.key, entryId: slot.entryId });
  return out;
}

const MAX_DECISION_ROUNDS = 4;

// One layout: `generatePlan` and `assembleDraft` under `profile`. With `decide`, a layout the validator blocks only on
// decision-class findings is generated again with them accepted, as the build skill records them (each the record
// section 9's `decisionFor` gives, with the amount it accepts as `value`) and runs the generator again (11.3 step 6),
// until it passes or a round adds nothing; `effect.decisions` then lists the accepted decisions the passing layout
// relies on, each with the amount it has there, so an amount the profile accepted earlier and this layout deepens is
// listed again (Stage 6 finding P5-06). `priced` is the first round's [GEN 2.12] options. `modes`, the restructure
// modes (`restructureModes`), go into every round's generator input.
function layoutOf(I, S, profile, runAt, decide = false, modes = null) {
  const asOf = String(runAt).slice(0, 10);
  let current = profile;
  let added = [];
  let priced = null;
  for (let round = 0; ; round += 1) {
    const input = buildGeneratorInput({
      profile: current,
      asOf,
      resolution: I.resolution,
      history: S.history ?? null,
      versions: { database: I.db.version, rules: I.R.version, taxonomy: I.taxonomy.taxonomyVersion },
      ...(modes === null ? {} : { restructure: modes }),
    });
    const baseline = generatePlan(input, I.db, I.R, I.taxonomy);
    priced ??= listOf(baseline.options);
    if (baseline.status === 'infeasible') return { prescription: { sessions: [], tracks: {} }, validatorOk: false, blockedBy: 'INFEASIBLE', priced };
    const account = I.local ? null : { isPro: I.account?.isPro === true };
    const draft = assembleDraft({
      baseline,
      loads: startingLoadsFor(I, S, current, baseline, asOf),
      profile: current,
      db: I.db,
      rules: I.R,
      taxonomy: I.taxonomy,
      grids: gridsOf(current, I.R),
      phrasebook: null,
      asOf,
      resolution: I.resolution,
      ...(account ? { account } : {}),
    });
    const passed = draft.draft?.validation?.passed === true;
    const blocking = listOf(draft.draft?.validation?.blocking);
    const laid = {
      prescription: { sessions: draft.prescription.sessions, tracks: draft.prescription.tracks },
      instructions: layoutInstructions(draft),
      validatorOk: passed,
      ...(passed ? {} : { blockedBy: String(blocking[0] ?? 'VALIDATION').split(':')[0] }),
      effect: { sessions: draft.prescription.sessions.length, exercises: draft.prescription.sessions.map((s) => s.slots.length), minutes: layoutMinutes(baseline) },
      priced,
    };
    if (passed) {
      if (added.length === 0) return laid;
      const relied = draftFindings(I, current, draft, account).filter((f) => f.accepted === true && added.some((d) => sameDecision(d, f)));
      return { ...laid, effect: { ...laid.effect, decisions: decisionsOf(relied, asOf) } };
    }
    const open = decide && round < MAX_DECISION_ROUNDS
      ? openDecisions(draftFindings(I, current, draft, account)).filter((f) => !added.some((d) => decisionCovers(d, f)))
      : [];
    const records = open.map((f) => decisionFor(f, { choice: 'accept', at: asOf })).filter((d) => d !== null);
    if (records.length === 0) return laid;
    added = [...added, ...records];
    current = { ...current, acceptedDecisions: [...listOf(current.acceptedDecisions), ...records] };
  }
}

// Each session's estimate under the layout in whole minutes, by session key: the generator's own (`estimatedSec`, the
// time model of 8.3 that C5 checks), rounded as the plan summary and plan.md round it (Stage 6 finding P5-05).
function layoutMinutes(baseline) {
  const out = {};
  for (const s of listOf(baseline?.sessions)) if (typeof s?.key === 'string' && Number.isFinite(s.estimatedSec)) out[s.key] = Math.round(s.estimatedSec / 60);
  return out;
}

// [STR K3]: the week-one note instructions the layout's starting loads came with, by slot key (`draft.loads`), which
// `recalculate` keeps for the tracks the layout creates.
function layoutInstructions(draft) {
  const out = {};
  for (const l of listOf(draft.draft?.loads)) if (isObject(l) && typeof l.slot === 'string' && isObject(l.instruction)) out[l.slot] = structuredClone(l.instruction);
  return out;
}

// The validator's own findings on an assembled layout, in the context `assembleDraft` validates it in.
function draftFindings(I, profile, draft, account) {
  const ctx = { profile, db: I.db, rules: I.R, taxonomy: I.taxonomy, resolution: I.resolution, phrasebook: null, mode: 'build', ...(account ? { account } : {}) };
  return listOf(validatePlan({ prescription: draft.prescription, draft: { loads: draft.draft.loads } }, ctx).findings);
}

// The unaccepted decision-class findings, when they are all that blocks: none when a block-class finding or
// `CAP_TOO_SHORT` (which no decision relaxes; only a cap option does, section 9 C5) is among the blockers.
function openDecisions(findings) {
  const blockers = findings.filter((f) => f.severity === 'block' || (f.severity === 'decision' && f.accepted !== true));
  if (blockers.some((f) => f.severity === 'block' || f.code === 'CAP_TOO_SHORT')) return [];
  return blockers;
}

function startingLoadsFor(I, S, profile, baseline, asOf) {
  const prescriptions = [];
  for (const s of listOf(baseline.sessions)) {
    for (const e of listOf(s.exercises)) {
      prescriptions.push({
        key: e.key,
        entryId: e.entryId,
        templateId: e.templateId,
        sets: e.workingSets,
        repRange: e.repRange ?? null,
        rir: e.rir ?? null,
        durationSeconds: Number.isInteger(e.durationSec?.start) ? e.durationSec.start : (Number.isInteger(e.durationSec) ? e.durationSec : null),
        distanceMeters: Number.isInteger(e.distanceM?.start) ? e.distanceM.start : null,
      });
    }
  }
  try {
    const input = buildStrengthInput({
      asOf, account: S.account ?? null, profile, cache: S.cache, bodyWeights: S.bodyWeights ?? null, catalog: S.catalog ?? null,
      resolution: I.resolution, db: I.db, prescriptions, taxonomy: I.taxonomy, rules: I.R, history: S.history ?? null, links: S.links ?? null,
      overrides: S.overrides,
    });
    return startingLoads(input, I.R);
  } catch (error) {
    if (error instanceof EngineError || error instanceof TypeError) return [];
    throw error;
  }
}

const GRID_CLASSES = ['barbell', 'ez_bar', 'plate_loaded', 'dumbbell', 'kettlebell', 'machine', 'added_load', 'assistance', 'plate_held'];

function gridsOf(profile, R) {
  const unit = profile?.units?.weight === 'lb' || profile?.units?.weight === 'lbs' ? 'lb' : 'kg';
  const out = { none: null };
  for (const c of GRID_CLASSES) {
    try {
      out[c] = gridFor(c, unit, profile?.equipment?.grids ?? null, R);
    } catch (error) {
      if (!(error instanceof EngineError || error instanceof RangeError)) throw error;
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Helpers

function givenAnswers(answers) {
  if (!isObject(answers)) return {};
  return { ...(isObject(answers.answers) ? answers.answers : {}), ...(isObject(answers.reconcile) ? answers.reconcile : {}) };
}

function bodyweightC(env, unit) {
  if (env.bodyweightKg === null || (unit !== 'kg' && unit !== 'lb')) return null;
  return kgToC(env.bodyweightKg, unit, env.R);
}

function usableTrack(track) {
  return isObject(track) && isObject(track.rx) && isObject(track.base);
}

function entryTitle(I, entry) {
  if (!isObject(entry)) return null;
  const live = I.resolution?.entries?.[entry.id]?.titleDrift?.live;
  if (typeof live === 'string' && live !== '') return live;
  if (entry.hevy?.status === 'resolved' && typeof entry.hevy.title === 'string') return entry.hevy.title;
  if (typeof entry.hevy?.customTitle === 'string') return entry.hevy.customTitle;
  return typeof entry.name === 'string' ? entry.name : entry.id;
}

function joinLines(lines) {
  const text = Object.values(isObject(lines) ? lines : {}).filter((l) => typeof l === 'string').join('\n');
  return text === '' ? null : text;
}

function linesRecord(value) {
  if (!isObject(value)) return {};
  return Object.fromEntries(Object.entries(value).filter(([, line]) => typeof line === 'string'));
}

export function activeSessions(plan) {
  return listOf(plan?.prescription?.sessions).filter((s) => isObject(s) && s.status !== 'retired');
}

function listOf(value) {
  return Array.isArray(value) ? value : [];
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
