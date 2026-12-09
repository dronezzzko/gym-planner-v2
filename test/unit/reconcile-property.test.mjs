/**
 * Seeded property tests (the reconciliation design 7 item 17 and invariants I1, I2, I3 and I6; DESIGN.md 13.2
 * "Idempotent re-runs"), over the package's own functions.
 *
 * 1. `transitions` equals the 2.3.2 table on random caches and ledgers, in ascending id order.
 * 2. Random sequences of new workouts, value edits, exercise removals and restorations, title-only edits, deletions,
 *    never-seen deletions and runs. Each run goes through the engine: `reconcile` (with the injected `decide`, so its
 *    report carries 2.3.9's repairs), `rebase` (which applies the run's ledger bookkeeping and the repairs), and a
 *    minimal phase 4 standing in for the progression: one decision per track with open exposures, consuming all of
 *    them (2.3.9, 2.5 step 1). On that committed state it checks I1 (an exposure key belongs to at most one decision
 *    for its whole life), I2 (every live ledger fingerprint is current), no attached exposure on a deleted workout,
 *    and that an immediate re-run changes nothing: only SAME, PRE_PLAN and DELETED_UNSEEN, no re-decision, `reconcile`
 *    reports nothing new and its `rebase` leaves the ledger, exposures, decisions and prescription as they are. A model
 *    of 2.3.2's "Effect at commit" and 2.3.9 serves as the oracle: the decisions `decide` is asked to re-decide, with
 *    their attached exposures, and the committed ledger and exposure ownership must equal the model's. Two mutants of
 *    the commit (re-opening amended exposures; forgetting detached keys) must break I1, so the check discriminates.
 * 3. I6: a value change on an exercise that a workout saved since the baseline performed is never adopted silently.
 *
 * Every random draw comes from mulberry32 with fixed seeds (test/sim/prng.mjs), so failures replay exactly.
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { mulberry32 } from '../sim/prng.mjs';
import {
  ENGINE_VERSION,
  R,
  SKEW_MS,
  T,
  decideSpy,
  decisionOf,
  fixtureF,
  itemTag,
  live,
  readsFor,
  reconcileCtx,
  syncFn,
  tombstone,
  versionsOf,
  workout,
  workoutCache,
  ws,
  wx,
} from './reconcile-fixtures.test.mjs';

const transitions = (...args) => syncFn('transitions')(...args);
const repairs = (...args) => syncFn('repairs')(...args);
const matchWorkout = (...args) => syncFn('matchWorkout')(...args);
const reconcile = (...args) => syncFn('reconcile')(...args);
const rebase = (...args) => syncFn('rebase')(...args);
const diffItems = (...args) => syncFn('diffItems')(...args);
const classify = (...args) => syncFn('classify')(...args);

const pick = (rand, list) => list[Math.floor(rand() * list.length)];
const between = (rand, lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));
const ACTIVE_FROM = '2026-11-21T10:00:00.000Z';

// ---------------------------------------------------------------------------------------------------------------
// 1. transitions against the table.

const COMBOS = [
  { cache: 'live', ledger: null, pre: false, kind: 'NEW' },
  { cache: 'live', ledger: null, pre: true, kind: 'PRE_PLAN' },
  { cache: 'live', ledger: 'matched', same: true, kind: 'SAME' },
  { cache: 'live', ledger: 'ignored', same: true, kind: 'SAME' },
  { cache: 'live', ledger: 'matched', same: false, kind: 'AMENDED' },
  { cache: 'live', ledger: 'ignored', same: false, kind: 'NEW' },
  { cache: 'live', ledger: 'deleted', same: false, kind: 'NEW' },
  { cache: 'tomb', ledger: 'matched', kind: 'DELETED_AFTER_MATCH' },
  { cache: 'tomb', ledger: 'ignored', kind: 'DELETED_IGNORED' },
  { cache: 'tomb', ledger: 'deleted', kind: 'SAME' },
  { cache: 'tomb', ledger: null, kind: 'SAME' },
  { cache: 'tombNoBody', ledger: null, kind: 'DELETED_UNSEEN' },
];

function benchBody(id, startMs, reps) {
  const start = new Date(startMs).toISOString();
  return workout({ id, routineId: 'routine-A', start, created: new Date(startMs + 3_600_000).toISOString(), exercises: [wx(T.BENCH, reps.map((r) => [80, r]))] });
}

describe('transitions agrees with the 2.3.2 table on random states', () => {
  test('300 seeded states of up to 15 workouts each', () => {
    const activeMs = Date.parse(ACTIVE_FROM);
    for (let seed = 1; seed <= 300; seed += 1) {
      const rand = mulberry32(seed);
      const entries = {};
      const ledger = {};
      const expected = [];
      const count = between(rand, 1, 15);
      for (let i = 0; i < count; i += 1) {
        const id = `w-${between(rand, 0, 999)}`;
        if (entries[id]) continue;
        const combo = pick(rand, COMBOS);
        const startMs = combo.pre ? activeMs - between(rand, 1, 5 * 86_400_000) : activeMs + between(rand, 0, 20 * 86_400_000);
        const body = benchBody(id, startMs, [10, between(rand, 6, 10), between(rand, 6, 10)]);
        const other = benchBody(id, startMs, [body.exercises[0].sets[0].reps - 1, 5, 5]);
        if (combo.cache === 'live') entries[id] = live(combo.ledger && combo.same === false ? other : body);
        else if (combo.cache === 'tomb') entries[id] = tombstone(body, new Date(startMs + 86_400_000).toISOString());
        else entries[id] = tombstone(null, new Date(startMs + 86_400_000).toISOString());
        if (combo.ledger) {
          ledger[id] = {
            status: combo.ledger,
            fingerprint: live(body).fingerprint,
            routineId: 'routine-A',
            startTime: body.startTime,
            matchedVersion: combo.ledger === 'matched' ? 1 : null,
            exposureKeys: combo.ledger === 'matched' ? [`${id}@A0`] : [],
            detached: {},
          };
        }
        expected.push([id, combo.kind]);
      }
      const ids = expected.map(([id]) => id);
      expected.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
      const got = transitions(workoutCache(entries), ledger, ACTIVE_FROM).map((t) => [t.id, t.kind]);
      assert.deepEqual(got, expected, `seed ${seed} (ids ${ids.join(', ')})`);
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------
// 2. Random sequences of edits and runs, committed through reconcile and rebase.

const A_EXERCISES = [
  { t: T.BENCH, kg: 80, ss: null },
  { t: T.ROW, kg: 70, ss: null },
  { t: T.INCLINE_DB, kg: 26, ss: null },
  { t: T.LATERAL, kg: 10, ss: 0 },
  { t: T.CURL, kg: 14, ss: 0 },
];
const MATCH_CTX = Object.freeze({ rules: R, runId: 'run-0007' });
const keyOf = (e) => `${e.workoutId}@${e.slotKey}`;
const workoutOf = (k) => k.slice(0, k.lastIndexOf('@'));
const holdOf = (track) => ({ kind: 'HOLD', load: track.rx.load, target: track.rx.target, repRange: track.rx.repRange, sets: track.rx.sets });
const byText = ([a], [b]) => (a < b ? -1 : a > b ? 1 : 0);

function answersOf(plan, report) {
  return { schema: 'answers/1', planId: plan.planId, runId: report.runId, reconcile: {}, freeText: {}, checkin: {}, profileChanges: {}, decisions: {}, answers: {}, requests: [] };
}

function latestDecisionOf(runtime, trackId) {
  return Object.keys(runtime.decisions).filter((id) => runtime.decisions[id].trackId === trackId).sort().at(-1);
}

/** The oracle's decide calls for these transitions (2.3.9): [trackId, attached exposure keys] per re-decided decision. */
function expectedCalls(plan, trans, cache) {
  const rt = plan.runtime;
  const touched = new Set();
  const attachedAfter = new Map();
  const affected = new Set();
  for (const t of trans) {
    if (t.kind !== 'AMENDED' && t.kind !== 'DELETED_AFTER_MATCH') continue;
    const L = rt.ledger[t.id];
    affected.add(t.id);
    const fresh = t.kind === 'AMENDED' ? matchWorkout(cache.workouts[t.id].body, plan, MATCH_CTX).exposures.map(keyOf) : [];
    for (const k of L.exposureKeys) {
      const d = rt.exposures[k]?.decisionId ?? null;
      if (d) touched.add(d);
    }
    for (const k of fresh) {
      const prev = rt.exposures[k];
      const d = (prev ? prev.decisionId : null) ?? L.detached[k] ?? null;
      if (d) {
        touched.add(d);
        attachedAfter.set(k, d);
      }
    }
  }
  const calls = [];
  for (const id of [...touched].sort()) {
    const D = rt.decisions[id];
    if (latestDecisionOf(rt, D.trackId) !== id) continue;
    const candidates = new Set([...D.basis, ...[...attachedAfter].filter(([, d]) => d === id).map(([k]) => k)]);
    const keys = [...candidates]
      .filter((k) => (affected.has(workoutOf(k)) ? attachedAfter.get(k) === id : rt.exposures[k]?.decisionId === id))
      .sort();
    calls.push([D.trackId, keys]);
  }
  return calls;
}

