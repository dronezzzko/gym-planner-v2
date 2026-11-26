import fs from 'node:fs';
import path from 'node:path';
import { refitPlan } from '../progress/recalculate.mjs';
import { journalSummary, readJournal } from '../store/journal.mjs';
import { readPlan } from '../store/plan-store.mjs';
import { buildRollbackCandidate } from '../store/rollback.mjs';
import { RUNS_DIR, planDirOf, readVersion } from '../store/versions.mjs';
import { planWrites, stageRun } from '../store/writeplan.mjs';
import { canonRoutine } from '../sync/canonical.mjs';
import { contentHash } from '../util/canonical.mjs';
import { fail } from '../util/errors.mjs';
import { LIST_CAPS, warning } from './_output.mjs';
import {
  activeSessions, notesAndMerge, previewResult, retiredCountOf, runInputs, validationContext, writeRunPhrasebook,
} from './recalc-preview.mjs';
import { validatePlan } from '../plan/validate.mjs';

/**
 * `rollback-preview --plan <id> --to <version> [--scope all|structure|loads] [--track <trackId>]` (DESIGN.md 4.14
 * `buildRollbackCandidate`, 4.19, 5.2, 5.3 "preview", 11.4 step 10; [PRO 2.19]): a new forward version whose
 * prescription comes from version `--to` (`all`), only its structure (`structure`) or only its loads (`loads`, or one
 * track's with `--track`), with the head's history, safety knowledge and Hevy bindings; then `refitPlan` in rollback
 * mode against the target's stamp, the note step on the routines as Hevy holds them now (one GET each), `validatePlan`
 * in mode `rollback` and `stageRun`. A routine `NOTE_AT_CAP` holds back is recorded in `held` (no progression decision
 * waits, so the plan is validated once). A rollback takes no answers: a routine whose note merge would ask a question
 * (a line the user edited that the rollback changes) is held back the same way (`held`, so the commit leaves it
 * pending a write and the next recalculation asks and writes it; warning `NOTE_QUESTION_HELD`), and one Hevy no longer
 * has is left out (`ROUTINE_DELETED`; the next recalculation asks whether to recreate it).
 *
 * `data` is 5.3's preview; with an open journal `{runId, kind: "none", pendingApply}` and nothing written.
 * Errors: PLAN_NOT_FOUND, PLAN_VERSION_MISSING (exit 2 for a version never committed, 3 for a lost snapshot),
 * INPUT_INVALID (`--to` not before the head, `--track` without `--scope loads` or a track not in both versions),
 * VALIDATION_FAILED (exit 1, `details.findings`), the loaders' and Hevy's codes.
 * @param {{plan: string, to: string, scope?: 'all' | 'structure' | 'loads', track?: string}} flags
 * @param {import('./_context.mjs').CommandContext} ctx
 */
