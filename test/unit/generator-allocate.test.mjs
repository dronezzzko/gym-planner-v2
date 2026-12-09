// Allocation G4 to G6 (generator.md 2.6, 2.9, 6.9, 6.16 and test list items 11, 27, 32 and 46; DESIGN.md 8.3, 8.6, C5,
// and 16.4 #24's readings (c) top candidate only and (d) a hopeless session restored and reported alone):
// water-filling under the time cap (the 6.9 trace step by step), the balance guard and the admission test (item 11),
// session_cap as a stuck cause (item 46), the exercise count (agreed, "you decide", COUNT_TOO_SMALL and COUNT_REDUCED),
// the fit-the-minimum ladder down to CAP_TOO_SHORT with its cap probe, and the time modes with the relax pass.
//
// 6.9 is reproduced through generatePlan with its own test inputs: a taxonomy whose only majors are quads, hamstrings,
// chest and upper back, a six-entry database, the beginner band 4-8, two custom sessions that allow exactly the
// primary muscles of 6.9's sessions A and B (2.3: an entry is eligible only where all its primaries are allowed, and
// the cable row's are upper back and lats), an agreed count of 3 ("no opening") and supersets declined (so mode 0 is
// tried first and wins with every floor met). The other neglected groups are opted out so they raise no decision.
// generatePlan exposes no trace, so "trace equality" is read through the plan: each step of 6.9's table is the end
// state of a run whose band stops the fill right after it (floors 3, then floors 4 with targets at the floor by the
// strength goal's anchor 0, then a target of 5, then 6.9's own target of 6), each state checked against the table.
//
// The balance-guard, admission and session_cap scenarios are toy plans in the same style (a toy taxonomy of one to
// three majors, a few fixture entries, one or two sessions, the band chosen by rulesWith); each expected value is the
// hand-run of 2.9 written next to it. Reading of a shape the design leaves open: an exercise's `slot.type` (generator.md
// 4.2 shows `slot: {type, anchor}`) names its origin, `anchor`, `rotation` or `pinned`, and for an exercise added after
// the structure its 2.9 reason, `focus` (focus room), `volume` (open) or `count` (agreed-count top-up).

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import {
  FIXTURE_ENTRIES,
  MAJORS,
  RULES,
  accepted,
  canonical,
  expectInputInvalid,
  deepValues,
  entryOf,
  exercisesOf,
  findingsOf,
  findingsWith,
  generate,
  makeDb,
  minutes,
  oracleSessionSec,
  oracleWeekly,
  paramOf,
  rulesWith,
  scopeOf,
  sessionOf,
  taxonomyWithMajors,
  toyEntry,
  weeklyOf,
  workingSetsOf,
} from './generator-harness.test.mjs';

const SESSION_A = ['leg_press', 'bench_db', 'cs_row_db'];
const SESSION_B = ['leg_curl_seated', 'incline_db', 'cable_row'];
const SIX = [...SESSION_A, ...SESSION_B];
const primariesOf = (ids) => [...new Set(ids.flatMap((id) => FIXTURE_ENTRIES.find((e) => e.id === id).muscles.primary))];
const beginnerBand = (band) => rulesWith({ 'volume.bands': { beginner: band, intermediate: [10, 20], advanced: [10, 20] } });
const sixCtx = (band = [4, 8]) => ({
  db: makeDb(FIXTURE_ENTRIES.filter((e) => SIX.includes(e.id))),
  rules: beginnerBand(band),
  taxonomy: taxonomyWithMajors(['quads', 'hamstrings', 'chest', 'upper_back']),
});
const sixProfile = (cap, goals = ['mass']) => ({
  level: 'beginner',
  goals,
  days: 2,
  planType: 'custom',
  customSessions: [{ muscles: primariesOf(SESSION_A) }, { muscles: primariesOf(SESSION_B) }],
  cap,
  count: 3,
  supersets: 'no',
  optOuts: ['rear_delts', 'calves', 'trunk'],
});
/** {entryId: working sets} of one session. */
const setsBy = (session) => Object.fromEntries(session.exercises.map((x) => [x.entryId, workingSetsOf(x)]));
const pressIn = (session) => session.exercises.find((x) => x.entryId === 'bench_db' || x.entryId === 'incline_db');

// D-062 (Stage 6 P8-03): the profile describes its warm-up in the routine note, so each session's estimate holds the
// note's 2 ramp sets (90 s each) before its first loaded compound of each region: A's leg press (lower) and its press
// (upper), 360 s; B's press (upper; the leg curl is an isolation), 180 s. 6.9's trace is unchanged when every cap is
// raised by what that warm-up takes in the session the time guard tests: 6.9's 35 minutes become 40 (budget 2,220 s =
// 1,920 + 300; A's press at 1,815 + 360 = 2,175 fits, its row at 2,370 does not; B's press at 1,890 + 180 = 2,070 fits,
// its fourth row set at 2,265 does not). 6.9's 30 minutes, where the L0 steps end with A exactly at its budget, become
// 36 (1,980 = 1,620 + 360): there B, whose warm-up takes 180 s less, has the time for one more press set (1,680 + 195 =
// 1,875), and the rest is stuck on time as in 6.9.
describe('generator.md 6.9: water-filling with the time guard', () => {
  test('cap 40 min (budget 2,220 s; 6.9\'s 35 plus the described warm-up): quads 4, hamstrings 4, chest 6, upper back 5; A 2,175 s, B 2,070 s', () => {
    const { plan } = generate(sixProfile(40), sixCtx());
    assert.equal(plan.budget.budgetSec, 2220);
    const a = sessionOf(plan, 'A');
    const b = sessionOf(plan, 'B');
    assert.equal(setsBy(a).leg_press, 4);
    assert.equal(setsBy(a).cs_row_db, 2);
    assert.equal(workingSetsOf(pressIn(a)), 3);
    assert.equal(setsBy(b).leg_curl_seated, 4);
    assert.equal(setsBy(b).cable_row, 3);
    assert.equal(workingSetsOf(pressIn(b)), 3);
    assert.deepEqual([a.estimatedSec, b.estimatedSec], [1815 + 360, 1890 + 180]);
    for (const s of [a, b]) assert.equal(s.estimatedSec, oracleSessionSec(s, undefined, undefined, { warmupSets: false }), `session ${s.key}`);
    assert.deepEqual(['quads', 'hamstrings', 'chest', 'upper_back'].map((m) => weeklyOf(plan, m).sets), [4, 4, 6, 5]);
  });

  test('cap 40: below target quads and hamstrings (sets: the beginner maximum of 4) and upper back (time); every floor met', () => {
    const { plan } = generate(sixProfile(40), sixCtx());
    const causes = Object.fromEntries(findingsOf(plan, 'VOLUME_BELOW_TARGET').map((f) => [scopeOf(f).muscle, paramOf(f, 'cause')]));
    assert.deepEqual(causes, { quads: 'sets', hamstrings: 'sets', upper_back: 'time' });
    assert.equal(findingsOf(plan, 'VOLUME_BELOW_FLOOR').length, 0);
    assert.equal(plan.budget.timeMode, 0, 'mode 0 meets every floor without a decision and wins at once');
  });

  test('cap 36 min (budget 1,980 s): the same four L0 steps end with A exactly at its budget; B\'s press takes B\'s remaining time, then chest and upper back are stuck on time; A 1,980 s, B 1,875 s', () => {
    const { plan } = generate(sixProfile(36), sixCtx());
    const a = sessionOf(plan, 'A');
    const b = sessionOf(plan, 'B');
    assert.deepEqual([a.estimatedSec, b.estimatedSec], [1620 + 360, 1695 + 180]);
    assert.equal(setsBy(a).leg_press, 4);
    assert.equal(setsBy(b).leg_curl_seated, 4);
    assert.equal(workingSetsOf(pressIn(b)), 3);
    assert.deepEqual(['quads', 'hamstrings', 'chest', 'upper_back'].map((m) => weeklyOf(plan, m).sets), [4, 4, 5, 4]);
    const causes = Object.fromEntries(findingsOf(plan, 'VOLUME_BELOW_TARGET').map((f) => [scopeOf(f).muscle, paramOf(f, 'cause')]));
    assert.deepEqual(causes, { quads: 'sets', hamstrings: 'sets', chest: 'time', upper_back: 'time' });
  });

  test('step by step (test list item 11, trace equality): each of 6.9\'s seven actions, cut off by the band right after it', () => {
    // Start A 1,230 + 360 s, B 1,215 + 180 s (the described warm-up), every exercise at 2 sets. One compound set adds
    // 45 + 150 = 195 s, a leg-curl set 52.5 + 90 = 142.5 s. The press of each session is read whichever chest press the
    // structure put there (6.9 does not choose them; pressIn). Each row: band, goals, cap -> per-session sets and
    // seconds after the last step shown.
    const state = (plan) => {
      const [a, b] = ['A', 'B'].map((k) => sessionOf(plan, k));
      return {
        A: { leg_press: setsBy(a).leg_press, press: workingSetsOf(pressIn(a)), cs_row_db: setsBy(a).cs_row_db, sec: a.estimatedSec },
        B: { leg_curl_seated: setsBy(b).leg_curl_seated, press: workingSetsOf(pressIn(b)), cable_row: setsBy(b).cable_row, sec: b.estimatedSec },
      };
    };
    const rows = [
      // Steps 1-2: L0 quads + leg press (A 1,785), L0 hamstrings + leg curl (B 1,537.5); floors of 3 met.
      [[3, 8], ['strength'], 40, { A: { leg_press: 3, press: 2, cs_row_db: 2, sec: 1785 }, B: { leg_curl_seated: 3, press: 2, cable_row: 2, sec: 1537.5 } }],
      // Steps 3-4: the second L0 pass, leg press 4 (A 1,980) and leg curl 4 (B 1,680); floors of 4 met.
      [[4, 8], ['strength'], 40, { A: { leg_press: 4, press: 2, cs_row_db: 2, sec: 1980 }, B: { leg_curl_seated: 4, press: 2, cable_row: 2, sec: 1680 } }],
      // Steps 5-6 (target 5): L2 chest + A's press (4 half-sets in each session, A has the lower index; A 2,175); L2 upper
      // back: A's row would make 2,370 > 2,220, so + cable row in B (1,875).
      [[4, 6], ['mass'], 40, { A: { leg_press: 4, press: 3, cs_row_db: 2, sec: 2175 }, B: { leg_curl_seated: 4, press: 2, cable_row: 3, sec: 1875 } }],
      // Step 7 (6.9's target 6): L2 chest + B's press (B holds less chest; 2,070); then upper back stuck on time.
      [[4, 8], ['mass'], 40, { A: { leg_press: 4, press: 3, cs_row_db: 2, sec: 2175 }, B: { leg_curl_seated: 4, press: 3, cable_row: 3, sec: 2070 } }],
      // Cap 36 (budget 1,980 s): the same L0 steps, which end with A exactly at its budget.
      [[3, 8], ['strength'], 36, { A: { leg_press: 3, press: 2, cs_row_db: 2, sec: 1785 }, B: { leg_curl_seated: 3, press: 2, cable_row: 2, sec: 1537.5 } }],
      [[4, 8], ['strength'], 36, { A: { leg_press: 4, press: 2, cs_row_db: 2, sec: 1980 }, B: { leg_curl_seated: 4, press: 2, cable_row: 2, sec: 1680 } }],
    ];
    for (const [band, goals, cap, want] of rows) {
      const ctx = sixCtx(band);
      const { plan } = generate(sixProfile(cap, goals), ctx);
      assert.deepEqual(state(plan), want, `band ${band}, ${goals}, cap ${cap}`);
      for (const s of plan.sessions) assert.equal(s.estimatedSec, oracleSessionSec(s, ctx.rules, ctx.db, { warmupSets: false }), `band ${band} ${s.key}`);
    }
  });
});

