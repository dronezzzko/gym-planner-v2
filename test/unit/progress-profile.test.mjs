// Profile changes, changed inputs and requests through recalculate() ([PRO 2.22] steps 1 to 7, [PRO 2.12] PAIN,
// [PRO 2.17], DESIGN.md 6c "A track carries the progression state shared by the slots that prescribe one template the
// same way" and "a slot added or swapped in later takes the next free index of its session"; [PRO 7] "Profile changes
// and requests (2.22)"; edge cases 58 to 60, 64 to 67).
//   Step 3, safety swaps: every head slot whose entry no longer passes the pool takes the first passing candidate: the
//   entry's database swaps in order (joint_friendlier first for an injury, same_stimulus_other_equipment or
//   home_minimal first for equipment), then the slot's alternatives, then the generator's best pool entry; with none
//   the slot is dropped and agreedCount follows. A SAFETY_SWAP proposal lists the alternatives; decline and defer are
//   not offered.
//   Step 5, restructure: for a change of days, cap, goals, experience, focus or conservative reasons, or a check the
//   re-fitted head still fails, the generator's priced options (recommended first; the candidate holds it), plus
//   KEEP_CURRENT only when the current plan, re-fitted, passes (then decline and defer keep it), UNDO_CHANGE for
//   non-safety fields when the current plan passes under the head's values, KEEP_AS_IS only for a decision-class breach
//   that changed inputs alone cause.
//   Step 6, swap requests: the requested entry when it passes the pool, else the first candidate of step 3's order
//   (joint-friendlier first for pain); a SWAP item with reason USER_REQUEST and the user's reason; with no eligible
//   candidate nothing changes and the preview carries NO_ELIGIBLE_SWAP.
// The pool is the generator's (GEN 2.2), with the taxonomy and the resolution recalcInput always passes; the
// recordingGenerator's `removed` lists what GEN 2.2 removes for the stated equipment, for an engine that asks the
// injected generator. 2.22 step 5's trial and every option's validatorOk come from validatePlan (DESIGN.md 4.15).

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { validatePlan } from '../../engine/plan/validate.mjs';
import {
  GRID, api, at, clone, commit, deepFreeze, inputsHashOf, makeDatabase, makeExposure, makePlan, makeProfile, makeResolution, makeRules,
  makeSession, makeSlot, makeTrack, recalcInput, recordingGenerator, runRecalc, toyEntry, uncoveredPaths, validatorContext,
} from './progress-harness.test.mjs';

const BENCH = 'tr-79D0BB3A-1';
const SQUAT = 'tr-D04AC939-1';
const LATERAL = 'tr-422B08F1-1';
const RUN_AT = '2026-11-24T09:00:00Z';
const LAST = '2026-11-20T17:00:00Z';

const injury = (region, spec = {}) => ({
  region, severity: 'moderate', aggravatingTags: [], restrictionTags: [], adviceUnmapped: false,
  description: 'synthetic test injury', professionalAdvice: null, ...spec,
});

// The lateral raise (failure-low-risk small isolation) has the generator's intermediate effort 0-2 ([GEN 2.7]), so a
// re-fit leaves it alone; at 8 kg its top is need = ceil((1000 x (30 + 10 + r) - 800 x (30 + r)) / 800): 20 at r = 0
// and 21 at r = 1 ([PRO 2.2]).
function plan({ db, withLateral = false, lateralEffort = [0, 2], sessionKeys = ['A', 'B', 'C'], profile = {}, bench = {}, overlays = {}, runtime = {} } = {}) {
  const slotsOf = (k) => [`${k}0`];
  const tracks = [
    makeTrack({ templateId: '79D0BB3A', entryId: 'bench_press_barbell', grid: GRID.BAR, range: [8, 12], effort: [1, 2], load: 8000, target: 10, slots: sessionKeys.flatMap(slotsOf), lastExposureAt: LAST, ...bench }),
    makeTrack({ templateId: 'D04AC939', entryId: 'squat_barbell', grid: GRID.BAR, range: [6, 10], effort: [1, 2], load: 10000, target: 7, slots: sessionKeys.map((k) => `${k}1`), lastExposureAt: LAST }),
  ];
  if (withLateral) {
    tracks.push(makeTrack({
      templateId: '422B08F1', entryId: 'lateral_raise_dumbbell', grid: GRID.DB, range: [10, 15], effort: lateralEffort, repsCap: 30, load: 800,
      target: 12, shownTop: lateralEffort[0] === 0 ? 20 : 21, slots: sessionKeys.map((k) => `${k}2`), role: 'accessory', lastExposureAt: LAST,
    }));
  }
  const sessions = sessionKeys.map((k) => makeSession(k, [
    makeSlot({ key: `${k}0`, entryId: 'bench_press_barbell', templateId: '79D0BB3A' }),
    makeSlot({ key: `${k}1`, entryId: 'squat_barbell', templateId: 'D04AC939' }),
    ...(withLateral ? [makeSlot({ key: `${k}2`, entryId: 'lateral_raise_dumbbell', templateId: '422B08F1', restSeconds: 90 })] : []),
  ]));
  return makePlan({
    tracks, sessions, db, overlays, profile: { schedule: { days: sessionKeys.length, reliable: true }, ...profile },
    planState: { lastEasyWeekEnd: '2026-11-01T09:00:00Z' }, runtime: { activeFrom: '2026-09-01T10:00:00Z', ...runtime },
    header: { createdAt: '2026-11-21T09:00:00Z' },
  });
}

const activeSlots = (candidate) => candidate.plan.prescription.sessions.filter((s) => s.status === 'active').flatMap((s) => s.slots);
const slotsOfEntry = (candidate, entryId) => activeSlots(candidate).filter((s) => s.entryId === entryId);
const proposalsOf = (candidate, kind) => candidate.proposals.filter((p) => p.kind === kind);
const optionIds = (p) => p.options.map((o) => o.id);
const covered = (head, candidate) =>
  assert.deepEqual(uncoveredPaths(head.prescription, candidate.plan.prescription, candidate.changelog), [], 'every change against the head is explained');

/** The swapped-in slots share one track that lists exactly them (DESIGN.md 6c). */
function assertOneTrack(candidate, entryId, count) {
  const slots = slotsOfEntry(candidate, entryId);
  assert.equal(slots.length, count, `${entryId} holds ${count} slots`);
  const ids = [...new Set(slots.map((s) => s.trackId))];
  assert.equal(ids.length, 1, `the ${entryId} slots share one track (got ${ids.join(', ')})`);
  assert.deepEqual([...candidate.plan.prescription.tracks[ids[0]].slots].sort(), slots.map((s) => s.key).sort());
}

