// topOfRange (DESIGN.md 4.15; [PRO 2.2], E1, E4, E14, E15, test list "Top of the range"; DESIGN.md 6a rep classes,
// 8.1 changes 2 and 19). For a double track with base range [lo, hi], target effort [rirMin, rirMax] and
// cap = min(repsCap, the C18 limit of the rep class: 15 for compound and isolation, 30 for small isolation):
//   empty load -> {hi, none}; reps_only or no harder load -> {cap, NO_HEAVIER_LOAD} (assisted at zero assistance:
//   NO_ASSISTANCE_LEFT); bodyweight type with the body weight unknown -> {hi, none};
//   need = ceil((E(harder(L)) x (30 + lo + rirMin) - E(L) x (30 + rirMin)) / E(L)); need > cap -> {cap,
//   JUMP_TOO_LARGE}; else {max(hi, need), none}.
// Every expected value below was worked out by hand with that formula (node used as a calculator only).
// Reading: "double tracks only" means the widening applies only to double tracks; a top set keeps its own range
// ([PRO 2.9]: "top(L) does not apply to top sets, so t.top = hi") and a linear track keeps [R, R].

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { GRID, R, api, assertSchema, clone, deepFreeze, makeRules, makeTrack } from './progress-harness.test.mjs';

function top(track, loadC, ctx, rules = R) {
  const result = api('topOfRange')(deepFreeze(clone(track)), loadC, deepFreeze({ ...ctx }), rules);
  assert.equal(typeof result, 'object');
  return { top: result.top, coarse: result.coarse ?? null };
}

const BENCH_SPEC = { templateId: '79D0BB3A', grid: GRID.BAR, range: [8, 12], effort: [1, 2], repsCap: 15, load: 6000 };
const LATERAL_SPEC = {
  templateId: '422B08F1', grid: GRID.DB, range: [10, 15], effort: [1, 2], repsCap: 30, load: 800, shownTop: 21, role: 'accessory',
};
const BENCH = makeTrack(BENCH_SPEC);
const LATERAL = makeTrack(LATERAL_SPEC);
const INCLINE_DB = makeTrack({ templateId: '07B38369', grid: GRID.DB, range: [8, 12], effort: [1, 2], repsCap: 15, load: 600, shownTop: 15 });
const COMPOUND = { repClass: 'compound' };
const SMALL = { repClass: 'smallIsolation' };

