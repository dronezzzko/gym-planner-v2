// Properties of the progression decisions over seeded random logs ([PRO 7] "Properties" 2 to 6 and 9, [PRO 2.3]
// invariants, [PRO 2.7] "Properties (each a test)", [PRO 1] items 2 and 14; DESIGN.md 13.2 "Idempotent re-runs").
// A fixed-seed generator (mulberry32, written here) builds the logs, so every run of this file sees the same cases.
// The oracle for top(L) is the formula of [PRO 2.2], written out below for weight_reps double tracks; nothing is
// taken from the implementation.
//
// Property 3 ("one run over a log equals one run per workout when the lifter followed each prescription") is checked
// on logs that never fall below the range, carry no RPE and no check-in: with load drops in the log, a single run
// reads the lower loads as "lighter than prescribed" ([PRO 2.7] step 2), so the design's claim is about progressions
// (E9 P1 to P3), not reductions.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import {
  GRID, R, api, at, commit, decideContext, deepFreeze, makeExposure, makePlan, makeSession, makeSlot, makeTrack, runChain, runDecide,
  runRecalc,
} from './progress-harness.test.mjs';

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const int = (rand, lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));

function gridNext(grid, L) {
  if (grid.kind === 'linear') {
    const k = Math.floor((L - grid.base) / grid.step) + 1;
    const next = grid.base + k * grid.step;
    return grid.max !== null && grid.max !== undefined && next > grid.max ? null : next;
  }
  return grid.loads.find((x) => x > L) ?? null;
}

function onGrid(grid, L) {
  if (grid.kind === 'list') return grid.loads.includes(L);
  return Number.isInteger(L) && L >= grid.base && (L - grid.base) % grid.step === 0 && (grid.max == null || L <= grid.max);
}

/** [PRO 2.2] top(L) for a weight_reps double track, the cap being min(repsCap, 15) for a compound. */
function topOf(track, L) {
  const [lo, hi] = track.base.repRange;
  const r = track.base.effort.rirMin;
  const cap = Math.min(track.repsCap, 15);
  if (L === null) return hi;
  const harder = gridNext(track.grid, L);
  if (harder === null) return cap;
  const need = Math.ceil((harder * (30 + lo + r) - L * (30 + r)) / L);
  return need > cap ? cap : Math.max(hi, need);
}

function assertInvariants(track, label) {
  const [lo] = track.base.repRange;
  const { load, repRange, target } = track.rx;
  assert.equal(repRange[0], lo, `${label}: the shown range starts at lo`);
  assert.equal(repRange[1], topOf(track, load), `${label}: the shown range ends at top(rx.load)`);
  assert.ok(repRange[1] <= track.repsCap && repRange[1] <= 15, `${label}: top <= cap`);
  assert.ok(lo <= target && target <= repRange[1], `${label}: lo <= target (${target}) <= top (${repRange[1]})`);
  if (load !== null) assert.ok(onGrid(track.grid, load), `${label}: rx.load ${load} is a grid load`);
}

const BENCH_ID = 'tr-79D0BB3A-1';
const startOf = (seed) => {
  const rand = mulberry32(seed);
  return makeTrack({
    templateId: '79D0BB3A', grid: GRID.BAR, range: [8, 12], effort: [1, 2], load: 6000, target: int(rand, 8, 12),
  });
};
const when = (i) => new Date(Date.parse('2026-09-01T17:00:00Z') + i * 3 * 86400000).toISOString();

/**
 * Follows the per-run prescriptions: each workout at the in-force load, reps drawn from [repsLo(T, lo), top + 1].
 * Returns the per-run results and the log, so a single run over the same log can be compared.
 */
function followedLog(seed, n, repsLo) {
  const rand = mulberry32(seed * 7919 + 1);
  let state = startOf(seed);
  const initial = state;
  const results = [];
  const log = [];
  for (let i = 0; i < n; i += 1) {
    const { load, target, repRange } = state.rx;
    const floor = repsLo(target, repRange[0]);
    const reps = [0, 1, 2].map(() => int(rand, floor, repRange[1] + 1));
    const ex = makeExposure({ id: `w-${String(i + 1).padStart(3, '0')}`, trackId: BENCH_ID, at: when(i), sets: at(load / 100, ...reps) });
    log.push(ex);
    const result = runDecide(state, [ex]);
    results.push(result);
    state = result.stateAfter;
  }
  return { initial, results, log, final: state };
}