describe('safety swaps for a new injury ([PRO 2.22] step 3, edge case 58)', () => {
  // The database rates the squat's knee stress 3 and lists Leg Press (easier) before Goblet Squat (joint_friendlier).
  // The plan was validated under this database, so only the profile changes: a moderate knee injury (max stress 2).
  const db = makeDatabase({
    squat_barbell: {
      joints: { ...toyEntry('squat_barbell').joints, knee: 3 },
      swaps: [{ entryId: 'leg_press', reasons: ['easier'] }, { entryId: 'goblet_squat', reasons: ['joint_friendlier'] }],
    },
  });
  const run = (extra = {}) => {
    const head = plan({ db });
    const candidate = runRecalc({
      plan: head, db, exposures: [], runAt: RUN_AT, profileChanges: { injuries: [injury('knee')] }, generator: recordingGenerator(), ...extra,
    });
    return { head, candidate };
  };

  test('the squat slots take Goblet Squat, the joint-friendlier swap, over the first-listed Leg Press', () => {
    const { candidate } = run();
    assert.equal(slotsOfEntry(candidate, 'squat_barbell').length, 0, 'no active slot keeps the squat');
    assert.equal(slotsOfEntry(candidate, 'goblet_squat').length, 3);
    assert.equal(slotsOfEntry(candidate, 'leg_press').length, 0);
    for (const s of activeSlots(candidate)) {
      assert.ok((db.entries.get(s.entryId).joints.knee ?? 0) <= 2, `${s.key} (${s.entryId}) passes the knee pool`);
    }
    assert.equal(candidate.plan.prescription.tracks[SQUAT].state, 'RETIRED');
    assert.deepEqual(candidate.plan.prescription.tracks[BENCH].rx, plan({ db }).prescription.tracks[BENCH].rx, 'bench untouched');
  });

  test('the swapped-in slots take the next free keys and share one new track', () => {
    const { candidate } = run();
    const keys = slotsOfEntry(candidate, 'goblet_squat').map((s) => s.key).sort();
    assert.deepEqual(keys, ['A2', 'B2', 'C2']);
    assertOneTrack(candidate, 'goblet_squat', 3);
  });

  test('a SWAP item (PROFILE_CHANGE) explains it; the SAFETY_SWAP proposal is shown with the alternatives, no decline', () => {
    const { head, candidate } = run();
    assert.ok(candidate.changelog.some((c) => c.kind === 'SWAP' && c.reason.code === 'PROFILE_CHANGE'));
    const swaps = proposalsOf(candidate, 'SAFETY_SWAP');
    assert.ok(swaps.length >= 1, 'a SAFETY_SWAP proposal is shown');
    for (const p of swaps) {
      const recommended = p.options.find((o) => o.id === p.recommended);
      assert.equal(recommended.effect.entryId, 'goblet_squat', 'the candidate holds the recommended option');
      assert.ok(p.options.some((o) => o.effect?.entryId === 'leg_press'), 'Leg Press is listed as an alternative');
      assert.ok(!p.options.some((o) => o.effect?.entryId === 'squat_barbell' || /^KEEP/.test(o.id)), 'nothing keeps the squat');
    }
    assert.equal(proposalsOf(candidate, 'PROFILE_RESTRUCTURE').length, 0, 'an injury alone needs no restructure here');
    covered(head, candidate);
  });

  test('a decline is not offered: answering one changes nothing, the swap stays', () => {
    const { candidate: first } = run();
    const decisions = Object.fromEntries(proposalsOf(first, 'SAFETY_SWAP').map((p) => [p.proposalId, { action: 'decline' }]));
    const { candidate } = run({ decisions });
    assert.equal(slotsOfEntry(candidate, 'squat_barbell').length, 0);
    assert.equal(slotsOfEntry(candidate, 'goblet_squat').length, 3);
  });

  test('another listed option can be picked: accepting Leg Press puts Leg Press in every squat slot', () => {
    const { candidate: first } = run();
    const decisions = Object.fromEntries(proposalsOf(first, 'SAFETY_SWAP').map((p) => {
      const leg = p.options.find((o) => o.effect?.entryId === 'leg_press');
      return [p.proposalId, { action: 'accept', option: leg.id }];
    }));
    const { candidate } = run({ decisions });
    assert.equal(slotsOfEntry(candidate, 'leg_press').length, 3);
    assert.equal(slotsOfEntry(candidate, 'goblet_squat').length, 0);
  });

  test('with no passing candidate the slot is dropped and each session\'s agreedCount follows (3 -> 2)', () => {
    // A moderate shoulder injury that the lifter says lateral raises aggravate: both raises carry the tag, the slots list
    // no alternatives and the generator finds nothing for the slot.
    const head = plan({ withLateral: true });
    const generator = recordingGenerator();
    const candidate = runRecalc({
      plan: head, exposures: [], runAt: RUN_AT, generator, profileChanges: { injuries: [injury('shoulder', { aggravatingTags: ['lateral_raise'] })] },
    });
    assert.equal(slotsOfEntry(candidate, 'lateral_raise_dumbbell').length, 0);
    assert.equal(slotsOfEntry(candidate, 'lateral_raise_band').length, 0);
    for (const s of candidate.plan.prescription.sessions) {
      assert.equal(s.slots.length, 2, `${s.key} keeps bench and squat`);
      assert.equal(s.agreedCount, 2, `${s.key} agreedCount`);
    }
    assert.equal(candidate.plan.prescription.tracks[LATERAL].state, 'RETIRED');
    covered(head, candidate);
  });
});

describe('lost equipment ([PRO 2.22] steps 3 and 5, edge case 59)', () => {
  const barbellGone = [
    { entryId: 'bench_press_barbell', reason: 'equipment' }, { entryId: 'squat_barbell', reason: 'equipment' },
    { entryId: 'romanian_deadlift_barbell', reason: 'equipment' },
  ];
  const equipment = (exclude) => ({ ...makeProfile().equipment, exclude });

  test('no barbell: bench -> Incline Bench Press (Dumbbell), squat -> Goblet Squat (same stimulus first), no restructure, no UNDO_CHANGE', () => {
    const head = plan();
    const generator = recordingGenerator({ removed: barbellGone });
    const candidate = runRecalc({ plan: head, exposures: [], runAt: RUN_AT, generator, profileChanges: { equipment: equipment(['barbell']) } });
    assert.equal(slotsOfEntry(candidate, 'incline_press_dumbbell').length, 3);
    assert.equal(slotsOfEntry(candidate, 'goblet_squat').length, 3);
    assert.ok(proposalsOf(candidate, 'SAFETY_SWAP').length >= 1);
    assert.equal(proposalsOf(candidate, 'PROFILE_RESTRUCTURE').length, 0, 'the swapped plan passes: no restructure, so no undo');
    assert.ok(!candidate.proposals.some((p) => p.options.some((o) => o.id === 'UNDO_CHANGE')));
    assert.ok(!generator.calls.some((c) => c.member === 'restructure' && c.args.kind === 'PROFILE_RESTRUCTURE'), 'no PROFILE_RESTRUCTURE is laid out');
    covered(head, candidate);
    assertOneTrack(candidate, 'incline_press_dumbbell', 3);
  });

  test('no barbell, dumbbells or kettlebells: the candidates must pass the pool too: bench -> Push Up, squat -> Leg Press', () => {
    const gone = [
      ...barbellGone, ...['incline_press_dumbbell', 'goblet_squat', 'lateral_raise_dumbbell', 'dumbbell_row', 'bicep_curl_dumbbell']
        .map((entryId) => ({ entryId, reason: 'equipment' })),
    ];
    const head = plan();
    const candidate = runRecalc({
      plan: head, exposures: [], runAt: RUN_AT, generator: recordingGenerator({ removed: gone }),
      profileChanges: { equipment: equipment(['barbell', 'dumbbells', 'kettlebells']) },
    });
    assert.equal(slotsOfEntry(candidate, 'incline_press_dumbbell').length, 0, 'the incline press needs dumbbells');
    assert.equal(slotsOfEntry(candidate, 'goblet_squat').length, 0, 'the goblet squat needs a dumbbell or kettlebell');
    assert.equal(slotsOfEntry(candidate, 'push_up').length, 3, 'home_minimal comes next for an equipment cause');
    assert.equal(slotsOfEntry(candidate, 'leg_press').length, 3);
  });
});

