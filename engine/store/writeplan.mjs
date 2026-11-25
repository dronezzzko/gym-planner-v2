import path from 'node:path';
import { canonRoutine } from '../sync/canonical.mjs';
import { buildCustomTemplateBody, buildFolderBody, buildRoutineBody } from '../hevy/payload.mjs';
import { cToKg, floorG, kgToC } from '../load/grid.mjs';
import { renderRoutineNote } from '../notes/render.mjs';
import { renderTrack } from '../progress/overlays.mjs';
import { canonicalJson, contentHash } from '../util/canonical.mjs';
import { writeJsonAtomic } from '../util/fsx.mjs';
import { parseInstant } from '../util/time.mjs';
import { previewToken, tokenInputOf } from '../guard/token.mjs';
import { journalOpen, readJournal, routineHash } from './journal.mjs';
import { PREVIEW_FILE, planFileLabel, runDirOf, RUNS_DIR } from './versions.mjs';

/**
 * Write planning [PRO 2.18] and the request payloads of an apply (DESIGN.md 7.4, 7.5, 8.5; [SYN 2.5] step 4).
 * `planWrites` turns the head and the candidate into the ordered write plan; `desiredRoutine` turns one session of a
 * plan into the routine Hevy should hold (sets from the rendered tracks, ramp sets, rests, supersets, notes), which
 * the request allow-list builder of the Hevy client makes into the body; `stageRun` writes a preview's run folder
 * (`runs/<run-id>/preview.json`), whose content the preview token covers and which `apply` reads.
 *
 * @typedef {import('../guard/token.mjs').WritePlanEntry} WritePlanEntry
 * @typedef {object} SessionNotes what the preview's note step gives one session (the fields `runtime.pushed` keeps)
 * @property {Record<string, string | null>} [notes] per slot key, the exercise note to write (merged with the user's
 *   text, [SYN 2.3.8]); a slot without one keeps the note of its last pushed baseline
 * @property {string} [routineNote] the routine note to send, generated lines then the user's lines (10.3); rendered
 *   here with `renderRoutineNote` when absent
 * @property {string[]} [routineNoteLines] its generated lines (default: the lines of the rendered note)
 * @property {Record<string, object>} [generatedLines] per slot key, the stored lines of 10.5
 * @property {Record<string, object>} [generatedInputs] per slot key, the inputs of the HOW and SWAP lines (10.6)
 * @property {Record<string, object>} [current] per slot key of an unmanaged exercise, the exercise as Hevy holds it
 *   (an NRoutine exercise), copied unchanged ([SYN 2.5] step 4); required for every unmanaged slot of a routine
 *   that is written
 * @property {number | null} [folderId] the folder the routine sits in, when it is not the plan's (an adopted move)
 */

/** The routine note of a retired routine [PRO 2.18]. */
export const RETIRE_NOTE = 'Retired by recalculate-plan. Delete this routine in the Hevy app.';
export const PREVIEW_SCHEMA = 'preview/1';
/**
 * The template id a slot of a consented custom exercise carries while Hevy has no template for it: `custom:<entryId>`
 * (H-EX-6). A routine body holds it only together with a fill that the apply replaces by the id of the template it
 * creates first; once created, the id lives in `hevy.customTemplates` and every later payload uses it.
 */
export const CUSTOM_TEMPLATE_PREFIX = 'custom:';

const DEFAULT_RETIRE_PREFIX = 'RETIRED - ';
const WARMUP = 'warmup';
const NORMAL = 'normal';
const IMPLEMENT_PAIR = 2;
const PERCENT = 100;
const RUN_SOURCES = new Set(['build', 'recalc', 'rollback', 'rebuild']);
const RUN_KINDS = new Set(['create', 'replace', 'prescription', 'state', 'none']);
const AVAILABLE = new Set(['available', 'available_unverified']);
const SAME_NAME = 'same-name';
const ENDPOINT = Object.freeze({
  template: { method: 'POST', path: '/v1/exercise_templates' },
  folder: { method: 'POST', path: '/v1/routine_folders' },
  create: { method: 'POST', path: '/v1/routines' },
  put: { method: 'PUT', path: '/v1/routines/{id}' },
});

// ---------------------------------------------------------------------------------------------------------------
// planWrites [PRO 2.18]

/**
 * The write plan from the head, the candidate and the routines a fresh read reports deleted ([PRO 2.18], DESIGN.md
 * 7.5 step 7). The candidate carries the head's `hevy` record (Hevy ids change only when an apply records them).
 * Order: consented custom templates and the plan folder when a routine must be created without one, then content,
 * label, un-retire and reuse PUTs in session order, then routine POSTs (permanent, consented in the preview), then
 * retire PUTs last. A session bound to an active routine gets a PUT when its rendered session differs from the head's
 * (`content`) or, in a `prescription` version that changes `header.noteVersion`, for the routine note's version label
 * (`label`); `ctx.changed` adds sessions whose payload the preview found different from Hevy's routine (a note
 * refresh). A session without one takes its own retired routine (`unretire`), else a routine leaving the plan in this
 * apply, else a retired routine of this plan, most recently retired first (`reuse`), else a POST (`create`). A head
 * session the candidate drops is retired (`RETIRED - <title>`) unless its routine was reused. A routine in `deleted`
 * is never written. In local-only mode nothing is written. Pure.
 * @param {object | null} head the head plan, or null before the first version
 * @param {object} candidate the next plan
 * @param {string[]} deleted routine ids a fresh read reports deleted
 * @param {{isPro?: boolean, mode?: 'hevy' | 'local-only', rules?: object, changed?: string[], resolution?: object}}
 *   ctx `rules` renders the tracks (without it the stored prescriptions are compared) and gives
 *   `versions.retirePrefix`; `resolution` lets a consented custom exercise whose entry has no template get a template
 *   POST (H-EX-6)
 * @returns {WritePlanEntry[]}
 */
