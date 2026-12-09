// End-to-end: a repeatedly skipped exercise's SKIP on plans the shipped generator lays out, through the real CLI and the
// real generator adapter (final coach finding P11L-01; R-09-065: after the answer the exercise is swapped, moved or
// dropped; D-071: an option names what it puts in before the user chooses; [PRO 2.12] SKIP; DESIGN.md 4.15
// GeneratorApi, 5.3 preview `proposals`). Synthetic profile (D-010); only the local fake answers (BUILD-RULES 1), and its
// catalog lists the database's built-in templates as the persona driver's does.
//
// The finding's profiles: a beginner, full body, 3 days a week, a commercial gym, at a 45- and a 60-minute cap. Session
// A holds Rear Delt Reverse Fly (Machine) and Reverse Crunch, each in A only. Two weeks of workouts (A, B, C, A, B, C)
// leave one of them out of both A workouts, which opens its SKIP. P11F-02 had refused every layout that puts an
// exercise in a session that does not hold it, so on these plans MOVE and DROP_AND_REDISTRIBUTE came out blocked (once
// by the generator's INPUT_INVALID), no DROP was offered, and with the SWAP over the time cap no option passed while
// `recommended` named the blocked SWAP. Now:
// - the SKIP always has a passing option, `recommended` names one that passes, and a blocked option names a plan check
//   or a reason the skill can explain, never the generator's own failure code;
// - MOVE and DROP_AND_REDISTRIBUTE are the generator's layouts, and each names, by Hevy title, every exercise it puts
//   in a session that does not hold it now (`added`) besides those it takes out (`removed`);
// - taken, the option puts in exactly the exercises it named, and plan.md gives the skip as the reason only for the
//   skipped exercise's own change: every other change of the new layout is "part of the new layout for your choice on"
//   the skipped exercise (final coach finding P11F-02).

import assert from 'node:assert/strict';
import fs from 'node:fs';
import { after, before, describe, test } from 'node:test';

import { createFakeClock, startFakeHevy } from '../fake-hevy/server.mjs';
import { runCli } from '../helpers/run-cli.mjs';
import { REPO_ROOT, makeTempState } from '../helpers/temp-state.mjs';
import { databaseTemplates } from '../personas/driver/run.mjs';
import { PROFILE_FIXTURE, calibrationLoad, confirmApply, loadEntries, recalcPreview, recalcSync } from './recalc-harness.test.mjs';

const ENTRIES = loadEntries();
const START = '2026-11-16T07:00:00.000Z';
// Monday, Wednesday and Friday of two weeks; the run on the Monday after.
const DAYS = ['2026-11-16', '2026-11-18', '2026-11-20', '2026-11-23', '2026-11-25', '2026-11-27'];
const RUN_AT = '2026-11-30T09:00:00.000Z';
const PROGRESSION_QUESTIONS = new Set(['TICKED_DEFAULTS', 'PROBABLE_TYPO', 'FIND_WORKING_WEIGHT']);
// The reasons a blocked SKIP option may give besides a plan check (`C<n>`): no swap fits, no layout fits.
const NAMED_BLOCKS = new Set(['NO_ELIGIBLE_SWAP', 'NO_FITTING_RESTRUCTURE']);
const GENERATED = new Set(['MOVE', 'DROP_AND_REDISTRIBUTE']);
const SKIP_REASON = 'left out of its routine several times';

const activeSessions = (plan) => plan.prescription.sessions.filter((s) => s.status === 'active');
const titleOf = (entryId) => ENTRIES.get(entryId)?.hevy?.title ?? assert.fail(`${entryId} is a database entry with a Hevy title`);

/** The finding's synthetic beginner: the recalc fixture as a beginner, full body, 3 days, a commercial gym, `cap` minutes. */
function beginnerProfile(cap) {
  const base = JSON.parse(fs.readFileSync(PROFILE_FIXTURE, 'utf8'));
  return {
    ...base,
    planName: 'Full Body Skips',
    experience: { stated: 'beginner', confirmed: 'beginner', returning: false },
    schedule: { days: 3, reliable: true },
    sessionCapMin: cap,
    planType: 'full_body',
    preferences: { ...base.preferences, mustExclude: [] },
  };
}