describe('PROFILE_RESTRUCTURE options ([PRO 2.22] step 5, edge cases 59, 65, 67)', () => {
  // The generator test double lays out the options it is asked for; each is a schema-valid prescription.
  function layout(args, keys, mutate = () => {}) {
    const p = clone({ sessions: args.plan.prescription.sessions, tracks: args.plan.prescription.tracks });
    const base = p.sessions[0];
    p.sessions = keys.map((k) => {
      const s = p.sessions.find((x) => x.key === k) ?? { ...clone(base), key: k, title: `${k} - Full Body` };
      s.slots = s.slots.map((slot) => ({ ...slot, key: `${k}${slot.key.slice(1)}` }));
      s.agreedCount = s.slots.length;
      return s;
    });
    for (const t of Object.values(p.tracks)) {
      if (t.state === 'RETIRED') continue;
      const suffix = t.slots[0]?.slice(1);
      t.slots = keys.map((k) => `${k}${suffix}`);
    }
    mutate(p);
    return p;
  }
  const generatorFor = (options, recommended) => recordingGenerator({
    restructure: (args) => ({ options: options.map(([id, keys, mutate]) => ({ id, prescription: layout(args, keys, mutate), validatorOk: true })), recommended }),
  });
  // A priced option the generator can give for a 20-minute cap ([GEN 2.12]): two sets on every track. The time model
  // of [GEN 2.8] (no warm-up sets, bench and squat of high setup, 120 s rests): bench 8-12 works 15 + 3 x 10 = 45 s a
  // set and squat 6-10 39 s, so a session takes 300 + (120 + 3 x 45 + 2 x 120) + (120 + 3 x 39 + 2 x 120) = 1,272 s
  // (about 21 min) at 3 sets and 300 + (120 + 90 + 120) + (120 + 78 + 120) = 948 s at 2, under the 20-minute budget
  // 1,200 - max(180, 60) = 1,020 s. Bench and squat are database-main barbell lifts, which C17 never pairs
  // (SUPERSET_HEAVY), so the generator offers no superset option here.
  const twoSets = (p) => { for (const t of Object.values(p.tracks)) { t.rx.sets = 2; t.base.sets = 2; } };

  test('a shorter cap (60 -> 20 min; each session needs about 21 min): the recommended option, UNDO_CHANGE, no KEEP_CURRENT or KEEP_AS_IS', () => {
    const head = plan();
    const generator = generatorFor([['FEWER_SETS', ['A', 'B', 'C'], twoSets]], 'FEWER_SETS');
    const candidate = runRecalc({ plan: head, exposures: [], runAt: RUN_AT, generator, profileChanges: { sessionCapMin: 20 } });
    assert.equal(generator.calls.find((c) => c.member === 'restructure')?.args.kind, 'PROFILE_RESTRUCTURE');
    const [p] = proposalsOf(candidate, 'PROFILE_RESTRUCTURE');
    assert.ok(p, 'a PROFILE_RESTRUCTURE proposal');
    assert.equal(p.recommended, 'FEWER_SETS');
    assert.ok(optionIds(p).includes('UNDO_CHANGE'));
    assert.ok(!optionIds(p).includes('KEEP_CURRENT'), 'the current plan fails C5 under the new cap');
    assert.ok(!optionIds(p).includes('KEEP_AS_IS'), 'a reported shorter cap is met or undone, never overridden');
    for (const t of Object.values(candidate.plan.prescription.tracks)) assert.equal(t.rx.sets, 2, `${t.trackId} holds the option's 2 sets`);
    assert.equal(candidate.plan.profile.sessionCapMin, 20);
    covered(head, candidate);
  });

  test('the shorter cap with a decline: decline is not offered, so the candidate still holds the recommended option', () => {
    const head = plan();
    const options = [['FEWER_SETS', ['A', 'B', 'C'], twoSets]];
    const first = runRecalc({ plan: head, exposures: [], runAt: RUN_AT, generator: generatorFor(options, 'FEWER_SETS'), profileChanges: { sessionCapMin: 20 } });
    const id = proposalsOf(first, 'PROFILE_RESTRUCTURE')[0].proposalId;
    const declined = runRecalc({
      plan: head, exposures: [], runAt: RUN_AT, generator: generatorFor(options, 'FEWER_SETS'), profileChanges: { sessionCapMin: 20 },
      decisions: { [id]: { action: 'decline' } },
    });
    assert.ok(Object.values(declined.plan.prescription.tracks).every((t) => t.rx.sets === 2), 'the candidate still holds FEWER_SETS');
  });

  test("UNDO_CHANGE keeps the head's cap and the current plan, with no PROFILE_UPDATE for sessionCapMin", () => {
    const head = plan();
    const options = [['FEWER_SETS', ['A', 'B', 'C'], twoSets]];
    const first = runRecalc({ plan: head, exposures: [], runAt: RUN_AT, generator: generatorFor(options, 'FEWER_SETS'), profileChanges: { sessionCapMin: 20 } });
    const id = proposalsOf(first, 'PROFILE_RESTRUCTURE')[0].proposalId;
    const undone = runRecalc({
      plan: head, exposures: [], runAt: RUN_AT, generator: generatorFor(options, 'FEWER_SETS'), profileChanges: { sessionCapMin: 20 },
      decisions: { [id]: { action: 'accept', option: 'UNDO_CHANGE' } },
    });
    assert.equal(undone.plan.profile.sessionCapMin, 60);
    assert.deepEqual(undone.plan.prescription.sessions, head.prescription.sessions);
    assert.ok(!undone.changelog.some((c) => c.kind === 'PROFILE_UPDATE' && JSON.stringify(c.scope).includes('sessionCapMin')));
  });

  test('fewer days (3 -> 2): the two-day option in the candidate, UNDO_CHANGE, no KEEP_CURRENT (C25), no KEEP_AS_IS (edge case 67)', () => {
    const head = plan();
    const candidate = runRecalc({
      plan: head, exposures: [], runAt: RUN_AT, generator: generatorFor([['TWO_DAYS', ['A', 'B']]], 'TWO_DAYS'),
      profileChanges: { schedule: { days: 2, reliable: true } },
    });
    const [p] = proposalsOf(candidate, 'PROFILE_RESTRUCTURE');
    assert.deepEqual(optionIds(p).filter((id) => ['KEEP_CURRENT', 'KEEP_AS_IS', 'UNDO_CHANGE'].includes(id)), ['UNDO_CHANGE']);
    assert.deepEqual(candidate.plan.prescription.sessions.filter((s) => s.status === 'active').map((s) => s.key), ['A', 'B']);
    for (const s of candidate.plan.prescription.sessions) assert.equal(s.agreedCount, s.slots.filter((x) => x.managed).length);
  });

  test('more days (3 -> 4): KEEP_CURRENT is listed because the current plan still passes; the candidate holds the recommended option', () => {
    const head = plan();
    const candidate = runRecalc({
      plan: head, exposures: [], runAt: RUN_AT, generator: generatorFor([['FOUR_DAYS', ['A', 'B', 'C', 'D']]], 'FOUR_DAYS'),
      profileChanges: { schedule: { days: 4, reliable: true } },
    });
    const [p] = proposalsOf(candidate, 'PROFILE_RESTRUCTURE');
    assert.ok(optionIds(p).includes('KEEP_CURRENT'));
    assert.ok(!optionIds(p).includes('KEEP_AS_IS'));
    assert.deepEqual(candidate.plan.prescription.sessions.map((s) => s.key), ['A', 'B', 'C', 'D']);
  });

  for (const action of ['decline', 'defer']) {
    test(`more days, ${action}: beside KEEP_CURRENT it keeps the current plan for this run`, () => {
      const head = plan();
      const gen = () => generatorFor([['FOUR_DAYS', ['A', 'B', 'C', 'D']]], 'FOUR_DAYS');
      const first = runRecalc({ plan: head, exposures: [], runAt: RUN_AT, generator: gen(), profileChanges: { schedule: { days: 4, reliable: true } } });
      const id = proposalsOf(first, 'PROFILE_RESTRUCTURE')[0].proposalId;
      const kept = runRecalc({
        plan: head, exposures: [], runAt: RUN_AT, generator: gen(), profileChanges: { schedule: { days: 4, reliable: true } },
        decisions: { [id]: { action } },
      });
      assert.deepEqual(kept.plan.prescription.sessions, head.prescription.sessions);
      const stored = kept.plan.runtime.proposals[id];
      if (action === 'decline') assert.equal(stored?.status, 'declined', 'a decline snoozes it like any plan proposal');
      else assert.equal(stored?.status, 'open', 'a deferral leaves it open');
    });
  }

  test('a new health flag on an intermediate plan: RIR lower bounds of 2, no failure target, and the restructure with neither KEEP_CURRENT, UNDO_CHANGE nor KEEP_AS_IS (edge case 65)', () => {
    // The lateral raise (failure.lowRisk) had a failure target, effort 0-2. The double keeps the layout it is given.
    const head = plan({ withLateral: true, lateralEffort: [0, 2] });
    const generator = recordingGenerator({
      restructure: (args) => ({
        options: [{ id: 'BEGINNER_BAND', prescription: clone({ sessions: args.plan.prescription.sessions, tracks: args.plan.prescription.tracks }), validatorOk: true }],
        recommended: 'BEGINNER_BAND',
      }),
    });
    const screen = { heartCondition: true, chestPainOrDizziness: false, advisedToLimit: false, pregnancy: false, recentSurgery: false };
    const candidate = runRecalc({
      plan: head, exposures: [], runAt: RUN_AT, generator, profileChanges: { health: { screen, flag: false, clearance: 'not_needed' } },
    });
    assert.equal(candidate.plan.profile.health.flag, true, 'the engine re-derives the flag');
    for (const t of Object.values(candidate.plan.prescription.tracks)) {
      if (t.state === 'RETIRED') continue;
      assert.ok(t.rx.effort.rirMin >= 2, `${t.trackId} rx rirMin ${t.rx.effort.rirMin}`);
      assert.ok(t.base.effort.rirMin >= 2, `${t.trackId} base rirMin ${t.base.effort.rirMin}`);
    }
    const [p] = proposalsOf(candidate, 'PROFILE_RESTRUCTURE');
    assert.ok(p, 'a PROFILE_RESTRUCTURE proposal');
    for (const id of ['KEEP_CURRENT', 'UNDO_CHANGE', 'KEEP_AS_IS']) assert.ok(!optionIds(p).includes(id), id);
    covered(head, candidate);
  });

  test('a tuned time model alone (C5, decision-class): KEEP_AS_IS is offered; accepted, it records CAP_OVERRIDE and keeps the plan (edge case 66)', () => {
    // A 45-minute cap; 3 s per rep fits (about 21 min), 30 s per rep does not (about 45.5 min > 42).
    const slow = makeRules({ 'time.secPerRep': 30 });
    const head = plan({ profile: { sessionCapMin: 45 } });
    const gen = () => generatorFor([['FEWER', ['A', 'B', 'C']]], 'FEWER');
    const first = runRecalc({ plan: head, exposures: [], runAt: RUN_AT, rules: slow, generator: gen(), requests: [{ kind: 'APPLY_RULES' }] });
    const [p] = proposalsOf(first, 'PROFILE_RESTRUCTURE');
    assert.ok(p, 'a PROFILE_RESTRUCTURE proposal');
    assert.ok(optionIds(p).includes('KEEP_AS_IS'));
    assert.ok(!optionIds(p).includes('UNDO_CHANGE'), 'nothing in the profile changed');
    const kept = runRecalc({
      plan: head, exposures: [], runAt: RUN_AT, rules: slow, generator: gen(), requests: [{ kind: 'APPLY_RULES' }],
      decisions: { [p.proposalId]: { action: 'accept', option: 'KEEP_AS_IS' } },
    });
    assert.ok(kept.plan.profile.acceptedDecisions.some((d) => d.code === 'CAP_OVERRIDE' && JSON.stringify(d.scope) === '{}'));
    assert.deepEqual(kept.plan.prescription.sessions, head.prescription.sessions);
  });

  test('the same tuned time model in a run that also reports a shorter cap: no KEEP_AS_IS', () => {
    const slow = makeRules({ 'time.secPerRep': 30 });
    const head = plan({ profile: { sessionCapMin: 45 } });
    const candidate = runRecalc({
      plan: head, exposures: [], runAt: RUN_AT, rules: slow, generator: generatorFor([['FEWER', ['A', 'B', 'C']]], 'FEWER'),
      profileChanges: { sessionCapMin: 40 },
    });
    const [p] = proposalsOf(candidate, 'PROFILE_RESTRUCTURE');
    assert.ok(p, 'a PROFILE_RESTRUCTURE proposal');
    assert.ok(!optionIds(p).includes('KEEP_AS_IS'));
  });

  // The cap wins unless the user decides otherwise (BRIEF §1, §6): the generator lays an option out with the volume
  // decisions accepted that the shorter cap forces (DESIGN.md 4.15 GeneratorApi, `profileEffects`) and lists them in
  // `effect.decisions`, and a priced option names the profile fields it changes in `effect.profile` ([GEN 2.12]).
  // Taking an option records both in the candidate's profile, as the user may at build (11.3 step 6, section 9).
  const BELOW = [{ code: 'VOLUME_BELOW_FLOOR', scope: { muscle: 'biceps' } }];
  const effectsGenerator = (options, recommended) => recordingGenerator({
    restructure: (args) => ({
      options: options.map(([id, mutate, effect]) => ({ id, prescription: layout(args, ['A', 'B', 'C'], mutate), validatorOk: true, effect: clone(effect) })),
      recommended,
    }),
  });

  test('a shorter cap (60 -> 20 min) whose layout needs a volume decision: the generator decides, the candidate holds the option within the cap and records the decision', () => {
    const head = plan();
    const generator = effectsGenerator([['GENERATED', twoSets, { sessions: 3, decisions: BELOW }]], 'GENERATED');
    const candidate = runRecalc({ plan: head, exposures: [], runAt: RUN_AT, generator, profileChanges: { sessionCapMin: 20 } });
    assert.equal(generator.calls.find((c) => c.member === 'restructure')?.args.profileEffects, true, 'PROFILE_RESTRUCTURE decides as at build');
    const [p] = proposalsOf(candidate, 'PROFILE_RESTRUCTURE');
    assert.equal(p.recommended, 'GENERATED');
    assert.equal(candidate.plan.profile.sessionCapMin, 20, 'the cap the user asked for is kept');
    assert.deepEqual(candidate.plan.profile.acceptedDecisions, [...head.profile.acceptedDecisions, { ...BELOW[0], choice: 'accept', at: '2026-11-24' }]);
    const item = candidate.changelog.find((c) => c.kind === 'PROFILE_UPDATE' && c.scope.fields.includes('acceptedDecisions'));
    assert.ok(item, 'a PROFILE_UPDATE names acceptedDecisions');
    assert.deepEqual(item.reason.params.decisions, ['VOLUME_BELOW_FLOOR']);
    for (const t of Object.values(candidate.plan.prescription.tracks)) assert.equal(t.rx.sets, 2, `${t.trackId} holds the option`);
    covered(head, candidate);
  });

  test('UNDO_CHANGE after such an option was recommended: no decision is recorded', () => {
    const head = plan();
    const options = [['GENERATED', twoSets, { sessions: 3, decisions: BELOW }]];
    const first = runRecalc({ plan: head, exposures: [], runAt: RUN_AT, generator: effectsGenerator(options, 'GENERATED'), profileChanges: { sessionCapMin: 20 } });
    const id = proposalsOf(first, 'PROFILE_RESTRUCTURE')[0].proposalId;
    const undone = runRecalc({
      plan: head, exposures: [], runAt: RUN_AT, generator: effectsGenerator(options, 'GENERATED'), profileChanges: { sessionCapMin: 20 },
      decisions: { [id]: { action: 'accept', option: 'UNDO_CHANGE' } },
    });
    assert.equal(undone.plan.profile.sessionCapMin, 60);
    assert.deepEqual(undone.plan.profile.acceptedDecisions, head.profile.acceptedDecisions);
  });

  test('a priced option that sets the cap, taken: the profile takes its cap and drops the accepted CAP_OVERRIDE (DESIGN.md C5, 11.3)', () => {
    const override = { code: 'CAP_OVERRIDE', scope: {}, choice: 'keep', value: 65, at: '2026-11-01' };
    const head = plan({ profile: { acceptedDecisions: [override] } });
    const options = [['GENERATED', twoSets, { sessions: 3, decisions: BELOW }], ['CAP_25', () => {}, { label: '25-minute sessions', profile: { sessionCapMin: 25 } }]];
    const first = runRecalc({ plan: head, exposures: [], runAt: RUN_AT, generator: effectsGenerator(options, 'GENERATED'), profileChanges: { sessionCapMin: 20 } });
    const id = proposalsOf(first, 'PROFILE_RESTRUCTURE')[0].proposalId;
    const taken = runRecalc({
      plan: head, exposures: [], runAt: RUN_AT, generator: effectsGenerator(options, 'GENERATED'), profileChanges: { sessionCapMin: 20 },
      decisions: { [id]: { action: 'accept', option: 'CAP_25' } },
    });
    assert.equal(taken.plan.profile.sessionCapMin, 25);
    assert.ok(head.profile.acceptedDecisions.some((d) => d.code === 'CAP_OVERRIDE'), 'the head holds the override');
    assert.deepEqual(taken.plan.profile.acceptedDecisions, head.profile.acceptedDecisions.filter((d) => d.code !== 'CAP_OVERRIDE'),
      'the override goes with the new cap, and the other option\'s decision is not recorded');
    const item = taken.changelog.find((c) => c.kind === 'PROFILE_UPDATE' && c.reason.code === 'PROFILE_CHANGE' && c.rule === 'progression.restructure.profile');
    assert.deepEqual(item?.scope.fields, ['acceptedDecisions', 'sessionCapMin']);
    for (const t of Object.values(taken.plan.prescription.tracks)) assert.equal(t.rx.sets, 3, `${t.trackId} holds CAP_25's layout`);
  });
});

