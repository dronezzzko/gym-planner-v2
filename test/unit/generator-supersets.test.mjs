// Superset compatibility (generator.md 2.9 "Compatible pair", 6.7, test list items 9 and 45; DESIGN.md 8.6, 8.1 change
// 78; R-06-030), read through generatePlan, and a forced pair (route 1 overrides.forcePair, 2.14, C17). Each 6.7 row
// is a one-day plan holding exactly the row's two entries: a
// two-entry database, one custom session listing their primary muscles, both entries must-included (pinned, so the
// fit-the-minimum ladder cannot drop them), at a cap whose budget holds the two as a superset but not as straight sets
// even at the low end of their rests. A compatible pair is then laid out as a superset (mode 1, or mode 2 when only the
// low rests fit); an incompatible one leaves the plan infeasible (CAP_TOO_SHORT) at a cap that would hold it as a pair,
// and the plan keeps mode 0 (every mode infeasible: ties go to the earlier mode). The two bench rows ("as a push
// anchor", "as a strength main lift") use one upper session (custom kind U) whose push and pull anchors are the bench
// and the row.
//
// Time model (generator.md 2.8, rules fixture), both members at sets.min = 2. work = 15 + 3 x mid(reps): an
// intermediate's double compound 6-10 gives 39 s, a beginner's 8-12 45 s, isolation 10-15 52.5 s, small isolation 12-20
// 63 s. Transition low 60, medium 90, high 120. Rest default / low: compound 150 / 120, isolation 90 / 60, small 75 / 60.
// straight = 300 + W + sum(T + 2 work + rest); pair = 300 + W + T(a) + T(b) + 2 (work(a) + 15) + 2 work(b) + R with
// R = snap(max(60, rest(a) - (work(b) + 15), rest(b) - (work(a) + 15))). W is the warm-up the routine note describes
// (warm-up sets not written; D-062 as amended by D-074, Stage 6 P8-03 and P4F-02): at these caps of 30 minutes or less,
// 1 ramp set x 90 s before the first loaded compound of each region, 90 s for one region (the 6.7 time below plus 90),
// 180 s for two, 0 for two isolations. Budget = (cap - 3) x 60: 15 min 720 s, 16 min 780 s. The margin stays 3
// minutes, so a cap 1.5 minutes above 6.7's would keep every comparison of 6.7 for a one-region row; caps are whole
// minutes, so each row's cap here is the one at which its 6.7 verdict holds (pair or no pair, and, where a cap gives
// it, 6.7's mode): rows 3, 4 and 7, which 6.7 pairs only at the low rests, have no such cap (the 30 s between the
// pair's default and low times falls inside one budget step of 60 s), so they pair at their default rests (R 90, 95 and
// 70); every refused row is refused at a cap that holds the pair. The relax pass then restores a default rest only
// while the session still fits (each case below: none does, or the restored rest leaves R and the time unchanged).
//
// | row | level | pair | 6.7 cap | straight default / low | pair default (R) / low (R) | 6.7 | W | cap here, verdict |
// | 1 | intermediate | bench_db + cs_row_db | 15 | 876 / 816 | 701 (95) / 671 (65) | yes: 701, R 95 | 90 | 18, yes: 701, R 95 |
// | 2 | beginner | bench_db + cs_row_db | 15 | 900 / 840 | 720 (90) / 690 (60) | no: 900 | 90 | 18, no |
// | 3 | beginner | chest_press_m + cs_row_db | 15 | 930 / 870 | 750 (90) / 720 (60) | yes: 720, R 60 | 90 | 18, yes: 750, R 90 |
// | 4 | intermediate | ohp_db + lat_pulldown | 15 | 906 / 846 | 731 (95) / 701 (65) | yes: 701, R 65 | 90 | 18, yes: 731, R 95 |
// | 5 | beginner | ohp_db + lat_pulldown | 15 | 930 / 870 | 750 (90) / 720 (60) | no: 930 | 90 | 18, no |
// | 6 | intermediate, mass | bench_bb (push anchor) + cs_row_db | 16 | 936 / 876 | 761 (95) / 731 (65) | no: 936 | 90 | 19, no |
// | 7 | intermediate | hip_thrust_bb + calf_db | 16 | 909 / 864 | 784 (70) / 774 (60) | yes: 774, R 60 | 90 | 18, yes: 784, R 70 |
// | 8 | intermediate | bench_db + pushdown_rope | 15 | 843 / 783 | 713 (80) / 693 (60) | no: 843 | 90 | 17, no |
// | 9 | intermediate | squat_bb + lat_pulldown | 16 | 966 / 906 | 791 (95) / 761 (65) | no: 966 | 180 | 21, no |
// | 10 | intermediate | lat_raise_db + face_pull | 16 | 822 / 792 | 762 (60) / 762 (60) | yes: 762, R 60 | 0 | 16, yes |
// | 11 | intermediate | leg_ext + leg_curl_seated | 16 | 870 / 810 | 780 (60) / 780 (60) | no: 870 | 0 | 16, no |
// | 12 | intermediate | oh_ext_cable + skull_db | 15 | 810 / 750 | 720 (60) / 720 (60) | no: 810 | 0 | 15, no |
// | 13 | intermediate | incline_db + leg_press | 15 | 906 / 846 | 731 (95) / 701 (65) | yes: 701, R 65 | 180 | 18, yes: 701, R 65 |
// | 14 | beginner | incline_db + leg_press | 15 | 930 / 870 | 750 (90) / 720 (60) | no: 930 | 180 | 20, no |
// | 15 | intermediate | curl_db + pushdown_rope | 15 | 810 / 750 | 720 (60) / 720 (60) | yes: 720, R 60 | 0 | 15, yes |
// Inside a pair the member with fewer sets goes first; with equal sets the 2.10 order key decides: class (compound 3
// before isolation 4), then fatigue (higher first), then lower-body work before the rest, then skill (higher first),
// then creation order (must-includes in id order). Row 13's leg press (knee side) therefore leads the incline press.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { indexTaxonomy } from '../../engine/db/load.mjs';