/** The recalc harness's world on a fake whose catalog lists every built-in template the database maps. */
async function openWorld(label) {
  const fake = await startFakeHevy({ seed: 'empty', clock: createFakeClock(START), extraTemplates: databaseTemplates(REPO_ROOT) });
  const state = makeTempState({ label });
  const world = {
    fake,
    state,
    at(iso) {
      const delta = Date.parse(iso) - Date.parse(fake.control.clock.now());
      assert.ok(delta >= 0, `the scenario moves time backwards to ${iso}`);
      if (delta > 0) fake.control.clock.advance(delta);
    },
    cli: (args) => runCli(args, { state, fake, key: fake.key, env: { GYM_PLANNER_NOW: fake.control.clock.now() } }),
    async ok(args) {
      const run = await world.cli(args);
      assert.equal(run.code, 0, `${args.join(' ')} exited ${run.code}: ${run.stdout.slice(0, 3000)}${run.stderr.slice(0, 1000)}`);
      assert.equal(run.json?.ok, true, `${args.join(' ')} did not print ok: ${run.stdout.slice(0, 3000)}`);
      return run.json.data;
    },
    writes: () => fake.requests.filter((r) => r.method !== 'GET').map(({ method, path: p, body }) => ({ method, path: p, body })),
    clearRequests() {
      fake.requests.length = 0;
    },
    plan: (planId) => state.readJson(`plans/${planId}/plan.json`),
    async close() {
      await fake.close();
      state.cleanup();
    },
  };
  return world;
}

async function untilDone(world, args) {
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const data = await world.ok(args);
    if (data.continue !== true) return data;
  }
  return assert.fail(`${args[0]} kept answering continue: true`);
}

/**
 * Builds and saves the plan as build-plan does (DESIGN.md 11.3) for a lifter who accepts every volume shortfall to keep
 * the cap (the finding's lifter): each open decision of plan-generate is accepted, never a priced option that would
 * change the cap. Returns the plan id, the POST bodies and routine ids by session, as the recalc harness's `buildPlan`.
 */
async function buildPlan(world, profile) {
  await world.ok(['doctor']);
  assert.equal((await world.ok(['connect'])).mode, 'online');
  await untilDone(world, ['catalog-sync']);
  await untilDone(world, ['history-sync']);
  await world.ok(['history-summary']);
  const inbox = world.state.writeInbox('profile.json', profile);
  const { planId } = await world.ok(['plan-new', '--profile', inbox]);
  let generated = await world.ok(['plan-generate', '--plan', planId]);
  for (let round = 0; generated.status === 'needsDecision' && round < 6; round += 1) {
    const open = generated.findings.filter((f) => f.severity === 'decision' && !f.accepted);
    assert.ok(open.length > 0 && open.every((f) => f.decision), `plan-generate needs a decision no finding records: ${JSON.stringify(generated.findings)}`);
    profile.acceptedDecisions = [...profile.acceptedDecisions, ...open.map((f) => f.decision)];
    world.state.writeInbox('profile.json', profile);
    generated = await world.ok(['plan-generate', '--plan', planId, '--profile', inbox]);
  }
  assert.equal(generated.status, 'ok', 'the build reaches a plan without open decisions');
  const preview = await world.ok(['plan-preview', '--plan', planId]);
  world.clearRequests();
  const applied = await world.ok(['apply', '--plan', planId, '--run', preview.runId, '--token', preview.token, '--confirm']);
  assert.equal(applied.applied, true);
  const plan = world.plan(planId);
  const routinePosts = world.writes().filter((w) => w.method === 'POST' && w.path === '/v1/routines');
  const posts = {};
  const routineIds = {};
  activeSessions(plan).forEach((session, i) => {
    posts[session.key] = routinePosts[i].body;
    assert.equal(posts[session.key].routine.title, session.title);
    routineIds[session.key] = plan.hevy.bindings[session.key].routineId;
  });
  world.clearRequests();
  return { planId, posts, routineIds };
}

/** A routine's exercises as logged from its own sets, `skipped` left out; weights at the plan's load or a calibration load. */
function loggedExercises(plan, post, key, skipped) {
  const session = activeSessions(plan).find((s) => s.key === key);
  return post.routine.exercises.flatMap((exercise, i) => {
    const slot = session.slots[i];
    assert.equal(exercise.exercise_template_id, slot.templateId, `${key}: exercise ${i} is slot ${slot.key}`);
    if (slot.entryId === skipped) return [];
    const track = plan.prescription.tracks[slot.trackId];
    const sets = exercise.sets.filter((set) => set.type !== 'warmup').map((set) => {
      if (track.templateType === 'duration') return { duration_seconds: set.duration_seconds };
      const reps = set.rep_range?.start ?? set.reps;
      assert.ok(Number.isInteger(reps), `${key}: a set of ${track.entryId} has reps to log`);
      if (track.templateType === 'weight_reps') return { weight_kg: (track.rx.load ?? calibrationLoad(track.grid)) / 100, reps };
      if (track.templateType === 'bodyweight_weighted') return { weight_kg: 0, reps };
      return { reps };
    });
    return [{ exercise_template_id: exercise.exercise_template_id, sets }];
  });
}

/**
 * Builds the beginner plan at `cap`, logs two weeks with `skipped` left out of both A workouts (Hevy's automatic value
 * update off), and previews the run with every open question answered by its recommended option. Returns the world, the
 * build, the head, the run, a `preview(decisions)` and the SKIP proposal of `skipped`.
 */
