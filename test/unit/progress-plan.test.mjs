// Plan-level proposals through recalculate() ([PRO 2.13] the priority table, the one-plan-proposal budget, suppression,
// snoozes and the worsen rule; [PRO 2.16] step 8; E13; [PRO 7] "Plan level"; edge case 46).
//   Priority (§1): 1 PAIN, REENTRY, the reactive EASY_WEEK (recovery "poor", broadDrop or stalledShare >= 0.40, and
//   no easy week ended in the last 14 days; otherwise SET_COUNT -1 on the affected tracks); 2 RESTRUCTURE_SHORTER
//   (overCap >= 0.50); 3 RESTRUCTURE_FEWER_DAYS (adherence < 0.75 and missed >= 2, suggesting max(1, round(performed x
//   7 / windowDays)) days); 4 VOLUME_UP (mass goal, adherence >= 0.90, no broadDrop and at most 10 % regressing,
//   progressShare >= 0.50, recovery "good" (skipped is not good), no pain, no volume change in 21 days: one more set on
//   the focus muscle's track with the lowest database fatigue cost, within the band and the time cap); 4 the planned
//   EASY_WEEK (plannedEasyDue and no reactive one). At most one of the non-safety plan proposals is shown per run, the
//   highest priority; the rest are deferred. A declined plan proposal is snoozed for 14 days unless its signal worsens
//   (new pain, or the regressing share up by 0.20).
// Session durations reach recalculate as the rebased plan's `workouts` ({id, startTime, endTime, routineId}); DESIGN.md
// 4.15 does not list them.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import {
  GRID, TAXONOMY, at, ledgerEntry, makeExposure, makePlan, makeSession, makeSlot, makeTrack, runRecalc,
} from './progress-harness.test.mjs';

const RUN_AT = '2026-11-24T09:00:00Z';
const DAY = 86400000;
const MIN = 60000;
const daysBefore = (n, hour = 17) => new Date(Date.parse(RUN_AT) - n * DAY + (hour - 9) * 3600000).toISOString();
const PLAN_KINDS = ['EASY_WEEK', 'VOLUME_DOWN', 'RESTRUCTURE_SHORTER', 'RESTRUCTURE_FEWER_DAYS', 'VOLUME_UP'];
const planShown = (candidate) => candidate.proposals.filter((p) => PLAN_KINDS.includes(p.kind) || p.kind.startsWith('RESTRUCTURE'));

/**
 * A plan of `sessions` ({key, slots: [{name, templateId, entryId, sets?, load?, range?}]}), with history `workouts`
 * ([id, daysBefore, sessionKey, {name: sets}]): every workout but the last ones (`open` of them) is in the ledger and the
 * consumed exposures; the last `open` ones are this run's exposures.
 */
function planWith({ sessions, workouts, open = 1, profile = {}, planState = {}, durations = null }) {
  const tracks = new Map();
  const slotOf = {};
  const built = sessions.map((s) => makeSession(s.key, s.slots.map((x, i) => {
    const key = `${s.key}${i}`;
    const trackId = `tr-${x.templateId}-1`;
    slotOf[`${s.key}:${x.name}`] = { key, trackId };
    if (!tracks.has(trackId)) {
      tracks.set(trackId, makeTrack({
        templateId: x.templateId, entryId: x.entryId, grid: GRID.BAR, range: x.range ?? [8, 12], effort: [1, 2], load: x.load ?? 6000,
        target: x.target ?? 8, sets: x.sets ?? 3, slots: [], lastExposureAt: daysBefore(40), role: x.role ?? 'accessory',
      }));
    }
    tracks.get(trackId).slots.push(key);
    return makeSlot({ key, entryId: x.entryId, templateId: x.templateId });
  })));
  const ledger = {};
  const consumed = {};
  const fresh = [];
  workouts.forEach(([id, d, session, done], i) => {
    const when = daysBefore(d);
    const keys = [];
    for (const [name, sets] of Object.entries(done)) {
      const { key, trackId } = slotOf[`${session}:${name}`];
      const exposure = makeExposure({ id, slot: key, trackId, at: when, sets });
      keys.push(`${id}@${key}`);
      if (i >= workouts.length - open) fresh.push(exposure);
      else consumed[`${id}@${key}`] = { ...exposure, decisionId: `run-0006/${trackId}` };
    }
    if (i < workouts.length - open) ledger[id] = ledgerEntry(when, session, keys);
  });
  for (const t of tracks.values()) {
    const times = Object.values(consumed).filter((x) => x.trackId === t.trackId).map((x) => x.startTime).sort();
    if (times.length > 0) t.lastExposureAt = times.at(-1);
  }
  const plan = makePlan({
    tracks: [...tracks.values()], sessions: built, profile, planState: { lastEasyWeekEnd: daysBefore(30), ...planState },
    runtime: { activeFrom: '2026-09-01T10:00:00Z', ledger, exposures: consumed }, header: { createdAt: daysBefore(1, 20) },
  });
  const timed = durations === null ? undefined : workouts.slice(-durations.length).map(([id, d, session], i) => ({
    id, startTime: daysBefore(d), endTime: new Date(Date.parse(daysBefore(d)) + durations[i] * MIN).toISOString(), routineId: `r-${session.toLowerCase()}`,
  }));
  return { plan, exposures: fresh, workouts: timed };
}