describe('the balance guard (generator.md 2.9 step 3, LB; test list item 11)', () => {
  // One upper session (custom kind U), chest the only major, the intermediate band 4-12 (floor 4, target 8, ceiling 12
  // sets), supersets declined, a 90-minute cap (no time refusal). The push anchor is the incline press (tier top
  // over the dumbbell bench) and the pull anchor the chest-supported row, both at 2 sets. L0 grows the press to the
  // floor: push 4, pull 2, and pushPull passes on the slack (4 x 4 = 16 <= max(4 x (2 + 2), 5 x 2) = 16). In L2 a fifth
  // press set would make it fail (20 > 16: the excess grows from 0 to 4), the row is not grown (upper back is not a
  // major) and LB ran before L1, so the set is refused for balance and, with a balance refusal, nothing is opened.
  const chestOnly = taxonomyWithMajors(['chest']);
  const band412 = () => rulesWith({ 'volume.bands': { beginner: [6, 10], intermediate: [4, 12], advanced: [10, 20] } });
  const upper = { level: 'intermediate', goals: ['mass'], days: 1, planType: 'custom', customSessions: [{ kind: 'U' }], cap: 90, supersets: 'no', optOuts: ['rear_delts', 'hamstrings', 'calves', 'trunk'] };
  const dbOf = (ids, extra = []) => makeDb([...FIXTURE_ENTRIES.filter((e) => ids.includes(e.id)), ...extra]);

  test('a steerable check: the set that would make pushPull fail is refused; chest stops at 4 sets, below target with cause balance', () => {
    const { plan } = generate(upper, { db: dbOf(['bench_db', 'incline_db', 'cs_row_db']), rules: band412(), taxonomy: chestOnly });
    assert.deepEqual(sessionOf(plan, 'A').exercises.map((x) => [x.entryId, workingSetsOf(x)]), [['incline_db', 4], ['cs_row_db', 2]]);
    assert.deepEqual(plan.weekly.sides, { push: 4, pull: 2, knee: 0, hip: 0 });
    assert.equal(plan.weekly.balance.pushPull, 'pass');
    assert.equal(weeklyOf(plan, 'chest').sets, 4);
    const f = findingsWith(plan, 'VOLUME_BELOW_TARGET', { muscle: 'chest' });
    assert.equal(f.length, 1);
    assert.equal(paramOf(f[0], 'cause'), 'balance');
    assert.equal(findingsOf(plan, 'BALANCE_OUT_OF_TOLERANCE').length, 0);
  });

  test('a side with no pool entry is not steerable: the guard ignores it, chest reaches its target 8 and pushPull is out of tolerance (no_exercise)', () => {
    // No pull entry: the pull anchor is waived (a trade-off, not a full-body plan), push 2 vs pull 0 already fails and
    // is not steerable. L0: press 2 -> 4; L2: press 5 (the maximum), then a dumbbell bench is opened at 2 sets and grown
    // to 3: chest 8 = target.
    const { plan } = generate(upper, { db: dbOf(['bench_db', 'incline_db']), rules: band412(), taxonomy: chestOnly });
    assert.equal(weeklyOf(plan, 'chest').sets, 8);
    assert.equal(findingsWith(plan, 'VOLUME_BELOW_TARGET', { muscle: 'chest' }).length, 0);
    const f = findingsWith(plan, 'BALANCE_OUT_OF_TOLERANCE', { check: 'pushPull' });
    assert.equal(f.length, 1);
    assert.equal(f[0].severity, 'decision');
    assert.equal(paramOf(f[0], 'cause'), 'no_exercise');
    assert.equal(findingsWith(plan, 'PATTERN_WAIVED', { session: 'A', anchor: 'pull' })[0].severity, 'tradeoff');
  });

  test('a side the injury restricts is waived: the healthy push side is not cut to match, chest reaches 8, BALANCE_WAIVED', () => {
    // A toy row with the movement tag grip_intensive (the fixture's rows carry no tag) and a moderate wrist injury
    // aggravated by it: the row leaves the pool for injury_pattern, so pull is in restrictedSides (2.2).
    const row = toyEntry('cs_row_db', { id: 'toy_grip_row', templateId: 'F0000004', title: 'Toy Grip Row' }, (e) => {
      e.tags = ['grip_intensive'];
    });
    const { plan, db } = generate({ ...upper, injuries: [{ region: 'wrist', severity: 'moderate', tags: ['grip_intensive'] }] }, { db: dbOf(['bench_db', 'incline_db'], [row]), rules: band412(), taxonomy: chestOnly });
    assert.equal(plan.removed.find((r) => r.entryId === 'toy_grip_row')?.reason, 'injury_pattern');
    assert.ok(db.entries.has('toy_grip_row'));
    assert.equal(weeklyOf(plan, 'chest').sets, 8);
    assert.equal(plan.weekly.balance.pushPull, 'waived');
    const f = findingsWith(plan, 'BALANCE_WAIVED', { check: 'pushPull' });
    assert.equal(f.length, 1);
    assert.equal(f[0].severity, 'tradeoff');
    assert.equal(findingsOf(plan, 'BALANCE_OUT_OF_TOLERANCE').length, 0);
  });
});

