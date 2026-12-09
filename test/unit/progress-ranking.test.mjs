// The stall ranking and the track-proposal budgets through recalculate() ([PRO 2.12] "Stall ranking" and "Budgets",
// [PRO 2.13] the reactive easy week; E6; [PRO 7] "every ranking row of 2.12", "budgets and suppression").
//   The first matching rule gives the recommended option:
//   1. fatigue signs (REPEATED_REDUCTIONS, at least 2 harder-than-target exposures in the streak, or recovery "poor"):
//      SET_COUNT -1 (at least 2 sets remain); with at least 40 % of active tracks stalled, the plan-level EASY_WEEK
//      instead;
//   2. LINEAR_EXHAUSTED: SWITCH_TO_DOUBLE;
//   3. the range top within 2 reps of the cap, or the track at least 12 weeks old: SWAP_VARIATION;
//   4. the primary muscle's weekly fractional sets below 0.5 of its band (the midpoint), recovery not "poor": SET_COUNT +1;
//   5. otherwise CHANGE_REP_RANGE.
//   An option kind accepted in the track's previous stall is not recommended again, though it stays listed.
//   Budgets: every PAIN is shown; at most 3 other track proposals per run, ordered REPEATED_REDUCTIONS, STALL, then
//   COARSE_STEP, PROGRESS_BEYOND, AT_MINIMUM_LOAD, then SKIP, then track id; the rest wait with the same ids. While a
//   plan-level EASY_WEEK proposal is open in a run, new STALL proposals wait.
//
// The plan: sessions A, B, C, each Lat Pulldown (Cable) 3 sets (X0, the E6 track), Dumbbell Row 2 sets (X1), bench (X2)
// and squat (X3). Lats (intermediate band 10-20) get 3 x 3 direct sets from the pulldown and 2 x 3 from the row: 15, the
// band's midpoint, so not "low"; without the row 9, below it. One stalled track of four is a share of 0.25. Weekly
// volume needs the taxonomy's muscles (DESIGN.md 4.9), which DESIGN.md 4.15's recalculate input does not list; it is
// passed as the package reads it (`taxonomy`).

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import {
  GRID, GRID_ANSWERS, R, TAXONOMY, api, at, clone, commit, ledgerEntry, makeDatabase, makeExposure, makePlan, makeSession, makeSlot, makeTrack, rpeAt,
  runRecalc, toyEntry,
} from './progress-harness.test.mjs';

const LAT = 'tr-6A6C31A5-1';
const ROW = 'tr-F1E57334-1';
const DB = makeDatabase({
  lat_pulldown_cable: { coaching: { ...toyEntry('lat_pulldown_cable').coaching, rangeAlternatives: [[10, 15]] } },
});
const RUN_AT = '2026-11-17T09:00:00Z';

function latPlan(spec = {}) {
  const withRow = spec.withRow ?? true;
  const last = spec.last ?? '2026-10-29T17:00:00Z';
  const tracks = [
    makeTrack({
      templateId: '6A6C31A5', entryId: 'lat_pulldown_cable', grid: GRID.STACK, range: [8, 12], effort: [1, 2], load: 5500, target: 10,
      blockBest: { load: 5500, sum: 27 }, slots: ['A0', 'B0', 'C0'], role: 'accessory', lastExposureAt: last, ...(spec.lat ?? {}),
    }),
    makeTrack({ templateId: '79D0BB3A', entryId: 'bench_press_barbell', load: 8000, target: 10, slots: ['A2', 'B2', 'C2'], lastExposureAt: last }),
    makeTrack({ templateId: 'D04AC939', entryId: 'squat_barbell', range: [6, 10], load: 10000, target: 7, slots: ['A3', 'B3', 'C3'], lastExposureAt: last }),
  ];
  if (withRow) {
    tracks.push(makeTrack({
      templateId: 'F1E57334', entryId: 'dumbbell_row', grid: GRID.DB, range: [8, 12], effort: [1, 2], load: 2400, target: 10, sets: 2,
      blockBest: { load: 2400, sum: 18 }, slots: ['A1', 'B1', 'C1'], role: 'accessory', lastExposureAt: last, ...(spec.row ?? {}),
    }));
  }
  const sessions = ['A', 'B', 'C'].map((k) => makeSession(k, [
    makeSlot({ key: `${k}0`, entryId: 'lat_pulldown_cable', templateId: '6A6C31A5' }),
    ...(withRow ? [makeSlot({ key: `${k}1`, entryId: 'dumbbell_row', templateId: 'F1E57334' })] : []),
    makeSlot({ key: `${k}2`, entryId: 'bench_press_barbell', templateId: '79D0BB3A' }),
    makeSlot({ key: `${k}3`, entryId: 'squat_barbell', templateId: 'D04AC939' }),
  ]));
  // Resistance bands are a "varies" item in a commercial gym ([TAX T5]); this lifter confirmed them, so the pulldown's
  // database swap (Lat Pulldown (Band)) is in the pool.
  const equipment = {
    location: 'commercial_gym', items: [], confirmed: ['resistance_bands'], exclude: [], grids: clone(GRID_ANSWERS), dumbbellConvention: 'per_dumbbell', gymChanged: false,
  };
  return makePlan({
    // The last easy week ended 28 days before the run, so no planned one is due (easyWeek.plannedEveryWeeks 6); a due one
    // is offered beside any other plan proposal (P3-07) and, unlike a reactive one, holds no STALL back (P4-06).
    tracks, sessions, db: spec.db ?? DB, profile: { equipment, ...(spec.profile ?? {}) }, planState: { lastEasyWeekEnd: spec.lastEasyWeekEnd ?? '2026-10-20T09:00:00Z' },
    runtime: { activeFrom: spec.activeFrom ?? '2026-10-01T10:00:00Z', ...(spec.runtime ?? {}) },
    header: { createdAt: '2026-11-01T09:00:00Z' }, ...(spec.overlays ? { overlays: spec.overlays } : {}),
  });
}