describe('swap requests ([PRO 2.22] step 6, edge case 60)', () => {
  // Bench's swaps reordered so the first listed one is not joint-friendlier: Push Up (home_minimal), Chest Press
  // (Machine) (joint_friendlier), Incline Bench Press (Dumbbell) (same stimulus, joint_friendlier).
  const db = makeDatabase({
    bench_press_barbell: {
      swaps: [
        { entryId: 'push_up', reasons: ['home_minimal'] }, { entryId: 'chest_press_machine', reasons: ['joint_friendlier', 'easier'] },
        { entryId: 'incline_press_dumbbell', reasons: ['same_stimulus_other_equipment', 'joint_friendlier'] },
      ],
    },
  });

  test('a pain swap of A0 takes the joint-friendlier Chest Press (Machine), records USER_REQUEST and the reason; B0 and C0 keep bench', () => {
    const head = plan({ db });
    const candidate = runRecalc({
      plan: head, db, exposures: [], runAt: RUN_AT, generator: recordingGenerator(), requests: [{ kind: 'SWAP', slot: 'A0', reason: 'pain' }],
    });
    const a = candidate.plan.prescription.sessions[0];
    assert.ok(!a.slots.some((s) => s.key === 'A0'), 'A0 is replaced');
    assert.ok(a.slots.some((s) => s.entryId === 'chest_press_machine'));
    assert.equal(slotsOfEntry(candidate, 'bench_press_barbell').length, 2);
    const item = candidate.changelog.find((c) => c.kind === 'SWAP');
    assert.equal(item.reason.code, 'USER_REQUEST');
    assert.equal(item.reason.params.reason, 'pain');
    covered(head, candidate);
  });

  test('with an entryId that passes the pool, that entry is used', () => {
    const candidate = runRecalc({
      plan: plan({ db }), db, exposures: [], runAt: RUN_AT, generator: recordingGenerator(),
      requests: [{ kind: 'SWAP', slot: 'B0', reason: 'dislike', entryId: 'incline_press_dumbbell' }],
    });
    assert.ok(candidate.plan.prescription.sessions[1].slots.some((s) => s.entryId === 'incline_press_dumbbell'));
  });

  test('no eligible swap (the only one is excluded): nothing changes and NO_ELIGIBLE_SWAP is carried', () => {
    const head = plan({ withLateral: true, profile: { preferences: { ...makeProfile().preferences, mustExclude: ['lateral_raise_band'] } } });
    const candidate = runRecalc({
      plan: head, exposures: [], runAt: RUN_AT, generator: recordingGenerator(), requests: [{ kind: 'SWAP', slot: 'A2', reason: 'dislike' }],
    });
    assert.deepEqual(candidate.plan.prescription, head.prescription);
    const carried = JSON.stringify({ suggestions: candidate.suggestions, questions: candidate.questions, proposals: candidate.proposals });
    assert.ok(carried.includes('NO_ELIGIBLE_SWAP'));
  });
});

