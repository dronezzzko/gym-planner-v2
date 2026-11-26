// planSignals (DESIGN.md 4.15 "(plan, {runAt, exposures}, R) => Signals"; [PRO 2.13], E13; rules signals.*,
// easyWeek.plannedEveryWeeks). The window is the 28 days before runAt, starting no earlier than the plan's first
// apply (runtime.activeFrom); window signals need at least 14 days.
//   adherence = plan sessions performed in the window / floor(daysPerWeek x windowDays / 7); missed = expected -
//   performed; a plan session is a workout with a plan routine id (the ledger's routineId bound to a session).
//   broadDrop: eligible = active tracks with a usable exposure in the last 14 days and at least 3 earlier usable
//   exposures; a track regresses when its latest exposure is BELOW or its latest e1RM is below 95 % of the median of
//   its previous 3; holds when at least 3 are eligible, at least half regress and the regressing tracks' latest
//   exposures come from at least 2 workouts ("one bad day is not a trend").
//   stalledShare = stalled active tracks / active tracks. plannedEasyDue = intermediate or advanced and at least 6
//   weeks since the last easy week ended (or since the first apply).
// The e1RM of an exposure is the shared relation on its best evaluated set with rirMin when no RPE is logged.
//
// Signals is not spelled out beyond [PRO 2.13]'s table; it is read as an object with those names as fields. The
// history the signals read is given both as ctx.exposures and as the plan's runtime.exposures (the same keys), with
// the matching ledger entries. overCap needs session durations, which DESIGN.md 4.15's ctx ({runAt, exposures}) does
// not carry; they are given as ctx.workouts ({id, startTime, endTime, routineId}), as the package reads them.
//   overCap: among the last 6 plan sessions lasting at most 3 x the cap (longer means a timer left running), at least
//   3 needed: the share lasting more than the cap x 1.10.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import {
  GRID, R, api, at, clone, deepFreeze, ledgerEntry, makeExposure, makePlan, makeSession, makeSlot, makeTrack, planProblems,
} from './progress-harness.test.mjs';

const RUN_AT = '2026-11-24T09:00:00Z';
const DAY = 86400000;
const daysBefore = (n, hour = 17) => new Date(Date.parse(RUN_AT) - n * DAY + (hour - 9) * 3600000).toISOString();

function signals(plan, exposures, runAt = RUN_AT) {
  assert.deepEqual(planProblems(plan), [], 'the test plan matches plan.schema.json');
  return api('planSignals')(deepFreeze(clone(plan)), deepFreeze({ runAt, exposures: clone(exposures) }), R);
}

// Four sessions A to D (one bench slot each on its own track), four days a week.
function adherencePlan({ days = 4, activeFrom = '2026-09-01T10:00:00Z', workouts }) {
  const keys = ['A', 'B', 'C', 'D'];
  const templates = ['79D0BB3A', 'D04AC939', '6A6C31A5', '7B8D84E8'];
  const tracks = templates.map((t, i) => makeTrack({ templateId: t, grid: GRID.BAR, range: [8, 12], load: 6000, target: 10, slots: [`${keys[i]}0`] }));
  const sessions = keys.map((k, i) => makeSession(k, [makeSlot({ key: `${k}0`, templateId: templates[i] })]));
  const ledger = {};
  const exposures = {};
  workouts.forEach(([when, session], i) => {
    const id = `w-${String(i + 1).padStart(3, '0')}`;
    const slot = `${session}0`;
    const trackId = `tr-${templates[keys.indexOf(session)]}-1`;
    ledger[id] = ledgerEntry(when, session, [`${id}@${slot}`]);
    exposures[`${id}@${slot}`] = { ...makeExposure({ id, slot, trackId, at: when, sets: at(60, 10, 10, 10) }), decisionId: `run-0006/${trackId}` };
  });
  const plan = makePlan({
    tracks, sessions, profile: { schedule: { days, reliable: true } }, runtime: { activeFrom, ledger, exposures }, settle: false,
  });
  return { plan, exposures: Object.values(exposures) };
}

const TEN_IN_WINDOW = [
  [daysBefore(27), 'A'], [daysBefore(25), 'B'], [daysBefore(22), 'C'], [daysBefore(20), 'A'], [daysBefore(18), 'B'],
  [daysBefore(13), 'D'], [daysBefore(11), 'A'], [daysBefore(8), 'B'], [daysBefore(4), 'C'], [daysBefore(1), 'A'],
];
const BEFORE_WINDOW = [[daysBefore(35), 'A'], [daysBefore(31), 'B'], [daysBefore(29), 'C']];