export function planWrites(head, candidate, deleted, ctx = {}) {
  if (!isObject(candidate) || !isObject(candidate.prescription)) throw new TypeError('planWrites needs the candidate plan');
  const options = isObject(ctx) ? ctx : {};
  const mode = options.mode ?? candidate.hevy?.mode ?? 'hevy';
  if (mode === 'local-only') return [];
  const R = rulesOf(options);
  const gone = new Set((Array.isArray(deleted) ? deleted : []).filter((id) => typeof id === 'string'));
  const hevy = isObject(candidate.hevy) ? candidate.hevy : isObject(head?.hevy) ? head.hevy : {};
  const bindings = isObject(hevy.bindings) ? hevy.bindings : {};
  const retired = isObject(hevy.retired) ? hevy.retired : {};
  const changed = new Set(Array.isArray(options.changed) ? options.changed : []);
  const usable = (id) => typeof id === 'string' && id !== '' && !gone.has(id);
  const activeRoutine = (key) => {
    const b = bindings[key];
    return isObject(b) && b.status === 'active' && usable(b.routineId) ? b.routineId : null;
  };

  const candSessions = activeSessions(candidate);
  const candKeys = new Set(candSessions.map((s) => s.key));
  const headSessions = head ? activeSessions(head) : [];
  const taken = new Set(candSessions.map((s) => activeRoutine(s.key)).filter((id) => id !== null));
  const leaving = headSessions
    .filter((s) => !candKeys.has(s.key))
    .map((s) => activeRoutine(s.key))
    .filter((id) => id !== null && !taken.has(id));
  const retiredPool = Object.entries(retired)
    .filter(([id]) => usable(id))
    .map(([routineId, r]) => ({ routineId, formerKey: r?.formerKey ?? null, retiredIn: Number.isInteger(r?.retiredIn) ? r.retiredIn : 0 }))
    .sort((a, b) => b.retiredIn - a.retiredIn || compare(a.routineId, b.routineId));

  const puts = [];
  const posts = [];
  for (const s of candSessions) {
    const bound = activeRoutine(s.key);
    if (bound !== null) {
      const kind = putKind(head, candidate, s, R, changed);
      if (kind !== null) puts.push({ op: 'PUT', kind, session: s.key, routineId: bound });
      continue;
    }
    const own = retiredPool.find((r) => r.formerKey === s.key && !taken.has(r.routineId));
    if (own) {
      taken.add(own.routineId);
      puts.push({ op: 'PUT', kind: 'unretire', session: s.key, routineId: own.routineId });
      continue;
    }
    const reused = leaving.find((id) => !taken.has(id)) ?? retiredPool.find((r) => !taken.has(r.routineId))?.routineId ?? null;
    if (reused !== null) {
      taken.add(reused);
      puts.push({ op: 'PUT', kind: 'reuse', session: s.key, routineId: reused });
      continue;
    }
    posts.push({ op: 'POST', kind: 'create', session: s.key, consent: true });
  }
  const retires = [];
  const prefix = retirePrefix(R);
  for (const s of headSessions) {
    if (candKeys.has(s.key)) continue;
    const id = activeRoutine(s.key);
    if (id === null || taken.has(id)) continue;
    retires.push({ op: 'PUT', kind: 'retire', session: s.key, routineId: id, title: retiredTitle(prefix, lastTitle(head, s)) });
  }
  const templates = templateEntries(candidate, hevy, options.resolution);
  const folder = posts.length > 0 && !Number.isFinite(hevy.folderId) ? [{ op: 'POST', kind: 'folder', title: folderTitleOf(candidate, hevy) }] : [];
  return [...templates, ...folder, ...puts, ...posts, ...retires];
}

function putKind(head, candidate, session, R, changed) {
  const before = head ? sessionOf(head, session.key) : null;
  if (before === null || before.status !== 'active') return 'content';
  if (changed.has(session.key) || sessionView(head, before, R) !== sessionView(candidate, session, R)) return 'content';
  if ((candidate.header?.noteVersion ?? null) !== (head.header?.noteVersion ?? null)) return 'label';
  return null;
}

/**
 * What of a session reaches Hevy, as canonical JSON: its title and user routine-note lines, and per slot its exercise,
 * management, note mode, ramp sets, rest, superset, cautions, alternatives and the rendered prescription of its track
 * (base plus overlays; the rep target is left out, since routines carry ranges, never targets).
 */