import {
  FIXTURE_ENTRIES,
  RULES,
  TAXONOMY,
  entryOf,
  findingsOf,
  fn,
  generate,
  generateShipped,
  makeDb,
  rulesWith,
  shippedContext,
  workingSetsOf,
} from './generator-harness.test.mjs';

const dbOf = (ids) => makeDb(FIXTURE_ENTRIES.filter((e) => ids.includes(e.id)));
const primaries = (ids) => [...new Set(ids.flatMap((id) => FIXTURE_ENTRIES.find((e) => e.id === id).muscles.primary))];

/** One custom session holding the two must-included entries, at `cap`. */
function pairPlan(level, ids, cap, ctx = {}, extra = {}) {
  const o = { level, goals: ['mass'], days: 1, planType: 'custom', customSessions: [{ muscles: primaries(ids) }], cap, mustInclude: ids, ...extra };
  return generate(o, { db: dbOf(ids), ...ctx }).plan;
}
/** One upper session (push and pull anchors) over the barbell bench and the chest-supported row. */
function benchPlan(goals, cap, ctx = {}) {
  const o = { level: 'intermediate', goals, days: 1, planType: 'custom', customSessions: [{ kind: 'U' }], cap };
  return generate(o, { db: dbOf(['bench_bb', 'cs_row_db']), ...ctx }).plan;
}

function assertPaired(plan, [first, second], { sec, roundRest }, label) {
  assert.notEqual(plan.status, 'infeasible', `${label}: the pair fits the cap`);
  const s = plan.sessions[0];
  assert.deepEqual(s.exercises.map((x) => x.entryId), [first, second], `${label}: the pair's order (2.10 step 2)`);
  assert.deepEqual(s.exercises.map((x) => x.supersetGroup), [0, 0], `${label}: one superset, group 0`);
  assert.deepEqual(s.exercises.map((x) => x.restSeconds), [0, roundRest], `${label}: first member rest 0, the last the round rest R`);
  assert.deepEqual(s.exercises.map(workingSetsOf), [2, 2], `${label}: both at sets.min (no time for a third set)`);
  assert.equal(s.estimatedSec, sec, `${label}: the 2.8 pair time`);
  assert.equal(findingsOf(plan, 'CAP_TOO_SHORT').length, 0, label);
}

function assertRefused(plan, straightSec, label) {
  const s = plan.sessions[0];
  assert.equal(plan.status, 'infeasible', `${label}: incompatible, and the straight sets do not fit`);
  assert.ok(findingsOf(plan, 'CAP_TOO_SHORT').length > 0, `${label}: CAP_TOO_SHORT`);
  assert.deepEqual(s.exercises.map((x) => x.supersetGroup), [null, null], `${label}: never paired`);
  assert.equal(s.estimatedSec, straightSec, `${label}: mode 0, straight sets at default rest`);
}