describe('E13: adherence', () => {
  test('4 days a week, 28-day window: expected 16, performed 10 -> 0.625 and 6 missed', () => {
    const { plan, exposures } = adherencePlan({ workouts: [...BEFORE_WINDOW, ...TEN_IN_WINDOW] });
    const out = signals(plan, exposures);
    assert.ok(Math.abs(out.adherence - 0.625) < 1e-9, `adherence ${out.adherence}`);
    assert.equal(out.missed, 6);
  });

  test('the window starts no earlier than the first apply: 21 days -> expected floor(4 x 21 / 7) = 12, performed 7, 5 missed', () => {
    // The seven workouts 20, 18, 13, 11, 8, 4 and 1 days before runAt all follow the first apply (2026-11-03T09:00Z).
    const { plan, exposures } = adherencePlan({ activeFrom: '2026-11-03T09:00:00Z', workouts: TEN_IN_WINDOW.slice(3) });
    const out = signals(plan, exposures);
    assert.ok(Math.abs(out.adherence - 7 / 12) < 1e-9, `adherence ${out.adherence}`);
    assert.equal(out.missed, 5);
  });

  test('a window shorter than 14 days gives no window signals', () => {
    const { plan, exposures } = adherencePlan({ activeFrom: '2026-11-14T09:00:00Z', workouts: TEN_IN_WINDOW.slice(-3) });
    const out = signals(plan, exposures);
    assert.equal(out.adherence ?? null, null);
    assert.equal(out.missed ?? null, null);
  });

  test('every planned session performed: adherence 1 and none missed', () => {
    const sixteen = Array.from({ length: 16 }, (_, i) => [daysBefore(27 - Math.floor(i * 27 / 16)), ['A', 'B', 'C', 'D'][i % 4]]);
    const { plan, exposures } = adherencePlan({ workouts: sixteen });
    const out = signals(plan, exposures);
    assert.ok(Math.abs(out.adherence - 1) < 1e-9, `adherence ${out.adherence}`);
    assert.equal(out.missed, 0);
  });
});

// Five tracks, one per slot of two sessions (U: bench, row, press, curl; L: squat), each with three earlier exposures
// and a latest one in the last 14 days. Bench 8-12 etc. on the bar grid; e1RM = L x (31 + reps) / 30 (rirMin 1).
function broadDropPlan(latest) {
  const specs = [
    { name: 'bench', templateId: '79D0BB3A', session: 'A' },
    { name: 'row', templateId: '55E6546F', session: 'A' },
    { name: 'press', templateId: '7B8D84E8', session: 'A' },
    { name: 'curl', templateId: 'A5AC6449', session: 'A' },
    { name: 'squat', templateId: 'D04AC939', session: 'B' },
  ];
  const slotOf = {};
  const bySession = { A: [], B: [] };
  for (const s of specs) {
    const slot = `${s.session}${bySession[s.session].length}`;
    slotOf[s.name] = slot;
    bySession[s.session].push(makeSlot({ key: slot, templateId: s.templateId }));
  }
  const tracks = specs.map((s) => makeTrack({ templateId: s.templateId, grid: GRID.BAR, range: [8, 12], load: 6000, target: 10, slots: [slotOf[s.name]] }));
  const sessions = [makeSession('A', bySession.A), makeSession('B', bySession.B)];
  const ledger = {};
  const exposures = {};
  const add = (workoutId, when, session, entries) => {
    const keys = [];
    for (const [name, sets] of entries) {
      const s = specs.find((x) => x.name === name);
      const key = `${workoutId}@${slotOf[name]}`;
      keys.push(key);
      exposures[key] = {
        ...makeExposure({ id: workoutId, slot: slotOf[name], trackId: `tr-${s.templateId}-1`, at: when, sets }),
        decisionId: `run-0006/tr-${s.templateId}-1`,
      };
    }
    ledger[workoutId] = ledgerEntry(when, session, keys);
  };
  // Three earlier exposures for each track, 26, 22 and 18 days before runAt, every one 60 x 10 (e1RM 8200).
  [26, 22, 18].forEach((d, i) => {
    add(`wa-${i}`, daysBefore(d), 'A', ['bench', 'row', 'press', 'curl'].map((n) => [n, at(60, 10, 10, 10)]));
    add(`wb-${i}`, daysBefore(d - 1), 'B', [['squat', at(60, 10, 10, 10)]]);
  });
  for (const [workoutId, d, session, entries] of latest) add(workoutId, daysBefore(d), session, entries);
  const plan = makePlan({ tracks, sessions, profile: { schedule: { days: 2, reliable: true } }, runtime: { ledger, exposures }, settle: false });
  return { plan, exposures: Object.values(exposures) };
}