function sessionView(plan, session, R) {
  const overlays = plan.prescription?.overlays ?? {};
  return canonicalJson({
    title: session.title ?? null,
    lines: listOf(session.userRoutineLines),
    slots: listOf(session.slots).map((slot) => ({
      key: slot.key,
      entryId: slot.entryId ?? null,
      templateId: slot.templateId ?? null,
      templateType: slot.templateType ?? null,
      managed: slot.managed !== false,
      noteMode: slot.noteMode ?? null,
      warmups: listOf(slot.warmups),
      rest: slot.restSeconds ?? null,
      superset: slot.supersetGroup ?? null,
      cautions: listOf(slot.cautionIds),
      alternatives: listOf(slot.alternatives),
      rendered: renderedView(plan, plan.prescription?.tracks?.[slot.trackId] ?? null, overlays, R),
    })),
  });
}

function renderedView(plan, track, overlays, R) {
  if (!isObject(track) || !isObject(track.rx)) return null;
  const r = rendered(plan, track, overlays, R, null, true);
  return {
    load: r.load,
    sets: r.sets,
    repRange: r.repRange,
    effort: r.effort,
    topSet: r.topSet?.repRange ?? null,
    backoff: r.backoff ? { sets: r.backoff.sets, repRange: r.backoff.repRange, load: r.backoff.load ?? null } : null,
    durationSec: r.durationSec ?? null,
    distanceM: r.distanceM ?? null,
    base: r.base ?? null,
    next: r.next ?? null,
    lighter: r.lighter === true,
    unit: track.unit ?? null,
  };
}

