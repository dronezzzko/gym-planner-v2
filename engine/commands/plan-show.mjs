import { loadCatalog } from '../catalog/sync.mjs';
import { breathingRule } from '../notes/render.mjs';
import { MANUAL_ENTRY_FILE, PLAN_MARKDOWN_FILE, planFileLabel, readHeadOrNull, readVersion } from '../store/versions.mjs';
import { fail } from '../util/errors.mjs';
import { exerciseSets, shownLoads, slotTrack, swapTarget, trackLoadShower } from './_view.mjs';
import { historySummaryOf } from './history-summary.mjs';
import { planExists } from './plan-new.mjs';

const LOCAL_ONLY = 'local-only';
const UNVERIFIED = 'unverified';
const OPEN = 'open';
const FULL_BODY = 'FB';

/**
 * `plan-show --plan <id> [--version N] [--handover | --profile]` (DESIGN.md 5.2, 4.14, 6c): a committed plan as the
 * user trains it, from local files alone (no request, nothing written).
 *
 * `--profile` prints `{planId, version, profile}` instead: the head's stored profile and nothing else of plan.json
 * (no sessions, runtime or logged sets), for the check-in's `profileChanges` (5.4); with `--version` or `--handover`
 * it is a USAGE error (exit 2).
 *
 * `data`: `{planId, name, version, headVersion, kind, source, rollbackOf, createdAt, appliedAt, mode, planState,
 * verification: {status, routines?}, sessions: [{key, title, kind, exercises}], proposals}`. Each exercise is `{slot,
 * entryId, templateId, trackId, name, managed, sets, reps, load, effort, restSec, warmups, backoff?, superset?,
 * lighter?}`: `name` the exact Hevy title (the synced catalog's, else the database's), the working sets as the
 * routine holds them with the active overlays rendered (`lighter` during an easy week), `load` in the exercise's own
 * unit ("62.5 kg", "25 kg per dumbbell", "10 kg added"; null for an empty load or a bodyweight exercise), `effort` null
 * for a carry, `backoff` `{sets, reps, load}` after a top set (`sets` then counts the top set alone); an exercise the
 * user keeps unmanaged has `managed: false` and no prescription. A proposal's `reason` shows its loads in the
 * exercise's unit too, and a swap option names the exercise it swaps to (`swapTo`, 5.3). Retired sessions are left
 * out. `verification.routines` lists, for an `unverified`
 * version, each routine whose read-back did not match, with the fields that differed.
 *
 * `--version N` shows that version's prescription and read-back; everything that is runtime and never rolled back
 * ([PRO 2.17]: the open proposals, the Hevy mode, folder and routines) is the head's, as it stands now.
 *
 * `--handover` adds the hand-over facts (11.3 step 11): `folder: {title, inHevy}`, `routines: [{session, title,
 * inHevy}]`, `retired` (the titles of the routines this head version retired, to delete in the app), `fullBody`,
 * `supersets`, `files: {plan, manualEntry?}`, `rpe: {share, suggestTracking}` from the history summary of the
 * caches as of today (4.6: `suggestTracking` false when `share` is at least `history.prefill.rpeLoggedShare`,
 * R-07-180) and `breathing`, whether the head's profile carries the breathing rule (`breathingRule`, 10.1 and 10.3:
 * the hand-over's safety point then says to breathe out as you lift and never hold the breath; Stage 6 P6F-01).
 * @param {{plan: string, version?: string, handover?: true, profile?: true}} flags
 * @param {import('./_context.mjs').CommandContext} ctx
 * @throws {import('../util/errors.mjs').EngineError} PLAN_NOT_FOUND (exit 2, also for a build never saved);
 *   PLAN_VERSION_MISSING (exit 2 for a version never committed, exit 3 for a lost snapshot); PLAN_HASH_MISMATCH
 *   (exit 3); TAXONOMY_INVALID, DB_INVALID, RULES_INVALID (exit 3); with `--handover` CACHE_CORRUPT (exit 3) and
 *   INPUT_INVALID_JSON, INPUT_INVALID (exit 2, the links file)
 */