export async function run(flags, ctx) {
  const { paths } = ctx;
  const planId = flags.plan;
  const head = readPlan(paths, planId);
  const journal = readJournal(paths, planId);
  const runNumber = nextRunNumber(paths, planId, head);
  const runId = `run-${String(runNumber).padStart(4, '0')}`;
  if (journal !== null) {
    return { data: { runId: null, mode: head.hevy?.mode === 'local-only' ? 'local-only' : 'hevy', kind: 'none', pendingApply: journalSummary(planId, journal), changes: [], notes: [], proposals: [], questions: [], writes: [], retire: [], warnings: [], validation: null } };
  }
  const version = Number(flags.to);
  if (version >= head.header.version) {
    fail('INPUT_INVALID', `Version ${version} is not an earlier version of plan ${planId}: the current version is ${head.header.version}.`, { planId, version, head: head.header.version });
  }
  const target = readVersion(paths, planId, version);
  const runAt = ctx.nowIso();
  const candidate = buildRollbackCandidate(head, target, { scope: flags.scope ?? 'all', ...(typeof flags.track === 'string' ? { trackId: flags.track } : {}), runAt });
  const I = runInputs(ctx, head);
  const refit = refitPlan(candidate.plan, {
    profile: candidate.plan.profile,
    db: I.db,
    rules: I.R,
    resolution: I.resolution,
    taxonomy: I.taxonomy,
    stamp: target.validation ?? null,
    mode: 'rollback',
    runAt,
    phrasebook: I.phrasebook,
    ...(I.local ? {} : { account: { isPro: I.account?.isPro === true } }),
    ...(I.catalog ? { catalog: I.catalog } : {}),
  });
  let staged = refit.plan;
  staged.changelog = renumbered([...candidate.changelog, ...refit.changelog]);
  staged.header = { ...staged.header, contentHash: contentHash(staged.prescription) };
  staged.runtime = { ...staged.runtime, runCounter: runNumber };

  const hevy = I.local ? null : await readHevy(ctx, head);
  const report = { routines: hevy?.routines ?? [] };
  const rebased = {
    routines: (hevy?.routines ?? []).map((r) => ({ session: r.session, routineId: r.routineId, status: r.current === null ? 'skipped' : 'resolved', ...(r.current === null ? { questions: [] } : {}) })),
    adopted: [],
    adoptedSlots: [],
    pinned: [],
  };
  report.routines = report.routines.filter((r) => r.current !== null);
  const step = notesAndMerge({ plan: staged, head, I, report, rebased, answers: {}, refreshNotes: false, mode: 'rollback' });
  const asking = Object.entries(step.merged).filter(([, m]) => m?.status === 'skipped').map(([session]) => session).sort();
  const routines = rebased.routines;
  const entriesFor = (held) => planWrites(head, staged, hevy?.deleted ?? [], { mode: I.mode, rules: I.R, resolution: I.resolution, isPro: I.account?.isPro, held, routines });
  const retiredCount = retiredCountOf(head, staged, entriesFor(asking), { accountRoutineIds: hevy?.accountRoutineIds ?? null });
  const vctx = { I, head, userOwned: step.userOwned, written: step.written, refreshNotes: false, retiredCount, runAt, mode: 'rollback', held: asking };
  const result = validatePlan(staged, validationContext(staged, vctx));
  const blocking = result.findings.filter((f) => (f.severity === 'block' && f.code !== 'NOTE_AT_CAP') || (f.severity === 'decision' && f.accepted !== true));
  if (blocking.length > 0) {
    const findings = blocking.map((f) => ({ code: f.code, severity: f.severity, scope: f.scope, params: f.params ?? {} }));
    fail('VALIDATION_FAILED', `Version ${version} does not pass the plan check under your current profile and data: ${findings.slice(0, 3).map((f) => f.code).join(', ')}${findings.length > 3 ? ` and ${findings.length - 3} more` : ''}. Nothing was staged.`, {
      findings: findings.slice(0, LIST_CAPS.findings),
      count: findings.length,
    }, 1);
  }
  const held = [...new Set([...asking, ...result.findings.filter((f) => f.code === 'NOTE_AT_CAP' && typeof f.scope?.session === 'string').map((f) => f.scope.session)])].sort();
  staged.validation = result.stamp;
  const entries = entriesFor(held);
  const reads = { ...(hevy?.reads ?? {}) };
  for (const e of entries) {
    if (e.op !== 'PUT' || typeof e.routineId !== 'string' || reads[e.routineId] !== undefined) continue;
    const got = await hevy.client.getRoutine(e.routineId);
    if (got?.status === 'present') reads[e.routineId] = got.routine;
  }
  writeRunPhrasebook(paths, planId, runId, I.phrasebook);
  const staging = stageRun(paths, {
    planId,
    runId,
    createdAt: runAt,
    source: 'rollback',
    kind: 'prescription',
    mode: I.mode,
    head,
    staged,
    rules: I.R,
    sessions: step.sessions,
    reads,
    deleted: hevy?.deleted ?? [],
    entries,
    held,
    routines,
    db: I.db,
    taxonomy: I.taxonomy,
    resolution: I.resolution,
    phrasebook: step.phrasebook ?? null,
    userOwned: step.userOwned,
    written: step.written,
    account: I.local ? null : { isPro: I.account?.isPro === true },
    retiredCount,
    refreshNotes: false,
    questions: [],
  });
  const warnings = [
    ...step.warnings,
    ...heldWarnings(result.findings, step),
    ...asking.map((session) => warning('NOTE_QUESTION_HELD', `Session ${session} is not written by this rollback: one of its notes holds a line you edited that the rollback changes, and a rollback asks no questions. It waits as a pending write; the next recalculation asks about the line and writes the session.`, { session, questions: [...(step.merged[session]?.questions ?? [])] })),
    ...(hevy?.deletedSessions ?? []).map((session) => warning('ROUTINE_DELETED', `Session ${session}'s routine is no longer in Hevy, so this rollback leaves it out; the next recalculation asks whether to recreate it.`, { session })),
    ...candidate.heavier.map((trackId) => warning('ROLLBACK_HEAVIER_LOAD', 'The restored load is heavier than the current one for this exercise.', { trackId, slots: slotsOf(staged, trackId) })),
  ];
  return previewResult({
    staging, staged, head, I, step, candidate: { proposals: [], questions: [] }, entries, held, heldTracks: [], questions: [], result, warnings, recalc: false,
  });
}