describe('generator.md 6.7: superset compatibility, row by row (test list item 9; R-06-030)', () => {
  test('bench_db + cs_row_db: an intermediate pairs them (antagonists, both portable), 701 s at R 95', () => {
    assertPaired(pairPlan('intermediate', ['bench_db', 'cs_row_db'], 18), ['bench_db', 'cs_row_db'], { sec: 701 + 90, roundRest: 95 }, 'row 1');
  });

  test('bench_db + cs_row_db: a beginner does not (the dumbbell press has stability medium, not a stable member)', () => {
    assertRefused(pairPlan('beginner', ['bench_db', 'cs_row_db'], 18), 900 + 90, 'row 2');
  });

  test('chest_press_m + cs_row_db: a beginner pairs a machine press with a stability-high row, 750 s at R 90 (6.7: 720 s at R 60, low rests; D-074 above)', () => {
    assertPaired(pairPlan('beginner', ['chest_press_m', 'cs_row_db'], 18), ['chest_press_m', 'cs_row_db'], { sec: 750 + 90, roundRest: 90 }, 'row 3');
  });

  test('ohp_db + lat_pulldown: an intermediate pairs them, 731 s at R 95 (6.7: 701 s at R 65, low rests; D-074 above)', () => {
    assertPaired(pairPlan('intermediate', ['ohp_db', 'lat_pulldown'], 18), ['ohp_db', 'lat_pulldown'], { sec: 731 + 90, roundRest: 95 }, 'row 4');
  });

  test('ohp_db + lat_pulldown: a beginner does not (the seated dumbbell press is not stable)', () => {
    assertRefused(pairPlan('beginner', ['ohp_db', 'lat_pulldown'], 18), 930 + 90, 'row 5');
  });

  test('bench_bb as an intermediate\'s mass-only push anchor (double) + cs_row_db: never (a database-main barbell lift)', () => {
    const plan = benchPlan(['mass'], 19);
    assert.deepEqual(plan.sessions[0].exercises.map((x) => [x.entryId, x.scheme]), [['bench_bb', 'double'], ['cs_row_db', 'double']], 'the anchors');
    assertRefused(plan, 936 + 90, 'row 6');
  });

  test('hip_thrust_bb + calf_db: a barbell accessory pairs (only database-main barbell lifts are excluded), 784 s at R 70 (6.7: 774 s at R 60; D-074 above)', () => {
    assertPaired(pairPlan('intermediate', ['hip_thrust_bb', 'calf_db'], 18), ['hip_thrust_bb', 'calf_db'], { sec: 784 + 90, roundRest: 70 }, 'row 7');
  });

  test('bench_db + pushdown_rope: never (triceps is the press\'s secondary: competing)', () => {
    assertRefused(pairPlan('intermediate', ['bench_db', 'pushdown_rope'], 17), 843 + 90, 'row 8');
  });

  test('squat_bb + lat_pulldown: never (squat fatigue high, above superset.maxFatigue, and a database-main barbell lift)', () => {
    assertRefused(pairPlan('intermediate', ['squat_bb', 'lat_pulldown'], 21), 966 + 180, 'row 9');
  });

  test('lat_raise_db + face_pull: side and rear delts are separate muscles, 762 s at R 60', () => {
    assertPaired(pairPlan('intermediate', ['lat_raise_db', 'face_pull'], 16), ['face_pull', 'lat_raise_db'], { sec: 762, roundRest: 60 }, 'row 10');
  });

  test('leg_ext + leg_curl_seated: never (two stations, neither portable)', () => {
    assertRefused(pairPlan('intermediate', ['leg_ext', 'leg_curl_seated'], 16), 870, 'row 11');
  });

  test('oh_ext_cable + skull_db: never (the same primary; elbow stress 2 in both)', () => {
    assertRefused(pairPlan('intermediate', ['oh_ext_cable', 'skull_db'], 15), 810, 'row 12');
  });

  test('incline_db + leg_press: an intermediate pairs them, 701 s at R 65 (low rests)', () => {
    assertPaired(pairPlan('intermediate', ['incline_db', 'leg_press'], 18), ['leg_press', 'incline_db'], { sec: 701 + 180, roundRest: 65 }, 'row 13');
  });

  test('incline_db + leg_press: a beginner does not (two compounds that are not a push and a pull)', () => {
    assertRefused(pairPlan('beginner', ['incline_db', 'leg_press'], 20), 930 + 180, 'row 14');
  });

  test('curl_db + pushdown_rope: non-competing, one portable, 720 s at R 60', () => {
    assertPaired(pairPlan('intermediate', ['curl_db', 'pushdown_rope'], 15), ['curl_db', 'pushdown_rope'], { sec: 720, roundRest: 60 }, 'row 15');
  });

  test('bench_bb as a strength main lift + cs_row_db: never paired; the bench loses sets instead (MAIN_SETS_REDUCED)', () => {
    // Goals mass + strength: the bench is the U session's strength main lift, top_backoff at sets.main 4 (work 27 for
    // the 3-5 top set, 31.5 for each 5-6 back-off set, rest 180 / 180). 6.7's cap 21 (1,080 s), here 23 for the note's
    // ramp set before the bench (D-062 as amended by D-074: at a cap of 30 minutes or less 1, also before a strength
    // main lift, + 90 s; budget 1,200 s): as a pair (row first, R = snap(max(60, 150 - 46.5, 180 - 54)) = 120) the four
    // sets would fit (300 + 90 + 60 + 120 + 2 x 54 + 121.5 + 3 x 120 = 1,159.5). Unpaired the session needs 2 bench sets
    // (300 + 90 + 120 + 58.5 + 180 + 258 = 1,006.5 at the row's low rest), and mode 2's fill adds a third row set (+ 39 +
    // 120): 1,165.5 s; restoring the row's default rest (+ 60) does not fit.
    for (const ctx of [{}, { rules: rulesWith({ 'superset.excludedMainClasses': [] }) }]) {
      const plan = benchPlan(['mass', 'strength'], 23, ctx);
      const s = plan.sessions[0];
      const label = ctx.rules ? 'excludedMainClasses empty' : 'default rules';
      assert.deepEqual(s.exercises.map((x) => [x.entryId, x.scheme, workingSetsOf(x), x.restSeconds, x.supersetGroup]), [['bench_bb', 'top_backoff', 2, 180, null], ['cs_row_db', 'double', 3, 120, null]], label);
      assert.equal(s.estimatedSec, 1075.5 + 90, label);
      assert.equal(findingsOf(plan, 'MAIN_SETS_REDUCED').length > 0, true, `${label}: MAIN_SETS_REDUCED`);
    }
  });
});