describe('the admission test for focus room, open and top-up (generator.md 2.9 steps 1, 3 and 4; test list item 11)', () => {
  // "A lats exercise when upper back is at its ceiling." Toy majors upper back, lats and rear delts; one upper session
  // (custom kind U) whose pull anchor is the chest-supported row (upper back / lats, rear delts, biceps) and whose
  // neglected rear-delt slot takes the face pull (rear delts / upper back); no push entry. Beginner band 1-3: floor 1
  // set, ceiling 3 sets (6 half-sets). At 2 sets each: upper back 4 + 2 = 6 half-sets (its ceiling), rear delts 4 + 2 =
  // 6, lats 2 (one indirect set). The lat pulldown (lats / upper back, biceps) at 2 sets adds 4 half-sets of lats and 2
  // of upper back, so it would put upper back at 8 > 6; with the band 1-4 (ceiling 8) it fits exactly.
  const backs = taxonomyWithMajors(['upper_back', 'lats', 'rear_delts']);
  const upper = { level: 'beginner', goals: ['mass'], days: 1, planType: 'custom', customSessions: [{ kind: 'U' }], cap: 60, supersets: 'no', optOuts: ['hamstrings', 'calves', 'trunk'] };
  const three = () => makeDb(FIXTURE_ENTRIES.filter((e) => ['cs_row_db', 'face_pull', 'lat_pulldown'].includes(e.id)));
  const entries = (plan) => sessionOf(plan, 'A').exercises.map((x) => [x.entryId, x.slot.type]);
  const lats = { kind: 'muscle', muscles: ['lats'], preferEmphasis: [] };

  test('focus room: a lats focus gets no lat pulldown while upper back is at its ceiling (band 1-3), and gets one when it fits (band 1-4)', () => {
    const capped = generate({ ...upper, focus: lats }, { db: three(), rules: beginnerBand([1, 3]), taxonomy: backs }).plan;
    assert.deepEqual(entries(capped), [['cs_row_db', 'anchor'], ['face_pull', 'rotation']]);
    assert.equal(weeklyOf(capped, 'upper_back').sets, 3, 'upper back stays at its ceiling');
    assert.equal(paramOf(findingsWith(capped, 'VOLUME_BELOW_TARGET', { muscle: 'lats' })[0], 'cause'), 'ceiling', 'lats (focus target 3 sets) can only grow through rows, which pass the upper-back ceiling');
    const room = generate({ ...upper, focus: lats }, { db: three(), rules: beginnerBand([1, 4]), taxonomy: backs }).plan;
    assert.deepEqual(entries(room).find(([id]) => id === 'lat_pulldown'), ['lat_pulldown', 'focus']);
    assert.ok(weeklyOf(room, 'upper_back').sets <= weeklyOf(room, 'upper_back').ceiling);
  });

  test('open: with the row fixed at 2 sets (overrides.setsDelta), lats get no lat pulldown while upper back is at its ceiling, and get one when it fits', () => {
    // Band 1-3: lats target 2 sets (4 half-sets). The row is refused for sets (fixed), so lats open a new exercise,
    // and the only candidate, the lat pulldown, would pass the upper-back ceiling. Band 1-4: target 2.5 sets; the
    // pulldown is admitted (upper back 8 = its ceiling, lats 6 half-sets).
    const fixed = { ...upper, overrides: { setsDelta: [{ session: 'A', entryId: 'cs_row_db', sets: 2 }] } };
    const capped = generate(fixed, { db: three(), rules: beginnerBand([1, 3]), taxonomy: backs }).plan;
    assert.deepEqual(entries(capped), [['cs_row_db', 'anchor'], ['face_pull', 'rotation']]);
    assert.equal(weeklyOf(capped, 'upper_back').sets, 3);
    assert.equal(weeklyOf(capped, 'lats').sets, 1);
    assert.equal(paramOf(findingsWith(capped, 'VOLUME_BELOW_TARGET', { muscle: 'lats' })[0], 'cause'), 'ceiling', 'the open is refused by the upper-back ceiling');
    const room = generate(fixed, { db: three(), rules: beginnerBand([1, 4]), taxonomy: backs }).plan;
    assert.deepEqual(entries(room).find(([id]) => id === 'lat_pulldown'), ['lat_pulldown', 'volume']);
    assert.equal(weeklyOf(room, 'upper_back').sets, 4, 'upper back exactly at its ceiling of 4 sets');
    assert.equal(findingsWith(room, 'VOLUME_BELOW_TARGET', { muscle: 'lats' }).length, 0);
  });

  test('top-up: an agreed count of 3 cannot take the lat pulldown past the upper-back ceiling (COUNT_REDUCED, cause limits); a lats exercise that spares upper back is opened by the fill', () => {
    const capped = generate({ ...upper, count: 3 }, { db: three(), rules: beginnerBand([1, 3]), taxonomy: backs }).plan;
    assert.deepEqual(entries(capped), [['cs_row_db', 'anchor'], ['face_pull', 'rotation']]);
    const reduced = findingsWith(capped, 'COUNT_REDUCED', { session: 'A' });
    assert.equal(reduced.length, 1);
    assert.equal(reduced[0].severity, 'decision');
    assert.equal(paramOf(reduced[0], 'cause'), 'limits');
    assert.ok(weeklyOf(capped, 'upper_back').sets <= weeklyOf(capped, 'upper_back').ceiling);
    // A toy straight-arm pulldown (shoulder_extension, lats only) in place of the lat pulldown: admitted at the top-up.
    const straightArm = toyEntry('face_pull', { id: 'toy_straight_arm_pulldown', templateId: 'F0000003', title: 'Toy Straight Arm Pulldown' }, (e) => {
      e.movementPattern = 'shoulder_extension';
      e.muscles = { primary: ['lats'], secondary: [], emphasis: [] };
      e.tags = [];
    });
    const db = makeDb([...FIXTURE_ENTRIES.filter((e) => ['cs_row_db', 'face_pull'].includes(e.id)), straightArm]);
    // The row's refusals came from upper back's ceiling, not from lats, so Open is tried and its admission test (lats
    // only) passes: the fill adds the pulldown for lats' target (slot type volume) before the top-up runs (Stage 6
    // P7-05: a refusal from another muscle's ceiling no longer keeps a direct exercise out).
    const room = generate({ ...upper, count: 3 }, { db, rules: beginnerBand([1, 3]), taxonomy: backs }).plan;
    assert.deepEqual(entries(room).find(([id]) => id === 'toy_straight_arm_pulldown'), ['toy_straight_arm_pulldown', 'volume']);
    assert.equal(findingsOf(room, 'COUNT_REDUCED').length, 0);
    assert.equal(weeklyOf(room, 'upper_back').sets, 3, 'upper back unchanged at its ceiling');
  });

  // DESIGN.md 16.4 #24 (c): open, focus room and top-up add the selection key's top candidate and apply the admission
  // test to it; on refusal Open tries the next session and the top-up the next muscle, never a lower candidate. With the
  // lat pulldown (pull_vertical, first in lats' musclePreference) and the toy straight-arm pulldown (isolation, second)
  // both in the database, the pulldown is the top candidate; it fails the upper-back ceiling, and the toy is never tried.
  const straightArm = () => toyEntry('face_pull', { id: 'toy_straight_arm_pulldown', templateId: 'F0000003', title: 'Toy Straight Arm Pulldown' }, (e) => {
    e.movementPattern = 'shoulder_extension';
    e.muscles = { primary: ['lats'], secondary: [], emphasis: [] };
    e.tags = [];
  });
  const four = () => makeDb([...FIXTURE_ENTRIES.filter((e) => ['cs_row_db', 'face_pull', 'lat_pulldown'].includes(e.id)), straightArm()]);

  test('top-up never takes a lower candidate: the refused lat pulldown leaves the agreed 3 unmet (COUNT_REDUCED, limits) although the toy would fit', () => {
    const plan = generate({ ...upper, count: 3 }, { db: four(), rules: beginnerBand([1, 3]), taxonomy: backs }).plan;
    assert.deepEqual(entries(plan), [['cs_row_db', 'anchor'], ['face_pull', 'rotation']]);
    const reduced = findingsWith(plan, 'COUNT_REDUCED', { session: 'A' });
    assert.equal(reduced.length, 1);
    assert.equal(paramOf(reduced[0], 'cause'), 'limits');
  });

  test('open never takes a lower candidate: with the row fixed, lats stay below target on the ceiling and the toy is not opened', () => {
    const fixed = { ...upper, overrides: { setsDelta: [{ session: 'A', entryId: 'cs_row_db', sets: 2 }] } };
    const plan = generate(fixed, { db: four(), rules: beginnerBand([1, 3]), taxonomy: backs }).plan;
    assert.deepEqual(entries(plan), [['cs_row_db', 'anchor'], ['face_pull', 'rotation']]);
    assert.equal(weeklyOf(plan, 'lats').sets, 1);
    assert.equal(paramOf(findingsWith(plan, 'VOLUME_BELOW_TARGET', { muscle: 'lats' })[0], 'cause'), 'ceiling');
  });
});