const holds = (value) => (typeof value === 'object' && value !== null ? value.holds ?? value.value : value) === true;

describe('E13: broad drop', () => {
  test('three of five regress (two BELOW, one e1RM under 95 %) across two workouts: broadDrop', () => {
    const { plan, exposures } = broadDropPlan([
      // Upper workout: bench BELOW (6, 6, 6 under 8), press 57.5 x 9 (e1RM 7666 < 0.95 x 8200 = 7790), row and curl steady.
      ['wu', 3, 'A', [['bench', at(60, 6, 6, 6)], ['press', at(57.5, 9, 9, 9)], ['row', at(60, 10, 10, 10)], ['curl', at(60, 11, 10, 10)]]],
      // Lower workout: squat BELOW.
      ['wl', 2, 'B', [['squat', at(60, 7, 7, 6)]]],
    ]);
    assert.equal(holds(signals(plan, exposures).broadDrop), true);
  });

  test('one bad day is not a trend: the same three regressions all in one workout give no broadDrop', () => {
    const { plan, exposures } = broadDropPlan([
      ['wu', 3, 'A', [['bench', at(60, 6, 6, 6)], ['press', at(57.5, 9, 9, 9)], ['row', at(60, 7, 6, 6)], ['curl', at(60, 11, 10, 10)]]],
      ['wl', 2, 'B', [['squat', at(60, 10, 10, 10)]]],
    ]);
    assert.equal(holds(signals(plan, exposures).broadDrop), false);
  });

  test('an e1RM at 95 % of the median is not a regression: 60 x 8 gives 7800 >= 7790', () => {
    const { plan, exposures } = broadDropPlan([
      ['wu', 3, 'A', [['bench', at(60, 8, 8, 8)], ['press', at(60, 8, 8, 8)], ['row', at(60, 10, 10, 10)], ['curl', at(60, 10, 10, 10)]]],
      ['wl', 2, 'B', [['squat', at(60, 8, 8, 8)]]],
    ]);
    assert.equal(holds(signals(plan, exposures).broadDrop), false);
  });

  test('two of five regressing is under half: no broadDrop', () => {
    const { plan, exposures } = broadDropPlan([
      ['wu', 3, 'A', [['bench', at(60, 6, 6, 6)], ['press', at(60, 10, 10, 10)], ['row', at(60, 10, 10, 10)], ['curl', at(60, 10, 10, 10)]]],
      ['wl', 2, 'B', [['squat', at(60, 6, 6, 6)]]],
    ]);
    assert.equal(holds(signals(plan, exposures).broadDrop), false);
  });

  test('a pain hold that ended weeks ago does not make later exposures evidence only: the same regressions still give broadDrop (S4-14-R19)', () => {
    // Bench was held for shoulder pain from 40 to 20 days before runAt; the hold ended (the overlay is in
    // overlayHistory), so this run's bench workout is ordinary evidence ([PRO 2.4] step 5, 2.13 broadDrop).
    const { plan, exposures } = broadDropPlan([
      ['wu', 3, 'A', [['bench', at(60, 6, 6, 6)], ['press', at(57.5, 9, 9, 9)], ['row', at(60, 10, 10, 10)], ['curl', at(60, 11, 10, 10)]]],
      ['wl', 2, 'B', [['squat', at(60, 7, 7, 6)]]],
    ]);
    plan.prescription.planState.overlayHistory = [{
      id: 'ov-0002', kind: 'PAIN_REDUCTION', scope: { tracks: ['tr-79D0BB3A-1'] }, effects: { setsBp: 10000, loadBp: 8000, rirAdd: 2 },
      expires: null, progress: { sessions: 0 }, appliedIn: 5, appliedAt: daysBefore(40, 9), reason: { code: 'PAIN_REPORTED', params: { checkinVersion: 5 } },
    }];
    assert.equal(holds(signals(plan, exposures).broadDrop), true);
  });

  test('tracks without a usable exposure in the last 14 days are not eligible: fewer than 3 eligible, no broadDrop', () => {
    const { plan, exposures } = broadDropPlan([
      ['wu', 20, 'A', [['bench', at(60, 6, 6, 6)], ['press', at(60, 6, 6, 6)], ['row', at(60, 6, 6, 6)], ['curl', at(60, 6, 6, 6)]]],
      ['wl', 3, 'B', [['squat', at(60, 6, 6, 6)]]],
    ]);
    assert.equal(holds(signals(plan, exposures).broadDrop), false);
  });
});