// A swap replaces the exercise, not the slot's volume (S4-14-R17). The design gives the swapped-in exercise's set count
// nowhere in words; this reading keeps the replaced track's working sets, a top set's back-off sets included ([GEN 2.8],
// 6.6: "Squat (Barbell) strength main, 4 sets: top 3-5, back-off 5-6"; DESIGN.md 4.9 counts every working set), split
// again by the new method. A top-set track stores its sets as the generator lays them out ([GEN 4.2]: "for top_backoff
// the first working set is the top set and backoff holds the back-off range"): rx.sets every working set (plan.schema
// rx.sets "Working sets."), rx.backoff.sets the ones after the top set. An intermediate with a strength goal: Bench Press
// (Barbell) and Squat (Barbell), database-main weight_reps lifts, are top set plus back-off ([PRO 2.3]): 1 top set 3-5
// and 3 back-off sets 5-6, rx.sets 4, in sessions A, B and C. With Incline Bench Press (Dumbbell) made a database-main
// entry, a swap of A0 to it is a top-set track again (4 working sets, 3 of them back-off); Goblet Squat, the squat's
// first database swap, is an accessory, so double progression: 4 sets.
describe('a swap keeps the slot\'s working sets, a top set\'s back-off sets included (S4-14-R17, [PRO 2.22] step 6)', () => {
  const db = makeDatabase({ incline_press_dumbbell: { role: 'main' } });
  function topSetPlan() {
    const top = (templateId, entryId, load, backoffLoad, keys) => makeTrack({
      templateId, entryId, method: 'top_backoff', grid: GRID.BAR, range: [3, 5], effort: [1, 2], sets: 4, load, target: 4,
      topSet: { repRange: [3, 5], target: 4 }, backoff: { sets: 3, repRange: [5, 6], load: backoffLoad }, slots: keys, lastExposureAt: LAST,
    });
    // Back-off loads: floor(L x 71 / 76) on the bar, easier ([PRO 2.9]): 80 kg -> 7473 -> 72.5 kg; 100 kg -> 9342 -> 92.5 kg.
    const tracks = [top('79D0BB3A', 'bench_press_barbell', 8000, 7250, ['A0', 'B0', 'C0']), top('D04AC939', 'squat_barbell', 10000, 9250, ['A1', 'B1', 'C1'])];
    const sessions = ['A', 'B', 'C'].map((k) => makeSession(k, [
      makeSlot({ key: `${k}0`, entryId: 'bench_press_barbell', templateId: '79D0BB3A', scheme: 'top_backoff', restSeconds: 180 }),
      makeSlot({ key: `${k}1`, entryId: 'squat_barbell', templateId: 'D04AC939', scheme: 'top_backoff', restSeconds: 180 }),
    ]));
    return makePlan({
      tracks, sessions, db, profile: { goals: ['strength'] }, planState: { lastEasyWeekEnd: '2026-11-01T09:00:00Z' },
      runtime: { activeFrom: '2026-11-14T10:00:00Z' }, header: { createdAt: '2026-11-21T09:00:00Z' },
    });
  }
  const swapped = () => {
    const head = topSetPlan();
    const candidate = runRecalc({
      plan: head, db, exposures: [], runAt: RUN_AT, generator: recordingGenerator(),
      requests: [{ kind: 'SWAP', slot: 'A0', reason: 'dislike', entryId: 'incline_press_dumbbell' }, { kind: 'SWAP', slot: 'A1', reason: 'dislike' }],
    });
    return { head, candidate };
  };
  const trackOfEntry = (candidate, entryId) => {
    const ids = [...new Set(slotsOfEntry(candidate, entryId).map((s) => s.trackId))];
    assert.equal(ids.length, 1, `one track for ${entryId}`);
    return candidate.plan.prescription.tracks[ids[0]];
  };

  test('a top-set lift swapped for another database-main lift keeps one top set and its three back-off sets', () => {
    const { candidate } = swapped();
    const incline = trackOfEntry(candidate, 'incline_press_dumbbell');
    assert.equal(incline.method, 'top_backoff');
    assert.equal(incline.rx.sets, 4, 'four working sets');
    assert.equal(incline.rx.backoff?.sets, 3, 'three of them back-off sets, after the top set');
  });

  test('a top-set lift swapped for an accessory takes its 4 working sets as double-progression sets', () => {
    const { head, candidate } = swapped();
    const goblet = trackOfEntry(candidate, 'goblet_squat');
    assert.equal(goblet.method, 'double');
    assert.equal(goblet.rx.sets, 4);
    assert.equal(goblet.base.sets, 4);
    assert.equal(slotsOfEntry(candidate, 'bench_press_barbell').length, 2, 'B0 and C0 keep bench');
    assert.equal(slotsOfEntry(candidate, 'squat_barbell').length, 2, 'B1 and C1 keep the squat');
    covered(head, candidate);
  });
});

describe('PAIN with KEEP_REDUCED withheld ([PRO 2.12] PAIN row)', () => {
  // Bench is held for shoulder pain (the head is the candidate of the run that opened the hold). This run reports it
  // "worse" and the skill writes the injury, which a professional restricted for deep shoulder extension (bench's tag),
  // so bench fails the pool. Bench's slots are ones the user swapped in in the app this run (the rebased plan's
  // adoptedSlots), which step 3 never swaps away, so the PAIN proposal stays, and its KEEP_REDUCED fails C2.
  test('KEEP_REDUCED is listed with validatorOk false and blockedBy C2; SWAP is recommended', () => {
    const pain = (status, quality) => ({ pain: [{ region: 'shoulder', status, quality, exercises: [] }] });
    const opened = runRecalc({ plan: plan(), exposures: [], runAt: '2026-11-22T09:00:00Z', checkin: pain('new', 'mild') });
    const candidate = runRecalc({
      plan: commit(opened), exposures: [], runAt: RUN_AT, generator: recordingGenerator(), checkin: pain('worse', 'increasing'),
      profileChanges: { injuries: [injury('shoulder', { restrictionTags: ['deep_shoulder_extension'] })] },
      rebased: { adoptedSlots: ['A0', 'B0', 'C0'] },
    });
    const p = proposalsOf(candidate, 'PAIN').find((x) => x.scope.trackId === BENCH);
    assert.ok(p, 'the PAIN proposal for bench');
    const keep = p.options.find((o) => o.id === 'KEEP_REDUCED');
    assert.equal(keep.validatorOk, false);
    assert.equal(keep.blockedBy, 'C2');
    assert.equal(p.recommended, 'SWAP');
  });
});