/** The minimal phase 4: one decision per track with open exposures, consuming all of them and holding the load. */
function decideOpen(next, openKeys, runId) {
  const byTrack = new Map();
  for (const k of openKeys) {
    const trackId = next.runtime.exposures[k].trackId;
    if (!byTrack.has(trackId)) byTrack.set(trackId, []);
    byTrack.get(trackId).push(k);
  }
  for (const [trackId, keys] of [...byTrack].sort(byText)) {
    const id = `${runId}/${trackId}`;
    const track = next.prescription.tracks[trackId];
    next.runtime.decisions[id] = decisionOf({ runId, stateBefore: track, basis: [...keys].sort(), outcome: holdOf(track), stateAfter: track });
    for (const k of keys) next.runtime.exposures[k].decisionId = id;
  }
}

/** The oracle's commit of a run (2.3.2 "Effect at commit", 2.3.9, and one decision per track with open exposures). */
function modelCommit(plan, trans, cache, runId) {
  const rt = plan.runtime;
  for (const t of trans) {
    const entry = cache.workouts[t.id];
    if (t.kind === 'NEW') {
      const exposures = matchWorkout(entry.body, plan, MATCH_CTX).exposures;
      for (const e of exposures) rt.exposures[keyOf(e)] = { ...structuredClone(e), decisionId: null };
      rt.ledger[t.id] = {
        status: exposures.length > 0 ? 'matched' : 'ignored',
        fingerprint: entry.fingerprint,
        routineId: entry.body.routineId,
        startTime: entry.body.startTime,
        matchedVersion: exposures.length > 0 ? 1 : null,
        exposureKeys: exposures.map(keyOf),
        detached: {},
      };
    } else if (t.kind === 'AMENDED') {
      const L = rt.ledger[t.id];
      const fresh = matchWorkout(entry.body, plan, MATCH_CTX).exposures;
      const freshKeys = new Set(fresh.map(keyOf));
      for (const k of L.exposureKeys) {
        if (freshKeys.has(k)) continue;
        const d = rt.exposures[k]?.decisionId ?? null;
        if (d) L.detached[k] = d;
        delete rt.exposures[k];
      }
      for (const e of fresh) {
        const k = keyOf(e);
        const prev = rt.exposures[k];
        const d = (prev ? prev.decisionId : null) ?? L.detached[k] ?? null;
        rt.exposures[k] = { ...structuredClone(e), decisionId: d };
        if (d) {
          delete L.detached[k];
          if (!rt.decisions[d].basis.includes(k)) rt.decisions[d].basis.push(k);
        }
      }
      L.exposureKeys = [...freshKeys];
      L.fingerprint = entry.fingerprint;
    } else if (t.kind === 'DELETED_AFTER_MATCH') {
      const L = rt.ledger[t.id];
      for (const k of L.exposureKeys) {
        const d = rt.exposures[k]?.decisionId ?? null;
        if (d) L.detached[k] = d;
        delete rt.exposures[k];
      }
      L.exposureKeys = [];
      L.status = 'deleted';
    } else if (t.kind === 'DELETED_IGNORED') {
      rt.ledger[t.id].status = 'deleted';
    }
  }
  decideOpen(plan, Object.keys(rt.exposures).filter((k) => rt.exposures[k].decisionId === null), runId);
  rt.runCounter += 1;
}