describe('stalled share and planned easy weeks', () => {
  function trackPlan({ states, experience = 'intermediate', lastEasyWeekEnd = null, activeFrom = '2026-09-01T10:00:00Z' }) {
    const templates = ['79D0BB3A', 'D04AC939', '6A6C31A5', '7B8D84E8', 'A5AC6449', '55E6546F'];
    const tracks = states.map((state, i) => makeTrack({
      templateId: templates[i], grid: GRID.BAR, range: [8, 12], load: 6000, target: 10, state, slots: state === 'RETIRED' ? [] : [`A${i}`],
      pending: state === 'STALLED' ? `pr-00000000000${i}` : null,
    }));
    const slots = states.map((state, i) => (state === 'RETIRED' ? null : makeSlot({ key: `A${i}`, templateId: templates[i] }))).filter(Boolean);
    return makePlan({
      tracks, sessions: [makeSession('A', slots)],
      profile: { experience: { stated: experience, confirmed: experience, returning: false } },
      planState: { lastEasyWeekEnd }, runtime: { activeFrom }, settle: false,
    });
  }

  test('stalledShare: 2 stalled of 5 active tracks is 0.4; a retired track does not count', () => {
    const plan = trackPlan({ states: ['STALLED', 'STALLED', 'PROGRESSING', 'PROGRESSING', 'PROGRESSING', 'RETIRED'] });
    const out = signals(plan, []);
    assert.ok(Math.abs(out.stalledShare - 0.4) < 1e-9, `stalledShare ${out.stalledShare}`);
  });

  test('plannedEasyDue: intermediate, 54 days since the last easy week ended -> due; 35 days -> not due', () => {
    const states = ['PROGRESSING', 'PROGRESSING'];
    assert.equal(signals(trackPlan({ states, lastEasyWeekEnd: '2026-10-01T09:00:00Z' }), []).plannedEasyDue, true);
    assert.equal(signals(trackPlan({ states, lastEasyWeekEnd: '2026-10-20T09:00:00Z' }), []).plannedEasyDue, false);
  });

  test('plannedEasyDue counts from the first apply when no easy week has ended yet', () => {
    const states = ['PROGRESSING'];
    assert.equal(signals(trackPlan({ states, activeFrom: '2026-09-01T10:00:00Z' }), []).plannedEasyDue, true);
    assert.equal(signals(trackPlan({ states, activeFrom: '2026-11-01T10:00:00Z' }), []).plannedEasyDue, false);
  });

  test('planned easy weeks are for intermediate and advanced lifters only', () => {
    const plan = trackPlan({ states: ['PROGRESSING'], experience: 'beginner', lastEasyWeekEnd: '2026-08-01T09:00:00Z' });
    assert.equal(signals(plan, []).plannedEasyDue, false);
    const advanced = trackPlan({ states: ['PROGRESSING'], experience: 'advanced', lastEasyWeekEnd: '2026-08-01T09:00:00Z' });
    assert.equal(signals(advanced, []).plannedEasyDue, true);
  });
});

