// End-to-end: sessions that run long are answered with layouts built at the lifter's logged pace, through the real
// generator adapter (DESIGN.md 4.15 GeneratorApi, 5.3 preview `proposals`; progression design 2.13 "Restructuring to
// the logged pace"; BRIEF §1 the cap is a hard constraint, §6 Time budget, §9 "propose restructuring to fit real life";
// Stage 6 findings p3-advanced/last/N8 and N16). Synthetic profile (D-010); only the local fake answers (BUILD-RULES 1).
//
// The built plan's three sessions are each logged from their routine at 1.4 times the planner's estimate, so every one
// runs past the cap and the lifter's pace is known. The preview's RESTRUCTURE_SHORTER options must then:
// - carry their sessions at that pace (`paced`: the option's minutes times the reason's pace, to a tenth, and whether
//   every session is within the cap), so the skill can say when no option fits;
// - hold the volume: the superset layout adds no weekly set, and an exercise a layout keeps gains no working set;
// - name every exercise they take out of a session (`removed`), which is exactly what the committed plan then lacks;
// - never offer one layout twice under two names.

import assert from 'node:assert/strict';
import { after, before, describe, test } from 'node:test';

import { buildPlan, confirmApply, logSession, openWorld, recalcPreview, recalcSync, RecalcModel } from './recalc-harness.test.mjs';

const PACE = 1.4;
const DAYS = ['2026-11-27', '2026-11-29', '2026-12-01', '2026-12-03'];
const PROGRESSION_QUESTIONS = new Set(['TICKED_DEFAULTS', 'PROBABLE_TYPO', 'FIND_WORKING_WEIGHT']);
const MAX_ROUNDS = 4;

const activeSessions = (plan) => plan.prescription.sessions.filter((s) => s.status === 'active');
const tenth = (m) => Math.round(m * 10) / 10;

/** Per session key, the database exercises of its managed slots, in slot order. */
function exercisesBySession(plan) {
  return Object.fromEntries(activeSessions(plan).map((s) => [s.key, s.slots.filter((slot) => slot.managed !== false && typeof slot.entryId === 'string').map((slot) => slot.entryId)]));
}

/** Per session key and exercise, the working-set count of the track its slot holds. */
function setsBySessionEntry(plan) {
  const out = new Map();
  for (const s of activeSessions(plan)) {
    for (const slot of s.slots) if (typeof slot.entryId === 'string') out.set(`${s.key}|${slot.entryId}`, plan.prescription.tracks[slot.trackId].rx.sets);
  }
  return out;
}