async function scenario(label, cap, skipped) {
  const world = await openWorld(label);
  const built = await buildPlan(world, beginnerProfile(cap));
  const head = world.plan(built.planId);
  assert.equal(head.profile.sessionCapMin, cap, 'the lifter kept the cap');
  const keys = activeSessions(head).map((s) => s.key);
  assert.deepEqual(keys, ['A', 'B', 'C'], 'three full-body sessions');
  const holders = activeSessions(head).filter((s) => s.slots.some((slot) => slot.entryId === skipped)).map((s) => s.key);
  assert.deepEqual(holders, ['A'], `the plan at ${cap} minutes holds ${skipped} in A only, as in the finding's evidence`);
  [...keys, ...keys].forEach((key, i) => {
    const start = `${DAYS[i]}T17:00:00.000Z`;
    world.at(`${DAYS[i]}T18:00:00.000Z`);
    world.fake.control.logWorkout({
      routineId: built.routineIds[key], startTime: start, endTime: `${DAYS[i]}T17:45:00.000Z`, updateRoutineValues: false,
      exercises: loggedExercises(head, built.posts[key], key, key === 'A' ? skipped : null),
    });
  });
  world.at(RUN_AT);
  const report = await recalcSync(world, built.planId);
  const parts = { checkin: { recovery: 'good', sessionsFelt: 'about_right' }, answers: {}, reconcile: {} };
  const preview = async (decisions = {}) => {
    for (let round = 0; round < 4; round += 1) {
      const data = await recalcPreview(world, built.planId, report.runId, { ...parts, decisions });
      const open = data.questions.filter((q) => !Object.hasOwn(parts.answers, q.id) && !Object.hasOwn(parts.reconcile, q.id));
      if (open.length === 0) return data;
      for (const q of open) (PROGRESSION_QUESTIONS.has(q.kind) ? parts.answers : parts.reconcile)[q.id] = q.recommended ?? q.options[0].id;
    }
    return assert.fail('questions stay open');
  };
  const data = await preview();
  const trackId = activeSessions(head).find((s) => s.key === 'A').slots.find((slot) => slot.entryId === skipped).trackId;
  const skip = data.proposals.find((p) => p.kind === 'SKIP' && p.scope?.trackId === trackId);
  assert.ok(skip, `two A workouts without ${skipped} open its SKIP: ${JSON.stringify(data.proposals.map((p) => p.kind))}`);
  return { world, built, head, report, preview, skip, skipped };
}

/** Per session key, the database exercises of the plan's managed slots. */
function exercisesBySession(plan) {
  return Object.fromEntries(activeSessions(plan).map((s) => [s.key, new Set(s.slots.filter((slot) => slot.managed !== false && typeof slot.entryId === 'string').map((slot) => slot.entryId))]));
}

/** `{session, entryId}` pairs of `to` that `from` does not hold, as sorted keys. */
function newIn(from, to) {
  const before = exercisesBySession(from);
  const out = [];
  for (const [key, ids] of Object.entries(exercisesBySession(to))) for (const id of ids) if (!before[key]?.has(id)) out.push(`${key}|${id}`);
  return out.sort();
}

const pairs = (list) => list.map((a) => `${a.session}|${a.entryId}`).sort();

/** The lines of plan.md's "Changes in this version" section. */
function changeLines(markdown) {
  const lines = markdown.split('\n');
  const start = lines.indexOf('## Changes in this version');
  assert.ok(start >= 0, 'plan.md has its changelog section');
  const end = lines.findIndex((l, i) => i > start && l.startsWith('## '));
  return lines.slice(start + 1, end < 0 ? undefined : end).filter((l) => l.trim() !== '');
}

const CASES = [
  { cap: 45, skipped: 'machine_reverse_fly', take: ['DROP_AND_REDISTRIBUTE', 'MOVE'] },
  { cap: 60, skipped: 'machine_reverse_fly', take: ['MOVE', 'DROP_AND_REDISTRIBUTE'] },
  { cap: 45, skipped: 'reverse_crunch', take: ['DROP_AND_REDISTRIBUTE', 'MOVE'] },
  { cap: 60, skipped: 'reverse_crunch', take: ['DROP_AND_REDISTRIBUTE', 'MOVE'] },
];

