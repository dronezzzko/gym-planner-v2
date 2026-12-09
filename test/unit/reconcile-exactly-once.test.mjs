/**
 * Exactly-once processing (DESIGN.md 4.13 `transitions`, `repairs`, and `reconcile`'s `nothingNew`; the
 * reconciliation design 2.3.2, 2.3.9, 2.8, 7 items 9, 10 and 16, E9 and E10; R-09-014, R-09-015, R-09-016).
 *
 * `decide` is injected as a spy, so the tests observe exactly which decisions are re-decided, from which state, on
 * which exposures and context. A repair is read as `{decisionId, result, stateAfter, ...}` (the decision id also
 * accepted as `decision` or `id`); `result` is 2.3.9's `superseded`, `not-rule-based`, `unverifiable`, `kept` or
 * `corrected` (the 4.3 example), and `repaired` for the silent state repair, which 2.3.9 does not name (the name of
 * engine/sync/reconcile.mjs's `Repair` type, which DESIGN.md 4.15 `recalculate` consumes). How the rebase applies
 * repairs to decisions and tracks is checked through `reconcile` (with `decide` in its context) and `rebase`.
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { EngineError } from '../../engine/util/errors.mjs';
import {
  ENGINE_VERSION,
  R,
  T,
  decideSpy,
  decisionOf,
  deepFreeze,
  exposureOf,
  fingerprintOf,
  fixtureF,
  ledgerEntry,
  live,
  liveEntries,
  readsFor,
  reconcileCtx,
  repairDecisionId,
  routineReport,
  currentOf,
  syncFn,
  tombstone,
  versionsOf,
  withNoClock,
  workout,
  workoutCache,
  wx,
} from './reconcile-fixtures.test.mjs';

const transitions = (...args) => syncFn('transitions')(...args);
const repairs = (...args) => syncFn('repairs')(...args);
const reconcile = (...args) => syncFn('reconcile')(...args);
const rebase = (...args) => syncFn('rebase')(...args);

const ACTIVE_FROM = '2026-11-21T10:00:00.000Z';

function kinds(list) {
  return list.map((t) => [t.id, t.kind]);
}

function bench(id, start, reps = [10, 9, 8], extra = {}) {
  return workout({
    id,
    routineId: 'routine-A',
    start,
    created: new Date(new Date(start).getTime() + 3_600_000).toISOString(),
    exercises: [wx(T.BENCH, reps.map((r) => [80, r]))],
    ...extra,
  });
}

describe('transitions: one fixture per row of the ledger state machine (2.3.2)', () => {
  const body = {
    '01': bench('w-01', '2026-11-22T18:00:00.000Z'),
    '02': bench('w-02', '2026-11-20T18:00:00.000Z'),
    '03': bench('w-03', '2026-11-22T18:00:00.000Z'),
    '04': bench('w-04', '2026-11-22T18:00:00.000Z'),
    '05': bench('w-05', '2026-11-22T18:00:00.000Z'),
    '06': bench('w-06', '2026-11-22T18:00:00.000Z'),
    '07': bench('w-07', '2026-11-22T18:00:00.000Z'),
    '08': bench('w-08', '2026-11-22T18:00:00.000Z'),
    '09': bench('w-09', '2026-11-22T18:00:00.000Z'),
    10: bench('w-10', '2026-11-22T18:00:00.000Z'),
    11: bench('w-11', '2026-11-22T18:00:00.000Z'),
  };
  const edited = (w) => ({ ...structuredClone(w), exercises: [{ ...structuredClone(w.exercises[0]), sets: w.exercises[0].sets.map((s, j) => ({ ...s, reps: j === 2 ? 7 : s.reps })) }] });
  const cache = workoutCache({
    'w-01': live(body['01']),
    'w-02': live(body['02']),
    'w-03': live(body['03']),
    'w-04': live(body['04']),
    'w-05': live(edited(body['05'])),
    'w-06': live(edited(body['06'])),
    'w-07': live(edited(body['07'])),
    'w-08': tombstone(body['08'], '2026-11-23T09:00:00.000Z'),
    'w-09': tombstone(body['09'], '2026-11-23T09:00:00.000Z'),
    'w-10': tombstone(body[10], '2026-11-23T09:00:00.000Z'),
    'w-11': tombstone(body[11], '2026-11-23T09:00:00.000Z'),
    'w-12': tombstone(null, '2026-11-23T09:00:00.000Z'),
  });
  const ledger = {
    'w-03': ledgerEntry(body['03'], { exposureKeys: ['w-03@A0'] }),
    'w-04': ledgerEntry(body['04'], { status: 'ignored', matchedVersion: null }),
    'w-05': ledgerEntry(body['05'], { exposureKeys: ['w-05@A0'] }),
    'w-06': ledgerEntry(body['06'], { status: 'ignored', matchedVersion: null }),
    'w-07': ledgerEntry(body['07'], { status: 'deleted', matchedVersion: null }),
    'w-08': ledgerEntry(body['08'], { exposureKeys: ['w-08@A0'] }),
    'w-09': ledgerEntry(body['09'], { status: 'ignored', matchedVersion: null }),
    'w-10': ledgerEntry(body[10], { status: 'deleted', matchedVersion: null }),
  };

  test('every row, in ascending id order', () => {
    assert.deepEqual(kinds(transitions(cache, ledger, ACTIVE_FROM)), [
      ['w-01', 'NEW'],
      ['w-02', 'PRE_PLAN'],
      ['w-03', 'SAME'],
      ['w-04', 'SAME'],
      ['w-05', 'AMENDED'],
      ['w-06', 'NEW'],
      ['w-07', 'NEW'],
      ['w-08', 'DELETED_AFTER_MATCH'],
      ['w-09', 'DELETED_IGNORED'],
      ['w-10', 'SAME'],
      ['w-11', 'SAME'],
      ['w-12', 'DELETED_UNSEEN'],
    ]);
  });

  test('an undeleted id (live again with a new fingerprint after the ledger recorded it deleted) is reported as an anomaly', () => {
    const list = transitions(cache, ledger, ACTIVE_FROM);
    assert.ok(list.find((t) => t.id === 'w-07').anomaly, 'w-07 carries an anomaly');
    for (const t of list.filter((x) => x.id !== 'w-07')) assert.ok(!t.anomaly, `${t.id} carries no anomaly`);
  });

  test('ids are processed in ascending code-unit order', () => {
    const c = workoutCache(liveEntries(bench('w-9', '2026-11-22T18:00:00.000Z'), bench('w-10', '2026-11-22T18:00:00.000Z'), bench('w-2', '2026-11-22T18:00:00.000Z')));
    assert.deepEqual(transitions(c, {}, ACTIVE_FROM).map((t) => t.id), ['w-10', 'w-2', 'w-9']);
  });

  test('pre-plan compares instants, never text: a start equal to activeFrom is NEW, a millisecond earlier is PRE_PLAN, in any timestamp form', () => {
    const c = workoutCache(liveEntries(bench('w-a', '2026-11-21T10:00:00.000Z'), bench('w-b', '2026-11-21T09:59:59.999Z')));
    for (const activeFrom of ['2026-11-21T10:00:00.000Z', '2026-11-21T10:00:00Z', '2026-11-21T11:00:00+01:00', '2026-11-21T05:00:00-05:00']) {
      assert.deepEqual(kinds(transitions(c, {}, activeFrom)), [['w-a', 'NEW'], ['w-b', 'PRE_PLAN']], activeFrom);
    }
  });

  test('a title-only edit keeps the fingerprint, so the workout stays SAME (E9a, E16)', () => {
    const original = bench('w-201', '2026-11-26T18:00:00.000Z', [10, 10, 10]);
    const retitled = structuredClone(original);
    retitled.exercises[0].title = 'Bench (comp grip)';
    retitled.updatedAt = '2026-11-28T08:00:00.000Z';
    assert.equal(fingerprintOf(retitled), fingerprintOf(original));
    const list = transitions(workoutCache({ 'w-201': live(retitled) }), { 'w-201': ledgerEntry(original, { exposureKeys: ['w-201@A0'] }) }, ACTIVE_FROM);
    assert.deepEqual(kinds(list), [['w-201', 'SAME']]);
  });

  test('transitions is pure: no clock, inputs unchanged, the same result whatever the key order', () => {
    const frozenCache = deepFreeze(structuredClone(cache));
    const frozenLedger = deepFreeze(structuredClone(ledger));
    const first = withNoClock(() => transitions(frozenCache, frozenLedger, ACTIVE_FROM));
    const reversed = { ...cache, workouts: Object.fromEntries(Object.entries(cache.workouts).reverse()) };
    const reversedLedger = Object.fromEntries(Object.entries(ledger).reverse());
    assert.deepEqual(kinds(transitions(reversed, reversedLedger, ACTIVE_FROM)), kinds(first));
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Exactly once: E9 (illustrative rule of section 3, ranges and steps of fixture F).

const OUT = {
  benchUp: { kind: 'LOAD_UP', load: 8250, target: 6, repRange: [6, 10], sets: 3 },
  benchHold: { kind: 'HOLD', load: 8000, target: 7, repRange: [6, 10], sets: 3 },
  lateralHold: { kind: 'HOLD', load: 1000, target: 12, repRange: [12, 15], sets: 3 },
  rowHold: { kind: 'HOLD', load: 7000, target: 11, repRange: [8, 12], sets: 3 },
  rowUp: { kind: 'LOAD_UP', load: 7250, target: 8, repRange: [8, 12], sets: 3 },
};

function withLoad(track, load, counters = {}) {
  const next = structuredClone(track);
  next.rx.load = load;
  next.counters = { ...next.counters, ...counters };
  return next;
}

/**
 * E9a's state: run-0003 processed w-201 (Bench A0, 80 x 10, 10, 10) and raised A0 to 82.5 kg. `edit` changes the
 * cache's current body; `decision` overrides fields of run-0003's decision.
 */
