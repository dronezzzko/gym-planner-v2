import path from 'node:path';
import { canonRoutine } from '../sync/canonical.mjs';
import { buildCustomTemplateBody, buildFolderBody, buildRoutineBody } from '../hevy/payload.mjs';
import { cToKg, floorG, kgToC } from '../load/grid.mjs';
import { normText } from '../notes/merge.mjs';
import { personalMarkers } from '../notes/phrasebook.mjs';
import { renderRetiredNote, renderRoutineNote } from '../notes/render.mjs';
import { renderTrack } from '../progress/overlays.mjs';
import { canonicalJson, contentHash } from '../util/canonical.mjs';
import { EngineError } from '../util/errors.mjs';
import { readJson, writeJsonAtomic } from '../util/fsx.mjs';
import { parseInstant } from '../util/time.mjs';
import { previewToken, tokenInputOf } from '../guard/token.mjs';
import { journalOpen, readJournal, routineHash } from './journal.mjs';
import { PHRASEBOOK_FILE, PREVIEW_FILE, planFileLabel, runDirOf, RUNS_DIR } from './versions.mjs';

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

/**
 * The routine note of a retired routine in English [PRO 2.18], the text of the phrase `routine.retired`; a plan in
 * another language renders it through its phrasebook (`renderRetiredNote`, DESIGN.md 10.4).
 */
export const RETIRE_NOTE = 'Retired by recalculate-plan. Delete this routine in the Hevy app.';
export const PREVIEW_SCHEMA = 'preview/1';
/**
 * The template id a slot of a consented custom exercise carries while Hevy has no template for it: `custom:<entryId>`
 * (H-EX-6). A routine body holds it only together with a fill that the apply replaces by the id of the template it
 * creates first; once created, the commit puts the id in every slot and track that held the placeholder and in
 * `hevy.customTemplates`, and every later payload uses it.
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
const PLAN_FOLDER = 'plan';
const MY_ROUTINES = 'my-routines';
const NEW_FOLDER = 'new-folder';
const RECREATE_FOLDERS = new Set([PLAN_FOLDER, MY_ROUTINES, NEW_FOLDER]);
const ROUTINE_STATUSES = new Set(['resolved', 'skipped', 'recreate', 'retired']);
const STOP_LABEL = 'STOP';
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
 * 4.14, 7.5 step 7). The candidate carries the head's `hevy` record (Hevy ids change only when an apply records them).
 * Order: consented custom templates and the plan folder when a routine must be created without one (or a recreation's
 * answer asks for a new folder), then content, label, un-retire and reuse PUTs in session order, then routine POSTs
 * (permanent, consented in the preview), then retire PUTs last. A session bound to an active routine gets a PUT when
 * its rendered session differs from the head's (`content`) or, in a `prescription` version that changes
 * `header.noteVersion`, for the routine note's version label (`label`); `ctx.changed` adds sessions whose payload the
 * preview found different from Hevy's routine (a note refresh). A session without one takes its own retired routine
 * (`unretire`), else a routine leaving the plan in this apply, else a retired routine of this plan, most recently
 * retired first (`reuse`), else a POST (`create`). A session in `ctx.held` (C14's `NOTE_AT_CAP` holds its routine back)
 * or whose routine the rebase skipped (`ctx.routines` status `skipped`: an unanswered question writes nothing for the
 * routine it touches, [SYN 2.3.10]) gets no entry, whatever its rendering. A `recreate` routine is never written to:
 * its session takes an un-retire, a reuse or a POST in the folder its answer chose (`plan`, the plan folder;
 * `my-routines`, Hevy's default folder; `new-folder`, a folder POST first), and the entry carries that choice as
 * `folder` when it is not the plan folder. A routine leaves the plan when the candidate drops its head session, and also
 * when the head still binds it as active to a session the candidate does not have (an earlier apply's retire or reuse of
 * it ended `failed` or `changed-during-run`): it is reused as above, else retired (`RETIRED - <title>`). A routine in
 * `deleted` is never written. Custom templates are created only for a slot of a
 * routine written here whose entry the profile consents to (`consents.customExercises`) and whose resolution is
 * `unavailable` with reason `not_found`, until `hevy.customTemplates` holds it (H-EX-6, DESIGN.md section 9 C1). In
 * local-only mode nothing is written. Pure.
 * @param {object | null} head the head plan, or null before the first version
 * @param {object} candidate the next plan
 * @param {string[]} deleted routine ids a fresh read reports deleted
 * @param {{isPro?: boolean, mode?: 'hevy' | 'local-only', held?: string[], routines?: object[], rules?: object,
 *   changed?: string[], resolution?: object}} ctx `rules` renders the tracks (without it the stored prescriptions are
 *   compared) and gives `versions.retirePrefix`; `routines` is the rebase's `Rebased.routines` (DESIGN.md 4.13);
 *   `resolution` serves the custom-template POSTs (H-EX-6)
 * @returns {WritePlanEntry[]}
 * @throws {TypeError} without the candidate plan, or for `held` or `routines` of the wrong shape
 */