describe('a forced pair (route 1 overrides.forcePair; generator.md 2.14, DESIGN.md C17)', () => {
  // 6.7's mass-only bench row: the generator never pairs it (row 6 above stays infeasible at 19 minutes), but the user's
  // forcePair lays it out as any pair (2.10: equal sets, so the order key puts the bench, demand 6, before the row,
  // demand 3; R 95 at the default rests, 761 s plus the note's ramp set before the bench (D-062 as amended by D-074: 1
  // at a cap of 30 minutes or less, 90 s) within the 900 s budget of 18 minutes, where a third set of either does not
  // fit) and reports the safety condition it breaks as the decision SUPERSET_HEAVY {session, slots}, which only
  // the user's scoped decision relaxes (2.14, C17).
  const forced = (acceptedDecisions = []) =>
    generate(
      { level: 'intermediate', goals: ['mass'], days: 1, planType: 'custom', customSessions: [{ kind: 'U' }], cap: 18, overrides: { forcePair: [['bench_bb', 'cs_row_db']] }, acceptedDecisions },
      { db: dbOf(['bench_bb', 'cs_row_db']) },
    ).plan;

  test('the pair is formed: bench first at rest 0, the row with the round rest 95, 761 s and the described ramp sets', () => {
    const plan = forced();
    const s = plan.sessions[0];
    assert.deepEqual(s.exercises.map((x) => [x.entryId, x.supersetGroup, x.restSeconds]), [['bench_bb', 0, 0], ['cs_row_db', 0, 95]]);
    assert.equal(s.estimatedSec, 761 + 90);
    assert.equal(findingsOf(plan, 'CAP_TOO_SHORT').length, 0);
  });

  test('SUPERSET_HEAVY {session: A, slots} is a decision; the user\'s scoped decision accepts exactly it', () => {
    const plan = forced();
    const slots = plan.sessions[0].exercises.map((x) => x.key);
    const heavy = findingsOf(plan, 'SUPERSET_HEAVY');
    assert.deepEqual(heavy.map((f) => [f.scope, f.severity, f.accepted]), [[{ session: 'A', slots }, 'decision', false]]);
    assert.notEqual(plan.status, 'ok');
    const kept = forced([{ code: 'SUPERSET_HEAVY', scope: { session: 'A', slots }, choice: 'keep', at: '2026-11-24' }]);
    assert.deepEqual(findingsOf(kept, 'SUPERSET_HEAVY').map((f) => f.accepted), [true]);
  });
});

describe('superset rules read the rules file (test list item 45; DESIGN.md 6b superset.*)', () => {
  test('superset.maxFatigue tuned to low: a pair with a medium-fatigue member is refused, a low-fatigue pair still pairs', () => {
    const low = { rules: rulesWith({ 'superset.maxFatigue': 'low' }) };
    assertRefused(pairPlan('intermediate', ['bench_db', 'cs_row_db'], 18, low), 876 + 90, 'bench_db (fatigue medium) + cs_row_db');
    assertPaired(pairPlan('intermediate', ['lat_raise_db', 'face_pull'], 16, low), ['face_pull', 'lat_raise_db'], { sec: 762, roundRest: 60 }, 'lat_raise_db + face_pull (both low)');
  });

  test('superset.excludedMainClasses empty: 6.7\'s mass-only bench_bb row pairs, 761 s at R 95', () => {
    const plan = benchPlan(['mass'], 19, { rules: rulesWith({ 'superset.excludedMainClasses': [] }) });
    assertPaired(plan, ['bench_bb', 'cs_row_db'], { sec: 761 + 90, roundRest: 95 }, 'bench_bb + cs_row_db');
  });

  test('superset.beginnerCompoundPairs push_pull_only drops the stability condition: a beginner pairs bench_db + cs_row_db (720 s, R 90), still not incline_db + leg_press', () => {
    const pushPull = { rules: rulesWith({ 'superset.beginnerCompoundPairs': 'push_pull_only' }) };
    assertPaired(pairPlan('beginner', ['bench_db', 'cs_row_db'], 18, pushPull), ['bench_db', 'cs_row_db'], { sec: 720 + 90, roundRest: 90 }, 'bench_db + cs_row_db');
    assertRefused(pairPlan('beginner', ['incline_db', 'leg_press'], 20, pushPull), 930 + 180, 'incline_db + leg_press');
  });

  test('no output pairs a database-main barbell entry, whatever the mode; with superset.excludedMainClasses empty the same plans do', () => {
    const open = rulesWith({ 'superset.excludedMainClasses': [] });
    const barbellMains = (plan) =>
      plan.sessions.flatMap((s) => s.exercises.filter((x) => x.supersetGroup !== null && entryOf(x.entryId).role === 'main' && entryOf(x.entryId).equipment.class === 'barbell').map((x) => `${s.key}:${x.entryId}`));
    let pairedWhenOpen = 0;
    for (const supersets of ['if_needed', 'preferred']) {
      for (const cap of [35, 45, 60]) {
        const o = { level: 'intermediate', goals: ['mass'], days: 3, planType: 'full_body', cap, supersets, loved: ['bench_bb', 'ohp_bb'] };
        const plan = generate(o).plan;
        assert.ok(plan.sessions.some((s) => s.exercises.some((x) => x.supersetGroup !== null)), `${supersets} ${cap}: the plan uses supersets`);
        assert.deepEqual(barbellMains(plan), [], `${supersets} cap ${cap}`);
        pairedWhenOpen += barbellMains(generate(o, { rules: open }).plan).length;
      }
    }
    for (const o of [
      { level: 'intermediate', goals: ['mass', 'strength'], focus: { kind: 'performance', entryId: 'bench_bb' }, days: 4, planType: 'balanced', cap: 45, supersets: 'preferred' },
      { level: 'advanced', goals: ['mass'], days: 6, planType: 'push_pull_legs', cap: 40, supersets: 'preferred', mustInclude: ['ohp_bb', 'rdl_bb'] },
    ]) {
      assert.deepEqual(barbellMains(generate(o).plan), [], JSON.stringify(o));
    }
    assert.ok(pairedWhenOpen > 0, 'the rule is what keeps them apart: without it the loved bench and overhead press are paired');
  });
});

