// The split G2 (generator.md 2.3, 6.3, test list items 3 and 47; DESIGN.md 8.8 and 8.15; REQUIREMENTS R-07-048,
// R-07-054): every plan type for 1 to 7 days, reliable and unreliable, read through generatePlan's split and sessions,
// with the DAYS_CAPPED and SPLIT_DOES_NOT_FIT findings, routine titles, custom layouts, the frequency findings a split
// causes (FREQUENCY_ONCE's "may train" count of 2.11 and C9), MUSCLE_ZERO beside MUSCLE_NOT_SCHEDULED (C7), and the
// session kinds' muscle lists read from the rules file (a PULL session takes trapezius and forearm work, which no other
// kind of a push/pull/legs week allows).

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import {
  FIXTURE_ENTRIES,
  RULES,
  accepted,
  entryOf,
  expectInputInvalid,
  findingsOf,
  findingsWith,
  generate,
  makeDb,
  makeProfile,
  rulesWith,
  scopeOf,
  scopedMuscles,
  toyEntry,
} from './generator-harness.test.mjs';

const PPL = ['PUSH', 'PULL', 'LEGS'];
const FB = (n) => Array.from({ length: n }, () => 'FB');
const UL = (n) => Array.from({ length: n }, (_, i) => (i % 2 === 0 ? 'U' : 'L'));
/** generator.md 2.3: [kinds, finding] per plan type, reliability and days. */
const TABLE = {
  balanced: {
    reliable: { 1: [FB(1)], 2: [FB(2)], 3: [FB(3)], 4: [UL(4)], 5: [['U', 'L', ...PPL]], 6: [[...PPL, ...PPL]], 7: [[...PPL, ...PPL], 'DAYS_CAPPED'] },
    unreliable: { 1: [FB(1)], 2: [FB(2)], 3: [FB(3)], 4: [FB(4)], 5: [FB(5)], 6: [FB(6)], 7: [FB(6), 'DAYS_CAPPED'] },
  },
  full_body: { any: { 1: [FB(1)], 2: [FB(2)], 3: [FB(3)], 4: [FB(4)], 5: [FB(5)], 6: [FB(6)], 7: [FB(7)] } },
  upper_lower: {
    any: { 1: [FB(1), 'SPLIT_DOES_NOT_FIT'], 2: [UL(2)], 3: [UL(3)], 4: [UL(4)], 5: [UL(5)], 6: [UL(6)], 7: [UL(6), 'DAYS_CAPPED'] },
  },
  push_pull_legs: {
    any: {
      1: [FB(1), 'SPLIT_DOES_NOT_FIT'],
      2: [FB(2), 'SPLIT_DOES_NOT_FIT'],
      3: [PPL],
      4: [[...PPL, 'FB']],
      5: [[...PPL, 'U', 'L']],
      6: [[...PPL, ...PPL]],
      7: [[...PPL, ...PPL], 'DAYS_CAPPED'],
    },
  },
};
const LABEL = { FB: 'Full Body', U: 'Upper' };
const KEYS = 'ABCDEFG';

function runSplit(planType, reliable, days) {
  return generate({ level: 'intermediate', goals: ['mass'], planType, days, reliable, cap: 90, supersets: 'if_needed' }).plan;
}

describe('generator.md 2.3: the split table for every plan type and 1 to 7 days', () => {
  for (const [planType, byReliability] of Object.entries(TABLE)) {
    for (const [reliability, byDays] of Object.entries(byReliability)) {
      const runs = reliability === 'any' ? [true, false] : [reliability === 'reliable'];
      for (const reliable of runs) {
        for (const [days, [kinds, finding]] of Object.entries(byDays)) {
          test(`${planType}, ${reliable ? 'reliable' : 'unreliable'}, ${days} day(s): ${kinds.join(' ')}${finding ? ` + ${finding}` : ''}`, () => {
            const plan = runSplit(planType, reliable, Number(days));
            assert.deepEqual(plan.split.kinds, kinds);
            assert.equal(plan.split.planType, planType);
            assert.deepEqual(plan.sessions.map((s) => s.key), kinds.map((_, i) => KEYS[i]));
            assert.deepEqual(plan.sessions.map((s) => s.kind), kinds);
            assert.ok(plan.sessions.length <= Number(days), 'sessions never outnumber the training days (C25)');
            for (const code of ['DAYS_CAPPED', 'SPLIT_DOES_NOT_FIT']) {
              assert.equal(findingsOf(plan, code).length, finding === code ? 1 : 0, code);
            }
            if (finding === 'DAYS_CAPPED') assert.equal(findingsOf(plan, 'DAYS_CAPPED')[0].severity, 'info');
            if (finding === 'SPLIT_DOES_NOT_FIT') {
              assert.equal(findingsOf(plan, 'SPLIT_DOES_NOT_FIT')[0].severity, 'decision');
              assert.ok(plan.sessions.length > 0, 'the nearest fit is already generated');
            }
          });
        }
      }
    }
  }
});