/** The committed bookkeeping the engine and the oracle must agree on. */
function bookOf(rt) {
  return {
    ledger: Object.fromEntries(Object.entries(rt.ledger).sort(byText).map(([id, L]) => [id, {
      status: L.status,
      fingerprint: L.fingerprint,
      exposureKeys: [...L.exposureKeys].sort(),
      detached: Object.fromEntries(Object.entries(L.detached).sort(byText)),
    }])),
    exposures: Object.fromEntries(Object.entries(rt.exposures).sort(byText).map(([k, e]) => [k, e.decisionId])),
    decisions: Object.keys(rt.decisions).sort(),
  };
}

function checkInvariants(plan, cache, owner, label) {
  const rt = plan.runtime;
  for (const [k, e] of Object.entries(rt.exposures)) {
    if (e.decisionId === null) continue;
    if (!owner.has(k)) owner.set(k, e.decisionId);
    assert.equal(e.decisionId, owner.get(k), `I1 ${label}: ${k} stays with ${owner.get(k)}`);
  }
  for (const [id, L] of Object.entries(rt.ledger)) {
    const entry = cache.workouts[id];
    if (L.status === 'deleted') continue;
    assert.equal(entry.deleted, null, `${label}: ${id} is live while the ledger says ${L.status}`);
    assert.equal(L.fingerprint, entry.fingerprint, `I2 ${label}: ${id}'s ledger fingerprint is current`);
  }
  for (const [k, e] of Object.entries(rt.exposures)) {
    if (e.decisionId === null) continue;
    assert.equal(cache.workouts[e.workoutId].deleted, null, `${label}: no attached exposure on a deleted workout (${k})`);
  }
}