function templateEntries(candidate, hevy, resolution) {
  const consents = new Set(listOf(candidate.profile?.consents?.customExercises));
  if (consents.size === 0 || !isObject(resolution?.entries)) return [];
  const made = isObject(hevy.customTemplates) ? hevy.customTemplates : {};
  const out = [];
  for (const s of activeSessions(candidate)) {
    for (const slot of listOf(s.slots)) {
      const id = slot.entryId;
      if (typeof id !== 'string' || !consents.has(id) || Object.hasOwn(made, id) || out.some((e) => e.entryId === id)) continue;
      const status = resolution.entries[id]?.status;
      if (status === 'available' || status === 'available_unverified') continue;
      out.push({ op: 'POST', kind: 'template', entryId: id });
    }
  }
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// Sets and the desired routine

/**
 * The set rows a slot prescribes (DESIGN.md 7.4, 8.5; [GEN 2.7, 2.10]; [STR J5]): ramp sets first (8.5: each at
 * `floorG` of its share of the working load, at least the grid's lowest load, never at or above the working load,
 * equal neighbours merged; without a working load they stay empty), then the working sets of the rendered track: a
 * top set and its back-off sets for `top_backoff`, else `sets` sets on the rep range, duration or distance. Loads are
 * whole C in the track's unit, per implement; `routineC` is the value written to Hevy, twice the per-dumbbell load
 * when the user logs two-implement exercises as a pair total [STR J5].
 * @param {object} plan
 * @param {object} slot
 * @param {{R?: object, rules?: object, db?: object, lenient?: boolean}} ctx without rules the stored prescription (no
 *   overlays) is used; `lenient` (display only) falls back to it when the track cannot be rendered
 * @returns {{unit: string | null, type: string | null, field: 'load' | 'added' | 'assistance', pairTotal: boolean,
 *   perImplement: boolean, rendered: object | null, sets: {type: string, part: 'warmup' | 'top' | 'backoff' | 'work',
 *   c: number | null, routineC: number | null, repRange: [number, number] | null, durationSec: number | null,
 *   distanceM: number | null}[]}}
 */
export function slotSets(plan, slot, ctx = {}) {
  const track = plan?.prescription?.tracks?.[slot?.trackId] ?? null;
  const entry = entryOf(ctx.db, slot?.entryId ?? track?.entryId);
  const type = slot?.templateType ?? track?.templateType ?? entry?.hevy?.type ?? null;
  const perImplement = entry?.implements === IMPLEMENT_PAIR;
  const pairTotal = perImplement && plan?.profile?.equipment?.dumbbellConvention === 'pair_total';
  const field = type === 'bodyweight_weighted' ? 'added' : type === 'bodyweight_assisted' ? 'assistance' : 'load';
  const out = { unit: track?.unit ?? null, type, field, pairTotal, perImplement, rendered: null, sets: [] };
  if (!isObject(track) || !isObject(track.rx)) return out;
  const r = rendered(plan, track, plan.prescription?.overlays ?? {}, rulesOf(ctx), entry, ctx.lenient === true);
  out.rendered = r;
  const routine = (c) => (c === null || c === undefined ? null : pairTotal ? 2 * c : c);
  const row = (part, c, range, timed) => ({
    type: part === 'warmup' ? WARMUP : NORMAL,
    part,
    c: c ?? null,
    routineC: routine(c),
    repRange: Array.isArray(range) ? [range[0], range[1]] : null,
    durationSec: timed ? (r.durationSec ?? null) : null,
    distanceM: timed ? (r.distanceM ?? null) : null,
  });
  for (const w of rampLoads(listOf(slot.warmups), r.load ?? null, track.grid ?? null)) {
    out.sets.push(row('warmup', w.load, Number.isInteger(w.reps) ? [w.reps, w.reps] : null, false));
  }
  if (track.method === 'top_backoff' && isObject(r.topSet) && isObject(r.backoff)) {
    out.sets.push(row('top', r.load, r.topSet.repRange, true));
    for (let k = 0; k < wholeOr(r.backoff.sets, 0); k += 1) out.sets.push(row('backoff', r.backoff.load ?? null, r.backoff.repRange, true));
  } else {
    for (let k = 0; k < wholeOr(r.sets, 0); k += 1) out.sets.push(row('work', r.load, r.repRange, true));
  }
  return out;
}

/**
 * The routine one session of a plan should be in Hevy, in the request builder's form (`buildRoutineBody`'s
 * DesiredRoutine) with the slot keys of its exercises. Managed exercises come from the plan; an unmanaged exercise is
 * copied unchanged from Hevy's current routine (`x.current`), never rebuilt from the plan. A managed slot's template
 * is its own id; a consented custom exercise (`custom:<entryId>`, or no id) takes the template the plan created
 * (`hevy.customTemplates`), else the one the catalog resolution gives, and keeps the placeholder while its template
 * is created in this apply (`x.pendingTemplates`). Loads become `weight_kg` with `cToKg` (pounds unrounded, 8.4).
 * @param {object} plan
 * @param {string} sessionKey
 * @param {SessionNotes & {R?: object, rules?: object, db?: object, taxonomy?: object, phrasebook?: object | null,
 *   folderId?: number | null, title?: string, pendingTemplates?: string[], resolution?: object}} x
 * @returns {{desired: object, trackKeys: (string | null)[], routineNoteLines: string[] | null}} `routineNoteLines`: the
 *   generated lines of a routine note rendered here (null when `x.routineNote` was given)
 * @throws {TypeError} for an unknown session, missing rules, an unmanaged slot without its current form in Hevy, or a
 *   routine note that cannot be rendered
 */
export function desiredRoutine(plan, sessionKey, x = {}) {
  const session = sessionOf(plan, sessionKey);
  if (session === null) throw new TypeError(`desiredRoutine: the plan has no session ${String(sessionKey)}`);
  const R = rulesOf(x);
  if (R === null) throw new TypeError('desiredRoutine needs the rules (x.R) to convert loads to kilograms');
  const baseline = plan.runtime?.pushed?.[sessionKey]?.baseline ?? null;
  const pending = new Set(listOf(x.pendingTemplates));
  const trackKeys = [];
  const exercises = listOf(session.slots).map((slot) => {
    trackKeys.push(slot.managed === false ? null : slot.key);
    if (slot.managed === false) {
      const current = x.current?.[slot.key];
      if (!isObject(current)) {
        throw new TypeError(`desiredRoutine: the unmanaged exercise ${String(slot.key)} of session ${String(sessionKey)} needs its current form in Hevy (x.current), which is copied unchanged`);
      }
      return {
        templateId: current.templateId ?? slot.templateId,
        supersetId: current.supersetId ?? null,
        restSeconds: current.restSeconds ?? null,
        note: current.note ?? null,
        sets: listOf(current.sets).map((s) => ({ ...s })),
      };
    }
    const planned = slotSets(plan, slot, { R, db: x.db });
    return {
      templateId: templateIdOf(plan, slot, pending, x.resolution),
      supersetId: Number.isInteger(slot.supersetGroup) ? slot.supersetGroup : null,
      restSeconds: Number.isInteger(slot.restSeconds) ? slot.restSeconds : null,
      note: noteFor(x, slot, baseline),
      sets: planned.sets.map((s) => ({
        type: s.type,
        weightKg: s.routineC === null ? null : cToKg(s.routineC, planned.unit ?? 'kg', R),
        reps: null,
        repRange: s.repRange === null ? null : { start: s.repRange[0], end: s.repRange[1] },
        durationSeconds: s.durationSec ?? null,
        distanceMeters: s.distanceM ?? null,
      })),
    };
  });
  const note = typeof x.routineNote === 'string' ? { text: x.routineNote, lines: null } : renderedRoutineNote(plan, session, x, R);
  return {
    desired: {
      title: typeof x.title === 'string' ? x.title : session.title,
      folderId: x.folderId !== undefined ? x.folderId : (plan.hevy?.folderId ?? null),
      routineNote: note.text,
      exercises,
    },
    trackKeys,
    routineNoteLines: Array.isArray(note.lines) ? [...note.lines] : null,
  };
}

/**
 * The retire write of a session [PRO 2.18]: the routine as last pushed (its baseline: exercises, sets, notes), titled
 * `RETIRED - <title>`, in the same folder, with the retirement note; built from the head's prescription when no
 * baseline was kept.
 * @param {object} head
 * @param {string} sessionKey
 * @param {string} title the retired title
 * @param {{R?: object, rules?: object, db?: object, resolution?: object, current?: Record<string, object>}} x
 * @returns {{desired: object, trackKeys: (string | null)[]}}
 * @throws {TypeError} without a baseline, for an unmanaged slot whose current form `x.current` does not give
 */
export function retiredRoutine(head, sessionKey, title, x = {}) {
  const baseline = head?.runtime?.pushed?.[sessionKey]?.baseline ?? null;
  if (isObject(baseline) && Array.isArray(baseline.exercises)) {
    return {
      desired: {
        title,
        folderId: baseline.folderId ?? head.hevy?.folderId ?? null,
        routineNote: RETIRE_NOTE,
        exercises: baseline.exercises.map((e) => ({
          templateId: e.templateId,
          supersetId: e.supersetId ?? null,
          restSeconds: e.restSeconds ?? null,
          note: e.note ?? null,
          sets: listOf(e.sets).map((s) => ({ ...s })),
        })),
      },
      trackKeys: baseline.exercises.map((e) => e.trackKey ?? null),
    };
  }
  return desiredRoutine(head, sessionKey, { ...x, title, routineNote: RETIRE_NOTE, notes: {} });
}

// ---------------------------------------------------------------------------------------------------------------
// The run folder

/**
 * Stages a preview's run (DESIGN.md section 3 `runs/<run-id>/`, 4.17, 5.2): builds every request the confirmed apply
 * will send (full bodies; a build's routine POSTs carry the folder id as a fill from the folder POST), records the
 * pre-write state of every routine a PUT targets, the note lines each written routine will store, the staged plan,
 * the user-owned note labels and the account facts the apply re-validates with, writes `preview.json` and returns
 * the token over that content (none while questions are open or when there is nothing to apply).
 * @param {{plans: string}} paths
 * @param {object} x
 * @param {string} x.planId
 * @param {string} x.runId
 * @param {string} x.createdAt the preview's instant (ISO), the start of the 24-hour validity
 * @param {'build' | 'recalc' | 'rollback' | 'rebuild'} x.source
 * @param {'create' | 'replace' | 'prescription' | 'state' | 'none'} x.kind
 * @param {'hevy' | 'local-only'} [x.mode] default: the staged plan's `hevy.mode`
 * @param {object | null} x.head the head plan (null before the first version)
 * @param {object} x.staged the next plan file, validated and stamped (`validation`), carrying the head's `hevy`
 * @param {object} x.rules the Rules object
 * @param {Record<string, SessionNotes>} [x.sessions] the note step's output per session key
 * @param {Record<string, object>} [x.reads] per routine id, the routine as the preview read it (Hevy's object or an
 *   NRoutine): every PUT target needs one
 * @param {string[]} [x.deleted] routine ids the preview found deleted
 * @param {string[]} [x.changed] sessions whose payload differs from Hevy's routine though their prescription did not
 * @param {WritePlanEntry[]} [x.entries] the write plan (default: `planWrites`)
 * @param {object} [x.db] the Database (two-implement entries, custom template bodies)
 * @param {object} [x.taxonomy] for custom template bodies and rendering a routine note
 * @param {object} [x.resolution] the catalog resolution (custom templates)
 * @param {object | null} [x.phrasebook]
 * @param {Record<string, Record<string, string[]>>} [x.userOwned] per session and slot, `userOwnedLabels`
 * @param {{isPro: boolean} | null} [x.account]
 * @param {number | null} [x.retiredCount] other routines already in the account (C20)
 * @param {boolean} [x.refreshNotes]
 * @param {{choice: 'same-name', folderIds: number[]} | null} [x.folderClash] the "Use same name" answer to the
 *   `name-clash` question (DESIGN.md 5.2 `plan-preview --folder-clash same-name`, 8.15): the ids of the clashing
 *   folders the user accepted, recorded in the run (sorted, without repeats) so the token covers that choice
 * @param {object[]} [x.questions] open questions: the run gets no token
 * @returns {{preview: object, token: string | null, file: string}}
 * @throws {import('../util/errors.mjs').EngineError} JOURNAL_OPEN (an apply is open: nothing is staged)
 * @throws {TypeError} for inputs of the wrong shape (an engine bug)
 */
export function stageRun(paths, x) {
  if (!isObject(x)) throw new TypeError('stageRun needs its input');
  const { planId, runId } = x;
  const dir = runDirOf(paths, planId, runId);
  if (!Number.isFinite(parseInstant(x.createdAt))) throw new TypeError('stageRun needs createdAt, the preview instant');
  if (!RUN_SOURCES.has(x.source)) throw new TypeError(`stageRun: source ${String(x.source)} is not build, recalc, rollback or rebuild`);
  if (!RUN_KINDS.has(x.kind)) throw new TypeError(`stageRun: kind ${String(x.kind)} is not create, replace, prescription, state or none`);
  const staged = x.staged;
  const head = x.head ?? null;
  checkStaged(planId, head, staged);
  const folderClash = folderClashOf(x.folderClash);
  const open = readJournal(paths, planId);
  if (open !== null) journalOpen(planId, open, runId);
  const R = rulesOf(x);
  const mode = x.mode ?? staged.hevy?.mode ?? 'hevy';
  const entries = Array.isArray(x.entries)
    ? structuredClone(x.entries)
    : planWrites(head, staged, x.deleted ?? [], { mode, rules: R, changed: x.changed, resolution: x.resolution, isPro: x.account?.isPro });
  const requests = entries.map((entry) => requestFor(entry, { ...x, R, head, staged, entries }));
  const manual = mode === 'local-only' ? manualRecords(staged, { ...x, R }) : null;
  const questions = Array.isArray(x.questions) ? structuredClone(x.questions) : [];
  const preview = {
    schema: PREVIEW_SCHEMA,
    planId,
    runId,
    createdAt: x.createdAt,
    source: x.source,
    kind: x.kind,
    mode,
    validationMode: x.source === 'recalc' ? 'recalc' : x.source === 'rollback' ? 'rollback' : 'build',
    fromVersion: head ? head.header.version : null,
    headHash: head ? head.header.contentHash : null,
    entries,
    requests,
    manual,
    staged: structuredClone(staged),
    userOwned: isObject(x.userOwned) ? structuredClone(x.userOwned) : {},
    account: isObject(x.account) ? { isPro: x.account.isPro === true } : null,
    retiredCount: Number.isInteger(x.retiredCount) ? x.retiredCount : null,
    refreshNotes: x.refreshNotes === true,
    folderClash,
    questions,
    token: null,
  };
  const token = questions.length > 0 || x.kind === 'none' ? null : previewToken(tokenInputOf(preview));
  preview.token = token;
  writeJsonAtomic(path.join(dir, PREVIEW_FILE), preview);
  return { preview, token, file: planFileLabel(planId, RUNS_DIR, runId, PREVIEW_FILE) };
}

/**
 * The digest line of one request (DESIGN.md 5.2 apply dry run): method, path with the id, title, the counts of
 * exercises and sets, and the body's content hash.
 * @param {{method: string, path: string, routineId?: string | null, title?: string, body: object}} request
 * @returns {{method: string, path: string, title: string | null, exercises: number, sets: number,
 *   payloadSha256: string}}
 */
export function requestDigest(request) {
  const exercises = listOf(request?.body?.routine?.exercises);
  return {
    method: request.method,
    path: requestPath(request),
    title: request.title ?? null,
    exercises: exercises.length,
    sets: exercises.reduce((n, e) => n + listOf(e?.sets).length, 0),
    payloadSha256: contentHash(request.body ?? null),
  };
}

/**
 * The request path with the routine id in place (`/v1/routines/r-a`).
 * @param {{path: string, routineId?: string | null}} request
 * @returns {string}
 */
export function requestPath(request) {
  return typeof request?.routineId === 'string' ? String(request.path).replace('{id}', request.routineId) : String(request?.path);
}

function requestFor(entry, x) {
  const { R, head, staged } = x;
  if (entry.kind === 'template') {
    const dbEntry = entryOf(x.db, entry.entryId);
    if (dbEntry === null || !isObject(x.taxonomy)) throw new TypeError(`stageRun: the custom template of ${entry.entryId} needs the database entry and the taxonomy`);
    const body = buildCustomTemplateBody(dbEntry, x.taxonomy);
    return request(ENDPOINT.template, { body, title: body.exercise.title, entryId: entry.entryId });
  }
  if (entry.kind === 'folder') {
    const body = buildFolderBody(entry.title ?? folderTitleOf(staged, staged.hevy ?? {}));
    return request(ENDPOINT.folder, { body, title: body.routine_folder.title });
  }
  if (entry.kind === 'retire') {
    const current = x.sessions?.[entry.session]?.current;
    const { desired, trackKeys } = retiredRoutine(head, entry.session, entry.title, { R, db: x.db, resolution: x.resolution, ...(isObject(current) ? { current } : {}) });
    const pushed = head?.runtime?.pushed?.[entry.session] ?? {};
    return routineRequest(ENDPOINT.put, entry, desired, trackKeys, x, {
      routineNote: RETIRE_NOTE,
      routineNoteLines: [RETIRE_NOTE],
      generatedLines: structuredClone(pushed.generatedLines ?? {}),
      generatedInputs: structuredClone(pushed.generatedInputs ?? {}),
    });
  }
  const notes = isObject(x.sessions?.[entry.session]) ? x.sessions[entry.session] : {};
  const fills = {};
  let folderId = notes.folderId !== undefined ? notes.folderId : (staged.hevy?.folderId ?? null);
  if (!Number.isFinite(folderId)) {
    folderId = null;
    if (x.entries.some((e) => e.kind === 'folder')) fills.folder = true;
  }
  const pending = new Set(x.entries.filter((e) => e.kind === 'template').map((e) => e.entryId));
  const { desired, trackKeys, routineNoteLines } = desiredRoutine(staged, entry.session, {
    ...notes,
    R,
    db: x.db,
    taxonomy: x.taxonomy,
    phrasebook: x.phrasebook,
    folderId,
    pendingTemplates: [...pending],
    resolution: x.resolution,
  });
  const session = sessionOf(staged, entry.session);
  const byIndex = {};
  listOf(session?.slots).forEach((slot, i) => {
    if (slot.managed !== false && pending.has(slot.entryId)) byIndex[String(i)] = slot.entryId;
  });
  if (Object.keys(byIndex).length > 0) fills.templates = byIndex;
  desired.exercises.forEach((exercise, i) => {
    if (isTemplatePlaceholder(exercise.templateId) && !Object.hasOwn(byIndex, String(i))) {
      throw new TypeError(`stageRun: exercise ${i} of session ${entry.session} is a custom exercise that neither exists in Hevy nor is created by this apply`);
    }
  });
  const lines = Array.isArray(notes.routineNoteLines) ? [...notes.routineNoteLines] : (routineNoteLines ?? desired.routineNote.split('\n'));
  return routineRequest(entry.op === 'POST' ? ENDPOINT.create : ENDPOINT.put, entry, desired, trackKeys, x, {
    routineNote: desired.routineNote,
    routineNoteLines: lines,
    generatedLines: structuredClone(isObject(notes.generatedLines) ? notes.generatedLines : {}),
    generatedInputs: structuredClone(isObject(notes.generatedInputs) ? notes.generatedInputs : {}),
  }, Object.keys(fills).length > 0 ? fills : null);
}

function routineRequest(endpoint, entry, desired, trackKeys, x, pushed, fill = null) {
  const body = buildRoutineBody(desired, endpoint.method === 'POST' ? 'post' : 'put');
  const out = request(endpoint, { body, title: desired.title, trackKeys, pushed, fill, routineId: entry.routineId ?? null });
  if (endpoint.method === 'PUT') {
    const read = x.reads?.[entry.routineId];
    if (!isObject(read)) throw new TypeError(`stageRun: the PUT of routine ${entry.routineId} needs the preview's read of it (x.reads)`);
    const canon = isObject(read.note) && Array.isArray(read.exercises) ? read : canonRoutine(read);
    out.preUpdatedAt = canon.updatedAt ?? null;
    out.preHash = routineHash(canon);
  }
  return out;
}

function request(endpoint, parts) {
  return {
    method: endpoint.method,
    path: endpoint.path,
    routineId: parts.routineId ?? null,
    entryId: parts.entryId ?? null,
    title: parts.title ?? null,
    body: parts.body,
    fill: parts.fill ?? null,
    trackKeys: parts.trackKeys ?? [],
    preUpdatedAt: null,
    preHash: null,
    pushed: parts.pushed ?? null,
  };
}

function manualRecords(staged, x) {
  const out = {};
  for (const s of activeSessions(staged)) {
    const notes = isObject(x.sessions?.[s.key]) ? x.sessions[s.key] : {};
    const { desired, trackKeys, routineNoteLines } = desiredRoutine(staged, s.key, { ...notes, R: x.R, db: x.db, taxonomy: x.taxonomy, phrasebook: x.phrasebook, folderId: null, resolution: x.resolution });
    out[s.key] = {
      title: desired.title,
      body: buildRoutineBody(desired, 'post'),
      trackKeys,
      pushed: {
        routineNote: desired.routineNote,
        routineNoteLines: Array.isArray(notes.routineNoteLines) ? [...notes.routineNoteLines] : (routineNoteLines ?? desired.routineNote.split('\n')),
        generatedLines: structuredClone(isObject(notes.generatedLines) ? notes.generatedLines : {}),
        generatedInputs: structuredClone(isObject(notes.generatedInputs) ? notes.generatedInputs : {}),
      },
    };
  }
  return out;
}

function folderClashOf(value) {
  if (value === undefined || value === null) return null;
  const ids = value?.folderIds;
  if (!isObject(value) || value.choice !== SAME_NAME || !Array.isArray(ids) || ids.length === 0 || !ids.every((id) => Number.isSafeInteger(id))) {
    throw new TypeError(`stageRun: folderClash is {choice: "${SAME_NAME}", folderIds: [folder ids]}, the answer to the name-clash question`);
  }
  return { choice: SAME_NAME, folderIds: [...new Set(ids)].sort((a, b) => a - b) };
}

function checkStaged(planId, head, staged) {
  if (!isObject(staged) || !isObject(staged.header) || !isObject(staged.prescription)) throw new TypeError('stageRun needs the staged plan');
  if (staged.planId !== planId) throw new TypeError(`stageRun: the staged plan is ${String(staged.planId)}, not ${planId}`);
  const expected = head ? head.header.version + 1 : 1;
  if (staged.header.version !== expected) throw new TypeError(`stageRun: the staged plan is version ${String(staged.header.version)}, not ${expected}`);
  if ((staged.header.parentHash ?? null) !== (head ? head.header.contentHash : null)) throw new TypeError('stageRun: the staged plan does not follow the head');
  if (staged.header.contentHash !== contentHash(staged.prescription)) throw new TypeError("stageRun: the staged plan's contentHash is not its prescription's");
}

// ---------------------------------------------------------------------------------------------------------------
// Helpers

function rendered(plan, track, overlays, R, entry, lenient) {
  if (R !== null) {
    try {
      const bodyweightC = bodyweightOf(plan, track, R);
      return renderTrack(track, overlays ?? {}, R, { entry: entry ?? null, bodyweightC });
    } catch (error) {
      if (!lenient || (!(error instanceof TypeError) && error?.name !== 'EngineError')) throw error;
    }
  }
  const rx = track.rx;
  return {
    load: rx.load ?? null,
    sets: rx.sets,
    repRange: Array.isArray(rx.repRange) ? [...rx.repRange] : null,
    target: rx.target ?? null,
    effort: isObject(rx.effort) ? { ...rx.effort } : null,
    topSet: isObject(rx.topSet) ? { repRange: [...rx.topSet.repRange], target: rx.topSet.target } : null,
    backoff: isObject(rx.backoff) ? { ...rx.backoff, repRange: [...rx.backoff.repRange] } : null,
    durationSec: Number.isInteger(rx.durationSec) ? rx.durationSec : null,
    distanceM: Number.isInteger(rx.distanceM) ? rx.distanceM : null,
    overlays: Object.entries(overlays ?? {})
      .filter(([, o]) => o?.scope === 'plan' || listOf(o?.scope?.tracks).includes(track.trackId))
      .map(([id]) => id)
      .sort(),
  };
}

function bodyweightOf(plan, track, R) {
  const kg = plan?.profile?.bodyweight?.kg;
  if (typeof kg !== 'number' || !Number.isFinite(kg)) return null;
  return kgToC(kg, track.unit === 'lb' ? 'lb' : 'kg', R);
}

function rampLoads(warmups, load, grid) {
  if (load === null || !isObject(grid)) return warmups.map((w) => ({ reps: w?.reps, loadPct: w?.loadPct, load: null }));
  const lowest = grid.kind === 'list' ? listOf(grid.loads)[0] : grid.base;
  const out = [];
  for (const w of warmups) {
    const pct = typeof w?.loadPct === 'number' ? w.loadPct : 0;
    const c = Math.min(floorG(grid, (load * pct) / PERCENT) ?? lowest, load);
    if (c >= load) continue;
    if (out.length > 0 && out[out.length - 1].load === c) continue;
    out.push({ reps: w.reps, loadPct: w.loadPct, load: c });
  }
  return out;
}

function templateIdOf(plan, slot, pending, resolution) {
  const entryId = typeof slot.entryId === 'string' ? slot.entryId : null;
  const placeholder = entryId === null ? null : `${CUSTOM_TEMPLATE_PREFIX}${entryId}`;
  if (entryId !== null && pending.has(entryId)) return placeholder;
  if (typeof slot.templateId === 'string' && slot.templateId !== '' && !isTemplatePlaceholder(slot.templateId)) return slot.templateId;
  if (entryId === null) return slot.templateId ?? null;
  const made = plan.hevy?.customTemplates?.[entryId];
  if (typeof made === 'string' && made !== '') return made;
  const resolved = resolution?.entries?.[entryId];
  if (AVAILABLE.has(resolved?.status) && typeof resolved.templateId === 'string' && resolved.templateId !== '') return resolved.templateId;
  return placeholder;
}

/**
 * Whether a template id is the stand-in of a custom exercise Hevy has not created yet (`CUSTOM_TEMPLATE_PREFIX`).
 * @param {any} id
 * @returns {boolean}
 */
export function isTemplatePlaceholder(id) {
  return typeof id === 'string' && id.startsWith(CUSTOM_TEMPLATE_PREFIX);
}

function noteFor(x, slot, baseline) {
  if (isObject(x.notes) && Object.hasOwn(x.notes, slot.key)) return x.notes[slot.key] ?? null;
  const kept = listOf(baseline?.exercises).find((e) => e?.trackKey === slot.key);
  return kept?.note ?? null;
}

function renderedRoutineNote(plan, session, x, R) {
  const fullBodyPlan = activeSessions(plan).length > 0 && activeSessions(plan).every((s) => s.kind === 'FB');
  return renderRoutineNote(session, {
    planName: plan.name ?? plan.profile?.planName,
    noteVersion: plan.header?.noteVersion,
    fullBodyPlan,
    warmupSets: plan.profile?.warmupSets === true,
    phrasebook: x.phrasebook ?? null,
    R,
    profile: plan.profile,
    taxonomy: x.taxonomy,
  });
}

function retirePrefix(R) {
  if (R !== null) {
    try {
      const value = R.get('versions.retirePrefix');
      if (typeof value === 'string' && value !== '') return value;
    } catch {
      // A rules object without the key keeps the documented default.
    }
  }
  return DEFAULT_RETIRE_PREFIX;
}

function retiredTitle(prefix, title) {
  const t = typeof title === 'string' ? title : '';
  return t.startsWith(prefix) ? t : `${prefix}${t}`;
}

function lastTitle(head, session) {
  const pushed = head?.runtime?.pushed?.[session.key]?.baseline?.title;
  return typeof pushed === 'string' && pushed !== '' ? pushed : session.title;
}

function folderTitleOf(plan, hevy) {
  return typeof hevy?.folderTitle === 'string' && hevy.folderTitle !== '' ? hevy.folderTitle : plan.name;
}

function rulesOf(x) {
  const R = x?.R ?? x?.rules ?? null;
  return isObject(R) && typeof R.get === 'function' ? R : null;
}

function entryOf(db, entryId) {
  if (typeof entryId !== 'string' || !isObject(db)) return null;
  if (db.entries instanceof Map) return db.entries.get(entryId) ?? null;
  if (Array.isArray(db.entries)) return db.entries.find((e) => e?.id === entryId) ?? null;
  return null;
}

function activeSessions(plan) {
  return listOf(plan?.prescription?.sessions).filter((s) => isObject(s) && s.status !== 'retired');
}

function sessionOf(plan, key) {
  return listOf(plan?.prescription?.sessions).find((s) => isObject(s) && s.key === key) ?? null;
}

function wholeOr(value, fallback) {
  return Number.isInteger(value) && value >= 0 ? value : fallback;
}

function listOf(value) {
  return Array.isArray(value) ? value : [];
}

function compare(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