const DATES = ['2026-11-02', '2026-11-09', '2026-11-16'];
const ids = ['p1', 'p2', 'p3'];
/** E6's three non-improving exposures of the pulldown (55 x 10, 9, 8), or the given sets. */
const latStreak = (sets = () => at(55, 10, 9, 8)) => DATES.map((d, i) => makeExposure({ id: ids[i], slot: 'A0', trackId: LAT, at: `${d}T17:00:00Z`, sets: sets(i) }));
const stallOf = (candidate, trackId = LAT) => candidate.proposals.find((p) => p.kind === 'STALL' && p.scope?.trackId === trackId);
function stall(spec, exposures = latStreak(), extra = {}) {
  const candidate = runRecalc({ plan: latPlan(spec), db: DB, runAt: RUN_AT, exposures, taxonomy: TAXONOMY, ...extra });
  const p = stallOf(candidate);
  assert.ok(p, `a STALL proposal is shown (proposals: ${candidate.proposals.map((x) => x.kind).join(', ') || 'none'})`);
  return { candidate, p };
}

describe('stall ranking rows ([PRO 2.12])', () => {
  test('E6: no fatigue, not linear, top 12 three below the cap, a young track, lats at the midpoint: CHANGE_REP_RANGE 8-12 -> 10-15', () => {
    const { p } = stall({});
    assert.equal(p.proposalId, 'pr-cf7d4ebce70d');
    assert.equal(p.recommended, 'CHANGE_REP_RANGE');
    const option = p.options.find((o) => o.id === 'CHANGE_REP_RANGE');
    assert.deepEqual(option.effect.repRange, [10, 15]);
    assert.equal(option.effect.load, 5000);
  });

  test('near the cap: range 10-14 (top(55) = 14, one below the cap 15): SWAP_VARIATION', () => {
    // lo 10, rirMin 1: need = ceil((6000 x 41 - 5500 x 31) / 5500) = ceil(13.73) = 14. 55 x 11, 10, 10 (total 31) does
    // not beat the block best (55 kg, 31).
    const { p } = stall({ lat: { range: [10, 14], target: 11, blockBest: { load: 5500, sum: 31 } } }, latStreak(() => at(55, 11, 10, 10)));
    assert.equal(p.recommended, 'SWAP_VARIATION');
  });

  test('a track at least 12 weeks old (trained since 2026-07-06, plan applied 2026-06-01): SWAP_VARIATION', () => {
    const old = makeExposure({ id: 'w-0706', slot: 'A0', trackId: LAT, at: '2026-07-06T17:00:00Z', sets: at(50, 10, 10, 10) });
    const runtime = {
      ledger: { 'w-0706': ledgerEntry('2026-07-06T17:00:00Z', 'A', ['w-0706@A0']) },
      exposures: { 'w-0706@A0': { ...old, decisionId: `run-0002/${LAT}` } },
    };
    const { p } = stall({ activeFrom: '2026-06-01T10:00:00Z', runtime, lat: { stateSince: 1 } });
    assert.equal(p.recommended, 'SWAP_VARIATION');
  });

  test('low volume (no row: lats at 9 weekly sets, below the midpoint 15) and recovery not poor: SET_COUNT +1', () => {
    const { p } = stall({ withRow: false });
    assert.equal(p.recommended, 'SET_COUNT');
    assert.equal(p.options.find((o) => o.id === 'SET_COUNT').effect.sets, 4);
  });

  // The row at 3 sets keeps upper back inside its band after the pulldown drops a set (9 + 0.5 x 6 = 12 of the floor
  // 10, against 9 + 4.5 = 13.5 before; lats 15 after), so SET_COUNT -1 passes the validator (C8) and can be the
  // recommendation; with the row at 2 sets upper back would fall to 6 + 3 = 9 and the option would be blocked.
  test('fatigue: two harder-than-target exposures (RPE 10 on the last set, RIR 0 < rirMin 1): SET_COUNT -1 (3 -> 2 sets)', () => {
    const hard = (i) => (i < 2 ? rpeAt(55, [10, 7], [9, 8], [8, 10]) : at(55, 10, 9, 8));
    const { p } = stall({ row: { sets: 3 } }, latStreak(hard));
    assert.equal(p.recommended, 'SET_COUNT');
    assert.equal(p.options.find((o) => o.id === 'SET_COUNT').effect.sets, 2);
  });

  test('fatigue: check-in recovery "poor" (an easy week ended 5 days ago, so no plan easy week): SET_COUNT -1', () => {
    const { p } = stall({ lastEasyWeekEnd: '2026-11-12T09:00:00Z', row: { sets: 3 } }, latStreak(), { checkin: { recovery: 'poor' } });
    assert.equal(p.recommended, 'SET_COUNT');
    assert.equal(p.options.find((o) => o.id === 'SET_COUNT').effect.sets, 2);
  });

  test('an option accepted in the previous stall is not recommended again but stays listed (remediesTried)', () => {
    const { p } = stall({ lat: { remediesTried: ['CHANGE_REP_RANGE'] } });
    assert.notEqual(p.recommended, 'CHANGE_REP_RANGE');
    assert.ok(p.options.some((o) => o.id === 'CHANGE_REP_RANGE'), 'CHANGE_REP_RANGE stays listed');
  });

  test('fatigue with 2 of 4 tracks stalled (0.5 >= 0.4): the plan-level EASY_WEEK is offered instead and the new STALLs wait', () => {
    const hard = (i) => (i < 2 ? rpeAt(55, [10, 7], [9, 8], [8, 10]) : at(55, 10, 9, 8));
    // The row, 2 x 8-12 at 24 kg with the block best (24 kg, 19): 10, 9 each time (total 19), RPE 10 on the last set twice.
    const rowHard = (i) => (i < 2 ? rpeAt(24, [10, 8], [9, 10]) : at(24, 10, 9));
    const rows = DATES.map((d, i) => makeExposure({ id: ids[i], slot: 'A1', trackId: ROW, at: `${d}T17:00:00Z`, sets: rowHard(i) }));
    const candidate = runRecalc({
      plan: latPlan({ row: { blockBest: { load: 2400, sum: 19 }, target: 10 } }), db: DB, runAt: RUN_AT,
      exposures: [...latStreak(hard), ...rows], taxonomy: TAXONOMY,
    });
    const easy = candidate.proposals.filter((p) => p.kind === 'EASY_WEEK');
    assert.equal(easy.length, 1, `a plan-level EASY_WEEK (proposals: ${candidate.proposals.map((x) => x.kind).join(', ')})`);
    assert.equal(candidate.proposals.filter((p) => p.kind === 'STALL').length, 0, 'the new STALLs wait');
    // Stage 6 finding P4-06: the easy week's reason names the STALLs it holds back.
    assert.equal(easy[0].reason.code, 'MANY_STALLS');
    assert.deepEqual(easy[0].reason.params.held, [LAT, ROW]);
  });
});

