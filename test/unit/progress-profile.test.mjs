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
// The pool is the generator's (GEN 2.2). These runs give no taxonomy, so the engine checks the safety tests one entry
// can be checked against (injury tags and stress, health, must-exclude) itself, and equipment removals come from the
// injected generator's buildPool (recordingGenerator's `removed`), which is what GEN 2.2 removes for the stated
// equipment.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import {
  GRID, at, clone, makeDatabase, makeExposure, makePlan, makeProfile, makeRules, makeSession, makeSlot, makeTrack,
  recordingGenerator, runRecalc, toyEntry, uncoveredPaths,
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

function plan({ db, withLateral = false, lateralEffort = [1, 2], sessionKeys = ['A', 'B', 'C'], profile = {}, bench = {}, overlays = {}, runtime = {} } = {}) {
  const slotsOf = (k) => [`${k}0`];
  const tracks = [
    makeTrack({ templateId: '79D0BB3A', entryId: 'bench_press_barbell', grid: GRID.BAR, range: [8, 12], effort: [1, 2], load: 8000, target: 10, slots: sessionKeys.flatMap(slotsOf), lastExposureAt: LAST, ...bench }),
    makeTrack({ templateId: 'D04AC939', entryId: 'squat_barbell', grid: GRID.BAR, range: [6, 10], effort: [1, 2], load: 10000, target: 7, slots: sessionKeys.map((k) => `${k}1`), lastExposureAt: LAST }),
  ];
  if (withLateral) {
    tracks.push(makeTrack({
      templateId: '422B08F1', entryId: 'lateral_raise_dumbbell', grid: GRID.DB, range: [10, 15], effort: lateralEffort, repsCap: 30, load: 800,
      target: 12, shownTop: 21, slots: sessionKeys.map((k) => `${k}2`), role: 'accessory', lastExposureAt: LAST,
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
    assert.ok(!generator.calls.some((c) => c.member === 'restructure'));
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
  const supersets = (p) => { for (const s of p.sessions) for (const slot of s.slots) { slot.supersetGroup = 0; slot.restSeconds = 60; } };

  test('a shorter cap (60 -> 20 min; each session needs about 21 min): the recommended option, UNDO_CHANGE, no KEEP_CURRENT or KEEP_AS_IS', () => {
    const head = plan();
    const generator = generatorFor([['SUPERSETS', ['A', 'B', 'C'], supersets], ['SAME', ['A', 'B', 'C']]], 'SUPERSETS');
    const candidate = runRecalc({ plan: head, exposures: [], runAt: RUN_AT, generator, profileChanges: { sessionCapMin: 20 } });
    assert.equal(generator.calls.find((c) => c.member === 'restructure')?.args.kind, 'PROFILE_RESTRUCTURE');
    const [p] = proposalsOf(candidate, 'PROFILE_RESTRUCTURE');
    assert.ok(p, 'a PROFILE_RESTRUCTURE proposal');
    assert.equal(p.recommended, 'SUPERSETS');
    assert.ok(optionIds(p).includes('UNDO_CHANGE'));
    assert.ok(!optionIds(p).includes('KEEP_CURRENT'), 'the current plan fails C5 under the new cap');
    assert.ok(!optionIds(p).includes('KEEP_AS_IS'), 'a reported shorter cap is met or undone, never overridden');
    for (const s of candidate.plan.prescription.sessions) for (const slot of s.slots) assert.equal(slot.supersetGroup, 0, `${slot.key} is in the superset`);
    assert.equal(candidate.plan.profile.sessionCapMin, 20);
    covered(head, candidate);
  });

  test('the shorter cap with a decline: decline is not offered, so the candidate still holds the recommended option', () => {
    const head = plan();
    const options = [['SUPERSETS', ['A', 'B', 'C'], supersets]];
    const first = runRecalc({ plan: head, exposures: [], runAt: RUN_AT, generator: generatorFor(options, 'SUPERSETS'), profileChanges: { sessionCapMin: 20 } });
    const id = proposalsOf(first, 'PROFILE_RESTRUCTURE')[0].proposalId;
    const declined = runRecalc({
      plan: head, exposures: [], runAt: RUN_AT, generator: generatorFor(options, 'SUPERSETS'), profileChanges: { sessionCapMin: 20 },
      decisions: { [id]: { action: 'decline' } },
    });
    assert.ok(declined.plan.prescription.sessions.every((s) => s.slots.every((slot) => slot.supersetGroup === 0)));
  });

  test("UNDO_CHANGE keeps the head's cap and the current plan, with no PROFILE_UPDATE for sessionCapMin", () => {
    const head = plan();
    const options = [['SUPERSETS', ['A', 'B', 'C'], supersets]];
    const first = runRecalc({ plan: head, exposures: [], runAt: RUN_AT, generator: generatorFor(options, 'SUPERSETS'), profileChanges: { sessionCapMin: 20 } });
    const id = proposalsOf(first, 'PROFILE_RESTRUCTURE')[0].proposalId;
    const undone = runRecalc({
      plan: head, exposures: [], runAt: RUN_AT, generator: generatorFor(options, 'SUPERSETS'), profileChanges: { sessionCapMin: 20 },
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

describe('PAIN with KEEP_REDUCED withheld ([PRO 2.12] PAIN row)', () => {
  // Bench is held for shoulder pain (the head is the candidate of the run that opened the hold). This run reports it
  // "worse" and the skill writes the injury, which a professional restricted for deep shoulder extension (bench's tag),
  // so bench fails the pool. Bench's slots are ones the user swapped in in the app this run (the rebased plan's
  // adoptedSlots), which step 3 never swaps away, so the PAIN proposal stays, and its KEEP_REDUCED fails C2.
  test('KEEP_REDUCED is listed with validatorOk false and blockedBy C2; SWAP is recommended', () => {
    const pain = (status, quality) => ({ pain: [{ region: 'shoulder', status, quality, exercises: [] }] });
    const opened = runRecalc({ plan: plan(), exposures: [], runAt: '2026-11-22T09:00:00Z', checkin: pain('new', 'mild') });
    const candidate = runRecalc({
      plan: opened.plan, exposures: [], runAt: RUN_AT, generator: recordingGenerator(), checkin: pain('worse', 'increasing'),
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
    const again = runRecalc({ plan: first.plan, db: release, exposures: [], runAt: '2026-11-25T09:00:00Z', requests: [{ kind: 'APPLY_RULES' }] });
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