/** The mutants of the commit (the design's 7 item 17): each must break I1 somewhere. */
const MUTANTS = Object.freeze({
  reopenAmended(next, trans) {
    for (const t of trans.filter((x) => x.kind === 'AMENDED')) {
      for (const k of next.runtime.ledger[t.id].exposureKeys) if (next.runtime.exposures[k]) next.runtime.exposures[k].decisionId = null;
    }
  },
  forgetDetached(next) {
    for (const L of Object.values(next.runtime.ledger)) L.detached = {};
  },
});

function runSequence(seed, steps, { mutant = null } = {}) {
  const rand = mulberry32(seed);
  let plan = fixtureF();
  const model = fixtureF();
  const cache = workoutCache();
  const state = new Map();
  const owner = new Map();
  let clockMs = Date.parse('2026-11-22T18:00:00.000Z');
  let counter = 0;
  const stats = { runs: 0, amended: 0, deletedAfterMatch: 0, reattached: 0, results: {} };
  const bodyOf = (id) => {
    const s = state.get(id);
    const exercises = s.exercises
      .filter((_, i) => s.present[i])
      .map((e) => wx(e.t, e.reps.map((r, j) => [e.kg, j === e.reps.length - 1 ? Math.max(1, r + s.bump) : r]), e.ss));
    return workout({ id, routineId: s.routineId, start: s.start, created: s.created, updated: new Date(s.updatedMs).toISOString(), exercises });
  };
  const store = (id) => {
    const previousEntry = cache.workouts[id];
    const body = bodyOf(id);
    const previous = previousEntry && previousEntry.deleted === null && previousEntry.fingerprint !== live(body).fingerprint
      ? [previousEntry.body, ...previousEntry.previous.map((p) => p.body)].slice(0, 3)
      : previousEntry?.previous.map((p) => p.body) ?? [];
    cache.workouts[id] = live(body, previous);
  };
  const liveIds = () => Object.keys(cache.workouts).filter((id) => cache.workouts[id].deleted === null && state.has(id)).sort();
  const refreshKnown = () => {
    cache.knownIds = Object.keys(cache.workouts).filter((id) => cache.workouts[id].deleted === null).sort();
  };

  for (let step = 0; step < steps; step += 1) {
    const roll = rand();
    clockMs += between(rand, 1, 36) * 3_600_000;
    if (roll < 0.3) {
      counter += 1;
      const id = `w-${String(counter).padStart(4, '0')}`;
      const fromA = rand() < 0.8;
      const exercises = fromA
        ? A_EXERCISES.map((e) => ({ ...e, reps: [between(rand, 6, 13), between(rand, 6, 13), between(rand, 5, 12)] }))
        : [{ t: rand() < 0.7 ? T.BENCH : T.RUNNING, kg: 70, ss: null, reps: [between(rand, 6, 13), between(rand, 6, 13), between(rand, 5, 12)] }];
      const present = exercises.map(() => rand() < 0.85);
      if (!present.some(Boolean)) present[0] = true;
      state.set(id, {
        routineId: fromA ? 'routine-A' : null,
        start: new Date(clockMs).toISOString(),
        created: new Date(clockMs + 3_600_000).toISOString(),
        updatedMs: clockMs + 3_600_000,
        exercises,
        present,
        bump: 0,
      });
      store(id);
    } else if (roll < 0.55) {
      const ids = liveIds();
      if (ids.length === 0) continue;
      const id = pick(rand, ids);
      const s = state.get(id);
      s.updatedMs = clockMs;
      const i = between(rand, 0, s.exercises.length - 1);
      const togglable = s.exercises.length > 1 && (!s.present[i] || s.present.filter(Boolean).length > 1);
      if (rand() < 0.5 && togglable) s.present[i] = !s.present[i];
      else s.bump += rand() < 0.5 ? 1 : -1;
      store(id);
    } else if (roll < 0.65) {
      const ids = liveIds();
      if (ids.length === 0) continue;
      const id = pick(rand, ids);
      state.get(id).updatedMs = clockMs;
      store(id);
    } else if (roll < 0.75) {
      const ids = liveIds();
      if (ids.length === 0) continue;
      const id = pick(rand, ids);
      cache.workouts[id] = tombstone(cache.workouts[id].body, new Date(clockMs).toISOString());
    } else if (roll < 0.8) {
      counter += 1;
      cache.workouts[`w-${String(counter).padStart(4, '0')}`] = tombstone(null, new Date(clockMs).toISOString());
    } else {
      refreshKnown();
      stats.runs += 1;
      const runId = `run-${String(plan.runtime.runCounter + 1).padStart(4, '0')}`;
      const label = `seed ${seed} step ${step} ${runId}`;
      const trans = transitions(cache, plan.runtime.ledger, plan.runtime.activeFrom);
      stats.amended += trans.filter((t) => t.kind === 'AMENDED').length;
      stats.deletedAfterMatch += trans.filter((t) => t.kind === 'DELETED_AFTER_MATCH').length;
      stats.reattached += trans
        .filter((t) => t.kind === 'AMENDED')
        .reduce((n, t) => n + Object.keys(plan.runtime.ledger[t.id].detached).length, 0);

      const spy = decideSpy((stateBefore) => ({ outcome: holdOf(stateBefore), stateAfter: stateBefore, rule: 'test', reason: { code: 'TEST', params: {} } }));
      const report = reconcile(plan, cache, readsFor(plan), reconcileCtx(plan, { runId, decide: spy, engineVersion: ENGINE_VERSION }));
      assert.deepEqual(report.questions, [], `${label}: every routine equals its baseline, so nothing is asked`);
      for (const r of report.repairs) stats.results[r.result] = (stats.results[r.result] ?? 0) + 1;
      if (mutant === null) {
        assert.deepEqual(spy.calls.map((c) => [c.stateBefore.trackId, c.exposures.map(keyOf).sort()]), expectedCalls(plan, trans, cache), `${label}: re-decided decisions and their attached exposures`);
        const direct = repairs(plan, trans, decideSpy((stateBefore) => ({ outcome: holdOf(stateBefore), stateAfter: stateBefore, rule: 'test', reason: { code: 'TEST', params: {} } })), { runId, rules: R, versions: versionsOf(plan), engineVersion: ENGINE_VERSION });
        assert.deepEqual(direct, report.repairs, `${label}: repairs gives the report's repairs`);
      }
      const rebased = rebase(plan, report, answersOf(plan, report));
      const next = rebased.plan;
      const openNow = () => Object.keys(next.runtime.exposures).filter((k) => next.runtime.exposures[k].decisionId === null).sort();
      if (mutant === null) {
        assert.deepEqual(rebased.exposures.map(keyOf).sort(), openNow(), `${label}: the rebase hands phase 4 every open exposure`);
      } else {
        MUTANTS[mutant](next, trans);
      }
      decideOpen(next, mutant === null ? rebased.exposures.map(keyOf) : openNow(), runId);
      next.runtime.runCounter += 1;
      checkInvariants(next, cache, owner, label);
      if (mutant === null) {
        modelCommit(model, transitions(cache, model.runtime.ledger, model.runtime.activeFrom), cache, runId);
        assert.deepEqual(bookOf(next.runtime), bookOf(model.runtime), `${label}: the engine's ledger and exposure ownership equal the oracle's`);
      }
      plan = next;

      const rerunId = `run-${String(plan.runtime.runCounter + 1).padStart(4, '0')}`;
      const again = transitions(cache, plan.runtime.ledger, plan.runtime.activeFrom);
      for (const t of again) assert.ok(['SAME', 'PRE_PLAN', 'DELETED_UNSEEN'].includes(t.kind), `${label}: the re-run gives ${t.id} ${t.kind}`);
      const failing = decideSpy(() => assert.fail(`${label}: a re-run re-decides nothing`));
      const rerun = reconcile(plan, cache, readsFor(plan), reconcileCtx(plan, { runId: rerunId, decide: failing, engineVersion: ENGINE_VERSION }));
      assert.equal(rerun.nothingNew, true, `${label}: the re-run reports nothing new`);
      assert.deepEqual(rerun.repairs, []);
      const rebasedAgain = rebase(plan, rerun, answersOf(plan, rerun));
      assert.deepEqual(rebasedAgain.exposures, [], `${label}: the re-run has nothing to decide`);
      for (const field of ['ledger', 'exposures', 'decisions']) {
        assert.deepEqual(rebasedAgain.plan.runtime[field], plan.runtime[field], `${label}: the re-run leaves runtime.${field} as it is`);
      }
      assert.deepEqual(rebasedAgain.plan.prescription, plan.prescription, `${label}: the re-run leaves the prescription as it is`);
    }
  }
  return stats;
}