function recalc(built, extra = {}) {
  return runRecalc({
    plan: built.plan, exposures: built.exposures, runAt: RUN_AT, taxonomy: TAXONOMY,
    rebased: built.workouts ? { workouts: built.workouts } : {}, ...extra,
  });
}

// E13 adherence: four sessions a week, ten plan workouts in the 28-day window (expected 16, missed 6, adherence 0.625),
// each at the prescribed 60 x 10, 10, 10.
const FOUR = ['A', 'B', 'C', 'D'].map((key, i) => ({
  key, slots: [{ name: 'x', templateId: ['79D0BB3A', 'D04AC939', '6A6C31A5', '2B4B7310'][i], entryId: ['bench_press_barbell', 'squat_barbell', 'lat_pulldown_cable', 'romanian_deadlift_barbell'][i] }],
}));
const TEN = [[27, 'A'], [25, 'B'], [22, 'C'], [20, 'A'], [18, 'B'], [13, 'D'], [11, 'A'], [8, 'B'], [4, 'C'], [1, 'A']]
  .map(([d, k], i) => [`w-${String(i + 1).padStart(3, '0')}`, d, k, { x: at(60, 10, 10, 10) }]);

describe('E13: the time cap ranks above adherence under the one-proposal budget', () => {
  const profile = { schedule: { days: 4, reliable: true }, sessionCapMin: 60 };

  test('adherence alone (0.625, 6 missed): RESTRUCTURE_FEWER_DAYS, suggesting round(10 x 7 / 28) = 3 days', () => {
    const candidate = recalc(planWith({ sessions: FOUR, workouts: TEN, profile }));
    const shown = planShown(candidate);
    assert.deepEqual(shown.map((p) => p.kind), ['RESTRUCTURE_FEWER_DAYS']);
    assert.ok(JSON.stringify(shown[0]).includes('"days":3'), 'three days a week suggested');
    assert.ok(!candidate.changelog.some((c) => c.kind === 'RESTRUCTURE'), 'a proposal, nothing applied');
  });

  test('with the last six sessions at 58, 67, 71, 64, 69, 200 minutes (overCap 0.6): RESTRUCTURE_SHORTER shown, FEWER_DAYS deferred', () => {
    const candidate = recalc(planWith({ sessions: FOUR, workouts: TEN, profile, durations: [58, 67, 71, 64, 69, 200] }));
    assert.deepEqual(planShown(candidate).map((p) => p.kind), ['RESTRUCTURE_SHORTER']);
    assert.deepEqual(candidate.plan.prescription.sessions, planWith({ sessions: FOUR, workouts: TEN, profile }).plan.prescription.sessions);
  });

  test('a reactive easy week ranks first: with both restructures due, recovery "poor" offers only EASY_WEEK', () => {
    const candidate = recalc(planWith({ sessions: FOUR, workouts: TEN, profile, durations: [58, 67, 71, 64, 69, 200] }), { checkin: { recovery: 'poor' } });
    assert.deepEqual(planShown(candidate).map((p) => p.kind), ['EASY_WEEK']);
  });
});

