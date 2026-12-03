/**
 * The phase-4 `validator` and `injury-check` questions (DESIGN.md 4.13 `validatorQuestions(plan, report, rebased,
 * findings, x: {price?}) => Question[]`; the reconciliation design 2.3.10 and 2.5 step 2, 7 items 15, 21 and 23;
 * DESIGN.md section 9 "At recalculation", 8.11, 8.1 changes 92, 97, 104 and 113): one question per value, listing every
 * code it fails; its options by the strictest class among those codes (safety, another block, SUPERSET_HEAVY, the
 * decisions on how the user trains); ids by 2.3.10's rule, a value no diff item raised taking its findings'
 * `code + ":" + canonical(scope)` as `itemKeys` and an injury check `"INJURY_CHECK:" + canonical({regions, slot})`;
 * "Not now" for the last managed exercise of a session; and SUPERSET_DECLINED's order by whether this run's check-in
 * declined supersets.
 *
 * Readings of what 4.13 leaves unnamed (reported as design gaps): `plan` is the candidate the validator checked (its
 * `profile'` and final slots) and `rebased.plan` the head as the rebase left it, so "this run's check-in declined
 * supersets" reads as the candidate's `profile.supersets` being `no` where the head's is not; a question lists its
 * findings as `findings` (`{code, scope}`), which is how DESIGN.md 4.15's `answered` reads a question; findings have
 * section 9's shape `{code, severity, scope, params, accepted}`. Options are checked by label: the design names them by
 * label only. `x.price` is read as the caller's trial of "Put plan's back" on a value the user set in an earlier run
 * (progression design 2.22 step 5, edge case 79), answering `{reshaped}`; the design gives no wording for what the
 * question then says, so the tests look for "reshape" in the question's text and in that option's description.
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CUSTOM_TEMPLATE,
  CUSTOM_TEMPLATE_2,
  F_BASELINE_AT,
  R,
  T,
  TAXONOMY,
  answersFor,
  assertAskable,
  currentOf,
  deepFreeze,
  designQuestionId,
  exOf,
  failureRuledOutPlan,
  findingKey,
  fixtureF,
  labelsOf,
  nset,
  readsFor,
  reconcileCtx,
  recommendedLabel,
  syncFn,
  toyDb,
  withNoClock,
  workoutCache,
} from './reconcile-fixtures.test.mjs';
import { decisionFor } from '../../engine/plan/validate.mjs';

const reconcile = (...args) => syncFn('reconcile')(...args);
const rebase = (...args) => syncFn('rebase')(...args);
const validatorQuestions = (...args) => syncFn('validatorQuestions')(...args);

const LATER = '2026-11-25T08:00:00.000Z';
const KEEP = 'Keep my change';
const PUT_BACK = "Put plan's back";
const DROP = 'Drop it';
const UNMANAGED = 'Keep mine unmanaged';
const NOT_NOW = 'Not now';
const CLEARS = "Doesn't bother it";

const finding = (code, severity, scope, params = {}) => ({ code, severity, scope, params, accepted: false });

/** Hevy's routine of a session as `reads` gives it when nothing changed: the baseline, trackKey null (4.1). */
const unchangedC = (plan, key) => currentOf(plan, key, F_BASELINE_AT);

/**
 * Reconcile and rebase fixture F (edited by `edit`) on Hevy's states `changes(plan)`, with no answers; the candidate
 * starts as the rebased plan, and `candidateEdit` gives it this run's `profile'`.
 */
function scenario({ edit = null, changes = () => ({}), candidateEdit = null, headProfile = null } = {}) {
  const plan = fixtureF(edit);
  if (headProfile) Object.assign(plan.profile, headProfile);
  const current = changes(plan);
  const report = reconcile(plan, workoutCache(), readsFor(plan, current), reconcileCtx(plan));
  const rebased = rebase(plan, report, answersFor(plan, report, {}));
  const candidate = structuredClone(rebased.plan);
  if (candidateEdit) candidateEdit(candidate);
  return { plan, report, rebased, candidate, current };
}

function ask(s, findings, x = {}) {
  return validatorQuestions(s.candidate, s.report, s.rebased, findings, x);
}

const codesOf = (q) => (q.findings ?? []).map((f) => f.code).sort();
const kindsOf = (questions) => questions.map((q) => q.kind);
const optionOf = (q, label) => q.options.find((o) => o.label === label);
const RESHAPED = () => ({ reshaped: true });

function only(questions, kind) {
  const found = questions.filter((q) => q.kind === kind);
  assert.equal(found.length, 1, `exactly one ${kind} question (got ${kindsOf(questions).join(', ') || 'none'})`);
  return found[0];
}

// ---------------------------------------------------------------------------------------------------------------
// Fixture-F variants.

/** Session B with Leg Press and RDL at 120 s, both rests the user set in an earlier run (restSource user). */
function userRests(spec) {
  const b = spec.sessions[1];
  b.slots[1] = { ...b.slots[1], rest: 120, restSource: 'user' };
  b.slots[2] = { ...b.slots[2], rest: 120, restSource: 'user' };
}

/** Session A as Bench Press (Barbell), Triceps Pushdown, Bent Over Row (Barbell), then the Lateral Raise and Curl pair. */
function benchAndPushdown(spec) {
  const a = spec.sessions[0];
  a.slots = [
    a.slots[0],
    { key: 'A1', t: T.TRICEPS_PUSHDOWN, entryId: 'triceps_pushdown_cable', kg: 25, range: [10, 15], rest: 90, stepKg: 2.5, swap: 'Triceps Rope Pushdown' },
    { ...a.slots[1], key: 'A2' },
    a.slots[3],
    a.slots[4],
  ];
}

/** Hevy's routine-A with Bench and the pushdown grouped in the app (superset 0 after relabelling, 2.3.1). */
function pairedInApp(plan) {
  return {
    A: currentOf(plan, 'A', LATER, (c) => {
      exOf(c, T.BENCH).supersetId = 7;
      exOf(c, T.TRICEPS_PUSHDOWN).supersetId = 7;
    }),
  };
}

const PAIR = { session: 'A', slots: ['A0', 'A1'] };

/** Hevy's routine-B with RDL swapped in the app for `templateId` (no workout: an editor edit, S3). */
function rdlSwappedFor(templateId) {
  return (plan) => ({
    B: currentOf(plan, 'B', LATER, (c) => {
      c.exercises[2] = { templateId, trackKey: null, supersetId: null, restSeconds: 45, note: null, sets: [0, 1, 2].map(() => nset('normal', 30, null, [10, 12])) };
    }),
  });
}

const KNEE_AND_BACK = [
  { region: 'knee', severity: 'mild', aggravatingTags: [], restrictionTags: [], adviceUnmapped: false, description: 'test', professionalAdvice: null },
  { region: 'lower_back', severity: 'mild', aggravatingTags: [], restrictionTags: [], adviceUnmapped: false, description: 'test', professionalAdvice: null },
];

// ---------------------------------------------------------------------------------------------------------------