const rxView = (track) => ({ load: track.rx.load, target: track.rx.target, repRange: track.rx.repRange, sets: track.rx.sets });

describe('property 3: one run over a log equals one run per workout (followed prescriptions, no reductions)', () => {
  for (let seed = 1; seed <= 40; seed += 1) {
    test(`seed ${seed}`, () => {
      const n = 2 + (seed % 5);
      const { initial, log, final } = followedLog(seed, n, (T, lo) => lo);
      const single = runDecide(initial, log);
      assert.deepEqual(rxView(single.stateAfter), rxView(final), `log ${JSON.stringify(log.map((e) => [e.sets[0].weightKg, ...e.sets.map((s) => s.reps)]))}`);
    });
  }
});

describe('properties 4, 5 and 9: invariants after every transition, targets never fall within a block', () => {
  for (let seed = 101; seed <= 140; seed += 1) {
    test(`seed ${seed}`, () => {
      const { initial, results } = followedLog(seed, 8, (T, lo) => lo - 3);
      assertInvariants(initial, 'initial');
      let prev = initial;
      results.forEach((result, i) => {
        const after = result.stateAfter;
        assertInvariants(after, `run ${i + 1} (${result.outcome.kind})`);
        const sameBlock = after.rx.load === prev.rx.load && after.rx.repRange[0] === prev.rx.repRange[0]
          && after.rx.repRange[1] === prev.rx.repRange[1] && after.method === prev.method;
        if (sameBlock && !['LOAD_DOWN', 'REBASED', 'LOAD_UP', 'CALIBRATED'].includes(result.outcome.kind)) {
          assert.ok(after.rx.target >= prev.rx.target, `run ${i + 1}: the target fell within a block (${prev.rx.target} -> ${after.rx.target})`);
        }
        prev = after;
      });
    });
  }
});

describe('property 6: rx.load never rises under PAIN_HOLD', () => {
  for (let seed = 201; seed <= 215; seed += 1) {
    test(`seed ${seed}`, () => {
      const rand = mulberry32(seed);
      let state = makeTrack({
        templateId: '7B8D84E8', trackId: 'tr-7B8D84E8-1', grid: GRID.BAR, range: [6, 10], effort: [1, 2], load: 5000,
        target: 6, state: 'PAIN_HOLD',
      });
      for (let i = 0; i < 5; i += 1) {
        const kg = [40, 45, 50, 52.5][int(rand, 0, 3)];
        const reps = [0, 1, 2].map(() => int(rand, 4, 12));
        const result = runDecide(state, [makeExposure({ id: `w-${i + 1}`, trackId: 'tr-7B8D84E8-1', at: when(i), sets: at(kg, ...reps) })]);
        assert.ok(result.stateAfter.rx.load <= 5000, `run ${i + 1}: ${result.stateAfter.rx.load}`);
        assert.equal(result.stateAfter.state, 'PAIN_HOLD');
        state = result.stateAfter;
      }
    });
  }
});