describe('topOfRange: weight_reps double tracks ([PRO 2.2], E1, E4, E14)', () => {
  test('E1: a 60 kg bench press in 8-12 with 2.5 kg steps keeps 8-12 (need 10)', () => {
    assert.deepEqual(top(BENCH, 6000, COMPOUND), { top: 12, coarse: null });
    assert.deepEqual(top(BENCH, 6250, COMPOUND), { top: 12, coarse: null });
  });

  test('need below hi gives hi: 100 kg bench, need 9', () => {
    assert.deepEqual(top(BENCH, 10000, COMPOUND), { top: 12, coarse: null });
  });

  test('E4: an 8 kg lateral raise shows 10-21, narrowing to 19, 17 and 15 as the load grows', () => {
    assert.deepEqual(top(LATERAL, 800, SMALL), { top: 21, coarse: null });
    assert.deepEqual(top(LATERAL, 1000, SMALL), { top: 19, coarse: null });
    assert.deepEqual(top(LATERAL, 1200, SMALL), { top: 17, coarse: null });
    assert.deepEqual(top(LATERAL, 2000, SMALL), { top: 15, coarse: null });
  });

  test('the top narrows monotonically between the E4 loads: 14 kg 16, 16 kg 16, 18 kg 15', () => {
    assert.deepEqual(top(LATERAL, 1400, SMALL), { top: 16, coarse: null });
    assert.deepEqual(top(LATERAL, 1600, SMALL), { top: 16, coarse: null });
    assert.deepEqual(top(LATERAL, 1800, SMALL), { top: 15, coarse: null });
  });

  test('widening uses the harder end of the target (rirMin): 8 kg lateral raise at RIR 0-2 gives exactly 20', () => {
    const track = makeTrack({ ...LATERAL_SPEC, effort: [0, 2], shownTop: 20 });
    // need = (1000 x 40 - 800 x 30) / 800 = 20 exactly; rirMax would give ceil(20.5) = 21.
    assert.deepEqual(top(track, 800, SMALL), { top: 20, coarse: null });
  });

  test('E4: a 6 kg incline dumbbell press (compound, cap 15) is coarse at 15, never 8-21', () => {
    assert.deepEqual(top(INCLINE_DB, 600, COMPOUND), { top: 15, coarse: 'JUMP_TOO_LARGE' });
  });

  test('E4: the same press at 7.5 kg on a 2.5 kg dumbbell grid in 6-10 is 6-15 with COARSE_STEP, never 6-19', () => {
    const track = makeTrack({ templateId: '07B38369', grid: GRID.DB25, range: [6, 10], effort: [1, 2], repsCap: 15, load: 750, shownTop: 15 });
    assert.deepEqual(top(track, 750, COMPOUND), { top: 15, coarse: 'JUMP_TOO_LARGE' });
  });

  test('the incline press at 20 kg needs 12 and is not coarse', () => {
    assert.deepEqual(top(INCLINE_DB, 2000, COMPOUND), { top: 12, coarse: null });
  });

  test('a small isolation step too large even at 30 reps is capped at 30 (2 kg lateral raise, need 51)', () => {
    assert.deepEqual(top(LATERAL, 200, SMALL), { top: 30, coarse: 'JUMP_TOO_LARGE' });
  });

  test('the entry repsCap caps below the class limit: a 6 kg curl with repsCap 20 stops at 20, coarse', () => {
    const curl = makeTrack({ templateId: '37FCC2BB', grid: GRID.DB, range: [10, 15], effort: [0, 2], repsCap: 20, load: 1200, shownTop: 17 });
    assert.deepEqual(top(curl, 1200, SMALL), { top: 17, coarse: null });
    assert.deepEqual(top(curl, 1400, SMALL), { top: 16, coarse: null });
    assert.deepEqual(top(curl, 600, SMALL), { top: 20, coarse: 'JUMP_TOO_LARGE' });
  });

  test('a large-muscle isolation is capped at 15 (leg extension at 5 kg on a 5 kg stack, need 51)', () => {
    const legExtension = makeTrack({ templateId: '75A4F6C4', grid: GRID.STACK, range: [10, 15], effort: [1, 2], repsCap: 15, load: 500 });
    assert.deepEqual(top(legExtension, 500, { repClass: 'isolation' }), { top: 15, coarse: 'JUMP_TOO_LARGE' });
  });

  test('the cap is min(repsCap, C18 limit): a compound never passes 15 even with a larger repsCap', () => {
    const track = makeTrack({ templateId: '07B38369', grid: GRID.DB, range: [8, 12], effort: [1, 2], repsCap: 30, load: 600 });
    assert.deepEqual(top(track, 600, COMPOUND), { top: 15, coarse: 'JUMP_TOO_LARGE' });
  });

  test('the C18 limits come from the rules file: a small-isolation limit of 25 caps a small isolation at 25', () => {
    const rules = makeRules({
      'loadReps.smallIsolationMaxReps': 25,
      'progression.repsCap': { compound: 15, isolation: 15, smallIsolation: 25 },
    });
    assert.deepEqual(top(LATERAL, 200, SMALL, rules), { top: 25, coarse: 'JUMP_TOO_LARGE' });
    assert.deepEqual(top(LATERAL, 800, SMALL, rules), { top: 21, coarse: null });
  });

  test('no heavier load: the heaviest dumbbell gives the cap with NO_HEAVIER_LOAD', () => {
    assert.deepEqual(top(LATERAL, 3000, SMALL), { top: 30, coarse: 'NO_HEAVIER_LOAD' });
    assert.deepEqual(top(INCLINE_DB, 3000, COMPOUND), { top: 15, coarse: 'NO_HEAVIER_LOAD' });
  });

  test('E14: 55 lb per dumbbell on the 5 lb list needs 12', () => {
    const track = makeTrack({ templateId: '07B38369', unit: 'lb', grid: GRID.LBDB, range: [8, 12], effort: [1, 2], repsCap: 15, load: 5500 });
    assert.deepEqual(top(track, 5500, COMPOUND), { top: 12, coarse: null });
  });

  test('an empty load (CALIBRATING) gives hi', () => {
    assert.deepEqual(top(makeTrack({ ...BENCH_SPEC, load: null }), null, COMPOUND), { top: 12, coarse: null });
    const calibratingLateral = makeTrack({ templateId: '422B08F1', grid: GRID.DB, range: [10, 15], effort: [1, 2], repsCap: 30, load: null });
    assert.deepEqual(top(calibratingLateral, null, SMALL), { top: 15, coarse: null });
  });
});

