// The selection key (generator.md 2.5, 6.4, test list items 4, 28 and 42; DESIGN.md 4.11 selectionKey; REQUIREMENTS
// R-05-053 to R-05-057, R-06-102, R-07-059, R-07-060). Each case is read through generatePlan: the entry an anchor
// takes, its `alternatives` (up to three runners-up), its `because` and the info findings. Practicality components (2b,
// 12a to 12f) are isolated with a copy of one fixture entry that differs from it in exactly one field.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { entriesWith, entryOf, findingsOf, generate, makeDb, sessionOf } from './generator-harness.test.mjs';

const anchor = (plan, key, slot) => sessionOf(plan, key).exercises.find((x) => x.slot?.anchor === slot);
const P1 = { level: 'beginner', goals: ['mass'], days: 3, planType: 'full_body', cap: 45 };
const ONE_DAY = { level: 'intermediate', goals: ['mass'], days: 1, planType: 'full_body', cap: 90 };
const SHOULDER = [{ region: 'shoulder', severity: 'moderate', tags: ['overhead_press'] }];

/** A db with `copyOf`'s entry duplicated under `id` (a fresh template id) with `edit(copy)` applied. */
function dbWithCopy(copyOf, id, templateId, edit = () => {}) {
  return makeDb(
    entriesWith((entries, byId) => {
      const copy = structuredClone(byId(copyOf));
      copy.id = id;
      copy.name = `${copy.name} Copy`;
      copy.hevy.templateId = templateId;
      copy.hevy.title = `${copy.hevy.title} Copy`;
      edit(copy);
      entries.push(copy);
    }),
  );
}

describe('generator.md 6.4: selection keys, read through the anchors they choose', () => {
  test('beginner, A\'s knee anchor: hack squat, then leg press, goblet squat, barbell squat as alternatives', () => {
    const a = anchor(generate(P1).plan, 'A', 'knee');
    assert.equal(a.entryId, 'hack_squat');
    assert.deepEqual(a.alternatives, ['leg_press', 'goblet_squat', 'squat_bb']);
  });

  test('hack squat and leg press tie on every component but the id: renaming the hack squat past "leg_press" flips the choice', () => {
    const db = dbWithCopy('hack_squat', 'zz_hack_squat', 'TESTHACK');
    const plan = generate({ ...P1, mustExclude: ['hack_squat'] }, { db }).plan;
    assert.equal(anchor(plan, 'A', 'knee').entryId, 'leg_press');
    assert.deepEqual(anchor(plan, 'A', 'knee').alternatives.slice(0, 1), ['zz_hack_squat']);
  });

  test('beginner hip anchors rotate A, B, A: B takes the dumbbell RDL on variety, C reuses the barbell RDL (two variants in use)', () => {
    const plan = generate(P1).plan;
    assert.deepEqual(['A', 'B', 'C'].map((k) => anchor(plan, k, 'hip').entryId), ['rdl_bb', 'rdl_db', 'rdl_bb']);
    assert.deepEqual(['A', 'B', 'C'].map((k) => anchor(plan, k, 'knee').entryId), ['hack_squat', 'leg_press', 'hack_squat']);
  });

  test('intermediate, moderate shoulder, loves the barbell bench: the incline dumbbell press wins, the bench ranks last; LOVED_NOT_USED', () => {
    const plan = generate({ ...ONE_DAY, injuries: SHOULDER, loved: ['bench_bb'] }).plan;
    const push = anchor(plan, 'A', 'push');
    assert.equal(push.entryId, 'incline_db');
    assert.deepEqual(push.alternatives, ['bench_db', 'chest_press_m', 'push_up']);
    const loved = findingsOf(plan, 'LOVED_NOT_USED');
    assert.equal(loved.length, 1);
    assert.equal(loved[0].severity, 'info');
    assert.match(JSON.stringify(loved[0]), /bench_bb/);
  });

  test('intermediate, moderate knee (deep knee flexion), dislikes the reverse lunge: it is the only safe knee lift, so it is used with DISLIKED_USED', () => {
    const plan = generate({ ...ONE_DAY, injuries: [{ region: 'knee', severity: 'moderate', tags: ['deep_knee_flexion'] }], disliked: ['reverse_lunge_db'] }).plan;
    assert.equal(anchor(plan, 'A', 'knee').entryId, 'reverse_lunge_db');
    const disliked = findingsOf(plan, 'DISLIKED_USED');
    assert.equal(disliked.length, 1);
    assert.equal(disliked[0].severity, 'info');
    assert.match(JSON.stringify(disliked[0]), /reverse_lunge_db/);
  });
});

describe('preferences after safety (test list item 4; R-07-059, R-07-060)', () => {
  test('a disliked entry loses to an otherwise equal one, and nothing is reported when it is not used', () => {
    const plan = generate({ ...P1, disliked: ['hack_squat'] }).plan;
    assert.equal(anchor(plan, 'A', 'knee').entryId, 'leg_press');
    assert.equal(plan.sessions.flatMap((s) => s.exercises).some((x) => x.entryId === 'hack_squat'), false);
    assert.equal(findingsOf(plan, 'DISLIKED_USED').length, 0);
  });

  test('a loved entry wins over an otherwise equal one', () => {
    const plan = generate({ ...P1, loved: ['leg_press'] }).plan;
    assert.equal(anchor(plan, 'A', 'knee').entryId, 'leg_press');
    assert.equal(findingsOf(plan, 'LOVED_NOT_USED').length, 0);
  });

  test('loved never outranks joint stress at a reported area (safety before preference, §1)', () => {
    const plan = generate({ ...ONE_DAY, injuries: SHOULDER, loved: ['bench_bb', 'close_grip_bench'] }).plan;
    assert.notEqual(anchor(plan, 'A', 'push').entryId, 'bench_bb');
  });
});