describe('session_cap as a stuck cause (generator.md 2.9 step 3, section 5; test list item 46)', () => {
  // Chest the only major; a 2-day upper/lower split (U L), so chest is trained in U only; entries: both dumbbell presses,
  // both chest flies and the leg press (L's knee anchor). Pull and hip anchors are waived (trade-offs) and both balance
  // checks are not steerable, so no balance refusal; a 90-minute cap, so no time refusal.
  const chestOnly = taxonomyWithMajors(['chest']);
  const split = { goals: ['mass'], days: 2, planType: 'upper_lower', cap: 90, supersets: 'no', optOuts: ['rear_delts', 'upper_back', 'hamstrings', 'calves', 'trunk'] };
  const db = () => makeDb(FIXTURE_ENTRIES.filter((e) => ['bench_db', 'incline_db', 'chest_fly_m', 'cable_fly', 'leg_press'].includes(e.id)));
  const chestIn = (plan, key) => sessionOf(plan, key).exercises.filter((x) => x.entryId !== 'leg_press').map((x) => [x.entryId, workingSetsOf(x)]);

  test('a beginner trained once a week stops at 6 direct sets (sessionDirectCap 6) with VOLUME_BELOW_TARGET cause session_cap', () => {
    // Band 6-10: floor 6, target 8. L0: the incline press 2 -> 4 (the beginner maximum), then a fly is opened at 2 sets
    // (the machine fly: stability high ranks first for a beginner): 6 = the floor and the cap. L2: every set would pass
    // the cap of 6, and so would any exercise opened (admission), so chest is stuck on session_cap.
    const { plan } = generate({ ...split, level: 'beginner' }, { db: db(), taxonomy: chestOnly });
    assert.deepEqual(chestIn(plan, 'A'), [['incline_db', 4], ['chest_fly_m', 2]]);
    assert.equal(weeklyOf(plan, 'chest').direct, 6);
    const f = findingsWith(plan, 'VOLUME_BELOW_TARGET', { muscle: 'chest' });
    assert.equal(f.length, 1);
    assert.equal(paramOf(f[0], 'cause'), 'session_cap');
    assert.equal(findingsWith(plan, 'VOLUME_BELOW_FLOOR', { muscle: 'chest' }).length, 0);
  });

  test('an intermediate on a 2-day upper/lower split reaches 10 in its one session and is reported likewise for its target of 15', () => {
    // Band 10-20: floor 10, target 15, cap 10. L0: the incline press 2 -> 5 (the maximum), a fly opened (the cable fly:
    // setup low ranks first once the beginner components are off) and grown 2 -> 5: chest 10 = floor = cap.
    const { plan } = generate({ ...split, level: 'intermediate' }, { db: db(), taxonomy: chestOnly });
    assert.deepEqual(chestIn(plan, 'A'), [['incline_db', 5], ['cable_fly', 5]]);
    assert.equal(weeklyOf(plan, 'chest').direct, 10);
    const f = findingsWith(plan, 'VOLUME_BELOW_TARGET', { muscle: 'chest' });
    assert.equal(f.length, 1);
    assert.equal(paramOf(f[0], 'cause'), 'session_cap');
  });

  test('on the Appendix A database: an intermediate\'s 2-day upper/lower plan reports every major held at the cap in its one session with cause session_cap', () => {
    // Section 5's own case ("an intermediate's 15 on a 2-day upper/lower split"). A muscle every session of whose kind
    // holds sessionDirectCap direct sets of it is stuck on session_cap (2.9: "the cause of a muscle whose sessions are
    // all at sessionDirectCap and that no other session can open for"), unless time, balance or ceiling (earlier in the
    // cause order) refused it. Each is found from the plan with the T7/T8 count, never named in advance.
    const out = generate({ level: 'intermediate', goals: ['mass'], days: 2, planType: 'upper_lower', cap: 90 });
    const { plan } = out;
    const counted = oracleWeekly(plan);
    const kinds = RULES.get('split.kinds');
    const capped = [];
    for (const f of [...findingsOf(plan, 'VOLUME_BELOW_TARGET'), ...findingsOf(plan, 'VOLUME_BELOW_FLOOR')]) {
      const m = scopeOf(f).muscle;
      const allowed = plan.sessions.filter((s) => kinds[s.kind].muscles === 'all' || kinds[s.kind].muscles.includes(m)).map((s) => s.key);
      const atCap = allowed.length > 0 && allowed.every((k) => (counted.muscles[m]?.directPerSession[k] ?? 0) === RULES.get('volume.sessionDirectCap').intermediate);
      if (!atCap || ['time', 'balance', 'ceiling'].includes(paramOf(f, 'cause'))) continue;
      capped.push(m);
      assert.equal(paramOf(f, 'cause'), 'session_cap', `${m}: ${counted.muscles[m].directPerSession[allowed[0]]} direct sets in ${allowed}, its only session(s)`);
    }
    assert.ok(capped.includes('chest'), `chest (target 15) is held at 10 in U: ${capped}`);
  });
});

// Persona 1 of generator.md 6.11 at 51 minutes: its 45 plus the 6 minutes of the routine note's ramp sets that every
// one of its full-body sessions now times (D-062: 2 x 90 s before the first loaded compound of each region; the margin
// stays 3 minutes), so 6.11's plan and every cap below (each 6 minutes above 6.11's and 6.16's) reproduce the worked
// examples' comparisons, each session plus 360 s.
const P1 = { level: 'beginner', goals: ['mass'], days: 3, planType: 'full_body', cap: 51 };

describe('the exercise count (generator.md 2.6; test list item 27)', () => {
  test('an agreed count equal to the smallest count is honoured exactly in every session', () => {
    const { plan } = generate({ ...P1, count: 6 });
    for (const s of plan.sessions) assert.equal(s.exercises.length, 6, s.key);
    assert.deepEqual(plan.exerciseCount.perSession, { A: 6, B: 6, C: 6 });
    assert.equal(findingsOf(plan, 'COUNT_REDUCED').length, 0);
  });

  // 6.11's options left B and C short of 7; B's free slot now opens a triceps extension, since the presses that give
  // triceps half credit are past their own muscles' targets (P7-05: direct work before half credits past target).
  test('an agreed count of 7 does not fit in C: COUNT_REDUCED {session} there; A and B get their 7, B\'s seventh a direct triceps exercise', () => {
    const { plan } = generate({ ...P1, count: 7 });
    assert.deepEqual(findingsOf(plan, 'COUNT_REDUCED').map((f) => scopeOf(f).session).sort(), ['C']);
    for (const f of findingsOf(plan, 'COUNT_REDUCED')) assert.equal(f.severity, 'decision');
    for (const key of ['A', 'B']) assert.equal(sessionOf(plan, key).exercises.length, 7, key);
    assert.ok(sessionOf(plan, 'B').exercises.some((x) => x.entryId === 'oh_ext_cable' && x.slot.type === 'volume'), 'B opens the overhead cable extension for triceps');
    assert.ok(sessionOf(plan, 'C').exercises.length < 7);
    for (const s of plan.sessions) assert.ok(s.estimatedSec <= 2520 + 360, `${s.key} fits the cap`);
  });

  test('an agreed count above the structure is met in every session, or the shortfall is a COUNT_REDUCED decision', () => {
    const { plan } = generate({ level: 'intermediate', goals: ['mass'], days: 3, planType: 'full_body', cap: 90, count: 8 });
    for (const s of plan.sessions) {
      if (s.exercises.length !== 8) assert.equal(findingsWith(plan, 'COUNT_REDUCED', { session: s.key }).length, 1, `${s.key} has ${s.exercises.length}`);
    }
    assert.deepEqual(plan.exerciseCount.perSession, Object.fromEntries(plan.sessions.map((s) => [s.key, s.exercises.length])));
  });

  test('"you decide" gives a beginner fewer exercises than an intermediate with the same profile (R-06-063)', () => {
    const total = (level) => exercisesOf(generate({ level, goals: ['mass'], days: 3, planType: 'full_body', cap: 90 }).plan).length;
    assert.ok(total('beginner') < total('intermediate'), `beginner ${total('beginner')} < intermediate ${total('intermediate')}`);
  });

  test('"you decide" never exceeds max(countAutoMax for the level, smallest count) per session', () => {
    for (const [level, max] of [['beginner', 6], ['intermediate', 8], ['advanced', 9]]) {
      const { plan } = generate({ level, goals: ['mass'], days: 3, planType: 'full_body', cap: 120 });
      for (const s of plan.sessions) assert.ok(s.exercises.length <= Math.max(max, plan.exerciseCount.smallestCount), `${level} ${s.key}`);
    }
  });

  test('an agreed count below the four-slot minimum gives COUNT_TOO_SMALL with minimumForPatterns 4 and is built at the smallest count', () => {
    const { plan } = generate({ ...P1, count: 3 });
    const f = findingsOf(plan, 'COUNT_TOO_SMALL')[0];
    assert.equal(paramOf(f, 'minimumForPatterns'), 4);
    for (const s of plan.sessions) assert.equal(s.exercises.length, 6);
  });
});

