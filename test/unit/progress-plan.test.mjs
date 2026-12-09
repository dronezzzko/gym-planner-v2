// Plan-level proposals through recalculate() ([PRO 2.13] the priority table, the one-plan-proposal budget, suppression,
// snoozes and the worsen rule; [PRO 2.16] step 8; E13; [PRO 7] "Plan level"; edge case 46).
//   Priority (§1): 1 PAIN, REENTRY, the reactive EASY_WEEK (recovery "poor", broadDrop or stalledShare >= 0.40, and
//   no easy week ended in the last 14 days; otherwise SET_COUNT -1 on the affected tracks); 2 RESTRUCTURE_SHORTER
//   (overCap >= 0.50); 3 RESTRUCTURE_FEWER_DAYS (adherence < 0.75 and missed >= 2 outside the window's longest break,
//   suggesting max(1, round(daysPerWeek x the adherence outside it)) days); 4 VOLUME_UP (mass goal, adherence >= 0.90, no broadDrop and at most 10 % regressing,
//   progressShare >= 0.50, recovery "good" (skipped is not good), no pain, no volume change in 21 days: one more set on
//   the focus muscle's track with the lowest database fatigue cost, within the band and the time cap); 4 the planned
//   EASY_WEEK (plannedEasyDue and no reactive one). At most one of the non-safety plan proposals is shown per run, the
//   highest priority; the rest are deferred. A declined plan proposal is snoozed for 14 days unless its signal worsens
//   (new pain, or the regressing share up by 0.20).
// Session durations reach recalculate as the rebased plan's `workouts` ({id, startTime, endTime, routineId}); DESIGN.md
// 4.15 does not list them.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { contentHash } from '../../engine/util/canonical.mjs';
import {
  GRID, R, TAXONOMY, api, at, commit, ledgerEntry, makeExposure, makePlan, makeRules, makeSession, makeSlot, makeTrack, recordingGenerator, runRecalc, s,
  uncoveredPaths,
} from './progress-harness.test.mjs';

const RUN_AT = '2026-11-24T09:00:00Z';
const DAY = 86400000;
const MIN = 60000;
const daysBefore = (n, hour = 17) => new Date(Date.parse(RUN_AT) - n * DAY + (hour - 9) * 3600000).toISOString();
const PLAN_KINDS = ['EASY_WEEK', 'VOLUME_DOWN', 'RESTRUCTURE_SHORTER', 'RESTRUCTURE_FEWER_DAYS', 'VOLUME_UP'];
const planShown = (candidate) => candidate.proposals.filter((p) => PLAN_KINDS.includes(p.kind) || p.kind.startsWith('RESTRUCTURE'));

/**
 * A plan of `sessions` ({key, slots: [{name, templateId, entryId, sets?, load?, range?, grid?, track?, slot?}]}; `track`
 * and `slot` override makeTrack's and makeSlot's fields), with history `workouts`
 * ([id, daysBefore, sessionKey, {name: sets}]): every workout but the last ones (`open` of them) is in the ledger and the
 * consumed exposures; the last `open` ones are this run's exposures. `activeFrom` is the plan's first apply.
 */