describe('values the user set in an earlier run, which no diff item raised (2.3.10; 7 item 15; DESIGN.md 8.1 change 92)', () => {
  const fB1 = finding('REST_OUTSIDE_RANGE', 'decision', { session: 'B', slot: 'B1' }, { restSeconds: 120, range: [150, 210] });
  const fB2 = finding('REST_OUTSIDE_RANGE', 'decision', { session: 'B', slot: 'B2' }, { restSeconds: 120, range: [150, 210] });

  test('two rests the user set, rejected by a narrower rest.ranges: two questions with different ids, each "Keep my change" first, then "Put plan\'s back"', () => {
    const s = scenario({ edit: userRests });
    assert.deepEqual(s.report.questions, [], 'B and C agree: nothing is asked in phase 2');
    const questions = ask(s, [fB1, fB2]);
    assert.deepEqual(kindsOf(questions), ['validator', 'validator']);
    for (const q of questions) {
      assert.equal(q.header, 'Plan check');
      assert.deepEqual(labelsOf(q), [KEEP, PUT_BACK]);
      assert.equal(recommendedLabel(q), KEEP);
      assert.deepEqual([q.session, q.routineId], ['B', 'routine-B']);
      assertAskable(q);
    }
    assert.notEqual(questions[0].id, questions[1].id);
  });

  test('each id is 2.3.10\'s over the finding\'s code and canonical scope: REST_OUTSIDE_RANGE:{"session":"B","slot":"B2"}', () => {
    const s = scenario({ edit: userRests });
    assert.equal(findingKey(fB2), 'REST_OUTSIDE_RANGE:{"session":"B","slot":"B2"}', 'the design\'s own example string');
    const C = unchangedC(s.plan, 'B');
    const expected = [fB1, fB2].map((f) => designQuestionId({ kind: 'validator', routineId: 'routine-B', itemKeys: [findingKey(f)], current: C })).sort();
    assert.deepEqual(ask(s, [fB1, fB2]).map((q) => q.id).sort(), expected);
  });

  test('each question lists its own finding only, so "Keep my change" on one records REST_OUTSIDE_RANGE for that slot alone', () => {
    const s = scenario({ edit: userRests });
    const questions = ask(s, [fB1, fB2]);
    const listed = questions.map((q) => (q.findings ?? []).map((f) => [f.code, f.scope]));
    assert.deepEqual(listed.sort((p, q) => (JSON.stringify(p) < JSON.stringify(q) ? -1 : 1)), [
      [['REST_OUTSIDE_RANGE', { session: 'B', slot: 'B1' }]],
      [['REST_OUTSIDE_RANGE', { session: 'B', slot: 'B2' }]],
    ]);
  });

  test('ids stay the same while C is unchanged and change with it', () => {
    const first = ask(scenario({ edit: userRests }), [fB1, fB2]).map((q) => q.id);
    assert.deepEqual(ask(scenario({ edit: userRests }), [fB1, fB2]).map((q) => q.id), first);
    const renamed = scenario({ edit: userRests, changes: (plan) => ({ B: currentOf(plan, 'B', LATER, (c) => { c.title = 'Lower B'; }) }) });
    const again = ask(renamed, [fB1, fB2]).map((q) => q.id);
    assert.equal(again.filter((id) => first.includes(id)).length, 0, 'a different C gives different ids');
  });

  test('an accepted finding fails nothing and asks nothing', () => {
    const s = scenario({ edit: userRests });
    assert.deepEqual(ask(s, [{ ...fB1, accepted: true }]), []);
  });

  test('"Put plan\'s back" priced by the caller\'s trial (7 item 23; progression design edge case 79: the plan\'s longer rest takes the session past its cap): the question and that option say the session would be reshaped to fit; the order and the id stay', () => {
    const s = scenario({ edit: userRests });
    const plain = only(ask(s, [fB2]), 'validator');
    const q = only(ask(s, [fB2], { price: RESHAPED }), 'validator');
    assert.deepEqual(labelsOf(q), [KEEP, PUT_BACK]);
    assert.match(q.text, /reshape/i);
    assert.match(optionOf(q, PUT_BACK).description, /reshape/i);
    assert.doesNotMatch(optionOf(q, KEEP).description, /reshape/i);
    assert.equal(q.id, plain.id, 'the id is 2.3.10\'s, whatever the trial says');
    assertAskable(q);
  });

  test('a trial whose plan rest fits the cap, or no trial: nothing is said about reshaping', () => {
    const s = scenario({ edit: userRests });
    for (const x of [{}, { price: () => ({ reshaped: false }) }]) {
      const q = only(ask(s, [fB2], x), 'validator');
      assert.doesNotMatch(q.text, /reshape/i);
      assert.doesNotMatch(optionOf(q, PUT_BACK).description, /reshape/i);
    }
  });
});

describe('one value, one question: every code an adopted edit fails, options by the strictest class (2.3.10; 7 item 15; DESIGN.md 8.1 changes 78 and 97)', () => {
  const competing = finding('SUPERSET_COMPETING', 'decision', PAIR);
  const heavy = finding('SUPERSET_HEAVY', 'decision', PAIR, { reason: 'excluded_main_class' });
  const declined = finding('SUPERSET_DECLINED', 'decision', PAIR);

  test('Bench Press (Barbell) paired in the app with a triceps pushdown competes and holds a database-main barbell lift: one question listing both codes, "Put plan\'s back" first, then "Keep my change"', () => {
    const s = scenario({ edit: benchAndPushdown, changes: pairedInApp });
    assert.deepEqual(s.report.questions, []);
    const q = only(ask(s, [competing, heavy]), 'validator');
    assert.deepEqual(codesOf(q), ['SUPERSET_COMPETING', 'SUPERSET_HEAVY']);
    assert.deepEqual(labelsOf(q), [PUT_BACK, KEEP]);
    assertAskable(q);
    for (const f of q.findings) assert.deepEqual(f.scope, PAIR, 'every listed code keeps the pair\'s {session, slots}');
  });

  test('under supersets "no" from an earlier run it also fails SUPERSET_DECLINED: still one question, now listing three codes, "Put plan\'s back" first', () => {
    const s = scenario({ edit: benchAndPushdown, changes: pairedInApp, headProfile: { supersets: 'no' }, candidateEdit: (c) => { c.profile.supersets = 'no'; } });
    const q = only(ask(s, [competing, heavy, declined]), 'validator');
    assert.deepEqual(codesOf(q), ['SUPERSET_COMPETING', 'SUPERSET_DECLINED', 'SUPERSET_HEAVY']);
    assert.deepEqual(labelsOf(q), [PUT_BACK, KEEP]);
  });

  test('a competing pair alone is a decision on how the user trains: "Keep my change" first (7 item 23)', () => {
    const s = scenario({ edit: benchAndPushdown, changes: pairedInApp });
    const q = only(ask(s, [competing]), 'validator');
    assert.deepEqual(labelsOf(q), [KEEP, PUT_BACK]);
  });

  test('an adopted swap that fails C2 and C16 at once: one question, "Put plan\'s back" and "Drop it" only (safety is never kept)', () => {
    const s = scenario({ changes: rdlSwappedFor(T.SEATED_LEG_CURL) });
    const scope = { session: 'B', slot: 'B4' };
    const q = only(ask(s, [finding('INJURY_EXCLUDED', 'block', scope, { reason: 'injury_stress' }), finding('REST_OUTSIDE_RANGE', 'decision', scope)]), 'validator');
    assert.deepEqual(codesOf(q), ['INJURY_EXCLUDED', 'REST_OUTSIDE_RANGE']);
    assert.deepEqual(labelsOf(q), [PUT_BACK, DROP]);
    assertAskable(q);
  });

  test('another block on an adopted swap (equipment lost): "Put plan\'s back" first, then "Keep mine unmanaged"', () => {
    const s = scenario({ changes: rdlSwappedFor(T.SEATED_LEG_CURL) });
    const q = only(ask(s, [finding('EQUIPMENT_UNAVAILABLE', 'block', { session: 'B', slot: 'B4' })]), 'validator');
    assert.deepEqual(labelsOf(q), [PUT_BACK, UNMANAGED]);
  });

  test('Stage 6 p9 C-02: a pair formed in the app is the one question called a superset', () => {
    const s = scenario({ edit: benchAndPushdown, changes: pairedInApp });
    const q = only(ask(s, [competing], { volume: { db: toyDb(), taxonomy: TAXONOMY, rules: R } }), 'validator');
    assert.equal(q.text, "In session A, the superset you formed in the app does not pass the plan's checks: the superset's exercises work the same muscles or joints.");
  });

  test('Stage 6 p9 C-02: an exercise swapped into a plan pair is named as that change, not as a superset from the app', () => {
    const s = scenario({ changes: (plan) => ({ A: currentOf(plan, 'A', LATER, (c) => { const curl = exOf(c, T.CURL); curl.templateId = T.FACE_PULL; }) }) });
    const swap = s.rebased.adopted.find((a) => a.kind === 'swap');
    assert.ok(swap, 'the premise: an adopted swap');
    const pair = { session: 'A', slots: ['A3', swap.scope.slot] };
    const q = only(ask(s, [finding('SUPERSET_COMPETING', 'decision', pair)]), 'validator');
    assert.equal(q.text, "In session A, your change to Face Pull in the app does not pass the plan's checks: the superset's exercises work the same muscles or joints.");
  });

  test('an adopted 90-second rest on a compound under [120, 180]: "Keep my change" first; its id comes from the diff item, not from the finding\'s scope', () => {
    const s = scenario({ changes: (plan) => ({ B: currentOf(plan, 'B', LATER, (c) => { exOf(c, T.RDL).restSeconds = 90; }) }) });
    const f = finding('REST_OUTSIDE_RANGE', 'decision', { session: 'B', slot: 'B2' }, { restSeconds: 90, range: [120, 180] });
    const q = only(ask(s, [f]), 'validator');
    assert.deepEqual(labelsOf(q), [KEEP, PUT_BACK]);
    const C = currentOf(s.plan, 'B', LATER, (c) => { exOf(c, T.RDL).restSeconds = 90; });
    assert.notEqual(q.id, designQuestionId({ kind: 'validator', routineId: 'routine-B', itemKeys: [findingKey(f)], current: C }), 'the finding-key rule is for values no diff item raised');
  });
});