describe('the re-fit ([PRO 2.22] step 4): idempotent, and skipped whatever app edits a run adopts (property 11)', () => {
  test('a re-fitted plan re-fits to itself: run again under a changed input (APPLY_RULES), no REFIT and no change', () => {
    const head = plan();
    const first = runRecalc({ plan: head, exposures: [], runAt: RUN_AT, profileChanges: { injuries: [injury('knee')] } });
    assert.ok(first.changelog.some((c) => c.kind === 'REFIT'), 'the first run re-fits the squat');
    // A database release that only rewrites the crunch's note: every input the plan uses is the same.
    const release = makeDatabase({ crunch: { note: { ...toyEntry('crunch').note, setup: 'Lie down, knees bent' } } });
    const again = runRecalc({ plan: commit(first), db: release, exposures: [], runAt: '2026-11-25T09:00:00Z', requests: [{ kind: 'APPLY_RULES' }] });
    assert.ok(!again.changelog.some((c) => c.kind === 'REFIT'), `no REFIT (${again.changelog.map((c) => c.kind).join(', ')})`);
    for (const [id, t] of Object.entries(first.plan.prescription.tracks)) {
      assert.deepEqual(again.plan.prescription.tracks[id].rx, t.rx, `${id} rx`);
      assert.deepEqual(again.plan.prescription.tracks[id].base, t.base, `${id} base`);
    }
    assert.deepEqual(again.plan.prescription.sessions, first.plan.prescription.sessions);
  });

  test('an adopted 90-second rest on bench (compound) with the profile and inputs unchanged: stays 90 s; no REFIT, SAFETY_SWAP or PROFILE_RESTRUCTURE (edge case 70)', () => {
    const head = plan();
    const rebasedPlan = clone(head);
    rebasedPlan.prescription.sessions[0].slots[0].restSeconds = 90;
    rebasedPlan.prescription.sessions[0].slots[0].restSource = 'user';
    const adopted = [{
      scope: { session: 'A', slot: 'A0' }, paths: ['/sessions/0/slots/0/restSeconds', '/sessions/0/slots/0/restSource'], from: { rest: 120 }, to: { rest: 90 },
      reason: { code: 'USER_EDIT', params: {} },
    }];
    const exposure = makeExposure({ id: 'w-1122', slot: 'B0', trackId: BENCH, at: '2026-11-22T17:00:00Z', sets: at(80, 11, 10, 10) });
    const candidate = runRecalc({ plan: head, rebased: { plan: rebasedPlan, adopted }, exposures: [exposure], runAt: RUN_AT });
    assert.equal(candidate.plan.prescription.sessions[0].slots[0].restSeconds, 90);
    for (const kind of ['REFIT', 'SWAP', 'RESTRUCTURE']) assert.ok(!candidate.changelog.some((c) => c.kind === kind), kind);
    assert.equal(candidate.proposals.filter((p) => p.kind === 'SAFETY_SWAP' || p.kind === 'PROFILE_RESTRUCTURE').length, 0);
    covered(head, candidate);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Changed inputs with no profile change (S4-14-RR2-09; [PRO 2.22] steps 3 and 5, edge cases 39 and 66; DESIGN.md
// section 9 "At recalculation", 4.12 inputsHash and stampMatches): a database release, an archived built-in template
// and a lapsed Pro subscription. A changed input alone is nothing new, so each run asks APPLY_RULES. The plan: Bench
// Press (Barbell) 3 x 8-12 at 80 kg and Squat (Barbell) 3 x 6-10 at 100 kg in every session, first applied 10 days
// before the run (no window signal).

const KNEE = injury('knee');
function liftsPlan({ db, keys = ['A', 'B', 'C'], profile = {}, squat = {}, squatSlot = {}, extra = null } = {}) {
  const tracks = [
    makeTrack({ templateId: '79D0BB3A', entryId: 'bench_press_barbell', grid: GRID.BAR, range: [8, 12], load: 8000, target: 10, slots: keys.map((k) => `${k}0`), lastExposureAt: LAST }),
    makeTrack({ templateId: 'D04AC939', entryId: 'squat_barbell', grid: GRID.BAR, range: [6, 10], load: 10000, target: 7, slots: keys.map((k) => `${k}1`), lastExposureAt: LAST, ...squat }),
    ...(extra ? [extra.track] : []),
  ];
  const sessions = keys.map((k) => makeSession(k, [
    makeSlot({ key: `${k}0`, entryId: 'bench_press_barbell', templateId: '79D0BB3A' }),
    makeSlot({ key: `${k}1`, entryId: 'squat_barbell', templateId: 'D04AC939', ...squatSlot }),
    ...(extra && k === extra.session ? [extra.slot] : []),
  ]));
  return makePlan({
    tracks, sessions, db, profile: { schedule: { days: keys.length, reliable: true }, ...profile }, planState: { lastEasyWeekEnd: '2026-11-01T09:00:00Z' },
    runtime: { activeFrom: '2026-11-14T10:00:00Z' }, header: { createdAt: '2026-11-21T09:00:00Z' },
  });
}
const applyRules = (spec) => runRecalc({ exposures: [], runAt: RUN_AT, requests: [{ kind: 'APPLY_RULES' }], ...spec });
const passesUnder = (candidate, { db = makeDatabase(), resolution, account } = {}) => validatePlan(candidate.plan, {
  ...validatorContext(candidate.plan, { db }), ...(resolution ? { resolution } : {}),
  ...(account ? { account: { isPro: account.isPro }, retiredCount: account.otherRoutines } : {}),
});

describe('a database release that raises a joint stress past the injury limit: an INPUT_CHANGE safety swap (edge case 66, [PRO 2.22] step 3)', () => {
  // The head already holds a moderate knee injury (injury.maxStress 2), under which the squat (knee stress 2) passed with
  // its knee caution, one more rep in reserve (2-3) and 95 kg. The release rates its knee stress 3 and lists the squat's
  // swaps as Leg Press ("easier") then Goblet Squat ("joint_friendlier"): for a joint-stress change the joint-friendlier
  // one comes first ([PRO 2.22] step 3). Goblet Squat (knee stress 1, no caution) is a compound accessory for an
  // intermediate: [GEN 2.7]'s 6-10 narrowed by its 8-12 default to 8-10, effort 1-2, the replaced track's 3 sets, and the
  // plan's compound rest, 150 s ([PRO 7]: an engine swap gives its slot the plan's rest).
  const swaps = [{ entryId: 'leg_press', reasons: ['easier'] }, { entryId: 'goblet_squat', reasons: ['joint_friendlier'] }];
  const before = makeDatabase({ squat_barbell: { swaps } });
  const release = makeDatabase({ squat_barbell: { swaps, joints: { ...toyEntry('squat_barbell').joints, knee: 3 } } });
  const injuredHead = () => liftsPlan({
    db: before, profile: { injuries: [KNEE] }, squat: { effort: [2, 3], load: 9500 }, squatSlot: { cautionIds: ['knees_follow_toes'], extraRir: 1 },
  });

  test('the squat slots take Goblet Squat in A, B and C (one new track), with SWAP items of reason INPUT_CHANGE and no profile item', () => {
    const head = injuredHead();
    const candidate = applyRules({ plan: head, db: release });
    assert.equal(slotsOfEntry(candidate, 'squat_barbell').length, 0, 'no active slot keeps the squat');
    assert.equal(slotsOfEntry(candidate, 'leg_press').length, 0, 'the first-listed swap is not joint-friendlier');
    assertOneTrack(candidate, 'goblet_squat', 3);
    for (const s of slotsOfEntry(candidate, 'goblet_squat')) {
      assert.equal(s.restSeconds, 150, `${s.key}: the plan's compound rest`);
      assert.equal(s.restSource, 'plan');
      assert.deepEqual([s.cautionIds, s.extraRir], [[], 0], `${s.key}: knee stress 1 and no knee caution`);
    }
    const goblet = candidate.plan.prescription.tracks[slotsOfEntry(candidate, 'goblet_squat')[0].trackId];
    assert.deepEqual(goblet.base.repRange, [8, 10]);
    assert.deepEqual(goblet.base.effort, { rirMin: 1, rirMax: 2 });
    assert.equal(goblet.rx.sets, 3);
    assert.equal(candidate.plan.prescription.tracks[SQUAT].state, 'RETIRED');
    const swapItems = candidate.changelog.filter((c) => c.kind === 'SWAP');
    assert.ok(swapItems.length >= 1, 'SWAP items explain the swap');
    for (const item of swapItems) assert.equal(item.reason.code, 'INPUT_CHANGE');
    assert.ok(!candidate.changelog.some((c) => c.kind === 'PROFILE_UPDATE'), 'the profile did not change');
    assert.deepEqual(candidate.plan.profile.injuries, [KNEE]);
    covered(head, candidate);
  });

  test('each SAFETY_SWAP lists Leg Press beside the recommended Goblet Squat and nothing that keeps the squat; no restructure; the candidate passes', () => {
    const candidate = applyRules({ plan: injuredHead(), db: release });
    const swapsShown = proposalsOf(candidate, 'SAFETY_SWAP');
    assert.ok(swapsShown.length >= 1, 'a SAFETY_SWAP proposal is shown');
    for (const p of swapsShown) {
      assert.equal(p.options.find((o) => o.id === p.recommended).effect.entryId, 'goblet_squat');
      assert.ok(p.options.some((o) => o.effect?.entryId === 'leg_press'), 'Leg Press is listed');
      assert.ok(!p.options.some((o) => o.effect?.entryId === 'squat_barbell' || /^KEEP/.test(o.id)), 'nothing keeps the squat');
    }
    assert.equal(proposalsOf(candidate, 'PROFILE_RESTRUCTURE').length, 0);
    assert.equal(commit(candidate, { db: release }).validation.passed, true, 'the candidate passes the validator under the release (C2)');
  });
});

describe('a built-in template Hevy archived: an INPUT_CHANGE safety swap (edge cases 39 and 66, [PRO 2.22] step 3, DESIGN.md 4.12 stampMatches)', () => {
  // The re-synced catalog no longer holds the squat's template (its resolution `unavailable`), so the head's stamp no
  // longer matches (an active slot no longer resolves as stamped) and the squat fails the pool (template unavailable).
  const db = makeDatabase();
  const archived = (database) => makeResolution(database, { overrides: { squat_barbell: 'unavailable' } });

  test('the squat slots take Goblet Squat, the first passing database swap; SWAP items INPUT_CHANGE; SAFETY_SWAP lists Leg Press; the candidate passes', () => {
    const head = liftsPlan({ db });
    const resolution = archived(db);
    const candidate = applyRules({ plan: head, db, resolution });
    assert.equal(slotsOfEntry(candidate, 'squat_barbell').length, 0);
    assertOneTrack(candidate, 'goblet_squat', 3);
    assert.equal(candidate.plan.prescription.tracks[SQUAT].state, 'RETIRED');
    const swapItems = candidate.changelog.filter((c) => c.kind === 'SWAP');
    assert.ok(swapItems.length >= 1, 'SWAP items explain the swap');
    for (const item of swapItems) assert.equal(item.reason.code, 'INPUT_CHANGE');
    assert.ok(proposalsOf(candidate, 'SAFETY_SWAP').length >= 1, 'a SAFETY_SWAP proposal is shown');
    for (const p of proposalsOf(candidate, 'SAFETY_SWAP')) assert.ok(p.options.some((o) => o.effect?.entryId === 'leg_press'), 'Leg Press is listed');
    covered(head, candidate);
    assert.equal(passesUnder(candidate, { db, resolution }).passed, true, 'the candidate passes the validator under the archived resolution');
  });

  test('an archived template is neither an injury nor an equipment cause: the database swaps are tried in their own order (Goblet Squat before a joint-friendlier Leg Press)', () => {
    // [PRO 2.22] step 3: "joint_friendlier ones first when the cause is an injury or a joint-stress change and
    // same_stimulus_other_equipment or home_minimal first when it is equipment"; any other cause keeps the database's
    // order. Here the squat lists Goblet Squat (same stimulus, easier) first and Leg Press (joint-friendlier) second.
    const reordered = makeDatabase({
      squat_barbell: { swaps: [{ entryId: 'goblet_squat', reasons: ['same_stimulus_other_equipment', 'easier'] }, { entryId: 'leg_press', reasons: ['joint_friendlier'] }] },
    });
    const candidate = applyRules({ plan: liftsPlan({ db: reordered }), db: reordered, resolution: archived(reordered) });
    assert.equal(slotsOfEntry(candidate, 'leg_press').length, 0, 'Leg Press is not preferred for an archived template');
    assert.equal(slotsOfEntry(candidate, 'goblet_squat').length, 3, 'the first listed swap that passes the pool');
  });
});

describe('a lapsed Pro subscription with four other routines: no option passes C20, so recalculate fails with VALIDATION_FAILED (S4-14-RR2-09, [PRO 2.22] step 5)', () => {
  // The head was validated for a Pro account (its stamp's inputsSha256 carries isPro true); this run's account is free
  // with four other routines, so every layout of at least one routine is over Hevy's free cap of 4 (C20, a block no
  // decision relaxes). Case (b): the generator's options all fail C20, KEEP_CURRENT (the current plan fails),
  // UNDO_CHANGE (nothing in the profile changed) and KEEP_AS_IS (C20 is not decision-class) are not listed, so the
  // preview fails with VALIDATION_FAILED naming C20 (DESIGN.md 5.1: exit 1, details.findings the blocking findings of
  // 4.12 with their code, scope and params; C20's code FREE_ACCOUNT_LIMIT, scope {}), never an engine bug (exit 70).
  const db = makeDatabase();
  const proHead = () => {
    const head = liftsPlan({ db });
    head.validation.inputsSha256 = inputsHashOf({ profile: head.profile, db, isPro: true });
    return head;
  };
  const blockedOptions = recordingGenerator({
    restructure: (args) => {
      const keep = (keys) => {
        const p = clone({ sessions: args.plan.prescription.sessions, tracks: args.plan.prescription.tracks });
        p.sessions = p.sessions.filter((s) => keys.includes(s.key));
        for (const t of Object.values(p.tracks)) t.slots = t.slots.filter((k) => keys.includes(k[0]));
        return p;
      };
      return {
        options: [
          { id: 'TWO_ROUTINES', prescription: keep(['A', 'B']), validatorOk: false, blockedBy: 'C20' },
          { id: 'ONE_ROUTINE', prescription: keep(['A']), validatorOk: false, blockedBy: 'C20' },
        ],
        recommended: 'TWO_ROUTINES',
      };
    },
  });

  test('recalculate throws VALIDATION_FAILED (exit 1) whose details.findings hold C20\'s FREE_ACCOUNT_LIMIT once, with scope {} and params', () => {
    const input = recalcInput({
      plan: proHead(), exposures: [], runAt: RUN_AT, requests: [{ kind: 'APPLY_RULES' }], account: { isPro: false, otherRoutines: 4 }, generator: blockedOptions,
    });
    deepFreeze(input.plan);
    deepFreeze(input.rebased);
    assert.throws(() => api('recalculate')(input), (error) => {
      assert.equal(error?.code, 'VALIDATION_FAILED', `error code (${error?.message})`);
      assert.equal(error.exit, 1, 'a check failed, not an engine bug');
      const findings = error.details?.findings;
      assert.ok(Array.isArray(findings), 'details.findings is an array');
      const cap = findings.filter((f) => f?.code === 'FREE_ACCOUNT_LIMIT');
      assert.equal(cap.length, 1, `C20's finding, once (findings: ${JSON.stringify(findings)})`);
      assert.deepEqual(cap[0].scope, {});
      assert.equal(typeof cap[0].params, 'object');
      assert.notEqual(cap[0].params, null);
      return true;
    });
  });
});

describe('case (b) restructures through validatePlan for C20 and C21 (S4-14-RR2-09, [PRO 2.22] step 5, DESIGN.md 4.15 GeneratorApi failing)', () => {
  test('a lapsed Pro subscription with one other routine and four sessions (5 > 4): the generator is asked with C20 failing; the candidate holds its three-routine option, which passes C20', () => {
    // Its option: sessions A, B and C with 4 sets on each track (weekly chest, quads and glutes 12 sets, inside the
    // intermediate band 10-20). C20 is a block, so no KEEP_AS_IS; the current plan fails, so no KEEP_CURRENT, decline
    // or defer; nothing in the profile changed, so no UNDO_CHANGE.
    const db = makeDatabase();
    const head = liftsPlan({ db, keys: ['A', 'B', 'C', 'D'] });
    head.validation.inputsSha256 = inputsHashOf({ profile: head.profile, db, isPro: true });
    const generator = recordingGenerator({
      restructure: (args) => {
        const p = clone({ sessions: args.plan.prescription.sessions, tracks: args.plan.prescription.tracks });
        p.sessions = p.sessions.filter((s) => s.key !== 'D');
        for (const t of Object.values(p.tracks)) {
          t.slots = t.slots.filter((k) => !k.startsWith('D'));
          t.rx.sets = 4;
          t.base.sets = 4;
        }
        return { options: [{ id: 'THREE_ROUTINES', prescription: p, validatorOk: true }], recommended: 'THREE_ROUTINES' };
      },
    });
    const account = { isPro: false, otherRoutines: 1 };
    const candidate = applyRules({ plan: head, db, account, generator });
    const call = generator.calls.find((c) => c.member === 'restructure');
    assert.equal(call?.args.kind, 'PROFILE_RESTRUCTURE');
    assert.ok(call.args.failing.some((f) => f.code === 'C20' && JSON.stringify(f.scope) === '{}'), `C20 is failing (${JSON.stringify(call.args.failing)})`);
    const [p] = proposalsOf(candidate, 'PROFILE_RESTRUCTURE');
    assert.ok(p, 'a PROFILE_RESTRUCTURE proposal');
    assert.equal(p.recommended, 'THREE_ROUTINES');
    for (const id of ['KEEP_AS_IS', 'KEEP_CURRENT', 'UNDO_CHANGE']) assert.ok(!optionIds(p).includes(id), `${id} is not offered`);
    assert.deepEqual(candidate.plan.prescription.sessions.filter((s) => s.status === 'active').map((s) => s.key), ['A', 'B', 'C']);
    for (const id of [BENCH, SQUAT]) assert.equal(candidate.plan.prescription.tracks[id].rx.sets, 4, `${id} holds the option's 4 sets`);
    covered(head, candidate);
    const result = passesUnder(candidate, { db, account });
    assert.deepEqual(result.blocking, [], 'the candidate passes the validator, C20 included (3 + 1 routines)');
  });

  test('an archived must-include (C21, decision-class) that the safety swap replaces: KEEP_AS_IS is offered; accepted, MUST_INCLUDE_UNAVAILABLE is recorded and the swapped plan passes', () => {
    // Goblet Squat is a must-include in session A (A2). Its template is archived: step 3 swaps it for Leg Press (its
    // first database swap that passes the pool and is not in the session), and the swapped plan lacks the must-include:
    // MUST_INCLUDE_UNAVAILABLE {entryId: goblet_squat}, a decision. No profile change, so the breach is the changed
    // input's alone: KEEP_AS_IS records exactly that decision (DESIGN.md section 9, C21).
    const db = makeDatabase();
    const extra = {
      session: 'A',
      track: makeTrack({ templateId: '3D0C7C75', entryId: 'goblet_squat', grid: GRID.DB, range: [8, 12], load: 2000, target: 10, slots: ['A2'], role: 'accessory', lastExposureAt: LAST }),
      slot: makeSlot({ key: 'A2', entryId: 'goblet_squat', templateId: '3D0C7C75', slotType: 'pinned' }),
    };
    const head = liftsPlan({ db, extra, profile: { preferences: { ...makeProfile().preferences, mustInclude: ['goblet_squat'] } } });
    const resolution = makeResolution(db, { overrides: { goblet_squat: 'unavailable' } });
    const gen = () => recordingGenerator({
      restructure: (args) => ({
        options: [{ id: 'REBUILT', prescription: clone({ sessions: args.plan.prescription.sessions, tracks: args.plan.prescription.tracks }), validatorOk: true }],
        recommended: 'REBUILT',
      }),
    });
    const generator = gen();
    const offer = applyRules({ plan: head, db, resolution, generator });
    const call = generator.calls.find((c) => c.member === 'restructure');
    assert.ok(call?.args.failing.some((f) => f.code === 'C21' && f.finding === 'MUST_INCLUDE_UNAVAILABLE' && f.scope?.entryId === 'goblet_squat'),
      `C21 is failing with its decision code (${JSON.stringify(call?.args.failing)})`);
    const [p] = proposalsOf(offer, 'PROFILE_RESTRUCTURE');
    assert.ok(p, 'a PROFILE_RESTRUCTURE proposal');
    assert.ok(optionIds(p).includes('KEEP_AS_IS'));
    assert.ok(!optionIds(p).includes('UNDO_CHANGE'), 'nothing in the profile changed');
    assert.ok(!optionIds(p).includes('KEEP_CURRENT'), 'the current plan fails C21');
    const kept = applyRules({ plan: head, db, resolution, generator: gen(), decisions: { [p.proposalId]: { action: 'accept', option: 'KEEP_AS_IS' } } });
    assert.ok(kept.plan.profile.acceptedDecisions.some((d) => d.code === 'MUST_INCLUDE_UNAVAILABLE' && JSON.stringify(d.scope) === '{"entryId":"goblet_squat"}'));
    assert.equal(slotsOfEntry(kept, 'goblet_squat').length, 0, 'the archived exercise is swapped out all the same');
    assert.equal(slotsOfEntry(kept, 'leg_press').length, 1, 'Leg Press takes its place in A');
    covered(head, kept);
    assert.deepEqual(passesUnder(kept, { db, resolution }).blocking, [], 'the candidate passes the validator');
  });
});

// Stage 6 finding P5-06 (the lead's rule): an accepted volume decision recorded without its amount covers any shortfall
// of its muscle, whatever band it was taken under. A check-in that moves the band (here intermediate to advanced, a
// higher floor) drops every such decision with the profile change (listed in the PROFILE_UPDATE's decisionsDropped), so
// the deeper shortfall is a decision of this run again; a decision with its amount stays. Undoing the change restores
// them in their place.
describe('a band change drops the volume decisions accepted without their amount (Stage 6 P5-06)', () => {
  const advanced = { experience: { stated: 'advanced', confirmed: 'advanced', returning: false } };
  const valueless = (profile) => profile.acceptedDecisions.filter((d) => d.code.startsWith('VOLUME_') && d.value === undefined);
  const generator = () => recordingGenerator({
    restructure: (args) => ({
      options: [{ id: 'ADVANCED_BAND', prescription: clone({ sessions: args.plan.prescription.sessions, tracks: args.plan.prescription.tracks }), validatorOk: true }],
      recommended: 'ADVANCED_BAND',
    }),
  });

  test('the premise: the settled head holds volume decisions without their amount', () => {
    assert.ok(valueless(plan().profile).length > 0);
  });

  test('intermediate to advanced: they are dropped and named; every other decision stays', () => {
    const head = plan();
    const candidate = runRecalc({ plan: head, exposures: [], runAt: RUN_AT, generator: generator(), profileChanges: advanced });
    assert.deepEqual(valueless(candidate.plan.profile), []);
    const others = (profile) => profile.acceptedDecisions.filter((d) => !d.code.startsWith('VOLUME_'));
    assert.deepEqual(others(candidate.plan.profile), others(head.profile));
    const item = candidate.changelog.find((c) => c.kind === 'PROFILE_UPDATE' && c.reason.code === 'CHECKIN_PROFILE_CHANGE');
    assert.ok(item.scope.fields.includes('acceptedDecisions'));
    assert.deepEqual(item.reason.params.decisionsDropped, valueless(head.profile).map((d) => `${d.code}:${d.scope.muscle}`).sort());
  });

  test('UNDO_CHANGE taken: the head\'s experience and its decisions come back, in their place', () => {
    const head = plan();
    const offer = runRecalc({ plan: head, exposures: [], runAt: RUN_AT, generator: generator(), profileChanges: advanced });
    const [p] = proposalsOf(offer, 'PROFILE_RESTRUCTURE');
    const undo = p.options.find((o) => o.id === 'UNDO_CHANGE');
    assert.ok(undo?.validatorOk, `UNDO_CHANGE is offered (${optionIds(p).join(', ')})`);
    assert.deepEqual(undo.effect.fields, ['experience'], 'the dropped decisions follow the field, never undone alone');
    const undone = runRecalc({
      plan: head, exposures: [], runAt: RUN_AT, generator: generator(), profileChanges: advanced, decisions: { [p.proposalId]: { action: 'accept', option: 'UNDO_CHANGE' } },
    });
    assert.deepEqual(undone.plan.profile.experience, head.profile.experience);
    assert.deepEqual(undone.plan.profile.acceptedDecisions, head.profile.acceptedDecisions);
  });

  test('a check-in that leaves the band alone keeps them', () => {
    const head = plan();
    const candidate = runRecalc({ plan: head, exposures: [], runAt: RUN_AT, generator: generator(), profileChanges: { anythingElse: 'synthetic note' } });
    assert.deepEqual(valueless(candidate.plan.profile), valueless(head.profile));
  });
});