function planWith({ sessions, workouts, open = 1, profile = {}, planState = {}, durations = null, activeFrom = '2026-09-01T10:00:00Z' }) {
  const tracks = new Map();
  const slotOf = {};
  const built = sessions.map((s) => makeSession(s.key, s.slots.map((x, i) => {
    const key = `${s.key}${i}`;
    const trackId = `tr-${x.templateId}-1`;
    slotOf[`${s.key}:${x.name}`] = { key, trackId };
    if (!tracks.has(trackId)) {
      tracks.set(trackId, makeTrack({
        templateId: x.templateId, entryId: x.entryId, grid: x.grid ?? GRID.BAR, range: x.range ?? [8, 12], effort: [1, 2], load: x.load ?? 6000,
        target: x.target ?? 8, sets: x.sets ?? 3, slots: [], lastExposureAt: daysBefore(40), role: x.role ?? 'accessory', ...(x.track ?? {}),
      }));
    }
    tracks.get(trackId).slots.push(key);
    return makeSlot({ key, entryId: x.entryId, templateId: x.templateId, ...(x.slot ?? {}) });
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
    runtime: { activeFrom, ledger, exposures: consumed }, header: { createdAt: daysBefore(1, 20) },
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
  // The generator builds a restructure proposal's options when it is offered ([PRO 2.13] rows 2 and 3, 2.12 options
  // header: each checked by the validator when offered; DESIGN.md 4.15 GeneratorApi.restructure kind and days).
  const offering = () => recordingGenerator({
    restructure: (args) => ({
      options: [{ id: 'GENERATED', prescription: structuredClone({ sessions: args.plan.prescription.sessions, tracks: args.plan.prescription.tracks }), validatorOk: true }],
      recommended: 'GENERATED',
    }),
  });

  test('adherence alone (0.625, 6 missed): RESTRUCTURE_FEWER_DAYS, suggesting round(10 x 7 / 28) = 3 days', () => {
    const generator = offering();
    const candidate = recalc(planWith({ sessions: FOUR, workouts: TEN, profile }), { generator });
    const shown = planShown(candidate);
    assert.deepEqual(shown.map((p) => p.kind), ['RESTRUCTURE_FEWER_DAYS']);
    assert.ok(JSON.stringify(shown[0]).includes('"days":3'), 'three days a week suggested');
    const call = generator.calls.find((c) => c.member === 'restructure');
    assert.equal(call?.args.kind, 'RESTRUCTURE_FEWER_DAYS', 'the generator lays out the fewer-days options');
    assert.equal(call.args.days, 3);
    assert.equal(call.args.profileEffects, true, 'its options carry the decisions the user may accept at build (DESIGN.md 4.15 GeneratorApi)');
    assert.ok(!candidate.changelog.some((c) => c.kind === 'RESTRUCTURE'), 'a proposal, nothing applied');
  });

  test('with the last six sessions at 58, 67, 71, 64, 69, 200 minutes (overCap 0.6): RESTRUCTURE_SHORTER shown, FEWER_DAYS deferred', () => {
    const generator = offering();
    const candidate = recalc(planWith({ sessions: FOUR, workouts: TEN, profile, durations: [58, 67, 71, 64, 69, 200] }), { generator });
    assert.deepEqual(planShown(candidate).map((p) => p.kind), ['RESTRUCTURE_SHORTER']);
    assert.ok(generator.calls.some((c) => c.member === 'restructure' && c.args.kind === 'RESTRUCTURE_SHORTER'), 'the generator lays out the shorter options');
    assert.deepEqual(candidate.plan.prescription.sessions, planWith({ sessions: FOUR, workouts: TEN, profile }).plan.prescription.sessions);
  });

  // Stage 6 finding P3-07 (§6 Recovery: planned roughly every 4 to 8 weeks): a due planned easy week is not counted
  // against the one-plan-proposal budget, or a restructure offered in every run would defer it indefinitely.
  test('a due planned easy week (50 days since the last one) is offered beside RESTRUCTURE_SHORTER (P3-07)', () => {
    const built = planWith({ sessions: FOUR, workouts: TEN, profile, durations: [58, 67, 71, 64, 69, 200], planState: { lastEasyWeekEnd: daysBefore(50) } });
    const candidate = recalc(built, { generator: offering() });
    const shown = planShown(candidate);
    assert.deepEqual(shown.map((p) => [p.kind, p.reason.code]), [['RESTRUCTURE_SHORTER', 'OVER_TIME_CAP'], ['EASY_WEEK', 'PLANNED']]);
    const planned = shown[1];
    const declined = recalc(built, { generator: offering(), decisions: { [planned.proposalId]: { action: 'decline' } } });
    assert.deepEqual(planShown(declined).map((p) => p.kind), ['RESTRUCTURE_SHORTER'], 'its decline snoozes it as before');
  });

  // Stage 6 findings P3-08 and P5-05 (§1, §6 Time budget): the generator lists FEWER_EXERCISES first and recommends it;
  // it passes only with an accepted VOLUME_BELOW_FLOOR and takes a set from bench (chest falls), while SUPERSETS (the
  // profile allows them when time is short) keeps every set. The proposal recommends SUPERSETS, and each option says
  // what it does to the weekly volume.
  test('the recommended layout needs no trade-off and lowers no muscle: SUPERSETS over FEWER_EXERCISES (P3-08, P5-05)', () => {
    const generator = recordingGenerator({
      restructure: (args) => {
        const same = structuredClone({ sessions: args.plan.prescription.sessions, tracks: args.plan.prescription.tracks });
        const fewer = structuredClone(same);
        const bench = fewer.tracks['tr-79D0BB3A-1'];
        bench.rx.sets = 2;
        bench.base.sets = 2;
        return {
          options: [
            { id: 'FEWER_EXERCISES', prescription: fewer, validatorOk: true, effect: { decisions: [{ code: 'VOLUME_BELOW_FLOOR', scope: { muscle: 'chest' } }] } },
            { id: 'SUPERSETS', prescription: same, validatorOk: true, effect: { profile: { supersets: 'preferred' } } },
          ],
          recommended: 'FEWER_EXERCISES',
        };
      },
    });
    const built = planWith({ sessions: FOUR, workouts: TEN, profile: { ...profile, supersets: 'if_needed' }, durations: [58, 67, 71, 64, 69, 200] });
    const shorter = planShown(recalc(built, { generator }))[0];
    assert.equal(shorter.kind, 'RESTRUCTURE_SHORTER');
    assert.equal(shorter.recommended, 'SUPERSETS');
    const [fewer, supersets] = shorter.options;
    assert.deepEqual([fewer.effect.volume.setsBefore, fewer.effect.volume.setsAfter, fewer.effect.volume.lowered.includes('chest')], [12, 11, true]);
    assert.deepEqual([supersets.effect.volume.setsAfter, supersets.effect.volume.lowered, supersets.effect.volume.raised], [12, [], []]);
  });

  // Stage 6 finding P7-01 (§9 Preview: a compact per-exercise diff): an accepted restructure lists, after its RESTRUCTURE
  // item, one OPTION_APPLIED item per exercise it changes, with only the changed fields (sets, rest, superset group,
  // place) in from and to. The layout here takes a set from bench (A) and sets the squat's rest (B) to 150 s.
  test('an accepted restructure lists each changed exercise with its from and to (P7-01)', () => {
    const layout = (args) => {
      const out = structuredClone({ sessions: args.plan.prescription.sessions, tracks: args.plan.prescription.tracks });
      Object.assign(out.tracks['tr-79D0BB3A-1'].rx, { sets: 2 });
      out.tracks['tr-79D0BB3A-1'].base.sets = 2;
      out.sessions.find((s) => s.key === 'B').slots[0].restSeconds = 150;
      return out;
    };
    const generator = () => recordingGenerator({ restructure: (args) => ({ options: [{ id: 'FEWER_SETS', prescription: layout(args), validatorOk: true }], recommended: 'FEWER_SETS' }) });
    const built = planWith({ sessions: FOUR, workouts: TEN, profile, durations: [58, 67, 71, 64, 69, 200] });
    const offered = planShown(recalc(built, { generator: generator() }))[0];
    const candidate = recalc(built, { generator: generator(), decisions: { [offered.proposalId]: { action: 'accept', option: 'FEWER_SETS' } } });
    const items = candidate.changelog.filter((c) => c.rule === 'progression.restructure_shorter.slot');
    assert.deepEqual(items.map((c) => [c.kind, c.scope.session, c.scope.slot, c.from, c.to]), [
      ['OPTION_APPLIED', 'A', 'A0', { sets: 3 }, { sets: 2 }],
      ['OPTION_APPLIED', 'B', 'B0', { restSeconds: 120 }, { restSeconds: 150 }],
    ]);
    assert.ok(candidate.changelog.findIndex((c) => c.kind === 'RESTRUCTURE') < candidate.changelog.indexOf(items[0]), 'after the RESTRUCTURE item');
    assert.deepEqual(uncoveredPaths(built.plan.prescription, candidate.plan.prescription, candidate.changelog), []);
  });

  // Stage 6 finding P7-08 (DESIGN.md 10.1: the SWAP line names the entry's swaps, then the slot's alternatives): bench in
  // A had the alternatives [incline_press_dumbbell, chest_press_machine]; the layout gives its slot [push_up]. The
  // continuing exercise keeps its own alternatives first, then the layout's.
  test('an accepted restructure carries a continuing exercise\'s alternatives (P7-08)', () => {
    const sessions = FOUR.map((s) => (s.key === 'A' ? { ...s, slots: [{ ...s.slots[0], slot: { alternatives: ['incline_press_dumbbell', 'chest_press_machine'] } }] } : s));
    const layout = (args) => {
      const out = structuredClone({ sessions: args.plan.prescription.sessions, tracks: args.plan.prescription.tracks });
      out.sessions.find((x) => x.key === 'A').slots[0].alternatives = ['push_up'];
      out.sessions.find((x) => x.key === 'B').slots[0].restSeconds = 150;
      return out;
    };
    const generator = () => recordingGenerator({ restructure: (args) => ({ options: [{ id: 'FEWER_SETS', prescription: layout(args), validatorOk: true }], recommended: 'FEWER_SETS' }) });
    const built = planWith({ sessions, workouts: TEN, profile, durations: [58, 67, 71, 64, 69, 200] });
    const offered = planShown(recalc(built, { generator: generator() }))[0];
    const candidate = recalc(built, { generator: generator(), decisions: { [offered.proposalId]: { action: 'accept', option: 'FEWER_SETS' } } });
    assert.ok(candidate.changelog.some((c) => c.kind === 'RESTRUCTURE'), 'the layout is taken');
    const bench = candidate.plan.prescription.sessions.find((x) => x.key === 'A').slots[0];
    assert.deepEqual(bench.alternatives, ['incline_press_dumbbell', 'chest_press_machine', 'push_up']);
  });

  // A track whose range the lifter changed by an accepted proposal (8-12 to 10-15; its LAYOUT_RANGE mark keeps 8-12)
  // continues through a restructure that lays bench out at 8-12 again: its id, range and progression state stay, so the
  // layout does not start it afresh (a re-based coarse jump, Stage 6 finding P9-02, changes ranges this way too).
  test('a restructure continues a track whose range an accepted change moved, by the range its layout gave it', () => {
    const marked = { track: { range: [10, 15], target: 10, counters: { loadDowns: [{ kind: 'LAYOUT_RANGE', repRange: [8, 12] }] } } };
    const sessions = FOUR.map((x) => (x.key === 'A' ? { ...x, slots: [{ ...x.slots[0], ...marked }] } : x));
    const layout = (args) => {
      const out = structuredClone({ sessions: args.plan.prescription.sessions, tracks: args.plan.prescription.tracks });
      const bench = { ...out.tracks['tr-79D0BB3A-1'], trackId: 'tr-79D0BB3A-7' };
      bench.base = { ...bench.base, repRange: [8, 12], sets: 2 };
      bench.rx = { ...bench.rx, sets: 2, repRange: [8, 12] };
      delete out.tracks['tr-79D0BB3A-1'];
      out.tracks['tr-79D0BB3A-7'] = bench;
      out.sessions.find((x) => x.key === 'A').slots[0].trackId = 'tr-79D0BB3A-7';
      return out;
    };
    const generator = () => recordingGenerator({ restructure: (args) => ({ options: [{ id: 'FEWER_SETS', prescription: layout(args), validatorOk: true }], recommended: 'FEWER_SETS' }) });
    const built = planWith({ sessions, workouts: TEN, profile, durations: [58, 67, 71, 64, 69, 200] });
    const offered = planShown(recalc(built, { generator: generator() }))[0];
    const candidate = recalc(built, { generator: generator(), decisions: { [offered.proposalId]: { action: 'accept', option: 'FEWER_SETS' } } });
    const slot = candidate.plan.prescription.sessions.find((x) => x.key === 'A').slots[0];
    assert.equal(slot.trackId, 'tr-79D0BB3A-1', 'the track continues');
    const track = candidate.plan.prescription.tracks['tr-79D0BB3A-1'];
    assert.deepEqual([track.base.repRange, track.rx.sets, track.state === 'RETIRED'], [[10, 15], 2, false]);
  });

  test('a reactive easy week ranks first: with both restructures due, recovery "poor" offers only EASY_WEEK', () => {
    const candidate = recalc(planWith({ sessions: FOUR, workouts: TEN, profile, durations: [58, 67, 71, 64, 69, 200] }), { checkin: { recovery: 'poor' } });
    assert.deepEqual(planShown(candidate).map((p) => p.kind), ['EASY_WEEK']);
  });
});

describe('E13: a broad drop gives the reactive easy week ahead of both restructures', () => {
  // Five tracks: bench, row, press (Romanian deadlift template as a stand-in) and curl in session A, squat in B, four
  // days a week, a 60-minute cap. Three earlier workouts of each session a week apart at 60 x 10, 10, 10 (e1RM 8200);
  // this run's upper workout has bench BELOW (6, 6, 6) and the press at 57.5 x 9 (e1RM 7666 < 0.95 x 8200), the lower
  // one squat BELOW: 3 of 5 regress across 2 workouts. 8 of 16 sessions, the misses recurring every week: the longest
  // break (12 to 3 days before the run, 9 days: round(9 x 4 / 7) - 1 = 4 sessions) leaves 8 of 12 outside it (0.67, 4
  // missed), so RESTRUCTURE_FEWER_DAYS is due; with overCap 0.6 both restructures are due.
  const sessions = [
    { key: 'A', slots: [
      { name: 'bench', templateId: '79D0BB3A', entryId: 'bench_press_barbell' }, { name: 'row', templateId: 'F1E57334', entryId: 'dumbbell_row' },
      { name: 'press', templateId: '2B4B7310', entryId: 'romanian_deadlift_barbell' }, { name: 'curl', templateId: '37FCC2BB', entryId: 'bicep_curl_dumbbell' },
    ] },
    { key: 'B', slots: [{ name: 'squat', templateId: 'D04AC939', entryId: 'squat_barbell' }] },
  ];
  const steadyA = { bench: at(60, 10, 10, 10), row: at(60, 10, 10, 10), press: at(60, 10, 10, 10), curl: at(60, 10, 10, 10) };
  const workouts = [
    ['wa-0', 27, 'A', steadyA], ['wb-0', 26, 'B', { squat: at(60, 10, 10, 10) }],
    ['wa-1', 20, 'A', steadyA], ['wb-1', 19, 'B', { squat: at(60, 10, 10, 10) }],
    ['wa-2', 13, 'A', steadyA], ['wb-2', 12, 'B', { squat: at(60, 10, 10, 10) }],
    ['wu', 3, 'A', { bench: at(60, 6, 6, 6), row: at(60, 10, 10, 10), press: at(57.5, 9, 9, 9), curl: at(60, 11, 10, 10) }],
    ['wl', 2, 'B', { squat: at(60, 7, 7, 6) }],
  ];

  test('EASY_WEEK (BROAD_DROP) is the one plan proposal shown; RESTRUCTURE_SHORTER and RESTRUCTURE_FEWER_DAYS wait', () => {
    const built = planWith({
      sessions, workouts, open: 2, profile: { schedule: { days: 4, reliable: true }, sessionCapMin: 60 }, durations: [58, 67, 71, 64, 69, 200],
    });
    const signals = api('planSignals')(built.plan, { runAt: RUN_AT, exposures: built.exposures, workouts: built.workouts }, R);
    assert.deepEqual([signals.longestBreak?.sessions, signals.missedOutsideBreak, signals.overCap], [4, 4, 0.6], 'both restructures are due');
    assert.ok(signals.adherenceOutsideBreak < 0.75 && signals.broadDrop.holds, `adherence outside the break ${signals.adherenceOutsideBreak}`);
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

  // Stage 6 finding CR-01: the reason says what the weeks are counted from, so the skill words it from the count.
  test('the planned easy week\'s reason carries its count: 7 weeks of training since the last easy week', () => {
    const candidate = recalc(planWith({ sessions: THREE, workouts: TWELVE, planState: { lastEasyWeekEnd: daysBefore(54, 9) } }));
    assert.deepEqual(planShown(candidate)[0].reason, { code: 'PLANNED', params: { weeks: 7, since: 'easy_week' } });
  });

  // Stage 6 finding CR-01, a P5-like timeline: three days a week, the last easy week 54 days ago, then two weeks without
  // a plan session (days 20 to 4: round(16 x 3 / 7) - 1 = 6 planned sessions, at least a week's 3) and training again.
  // The break gave the recovery, so the weeks of training count from day 4 and no planned easy week is offered.
  test('a two-week break before this run: no planned EASY_WEEK (CR-01)', () => {
    const resumed = TWELVE.filter(([, d]) => d >= 20 || d <= 4);
    const candidate = recalc(planWith({ sessions: THREE, workouts: resumed, planState: { lastEasyWeekEnd: daysBefore(54, 9) } }));
    assert.deepEqual(planShown(candidate).filter((p) => p.kind === 'EASY_WEEK'), []);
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

describe('[PRO 2.13] RESTRUCTURE_FEWER_DAYS counts the shortfall outside the window\'s longest break', () => {
  // The three-day plan above, every workout at the prescription. One block of missed sessions (a holiday, an ill week)
  // says nothing about whether the schedule fits, so it never brings fewer days by itself; misses that recur outside it
  // do, and the suggestion is max(1, round(days x the adherence outside the break)).
  const profile = { schedule: { days: 3, reliable: true } };
  const FIRST_APPLY_21_DAYS_AGO = '2026-11-03T09:00:00Z';
  const history = (list) => list.map(([d, k], i) => [`w-${String(i + 1).padStart(3, '0')}`, d, k, { bench: at(60, 10, 10, 10), squat: at(60, 8, 8, 8) }]);
  const restructures = (generator) => generator.calls.filter((c) => c.member === 'restructure').map((c) => c.args);
  const offered = (spec) => {
    const generator = recordingGenerator();
    const candidate = recalc(planWith({ sessions: THREE, profile, ...spec, workouts: history(spec.workouts) }), { generator });
    return { shown: planShown(candidate), calls: restructures(generator) };
  };

  test('21 days from the first apply, the middle week missed, then back (6 of 9, 3 missed, adherence 0.67): nothing offered', () => {
    const { shown, calls } = offered({ activeFrom: FIRST_APPLY_21_DAYS_AGO, workouts: [[21, 'A'], [19, 'B'], [17, 'C'], [7, 'A'], [5, 'B'], [3, 'C']] });
    assert.deepEqual(shown, []);
    assert.deepEqual(calls, [], 'no restructure laid out');
  });

  test('28 days, two weeks missed in a row, then back (6 of 12, adherence 0.5): nothing offered', () => {
    const { shown, calls } = offered({ workouts: [[27, 'A'], [25, 'B'], [23, 'C'], [6, 'A'], [4, 'B'], [2, 'C']] });
    assert.deepEqual(shown, []);
    assert.deepEqual(calls, []);
  });

  test('one session missed every week (6 of 9 in 21 days, no break): RESTRUCTURE_FEWER_DAYS, suggesting round(3 x 6 / 9) = 2 days', () => {
    const { shown, calls } = offered({ activeFrom: FIRST_APPLY_21_DAYS_AGO, workouts: [[21, 'A'], [19, 'B'], [14, 'C'], [12, 'A'], [7, 'B'], [5, 'C']] });
    assert.deepEqual(shown.map((p) => p.kind), ['RESTRUCTURE_FEWER_DAYS']);
    assert.deepEqual(shown[0].reason, { code: 'MISSED_SESSIONS', params: { missed: 3, days: 2 } });
    assert.deepEqual(calls.map((a) => [a.kind, a.days]), [['RESTRUCTURE_FEWER_DAYS', 2]]);
  });

  test('two separate weeks missed in 28 days (6 of 12; 6 of 9 and 3 missed outside the longer break): offered, 2 days', () => {
    const { shown, calls } = offered({ workouts: [[21, 'A'], [19, 'B'], [17, 'C'], [7, 'A'], [5, 'B'], [3, 'C']] });
    assert.deepEqual(shown.map((p) => p.kind), ['RESTRUCTURE_FEWER_DAYS']);
    assert.deepEqual(shown[0].reason.params, { missed: 6, days: 2 });
    assert.deepEqual(calls.map((a) => a.days), [2]);
  });

  test('a missed week and a session missed in each other week (4 of 9 in 21 days; 4 of 6 outside the break): offered, 2 days, not 1', () => {
    // Over the whole window round(4 x 7 / 21) = 1 day; outside the break the lifter keeps round(3 x 4 / 6) = 2 days a week.
    const { shown, calls } = offered({ activeFrom: FIRST_APPLY_21_DAYS_AGO, workouts: [[21, 'A'], [17, 'B'], [7, 'C'], [3, 'A']] });
    assert.deepEqual(shown.map((p) => p.kind), ['RESTRUCTURE_FEWER_DAYS']);
    assert.deepEqual(shown[0].reason.params, { missed: 5, days: 2 });
    assert.deepEqual(calls.map((a) => a.days), [2]);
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

  test('recovery "good" but a volume change 10 days ago (lastVolumeChange): no VOLUME_UP, which waits 21 days after one', () => {
    const recent = planWith({ sessions, workouts, profile, planState: { lastEasyWeekEnd: daysBefore(20, 9), lastVolumeChange: daysBefore(10, 9) } });
    const candidate = recalc(recent, { checkin: { recovery: 'good' } });
    assert.equal(planShown(candidate).filter((p) => p.kind === 'VOLUME_UP').length, 0);
  });
});

describe('VOLUME_UP counts a top set\'s back-off sets in the weekly volume (S4-14-R05)', () => {
  // Mass and strength, four days a week, focus chest and lats. Bench Press (Barbell), a database-main lift, is top set
  // plus back-off in every session: 1 top set 3-5 and 3 back-off sets 5-6, 4 working sets (rx.sets counts every working
  // set, as the generator stores a top set). Chest Press (Machine) 2 sets in B and D; Lat Pulldown (Cable) 3 sets in
  // every session. Weekly fractional sets ([TAX T7], primary credit 1; DESIGN.md 4.9 counts every working set): chest
  // 4 x 4 + 2 x 2 = 20, the intermediate band's ceiling (10-20), so one more chest set on either chest track (the chest
  // press has the lower fatigue cost) would leave the band and none is offered; lats 3 x 4 = 12, and one more
  // pulldown set in each session gives 16. Counting the top-set track as one set a session would give chest 8 and offer
  // a chest press set first. Fifteen of sixteen sessions in the window, every track's reps rising.
  const benchTop = {
    name: 'bench', templateId: '79D0BB3A', entryId: 'bench_press_barbell', role: 'main', range: [3, 5], load: 8000, target: 3,
    track: { method: 'top_backoff', sets: 4, topSet: { repRange: [3, 5], target: 3 }, backoff: { sets: 3, repRange: [5, 6], load: 7250 } },
    slot: { scheme: 'top_backoff', restSeconds: 180 },
  };
  const press = { name: 'press', templateId: '7EB3F7C3', entryId: 'chest_press_machine', grid: GRID.STACK, load: 5000, sets: 2 };
  const pull = { name: 'pull', templateId: '6A6C31A5', entryId: 'lat_pulldown_cable', grid: GRID.STACK, load: 5500 };
  const sessions = [
    { key: 'A', slots: [benchTop, pull] }, { key: 'B', slots: [benchTop, press, pull] },
    { key: 'C', slots: [benchTop, pull] }, { key: 'D', slots: [benchTop, press, pull] },
  ];
  const days = [27, 26, 24, 22, 20, 19, 17, 15, 13, 12, 10, 8, 6, 5, 3];
  const workouts = days.map((d, i) => {
    const r = 8 + Math.floor(i / 4);
    const key = 'ABCD'[i % 4];
    const done = { bench: [s(80, 3 + Math.floor(i / 6)), ...at(72.5, 5 + Math.floor(i / 8), 5, 5)], pull: at(55, r, r, r) };
    if (key === 'B' || key === 'D') done.press = at(50, r, r);
    return [`w-${String(i + 1).padStart(3, '0')}`, d, key, done];
  });
  const profile = {
    goals: ['mass', 'strength'], schedule: { days: 4, reliable: true }, focus: { kind: 'muscle', muscles: ['chest', 'lats'], preferEmphasis: [] },
  };

  test('recovery "good": VOLUME_UP for lats only, one more Lat Pulldown set (3 -> 4); chest, at its ceiling with the back-off sets, gets none', () => {
    const candidate = recalc(planWith({ sessions, workouts, profile, planState: { lastEasyWeekEnd: daysBefore(20, 9), lastVolumeChange: daysBefore(30, 9) } }), { checkin: { recovery: 'good' } });
    const shown = planShown(candidate);
    assert.deepEqual(shown.map((p) => p.kind), ['VOLUME_UP']);
    assert.deepEqual(shown[0].scope.muscles, ['lats']);
    const add = shown[0].options.find((o) => o.id === shown[0].recommended);
    assert.ok(add, 'the recommended option, its effect read as VOLUME_DOWN\'s (DESIGN.md 16.4 #28): {tracks: [{trackId, sets}]}');
    assert.deepEqual(add.effect.tracks.map((t) => [t.trackId, t.sets]), [['tr-6A6C31A5-1', 4]]);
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
    const later = runRecalc({ plan: commit(d), exposures: [], runAt: at5, checkin: poor, taxonomy: TAXONOMY });
    assert.equal(planShown(later).filter((p) => p.kind === 'EASY_WEEK').length, 0);
  });

  test('declined, then "poor" with new pain 5 days later: the worsened signal brings EASY_WEEK back', () => {
    const d = declined();
    const pain = { ...poor, pain: [{ region: 'shoulder', status: 'new', quality: 'mild', exercises: [] }] };
    const later = runRecalc({ plan: commit(d), exposures: [], runAt: at5, checkin: pain, taxonomy: TAXONOMY });
    assert.equal(planShown(later).filter((p) => p.kind === 'EASY_WEEK').length, 1);
  });

  test('declined, then "poor" 15 days later: the snooze is over, EASY_WEEK is offered again', () => {
    const d = declined();
    const later = runRecalc({ plan: commit(d), exposures: [], runAt: at15, checkin: poor, taxonomy: TAXONOMY });
    assert.equal(planShown(later).filter((p) => p.kind === 'EASY_WEEK').length, 1);
  });
});

describe('plan proposals are snoozed and re-evaluated by proposal, not by kind ([PRO 2.13] ids; S4-14-R11, S4-14-R13)', () => {
  // The planned easy week is a window proposal ({kind, floor(daysSinceFirstApply / 14)}) of priority 4; the reactive
  // easy week for poor recovery is {reason, headVersion} of priority 1. Run two is five (or three) days later, with the
  // sync's ledger holding the first run's workout, so adherence stays at or above 0.75.
  const later = (first, runAt, extra = {}) => {
    const next = commit(first);
    const rebasedPlan = structuredClone(next);
    rebasedPlan.runtime.ledger['w-012'] = ledgerEntry(daysBefore(2), 'C');
    return runRecalc({ plan: next, rebased: { plan: rebasedPlan }, exposures: [], runAt, taxonomy: TAXONOMY, ...extra });
  };

  test('a declined planned easy week does not snooze the reactive one: "poor" five days later offers EASY_WEEK under another id', () => {
    const built = planWith({ sessions: THREE, workouts: TWELVE, planState: { lastEasyWeekEnd: daysBefore(54, 9) } });
    const offer = recalc(built);
    const planned = planShown(offer).find((p) => p.kind === 'EASY_WEEK');
    assert.ok(planned, 'the planned easy week is offered');
    const declined = recalc(built, { decisions: { [planned.proposalId]: { action: 'decline' } } });
    assert.equal(declined.plan.runtime.proposals[planned.proposalId]?.status, 'declined');
    const run = later(declined, '2026-11-29T09:00:00Z', { checkin: { recovery: 'poor' } });
    const easy = planShown(run).filter((p) => p.kind === 'EASY_WEEK');
    assert.equal(easy.length, 1, 'the reactive easy week is offered');
    assert.notEqual(easy[0].proposalId, planned.proposalId);
  });

  test('an unanswered reactive easy week is re-evaluated at the next run: once recovery is no longer poor it is not shown again', () => {
    const built = planWith({ sessions: THREE, workouts: TWELVE, planState: { lastEasyWeekEnd: daysBefore(30, 9) } });
    const first = recalc(built, { checkin: { recovery: 'poor' } });
    const easy = planShown(first).find((p) => p.kind === 'EASY_WEEK');
    assert.ok(easy, 'recovery "poor" offers the reactive easy week');
    const bench = makeExposure({ id: 'w-1126', slot: 'A0', trackId: 'tr-79D0BB3A-1', at: '2026-11-26T17:00:00Z', sets: at(60, 10, 10, 10) });
    const next = commit(first);
    const rebasedPlan = structuredClone(next);
    rebasedPlan.runtime.ledger['w-012'] = ledgerEntry(daysBefore(2), 'C');
    const run = runRecalc({ plan: next, rebased: { plan: rebasedPlan }, exposures: [bench], runAt: '2026-11-27T09:00:00Z', taxonomy: TAXONOMY, checkin: { recovery: 'ok' } });
    assert.deepEqual(planShown(run).filter((p) => p.kind === 'EASY_WEEK').map((p) => p.proposalId), [], 'its signal no longer holds');
    assert.notEqual(run.plan.runtime.proposals[easy.proposalId]?.status, 'open', 'it is not kept open with stale parameters');
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Accepted plan proposals through recalculate (S4-14-RR2-09; [PRO 2.13], 2.16 step 9; DESIGN.md 16.4 #28). Each is
// offered by one run and accepted by a run on the same inputs, which offers it again under the same id.

// Stage 7 audit R-09-071 (BRIEF §9 "propose an easy week or a reduction, applied as a temporary state that the next run
// reverses"): the set cut is a temporary overlay on an unchanged base, like the easy week it stands in for. Before the
// fix REMOVE_SETS cut rx and base for good ("3 -> 2 sets (rx and base)") and nothing reversed it; this describe was
// meant to change with it.
describe('VOLUME_DOWN accepted: REMOVE_SETS is a temporary overlay, reversed by the run after it expires (DESIGN.md 16.4 #28, [PRO 2.14])', () => {
  // The steady three-day plan with recovery "poor" five days after an easy week ended: no easy week, the reactive
  // signal's alternative instead, one set fewer on every active track (poor recovery), each keeping at least sets.min
  // (2) sets and every checked muscle within the checks it passes now.
  const offered = () => {
    const built = planWith({ sessions: THREE, workouts: TWELVE, planState: { lastEasyWeekEnd: daysBefore(5, 9) } });
    const offer = recalc(built, { checkin: { recovery: 'poor' } });
    const p = planShown(offer).find((x) => x.kind === 'VOLUME_DOWN');
    assert.ok(p, `VOLUME_DOWN is offered (${planShown(offer).map((x) => x.kind).join(', ') || 'none'})`);
    return { built, p, offer };
  };
  const accept = ({ built, p }) => recalc(built, { checkin: { recovery: 'poor' }, decisions: { [p.proposalId]: { action: 'accept', option: 'REMOVE_SETS' } } });
  const renderedSets = (plan, trackId) => api('renderTrack')(plan.prescription.tracks[trackId], plan.prescription.overlays, R).sets;

  test('bench and squat render 3 -> 2 sets at their loads and effort; the base keeps 3 sets; one OVERLAY_ADDED item explains it', () => {
    const offer = offered();
    const remove = offer.p.options.find((o) => o.id === 'REMOVE_SETS');
    assert.ok(remove?.validatorOk, 'REMOVE_SETS is offered as passing');
    const listed = remove.effect.tracks.map((t) => [t.trackId, t.sets]).sort();
    assert.deepEqual(listed, [['tr-79D0BB3A-1', 2], ['tr-D04AC939-1', 2]], 'the option names each track\'s set count while the cut lasts');
    const accepted = accept(offer);
    const overlays = Object.values(accepted.plan.prescription.overlays);
    assert.equal(overlays.length, 1);
    const [o] = overlays;
    assert.deepEqual([o.kind, o.scope, o.effects], ['VOLUME_DOWN', { tracks: ['tr-79D0BB3A-1', 'tr-D04AC939-1'] }, { setsBp: 10000, loadBp: 10000, rirAdd: 0, setsLess: 1 }]);
    assert.deepEqual(o.expires, { sessions: 3, days: 7 }, 'it lasts as the easy week it stands in for: daysPerWeek sessions or 7 days (easyWeek.expires)');
    for (const [trackId, sets] of listed) {
      // The same run without the cut (its own decision on the open session included) holds the base the cut leaves alone.
      const before = offer.offer.plan.prescription.tracks[trackId];
      const t = accepted.plan.prescription.tracks[trackId];
      assert.deepEqual([t.rx, t.base], [before.rx, before.base], `${trackId}: the base prescription is untouched (the original prescription stays recorded)`);
      assert.equal(t.rx.sets, 3);
      const shown = api('renderTrack')(t, accepted.plan.prescription.overlays, R);
      assert.deepEqual([shown.sets, shown.load, shown.effort], [sets, before.rx.load, before.rx.effort], `${trackId}: one set fewer, same load and effort`);
    }
    const items = accepted.changelog.filter((c) => c.kind === 'OVERLAY_ADDED');
    assert.deepEqual(items.map((c) => [c.auto, c.to, c.scope.tracks]), [[false, { kind: 'VOLUME_DOWN', setsLess: 1 }, ['tr-79D0BB3A-1', 'tr-D04AC939-1']]]);
    assert.ok(!accepted.changelog.some((c) => c.kind === 'SETS_CHANGE'), 'no permanent set change');
    assert.notEqual(accepted.plan.runtime.proposals[offer.p.proposalId]?.status, 'open');
    assert.equal(accepted.plan.prescription.planState.lastVolumeChange, RUN_AT, 'VOLUME_UP waits its cooldown from the cut');
    assert.deepEqual(uncoveredPaths(offer.built.plan.prescription, accepted.plan.prescription, accepted.changelog), []);
    assert.equal(commit(accepted).validation.passed, true, 'the candidate passes the validator');
  });

  test('the first run after it expires (7 days, nothing new) reverses it: the base sets rendered again, the overlay in history, a new block', () => {
    const offer = offered();
    const head = commit(accept(offer));
    const id = Object.keys(head.prescription.overlays)[0];
    assert.equal(api('dueState')(head, { runAt: '2026-11-30T09:00:00Z' }), false, 'six days on, not yet due');
    assert.equal(api('dueState')(head, { runAt: '2026-12-01T09:00:00Z' }), true, 'seven days on, a due temporary state: the run is not "nothing new"');
    const reversed = runRecalc({ plan: head, exposures: [], runAt: '2026-12-01T09:00:00Z', taxonomy: TAXONOMY });
    const item = reversed.changelog.find((c) => c.kind === 'OVERLAY_REVERSED');
    assert.deepEqual([item?.auto, item?.scope, item?.from, item?.reason?.code], [true, { overlay: id }, { kind: 'VOLUME_DOWN' }, 'VOLUME_DOWN_EXPIRED']);
    assert.deepEqual(reversed.plan.prescription.overlays, {});
    assert.deepEqual(reversed.plan.prescription.planState.overlayHistory.map((o) => [o.id, o.kind]), [[id, 'VOLUME_DOWN']]);
    for (const trackId of ['tr-79D0BB3A-1', 'tr-D04AC939-1']) {
      const before = head.prescription.tracks[trackId];
      const after = reversed.plan.prescription.tracks[trackId];
      assert.deepEqual([after.rx, after.base], [before.rx, before.base], `${trackId}: the base the cut covered, unchanged`);
      assert.equal(renderedSets(reversed.plan, trackId), 3, `${trackId}: 3 sets again`);
      assert.deepEqual([after.blockBest, after.counters.noProgress], [null, 0], `${trackId}: a new block starts, so the stall check gives the lighter week a fair chance`);
    }
    assert.equal(reversed.plan.prescription.planState.lastEasyWeekEnd, head.prescription.planState.lastEasyWeekEnd, 'a set cut is not the plan\'s easy week');
    assert.equal(reversed.kind, 'prescription', 'the payloads change back, so the routines are written');
  });

  test('a session logged under the cut counts toward its expiry and is evidence only: the three sessions of the week end it', () => {
    const offer = offered();
    const head = commit(accept(offer));
    const exposures = ['A', 'B', 'C'].map((k, i) => makeExposure({ id: `w-cut-${k}`, slot: `${k}0`, trackId: 'tr-79D0BB3A-1', at: `2026-11-2${5 + i}T17:00:00Z`, sets: at(60, 12, 12) }));
    const run = runRecalc({ plan: head, exposures, runAt: '2026-11-28T09:00:00Z', taxonomy: TAXONOMY });
    assert.ok(run.changelog.some((c) => c.kind === 'OVERLAY_REVERSED' && c.reason.code === 'VOLUME_DOWN_EXPIRED' && c.reason.params.by === 'sessions'), 'expired by its sessions');
    assert.ok(!run.changelog.some((c) => c.kind === 'LOAD_UP' && c.scope.trackId === 'tr-79D0BB3A-1'), 'sets at the top under the cut do not load up: evidence only ([PRO 2.4] step 5)');
    assert.equal(run.plan.prescription.tracks['tr-79D0BB3A-1'].rx.load, head.prescription.tracks['tr-79D0BB3A-1'].rx.load);
  });
});

// Stage 7 re-audit R-06-001 (DESIGN.md 16.4 #28: coaching values live in the rules file): the size of the set cut is
// the rules file's progression.volumeDownSetsLess in the proposal as in the overlay. Before the fix recalculation
// picked each track's count with a hard-coded one set fewer (overlays.mjs VOLUME_DOWN_SETS_LESS) and recorded that in
// the OVERLAY_ADDED item, so at a rules value of 2 the option checked sets.min and the floors, and named counts, one set
// above what the overlay then rendered. The steady three-day plan (3 sets a track) with recovery "poor" five days after
// an easy week ended, as above.
describe('VOLUME_DOWN reads the size of the cut from the rules file (R-06-001, progression.volumeDownSetsLess)', () => {
  const built = () => planWith({ sessions: THREE, workouts: TWELVE, planState: { lastEasyWeekEnd: daysBefore(5, 9) } });

  test('at 2 with sets.min 1: the option names 3 -> 1 set, the overlay renders 1, and the OVERLAY_ADDED item records setsLess 2', () => {
    const rules = makeRules({ 'progression.volumeDownSetsLess': 2, 'sets.min': 1 });
    const head = built();
    const offer = recalc(head, { rules, checkin: { recovery: 'poor' } });
    const p = planShown(offer).find((x) => x.kind === 'VOLUME_DOWN');
    assert.ok(p, `VOLUME_DOWN is offered (${planShown(offer).map((x) => x.kind).join(', ') || 'none'})`);
    const remove = p.options.find((o) => o.id === 'REMOVE_SETS');
    assert.ok(remove.validatorOk);
    assert.deepEqual(remove.effect.tracks.map((t) => [t.trackId, t.sets]).sort(), [['tr-79D0BB3A-1', 1], ['tr-D04AC939-1', 1]]);
    const accepted = recalc(head, { rules, checkin: { recovery: 'poor' }, decisions: { [p.proposalId]: { action: 'accept', option: 'REMOVE_SETS' } } });
    const [o] = Object.values(accepted.plan.prescription.overlays);
    assert.equal(o.effects.setsLess, 2);
    for (const pick of remove.effect.tracks) {
      assert.equal(api('renderTrack')(accepted.plan.prescription.tracks[pick.trackId], accepted.plan.prescription.overlays, rules).sets, pick.sets, `${pick.trackId}: the count the option named`);
    }
    assert.deepEqual(accepted.changelog.filter((c) => c.kind === 'OVERLAY_ADDED').map((c) => c.to), [{ kind: 'VOLUME_DOWN', setsLess: 2 }]);
  });

  test('at 2 with sets.min 2: no 3-set track keeps sets.min after the cut, so nothing is picked and no VOLUME_DOWN is offered', () => {
    const rules = makeRules({ 'progression.volumeDownSetsLess': 2 });
    assert.equal(rules.get('sets.min'), 2);
    const offer = recalc(built(), { rules, checkin: { recovery: 'poor' } });
    assert.equal(planShown(offer).filter((x) => x.kind === 'VOLUME_DOWN').length, 0, 'a cut to 1 set is never offered');
  });
});

describe('RESTRUCTURE_FEWER_DAYS and RESTRUCTURE_SHORTER accepted: exactly the generator option chosen, not the recommended one ([PRO 2.13], DESIGN.md 4.15 GeneratorApi)', () => {
  // E13's four-day plan. FEWER_DAYS (adherence 0.625): the generator offers DROP_D (recommended) and DROP_C, each the
  // current layout without that session. SHORTER (overCap 0.6): CURRENT_LAYOUT (recommended, the layout as it stands)
  // and FEWER_SETS (two sets on every track). Accepting the second option of each applies that option's sessions and set
  // counts; a track no slot of the option references is retired; continuing tracks keep their progression state
  // ([PRO 2.22] step 5, 2.21).
  const profile = { schedule: { days: 4, reliable: true }, sessionCapMin: 60 };
  const without = (args, gone) => {
    const p = structuredClone({ sessions: args.plan.prescription.sessions, tracks: args.plan.prescription.tracks });
    p.sessions = p.sessions.filter((s) => s.key !== gone);
    for (const [id, t] of Object.entries(p.tracks)) {
      t.slots = t.slots.filter((k) => !k.startsWith(gone));
      if (t.slots.length === 0) delete p.tracks[id];
    }
    return p;
  };
  const twoSets = (args) => {
    const p = structuredClone({ sessions: args.plan.prescription.sessions, tracks: args.plan.prescription.tracks });
    for (const t of Object.values(p.tracks)) { t.rx.sets = 2; t.base.sets = 2; }
    return p;
  };
  const generatorFor = (kind) => recordingGenerator({
    restructure: (args) => {
      if (args.kind !== kind) throw new Error(`unexpected restructure ${args.kind}`);
      const options = kind === 'RESTRUCTURE_FEWER_DAYS'
        ? [{ id: 'DROP_D', prescription: without(args, 'D'), validatorOk: true }, { id: 'DROP_C', prescription: without(args, 'C'), validatorOk: true }]
        : [{ id: 'CURRENT_LAYOUT', prescription: without(args, 'none'), validatorOk: true }, { id: 'FEWER_SETS', prescription: twoSets(args), validatorOk: true }];
      return { options, recommended: options[0].id };
    },
  });

  test('FEWER_DAYS, DROP_C accepted: sessions A, B and D exactly as laid out, the pulldown (C\'s only track) retired, the others continuing with their loads', () => {
    const built = planWith({ sessions: FOUR, workouts: TEN, profile });
    const offer = recalc(built, { generator: generatorFor('RESTRUCTURE_FEWER_DAYS') });
    const [p] = planShown(offer);
    assert.equal(p?.kind, 'RESTRUCTURE_FEWER_DAYS');
    assert.deepEqual([p.options.map((o) => o.id), p.recommended], [['DROP_D', 'DROP_C'], 'DROP_D']);
    const accepted = recalc(built, { generator: generatorFor('RESTRUCTURE_FEWER_DAYS'), decisions: { [p.proposalId]: { action: 'accept', option: 'DROP_C' } } });
    const want = without({ plan: built.plan }, 'C');
    assert.deepEqual(accepted.plan.prescription.sessions, want.sessions, 'the sessions DROP_C laid out');
    const tracks = accepted.plan.prescription.tracks;
    assert.equal(tracks['tr-6A6C31A5-1'].state, 'RETIRED');
    for (const id of ['tr-79D0BB3A-1', 'tr-D04AC939-1', 'tr-2B4B7310-1']) {
      assert.notEqual(tracks[id].state, 'RETIRED', `${id} continues`);
      assert.equal(tracks[id].rx.load, 6000, `${id} keeps its load`);
    }
    assert.ok(accepted.changelog.some((c) => c.auto === false && c.paths.includes('/sessions')), 'an accepted item covers the sessions');
    assert.notEqual(accepted.plan.runtime.proposals[p.proposalId]?.status, 'open');
    assert.deepEqual(uncoveredPaths(built.plan.prescription, accepted.plan.prescription, accepted.changelog), []);
  });

  // Stage 7 audit R-11-091 (BRIEF §9 "fewer days"): the generator lays the options out under the proposal's days, so
  // taking one records that schedule, as RETURN_TO_LEVEL records its profile change; before the fix the profile kept
  // four days, and the next run measured adherence against days the lifter had given up and offered the restructure
  // again.
  test('FEWER_DAYS accepted: the profile\'s schedule takes the proposal\'s days in a PROFILE_UPDATE item, the rest of the schedule kept', () => {
    const built = planWith({ sessions: FOUR, workouts: TEN, profile });
    const offer = recalc(built, { generator: generatorFor('RESTRUCTURE_FEWER_DAYS') });
    const [p] = planShown(offer);
    const days = p.reason.params.days;
    assert.ok(Number.isInteger(days) && days < 4, `the proposal suggests fewer than four days (${days})`);
    const accepted = recalc(built, { generator: generatorFor('RESTRUCTURE_FEWER_DAYS'), decisions: { [p.proposalId]: { action: 'accept', option: 'DROP_C' } } });
    assert.deepEqual(accepted.plan.profile.schedule, { ...built.plan.profile.schedule, days });
    const item = accepted.changelog.find((c) => c.kind === 'PROFILE_UPDATE');
    assert.deepEqual(item?.scope, { fields: ['schedule'] }, 'one PROFILE_UPDATE names the schedule (its value stays local, [PRO 2.17])');
    assert.equal(item.auto, false, 'the user took it with the option');
    const declined = recalc(built, { generator: generatorFor('RESTRUCTURE_FEWER_DAYS'), decisions: { [p.proposalId]: { action: 'decline' } } });
    assert.deepEqual(declined.plan.profile.schedule, built.plan.profile.schedule, 'a declined restructure changes no schedule');
  });

  test('SHORTER, FEWER_SETS accepted: every track 2 sets (rx and base), the four sessions unchanged otherwise', () => {
    const built = planWith({ sessions: FOUR, workouts: TEN, profile, durations: [58, 67, 71, 64, 69, 200] });
    const offer = recalc(built, { generator: generatorFor('RESTRUCTURE_SHORTER') });
    const [p] = planShown(offer);
    assert.equal(p?.kind, 'RESTRUCTURE_SHORTER');
    assert.equal(p.recommended, 'CURRENT_LAYOUT');
    const accepted = recalc(built, { generator: generatorFor('RESTRUCTURE_SHORTER'), decisions: { [p.proposalId]: { action: 'accept', option: 'FEWER_SETS' } } });
    assert.deepEqual(accepted.plan.prescription.sessions.map((s) => s.key), ['A', 'B', 'C', 'D']);
    for (const t of Object.values(accepted.plan.prescription.tracks)) {
      assert.deepEqual([t.rx.sets, t.base.sets], [2, 2], `${t.trackId} holds FEWER_SETS' 2 sets`);
      assert.notEqual(t.state, 'RETIRED');
    }
    assert.notEqual(accepted.plan.runtime.proposals[p.proposalId]?.status, 'open');
    assert.deepEqual(uncoveredPaths(built.plan.prescription, accepted.plan.prescription, accepted.changelog), []);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Stage 6 findings p7-local-only N2 and p5-returning P5-07: an accepted restructure that splits a shared track, and a
// layout that changes the order of exercises a session keeps. The plan is FOUR with Bench Press (Barbell) also in B
// (after the squat), so one bench track holds A0 and B1; the last six sessions run past the 60-minute cap, so
// RESTRUCTURE_SHORTER is offered and its one option is the generator's `layout`.
describe('a restructure that splits a shared track or reorders a session (Stage 6 findings p7-local-only N2, P5-07)', () => {
  const profile = { schedule: { days: 4, reliable: true }, sessionCapMin: 60 };
  const BENCH = 'tr-79D0BB3A-1';
  const SPLIT = 'tr-79D0BB3A-2';
  const SHARED = FOUR.map((x) => (x.key === 'B' ? { ...x, slots: [...x.slots, { name: 'b', templateId: '79D0BB3A', entryId: 'bench_press_barbell' }] } : x));
  const built = (spec = {}) => planWith({ sessions: SHARED, workouts: TEN, profile, durations: [58, 67, 71, 64, 69, 200], ...spec });
  const offerAndAccept = (head, layout) => {
    const generator = () => recordingGenerator({ restructure: (args) => ({ options: [{ id: 'FEWER_SETS', prescription: layout(args), validatorOk: true }], recommended: 'FEWER_SETS' }) });
    const offered = planShown(recalc(head, { generator: generator() }))[0];
    assert.equal(offered?.kind, 'RESTRUCTURE_SHORTER');
    return { offered, candidate: recalc(head, { generator: generator(), decisions: { [offered.proposalId]: { action: 'accept', option: 'FEWER_SETS' } } }) };
  };
  // The layout gives bench 2 sets in B and keeps 3 in A, so the generator makes a second bench track for B, laid out
  // afresh (no load yet, calibrating).
  const splitLayout = (args) => {
    const out = structuredClone({ sessions: args.plan.prescription.sessions, tracks: args.plan.prescription.tracks });
    const bench = out.tracks[BENCH];
    out.tracks[BENCH] = { ...bench, slots: ['A0'] };
    out.tracks[SPLIT] = {
      ...structuredClone(bench), trackId: SPLIT, slots: ['B1'], state: 'CALIBRATING', lastExposureAt: null, blockBest: null,
      base: { ...bench.base, sets: 2 }, rx: { ...bench.rx, sets: 2, load: null },
    };
    out.sessions.find((x) => x.key === 'B').slots[1].trackId = SPLIT;
    return out;
  };

  test('the split-off bench in B continues the bench track\'s state with 2 sets, and the diff reads B: 3 -> 2 sets', () => {
    const head = built();
    const { candidate } = offerAndAccept(head, splitLayout);
    const slotB = candidate.plan.prescription.sessions.find((x) => x.key === 'B').slots.find((x) => x.entryId === 'bench_press_barbell');
    const split = candidate.plan.prescription.tracks[slotB.trackId];
    const kept = candidate.plan.prescription.tracks[BENCH];
    assert.notEqual(slotB.trackId, BENCH, 'B has its own bench track');
    assert.equal(kept.rx.load, 6000, 'this run\'s bench decision: 60 kg');
    const state = (t) => [t.rx.load, t.rx.target, t.state, t.lastExposureAt, t.e1rmRecent, t.base.repRange];
    assert.deepEqual(state(split), state(kept), 'the bench track\'s progression state after this run\'s decision, not the layout\'s fresh track');
    assert.deepEqual([split.rx.sets, kept.rx.sets, split.pending], [2, 3, null], 'each side takes the layout\'s sets');
    // Stage 6 finding P5L-01 ([PRO 2.11]): the block best is a total over the prescribed sets, so the side whose count
    // changes (3 -> 2) starts a new block, while the side that keeps its 3 sets keeps its best.
    assert.notEqual(kept.blockBest, null, 'the premise: the kept side has a block best');
    assert.deepEqual([split.blockBest, split.counters.noProgress, split.counters.noProgressSince], [null, 0, null], 'the 2-set side starts a new block');
    assert.deepEqual([kept.counters.resets, kept.counters.loadDowns], [split.counters.resets, split.counters.loadDowns], 'the counters a new block keeps stay');
    assert.deepEqual(candidate.plan.prescription.tracks[BENCH].slots, ['A0']);
    const items = candidate.changelog.filter((c) => c.rule === 'progression.restructure_shorter.slot' && c.scope.session === 'B');
    assert.deepEqual(items.map((c) => [c.scope.slot, c.from, c.to]), [['B1', { sets: 3 }, { sets: 2 }]], 'one continuing exercise, not removed and added');
    assert.deepEqual(uncoveredPaths(head.plan.prescription, candidate.plan.prescription, candidate.changelog), []);
  });

  test('a pain reduction covering the bench track covers the split-off track too, and the RESTRUCTURE item names it', () => {
    const head = built();
    head.plan.prescription.overlays = {
      'ov-0001': api('painOverlay')({ id: 'ov-0001', tracks: [BENCH], region: 'shoulder', appliedIn: 6, appliedAt: daysBefore(20) }, R),
    };
    head.plan.prescription.tracks[BENCH].state = 'PAIN_HOLD';
    head.plan.validation = { ...head.plan.validation, planSha256: contentHash(head.plan.prescription) };
    const { candidate } = offerAndAccept(head, splitLayout);
    const slotB = candidate.plan.prescription.sessions.find((x) => x.key === 'B').slots.find((x) => x.entryId === 'bench_press_barbell');
    assert.deepEqual(candidate.plan.prescription.overlays['ov-0001'].scope.tracks, [BENCH, slotB.trackId].sort());
    const restructure = candidate.changelog.find((c) => c.kind === 'RESTRUCTURE');
    assert.ok(restructure.paths.includes('/overlays/ov-0001'), 'the overlay change is explained');
    const rendered = api('renderTrack')(candidate.plan.prescription.tracks[slotB.trackId], candidate.plan.prescription.overlays, R);
    assert.equal(rendered.lighter, true, 'B\'s bench still renders the reduction');
    assert.deepEqual(uncoveredPaths(head.plan.prescription, candidate.plan.prescription, candidate.changelog), []);
  });

  test('a layout that puts bench before the squat in B lists the change in its effect (reordered); one that keeps it lists none', () => {
    const reorder = (args) => {
      const out = structuredClone({ sessions: args.plan.prescription.sessions, tracks: args.plan.prescription.tracks });
      const b = out.sessions.find((x) => x.key === 'B');
      b.slots = [b.slots[1], b.slots[0]];
      return out;
    };
    const generator = (layout) => recordingGenerator({ restructure: (args) => ({ options: [{ id: 'FEWER_SETS', prescription: layout(args), validatorOk: true }], recommended: 'FEWER_SETS' }) });
    const moved = planShown(recalc(built(), { generator: generator(reorder) }))[0];
    assert.deepEqual(moved.options[0].effect.reordered, [{ session: 'B', from: ['squat_barbell', 'bench_press_barbell'], to: ['bench_press_barbell', 'squat_barbell'] }]);
    const same = planShown(recalc(built(), { generator: generator((args) => structuredClone({ sessions: args.plan.prescription.sessions, tracks: args.plan.prescription.tracks })) }))[0];
    assert.equal(Object.hasOwn(same.options[0].effect, 'reordered'), false);
  });

  // Stage 6 finding P5-07: where an order came from. The squat-then-bench order of B is the user's own (an APP_REORDER an
  // earlier run adopted, recorded in runtime.snoozes.APP_ORDER), so the layout that reverses it says so (byUser), the
  // generator is told the order to keep (orders), and the record stays while the plan keeps the order.
  const reorderB = (args) => {
    const out = structuredClone({ sessions: args.plan.prescription.sessions, tracks: args.plan.prescription.tracks });
    const b = out.sessions.find((x) => x.key === 'B');
    b.slots = [b.slots[1], b.slots[0]];
    return out;
  };
  const USER_B = ['squat_barbell', 'bench_press_barbell'];

  test('the user\'s own app order reversed by a layout: reordered names it (byUser), and the generator is given the order (P5-07)', () => {
    const head = built();
    head.plan.runtime.snoozes.APP_ORDER = { sessions: { B: [...USER_B] } };
    const gen = recordingGenerator({ restructure: (args) => ({ options: [{ id: 'FEWER_SETS', prescription: reorderB(args), validatorOk: true }], recommended: 'FEWER_SETS' }) });
    const candidate = recalc(head, { generator: gen });
    const [p] = planShown(candidate);
    assert.deepEqual(p.options[0].effect.reordered, [{ session: 'B', from: USER_B, to: [...USER_B].reverse(), byUser: true }]);
    const call = gen.calls.find((c) => c.member === 'restructure');
    assert.deepEqual(call.args.orders, [{ session: 'B', entryIds: USER_B }]);
    assert.deepEqual(candidate.plan.runtime.snoozes.APP_ORDER, { sessions: { B: USER_B } }, 'offered, not taken: the record stays');
    const taken = recalc(head, { generator: gen, decisions: { [p.proposalId]: { action: 'accept', option: 'FEWER_SETS' } } });
    assert.equal(Object.hasOwn(taken.plan.runtime.snoozes, 'APP_ORDER'), false, 'taken, the layout\'s order is the plan\'s and the record ends');
  });

  test('an APP_REORDER adopted this run records the user\'s order (P5-07)', () => {
    const head = built();
    const rebasedPlan = structuredClone(head.plan);
    const b = rebasedPlan.prescription.sessions.find((x) => x.key === 'B');
    const before = b.slots.map((x) => x.key);
    b.slots = [b.slots[1], b.slots[0]];
    const adopted = [{
      kind: 'move', scope: { session: 'B' }, paths: ['/sessions/B/slots', '/sessions/1/slots'], from: before, to: b.slots.map((x) => x.key),
      reason: { code: 'APP_REORDER', params: {} }, items: [],
    }];
    const candidate = recalc(head, { rebased: { plan: rebasedPlan, adopted } });
    assert.deepEqual(candidate.plan.runtime.snoozes.APP_ORDER, { sessions: { B: [...USER_B].reverse() } });
  });
});

// Stage 6 finding P5L-01 ([PRO 2.11]: the block best is a total over the prescribed sets): RETURN_TO_LEVEL cut a rear-delt
// fly from 4 sets to 2 and the track kept its 4-set block best, so three 2-set sessions with rising reps read as no
// progress, a STALL opened, and the user swapped away an exercise that was progressing. Every change of a continuing
// track's working-set count starts a new block. Here Lat Pulldown (Cable) is 4 x 8-12 at 55 kg with a block best of
// 4 x 10 (40 reps); after the cut the lifter does 9-9, 10-10 and 11-11 at 55 kg over 14 days.
describe('a changed working-set count starts a new block, so rising reps after a cut are progress (Stage 6 finding P5L-01)', () => {
  const PULL = 'tr-6A6C31A5-1';
  const profile = { schedule: { days: 2, reliable: true }, sessionCapMin: 60 };
  const SESSIONS = [
    { key: 'A', slots: [{ name: 'pull', templateId: '6A6C31A5', entryId: 'lat_pulldown_cable', grid: GRID.STACK, load: 5500, sets: 4, target: 10, track: { blockBest: { load: 5500, sum: 40 } } }] },
    { key: 'B', slots: [{ name: 'squat', templateId: 'D04AC939', entryId: 'squat_barbell', load: 10000, target: 10 }] },
  ];
  const SIX = [[13, 'A'], [11, 'B'], [8, 'A'], [6, 'B'], [3, 'A'], [1, 'B']]
    .map(([d, k], i) => [`w-c${i + 1}`, d, k, k === 'A' ? { pull: at(55, 10, 10, 10, 10) } : { squat: at(100, 10, 10, 10) }]);
  const rising = (startDay) => [[9, 9], [10, 10], [11, 11]].map((reps, i) => makeExposure({
    id: `w-r${i + 1}`, slot: 'A0', trackId: PULL, at: new Date(Date.parse(RUN_AT) + (startDay + 7 * i) * DAY + 8 * 3600000).toISOString(), sets: at(55, ...reps),
  }));
  // A stall this run opens may wait behind a reactive easy week (two tracks, one stalled: MANY_STALLS), so it is read
  // from the stored proposals and the track's state, not from the proposals shown.
  const stallOf = (candidate) => {
    const stored = Object.values(candidate.plan.runtime.proposals).find((p) => p.kind === 'STALL' && p.scope?.trackId === PULL && p.status === 'open') ?? null;
    return stored ?? (candidate.plan.prescription.tracks[PULL].state === 'STALLED' ? 'STALLED' : null);
  };

  test('a restructure that cuts the pulldown from 4 sets to 2 starts its block again, and three 2-set sessions with rising reps open no STALL', () => {
    const built = planWith({ sessions: SESSIONS, workouts: SIX, profile, durations: [70, 70, 70, 70, 70, 70] });
    const fewer = (args) => {
      const out = structuredClone({ sessions: args.plan.prescription.sessions, tracks: args.plan.prescription.tracks });
      Object.assign(out.tracks[PULL].rx, { sets: 2 });
      out.tracks[PULL].base.sets = 2;
      return out;
    };
    const generator = () => recordingGenerator({ restructure: (args) => ({ options: [{ id: 'FEWER_SETS', prescription: fewer(args), validatorOk: true }], recommended: 'FEWER_SETS' }) });
    const offered = planShown(recalc(built, { generator: generator() })).find((p) => p.kind === 'RESTRUCTURE_SHORTER');
    assert.ok(offered, 'the premise: sessions run past the cap');
    const cut = recalc(built, { generator: generator(), decisions: { [offered.proposalId]: { action: 'accept', option: 'FEWER_SETS' } } });
    const track = cut.plan.prescription.tracks[PULL];
    assert.deepEqual([track.rx.sets, track.blockBest, track.counters.noProgress], [2, null, 0], 'the cut starts a new block');
    assert.deepEqual(cut.plan.prescription.tracks['tr-D04AC939-1'].blockBest, { load: 10000, sum: 30 }, 'the squat keeps its 3 sets, so the block best this run\'s decision gave it stays');
    const later = runRecalc({ plan: commit(cut), exposures: rising(3), runAt: new Date(Date.parse(RUN_AT) + 20 * DAY).toISOString(), taxonomy: TAXONOMY });
    assert.equal(stallOf(later), null, 'no STALL: the reps rose every session');
    const after = later.plan.prescription.tracks[PULL];
    assert.deepEqual([after.counters.noProgress, after.blockBest], [0, { load: 5500, sum: 22 }]);
  });

  test('a set count the sync adopted from an app edit (4 -> 2) starts a new block too: the same three sessions open no STALL', () => {
    const { plan: head } = planWith({ sessions: SESSIONS, workouts: SIX.slice(0, 5), open: 0, profile, activeFrom: daysBefore(60) });
    const rebasedPlan = structuredClone(head);
    const pull = rebasedPlan.prescription.tracks[PULL];
    pull.rx.sets = 2;
    pull.base.sets = 2;
    const adopted = [{
      kind: 'sets', scope: { session: 'A', slot: 'A0', trackId: PULL }, paths: ['/sessions/A/slots/A0', '/sessions/0/slots/0', `/tracks/${PULL}/rx`, `/tracks/${PULL}/base`],
      from: { sets: 4 }, to: { sets: 2 }, reason: { code: 'APP_EDIT', params: { items: [], classes: [] } }, items: ['setRemoved:6A6C31A5#0:s3', 'setRemoved:6A6C31A5#0:s2'],
    }];
    const candidate = runRecalc({
      plan: head, rebased: { plan: rebasedPlan, adopted }, exposures: rising(-20), runAt: RUN_AT, taxonomy: TAXONOMY,
    });
    assert.equal(candidate.plan.prescription.tracks[PULL].rx.sets, 2, 'the premise: the app\'s 2 sets are adopted');
    assert.equal(stallOf(candidate), null, 'no STALL: the reps rose every session');
    assert.deepEqual(candidate.plan.prescription.tracks[PULL].blockBest, { load: 5500, sum: 22 });
  });
});

// Stage 6 finding p3-advanced/final/N8 ([PRO 2.13] row 2; §9 "propose restructuring to fit real life"; DESIGN.md section
// 9: recalculation compares the estimate with logged durations and reports both): sessions that run long are restructured
// to the lifter's logged pace, holding the volume. Sessions A and B: Chest Press (Machine) and Seated Cable Row 3 x 8-12
// on the 5 kg stack and Leg Press 3 x 8-12, all at 120 s, under a 37-minute cap (budget 2,220 - 180 = 2,040 s). Each is
// estimated at 300 + 2 x (60 + 3 x 45 + 2 x 120) + (90 + 135 + 240) + 4 ramp sets x 90 = 1,995 s = 33.25 min ([GEN 2.8];
// D-062: two before the first upper and the first lower compound at a cap over 30 minutes). The last six sessions ran
// 52, 53.2, 55 (A) and 53.2, 50, 60 minutes (B), all past 37 x 1.1: overCap 1. Each over its estimate, the median ratio is
// 53.2 / 33.25 = 1.6, the pace. The generator gets {holdVolume: true, pace: 1.6}; an option is recommended when every
// session at 1.6 times its estimate fits the 37 minutes.
describe('RESTRUCTURE_SHORTER at the lifter\'s logged pace, holding the volume (Stage 6 finding N8)', () => {
  const PLATE = { kind: 'linear', unit: 'kg', base: 0, step: 250, max: null };
  const SESSIONS = ['A', 'B'].map((key) => ({
    key,
    slots: [
      { name: 'press', templateId: '7EB3F7C3', entryId: 'chest_press_machine', grid: GRID.STACK, load: 5000 },
      { name: 'row', templateId: '0393F233', entryId: 'cable_row_v', grid: GRID.STACK, load: 5000 },
      { name: 'legs', templateId: 'C7973E0E', entryId: 'leg_press', grid: PLATE, load: 10000 },
    ],
  }));
  const done = { press: at(50, 10, 10, 10), row: at(50, 10, 10, 10), legs: at(100, 10, 10, 10) };
  const SIX = [[13, 'A'], [11, 'B'], [8, 'A'], [6, 'B'], [3, 'A'], [1, 'B']].map(([d, k], i) => [`w-p${i + 1}`, d, k, done]);
  const built = () => planWith({
    sessions: SESSIONS, workouts: SIX, profile: { schedule: { days: 2, reliable: true }, sessionCapMin: 37 }, durations: [52, 53.2, 53.2, 50, 55, 60],
    activeFrom: daysBefore(20),
  });
  // The generator's layouts: SUPERSETS keeps every set; FEWER_EXERCISES drops the row (back sets fall). Each carries
  // its sessions' estimates in whole minutes (`effect.minutes`), as the GeneratorApi gives them.
  const layouts = (minutes) => recordingGenerator({
    restructure: (args) => {
      const same = structuredClone({ sessions: args.plan.prescription.sessions, tracks: args.plan.prescription.tracks });
      const fewer = structuredClone(same);
      for (const s of fewer.sessions) s.slots = s.slots.filter((x) => x.entryId !== 'cable_row_v');
      delete fewer.tracks['tr-0393F233-1'];
      return {
        options: [
          { id: 'SUPERSETS', prescription: same, validatorOk: true, effect: { minutes: minutes.SUPERSETS } },
          { id: 'FEWER_EXERCISES', prescription: fewer, validatorOk: true, effect: { minutes: minutes.FEWER_EXERCISES } },
        ],
        recommended: 'SUPERSETS',
      };
    },
  });
  const shorter = (candidate) => planShown(candidate).find((p) => p.kind === 'RESTRUCTURE_SHORTER');

  test('the reason carries the pace and each session\'s logged and estimated minutes; the generator lays out at that pace, holding the volume', () => {
    const generator = layouts({ SUPERSETS: { A: 30, B: 30 }, FEWER_EXERCISES: { A: 22, B: 23 } });
    const p = shorter(recalc(built(), { generator }));
    assert.ok(p, 'RESTRUCTURE_SHORTER is offered');
    assert.deepEqual(p.reason.params, { share: 1, pace: 1.6, sessions: { A: { loggedMin: 53.2, estimatedMin: 33.3 }, B: { loggedMin: 53.2, estimatedMin: 33.3 } } });
    const call = generator.calls.find((c) => c.member === 'restructure' && c.args.kind === 'RESTRUCTURE_SHORTER');
    assert.deepEqual(call.args.restructure, { holdVolume: true, pace: 1.6 });
  });

  // D-081 (Stage 6 finding P6L-01): under the health flag the routine note prescribes a 5-minute cool-down, and the
  // estimate the logged pace is measured against counts it, as every other estimate does (the layouts' minutes
  // included): 1,995 + 300 = 2,295 s, 38.25 minutes, so the pace is 53.2 / 38.25 = 1.39, not 1.6. The flagged head
  // keeps 2 to 3 reps in reserve (DESIGN.md 8.12) and has a 43-minute cap (budget 2,400 s), so it is a valid plan;
  // every session still runs past 43 x 1.10 minutes.
  test('under the health flag the estimate holds the cool-down, and the pace is measured against it (D-081)', () => {
    const SCREEN = { heartCondition: true, chestPainOrDizziness: false, advisedToLimit: false, pregnancy: false, recentSurgery: false };
    const flagged = planWith({
      sessions: SESSIONS.map((s) => ({ ...s, slots: s.slots.map((x) => ({ ...x, track: { effort: [2, 3] } })) })),
      workouts: SIX, durations: [52, 53.2, 53.2, 50, 55, 60], activeFrom: daysBefore(20),
      profile: {
        schedule: { days: 2, reliable: true }, sessionCapMin: 43,
        health: { screen: SCREEN, flag: true, clearance: 'recommended' }, conservative: { value: true, reasons: ['health_flag'] },
      },
    });
    const generator = layouts({ SUPERSETS: { A: 30, B: 30 }, FEWER_EXERCISES: { A: 22, B: 23 } });
    const p = shorter(recalc(flagged, { generator }));
    assert.ok(p, 'RESTRUCTURE_SHORTER is offered');
    assert.deepEqual(p.reason.params, { share: 1, pace: 1.39, sessions: { A: { loggedMin: 53.2, estimatedMin: 38.3 }, B: { loggedMin: 53.2, estimatedMin: 38.3 } } });
    const call = generator.calls.find((c) => c.member === 'restructure' && c.args.kind === 'RESTRUCTURE_SHORTER');
    assert.deepEqual(call.args.restructure, { holdVolume: true, pace: 1.39 });
  });

  test('the layout that fits the cap at the logged pace is recommended over one that keeps the sets but does not (35.2 and 36.8 against 48 minutes)', () => {
    const p = shorter(recalc(built(), { generator: layouts({ SUPERSETS: { A: 30, B: 30 }, FEWER_EXERCISES: { A: 22, B: 23 } }) }));
    const effect = (id) => p.options.find((o) => o.id === id).effect;
    assert.deepEqual(effect('SUPERSETS').paced, { pace: 1.6, minutes: { A: 48, B: 48 }, fits: false });
    assert.deepEqual(effect('FEWER_EXERCISES').paced, { pace: 1.6, minutes: { A: 35.2, B: 36.8 }, fits: true });
    assert.ok(effect('FEWER_EXERCISES').volume.lowered.length > 0, 'the premise: fewer exercises lowers a muscle\'s sets');
    assert.equal(p.recommended, 'FEWER_EXERCISES');
  });

  test('when no layout fits at the pace, the closest is recommended and every option says it does not fit', () => {
    const p = shorter(recalc(built(), { generator: layouts({ SUPERSETS: { A: 24, B: 24 }, FEWER_EXERCISES: { A: 25, B: 25 } }) }));
    assert.deepEqual(p.options.map((o) => [o.id, o.effect.paced.fits]), [['SUPERSETS', false], ['FEWER_EXERCISES', false]]);
    assert.equal(p.recommended, 'SUPERSETS', 'its longest session, 38.4 minutes at the pace, comes closest to the 37');
  });

  // D-084 (Stage 6 finding p3-advanced/closeout/N16; BRIEF §1: the time cap, a hard constraint, ranks above volume
  // minimums): when no layout fits at the pace, the one that comes closest to the cap is recommended, whatever it costs;
  // its costs (the muscle it takes below its floor, the exercise it removes) are in its effect for the skill to state,
  // with the cap question beside it. This replaces the last round's rule (the floor tiers first, then the closest within
  // them), which recommended the supersets here although they left every session 11 minutes past the cap.
  const floorBreaking = () => recordingGenerator({
    restructure: (args) => {
      const same = structuredClone({ sessions: args.plan.prescription.sessions, tracks: args.plan.prescription.tracks });
      const fewer = structuredClone(same);
      for (const s of fewer.sessions) s.slots = s.slots.filter((x) => x.entryId !== 'cable_row_v');
      delete fewer.tracks['tr-0393F233-1'];
      return {
        options: [
          { id: 'FEWER_EXERCISES', prescription: fewer, validatorOk: true, effect: { minutes: { A: 24, B: 24 }, decisions: [{ code: 'VOLUME_BELOW_FLOOR', scope: { muscle: 'lats' } }] } },
          { id: 'SUPERSETS', prescription: same, validatorOk: true, effect: { minutes: { A: 30, B: 30 } } },
        ],
        recommended: 'SUPERSETS',
      };
    },
  });

  test('when no layout fits at the pace, the closest is recommended though it takes a muscle below its floor (D-084, N16)', () => {
    const p = shorter(recalc(built(), { generator: floorBreaking() }));
    const effect = (id) => p.options.find((o) => o.id === id).effect;
    assert.deepEqual(effect('FEWER_EXERCISES').paced, { pace: 1.6, minutes: { A: 38.4, B: 38.4 }, fits: false }, 'the premise: it comes closest, and does not fit');
    assert.deepEqual(effect('SUPERSETS').paced, { pace: 1.6, minutes: { A: 48, B: 48 }, fits: false });
    assert.ok(effect('FEWER_EXERCISES').volume.lowered.length > 0, 'the premise: it lowers a muscle\'s sets');
    assert.equal(p.recommended, 'FEWER_EXERCISES');
    assert.deepEqual(effect('FEWER_EXERCISES').decisions, [{ code: 'VOLUME_BELOW_FLOOR', scope: { muscle: 'lats' } }], 'the muscle it takes below its floor goes with it');
  });

  test('when no layout fits and two come equally close, the one that needs no trade-off is recommended (D-084 tie-break)', () => {
    const tie = recordingGenerator({
      restructure: (args) => {
        const same = structuredClone({ sessions: args.plan.prescription.sessions, tracks: args.plan.prescription.tracks });
        const fewer = structuredClone(same);
        for (const s of fewer.sessions) s.slots = s.slots.filter((x) => x.entryId !== 'cable_row_v');
        delete fewer.tracks['tr-0393F233-1'];
        return {
          options: [
            { id: 'FEWER_EXERCISES', prescription: fewer, validatorOk: true, effect: { minutes: { A: 25, B: 24 }, decisions: [{ code: 'VOLUME_BELOW_FLOOR', scope: { muscle: 'lats' } }] } },
            { id: 'SUPERSETS', prescription: same, validatorOk: true, effect: { minutes: { A: 24, B: 25 } } },
          ],
          recommended: 'FEWER_EXERCISES',
        };
      },
    });
    const p = shorter(recalc(built(), { generator: tie }));
    assert.deepEqual(p.options.map((o) => [o.id, Math.max(...Object.values(o.effect.paced.minutes)), o.effect.paced.fits]), [['FEWER_EXERCISES', 40, false], ['SUPERSETS', 40, false]]);
    assert.equal(p.recommended, 'SUPERSETS');
  });

  test('a layout that fits still ranks first, though it takes a muscle below its floor, over one that needs no trade-off but does not fit (D-084)', () => {
    const fitsFirst = recordingGenerator({
      restructure: (args) => {
        const same = structuredClone({ sessions: args.plan.prescription.sessions, tracks: args.plan.prescription.tracks });
        const fewer = structuredClone(same);
        for (const s of fewer.sessions) s.slots = s.slots.filter((x) => x.entryId !== 'cable_row_v');
        delete fewer.tracks['tr-0393F233-1'];
        return {
          options: [
            { id: 'SUPERSETS', prescription: same, validatorOk: true, effect: { minutes: { A: 30, B: 30 } } },
            { id: 'FEWER_EXERCISES', prescription: fewer, validatorOk: true, effect: { minutes: { A: 23, B: 23 }, decisions: [{ code: 'VOLUME_BELOW_FLOOR', scope: { muscle: 'lats' } }] } },
          ],
          recommended: 'SUPERSETS',
        };
      },
    });
    const p = shorter(recalc(built(), { generator: fitsFirst }));
    assert.deepEqual(p.options.map((o) => [o.id, o.effect.paced.fits]), [['SUPERSETS', false], ['FEWER_EXERCISES', true]]);
    assert.equal(p.recommended, 'FEWER_EXERCISES');
  });

  test('when no layout fits, one that lowers a muscle\'s sets is recommended over one that lowers none when it comes closer (D-084, N16)', () => {
    const p = shorter(recalc(built(), { generator: layouts({ SUPERSETS: { A: 30, B: 30 }, FEWER_EXERCISES: { A: 24, B: 24 } }) }));
    assert.deepEqual(p.options.map((o) => [o.id, o.effect.paced.fits]), [['SUPERSETS', false], ['FEWER_EXERCISES', false]]);
    assert.equal(p.recommended, 'FEWER_EXERCISES', '38.4 minutes at the pace comes closer to the 37 than 48');
  });

  test('when no layout fits and every one lowers a muscle, the closest is recommended (N16)', () => {
    const lowering = recordingGenerator({
      restructure: (args) => {
        const same = structuredClone({ sessions: args.plan.prescription.sessions, tracks: args.plan.prescription.tracks });
        const fewerRows = structuredClone(same);
        for (const s of fewerRows.sessions) s.slots = s.slots.filter((x) => x.entryId !== 'cable_row_v');
        delete fewerRows.tracks['tr-0393F233-1'];
        const fewerPresses = structuredClone(same);
        for (const s of fewerPresses.sessions) s.slots = s.slots.filter((x) => x.entryId !== 'chest_press_machine');
        delete fewerPresses.tracks['tr-7EB3F7C3-1'];
        return {
          options: [
            { id: 'FEWER_SETS', prescription: fewerPresses, validatorOk: true, effect: { minutes: { A: 27, B: 27 } } },
            { id: 'FEWER_EXERCISES', prescription: fewerRows, validatorOk: true, effect: { minutes: { A: 25, B: 25 } } },
          ],
          recommended: 'FEWER_SETS',
        };
      },
    });
    const p = shorter(recalc(built(), { generator: lowering }));
    assert.ok(p.options.every((o) => o.effect.volume.lowered.length > 0 && o.effect.paced.fits === false), 'the premise');
    assert.equal(p.recommended, 'FEWER_EXERCISES', '40 minutes at the pace comes closer than 43.2');
  });

  // D-086 (Stage 6 finding p3-advanced/tail/N18; BRIEF §6 states frequency and neglected areas as rules and the volume
  // band as "roughly"; §1 priority 3: the user allowed supersets, not the removal of exercises): among the layouts that
  // fit at the pace, one that removes no exercise and whose decisions are only VOLUME_BELOW_FLOOR ranks before one that
  // removes an exercise or brings FREQUENCY_ONCE or NEGLECTED_MISSING; the tiers, then the generator's order, break ties
  // within each. The last round ranked the fitting layouts by the tiers alone, so supersets that took the row out of B
  // (the back trained once a week, the rear delts' only direct work gone) were recommended over fewer sets that kept
  // every exercise, because the generator lists supersets first. Here "Supersets" takes the row out of B and pairs each
  // session's first two exercises (the press with the row in A, with the leg press in B); "Fewer sets" keeps every
  // exercise at 2 sets; "Fewer exercises" takes the row out of B alone. Each option's `effect` (minutes, decisions,
  // removed) is the generator's, as the adapter gives it.
  const ROW_OUT_OF_B = [{ session: 'B', entryId: 'cable_row_v', name: 'Seated Cable Row' }];
  const BELOW_FLOOR = [{ code: 'VOLUME_BELOW_FLOOR', scope: { muscle: 'lats' }, value: 2 }];
  const ONCE = { code: 'FREQUENCY_ONCE', scope: { muscle: 'lats' } };
  const NEGLECTED = { code: 'NEGLECTED_MISSING', scope: { group: 'rear_delts' } };
  const layoutsOf = (specs, recommended) => recordingGenerator({
    restructure: (args) => {
      const same = structuredClone({ sessions: args.plan.prescription.sessions, tracks: args.plan.prescription.tracks });
      const paired = structuredClone(same);
      for (const s of paired.sessions) {
        if (s.key === 'B') s.slots = s.slots.filter((x) => x.entryId !== 'cable_row_v');
        for (const x of s.slots.slice(0, 2)) x.supersetGroup = 0;
      }
      const trimmed = structuredClone(same);
      for (const t of Object.values(trimmed.tracks)) {
        t.rx.sets = 2;
        t.base.sets = 2;
      }
      const fewer = structuredClone(same);
      for (const s of fewer.sessions) if (s.key === 'B') s.slots = s.slots.filter((x) => x.entryId !== 'cable_row_v');
      const layouts = { SUPERSETS: paired, FEWER_SETS: trimmed, FEWER_EXERCISES: fewer };
      return {
        options: specs.map(({ id, minutes, ...effect }) => ({ id, prescription: layouts[id], validatorOk: true, effect: { minutes, removed: [], ...effect } })),
        recommended,
      };
    },
  });

  test('of two layouts that fit, "Fewer sets", which keeps every exercise and only takes muscles below their floor, is recommended over supersets that remove one, train a muscle once a week and drop a neglected area (D-086, N18)', () => {
    const generator = layoutsOf([
      { id: 'SUPERSETS', minutes: { A: 22, B: 22 }, removed: ROW_OUT_OF_B, decisions: [ONCE, NEGLECTED, ...BELOW_FLOOR] },
      { id: 'FEWER_SETS', minutes: { A: 23, B: 23 }, decisions: BELOW_FLOOR },
    ], 'SUPERSETS');
    const p = shorter(recalc(built(), { generator }));
    assert.deepEqual(p.options.map((o) => [o.id, o.effect.paced.fits]), [['SUPERSETS', true], ['FEWER_SETS', true]], 'the premise: both fit the 37 minutes at the pace');
    assert.deepEqual(p.options.map((o) => o.effect.removed.length), [1, 0], 'the premise: only the supersets remove an exercise');
    assert.equal(p.recommended, 'FEWER_SETS');
  });

  test('each of removing an exercise, FREQUENCY_ONCE and NEGLECTED_MISSING alone ranks a fitting layout after one that only takes muscles below their floor (D-086, N18)', () => {
    for (const [what, costs] of [
      ['removes an exercise, with no decision', { removed: ROW_OUT_OF_B }],
      ['trains a muscle once a week', { decisions: [ONCE] }],
      ['leaves a neglected area without direct work', { decisions: [NEGLECTED] }],
    ]) {
      const generator = layoutsOf([
        { id: 'SUPERSETS', minutes: { A: 22, B: 22 }, ...costs },
        { id: 'FEWER_SETS', minutes: { A: 23, B: 23 }, decisions: BELOW_FLOOR },
      ], 'SUPERSETS');
      const p = shorter(recalc(built(), { generator }));
      assert.ok(p.options.every((o) => o.effect.paced.fits === true), `${what}: the premise, both fit`);
      assert.equal(p.recommended, 'FEWER_SETS', `the superset layout ${what}`);
    }
  });

  test('the tiers, then the generator\'s order, still break ties among fitting layouts of the same rank (D-086, N18)', () => {
    const keeps = shorter(recalc(built(), {
      generator: layoutsOf([
        { id: 'FEWER_SETS', minutes: { A: 23, B: 23 }, decisions: BELOW_FLOOR },
        { id: 'SUPERSETS', minutes: { A: 22, B: 22 } },
      ], 'FEWER_SETS'),
    }));
    assert.equal(keeps.recommended, 'SUPERSETS', 'neither removes an exercise: the one that needs no trade-off comes first, though listed second');
    const costly = shorter(recalc(built(), {
      generator: layoutsOf([
        { id: 'SUPERSETS', minutes: { A: 22, B: 22 }, removed: ROW_OUT_OF_B, decisions: [ONCE] },
        { id: 'FEWER_EXERCISES', minutes: { A: 21, B: 21 }, removed: ROW_OUT_OF_B },
      ], 'SUPERSETS'),
    }));
    assert.equal(costly.recommended, 'FEWER_EXERCISES', 'both remove an exercise: the one that needs no trade-off comes first, though listed second');
    const sameCost = shorter(recalc(built(), {
      generator: layoutsOf([
        { id: 'FEWER_EXERCISES', minutes: { A: 21, B: 21 }, removed: ROW_OUT_OF_B, decisions: [ONCE] },
        { id: 'SUPERSETS', minutes: { A: 22, B: 22 }, removed: ROW_OUT_OF_B, decisions: [NEGLECTED] },
      ], 'SUPERSETS'),
    }));
    assert.equal(sameCost.recommended, 'FEWER_EXERCISES', 'same rank and tier: the generator\'s order');
  });

  test('when no layout fits, D-084 and its tie-break are unchanged: of two equally close, the one that needs no trade-off is recommended though it removes an exercise (D-086, N18)', () => {
    const p = shorter(recalc(built(), {
      generator: layoutsOf([
        { id: 'FEWER_SETS', minutes: { A: 25, B: 24 }, decisions: BELOW_FLOOR },
        { id: 'SUPERSETS', minutes: { A: 24, B: 25 }, removed: ROW_OUT_OF_B },
      ], 'FEWER_SETS'),
    }));
    assert.deepEqual(p.options.map((o) => [o.id, Math.max(...Object.values(o.effect.paced.minutes)), o.effect.paced.fits]), [['FEWER_SETS', 40, false], ['SUPERSETS', 40, false]]);
    assert.equal(p.recommended, 'SUPERSETS');
  });

  // The pairs a layout makes (`effect.pairs`, D-086, N18): the skill cites a preference the user stated for supersets
  // only for the pairing itself, naming the pairs, so each generated option lists every superset pair of its sessions
  // that the plan's session of that key does not already make, by entry id in slot order; none when it makes no new one.
  test('a layout lists the superset pairs it makes, by session, and a layout that pairs nothing new lists none (D-086, N18)', () => {
    const generator = layoutsOf([
      { id: 'SUPERSETS', minutes: { A: 22, B: 22 }, removed: ROW_OUT_OF_B },
      { id: 'FEWER_SETS', minutes: { A: 23, B: 23 }, decisions: BELOW_FLOOR },
    ], 'SUPERSETS');
    const p = shorter(recalc(built(), { generator }));
    const effect = (id) => p.options.find((o) => o.id === id).effect;
    assert.deepEqual(effect('SUPERSETS').pairs, [
      { session: 'A', entryIds: ['chest_press_machine', 'cable_row_v'] },
      { session: 'B', entryIds: ['chest_press_machine', 'leg_press'] },
    ]);
    assert.equal(effect('FEWER_SETS').pairs, undefined);
  });

  test('a pair the plan already makes in a session is not listed again; the same exercises paired in another session are (D-086, N18)', () => {
    const pairedInA = SESSIONS.map((s) => (s.key !== 'A' ? s : {
      ...s, slots: s.slots.map((x) => (x.name === 'press' || x.name === 'row' ? { ...x, slot: { supersetGroup: 0, restSeconds: x.name === 'press' ? 0 : 90 } } : x)),
    }));
    const plan = planWith({
      sessions: pairedInA, workouts: SIX, profile: { schedule: { days: 2, reliable: true }, sessionCapMin: 37 }, durations: [52, 53.2, 53.2, 50, 55, 60],
      activeFrom: daysBefore(20),
    });
    const generator = recordingGenerator({
      restructure: (args) => {
        const layout = structuredClone({ sessions: args.plan.prescription.sessions, tracks: args.plan.prescription.tracks });
        for (const x of layout.sessions.find((s) => s.key === 'B').slots.slice(0, 2)) x.supersetGroup = 0;
        return { options: [{ id: 'SUPERSETS', prescription: layout, validatorOk: true, effect: { minutes: { A: 20, B: 20 }, removed: [] } }], recommended: 'SUPERSETS' };
      },
    });
    const p = shorter(recalc(plan, { generator }));
    assert.ok(p, 'RESTRUCTURE_SHORTER is offered');
    assert.deepEqual(p.options[0].effect.pairs, [{ session: 'B', entryIds: ['chest_press_machine', 'cable_row_v'] }]);
  });
});
