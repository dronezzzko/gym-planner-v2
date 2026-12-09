import fs from 'node:fs';
import path from 'node:path';
import { loadLinks } from '../catalog/links.mjs';
import { resolveEntries } from '../catalog/resolve.mjs';
import { loadCatalog } from '../catalog/sync.mjs';
import { summarizeHistory } from '../history/summary.mjs';
import { displayLoad, gridFor, kgToC } from '../load/grid.mjs';
import { buildStrengthInput } from '../load/history.mjs';
import { startingLoads } from '../load/start.mjs';
import { phrasesNeeded, validatePhrasebook } from '../notes/phrasebook.mjs';
import { assembleDraft } from '../plan/assemble.mjs';
import { buildGeneratorInput, generatePlan } from '../plan/generate.mjs';
import { decisionFor } from '../plan/validate.mjs';
import { loadBodyWeights, loadWorkoutCache } from '../sync/cache.mjs';
import { planDirOf, readHeadOrNull } from '../store/versions.mjs';
import { contentHash } from '../util/canonical.mjs';
import { EngineError, fail } from '../util/errors.mjs';
import { readJson, withLock, writeJsonAtomic } from '../util/fsx.mjs';
import { inputLabel } from './_context.mjs';
import { readAccount } from './_hevy.mjs';
import { LIST_CAPS, capList, warning } from './_output.mjs';
import { exerciseSets } from './_view.mjs';
import {
  checkGridAnswers, draftFile, profileHash, readDraftFile, requirePlan, withDerivedKilograms, writeBuildState, writeStagedProfile,
} from './plan-new.mjs';

/**
 * `plan-generate --plan <id> [--profile F] [--phrasebook F] [--as-of D]` (DESIGN.md 5.2, 5.3 "plan summary", 8.16,
 * 11.3 step 6): the draft plan of the staged profile, written to `plans/<id>/draft/`, and its compact summary. Reads
 * no Hevy: the catalog resolution, the workout and body-weight caches and the account facts come from `.cache/hevy/`
 * as the read commands left them (local-only mode: no catalog, every resolved entry `available_unverified`, loads
 * from known lifts only).
 *
 * Steps: a `--profile` has its known lifts and body weight given in the user's unit brought to kilograms
 * (`withDerivedKilograms`, 5.4) and its `equipment.grids` answers checked first (`INPUT_SCHEMA`), and replaces the
 * staged one;
 * the generator input (`CONSERVATIVE_MISMATCH`, `CUSTOM_SESSIONS_EXCEED_DAYS`); the baseline (`generatePlan`); one
 * starting-load prescription per exercise, keyed by its slot key, with the profile's `strengthOverrides`
 * (`buildStrengthInput`, `startingLoads`); the draft (`assembleDraft`, which runs the shared validator in build mode).
 * A translated plan's phrasebook (`--phrasebook`, else the one this build already validated) is validated against
 * the phrases this plan needs (`validatePhrasebook`; `PHRASE_PERSONAL`, or `INPUT_SCHEMA` for the other problems, with
 * each problem's phrase key) before the notes are rendered with it.
 *
 * Files: `draft/profile.json` (with `--profile`), `generator-input.json`, `baseline.json`, `loads.json` (the starting
 * load results, set references included, local only), `draft.json` (the DraftPlan), `phrasebook.json` (the validated
 * phrasebook of a translated plan; removed for an English one) and `build.json` (`{schema: "build-state/1", planId,
 * asOf, generatedAt, headVersion, profileSha256, phrasebook}`: `headVersion` is the committed version the draft
 * replaces, null for a first build; `profileSha256` covers the profile without its name, so a later rename keeps the
 * draft).
 * @param {{plan: string, profile?: string, phrasebook?: string, 'as-of'?: string}} flags
 * @param {import('./_context.mjs').CommandContext} ctx
 */