function e9a({ edit = (b) => { b.exercises[0].sets[2].reps = 7; }, decision = {}, planEdit = null, matchedVersion = 1 } = {}) {
  const plan = fixtureF(planEdit);
  const tracks = plan.prescription.tracks;
  const before = structuredClone(tracks['tr-79D0BB3A-1']);
  const original = bench('w-201', '2026-11-26T18:00:00.000Z', [10, 10, 10], { end: '2026-11-26T18:58:00.000Z', created: '2026-11-26T19:00:00.000Z' });
  const current = structuredClone(original);
  current.updatedAt = '2026-11-28T08:00:00.000Z';
  edit(current);
  const id = 'run-0003/tr-79D0BB3A-1';
  plan.runtime.ledger['w-201'] = ledgerEntry(original, { exposureKeys: ['w-201@A0'], matchedVersion });
  plan.runtime.exposures['w-201@A0'] = exposureOf(original, 'A0', 'tr-79D0BB3A-1', [[80, 10], [80, 10], [80, 10]], { decisionId: id });
  plan.runtime.decisions[id] = decisionOf({
    runId: 'run-0003',
    stateBefore: before,
    basis: ['w-201@A0'],
    outcome: OUT.benchUp,
    stateAfter: withLoad(before, 8250),
    context: { checkin: { sessionsFelt: 'about_right' } },
    ...decision,
  });
  tracks['tr-79D0BB3A-1'] = withLoad(before, 8250);
  const cache = workoutCache({ 'w-201': live(current, [original]) });
  return { plan, cache, id, before, original, current };
}

