// Tests for planWrites (package S4-15; DESIGN.md 4.14, 7.5 step 7, 8.15, 10.3; [PRO] 2.17 `noteVersion`, 2.18, 2.19
// step 5, 2.21, 4.7, E17, edge cases 35 and 44, section 7 "Write planning"; REQUIREMENTS R-09-085, R-09-096). The
// expected write plans are E17's, written out by hand, plus the order and priority rules of [PRO] 2.18.
//
// Readings of points the design leaves open (listed in the package's test report):
// - A WritePlanEntry is [PRO] 4.7's {op, kind, session, routineId?, title?, consent?}. Kinds `content`, `unretire`,
//   `create` and `retire` are 4.7's; a reuse of another session's routine is `reuse` (2.18 and E17's word). E17's
//   "label only" PUT (a routine whose exercises did not change, rewritten for the routine note's version label) may be
//   kind `label` or `content`; only its op, session and routine are fixed here.
// - At build the folder entry is a POST whose kind names the folder and that carries no session.
// - The candidate handed to planWrites carries the head's `hevy` record (bindings, retired map): Hevy ids change only
//   when the apply records them.
// - A routine in `deleted` gets no write at all (nothing can be written to it), so a session that leaves the plan
//   with a deleted routine gets no retire PUT.
// - In 4.7's illustrative list a POST for D and a retire for E appear together; under 2.18 step 2 D would reuse E's
//   routine (E17's last bullet), so these tests follow 2.18 and E17.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { clone, deepFreeze, fixture, makeRules, seal, store } from './store-harness.test.mjs';

const E17 = fixture('e17');
const R = makeRules();
const CTX = Object.freeze({ isPro: true, mode: 'hevy', rules: R });
const LABEL_KINDS = ['label', 'content'];

const view = (entries) =>
  entries.map((entry) => ({ op: entry.op, session: entry.session ?? null, routineId: entry.routineId ?? null }));
const put = (session, routineId) => ({ op: 'PUT', session, routineId });
const post = (session) => ({ op: 'POST', session, routineId: null });

function next(head, prescription, over = {}) {
  const plan = clone(head);
  plan.prescription = clone(prescription);
  plan.header = {
    ...plan.header,
    version: head.header.version + 1,
    parentVersion: head.header.version,
    kind: 'prescription',
    source: 'recalc',
    rollbackOf: null,
    parentHash: head.header.contentHash,
    noteVersion: head.header.version + 1,
    appliedAt: null,
    ...over,
  };
  return seal(plan);
}

function curlTrack(id, slotKey) {
  return { ...clone(E17.v5.prescription.tracks['tr-37FCC2BB-1']), trackId: id, slots: [slotKey] };
}

function newSession(key, trackId) {
  const slot = { ...clone(E17.v5.prescription.sessions[2].slots[1]), key: `${key}0`, trackId };
  return { key, title: `${key} - Full Body`, kind: 'FB', status: 'active', agreedCount: 1, userRoutineLines: [], slots: [slot] };
}

/** `p` with sessions added at the end, each one curl slot on a track of its own. */
function withSessions(p, keys) {
  const out = clone(p);
  keys.forEach((key, i) => {
    const trackId = `tr-37FCC2BB-${i + 2}`;
    out.sessions.push(newSession(key, trackId));
    out.tracks[trackId] = curlTrack(trackId, `${key}0`);
  });
  return out;
}

/** `p` without session `key` and the tracks only its slots used. */
function withoutSession(p, key) {
  const out = clone(p);
  const dropped = out.sessions.find((s) => s.key === key);
  out.sessions = out.sessions.filter((s) => s.key !== key);
  const kept = new Set(out.sessions.flatMap((s) => s.slots.map((slot) => slot.trackId)));
  for (const slot of dropped.slots) if (!kept.has(slot.trackId)) delete out.tracks[slot.trackId];
  return out;
}

function withRetired(plan, routineId, formerKey, retiredIn) {
  const out = clone(plan);
  out.hevy.retired[routineId] = { formerKey, title: `RETIRED - ${formerKey} - Full Body`, retiredIn };
  out.hevy.bindings[formerKey] = { routineId, routineIdHistory: [], status: 'retired' };
  return out;
}