// GET only: every active routine of the head, its canonical form for the note merge and its pre-write state, the
// account's routine ids for C20.
async function readHevy(ctx, head) {
  const client = ctx.hevy();
  const routines = [];
  const reads = {};
  const deleted = [];
  const deletedSessions = [];
  for (const s of activeSessions(head)) {
    const b = head.hevy?.bindings?.[s.key];
    if (b?.status !== 'active' || typeof b.routineId !== 'string') continue;
    const got = await client.getRoutine(b.routineId);
    if (got?.status !== 'present') {
      deleted.push(b.routineId);
      deletedSessions.push(s.key);
      routines.push({ session: s.key, routineId: b.routineId, current: null, unexplained: false });
      continue;
    }
    reads[b.routineId] = got.routine;
    routines.push({ session: s.key, routineId: b.routineId, current: canonRoutine(got.routine), unexplained: false });
  }
  const listed = await client.listAll('routines');
  const accountRoutineIds = listed.complete === true
    ? [...new Set((listed.items ?? []).map((r) => r?.id).filter((id) => typeof id === 'string'))].sort()
    : null;
  return { client, routines, reads, deleted, deletedSessions, accountRoutineIds };
}

// A rollback preview gets a run of its own: the number after every run folder of the plan and after the head's run
// counter plus one, which `recalculate` keeps for the next recalculation run, so a rollback never shares a folder with
// the run a sync opens ([SYN 2.7]: no clock, no random source).
function nextRunNumber(paths, planId, head) {
  let max = (Number.isInteger(head.runtime?.runCounter) ? head.runtime.runCounter : 0) + 1;
  let names = [];
  try {
    names = fs.readdirSync(path.join(planDirOf(paths, planId), RUNS_DIR));
  } catch (error) {
    if (error?.code !== 'ENOENT' && error?.code !== 'ENOTDIR') throw error;
  }
  for (const name of names) {
    const m = /^run-([0-9]{4,})$/.exec(name);
    if (m) max = Math.max(max, Number(m[1]));
  }
  return max + 1;
}

// The rollback's items then the re-fit's, numbered c1, c2, ... as one version's changelog.
function renumbered(items) {
  return items.map((c, i) => ({ ...structuredClone(c), id: `c${i + 1}` }));
}

function slotsOf(plan, trackId) {
  const out = [];
  for (const s of activeSessions(plan)) for (const slot of s.slots ?? []) if (slot?.trackId === trackId) out.push(slot.key);
  return out;
}

function heldWarnings(findings, step) {
  return findings.filter((f) => f.code === 'NOTE_AT_CAP').map((f) => {
    const labels = Array.isArray(f.params?.labels) ? f.params.labels : [];
    const name = step.names?.[f.scope.session]?.[f.scope.slot] ?? f.scope.slot;
    return warning('NOTE_AT_CAP', `Session ${f.scope.session} stays as it is in Hevy this run: the note of ${name} is at Hevy's note limit, and its ${labels.join(', ')} line${labels.length === 1 ? ' carries' : 's carry'} a change for your safety. Shorten that note in the app; the next run writes the session.`, { session: f.scope.session, slot: f.scope.slot, labels });
  });
}