/** E9b's state: run-0005 matched w-205 (Lateral A3, 10 x 11, 10, 10; below 12): hold 10, streak 1; w-205 is deleted. */
function e9b({ withW206 = false } = {}) {
  const plan = fixtureF();
  const tracks = plan.prescription.tracks;
  const before = structuredClone(tracks['tr-422B08F1-1']);
  const w205 = workout({ id: 'w-205', routineId: 'routine-A', start: '2026-11-29T18:00:00.000Z', created: '2026-11-29T19:00:00.000Z', exercises: [wx(T.LATERAL, [[10, 11], [10, 10], [10, 10]], 0)] });
  const id = 'run-0005/tr-422B08F1-1';
  plan.runtime.runCounter = 5;
  plan.runtime.ledger['w-205'] = ledgerEntry(w205, { exposureKeys: ['w-205@A3'] });
  plan.runtime.exposures['w-205@A3'] = exposureOf(w205, 'A3', 'tr-422B08F1-1', [[10, 11], [10, 10], [10, 10]], { decisionId: id });
  plan.runtime.decisions[id] = decisionOf({ runId: 'run-0005', stateBefore: before, basis: ['w-205@A3'], outcome: OUT.lateralHold, stateAfter: withLoad(before, 1000, { belowStreak: 1 }) });
  tracks['tr-422B08F1-1'] = withLoad(before, 1000, { belowStreak: 1 });
  const entries = { 'w-205': tombstone(w205, '2026-11-30T09:00:00.000Z') };
  if (withW206) {
    entries['w-206'] = live(workout({ id: 'w-206', routineId: 'routine-A', start: '2026-12-01T18:00:00.000Z', created: '2026-12-01T19:00:00.000Z', exercises: [wx(T.LATERAL, [[10, 11], [10, 11], [10, 10]], 0)] }));
  }
  return { plan, cache: workoutCache(entries), id, before };
}

function e9bDecide() {
  return decideSpy((stateBefore) => ({ outcome: OUT.lateralHold, stateAfter: withLoad(stateBefore, 1000, { belowStreak: 0 }), rule: 'test', reason: { code: 'NO_EXPOSURE', params: {} } }));
}

/** E9c's state: run-0007 decided Row A1 from w-207 (70 x 12, 11, 10): hold 70; the edit corrects the sets to 12, 12, 12. */
function e9c() {
  const plan = fixtureF();
  const before = structuredClone(plan.prescription.tracks['tr-55E6546F-1']);
  const w207 = workout({ id: 'w-207', routineId: 'routine-A', start: '2026-12-01T18:00:00.000Z', created: '2026-12-01T19:00:00.000Z', exercises: [wx(T.ROW, [[70, 12], [70, 11], [70, 10]])] });
  const editedRow = structuredClone(w207);
  editedRow.exercises[0].sets.forEach((x) => { x.reps = 12; });
  editedRow.updatedAt = '2026-12-02T08:00:00.000Z';
  const id = 'run-0007/tr-55E6546F-1';
  plan.runtime.runCounter = 7;
  plan.runtime.ledger['w-207'] = ledgerEntry(w207, { exposureKeys: ['w-207@A1'] });
  plan.runtime.exposures['w-207@A1'] = exposureOf(w207, 'A1', 'tr-55E6546F-1', [[70, 12], [70, 11], [70, 10]], { decisionId: id });
  plan.runtime.decisions[id] = decisionOf({ runId: 'run-0007', stateBefore: before, basis: ['w-207@A1'], outcome: OUT.rowHold, stateAfter: before });
  return { plan, cache: workoutCache({ 'w-207': live(editedRow, [w207]) }), id, before, edited: editedRow };
}

function e9cDecide() {
  return decideSpy((stateBefore) => ({ outcome: OUT.rowUp, stateAfter: withLoad(stateBefore, 7250), rule: 'test', reason: { code: 'ALL_SETS_AT_TOP', params: {} } }));
}

function ctxFor(plan, extra = {}) {
  return { runId: 'run-0004', rules: R, versions: versionsOf(plan), engineVersion: ENGINE_VERSION, ...extra };
}

function runRepairs({ plan, cache }, decide, extra = {}) {
  const trans = transitions(cache, plan.runtime.ledger, plan.runtime.activeFrom);
  return repairs(plan, trans, decide, ctxFor(plan, extra));
}