describe('fit the minimum and CAP_TOO_SHORT (generator.md 2.9 step 2, 6.16)', () => {
  // 6.16's 30 minutes, at 36 (budget 1,980 = 1,620 + 360 s of described ramp sets).
  const tight = { ...P1, cap: 36, supersets: 'no' };

  test('beginner, full body, 3 days, 30 min (36 with the described ramp sets), supersets declined: infeasible with CAP_TOO_SHORT; B does not fit', () => {
    const { plan } = generate(tight);
    assert.equal(plan.status, 'infeasible');
    const f = findingsOf(plan, 'CAP_TOO_SHORT');
    assert.ok(f.length >= 1);
    for (const x of f) assert.equal(x.severity, 'decision');
    assert.ok(sessionOf(plan, 'B').estimatedSec > 1980, 'session B is over the 1,980 s budget even at its minimum');
  });

  test('6.16: CAP_TOO_SHORT {session: B} alone; B is restored to its structure, A and C keep their drops and fit (DESIGN.md 16.4 #24 (d))', () => {
    // B's structure (6.5 row 1: anchors leg press, dumbbell RDL, seated dumbbell press, pulldown; rotation calves and
    // abs) at 2 sets is 300 + 258 + 288 + 258 + 288 + 276 + 270 = 1,938 s even at the low rests (the anchors linear at 8
    // fixed reps, D-091; the dead bug at its shown 10-30), plus 360 s of described ramp sets, over 1,980, and every
    // rotation drop that keeps its muscles above zero still leaves it over. A and C fit once their rotation slots go (A
    // on its anchors at default rests: 660 + 348 + 318 + 318 + 288 = 1,932 s), so only B reports, and B's drops are
    // undone.
    const { plan } = generate(tight);
    assert.deepEqual(findingsOf(plan, 'CAP_TOO_SHORT').map((x) => scopeOf(x)), [{ session: 'B' }]);
    const b = sessionOf(plan, 'B');
    assert.deepEqual(b.exercises.map((x) => x.entryId).sort(), ['calf_machine', 'dead_bug', 'lat_pulldown', 'leg_press', 'ohp_db', 'rdl_db']);
    for (const x of b.exercises) assert.equal(workingSetsOf(x), 2, `B ${x.entryId}: the structure's initial sets`);
    for (const key of ['A', 'C']) assert.ok(sessionOf(plan, key).estimatedSec <= 1980, `${key} fits its budget`);
    assert.equal(findingsOf(plan, 'COUNT_REDUCED').some((x) => scopeOf(x).session === 'B'), false, 'a session restored to its structure reports no drop');
  });

  test('accepting CAP_TOO_SHORT relaxes nothing: the plan stays infeasible with its cap probe, and nothing throws (DESIGN.md C5)', () => {
    const { plan } = generate({ ...tight, acceptedDecisions: [accepted('CAP_TOO_SHORT', { session: 'B' })] });
    assert.equal(plan.status, 'infeasible');
    const f = findingsOf(plan, 'CAP_TOO_SHORT');
    assert.deepEqual(f.map((x) => [scopeOf(x).session, x.accepted]), [['B', false]]);
    assert.ok(deepValues(plan, 'minimumCapMin').includes(41), JSON.stringify(deepValues(plan, 'minimumCapMin')));
    assert.ok((plan.options ?? []).some((o) => typeof o.change?.sessionCapMin === 'number'), 'cap options are priced');
    assert.equal(plan.validation.passed, false);
  });

  test('the cap probe reports minimumCapMin 41 (6.16\'s 35 plus the described ramp sets)', () => {
    const { plan } = generate(tight);
    assert.ok(deepValues(plan, 'minimumCapMin').includes(41), JSON.stringify(deepValues(plan, 'minimumCapMin')));
  });

  // Stage 6 P8-F01: B's dead bug (reps_only, shown 10-30) is timed at the middle of 10-30, so B lays out differently
  // from 6.16 (37.8 where 6.16 plus the ramp sets gave 38.0). D-091 (the anchors linear at 8 fixed reps, 39 s a set)
  // moved them to 38.0 / 37.9 / 38.0 (37.9 / 37.8 / 37.9 before). By hand (2.8, time mode 2: the low rests, the relax
  // pass restoring what fits; 660 s of general warm-up and described ramp sets a session): A = 660 + rdl_bb 2 at 120
  // (120 + 78 + 120 = 318) + hack_squat 2 at 120 (90 + 78 + 120 = 288) + chest_press_m 3 at 150 (90 + 117 + 300 = 507) +
  // cs_row_db 2 at 120 (60 + 78 + 120 = 258) + face_pull 2 at 60 (60 + 126 + 60 = 246) = 2,277 s; B = 660 + rdl_db 2
  // (60 + 78 + 120 = 258) + leg_press 2 at 150 (90 + 78 + 150 = 318) + ohp_db 2 (258) + lat_pulldown 3 at 150 (90 + 117 +
  // 300 = 507) + dead_bug 2 (60 + 150 + 60 = 270) = 2,271 s; C = 660 + rdl_bb 318 + hack_squat 288 + chest_press_m 2 at
  // 120 (288) + cs_row_db 3 at 150 (60 + 117 + 300 = 477) + calf_db 2 at 60 (246) = 2,277 s.
  test('at 41 min the plan is feasible: needsDecision at 38.0 / 37.9 / 38.0 min (6.16\'s 31.9 / 32.0 / 31.9 at 35, plus 6, recomputed under D-091; B as P8-F01 times its dead bug)', () => {
    const { plan } = generate({ ...tight, cap: 41 });
    assert.equal(plan.status, 'needsDecision');
    assert.deepEqual(plan.sessions.map((s) => s.estimatedSec), [2277, 2271, 2277], 'by hand above');
    assert.deepEqual(plan.sessions.map((s) => minutes(s.estimatedSec)), [38.0, 37.9, 38.0]);
  });

  test('a drop never leaves a major muscle at zero (COUNT_REDUCED instead of a zeroed muscle)', () => {
    for (const cap of [36, 41]) {
      const { plan } = generate({ ...tight, cap });
      for (const m of MAJORS) assert.ok(weeklyOf(plan, m).sets > 0, `cap ${cap}: ${m}`);
    }
  });

  test('fewer main-lift sets come first: MAIN_SETS_REDUCED appears exactly when a strength main lift is below sets.main', () => {
    const { plan } = generate({ level: 'intermediate', goals: ['strength'], days: 3, planType: 'full_body', cap: 30, supersets: 'no' });
    const mains = exercisesOf(plan).filter((x) => x.scheme === 'top_backoff' && ['squat_bb', 'deadlift_bb', 'bench_bb', 'ohp_bb'].includes(x.entryId));
    const reduced = mains.some((x) => workingSetsOf(x) < 4);
    assert.equal(findingsOf(plan, 'MAIN_SETS_REDUCED').length > 0, reduced);
    for (const x of mains) assert.ok(workingSetsOf(x) >= 2, `${x.entryId}: never below 2`);
  });
});

// Stage 6 p7-local-only: a restructure lays the plan out again with every continuing exercise pinned to its session
// (GeneratorApi `pinned`, passed as `overrides.pin`). A check-in that shortened the cap found no layout within it,
// because fit-the-minimum never dropped a pinned exercise. The cap is a hard constraint and a pin a stated or
// continuing preference (BRIEF §1 ranks 2 and 3; §6 "the time cap wins unless the user decides otherwise"), so the last
// rung before CAP_TOO_SHORT drops a pinned exercise outside the anchors, as a decision; the anchors and the
// must-includes (generator.md 6.7's rows rely on must-includes the ladder cannot drop) stay. Persona 1 with supersets declined
// is laid out at 56 minutes, then pinned in place: A holds rdl_bb, hack_squat, chest_press_m, cs_row_db (anchors) and
// face_pull, cable_crunch; B rdl_db, leg_press, ohp_db, lat_pulldown and calf_machine, dead_bug; C the four anchors of A
// and calf_db, lat_raise_cable. The Stage 7 final round moved the layout from 60 minutes: there the plan now gives the
// biceps floor a curl beyond the beginner's count and B a lateral raise (R-06-009), and the scenario is about the pins
// of the six-exercise layout, which 56 minutes keeps.
describe('fit the minimum drops a pinned exercise outside the anchors before CAP_TOO_SHORT (generator.md 2.9 step 2; Stage 6 p7-local-only)', () => {
  const base = { level: 'beginner', goals: ['mass'], days: 3, planType: 'full_body', supersets: 'no' };
  const full = generate({ ...base, cap: 56 }).plan;
  const pin = full.sessions.flatMap((s) => s.exercises.map((x) => ({ session: s.key, entryId: x.entryId })));
  const pinned = (key) => pin.filter((p) => p.session === key).map((p) => p.entryId).sort();
  const ids = (plan, key) => sessionOf(plan, key).exercises.map((x) => x.entryId).sort();
  const anchors = (plan, key) => sessionOf(plan, key).exercises.filter((x) => x.slot.type === 'anchor').map((x) => x.entryId).sort();
  const reduced = (plan) => findingsOf(plan, 'COUNT_REDUCED').map((f) => [scopeOf(f).session, f.severity, paramOf(f, 'pinned') ?? null]);
  const without = (list, ...gone) => list.filter((id) => !gone.includes(id));

  test('the pins as laid out at 56 minutes', () => {
    assert.deepEqual(['A', 'B', 'C'].map(pinned), [
      ['cable_crunch', 'chest_press_m', 'cs_row_db', 'face_pull', 'hack_squat', 'rdl_bb'],
      ['calf_machine', 'dead_bug', 'lat_pulldown', 'leg_press', 'ohp_db', 'rdl_db'],
      ['calf_db', 'chest_press_m', 'cs_row_db', 'hack_squat', 'lat_raise_cable', 'rdl_bb'],
    ]);
  });

  // Stage 6 P8-F01 times B's pinned dead bug at the middle of its shown 10-30, so the scenario that ran at 42 minutes
  // runs at 43 (at 42, B also drops its calf raise), and its cap +5 option is 48.
  test('at 43 minutes C drops its pinned cable lateral raise (the largest saving) as a COUNT_REDUCED decision naming it, where it was CAP_TOO_SHORT; A and B keep every pin and every session fits', () => {
    const { plan } = generate({ ...base, cap: 43, overrides: { pin } });
    assert.notEqual(plan.status, 'infeasible');
    assert.equal(findingsOf(plan, 'CAP_TOO_SHORT').length, 0);
    for (const s of plan.sessions) assert.ok(s.estimatedSec <= plan.budget.budgetSec, `${s.key}: ${s.estimatedSec} within ${plan.budget.budgetSec}`);
    assert.deepEqual(reduced(plan), [['C', 'decision', ['lat_raise_cable']]]);
    assert.deepEqual(['A', 'B', 'C'].map((k) => ids(plan, k)), [pinned('A'), pinned('B'), without(pinned('C'), 'lat_raise_cable')]);
    for (const k of ['A', 'B', 'C']) assert.deepEqual(anchors(plan, k), anchors(full, k), `${k}: every anchor stays`);
    assert.ok((plan.options ?? []).some((o) => o.change?.sessionCapMin === 48), 'the cap options are priced');
  });

  test('at 48 minutes (the cap +5 option) every pin stays and nothing is dropped', () => {
    const { plan } = generate({ ...base, cap: 48, overrides: { pin } });
    assert.deepEqual(reduced(plan), []);
    assert.deepEqual(['A', 'B', 'C'].map((k) => ids(plan, k)), ['A', 'B', 'C'].map(pinned));
  });

  test('a loved pin goes last: with the cable lateral raise loved, C drops the dumbbell calf raise (calves stay trained in B)', () => {
    const { plan } = generate({ ...base, cap: 43, overrides: { pin }, loved: ['lat_raise_cable'] });
    assert.deepEqual(reduced(plan), [['C', 'decision', ['calf_db']]]);
    assert.deepEqual(ids(plan, 'C'), without(pinned('C'), 'calf_db'));
    assert.ok(weeklyOf(plan, 'calves').sets > 0);
  });

  // D-091 changed A's drops (its two pins before): with the anchors linear at 8 fixed reps, A at the low rests holds
  // 660 + rdl_bb 2 (318) + hack_squat 2 (288) + chest_press_m 2 (288) + cs_row_db 2 (258) + lat_raise_cable 2 at 60 (60 +
  // 242 + 60 = 362) + cable_crunch 2 at 60 (60 + 105 + 60 = 225) = 2,399 s within the 2,400 s budget once its pinned face
  // pull (2 at 60: 246 s, the larger saving of its two pins) goes.
  test('a must-include is never dropped: with the cable lateral raise a must-include (placed in A), A drops its pinned face pull and keeps it, and C drops its own pinned copy as without it', () => {
    const { plan } = generate({ ...base, cap: 43, overrides: { pin }, mustInclude: ['lat_raise_cable'] });
    assert.deepEqual(reduced(plan), [['A', 'decision', ['face_pull']], ['C', 'decision', ['lat_raise_cable']]]);
    assert.deepEqual(ids(plan, 'A'), [...without(pinned('A'), 'face_pull'), 'lat_raise_cable'].sort());
    assert.ok(sessionOf(plan, 'A').estimatedSec <= plan.budget.budgetSec);
    assert.deepEqual(ids(plan, 'C'), without(pinned('C'), 'lat_raise_cable'));
    assert.equal(findingsOf(plan, 'MUST_INCLUDE_NO_SLOT').length, 0);
  });

  // At 40 minutes (38 before Stage 6 P8-F01 timed the dead bug at its shown range, 39 before D-091). Under D-091 the
  // plan at 39 minutes is laid out in time mode 0 (default rests), where C, which holds the only abs exercise and, with
  // A restored, may drop its calf raise, still needs 660 + rdl_bb 348 + hack_squat 318 +
  // chest_press_m 318 + cs_row_db 288 + dead_bug 270 = 2,202 s at default rests, over 39 minutes' 2,160, so C is short
  // too; at 40 minutes (2,220 s) C fits on that and A alone is short: its anchors and the must-include are 2,309 s even
  // without its calf raise.
  test('a session that holds its anchors and a must-include past the cap stays CAP_TOO_SHORT with it, restored to its structure (40 minutes, no pins)', () => {
    const { plan } = generate({ ...base, cap: 40, mustInclude: ['lat_raise_cable'] });
    assert.deepEqual(findingsOf(plan, 'CAP_TOO_SHORT').map((f) => scopeOf(f).session), ['A']);
    assert.ok(ids(plan, 'A').includes('lat_raise_cable'));
    assert.equal(findingsWith(plan, 'COUNT_REDUCED', { session: 'A' }).length, 0);
  });

  test('the anchors never go: at 36 minutes B is still CAP_TOO_SHORT and restored with its pins, while A and C fit on their anchors alone', () => {
    const { plan } = generate({ ...base, cap: 36, overrides: { pin } });
    assert.equal(plan.status, 'infeasible');
    assert.deepEqual(findingsOf(plan, 'CAP_TOO_SHORT').map((f) => scopeOf(f).session), ['B']);
    assert.deepEqual(ids(plan, 'B'), pinned('B'), 'B is restored to its structure');
    assert.deepEqual(reduced(plan), [['A', 'decision', ['cable_crunch', 'face_pull']], ['C', 'decision', ['calf_db', 'lat_raise_cable']]]);
    for (const k of ['A', 'C']) assert.deepEqual(ids(plan, k), anchors(plan, k), `${k} holds its anchors alone`);
  });
});