describe('`because` names a component in which the choice beat its runner-up (generator.md 2.5)', () => {
  // An anchor takes its first available group (2.4 step 1) even when a loved entry of its second group ranks above
  // every candidate on component 5 (loved). The choice then beat that entry only by the slot's group order, never on
  // `loved`, so `because` must not name it (S4-10 review R09).
  test('intermediate, one day, loves the seated dumbbell press: A\'s push anchor stays horizontal and its because is not "loved"', () => {
    const push = anchor(generate({ ...ONE_DAY, loved: ['ohp_db'] }).plan, 'A', 'push');
    assert.notEqual(push.entryId, 'ohp_db', 'the first push session takes the horizontal group');
    assert.equal(entryOf(push.entryId).movementPattern, 'push_horizontal');
    assert.notEqual(push.because, 'loved');
  });

  test('beginner, loves the barbell hip thrust: the hip anchors stay hinges and their because is not "loved"', () => {
    const plan = generate({ ...P1, cap: 90, loved: ['hip_thrust_bb'] }).plan;
    for (const key of ['A', 'B', 'C']) {
      const hip = anchor(plan, key, 'hip');
      assert.ok(['rdl_bb', 'rdl_db'].includes(hip.entryId), `${key}: ${hip.entryId}`);
      assert.notEqual(hip.because, 'loved', key);
    }
  });

  test('without a loved entry the 4.2 example holds: the barbell RDL beat the dumbbell RDL on tier', () => {
    assert.equal(anchor(generate(P1).plan, 'A', 'hip').because, 'tier');
  });
});

describe('familiarity (components 9 and 11) from the history summary', () => {
  const history = { asOf: '2026-11-24', byEntry: { rdl_db: { sessions12w: 6, lastDate: '2026-11-20' } } };

  test('for a cautious (returning) lifter familiarity ranks before tier: the familiar dumbbell RDL wins', () => {
    const returning = { ...ONE_DAY, returning: true };
    assert.equal(anchor(generate(returning).plan, 'A', 'hip').entryId, 'rdl_bb', 'without history the tier decides');
    assert.equal(anchor(generate(returning, { history }).plan, 'A', 'hip').entryId, 'rdl_db');
  });

  test('for a lifter who is not conservative tier ranks before familiarity: the barbell RDL stays', () => {
    assert.equal(anchor(generate(ONE_DAY, { history }).plan, 'A', 'hip').entryId, 'rdl_bb');
  });
});

describe('§5 practicalities decide between candidates equal on components 1 to 12 (test list item 42)', () => {
  // Intermediate, one full-body day: the pull anchor is the chest-supported row (tier top). A copy whose id sorts first
  // must lose when one practicality is worse; a copy whose id sorts last must win when one is better.
  const pullOf = (db, extra = {}) => anchor(generate({ ...ONE_DAY, ...extra }, { db }).plan, 'A', 'pull').entryId;

  test('the unmodified copy ties on everything and loses on the id', () => {
    assert.equal(pullOf(dbWithCopy('cs_row_db', 'aa_row_copy', 'TESTROW1')), 'aa_row_copy');
    assert.equal(pullOf(dbWithCopy('cs_row_db', 'zz_row_copy', 'TESTROW2')), 'cs_row_db');
  });

  test('12a: more total joint stress ranks later', () => {
    assert.equal(pullOf(dbWithCopy('cs_row_db', 'aa_row_copy', 'TESTROW1', (e) => { e.joints.wrist = 1; })), 'cs_row_db');
  });

  test('12b: higher fatigue ranks later', () => {
    assert.equal(pullOf(dbWithCopy('cs_row_db', 'aa_row_copy', 'TESTROW1', (e) => { e.fatigue = 'medium'; })), 'cs_row_db');
  });

  test('12c: higher skill ranks later, for every lifter', () => {
    assert.equal(pullOf(dbWithCopy('cs_row_db', 'aa_row_copy', 'TESTROW1', (e) => { e.skill = 'moderate'; })), 'cs_row_db');
  });

  test('12d: lower stability ranks later', () => {
    assert.equal(pullOf(dbWithCopy('cs_row_db', 'aa_row_copy', 'TESTROW1', (e) => { e.stability = 'medium'; })), 'cs_row_db');
  });

  test('12e: a finer load step (machine rank 2 against dumbbell rank 3) ranks first', () => {
    assert.equal(pullOf(dbWithCopy('cs_row_db', 'zz_row_copy', 'TESTROW2', (e) => { e.equipment.loadClass = 'machine'; })), 'zz_row_copy');
  });

  test('12f: more adjustments rank first', () => {
    assert.equal(pullOf(dbWithCopy('cs_row_db', 'zz_row_copy', 'TESTROW2', (e) => { e.adjustments = ['grip']; })), 'zz_row_copy');
  });

  test('2b: with a reported injury an adjustable press outranks a fixed one, ahead of the dislike component', () => {
    const db = dbWithCopy('incline_db', 'zz_incline_copy', 'TESTINCL', (e) => { e.adjustments = ['grip', 'range']; });
    const withInjury = anchor(generate({ ...ONE_DAY, injuries: SHOULDER, disliked: ['zz_incline_copy'] }, { db }).plan, 'A', 'push');
    assert.equal(withInjury.entryId, 'zz_incline_copy');
    const without = anchor(generate({ ...ONE_DAY, disliked: ['zz_incline_copy'] }, { db }).plan, 'A', 'push');
    assert.equal(without.entryId, 'incline_db', 'without an injury the dislike (component 3) decides before 12f');
  });
});
