// The selection key (generator.md 2.5, 6.4, test list items 4, 28 and 42; DESIGN.md 4.11 selectionKey; REQUIREMENTS
// R-05-053 to R-05-057, R-06-102, R-07-059, R-07-060). Each case is read through generatePlan: the entry an anchor
// takes, its `alternatives` (up to three runners-up), its `because` and the info findings. Practicality components (2b,
// 12a to 12f) are isolated with a copy of one fixture entry that differs from it in exactly one field.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { noteSwapsFor } from '../../engine/plan/validate.mjs';
import { accepted, checkPlanInvariants, draftOf, entriesWith, entryOf, findingsOf, findingsWith, fn, generate, generateShipped, makeDb, oracleWeekly, scopeOf, sessionOf, shippedContext, weeklyOf, workingSetsOf } from './generator-harness.test.mjs';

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

// Stage 6 P3-09: under a knee report a machine chest press, push-ups and a hanging leg raise won their slots on
// adjustments alone, ahead of tier and the lifter's familiarity, though the knee feels none of them. Component 2b
// counts adjustments only for an entry that loads a reported region; one that loads none ranks with the most
// adjustable (minus the four adjustment kinds), and component 12f still breaks the last ties.
describe('2b counts adjustments only where the reported region is loaded (generator.md 2.5; R-05-057; Stage 6 P3-09)', () => {
  const KNEE = [{ region: 'knee', severity: 'moderate', tags: [] }];
  const key = fn('selectionKey');
  const injuryAdjustability = fn('injuryAdjustability');
  const knee = [{ region: 'knee', severity: 'moderate' }];

  test('the component: 0 without a report; minus the adjustments where the region is loaded; minus four where it is not', () => {
    const press = { ...entryOf('incline_db'), adjustments: ['grip', 'range'] };
    assert.equal(injuryAdjustability(press, []), 0);
    assert.equal(injuryAdjustability(press, knee), -4, 'the incline press does not load the knee (knee 0)');
    assert.equal(injuryAdjustability({ ...press, joints: { ...press.joints, knee: 1 } }, knee), -2, 'at knee 1 its two adjustments count');
    assert.equal(injuryAdjustability(press, [{ region: 'shoulder', severity: 'moderate' }]), -2, 'it loads the shoulder (1): its adjustments count');
    assert.equal(key(press, { family: 'push', groups: [['push_horizontal']] }, { rules: generate(ONE_DAY).rules, taxonomy: generate(ONE_DAY).taxonomy, injuries: knee, loved: new Set(), disliked: new Set(), fit: false, conservative: false, history: new Map(), usage: new Map(), beginner: false })[2], -4);
  });

  test('a knee report: a more adjustable press the knee does not feel never outranks the better-rated one on adjustments', () => {
    // The copy of the machine chest press (tier upper, id sorting first) gets three adjustments; the incline dumbbell
    // press (tier top) has none. Neither loads the knee, so both rank -4 on 2b and the tier decides, as without a report.
    const db = dbWithCopy('chest_press_m', 'aa_press_copy', 'TESTPRS1', (e) => { e.adjustments = ['grip', 'range', 'handle']; });
    for (const injuries of [KNEE, []]) {
      const push = anchor(generate({ ...ONE_DAY, injuries }, { db }).plan, 'A', 'push');
      assert.equal(push.entryId, 'incline_db', `injuries ${JSON.stringify(injuries)}`);
    }
  });

  test('an exercise that loads the sore region at 1 ranks after one that does not load it, unless it has every adjustment', () => {
    // A copy of the incline press at knee 1 whose id sorts first: with three adjustments it ranks -3 on 2b against the
    // -4 of every press the knee does not feel, so it falls behind all of them (none of the three runners-up); with all
    // four it ties on 2b, and the rest of the key decides: its knee adds 1 to its total joint stress (12a), so it is the
    // runner-up, beaten there.
    const three = dbWithCopy('incline_db', 'aa_incline_knee', 'TESTINC1', (e) => { e.joints.knee = 1; e.adjustments = ['grip', 'stance', 'range']; });
    const withThree = anchor(generate({ ...ONE_DAY, injuries: KNEE }, { db: three }).plan, 'A', 'push');
    assert.equal(withThree.entryId, 'incline_db');
    assert.ok(!withThree.alternatives.includes('aa_incline_knee'), JSON.stringify(withThree.alternatives));
    const noReport = anchor(generate(ONE_DAY, { db: three }).plan, 'A', 'push');
    assert.deepEqual([noReport.entryId, noReport.alternatives[0]], ['incline_db', 'aa_incline_knee'], 'without a report the copy is the runner-up');
    const four = dbWithCopy('incline_db', 'aa_incline_knee', 'TESTINC1', (e) => { e.joints.knee = 1; e.adjustments = ['grip', 'stance', 'range', 'handle']; });
    const withFour = anchor(generate({ ...ONE_DAY, injuries: KNEE }, { db: four }).plan, 'A', 'push');
    assert.deepEqual([withFour.entryId, withFour.alternatives[0], withFour.because], ['incline_db', 'aa_incline_knee', 'jointStress']);
  });
});