describe('time modes and the relax pass (generator.md 2.9; test list item 32)', () => {
  test('supersets declined: no superset group anywhere, at any cap', () => {
    for (const cap of [30, 45, 60]) {
      for (const x of exercisesOf(generate({ ...P1, cap, supersets: 'no' }).plan)) assert.equal(x.supersetGroup, null, `cap ${cap} ${x.entryId}`);
    }
  });

  test('a cap with room to spare keeps straight sets at default rest: relax removes every pair and restores every rest', () => {
    for (const supersets of ['if_needed', 'preferred']) {
      const { plan } = generate({ ...P1, cap: 120, supersets });
      for (const x of exercisesOf(plan)) {
        assert.equal(x.supersetGroup, null, `${supersets} ${x.entryId}`);
        assert.equal(x.restSeconds, x.restDefault, `${supersets} ${x.entryId} rest`);
      }
      assert.equal(findingsOf(plan, 'SUPERSETS_USED').length, 0, supersets);
      assert.equal(findingsOf(plan, 'REST_SHORTENED').length, 0, supersets);
    }
  });

  test('supersets preferred tries mode 1 first: with equal scores it keeps mode 1, where if_needed keeps mode 0', () => {
    assert.equal(generate({ ...P1, cap: 120, supersets: 'preferred' }).plan.budget.timeMode, 1);
    assert.equal(generate({ ...P1, cap: 120, supersets: 'if_needed' }).plan.budget.timeMode, 0);
  });

  // D-092 (R-06-031) changed this test (it read "needs mode 2"): persona 1's in-order modes, straight sets, supersets in
  // exercise order and then their low rests, leave floors short, so the escalation runs, and its low-rest mode 4 (an
  // out-of-order pair only where no in-order pair takes the exercises) is the plan.
  // D-091 changed which rest the relax pass restores in A (the RDL's before): the hack squat's, 2 x 30 s, the larger
  // restoration, fit A's 2,880 s budget at 2,866 s, and the barbell RDL's 30 s more would not. R-06-009 (the Stage 7
  // final round: the biceps floor's curl beyond the count, 225 s, in A) changed it again: A holds 2,879.5 s at the low
  // rests (6.11), so neither restoration fits and both anchors keep their low 120 s.
  test('persona 1 needs the low rests at 45 min, in the escalation\'s mode 4: the shortened rests sit at the low end of each range (6.11)', () => {
    const { plan } = generate({ ...P1, supersets: 'if_needed' });
    assert.equal(plan.budget.timeMode, 4);
    const shortened = plan.sessions.flatMap((s) => s.exercises).filter((x) => x.supersetGroup === null && x.restSeconds < x.restDefault);
    assert.ok(shortened.length > 0, 'some straight-set rest is shortened');
    for (const x of shortened) assert.equal(x.restSeconds, x.restLow, `${x.key} ${x.entryId}`);
    const [rdl, hack] = sessionOf(plan, 'A').exercises;
    assert.deepEqual([rdl.entryId, rdl.restSeconds, rdl.restDefault], ['rdl_bb', 120, 150]);
    assert.deepEqual([hack.entryId, hack.restSeconds, hack.restDefault], ['hack_squat', 120, 150]);
    assert.equal(sessionOf(plan, 'A').estimatedSec, 2879.5);
  });

  test('the cap wins: no session over its budget unless the plan is infeasible', () => {
    for (const o of [
      { ...P1 },
      { ...P1, cap: 30 },
      { level: 'intermediate', goals: ['mass', 'strength'], days: 4, planType: 'upper_lower', cap: 45 },
      { level: 'advanced', goals: ['mass'], days: 6, planType: 'push_pull_legs', cap: 40, supersets: 'no' },
    ]) {
      const { plan } = generate(o);
      if (plan.status === 'infeasible') continue;
      for (const s of plan.sessions) assert.ok(s.estimatedSec <= plan.budget.budgetSec, `${JSON.stringify(o)} ${s.key}: ${s.estimatedSec}`);
    }
  });
});

