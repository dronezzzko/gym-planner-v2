// End-to-end: a five-day plan whose sessions run long at the lifter's pace is offered "Fewer sets", through the real
// generator adapter (D-083, D-084; Stage 6 findings p3-advanced/closeout/N17 and N16; DESIGN.md 4.15 GeneratorApi, 5.3
// preview `proposals`; progression design 2.13 "Restructuring to the logged pace"; BRIEF §1 the cap is a hard
// constraint, §6 Time budget "supersets, fewer sets, fewer exercises", §6 Frequency "twice a week where the schedule
// allows"). Synthetic profile (D-010); only the local fake answers (BUILD-RULES 1).
//
// The scenario is modelled on p3-advanced's: five days (upper, lower, push, pull, legs), a 60-minute cap, supersets if
// needed, every session logged from its routine at 1.47 times the planner's estimate. Before D-083 the only layout offered
// kept every exercise it held at its full sets and took whole exercises out, so calves, quads and side delts were
// trained once a week and the rear delts lost their only direct exercise, and it still did not fit.
// - At pace 1.47, "Fewer sets" is offered: it keeps every exercise where it is (nothing `removed`), trims sets evenly,
//   never below sets.min and never adding one, fits the cap at that pace and so is recommended (D-084: a layout that
//   fits ranks first). Taken, it trains every major muscle at least twice a week.
// - At pace 1.47 the superset layout names each pair it makes (`pairs`), its exercises by their Hevy titles, so the
//   skill never resolves an entry id itself (Stage 6 finding p3-advanced/verify/N20, D-086); "Fewer sets" makes none.
// - At pace 2.2 no layout fits: the recommendation is the passing layout closest to the cap, with its costs, and the
//   proposal carries the cap question (raise the limit to what that layout needs at the pace, or keep it).
//
// The workouts are logged from the routines' own sets (the shared model of recalc-harness covers double progression
// only, and this plan holds timed exercises), every open question answered with its recommended option.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';

import { REPO_ROOT } from '../helpers/temp-state.mjs';
import { PROFILE_FIXTURE, buildPlan, calibrationLoad, confirmApply, loadEntries, openWorld, recalcPreview, recalcSync } from './recalc-harness.test.mjs';

const readRepoJson = (...parts) => JSON.parse(fs.readFileSync(path.join(REPO_ROOT, ...parts), 'utf8'));
const RULES = readRepoJson('data', 'rules.json').parameters;
const rule = (key) => RULES[key].value;
const SETS_MIN = rule('sets.min');
const TRAINED_MIN = rule('volume.trainedMin');
const CREDIT = rule('volume.credit');
const FREQUENCY_MIN = rule('frequency.minSessions');
const MAJORS = readRepoJson('data', 'taxonomy.json').muscles.filter((m) => m.role === 'major').map((m) => m.id);
const ENTRIES = loadEntries();
const PROGRESSION_QUESTIONS = new Set(['TICKED_DEFAULTS', 'PROBABLE_TYPO', 'FIND_WORKING_WEIGHT']);
const DAYS = ['2026-11-26', '2026-11-27', '2026-11-28', '2026-11-30', '2026-12-01', '2026-12-02'];
const CAP_STEP = 5;

const activeSessions = (plan) => plan.prescription.sessions.filter((s) => s.status === 'active');
const longest = (minutes) => Math.max(...Object.values(minutes));

/** The five-day synthetic profile: the recalc fixture with p3-advanced's schedule, split and cap. */
function fiveDayProfile() {
  const base = JSON.parse(fs.readFileSync(PROFILE_FIXTURE, 'utf8'));
  return { ...base, planName: 'Five Day Split', schedule: { days: 5, reliable: true }, sessionCapMin: 60, planType: 'balanced', supersets: 'if_needed' };
}

/** Per session key, the database exercises of the plan's managed slots with their working sets. */
function setsBySession(plan) {
  return Object.fromEntries(activeSessions(plan).map((s) => [s.key, new Map(s.slots.filter((slot) => slot.managed !== false && typeof slot.entryId === 'string').map((slot) => [slot.entryId, plan.prescription.tracks[slot.trackId].rx.sets]))]));
}

/**
 * The sessions of the week in which each major muscle is trained, from the design: an exercise credits its database
 * entry's primary muscles `volume.credit.direct` and its secondary ones `volume.credit.indirect` per working set (a
 * muscle listed twice keeps the larger credit; an entry with `hardSets: false` credits nothing), and a muscle is trained
 * in a session at `volume.trainedMin` fractional sets or more (D-018).
 */