// Property 6 under an easy week, through recalculate: [PRO 2.4] step 5, an exposure covered by an overlay in force at
// its start_time is evidence only, and [PRO 2.14] the overlay never changes the base, so neither top-of-range nor
// heavier sessions during the week raise rx.load. Two runs of one plan session each stay inside the week (3 sessions
// or 7 days).
describe('property 6: rx.load never rises under an easy week (through recalculate)', () => {
  const BENCH = 'tr-79D0BB3A-1';
  const head = () => makePlan({
    tracks: [
      makeTrack({ templateId: '79D0BB3A', entryId: 'bench_press_barbell', grid: GRID.BAR, range: [8, 12], effort: [1, 2], load: 6250, target: 10, slots: ['A0', 'B0', 'C0'], lastExposureAt: '2026-11-20T17:00:00Z' }),
    ],
    sessions: ['A', 'B', 'C'].map((k) => makeSession(k, [makeSlot({ key: `${k}0`, entryId: 'bench_press_barbell', templateId: '79D0BB3A' })])),
    overlays: {
      'ov-0003': {
        id: 'ov-0003', kind: 'EASY_WEEK', scope: 'plan', effects: { setsBp: 5000, loadBp: 9000, rirAdd: 2 },
        expires: { sessions: 3, days: 7 }, progress: { sessions: 0 }, appliedIn: 7, appliedAt: '2026-11-24T09:00:00Z',
        reason: { code: 'POOR_RECOVERY', params: {} },
      },
    },
    planState: { state: 'EASY_WEEK', lastEasyWeekEnd: '2026-10-01T09:00:00Z' },
    runtime: { activeFrom: '2026-09-01T10:00:00Z' },
    header: { createdAt: '2026-11-24T09:00:00Z' },
  });
  for (let seed = 401; seed <= 415; seed += 1) {
    test(`seed ${seed}`, () => {
      const rand = mulberry32(seed);
      let plan = head();
      ['2026-11-25', '2026-11-27'].forEach((day, i) => {
        const kg = [62.5, 65, 67.5, 70][int(rand, 0, 3)];
        const reps = [0, 1, 2].map(() => int(rand, 8, 15));
        const exposure = makeExposure({ id: `w-${seed}-${i}`, slot: `${'AB'[i]}0`, trackId: BENCH, at: `${day}T17:00:00Z`, sets: at(kg, ...reps) });
        const candidate = runRecalc({ plan, exposures: [exposure], runAt: `${day}T20:00:00Z` });
        const bench = candidate.plan.prescription.tracks[BENCH];
        assert.ok(bench.rx.load <= 6250, `run ${i + 1} (${kg} x ${reps.join(', ')}): ${bench.rx.load}`);
        assert.ok(candidate.plan.prescription.overlays['ov-0003'], `run ${i + 1}: the easy week is still in force`);
        plan = commit(candidate);
      });
    });
  }
});

describe('property 2 and [PRO 1] item 14: decide is pure and deterministic', () => {
  for (let seed = 301; seed <= 310; seed += 1) {
    test(`seed ${seed}: identical inputs give byte-identical results, and input order does not matter`, () => {
      const rand = mulberry32(seed);
      const start = startOf(seed);
      const log = Array.from({ length: 4 }, (_, i) => makeExposure({
        id: `w-${i + 1}`, trackId: BENCH_ID, at: when(i),
        sets: at([60, 62.5][int(rand, 0, 1)], ...[0, 1, 2].map(() => int(rand, 6, 13))),
      }));
      const a = runDecide(start, log);
      const b = runDecide(start, log);
      assert.equal(JSON.stringify(a), JSON.stringify(b));
      const shuffled = [log[2], log[0], log[3], log[1]];
      const c = runDecide(start, shuffled);
      assert.deepEqual(c.stateAfter, a.stateAfter);
      assert.deepEqual(c.outcome, a.outcome);
    });
  }

  test('decide never changes its inputs (all inputs are deep-frozen; a write would throw)', () => {
    const decide = api('decide');
    const track = deepFreeze(startOf(7));
    const log = deepFreeze([makeExposure({ id: 'w-1', trackId: BENCH_ID, at: when(0), sets: at(60, 12, 12, 12) })]);
    const ctx = deepFreeze(decideContext());
    const before = JSON.stringify([track, log, ctx]);
    decide(track, log, ctx, R);
    assert.equal(JSON.stringify([track, log, ctx]), before);
  });

  test('a decision replayed from its stored stateBefore and context gives the same outcome ([PRO 2.20])', () => {
    const [first] = runChain(startOf(9), [[makeExposure({ id: 'w-1', trackId: BENCH_ID, at: when(0), sets: at(60, 12, 11, 11) })]]);
    const replay = runDecide(startOf(9), [makeExposure({ id: 'w-1', trackId: BENCH_ID, at: when(0), sets: at(60, 12, 11, 11) })]);
    assert.deepEqual(replay.outcome, first.outcome);
    assert.deepEqual(replay.stateAfter, first.stateAfter);
    assert.equal(replay.rulesVersion, first.rulesVersion);
    assert.equal(replay.engineVersion, first.engineVersion);
  });
});