// Stage 6 finding P4-06 (§9: propose one change and give the reason): only a reactive easy week (poor recovery, a broad
// drop, many stalls) answers a stall, so only it holds this run's new STALLs back, naming them in its reason (`held`).
// A planned easy week is due by the calendar ([PRO 2.13] plannedEasyDue: 6 weeks since the last one ended); the STALL
// it would hold back would wait until after the easy week, so it is shown beside it.
describe('a planned easy week holds no STALL back (Stage 6 finding P4-06)', () => {
  test('a due planned easy week (the last ended 47 days ago) and the pulldown\'s new STALL are both shown', () => {
    const { candidate, p } = stall({ lastEasyWeekEnd: '2026-10-01T09:00:00Z' });
    const easy = candidate.proposals.filter((x) => x.kind === 'EASY_WEEK');
    assert.deepEqual(easy.map((x) => x.reason.code), ['PLANNED'], 'the planned easy week is offered');
    assert.equal(easy[0].reason.params.held, undefined, 'it holds nothing back');
    assert.equal(p.openedIn, candidate.plan.header.version, 'the STALL opened in this run is shown');
  });

  test('recovery "poor" makes the easy week reactive (POOR_RECOVERY): the new STALL waits and is named in held', () => {
    // An easy week ended 47 days ago, so a reactive one may be offered; the pulldown stalls (three exposures, no fatigue
    // in the streak, but recovery is poor).
    const candidate = runRecalc({ plan: latPlan({ lastEasyWeekEnd: '2026-10-01T09:00:00Z' }), db: DB, runAt: RUN_AT, exposures: latStreak(), taxonomy: TAXONOMY, checkin: { recovery: 'poor' } });
    const easy = candidate.proposals.filter((x) => x.kind === 'EASY_WEEK');
    assert.deepEqual(easy.map((x) => x.reason.code), ['POOR_RECOVERY']);
    assert.equal(stallOf(candidate), undefined, 'the STALL waits behind the reactive easy week');
    assert.deepEqual(easy[0].reason.params.held, [LAT]);
  });
});