export function planWrites(head, candidate, deleted, ctx = {}) {
  if (!isObject(candidate) || !isObject(candidate.prescription)) throw new TypeError('planWrites needs the candidate plan');
  const options = isObject(ctx) ? ctx : {};
  const mode = options.mode ?? candidate.hevy?.mode ?? 'hevy';
  if (mode === 'local-only') return [];
  const R = rulesOf(options);
  const routines = routinesOf(options.routines);
  const unwritten = new Set([...sessionKeysOf(options.held, 'held'), ...routines.filter((r) => r.status === 'skipped').map((r) => r.session)]);
  const recreated = new Map(routines.filter((r) => r.status === 'recreate').map((r) => [r.session, RECREATE_FOLDERS.has(r.folder) ? r.folder : PLAN_FOLDER]));
  const gone = new Set([
    ...(Array.isArray(deleted) ? deleted : []).filter((id) => typeof id === 'string'),
    ...routines.filter((r) => r.status === 'recreate' && typeof r.routineId === 'string').map((r) => r.routineId),
  ]);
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
  const leavingKeys = leavingSessionKeys(head, bindings, candKeys);
  const taken = new Set(candSessions.map((s) => activeRoutine(s.key)).filter((id) => id !== null));
  const leaving = leavingKeys.map((key) => activeRoutine(key)).filter((id) => id !== null && !taken.has(id));
  const retiredPool = Object.entries(retired)
    .filter(([id]) => usable(id))
    .map(([routineId, r]) => ({ routineId, formerKey: r?.formerKey ?? null, retiredIn: Number.isInteger(r?.retiredIn) ? r.retiredIn : 0 }))
    .sort((a, b) => b.retiredIn - a.retiredIn || compare(a.routineId, b.routineId));

  const puts = [];
  const posts = [];
  for (const s of candSessions) {
    if (unwritten.has(s.key)) continue;
    const choice = recreated.get(s.key) ?? PLAN_FOLDER;
    const where = choice === PLAN_FOLDER ? {} : { folder: choice };
    const bound = activeRoutine(s.key);
    if (bound !== null) {
      const kind = putKind(head, candidate, s, R, changed);
      if (kind !== null) puts.push({ op: 'PUT', kind, session: s.key, routineId: bound });
      continue;
    }
    const own = retiredPool.find((r) => r.formerKey === s.key && !taken.has(r.routineId));
    if (own) {
      taken.add(own.routineId);
      puts.push({ op: 'PUT', kind: 'unretire', session: s.key, routineId: own.routineId, ...where });
      continue;
    }
    const reused = leaving.find((id) => !taken.has(id)) ?? retiredPool.find((r) => !taken.has(r.routineId))?.routineId ?? null;
    if (reused !== null) {
      taken.add(reused);
      puts.push({ op: 'PUT', kind: 'reuse', session: s.key, routineId: reused, ...where });
      continue;
    }
    posts.push({ op: 'POST', kind: 'create', session: s.key, consent: true, ...where });
  }
  const retires = [];
  const prefix = retirePrefix(R);
  for (const key of leavingKeys) {
    const id = activeRoutine(key);
    const title = lastTitle(head, key);
    if (id === null || taken.has(id) || title === null) continue;
    taken.add(id);
    retires.push({ op: 'PUT', kind: 'retire', session: key, routineId: id, title: retiredTitle(prefix, title) });
  }
  const written = new Set([...puts, ...posts].map((e) => e.session));
  const templates = templateEntries(candidate, hevy, options.resolution, written);
  const newFolder = [...puts, ...posts].some((e) => e.folder === NEW_FOLDER);
  const planFolderPost = posts.some((e) => e.folder === undefined);
  const folder = newFolder || (planFolderPost && !Number.isFinite(hevy.folderId)) ? [{ op: 'POST', kind: 'folder', title: folderTitleOf(candidate, hevy) }] : [];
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

function templateEntries(candidate, hevy, resolution, written) {
  const consents = new Set(listOf(candidate.profile?.consents?.customExercises));
  if (consents.size === 0 || !isObject(resolution?.entries)) return [];
  const made = isObject(hevy.customTemplates) ? hevy.customTemplates : {};
  const out = [];
  for (const s of activeSessions(candidate)) {
    if (!written.has(s.key)) continue;
    for (const slot of listOf(s.slots)) {
      const id = slot.entryId;
      if (slot.managed === false || typeof id !== 'string' || !consents.has(id) || Object.hasOwn(made, id) || out.some((e) => e.entryId === id)) continue;
      const res = resolution.entries[id];
      if (res?.status !== 'unavailable' || res.reason !== 'not_found') continue;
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
 * copied unchanged from Hevy's current routine (`x.current`), never rebuilt from the plan, except that our intact STOP
 * line (a line equal to one the session's `runtime.pushed` stores) leaves its note, so the routine carries the line
 * once, on the managed note `placeStopLine` names (DESIGN.md 10.5, C26; [SYN 2.5] step 4). A managed slot's template
 * is its own id; a consented custom exercise (`custom:<entryId>`, or no id) takes the template the plan created
 * (`hevy.customTemplates`), else the one the catalog resolution gives, and keeps the placeholder while its template
 * is created in this apply (`x.pendingTemplates`). Loads become `weight_kg` with `cToKg` (pounds unrounded, 8.4). A
 * routine note rendered here (no `x.routineNote`) is the one C14 checks: the profile's plan name, the current
 * profile's markers (`x.markers`, else built with the database as C14 builds them) and the phrasebook as given, its
 * `dropped` set included (DESIGN.md 4.18 `renderRoutineNote`).
 * @param {object} plan
 * @param {string} sessionKey
 * @param {SessionNotes & {R?: object, rules?: object, db?: object, taxonomy?: object, phrasebook?: object | null,
 *   markers?: object, folderId?: number | null, title?: string, pendingTemplates?: string[], resolution?: object}} x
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
  const stopLines = storedStopLines(plan.runtime?.pushed?.[sessionKey]);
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
        note: withoutStopLine(current.note ?? null, stopLines),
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
 * `RETIRED - <title>`, in the same folder, with the retirement note in the plan's language (the phrase
 * `routine.retired` through `x.phrasebook`, English as 10.4's fallback); built from the head's prescription when no
 * baseline was kept.
 * @param {object} head
 * @param {string} sessionKey
 * @param {string} title the retired title
 * @param {{R?: object, rules?: object, db?: object, resolution?: object, phrasebook?: object | null,
 *   current?: Record<string, object>}} x
 * @returns {{desired: object, trackKeys: (string | null)[]}}
 * @throws {TypeError} without a baseline, for an unmanaged slot whose current form `x.current` does not give
 */
export function retiredRoutine(head, sessionKey, title, x = {}) {
  const baseline = head?.runtime?.pushed?.[sessionKey]?.baseline ?? null;
  const routineNote = retiredNoteOf(x);
  if (isObject(baseline) && Array.isArray(baseline.exercises)) {
    return {
      desired: {
        title,
        folderId: baseline.folderId ?? head.hevy?.folderId ?? null,
        routineNote,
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
  return desiredRoutine(head, sessionKey, { ...x, title, routineNote, notes: {} });
}

function retiredNoteOf(x) {
  const R = rulesOf(x);
  return R === null ? RETIRE_NOTE : renderRetiredNote({ phrasebook: isObject(x?.phrasebook) ? x.phrasebook : null, R });
}

// ---------------------------------------------------------------------------------------------------------------
// The run folder

/**
 * Stages a preview's run (DESIGN.md section 3 `runs/<run-id>/`, 4.14, 4.17 `RunFolder`, 5.2), also while questions
 * are open: builds every request the confirmed apply will send (full bodies; a routine POST into a folder this apply
 * creates carries the folder id as a fill from the folder POST, and a custom exercise created in the same apply the
 * placeholder `custom:<entryId>` with a fill from its template POST), records the pre-write state of every routine a
 * PUT targets, the note lines each written routine will store, the staged plan (a routine `NOTE_AT_CAP` holds back in
 * its committed form, [SYN 2.7]), the routines held back (`held`) and the rebase's status of each routine
 * (`routines`) for the next preview, `apply`'s re-validation and the commit, the baseline and this run's note lines
 * of every resolved routine the run does not write (`acknowledged`, [SYN 2.7]), each managed note's `userOwned` and
 * `written` measure, a build's per-slot week-one note instructions (`draftLoads`, 4.12), the account facts the apply
 * re-validates with and the content hash of the phrasebook the preview keeps in the run folder (`phrasebookHash`,
 * `readRunPhrasebook`; the preview writes that file first); writes `preview.json` and returns the token over that
 * content (none while questions are open or when there is nothing to apply). Every recorded field is covered by the
 * token.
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
 * @param {string[]} [x.held] the sessions whose routine C14's `NOTE_AT_CAP` held back in the preview's first
 *   validation: they get no write entry, and every later validation of the run takes them from here (4.12)
 * @param {object[]} [x.routines] the rebase's `Rebased.routines` (4.13; recalculation only): `skipped` routines get no
 *   write entry, a `recreate` its folder choice, and a `resolved` routine with no entry commits its `acknowledge`
 * @param {string[]} [x.adoptedSlots] the rebase's `adoptedSlots`, which the commit's `withholdDecisions` passes to the
 *   re-fit so a value adopted from the app this run is left alone
 * @param {WritePlanEntry[]} [x.entries] the write plan (default: `planWrites`)
 * @param {object} [x.db] the Database (two-implement entries, custom template bodies, the routine note's markers)
 * @param {object} [x.taxonomy] for custom template bodies and rendering a routine note
 * @param {object} [x.resolution] the catalog resolution (custom templates)
 * @param {object | null} [x.phrasebook] the plan's phrasebook as the note step uses it, its `dropped` set included
 * @param {object} [x.markers] the current profile's markers C14 checks the plan name with (`personalMarkers`)
 * @param {Record<string, Record<string, string[]>>} [x.userOwned] per session and slot, `userOwnedLabels`
 * @param {Record<string, Record<string, object>> | Map<string, Map<string, object>>} [x.written] per session and
 *   slot, the merge's `NoteWritten` (4.18 `noteWritten`); absent at a build that creates its routines
 * @param {{slot: string, instruction: object | null}[]} [x.draftLoads] a build's `draft.loads`, recorded as given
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
  const held = sessionKeysOf(x.held, 'held');
  const routines = routinesOf(x.routines);
  const written = writtenRecordOf(x.written);
  const draftLoads = draftLoadsOf(x.draftLoads);
  const adoptedSlots = slotKeysOf(x.adoptedSlots);
  const open = readJournal(paths, planId);
  if (open !== null) journalOpen(planId, open, runId);
  const R = rulesOf(x);
  const mode = x.mode ?? staged.hevy?.mode ?? 'hevy';
  const entries = Array.isArray(x.entries)
    ? structuredClone(x.entries)
    : planWrites(head, staged, x.deleted ?? [], { mode, rules: R, changed: x.changed, resolution: x.resolution, isPro: x.account?.isPro, held, routines });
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
    held,
    routines,
    acknowledged: mode === 'local-only' ? {} : acknowledgedOf(staged, routines, held, entries, x.sessions),
    adoptedSlots,
    userOwned: isObject(x.userOwned) ? structuredClone(x.userOwned) : {},
    written,
    draftLoads,
    account: isObject(x.account) ? { isPro: x.account.isPro === true } : null,
    retiredCount: Number.isInteger(x.retiredCount) ? x.retiredCount : null,
    refreshNotes: x.refreshNotes === true,
    folderClash,
    phrasebookHash: readRunPhrasebook(paths, planId, runId).hash,
    questions,
    token: null,
  };
  const token = questions.length > 0 || x.kind === 'none' ? null : previewToken(tokenInputOf(preview));
  preview.token = token;
  writeJsonAtomic(path.join(dir, PREVIEW_FILE), preview);
  return { preview, token, file: planFileLabel(planId, RUNS_DIR, runId, PREVIEW_FILE) };
}

/**
 * The phrasebook a preview keeps in its run folder (`runs/<run-id>/phrasebook.json`, DESIGN.md 4.14, 10.4): the one
 * it validated and stamped the staged plan with, none for a plan in English. Every preview writes it before
 * `stageRun`, which records its content hash in preview.json (`phrasebookHash`), so the token covers it; `apply`
 * re-validates with this copy and commits it as the plan's.
 * @param {{plans: string}} paths
 * @param {string} planId
 * @param {string} runId
 * @returns {{phrasebook: any, hash: string | null}} the parsed file and its content hash; both null without a file
 * @throws {import('../util/errors.mjs').EngineError} the reader's INPUT_* codes for a file that cannot be read as JSON
 */
export function readRunPhrasebook(paths, planId, runId) {
  let phrasebook;
  try {
    phrasebook = readJson(path.join(runDirOf(paths, planId, runId), PHRASEBOOK_FILE));
  } catch (error) {
    if (error instanceof EngineError && error.code === 'INPUT_NOT_FOUND') return { phrasebook: null, hash: null };
    throw error;
  }
  return { phrasebook, hash: contentHash(phrasebook ?? null) };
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
    const { desired, trackKeys } = retiredRoutine(head, entry.session, entry.title, {
      R,
      db: x.db,
      resolution: x.resolution,
      phrasebook: x.phrasebook,
      ...(isObject(current) ? { current } : {}),
    });
    const pushed = head?.runtime?.pushed?.[entry.session] ?? {};
    return routineRequest(ENDPOINT.put, entry, desired, trackKeys, x, {
      routineNote: desired.routineNote,
      routineNoteLines: [desired.routineNote],
      generatedLines: structuredClone(pushed.generatedLines ?? {}),
      generatedInputs: structuredClone(pushed.generatedInputs ?? {}),
    });
  }
  const notes = isObject(x.sessions?.[entry.session]) ? x.sessions[entry.session] : {};
  const fills = {};
  const { folderId, fillFolder } = folderOf(entry, notes, staged, x.entries);
  if (fillFolder) fills.folder = true;
  const pending = new Set(x.entries.filter((e) => e.kind === 'template').map((e) => e.entryId));
  const { desired, trackKeys, routineNoteLines } = desiredRoutine(staged, entry.session, {
    ...notes,
    R,
    db: x.db,
    taxonomy: x.taxonomy,
    phrasebook: x.phrasebook,
    ...(isObject(x.markers) ? { markers: x.markers } : {}),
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

// The folder a routine write puts the routine in (DESIGN.md 4.14 `planWrites`, 7.4): Hevy's default folder for a
// recreation answered "Use My Routines" (`folder_id` null); the folder this apply creates, as a fill from its POST, for
// one answered "New plan folder"; the folder of an adopted move (`SessionNotes.folderId`); otherwise the plan folder,
// which is the one this apply creates when it creates one (a build, or a new plan folder).
function folderOf(entry, notes, staged, entries) {
  if (entry.folder === MY_ROUTINES) return { folderId: null, fillFolder: false };
  if (entry.folder === NEW_FOLDER) return { folderId: null, fillFolder: true };
  if (notes.folderId !== undefined) return { folderId: Number.isFinite(notes.folderId) ? notes.folderId : null, fillFolder: false };
  if (entries.some((e) => e.kind === 'folder')) return { folderId: null, fillFolder: true };
  const planFolder = staged.hevy?.folderId;
  return { folderId: Number.isFinite(planFolder) ? planFolder : null, fillFolder: false };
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
    const { desired, trackKeys, routineNoteLines } = desiredRoutine(staged, s.key, {
      ...notes,
      R: x.R,
      db: x.db,
      taxonomy: x.taxonomy,
      phrasebook: x.phrasebook,
      ...(isObject(x.markers) ? { markers: x.markers } : {}),
      folderId: null,
      resolution: x.resolution,
    });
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

// The routine note as C14 renders it (validate.mjs checkRoutineNote): the profile's plan name, the note version label
// (the header's, else 1), the markers C14 builds (the current profile's `personalMarkers` with the phrasebook as given
// to the validator, without the in-memory `dropped` set, and with the database) and the phrasebook with that set; the
// database, taxonomy, profile and resolution give the warm-up line the lifts and the ramp sets per region every session
// estimate counts (D-074, Stage 6 P1L-01 and P4L-01), as they give C14's.
function renderedRoutineNote(plan, session, x, R) {
  const fullBodyPlan = activeSessions(plan).length > 0 && activeSessions(plan).every((s) => s.kind === 'FB');
  const profile = isObject(plan.profile) ? plan.profile : null;
  const phrasebook = isObject(x.phrasebook) ? x.phrasebook : null;
  let markers = isObject(x.markers) ? x.markers : undefined;
  if (markers === undefined && profile !== null && isObject(x.taxonomy)) {
    markers = personalMarkers(profile, x.taxonomy, withoutDropped(phrasebook), isObject(x.db) ? x.db : null);
  }
  const version = plan.header?.noteVersion;
  return renderRoutineNote(session, {
    planName: profile?.planName ?? plan.name,
    noteVersion: Number.isInteger(version) && version >= 1 ? version : 1,
    fullBodyPlan,
    warmupSets: profile?.warmupSets === true,
    phrasebook,
    R,
    ...(markers !== undefined ? { markers } : {}),
    profile,
    taxonomy: x.taxonomy,
    db: x.db,
    resolution: x.resolution,
  });
}

function withoutDropped(phrasebook) {
  if (!isObject(phrasebook) || !Object.hasOwn(phrasebook, 'dropped')) return phrasebook;
  const { dropped: _inMemory, ...stored } = phrasebook;
  return stored;
}

// Our STOP lines as the session's last commit stored them (`generatedLines[<slot>].STOP`, DESIGN.md 10.5).
function storedStopLines(pushed) {
  const out = new Set();
  for (const lines of Object.values(isObject(pushed?.generatedLines) ? pushed.generatedLines : {})) {
    const line = typeof lines?.[STOP_LABEL] === 'string' ? normText(lines[STOP_LABEL]) : null;
    if (line !== null && !line.includes('\n')) out.add(line);
  }
  return out;
}

// An unmanaged exercise's note as Hevy holds it, without our intact STOP line (DESIGN.md 10.5): only a whole line equal
// to a stored one leaves; the user's text stays as it is, and a note without our line is returned unchanged.
function withoutStopLine(note, stopLines) {
  if (typeof note !== 'string' || stopLines.size === 0) return note;
  const text = normText(note);
  if (text === null) return note;
  const lines = text.split('\n');
  const kept = lines.filter((line) => !stopLines.has(line));
  if (kept.length === lines.length) return note;
  return normText(kept.join('\n'));
}

// The rebase's routine statuses (DESIGN.md 4.13 `Rebased.routines`), one per session.
function routinesOf(value) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) throw new TypeError('the routines are Rebased.routines: a list of {session, routineId, status}');
  const out = [];
  const seen = new Set();
  for (const r of value) {
    if (!isObject(r) || typeof r.session !== 'string' || !ROUTINE_STATUSES.has(r.status)) {
      throw new TypeError(`a routine status needs its session and a status of ${[...ROUTINE_STATUSES].join(', ')}`);
    }
    if (seen.has(r.session)) throw new TypeError(`the routines list session ${r.session} twice`);
    seen.add(r.session);
    out.push(structuredClone(r));
  }
  return out;
}

function sessionKeysOf(value, what) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || !value.every((key) => typeof key === 'string' && key !== '')) throw new TypeError(`${what} is a list of session keys`);
  return [...new Set(value)].sort(compare);
}

function slotKeysOf(value) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || !value.every((key) => typeof key === 'string' && key !== '')) throw new TypeError('adoptedSlots is a list of slot keys');
  return [...new Set(value)].sort(compare);
}

// The merge's NoteWritten per session and slot (DESIGN.md 4.18), as a JSON record; null when the preview gives none.
function writtenRecordOf(value) {
  if (value === undefined || value === null) return null;
  const level = (v) => (v instanceof Map ? Object.fromEntries(v) : v);
  const sessions = level(value);
  if (!isObject(sessions)) throw new TypeError('written maps each session key to the NoteWritten of its managed notes');
  const out = {};
  for (const [session, slots] of Object.entries(sessions)) {
    const bySlot = level(slots);
    if (!isObject(bySlot)) throw new TypeError(`written.${session} maps each slot key to a NoteWritten`);
    out[session] = structuredClone(bySlot);
  }
  return out;
}

// A build's `draft.loads` as the preview validated the DraftPlan with them, so `apply` passes back the same list.
function draftLoadsOf(value) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value) || !value.every(isObject)) throw new TypeError('draftLoads is the draft.loads list of a build');
  return structuredClone(value);
}

// [SYN 2.7]: a resolved routine this run does not write commits Hevy's state (`acknowledge`, keyed to the rebased
// slots) as its baseline, with this run's generated lines and their inputs; a held routine keeps its record.
function acknowledgedOf(staged, routines, held, entries, sessions) {
  const writes = new Set(entries.filter((e) => typeof e.session === 'string' && e.kind !== 'retire').map((e) => e.session));
  const active = new Set(activeSessions(staged).map((s) => s.key));
  const out = {};
  for (const r of routines) {
    if (r.status !== 'resolved' || !isObject(r.acknowledge) || !active.has(r.session) || held.includes(r.session) || writes.has(r.session)) continue;
    const notes = isObject(sessions?.[r.session]) ? sessions[r.session] : {};
    out[r.session] = {
      baseline: structuredClone(r.acknowledge),
      generatedLines: isObject(notes.generatedLines) ? structuredClone(notes.generatedLines) : null,
      generatedInputs: isObject(notes.generatedInputs) ? structuredClone(notes.generatedInputs) : null,
    };
  }
  return out;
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

// The sessions whose routine leaves the plan in this apply ([PRO 2.18] steps 2 and 3): the head's active sessions the
// candidate drops, in session order, then by key every other session the head still binds to an active routine that
// the candidate does not have, which an earlier apply's retire or reuse left unwritten (its entry ended `failed` or
// `changed-during-run`), so the routine is retired or reused now instead of staying in Hevy under its plan title.
function leavingSessionKeys(head, bindings, candKeys) {
  const dropped = (head ? activeSessions(head) : []).map((s) => s.key).filter((key) => !candKeys.has(key));
  const bound = Object.keys(bindings)
    .filter((key) => bindings[key]?.status === 'active' && !candKeys.has(key) && !dropped.includes(key))
    .sort(compare);
  return [...dropped, ...bound];
}

// The title a leaving routine was last pushed with (else its session's), from which its retired title is made; null
// when the head keeps neither, and then no retire is planned for it.
function lastTitle(head, key) {
  const pushed = head?.runtime?.pushed?.[key]?.baseline?.title;
  if (typeof pushed === 'string' && pushed !== '') return pushed;
  const title = sessionOf(head, key)?.title;
  return typeof title === 'string' && title !== '' ? title : null;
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