describe('topOfRange: bodyweight, assisted and reps-only types ([PRO 2.10], E15)', () => {
  const assisted = (load, bodyweight = 8000) => makeTrack({
    templateId: '2C37EC5E', templateType: 'bodyweight_assisted', grid: GRID.ASSIST, range: [6, 10], effort: [1, 2],
    repsCap: 15, load, bodyweight,
  });
  const weighted = (load, bodyweight = 8000) => makeTrack({
    templateId: '729237D1', templateType: 'bodyweight_weighted', grid: GRID.BELT, range: [6, 10], effort: [1, 2],
    repsCap: 15, load, bodyweight,
  });

  test('E15: 25 kg assistance at 80 kg body weight (effective 55 -> 60) needs 10', () => {
    assert.deepEqual(top(assisted(2500), 2500, { ...COMPOUND, bodyweightC: 8000 }), { top: 10, coarse: null });
  });

  test('E15: 5 kg assistance needs 9, so the top stays 10', () => {
    assert.deepEqual(top(assisted(500), 500, { ...COMPOUND, bodyweightC: 8000 }), { top: 10, coarse: null });
  });

  test('the most assistance (50 kg, effective 30 -> 35) needs 13', () => {
    assert.deepEqual(top(assisted(5000), 5000, { ...COMPOUND, bodyweightC: 8000 }), { top: 13, coarse: null });
  });

  test('zero assistance has no harder load: the cap with NO_ASSISTANCE_LEFT', () => {
    assert.deepEqual(top(assisted(0), 0, { ...COMPOUND, bodyweightC: 8000 }), { top: 15, coarse: 'NO_ASSISTANCE_LEFT' });
  });

  test('assisted with the body weight unknown gives hi, no widening', () => {
    assert.deepEqual(top(assisted(2500, null), 2500, { ...COMPOUND, bodyweightC: null }), { top: 10, coarse: null });
  });

  test('E15: weighted pull-up at 0 kg added and 80 kg body weight (80 -> 82.5) needs 8, so 10', () => {
    assert.deepEqual(top(weighted(0), 0, { ...COMPOUND, bodyweightC: 8000 }), { top: 10, coarse: null });
  });

  test('E15: weighted pull-up with the body weight unknown gives hi (10), not a division by zero', () => {
    assert.deepEqual(top(weighted(0, null), 0, { ...COMPOUND, bodyweightC: null }), { top: 10, coarse: null });
  });

  test('weighted at the heaviest belt load has no harder load', () => {
    assert.deepEqual(top(weighted(4000), 4000, { ...COMPOUND, bodyweightC: 8000 }), { top: 15, coarse: 'NO_HEAVIER_LOAD' });
  });

  test('reps_only: a push-up range ends at the compound cap 15 with NO_HEAVIER_LOAD, never 30', () => {
    const pushUp = makeTrack({ templateId: '392887AA', templateType: 'reps_only', grid: null, range: [8, 12], effort: [1, 2], repsCap: 15, load: null, shownTop: 15 });
    assert.deepEqual(top(pushUp, null, COMPOUND), { top: 15, coarse: 'NO_HEAVIER_LOAD' });
  });
});

describe('topOfRange: other methods keep their own range ([PRO 2.8], 2.9, E8)', () => {
  // The back-off load follows the top load ([PRO 2.9]; rx.backoff has no bp, DESIGN.md 8.1 change 81): a 4-rep top set
  // at RIR 1-2 before 5-6 at RIR 2-3 gives floor(L x 71 / 76) on BAR in the easier direction, so 25 kg -> 2335 -> 22.5 kg
  // and 180 kg -> 16815 -> 167.5 kg.
  test('a top set is never widened: 25 kg in 3-5 stays 3-5, and E8 top(180) for 3-5 is 5', () => {
    const topBackoff = (load, backoffLoad) => {
      const track = makeTrack({
        templateId: 'C6272009', method: 'top_backoff', grid: GRID.BAR, range: [3, 5], effort: [1, 2], sets: 1, load, target: 4,
        topSet: { repRange: [3, 5], target: 4 }, backoff: { sets: 3, repRange: [5, 6], load: backoffLoad },
      });
      assertSchema('track', track, `top_backoff track at ${load}`);
      return track;
    };
    assert.deepEqual(top(topBackoff(2500, 2250), 2500, COMPOUND), { top: 5, coarse: null });
    assert.deepEqual(top(topBackoff(18000, 16750), 18000, COMPOUND), { top: 5, coarse: null });
  });

  test('a linear track keeps [R, R]: 5 at any load', () => {
    const linear = makeTrack({ templateId: 'D04AC939', method: 'linear', grid: GRID.BAR, range: [5, 5], effort: [2, 3], load: 2000, target: 5 });
    assert.deepEqual(top(linear, 2000, COMPOUND), { top: 5, coarse: null });
  });
});

describe('topOfRange: purity', () => {
  test('the same inputs give the same answer, and the inputs are not changed', () => {
    const before = JSON.stringify(LATERAL);
    const a = top(LATERAL, 800, SMALL);
    const b = top(LATERAL, 800, SMALL);
    assert.deepEqual(a, b);
    assert.equal(JSON.stringify(LATERAL), before);
  });
});