// Stage 6 P7-05: biceps below their floor could not open a direct exercise because their only candidates, the rows,
// were refused for another muscle's ceiling (upper back), and the plan's later free slot went to an exercise for another
// muscle. Open is now gated only by its admission test, which reads every muscle and side the new exercise touches.
describe('Open is gated by the admission test alone (generator.md 2.9 step 3; Stage 6 P7-05)', () => {
  // Toy majors upper back, rear delts and biceps; one upper session (custom kind U) whose pull anchor is the
  // chest-supported row (upper back / lats, rear delts, biceps) and whose neglected rear-delt slot takes the face pull
  // (rear delts / upper back); beginner band 2-3: floor 2 sets (4 half-sets), ceiling 3 sets (6). At 2 sets each: upper
  // back 4 + 2 = 6 and rear delts 4 + 2 = 6, both at their ceiling; biceps 2 half-sets (the row's indirect sets), below
  // the floor. A third row set would pass both ceilings (refused for ceiling); the dumbbell curl at 2 sets adds 4
  // half-sets of biceps only: 6, its ceiling, so the admission test passes.
  const backs = taxonomyWithMajors(['upper_back', 'rear_delts', 'biceps']);
  const upper = { level: 'beginner', goals: ['mass'], days: 1, planType: 'custom', customSessions: [{ kind: 'U' }], cap: 60, supersets: 'no', optOuts: ['hamstrings', 'calves', 'trunk'] };
  const db = () => makeDb(FIXTURE_ENTRIES.filter((e) => ['cs_row_db', 'face_pull', 'curl_db'].includes(e.id)));

  test('a muscle whose candidates are refused by other muscles\' ceilings opens a direct exercise in a free slot', () => {
    const plan = generate(upper, { db: db(), rules: beginnerBand([2, 3]), taxonomy: backs }).plan;
    assert.deepEqual(sessionOf(plan, 'A').exercises.map((x) => [x.entryId, x.slot.type, workingSetsOf(x)]), [
      ['cs_row_db', 'anchor', 2],
      ['face_pull', 'rotation', 2],
      ['curl_db', 'volume', 2],
    ]);
    assert.deepEqual(['upper_back', 'rear_delts', 'biceps'].map((m) => weeklyOf(plan, m).sets), [3, 3, 3]);
    assert.equal(findingsWith(plan, 'VOLUME_BELOW_FLOOR', { muscle: 'biceps' }).length, 0);
  });

  test('the admission test still refuses the new exercise at its own muscle\'s ceiling: band 2-2 leaves biceps short, cause ceiling', () => {
    // Ceiling 2 sets (4 half-sets): the curl would put biceps at 2 + 4 = 6 > 4.
    const plan = generate(upper, { db: db(), rules: beginnerBand([2, 2]), taxonomy: backs }).plan;
    assert.equal(sessionOf(plan, 'A').exercises.some((x) => x.entryId === 'curl_db'), false);
    assert.equal(paramOf(findingsWith(plan, 'VOLUME_BELOW_FLOOR', { muscle: 'biceps' })[0], 'cause'), 'ceiling');
  });
});

// Stage 6 P7-05: the option of one more exercise, offered for biceps below their floor, reached the floor through half
// credits of rows past their own muscles' targets. Grow tries a muscle's direct exercises, then the exercises that
// train it indirectly while one of their own banded primaries is below its target, then Open, and only then an
// exercise whose own muscles are all at their targets (generator.md 2.9 step 3 as amended).
describe('an exercise grows for a muscle it trains indirectly past its own muscles\' targets only after Open (generator.md 2.9 step 3; Stage 6 P7-05)', () => {
  // Toy majors upper back and biceps; one upper session (custom kind U) whose pull anchor is the chest-supported row
  // (upper back primary, biceps secondary); the beginner band 2-6; the dumbbell curl in the pool; time to spare.
  const majors = taxonomyWithMajors(['upper_back', 'biceps']);
  const db = () => makeDb(FIXTURE_ENTRIES.filter((e) => ['cs_row_db', 'curl_db'].includes(e.id)));
  const upper = (goals) => ({ level: 'beginner', goals, days: 1, planType: 'custom', customSessions: [{ kind: 'U' }], cap: 60, supersets: 'no', optOuts: ['rear_delts', 'hamstrings', 'calves', 'trunk'] });
  const rows = (plan) => sessionOf(plan, 'A').exercises.map((x) => [x.entryId, x.slot.type, workingSetsOf(x)]);

  test('the row at its own muscle\'s target does not grow for biceps\' half credit while a curl can open: strength (targets at the floor of 2)', () => {
    // Upper back 2 sets = its target; biceps 1 (the row's 2 indirect sets) below their floor of 2. Growing the row would
    // take upper back to 4 sets, twice its target, for 2 half sets of biceps; the curl at 2 sets gives biceps 3.
    const plan = generate(upper(['strength']), { db: db(), rules: beginnerBand([2, 6]), taxonomy: majors }).plan;
    assert.deepEqual(rows(plan), [['cs_row_db', 'anchor', 2], ['curl_db', 'volume', 2]]);
    assert.deepEqual(['upper_back', 'biceps'].map((m) => weeklyOf(plan, m).sets), [2, 3]);
    assert.equal(findingsOf(plan, 'VOLUME_BELOW_FLOOR').length, 0);
  });

  test('a row whose own muscle still wants sets grows first, serving both: mass (upper back\'s target 4)', () => {
    const plan = generate(upper(['mass']), { db: db(), rules: beginnerBand([2, 6]), taxonomy: majors }).plan;
    assert.deepEqual(rows(plan), [['cs_row_db', 'anchor', 4], ['curl_db', 'volume', 2]]);
    assert.deepEqual(['upper_back', 'biceps'].map((m) => weeklyOf(plan, m).sets), [4, 4]);
  });
});

// Stage 6 P4-05: a stated preference (an exercise the user loves, BRIEF §1 rank 3, §7 question 10) outranks the time a
// drop saves and the relative deficit among slots of the same standing.
describe('a loved exercise wins a rotating or free slot among slots of the same standing (generator.md 2.9 steps 2 and 4; Stage 6 P4-05)', () => {
  test('fit the minimum drops the slot nobody chose: at 43 minutes C keeps the loved cable lateral raise and drops its calf raise (calves stay trained in B)', () => {
    // Persona 1, supersets declined: C holds two coverage rotation slots, the dumbbell calf raise and the cable lateral
    // raise, and must drop one. By time saved it drops the lateral raise; loved, the lateral raise stays. At 43 minutes
    // (42 before Stage 6 P8-F01 timed B's dead bug at its shown 10-30; at 42 B now drops a slot too).
    const base = { level: 'beginner', goals: ['mass'], days: 3, planType: 'full_body', cap: 43, supersets: 'no' };
    const rotation = (plan) => sessionOf(plan, 'C').exercises.filter((x) => x.slot.type === 'rotation').map((x) => x.entryId);
    const plain = generate(base).plan;
    assert.deepEqual(rotation(plain), ['calf_db']);
    const loved = generate({ ...base, loved: ['lat_raise_cable'] }).plan;
    assert.deepEqual(rotation(loved), ['lat_raise_cable']);
    for (const plan of [plain, loved]) assert.deepEqual(findingsOf(plan, 'COUNT_REDUCED').map((f) => scopeOf(f).session), ['C']);
    assert.ok(weeklyOf(loved, 'calves').sets > 0, 'the calf raise in B keeps calves trained');
    assert.equal(findingsOf(loved, 'LOVED_NOT_USED').length, 0);
  });

  test('the agreed-count top-up gives a free slot first to a muscle the selection key fills with a loved exercise: A\'s eighth is the loved leg extension, else the hip thrust', () => {
    const base = { level: 'beginner', goals: ['mass'], days: 3, planType: 'full_body', cap: 120, count: 8 };
    const topped = (plan) => sessionOf(plan, 'A').exercises.filter((x) => x.slot.type === 'count').map((x) => x.entryId);
    assert.deepEqual(topped(generate(base).plan), ['hip_thrust_bb']);
    const loved = generate({ ...base, loved: ['leg_ext'] }).plan;
    assert.deepEqual(topped(loved), ['leg_ext']);
    assert.equal(findingsOf(loved, 'LOVED_NOT_USED').length, 0);
  });
});

// Stage 6 P3-10: a conventional deadlift grew to 5 sets during a cut while lower-fatigue exercises could have taken the
// volume. An entry of high fatigue is held at the plan's main-lift set count (sets.main, less the conservative delta)
// and grows past it only as the last resort to reach a floor (generator.md 2.9 Grow, guard sets).
describe('a high-fatigue entry is held at sets.main except to reach a floor (generator.md 2.9; Stage 6 P3-10)', () => {
  const high = (plan) => plan.sessions.flatMap((s) => s.exercises.filter((x) => entryOf(x.entryId).fatigue === 'high').map((x) => [s.key, x.entryId, workingSetsOf(x)]));

  test('targets never take it past sets.main: an advanced lifter\'s barbell RDL and deadlift stay at 4 with time to spare', () => {
    const { plan } = generate({ level: 'advanced', goals: ['mass'], days: 3, planType: 'full_body', cap: 120 });
    assert.deepEqual(high(plan), [['A', 'rdl_bb', 4], ['C', 'deadlift_bb', 4]]);
    const ham = weeklyOf(plan, 'hamstrings');
    assert.ok(ham.sets >= ham.floor, `hamstrings ${ham.sets} at or above the floor`);
  });

  test('a floor nothing else can reach takes the last resort: two full sessions of 8 exercises at 5 sets give the RDL a fifth set for the hamstring floor', () => {
    // Intermediate, two full-body days, 120 min: every session holds its 8 exercises ("you decide"), every other
    // hamstring exercise is at sets.max, so the only set left for the hamstring floor of 10 is the barbell RDL's fifth.
    const { plan } = generate({ level: 'intermediate', goals: ['mass'], days: 2, planType: 'full_body', cap: 120 });
    assert.deepEqual(high(plan), [['A', 'rdl_bb', 5]]);
    assert.equal(weeklyOf(plan, 'hamstrings').sets, 10);
    assert.equal(findingsWith(plan, 'VOLUME_BELOW_FLOOR', { muscle: 'hamstrings' }).length, 0);
  });

  test('a beginner\'s or a conservative lifter\'s main-lift count holds it lower (sets.main 3; 4 less 1 for a conservative reason other than returning, here a physical job)', () => {
    for (const o of [
      { level: 'beginner', goals: ['mass'], days: 3, planType: 'full_body', cap: 90 },
      { level: 'intermediate', goals: ['mass'], days: 3, planType: 'full_body', cap: 90, lifestyle: { physicalJob: true } },
    ]) {
      const { plan } = generate(o);
      const held = high(plan);
      assert.ok(held.length > 0, `${JSON.stringify(o)}: a high-fatigue entry is planned`);
      for (const [session, id, sets] of held) assert.ok(sets <= 3, `${JSON.stringify(o)} ${session} ${id}: ${sets} sets`);
    }
  });
});