describe('routine titles (generator.md 2.3, DESIGN.md 8.15)', () => {
  test('"<key> - <kind label>": A - Full Body, B - Upper; the same label for the same kind; nothing personal', () => {
    const fb = runSplit('full_body', true, 3);
    assert.deepEqual(fb.sessions.map((s) => s.title), ['A - Full Body', 'B - Full Body', 'C - Full Body']);
    const ul = runSplit('upper_lower', true, 4);
    assert.equal(ul.sessions[0].title, 'A - Upper');
    assert.equal(ul.sessions[2].title, 'C - Upper');
    const lower = ul.sessions[1].title.replace(/^B - /, '');
    assert.match(ul.sessions[1].title, /^B - \S/);
    assert.equal(ul.sessions[3].title, `D - ${lower}`);
    const ppl = runSplit('push_pull_legs', true, 6);
    for (let i = 0; i < 3; i += 1) {
      const label = (s) => s.title.slice(4);
      assert.equal(label(ppl.sessions[i]), label(ppl.sessions[i + 3]), `${ppl.sessions[i].kind} label`);
      assert.equal(ppl.sessions[i].title.slice(0, 4), `${KEYS[i]} - `);
    }
    for (const s of [...fb.sessions, ...ul.sessions, ...ppl.sessions]) assert.ok(s.title.length <= 100);
  });

  test('a profile with an injury and a plan name still gives neutral session titles (D-012)', () => {
    const plan = generate({ level: 'intermediate', days: 2, planType: 'upper_lower', cap: 60, injuries: [{ region: 'knee', severity: 'moderate', tags: ['deep_knee_flexion'] }] }).plan;
    for (const s of plan.sessions) assert.doesNotMatch(s.title.toLowerCase(), /knee|injur|pain/);
    assert.equal(plan.sessions[0].title, `A - ${LABEL.U}`);
  });
});

describe('frequency findings caused by the split (generator.md 2.11, section 5; DESIGN.md 8.1 change 7)', () => {
  test('push/pull/legs on 3 days trains chest once: FREQUENCY_ONCE as a trade-off (the split allows one session)', () => {
    const plan = runSplit('push_pull_legs', true, 3);
    const chest = findingsWith(plan, 'FREQUENCY_ONCE', { muscle: 'chest' });
    assert.equal(chest.length, 1);
    assert.equal(chest[0].severity, 'tradeoff');
    for (const m of ['quads', 'hamstrings', 'glutes', 'calves', 'lats', 'upper_back']) {
      assert.equal(findingsWith(plan, 'FREQUENCY_ONCE', { muscle: m })[0]?.severity, 'tradeoff', m);
    }
  });

  test('upper/lower on 3 days (U L U) trains the lower body once: trade-offs for quads, hamstrings, glutes and calves', () => {
    const plan = runSplit('upper_lower', true, 3);
    for (const m of ['quads', 'hamstrings', 'glutes', 'calves']) {
      assert.equal(findingsWith(plan, 'FREQUENCY_ONCE', { muscle: m })[0]?.severity, 'tradeoff', m);
    }
    assert.equal(findingsWith(plan, 'FREQUENCY_ONCE', { muscle: 'chest' }).length, 0, 'chest is trained in both upper sessions');
  });

  test('one training day gives FREQUENCY_SCHEDULE_ONCE (info), never FREQUENCY_ONCE (R-06-015)', () => {
    const plan = runSplit('full_body', true, 1);
    assert.equal(findingsOf(plan, 'FREQUENCY_ONCE').length, 0);
    const info = findingsOf(plan, 'FREQUENCY_SCHEDULE_ONCE');
    assert.ok(info.length >= 1);
    for (const f of info) assert.equal(f.severity, 'info');
  });

  test('a full-body plan on 2 or more days trains every major in at least two sessions (no FREQUENCY_ONCE)', () => {
    for (const days of [2, 3, 4]) assert.deepEqual(scopedMuscles(runSplit('full_body', true, days), 'FREQUENCY_ONCE'), [], `${days} days`);
  });
});