describe('noteSwapIds: every option the SWAP line names is no harsher than the entry (DESIGN.md 10.1, 6a "Swap reasons", 8.1 change 122, 16.4 #29 and #30)', () => {
  // Toy entries built in place: `joints` lists only the regions above 0 (an unlisted region is at 0), `swaps` gives
  // [entryId, reasons] pairs. Every candidate passes the pool and none is in the session unless a case says so.
  const swapIds = fn('noteSwapIds');
  const toy = (id, primary, joints, swaps = [], extra = {}) => ({ id, muscles: { primary, secondary: [], emphasis: [] }, joints, swaps: swaps.map(([entryId, reasons]) => ({ entryId, reasons })), ...extra });
  const dbOf = (...entries) => ({ entries: new Map(entries.map((e) => [e.id, e])) });
  const run = (entry, db, { alternatives = [], inPool = () => true, sessionEntryIds = [entry?.id] } = {}) =>
    swapIds(entry, { selfId: entry?.id ?? null, alternatives, sessionEntryIds, inPool, db });
  const SS = 'same_stimulus_other_equipment';
  const JF = 'joint_friendlier';

  test('option 1: a harsher same_stimulus_other_equipment swap is passed over for the next no-harsher one; option 2: the first no-harsher joint_friendlier swap', () => {
    const press = toy('press', ['front_delts'], { shoulder: 2 }, [['press_harsh', [SS]], ['press_machine', [SS]], ['press_elbow', [JF]], ['press_landmine', [JF]]]);
    const db = dbOf(
      press,
      toy('press_harsh', ['front_delts'], { shoulder: 3 }),
      toy('press_machine', ['front_delts'], { shoulder: 2 }),
      toy('press_elbow', ['front_delts'], { shoulder: 1, elbow: 1 }),
      toy('press_landmine', ['front_delts'], { shoulder: 1 }),
    );
    assert.deepEqual(run(press, db), ['press_machine', 'press_landmine'], 'shoulder 3 and elbow 1 are each above the press (shoulder 2, elbow 0)');
  });

  test('a joint_friendlier tag on a swap that trains another muscle never makes it an option; with no joint_friendlier option left, option 2 is the next no-harsher swap', () => {
    const press = toy('press', ['front_delts'], { shoulder: 2 }, [['raise', [JF]], ['press_machine', [SS]], ['press_cable', ['home_minimal']]]);
    const db = dbOf(press, toy('raise', ['side_delts'], { shoulder: 1 }), toy('press_machine', ['front_delts'], { shoulder: 1 }), toy('press_cable', ['front_delts'], { shoulder: 2 }));
    assert.deepEqual(run(press, db), ['press_machine', 'press_cable']);
  });

  test('a floor entry whose every swap loads a joint more names none (the bodyweight calf raise at ankle 1 against calf raises at ankle 2), and harsher alternatives never fill in', () => {
    const calf = toy('calf_bw', ['calves'], { ankle: 1 }, [['calf_seated', [SS]], ['calf_single_db', [SS, 'harder']]]);
    const db = dbOf(calf, toy('calf_seated', ['calves'], { ankle: 2 }), toy('calf_single_db', ['calves'], { wrist: 1, knee: 1, ankle: 2 }), toy('calf_machine', ['calves'], { ankle: 2, lower_back: 1 }));
    assert.deepEqual(run(calf, db, { alternatives: ['calf_machine'] }), []);
  });

  test('alternatives fill the places left only when no harsher: one sharing no primary muscle, or loading a region more, is skipped', () => {
    const row = toy('row', ['upper_back'], { elbow: 1 }, [['row_cable', [SS]]]);
    const db = dbOf(row, toy('row_cable', ['upper_back'], { elbow: 1 }), toy('row_db', ['lats', 'upper_back'], { elbow: 1, lower_back: 1 }), toy('curl', ['biceps'], { elbow: 1 }), toy('row_machine', ['upper_back', 'lats'], {}));
    assert.deepEqual(run(row, db, { alternatives: ['row_db', 'curl', 'row_machine'] }), ['row_cable', 'row_machine']);
  });

  test('a control drill (hardSets false) is never an option for an entry whose sets are hard sets; a drill\'s own no-harsher swap to a hard-set entry is', () => {
    const crunch = toy('crunch', ['abs'], { lower_back: 1 }, [['dead_bug', [JF, 'home_minimal']]]);
    // D-071 (Stage 6 P7-04) keeps a swap listed only as harder off the line, so the drill's swaps here carry a second
    // reason: the case is about the drill's hard sets, not about difficulty.
    const deadBug = toy('dead_bug', ['abs'], {}, [['reverse_crunch', ['harder', 'home_minimal']], ['plank', ['harder', 'home_minimal']]], { hardSets: false });
    const db = dbOf(crunch, deadBug, toy('reverse_crunch', ['abs'], {}), toy('plank', ['abs'], { lower_back: 1 }));
    assert.deepEqual(run(crunch, db, { alternatives: ['dead_bug'] }), [], 'the drill credits no muscle (8.2), so it shares none with the crunch');
    assert.deepEqual(run(deadBug, db), ['reverse_crunch'], 'the plank loads the lower back above the drill');
  });

  // D-071 (Stage 6 P7-04): an exercise listed only as harder is never named on the SWAP line, from the swaps or from
  // the slot's alternatives, since a lifter who stops for pain must never be offered the harder lift (the Negative Pull
  // Up's line named the full Pull Up). One listed as harder and for another reason stays an option.
  test('a swap listed only as harder is never named, neither from the swaps nor from the alternatives (D-071, P7-04)', () => {
    const negative = toy('negative_pull_up', ['lats'], { shoulder: 1, elbow: 1 }, [['pull_up', ['harder']], ['cs_row', [JF, 'easier']], ['chin_up', ['harder', SS]]]);
    const db = dbOf(
      negative,
      toy('pull_up', ['lats'], { shoulder: 1, elbow: 1 }),
      toy('cs_row', ['lats', 'upper_back'], { elbow: 1 }),
      toy('chin_up', ['lats', 'biceps'], { shoulder: 1, elbow: 1 }),
    );
    assert.deepEqual(run(negative, db), ['chin_up', 'cs_row'], 'the pull-up (harder only) is passed over; the chin-up (harder and same stimulus) is not');
    assert.deepEqual(run(negative, db, { alternatives: ['pull_up'] }), ['chin_up', 'cs_row']);
    const record = toy('negative_pull_up', ['lats'], { shoulder: 1, elbow: 1 }, [['pull_up', ['harder']], ['cs_row', ['easier']]]);
    assert.deepEqual(run(record, dbOf(record, db.entries.get('pull_up'), db.entries.get('cs_row'))), ['cs_row'], 'the record\'s SWAP line: the row alone, never "/ Pull Up"');
    const onlyHarder = toy('negative_pull_up', ['lats'], { shoulder: 1, elbow: 1 }, [['pull_up', ['harder']]]);
    assert.deepEqual(run(onlyHarder, dbOf(onlyHarder, toy('pull_up', ['lats'], { shoulder: 1, elbow: 1 })), { alternatives: ['pull_up'] }), [], 'an alternative listed only as harder never fills in');
  });

  // Stage 7 P7-S7-05: an exercise the entry does not list, such as a slot's alternative, is read from the other side of
  // the database. One whose own swaps list the entry as easier, with no reason but joint_friendlier besides, is only
  // harder (the chin-up lists the negative pull-up as joint friendlier and easier, on the same bar), and so is one a
  // chain of such rankings leads to (the weighted pull-up, harder than the pull-up the negative lists as harder). A
  // record that ties the two by equipment, the entry's own record of an exercise it lists, and skill rank nothing.
  test('an exercise the entry does not list is never named when the database ranks it only as harder, from its own swaps or along a chain (D-071, P7-S7-05)', () => {
    const negative = toy('negative_pull_up', ['lats'], { shoulder: 1, elbow: 1 }, [['pull_up', ['harder']], ['cs_row', [JF, 'easier']]], { skill: 'low' });
    const chinUp = toy('chin_up', ['lats', 'biceps'], { shoulder: 1, elbow: 1 }, [['negative_pull_up', [JF, 'easier']]], { skill: 'moderate' });
    const pullUp = toy('pull_up', ['lats'], { shoulder: 1, elbow: 1 }, [['weighted_pull_up', ['harder']]], { skill: 'moderate' });
    const weighted = toy('weighted_pull_up', ['lats'], { shoulder: 1, elbow: 1 }, [], { skill: 'moderate' });
    const csRow = toy('cs_row', ['lats', 'upper_back'], { elbow: 1 }, [], { skill: 'low' });
    const alternatives = ['pull_up', 'chin_up', 'weighted_pull_up'];
    assert.deepEqual(run(negative, dbOf(negative, chinUp, pullUp, weighted, csRow), { alternatives }), ['cs_row'], 'the chin-up lists the negative as easier; the weighted pull-up is harder than the pull-up');
    const viaChin = dbOf(negative, { ...chinUp, swaps: [...chinUp.swaps, { entryId: 'weighted_pull_up', reasons: ['harder'] }] }, { ...pullUp, swaps: [] }, weighted, csRow);
    assert.deepEqual(run(negative, viaChin, { alternatives: ['weighted_pull_up'] }), ['cs_row'], 'a chain through the chin-up, which lists the negative as easier');
    for (const reasons of [[SS, JF, 'easier'], ['home_minimal', 'easier']]) {
      const tied = dbOf(negative, { ...chinUp, swaps: [{ entryId: 'negative_pull_up', reasons }] }, pullUp, weighted, csRow);
      assert.deepEqual(run(negative, tied, { alternatives: ['chin_up'] }), ['cs_row', 'chin_up'], `control: the chin-up lists the negative as ${reasons.join(', ')}, a tie by equipment`);
    }
    const listed = { ...negative, swaps: [...negative.swaps, { entryId: 'chin_up', reasons: [SS] }] };
    assert.deepEqual(run(listed, dbOf(listed, chinUp, pullUp, weighted, csRow)), ['chin_up', 'cs_row'], 'control: the negative lists the chin-up for the same stimulus, and its own record governs');
    const unranked = dbOf(negative, { ...chinUp, swaps: [] }, { ...pullUp, swaps: [] }, weighted, csRow);
    assert.deepEqual(run(negative, unranked, { alternatives: ['chin_up', 'weighted_pull_up'] }), ['cs_row', 'chin_up'], 'control: unranked, the chin-up of higher skill fills in; skill alone ranks nothing');
    assert.deepEqual(run(negative, unranked, { alternatives: ['weighted_pull_up'] }), ['cs_row', 'weighted_pull_up'], 'control: with no chain to it, the weighted pull-up fills in');
  });

  test('isHarderSwap: the entry\'s own record governs what it lists; another exercise is harder when it lists the entry as easier on no equipment tie, or along a chain of such rankings; skill alone ranks nothing', () => {
    const harder = fn('isHarderSwap');
    const entry = toy('e', ['lats'], {}, [['h', ['harder']], ['hs', [SS, 'harder']], ['hm', ['home_minimal', 'harder']], ['s', [SS]]], { skill: 'low' });
    const entries = (...list) => new Map([entry, ...list].map((x) => [x.id, x]));
    const u = (swaps, extra) => toy('u', ['lats'], {}, swaps, extra);
    assert.equal(harder('h', entry, entries(toy('h', ['lats'], {}))), true, 'listed only as harder');
    assert.equal(harder('hs', entry, entries(toy('hs', ['lats'], {}))), false, 'listed as harder and for the same stimulus');
    assert.equal(harder('hm', entry, entries(toy('hm', ['lats'], {}))), false, 'listed as harder and for the minimal home kit');
    assert.equal(harder('s', entry, entries(toy('s', ['lats'], {}, [['e', [JF, 'easier']]]))), false, 'listed for the same stimulus: the entry\'s record governs, whatever the other side says');
    assert.equal(harder('u', entry, entries(u([['e', [JF, 'easier']]]))), true, 'unlisted, it lists the entry as joint friendlier and easier');
    assert.equal(harder('u', entry, entries(u([['e', ['easier']]]))), true, 'unlisted, it lists the entry as easier');
    assert.equal(harder('u', entry, entries(u([['e', [SS, 'easier']]]))), false, 'unlisted, it lists the entry as easier and the same stimulus');
    assert.equal(harder('u', entry, entries(u([['e', ['home_minimal', 'easier']]]))), false, 'unlisted, it lists the entry as easier and for the minimal home kit');
    assert.equal(harder('u', entry, entries(u([['e', [JF]]]))), false, 'unlisted, it lists the entry as joint friendlier only: harsher is not harder');
    assert.equal(harder('u', entry, entries(u([['e', ['harder']]]))), false, 'unlisted, it lists the entry as harder: it is the easier one');
    assert.equal(harder('u', entry, entries(u([], { skill: 'high' }))), false, 'unlisted, of higher skill: skill alone ranks nothing');
    assert.equal(harder('w', entry, entries(toy('h', ['lats'], {}, [['w', ['harder']]]), toy('w', ['lats'], {}))), true, 'a chain: listed only as harder by one the entry lists only as harder');
    assert.equal(harder('w', entry, entries(u([['e', [JF, 'easier']], ['w', ['harder']]]), toy('w', ['lats'], {}))), true, 'a chain through one that lists the entry as easier');
    assert.equal(harder('w', entry, entries(u([['e', ['easier']]]), toy('w', ['lats'], {}, [['u', ['easier']]]))), true, 'a chain of exercises each listing the one before as easier');
    assert.equal(harder('w', entry, entries(toy('hs', ['lats'], {}, [['w', ['harder']]]), toy('w', ['lats'], {}))), false, 'no chain through an exercise the entry lists as harder and for the same stimulus');
    assert.equal(harder('w', entry, entries(u([['e', [SS, 'easier']], ['w', ['harder']]]), toy('w', ['lats'], {}))), false, 'no chain through one tied to the entry by equipment');
    assert.equal(harder('w', entry, entries(toy('h', ['lats'], {}, [['e', ['harder']], ['w', ['harder']]]), toy('w', ['lats'], {}, [['h', ['harder']]]))), true, 'a ranking that loops back ends');
    assert.equal(harder('x', entry, entries()), true, 'an unlisted exercise the database lacks counts as harder');
  });

  test('pool and session filters still apply before the no-harsher test', () => {
    const press = toy('press', ['front_delts'], { shoulder: 2 }, [['a', [SS]], ['b', [JF]], ['c', [JF]]]);
    const db = dbOf(press, toy('a', ['front_delts'], { shoulder: 1 }), toy('b', ['front_delts'], { shoulder: 1 }), toy('c', ['front_delts'], { shoulder: 2 }));
    assert.deepEqual(run(press, db, { inPool: (id) => id !== 'a', sessionEntryIds: ['press', 'b'] }), ['c']);
  });

  test('a slot outside the database (entry null) has no joint profile to compare: its alternatives are named as they come (8.11)', () => {
    assert.deepEqual(swapIds(null, { selfId: null, alternatives: ['x', 'y', 'z'], sessionEntryIds: [], inPool: (id) => id !== 'x' }), ['y', 'z']);
  });

  test('a database entry without the database is refused (TypeError): the no-harsher test is never skipped', () => {
    const press = toy('press', ['front_delts'], { shoulder: 2 }, [['a', [SS]]]);
    assert.throws(() => swapIds(press, { selfId: 'press', alternatives: [], sessionEntryIds: [], inPool: () => true }), TypeError);
  });

  test('isNoHarsher: a shared primary muscle and no region above, an unlisted region read as 0', () => {
    const noHarsher = fn('isNoHarsher');
    const e = toy('e', ['quads', 'glutes'], { knee: 2, hip: 1 });
    assert.equal(noHarsher(toy('t1', ['glutes'], { knee: 1 }), e), true);
    assert.equal(noHarsher(toy('t2', ['quads'], { knee: 2, hip: 1 }), e), true, 'equal stress is no harsher');
    assert.equal(noHarsher(toy('t3', ['quads'], { knee: 2, lower_back: 1 }), e), false, 'lower back 1 against 0');
    assert.equal(noHarsher(toy('t4', ['hamstrings'], {}), e), false, 'no shared primary muscle');
    assert.equal(noHarsher(undefined, e), false, 'an entry the database lacks is never an option');
  });
});

