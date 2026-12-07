// Tests for planWrites, desiredRoutine and retiredRoutine (package S4-15; DESIGN.md 4.14, 4.13 `Rebased.routines`, 7.5
// step 7, 8.15, 10.3, 10.4, 10.5, 10.7, 4.18 `renderRoutineNote` and `dropped`, section 9 C1 and C26; 8.1 changes 131
// and 132; [PRO] 2.17 `noteVersion`, 2.18, 2.19 step 5, 2.21, 4.7, E17, edge cases 35 and 44, section 7 "Write
// planning"; [SYN] 2.3.10, 2.5 steps 2, 4 and 5, 2.7; REQUIREMENTS R-09-085, R-09-096). The expected write plans are
// E17's, written out by hand, plus the order and priority rules of [PRO] 2.18 and 4.14's `held`, `routines` and
// `changed`; the expected routine notes are 10.3's English template and the test's German phrases.
//
// Readings of points the design leaves open (listed in the package's test report):
// - A recreation's folder (4.14: `plan`, `my-routines`, `new-folder`) reaches the request body, which stageRun builds;
//   at the planWrites level only the entries and their order are checked, and a `new-folder` recreation needs a folder
//   POST before the routine's write.
// - A custom-template POST is the entry that names the consented entry (`entryId`) and no session.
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