export async function run(flags, ctx) {
  const { paths } = ctx;
  const planId = flags.plan;
  const R = ctx.rules();
  let given = null;
  if (typeof flags.profile === 'string') {
    given = withDerivedKilograms(ctx.readInput(flags.profile, { schema: 'profile' }), R);
    checkGridAnswers(given, R, inputLabel(paths, ctx.input(flags.profile)));
  }
  requirePlan(paths, planId);
  const profile = given ?? readDraftFile(paths, planId, 'profile');
  if (profile === null) {
    fail('PLAN_NOT_FOUND', `Plan ${planId} has no staged profile to build from; run plan-new with the confirmed profile first.`, { planId });
  }
  const asOf = ctx.asOf(flags['as-of']);
  const phrasebookInput = typeof flags.phrasebook === 'string'
    ? { value: ctx.readInput(flags.phrasebook, { schema: 'phrasebook' }), file: inputLabel(paths, ctx.input(flags.phrasebook)) }
    : null;
  return withLock(planDirOf(paths, planId), () => generate(ctx, { planId, profile, given: given !== null, asOf, phrasebookInput }));
}

function generate(ctx, x) {
  const { paths } = ctx;
  const { planId, profile, asOf } = x;
  const inputs = buildInputs(ctx, asOf);
  const { R, taxonomy, db, resolution, history } = inputs;
  const head = readHeadOrNull(paths, planId);
  const input = buildGeneratorInput({
    profile,
    asOf,
    resolution,
    history,
    versions: { database: db.version, rules: R.version, taxonomy: taxonomy.taxonomyVersion },
  });
  const baseline = generatePlan(input, db, R, taxonomy);
  const loads = loadsFor(inputs, profile, baseline, asOf);
  const { draft, requests, phrasebook } = draftFor(ctx, inputs, { planId, profile, asOf, baseline, loads, phrasebookInput: x.phrasebookInput });

  if (x.given) writeStagedProfile(paths, planId, profile);
  writeJsonAtomic(draftFile(paths, planId, 'input'), input);
  writeDraft(paths, planId, { baseline, loads, draft, phrasebook });
  writeBuildState(paths, planId, {
    planId,
    asOf,
    generatedAt: ctx.nowIso(),
    headVersion: head === null ? null : head.header.version,
    profileSha256: profileHash(profile),
    phrasebook: phrasebook === null ? null : { lang: phrasebook.lang, hash: contentHash(phrasebook) },
  });
  const truncated = {};
  const data = planSummary({ baseline, draft, loads, profile, db, R, resolution, phrasebook, requests, asOf, truncated });
  return { data, warnings: catalogWarnings(inputs), truncated };
}

/**
 * What a draft is built from, read from the state folders without a request: the rules, taxonomy and database, the
 * synced catalog (null when none), the user's links, the catalog resolution, the cached account facts, the workout
 * and body-weight caches and, when the cache holds workouts, the history summary at `asOf`.
 * @param {import('./_context.mjs').CommandContext} ctx
 * @param {string} asOf
 * @returns {object}
 */
export function buildInputs(ctx, asOf) {
  const { paths } = ctx;
  const R = ctx.rules();
  const taxonomy = ctx.taxonomy();
  const db = ctx.database();
  const catalog = loadCatalog(paths);
  const links = loadLinks(paths);
  const resolution = resolveEntries(db, catalog, links, taxonomy);
  const account = readAccount(paths);
  const cache = loadWorkoutCache(paths);
  const bodyWeights = loadBodyWeights(paths);
  const history = hasLiveWorkouts(cache)
    ? summarizeHistory(cache, { asOf, user: account, catalog, resolution, db, taxonomy, rules: R, bodyWeights, links })
    : null;
  return { R, taxonomy, db, catalog, links, resolution, account, cache, bodyWeights, history };
}

/**
 * The starting load of every exercise of a baseline (DESIGN.md 4.6), with the profile's `strengthOverrides`. Without
 * a cached account (local-only mode) the profile's `units.weight`, the account unit the interview recorded, is the
 * account's `weight_unit` of 8.4, so a pounds lifter's loads and calibration steps are in pounds.
 * @param {object} inputs `buildInputs`
 * @param {object} profile
 * @param {object} baseline
 * @param {string} asOf
 * @returns {object[]} StartingLoadResult[] by slot key
 */