describe('a control drill (hardSets false) is never a muscle slot\'s candidate and credits no muscle (generator.md 2.5; DESIGN.md 6a, 8.2, 8.1 change 126)', () => {
  // The fixture's dead bug marked `hardSets: false`; everything else as in the fixture.
  const db = makeDb(entriesWith((entries, byId) => {
    byId('dead_bug').hardSets = false;
  }));
  const muscleSlots = (plan) => plan.sessions.flatMap((s) => s.exercises.filter((x) => x.slot?.muscle).map((x) => ({ ...x, session: s.key })));
  const abs = ['cable_crunch', 'plank'];

  test('persona 1\'s abs rotation slot in B, the dead bug\'s with the fixture as given, takes the plank, and the drill is no muscle slot\'s alternative', () => {
    const given = sessionOf(generate(P1).plan, 'B').exercises.find((x) => x.slot?.muscle === 'abs');
    assert.equal(given.entryId, 'dead_bug', 'control: with hard sets the dead bug wins the slot');
    const { plan } = generate(P1, { db });
    assert.equal(plan.sessions.some((s) => s.exercises.some((x) => x.entryId === 'dead_bug')), false);
    assert.equal(sessionOf(plan, 'B').exercises.find((x) => x.slot?.muscle === 'abs').entryId, 'plank');
    for (const x of muscleSlots(plan)) assert.ok(!x.alternatives.includes('dead_bug'), `${x.session} ${x.key}`);
  });

  test('a must-included drill is placed as a pinned slot; its sets credit no muscle, so the abs still get hard-set work and their weekly sets count only it', () => {
    for (const o of [{ ...P1, mustInclude: ['dead_bug'] }, { ...ONE_DAY, mustInclude: ['dead_bug'] }]) {
      const { plan } = generate(o, { db });
      const exercises = plan.sessions.flatMap((s) => s.exercises);
      const drill = exercises.filter((x) => x.entryId === 'dead_bug');
      assert.deepEqual(drill.map((x) => x.slot?.type), ['pinned'], JSON.stringify(o));
      const hard = exercises.filter((x) => abs.includes(x.entryId));
      assert.ok(hard.length > 0, `${JSON.stringify(o)}: an abs exercise with hard sets is planned`);
      const sets = (list) => list.reduce((t, x) => t + workingSetsOf(x), 0);
      assert.ok(sets(drill) > 0);
      assert.equal(weeklyOf(plan, 'abs').direct, sets(hard), `${JSON.stringify(o)}: the drill's sets are not abs sets`);
      assert.equal(weeklyOf(plan, 'abs').direct, oracleWeekly(plan, db).muscles.abs.direct);
    }
  });

  test('a major whose only pool entry is a drill is excused (2.2: no pool entry serves it as primary, since the drill credits none and no muscle slot takes it): abs with the cable crunch and the plank excluded, planned or must-included, and the validator agrees', () => {
    const o = { ...P1, mustExclude: ['cable_crunch', 'plank'] };
    const control = generate(o).plan;
    assert.equal(findingsWith(control, 'MUSCLE_EXCUSED', { muscle: 'abs' }).length, 0, 'control: with hard sets the dead bug serves the abs');
    assert.ok(control.sessions.some((s) => s.exercises.some((x) => x.entryId === 'dead_bug' && x.slot?.muscle === 'abs')), 'control: the dead bug fills an abs slot');
    for (const variant of [o, { ...o, mustInclude: ['dead_bug'] }]) {
      const label = JSON.stringify(variant);
      const out = generate(variant, { db });
      const { plan } = out;
      const excused = findingsWith(plan, 'MUSCLE_EXCUSED', { muscle: 'abs' });
      assert.deepEqual(excused.map((f) => f.severity), ['tradeoff'], label);
      const w = weeklyOf(plan, 'abs');
      assert.deepEqual([w.class, w.floor, w.target, w.ceiling, w.direct], ['excused', 0, 0, null, 0], `${label}: DESIGN.md 5.3's excused band, and the drill's sets credit no direct abs set`);
      for (const code of ['MUSCLE_ZERO', 'VOLUME_BELOW_FLOOR', 'COVERAGE_GAP']) assert.equal(findingsWith(plan, code, { muscle: 'abs' }).length, 0, `${label}: no ${code} for an excused muscle`);
      const drills = plan.sessions.flatMap((s) => s.exercises.filter((x) => x.entryId === 'dead_bug'));
      assert.deepEqual(drills.map((x) => x.slot?.type), variant.mustInclude ? ['pinned'] : [], `${label}: the drill enters only as a must-include`);
      checkPlanInvariants(variant, out, label);
      const draft = draftOf(out);
      assert.deepEqual(draft.draft.findings.filter((f) => scopeOf(f).muscle === 'abs').map((f) => [f.code, f.severity]), [['MUSCLE_EXCUSED', 'tradeoff']], `${label}: the validator re-derives the same excuse (C7)`);
      assert.equal(draft.draft.validation.blocking.some((b) => /abs/.test(b)), false, label);
    }
  });

  test('the generator never chooses a drill for an anchor either: a hard-set-free copy of the barbell RDL that would win the hip anchor is passed over, and must-included it holds that anchor', () => {
    const drillDb = dbWithCopy('rdl_bb', 'aa_hinge_drill', 'TESTHINGE', (e) => {
      e.hardSets = false;
    });
    const control = dbWithCopy('rdl_bb', 'aa_hinge_drill', 'TESTHINGE');
    assert.equal(anchor(generate(P1, { db: control }).plan, 'A', 'hip').entryId, 'aa_hinge_drill', 'control: with hard sets the copy wins on the id');
    const { plan } = generate(P1, { db: drillDb });
    for (const s of plan.sessions) {
      const hip = s.exercises.find((x) => x.slot?.anchor === 'hip');
      assert.notEqual(hip.entryId, 'aa_hinge_drill', s.key);
      assert.ok(!hip.alternatives.includes('aa_hinge_drill'), s.key);
    }
    const pinned = anchor(generate({ ...P1, mustInclude: ['aa_hinge_drill'] }, { db: drillDb }).plan, 'A', 'hip');
    assert.equal(pinned.entryId, 'aa_hinge_drill');
  });

  test('w(e, m) is 0 for every muscle of a drill, and the 2 and 1 of generator.md 2.0 for a hard-set entry', () => {
    const weightOf = fn('weightOf');
    const bird = { id: 'toy_bird_dog', muscles: { primary: ['abs'], secondary: ['glutes'] }, hardSets: false };
    assert.deepEqual([weightOf(bird, 'abs'), weightOf(bird, 'glutes')], [0, 0]);
    const hard = { ...bird, hardSets: true };
    assert.deepEqual([weightOf(hard, 'abs'), weightOf(hard, 'glutes')], [2, 1]);
  });

  test('an ok plan holding a must-included drill assembles and passes the shared validator, which counts the drill as the generator does', () => {
    const o = { ...ONE_DAY, mustInclude: ['dead_bug'] };
    const first = generate(o, { db }).plan;
    const open = first.findings.filter((f) => f.severity === 'decision' && f.accepted !== true);
    const out = generate({ ...o, acceptedDecisions: open.map((f) => accepted(f.code, f.scope)) }, { db });
    assert.equal(out.plan.status, 'ok', JSON.stringify(out.plan.findings.filter((f) => f.severity === 'decision').map((f) => f.code)));
    const draft = draftOf(out);
    assert.deepEqual(draft.draft.validation.blocking, []);
    assert.equal(draft.draft.validation.passed, true);
  });
});