import { findPersonal, personalMarkers, phrasesNeeded, withDroppedPhrases } from '../../engine/notes/phrasebook.mjs';
import { renderRoutineNote } from '../../engine/notes/render.mjs';
import { clone, deepFreeze, fixture, makeRules, seal, store } from './store-harness.test.mjs';
import { DB, RESOLUTION, RULES, TAXONOMY, buildSessions, buildVersion } from './store-fake-harness.test.mjs';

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

  const CUSTOM = 'bicep_curl_dumbbell';
  const unresolved = (reason) => ({
    taxonomyVersion: '1.1.0',
    entries: { [CUSTOM]: { status: 'unavailable', via: null, templateId: null, reason, titleDrift: null, candidates: [], keptBy: null } },
    templateToEntry: {},
  });

  /** The build candidate with C1's curl a custom exercise the user consented to (H-EX-6), not yet in Hevy. */
  function customCandidate({ consent = true } = {}) {
    const p = buildCandidate();
    p.profile.consents.customExercises = consent ? [CUSTOM] : [];
    const slot = p.prescription.sessions[2].slots[1];
    assert.equal(slot.entryId, CUSTOM, 'test setup: C1 is the curl');
    slot.templateId = `custom:${CUSTOM}`;
    p.prescription.tracks[slot.trackId].templateId = `custom:${CUSTOM}`;
    return seal(p);
  }

  test('a consented custom exercise with no template of its title is created first: its template POST, then the folder, then the routines (7.5 step 7; section 9 C1)', () => {
    const entries = store('planWrites')(null, customCandidate(), [], { ...CTX, resolution: unresolved('not_found') });
    assert.equal(entries.length, 5, JSON.stringify(entries));
    assert.equal(entries[0].op, 'POST');
    assert.equal(entries[0].entryId, CUSTOM, 'the template POST names the consented entry');
    assert.equal(entries[0].session ?? null, null, 'and belongs to no session');
    assert.match(String(entries[1].kind), /folder/i, 'then the folder');
    assert.deepEqual(view(entries.slice(2)), [post('A'), post('B'), post('C')], 'then one routine per session');
  });

  test('consent covers only not_found: an entry unavailable for a changed type, an ambiguous title or a duplicate is never created (section 9 C1)', () => {
    for (const reason of ['type_changed', 'type_mismatch', 'ambiguous_title', 'duplicate_template']) {
      const entries = store('planWrites')(null, customCandidate(), [], { ...CTX, resolution: unresolved(reason) });
      assert.deepEqual(entries.filter((e) => e.entryId === CUSTOM), [], `${reason}: no template POST`);
    }
  });

  test('without the consent no custom template is created', () => {
    const entries = store('planWrites')(null, customCandidate({ consent: false }), [], { ...CTX, resolution: unresolved('not_found') });
    assert.deepEqual(entries.filter((e) => e.entryId === CUSTOM), []);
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

// ---------------------------------------------------------------------------------------------------------------
// Routines this run does not write, changed payloads and recreations (DESIGN.md 4.14 planWrites, 4.13 Rebased).

const routinesOf = (statuses) => Object.entries(statuses).map(([session, status]) => ({ session, routineId: `r-${session.toLowerCase()}`, ...status }));

describe('planWrites: a held or skipped routine gets no entry (DESIGN.md 4.14, 4.13; [SYN] 2.3.10, 2.5 steps 2 and 5, 2.7)', () => {
  test("a session in held (C14's NOTE_AT_CAP) gets no entry although its rendering changed: E17 v6 -> v7 with B held writes A only", () => {
    const entries = store('planWrites')(clone(E17.v6), clone(E17.v7), [], { ...CTX, held: ['B'] });
    assert.deepEqual(view(entries), [put('A', 'r-a')]);
  });

  test('held withholds a label-only PUT and an un-retire as well: the E17 rollback v7 -> v5 with A and C held writes B only', () => {
    const candidate = next(E17.v7, E17.v5.prescription, { source: 'rollback', rollbackOf: 5 });
    const entries = store('planWrites')(clone(E17.v7), candidate, [], { ...CTX, held: ['A', 'C'] });
    assert.deepEqual(view(entries), [put('B', 'r-b')]);
    assert.equal(entries[0].kind, 'content');
  });

  test('a routine the rebase skipped (an unanswered question) gets no entry whatever its rendering', () => {
    const routines = routinesOf({ A: { status: 'resolved', layout: 'plan' }, B: { status: 'skipped', questions: ['q-0123456789ab'] } });
    const entries = store('planWrites')(clone(E17.v6), clone(E17.v7), [], { ...CTX, routines });
    assert.deepEqual(view(entries), [put('A', 'r-a')]);
  });

  test('resolved routines are planned as without routines', () => {
    const routines = routinesOf({ A: { status: 'resolved', layout: 'plan' }, B: { status: 'resolved', layout: 'current' } });
    const entries = store('planWrites')(clone(E17.v6), clone(E17.v7), [], { ...CTX, routines });
    assert.deepEqual(view(entries), [put('A', 'r-a'), put('B', 'r-b')]);
    assert.deepEqual(view(entries), view(store('planWrites')(clone(E17.v6), clone(E17.v7), [], CTX)));
  });

  test('held and skipped together: E17 v6 -> v7 with A skipped and B held writes nothing', () => {
    const routines = routinesOf({ A: { status: 'skipped', questions: ['q-0123456789ab'] }, B: { status: 'resolved', layout: 'plan' } });
    assert.deepEqual(store('planWrites')(clone(E17.v6), clone(E17.v7), [], { ...CTX, routines, held: ['B'] }), []);
  });
});

describe("planWrites: changed lists the sessions whose payload differs from Hevy's routine ([SYN] 2.5 step 5)", () => {
  test('in a state version, which writes nothing of its own, a changed session gets a content PUT and no other session is written', () => {
    const candidate = next(E17.v7, E17.v7.prescription, { kind: 'state', noteVersion: E17.v7.header.noteVersion });
    candidate.prescription.tracks['tr-0393F233-1'].counters.noProgress = 1;
    seal(candidate);
    const entries = store('planWrites')(clone(E17.v7), candidate, [], { ...CTX, changed: ['B'] });
    assert.deepEqual(view(entries), [put('B', 'r-b')]);
    assert.equal(entries[0].kind, 'content');
  });

  test('a changed session that is held still gets no entry', () => {
    const candidate = next(E17.v7, E17.v7.prescription, { kind: 'state', noteVersion: E17.v7.header.noteVersion });
    assert.deepEqual(store('planWrites')(clone(E17.v7), candidate, [], { ...CTX, changed: ['B'], held: ['B'] }), []);
  });
});

describe("planWrites: a recreation (the routine deleted in the app, the folder question answered) is written by [PRO] 2.18's order (DESIGN.md 4.14, 4.13)", () => {
  test('with a retired routine of the plan to reuse, the recreation reuses it by a PUT instead of a POST: E17 v7, r-b deleted', () => {
    const candidate = next(E17.v7, E17.v7.prescription);
    const routines = routinesOf({ A: { status: 'resolved', layout: 'plan' }, B: { status: 'recreate', folder: 'plan' } });
    const entries = store('planWrites')(clone(E17.v7), candidate, ['r-b'], { ...CTX, routines });
    assert.deepEqual(view(entries), [put('A', 'r-a'), put('B', 'r-c')]);
    assert.equal(entries[1].kind, 'reuse');
  });

  for (const folder of ['plan', 'my-routines']) {
    test(`with none to reuse, the recreation (folder ${folder}) is a POST after every PUT, and no folder is created: E17 v5, r-b deleted`, () => {
      const candidate = next(E17.v5, E17.v5.prescription);
      const routines = routinesOf({ A: { status: 'resolved', layout: 'plan' }, B: { status: 'recreate', folder }, C: { status: 'resolved', layout: 'plan' } });
      const entries = store('planWrites')(clone(E17.v5), candidate, ['r-b'], { ...CTX, routines });
      assert.deepEqual(view(entries), [put('A', 'r-a'), put('C', 'r-c'), post('B')]);
      assert.equal(entries[2].kind, 'create');
    });
  }

  test('a recreation into a new folder: the folder POST comes before the routine POST that goes into it', () => {
    const candidate = next(E17.v5, E17.v5.prescription);
    const routines = routinesOf({ A: { status: 'resolved', layout: 'plan' }, B: { status: 'recreate', folder: 'new-folder' }, C: { status: 'resolved', layout: 'plan' } });
    const entries = store('planWrites')(clone(E17.v5), candidate, ['r-b'], { ...CTX, routines });
    const folderAt = entries.findIndex((e) => e.op === 'POST' && /folder/i.test(String(e.kind)) && (e.session ?? null) === null);
    const routineAt = entries.findIndex((e) => e.op === 'POST' && e.session === 'B');
    assert.ok(folderAt >= 0, `a folder POST: ${JSON.stringify(entries)}`);
    assert.ok(routineAt > folderAt, 'before the routine POST');
    assert.deepEqual(view(entries.filter((e, i) => i !== folderAt)), [put('A', 'r-a'), put('C', 'r-c'), post('B')]);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// desiredRoutine: an unmanaged exercise is copied from Hevy unchanged but for our intact STOP line (DESIGN.md 4.14,
// 10.1, 10.5, C26; [SYN] 2.3.8, 2.5 step 4).

describe("desiredRoutine: an unmanaged exercise is Hevy's, but for our intact STOP line (DESIGN.md 4.14, 10.5; [SYN] 2.5 step 4)", () => {
  const SESSIONS = buildSessions();
  const STOP = SESSIONS.A.generatedLines.A0.STOP;

  /** The toy plan's v1 with routine A pushed as the build wrote it, and A0 now unmanaged (an exercise that becomes unmanaged). */
  function planWithUnmanagedA0() {
    const plan = buildVersion();
    const session = plan.prescription.sessions[0];
    plan.runtime.pushed.A = {
      runId: 'run-0001',
      payloadHash: `sha256:${'0'.repeat(64)}`,
      baseline: {
        title: session.title,
        folderId: 4242,
        note: { readable: false },
        updatedAt: '2026-11-24T10:00:01.000Z',
        exercises: session.slots.map((slot) => ({ templateId: slot.templateId, trackKey: slot.key, supersetId: slot.supersetGroup, restSeconds: slot.restSeconds, note: SESSIONS.A.notes[slot.key], sets: [] })),
      },
      routineNote: 'Full Body 3x v1.',
      routineNoteLines: ['Full Body 3x v1.'],
      generatedLines: clone(SESSIONS.A.generatedLines),
      generatedInputs: {},
      verification: { status: 'verified', fields: [], routineNote: 'not_readable', at: '2026-11-24T10:00:02.000Z' },
    };
    session.slots[0].managed = false;
    return plan;
  }

  const setRow = (type, weightKg, reps) => ({ type, weightKg, reps, repRange: null, durationSeconds: null, distanceMeters: null });

  /** A0 as Hevy holds it: the user's own rest and sets, and a note holding `note`. */
  function hevyA0(plan, note) {
    return {
      templateId: plan.prescription.sessions[0].slots[0].templateId,
      trackKey: 'A0',
      supersetId: null,
      restSeconds: 90,
      note,
      sets: [setRow('warmup', 20, 10), setRow('normal', 40, 8), setRow('normal', 40, 8)],
    };
  }

  function desiredA0(plan, current) {
    const x = {
      R: RULES,
      db: DB,
      taxonomy: TAXONOMY,
      phrasebook: null,
      folderId: 4242,
      pendingTemplates: [],
      resolution: RESOLUTION,
      notes: Object.fromEntries(Object.entries(SESSIONS.A.notes).filter(([slot]) => slot !== 'A0')),
      routineNote: 'Full Body 3x v1.',
      current: { A0: current },
    };
    const { desired } = store('desiredRoutine')(plan, 'A', x);
    const e = desired.exercises[0];
    return { exercise: { templateId: e.templateId, supersetId: e.supersetId ?? null, restSeconds: e.restSeconds, note: e.note, sets: e.sets }, desired };
  }

  const project = (current) => ({ templateId: current.templateId, supersetId: current.supersetId, restSeconds: current.restSeconds, note: current.note, sets: clone(current.sets) });

  test('test setup: the stored STOP line is the build\'s, on A0', () => {
    assert.equal(STOP, 'STOP: sharp, rising or lingering pain -> stop; take the gentler swap or skip it today.');
  });

  test('our intact STOP line, the last line, is removed; template, rest, superset, sets and the user\'s lines are copied unchanged', () => {
    const plan = planWithUnmanagedA0();
    const current = hevyA0(plan, `Keep the bar close.\n${STOP}`);
    assert.deepEqual(desiredA0(plan, current).exercise, { ...project(current), note: 'Keep the bar close.' });
  });

  test('our intact STOP line between two lines of the user is removed and the user\'s lines keep their order', () => {
    const plan = planWithUnmanagedA0();
    const current = hevyA0(plan, `Line one.\n${STOP}\nLine two.`);
    assert.deepEqual(desiredA0(plan, current).exercise, { ...project(current), note: 'Line one.\nLine two.' });
  });

  test('a STOP line the user edited is their line and stays (10.5)', () => {
    const plan = planWithUnmanagedA0();
    const current = hevyA0(plan, 'Keep the bar close.\nSTOP: if it hurts, stop.');
    assert.deepEqual(desiredA0(plan, current).exercise, project(current));
  });

  test('a note without our STOP line is copied byte for byte, and so is the whole exercise', () => {
    const plan = planWithUnmanagedA0();
    const current = hevyA0(plan, 'Keep the bar close.\nMy own cue.');
    assert.deepEqual(desiredA0(plan, current).exercise, project(current));
  });

  test("the managed exercises keep the note step's notes", () => {
    const plan = planWithUnmanagedA0();
    const { desired } = desiredA0(plan, hevyA0(plan, `Keep the bar close.\n${STOP}`));
    for (const [i, slot] of plan.prescription.sessions[0].slots.entries()) {
      if (i === 0) continue;
      assert.equal(desired.exercises[i].note, SESSIONS.A.notes[slot.key], slot.key);
    }
  });

  test("a session with an unmanaged exercise needs its current form in Hevy: without x.current it is refused, never filled from the plan's prescription", () => {
    const plan = planWithUnmanagedA0();
    const x = { R: RULES, db: DB, taxonomy: TAXONOMY, phrasebook: null, folderId: 4242, pendingTemplates: [], resolution: RESOLUTION, notes: SESSIONS.A.notes, routineNote: 'Full Body 3x v1.' };
    assert.throws(() => store('desiredRoutine')(plan, 'A', x));
  });
});

// ---------------------------------------------------------------------------------------------------------------
// The payload builder renders the routine note and the retirement note with the phrasebook the note step gives it,
// its in-memory `dropped` set included, so the routine note sent is the one C14 checked (DESIGN.md 4.18
// `renderRoutineNote` and `dropped`, 10.3, 10.4, 10.7; 4.14 `desiredRoutine`, `retiredRoutine`; 8.1 changes 131, 132).

describe("desiredRoutine and retiredRoutine render with the note step's phrasebook, its dropped set included (DESIGN.md 4.18, 10.3, 10.4, 10.7)", () => {
  // 10.3's English note; its warm-up line names the two lifts the ramp sets go before (review findings P5R-07 and
  // Stage 6 P1L-01): session A's first loaded compound of each region, the Romanian deadlift and the chest press.
  // D-093: the range line follows the warm-up line on every routine note.
  const EN_LINES = Object.freeze([
    'Full Body 3x v1.',
    'Warm-up: 5 min easy, then 2 light ramp sets before Romanian Deadlift (Barbell) and before Chest Press (Machine).',
    'Range: full, but only as far as you control without pain.',
    'Missed a day? Just do the next session.',
    'Pain: mild and steady is OK; sharp, rising or lingering means stop and swap.',
    'General guidance, not medical advice.',
  ]);
  const RETIRED_EN = 'Retired by recalculate-plan. Delete this routine in the Hevy app.';
  // D-097: the warm-up phrases state time.generalWarmupSec through {minutes}, as the English ones do.
  const GERMAN = Object.freeze({
    'routine.title': '{name} Version {version}.',
    'routine.plan': 'Plan',
    'routine.warmup': 'Aufwärmen: {minutes} Min locker, dann 2 leichte Steigerungssätze vor {lifts}.',
    'routine.warmupLifts': '{first} und vor {second}',
    'routine.warmupSets': 'Aufwärmen: {minutes} Min locker; die Steigerungssätze stehen in der Routine.',
    'routine.range': 'Bewegungsumfang: voll, aber nur so weit, wie du ihn ohne Schmerz kontrollierst.',
    'routine.missedFullBody': 'Einen Tag verpasst? Mach einfach die nächste Einheit.',
    'routine.missedSplit': 'Einen Tag verpasst? Mach die nächste Einheit der Reihe nach.',
    'routine.pain': 'Schmerz: leicht und gleichbleibend ist in Ordnung; stechend, zunehmend oder anhaltend heißt aufhören und tauschen.',
    'routine.disclaimer': 'Allgemeine Hinweise, keine medizinische Beratung.',
    'routine.retired': 'Von recalculate-plan stillgelegt. Lösche diese Routine in der Hevy-App.',
  });
  const DE_LINES = Object.freeze([
    'Full Body 3x Version 1.',
    'Aufwärmen: 5 Min locker, dann 2 leichte Steigerungssätze vor Romanian Deadlift (Barbell) und vor Chest Press (Machine).',
    GERMAN['routine.range'],
    GERMAN['routine.missedFullBody'],
    GERMAN['routine.pain'],
    GERMAN['routine.disclaimer'],
  ]);
  const KNEE = Object.freeze({ region: 'knee', severity: 'mild', aggravatingTags: [], restrictionTags: [], adviceUnmapped: false, description: '', professionalAdvice: null });

  const german = (over = {}) => ({ schema: 'phrasebook/1', lang: 'de', phrases: { ...GERMAN, ...over } });

  function routineNoteOf(plan, phrasebook, over = {}) {
    const x = { R: RULES, db: DB, taxonomy: TAXONOMY, phrasebook, folderId: 4242, pendingTemplates: [], resolution: RESOLUTION, notes: {}, ...over };
    const { desired, routineNoteLines } = store('desiredRoutine')(plan, 'A', x);
    return { text: desired.routineNote, lines: routineNoteLines };
  }

  /** The toy plan in German after a later knee report (the candidate's `profile'`, 10.7). */
  function kneeReported() {
    const plan = buildVersion();
    plan.profile.language = 'de';
    plan.profile.injuries = [clone(KNEE)];
    return plan;
  }

  /** The phrasebook the recalc and rollback note step renders with: the stored one and its `dropped` set (4.18, 10.7). */
  function noteStepPhrasebook(plan, stored) {
    const requests = phrasesNeeded({ prescription: plan.prescription, profile: plan.profile }, DB, null);
    return withDroppedPhrases(stored, requests, { profile: plan.profile, taxonomy: TAXONOMY, db: DB });
  }

  test("test setup: the toy plan is a full-body plan without ramp sets, so 10.3's English note has these six lines, and the German phrasebook translates each", () => {
    const plan = buildVersion();
    assert.ok(plan.prescription.sessions.every((s) => s.kind === 'FB'));
    assert.equal(plan.profile.warmupSets, false);
    assert.deepEqual(routineNoteOf(plan, null), { text: EN_LINES.join('\n'), lines: [...EN_LINES] });
    assert.deepEqual(routineNoteOf(plan, german()), { text: DE_LINES.join('\n'), lines: [...DE_LINES] });
  });

  test('a phrase in the dropped set (key to text) renders in English and every other line keeps its translation; the stored lines are the rendered ones', () => {
    const phrasebook = { ...german(), dropped: { 'routine.pain': GERMAN['routine.pain'] } };
    const expected = [DE_LINES[0], DE_LINES[1], DE_LINES[2], DE_LINES[3], EN_LINES[4], DE_LINES[5]];
    assert.deepEqual(routineNoteOf(buildVersion(), phrasebook), { text: expected.join('\n'), lines: expected });
  });

  test('a dropped set of keys only (4.18: "the keys (or key to text)") renders those phrases in English too', () => {
    const phrasebook = { ...german(), dropped: ['routine.title', 'routine.disclaimer'] };
    const expected = [EN_LINES[0], DE_LINES[1], DE_LINES[2], DE_LINES[3], DE_LINES[4], EN_LINES[5]];
    assert.deepEqual(routineNoteOf(buildVersion(), phrasebook), { text: expected.join('\n'), lines: expected });
  });

  test('after a later knee report the stored German phrasebook lacks region.knee, so every routine phrase (it concerns no region) is dropped and the whole note reads in English (10.7, 8.1 change 131)', () => {
    const plan = kneeReported();
    const phrasebook = noteStepPhrasebook(plan, german());
    assert.deepEqual(Object.keys(phrasebook.dropped ?? {}).sort(), Object.keys(GERMAN).sort(), 'test setup: every stored routine phrase is dropped');
    assert.deepEqual(routineNoteOf(plan, phrasebook), { text: EN_LINES.join('\n'), lines: [...EN_LINES] });
  });

  test('once the skill supplies region.knee, no routine phrase names the knee: nothing is dropped and the note reads in German again', () => {
    const plan = kneeReported();
    const stored = german({ 'region.knee': 'Knie' });
    const phrasebook = noteStepPhrasebook(plan, stored);
    assert.equal(phrasebook, stored, 'test setup: nothing is dropped');
    assert.deepEqual(routineNoteOf(plan, phrasebook), { text: DE_LINES.join('\n'), lines: [...DE_LINES] });
  });

  test("the plan name is checked with C14's markers: the plan's validated phrasebook, its dropped phrases' words included, allow-lists a free-text word, so the first line names the plan; explicit markers are used as given (4.18 renderRoutineNote, 10.7)", () => {
    const plan = kneeReported();
    plan.profile.planName = 'Einheit Plan';
    plan.profile.injuries[0].description = 'Einheit';
    const stored = german();
    const phrasebook = noteStepPhrasebook(plan, stored);
    assert.equal(phrasebook.dropped?.['routine.missedFullBody'], GERMAN['routine.missedFullBody'], 'test setup: the phrase that holds "Einheit" is dropped');
    const c14Markers = personalMarkers(plan.profile, TAXONOMY, stored, DB);
    const withoutDroppedWords = personalMarkers(plan.profile, TAXONOMY, phrasebook, DB);
    assert.deepEqual(findPersonal(plan.profile.planName, c14Markers, { name: true }), [], "test setup: the stored phrasebook's words allow-list the description's word");
    assert.deepEqual(findPersonal(plan.profile.planName, withoutDroppedWords, { name: true }), ['einheit'], "test setup: without the dropped phrases' words, the description's word marks the name");

    const named = ['Einheit Plan v1.', ...EN_LINES.slice(1)];
    const session = plan.prescription.sessions.find((s) => s.key === 'A');
    const c14 = renderRoutineNote(session, {
      planName: plan.profile.planName,
      noteVersion: 1,
      fullBodyPlan: true,
      warmupSets: false,
      phrasebook,
      R: RULES,
      markers: c14Markers,
      profile: plan.profile,
      taxonomy: TAXONOMY,
      db: DB,
      resolution: RESOLUTION,
    });
    assert.deepEqual(c14.lines, named, "test setup: C14's render names the plan in the English template");
    assert.deepEqual(routineNoteOf(plan, phrasebook), { text: named.join('\n'), lines: named }, 'the routine note sent is the one C14 checked');

    const neutral = ['Plan v1.', ...EN_LINES.slice(1)];
    assert.deepEqual(routineNoteOf(plan, phrasebook, { markers: withoutDroppedWords }), { text: neutral.join('\n'), lines: neutral }, 'x.markers is used as given');
  });

  // Stage 6 P4L-01 and P4F-02 (D-074): at a session cap of 30 minutes or less every session estimate counts 1 ramp set
  // per region, and the routine note sent says so; an accepted plan-wide CAP_OVERRIDE above 30 is the plan's cap.
  test('P4L-01: at a 30-minute cap the routine note sent says 1 light ramp set per region, as every estimate counts (D-074)', () => {
    const plan = buildVersion();
    plan.profile.sessionCapMin = 30;
    const one = 'Warm-up: 5 min easy, then 1 light ramp set before Romanian Deadlift (Barbell) and before Chest Press (Machine).';
    assert.deepEqual(routineNoteOf(plan, null).lines, [EN_LINES[0], one, ...EN_LINES.slice(2)]);
    plan.profile.acceptedDecisions = [...(plan.profile.acceptedDecisions ?? []), { code: 'CAP_OVERRIDE', scope: {}, value: 40 }];
    assert.deepEqual(routineNoteOf(plan, null).lines, [...EN_LINES]);
  });

  // Stage 6 P1L-01 and P1F-04: the line names the lifts in the session's order as it stands, so an in-app reorder that
  // puts an isolation lift first moves nothing, and one that puts the row first names the row.
  test('P1L-01 and P1F-04: after a reorder the routine note names the first loaded compound of each region in the new order', () => {
    const plan = buildVersion();
    const session = plan.prescription.sessions.find((s) => s.key === 'A');
    const byEntry = (id) => session.slots.find((slot) => slot.entryId === id);
    session.slots = [byEntry('face_pull'), byEntry('plank'), byEntry('db_row'), byEntry('leg_press'), byEntry('chest_press_m'), byEntry('rdl_bb')];
    assert.equal(routineNoteOf(plan, null).lines[1], 'Warm-up: 5 min easy, then 2 light ramp sets before Dumbbell Row and before Leg Press (Machine).');
  });

  test('the routine note sent is the one C14 renders, warm-up line included, in every session and at both caps', () => {
    for (const capMin of [30, 45]) {
      const plan = buildVersion();
      plan.profile.sessionCapMin = capMin;
      for (const session of plan.prescription.sessions) {
        const { desired } = store('desiredRoutine')(plan, session.key, { R: RULES, db: DB, taxonomy: TAXONOMY, phrasebook: null, folderId: 4242, pendingTemplates: [], resolution: RESOLUTION, notes: {} });
        const c14 = renderRoutineNote(session, { planName: plan.profile.planName, noteVersion: 1, fullBodyPlan: true, warmupSets: false, phrasebook: null, R: RULES, profile: plan.profile, taxonomy: TAXONOMY, db: DB, resolution: RESOLUTION });
        assert.equal(desired.routineNote, c14.text, `${session.key} at ${capMin}`);
        assert.match(c14.lines[1], capMin <= 30 ? /\b1 light ramp set before / : /\b2 light ramp sets before /);
      }
    }
  });

  test("the retirement note is routine.retired in the plan's language, and English once that phrase is dropped (keys or key to text) or after the knee report", () => {
    const retire = (plan, phrasebook) =>
      store('retiredRoutine')(plan, 'A', 'RETIRED - A - Full Body', { R: RULES, db: DB, resolution: RESOLUTION, phrasebook }).desired.routineNote;
    assert.equal(retire(buildVersion(), null), RETIRED_EN);
    assert.equal(retire(buildVersion(), german()), GERMAN['routine.retired']);
    assert.equal(retire(buildVersion(), { ...german(), dropped: { 'routine.retired': GERMAN['routine.retired'] } }), RETIRED_EN);
    assert.equal(retire(buildVersion(), { ...german(), dropped: ['routine.retired'] }), RETIRED_EN);
    const plan = kneeReported();
    assert.equal(retire(plan, noteStepPhrasebook(plan, german())), RETIRED_EN);
  });
});
