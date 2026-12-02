import { loadCatalog } from '../catalog/sync.mjs';
import { displayLoad } from '../load/grid.mjs';
import { MANUAL_ENTRY_FILE, PLAN_MARKDOWN_FILE, planFileLabel, readHeadOrNull, readVersion } from '../store/versions.mjs';
import { slotSets } from '../store/writeplan.mjs';
import { fail } from '../util/errors.mjs';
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
 * for a carry, `backoff` `{sets, reps, load}` after a top set; an exercise the user keeps unmanaged has `managed:
 * false` and no prescription. Retired sessions are left out. `verification.routines` lists, for an `unverified`
 * version, each routine whose read-back did not match, with the fields that differed.
 *
 * `--version N` shows that version's prescription and read-back; everything that is runtime and never rolled back
 * ([PRO 2.17]: the open proposals, the Hevy mode, folder and routines) is the head's, as it stands now.
 *
 * `--handover` adds the hand-over facts (11.3 step 11): `folder: {title, inHevy}`, `routines: [{session, title,
 * inHevy}]`, `retired` (the titles of the routines this head version retired, to delete in the app), `fullBody`,
 * `supersets`, `files: {plan, manualEntry?}` and `rpe: {share, suggestTracking}` from the history summary of the
 * caches as of today (4.6: `suggestTracking` false when `share` is at least `history.prefill.rpeLoggedShare`,
 * R-07-180).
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
  const planned = slotSets(plan, slot, { R: c.R, db: c.db, lenient: true });
  const working = planned.sets.filter((s) => s.part === 'top' || s.part === 'work');
  const backoff = planned.sets.filter((s) => s.part === 'backoff');
  const carry = plan.prescription?.tracks?.[slot.trackId]?.method === 'carry' || slot.scheme === 'carry';
  Object.assign(out, {
    sets: working.length,
    reps: repsText(working[0]),
    load: loadText(working[0]?.c, planned),
    effort: carry ? null : effortText(planned.rendered?.effort),
    restSec: slot.restSeconds ?? null,
    warmups: planned.sets.filter((s) => s.part === 'warmup').length,
  });
  if (backoff.length > 0) out.backoff = { sets: backoff.length, reps: repsText(backoff[0]), load: loadText(backoff[0].c, planned) };
  if (Number.isInteger(slot.supersetGroup)) out.superset = slot.supersetGroup;
  if (planned.rendered?.lighter === true) out.lighter = true;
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

function openProposals(head, c) {
  const open = Object.values(isObject(head.runtime?.proposals) ? head.runtime.proposals : {})
    .filter((p) => isObject(p) && p.status === OPEN)
    .sort((a, b) => compareText(String(a.proposalId), String(b.proposalId)));
  return open.map((p) => {
    const trackId = p.scope?.trackId;
    const slots = typeof trackId === 'string' ? activeSessions(head).flatMap((s) => listOf(s.slots).filter((slot) => slot?.trackId === trackId)) : [];
    return {
      id: p.proposalId ?? null,
      kind: p.kind ?? null,
      scope: structuredClone(isObject(p.scope) ? p.scope : {}),
      ...(slots.length > 0 ? { slots: slots.map((slot) => slot.key), name: titleOf(slots[0], c) } : {}),
      reason: structuredClone(p.reason ?? null),
      options: listOf(p.options).map((o) => ({ id: o?.id ?? null, validatorOk: o?.validatorOk !== false, ...(o?.blockedBy ? { blockedBy: o.blockedBy } : {}) })),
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

function loadText(c, planned) {
  if (!Number.isInteger(c)) return null;
  const field = planned.field !== 'load' ? planned.field : planned.perImplement ? 'per_dumbbell' : 'load';
  return displayLoad(c, planned.unit === 'lb' ? 'lb' : 'kg', field);
}

function repsText(row) {
  if (!isObject(row)) return null;
  if (Array.isArray(row.repRange)) return row.repRange[0] === row.repRange[1] ? `${row.repRange[0]}` : `${row.repRange[0]}-${row.repRange[1]}`;
  if (Number.isInteger(row.durationSec)) return `${row.durationSec} s`;
  if (Number.isInteger(row.distanceM)) return `${row.distanceM} m`;
  return null;
}

function effortText(effort) {
  if (!isObject(effort) || !Number.isInteger(effort.rirMin)) return null;
  return effort.rirMin === effort.rirMax || !Number.isInteger(effort.rirMax) ? `${effort.rirMin} RIR` : `${effort.rirMin}-${effort.rirMax} RIR`;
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