describe('planSignals is pure', () => {
  test('the same inputs give the same signals and the plan is not changed', () => {
    const { plan, exposures } = adherencePlan({ workouts: TEN_IN_WINDOW });
    const before = JSON.stringify(plan);
    assert.deepEqual(signals(plan, exposures), signals(plan, exposures));
    assert.equal(JSON.stringify(plan), before);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// E13's time cap: cap 60 minutes; the last six plan sessions lasted 58, 67, 71, 64, 69 and 200 minutes. 200 > 180 is
// ignored (a timer left running); over 66 minutes: 67, 71 and 69, so 3 of 5 = 0.6.

describe('E13: overCap', () => {
  const MIN = 60000;
  function timed(minutes, { cap = 60, routine = (k) => `r-${k.toLowerCase()}`, workouts = TEN_IN_WINDOW } = {}) {
    const { plan, exposures } = adherencePlan({ workouts });
    plan.profile.sessionCapMin = cap;
    const recent = workouts.map(([when, session], i) => ({ id: `w-${String(i + 1).padStart(3, '0')}`, when, session })).slice(-minutes.length);
    const list = recent.map((w, i) => ({
      id: w.id, startTime: w.when, endTime: new Date(Date.parse(w.when) + minutes[i] * MIN).toISOString(), routineId: routine(w.session),
    }));
    return api('planSignals')(deepFreeze(clone(plan)), deepFreeze({ runAt: RUN_AT, exposures: clone(exposures), workouts: list }), R);
  }

  test('58, 67, 71, 64, 69 and 200 minutes under a 60-minute cap: 200 ignored, 3 of 5 over 66 -> 0.6', () => {
    const out = timed([58, 67, 71, 64, 69, 200]);
    assert.ok(Math.abs(out.overCap - 0.6) < 1e-9, `overCap ${out.overCap}`);
  });

  test('only the last six plan sessions count: two older long sessions change nothing', () => {
    const out = timed([150, 150, 58, 67, 71, 64, 69, 200]);
    assert.ok(Math.abs(out.overCap - 0.6) < 1e-9, `overCap ${out.overCap}`);
  });

  test('exactly 110 % of the cap (66 minutes) is not over it', () => {
    const out = timed([66, 66, 66, 60]);
    assert.equal(out.overCap, 0);
  });

  test('fewer than 3 timed plan sessions (after the timer filter): no overCap', () => {
    assert.equal(timed([67, 71]).overCap ?? null, null);
    assert.equal(timed([67, 71, 200, 190]).overCap ?? null, null, 'two sessions left after 200 and 190 are ignored');
  });

  test('workouts from routines outside the plan are not plan sessions and are not timed', () => {
    const outside = [[daysBefore(6), 'X'], [daysBefore(5), 'X'], [daysBefore(3), 'X']];
    const { plan, exposures } = adherencePlan({ workouts: TEN_IN_WINDOW });
    plan.profile.sessionCapMin = 60;
    const list = outside.map(([when], i) => ({ id: `x-${i}`, startTime: when, endTime: new Date(Date.parse(when) + 90 * MIN).toISOString(), routineId: 'r-other' }));
    const out = api('planSignals')(deepFreeze(clone(plan)), deepFreeze({ runAt: RUN_AT, exposures: clone(exposures), workouts: list }), R);
    assert.equal(out.overCap ?? null, null);
  });
});

// progressShare ([PRO 2.13]): active tracks with an improved exposure in the window (the improvement walk of [PRO 2.11]
// over the block: harder than the block best, or the same load with more total reps, or no block best yet) divided by
// active tracks with any usable exposure in it. Tracks A, B and C were first trained before the window at 60 x 10, 10, 10
// and repeat it in the window (not improved); D's first exposure, 13 days before runAt, has no block best (improved).

describe('progressShare', () => {
  const lastKey = (exposures, session) => exposures.filter((x) => x.slotKey === `${session}0`).sort((a, b) => Date.parse(a.startTime) - Date.parse(b.startTime)).at(-1);

  test('A, B and C repeat their pre-window best; D is new: 1 of 4 = 0.25', () => {
    const { plan, exposures } = adherencePlan({ workouts: [...BEFORE_WINDOW, ...TEN_IN_WINDOW] });
    const out = signals(plan, exposures);
    assert.ok(Math.abs(out.progressShare - 0.25) < 1e-9, `progressShare ${out.progressShare}`);
  });

  test("A's latest workout adds a rep (60 x 11, 10, 10): 2 of 4 = 0.5", () => {
    const { plan, exposures } = adherencePlan({ workouts: [...BEFORE_WINDOW, ...TEN_IN_WINDOW] });
    const latest = lastKey(exposures, 'A');
    const key = `${latest.workoutId}@${latest.slotKey}`;
    plan.runtime.exposures[key].sets = at(60, 11, 10, 10);
    const list = exposures.map((x) => (x === latest ? { ...x, sets: at(60, 11, 10, 10) } : x));
    const out = signals(plan, list);
    assert.ok(Math.abs(out.progressShare - 0.5) < 1e-9, `progressShare ${out.progressShare}`);
  });
});