export async function run(flags, ctx) {
  if (flags.profile === true) return profileView(flags, ctx);
  const head = committedHead(ctx.paths, flags.plan);
  const shown = flags.version === undefined ? head : readVersion(ctx.paths, flags.plan, Number(flags.version));
  const c = { db: ctx.database(), R: ctx.rules(), templates: templateTitles(loadCatalog(ctx.paths)) };
  const h = shown.header;
  const data = {
    planId: flags.plan,
    name: head.name ?? null,
    version: h.version,
    headVersion: head.header.version,
    kind: h.kind ?? null,
    source: h.source ?? null,
    rollbackOf: Number.isInteger(h.rollbackOf) ? h.rollbackOf : null,
    createdAt: h.createdAt ?? null,
    appliedAt: typeof h.appliedAt === 'string' ? h.appliedAt : null,
    mode: modeOf(head),
    planState: shown.prescription?.planState?.state ?? null,
    verification: verificationOf(shown),
    sessions: activeSessions(shown).map((session) => ({
      key: session.key,
      title: session.title ?? null,
      kind: session.kind ?? null,
      exercises: listOf(session.slots).map((slot) => exerciseView(shown, slot, c)),
    })),
    proposals: openProposals(head, c),
  };
  if (flags.handover === true) Object.assign(data, handover(head, flags.plan, ctx));
  return { data };
}

// `--profile` (DESIGN.md 5.2): the head's stored profile alone, which `profileChanges` replace or merge into (5.4). It
// is the only part of plan.json the check-in needs, so no session, runtime record or logged set comes with it.
function profileView(flags, ctx) {
  const others = ['version', 'handover'].filter((name) => flags[name] !== undefined);
  if (others.length > 0) {
    fail('USAGE', `plan-show --profile prints the saved plan's current profile alone; run it without ${others.map((n) => `--${n}`).join(' and ')}.`, {
      subcommand: 'plan-show',
      flags: ['--profile', ...others.map((n) => `--${n}`)],
    });
  }
  const head = committedHead(ctx.paths, flags.plan);
  return { data: { planId: flags.plan, version: head.header.version, profile: structuredClone(head.profile ?? null) } };
}

/**
 * The verified head of a committed plan (`plan.json`), refusing an id that names none, a build staged but never saved
 * included, with PLAN_NOT_FOUND (exit 2).
 * @param {{plans: string}} paths
 * @param {string} planId
 * @returns {object} the head
 * @throws {import('../util/errors.mjs').EngineError} PLAN_NOT_FOUND; PLAN_HASH_MISMATCH (exit 3)
 */
export function committedHead(paths, planId) {
  const head = readHeadOrNull(paths, planId);
  if (head !== null) return head;
  if (planExists(paths, planId)) {
    fail(
      'PLAN_NOT_FOUND',
      `Plan ${planId} has not been saved yet: it is a build in progress. Finish it with plan-preview and apply first.`,
      { planId, staged: true },
    );
  }
  return fail('PLAN_NOT_FOUND', `There is no plan with the id ${planId}.`, { planId });
}

function exerciseView(plan, slot, c) {
  const out = {
    slot: slot.key,
    entryId: slot.entryId ?? null,
    templateId: slot.templateId ?? null,
    trackId: slot.trackId ?? null,
    name: titleOf(slot, c),
    managed: slot.managed !== false,
  };
  if (!out.managed) return { ...out, sets: null, reps: null, load: null, effort: null, restSec: slot.restSeconds ?? null };
  const view = exerciseSets(plan, slot, { R: c.R, db: c.db });
  Object.assign(out, {
    sets: view.sets,
    reps: view.reps,
    load: view.load,
    effort: view.effort,
    restSec: slot.restSeconds ?? null,
    warmups: view.warmups,
  });
  if (view.backoff) out.backoff = view.backoff;
  if (Number.isInteger(slot.supersetGroup)) out.superset = slot.supersetGroup;
  if (view.lighter === true) out.lighter = true;
  return out;
}

function verificationOf(plan) {
  const status = plan.header?.verification ?? null;
  if (status !== UNVERIFIED) return { status };
  const routines = [];
  for (const session of activeSessions(plan)) {
    const v = plan.runtime?.pushed?.[session.key]?.verification;
    if (!isObject(v) || v.status === 'verified') continue;
    routines.push({ session: session.key, title: session.title ?? null, status: v.status ?? null, fields: listOf(v.fields).filter((f) => typeof f === 'string') });
  }
  return { status, routines };
}