export function loadsFor(inputs, profile, baseline, asOf) {
  const { R, taxonomy, db, catalog, links, resolution, account, cache, bodyWeights, history } = inputs;
  return startingLoads(
    buildStrengthInput({
      asOf,
      account: { weightUnit: account === null ? (profile?.units?.weight === 'lb' ? 'lb' : 'kg') : account.weightUnit },
      profile,
      cache,
      bodyWeights,
      catalog,
      resolution,
      db,
      prescriptions: loadPrescriptions(baseline),
      taxonomy,
      rules: R,
      history,
      links,
      overrides: profile.strengthOverrides ?? null,
    }),
    R,
  );
}

/**
 * The draft of a baseline (`assembleDraft`, DESIGN.md 8.16) in the plan's language: assembled in English first, whose
 * prescription gives the phrases the plan needs, then, for a translated plan, again with its validated phrasebook.
 * @param {import('./_context.mjs').CommandContext} ctx
 * @param {object} inputs `buildInputs`
 * @param {{planId: string, profile: object, asOf: string, baseline: object, loads: object[],
 *   phrasebookInput: {value: object, file: string} | null}} x
 * @returns {{draft: object, requests: object[], phrasebook: object | null}}
 */
export function draftFor(ctx, inputs, x) {
  const { R, taxonomy, db, resolution, account } = inputs;
  const assemble = (phrasebook) =>
    assembleDraft({
      baseline: x.baseline,
      loads: x.loads,
      profile: x.profile,
      db,
      rules: R,
      taxonomy,
      grids: gridsFor(x.profile, taxonomy, R),
      phrasebook,
      asOf: x.asOf,
      resolution,
      ...(account === null ? {} : { account: { isPro: account.isPro } }),
    });
  const english = assemble(null);
  const requests = phrasesNeeded({ prescription: english.prescription, profile: x.profile }, db, null);
  const phrasebook = phrasebookFor(ctx, x, x.profile, requests);
  return { draft: phrasebook === null ? english : assemble(phrasebook), requests, phrasebook };
}

/**
 * Writes a draft's files: `baseline.json`, `loads.json`, `draft.json` and the phrasebook it was rendered with
 * (removed for an English plan).
 * @param {{plans: string}} paths
 * @param {string} planId
 * @param {{baseline: object, loads: object[], draft: object, phrasebook: object | null}} x
 */
export function writeDraft(paths, planId, x) {
  writeJsonAtomic(draftFile(paths, planId, 'baseline'), x.baseline);
  writeJsonAtomic(draftFile(paths, planId, 'loads'), x.loads);
  writeJsonAtomic(draftFile(paths, planId, 'draft'), x.draft);
  const pbFile = draftFile(paths, planId, 'phrasebook');
  if (x.phrasebook === null) fs.rmSync(pbFile, { force: true });
  else writeJsonAtomic(pbFile, x.phrasebook);
}

/**
 * The warning a build gets without a synced catalog.
 * @param {{catalog: object | null}} inputs
 * @returns {object[]}
 */
export function catalogWarnings(inputs) {
  if (inputs.catalog !== null) return [];
  return [
    warning(
      'CATALOG_MISSING',
      'No exercise catalog has been synced, so the plan uses exercises without checking them against a Hevy account; run catalog-sync and plan-generate again before saving to Hevy (local-only plans need none).',
    ),
  ];
}

// ---------------------------------------------------------------------------------------------------------------
// Inputs

/** The plan's translated phrasebook beside `plan.json` (DESIGN.md section 3, 10.4). */
export const PLAN_PHRASEBOOK_FILE = 'phrasebook.json';

function hasLiveWorkouts(cache) {
  return Object.values(cache?.workouts ?? {}).some((w) => w !== null && typeof w === 'object' && (w.deleted === null || w.deleted === undefined));
}

/**
 * One starting-load prescription per baseline exercise ([STR 4.1], DESIGN.md 4.6 `LoadPrescription`), keyed by the
 * slot key `assembleDraft` reads the results by: the template (and the entry, which names a consented custom exercise
 * whose template Hevy does not hold yet), the working sets, the range, the effort and a timed exercise's seconds or
 * metres.
 * @param {object} baseline BaselinePlan
 * @returns {object[]}
 */