describe('track-proposal budgets ([PRO 2.12] "Budgets", edge case 45)', () => {
  // Six tracks already wait on open proposals from earlier runs; this run brings a squat workout. An easy week ended 5
  // days ago, so four stalled tracks of eight raise no plan easy week.
  const T = {
    bench: ['79D0BB3A', 'bench_press_barbell'], incline: ['07B38369', 'incline_press_dumbbell'], chest: ['7EB3F7C3', 'chest_press_machine'],
    lateral: ['422B08F1', 'lateral_raise_dumbbell'], lat: ['6A6C31A5', 'lat_pulldown_cable'], curl: ['37FCC2BB', 'bicep_curl_dumbbell'],
    row: ['F1E57334', 'dumbbell_row'], squat: ['D04AC939', 'squat_barbell'],
  };
  const tid = (name) => `tr-${T[name][0]}-1`;
  const open = (kind, name, trigger, code) => {
    const scope = { trackId: tid(name) };
    return {
      proposalId: api('proposalId')(kind, scope, trigger), kind, scope, trigger, status: 'open', openedIn: 6, reason: { code, params: {} },
      options: [{ id: 'SWAP_VARIATION', effect: {}, validatorOk: true }], recommended: 'SWAP_VARIATION',
    };
  };
  const waiting = {
    bench: open('STALL', 'bench', { since: 'w-1' }, 'NO_PROGRESS'),
    incline: open('STALL', 'incline', { since: 'w-2' }, 'NO_PROGRESS'),
    chest: open('STALL', 'chest', { since: 'w-3' }, 'REPEATED_REDUCTIONS'),
    lateral: open('COARSE_STEP', 'lateral', { load: 800 }, 'COARSE_STEP'),
    lat: open('SKIP', 'lat', { since: 'w-4' }, 'SKIPPED'),
    curl: open('PAIN', 'curl', { checkinVersion: 6 }, 'PAIN_REPORTED'),
  };
  const STATE = { bench: 'STALLED', incline: 'STALLED', chest: 'STALLED', lateral: 'STALLED', lat: 'SKIP_REVIEW', curl: 'PAIN_HOLD', row: 'PROGRESSING', squat: 'PROGRESSING' };

  // Each track's load is on its equipment's grid and its shown range is [8, top(L)] at RIR 1 ([PRO 2.2]), so the head
  // passes the validator (C15, C23): bench 80 kg and squat 100 kg on the bar, the incline press 20 kg, the row 24 kg
  // and the curl 12 kg per dumbbell, the chest press 50 kg and the pulldown 55 kg on a stack. need is
  // ceil((E(harder) x 39 - E x 31) / E): 10, 9, 12, 12, 12 and 12 for those six (top 12), 15 for the curl (14 kg next,
  // top 15 under its rep-class cap 30) and 18 for the 8 kg lateral raise (10 kg next).
  const LOADS = { bench: [8000, GRID.BAR, 12], incline: [2000, GRID.DB, 12], chest: [5000, GRID.STACK, 12], lateral: [800, GRID.DB, 18],
    lat: [5500, GRID.STACK, 12], curl: [1200, GRID.DB, 15], row: [2400, GRID.DB, 12], squat: [10000, GRID.BAR, 12] };
  function budgetPlan() {
    const names = Object.keys(T);
    const tracks = names.map((name, i) => makeTrack({
      templateId: T[name][0], entryId: T[name][1], grid: LOADS[name][1],
      range: [8, 12], load: LOADS[name][0], target: 10, slots: [`A${i}`], state: STATE[name], pending: waiting[name]?.proposalId ?? null,
      lastExposureAt: '2026-11-10T17:00:00Z', role: name === 'squat' || name === 'bench' ? 'main' : 'accessory', repsCap: name === 'lateral' || name === 'curl' ? 30 : 15,
      shownTop: LOADS[name][2],
    }));
    const sessions = [makeSession('A', names.map((name, i) => makeSlot({ key: `A${i}`, entryId: T[name][1], templateId: T[name][0] })))];
    const overlays = {
      'ov-0004': {
        id: 'ov-0004', kind: 'PAIN_REDUCTION', scope: { tracks: [tid('curl')] }, effects: { setsBp: 10000, loadBp: 8000, rirAdd: 2 },
        expires: null, progress: { sessions: 0 }, appliedIn: 6, appliedAt: '2026-11-05T09:02:00Z', reason: { code: 'PAIN_REPORTED', params: { checkinVersion: 6 } },
      },
    };
    return makePlan({
      tracks, sessions, overlays, profile: { schedule: { days: 1, reliable: true }, sessionCapMin: 120 },
      planState: { lastEasyWeekEnd: '2026-11-12T09:00:00Z' },
      runtime: { activeFrom: '2026-09-01T10:00:00Z', proposals: Object.fromEntries(Object.values(waiting).map((p) => [p.proposalId, p])) },
      header: { createdAt: '2026-11-12T09:00:00Z' },
    });
  }

  test('every PAIN is shown; then at most 3: REPEATED_REDUCTIONS first, then the STALLs by track id; COARSE_STEP and SKIP wait with their ids', () => {
    const squatIndex = Object.keys(T).indexOf('squat');
    const exposure = makeExposure({ id: 'w-1116', slot: `A${squatIndex}`, trackId: tid('squat'), at: '2026-11-16T17:00:00Z', sets: at(100, 10, 10, 10) });
    const candidate = runRecalc({ plan: budgetPlan(), exposures: [exposure], runAt: RUN_AT });
    const shown = candidate.proposals.map((p) => p.proposalId);
    assert.ok(shown.includes(waiting.curl.proposalId), 'PAIN is always shown');
    const track = candidate.proposals.filter((p) => ['STALL', 'COARSE_STEP', 'PROGRESS_BEYOND', 'AT_MINIMUM_LOAD', 'SKIP'].includes(p.kind));
    assert.deepEqual(track.map((p) => p.proposalId), [waiting.chest.proposalId, waiting.incline.proposalId, waiting.bench.proposalId]);
    for (const name of ['lateral', 'lat']) {
      assert.equal(candidate.plan.runtime.proposals[waiting[name].proposalId]?.status, 'open', `${name}: waits, still open with its id`);
      assert.ok(!shown.includes(waiting[name].proposalId), `${name}: not shown this run`);
    }
  });
});