describe('custom layouts (generator.md 2.3, DESIGN.md 6c customSessions)', () => {
  // R-06-009 (the lead's Stage 7 rule: a floor short for want of a slot while a session has the time takes the
  // exercise before a decision) changed this test, which read the plan's smallest count as 8: the structure of two
  // beginner full-body sessions is still 8 (6.5), and at 90 minutes the biceps floor takes a curl beyond it, as the
  // full_body plan of the same profile does (generator-structure.test.mjs), so the plan's smallest count is 9.
  test('a custom list of FB sessions is a full-body plan with every-pair coverage (a structure of 8 for two beginner sessions, 6.5)', () => {
    const plan = generate({ level: 'beginner', days: 2, planType: 'custom', customSessions: [{ kind: 'FB' }, { kind: 'FB' }], cap: 90 }).plan;
    assert.deepEqual(plan.split.kinds, ['FB', 'FB']);
    const structural = Math.max(...plan.sessions.map((s) => s.exercises.filter((x) => ['anchor', 'rotation', 'pinned'].includes(x.slot?.type) && x.slot.reason !== 'floor').length));
    assert.equal(structural, 8);
    assert.deepEqual(plan.sessions.flatMap((s) => s.exercises.filter((x) => x.slot?.reason === 'floor').map((x) => x.slot.muscle)), ['biceps']);
    assert.equal(plan.exerciseCount.smallestCount, 9);
    assert.deepEqual(plan.weekly.coverageGaps, []);
  });

  test('kinds are taken in order; two upper sessions leave the lower muscles unscheduled (MUSCLE_NOT_SCHEDULED per muscle)', () => {
    const plan = generate({ level: 'intermediate', days: 2, planType: 'custom', customSessions: [{ kind: 'U' }, { kind: 'U' }], cap: 60 }).plan;
    assert.deepEqual(plan.split.kinds, ['U', 'U']);
    const unscheduled = findingsOf(plan, 'MUSCLE_NOT_SCHEDULED');
    assert.deepEqual(unscheduled.map((f) => scopeOf(f).muscle).sort(), ['calves', 'glutes', 'hamstrings', 'quads']);
    for (const f of unscheduled) assert.equal(f.severity, 'decision');
    assert.equal(plan.status, 'needsDecision');
  });

  test('each unscheduled muscle that nothing else trains stays at zero: MUSCLE_ZERO (block) beside its MUSCLE_NOT_SCHEDULED, which no acceptance relaxes (DESIGN.md C7; 2.11)', () => {
    const o = { level: 'intermediate', days: 2, planType: 'custom', customSessions: [{ kind: 'U' }, { kind: 'U' }], cap: 60 };
    const lower = ['calves', 'glutes', 'hamstrings', 'quads'];
    const plan = generate(o).plan;
    const zero = findingsOf(plan, 'MUSCLE_ZERO');
    assert.deepEqual(zero.map((f) => scopeOf(f).muscle).sort(), lower);
    for (const f of zero) {
      assert.equal(f.severity, 'block');
      assert.equal(f.accepted, false);
    }
    const accepting = lower.flatMap((m) => [accepted('MUSCLE_NOT_SCHEDULED', { muscle: m }), accepted('MUSCLE_ZERO', { muscle: m })]);
    const still = generate({ ...o, acceptedDecisions: accepting }).plan;
    for (const m of lower) assert.equal(findingsWith(still, 'MUSCLE_NOT_SCHEDULED', { muscle: m })[0]?.accepted, true, m);
    assert.deepEqual(findingsOf(still, 'MUSCLE_ZERO').map((f) => [scopeOf(f).muscle, f.accepted]).sort(), lower.map((m) => [m, false]));
    assert.equal(still.status, 'needsDecision', 'accepting MUSCLE_NOT_SCHEDULED alone never makes such a plan savable');
    const excluded = generate({ ...o, excludedMuscles: lower }).plan;
    assert.equal(findingsOf(excluded, 'MUSCLE_ZERO').length, 0, 'excluding the muscles (the user confirms) removes both findings');
    assert.equal(findingsOf(excluded, 'MUSCLE_NOT_SCHEDULED').length, 0);
  });

  test('FREQUENCY_ONCE counts only the sessions where a pool entry with the muscle as primary is eligible: a trade-off when a listed muscle has one such session (2.11, C9)', () => {
    // Two custom sessions both list lats, but the only lats entries left, the cable row and the dumbbell row, also have
    // upper back as a primary, which the second session does not allow (2.3: eligible only when every primary is
    // allowed). Lats may therefore be trained in one session, so training them once is the split's trade-off.
    const db = makeDb(FIXTURE_ENTRIES.filter((e) => ['cs_row_db', 'cable_row', 'db_row', 'bench_db'].includes(e.id)));
    const { plan } = generate({ level: 'intermediate', days: 2, planType: 'custom', customSessions: [{ muscles: ['lats', 'upper_back'] }, { muscles: ['lats', 'chest'] }], cap: 60 }, { db });
    const lats = findingsWith(plan, 'FREQUENCY_ONCE', { muscle: 'lats' });
    assert.equal(lats.length, 1, 'lats are trained in one session only');
    assert.equal(lats[0].severity, 'tradeoff');
    for (const x of plan.sessions[1].exercises) assert.ok(!entryOf(x.entryId, db).muscles.primary.includes('upper_back'), `${x.entryId} in the second session`);
  });

  test('a session given as a muscle list holds only entries whose primary muscles it lists', () => {
    const allowed = ['biceps', 'triceps', 'side_delts'];
    const plan = generate({
      level: 'intermediate',
      days: 3,
      planType: 'custom',
      customSessions: [{ kind: 'U' }, { kind: 'L' }, { muscles: allowed }],
      cap: 60,
    }).plan;
    assert.equal(plan.sessions.length, 3);
    assert.deepEqual(plan.split.kinds.slice(0, 2), ['U', 'L']);
    const third = plan.sessions[2].exercises;
    assert.ok(third.length > 0, 'the muscle-list session holds exercises');
    for (const x of third) {
      for (const m of entryOf(x.entryId).muscles.primary) assert.ok(allowed.includes(m), `${x.entryId}: primary ${m} is listed`);
    }
  });

  test('more custom sessions than training days is refused (CUSTOM_SESSIONS_EXCEED_DAYS, C25)', () => {
    const profile = makeProfile({ days: 2, planType: 'custom', customSessions: [{ kind: 'FB' }, { kind: 'FB' }, { kind: 'FB' }] });
    let result;
    try {
      result = generate({ profile }).plan;
    } catch (error) {
      assert.ok(['CUSTOM_SESSIONS_EXCEED_DAYS', 'INPUT_INVALID'].includes(error?.code), `got ${error?.code ?? error}`);
      return;
    }
    assert.equal(result.status, 'error');
  });

  test('a custom layout naming an unknown muscle fails closed', () => {
    expectInputInvalid(
      () => generate({ profile: makeProfile({ days: 2, planType: 'custom', customSessions: [{ muscles: ['quadz'] }, { kind: 'U' }] }) }).plan,
      'unknown muscle',
    );
  });
});