function trainedSessions(plan) {
  const out = Object.fromEntries(MAJORS.map((m) => [m, []]));
  for (const [key, exercises] of Object.entries(setsBySession(plan))) {
    const sets = {};
    for (const [entryId, n] of exercises) {
      const entry = ENTRIES.get(entryId);
      assert.ok(entry, `${entryId} is a database entry`);
      if (entry.hardSets === false) continue;
      const credit = {};
      for (const m of entry.muscles.secondary ?? []) credit[m] = Math.max(credit[m] ?? 0, CREDIT.indirect);
      for (const m of entry.muscles.primary ?? []) credit[m] = Math.max(credit[m] ?? 0, CREDIT.direct);
      for (const [m, c] of Object.entries(credit)) sets[m] = (sets[m] ?? 0) + c * n;
    }
    for (const m of MAJORS) if ((sets[m] ?? 0) >= TRAINED_MIN) out[m].push(key);
  }
  return out;
}

/** A routine's exercises as logged in the app: each set as the routine gives it, weights at a calibration load. */
function loggedExercises(plan, post, key) {
  const session = activeSessions(plan).find((s) => s.key === key);
  return post.routine.exercises.map((exercise, i) => {
    const track = plan.prescription.tracks[session.slots[i].trackId];
    assert.equal(exercise.exercise_template_id, session.slots[i].templateId, `${key}: exercise ${i} is slot ${session.slots[i].key}`);
    return {
      exercise_template_id: exercise.exercise_template_id,
      sets: exercise.sets.map((set) => {
        if (track.templateType === 'duration') return { duration_seconds: set.duration_seconds };
        const reps = set.rep_range?.start ?? set.reps;
        assert.ok(Number.isInteger(reps), `${key}: a set of ${track.entryId} has reps to log`);
        return track.templateType === 'weight_reps' ? { weight_kg: calibrationLoad(track.grid) / 100, reps } : { reps };
      }),
    };
  });
}

/**
 * Builds the five-day plan, logs every session and the first again at `pace` times its estimate, and previews the
 * run with every open question answered by its recommended option. Returns the world, the plan, the run and the
 * answered preview's RESTRUCTURE_SHORTER proposal.
 */
async function scenario(label, pace) {
  const world = await openWorld(label);
  const built = await buildPlan(world, { profile: fiveDayProfile() });
  const head = world.plan(built.planId);
  const keys = activeSessions(head).map((s) => s.key);
  assert.equal(keys.length, 5, 'five sessions for five days');
  const estimates = Object.fromEntries(built.summary.sessions.map((s) => [s.key, s.estMin]));
  [...keys, keys[0]].forEach((key, i) => {
    const start = `${DAYS[i]}T17:00:00.000Z`;
    const end = new Date(Date.parse(start) + Math.round(estimates[key] * pace) * 60_000).toISOString();
    world.at(new Date(Date.parse(end) + 5 * 60_000).toISOString());
    world.fake.control.logWorkout({ routineId: built.routineIds[key], startTime: start, endTime: end, exercises: loggedExercises(head, built.posts[key], key) });
  });
  world.at('2026-12-03T22:00:00.000Z');
  const report = await recalcSync(world, built.planId);
  const parts = { checkin: { recovery: 'good', sessionsFelt: 'about_right' }, answers: {}, reconcile: {} };
  const preview = async (extra = {}) => {
    for (let round = 0; round < 4; round += 1) {
      const data = await recalcPreview(world, built.planId, report.runId, { ...parts, ...extra });
      const open = data.questions.filter((q) => !Object.hasOwn(parts.answers, q.id) && !Object.hasOwn(parts.reconcile, q.id));
      if (open.length === 0) return data;
      for (const q of open) (PROGRESSION_QUESTIONS.has(q.kind) ? parts.answers : parts.reconcile)[q.id] = q.recommended ?? q.options[0].id;
    }
    return assert.fail('questions stay open');
  };
  const data = await preview();
  const proposal = data.proposals.find((p) => p.kind === 'RESTRUCTURE_SHORTER');
  assert.ok(proposal, `sessions logged at ${pace} times the estimate bring RESTRUCTURE_SHORTER: ${JSON.stringify(data.proposals.map((p) => p.kind))}`);
  return { world, built, head, report, preview, proposal };
}

/** Per session key, the plan's superset groups of database exercises, each as its entry ids in slot order. */
function pairsBySession(plan) {
  const out = {};
  for (const s of activeSessions(plan)) {
    const groups = new Map();
    for (const slot of s.slots) {
      if (!Number.isInteger(slot.supersetGroup) || typeof slot.entryId !== 'string') continue;
      groups.set(slot.supersetGroup, [...(groups.get(slot.supersetGroup) ?? []), slot.entryId]);
    }
    out[s.key] = [...groups.values()].filter((ids) => ids.length >= 2);
  }
  return out;
}