// R-06-102 (Stage 7 audit; BRIEF §1 safety first, §6 Injuries "choose the best-tolerated variation"): a strength main
// lift is the engine's choice for a strength goal, so its locked slot honours a reported injury like every other slot.
// Its candidates rank by injury stress (key 2) before the lock, loaded entries first (a strength main lift is loaded
// heavily), so the lock decides only among the best-tolerated candidates. A performance-focus lock names the lift the
// user asked for and keeps the key's order.
describe('a strength main-lift slot ranks safety first (generator.md 2.5, R-06-102)', () => {
  const out = generate(ONE_DAY);
  const ctx = (injuries) => ({ rules: out.rules, taxonomy: out.taxonomy, injuries, loved: new Set(), disliked: new Set(), fit: false, conservative: false, history: new Map(), usage: new Map(), beginner: false });
  const shoulder = [{ region: 'shoulder', severity: 'moderate' }];
  const lockOf = (kind) => ({ kind, entryId: 'bench_bb', family: 'bench_press' });
  const presses = ['bench_bb', 'bench_db', 'chest_press_m', 'incline_db', 'push_up'].map((id) => entryOf(id));
  const injury = (e) => fn('injuryRank')(e, shoulder, out.rules);

  test('under a shoulder report the strength-locked slot ranks every press at the lowest injury stress before the locked barbell bench', () => {
    const ranked = fn('rankCandidates')(presses, { family: 'push', groups: [['push_horizontal']], lock: lockOf('strengthMain'), strengthTier: true, anchor: true }, ctx(shoulder));
    const loaded = ranked.filter((r) => r.entry.hevy.type !== 'reps_only');
    assert.deepEqual(ranked.slice(0, loaded.length), loaded, 'loaded presses first (the push-up last)');
    const ranks = loaded.map((r) => injury(r.entry));
    assert.deepEqual(ranks, [...ranks].sort((a, b) => a - b), `injury stress ascending: ${ranked.map((r) => `${r.entry.id} ${injury(r.entry)}`).join(', ')}`);
    assert.ok(injury(ranked[0].entry) < injury(entryOf('bench_bb')), 'a better-tolerated press wins the slot');
    assert.equal(fn('becauseOf')(ranked[0].key, ranked.find((r) => r.entry.id === 'bench_bb').key, { lock: lockOf('strengthMain') }), 'injury');
  });

  test('without a report the lock still decides first, and a performance-focus lock keeps the lift first under the report', () => {
    const plain = fn('rankCandidates')(presses, { family: 'push', groups: [['push_horizontal']], lock: lockOf('strengthMain'), strengthTier: true, anchor: true }, ctx([]));
    assert.equal(plain[0].entry.id, 'bench_bb');
    const perf = fn('rankCandidates')(presses, { family: 'push', groups: [['push_horizontal']], lock: lockOf('perfHeavy'), strengthTier: true, anchor: true }, ctx(shoulder));
    assert.equal(perf[0].entry.id, 'bench_bb');
  });

  test('a loaded candidate ranks before an unloaded one at a lower injury stress in a strength-locked slot', () => {
    const unloaded = structuredClone(entryOf('push_up'));
    const ranked = fn('rankCandidates')([unloaded, entryOf('bench_db')], { family: 'push', groups: [['push_horizontal']], lock: lockOf('strengthMain'), strengthTier: true, anchor: true }, ctx(shoulder));
    assert.notEqual(ranked[0].entry.hevy.type, 'reps_only', `${ranked.map((r) => `${r.entry.id} ${r.entry.hevy.type} ${injury(r.entry)}`).join(', ')}`);
  });
});