// Stage 6 findings P4-03 and P4-06 through recalculate ([PRO 2.13] stalledShare, §6 Recovery, §9 "Stalled for several
// sessions: propose one change ... and give the reason"): the E6 pulldown stalls (55 x 10, 9, 8 three times) while the
// dumbbell row reaches the top of its range at the heaviest dumbbell (30 kg, whose range runs to the cap, 8-15: 15, 15 on
// p1 to p3, PROGRESS_BEYOND, NO_HEAVIER_LOAD). Counting the row as stalled made 2 of 4 tracks (0.5, over signals.stalledShareForEasyWeek 0.4) a
// plan easy week, which held the pulldown's STALL back. The row waits on a heavier dumbbell, not on recovery, so the
// share is 1 of 4: no easy week, and the pulldown's STALL is shown with its reason. When real stalls do make an easy
// week, its MANY_STALLS reason names them (`stalled`).
describe('a load ceiling is not a stall for the plan easy week (Stage 6 P4-03, P4-06)', () => {
  const rowAtTop = DATES.map((d, i) => makeExposure({ id: ids[i], slot: 'A1', trackId: ROW, at: `${d}T17:00:00Z`, sets: at(30, 15, 15) }));
  const run = () => runRecalc({
    plan: latPlan({ row: { load: 3000, target: 15, shownTop: 15, blockBest: { load: 3000, sum: 30 } } }), db: DB, runAt: RUN_AT,
    exposures: [...latStreak(), ...rowAtTop], taxonomy: TAXONOMY,
  });

  test('the row opens PROGRESS_BEYOND (no heavier dumbbell); no plan easy week; the pulldown\'s STALL is shown', () => {
    const candidate = run();
    const kinds = candidate.proposals.map((p) => `${p.kind}:${p.scope?.trackId ?? 'plan'}`);
    assert.ok(kinds.includes(`PROGRESS_BEYOND:${ROW}`), kinds.join(', '));
    assert.ok(!candidate.proposals.some((p) => p.kind === 'EASY_WEEK'), `no easy week (${kinds.join(', ')})`);
    assert.ok(stallOf(candidate), 'the STALL is shown');
    assert.equal(stallOf(candidate).reason.code, 'NO_PROGRESS');
  });
});