function assertLabelOnly(entry, label) {
  assert.ok(LABEL_KINDS.includes(entry.kind), `${label}: a label-only PUT is kind label or content, got ${entry.kind}`);
}

describe('planWrites at build (DESIGN.md 7.5 step 7, 4.14)', () => {
  function buildCandidate(mode = 'hevy') {
    const p = clone(E17.v5);
    p.header = {
      ...p.header,
      version: 1,
      parentVersion: null,
      source: 'build',
      parentHash: null,
      noteVersion: 1,
      appliedAt: null,
      verification: 'not_written',
    };
    p.hevy = { mode, folderId: null, folderTitle: 'Full Body 3x', bindings: {}, retired: {}, customTemplates: {} };
    p.runtime.runCounter = 1;
    p.changelog = [];
    return seal(p);
  }

  test('creates the folder, then one routine per session in session order; nothing else', () => {
    const entries = store('planWrites')(null, buildCandidate(), [], CTX);
    assert.equal(entries.length, 4);
    assert.ok(entries.every((entry) => entry.op === 'POST'), 'only POSTs');
    assert.equal(entries[0].session ?? null, null, 'the folder belongs to no session');
    assert.match(String(entries[0].kind), /folder/i);
    assert.deepEqual(view(entries.slice(1)), [post('A'), post('B'), post('C')]);
  });

  test('in local-only mode nothing is written to Hevy', () => {
    assert.deepEqual(store('planWrites')(null, buildCandidate('local-only'), [], { ...CTX, mode: 'local-only' }), []);
  });
});