// The head's open proposals: `{id, kind, scope, slots?, name?, reason, options, recommended}`, each option `{id,
// validatorOk, blockedBy?, swapTo?}`, a swap option with the exercise it swaps to by its exact Hevy title (`swapTo`,
// `_view.mjs` `swapTarget`; DESIGN.md 5.3; Stage 6 finding p2 N6), so an open swap is named before the user takes it.
function openProposals(head, c) {
  const open = Object.values(isObject(head.runtime?.proposals) ? head.runtime.proposals : {})
    .filter((p) => isObject(p) && p.status === OPEN)
    .sort((a, b) => compareText(String(a.proposalId), String(b.proposalId)));
  const nameOf = (entryId, templateId) => titleOf({ entryId, templateId, key: entryId }, c);
  return open.map((p) => {
    const trackId = p.scope?.trackId;
    const slots = typeof trackId === 'string' ? activeSessions(head).flatMap((s) => listOf(s.slots).filter((slot) => slot?.trackId === trackId)) : [];
    const track = typeof trackId === 'string' ? (head.prescription?.tracks?.[trackId] ?? null) : null;
    const swapped = track ?? slotTrack(head, p.scope, p.trigger?.entryId);
    return {
      id: p.proposalId ?? null,
      kind: p.kind ?? null,
      scope: structuredClone(isObject(p.scope) ? p.scope : {}),
      ...(slots.length > 0 ? { slots: slots.map((slot) => slot.key), name: titleOf(slots[0], c) } : {}),
      reason: shownLoads(p.reason ?? null, trackLoadShower(track, c.db, head)),
      options: listOf(p.options).map((o) => {
        const swapTo = swapTarget(o, swapped, nameOf);
        return { id: o?.id ?? null, validatorOk: o?.validatorOk !== false, ...(o?.blockedBy ? { blockedBy: o.blockedBy } : {}), ...(swapTo ? { swapTo } : {}) };
      }),
      recommended: p.recommended ?? null,
    };
  });
}

function handover(head, planId, ctx) {
  const hevy = isObject(head.hevy) ? head.hevy : {};
  const inHevy = modeOf(head) !== LOCAL_ONLY;
  const bindings = isObject(hevy.bindings) ? hevy.bindings : {};
  const sessions = activeSessions(head);
  const { summary } = historySummaryOf(ctx, ctx.today());
  const files = { plan: planFileLabel(planId, PLAN_MARKDOWN_FILE) };
  if (!inHevy) files.manualEntry = planFileLabel(planId, MANUAL_ENTRY_FILE);
  return {
    folder: {
      title: typeof hevy.folderTitle === 'string' && hevy.folderTitle !== '' ? hevy.folderTitle : (head.name ?? null),
      inHevy: inHevy && Number.isFinite(hevy.folderId),
    },
    routines: sessions.map((s) => {
      const id = bindings[s.key]?.routineId;
      return { session: s.key, title: s.title ?? null, inHevy: inHevy && typeof id === 'string' && id !== '' };
    }),
    retired: Object.values(isObject(hevy.retired) ? hevy.retired : {})
      .filter((r) => r?.retiredIn === head.header.version && typeof r.title === 'string')
      .map((r) => r.title)
      .sort(compareText),
    fullBody: sessions.length > 0 && sessions.every((s) => s.kind === FULL_BODY),
    supersets: sessions.some((s) => listOf(s.slots).some((slot) => Number.isInteger(slot?.supersetGroup))),
    files,
    rpe: { share: summary.rpe?.share ?? null, suggestTracking: summary.rpe?.suggestTracking !== false },
    breathing: breathingRule(head.profile),
  };
}

function titleOf(slot, c) {
  const live = c.templates.get(slot.templateId);
  if (typeof live === 'string' && live.trim() !== '') return live;
  const entry = typeof slot.entryId === 'string' ? (c.db.entries.get(slot.entryId) ?? null) : null;
  for (const title of [entry?.hevy?.title, entry?.hevy?.customTitle, entry?.name]) {
    if (typeof title === 'string' && title !== '') return title;
  }
  return slot.entryId ?? slot.templateId ?? slot.key;
}

function templateTitles(catalog) {
  const out = new Map();
  for (const t of listOf(catalog?.templates)) if (typeof t?.id === 'string' && !out.has(t.id)) out.set(t.id, t.title);
  return out;
}

function modeOf(plan) {
  return plan.hevy?.mode === LOCAL_ONLY ? LOCAL_ONLY : 'hevy';
}

function activeSessions(plan) {
  return listOf(plan?.prescription?.sessions).filter((s) => isObject(s) && s.status !== 'retired');
}

function listOf(value) {
  return Array.isArray(value) ? value : [];
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function compareText(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}