function repairFor(list, id) {
  const found = list.filter((r) => repairDecisionId(r) === id);
  assert.equal(found.length, 1, `exactly one repair for ${id}`);
  return found[0];
}

describe('repairs: E9 (2.3.9)', () => {
  test('a. an edit after a load increase: the exposure is re-attached to run-0003, re-decided from its stored state, and the easier result is applied', () => {
    const s = e9a();
    const decide = decideSpy((stateBefore) => ({ outcome: OUT.benchHold, stateAfter: withLoad(stateBefore, 8000), rule: 'test', reason: { code: 'IN_RANGE', params: {} } }));
    const list = runRepairs(s, decide);
    assert.equal(decide.calls.length, 1);
    const [call] = decide.calls;
    assert.deepEqual(call.stateBefore, s.before, 'decide starts from the decision\'s stored stateBefore');
    assert.deepEqual(call.context, { checkin: { sessionsFelt: 'about_right' } }, 'and its stored context');
    assert.equal(call.rules, R);
    assert.equal(call.exposures.length, 1);
    assert.equal(call.exposures[0].workoutId, 'w-201');
    assert.equal(call.exposures[0].slotKey, 'A0');
    assert.deepEqual(call.exposures[0].sets.map((x) => x.reps), [10, 10, 7], 'the re-matched exposure carries the edited sets');
    assert.equal(repairFor(list, s.id).result, 'corrected');
  });

  test('a, title-only: the fingerprint is unchanged, so nothing is repaired and decide is not called', () => {
    const s = e9a({ edit: (b) => { b.exercises[0].title = 'Bench (paused)'; } });
    const decide = decideSpy(() => assert.fail('decide must not be called'));
    assert.deepEqual(runRepairs(s, decide), []);
    assert.equal(decide.calls.length, 0);
  });

  test('b. a deletion after use: the exposure is detached, the re-decision on no exposures holds at the same outcome, a silent repair of the streak from 1 to 0', () => {
    const s = e9b();
    assert.deepEqual(kinds(transitions(s.cache, s.plan.runtime.ledger, s.plan.runtime.activeFrom)), [['w-205', 'DELETED_AFTER_MATCH']]);
    const decide = e9bDecide();
    const list = runRepairs(s, decide, { runId: 'run-0006' });
    assert.equal(decide.calls.length, 1);
    assert.deepEqual(decide.calls[0].exposures, [], 'the deleted workout\'s exposure is detached');
    assert.deepEqual(decide.calls[0].stateBefore, s.before, 'decide starts from run-0005\'s stored stateBefore');
    const repair = repairFor(list, s.id);
    assert.equal(repair.result, 'repaired', 'a same-outcome re-decision is the silent state repair');
    assert.equal(repair.stateAfter.counters.belowStreak, 0, 'the streak goes from 1 to 0');
    assert.equal(repair.stateAfter.rx.load, 1000, 'the load holds at 10 kg');
  });

  test('c. an edit that strengthens the evidence: the harder result is kept for the next session', () => {
    const s = e9c();
    const decide = e9cDecide();
    const list = runRepairs(s, decide, { runId: 'run-0008' });
    assert.equal(decide.calls.length, 1);
    assert.deepEqual(decide.calls[0].exposures[0].sets.map((x) => x.reps), [12, 12, 12]);
    assert.equal(repairFor(list, s.id).result, 'kept');
  });

  test('d. a newer decision on the track supersedes run-0003: reported only, not re-decided', () => {
    const s = e9a();
    const w203 = bench('w-203', '2026-11-28T18:00:00.000Z', [9, 8, 8]);
    const newer = 'run-0005/tr-79D0BB3A-1';
    s.plan.runtime.ledger['w-203'] = ledgerEntry(w203, { exposureKeys: ['w-203@A0'] });
    s.plan.runtime.exposures['w-203@A0'] = exposureOf(w203, 'A0', 'tr-79D0BB3A-1', [[82.5, 9], [82.5, 8], [82.5, 8]], { decisionId: newer });
    const after3 = s.plan.prescription.tracks['tr-79D0BB3A-1'];
    s.plan.runtime.decisions[newer] = decisionOf({ runId: 'run-0005', stateBefore: after3, basis: ['w-203@A0'], outcome: { ...OUT.benchUp, kind: 'HOLD', load: 8250, target: 9 }, stateAfter: after3 });
    s.cache.workouts['w-203'] = live(w203);
    s.cache.knownIds = [...s.cache.knownIds, 'w-203'].sort();
    const decide = decideSpy(() => assert.fail('a superseded decision is not re-decided'));
    const list = runRepairs(s, decide, { runId: 'run-0006' });
    assert.equal(decide.calls.length, 0);
    assert.equal(repairFor(list, s.id).result, 'superseded');
  });

  test('e. a decision made under other rules is unverifiable: reported only', () => {
    const s = e9a({ decision: { rulesVersion: '0.9.0' } });
    const decide = decideSpy(() => assert.fail('an unverifiable decision is not re-decided'));
    assert.equal(repairFor(runRepairs(s, decide), s.id).result, 'unverifiable');
    assert.equal(decide.calls.length, 0);
  });

  test('e. a decision made by another engine version is unverifiable too', () => {
    const s = e9a({ decision: { engineVersion: '0.0.1' } });
    const decide = decideSpy(() => assert.fail('an unverifiable decision is not re-decided'));
    assert.equal(repairFor(runRepairs(s, decide), s.id).result, 'unverifiable');
  });

  test('a decision that no rule made (a user edit) is reported as not rule-based and never re-decided', () => {
    const s = e9a({ decision: { source: 'user-edit' } });
    const decide = decideSpy(() => assert.fail('a user-edit decision is not re-decided'));
    assert.equal(repairFor(runRepairs(s, decide), s.id).result, 'not-rule-based');
  });

  test('an edit that removes an exercise detaches its exposure; a later edit that restores it re-attaches it to the same decision', () => {
    // Run 1: w-201 logged Bench and Row; the user deletes the Bench entry.
    const plan = fixtureF();
    const tracks = plan.prescription.tracks;
    const benchBefore = structuredClone(tracks['tr-79D0BB3A-1']);
    const rowBefore = structuredClone(tracks['tr-55E6546F-1']);
    const both = workout({ id: 'w-201', routineId: 'routine-A', start: '2026-11-26T18:00:00.000Z', created: '2026-11-26T19:00:00.000Z', exercises: [wx(T.BENCH, [[80, 10], [80, 10], [80, 10]]), wx(T.ROW, [[70, 12], [70, 11], [70, 10]])] });
    const rowOnly = { ...structuredClone(both), updatedAt: '2026-11-28T08:00:00.000Z', exercises: [{ ...structuredClone(both.exercises[1]), index: 0 }] };
    const benchId = 'run-0003/tr-79D0BB3A-1';
    const rowId = 'run-0003/tr-55E6546F-1';
    plan.runtime.ledger['w-201'] = ledgerEntry(both, { exposureKeys: ['w-201@A0', 'w-201@A1'] });
    plan.runtime.exposures['w-201@A0'] = exposureOf(both, 'A0', 'tr-79D0BB3A-1', [[80, 10], [80, 10], [80, 10]], { decisionId: benchId });
    plan.runtime.exposures['w-201@A1'] = exposureOf(both, 'A1', 'tr-55E6546F-1', [[70, 12], [70, 11], [70, 10]], { decisionId: rowId });
    plan.runtime.decisions[benchId] = decisionOf({ runId: 'run-0003', stateBefore: benchBefore, basis: ['w-201@A0'], outcome: OUT.benchUp, stateAfter: withLoad(benchBefore, 8250) });
    plan.runtime.decisions[rowId] = decisionOf({ runId: 'run-0003', stateBefore: rowBefore, basis: ['w-201@A1'], outcome: OUT.rowHold, stateAfter: rowBefore });
    const same = (outcomes) => decideSpy((stateBefore) => ({ outcome: outcomes[stateBefore.trackId], stateAfter: stateBefore, rule: 'test', reason: { code: 'TEST', params: {} } }));
    const run1 = same({ 'tr-79D0BB3A-1': OUT.benchHold, 'tr-55E6546F-1': OUT.rowHold });
    runRepairs({ plan, cache: workoutCache({ 'w-201': live(rowOnly, [both]) }) }, run1);
    assert.deepEqual(run1.calls.map((c) => c.stateBefore.trackId), ['tr-55E6546F-1', 'tr-79D0BB3A-1'], 'touched decisions are re-decided in sorted id order');
    assert.deepEqual(run1.calls[0].exposures.map((e) => `${e.workoutId}@${e.slotKey}`), ['w-201@A1']);
    assert.deepEqual(run1.calls[1].exposures, [], 'the Bench exposure is detached, not re-opened');

    // Run 2, from the state run 1 committed (2.3.9: the key is remembered in the ledger's detached map); the user restores Bench.
    const plan2 = structuredClone(plan);
    plan2.runtime.ledger['w-201'] = ledgerEntry(rowOnly, { exposureKeys: ['w-201@A1'], detached: { 'w-201@A0': benchId } });
    delete plan2.runtime.exposures['w-201@A0'];
    const restored = { ...structuredClone(both), updatedAt: '2026-11-29T08:00:00.000Z' };
    const run2 = same({ 'tr-79D0BB3A-1': OUT.benchUp, 'tr-55E6546F-1': OUT.rowHold });
    runRepairs({ plan: plan2, cache: workoutCache({ 'w-201': live(restored, [rowOnly, both]) }) }, run2, { runId: 'run-0005' });
    const benchCalls = run2.calls.filter((c) => c.stateBefore.trackId === 'tr-79D0BB3A-1');
    assert.equal(benchCalls.length, 1, 'the restored exposure re-attaches to run-0003\'s Bench decision');
    assert.deepEqual(benchCalls[0].stateBefore, benchBefore);
    assert.deepEqual(benchCalls[0].exposures.map((e) => [`${e.workoutId}@${e.slotKey}`, e.sets.map((x) => x.reps)]), [['w-201@A0', [10, 10, 10]]]);
    for (const call of run2.calls.filter((c) => c.stateBefore.trackId !== 'tr-79D0BB3A-1')) {
      assert.ok(!call.exposures.some((e) => e.slotKey === 'A0'), 'never attached to another decision (I1)');
    }
  });

  test('PLAN_VERSION_MISSING (exit 3) when the version an amended workout was matched with is gone', () => {
    const s = e9a({ planEdit: (spec) => { spec.version = 3; }, matchedVersion: 2 });
    const decide = decideSpy(() => assert.fail('nothing is re-decided without the version'));
    assert.throws(
      () => runRepairs(s, decide),
      (error) => error instanceof EngineError && error.code === 'PLAN_VERSION_MISSING' && error.exit === 3,
    );
  });

  test('repairs reads no clock and leaves its inputs unchanged', () => {
    const s = e9a();
    const trans = deepFreeze(transitions(s.cache, s.plan.runtime.ledger, s.plan.runtime.activeFrom));
    const plan = deepFreeze(s.plan);
    const decide = decideSpy((stateBefore) => ({ outcome: OUT.benchHold, stateAfter: withLoad(stateBefore, 8000), rule: 'test', reason: { code: 'IN_RANGE', params: {} } }));
    const ctx = deepFreeze(ctxFor(plan));
    const first = withNoClock(() => repairs(plan, trans, decide, ctx));
    assert.deepEqual(withNoClock(() => repairs(plan, trans, decide, ctx)), first);
  });
});