describe('sessions over the cap at a logged pace of 1.4: the layouts are built at that pace (p3 N8, N16)', { concurrency: false }, () => {
  let world;
  let built;
  let model;
  let head;
  let report;
  let preview;
  let proposal;
  const parts = { checkin: { recovery: 'good', sessionsFelt: 'about_right' }, answers: {}, reconcile: {} };

  /** recalc-preview with `parts`, each open question answered with its recommended option first (11.4 step 6). */
  async function answeredPreview(extra = {}) {
    let data;
    for (let round = 0; round < MAX_ROUNDS; round += 1) {
      data = await recalcPreview(world, built.planId, report.runId, { ...parts, ...extra });
      const open = data.questions.filter((q) => !Object.hasOwn(parts.answers, q.id) && !Object.hasOwn(parts.reconcile, q.id));
      if (open.length === 0) return data;
      for (const q of open) (PROGRESSION_QUESTIONS.has(q.kind) ? parts.answers : parts.reconcile)[q.id] = q.recommended ?? q.options[0].id;
    }
    assert.fail(`questions stay open: ${JSON.stringify(data.questions)}`);
  }

  before(async () => {
    world = await openWorld('e2e-recalc-restructure-pace');
    built = await buildPlan(world);
    model = new RecalcModel(built);
    const estimates = Object.fromEntries(built.summary.sessions.map((s) => [s.key, s.estMin]));
    const keys = [...model.sessionKeys, model.sessionKeys[0]];
    DAYS.forEach((day, i) => {
      const key = keys[i];
      logSession(world, model, { sessionKey: key, routineId: built.routineIds[key], start: `${day}T17:00:00.000Z`, minutes: Math.round(estimates[key] * PACE), reps: (track) => track.lo });
    });
    world.at('2026-12-03T22:00:00.000Z');
    head = world.plan(built.planId);
    report = await recalcSync(world, built.planId);
    assert.deepEqual(report.questions, []);
    preview = await answeredPreview();
    proposal = preview.proposals.find((p) => p.kind === 'RESTRUCTURE_SHORTER');
  });

  after(async () => {
    await world?.close();
  });

  test('RESTRUCTURE_SHORTER is offered with the logged pace, and every option carries its sessions at that pace', () => {
    assert.ok(proposal, `sessions logged at ${PACE} times the estimate bring RESTRUCTURE_SHORTER: ${JSON.stringify(preview.proposals.map((p) => p.kind))}`);
    const pace = proposal.reason.params.pace;
    assert.ok(Math.abs(pace - PACE) <= 0.02, `the reason's pace ${pace} is the logged one`);
    const cap = head.profile.sessionCapMin;
    assert.ok(proposal.options.length > 0);
    for (const o of proposal.options) {
      assert.ok(o.paced, `${o.id}: the preview prints the option's fit at the lifter's pace: ${JSON.stringify(o)}`);
      assert.equal(o.paced.pace, pace, `${o.id}: at the reason's pace`);
      assert.deepEqual(Object.keys(o.paced.minutes).sort(), Object.keys(o.minutes).sort(), `${o.id}: one paced estimate per session`);
      for (const [key, m] of Object.entries(o.minutes)) assert.equal(o.paced.minutes[key], tenth(m * pace), `${o.id} ${key}: the estimate times the pace`);
      assert.equal(o.paced.fits, Object.values(o.paced.minutes).every((m) => m <= cap), `${o.id}: fits says whether every session is within the ${cap}-minute cap at that pace`);
    }
  });

  test('the layouts hold the volume: supersets add no weekly set, and no option adds a set to an exercise it keeps', () => {
    assert.ok(proposal);
    const supersets = proposal.options.find((o) => o.id === 'SUPERSETS');
    assert.ok(supersets, `the profile allows supersets if needed, so a superset layout is offered: ${JSON.stringify(proposal.options.map((o) => o.id))}`);
    assert.ok(supersets.volume.setsAfter <= supersets.volume.setsBefore, `supersets hold the volume: ${supersets.volume.setsBefore} -> ${supersets.volume.setsAfter} weekly sets`);
    for (const o of proposal.options) assert.deepEqual(o.volume?.raised ?? [], [], `${o.id}: no muscle gains weekly sets in a layout offered because sessions run long`);
  });

  test('each option names the exercises it takes out of a session, and no two options lay the plan out the same way', () => {
    assert.ok(proposal);
    const names = new Map(activeSessions(head).flatMap((s) => s.slots.map((slot) => [slot.entryId, slot])));
    for (const o of proposal.options) {
      assert.ok(Array.isArray(o.removed), `${o.id}: the preview lists the exercises it removes`);
      for (const r of o.removed) {
        assert.ok(names.has(r.entryId), `${o.id}: ${r.entryId} is an exercise of the plan`);
        assert.ok(exercisesBySession(head)[r.session].includes(r.entryId), `${o.id}: session ${r.session} holds ${r.entryId} now`);
        assert.equal(typeof r.name, 'string');
      }
    }
    const layouts = proposal.options.map((o) => JSON.stringify([o.volume, o.minutes, o.removed]));
    assert.equal(new Set(layouts).size, layouts.length, `no layout is offered twice: ${JSON.stringify(proposal.options.map((o) => o.id))}`);
  });

  test('taking the recommended layout removes exactly the exercises it named, and the exercises it keeps gain no set', async () => {
    assert.ok(proposal?.recommended, 'the proposal recommends a layout');
    const chosen = proposal.options.find((o) => o.id === proposal.recommended);
    const answered = await answeredPreview({ decisions: { [proposal.id]: { action: 'accept', option: chosen.id } } });
    assert.match(answered.token ?? '', /^[0-9a-f]{16}$/);
    await confirmApply(world, built.planId, report.runId, answered.token);
    const next = world.plan(built.planId);
    const before = exercisesBySession(head);
    const after = exercisesBySession(next);
    const gone = Object.entries(before).flatMap(([key, ids]) => [...new Set(ids)].filter((id) => !(after[key] ?? []).includes(id)).map((entryId) => ({ session: key, entryId })));
    assert.deepEqual(chosen.removed.map(({ session, entryId }) => ({ session, entryId })), gone, 'the option named every exercise the commit took out of a session, and no other');
    const setsBefore = setsBySessionEntry(head);
    for (const [key, sets] of setsBySessionEntry(next)) {
      if (setsBefore.has(key)) assert.ok(sets <= setsBefore.get(key), `${key}: an exercise the layout keeps gains no working set (holdVolume): ${setsBefore.get(key)} -> ${sets}`);
    }
  });
});