describe('the last managed exercise of a session (2.3.10; 7 item 21; DESIGN.md 8.11)', () => {
  /** Session C reduced to Bench alone, which the user swapped in the app for Chest Press (Machine), slot C1. */
  const lonely = () => scenario({
    edit: (spec) => { spec.sessions[2].slots = spec.sessions[2].slots.slice(0, 1); },
    changes: (plan) => ({ C: currentOf(plan, 'C', LATER, (c) => { c.exercises[0] = { templateId: T.CHEST_PRESS, trackKey: null, supersetId: null, restSeconds: 120, note: null, sets: [0, 1, 2].map(() => nset('normal', 50, null, [10, 12])) }; }) }),
  });

  test('the swap-in is session C\'s only managed exercise (slot C1)', () => {
    const s = lonely();
    const managed = s.candidate.prescription.sessions.find((x) => x.key === 'C').slots.filter((x) => x.managed);
    assert.deepEqual(managed.map((x) => x.key), ['C1']);
  });

  test('another block: "Not now" replaces "Keep mine unmanaged"', () => {
    const q = only(ask(lonely(), [finding('EQUIPMENT_UNAVAILABLE', 'block', { session: 'C', slot: 'C1' })]), 'validator');
    assert.deepEqual(labelsOf(q), [PUT_BACK, NOT_NOW]);
    assertAskable(q);
  });

  test('a safety failure: "Not now" replaces "Drop it"', () => {
    const q = only(ask(lonely(), [finding('INJURY_EXCLUDED', 'block', { session: 'C', slot: 'C1' }, { reason: 'injury_pattern' })]), 'validator');
    assert.deepEqual(labelsOf(q), [PUT_BACK, NOT_NOW]);
  });

  test('an injury check on the session\'s only managed exercise, a custom template swapped in for Bench: "Doesn\'t bother it", "Put plan\'s back" (Bench stood there), then "Not now" instead of "Drop it"', () => {
    const s = scenario({
      edit: (spec) => { spec.sessions[2].slots = spec.sessions[2].slots.slice(0, 1); },
      changes: (plan) => ({ C: currentOf(plan, 'C', LATER, (c) => { c.exercises[0] = { templateId: CUSTOM_TEMPLATE, trackKey: null, supersetId: null, restSeconds: 120, note: null, sets: [0, 1, 2].map(() => nset('normal', 40, null, [10, 12])) }; }) }),
      candidateEdit: (c) => { c.profile.injuries = structuredClone(KNEE_AND_BACK); },
    });
    const managed = s.candidate.prescription.sessions.find((x) => x.key === 'C').slots.filter((x) => x.managed);
    assert.deepEqual(managed.map((x) => [x.key, x.entryId]), [['C1', null]], 'the premise: the swap-in, outside the database, is session C\'s only managed exercise');
    const q = only(ask(s, [finding('INJURY_NOT_CLEARED', 'block', { session: 'C', slot: 'C1' }, { regions: ['knee', 'lower_back'] })]), 'injury-check');
    assert.deepEqual(labelsOf(q), [CLEARS, PUT_BACK, NOT_NOW]);
    assert.equal(recommendedLabel(q), CLEARS);
    assertAskable(q);
  });
});