// Stage 7 P7-S7-05's test of an exercise the database ranks only as harder than the one it replaces, written out here
// apart from select.mjs (D-071): one the entry lists is harder when every reason of its record is harder; one it does
// not list is harder when a chain of steps leads to it from the entry, a step from X to Y being X listing Y only as
// harder or, X not listing Y, Y listing X as easier with no reason but joint_friendlier besides. Grown to a fixed point,
// once for each entry of a database.
const REACHED_BY_SPEC = new WeakMap();
function harderBySpec(id, entry, entries) {
  const record = (from, to) => (from?.swaps ?? []).find((w) => w.entryId === to);
  const onlyHarder = (w) => w.reasons.length > 0 && w.reasons.every((r) => r === 'harder');
  const own = record(entry, id);
  if (own !== undefined) return onlyHarder(own);
  if (!entries.has(id)) return true;
  if (!REACHED_BY_SPEC.has(entries)) REACHED_BY_SPEC.set(entries, new Map());
  const cache = REACHED_BY_SPEC.get(entries);
  if (!cache.has(entry.id)) {
    const records = new Map([...entries.values()].map((e) => [e.id, new Map((e.swaps ?? []).map((w) => [w.entryId, w]))]));
    records.set(entry.id, new Map((entry.swaps ?? []).map((w) => [w.entryId, w])));
    const step = (x, y) => {
      const forward = records.get(x)?.get(y);
      if (forward !== undefined) return onlyHarder(forward);
      const back = records.get(y)?.get(x);
      return back !== undefined && back.reasons.includes('easier') && back.reasons.every((r) => r === 'easier' || r === 'joint_friendlier');
    };
    const reached = new Set([entry.id]);
    for (let grew = true; grew;) {
      grew = false;
      for (const y of entries.keys()) {
        if (!reached.has(y) && [...reached].some((x) => step(x, y))) {
          reached.add(y);
          grew = true;
        }
      }
    }
    reached.delete(entry.id);
    cache.set(entry.id, reached);
  }
  return cache.get(entry.id).has(id);
}