describe('random sequences of workouts, edits, deletions and runs, committed through reconcile and rebase (7 item 17)', () => {
  test('300 seeded sequences of 40 steps: the oracle agrees, I1 and I2 hold, nothing attaches to a deleted workout, re-runs change nothing', (t) => {
    const total = { runs: 0, amended: 0, deletedAfterMatch: 0, reattached: 0, results: {} };
    for (let seed = 1; seed <= 300; seed += 1) {
      const stats = runSequence(seed, 40);
      for (const key of ['runs', 'amended', 'deletedAfterMatch', 'reattached']) total[key] += stats[key];
      for (const [result, n] of Object.entries(stats.results)) total.results[result] = (total.results[result] ?? 0) + n;
    }
    t.diagnostic(`runs ${total.runs}, AMENDED ${total.amended}, DELETED_AFTER_MATCH ${total.deletedAfterMatch}, amendments with detached keys ${total.reattached}, repair results ${JSON.stringify(total.results)}`);
    assert.ok(total.runs > 1000, `runs: ${total.runs}`);
    assert.ok(total.amended > 300, `amendments: ${total.amended}`);
    assert.ok(total.deletedAfterMatch > 100, `deletions after use: ${total.deletedAfterMatch}`);
    assert.ok(total.reattached > 0, `amendments with remembered detached keys: ${total.reattached}`);
    assert.ok((total.results.repaired ?? 0) > 100, `silent repairs: ${total.results.repaired}`);
    assert.ok((total.results.superseded ?? 0) > 100, `superseded decisions: ${total.results.superseded}`);
  });

  for (const mutant of Object.keys(MUTANTS)) {
    test(`the check discriminates: a commit that ${mutant === 'reopenAmended' ? 're-opens amended exposures' : 'forgets detached keys'} breaks I1`, () => {
      let caught = 0;
      for (let seed = 1; seed <= 300 && caught === 0; seed += 1) {
        try {
          runSequence(seed, 40, { mutant });
        } catch (error) {
          if (!(error instanceof assert.AssertionError)) throw error;
          assert.match(error.message, /^I1 /, `the mutant is caught by I1, not by "${error.message}"`);
          caught += 1;
        }
      }
      assert.equal(caught, 1, `some seed shows the ${mutant} mutant breaking I1`);
    });
  }
});