export function loadPrescriptions(baseline) {
  const out = [];
  for (const s of listOf(baseline?.sessions)) {
    for (const ex of listOf(s.exercises)) {
      out.push({
        key: ex.key,
        templateId: ex.templateId,
        entryId: ex.entryId,
        sets: ex.workingSets,
        repRange: isObject(ex.repRange) ? { start: ex.repRange.start, end: ex.repRange.end } : null,
        rir: isObject(ex.rir) ? { min: ex.rir.min, max: ex.rir.max ?? ex.rir.min } : null,
        durationSeconds: ex.durationSec?.start ?? null,
        distanceMeters: ex.distanceM?.start ?? null,
      });
    }
  }
  return out;
}

/**
 * The grid of every load class in the unit its equipment answer gives, else in the profile's weight unit (DESIGN.md
 * 4.7, 4.11 `assembleDraft`: used where it is in the exercise's unit, built again otherwise); `none` has no grid, and
 * `added_load` is left to `assembleDraft`, which grids it on each entry's kit.
 * @param {object} profile
 * @param {object} taxonomy
 * @param {import('../rules/load.mjs').Rules} R
 * @returns {Record<string, object | null>}
 */
export function gridsFor(profile, taxonomy, R) {
  const answers = isObject(profile?.equipment?.grids) ? profile.equipment.grids : {};
  const fallback = profile?.units?.weight === 'lb' ? 'lb' : 'kg';
  const out = { none: null };
  for (const c of listOf(taxonomy?.loadClasses)) {
    const id = c?.id;
    if (typeof id !== 'string' || id === 'none' || id === 'added_load') continue;
    const unit = answers[id]?.unit === 'lb' ? 'lb' : answers[id]?.unit === 'kg' ? 'kg' : fallback;
    out[id] = gridFor(id, unit, answers, R);
  }
  return out;
}

// The phrasebook a translated plan renders with: the one given now, else the one this build validated earlier, else
// the committed plan's own, each only for the profile's language; English has none.
function phrasebookFor(ctx, x, profile, requests) {
  const lang = profile.language;
  if (lang === 'en') {
    if (x.phrasebookInput !== null && x.phrasebookInput.value.lang !== 'en') wrongLanguage(x.phrasebookInput, lang);
    return null;
  }
  let candidate = null;
  if (x.phrasebookInput !== null) {
    if (x.phrasebookInput.value.lang !== lang) wrongLanguage(x.phrasebookInput, lang);
    candidate = x.phrasebookInput;
  } else {
    const draftKept = readDraftFile(ctx.paths, x.planId, 'phrasebook');
    const kept = draftKept ?? committedPhrasebook(ctx.paths, x.planId);
    const file = draftKept !== null ? `plans/${x.planId}/draft/${PLAN_PHRASEBOOK_FILE}` : `plans/${x.planId}/${PLAN_PHRASEBOOK_FILE}`;
    if (isObject(kept) && kept.lang === lang) candidate = { value: requestedOnly(kept, requests), file };
  }
  if (candidate === null) return null;
  const problems = validatePhrasebook(candidate.value, requests, { R: ctx.rules(), profile, taxonomy: ctx.taxonomy(), db: ctx.database() });
  if (problems.length > 0) phrasebookRefused(candidate.file, problems);
  return candidate.value;
}

// A phrasebook kept from an earlier build of this plan, without the phrases this draft no longer asks for (the
// exercises they name left the plan): those would be refused as unknown, and nothing renders them.
function requestedOnly(pb, requests) {
  if (!isObject(pb.phrases)) return pb;
  const wanted = new Set(listOf(requests).map((r) => r.key));
  const phrases = Object.fromEntries(Object.entries(pb.phrases).filter(([key]) => wanted.has(key)));
  return Object.keys(phrases).length === Object.keys(pb.phrases).length ? pb : { ...pb, phrases };
}

function committedPhrasebook(paths, planId) {
  try {
    return readJson(path.join(planDirOf(paths, planId), PLAN_PHRASEBOOK_FILE));
  } catch (error) {
    if (error instanceof EngineError) return null;
    throw error;
  }
}