describe('injury-check: one question per exercise outside the database, naming every region it is not cleared for (2.3.10; DESIGN.md 8.11)', () => {
  const notCleared = (slot, regions) => finding('INJURY_NOT_CLEARED', 'block', { session: 'B', slot }, { regions });
  const injured = (c) => { c.profile.injuries = structuredClone(KNEE_AND_BACK); };

  test('a custom template swapped in for RDL with knee and lower-back injuries reported: one injury-check naming both, "Doesn\'t bother it" first, "Put plan\'s back" (a plan exercise stood there), "Drop it"', () => {
    const s = scenario({ changes: rdlSwappedFor(CUSTOM_TEMPLATE), candidateEdit: injured });
    const slot = s.candidate.prescription.sessions.find((x) => x.key === 'B').slots.find((x) => x.templateId === CUSTOM_TEMPLATE);
    assert.deepEqual([slot.key, slot.entryId], ['B4', null], 'a slot outside the database');
    const questions = ask(s, [notCleared('B4', ['lower_back', 'knee'])]);
    assert.deepEqual(kindsOf(questions), ['injury-check'], 'an injury check, never a validator question for the same finding');
    const [q] = questions;
    assert.equal(q.header, 'Injury');
    assert.deepEqual(labelsOf(q), [CLEARS, PUT_BACK, DROP]);
    assert.equal(recommendedLabel(q), CLEARS);
    assert.deepEqual([q.session, q.routineId], ['B', 'routine-B']);
    assertAskable(q);
  });

  test('its id is 2.3.10\'s over the one item key INJURY_CHECK:{"regions":["knee","lower_back"],"slot":"B4"}', () => {
    const s = scenario({ changes: rdlSwappedFor(CUSTOM_TEMPLATE), candidateEdit: injured });
    const [q] = ask(s, [notCleared('B4', ['lower_back', 'knee'])]);
    const C = rdlSwappedFor(CUSTOM_TEMPLATE)(s.plan).B;
    assert.equal(q.id, designQuestionId({ kind: 'injury-check', routineId: 'routine-B', itemKeys: ['INJURY_CHECK:{"regions":["knee","lower_back"],"slot":"B4"}'], current: C }));
  });

  test('an exercise added in the app outside the database: "Doesn\'t bother it" and "Drop it", no "Put plan\'s back" (no plan exercise stood there)', () => {
    const s = scenario({
      changes: (plan) => ({ B: currentOf(plan, 'B', LATER, (c) => { c.exercises.push({ templateId: CUSTOM_TEMPLATE, trackKey: null, supersetId: null, restSeconds: 60, note: null, sets: [0, 1, 2].map(() => nset('normal', 20, null, [10, 12])) }); }) }),
      candidateEdit: injured,
    });
    const q = only(ask(s, [notCleared('B4', ['knee', 'lower_back'])]), 'injury-check');
    assert.deepEqual(labelsOf(q), [CLEARS, DROP]);
  });

  test('two exercises outside the database in one routine: two injury checks with different ids', () => {
    const s = scenario({
      changes: (plan) => ({
        B: currentOf(plan, 'B', LATER, (c) => {
          c.exercises[2] = { templateId: CUSTOM_TEMPLATE, trackKey: null, supersetId: null, restSeconds: 60, note: null, sets: [0, 1, 2].map(() => nset('normal', 30, null, [10, 12])) };
          c.exercises.push({ templateId: CUSTOM_TEMPLATE_2, trackKey: null, supersetId: null, restSeconds: 60, note: null, sets: [0, 1, 2].map(() => nset('normal', 40, null, [10, 12])) });
        }),
      }),
      candidateEdit: injured,
    });
    const keys = s.candidate.prescription.sessions.find((x) => x.key === 'B').slots.filter((x) => x.entryId === null).map((x) => x.key).sort();
    assert.equal(keys.length, 2, 'two slots outside the database');
    const questions = ask(s, keys.map((k) => notCleared(k, ['knee', 'lower_back'])));
    assert.deepEqual(kindsOf(questions), ['injury-check', 'injury-check']);
    assert.notEqual(questions[0].id, questions[1].id);
  });

  test('the same slot failing an injury check and another block gets both questions: the injury check and one validator question', () => {
    const s = scenario({ changes: rdlSwappedFor(CUSTOM_TEMPLATE), candidateEdit: injured });
    const questions = ask(s, [notCleared('B4', ['knee', 'lower_back']), finding('EXERCISE_EXCLUDED', 'block', { session: 'B', slot: 'B4' }, { reason: 'must_exclude' })]);
    assert.deepEqual(kindsOf(questions).sort(), ['injury-check', 'validator']);
    assert.deepEqual(codesOf(questions.find((q) => q.kind === 'validator')), ['EXERCISE_EXCLUDED']);
  });
});

describe('SUPERSET_DECLINED: which decline the pair is kept against (2.3.10; progression design 2.16 step 3, edge case 78; DESIGN.md 8.1 changes 107 and 113)', () => {
  /** RDL and Lying Leg Curl, a pair the user formed in the app in an earlier run (supersetSource user, B and C agree). */
  function userPair(spec) {
    const b = spec.sessions[1];
    b.slots[2] = { ...b.slots[2], ss: 0, ssSource: 'user' };
    b.slots[3] = { ...b.slots[3], ss: 0, ssSource: 'user' };
  }
  const declinedB = finding('SUPERSET_DECLINED', 'decision', { session: 'B', slots: ['B2', 'B3'] });

  function checkinDeclined() {
    return scenario({ edit: userPair, headProfile: { supersets: 'if_needed' }, candidateEdit: (c) => { c.profile.supersets = 'no'; } });
  }

  function earlierDecline() {
    return scenario({
      headProfile: { supersets: 'no' },
      changes: (plan) => ({ B: currentOf(plan, 'B', LATER, (c) => { exOf(c, T.RDL).supersetId = 0; exOf(c, T.LEG_CURL).supersetId = 0; }) }),
      candidateEdit: (c) => { c.profile.supersets = 'no'; },
    });
  }

  test('this run\'s check-in set supersets to "no" against the user\'s earlier pair: "Put plan\'s back" first (the user\'s newer answer)', () => {
    const s = checkinDeclined();
    const q = only(ask(s, [declinedB]), 'validator');
    assert.deepEqual(labelsOf(q), [PUT_BACK, KEEP]);
    assert.equal(q.id, designQuestionId({ kind: 'validator', routineId: 'routine-B', itemKeys: [findingKey(declinedB)], current: unchangedC(s.plan, 'B') }));
  });

  test('a pair formed in the app under a "no" of an earlier run: "Keep my change" first', () => {
    const q = only(ask(earlierDecline(), [declinedB]), 'validator');
    assert.deepEqual(labelsOf(q), [KEEP, PUT_BACK]);
  });

  test('"Put plan\'s back" on the pair priced as reshaping the session (edge case 79: the split costs the time the pair saved): the question and that option say so, and "Put plan\'s back" stays first', () => {
    const q = only(ask(checkinDeclined(), [declinedB], { price: RESHAPED }), 'validator');
    assert.deepEqual(labelsOf(q), [PUT_BACK, KEEP]);
    assert.match(q.text, /reshape/i);
    assert.match(optionOf(q, PUT_BACK).description, /reshape/i);
    assert.doesNotMatch(optionOf(q, KEEP).description, /reshape/i);
  });

  test('the two "Keep my change" options say different things: keep the pair alone with supersets left at "no", or keep it and allow supersets', () => {
    const keepNow = only(ask(checkinDeclined(), [declinedB]), 'validator').options.find((o) => o.label === KEEP);
    const keepEarlier = only(ask(earlierDecline(), [declinedB]), 'validator').options.find((o) => o.label === KEEP);
    assert.equal(typeof keepNow.description, 'string');
    assert.equal(typeof keepEarlier.description, 'string');
    assert.notEqual(keepNow.description, keepEarlier.description);
  });
});