describe('E13: a broad drop gives the reactive easy week ahead of both restructures', () => {
  // Five tracks: bench, row, press (Romanian deadlift template as a stand-in) and curl in session A, squat in B, four
  // days a week, a 60-minute cap. Three earlier workouts of each session at 60 x 10, 10, 10 (e1RM 8200); this run's
  // upper workout has bench BELOW (6, 6, 6) and the press at 57.5 x 9 (e1RM 7666 < 0.95 x 8200), the lower one squat
  // BELOW: 3 of 5 regress across 2 workouts. 8 of 16 sessions (adherence 0.5) and overCap 0.6 make both restructures due.
  const sessions = [
    { key: 'A', slots: [
      { name: 'bench', templateId: '79D0BB3A', entryId: 'bench_press_barbell' }, { name: 'row', templateId: 'F1E57334', entryId: 'dumbbell_row' },
      { name: 'press', templateId: '2B4B7310', entryId: 'romanian_deadlift_barbell' }, { name: 'curl', templateId: '37FCC2BB', entryId: 'bicep_curl_dumbbell' },
    ] },
    { key: 'B', slots: [{ name: 'squat', templateId: 'D04AC939', entryId: 'squat_barbell' }] },
  ];
  const steadyA = { bench: at(60, 10, 10, 10), row: at(60, 10, 10, 10), press: at(60, 10, 10, 10), curl: at(60, 10, 10, 10) };
  const workouts = [
    ['wa-0', 26, 'A', steadyA], ['wb-0', 25, 'B', { squat: at(60, 10, 10, 10) }],
    ['wa-1', 22, 'A', steadyA], ['wb-1', 21, 'B', { squat: at(60, 10, 10, 10) }],
    ['wa-2', 18, 'A', steadyA], ['wb-2', 17, 'B', { squat: at(60, 10, 10, 10) }],
    ['wu', 3, 'A', { bench: at(60, 6, 6, 6), row: at(60, 10, 10, 10), press: at(57.5, 9, 9, 9), curl: at(60, 11, 10, 10) }],
    ['wl', 2, 'B', { squat: at(60, 7, 7, 6) }],
  ];

  test('EASY_WEEK (BROAD_DROP) is the one plan proposal shown; RESTRUCTURE_SHORTER and RESTRUCTURE_FEWER_DAYS wait', () => {
    const built = planWith({
      sessions, workouts, open: 2, profile: { schedule: { days: 4, reliable: true }, sessionCapMin: 60 }, durations: [58, 67, 71, 64, 69, 200],
    });
    const candidate = recalc(built);
    const shown = planShown(candidate);
    assert.deepEqual(shown.map((p) => p.kind), ['EASY_WEEK']);
    assert.equal(shown[0].reason.code, 'BROAD_DROP');
    assert.ok(!Object.values(candidate.plan.prescription.overlays).some((o) => o.kind === 'EASY_WEEK'), 'offered, not applied');
  });
});

// A steady three-day plan: twelve plan workouts in the window (adherence 1), each at the prescription.
const THREE = ['A', 'B', 'C'].map((key) => ({
  key, slots: [{ name: 'bench', templateId: '79D0BB3A', entryId: 'bench_press_barbell', role: 'main' }, { name: 'squat', templateId: 'D04AC939', entryId: 'squat_barbell', range: [6, 10], role: 'main' }],
}));
const TWELVE = [27, 25, 23, 20, 18, 16, 13, 11, 9, 6, 4, 2].map((d, i) => [`w-${String(i + 1).padStart(3, '0')}`, d, 'ABC'[i % 3], { bench: at(60, 10, 10, 10), squat: at(60, 8, 8, 8) }]);

describe('the planned easy week and the fewer-sets alternative ([PRO 2.13])', () => {
  test('intermediate, 54 days since the last easy week ended, nothing reactive: the planned EASY_WEEK is offered, nothing applied', () => {
    const candidate = recalc(planWith({ sessions: THREE, workouts: TWELVE, planState: { lastEasyWeekEnd: daysBefore(54, 9) } }));
    const shown = planShown(candidate);
    assert.deepEqual(shown.map((p) => p.kind), ['EASY_WEEK']);
    assert.equal(shown[0].trigger.kind, 'EASY_WEEK', 'a window proposal: {kind, floor(daysSinceFirstApply / 14)}');
    assert.deepEqual(candidate.plan.prescription.overlays, {});
  });

  test('recovery "poor" five days after an easy week ended: no EASY_WEEK; one set fewer is offered on the affected tracks', () => {
    const candidate = recalc(planWith({ sessions: THREE, workouts: TWELVE, planState: { lastEasyWeekEnd: daysBefore(5, 9) } }), { checkin: { recovery: 'poor' } });
    assert.equal(planShown(candidate).filter((p) => p.kind === 'EASY_WEEK').length, 0);
    const offered = [];
    const walk = (v) => {
      if (Array.isArray(v)) v.forEach(walk);
      else if (v !== null && typeof v === 'object') {
        if (typeof v.trackId === 'string' && Number.isInteger(v.sets)) offered.push([v.trackId, v.sets]);
        Object.values(v).forEach(walk);
      }
    };
    for (const p of planShown(candidate)) walk(p.options);
    assert.ok(offered.some(([id, sets]) => id === 'tr-79D0BB3A-1' && sets === 2), `bench 3 -> 2 sets offered (${JSON.stringify(offered)})`);
  });
});