function wrongLanguage(input, lang) {
  fail('INPUT_SCHEMA', `${input.file} is a phrasebook for ${JSON.stringify(input.value.lang)}, but the plan is written in ${JSON.stringify(lang)}.`, {
    file: input.file,
    schema: 'phrasebook',
    count: 1,
    errors: [{ path: '$.lang', message: `must be the profile's language ${JSON.stringify(lang)}` }],
  });
}

function phrasebookRefused(file, problems) {
  const personal = problems.filter((p) => p.code === 'PHRASE_PERSONAL');
  const errors = problems.slice(0, LIST_CAPS.errors).map((p) => ({ path: p.key === null ? '$' : `$.phrases.${p.key}`, code: p.code, message: p.message }));
  const first = personal[0] ?? problems[0];
  const details = { file, schema: 'phrasebook', count: problems.length, errors };
  if (personal.length > 0) {
    fail('PHRASE_PERSONAL', `${file}: ${first.message}${problems.length > 1 ? ` (and ${problems.length - 1} more)` : ''}`, details);
  }
  fail('INPUT_SCHEMA', `${file} does not pass the phrasebook checks: ${first.message}${problems.length > 1 ? ` (and ${problems.length - 1} more)` : ''}`, details);
}

// ---------------------------------------------------------------------------------------------------------------
// The plan summary (DESIGN.md 5.3)

/**
 * The plan summary of DESIGN.md 5.3 for a draft: the generator's split, budget, sessions, weekly sets, sides,
 * balance and options, the draft's findings (the baseline's and the shared validator's) and loads, what the loads
 * still need, the translation's gaps and the validator's verdict. `status` is the generator's, except that a baseline
 * the generator found `ok` whose draft the validator still rejects is `needsDecision` while an unaccepted decision
 * blocks it and `error` otherwise, so the skill never presents a draft the preview would refuse as ready.
 * `draftHash` (the `contentHash` of `draft.json`) is what an `edits/1` file names as the draft it edits (5.4).
 *
 * Each open decision finding (`severity` "decision", not `accepted`) carries `decision`, the accepted decision that
 * "Accept this" records, as section 9's `decisionFor` gives it on the build's day (`asOf`): `{code, scope, choice:
 * "accept", value?, at}`, with the amount the user accepts as `value` where the finding measures one (C8's weekly sets
 * under the floor or over the ceiling), so the skill appends it to `acceptedDecisions` as it is and the record relaxes
 * exactly this finding, never a deeper one later (a higher floor at `RETURN_TO_LEVEL`, fewer sets; Stage 6 finding
 * P5-06). It is null when no accepted decision settles the finding at a build: `CAP_TOO_SHORT`, which the generator
 * never takes as accepted, since the cap is the user's hard limit (BRIEF §1; section 9 C5) that only a cap option or a
 * shorter session settles.
 *
 * Each exercise's `sets` counts every working set, a top set's back-off sets included (the track's `rx.sets`), and
 * `reps` and `load` are the first working set's; after a top set, `backoff` `{sets, reps, load}` gives the back-off
 * sets among them with their own reps and their own, lighter load in the exercise's unit, read from the set rows the
 * routine payload is built from (`_view.mjs` `exerciseSets`), so the summary never shows a top set's load for its
 * back-off sets.
 *
 * Each load gives its basis twice (R-07-128): `basis`, the kind of source (`own_history`, `variant`, `related`,
 * `reported`, or the result's status when nothing was estimated), and, when the load rests on a set, `basedOn`
 * `{lift?, ratio?, set: {date, load?, reps?, seconds?, metres?, rpe?}, sessions?}`: the related lift by its Hevy title
 * with the ratio applied, the set the estimate is anchored on as logged (or the lift the user reported) and the
 * number of sessions it used, so the skill names which sets or which lift each starting weight came from.
 * @param {{baseline: object, draft: object, loads: object[], profile: object, db: object, R: object,
 *   resolution: object, phrasebook: object | null, requests: object[], asOf: string,
 *   truncated: Record<string, number>}} x
 * @returns {object}
 * @throws {EngineError} INPUT_INVALID for an `asOf` not in YYYY-MM-DD form while a decision is open
 */