describe('planWrites for later versions ([PRO] 2.18, E17)', () => {
  test('E17 v5 -> v6 (RESTRUCTURE_FEWER_DAYS): PUT r-a label only, PUT r-b content, then retire r-c last', () => {
    const candidate = clone(E17.v6);
    candidate.hevy = clone(E17.v5.hevy);
    const entries = store('planWrites')(clone(E17.v5), candidate, [], CTX);
    assert.deepEqual(view(entries), [put('A', 'r-a'), put('B', 'r-b'), put('C', 'r-c')]);
    assertLabelOnly(entries[0], 'A');
    assert.equal(entries[1].kind, 'content');
    assert.equal(entries[2].kind, 'retire');
    assert.equal(entries[2].title, 'RETIRED - C - Full Body');
  });

  test('E17 v6 -> v7 (bench LOAD_UP): PUT r-a label only, PUT r-b content; the retired r-c is left alone', () => {
    const entries = store('planWrites')(clone(E17.v6), clone(E17.v7), [], CTX);
    assert.deepEqual(view(entries), [put('A', 'r-a'), put('B', 'r-b')]);
    assertLabelOnly(entries[0], 'A');
    assert.equal(entries[1].kind, 'content');
  });

  test('a state version writes nothing (its routine notes keep their label)', () => {
    const candidate = next(E17.v7, E17.v7.prescription, { kind: 'state', noteVersion: E17.v7.header.noteVersion });
    candidate.prescription.tracks['tr-0393F233-1'].counters.noProgress = 1;
    seal(candidate);
    assert.deepEqual(store('planWrites')(clone(E17.v7), candidate, [], CTX), []);
  });

  test('E17 rollback v7 -> v5 (committed as v8): PUT r-a label only, PUT r-b with v5 content, un-retire r-c as C', () => {
    const candidate = next(E17.v7, E17.v5.prescription, { source: 'rollback', rollbackOf: 5 });
    const entries = store('planWrites')(clone(E17.v7), candidate, [], CTX);
    assert.deepEqual(view(entries), [put('A', 'r-a'), put('B', 'r-b'), put('C', 'r-c')]);
    assertLabelOnly(entries[0], 'A');
    assert.equal(entries[1].kind, 'content');
    assert.equal(entries[2].kind, 'unretire');
  });

  test('E17 rollback with r-c deleted in the app: PUT r-a, PUT r-b, then POST session C (a permanent create)', () => {
    const candidate = next(E17.v7, E17.v5.prescription, { source: 'rollback', rollbackOf: 5 });
    const entries = store('planWrites')(clone(E17.v7), candidate, ['r-c'], CTX);
    assert.deepEqual(view(entries), [put('A', 'r-a'), put('B', 'r-b'), post('C')]);
    assert.equal(entries[2].kind, 'create');
  });

  test('E17 from v7, a restructure to A, B, D: D reuses the retired r-c by a PUT; no POST', () => {
    const candidate = next(E17.v7, withSessions(E17.v7.prescription, ['D']));
    const entries = store('planWrites')(clone(E17.v7), candidate, [], CTX);
    assert.deepEqual(view(entries), [put('A', 'r-a'), put('B', 'r-b'), put('D', 'r-c')]);
    assert.equal(entries[2].kind, 'reuse');
  });

  test('E17 from v5, a restructure that drops C and adds D in one apply: D takes r-c; no retire, no POST', () => {
    const candidate = next(E17.v5, withSessions(withoutSession(E17.v5.prescription, 'C'), ['D']));
    const entries = store('planWrites')(clone(E17.v5), candidate, [], CTX);
    assert.deepEqual(view(entries), [put('A', 'r-a'), put('B', 'r-b'), put('D', 'r-c')]);
    assertLabelOnly(entries[0], 'A');
    assertLabelOnly(entries[1], 'B');
    assert.equal(entries[2].kind, 'reuse');
  });

  test('retired routines are reused most recently retired first', () => {
    const head = withRetired(E17.v7, 'r-x', 'X', 3);
    const candidate = next(head, withSessions(head.prescription, ['D', 'E']));
    const entries = store('planWrites')(head, candidate, [], CTX);
    assert.deepEqual(view(entries), [put('A', 'r-a'), put('B', 'r-b'), put('D', 'r-c'), put('E', 'r-x')]);
    assert.deepEqual([entries[2].kind, entries[3].kind], ['reuse', 'reuse']);
  });

  test("un-retiring the session's own routine comes before reusing a more recently retired one", () => {
    const head = withRetired(E17.v7, 'r-x', 'X', 7);
    const candidate = next(head, E17.v5.prescription, { source: 'rollback', rollbackOf: 5 });
    const entries = store('planWrites')(head, candidate, [], CTX);
    assert.deepEqual(view(entries), [put('A', 'r-a'), put('B', 'r-b'), put('C', 'r-c')]);
    assert.equal(entries[2].kind, 'unretire');
  });

  test('a routine leaving the plan in this apply is reused before a retired one', () => {
    const head = withRetired(E17.v5, 'r-x', 'X', 4);
    const candidate = next(head, withSessions(withoutSession(head.prescription, 'C'), ['D']));
    const entries = store('planWrites')(head, candidate, [], CTX);
    assert.deepEqual(view(entries), [put('A', 'r-a'), put('B', 'r-b'), put('D', 'r-c')]);
    assert.equal(entries[2].kind, 'reuse');
  });

  test('POSTs come after every PUT, and a deleted routine is never written to', () => {
    const candidate = clone(E17.v6);
    candidate.hevy = clone(E17.v5.hevy);
    const entries = store('planWrites')(clone(E17.v5), candidate, ['r-a', 'r-c'], CTX);
    assert.deepEqual(view(entries), [put('B', 'r-b'), post('A')]);
    assert.equal(entries[0].kind, 'content');
    assert.equal(entries[1].kind, 'create');
  });

  test('on a free account reuse still comes first (a retired routine counts toward the cap)', () => {
    const candidate = next(E17.v7, withSessions(E17.v7.prescription, ['D']));
    const entries = store('planWrites')(clone(E17.v7), candidate, [], { ...CTX, isPro: false });
    assert.deepEqual(view(entries), [put('A', 'r-a'), put('B', 'r-b'), put('D', 'r-c')]);
  });

  test('is deterministic and does not modify the head, the candidate or the deleted list', () => {
    const head = deepFreeze(clone(E17.v7));
    const candidate = deepFreeze(next(E17.v7, E17.v5.prescription, { source: 'rollback', rollbackOf: 5 }));
    const deleted = Object.freeze(['r-c']);
    const first = store('planWrites')(head, candidate, deleted, CTX);
    const second = store('planWrites')(head, candidate, deleted, CTX);
    assert.deepEqual(first, second);
    assert.deepEqual(view(first), [put('A', 'r-a'), put('B', 'r-b'), post('C')]);
  });
});