describe('a plan easy week for many stalls names the stalled tracks (Stage 6 P4-06)', () => {
  test('the pulldown and the row both stall below the top of their range: MANY_STALLS with stalled [pulldown, row]', () => {
    const rowStuck = DATES.map((d, i) => makeExposure({ id: ids[i], slot: 'A1', trackId: ROW, at: `${d}T17:00:00Z`, sets: at(24, 10, 8) }));
    const candidate = runRecalc({ plan: latPlan({}), db: DB, runAt: RUN_AT, exposures: [...latStreak(), ...rowStuck], taxonomy: TAXONOMY });
    const easy = candidate.proposals.find((p) => p.kind === 'EASY_WEEK');
    assert.ok(easy, candidate.proposals.map((p) => p.kind).join(', '));
    assert.equal(easy.reason.code, 'MANY_STALLS');
    assert.deepEqual(easy.reason.params.stalled, [LAT, ROW]);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Easy weeks and stalls through recalculate() (Stage 6 final round).
//   P2F-03 ([PRO 2.13] easyWeek.minGapDays 14): a stall within 14 days of the plan's easy week, or of the last easy week
//   on its own track (an EASY_WEEK_ENDED mark), or while one is in force, lists its EASY_WEEK blocked (RECENT_EASY_WEEK);
//   a stored option so blocked passes again once the 14 days are over.
//   P5F-02 ([PRO 2.14]): accepting a stall's EASY_WEEK starts the track's new block, and the run that ends the easy week
//   opens no STALL from the count that began before it.
//   P5F-05 ([PRO 2.13], 2.14): only the plan's easy week (plan scope) sets lastEasyWeekEnd and counts as the plan's easy
//   week in force: a track-scope one neither restarts the planned easy-week count nor holds back a reactive plan easy week.
//   P2F-04 (§1, §6 Goals): a stall on an exercise the user loves, 5 weeks old, with the ranked options blocked or absent,
//   recommends the easy week, never the swap away from it.

const EASY_DAYS = (from) => ['A0', 'B0', 'C0'].map((slot, i) => makeExposure({
  id: `e${i + 1}`, slot, trackId: LAT, at: new Date(Date.parse(from) + i * 2 * 86400000).toISOString(), sets: at(50, 8, 8),
}));
const optionOf = (p, id) => p.options.find((o) => o.id === id);
const trackEasyWeek = (spec = {}) => ({
  id: 'ov-0001', kind: 'EASY_WEEK', scope: { tracks: [LAT] }, effects: { setsBp: 5000, loadBp: 9000, rirAdd: 2 }, expires: { sessions: 3, days: 7 },
  progress: { sessions: 0 }, appliedIn: 7, appliedAt: '2026-11-15T09:00:00Z', reason: { code: 'STALL_EASY_WEEK', params: {} }, ...spec,
});

describe('a stall\'s easy week waits out easyWeek.minGapDays (Stage 6 finding P2F-03)', () => {
  test('the plan\'s easy week ended 5 days before: the STALL lists EASY_WEEK blocked, RECENT_EASY_WEEK', () => {
    const { p } = stall({ lastEasyWeekEnd: '2026-11-12T09:00:00Z' });
    assert.deepEqual([optionOf(p, 'EASY_WEEK').validatorOk, optionOf(p, 'EASY_WEEK').blockedBy], [false, 'RECENT_EASY_WEEK']);
    assert.notEqual(p.recommended, 'EASY_WEEK');
  });

  test('28 days after the plan\'s easy week: EASY_WEEK passes', () => {
    assert.equal(optionOf(stall({}).p, 'EASY_WEEK').validatorOk, true);
  });

  test('the track\'s own easy week ended 6 days before (its EASY_WEEK_ENDED mark): blocked; 20 days before: passes', () => {
    const marked = (at) => ({ lat: { counters: { loadDowns: [{ kind: 'EASY_WEEK_ENDED', at }] } } });
    assert.equal(optionOf(stall(marked('2026-11-11T09:00:00Z')).p, 'EASY_WEEK').blockedBy, 'RECENT_EASY_WEEK');
    assert.equal(optionOf(stall(marked('2026-10-28T09:00:00Z')).p, 'EASY_WEEK').validatorOk, true);
  });

  // A stall stored open with its EASY_WEEK passing, while the plan's easy week (applied 2 days before) is in force.
  const stored = (easyWeek) => {
    const scope = { trackId: LAT };
    const trigger = { since: 'p1' };
    return {
      proposalId: api('proposalId')('STALL', scope, trigger), kind: 'STALL', scope, trigger, status: 'open', openedIn: 6,
      reason: { code: 'NO_PROGRESS', params: { exposures: 3, spanDays: 14 } },
      options: [{ id: 'SET_COUNT', effect: { sets: 4, direction: 1 }, validatorOk: true }, { id: 'EASY_WEEK', effect: { scope: 'track' }, ...easyWeek }],
      recommended: 'SET_COUNT',
    };
  };
  const benchDay = [makeExposure({ id: 'w-b1', slot: 'A2', trackId: 'tr-79D0BB3A-1', at: '2026-11-16T17:00:00Z', sets: at(80, 10, 10, 10) })];

  test('accepting a stored stall\'s EASY_WEEK while the plan\'s easy week is in force applies nothing: OPTION_BLOCKED, RECENT_EASY_WEEK', () => {
    const p = stored({ validatorOk: true });
    const plan = latPlan({
      lat: { state: 'STALLED', pending: p.proposalId }, runtime: { proposals: { [p.proposalId]: p } },
      overlays: { 'ov-0001': trackEasyWeek({ scope: 'plan', reason: { code: 'POOR_RECOVERY', params: {} } }) },
    });
    const candidate = runRecalc({ plan, db: DB, runAt: RUN_AT, exposures: [], taxonomy: TAXONOMY, decisions: { [p.proposalId]: { action: 'accept', option: 'EASY_WEEK' } } });
    const blocked = candidate.suggestions.find((x) => x.code === 'OPTION_BLOCKED' && x.params.proposalId === p.proposalId);
    assert.equal(blocked?.params.blockedBy, 'RECENT_EASY_WEEK');
    assert.deepEqual(Object.keys(candidate.plan.prescription.overlays), ['ov-0001'], 'no second easy week');
    assert.equal(candidate.plan.runtime.proposals[p.proposalId]?.status, 'open');
  });

  test('a stored EASY_WEEK blocked as recent passes again once the 14 days are over', () => {
    const p = stored({ validatorOk: false, blockedBy: 'RECENT_EASY_WEEK' });
    const plan = latPlan({ lat: { state: 'STALLED', pending: p.proposalId }, runtime: { proposals: { [p.proposalId]: p } } });
    const candidate = runRecalc({ plan, db: DB, runAt: RUN_AT, exposures: benchDay, taxonomy: TAXONOMY });
    const shown = candidate.proposals.find((x) => x.proposalId === p.proposalId);
    assert.ok(shown, 'the stored stall is listed');
    assert.equal(optionOf(shown, 'EASY_WEEK').validatorOk, true);
    assert.equal(optionOf(shown, 'EASY_WEEK').blockedBy, undefined);
  });
});

describe('a stall\'s easy week answers the stall: the run that ends it opens none (Stage 6 findings P5F-02, P5F-05)', () => {
  // The other tracks were last trained on 11-10, so the run of 11-25 is no re-entry (no gap discount within 21 days),
  // which would end the easy week and start every block itself; the easy week ends by its three sessions.
  const plan = latPlan({ last: '2026-11-10T17:00:00Z', lat: { lastExposureAt: '2026-10-29T17:00:00Z' } });
  const accepted = runRecalc({ plan, db: DB, runAt: RUN_AT, exposures: latStreak(), taxonomy: TAXONOMY, decisions: { 'pr-cf7d4ebce70d': { action: 'accept', option: 'EASY_WEEK' } } });
  const ended = runRecalc({ plan: commit(accepted, { db: DB }), db: DB, runAt: '2026-11-25T09:00:00Z', exposures: EASY_DAYS('2026-11-18T17:00:00Z'), taxonomy: TAXONOMY });

  test('accepted: a track-scope easy week on the pulldown, and the track\'s new block (no streak left)', () => {
    const overlays = Object.values(accepted.plan.prescription.overlays);
    assert.deepEqual(overlays.map((o) => [o.kind, o.scope]), [['EASY_WEEK', { tracks: [LAT] }]]);
    const track = accepted.plan.prescription.tracks[LAT];
    assert.deepEqual([track.state, track.pending, track.counters.noProgress, track.counters.noProgressSince, track.blockBest], ['PROGRESSING', null, 0, null, null]);
  });

  test('the run that ends it (three easy-week sessions) reverses it and opens no STALL on the pulldown', () => {
    const reversed = ended.changelog.find((c) => c.kind === 'OVERLAY_REVERSED');
    assert.deepEqual(reversed?.reason, { code: 'EASY_WEEK_EXPIRED', params: { by: 'sessions' } }, 'the easy week ends by its sessions');
    assert.ok(!ended.changelog.some((c) => c.kind === 'REENTRY'), 'no re-entry');
    assert.deepEqual(Object.keys(ended.plan.prescription.overlays), []);
    assert.equal(stallOf(ended), undefined, `no STALL (proposals: ${ended.proposals.map((x) => x.kind).join(', ') || 'none'})`);
    assert.equal(ended.plan.prescription.tracks[LAT].state, 'PROGRESSING');
  });

  test('P5F-05: the track-scope easy week leaves lastEasyWeekEnd alone and marks its end on the track', () => {
    assert.equal(ended.plan.prescription.planState.lastEasyWeekEnd, '2026-10-20T09:00:00Z');
    const mark = ended.plan.prescription.tracks[LAT].counters.loadDowns.find((e) => e.kind === 'EASY_WEEK_ENDED');
    assert.ok(mark && Number.isFinite(Date.parse(mark.at)), 'an EASY_WEEK_ENDED mark with its instant');
    assert.ok(Date.parse(mark.at) >= Date.parse('2026-11-25T09:00:00Z'));
  });

  test('P5F-05: a track-scope easy week in force holds back no reactive plan easy week (recovery "poor")', () => {
    const plan = latPlan({ overlays: { 'ov-0001': trackEasyWeek() } });
    const candidate = runRecalc({ plan, db: DB, runAt: RUN_AT, exposures: [], taxonomy: TAXONOMY, checkin: { recovery: 'poor' } });
    const easy = candidate.proposals.filter((p) => p.kind === 'EASY_WEEK');
    assert.deepEqual(easy.map((p) => p.reason.code), ['POOR_RECOVERY']);
    assert.equal(candidate.plan.prescription.planState.state, 'ACTIVE', 'the plan is not in its easy week');
  });
});

// Stage 6 finding p2-intermediate N1 ([PRO 2.14]; easyWeek.minGapDays: "not a second easy week"): a stalled squat's own
// easy week ended in the run that also started the plan's planned easy week over every track, so the squat had four
// light weeks in a row and the planned week's reason ("weeks of hard training") was not true for it. A plan easy week
// now spares each track whose own easy week is in force or ended within the gap: the proposal and the overlay's reason
// name it (`params.spared`), the overlay does not cover it, and it keeps or returns to its base prescription.
describe('a plan easy week spares a track whose own easy week is in force or just ended (Stage 6 finding p2-intermediate N1)', () => {
  // The plan's last easy week ended on 10-08: 5 whole weeks before the run of 11-17, so none is planned then, and 6
  // before the run of 11-25, when the planned one is due.
  const plan = latPlan({ last: '2026-11-10T17:00:00Z', lat: { lastExposureAt: '2026-10-29T17:00:00Z' }, lastEasyWeekEnd: '2026-10-08T09:00:00Z' });
  const accepted = runRecalc({ plan, db: DB, runAt: RUN_AT, exposures: latStreak(), taxonomy: TAXONOMY, decisions: { 'pr-cf7d4ebce70d': { action: 'accept', option: 'EASY_WEEK' } } });
  const head = commit(accepted, { db: DB });
  const ENDS = '2026-11-25T09:00:00Z';
  const offered = runRecalc({ plan: head, db: DB, runAt: ENDS, exposures: EASY_DAYS('2026-11-18T17:00:00Z'), taxonomy: TAXONOMY });
  const planned = offered.proposals.find((p) => p.kind === 'EASY_WEEK' && p.reason.code === 'PLANNED');
  const BENCH = 'tr-79D0BB3A-1';
  const rendered = (candidate, trackId) => api('renderTrack')(candidate.plan.prescription.tracks[trackId], candidate.plan.prescription.overlays, R);
  // A bench session the day before, so the run has something new and reaches the plan-level proposals.
  const BENCH_DAY = [makeExposure({ id: 'w-n1', slot: 'A2', trackId: BENCH, at: '2026-11-16T17:00:00Z', sets: at(80, 10, 10, 10) })];

  test('the run that ends the pulldown\'s own easy week offers the planned one and names the pulldown as spared', () => {
    assert.ok(offered.changelog.some((c) => c.kind === 'OVERLAY_REVERSED'), 'the premise: the pulldown\'s easy week ends in this run');
    assert.ok(planned, `the premise: the planned easy week is due (proposals: ${offered.proposals.map((p) => p.kind).join(', ')})`);
    assert.deepEqual(planned.reason.params.spared, [LAT]);
  });

  test('accepted, the plan\'s easy week leaves the pulldown on its base prescription and covers every other track', () => {
    const candidate = runRecalc({
      plan: head, db: DB, runAt: ENDS, exposures: EASY_DAYS('2026-11-18T17:00:00Z'), taxonomy: TAXONOMY,
      decisions: { [planned.proposalId]: { action: 'accept', option: 'EASY_WEEK' } },
    });
    const [overlay] = Object.values(candidate.plan.prescription.overlays);
    assert.deepEqual([overlay.kind, overlay.scope, overlay.reason.params.spared], ['EASY_WEEK', 'plan', [LAT]]);
    assert.equal(api('coversTrack')(overlay, LAT), false);
    assert.equal(api('coversTrack')(overlay, BENCH), true);
    const lat = rendered(candidate, LAT);
    const base = candidate.plan.prescription.tracks[LAT].rx;
    assert.deepEqual([lat.lighter, lat.load, lat.sets, lat.effort], [false, base.load, base.sets, base.effort], 'the pulldown\'s planned weights and sets return');
    assert.equal(rendered(candidate, BENCH).lighter, true, 'the bench has its easy week');
    const added = candidate.changelog.find((c) => c.kind === 'OVERLAY_ADDED');
    assert.deepEqual(added.to, { kind: 'EASY_WEEK', spared: [LAT] }, 'the changelog names the exercise that stays on its plan');
    assert.equal(candidate.plan.prescription.planState.state, 'EASY_WEEK', 'it is the plan\'s easy week');
  });

  test('a track-scope easy week still in force is spared too: the plan\'s easy week does not extend it', () => {
    const inForce = latPlan({ overlays: { 'ov-0001': trackEasyWeek() }, lastEasyWeekEnd: '2026-09-20T09:00:00Z' });
    const first = runRecalc({ plan: inForce, db: DB, runAt: RUN_AT, exposures: BENCH_DAY, taxonomy: TAXONOMY });
    const due = first.proposals.find((p) => p.kind === 'EASY_WEEK' && p.reason.code === 'PLANNED');
    assert.ok(due, 'the premise: the planned easy week is due');
    assert.deepEqual(due.reason.params.spared, [LAT]);
    const candidate = runRecalc({ plan: inForce, db: DB, runAt: RUN_AT, exposures: BENCH_DAY, taxonomy: TAXONOMY, decisions: { [due.proposalId]: { action: 'accept', option: 'EASY_WEEK' } } });
    const planOverlay = Object.values(candidate.plan.prescription.overlays).find((o) => o.scope === 'plan');
    assert.deepEqual(planOverlay.reason.params.spared, [LAT]);
    assert.deepEqual(rendered(candidate, LAT).overlays, ['ov-0001'], 'only its own easy week covers the pulldown');
  });

  test('when every active track has its own easy week in force, no plan easy week is offered: the planned one waits, and poor recovery gets the set cut', () => {
    const all = trackEasyWeek({ scope: { tracks: [LAT, ROW, BENCH, 'tr-D04AC939-1'].sort() } });
    const covered = latPlan({ overlays: { 'ov-0001': all }, lastEasyWeekEnd: '2026-09-20T09:00:00Z' });
    const planned = runRecalc({ plan: covered, db: DB, runAt: RUN_AT, exposures: BENCH_DAY, taxonomy: TAXONOMY });
    assert.equal(planned.proposals.some((p) => p.kind === 'EASY_WEEK'), false, `no easy week (proposals: ${planned.proposals.map((p) => p.kind).join(', ') || 'none'})`);
    const poor = runRecalc({ plan: covered, db: DB, runAt: RUN_AT, exposures: BENCH_DAY, taxonomy: TAXONOMY, checkin: { recovery: 'poor' } });
    assert.equal(poor.proposals.some((p) => p.kind === 'EASY_WEEK'), false);
    assert.ok(poor.suggestions.some((x) => x.code === 'FATIGUE_AFTER_RECENT_EASY_WEEK'), 'answered as fatigue within the gap');
  });

  test('no track had its own easy week: the plan\'s easy week spares none and names none', () => {
    const quiet = latPlan({ lastEasyWeekEnd: '2026-09-20T09:00:00Z' });
    const first = runRecalc({ plan: quiet, db: DB, runAt: RUN_AT, exposures: BENCH_DAY, taxonomy: TAXONOMY });
    const due = first.proposals.find((p) => p.kind === 'EASY_WEEK' && p.reason.code === 'PLANNED');
    assert.ok(due, 'the premise: the planned easy week is due');
    assert.equal(Object.hasOwn(due.reason.params, 'spared'), false);
    const candidate = runRecalc({ plan: quiet, db: DB, runAt: RUN_AT, exposures: BENCH_DAY, taxonomy: TAXONOMY, decisions: { [due.proposalId]: { action: 'accept', option: 'EASY_WEEK' } } });
    const [overlay] = Object.values(candidate.plan.prescription.overlays);
    assert.equal(Object.hasOwn(overlay.reason.params, 'spared'), false);
    assert.equal(rendered(candidate, LAT).lighter, true);
  });
});

describe('a stall never recommends swapping away an exercise the user loves before 12 weeks (Stage 6 finding P2F-04)', () => {
  // The toy pulldown has no range alternative, and at 5 sets (sets.max) one more set is blocked (SETS_MAX); its passing
  // options are the band pulldown and the easy week. Lats are above the band's midpoint, so the last row applies. Each
  // exposure is 55 x 10, 9, 8, 8, 8 (43, the block best).
  const NO_RANGES = makeDatabase();
  const loved = (ids) => ({ loved: ids, disliked: [], mustInclude: [], mustExclude: [], notes: '' });
  const run = (preferences) => {
    const candidate = runRecalc({
      plan: latPlan({ db: NO_RANGES, lat: { sets: 5, blockBest: { load: 5500, sum: 43 } }, profile: { preferences } }), db: NO_RANGES, runAt: RUN_AT,
      exposures: latStreak(() => at(55, 10, 9, 8, 8, 8)), taxonomy: TAXONOMY,
    });
    const p = stallOf(candidate);
    assert.ok(p, `a STALL (proposals: ${candidate.proposals.map((x) => x.kind).join(', ') || 'none'})`);
    assert.deepEqual([optionOf(p, 'SET_COUNT').blockedBy, optionOf(p, 'CHANGE_REP_RANGE')], ['SETS_MAX', undefined]);
    return p;
  };

  test('not a favourite: the passing swap is recommended (the first passing option)', () => {
    assert.equal(run(loved([])).recommended, 'SWAP_VARIATION');
  });

  test('a favourite, 5 weeks old: the easy week is recommended; the swap stays listed and passing', () => {
    const p = run(loved(['lat_pulldown_cable']));
    assert.equal(p.recommended, 'EASY_WEEK');
    assert.equal(optionOf(p, 'SWAP_VARIATION').validatorOk, true);
  });
});