export function planSummary(x) {
  const { baseline, draft, profile, db, resolution, truncated } = x;
  const tracks = draft.prescription?.tracks ?? {};
  const routine = { plan: { prescription: draft.prescription ?? {}, profile }, R: x.R ?? null, db };
  const slots = new Map(listOf(draft.prescription?.sessions).flatMap((s) => listOf(s.slots).map((slot) => [slot.key, slot])));
  const results = new Map(listOf(x.loads).map((r) => [r.key, r]));
  const findings = listOf(draft.draft?.findings).map((f) => findingLine(f, x.asOf));
  const validation = draft.draft?.validation ?? { passed: false, blocking: [] };
  const name = (entryId) => entryTitle(db.entries.get(entryId), resolution, entryId);
  return {
    status: statusOf(baseline.status, validation, findings),
    split: { planType: baseline.split?.planType ?? null, kinds: [...listOf(baseline.split?.kinds)] },
    budget: { capMin: baseline.budget?.capMin ?? null, budgetMin: minutes(baseline.budget?.budgetSec) },
    sessions: listOf(baseline.sessions).map((s) => ({
      key: s.key,
      title: s.title,
      estMin: minutes(s.estimatedSec),
      exercises: listOf(s.exercises).map((ex) => exerciseLine(ex, slots.get(ex.key), tracks, db, name, routine)),
    })),
    weekly: Object.fromEntries(
      Object.entries(baseline.weekly?.muscles ?? {}).map(([m, v]) => [m, { sets: v.sets, floor: v.floor, target: v.target, ceiling: v.ceiling, class: v.class }]),
    ),
    sides: { ...(baseline.weekly?.sides ?? {}) },
    balance: { ...(baseline.weekly?.balance ?? {}) },
    findings: capList(findings, LIST_CAPS.findings, 'findings', truncated),
    options: listOf(baseline.options).map((o) => ({
      label: o.label,
      change: o.change,
      status: o.status,
      decisions: o.decisions,
      minutes: o.minutes,
      recommended: o.recommended === true,
      ...(Array.isArray(o.restores) ? { restores: o.restores } : {}),
    })),
    loads: listOf(draft.draft?.loads).map((l) => loadLine(l, results.get(l.slot), slots.get(l.slot), { db, R: x.R ?? null, resolution })),
    needsInput: needsInputOf(x.loads),
    translation: translationOf(profile, x.phrasebook, x.requests),
    validation: { passed: validation.passed === true, blocking: capList([...listOf(validation.blocking)], LIST_CAPS.findings, 'validation.blocking', truncated) },
    draftHash: contentHash(draft),
  };
}

// The codes no accepted decision settles at a build (the generator's own `NEVER_ACCEPTED`): the time cap is the
// user's hard limit (BRIEF §1, section 9 C5).
const BUILD_NEVER_ACCEPTED = new Set(['CAP_TOO_SHORT']);

// A finding of the plan summary (5.3), with `decision`, the record "Accept this" appends, on an open decision.
function findingLine(f, asOf) {
  const out = { code: f.code, severity: f.severity, scope: isObject(f.scope) ? f.scope : {}, params: isObject(f.params) ? f.params : {}, accepted: f.accepted === true };
  if (out.severity === 'decision' && !out.accepted) {
    out.decision = BUILD_NEVER_ACCEPTED.has(out.code) ? null : decisionFor(out, { choice: 'accept', at: asOf });
  }
  return out;
}

function statusOf(generated, validation, findings) {
  if (validation.passed === true || generated !== 'ok') return generated;
  const deciding = findings.some((f) => f.severity === 'decision' && f.accepted !== true);
  return deciding ? 'needsDecision' : 'error';
}