// ---------------------------------------------------------------------------------------------------------------
// 3. I6 on random drift.

describe('I6: a value change on an exercise that a workout since the baseline performed is never adopted silently', () => {
  test('300 seeded scenarios on fixture F routine-B', () => {
    const plan = fixtureF();
    const B = plan.runtime.pushed.B.baseline;
    const cAt = Date.parse('2026-11-25T08:00:00.000Z');
    const baselineMs = Date.parse(B.updatedAt);
    let performedChecks = 0;
    for (let seed = 1; seed <= 300; seed += 1) {
      const rand = mulberry32(10_000 + seed);
      const workouts = [];
      for (let i = 0, n = between(rand, 0, 3); i < n; i += 1) {
        const inK = rand() < 0.6;
        const createdMs = inK ? between(rand, baselineMs, cAt + SKEW_MS) : between(rand, cAt + SKEW_MS + 1, cAt + 3 * 86_400_000);
        const exercises = [];
        for (const e of B.exercises) {
          if (rand() < 0.4) continue;
          const sets = rand() < 0.05 ? [] : e.sets.filter(() => rand() < 0.9).map((s) => ws(s.weightKg + 2.5 * between(rand, -2, 2), between(rand, 3, 14), { type: s.type }));
          exercises.push(wx(e.templateId, sets));
        }
        workouts.push(workout({ id: `w-${seed}-${i}`, routineId: 'routine-B', start: new Date(createdMs - 3_600_000).toISOString(), created: new Date(createdMs).toISOString(), exercises }));
      }
      const byNewest = (a, b) => (Date.parse(b.createdAt) - Date.parse(a.createdAt)) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
      const Kall = [...workouts].sort(byNewest);
      const K = Kall.filter((w) => Date.parse(w.createdAt) <= cAt + SKEW_MS);
      const C = structuredClone(B);
      for (const e of C.exercises) e.trackKey = null;
      C.updatedAt = new Date(cAt).toISOString();
      for (const e of C.exercises) {
        const roll = rand();
        const donors = workouts.filter((w) => w.exercises.some((x) => x.templateId === e.templateId && x.sets.length > 0));
        if (roll < 0.4 && donors.length > 0) {
          const logged = pick(rand, donors).exercises.find((x) => x.templateId === e.templateId);
          e.sets.forEach((s, j) => {
            if (logged.sets[j]) {
              s.weightKg = logged.sets[j].weightKg;
              s.reps = logged.sets[j].reps;
            }
          });
        } else if (roll < 0.7) {
          for (const s of e.sets) {
            if (rand() < 0.5) s.weightKg = s.weightKg + 2.5 * between(rand, -3, 3);
            if (rand() < 0.3) s.reps = between(rand, 4, 14);
          }
        }
      }
      const unseenDeletion = rand() < 0.1;
      const items = diffItems(B, C);
      const out = classify(items, { B, C, K, Kall, unseenDeletion, policy: { rangeClearedByAuto: null }, rules: R });
      for (const item of out) {
        if (item.kind !== 'value') continue;
        const templateId = item.key.slice(0, item.key.indexOf('#'));
        const performed = Kall.some((w) => w.exercises.some((x) => x.templateId === templateId && x.sets.length > 0));
        if (performed) {
          performedChecks += 1;
          assert.notEqual(item.class, 'edit', `seed ${seed}: ${itemTag(item)} was adopted although ${templateId} was performed since the baseline`);
        }
        if (item.class === 'auto') {
          assert.ok(K.some((w) => w.id === item.source), `seed ${seed}: ${itemTag(item)} is auto from ${item.source}, which is not a candidate`);
        }
      }
    }
    assert.ok(performedChecks > 300, `value items on performed exercises checked: ${performedChecks}`);
  });
});