const sameGroup = (a, b) => JSON.stringify([...a].sort()) === JSON.stringify([...b].sort());

/** "Fewer sets" against the plan it was laid out from: every exercise kept, none given a set or taken below sets.min. */
function assertKeepsEveryExercise(head, sets, label) {
  for (const [key, kept] of Object.entries(setsBySession(head))) {
    assert.deepEqual([...sets[key].keys()].sort(), [...kept.keys()].sort(), `${label} ${key}: every exercise stays in its session, none is added`);
    for (const [entryId, n] of kept) {
      const now = sets[key].get(entryId);
      assert.ok(now <= n && now >= Math.min(n, SETS_MIN), `${label} ${key} ${entryId}: ${n} -> ${now} sets, never more and never below sets.min ${SETS_MIN}`);
    }
  }
}

describe('five days at a logged pace of 1.47: "Fewer sets" keeps every exercise and fits (D-083, N17)', { concurrency: false }, () => {
  const PACE = 1.47;
  let s;

  before(async () => {
    s = await scenario('e2e-recalc-fewer-sets', PACE);
  });

  after(async () => {
    await s?.world.close();
  });

  test('the plan as built trains every major muscle at least twice a week', () => {
    for (const [m, sessions] of Object.entries(trainedSessions(s.head))) assert.ok(sessions.length >= FREQUENCY_MIN, `${m}: trained in ${JSON.stringify(sessions)}`);
  });

  test('"Fewer sets" is offered after supersets, removes nothing, fits the cap at the pace, and is recommended', () => {
    const ids = s.proposal.options.map((o) => o.id);
    const fewer = s.proposal.options.find((o) => o.id === 'FEWER_SETS');
    assert.ok(fewer, `RESTRUCTURE_SHORTER offers "Fewer sets": ${JSON.stringify(ids)}`);
    assert.equal(fewer.label, 'Fewer sets');
    if (ids.includes('SUPERSETS')) assert.ok(ids.indexOf('SUPERSETS') < ids.indexOf('FEWER_SETS'), '§6\'s order: supersets, fewer sets, fewer exercises');
    assert.equal(fewer.validatorOk, true, fewer.blockedBy);
    assert.deepEqual(fewer.removed, [], 'every exercise stays where it is');
    assert.equal(fewer.paced.fits, true, `at the pace its sessions take ${JSON.stringify(fewer.paced.minutes)}, within ${s.head.profile.sessionCapMin}`);
    assert.ok(fewer.volume.setsAfter < fewer.volume.setsBefore, 'it shortens the sessions by sets');
    assert.deepEqual(fewer.volume.raised, [], 'no muscle gains sets');
    assert.equal(s.proposal.recommended, 'FEWER_SETS', 'a layout that fits ranks first (D-084), and only "Fewer sets" fits here');
    assert.equal(Object.hasOwn(s.proposal, 'capQuestion'), false, 'a layout fits, so there is no cap question');
  });

  // Stage 6 finding p3-advanced/verify/N20 (D-086: a preference for supersets is cited only beside the pairs a layout
  // makes, each named by exercise and routine): the superset layout prints the pairs it makes, each with its exercises'
  // Hevy titles in the pair's order (`names`), so the skill never resolves an entry id itself. Recalculation computed
  // the pairs and the preview dropped them before.
  test('the superset layout names each pair it makes by its session and its exercises\' Hevy titles', () => {
    const supersets = s.proposal.options.find((o) => o.id === 'SUPERSETS');
    assert.ok(supersets, `the profile allows supersets if needed, so a superset layout is offered: ${JSON.stringify(s.proposal.options.map((o) => o.id))}`);
    assert.ok(Array.isArray(supersets.pairs) && supersets.pairs.length > 0, `the preview prints the pairs the superset layout makes: ${JSON.stringify(supersets)}`);
    const had = pairsBySession(s.head);
    for (const pair of supersets.pairs) {
      const where = `${pair.session} ${JSON.stringify(pair.entryIds)}`;
      assert.deepEqual(Object.keys(pair).sort(), ['entryIds', 'names', 'session'], where);
      assert.ok(Object.hasOwn(supersets.minutes, pair.session), `${where}: a session of the layout`);
      assert.ok(pair.entryIds.length >= 2, `${where}: a pair holds at least two exercises`);
      assert.deepEqual(pair.names, pair.entryIds.map((id) => ENTRIES.get(id).hevy.title), `${where}: each exercise by its Hevy title, in the pair's order`);
      assert.ok(!had[pair.session].some((ids) => sameGroup(ids, pair.entryIds)), `${where}: a pair the plan does not already make`);
      for (const r of supersets.removed) assert.ok(r.session !== pair.session || !pair.entryIds.includes(r.entryId), `${where}: ${r.entryId} leaves the session, so it is in no pair there`);
    }
    assert.equal(s.proposal.options.find((o) => o.id === 'FEWER_SETS').pairs, undefined, '"Fewer sets" makes no pair of its own, so it prints none');
  });

  test('taken, it keeps every exercise, trims evenly, and trains every major muscle at least twice a week', async () => {
    const answered = await s.preview({ decisions: { [s.proposal.id]: { action: 'accept', option: 'FEWER_SETS' } } });
    assert.match(answered.token ?? '', /^[0-9a-f]{16}$/);
    await confirmApply(s.world, s.built.planId, s.report.runId, answered.token);
    const next = s.world.plan(s.built.planId);
    const sets = setsBySession(next);
    assertKeepsEveryExercise(s.head, sets, 'committed');
    const before = setsBySession(s.head);
    let trimmed = 0;
    for (const [key, kept] of Object.entries(sets)) {
      const most = Math.max(...kept.values());
      for (const [entryId, n] of kept) {
        if (n >= before[key].get(entryId)) continue;
        trimmed += 1;
        assert.ok(n >= most - 1, `${key} ${entryId}: trimmed to ${n} while another exercise there holds ${most} (the cut is even)`);
      }
    }
    assert.ok(trimmed > 0);
    for (const [m, sessions] of Object.entries(trainedSessions(next))) assert.ok(sessions.length >= FREQUENCY_MIN, `${m}: trained in ${JSON.stringify(sessions)} after "Fewer sets"`);
  });
});