// Stage 6 P5-03, P5-04, P8-02 and P8-05: Hevy runs one rest timer per exercise (H-APP-8), so in a pair laid out with the
// member with fewer sets first, the other member's sets beyond its partner's run on the round rest alone. An engine pair
// therefore has equal working sets, or the member with fewer sets is also the one the order key ranks first and the
// round rest covers the other member's own rest (`keepsRest`); a pair the user forces keeps its members as they are.
// Time model of the rules fixture: work = 15 + 3 x mid(reps), a 6-10 compound 39 s, a 12-20 small isolation 63 s;
// R = snap(max(60, rest(first) - (work(last) + 15), rest(last) - (work(first) + 15))).
describe('keepsRest: an engine pair keeps every set\'s rest and the session\'s priority order (generator.md 2.9, 2.10)', () => {
  const keepsRest = fn('keepsRest');
  const P = fn('timeParams')(RULES);
  const slot = (id, sets, rest, repRange) => ({ entry: { id, setup: 'low', unilateral: false }, rx: { repRange, backoff: null }, sets, rest, warmups: [] });
  const press = (sets, rest = 120) => slot('press', sets, rest, [6, 10]);
  const raise = (sets, rest = 60) => slot('raise', sets, rest, [12, 20]);

  test('equal sets always keep it, whichever member ranks first', () => {
    assert.equal(keepsRest([press(4), raise(4)], press(4), raise(4), P), true);
    const [p, r] = [press(4), raise(4)];
    assert.equal(keepsRest([r, p], p, r, P), true);
  });

  test('a 3-set compound leading a 5-set isolation keeps it: the raise\'s two extra sets rest the 60 s round rest, its own rest', () => {
    // R = snap(max(60, 120 - (63 + 15), 60 - (39 + 15))) = 60 >= the raise's 60.
    const [p, r] = [press(3), raise(5)];
    assert.equal(keepsRest([p, r], p, r, P), true);
    assert.equal(keepsRest([p, r], p, raise(5, 90), P), false, 'at its 90 s default rest the raise\'s extra sets would rest 60 s');
  });

  test('a 3-set isolation with a 5-set compound never does: the raise would lead the compound (P8-05), and the compound\'s two extra sets would rest 60 s, below its 120 s (P8-02)', () => {
    const [p, r] = [press(5), raise(3)];
    assert.equal(keepsRest([p, r], p, r, P), false, 'the member with fewer sets is not the one the order key ranks first');
    assert.equal(keepsRest([r, p], p, r, P), false, 'ranked first, the raise still leaves the press\'s extra sets on R = 60 < 120');
  });

  test('two compounds of 3 and 5 sets at 150 s: R = snap(max(60, 150 - 54, 150 - 54)) = 95 < 150, so no pair', () => {
    const [a, b] = [press(3, 150), press(5, 150)];
    assert.equal(keepsRest([a, b], a, b, P), false);
  });

  test('read through generatePlan: a pair of unequal sets is laid out only with its shorter member first and the longer one\'s extra sets at no less than its own low rest', () => {
    let unequal = 0;
    for (const o of [
      { level: 'intermediate', goals: ['mass'], days: 4, planType: 'upper_lower', cap: 50, supersets: 'preferred' },
      { level: 'intermediate', goals: ['mass', 'strength'], days: 4, planType: 'balanced', cap: 60, supersets: 'preferred' },
      { level: 'beginner', goals: ['mass'], days: 3, planType: 'full_body', cap: 40 },
    ]) {
      for (const s of generate(o).plan.sessions) {
        for (let i = 0; i + 1 < s.exercises.length; i += 1) {
          const [a, b] = [s.exercises[i], s.exercises[i + 1]];
          if (a.supersetGroup === null || a.supersetGroup !== b.supersetGroup || workingSetsOf(a) === workingSetsOf(b)) continue;
          unequal += 1;
          assert.ok(workingSetsOf(a) < workingSetsOf(b), `${JSON.stringify(o)} ${s.key}: fewer sets first`);
          assert.ok(b.restSeconds >= b.restLow, `${JSON.stringify(o)} ${s.key}: ${b.entryId} rests ${b.restSeconds} s between its extra sets`);
        }
      }
    }
    assert.ok(unequal > 0, 'the profiles lay out pairs of unequal sets (a leg curl leading a calf raise, for example)');
  });
});