// Stage 6 P2-02: the bench focus's assistance muscle, the triceps, ended below its floor while trunk and rear-delt work
// took the upper days' time. A performance focus's assistance muscles now fill right after the focus muscles: their
// floors first at L0, their targets with the focus's at L1; the shortfall a cap forces lands outside the focus.
describe('a performance focus\'s assistance muscles fill right after the focus muscles (generator.md 2.1, 2.9; DESIGN.md 8.7; Stage 6 P2-02)', () => {
  const P2 = { level: 'intermediate', goals: ['mass', 'strength'], focus: { kind: 'performance', entryId: 'bench_bb' }, injuries: [{ region: 'shoulder', severity: 'moderate', tags: ['overhead_press'] }], days: 4, planType: 'balanced', cap: 75, warmupSets: true };

  test('at every cap from 50 to 65 minutes the triceps (the bench\'s assistance) reach their floor of 10; the floors the cap cannot hold are other muscles\'', () => {
    for (const cap of [50, 55, 60, 65]) {
      const { plan } = generate({ ...P2, cap });
      const triceps = weeklyOf(plan, 'triceps');
      assert.equal(triceps.class, 'assist');
      assert.ok(triceps.sets >= triceps.floor, `cap ${cap}: triceps ${triceps.sets} of a floor ${triceps.floor}`);
      const short = findingsOf(plan, 'VOLUME_BELOW_FLOOR').map((f) => scopeOf(f).muscle);
      assert.ok(short.length > 0 && !short.includes('triceps') && !short.includes('chest'), `cap ${cap}: ${short}`);
    }
  });

  test('a volume finding on a focus or assistance muscle names its link to the focus (class, the lift\'s entry); others do not', () => {
    const { plan } = generate({ ...P2, cap: 55 });
    const volume = plan.findings.filter((f) => f.code === 'VOLUME_BELOW_FLOOR' || f.code === 'VOLUME_BELOW_TARGET');
    assert.ok(volume.some((f) => scopeOf(f).muscle === 'chest' || scopeOf(f).muscle === 'triceps'), 'a focus or assistance muscle is short of its target');
    for (const f of volume) {
      const cls = weeklyOf(plan, scopeOf(f).muscle).class;
      if (cls === 'focus' || cls === 'assist') assert.deepEqual([f.params.class, f.params.focusEntryId], [cls, 'bench_bb'], scopeOf(f).muscle);
      else assert.deepEqual([f.params.class, f.params.focusEntryId], [undefined, undefined], scopeOf(f).muscle);
    }
  });
});

// Stage 6 P8-F02 (generator.md 2.9 step 3, allocate.mjs `reclaim`): before a floor shortfall is labelled time, the
// sets that muscles above their floors hold in the same session are moved to it, never below a floor, and only when
// the moves bring the muscle to its floor. Intermediate, upper/lower 4 days, 55 minutes: the water-filling left rear
// delts at 9.5 of a floor of 10 "for time" in upper day A, where the cable crunch held 5 sets of abs (14 of a floor of
// 10); the crunch now gives two sets and the rear fly takes a third.
describe('floors before surpluses: sets move to a muscle below its floor from muscles above theirs in its session (Stage 6 P8-F02)', () => {
  const UL = { level: 'intermediate', goals: ['mass'], days: 4, planType: 'upper_lower', cap: 55, supersets: 'if_needed' };

  test('rear delts reach their floor in A with the crunch\'s sets; abs, which gave them, stay at or above their floor; the time stays within the budget', () => {
    const plan = generate(UL).plan;
    assert.equal(findingsWith(plan, 'VOLUME_BELOW_FLOOR', { muscle: 'rear_delts' }).length, 0, 'no rear-delt floor decision');
    assert.ok(weeklyOf(plan, 'rear_delts').sets >= weeklyOf(plan, 'rear_delts').floor);
    assert.ok(weeklyOf(plan, 'abs').sets >= weeklyOf(plan, 'abs').floor, 'abs keep their floor');
    const a = sessionOf(plan, 'A');
    assert.deepEqual(['rear_fly_db', 'cable_crunch'].map((id) => workingSetsOf(a.exercises.find((x) => x.entryId === id))), [3, 3]);
    for (const s of plan.sessions) assert.ok(s.estimatedSec <= plan.budget.budgetSec, s.key);
  });

  test('a muscle the moves cannot bring to its floor keeps its sets and the cause time: nothing is taken to narrow a shortfall', () => {
    const plan = generate(UL).plan;
    for (const m of ['side_delts', 'triceps', 'biceps']) {
      const f = findingsWith(plan, 'VOLUME_BELOW_FLOOR', { muscle: m });
      assert.equal(f.length, 1, m);
      assert.equal(paramOf(f[0], 'cause'), 'time', m);
    }
    // Every muscle that is not below its floor stays at or above it: a move never takes a set below a floor.
    for (const m of MAJORS) {
      const w = weeklyOf(plan, m);
      if (findingsWith(plan, 'VOLUME_BELOW_FLOOR', { muscle: m }).length === 0 && typeof w.floor === 'number') assert.ok(w.sets >= w.floor, m);
    }
  });
});

// Stage 6 p3 N8 (generate.mjs `restructureMode`, allocate.mjs `runMode`, `fits`, `relax`): the generator modes a
// recalculation asks for when sessions run long. `holdVolume` adds no set and no exercise beyond the structure and the
// pinned set counts and keeps every superset, so the time it frees is margin; `pace` fits every session within the
// cap's budget divided by the lifter's logged pace.
describe('restructure modes: hold the volume, fit the logged pace (Stage 6 p3 N8)', () => {
  const UL = { level: 'intermediate', goals: ['mass'], days: 4, planType: 'upper_lower', cap: 55, supersets: 'preferred' };
  const total = (plan) => plan.sessions.reduce((t, s) => t + s.exercises.reduce((u, x) => u + workingSetsOf(x), 0), 0);

  test('holdVolume: every exercise keeps its initial sets (sets.min 2), nothing is opened, the pairs stay, and every session is shorter', () => {
    const free = generate(UL).plan;
    const held = generate(UL, { input: { restructure: { holdVolume: true } } }).plan;
    for (const x of exercisesOf(held)) assert.equal(workingSetsOf(x), 2, x.key);
    assert.ok(exercisesOf(held).every((x) => ['anchor', 'rotation', 'pinned'].includes(x.slot.type)), 'no volume, count or focus slot is opened');
    assert.ok(total(held) < total(free));
    held.sessions.forEach((s, i) => assert.ok(s.estimatedSec < free.sessions[i].estimatedSec, s.key));
    assert.ok(held.sessions.every((s) => s.exercises.some((x) => x.supersetGroup !== null)), 'the relax pass keeps every pair the mode made');
  });

  test('holdVolume keeps the set counts the caller pins (overrides.setsDelta), the plan\'s current sets', () => {
    const held = generate({ ...UL, overrides: { setsDelta: [{ session: 'A', entryId: 'incline_db', sets: 5 }, { session: 'B', entryId: 'bss_db', sets: 4 }] } }, { input: { restructure: { holdVolume: true } } }).plan;
    assert.equal(workingSetsOf(sessionOf(held, 'A').exercises.find((x) => x.entryId === 'incline_db')), 5);
    assert.equal(workingSetsOf(sessionOf(held, 'B').exercises.find((x) => x.entryId === 'bss_db')), 4);
  });

  test('pace 1.4: every session fits the budget divided by 1.4, or says PACE_NOT_MET while it fits the cap\'s own budget', () => {
    const plan = generate(UL, { input: { restructure: { pace: 1.4 } } }).plan;
    for (const s of plan.sessions) {
      const notMet = findingsWith(plan, 'PACE_NOT_MET', { session: s.key }).length > 0;
      assert.ok(notMet || s.estimatedSec <= plan.budget.budgetSec / 1.4, `${s.key}: ${s.estimatedSec} within ${plan.budget.budgetSec / 1.4}`);
      assert.ok(s.estimatedSec <= plan.budget.budgetSec, s.key);
    }
    assert.ok(plan.sessions.every((s, i) => s.estimatedSec < generate(UL).plan.sessions[i].estimatedSec));
  });

  test('a pace no fewer exercises can meet: the session keeps the cap\'s budget with its drops and says PACE_NOT_MET; at pace 1 nothing changes', () => {
    const plan = generate({ ...UL, cap: 35 }, { input: { restructure: { pace: 3 } } }).plan;
    const notMet = findingsOf(plan, 'PACE_NOT_MET');
    assert.ok(notMet.length > 0);
    for (const f of notMet) {
      assert.equal(f.severity, 'tradeoff');
      assert.equal(paramOf(f, 'pace'), 3);
    }
    assert.notEqual(plan.status, 'infeasible');
    assert.equal(canonical(generate(UL, { input: { restructure: { pace: 1 } } }).plan.sessions), canonical(generate(UL).plan.sessions));
  });

  test('a malformed mode is INPUT_INVALID', () => {
    for (const restructure of [{ pace: 0.9 }, { pace: Number.NaN }, { holdVolume: 'yes' }, 'hold']) {
      expectInputInvalid(() => generate(UL, { input: { restructure } }), JSON.stringify(restructure));
    }
  });
});