describe('session kinds (generator.md 2.3; test list item 47)', () => {
  // Toy entries for what the Appendix A fixture lacks: a shrug (scapular_elevation, traps) and a wrist curl
  // (wrist_and_grip, forearms), copies of the dumbbell curl otherwise. 2.3: an entry is eligible in a session when all
  // its primary muscles are allowed there, and traps, forearms and neck have no kind but PULL in a push/pull/legs week.
  const shrug = toyEntry('curl_db', { id: 'toy_shrug_db', templateId: 'F0000005', title: 'Toy Shrug (Dumbbell)' }, (e) => {
    e.movementPattern = 'scapular_elevation';
    e.muscles = { primary: ['traps'], secondary: [], emphasis: [] };
    e.tags = [];
  });
  const wristCurl = toyEntry('curl_db', { id: 'toy_wrist_curl_db', templateId: 'F0000006', title: 'Toy Wrist Curl (Dumbbell)' }, (e) => {
    e.movementPattern = 'wrist_and_grip';
    e.muscles = { primary: ['forearms'], secondary: [], emphasis: [] };
    e.tags = [];
  });
  const db = () => makeDb([...FIXTURE_ENTRIES, shrug, wristCurl]);
  const ppl = { level: 'intermediate', goals: ['mass'], days: 3, planType: 'push_pull_legs', cap: 90, mustInclude: ['toy_shrug_db', 'toy_wrist_curl_db'] };
  const sessionsHolding = (plan, id) => plan.sessions.filter((s) => s.exercises.some((x) => x.entryId === id)).map((s) => s.key);

  test('the rules file\'s PULL kind is 2.3\'s: the pull anchor; lats, upper back, rear delts, biceps, traps, forearms, neck and abs', () => {
    const kinds = RULES.get('split.kinds');
    assert.deepEqual(kinds.PULL.anchors, ['pull']);
    assert.deepEqual([...kinds.PULL.muscles].sort(), ['abs', 'biceps', 'forearms', 'lats', 'neck', 'rear_delts', 'traps', 'upper_back']);
    for (const kind of ['PUSH', 'LEGS']) {
      for (const m of ['traps', 'forearms', 'neck']) assert.ok(!kinds[kind].muscles.includes(m), `${kind} does not allow ${m}`);
    }
  });

  test('push/pull/legs on 3 days: a must-included shrug and wrist curl are placed in the PULL session, the only one that allows them', () => {
    const { plan } = generate(ppl, { db: db() });
    assert.deepEqual(plan.split.kinds, ['PUSH', 'PULL', 'LEGS']);
    assert.deepEqual(sessionsHolding(plan, 'toy_shrug_db'), ['B']);
    assert.deepEqual(sessionsHolding(plan, 'toy_wrist_curl_db'), ['B']);
    assert.equal(findingsOf(plan, 'MUST_INCLUDE_NO_SLOT').length, 0);
  });

  test('a trapezius focus (a minor muscle the focus promotes) is scheduled in the PULL session, with the shrug as its rotation slot', () => {
    // 2.4 step 6: traps is planned; no anchor trains it (T empty), only PULL allows it (E = {B}), so need 1 demands one
    // slot in B, filled from [isolation] (2.5's list for a promoted minor muscle): the shrug. Focus room then finds a
    // traps exercise in B whose sets may grow and adds nothing.
    const { plan } = generate({ ...ppl, mustInclude: [], focus: { kind: 'muscle', muscles: ['traps'], preferEmphasis: [] } }, { db: db() });
    const shrugs = plan.sessions.flatMap((s) => s.exercises.filter((x) => x.entryId === 'toy_shrug_db').map((x) => [s.key, x.slot.type, x.slot.muscle]));
    assert.deepEqual(shrugs, [['B', 'rotation', 'traps']]);
  });

  test('the generator reads the list from the rules file: with traps dropped from PULL the shrug has no session (MUST_INCLUDE_NO_SLOT), the wrist curl stays in PULL', () => {
    const kinds = structuredClone(RULES.get('split.kinds'));
    kinds.PULL.muscles = kinds.PULL.muscles.filter((m) => m !== 'traps');
    const { plan } = generate(ppl, { db: db(), rules: rulesWith({ 'split.kinds': kinds }) });
    assert.deepEqual(sessionsHolding(plan, 'toy_shrug_db'), []);
    const f = findingsWith(plan, 'MUST_INCLUDE_NO_SLOT', { entryId: 'toy_shrug_db' });
    assert.equal(f.length, 1);
    assert.equal(f[0].severity, 'decision');
    assert.deepEqual(sessionsHolding(plan, 'toy_wrist_curl_db'), ['B']);
  });
});