describe('the rebase applies the repairs to decisions and tracks (2.3.9, 2.7)', () => {
  function answersOf(plan, report) {
    return { schema: 'answers/1', planId: plan.planId, runId: report.runId, reconcile: {}, freeText: {}, checkin: {}, profileChanges: {}, decisions: {}, answers: {}, requests: [] };
  }

  function rebaseRun(s, decide, runId) {
    const report = reconcile(s.plan, s.cache, readsFor(s.plan), reconcileCtx(s.plan, { runId, decide, engineVersion: ENGINE_VERSION }));
    return { report, rebased: rebase(s.plan, report, answersOf(s.plan, report)) };
  }

  test('a (corrected): run-0003 takes the easier outcome and state with a repair entry, A0\'s state becomes 80 kg, and the edited exposure stays attached (I1, I2)', () => {
    const s = e9a();
    const decide = decideSpy((stateBefore) => ({ outcome: OUT.benchHold, stateAfter: withLoad(stateBefore, 8000), rule: 'test', reason: { code: 'IN_RANGE', params: {} } }));
    const { report, rebased } = rebaseRun(s, decide, 'run-0004');
    assert.equal(repairFor(report.repairs, s.id).result, 'corrected');
    const D = rebased.plan.runtime.decisions[s.id];
    assert.deepEqual(D.outcome, OUT.benchHold);
    assert.deepEqual(D.stateAfter, withLoad(s.before, 8000));
    assert.deepEqual(D.stateBefore, s.before, 'stateBefore is never rewritten');
    assert.deepEqual(D.basis, ['w-201@A0']);
    assert.deepEqual(D.repairs.map((r) => [r.runId, r.result]), [['run-0004', 'corrected']]);
    assert.equal(rebased.plan.prescription.tracks['tr-79D0BB3A-1'].rx.load, 8000, 'A0 goes back to 80 kg');
    const e = rebased.plan.runtime.exposures['w-201@A0'];
    assert.equal(e.decisionId, s.id, 're-attached to run-0003, never re-opened');
    assert.deepEqual(e.sets.map((x) => x.reps), [10, 10, 7]);
    assert.equal(rebased.plan.runtime.ledger['w-201'].fingerprint, fingerprintOf(s.current), 'I2: the ledger holds the current fingerprint');
    assert.deepEqual(rebased.plan.runtime.ledger['w-201'].exposureKeys, ['w-201@A0']);
    assert.deepEqual(rebased.exposures, [], 'nothing is open, so no second decision consumes w-201');
    assert.deepEqual(rebased.repairs.map((r) => [r.decisionId, r.result]), [[s.id, 'corrected']]);
  });

  test('b (repaired): the repair is silent: run-0005 keeps its outcome, its stateAfter and A3\'s state get streak 0, and w-206\'s new exposure is open for this run\'s decision', () => {
    const s = e9b({ withW206: true });
    const { report, rebased } = rebaseRun(s, e9bDecide(), 'run-0006');
    assert.equal(repairFor(report.repairs, s.id).result, 'repaired');
    const D = rebased.plan.runtime.decisions[s.id];
    assert.deepEqual(D.outcome, OUT.lateralHold);
    assert.equal(D.stateAfter.counters.belowStreak, 0);
    assert.deepEqual(D.repairs.map((r) => [r.runId, r.result]), [['run-0006', 'repaired']]);
    const track = rebased.plan.prescription.tracks['tr-422B08F1-1'];
    assert.equal(track.counters.belowStreak, 0, 'the new decision starts from streak 0, not 1');
    assert.equal(track.rx.load, 1000);
    const L = rebased.plan.runtime.ledger['w-205'];
    assert.deepEqual([L.status, L.exposureKeys, L.detached], ['deleted', [], { 'w-205@A3': s.id }]);
    assert.ok(!Object.hasOwn(rebased.plan.runtime.exposures, 'w-205@A3'), 'the deleted workout\'s exposure is detached');
    assert.deepEqual(rebased.exposures.map((e) => `${e.workoutId}@${e.slotKey}`), ['w-206@A3']);
  });

  test('c (kept): the harder re-decision changes nothing: Row stays at 70 kg and run-0007 keeps its outcome and state', () => {
    const s = e9c();
    const { report, rebased } = rebaseRun(s, e9cDecide(), 'run-0008');
    assert.equal(repairFor(report.repairs, s.id).result, 'kept');
    const D = rebased.plan.runtime.decisions[s.id];
    assert.deepEqual(D.outcome, OUT.rowHold);
    assert.deepEqual(D.stateAfter, s.before);
    assert.deepEqual(rebased.plan.prescription.tracks['tr-55E6546F-1'], s.plan.prescription.tracks['tr-55E6546F-1']);
    assert.equal(rebased.plan.runtime.exposures['w-207@A1'].decisionId, s.id);
    assert.equal(rebased.plan.runtime.ledger['w-207'].fingerprint, fingerprintOf(s.edited));
    assert.deepEqual(rebased.exposures, []);
  });
});