describe('an adopted edit whose findings lie beyond its own slots: a track another session shares, a reorder, a muscle\'s weekly sets (2.3.10 "one question per value"; DESIGN.md section 9 "At recalculation", 6c)', () => {
  /** Session C's first exercise on A0's Bench track: one track, two slots in two sessions (6c). */
  const sharedBench = (spec) => { spec.sessions[2].slots[0] = { ...spec.sessions[0].slots[0], key: 'C0' }; };
  const addSet = (c, templateId) => { const e = exOf(c, templateId); e.sets.push(structuredClone(e.sets.at(-1))); };
  const benchSetAdded = (plan) => ({ A: currentOf(plan, 'A', LATER, (c) => addSet(c, T.BENCH)) });
  // Past the 45-minute cap itself (46 min); `withinCap` is past only the plan's margin (44.95 min against the 42 min a
  // 45-minute cap leaves), which "Keep my change" may keep (Stage 6 finding P2-04).
  const cap = (session) => finding('CAP_TOO_SHORT', 'decision', { session }, { estimatedSec: 2760, budgetSec: 2520, capMin: 45 });
  const withinCap = (session) => finding('CAP_TOO_SHORT', 'decision', { session }, { estimatedSec: 2697, budgetSec: 2520, capMin: 45 });
  const chestHigh = finding('VOLUME_ABOVE_CEILING', 'decision', { muscle: 'chest' }, { sets: 11, ceiling: 10 });
  const hamstringsLow = finding('VOLUME_BELOW_FLOOR', 'decision', { muscle: 'hamstrings' }, { sets: 5, floor: 6 });

  /** 4.9's volume context with anatomy for the two exercises the edits touch (the toy database has none). */
  function volumeCtx() {
    const db = toyDb();
    db.entries.get('bench_press_barbell').muscles = { primary: ['chest'], secondary: ['front_delts', 'triceps'], emphasis: [] };
    db.entries.get('lying_leg_curl_machine').muscles = { primary: ['hamstrings'], secondary: [], emphasis: [] };
    return { db, taxonomy: TAXONOMY, rules: R };
  }

  /** The same set added to Bench in A and in C: both slots of the shared track edited alike, so they keep one track. */
  const benchSetAddedInBoth = (plan) => ({ ...benchSetAdded(plan), C: currentOf(plan, 'C', LATER, (c) => addSet(c, T.BENCH)) });

  test('Stage 6 P2 N2: a set added in A to a track C shares moves A0 to a track of its own; C keeps the track, so a finding in C is not the edit\'s and nothing is asked', () => {
    const s = scenario({ edit: sharedBench, changes: benchSetAdded });
    const head = s.plan.prescription.tracks['tr-79D0BB3A-1'];
    assert.deepEqual(s.rebased.adopted.map((a) => [a.kind, a.scope, a.splitFrom]), [['sets', { session: 'A', slot: 'A0', trackId: 'tr-79D0BB3A-2' }, 'tr-79D0BB3A-1']], 'the premise: the adopted set count is on A0\'s own track');
    assert.deepEqual(s.rebased.plan.prescription.tracks['tr-79D0BB3A-1'].rx, head.rx, 'C0 keeps the track as it was');
    assert.equal(s.rebased.plan.prescription.tracks['tr-79D0BB3A-2'].rx.sets, head.rx.sets + 1);
    assert.deepEqual(ask(s, [cap('C')]), []);
    const q = only(ask(s, [cap('A')]), 'validator');
    assert.deepEqual([q.session, q.routineId, q.slots], ['A', 'routine-A', ['A0']]);
    assert.deepEqual(q.findings, [{ code: 'CAP_TOO_SHORT', scope: { session: 'A' } }]);
    assert.deepEqual(labelsOf(q), [PUT_BACK, UNMANAGED]);
    assertAskable(q);
  });

  test('a set added alike in A and in C keeps the shared track: a finding in C past its cap is the edit of both sessions, and A\'s question names session C; "Put plan\'s back" first', () => {
    const s = scenario({ edit: sharedBench, changes: benchSetAddedInBoth });
    assert.deepEqual(s.rebased.adopted.map((a) => [a.kind, a.scope]), [
      ['sets', { session: 'A', slot: 'A0', trackId: 'tr-79D0BB3A-1' }],
      ['sets', { session: 'C', slot: 'C0', trackId: 'tr-79D0BB3A-1' }],
    ], 'the premise: one adopted set count in each session, on the one shared track');
    const questions = ask(s, [cap('C')]).filter((q) => q.kind === 'validator');
    assert.deepEqual(questions.map((q) => [q.session, q.slots]), [['A', ['A0']], ['C', ['C0']]]);
    const q = questions[0];
    assert.deepEqual(q.findings, [{ code: 'CAP_TOO_SHORT', scope: { session: 'C' } }]);
    assert.deepEqual(labelsOf(q), [PUT_BACK, UNMANAGED]);
    assert.match(q.text, /session C, which has the same exercise, would take about 46 minutes, past your 45-minute limit/);
    assertAskable(q);
  });

  test('the edit\'s findings in A and in C, and a muscle it takes past its ceiling, form one question listing them all, with the id of the edit\'s diff item', () => {
    const s = scenario({ edit: sharedBench, changes: benchSetAddedInBoth });
    const alone = only(ask(s, [cap('A')]).filter((q) => q.session === 'A'), 'validator');
    const q = ask(s, [cap('A'), cap('C'), chestHigh]).find((x) => x.kind === 'validator' && x.session === 'A');
    assert.deepEqual(codesOf(q), ['CAP_TOO_SHORT', 'CAP_TOO_SHORT', 'VOLUME_ABOVE_CEILING']);
    assert.equal(q.id, alone.id, 'one value, one question, whatever it fails');
    assert.match(q.text, /the session would take about 46 minutes, past your 45-minute limit;.*session C, which has the same exercise, would take about 46 minutes/, 'its own session first, then the other session by name, each with its estimate and the cap');
    assert.match(q.text, /chest/, 'the muscle by name');
    const C = currentOf(s.plan, 'A', LATER, (c) => addSet(c, T.BENCH));
    const own = s.rebased.adopted.find((a) => a.scope.session === 'A');
    assert.equal(q.id, designQuestionId({ kind: 'validator', routineId: 'routine-A', itemKeys: own.items, current: C }));
  });

  test('Stage 6 P2-04: the set added in A takes A past the plan\'s margin but not past the 45-minute cap: "Keep my change" first, recording A\'s estimate as the decision\'s value; the text gives the numbers', () => {
    const s = scenario({ edit: sharedBench, changes: benchSetAdded });
    const q = only(ask(s, [withinCap('A')]), 'validator');
    assert.deepEqual([q.session, q.slots, codesOf(q)], ['A', ['A0'], ['CAP_TOO_SHORT']]);
    assert.deepEqual(labelsOf(q), [KEEP, PUT_BACK]);
    assert.equal(recommendedLabel(q), KEEP);
    assert.deepEqual(q.findings, [{ code: 'CAP_TOO_SHORT', scope: { session: 'A' }, value: 2697 }], 'the value the validator\'s decisionFor records');
    assert.deepEqual(q.findings[0], { code: 'CAP_TOO_SHORT', scope: { session: 'A' }, value: decisionFor(withinCap('A'), { choice: 'keep', at: '2026-11-25' }).value });
    assert.match(q.text, /the session would take about 45 minutes, within your 45-minute limit but past the 42 minutes the plan allows/);
    assert.match(optionOf(q, KEEP).description, /Session A keeps its estimate of 45 minutes, within your 45-minute limit/);
    assertAskable(q);
  });

  test('Stage 6 P2-04: within the cap in A, past it in C (both sessions edited alike), the edit cannot be kept: "Put plan\'s back" first, then "Keep mine unmanaged", and no value is listed', () => {
    const s = scenario({ edit: sharedBench, changes: benchSetAddedInBoth });
    const q = ask(s, [withinCap('A'), cap('C')]).find((x) => x.kind === 'validator' && x.session === 'A');
    assert.deepEqual(labelsOf(q), [PUT_BACK, UNMANAGED]);
    assert.deepEqual(q.findings, [{ code: 'CAP_TOO_SHORT', scope: { session: 'A' } }, { code: 'CAP_TOO_SHORT', scope: { session: 'C' } }]);
    assert.match(q.text, /within your 45-minute limit but past the 42 minutes the plan allows/);
    assert.match(q.text, /session C, which has the same exercise, would take about 46 minutes, past your 45-minute limit/);
  });

  test('Stage 6 P2-04: within the cap in C for a set added alike in A and C, the question in A lists C\'s estimate as its value and says so', () => {
    const s = scenario({ edit: sharedBench, changes: benchSetAddedInBoth });
    const q = ask(s, [withinCap('C')]).find((x) => x.kind === 'validator' && x.session === 'A');
    assert.deepEqual(labelsOf(q), [KEEP, PUT_BACK]);
    assert.deepEqual(q.findings, [{ code: 'CAP_TOO_SHORT', scope: { session: 'C' }, value: 2697 }]);
    assert.match(q.text, /session C, which has the same exercise, would take about 45 minutes, within your 45-minute limit/);
    assert.match(optionOf(q, KEEP).description, /Session C keeps its estimate of 45 minutes/);
  });

  test('Stage 6 P2-04: within the cap of an accepted CAP_OVERRIDE (the finding\'s capMin), past the profile\'s own cap, the edit may be kept', () => {
    const s = scenario({ edit: sharedBench, changes: benchSetAdded });
    const overridden = finding('CAP_TOO_SHORT', 'decision', { session: 'A' }, { estimatedSec: 3000, budgetSec: 2880, capMin: 50 });
    const q = only(ask(s, [overridden]), 'validator');
    assert.deepEqual(labelsOf(q), [KEEP, PUT_BACK]);
    assert.deepEqual(q.findings, [{ code: 'CAP_TOO_SHORT', scope: { session: 'A' }, value: 3000 }]);
  });

  test('Stage 6 P2-04: a within-cap C5 with a code that cannot be kept takes that code\'s class, and with a heavy pair code "Put plan\'s back" stays first', () => {
    const s = scenario({ edit: sharedBench, changes: benchSetAdded });
    const withCeiling = only(ask(s, [withinCap('A'), chestHigh]), 'validator');
    assert.deepEqual(labelsOf(withCeiling), [PUT_BACK, UNMANAGED]);
    assert.deepEqual(withCeiling.findings.map((f) => Object.keys(f).sort()), [['code', 'scope'], ['code', 'scope']], 'no value without "Keep my change"');
  });

  test('a session that holds no slot of the edited track is not the edit\'s: nothing is asked for B, nor for C when C0 has a track of its own', () => {
    assert.deepEqual(ask(scenario({ edit: sharedBench, changes: benchSetAdded }), [cap('B')]), []);
    assert.deepEqual(ask(scenario({ changes: benchSetAdded }), [cap('C')]), []);
  });

  test('a set added to Bench takes chest past its weekly ceiling: one question in A about that edit', () => {
    const q = only(ask(scenario({ changes: benchSetAdded }), [chestHigh]), 'validator');
    assert.deepEqual([q.session, q.routineId, q.slots], ['A', 'routine-A', ['A0']]);
    assert.deepEqual(q.findings, [{ code: 'VOLUME_ABOVE_CEILING', scope: { muscle: 'chest' } }]);
    assert.deepEqual(labelsOf(q), [PUT_BACK, UNMANAGED]);
    assert.match(q.text, /chest/);
    assertAskable(q);
  });

  test('a raised set count is never asked about for a floor, nor a lowered one for a ceiling', () => {
    const s = scenario({ changes: (plan) => ({ ...benchSetAdded(plan), B: currentOf(plan, 'B', LATER, (c) => { exOf(c, T.LEG_CURL).sets.pop(); }) }) });
    assert.deepEqual(s.rebased.adopted.map((a) => [a.kind, a.scope.slot, a.from.sets, a.to.sets]), [['sets', 'A0', 3, 4], ['sets', 'B3', 3, 2]], 'the premise');
    assert.deepEqual(ask(s, [chestHigh]).map((q) => [q.session, q.slots]), [['A', ['A0']]]);
    assert.deepEqual(ask(s, [hamstringsLow]).map((q) => [q.session, q.slots]), [['B', ['B3']]]);
  });

  test('sets added in A and in B: with x.volume only the exercise that credits the muscle is asked about; without it, both are', () => {
    const s = scenario({ changes: (plan) => ({ ...benchSetAdded(plan), B: currentOf(plan, 'B', LATER, (c) => addSet(c, T.LEG_CURL)) }) });
    assert.deepEqual(ask(s, [chestHigh], { volume: volumeCtx() }).map((q) => [q.session, q.slots]), [['A', ['A0']]]);
    assert.deepEqual(ask(s, [chestHigh]).map((q) => [q.session, q.slots]), [['A', ['A0']], ['B', ['B3']]]);
  });

  test('a reorder that puts Incline Bench between the Lateral Raise and Curl pair fails C17\'s adjacency: one question about the reorder, for the pair\'s slots', () => {
    const s = scenario({ changes: (plan) => ({ A: currentOf(plan, 'A', LATER, (c) => { const [incline] = c.exercises.splice(2, 1); c.exercises.splice(3, 0, incline); }) }) });
    assert.deepEqual(s.rebased.adopted.map((a) => [a.kind, a.scope]), [['move', { session: 'A' }]], 'the premise: an adopted reorder, scoped to its session');
    const q = only(ask(s, [finding('SUPERSET_NOT_ADJACENT', 'block', { session: 'A', slots: ['A3', 'A4'] })]), 'validator');
    assert.deepEqual([q.session, q.slots, codesOf(q)], ['A', ['A3', 'A4'], ['SUPERSET_NOT_ADJACENT']]);
    assert.deepEqual(labelsOf(q), [PUT_BACK, UNMANAGED]);
    assertAskable(q);
  });

  test('a reorder that leaves the pair\'s neighbours as they were is not the cause of its finding', () => {
    const s = scenario({ changes: (plan) => ({ A: currentOf(plan, 'A', LATER, (c) => { const [row] = c.exercises.splice(1, 1); c.exercises.splice(0, 0, row); }) }) });
    assert.deepEqual(ask(s, [finding('SUPERSET_NOT_ADJACENT', 'block', { session: 'A', slots: ['A3', 'A4'] })]), []);
  });

  // Stage 6 finding p9 C-01: the time model (`time.mjs`) never reads a load, so an edit of weights alone never causes
  // C5's finding, whatever other edit of the session does; only a check that reads the load can be its finding.
  /** Fixture F reconciled on `changes` and rebased with every `value` question answered "Keep Hevy's numbers". */
  function keptValues(changes) {
    const plan = fixtureF();
    const report = reconcile(plan, workoutCache(), readsFor(plan, changes(plan)), reconcileCtx(plan));
    const picks = Object.fromEntries(report.questions.filter((q) => q.kind === 'value').map((q) => [q.id, optionOf(q, "Keep Hevy's numbers").id]));
    const rebased = rebase(plan, report, answersFor(plan, report, picks));
    return { plan, report, rebased, candidate: structuredClone(rebased.plan) };
  }
  const setAndRowWeight = (kg) => (plan) => ({ A: currentOf(plan, 'A', LATER, (c) => { addSet(c, T.BENCH); for (const set of exOf(c, T.ROW).sets) set.weightKg = kg; }) });

  for (const [kg, how] of [[72.5, 'a step up, adopted as an edit'], [75, 'two steps up, kept with "Keep Hevy\'s numbers"']]) {
    test(`Stage 6 p9 C-01: a set added to Bench and Row raised to ${kg} kg (${how}) in A, which then runs past its cap: only the set is asked about, and the weight stays adopted`, () => {
      const s = keptValues(setAndRowWeight(kg));
      assert.deepEqual(s.report.questions.map((q) => q.kind), kg === 75 ? ['value'] : [], 'the premise: a larger raise is asked about in phase 2');
      assert.deepEqual(s.rebased.adopted.map((a) => [a.kind, a.scope.slot]), [['sets', 'A0'], ['values', 'A1']], 'the premise: both edits adopted');
      const q = only(ask(s, [cap('A')], { volume: volumeCtx() }), 'validator');
      assert.deepEqual([q.session, q.slots, codesOf(q)], ['A', ['A0'], ['CAP_TOO_SHORT']]);
      assert.deepEqual(q.itemKeys, s.rebased.adopted[0].items, 'the set\'s diff item, never the weight\'s');
      assert.deepEqual(labelsOf(q), [PUT_BACK, UNMANAGED]);
      assert.equal(q.text, "In session A, your change to Bench Press (Barbell) in the app does not pass the plan's checks: the session would take about 46 minutes, past your 45-minute limit.");
      assertAskable(q);
    });
  }

  test('Stage 6 p9 C-01: the weight alone, with the session past its cap, is asked about for nothing', () => {
    const s = keptValues((plan) => ({ A: currentOf(plan, 'A', LATER, (c) => { for (const set of exOf(c, T.ROW).sets) set.weightKg = 72.5; }) }));
    assert.deepEqual(s.rebased.adopted.map((a) => a.kind), ['values']);
    assert.deepEqual(ask(s, [cap('A'), withinCap('A')]), []);
  });

  test('Stage 6 p9 C-01: a weight raised is still the cause of a finding whose check reads the load (C15, C23, the render)', () => {
    const s = keptValues(setAndRowWeight(72.5));
    const trackId = s.rebased.adopted.find((a) => a.kind === 'values').scope.trackId;
    for (const code of ['LOAD_NOT_ROUND', 'PROGRESSION_INVARIANT', 'RX_RENDER_FAILED']) {
      const q = only(ask(s, [finding(code, 'block', { trackId })], { volume: volumeCtx() }), 'validator');
      assert.deepEqual([q.session, q.slots], ['A', ['A1']], code);
      assert.match(q.text, /your change to Bent Over Row \(Barbell\) in the app does not pass/, code);
    }
  });

  test('Stage 6 p9 C-01: a weight changed with a set added on the same exercise is one edit, still asked about for the time', () => {
    const s = keptValues((plan) => ({ A: currentOf(plan, 'A', LATER, (c) => { addSet(c, T.ROW); for (const set of exOf(c, T.ROW).sets) set.weightKg = 72.5; }) }));
    assert.deepEqual(s.rebased.adopted.map((a) => [a.kind, a.scope.slot]), [['sets+values', 'A1']], 'the premise: one record');
    assert.deepEqual(only(ask(s, [cap('A')]), 'validator').slots, ['A1']);
  });

  test('Stage 6 p9 C-01: less assistance on Pull Up (Assisted) with a set added to Lat Pulldown in C: only the set is asked about', () => {
    const s = keptValues((plan) => ({ C: currentOf(plan, 'C', LATER, (c) => { addSet(c, T.LAT_PULLDOWN); for (const set of exOf(c, T.PULL_UP_ASSISTED).sets) set.weightKg = 15; }) }));
    assert.deepEqual(s.rebased.adopted.map((a) => [a.kind, a.scope.slot]), [['sets', 'C1'], ['values', 'C2']], 'the premise');
    assert.deepEqual(only(ask(s, [cap('C')]), 'validator').slots, ['C1']);
  });

  // Stage 6 finding p9 C-02: a question about more than one exercise names them; "superset" only for a pairing.
  test('Stage 6 p9 C-02: sets added to Bench and to Row in A, past its cap: one question naming both exercises, never a superset', () => {
    const s = scenario({ changes: (plan) => ({ A: currentOf(plan, 'A', LATER, (c) => { addSet(c, T.BENCH); addSet(c, T.ROW); }) }) });
    const q = only(ask(s, [cap('A')], { volume: volumeCtx() }), 'validator');
    assert.deepEqual(q.slots, ['A0', 'A1']);
    assert.equal(q.text, "In session A, your changes to Bench Press (Barbell) and Bent Over Row (Barbell) in the app do not pass the plan's checks: the session would take about 46 minutes, past your 45-minute limit.");
    assert.doesNotMatch(q.text, /superset/);
    assert.match(only(ask(s, [cap('A')]), 'validator').text, /^In session A, your changes to 2 exercises in the app do not pass the plan's checks: /, 'counted when a name is unknown');
  });

  test('Stage 6 p9 C-02: a reorder is named as the new exercise order, not as a superset', () => {
    const s = scenario({ changes: (plan) => ({ A: currentOf(plan, 'A', LATER, (c) => { const [incline] = c.exercises.splice(2, 1); c.exercises.splice(3, 0, incline); }) }) });
    const q = only(ask(s, [finding('SUPERSET_NOT_ADJACENT', 'block', { session: 'A', slots: ['A3', 'A4'] })]), 'validator');
    assert.equal(q.text, "In session A, your new exercise order in the app does not pass the plan's checks: the superset cannot stay laid out as it is.");
  });
});

describe('the medical prescription is a safety rule whatever its code (D-052; DESIGN.md 8.12 medicalPrescription; the reconciliation design 2.3.10 validator row; Stage 6 finding p6-health-flag S1)', () => {
  /** Hevy's routine-B with every set of Romanian Deadlift (B2) edited in the app to a 3-5 range (no workout: an edit). */
  const rdlHeavy = (plan) => ({ B: currentOf(plan, 'B', LATER, (c) => { for (const set of exOf(c, T.RDL).sets) set.repRange = { start: 3, end: 5 }; }) });
  /** The profile answers of a medical reason (`failureRuledOutPlan`): `health`, `pregnancy`, `surgery`, `minor`, `older`. */
  const medicalProfile = (kind) => {
    const { health, population, experience } = failureRuledOutPlan(kind).profile;
    return { health, ...(population ? { population } : {}), ...(experience ? { experience } : {}) };
  };
  const volume = () => ({ db: toyDb(), taxonomy: TAXONOMY, rules: R });
  /** C18 as the validator raises it for the medical rule (validate.mjs `checkRepScheme`): scope `{trackId}`. */
  const repScheme = (trackId, problems, extra = {}) => finding('REP_SCHEME', 'block', { trackId }, { entryId: 'romanian_deadlift_barbell', problems, repRange: [3, 5], limit: 20, ...extra });
  const medical = (trackId, problems = ['medical_below_floor']) => repScheme(trackId, problems, { medicalFloor: 8 });
  const rdlTrack = (s) => {
    const edits = s.rebased.adopted.filter((a) => a.scope.slot === 'B2');
    assert.deepEqual(edits.map((a) => [a.kind, a.scope.session]), [['range', 'B']], 'the premise: the 3-5 range on B2 is one adopted range edit');
    return edits[0].scope.trackId;
  };
  const WHO = {
    health: 'your health answers keep',
    pregnancy: 'your health answers keep',
    surgery: 'your health answers keep',
    minor: 'for a lifter under 18 the plan keeps',
    older: 'for a lifter 65 or over who is new or coming back to training, the plan keeps',
  };
  const RULE = {
    medical_top_set: 'no heavy top set',
    medical_strength_reps: 'no strength-range reps',
    medical_below_floor: 'every rep range starts at 8 reps or more',
  };

  test('under a heart condition, Romanian Deadlift edited in the app to 3-5 fails C18\'s medical floor on its track: "Put plan\'s back" then "Drop it", never "Keep mine unmanaged" or "Keep my change"; the question is about B2, names the exercise and session B, and gives the health reason', () => {
    const s = scenario({ changes: rdlHeavy, headProfile: medicalProfile('health') });
    assert.deepEqual(s.report.questions, [], 'the sync asks nothing about a range edit');
    const trackId = rdlTrack(s);
    const q = only(ask(s, [medical(trackId)], { volume: volume() }), 'validator');
    assert.deepEqual(labelsOf(q), [PUT_BACK, DROP]);
    assert.equal(optionOf(q, UNMANAGED), undefined);
    assert.equal(optionOf(q, KEEP), undefined);
    assert.deepEqual([q.session, q.routineId, q.slot, q.slots], ['B', 'routine-B', 'B2', ['B2']]);
    assert.deepEqual(q.findings, [{ code: 'REP_SCHEME', scope: { trackId } }]);
    assert.equal(q.text, "In session B, your change to Romanian Deadlift (Barbell) in the app does not pass the plan's checks: your health answers keep every exercise at moderate weights (every rep range starts at 8 reps or more), so heavy low-rep sets cannot stay.");
    assert.doesNotMatch(q.text, /heart|medical|condition|clinic/i, 'the reason is the answers, never a diagnosis');
    assertAskable(q);
  });

  for (const kind of Object.keys(WHO)) {
    for (const problem of Object.keys(RULE)) {
      test(`${kind}: ${problem} is of the safety class, in that reason's words`, () => {
        const s = scenario({ changes: rdlHeavy, headProfile: medicalProfile(kind) });
        const q = only(ask(s, [medical(rdlTrack(s), [problem])], { volume: volume() }), 'validator');
        assert.deepEqual(labelsOf(q), [PUT_BACK, DROP]);
        assert.ok(q.text.includes(`${WHO[kind]} every exercise at moderate weights (${RULE[problem]}), so heavy low-rep sets cannot stay.`), q.text);
      });
    }
  }

  test('several medical problems on one finding are named once each, after one reason', () => {
    const s = scenario({ changes: rdlHeavy, headProfile: medicalProfile('minor') });
    const q = only(ask(s, [medical(rdlTrack(s), ['medical_strength_reps', 'medical_below_floor'])], { volume: volume() }), 'validator');
    assert.match(q.text, /: for a lifter under 18 the plan keeps every exercise at moderate weights \(no strength-range reps, every rep range starts at 8 reps or more\), so heavy low-rep sets cannot stay\.$/);
  });

  test('a medical problem next to the rule\'s other problems still makes the finding safety (the strictest class wins)', () => {
    const s = scenario({ changes: rdlHeavy, headProfile: medicalProfile('older') });
    const q = only(ask(s, [medical(rdlTrack(s), ['shown_above_20', 'medical_below_floor'])], { volume: volume() }), 'validator');
    assert.deepEqual(labelsOf(q), [PUT_BACK, DROP]);
  });

  test('on the session\'s last managed exercise, "Not now" replaces "Drop it" (C6, C26), and the text still gives the reason', () => {
    const s = scenario({ edit: (spec) => { spec.sessions[1].slots = spec.sessions[1].slots.slice(2, 3); }, changes: rdlHeavy, headProfile: medicalProfile('health') });
    const q = only(ask(s, [medical(rdlTrack(s))], { volume: volume() }), 'validator');
    assert.deepEqual(labelsOf(q), [PUT_BACK, NOT_NOW]);
    assert.match(q.text, /your change to Romanian Deadlift \(Barbell\) in the app does not pass the plan's checks: your health answers keep every exercise at moderate weights/);
    assertAskable(q);
  });

  test('control: without a medical problem the same edit\'s C18 finding (a range past the limit, no medical reason) stays of the other class, "Put plan\'s back" then "Keep mine unmanaged", and still names the exercise', () => {
    const s = scenario({ changes: rdlHeavy });
    const q = only(ask(s, [repScheme(rdlTrack(s), ['shown_above_20'])], { volume: volume() }), 'validator');
    assert.deepEqual(labelsOf(q), [PUT_BACK, UNMANAGED]);
    assert.equal(q.text, "In session B, your change to Romanian Deadlift (Barbell) in the app does not pass the plan's checks: the plan cannot keep it as it is.");
  });

  test('the name of a plan exercise comes from the database entry, else the catalog\'s template; without either the question says "an exercise"', () => {
    const s = scenario({ changes: rdlHeavy, headProfile: medicalProfile('health') });
    const f = medical(rdlTrack(s));
    const catalogOnly = { catalog: { templates: [{ id: T.RDL, title: 'RDL as Hevy shows it', type: 'weight_reps' }] } };
    assert.match(only(ask(s, [f], { volume: catalogOnly }), 'validator').text, /your change to RDL as Hevy shows it in the app/);
    assert.match(only(ask(s, [f]), 'validator').text, /your change to an exercise in the app/);
  });

  // Stage 6 finding s1 F4: the health side of the safety class (C3, C19) gives the medical reason in the same words,
  // never "your injury or health answers" for a lifter whose age keeps the plan moderate.
  const healthEffort = (trackId) => finding('HEALTH_EFFORT', 'block', { trackId }, { entryId: 'romanian_deadlift_barbell', rirMin: 1, minimum: 2 });
  for (const kind of Object.keys(WHO)) {
    test(`Stage 6 s1 F4: ${kind}: C3's HEALTH_EFFORT keeps every set short of failure, in that reason's words; safety class`, () => {
      const s = scenario({ changes: rdlHeavy, headProfile: medicalProfile(kind) });
      const q = only(ask(s, [healthEffort(rdlTrack(s))], { volume: volume() }), 'validator');
      assert.deepEqual(labelsOf(q), [PUT_BACK, DROP]);
      assert.equal(q.text, `In session B, your change to Romanian Deadlift (Barbell) in the app does not pass the plan's checks: ${WHO[kind]} every set at least 2 reps short of failure.`);
      assert.doesNotMatch(q.text, /injury|heart|medical|condition/i);
    });
  }

  test('Stage 6 s1 F4: C19\'s EFFORT refusing failure under a medical reason gives that reason; without one, the effort rule itself', () => {
    const effort = (trackId) => finding('EFFORT', 'block', { trackId }, { entryId: 'romanian_deadlift_barbell', problems: ['failure_not_allowed'] });
    const older = scenario({ changes: rdlHeavy, headProfile: medicalProfile('older') });
    const q = only(ask(older, [effort(rdlTrack(older))], { volume: volume() }), 'validator');
    assert.deepEqual(labelsOf(q), [PUT_BACK, DROP]);
    assert.match(q.text, /: for a lifter 65 or over who is new or coming back to training, the plan keeps every set short of failure\.$/);
    const healthy = scenario({ changes: rdlHeavy });
    const plain = only(ask(healthy, [effort(rdlTrack(healthy))], { volume: volume() }), 'validator');
    assert.match(plain.text, /: its effort target is outside what the plan allows for this exercise\.$/);
    assert.doesNotMatch(plain.text, /injury|health/);
  });

  test('Stage 6 s1 F4: C3\'s HEALTH_EXCLUDED for a lifter under 18 names the age group, not health answers', () => {
    const s = scenario({ changes: rdlSwappedFor(T.HACK_SQUAT), headProfile: medicalProfile('minor') });
    const q = only(ask(s, [finding('HEALTH_EXCLUDED', 'block', { session: 'B', slot: 'B4' }, { entryId: 'hack_squat_machine', skill: 'high', fatigue: null })], { volume: volume() }), 'validator');
    assert.deepEqual(labelsOf(q), [PUT_BACK, DROP]);
    assert.match(q.text, /: for a lifter under 18 the plan keeps high-skill and high-fatigue exercises out\.$/);
    const flagged = scenario({ changes: rdlSwappedFor(T.HACK_SQUAT), headProfile: medicalProfile('health') });
    assert.match(only(ask(flagged, [finding('HEALTH_EXCLUDED', 'block', { session: 'B', slot: 'B4' })]), 'validator').text, /: your health answers keep high-skill and high-fatigue exercises out\.$/);
  });
});

describe('validatorQuestions is pure', () => {
  test('it reads no clock, leaves its inputs unchanged and gives the same questions twice', () => {
    const s = scenario({ edit: userRests });
    const findings = deepFreeze([
      finding('REST_OUTSIDE_RANGE', 'decision', { session: 'B', slot: 'B1' }),
      finding('REST_OUTSIDE_RANGE', 'decision', { session: 'B', slot: 'B2' }),
    ]);
    deepFreeze(s);
    const first = withNoClock(() => validatorQuestions(s.candidate, s.report, s.rebased, findings, {}));
    assert.deepEqual(withNoClock(() => validatorQuestions(s.candidate, s.report, s.rebased, findings, {})), first);
  });
});