function exerciseLine(ex, slot, tracks, db, name, routine) {
  const track = tracks[slot?.trackId] ?? null;
  const entry = db.entries.get(ex.entryId) ?? null;
  const line = {
    slot: ex.key,
    entryId: ex.entryId,
    name: name(ex.entryId),
    sets: ex.workingSets,
    reps: repsText(ex, track?.rx ?? null),
    warmups: listOf(ex.sets).filter((s) => s?.type === 'warmup').length,
    load: loadText(track?.rx?.load ?? null, track, entry, ex.templateType),
    effort: ex.scheme === 'carry' ? null : effortText(track?.rx?.effort ?? (isObject(ex.rir) ? { rirMin: ex.rir.min, rirMax: ex.rir.max } : null)),
  };
  const backoff = isObject(track) && isObject(slot) ? exerciseSets(routine.plan, slot, routine).backoff : undefined;
  if (backoff) line.backoff = backoff;
  line.restSec = ex.restSeconds;
  if (Number.isInteger(ex.supersetGroup)) line.superset = ex.supersetGroup;
  line.because = ex.because;
  line.alternatives = listOf(ex.alternatives).map(name);
  return line;
}

function loadLine(l, result, slot, x) {
  const out = {
    slot: l.slot,
    value: loadText(l.load, { unit: l.unit }, x.db.entries.get(slot?.entryId) ?? null, slot?.templateType),
    basis: basisOf(result),
  };
  const basedOn = basedOnOf(result, l.unit === 'lb' ? 'lb' : 'kg', slot, x);
  if (basedOn !== null) out.basedOn = basedOn;
  out.confidence = l.confidence ?? null;
  if (isObject(l.instruction)) out.instruction = l.instruction;
  out.flags = [...listOf(l.flags)];
  const setAside = listOf(result?.strength?.setAside);
  const possibleTypos = listOf(result?.strength?.possibleTypos);
  if (setAside.length > 0) out.setAside = setAside;
  if (possibleTypos.length > 0) out.possibleTypos = possibleTypos;
  return out;
}

// What a starting load rests on: the estimate's source when there is one ([STR 4.2] `strength.source`, else its
// kind), otherwise the result's status (`no_history`, `needs_input`, `no_load_model`, ...).
function basisOf(result) {
  if (!isObject(result)) return null;
  const strength = result.strength;
  if (result.status === 'ok' && isObject(strength)) return strength.source ?? strength.kind ?? 'ok';
  return result.status ?? null;
}

// What a starting load rests on, by name and set (R-07-128; [STR 4.2] `strength.basisSet`, `from`, `ratio`,
// `sessionsUsed`): the set the estimate is anchored on (its day, its load as Hevy shows it in the plan's unit, reps,
// seconds or metres, and the RPE logged with it), the sessions the estimate used, and for a variant or related source
// the lift it came from by its Hevy title with the ratio applied (D-028, D-087). A reported lift gives the lift the
// user reported (its day, load and reps). Null when the load rests on no set (no history, an open question).
function basedOnOf(result, unit, slot, x) {
  const strength = result?.status === 'ok' && isObject(result.strength) ? result.strength : null;
  const set = isObject(strength?.basisSet) ? strength.basisSet : null;
  if (set === null) return null;
  const out = {};
  let templateType = slot?.templateType;
  if (typeof strength.from === 'string') {
    const entryId = x.resolution?.templateToEntry?.[strength.from] ?? null;
    const entry = typeof entryId === 'string' ? (x.db.entries.get(entryId) ?? null) : null;
    if (entry !== null) out.lift = entryTitle(entry, x.resolution, entryId);
    if (Number.isFinite(strength.ratio)) out.ratio = strength.ratio;
    templateType = entry?.hevy?.type;
  }
  out.set = basisSetLine(set, unit, templateType, x.R);
  if (Number.isInteger(strength.sessionsUsed)) out.sessions = strength.sessionsUsed;
  return out;
}

// The basis set in the plan's unit, as logged: `{date, load?, reps?, seconds?, metres?, rpe?}`; the load is the
// added weight or the assistance for bodyweight types, and a two-implement load is shown as it was logged.
function basisSetLine(set, unit, templateType, R) {
  const out = { date: set.date ?? null };
  const kg = set.weightKg;
  if (Number.isFinite(kg) && kg > 0 && (unit === 'kg' || R !== null)) {
    const field = ADDED_TYPES.has(templateType) ? 'added' : ASSISTED_TYPES.has(templateType) ? 'assistance' : 'load';
    out.load = displayLoad(kgToC(kg, unit, R), unit, field);
  }
  if (Number.isInteger(set.reps)) out.reps = set.reps;
  const seconds = Number.isFinite(set.seconds) ? set.seconds : set.durationSeconds;
  if (Number.isFinite(seconds)) out.seconds = seconds;
  if (Number.isFinite(set.distanceMeters)) out.metres = set.distanceMeters;
  if (Number.isFinite(set.rpe)) out.rpe = set.rpe;
  return out;
}