describe('the repairs reach the rebase through the report or through options.repairs (DESIGN.md 4.13 reconcile and rebase)', () => {
  function answersOf(plan, report) {
    return { schema: 'answers/1', planId: plan.planId, runId: report.runId, reconcile: {}, freeText: {}, checkin: {}, profileChanges: {}, decisions: {}, answers: {}, requests: [] };
  }

  const holdDecide = () => decideSpy((stateBefore) => ({ outcome: OUT.benchHold, stateAfter: withLoad(stateBefore, 8000), rule: 'test', reason: { code: 'IN_RANGE', params: {} } }));

  test('without decide and engineVersion the report\'s repairs are empty, and rebase refuses a touched decision that no repair covers (TypeError)', () => {
    const s = e9a();
    const report = reconcile(s.plan, s.cache, readsFor(s.plan), reconcileCtx(s.plan, { runId: 'run-0004' }));
    assert.deepEqual(report.repairs, []);
    assert.throws(() => rebase(s.plan, report, answersOf(s.plan, report)), TypeError);
  });

  test('options.repairs carries the result of repairs(...) instead: run-0003 is corrected and A0 goes back to 80 kg', () => {
    const s = e9a();
    const report = reconcile(s.plan, s.cache, readsFor(s.plan), reconcileCtx(s.plan, { runId: 'run-0004' }));
    const list = runRepairs(s, holdDecide());
    const rebased = rebase(s.plan, report, answersOf(s.plan, report), { repairs: list });
    assert.deepEqual(rebased.plan.runtime.decisions[s.id].outcome, OUT.benchHold);
    assert.deepEqual(rebased.plan.runtime.decisions[s.id].repairs.map((r) => [r.runId, r.result]), [['run-0004', 'corrected']]);
    assert.equal(rebased.plan.prescription.tracks['tr-79D0BB3A-1'].rx.load, 8000);
    assert.deepEqual(rebased.repairs.map((r) => [repairDecisionId(r), r.result]), [[s.id, 'corrected']]);
  });

  test('a correction never reverts a later edit (Rebased.plan: a three-way merge): with this run\'s adopted range edit on Bench (8-12), the corrected A0 is 80 kg in 8-12', () => {
    const s = e9a();
    const C = currentOf(s.plan, 'A', '2026-11-28T09:00:00.000Z', (c) => {
      for (const x of c.exercises[0].sets) x.repRange = { start: 8, end: 12 };
    });
    const report = reconcile(s.plan, s.cache, readsFor(s.plan, { A: C }), reconcileCtx(s.plan, { runId: 'run-0004', decide: holdDecide(), engineVersion: ENGINE_VERSION }));
    assert.deepEqual(report.questions, [], 'a changed range is an edit (R2)');
    assert.equal(repairFor(report.repairs, s.id).result, 'corrected');
    const rebased = rebase(s.plan, report, answersOf(s.plan, report));
    const track = rebased.plan.prescription.tracks['tr-79D0BB3A-1'];
    assert.equal(track.rx.load, 8000, 'the correction applies');
    assert.deepEqual(track.rx.repRange, [8, 12], 'the adopted range stays');
  });
});