// D-092 (R-06-031; BRIEF §6 "the priority and most demanding lifts go first", §1's priority order): a pair is laid out at
// its earlier member's position (2.10 step 2), so its later member comes ahead of every exercise the order key ranks
// between the two. Pairs are made in exercise order (`keepsClassOrder`: each exercise between is of the later member's
// own order class); a pair that moves its later member ahead of an exercise of an earlier class (big compounds before
// isolation, isolation before trunk) is made only by the escalation time modes (3 and 4: in-order pairs first, then
// out-of-order ones for the exercises left; 5 and 6: by saving alone), which run only when the in-order modes leave a
// floor short or a decision, and each one the plan keeps is the trade-off SUPERSET_OUT_OF_ORDER {session, slots} the user
// sees (params: the moved member's slot and entry, and the slots it now comes ahead of).
//
// The three exercises below are the fixture's bench_db (push_horizontal: compound, order class 3), lat_raise_db
// (shoulder_abduction: isolation, 4) and cable_crunch (trunk_flexion: trunk, 5), every one low setup (transition 60 s),
// two working sets each, an intermediate's ranges and default rests: bench 6-10 at 150 s (work 15 + 3 x 8 = 39 s), the
// raise a small isolation 12-20 at 75 s (63 s), the crunch 10-15 at 60 s (52.5 s). Straight sets: bench 60 + 2 x 39 +
// 150 = 288, raise 60 + 2 x 63 + 75 = 261, crunch 60 + 2 x 52.5 + 60 = 225. Pairs (2.8, both members two sets, the
// earlier one first): bench + crunch R = snap(max(60, 150 - (52.5 + 15), 60 - (39 + 15))) = snap(82.5) = 80 (a tie
// goes to the lower grid value), 60 + 60 + 2 x (39 + 15) + 2 x 52.5 + 80 = 413, saving 288 + 225 - 413 = 100; raise +
// crunch R = snap(max(60, 75 - 67.5, 60 - 78)) = 60, 60 + 60 + 2 x (63 + 15) + 2 x 52.5 + 60 = 441, saving 45; bench +
// raise R = snap(max(60, 150 - 78, 75 - 54)) = 70, 424, saving 125. Only bench + crunch moves a member (the crunch)
// ahead of an exercise of an earlier class (the raise).
describe('exercise order and supersets: in-order pairs first, an out-of-order pair only as a reported escalation (D-092, R-06-031)', () => {
  const ix = indexTaxonomy(TAXONOMY);
  const P = fn('timeParams')(RULES);
  const keepsClassOrder = fn('keepsClassOrder');
  const pairsFor = fn('pairsFor');
  const outOfOrderPairs = fn('outOfOrderPairs');
  const contextOf = ({ forbid = [], forced = [] } = {}) => ({
    R: RULES,
    ix,
    forcedPairs: forced,
    forbidden: (a, b) => forbid.some(([x, y]) => (x === a && y === b) || (x === b && y === a)),
    excludedMainClasses: RULES.get('superset.excludedMainClasses'),
    beginner: false,
    perf: null,
    focusMuscles: [],
    strengthGoal: false,
  });
  const slot = (id, uid, rx) => ({ entry: entryOf(id), uid, type: 'pinned', lock: null, sets: 2, warmups: [], ...rx });
  const sessionOf3 = () => ({
    key: 'A',
    slots: [
      slot('bench_db', 0, { rx: { category: 'compound', repRange: [6, 10], backoff: null }, rest: 150 }),
      slot('lat_raise_db', 1, { rx: { category: 'small', repRange: [12, 20], backoff: null }, rest: 75 }),
      slot('cable_crunch', 2, { rx: { category: 'trunk', repRange: [10, 15], backoff: null }, rest: 60 }),
    ],
  });
  const ids = (pairs) => pairs.map((p) => p.map((x) => x.entry.id));

  test('keepsClassOrder: members next to each other in the order keep it; one with an exercise of an earlier class between them does not', () => {
    const s = sessionOf3();
    const classes = fn('orderClasses')(contextOf(), s);
    assert.deepEqual([...classes.values()], [3, 4, 5], 'the order classes of a compound, an isolation and a trunk exercise');
    const [bench, raise, crunch] = s.slots;
    assert.equal(keepsClassOrder(classes, bench, raise), true);
    assert.equal(keepsClassOrder(classes, raise, crunch), true);
    assert.equal(keepsClassOrder(classes, bench, crunch), false, 'the crunch would come ahead of the raise');
    assert.equal(keepsClassOrder(classes, crunch, bench), false, 'whichever way round the members are given');
  });

  test('keepsClassOrder: exercises of the later member\'s own class between the two keep it', () => {
    const s = sessionOf3();
    s.slots.splice(2, 0, slot('face_pull', 3, { rx: { category: 'small', repRange: [12, 20], backoff: null }, rest: 75 }));
    const classes = fn('orderClasses')(contextOf(), s);
    const [bench, first, second, crunch] = [...classes.keys()];
    assert.deepEqual([bench.entry.id, crunch.entry.id], ['bench_db', 'cable_crunch']);
    assert.deepEqual([...classes.values()], [3, 4, 4, 5], 'the raise and the face pull are both isolation (4), between the bench and the crunch');
    assert.equal(keepsClassOrder(classes, bench, second), true, 'only the other isolation is between the bench and the second isolation');
    assert.equal(keepsClassOrder(classes, first, crunch), false, 'an isolation is between the first isolation and the trunk exercise');
  });

  test('pairsFor in exercise order (modes 1 and 2) takes the in-order raise + crunch (saving 45) over the larger out-of-order bench + crunch (saving 100)', () => {
    const G = contextOf({ forbid: [['bench_db', 'lat_raise_db']] });
    assert.deepEqual(ids(pairsFor(G, sessionOf3(), true, P)), [['lat_raise_db', 'cable_crunch']]);
    assert.deepEqual(ids(pairsFor(G, sessionOf3(), true, P, 'inOrder')), [['lat_raise_db', 'cable_crunch']]);
  });

  test('the escalation modes: orderFirst still takes every in-order pair first; bySaving takes the largest saving, whatever the order', () => {
    const G = contextOf({ forbid: [['bench_db', 'lat_raise_db']] });
    assert.deepEqual(ids(pairsFor(G, sessionOf3(), true, P, 'orderFirst')), [['lat_raise_db', 'cable_crunch']]);
    assert.deepEqual(ids(pairsFor(G, sessionOf3(), true, P, 'bySaving')), [['bench_db', 'cable_crunch']]);
  });

  test('with no in-order pair left, the in-order modes pair nothing and the escalation modes make the out-of-order pair', () => {
    const G = contextOf({ forbid: [['bench_db', 'lat_raise_db'], ['lat_raise_db', 'cable_crunch']] });
    assert.deepEqual(ids(pairsFor(G, sessionOf3(), true, P)), []);
    assert.deepEqual(ids(pairsFor(G, sessionOf3(), true, P, 'orderFirst')), [['bench_db', 'cable_crunch']]);
    assert.deepEqual(ids(pairsFor(G, sessionOf3(), true, P, 'bySaving')), [['bench_db', 'cable_crunch']]);
  });

  test('outOfOrderPairs: the bench + crunch pair (laid out bench, crunch, raise) moves the crunch ahead of the raise; an in-order pair moves nothing', () => {
    const G = contextOf();
    const s = sessionOf3();
    const [bench, raise, crunch] = s.slots;
    assert.deepEqual(outOfOrderPairs(G, s, [[bench, crunch]]), [{ slots: ['A0', 'A1'], slot: 'A1', entryId: 'cable_crunch', ahead: ['A2'] }]);
    assert.deepEqual(outOfOrderPairs(G, s, [[raise, crunch]]), []);
    assert.deepEqual(outOfOrderPairs(G, s, [[bench, raise]]), []);
  });

  test('a pair the user forces keeps its members wherever the order key ranks them and is never reported as the engine\'s trade-off', () => {
    const G = contextOf({ forced: [['cable_crunch', 'bench_db']] });
    const s = sessionOf3();
    const pairs = pairsFor(G, s, false, P);
    assert.deepEqual(ids(pairs), [['cable_crunch', 'bench_db']]);
    assert.deepEqual(outOfOrderPairs(G, s, pairs), []);
  });

  // One day (custom session of the three entries' primary muscles), all three must-included (pinned: fit-the-minimum
  // drops none), the two in-order pairs forbidden (overrides.forbidPair), so the only pair is the out-of-order bench +
  // crunch. With the described warm-up (D-062 as amended by D-074: one ramp set of 90 s before the bench, the first
  // loaded compound, at a cap of 30 minutes or less) straight sets take 300 + 90 + 288 + 261 + 225 = 1,164 s at default
  // rests and 1,164 - 30 - 15 = 1,119 s at the low ends (bench 120, raise 60); with the pair 300 + 90 + 413 + 261 =
  // 1,064 s. At 21 minutes (budget (21 - 3) x 60 = 1,080 s) the in-order modes cannot fit even the structure
  // (CAP_TOO_SHORT), so the escalation pairs them in mode 3 at default rests, and the plan says so.
  const three = ['bench_db', 'lat_raise_db', 'cable_crunch'];
  const forbid = [['bench_db', 'lat_raise_db'], ['lat_raise_db', 'cable_crunch']];
  const threePlan = (cap, supersets = 'if_needed') => generate(
    { level: 'intermediate', goals: ['mass'], days: 1, planType: 'custom', customSessions: [{ muscles: primaries(three) }], cap, mustInclude: three, supersets, overrides: { forbidPair: forbid } },
    { db: dbOf(three) },
  );

  test('21 min: only the out-of-order pair fits the cap; mode 3 lays out bench + crunch (round rest 80) ahead of the raise, 1,064 s, and reports SUPERSET_OUT_OF_ORDER', () => {
    const { plan } = threePlan(21);
    assert.notEqual(plan.status, 'infeasible');
    assert.equal(plan.budget.timeMode, 3);
    const s = plan.sessions[0];
    assert.deepEqual(s.exercises.map((x) => [x.key, x.entryId, workingSetsOf(x), x.restSeconds, x.supersetGroup]), [
      ['A0', 'bench_db', 2, 0, 0],
      ['A1', 'cable_crunch', 2, 80, 0],
      ['A2', 'lat_raise_db', 2, 75, null],
    ]);
    assert.equal(s.estimatedSec, 1064);
    const reported = findingsOf(plan, 'SUPERSET_OUT_OF_ORDER');
    assert.deepEqual(reported.map((f) => [f.severity, f.scope, f.params]), [['tradeoff', { session: 'A', slots: ['A0', 'A1'] }, { slot: 'A1', entryId: 'cable_crunch', ahead: ['A2'] }]]);
    assert.equal(reported[0].accepted, false);
  });

  test('21 min with supersets declined: no pair at all, so the structure cannot fit (CAP_TOO_SHORT) and nothing is reported', () => {
    const { plan } = threePlan(21, 'no');
    assert.equal(plan.status, 'infeasible');
    assert.ok(plan.sessions[0].exercises.every((x) => x.supersetGroup === null));
    assert.deepEqual(findingsOf(plan, 'SUPERSET_OUT_OF_ORDER'), []);
  });

  // The Stage 7 audit's measurement (R-06-031): on the shipped database, with supersets if_needed, an isolation or trunk
  // exercise came ahead of a compound in 366 of 1,632 sessions, none of them disclosed. Now each pair that moves an
  // exercise ahead of one of an earlier order class is the escalation's, in time mode 3 to 6, and reported.
  const SHIPPED_CLASSES = { perfHeavy: 0, perfExposure: 0.25, strengthMain: 1, anchor: 2, compound: 3, isolation: 4, trunk: 5 };
  const classOf = (db, x) => {
    if (x.slot.lock === 'perfHeavy') return SHIPPED_CLASSES.perfHeavy;
    if (typeof x.slot.lock === 'string' && x.slot.lock.startsWith('perf')) return SHIPPED_CLASSES.perfExposure;
    if (x.slot.lock === 'strengthMain') return SHIPPED_CLASSES.strengthMain;
    if (x.slot.type === 'anchor') return SHIPPED_CLASSES.anchor;
    const kind = TAXONOMY.pattern(db.entries.get(x.entryId).movementPattern).kind;
    return kind === 'isolation' ? SHIPPED_CLASSES.isolation : kind === 'trunk' ? SHIPPED_CLASSES.trunk : SHIPPED_CLASSES.compound;
  };
  /** Each superset of the session whose later-class member comes ahead of an exercise of an earlier order class. */
  const outOfOrderIn = (db, s) => {
    const cls = s.exercises.map((x) => classOf(db, x));
    const out = [];
    for (let i = 0; i + 1 < s.exercises.length; i += 1) {
      const [a, b] = [s.exercises[i], s.exercises[i + 1]];
      if (a.supersetGroup === null || a.supersetGroup !== b.supersetGroup) continue;
      const moved = cls[i + 1] >= cls[i] ? i + 1 : i;
      const ahead = s.exercises.slice(i + 2).filter((_, k) => cls[i + 2 + k] < cls[moved]).map((x) => x.key);
      if (ahead.length > 0) out.push({ slots: [a.key, b.key], slot: s.exercises[moved].key, entryId: s.exercises[moved].entryId, ahead });
    }
    return out;
  };

  test('shipped database: every pair that brings an exercise ahead of an earlier order class is an escalation\'s and is reported exactly; the in-order modes make none', () => {
    const db = shippedContext().db;
    let escalated = 0;
    let reported = 0;
    for (const level of ['beginner', 'intermediate', 'advanced']) {
      for (const goals of [['mass'], ['mass', 'strength']]) {
        for (const [planType, days] of [['full_body', 2], ['full_body', 3], ['upper_lower', 4], ['balanced', 3]]) {
          for (const cap of [45, 75]) {
            const { plan } = generateShipped({ level, goals, days, planType, cap });
            const label = `${level} ${goals.join('+')} ${planType} ${days} x ${cap}`;
            for (const s of plan.sessions) {
              const want = outOfOrderIn(db, s);
              const got = findingsOf(plan, 'SUPERSET_OUT_OF_ORDER').filter((f) => f.scope.session === s.key);
              assert.deepEqual(got.map((f) => ({ ...f.params, slots: f.scope.slots })), want.map((p) => ({ slot: p.slot, entryId: p.entryId, ahead: p.ahead, slots: p.slots })), `${label} ${s.key}`);
              assert.ok(got.every((f) => f.severity === 'tradeoff'), `${label} ${s.key}: a trade-off`);
              if (want.length > 0) assert.ok(plan.budget.timeMode >= 3, `${label} ${s.key}: only an escalation time mode makes it (mode ${plan.budget.timeMode})`);
              reported += got.length;
            }
            if (plan.budget.timeMode >= 3) escalated += 1;
          }
        }
      }
    }
    assert.ok(reported > 0 && escalated > 0, `the matrix holds escalated plans (${escalated}) with reported pairs (${reported})`);
  });

  // Before D-092 this ok plan (time mode 2) paired a face pull with the split squat, a lateral raise with the dumbbell
  // RDL, a calf raise with the single-leg press and a lateral raise with the back extension, each ahead of the anchors
  // after them. Its in-order modes meet every floor, so it pairs in exercise order alone and stays ok.
  test('shipped intermediate mass full body 3 x 75: still ok without an escalation, every session in its order classes', () => {
    const db = shippedContext().db;
    const { plan } = generateShipped({ level: 'intermediate', goals: ['mass'], days: 3, planType: 'full_body', cap: 75 });
    assert.equal(plan.status, 'ok');
    assert.ok(plan.budget.timeMode <= 2, `time mode ${plan.budget.timeMode}`);
    assert.ok(plan.sessions.some((s) => s.exercises.some((x) => x.supersetGroup !== null)), 'it still uses supersets');
    for (const s of plan.sessions) {
      const cls = s.exercises.map((x) => classOf(db, x));
      assert.deepEqual(cls, [...cls].sort((a, b) => a - b), `${s.key}: ${s.exercises.map((x, i) => `${x.entryId}(${cls[i]}${x.supersetGroup === null ? '' : ` ss${x.supersetGroup}`})`).join(', ')}`);
    }
    assert.deepEqual(findingsOf(plan, 'SUPERSET_OUT_OF_ORDER'), []);
  });

  // Route 2 (plan-evaluate) keeps the generator's report while the pair stands: the two slots one superset, next to each
  // other, with the moved member still ahead of an exercise it was reported ahead of; keys never change (DESIGN.md 6c).
  test('plan-evaluate keeps SUPERSET_OUT_OF_ORDER through a set change, and drops it when the pair is unpaired or the raise is moved ahead of it', () => {
    const out = threePlan(21);
    const editsDoc = (edits) => ({ schema: 'edits/1', planId: 'test-plan', draftHash: `sha256:${'0'.repeat(64)}`, edits });
    const ctx = { input: out.input, profile: out.profile, db: out.db, rules: out.rules, taxonomy: out.taxonomy, resolution: out.resolution };
    const apply = (edits) => fn('applyEdits')(structuredClone(out.plan), editsDoc(edits), ctx);
    const kept = apply([{ op: 'sets', slot: 'A2', sets: 3 }]);
    assert.deepEqual(findingsOf(kept, 'SUPERSET_OUT_OF_ORDER').map((f) => [f.scope, f.params]), [[{ session: 'A', slots: ['A0', 'A1'] }, { slot: 'A1', entryId: 'cable_crunch', ahead: ['A2'] }]]);
    assert.deepEqual(findingsOf(apply([{ op: 'unpair', slot: 'A0' }]), 'SUPERSET_OUT_OF_ORDER'), []);
    assert.deepEqual(findingsOf(apply([{ op: 'move', slot: 'A2', toIndex: 0 }]), 'SUPERSET_OUT_OF_ORDER'), []);
  });
});