describe('VOLUME_UP (E13)', () => {
  // Mass goal, chest focus, four days a week: bench (fatigue medium) 4 sets in A and C, Chest Press (Machine) (fatigue
  // low) 3 sets in B and D: chest 14 weekly sets in the 10-20 band; squat in every session. 15 of 16 sessions performed
  // (0.94), every track improving (reps rising inside the range), the last volume change 30 days ago.
  const sessions = ['A', 'B', 'C', 'D'].map((key, i) => ({
    key, slots: [
      i % 2 === 0
        ? { name: 'chest', templateId: '79D0BB3A', entryId: 'bench_press_barbell', sets: 4, role: 'main' }
        : { name: 'chest', templateId: '7EB3F7C3', entryId: 'chest_press_machine', sets: 3 },
      { name: 'squat', templateId: 'D04AC939', entryId: 'squat_barbell', range: [6, 10], role: 'main' },
    ],
  }));
  const days = [27, 26, 24, 22, 20, 19, 17, 15, 13, 12, 10, 8, 6, 5, 3];
  const workouts = days.map((d, i) => {
    const r = 8 + Math.floor(i / 4);
    const chest = i % 2 === 0 ? at(60, r, r, r, r) : at(60, r, r, r);
    return [`w-${String(i + 1).padStart(3, '0')}`, d, 'ABCD'[i % 4], { chest, squat: at(60, 6 + Math.floor(i / 4), 6, 6) }];
  });
  const profile = {
    goals: ['mass'], schedule: { days: 4, reliable: true }, focus: { kind: 'muscle', muscles: ['chest'], preferEmphasis: [] },
  };
  const built = () => planWith({ sessions, workouts, profile, planState: { lastEasyWeekEnd: daysBefore(20, 9), lastVolumeChange: daysBefore(30, 9) } });

  test('recovery "good": VOLUME_UP, +1 set on the chest track with the lowest fatigue cost (Chest Press (Machine), 3 -> 4)', () => {
    const candidate = recalc(built(), { checkin: { recovery: 'good' } });
    const shown = planShown(candidate);
    assert.deepEqual(shown.map((p) => p.kind), ['VOLUME_UP']);
    const text = JSON.stringify(shown[0].options);
    assert.ok(text.includes('tr-7EB3F7C3-1'), 'the chest press track');
    assert.ok(!text.includes('tr-79D0BB3A-1'), 'not the bench track');
  });

  test('the same inputs with recovery "skipped": no VOLUME_UP', () => {
    const candidate = recalc(built(), { checkin: { recovery: 'skipped' } });
    assert.equal(planShown(candidate).filter((p) => p.kind === 'VOLUME_UP').length, 0);
  });
});

describe('declined plan proposals: a 14-day snooze unless the signal worsens ([PRO 2.13], edge case 46)', () => {
  const head = () => planWith({ sessions: THREE, workouts: TWELVE, planState: { lastEasyWeekEnd: daysBefore(30, 9) } });
  const poor = { recovery: 'poor' };
  function declined() {
    const offer = recalc(head(), { checkin: poor });
    const easy = planShown(offer).find((p) => p.kind === 'EASY_WEEK');
    assert.ok(easy, 'recovery "poor" offers the reactive easy week');
    return recalc(head(), { checkin: poor, decisions: { [easy.proposalId]: { action: 'decline' } } });
  }
  const at5 = '2026-11-29T09:00:00Z';
  const at15 = '2026-12-09T09:00:00Z';

  test('declined, then "poor" again 5 days later: no EASY_WEEK', () => {
    const d = declined();
    const later = runRecalc({ plan: d.plan, exposures: [], runAt: at5, checkin: poor, taxonomy: TAXONOMY });
    assert.equal(planShown(later).filter((p) => p.kind === 'EASY_WEEK').length, 0);
  });

  test('declined, then "poor" with new pain 5 days later: the worsened signal brings EASY_WEEK back', () => {
    const d = declined();
    const pain = { ...poor, pain: [{ region: 'shoulder', status: 'new', quality: 'mild', exercises: [] }] };
    const later = runRecalc({ plan: d.plan, exposures: [], runAt: at5, checkin: pain, taxonomy: TAXONOMY });
    assert.equal(planShown(later).filter((p) => p.kind === 'EASY_WEEK').length, 1);
  });

  test('declined, then "poor" 15 days later: the snooze is over, EASY_WEEK is offered again', () => {
    const d = declined();
    const later = runRecalc({ plan: d.plan, exposures: [], runAt: at15, checkin: poor, taxonomy: TAXONOMY });
    assert.equal(planShown(later).filter((p) => p.kind === 'EASY_WEEK').length, 1);
  });
});