// The scenarios are independent (each its own fake and state folder), so they run side by side.
describe('a skipped exercise\'s SKIP on the shipped generator\'s beginner plans (P11L-01)', { concurrency: true }, () => {
  for (const { cap, skipped, take } of CASES) {
    describe(`beginner full body at ${cap} minutes, ${skipped} skipped in both A workouts`, { concurrency: false }, () => {
      let s;

      before(async () => {
        s = await scenario(`e2e-recalc-skip-${cap}-${skipped}`, cap, skipped);
      });

      after(async () => {
        await s?.world.close();
      });

      test('the SKIP has a passing option, recommends one that passes, and blocks none with an internal code', () => {
        const { skip } = s;
        assert.equal(skip.name, titleOf(skipped));
        assert.ok(skip.options.some((o) => o.validatorOk), `at least one option passes: ${JSON.stringify(skip.options)}`);
        const recommended = skip.options.find((o) => o.id === skip.recommended);
        assert.equal(recommended?.validatorOk, true, `the recommendation ${skip.recommended} passes`);
        for (const o of skip.options.filter((x) => !x.validatorOk)) {
          assert.ok(/^C\d+$/.test(o.blockedBy) || NAMED_BLOCKS.has(o.blockedBy), `${o.id} is blocked by a plan check or a named reason, not ${o.blockedBy}`);
        }
      });

      test('a passing MOVE or DROP_AND_REDISTRIBUTE names by Hevy title every exercise it puts in a session (`added`) and takes out (`removed`)', () => {
        const keys = activeSessions(s.head).map((x) => x.key);
        for (const o of s.skip.options.filter((x) => GENERATED.has(x.id) && x.validatorOk)) {
          assert.ok(Array.isArray(o.added) && Array.isArray(o.removed), `${o.id} lists what it adds and removes: ${JSON.stringify(o)}`);
          for (const a of [...o.added, ...o.removed]) {
            assert.ok(keys.includes(a.session), `${o.id}: ${JSON.stringify(a)} names a session of the plan`);
            assert.equal(a.name, titleOf(a.entryId), `${o.id}: ${a.entryId} is named by its Hevy title`);
          }
          assert.ok(o.removed.some((r) => r.session === 'A' && r.entryId === skipped), `${o.id} takes the skipped exercise out of A`);
          const holders = exercisesBySession(s.head);
          for (const a of o.added) assert.equal(holders[a.session].has(a.entryId), false, `${o.id}: ${a.entryId} is new to ${a.session}`);
          if (o.id === 'MOVE') assert.ok(o.added.some((a) => a.entryId === skipped && a.session !== 'A'), 'MOVE names the session the skipped exercise moves to');
          else assert.ok(!o.added.some((a) => a.entryId === skipped), 'DROP_AND_REDISTRIBUTE puts the skipped exercise in no session');
        }
      });

      test('taken, the option puts in exactly the exercises it named, and plan.md gives the skip as the reason only for the skipped exercise\'s own change', async () => {
        const chosen = take.map((id) => s.skip.options.find((o) => o.id === id && o.validatorOk)).find(Boolean)
          ?? s.skip.options.find((o) => o.id === s.skip.recommended);
        const data = await s.preview({ [s.skip.id]: { action: 'accept', option: chosen.id } });
        assert.deepEqual(data.suggestions.filter((x) => x.code === 'OPTION_BLOCKED'), [], `${chosen.id} applies as offered`);
        assert.equal(data.proposals.some((p) => p.id === s.skip.id), false, 'the SKIP is answered');
        const applied = await confirmApply(s.world, s.built.planId, s.report.runId, data.token);
        assert.equal(applied.applied, true);
        const plan = s.world.plan(s.built.planId);
        assert.equal(plan.header.version, 2);
        const added = newIn(s.head, plan);
        if (GENERATED.has(chosen.id)) {
          assert.deepEqual(added, pairs(chosen.added), `${chosen.id} puts in exactly the exercises it named`);
          assert.deepEqual(newIn(plan, s.head), pairs(chosen.removed), `${chosen.id} takes out exactly the exercises it named`);
        } else if (chosen.id === 'SWAP') {
          assert.deepEqual(added, [`A|${chosen.swapTo.entryId}`], 'the swap puts in the exercise it named');
        } else {
          assert.deepEqual(added, [], 'a drop puts nothing in');
        }
        const title = titleOf(skipped);
        const lines = changeLines(s.world.state.readText(`plans/${s.built.planId}/plan.md`));
        const told = lines.filter((l) => l.includes(SKIP_REASON) || l.includes('your choice on'));
        assert.ok(told.length > 0, `plan.md tells the choice: ${lines.join('\n')}`);
        for (const l of told) {
          const [what, why = ''] = l.split(' Why: ');
          assert.ok(l.includes(title), `a change told by the skip names ${title}: ${l}`);
          if (why.startsWith(`it was ${SKIP_REASON}`)) assert.ok(what.includes(title), `the skip is the reason only for ${title}'s own change: ${l}`);
        }
        assert.ok(lines.some((l) => l.includes(title) && l.includes(SKIP_REASON)), `${title}'s own change gives the skip as its reason`);
      });
    });
  }
});