describe('nothing new (2.8, E10)', () => {
  /** E10: run-0006 committed; w-205 is deleted (ledger deleted) and w-206 was matched and decided. */
  function e10() {
    const plan = fixtureF();
    const w205 = workout({ id: 'w-205', routineId: 'routine-A', start: '2026-11-29T18:00:00.000Z', created: '2026-11-29T19:00:00.000Z', exercises: [wx(T.LATERAL, [[10, 11], [10, 10], [10, 10]], 0)] });
    const w206 = workout({ id: 'w-206', routineId: 'routine-A', start: '2026-12-01T18:00:00.000Z', created: '2026-12-01T19:00:00.000Z', exercises: [wx(T.LATERAL, [[10, 11], [10, 11], [10, 10]], 0)] });
    const before = structuredClone(plan.prescription.tracks['tr-422B08F1-1']);
    const id = 'run-0006/tr-422B08F1-1';
    plan.runtime.runCounter = 6;
    plan.runtime.ledger['w-205'] = ledgerEntry(w205, { status: 'deleted', matchedVersion: 1 });
    plan.runtime.ledger['w-206'] = ledgerEntry(w206, { exposureKeys: ['w-206@A3'] });
    plan.runtime.exposures['w-206@A3'] = exposureOf(w206, 'A3', 'tr-422B08F1-1', [[10, 11], [10, 11], [10, 10]], { decisionId: id });
    plan.runtime.decisions[id] = decisionOf({ runId: 'run-0006', stateBefore: before, basis: ['w-206@A3'], outcome: OUT.lateralHold, stateAfter: withLoad(before, 1000, { belowStreak: 1 }) });
    const entries = { 'w-205': tombstone(w205, '2026-11-30T09:00:00.000Z'), 'w-206': live(w206) };
    return { plan, entries };
  }
  const report = (plan, entries, changes = {}) => reconcile(plan, workoutCache(entries), readsFor(plan, changes), reconcileCtx(plan));

  test('E10: the re-delivered w-205 and w-206 are SAME, every routine is unchanged, nothingNew', () => {
    const { plan, entries } = e10();
    assert.deepEqual(kinds(transitions(workoutCache(entries), plan.runtime.ledger, plan.runtime.activeFrom)), [['w-205', 'SAME'], ['w-206', 'SAME']]);
    const r = report(plan, entries);
    assert.equal(r.nothingNew, true);
    for (const key of ['A', 'B', 'C']) assert.equal(routineReport(r, plan, key).state, 'unchanged');
    assert.deepEqual(r.questions, []);
    assert.equal(r.runId, 'run-0007');
  });

  test('still nothing new: a NEW workout that yields no exposure (cardio only)', () => {
    const { plan, entries } = e10();
    const cardio = workout({ id: 'w-301', routineId: null, start: '2026-12-02T07:00:00.000Z', created: '2026-12-02T07:40:00.000Z', exercises: [wx(T.RUNNING, [{ type: 'normal', weightKg: null, reps: null, durationSeconds: 1800, distanceMeters: 5000, rpe: null, customMetric: null }])] });
    assert.equal(report(plan, { ...entries, 'w-301': live(cardio) }).nothingNew, true);
  });

  test('still nothing new: a never-seen deletion, a deleted unmatched workout, an unexplained update', () => {
    const { plan, entries } = e10();
    const ignored = workout({ id: 'w-302', routineId: null, start: '2026-11-30T07:00:00.000Z', created: '2026-11-30T07:40:00.000Z', exercises: [wx(T.RUNNING, [{ type: 'normal', weightKg: null, reps: null, durationSeconds: 1200, distanceMeters: 3000, rpe: null, customMetric: null }])] });
    plan.runtime.ledger['w-302'] = ledgerEntry(ignored, { status: 'ignored', matchedVersion: null });
    const r = report(plan, { ...entries, 'w-302': tombstone(ignored, '2026-12-01T09:00:00.000Z'), 'w-303': tombstone(null, '2026-12-01T10:00:00.000Z') }, {
      C: currentOf(plan, 'C', '2026-12-02T12:00:00.000Z'),
    });
    assert.equal(routineReport(r, plan, 'C').state, 'unexplained-update');
    assert.equal(r.nothingNew, true);
  });

  test('not nothing new: a session the last commit left pending a write (runtime.sync.pendingWrites, 2.7), with nothing else new', () => {
    const { plan, entries } = e10();
    plan.runtime.sync.pendingWrites = ['A'];
    const r = report(plan, entries);
    for (const key of ['A', 'B', 'C']) assert.equal(routineReport(r, plan, key).state, 'unchanged');
    assert.equal(r.nothingNew, false);
  });

  test('still nothing new: an empty pendingWrites list, as absent', () => {
    const { plan, entries } = e10();
    plan.runtime.sync.pendingWrites = [];
    assert.equal(report(plan, entries).nothingNew, true);
  });

  test('not nothing new: an open exposure from an earlier run that did not commit its decision', () => {
    const { plan, entries } = e10();
    plan.runtime.exposures['w-206@A3'].decisionId = null;
    assert.equal(report(plan, entries).nothingNew, false);
  });

  test('not nothing new: a NEW workout with an exposure, an amended matched workout, a deleted or drifted routine', () => {
    const fresh = () => e10();
    const a = fresh();
    const w304 = workout({ id: 'w-304', routineId: 'routine-B', start: '2026-12-02T18:00:00.000Z', created: '2026-12-02T19:00:00.000Z', exercises: [wx(T.RDL, [[90, 10], [90, 9], [90, 9]])] });
    assert.equal(report(a.plan, { ...a.entries, 'w-304': live(w304) }).nothingNew, false, 'NEW with an exposure');

    const b = fresh();
    const w206 = b.entries['w-206'].body;
    const amended = { ...structuredClone(w206), updatedAt: '2026-12-02T08:00:00.000Z' };
    amended.exercises[0].sets[2].reps = 12;
    assert.equal(report(b.plan, { ...b.entries, 'w-206': live(amended, [w206]) }).nothingNew, false, 'AMENDED');

    const c = fresh();
    assert.equal(report(c.plan, c.entries, { B: 'deleted' }).nothingNew, false, 'a deleted routine');

    const d = fresh();
    assert.equal(report(d.plan, d.entries, { C: currentOf(d.plan, 'C', '2026-12-02T12:00:00.000Z', (r) => { r.exercises[1].restSeconds = 90; }) }).nothingNew, false, 'a drifted routine');
  });
});
