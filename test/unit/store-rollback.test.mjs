// Tests for buildRollbackCandidate (package S4-15; DESIGN.md 4.14, 8.1 change 72, 10.3; [PRO] 1 item 12, 2.17,
// 2.19 steps 2, 3, 6 and 7, 2.15, E12 rollback variant, E17 "Rollback v7 -> v5" and "Safety carry-over", edge cases
// 41 to 44 and 74, section 7 "Rollback" and properties 8 and 12; REQUIREMENTS R-09-095). Expected values are the
// fixtures' numbers carried through 2.19's rules by hand (for example bench under a re-entry ceiling: min(80 kg
// target, 72.5 kg head) = 72.5 kg).
//
// Readings of points the design leaves open (listed in the package's test report):
// - The result is the Candidate of DESIGN.md 4.15 ({plan, changelog, ...}); its plan carries the whole next plan file.
// - 2.19 step 4 (the re-fit, the note step and the validator) is `rollback-preview`'s, not this function's (DESIGN.md
//   4.14 buildRollbackCandidate), so it is not tested here.
// - "Counters reset" is checked on the streak and no-progress counters; `resets`, `calibrationRuns`, `loadDowns` and
//   `blockBest` are left open.
// - Under a re-entry ceiling only the load is fixed (the lower of the two); the rep target is left open.
// - `heavier` (DESIGN.md 4.14) lists the ids of the tracks in both versions whose restored load is harder than the
//   head's: heavier, or for an assisted exercise less assistance ([PRO] 2.10, [SYN] 7 item 6); its order is not fixed.
// - Under a carried pain hold the load never rises ([PRO] section 7 property 6): a heavier target load gives the
//   head's load.
// - For an assisted exercise, whose load is the assistance, "the lower of the target's and the head's" load under a
//   re-entry ceiling ([PRO] 2.19 step 2) and "never rises" under a pain hold (2.3) compare effective loads, as 2.2 says
//   "harder" and "easier" always do: more assistance is the lower, easier load (S415-RR-06).

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { clone, deepFreeze, fixture, seal, store } from './store-harness.test.mjs';

const E17 = fixture('e17');
const RB = fixture('rollback');

const BENCH = 'tr-79D0BB3A-1';
const PRESS = 'tr-7B8D84E8-1';
const PULL = 'tr-6A6C31A5-1';
const SQUAT = 'tr-D04AC939-1';
const RDL = 'tr-2B4B7310-1';
const LEG_PRESS = 'tr-C7973E0E-1';
const CURL = 'tr-ADA8623C-1';
const IN_BOTH = [BENCH, PRESS, PULL, SQUAT, RDL];

const RESET_COUNTERS = ['belowStreak', 'lighterStreak', 'failStreak', 'noProgress', 'placeholderStreak', 'skipStreak'];

function rollback(head, target, opts) {
  return store('buildRollbackCandidate')(clone(head), clone(target), opts);
}

const loads = (prescription, ids) => Object.fromEntries(ids.map((id) => [id, prescription.tracks[id].rx.load]));
const targets = (prescription, ids) => Object.fromEntries(ids.map((id) => [id, prescription.tracks[id].rx.target]));
const dates = (prescription, ids) =>
  Object.fromEntries(ids.map((id) => [id, [prescription.tracks[id].lastExposureAt, prescription.tracks[id].reentryAt]]));
const trackIds = (prescription) => Object.keys(prescription.tracks).sort();

function assertNoSilentChange(head, candidate) {
  const ops = store('diffPrescriptions')(clone(head.prescription), clone(candidate.plan.prescription));
  assert.deepEqual(store('uncoveredPaths')(ops, clone(candidate.changelog)), [], 'every change has a changelog item');
}

// ---------------------------------------------------------------------------------------------------------------
// E17: Full Body 3x, rollback v7 -> v5 (scope all).