describe('noteSwapOptions: option 1 for a busy or missing station, the joint-friendly option 2 for pain (BRIEF §8, D-088)', () => {
  const options = fn('noteSwapOptions');
  const toy = (id, primary, joints, swaps = [], extra = {}) => ({ id, muscles: { primary, secondary: [], emphasis: [] }, joints, swaps: swaps.map(([entryId, reasons]) => ({ entryId, reasons })), ...extra });
  const dbOf = (...entries) => ({ entries: new Map(entries.map((e) => [e.id, e])) });
  const run = (entry, db, { alternatives = [], inPool = () => true, sessionEntryIds = [entry?.id] } = {}) =>
    options(entry, { selfId: entry?.id ?? null, alternatives, sessionEntryIds, inPool, db });
  const SS = 'same_stimulus_other_equipment';
  const JF = 'joint_friendlier';

  test('option 1 is named whenever a swap is available, even one that loads a joint more; option 2 only when no harsher', () => {
    const calf = toy('calf_bw', ['calves'], { ankle: 1 }, [['calf_seated', [SS]], ['calf_single_db', [SS, 'harder']]]);
    const db = dbOf(calf, toy('calf_seated', ['calves'], { ankle: 2 }), toy('calf_single_db', ['calves'], { wrist: 1, knee: 1, ankle: 2 }));
    assert.deepEqual(run(calf, db), { first: 'calf_seated', second: null }, 'the floor entry still names a swap for a busy station, and none for pain');
    assert.deepEqual(fn('noteSwapIds')(calf, { selfId: 'calf_bw', alternatives: [], sessionEntryIds: ['calf_bw'], inPool: () => true, db }), [], 'the pain-safe list stays empty');
  });

  test('option 2 follows D-038 (a no-harsher joint_friendlier swap first); option 1 is the first same-stimulus swap other than it', () => {
    const press = toy('press', ['front_delts'], { shoulder: 2 }, [['press_harsh', [SS]], ['press_machine', [SS]], ['press_elbow', [JF]], ['press_landmine', [JF]]]);
    const db = dbOf(
      press,
      toy('press_harsh', ['front_delts'], { shoulder: 3 }),
      toy('press_machine', ['front_delts'], { shoulder: 2 }),
      toy('press_elbow', ['front_delts'], { shoulder: 1, elbow: 1 }),
      toy('press_landmine', ['front_delts'], { shoulder: 1 }),
    );
    assert.deepEqual(run(press, db), { first: 'press_harsh', second: 'press_landmine' });
  });

  test('a single no-harsher swap is option 2 alone; an exercise listed only as harder is never either option', () => {
    const negative = toy('negative_pull_up', ['lats'], { shoulder: 1, elbow: 1 }, [['pull_up', ['harder']], ['cs_row', [JF, 'easier']]]);
    const db = dbOf(negative, toy('pull_up', ['lats'], { shoulder: 1, elbow: 1 }), toy('cs_row', ['lats', 'upper_back'], { elbow: 1 }));
    assert.deepEqual(run(negative, db, { alternatives: ['pull_up'] }), { first: null, second: 'cs_row' });
  });

  // Stage 7 P7-S7-05: a beginner's negative pull-up named the chin-up as option 1, from the slot's alternatives (pull-up,
  // chin-up, weighted pull-up), although the chin-up lists the negative as joint friendlier and easier, on the same bar:
  // read from the negative's side it is only harder, as the weighted pull-up is, harder than the pull-up the negative
  // lists as harder. D-071 keeps either off the line, as option 1 too.
  test('option 1 is never an exercise the database ranks only as harder: listed so by the entry, listing the entry as easier on no equipment tie, or along a chain (D-071, P7-S7-05)', () => {
    const negative = toy('negative_pull_up', ['lats'], { shoulder: 1, elbow: 1 }, [['pull_up', ['harder']], ['cs_row', [JF, 'easier']]], { skill: 'low' });
    const pullUp = toy('pull_up', ['lats'], { shoulder: 2, elbow: 1 }, [['negative_pull_up', ['easier']], ['weighted_pull_up', ['harder']]], { skill: 'moderate' });
    const chinUp = toy('chin_up', ['lats', 'biceps'], { shoulder: 2, elbow: 1 }, [['negative_pull_up', [JF, 'easier']]], { skill: 'moderate' });
    const weighted = toy('weighted_pull_up', ['lats'], { shoulder: 2, elbow: 1 }, [['pull_up', [JF, 'easier']]], { skill: 'moderate' });
    const csRow = toy('cs_row', ['lats', 'upper_back'], { elbow: 1 }, [], { skill: 'low' });
    const db = dbOf(negative, pullUp, chinUp, weighted, csRow);
    const alternatives = ['pull_up', 'chin_up', 'weighted_pull_up'];
    assert.deepEqual(run(negative, db, { alternatives }), { first: null, second: 'cs_row' }, 'the record\'s line names the row alone, never "Chin Up / gentler: ..."');
    assert.deepEqual(run(negative, db, { alternatives: ['weighted_pull_up'] }), { first: null, second: 'cs_row' }, 'the weighted pull-up alone: harder than the pull-up');
    // Controls: the chin-up tied to the negative by equipment, the negative's own record of it, and no ranking at all.
    const tied = dbOf(negative, pullUp, { ...chinUp, swaps: [{ entryId: 'negative_pull_up', reasons: [SS, JF, 'easier'] }] }, weighted, csRow);
    assert.deepEqual(run(negative, tied, { alternatives }), { first: 'chin_up', second: 'cs_row' }, 'listing the negative for the same stimulus too, the chin-up is option 1, harsher or not');
    const listed = { ...negative, swaps: [...negative.swaps, { entryId: 'chin_up', reasons: [SS, 'harder'] }] };
    assert.deepEqual(run(listed, dbOf(listed, pullUp, chinUp, weighted, csRow), { alternatives }), { first: 'chin_up', second: 'cs_row' }, 'the negative lists it as harder and the same stimulus, and its own record governs (D-071)');
    const unranked = dbOf(negative, { ...pullUp, swaps: [] }, { ...chinUp, swaps: [] }, { ...weighted, swaps: [] }, csRow);
    assert.deepEqual(run(negative, unranked, { alternatives }), { first: 'chin_up', second: 'cs_row' }, 'unranked, a chin-up of higher skill is option 1: skill alone ranks nothing');
    assert.deepEqual(run(negative, unranked, { alternatives: ['weighted_pull_up'] }), { first: 'weighted_pull_up', second: 'cs_row' }, 'with no chain to it, the weighted pull-up is option 1');
  });

  test('alternatives fill option 1 and a gentle option 2 when the swaps leave them open; pool and session filters apply first', () => {
    const row = toy('row', ['upper_back'], { elbow: 1 }, [['row_cable', [SS]]]);
    const db = dbOf(row, toy('row_cable', ['upper_back'], { elbow: 1 }), toy('row_db', ['lats', 'upper_back'], { elbow: 1, lower_back: 1 }), toy('row_machine', ['upper_back', 'lats'], {}));
    assert.deepEqual(run(row, db, { alternatives: ['row_db', 'row_machine'] }), { first: 'row_db', second: 'row_cable' });
    assert.deepEqual(run(row, db, { alternatives: ['row_db', 'row_machine'], sessionEntryIds: ['row', 'row_cable'] }), { first: 'row_db', second: 'row_machine' });
    assert.deepEqual(run(row, db, { inPool: () => false }), { first: null, second: null });
  });

  test('a slot outside the database names its alternatives as they come (8.11); a database entry without the database is refused', () => {
    assert.deepEqual(options(null, { selfId: null, alternatives: ['x', 'y', 'z'], sessionEntryIds: [], inPool: (id) => id !== 'x' }), { first: 'y', second: 'z' });
    assert.deepEqual(options(null, { selfId: null, alternatives: ['y'], sessionEntryIds: [], inPool: () => true }), { first: null, second: 'y' });
    assert.throws(() => options(toy('press', ['front_delts'], { shoulder: 2 }), { selfId: 'press', alternatives: [], sessionEntryIds: [], inPool: () => true }), TypeError);
  });

  test('on the shipped database every entry with an available swap names option 1 (R-07-133), and every option 2 is no harsher', () => {
    const c = fn('noteSwapOptions');
    const { db } = shippedContext();
    let named = 0;
    let withSwaps = 0;
    for (const entry of db.entries.values()) {
      const r = c(entry, { selfId: entry.id, alternatives: [], sessionEntryIds: [entry.id], inPool: (id) => db.entries.has(id), db });
      const available = (entry.swaps ?? []).some((w) => db.entries.has(w.entryId) && !(w.reasons.length > 0 && w.reasons.every((x) => x === 'harder')));
      if (available) {
        withSwaps += 1;
        assert.ok(r.first !== null || r.second !== null, `${entry.id} names a swap`);
        named += 1;
      }
      if (r.second !== null) assert.equal(fn('isNoHarsher')(db.entries.get(r.second), entry), true, `${entry.id}: option 2 ${r.second} is no harsher`);
    }
    assert.equal(named, withSwaps);
  });

  // Every entry of the shipped database, offered its own swaps and, as the slot's alternatives, every other entry of its
  // movement pattern or sharing a primary muscle: with the whole database in the pool, and with the entry's own swaps
  // out of it so the alternatives fill both options. Neither option of the line (`noteSwapsFor`, what the note step
  // renders) nor the D-038 list (`noteSwapIds`) names an exercise the database ranks only as harder than the entry.
  test('shipped-database sweep: no SWAP line names an exercise the database ranks only as harder than the one it replaces, from the swaps or the alternatives (D-071, P7-S7-05)', () => {
    const { db } = shippedContext();
    const list = fn('noteSwapIds');
    const all = [...db.entries.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    let named = 0;
    let harderMet = 0;
    for (const entry of all) {
      const primaries = new Set(entry.muscles.primary);
      const alternatives = all.filter((e) => e.id !== entry.id && (e.movementPattern === entry.movementPattern || e.muscles.primary.some((m) => primaries.has(m)))).map((e) => e.id);
      const own = new Set((entry.swaps ?? []).map((w) => w.entryId));
      harderMet += [...new Set([...own, ...alternatives])].filter((id) => db.entries.has(id) && harderBySpec(id, entry, db.entries)).length;
      for (const inPool of [(id) => db.entries.has(id), (id) => db.entries.has(id) && !own.has(id)]) {
        const x = { selfId: entry.id, alternatives, sessionEntryIds: [entry.id], inPool, db };
        const o = noteSwapsFor(entry, x, (id) => db.entries.get(id).hevy.title);
        for (const id of [o.first?.entryId, o.second?.entryId, ...list(entry, x)].filter((v) => v !== undefined)) {
          named += 1;
          assert.equal(harderBySpec(id, entry, db.entries), false, `${entry.id}'s SWAP line names ${id}, which is harder`);
        }
      }
    }
    assert.ok(harderMet > 0 && named > 0, `the sweep meets harder candidates (${harderMet}) and names swaps (${named})`);
  });

  // The rendered lines of plans built on the shipped database, read back by name: no exercise a SWAP line names is one
  // the database ranks only as harder than the slot's own, in a home gym (the Stage 7 p7 beginner: dumbbells, an
  // adjustable bench and a pull-up bar, whose negative pull-up named the chin-up, and could name the weighted pull-up,
  // both among its slot's alternatives) and in a commercial gym.
  test('shipped-database plans: no rendered SWAP line names an exercise the database ranks only as harder than its slot\'s (D-071, P7-S7-05)', () => {
    const { db } = shippedContext();
    const byName = new Map();
    for (const e of db.entries.values()) for (const n of [e.hevy.title, e.name]) if (typeof n === 'string') byName.set(n, [...(byName.get(n) ?? []), e.id]);
    const home = { location: 'home_gym', items: ['dumbbells', 'adjustable_bench', 'pull_up_bar'] };
    const profiles = [
      { level: 'beginner', goals: ['mass'], days: 3, planType: 'full_body', cap: 45, equipment: home },
      { level: 'beginner', goals: ['mass'], days: 3, planType: 'full_body', cap: 60 },
      { level: 'intermediate', goals: ['mass'], days: 4, planType: 'upper_lower', cap: 75 },
      { level: 'advanced', goals: ['strength', 'mass'], days: 5, planType: 'balanced', cap: 90 },
    ];
    let lines = 0;
    let negative = null;
    for (const o of profiles) {
      const out = generateShipped(o);
      const notes = draftOf(out).draft.notes;
      for (const s of out.plan.sessions) {
        for (const x of s.exercises) {
          const entry = db.entries.get(x.entryId);
          const line = notes?.[s.key]?.[x.key]?.lines?.SWAP;
          if (entry === undefined || typeof line !== 'string') continue;
          lines += 1;
          const names = line.replace(/^SWAP: /, '').split(' / ').map((n) => n.replace(/^gentler: /, '')).filter((n) => !n.startsWith('none '));
          for (const n of names) {
            const ids = byName.get(n);
            assert.ok(ids !== undefined, `${JSON.stringify(o)} ${s.key} ${x.key}: "${n}" of "${line}" names a database entry`);
            for (const id of ids) assert.equal(harderBySpec(id, entry, db.entries), false, `${x.entryId}'s line "${line}" names ${id}, which is harder`);
          }
          if (o.equipment === home && x.entryId === 'negative_pull_up') negative = { line, alternatives: x.alternatives };
        }
      }
    }
    assert.ok(lines > 0);
    assert.ok(negative !== null, 'the home beginner plan holds the negative pull-up');
    assert.ok(['chin_up', 'weighted_pull_up'].every((id) => negative.alternatives.includes(id)), `the chin-up and the weighted pull-up are among the slot's alternatives: ${negative.alternatives}`);
    assert.ok(['pull_up', 'chin_up', 'weighted_pull_up'].every((id) => harderBySpec(id, db.entries.get('negative_pull_up'), db.entries)), 'the shipped database ranks each only as harder than the negative');
    assert.doesNotMatch(negative.line, /Chin Up|Pull Up \(Weighted\)|SWAP: Pull Up/, negative.line);
  });
});