describe('five days at a logged pace of 2.2: no layout fits, so the closest is recommended with the cap question (D-084, N16)', { concurrency: false }, () => {
  const PACE = 2.2;
  let s;

  before(async () => {
    s = await scenario('e2e-recalc-fewer-sets-cap', PACE);
  });

  after(async () => {
    await s?.world.close();
  });

  test('every option says it does not fit, and the recommended one is the passing layout closest to the cap', () => {
    const passing = s.proposal.options.filter((o) => o.validatorOk && o.paced);
    assert.ok(passing.length > 0, JSON.stringify(s.proposal.options.map((o) => [o.id, o.blockedBy])));
    for (const o of s.proposal.options) assert.equal(o.paced?.fits, false, `${o.id}: ${JSON.stringify(o.paced)}`);
    const chosen = passing.find((o) => o.id === s.proposal.recommended);
    assert.ok(chosen, `the recommendation ${s.proposal.recommended} is a passing layout`);
    for (const o of passing) assert.ok(longest(chosen.paced.minutes) <= longest(o.paced.minutes), `${chosen.id} comes closer than ${o.id}`);
    assert.ok(Array.isArray(chosen.removed), 'its costs: the exercises it removes');
    assert.ok(chosen.volume, 'and the weekly sets before and after');
  });

  test('"Fewer sets" still keeps every exercise where it is', () => {
    const fewer = s.proposal.options.find((o) => o.id === 'FEWER_SETS');
    assert.ok(fewer?.validatorOk, JSON.stringify(fewer));
    assert.deepEqual(fewer.removed, []);
  });

  test('the proposal carries the cap question: raise the limit to what the recommendation needs at the pace, or keep it', () => {
    const q = s.proposal.capQuestion;
    const cap = s.head.profile.sessionCapMin;
    assert.ok(q, 'no layout fits, so the cap question is asked beside the recommendation');
    assert.equal(q.kind, 'SESSION_CAP');
    assert.equal(q.capMin, cap);
    assert.equal(q.pace, s.proposal.reason.params.pace);
    const chosen = s.proposal.options.find((o) => o.id === s.proposal.recommended);
    assert.equal(q.layoutMin, longest(chosen.paced.minutes));
    const raise = Math.min(180, Math.ceil(q.layoutMin / CAP_STEP) * CAP_STEP);
    assert.deepEqual(q.options.map((o) => o.id), ['RAISE_CAP', 'KEEP_CAP']);
    assert.deepEqual(q.options[0].profileChanges, { sessionCapMin: raise });
    assert.ok(raise > cap);
    assert.equal(q.recommended, null, 'a longer session is the user\'s call');
  });
});