// Template types whose `weight_kg` is the weight added to the body, or the assistance taken off it, in both of
// Hevy's spellings (D-015: the create side's names read as the read side's).
const ADDED_TYPES = new Set(['bodyweight_weighted', 'bodyweight_reps']);
const ASSISTED_TYPES = new Set(['bodyweight_assisted', 'bodyweight_assisted_reps']);

function needsInputOf(results) {
  const byNeed = new Map();
  for (const r of listOf(results)) {
    if (r?.status !== 'needs_input' || typeof r.needs !== 'string') continue;
    if (!byNeed.has(r.needs)) byNeed.set(r.needs, []);
    byNeed.get(r.needs).push(r.key);
  }
  return [...byNeed.entries()].map(([need, slotKeys]) => ({ need, slots: slotKeys }));
}

function translationOf(profile, phrasebook, requests) {
  const lang = profile.language;
  if (lang === 'en') return { lang, missing: 0 };
  const phrases = isObject(phrasebook?.phrases) ? phrasebook.phrases : {};
  return { lang, missing: listOf(requests).filter((r) => typeof phrases[r.key] !== 'string').length };
}

// The reps the routine gets: the track's shown range (8.16 step 2, `top(L)` widens a double track's range from the
// baseline's), else the baseline exercise's prescription.
function repsText(ex, rx) {
  const range = Array.isArray(rx?.repRange) ? rx.repRange : isObject(ex.repRange) ? [ex.repRange.start, ex.repRange.end] : null;
  if (range !== null) return range[0] === range[1] ? `${range[0]}` : `${range[0]}-${range[1]}`;
  const sec = Number.isFinite(rx?.durationSec) ? rx.durationSec : ex.durationSec?.start;
  if (Number.isFinite(sec)) return `${sec} s`;
  const m = Number.isFinite(rx?.distanceM) ? rx.distanceM : ex.distanceM?.start;
  if (Number.isFinite(m)) return `${m} m`;
  return null;
}

function loadText(c, track, entry, templateType) {
  if (!Number.isInteger(c)) return null;
  const unit = track?.unit === 'lb' ? 'lb' : 'kg';
  const field = templateType === 'bodyweight_weighted' ? 'added' : templateType === 'bodyweight_assisted' ? 'assistance' : entry?.implements === 2 ? 'per_dumbbell' : 'load';
  return displayLoad(c, unit, field);
}

function effortText(effort) {
  if (!isObject(effort) || !Number.isInteger(effort.rirMin)) return null;
  return effort.rirMin === effort.rirMax || !Number.isInteger(effort.rirMax) ? `${effort.rirMin} RIR` : `${effort.rirMin}-${effort.rirMax} RIR`;
}

function minutes(sec) {
  return Number.isFinite(sec) ? Math.round(sec / 6) / 10 : null;
}

/**
 * The name the user sees for an entry (DESIGN.md 10.1): the live Hevy title when it drifted, else the resolved
 * title, else the custom title, else the entry's own name.
 * @param {object | null | undefined} entry
 * @param {object} resolution
 * @param {string} fallback
 * @returns {string}
 */
export function entryTitle(entry, resolution, fallback) {
  if (!isObject(entry)) return fallback;
  const live = resolution?.entries?.[entry.id]?.titleDrift?.live;
  if (typeof live === 'string' && live !== '') return live;
  if (entry.hevy?.status === 'resolved' && typeof entry.hevy.title === 'string') return entry.hevy.title;
  if (typeof entry.hevy?.customTitle === 'string') return entry.hevy.customTitle;
  return typeof entry.name === 'string' ? entry.name : entry.id;
}

function listOf(value) {
  return Array.isArray(value) ? value : [];
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