describe('buildRollbackCandidate: E17 rollback v7 -> v5 ([PRO] 2.19, E17)', () => {
  const candidate = () => rollback(E17.v7, E17.v5, { scope: 'all' });

  test("the sessions and slots are v5's: A, B and C again", () => {
    assert.deepEqual(candidate().plan.prescription.sessions, E17.v5.prescription.sessions);
  });

  test("the tracks are v5's, with v5's loads and targets (no ceiling in the head)", () => {
    const p = candidate().plan.prescription;
    assert.deepEqual(trackIds(p), trackIds(E17.v5.prescription));
    assert.deepEqual(loads(p, Object.keys(E17.v5.prescription.tracks)), loads(E17.v5.prescription, Object.keys(E17.v5.prescription.tracks)));
    assert.equal(p.tracks[BENCH].rx.load, 6000);
    assert.equal(p.tracks[BENCH].rx.target, 12);
    assert.deepEqual(p.tracks[BENCH].slots, ['C0']);
  });

  test("tracks in both keep the head's lastExposureAt and reentryAt; a track only in v5 keeps its own", () => {
    const p = candidate().plan.prescription;
    const both = ['tr-D04AC939-1', 'tr-0393F233-1', 'tr-2B4B7310-1', 'tr-6A6C31A5-1', BENCH];
    assert.deepEqual(dates(p, both), dates(E17.v7.prescription, both));
    assert.deepEqual(dates(p, ['tr-37FCC2BB-1']), dates(E17.v5.prescription, ['tr-37FCC2BB-1']));
  });

  test("Hevy bindings, the retired map, the profile and the runtime records stay the head's", () => {
    const plan = candidate().plan;
    assert.deepEqual(plan.hevy, E17.v7.hevy);
    assert.deepEqual(plan.profile, E17.v7.profile);
    for (const key of ['ledger', 'exposures', 'decisions', 'pushed', 'sync', 'snoozes']) {
      assert.deepEqual(plan.runtime[key], E17.v7.runtime[key], `runtime.${key}`);
    }
  });

  test('the new version is a prescription version from source rollback, rollbackOf 5', () => {
    const c = candidate();
    assert.equal(c.plan.header.source, 'rollback');
    assert.equal(c.plan.header.rollbackOf, 5);
    assert.equal(c.kind, 'prescription');
  });

  test('every change is a ROLLBACK item, and the candidate passes the no-silent-change check', () => {
    const c = candidate();
    assert.ok(Array.isArray(c.changelog) && c.changelog.length > 0, 'the rollback lists its changes');
    for (const entry of c.changelog) assert.equal(entry.kind, 'ROLLBACK');
    assertNoSilentChange(E17.v7, c);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// E17 safety carry-over: Upper Lower 2x, head v12 -> target v9.

describe('buildRollbackCandidate: safety carry-over, scope all ([PRO] 2.19 step 2, E17)', () => {
  const candidate = () => rollback(RB.head, RB.target, { scope: 'all' });

  test('the overhead press stays in PAIN_HOLD with its overlay: 50 kg base, rendered 40 kg', () => {
    const p = candidate().plan.prescription;
    assert.equal(p.tracks[PRESS].state, 'PAIN_HOLD');
    assert.equal(p.tracks[PRESS].rx.load, 5000);
    assert.deepEqual(p.overlays['ov-0004'], RB.head.prescription.overlays['ov-0004']);
    const { loadBp } = p.overlays['ov-0004'].effects;
    assert.equal((p.tracks[PRESS].rx.load * loadBp) / 10000, 4000);
  });

  test('bench under a re-entry ceiling: min(80 kg, 72.5 kg) = 72.5 kg, the 80 kg ceiling kept', () => {
    const p = candidate().plan.prescription;
    assert.equal(p.tracks[BENCH].rx.load, 7250);
    assert.equal(p.tracks[BENCH].ceiling, 8000);
  });

  test("every track in both keeps the head's lastExposureAt and reentryAt (no second discount for the same days)", () => {
    const p = candidate().plan.prescription;
    assert.deepEqual(dates(p, IN_BOTH), dates(RB.head.prescription, IN_BOTH));
    assert.equal(p.tracks[SQUAT].reentryAt, '2026-10-16T09:00:00Z');
    assert.equal(p.tracks[BENCH].reentryAt, '2026-10-16T09:00:00Z');
  });

  test("tracks without a ceiling take the target's load and target: squat 105 kg, RDL 90 kg, pulldown 50 kg", () => {
    const p = candidate().plan.prescription;
    assert.deepEqual(loads(p, [SQUAT, RDL, PULL]), { [SQUAT]: 10500, [RDL]: 9000, [PULL]: 5000 });
    assert.deepEqual(targets(p, [SQUAT, RDL, PULL]), { [SQUAT]: 7, [RDL]: 8, [PULL]: 11 });
  });

  test("the structure is the target's: its sessions, the leg press back, the head's curl gone", () => {
    const p = candidate().plan.prescription;
    assert.deepEqual(p.sessions, RB.target.prescription.sessions);
    assert.deepEqual(trackIds(p), trackIds(RB.target.prescription));
    assert.ok(!(CURL in p.tracks));
    assert.equal(p.tracks[LEG_PRESS].rx.load, RB.target.prescription.tracks[LEG_PRESS].rx.load);
    assert.deepEqual(dates(p, [LEG_PRESS]), dates(RB.target.prescription, [LEG_PRESS]));
  });

  test('counters reset, so every track starts a new block', () => {
    const p = candidate().plan.prescription;
    for (const [id, t] of Object.entries(p.tracks)) {
      for (const key of RESET_COUNTERS) assert.equal(t.counters[key], 0, `${id} counters.${key}`);
      assert.equal(t.counters.noProgressSince, null, `${id} counters.noProgressSince`);
    }
  });

  test('STALLED and SKIP_REVIEW become PROGRESSING', () => {
    const p = candidate().plan.prescription;
    assert.equal(p.tracks[RDL].state, 'PROGRESSING');
    assert.equal(p.tracks[PULL].state, 'PROGRESSING');
  });

  test("open proposals are cleared; snoozes, the profile, Hevy bindings and runtime records stay the head's", () => {
    const plan = candidate().plan;
    const open = Object.values(plan.runtime.proposals ?? {}).filter((proposal) => proposal.status === 'open');
    assert.deepEqual(open, []);
    assert.deepEqual(plan.runtime.snoozes, RB.head.runtime.snoozes);
    assert.deepEqual(plan.profile, RB.head.profile);
    assert.deepEqual(plan.hevy, RB.head.hevy);
    for (const key of ['ledger', 'exposures', 'decisions', 'pushed']) {
      assert.deepEqual(plan.runtime[key], RB.head.runtime[key], `runtime.${key}`);
    }
  });

  test('source rollback, rollbackOf 9; ROLLBACK items only; no silent change', () => {
    const c = candidate();
    assert.equal(c.plan.header.source, 'rollback');
    assert.equal(c.plan.header.rollbackOf, 9);
    assert.ok(c.changelog.length > 0);
    for (const entry of c.changelog) assert.equal(entry.kind, 'ROLLBACK');
    assertNoSilentChange(RB.head, c);
  });
});

describe('buildRollbackCandidate: temporary states ([PRO] 2.19 step 2, edge cases 42 and 43)', () => {
  function inEasyWeek(plan) {
    const out = clone(plan);
    out.prescription.overlays['ov-0005'] = {
      kind: 'EASY_WEEK',
      scope: 'plan',
      effects: { setsBp: 5000, loadBp: 9000, rirAdd: 2 },
      expires: { sessions: 2, days: 7 },
      progress: { sessions: 1 },
      appliedIn: plan.header.version,
      appliedAt: plan.header.createdAt,
      reason: { code: 'BROAD_DROP', params: { regressing: 3, eligible: 5 } },
    };
    out.prescription.planState.state = 'EASY_WEEK';
    return seal(out);
  }

  function assertEasyWeekEnded(p) {
    const kinds = Object.values(p.overlays).map((overlay) => overlay.kind);
    assert.ok(!kinds.includes('EASY_WEEK'), 'no easy week survives');
    assert.notEqual(p.planState.state, 'EASY_WEEK');
  }

  test('an easy week in the head ends; the pain hold stays (edge case 42)', () => {
    const p = rollback(inEasyWeek(RB.head), RB.target, { scope: 'all' }).plan.prescription;
    assertEasyWeekEnded(p);
    assert.deepEqual(p.overlays['ov-0004'], RB.head.prescription.overlays['ov-0004']);
    assert.equal(p.tracks[PRESS].state, 'PAIN_HOLD');
  });

  test("an easy week ends with --scope loads too, which keeps the head's structure", () => {
    const p = rollback(inEasyWeek(RB.head), RB.target, { scope: 'loads' }).plan.prescription;
    assertEasyWeekEnded(p);
    assert.deepEqual(p.overlays['ov-0004'], RB.head.prescription.overlays['ov-0004']);
  });

  test('an easy week recorded in the target version does not come back', () => {
    const p = rollback(RB.head, inEasyWeek(RB.target), { scope: 'all' }).plan.prescription;
    assertEasyWeekEnded(p);
    assert.equal(p.tracks[PRESS].state, 'PAIN_HOLD');
  });

  test('a pain hold on a track the candidate does not hold is not carried', () => {
    const head = clone(RB.head);
    head.prescription.tracks[CURL].state = 'PAIN_HOLD';
    head.prescription.overlays['ov-0006'] = {
      ...clone(RB.head.prescription.overlays['ov-0004']),
      scope: { tracks: [CURL] },
    };
    seal(head);
    const p = rollback(head, RB.target, { scope: 'all' }).plan.prescription;
    assert.ok(!(CURL in p.tracks));
    assert.ok(!('ov-0006' in p.overlays));
    for (const overlay of Object.values(p.overlays)) {
      if (overlay.scope && typeof overlay.scope === 'object') assert.ok(!overlay.scope.tracks.includes(CURL));
    }
  });

  test("the target's own pain hold does not come back when the head has none (current safety knowledge wins)", () => {
    const head = clone(RB.head);
    delete head.prescription.overlays['ov-0004'];
    head.prescription.tracks[PRESS].state = 'PROGRESSING';
    seal(head);
    const target = clone(RB.target);
    target.prescription.tracks[PRESS].state = 'PAIN_HOLD';
    target.prescription.overlays['ov-0002'] = {
      ...clone(RB.head.prescription.overlays['ov-0004']),
      appliedIn: 8,
      appliedAt: '2026-08-28T10:00:00Z',
    };
    seal(target);
    const p = rollback(head, target, { scope: 'all' }).plan.prescription;
    assert.deepEqual(Object.values(p.overlays).filter((overlay) => overlay.kind === 'PAIN_REDUCTION'), []);
    assert.notEqual(p.tracks[PRESS].state, 'PAIN_HOLD');
  });

  test("E12 rollback variant: after a build-back to 80 kg (ceiling cleared), the head's dates are kept (edge case 74)", () => {
    const head = clone(RB.head);
    Object.assign(head.prescription.tracks[BENCH], {
      ceiling: null,
      lastExposureAt: '2026-11-08T18:00:00+00:00',
      reentryAt: '2026-10-16T09:00:00Z',
    });
    head.prescription.tracks[BENCH].rx.load = 8000;
    seal(head);
    const p = rollback(head, RB.target, { scope: 'all' }).plan.prescription;
    assert.equal(p.tracks[BENCH].lastExposureAt, '2026-11-08T18:00:00+00:00');
    assert.equal(p.tracks[BENCH].reentryAt, '2026-10-16T09:00:00Z');
    assert.equal(p.tracks[BENCH].ceiling, null);
    assert.equal(p.tracks[BENCH].rx.load, 8000);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Scopes ([PRO] 2.19 step 3).

describe('buildRollbackCandidate: scopes ([PRO] 2.19 step 3)', () => {
  test("structure: sessions, slots and tracks from the target; loads and targets from the head for tracks in both", () => {
    const c = rollback(RB.head, RB.target, { scope: 'structure' });
    const p = c.plan.prescription;
    assert.deepEqual(p.sessions, RB.target.prescription.sessions);
    assert.deepEqual(trackIds(p), trackIds(RB.target.prescription));
    assert.deepEqual(loads(p, IN_BOTH), loads(RB.head.prescription, IN_BOTH));
    assert.deepEqual(targets(p, IN_BOTH), targets(RB.head.prescription, IN_BOTH));
    assert.equal(p.tracks[PULL].rx.sets, 4, "the pulldown's set count is structure: the target's");
    assert.equal(p.tracks[LEG_PRESS].rx.load, RB.target.prescription.tracks[LEG_PRESS].rx.load);
    assert.deepEqual(dates(p, IN_BOTH), dates(RB.head.prescription, IN_BOTH));
    assert.equal(p.tracks[BENCH].ceiling, 8000);
    assert.equal(p.tracks[PRESS].state, 'PAIN_HOLD');
    assert.ok('ov-0004' in p.overlays);
    assertNoSilentChange(RB.head, c);
  });

  test("loads: the head's structure; loads and targets from the target for tracks in both, under the ceiling rule", () => {
    const c = rollback(RB.head, RB.target, { scope: 'loads' });
    const p = c.plan.prescription;
    assert.deepEqual(p.sessions, RB.head.prescription.sessions);
    assert.deepEqual(trackIds(p), trackIds(RB.head.prescription));
    assert.deepEqual(loads(p, IN_BOTH), { [BENCH]: 7250, [PRESS]: 5000, [PULL]: 5000, [SQUAT]: 10500, [RDL]: 9000 });
    assert.deepEqual(targets(p, [PRESS, PULL, SQUAT, RDL]), { [PRESS]: 9, [PULL]: 11, [SQUAT]: 7, [RDL]: 8 });
    assert.equal(p.tracks[PULL].rx.sets, 3, "the pulldown's set count is structure: the head's");
    assert.deepEqual(p.tracks[CURL].rx, RB.head.prescription.tracks[CURL].rx);
    assert.equal(p.tracks[BENCH].ceiling, 8000);
    assert.deepEqual(dates(p, IN_BOTH), dates(RB.head.prescription, IN_BOTH));
    assert.equal(p.tracks[PRESS].state, 'PAIN_HOLD');
    assert.ok('ov-0004' in p.overlays);
    assertNoSilentChange(RB.head, c);
  });

  test('loads with --track: only that track takes the target load and target ("undo that load change")', () => {
    const c = rollback(RB.head, RB.target, { scope: 'loads', trackId: SQUAT });
    const p = c.plan.prescription;
    assert.deepEqual(p.sessions, RB.head.prescription.sessions);
    assert.deepEqual(loads(p, [...IN_BOTH, CURL]), {
      [BENCH]: 7250,
      [PRESS]: 5000,
      [PULL]: 5500,
      [SQUAT]: 10500,
      [RDL]: 8500,
      [CURL]: 2000,
    });
    assert.deepEqual(targets(p, [BENCH, PRESS, PULL, SQUAT, RDL]), { [BENCH]: 8, [PRESS]: 8, [PULL]: 10, [SQUAT]: 7, [RDL]: 8 });
    assert.deepEqual(dates(p, IN_BOTH), dates(RB.head.prescription, IN_BOTH));
    assertNoSilentChange(RB.head, c);
  });

  test("a pair the user formed: all and structure restore the target's pair with its source; loads keeps the head's pairs (6c; 2.19 steps 3, 4)", () => {
    const pairOf = (session) => session.slots.filter((s) => s.supersetGroup !== null).map((s) => [s.key, s.supersetGroup, s.supersetSource]);
    const target = clone(RB.target);
    for (const slot of target.prescription.sessions[0].slots.slice(0, 2)) {
      slot.supersetGroup = 0;
      slot.supersetSource = 'user';
    }
    seal(target);
    for (const scope of ['all', 'structure']) {
      const c = rollback(RB.head, target, { scope });
      assert.deepEqual(pairOf(c.plan.prescription.sessions[0]), [['A0', 0, 'user'], ['A1', 0, 'user']], `${scope}: the pair comes back with its source`);
      assertNoSilentChange(RB.head, c);
    }
    assert.deepEqual(rollback(RB.head, target, { scope: 'loads' }).plan.prescription.sessions, RB.head.prescription.sessions, "loads: the head's pairs");
    const head = clone(RB.head);
    for (const slot of head.prescription.sessions[0].slots.slice(2, 4)) {
      slot.supersetGroup = 0;
      slot.supersetSource = 'user';
    }
    seal(head);
    const kept = rollback(head, RB.target, { scope: 'loads' });
    assert.deepEqual(pairOf(kept.plan.prescription.sessions[0]), [['A2', 0, 'user'], ['A3', 0, 'user']], "loads keeps the head's own pair and source");
    const restored = rollback(head, RB.target, { scope: 'all' });
    assert.deepEqual(pairOf(restored.plan.prescription.sessions[0]), [], "all restores the target's slots, which hold no pair");
    assertNoSilentChange(head, restored);
  });

  test('loads with --track on a track under a ceiling keeps the lower load and the ceiling', () => {
    const p = rollback(RB.head, RB.target, { scope: 'loads', trackId: BENCH }).plan.prescription;
    assert.equal(p.tracks[BENCH].rx.load, 7250);
    assert.equal(p.tracks[BENCH].ceiling, 8000);
    assert.equal(p.tracks[SQUAT].rx.load, 10000);
  });
});

describe('buildRollbackCandidate: purity', () => {
  test('does not modify the head or the target, and gives the same candidate twice', () => {
    const head = deepFreeze(clone(RB.head));
    const target = deepFreeze(clone(RB.target));
    const first = store('buildRollbackCandidate')(head, target, { scope: 'all' });
    const second = store('buildRollbackCandidate')(head, target, { scope: 'all' });
    assert.deepEqual(first, second);
    assert.deepEqual(head, RB.head);
    assert.deepEqual(target, RB.target);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Restored loads harder than the head's ([PRO] 2.19 step 6; DESIGN.md 4.14 `heavier`).

describe("buildRollbackCandidate: heavier lists the restored loads harder than the head's ([PRO] 2.19 step 6, DESIGN.md 4.14)", () => {
  const heavierOf = (head, target, opts) => [...rollback(head, target, opts).heavier].sort();

  test('E17 v7 -> v5: the bench goes back from 62.5 kg to 60 kg, nothing is heavier', () => {
    assert.deepEqual(heavierOf(E17.v7, E17.v5, { scope: 'all' }), []);
  });

  test('the safety carry-over, scope all: squat 100 -> 105 kg and RDL 85 -> 90 kg; not the bench (ceiling kept), the press (held), the pulldown (lighter) or the leg press (no head load)', () => {
    assert.deepEqual(heavierOf(RB.head, RB.target, { scope: 'all' }), [RDL, SQUAT].sort());
  });

  test("scope structure keeps the head's loads, so nothing is heavier; scope loads restores the same two; --track only that one", () => {
    assert.deepEqual(heavierOf(RB.head, RB.target, { scope: 'structure' }), []);
    assert.deepEqual(heavierOf(RB.head, RB.target, { scope: 'loads' }), [RDL, SQUAT].sort());
    assert.deepEqual(heavierOf(RB.head, RB.target, { scope: 'loads', trackId: SQUAT }), [SQUAT]);
    assert.deepEqual(heavierOf(RB.head, RB.target, { scope: 'loads', trackId: PULL }), []);
  });

  /** The pulldown as an assisted exercise in both versions: its load is the assistance. */
  function assisted(head, target, { headLoad, targetLoad }) {
    const pair = [clone(head), clone(target)];
    for (const [plan, load] of [[pair[0], headLoad], [pair[1], targetLoad]]) {
      const track = plan.prescription.tracks[PULL];
      track.templateType = 'bodyweight_assisted';
      track.rx.load = load;
      for (const s of plan.prescription.sessions) for (const slot of s.slots) if (slot.trackId === PULL) slot.templateType = 'bodyweight_assisted';
      seal(plan);
    }
    return pair;
  }

  test('an assisted exercise restored with less assistance is harder, so it is listed; more assistance is not (S415-R03)', () => {
    const [lessHead, lessTarget] = assisted(RB.head, RB.target, { headLoad: 3000, targetLoad: 2000 });
    assert.ok(heavierOf(lessHead, lessTarget, { scope: 'all' }).includes(PULL), '30 kg of assistance in the head, 20 kg restored: harder');
    const [moreHead, moreTarget] = assisted(RB.head, RB.target, { headLoad: 2000, targetLoad: 3000 });
    assert.ok(!heavierOf(moreHead, moreTarget, { scope: 'all' }).includes(PULL), '20 kg of assistance in the head, 30 kg restored: easier');
  });
});

describe('buildRollbackCandidate: a carried pain hold never raises the load ([PRO] 2.19 step 2, section 7 property 6; S415-R07)', () => {
  function heavierTargetPress() {
    const target = clone(RB.target);
    target.prescription.tracks[PRESS].rx.load = 5500;
    return seal(target);
  }

  for (const scope of ['all', 'loads']) {
    test(`scope ${scope}: the press stays at the head's 50 kg under PAIN_HOLD, although the target held 55 kg`, () => {
      const c = rollback(RB.head, heavierTargetPress(), { scope });
      const p = c.plan.prescription;
      assert.equal(p.tracks[PRESS].state, 'PAIN_HOLD');
      assert.equal(p.tracks[PRESS].rx.load, 5000);
      assert.ok(!c.heavier.includes(PRESS), 'so it is not heavier either');
      assertNoSilentChange(RB.head, c);
    });
  }

  test('a lighter target load under the hold is taken (it does not rise)', () => {
    const target = clone(RB.target);
    target.prescription.tracks[PRESS].rx.load = 4500;
    seal(target);
    const p = rollback(RB.head, target, { scope: 'all' }).plan.prescription;
    assert.ok(p.tracks[PRESS].rx.load <= 5000);
    assert.equal(p.tracks[PRESS].state, 'PAIN_HOLD');
  });
});

describe('buildRollbackCandidate: an assisted exercise under a pain hold or a re-entry ceiling takes the load with more assistance ([PRO] 2.2, 2.3, 2.10, 2.19 step 2; S415-RR-06)', () => {
  const HEAD_ASSISTANCE = 3000;
  const CEILING = 2000;
  const HOLDS = { ceiling: "the head's re-entry ceiling", pain: 'a carried pain hold' };

  /**
   * The pulldown as a bodyweight_assisted exercise in both versions, its load the assistance: 30 kg in the head and
   * `targetLoad` in the target. The head holds it under `hold`: a re-entry ceiling (the 20 kg of assistance it was
   * done with before the break, harder than the discounted 30 kg; 2.15) or the press's pain overlay, which then covers
   * it too, in PAIN_HOLD.
   */
  function assistedUnder(hold, targetLoad) {
    const head = clone(RB.head);
    const target = clone(RB.target);
    for (const [plan, load] of [[head, HEAD_ASSISTANCE], [target, targetLoad]]) {
      const track = plan.prescription.tracks[PULL];
      track.templateType = 'bodyweight_assisted';
      track.rx.load = load;
      for (const s of plan.prescription.sessions) for (const slot of s.slots) if (slot.trackId === PULL) slot.templateType = 'bodyweight_assisted';
    }
    const held = head.prescription.tracks[PULL];
    if (hold === 'ceiling') {
      Object.assign(held, { ceiling: CEILING, reentryAt: '2026-10-16T09:00:00Z' });
    } else {
      held.state = 'PAIN_HOLD';
      head.prescription.overlays['ov-0004'].scope.tracks = [PULL, PRESS].sort();
    }
    return [seal(head), seal(target)];
  }

  function assertHold(hold, c) {
    const p = c.plan.prescription;
    if (hold === 'ceiling') {
      assert.equal(p.tracks[PULL].ceiling, CEILING, "the head's ceiling is kept");
    } else {
      assert.equal(p.tracks[PULL].state, 'PAIN_HOLD', 'the pain hold is carried');
      assert.ok(p.overlays['ov-0004'].scope.tracks.includes(PULL), 'with its overlay');
    }
  }

  for (const hold of ['ceiling', 'pain']) {
    for (const scope of ['all', 'loads']) {
      test(`${HOLDS[hold]}, scope ${scope}: 20 kg of assistance restored is harder than the head's 30 kg, so the head's 30 kg stays`, () => {
        const [head, target] = assistedUnder(hold, 2000);
        const c = rollback(head, target, { scope });
        assert.equal(c.plan.prescription.tracks[PULL].rx.load, HEAD_ASSISTANCE);
        assertHold(hold, c);
        assert.ok(!c.heavier.includes(PULL), 'nothing harder than the head is restored, so it is not flagged');
        assertNoSilentChange(head, c);
      });

      test(`${HOLDS[hold]}, scope ${scope}: 40 kg of assistance restored is easier than the head's 30 kg, so it is taken`, () => {
        const [head, target] = assistedUnder(hold, 4000);
        const c = rollback(head, target, { scope });
        assert.equal(c.plan.prescription.tracks[PULL].rx.load, 4000);
        assertHold(hold, c);
        assert.ok(!c.heavier.includes(PULL), 'more assistance is easier, so it is not flagged');
        assertNoSilentChange(head, c);
      });
    }
  }
});

describe("buildRollbackCandidate: rests come back with their source; --scope loads keeps the head's (6c restSource; [PRO] 2.19 steps 3 and 4, section 7 Rollback)", () => {
  const restOf = (session, key) => {
    const slot = session.slots.find((s) => s.key === key);
    return [slot.restSeconds, slot.restSource];
  };

  test("a rest the user set in the target version comes back as theirs with all and structure; loads keeps the head's plan rest", () => {
    const target = clone(RB.target);
    const slot = target.prescription.sessions[0].slots[2];
    slot.restSeconds = 90;
    slot.restSource = 'user';
    seal(target);
    for (const scope of ['all', 'structure']) {
      const c = rollback(RB.head, target, { scope });
      assert.deepEqual(restOf(c.plan.prescription.sessions[0], 'A2'), [90, 'user'], `${scope}: 90 s, the user's`);
      assertNoSilentChange(RB.head, c);
    }
    assert.deepEqual(restOf(rollback(RB.head, target, { scope: 'loads' }).plan.prescription.sessions[0], 'A2'), [120, 'plan']);
  });

  test("a rest the user set in the head stays with --scope loads, and all restores the target's plan rest", () => {
    const head = clone(RB.head);
    const slot = head.prescription.sessions[0].slots[2];
    slot.restSeconds = 100;
    slot.restSource = 'user';
    seal(head);
    assert.deepEqual(restOf(rollback(head, RB.target, { scope: 'loads' }).plan.prescription.sessions[0], 'A2'), [100, 'user']);
    const c = rollback(head, RB.target, { scope: 'all' });
    assert.deepEqual(restOf(c.plan.prescription.sessions[0], 'A2'), [120, 'plan']);
    assertNoSilentChange(head, c);
  });
});
