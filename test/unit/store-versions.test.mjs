// Tests for the version exports of engine/store/ (package S4-15; DESIGN.md 4.14, 6c, 3 "history/"; [PRO] 2.17, E17,
// section 7 "Versions" and property 8; [SYN] 2.7; REQUIREMENTS R-09-092 to R-09-094): prescriptionOf, contentHashOf,
// diffPrescriptions, applyDiff, uncoveredPaths, readVersion, listVersions and withholdDecisions. Expected values come
// from [PRO] E17 and 2.17, DESIGN.md 4.14 and from hand calculation; the contentHash vector is SHA-256 of
// hand-written canonical JSON (node:crypto as a calculator).
//
// Readings of points the design leaves open (listed in the package's test report):
// - Diff paths are 4.14's keyed JSON pointers into the prescription (/sessions/<sessionKey>/slots/<slotKey>/<field>,
//   /tracks/<trackId>/..., /overlays/<id>/...), at leaf level, as E17 writes them (/tracks/<id>/rx/load); an operation
//   under a keyed array also carries `pointer`, its index form. A reorder's `from` and `to` are not fixed.
// - A new or dropped track, or a new overlay, is one `add` or `remove` at /tracks/<id> or /overlays/<id>, and a new
//   or dropped slot one at /sessions/<key>/slots/<slotKey>.
// - "Covered by prefix" is a prefix of whole path segments: /tracks/tr-79D0BB3A-1 does not cover
//   /tracks/tr-79D0BB3A-10/rx/load.
// - listVersions returns every committed version, `state` ones included; the `versions` command filters to
//   `prescription` versions unless --all (DESIGN.md 5.2), which needs the full list.
// - withholdDecisions is checked on the toy plan of store-fake-harness.test.mjs (version 1 stamped by the validator,
//   version 2 from `decidedVersion`), with the profile and the inputs unchanged, where the re-fit of a decision's
//   `stateBefore` changes nothing (4.14: "nothing changes while that stamp matches the inputs"): a withheld track is
//   the head's.
// - 4.14's case of a track at 100 kg is the toy plan's overhead press (B only, linear, 4 x 8 at RIR 2-3) at 100 kg in
//   version 2, and run 3 is built as recalculate builds it: the check-in's profile change, the decision (a linear
//   load-up to 102.5 kg) and the run's re-fit (refitPlan, 4.15) of the decided candidate. The added reserve comes from a
//   physical job, whose conservative reason physical_job adds effort.conservativeRirAdd (1) to every track (8.12); a
//   health flag would also rule out the toy plan's barbell RDL, a safety swap ([PRO] 2.22 step 3) outside this
//   function. The expected track is refitPlan's re-fit of the head's track (the decision's stateBefore) under that
//   profile and the head's stamp, as 4.14 defines it, with its load and effort checked by hand from [PRO] 2.22 step 4.
// - withholdDecisions and the run's proposals and questions (S415-RR-07): the design leaves to recalculate (4.15) the
//   form in which a candidate records them, so the candidates take recalculate's: a decision's own changelog items
//   carry the decision's reason code with auto true, and PROPOSAL_OPENED names the proposal in its scope; an accepted
//   option's items carry the reason code <KIND>_<OPTION> with the proposal's id (`params.proposalId`) and auto false; an
//   accepted proposal leaves runtime.proposals (the plan.schema.json form, status `accepted`, is checked too); a
//   question a decision raises is stored in runtime.questions with its track as scope.
// - An option accepted on a withheld track whose items also change a slot (SWITCH_TO_DOUBLE's scheme) keeps its
//   decision and the option. 4.14 does not say how such an option waits; the track alone cannot, so the test checks
//   first what any reading must give (the slot's scheme and the track's method agree), then this one.
// - A result the changelog would no longer explain ([PRO] 2.17) is not returned: the plan comes back unchanged.
// - A PAIN option accepted on a withheld track (KEEP_REDUCED, [PRO] 2.3 T16) is applied at 2.16 step 9, after the
//   decision, so 4.14 ("PAIN ... keep this run's outcome, since their effects lie in the steps before the decision")
//   and [SYN] 2.7 ("an option accepted on such a track this run waits with it") disagree. Both keep the pain
//   reduction, so the test checks what both give: the pulldown is never prescribed above the 30 kg the head rendered
//   and the user chose to keep, a PAIN_HOLD track is covered by a PAIN_REDUCTION overlay ([PRO] 2.3), and `pending`
//   names an open proposal or question (plan.schema.json).

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';

import { renderTrack } from '../../engine/progress/overlays.mjs';
import { refitPlan } from '../../engine/progress/recalculate.mjs';
import { canonicalJson, contentHash } from '../../engine/util/canonical.mjs';
import { clone, deepFreeze, engineError, errorText, fixture, opsView, seal, store, tempState } from './store-harness.test.mjs';
import {
  DB,
  PREVIEW_AT,
  RESOLUTION,
  RULES,
  TAXONOMY,
  WORKOUT_AT,
  buildVersion,
  decidedVersion,
  item as changelogItem,
  nextVersion,
  sessionsUsing,
} from './store-fake-harness.test.mjs';

const E17 = fixture('e17');
const BENCH = 'tr-79D0BB3A-1';
const ROW = 'tr-0393F233-1';

const EMPTY_PRESCRIPTION = {
  sessions: [],
  tracks: {},
  overlays: {},
  planState: { state: 'ACTIVE', lastEasyWeekEnd: null, lastVolumeChange: null, overlayHistory: [] },
};
const EMPTY_CANONICAL =
  '{"overlays":{},"planState":{"lastEasyWeekEnd":null,"lastVolumeChange":null,"overlayHistory":[],"state":"ACTIVE"},' +
  '"sessions":[],"tracks":{}}';
const EMPTY_HASH = 'sha256:2b7077d0580025da99c4e0194708f65995eb5e474ab5580944189bbdf2439c4f';

const sorted = (list) => [...list].sort();

function reversedKeys(value) {
  if (Array.isArray(value)) return value.map(reversedKeys);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).reverse().map((key) => [key, reversedKeys(value[key])]));
  }
  return value;
}

// ---------------------------------------------------------------------------------------------------------------
// prescriptionOf and contentHashOf

describe('contentHashOf and prescriptionOf (DESIGN.md 4.14, 6c; [PRO] 2.17)', () => {
  test('the vector is what the formula gives (calculator check of the expected value)', () => {
    assert.equal(canonicalJson(EMPTY_PRESCRIPTION), EMPTY_CANONICAL);
    assert.equal(`sha256:${createHash('sha256').update(EMPTY_CANONICAL, 'utf8').digest('hex')}`, EMPTY_HASH);
  });

  test('contentHashOf is "sha256:" plus the SHA-256 of the canonical JSON of the prescription', () => {
    assert.equal(store('contentHashOf')(clone(EMPTY_PRESCRIPTION)), EMPTY_HASH);
  });

  test('the E17 versions carry contentHashOf(prescriptionOf(plan)) as header.contentHash', () => {
    for (const plan of [E17.v5, E17.v6, E17.v7]) {
      assert.equal(store('contentHashOf')(store('prescriptionOf')(clone(plan))), plan.header.contentHash);
      assert.equal(plan.header.contentHash, contentHash(plan.prescription));
    }
  });

  test('E17 re-run with nothing new: the head hash recomputed from a deep copy equals contentHash', () => {
    assert.equal(store('contentHashOf')(structuredClone(E17.v7.prescription)), E17.v7.header.contentHash);
  });

  test('does not depend on key order', () => {
    assert.equal(store('contentHashOf')(reversedKeys(E17.v7.prescription)), E17.v7.header.contentHash);
  });

  test('any change to the prescription changes the hash: a load, a rest, a session order, an overlay', () => {
    const contentHashOf = store('contentHashOf');
    const base = contentHashOf(clone(E17.v5.prescription));
    const load = clone(E17.v5.prescription);
    load.tracks[BENCH].rx.load = 6250;
    const rest = clone(E17.v5.prescription);
    rest.sessions[0].slots[0].restSeconds = 120;
    const order = clone(E17.v5.prescription);
    order.sessions.reverse();
    const overlay = clone(E17.v5.prescription);
    overlay.overlays['ov-0001'] = clone(OVERLAY);
    const hashes = [base, ...[load, rest, order, overlay].map((p) => contentHashOf(p))];
    assert.equal(new Set(hashes).size, hashes.length);
  });

  test('prescriptionOf is the prescription part: sessions, tracks, overlays and planState, nothing else', () => {
    const plan = clone(E17.v7);
    const part = store('prescriptionOf')(plan);
    assert.deepEqual(part, E17.v7.prescription);
    plan.runtime.runCounter = 42;
    plan.hevy.folderTitle = 'Another title';
    plan.profile.sessionCapMin = 45;
    assert.equal(store('contentHashOf')(store('prescriptionOf')(plan)), E17.v7.header.contentHash);
  });

  test('neither function modifies its input', () => {
    const plan = deepFreeze(clone(E17.v7));
    assert.deepEqual(store('prescriptionOf')(plan), E17.v7.prescription);
    assert.equal(store('contentHashOf')(plan.prescription), E17.v7.header.contentHash);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// diffPrescriptions and applyDiff

const OVERLAY = {
  kind: 'EASY_WEEK',
  scope: 'plan',
  effects: { setsBp: 5000, loadBp: 9000, rirAdd: 2 },
  expires: { sessions: 3, days: 7 },
  progress: { sessions: 0 },
  appliedIn: 8,
  appliedAt: '2026-11-24T09:00:00Z',
  reason: { code: 'BROAD_DROP', params: { regressing: 3, eligible: 5 } },
};

const NEW_TRACK = (() => {
  const t = clone(E17.v5.prescription.tracks['tr-37FCC2BB-1']);
  t.trackId = 'tr-ADA8623C-1';
  t.templateId = 'ADA8623C';
  t.entryId = 'bicep_curl_cable';
  t.slots = ['A2'];
  t.grid = { kind: 'linear', unit: 'kg', base: 500, step: 500, max: 10000 };
  t.rx.load = 2000;
  t.lastAnchor = 2000;
  t.blockBest = { load: 2000, sum: 30 };
  return t;
})();

function roundTrip(a, b) {
  const ops = store('diffPrescriptions')(clone(a), clone(b));
  assert.deepEqual(store('applyDiff')(clone(a), clone(ops)), b, 'applyDiff(a, diff(a, b)) reproduces b');
  return ops;
}

function assertSortedByPath(ops) {
  const paths = ops.map((op) => op.path);
  assert.deepEqual(paths, sorted(paths), 'operations are sorted by path');
}

describe('diffPrescriptions and applyDiff (DESIGN.md 4.14; [PRO] 2.17, E17)', () => {
  test('E17 diff v6 -> v7: replace /tracks/tr-79D0BB3A-1/rx/load 6000 -> 6250 and /rx/target 12 -> 8', () => {
    const ops = store('diffPrescriptions')(clone(E17.v6.prescription), clone(E17.v7.prescription));
    assert.deepEqual(opsView(ops), [
      { op: 'replace', path: `/tracks/${BENCH}/rx/load`, from: 6000, to: 6250 },
      { op: 'replace', path: `/tracks/${BENCH}/rx/target`, from: 12, to: 8 },
    ]);
  });

  test('E17: applyDiff(v6, diff) equals v7', () => {
    const ops = store('diffPrescriptions')(clone(E17.v6.prescription), clone(E17.v7.prescription));
    assert.deepEqual(store('applyDiff')(clone(E17.v6.prescription), ops), E17.v7.prescription);
  });

  test('identical prescriptions, or a deep copy, give no operation', () => {
    assert.deepEqual(store('diffPrescriptions')(clone(E17.v7.prescription), clone(E17.v7.prescription)), []);
    assert.deepEqual(store('diffPrescriptions')(clone(E17.v7.prescription), reversedKeys(E17.v7.prescription)), []);
  });

  test('a new track is one add at /tracks/<id>, and a dropped one a remove', () => {
    const a = clone(E17.v7.prescription);
    const b = clone(a);
    b.tracks['tr-ADA8623C-1'] = clone(NEW_TRACK);
    const added = store('diffPrescriptions')(clone(a), clone(b));
    assert.deepEqual(added.map((op) => ({ op: op.op, path: op.path, to: op.to })), [
      { op: 'add', path: '/tracks/tr-ADA8623C-1', to: NEW_TRACK },
    ]);
    const removed = store('diffPrescriptions')(clone(b), clone(a));
    assert.deepEqual(removed.map((op) => ({ op: op.op, path: op.path, from: op.from })), [
      { op: 'remove', path: '/tracks/tr-ADA8623C-1', from: NEW_TRACK },
    ]);
  });

  test('an overlay added is one add at /overlays/<id>; a plan-state change a replace at its leaf', () => {
    const a = clone(E17.v7.prescription);
    const b = clone(a);
    b.overlays['ov-0001'] = clone(OVERLAY);
    b.planState.state = 'EASY_WEEK';
    const ops = store('diffPrescriptions')(clone(a), clone(b));
    assert.deepEqual(ops.map((op) => ({ op: op.op, path: op.path, to: op.to })), [
      { op: 'add', path: '/overlays/ov-0001', to: OVERLAY },
      { op: 'replace', path: '/planState/state', to: 'EASY_WEEK' },
    ]);
    assert.equal(ops[1].from, 'ACTIVE');
    roundTrip(a, b);
    roundTrip(b, a);
  });

  test('E17 v5 -> v6 (a restructure): every operation lies under /sessions or /tracks, sorted, and applyDiff reproduces v6', () => {
    const ops = roundTrip(E17.v5.prescription, E17.v6.prescription);
    assert.ok(ops.length > 0);
    assertSortedByPath(ops);
    for (const op of ops) assert.match(op.path, /^\/(sessions|tracks)(\/|$)/, op.path);
    roundTrip(E17.v6.prescription, E17.v5.prescription);
  });

  test('a reorder of slots (keys stable) and of sessions round-trips', () => {
    const a = clone(E17.v6.prescription);
    const b = clone(a);
    b.sessions[1].slots.reverse();
    assert.ok(store('diffPrescriptions')(clone(a), clone(b)).length > 0, 'a reorder is a change');
    roundTrip(a, b);
    const c = clone(a);
    c.sessions.reverse();
    roundTrip(a, c);
  });

  test('a slot field, an array inside a track and a slot added to a session round-trip', () => {
    const a = clone(E17.v5.prescription);
    const b = clone(a);
    b.sessions[0].slots[1].restSeconds = 90;
    b.sessions[0].slots[1].alternatives = ['dumbbell_row', 'cable_row_v'];
    b.tracks[BENCH].rx.repRange = [6, 10];
    b.sessions[2].slots.push({ ...clone(b.sessions[2].slots[1]), key: 'C2', entryId: 'bicep_curl_cable', templateId: 'ADA8623C', trackId: 'tr-ADA8623C-1' });
    b.tracks['tr-ADA8623C-1'] = { ...clone(NEW_TRACK), slots: ['C2'] };
    const ops = roundTrip(a, b);
    assertSortedByPath(ops);
  });

  test('seeded random edits round-trip, sorted by path, and a prescription diffed with itself is empty (property)', () => {
    const random = mulberry32(20261124);
    for (let i = 0; i < 150; i += 1) {
      const a = mutate(clone(E17.v5.prescription), random, 1 + Math.floor(random() * 3));
      const b = mutate(clone(a), random, 1 + Math.floor(random() * 4));
      const ops = roundTrip(a, b);
      assertSortedByPath(ops);
      assert.deepEqual(store('diffPrescriptions')(clone(b), clone(b)), []);
    }
  });

  test('neither function modifies its inputs', () => {
    const a = deepFreeze(clone(E17.v6.prescription));
    const b = deepFreeze(clone(E17.v7.prescription));
    const ops = deepFreeze(store('diffPrescriptions')(a, b));
    assert.deepEqual(store('applyDiff')(a, ops), E17.v7.prescription);
    assert.deepEqual(a, E17.v6.prescription);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// uncoveredPaths: the no-silent-change check ([PRO] 2.17).

const item = (paths, kind = 'LOAD_UP') => ({
  id: 'c1',
  kind,
  scope: {},
  paths,
  from: null,
  to: null,
  reason: { code: 'TEST', params: {} },
  rule: 'test',
  auto: true,
});

describe('uncoveredPaths, the no-silent-change check (DESIGN.md 4.14; [PRO] 2.17, E17)', () => {
  const e17Ops = () => store('diffPrescriptions')(clone(E17.v6.prescription), clone(E17.v7.prescription));

  test('E17: with an empty changelog both rx paths are reported', () => {
    assert.deepEqual(sorted(store('uncoveredPaths')(e17Ops(), [])), [`/tracks/${BENCH}/rx/load`, `/tracks/${BENCH}/rx/target`]);
  });

  test("E17: v7's LOAD_UP item, whose paths include /tracks/tr-79D0BB3A-1/rx, leaves nothing uncovered", () => {
    assert.deepEqual(store('uncoveredPaths')(e17Ops(), clone(E17.v7.changelog)), []);
  });

  test('a leaf path covers that leaf only', () => {
    assert.deepEqual(store('uncoveredPaths')(e17Ops(), [item([`/tracks/${BENCH}/rx/load`])]), [`/tracks/${BENCH}/rx/target`]);
  });

  test("another track's item covers nothing here", () => {
    assert.deepEqual(sorted(store('uncoveredPaths')(e17Ops(), [item([`/tracks/${ROW}/rx`])])), [
      `/tracks/${BENCH}/rx/load`,
      `/tracks/${BENCH}/rx/target`,
    ]);
  });

  test('coverage is by whole path segments: /tracks/tr-79D0BB3A-1 does not cover /tracks/tr-79D0BB3A-10', () => {
    const a = clone(E17.v7.prescription);
    a.tracks['tr-79D0BB3A-10'] = { ...clone(a.tracks[BENCH]), trackId: 'tr-79D0BB3A-10', slots: [] };
    const b = clone(a);
    b.tracks['tr-79D0BB3A-10'].rx.load = 6500;
    const ops = store('diffPrescriptions')(clone(a), clone(b));
    assert.deepEqual(store('uncoveredPaths')(ops, [item([`/tracks/${BENCH}`])]), ['/tracks/tr-79D0BB3A-10/rx/load']);
    assert.deepEqual(store('uncoveredPaths')(ops, [item(['/tracks/tr-79D0BB3A-10'])]), []);
  });

  test('changes outside /tracks/*/rx, /sessions and /overlays need no item: counters, state and dates', () => {
    const a = clone(E17.v7.prescription);
    const b = clone(a);
    b.tracks[BENCH].counters.noProgress = 2;
    b.tracks[BENCH].counters.noProgressSince = '2026-11-20T18:00:00+00:00';
    b.tracks[BENCH].state = 'STALLED';
    b.tracks[BENCH].stateSince = 8;
    b.tracks[BENCH].lastExposureAt = '2026-11-22T18:00:00+00:00';
    const ops = store('diffPrescriptions')(clone(a), clone(b));
    assert.ok(ops.length > 0);
    assert.deepEqual(store('uncoveredPaths')(ops, []), []);
  });

  test('a session change is reported until an item covers it by its own path or a prefix of it', () => {
    const a = clone(E17.v7.prescription);
    const b = clone(a);
    b.sessions[0].slots[0].restSeconds = 120;
    const ops = store('diffPrescriptions')(clone(a), clone(b));
    const paths = ops.map((op) => op.path);
    assert.ok(paths.length > 0 && paths.every((p) => p.startsWith('/sessions')), JSON.stringify(paths));
    assert.deepEqual(sorted(store('uncoveredPaths')(ops, [])), sorted(paths));
    assert.deepEqual(store('uncoveredPaths')(ops, [item(['/sessions'], 'ADOPTED_EDIT')]), []);
    assert.deepEqual(store('uncoveredPaths')(ops, [item(paths, 'ADOPTED_EDIT')]), []);
    const parents = paths.map((p) => p.slice(0, p.lastIndexOf('/'))).filter((p) => p.length > 0);
    assert.deepEqual(store('uncoveredPaths')(ops, [item(parents, 'ADOPTED_EDIT')]), []);
  });

  test("an adopted app pair changes both members' supersetGroup and supersetSource, and only an item naming the sources explains them (6c)", () => {
    const a = clone(E17.v7.prescription);
    const b = clone(a);
    const [first, second] = b.sessions[0].slots;
    for (const slot of [first, second]) {
      slot.supersetGroup = 0;
      slot.supersetSource = 'user';
    }
    const ops = roundTrip(a, b);
    const at = (slot, field) => `/sessions/${b.sessions[0].key}/slots/${slot.key}/${field}`;
    assert.deepEqual(opsView(ops), [
      { op: 'replace', path: at(first, 'supersetGroup'), from: null, to: 0 },
      { op: 'replace', path: at(first, 'supersetSource'), from: 'plan', to: 'user' },
      { op: 'replace', path: at(second, 'supersetGroup'), from: null, to: 0 },
      { op: 'replace', path: at(second, 'supersetSource'), from: 'plan', to: 'user' },
    ]);
    assert.deepEqual(store('uncoveredPaths')(ops, []), ops.map((op) => op.path), 'an unexplained pair is a silent change');
    const groups = [at(first, 'supersetGroup'), at(second, 'supersetGroup')];
    const sources = [at(first, 'supersetSource'), at(second, 'supersetSource')];
    assert.deepEqual(store('uncoveredPaths')(ops, [item(groups, 'ADOPTED_EDIT')]), sources, 'the grouping alone leaves the sources unexplained');
    assert.deepEqual(store('uncoveredPaths')(ops, [item([...groups, ...sources], 'ADOPTED_EDIT')]), [], "the ADOPTED_EDIT covers the pair and its supersetSource ([PRO] 2.17)");
  });

  test('an overlay added without an item is reported; an OVERLAY_ADDED item covering it explains it', () => {
    const a = clone(E17.v7.prescription);
    const b = clone(a);
    b.overlays['ov-0001'] = clone(OVERLAY);
    const ops = store('diffPrescriptions')(clone(a), clone(b));
    assert.deepEqual(store('uncoveredPaths')(ops, []), ['/overlays/ov-0001']);
    assert.deepEqual(store('uncoveredPaths')(ops, [item(['/overlays/ov-0001'], 'OVERLAY_ADDED')]), []);
    assert.deepEqual(store('uncoveredPaths')(ops, [item(['/overlays'], 'OVERLAY_ADDED')]), []);
  });

  test('an item may cover paths of several kinds at once (a RESTRUCTURE over /sessions and /tracks)', () => {
    const ops = store('diffPrescriptions')(clone(E17.v5.prescription), clone(E17.v6.prescription));
    assert.ok(store('uncoveredPaths')(ops, []).length > 0, 'the restructure needs explaining');
    assert.deepEqual(store('uncoveredPaths')(ops, clone(E17.v6.changelog)), []);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// readVersion and listVersions

function stateVersion8() {
  const v8 = clone(E17.v7);
  v8.header = {
    ...v8.header,
    version: 8,
    parentVersion: 7,
    kind: 'state',
    parentHash: E17.v7.header.contentHash,
    noteVersion: 7,
    createdAt: '2026-11-26T09:00:00Z',
    appliedAt: '2026-11-26T09:00:01Z',
  };
  v8.prescription.tracks[ROW].counters.noProgress = 1;
  v8.prescription.tracks[ROW].lastExposureAt = '2026-11-25T18:00:00+00:00';
  v8.changelog = [];
  return seal(v8);
}

describe('readVersion and listVersions (DESIGN.md 4.14, 3; [PRO] 2.17)', () => {
  function e17Folder(t, label) {
    const ts = tempState(t, label);
    ts.writeHistory(E17.v5);
    ts.writeHistory(E17.v6);
    ts.writeHead(E17.v7);
    return ts;
  }

  test('reads each earlier version from history/ and the current one from the head', (t) => {
    const ts = e17Folder(t, 'read-version');
    assert.deepEqual(store('readVersion')(ts.paths, 'full-body-3x', 5), E17.v5);
    assert.deepEqual(store('readVersion')(ts.paths, 'full-body-3x', 6), E17.v6);
    assert.deepEqual(store('readVersion')(ts.paths, 'full-body-3x', 7), E17.v7);
  });

  test('every snapshot verifies alone: an edited history file is PLAN_HASH_MISMATCH naming it', (t) => {
    const ts = e17Folder(t, 'version-tampered');
    const edited = clone(E17.v5);
    edited.prescription.tracks[BENCH].rx.load = 7000;
    ts.writeHistory(edited);
    assert.throws(
      () => store('readVersion')(ts.paths, 'full-body-3x', 5),
      (error) => engineError('PLAN_HASH_MISMATCH', 3)(error) && /v0005\.json/.test(errorText(error)),
    );
    assert.deepEqual(store('readVersion')(ts.paths, 'full-body-3x', 6), E17.v6);
  });

  test('a version that was never committed is refused with an EngineError, not a crash', (t) => {
    const ts = e17Folder(t, 'version-missing');
    for (const v of [4, 8]) {
      assert.throws(
        () => store('readVersion')(ts.paths, 'full-body-3x', v),
        (error) => error?.name === 'EngineError' && error.exit !== 70,
      );
    }
  });

  test('reading a version changes no file', (t) => {
    const ts = e17Folder(t, 'version-pure');
    const before = ts.planHashes('full-body-3x');
    store('readVersion')(ts.paths, 'full-body-3x', 5);
    store('listVersions')(ts.paths, 'full-body-3x');
    assert.deepEqual(ts.planHashes('full-body-3x'), before);
  });

  test('listVersions lists every committed version with its kind, source and creation time, state versions included', (t) => {
    const ts = e17Folder(t, 'list-versions');
    ts.writeHistory(E17.v7);
    const v8 = stateVersion8();
    ts.writeHead(v8);
    const rows = [...store('listVersions')(ts.paths, 'full-body-3x')].sort((a, b) => a.version - b.version);
    assert.deepEqual(
      rows.map((row) => ({ version: row.version, kind: row.kind, source: row.source, createdAt: row.createdAt })),
      [E17.v5, E17.v6, E17.v7, v8].map((plan) => ({
        version: plan.header.version,
        kind: plan.header.kind,
        source: plan.header.source,
        createdAt: plan.header.createdAt,
      })),
    );
  });

  test('a plan with only its first version lists one version', (t) => {
    const ts = tempState(t, 'list-one');
    const v1 = clone(E17.v5);
    v1.header = { ...v1.header, version: 1, parentVersion: null, parentHash: null, source: 'build', noteVersion: 1 };
    ts.writeHead(seal(v1));
    const rows = store('listVersions')(ts.paths, 'full-body-3x');
    assert.deepEqual(rows.map((row) => [row.version, row.source]), [[1, 'build']]);
  });

  test('history files are never rewritten by reading (byte check)', (t) => {
    const ts = e17Folder(t, 'version-bytes');
    const bytes = fs.readFileSync(ts.historyFile('full-body-3x', 5));
    store('readVersion')(ts.paths, 'full-body-3x', 5);
    assert.deepEqual(fs.readFileSync(ts.historyFile('full-body-3x', 5)), bytes);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Seeded mutations for the round-trip property (no dependencies; DESIGN.md 13.1 "property tests with fixed seeds").

function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick(random, list) {
  return list[Math.floor(random() * list.length)];
}

let mutationCounter = 0;

function mutate(p, random, times) {
  for (let i = 0; i < times; i += 1) {
    const trackIds = Object.keys(p.tracks);
    const kind = Math.floor(random() * 12);
    if (kind === 0 && trackIds.length > 0) {
      const t = p.tracks[pick(random, trackIds)];
      if (t.rx.load !== null) t.rx.load += 250 * (1 + Math.floor(random() * 4));
    } else if (kind === 1 && trackIds.length > 0) {
      p.tracks[pick(random, trackIds)].rx.target = 5 + Math.floor(random() * 8);
    } else if (kind === 2 && trackIds.length > 0) {
      const t = p.tracks[pick(random, trackIds)];
      t.counters.noProgress += 1;
      t.lastExposureAt = `2026-11-${String(10 + Math.floor(random() * 18)).padStart(2, '0')}T18:00:00+00:00`;
    } else if (kind === 3) {
      mutationCounter += 1;
      const id = `tr-ADA8623C-${mutationCounter + 1}`;
      p.tracks[id] = { ...clone(NEW_TRACK), trackId: id, slots: [] };
    } else if (kind === 4 && trackIds.length > 1) {
      delete p.tracks[pick(random, trackIds)];
    } else if (kind === 5 && p.sessions.length > 0) {
      const s = pick(random, p.sessions);
      if (s.slots.length > 1) {
        const from = Math.floor(random() * s.slots.length);
        const [moved] = s.slots.splice(from, 1);
        s.slots.splice(Math.floor(random() * (s.slots.length + 1)), 0, moved);
      }
    } else if (kind === 6 && p.sessions.length > 0) {
      const s = pick(random, p.sessions);
      if (s.slots.length > 0) pick(random, s.slots).restSeconds = 60 + 15 * Math.floor(random() * 9);
    } else if (kind === 7 && p.sessions.length > 0) {
      const s = pick(random, p.sessions);
      const used = new Set(p.sessions.flatMap((x) => x.slots.map((slot) => slot.key)));
      let n = 0;
      while (used.has(`${s.key}${n}`)) n += 1;
      const template = clone(E17.v5.prescription.sessions[2].slots[1]);
      s.slots.push({ ...template, key: `${s.key}${n}` });
      s.agreedCount = s.slots.length;
    } else if (kind === 8 && p.sessions.length > 0) {
      const s = pick(random, p.sessions);
      if (s.slots.length > 1) {
        s.slots.splice(Math.floor(random() * s.slots.length), 1);
        s.agreedCount = s.slots.length;
      }
    } else if (kind === 9 && p.sessions.length > 1) {
      if (random() < 0.5) p.sessions.reverse();
      else p.sessions.splice(Math.floor(random() * p.sessions.length), 1);
    } else if (kind === 10) {
      const ids = Object.keys(p.overlays);
      if (ids.length > 0 && random() < 0.5) delete p.overlays[pick(random, ids)];
      else p.overlays[`ov-${String(1 + Math.floor(random() * 9)).padStart(4, '0')}`] = clone(OVERLAY);
      p.planState.state = pick(random, ['ACTIVE', 'EASY_WEEK']);
    } else if (trackIds.length > 0) {
      const t = p.tracks[pick(random, trackIds)];
      t.rx.repRange = pick(random, [[6, 10], [8, 12], [10, 15], [8, 15]]);
      t.e1rmRecent = Array.from({ length: Math.floor(random() * 3) }, (_, j) => 7000 + 100 * j);
    }
  }
  return p;
}

// ---------------------------------------------------------------------------------------------------------------
// Keyed diff paths and their index pointers (DESIGN.md 4.14 diffPrescriptions and uncoveredPaths).

const keyedView = (ops) => ops.map((op) => ({ op: op.op, path: op.path, pointer: op.pointer, from: op.from, to: op.to }));

describe('diff paths are keyed JSON pointers, each with its index pointer (DESIGN.md 4.14)', () => {
  test('a slot field: one replace at /sessions/<key>/slots/<slotKey>/<field>, its pointer the candidate\'s indexes', () => {
    const a = clone(E17.v7.prescription);
    const b = clone(a);
    b.sessions[1].slots[1].restSeconds = 90;
    assert.deepEqual(keyedView(store('diffPrescriptions')(clone(a), clone(b))), [
      { op: 'replace', path: '/sessions/B/slots/B1/restSeconds', pointer: '/sessions/1/slots/1/restSeconds', from: 120, to: 90 },
    ]);
  });

  test('a session field: one replace at /sessions/<key>/<field>', () => {
    const a = clone(E17.v7.prescription);
    const b = clone(a);
    b.sessions[1].title = 'B - Upper';
    assert.deepEqual(keyedView(store('diffPrescriptions')(clone(a), clone(b))), [
      { op: 'replace', path: '/sessions/B/title', pointer: '/sessions/1/title', from: 'B - Full Body', to: 'B - Upper' },
    ]);
  });

  test('an added slot: one add at its keyed path, its pointer the candidate\'s index', () => {
    const a = clone(E17.v7.prescription);
    const b = clone(a);
    const slot = { ...clone(a.sessions[1].slots[1]), key: 'B3' };
    b.sessions[1].slots.push(slot);
    const ops = store('diffPrescriptions')(clone(a), clone(b)).filter((op) => op.path.startsWith('/sessions'));
    assert.deepEqual(keyedView(ops), [{ op: 'add', path: '/sessions/B/slots/B3', pointer: '/sessions/1/slots/3', from: undefined, to: slot }]);
  });

  test("a removed slot: one remove at its keyed path, its pointer the parent's index", () => {
    const a = clone(E17.v7.prescription);
    const b = clone(a);
    const [removed] = b.sessions[1].slots.splice(0, 1);
    const ops = store('diffPrescriptions')(clone(a), clone(b)).filter((op) => op.path.startsWith('/sessions'));
    assert.deepEqual(keyedView(ops), [{ op: 'remove', path: '/sessions/B/slots/B0', pointer: '/sessions/1/slots/0', from: removed, to: undefined }]);
  });

  test('a reorder of slots is one replace of the keyed array with order: true', () => {
    const a = clone(E17.v7.prescription);
    const b = clone(a);
    b.sessions[1].slots.reverse();
    const ops = store('diffPrescriptions')(clone(a), clone(b));
    assert.deepEqual(ops.map((op) => ({ op: op.op, path: op.path, pointer: op.pointer, order: op.order })), [
      { op: 'replace', path: '/sessions/B/slots', pointer: '/sessions/1/slots', order: true },
    ]);
    assert.deepEqual(store('applyDiff')(clone(a), ops), b);
  });

  test('a reorder of sessions is one replace at /sessions with order: true', () => {
    const a = clone(E17.v7.prescription);
    const b = clone(a);
    b.sessions.reverse();
    const ops = store('diffPrescriptions')(clone(a), clone(b));
    assert.deepEqual(ops.map((op) => ({ op: op.op, path: op.path, order: op.order })), [{ op: 'replace', path: '/sessions', order: true }]);
    assert.deepEqual(store('applyDiff')(clone(a), ops), b);
  });

  test('a changelog path covers an operation when it equals, or is a whole-segment prefix of, its keyed path or its pointer', () => {
    const a = clone(E17.v7.prescription);
    const b = clone(a);
    b.sessions[1].slots[1].restSeconds = 90;
    const ops = store('diffPrescriptions')(clone(a), clone(b));
    const covering = ['/sessions/B/slots/B1/restSeconds', '/sessions/B/slots/B1', '/sessions/B', '/sessions/1/slots/1/restSeconds', '/sessions/1/slots/1', '/sessions/1', '/sessions'];
    for (const p of covering) assert.deepEqual(store('uncoveredPaths')(ops, [item([p], 'REFIT')]), [], `${p} covers it`);
    const missing = ['/sessions/A', '/sessions/0', '/sessions/B/slots/B2', '/sessions/1/slots/2', '/sessions/1/slots/10', '/sessions/B/slots/B1/restSource', '/tracks'];
    for (const p of missing) {
      assert.deepEqual(store('uncoveredPaths')(ops, [item([p], 'REFIT')]), ['/sessions/B/slots/B1/restSeconds'], `${p} does not cover it`);
    }
  });
});

// ---------------------------------------------------------------------------------------------------------------
// withholdDecisions: the form of the routines a run does not write (DESIGN.md 4.14; [SYN] 2.7).

describe('withholdDecisions: a track only unwritten routines carry waits with its decision (DESIGN.md 4.14; [SYN] 2.7)', () => {
  const OHP = 'tr-7B8D84E8-1';
  const RDL = 'tr-2B4B7310-1';
  const HEAD = buildVersion();
  const x = (sessions, runId = 'run-0002') => ({ sessions, runId, db: DB, rules: RULES, resolution: RESOLUTION, taxonomy: TAXONOMY });
  const trackSlots = (plan, trackId) => plan.prescription.sessions.flatMap((s) => s.slots.filter((slot) => slot.trackId === trackId).map((slot) => slot.key));
  // The layout orders a session's slots (engine/plan/layout.mjs; persona findings P7-03, P5-03 and P8-02), so the tests
  // take each track's slot keys from the head rather than fixing them.
  const OHP_SLOTS = trackSlots(HEAD, OHP);
  const RDL_SLOTS = trackSlots(HEAD, RDL);

  test('test setup: the overhead press is only in B, the RDL in every session', () => {
    assert.deepEqual(sessionsUsing(HEAD, OHP), ['B']);
    assert.equal(OHP_SLOTS.length, 1, 'the press has one slot');
    assert.deepEqual(HEAD.prescription.tracks[OHP].slots, OHP_SLOTS, "its track's slots are the slots that reference it");
    assert.deepEqual(sessionsUsing(HEAD, RDL), ['A', 'B', 'C']);
    assert.equal(RDL_SLOTS.length, 3, 'the RDL has one slot in each session');
    assert.deepEqual(HEAD.prescription.tracks[RDL].slots, RDL_SLOTS);
  });

  test("a track whose slots all lie in the sessions is the re-fit of its decision's stateBefore (the head's track here); the decision goes, its exposures open, its item dropped", () => {
    const plan = deepFreeze(decidedVersion(HEAD, [OHP, RDL]));
    const { plan: out, tracks } = store('withholdDecisions')(plan, HEAD, x(['B']));
    assert.deepEqual(tracks, [OHP], 'the tracks changed');
    assert.deepEqual(out.prescription.tracks[OHP], HEAD.prescription.tracks[OHP]);
    assert.ok(!('run-0002/tr-7B8D84E8-1' in out.runtime.decisions), 'the decision is not made');
    for (const slot of OHP_SLOTS) assert.equal(out.runtime.exposures[`w-0001@${slot}`].decisionId, null, 'its exposure is open again');
    assert.deepEqual(out.changelog.filter((c) => c.scope?.trackId === OHP), [], "the decision's item is dropped");
    assert.deepEqual(out.changelog.filter((c) => c.scope?.trackId === RDL).map((c) => c.kind), ['CALIBRATED'], 'the items of other tracks stay');
    assert.deepEqual(out.prescription.tracks[RDL], plan.prescription.tracks[RDL], 'a track a session outside the set references keeps its decision');
    assert.deepEqual(out.runtime.decisions['run-0002/tr-2B4B7310-1'], plan.runtime.decisions['run-0002/tr-2B4B7310-1']);
    for (const slot of RDL_SLOTS) assert.equal(out.runtime.exposures[`w-0001@${slot}`].decisionId, 'run-0002/tr-2B4B7310-1');
    assert.equal(out.header.contentHash, contentHash(out.prescription), 'header.contentHash is recomputed');
    assert.deepEqual(out.validation, plan.validation, 'the stamp is left for the caller');
    assert.deepEqual(store('uncoveredPaths')(store('diffPrescriptions')(clone(HEAD.prescription), clone(out.prescription)), out.changelog), [], 'what stays is still explained');
  });

  test('a track shared with a session outside the set keeps its decision: the plan comes back unchanged, no track listed', () => {
    const plan = decidedVersion(HEAD, [RDL]);
    for (const sessions of [['B'], ['A', 'C']]) {
      const { plan: out, tracks } = store('withholdDecisions')(clone(plan), HEAD, x(sessions));
      assert.deepEqual(tracks, [], `sessions ${sessions.join(', ')}`);
      assert.deepEqual(out, plan);
    }
  });

  test('a track spread over several sessions is withheld when every one of them is in the set', () => {
    const plan = decidedVersion(HEAD, [RDL]);
    const { plan: out, tracks } = store('withholdDecisions')(clone(plan), HEAD, x(['A', 'B', 'C']));
    assert.deepEqual(tracks, [RDL]);
    assert.deepEqual(out.prescription.tracks[RDL], HEAD.prescription.tracks[RDL]);
    for (const slot of RDL_SLOTS) assert.equal(out.runtime.exposures[`w-0001@${slot}`].decisionId, null, `${slot} open again`);
    assert.deepEqual(out.changelog.filter((c) => c.scope?.trackId === RDL), []);
  });

  test("a run without decisions (a build, a rollback, a calibration-free version) leaves the plan unchanged", () => {
    const plan = nextVersion(HEAD, (n) => {
      n.prescription.tracks[OHP].counters.noProgress = 1;
    }, [], { kind: 'state' });
    const { plan: out, tracks } = store('withholdDecisions')(clone(plan), HEAD, x(['B']));
    assert.deepEqual(tracks, []);
    assert.deepEqual(out, plan);
  });

  test("only this run's decisions wait: another run id leaves the plan unchanged", () => {
    const plan = decidedVersion(HEAD, [OHP]);
    const { plan: out, tracks } = store('withholdDecisions')(clone(plan), HEAD, x(['B'], 'run-0003'));
    assert.deepEqual(tracks, []);
    assert.deepEqual(out, plan);
  });

  test('is deterministic and does not modify its inputs', () => {
    const plan = deepFreeze(decidedVersion(HEAD, [OHP]));
    const head = deepFreeze(clone(HEAD));
    const first = store('withholdDecisions')(plan, head, x(['B']));
    const second = store('withholdDecisions')(plan, head, x(['B']));
    assert.deepEqual(first, second);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// withholdDecisions when the run's re-fit acts: DESIGN.md 4.14's track at 100 kg ([PRO] 2.16 step 10, 2.22 step 4;
// [SYN] 2.7).
//
// [PRO] 2.22 step 4: where a lower RIR bound rose by k, the load becomes floor(L x (30 + t + rirOld) / (30 + t + rirOld
// + k)) on the grid in the easier direction. The press: t = 8, rirOld = 2, k = 1 (RIR 2-3 to 3-4, DESIGN.md 8.12), the
// bar grid of 20 kg plus 2.5 kg steps. From the decision's 102.5 kg: floor(10250 x 40 / 41) = 10000, 100 kg, the run's
// re-fit. From the head's 100 kg: floor(10000 x 40 / 41) = 9756, so 97.5 kg (9750), the re-fit of 100 kg.

describe("withholdDecisions when the run's re-fit acts: the track at 100 kg of DESIGN.md 4.14 ([PRO] 2.22 step 4; [SYN] 2.7)", () => {
  const OHP = 'tr-7B8D84E8-1';
  const RUN = 'run-0003';
  const DECISION = `${RUN}/${OHP}`;
  // The press's one slot, as the layout keys it (engine/plan/layout.mjs orders a session's slots).
  const [SLOT] = buildVersion().prescription.tracks[OHP].slots;
  const EXPOSURE = `w-0001@${SLOT}`;
  const FIELDS = ['conservative', 'lifestyle'];
  const x = (sessions) => ({ sessions, runId: RUN, db: DB, rules: RULES, resolution: RESOLUTION, taxonomy: TAXONOMY });

  const HEAD = nextVersion(buildVersion(), (n) => {
    const track = n.prescription.tracks[OHP];
    track.rx.load = 10000;
    track.lastAnchor = 10000;
    track.state = 'PROGRESSING';
    track.stateSince = 2;
  }, [changelogItem('CALIBRATED', [`/tracks/${OHP}/rx`], { trackId: OHP, slots: [SLOT] })]);

  const PROFILE = (() => {
    const profile = clone(HEAD.profile);
    profile.lifestyle = { ...profile.lifestyle, physicalJob: true };
    profile.conservative = { value: true, reasons: ['physical_job'] };
    return profile;
  })();

  /** [PRO] 2.22 step 4 alone: refitPlan (DESIGN.md 4.15) under the changed profile against the head's stamp. */
  const refitUnderProfile = (plan) =>
    refitPlan(clone(plan), { profile: clone(PROFILE), db: DB, rules: RULES, resolution: RESOLUTION, taxonomy: TAXONOMY, stamp: HEAD.validation, mode: 'recalc' });

  /**
   * Run 3's candidate as recalculate builds it: [PRO] 2.22 step 1's PROFILE_UPDATE, 2.16 step 6's decision (one
   * workout's four sets of 8 at 100 kg consumed, a linear load-up to 102.5 kg with its LOAD_UP item), then 2.16 step
   * 10's re-fit of the decided candidate under the changed profile. Stamped by the validator.
   */
  const CANDIDATE = (() => {
    const before = clone(HEAD.prescription.tracks[OHP]);
    const after = clone(before);
    after.rx.load = 10250;
    after.lastAnchor = 10250;
    after.lastExposureAt = WORKOUT_AT;
    const decided = clone(HEAD);
    decided.prescription.tracks[OHP] = after;
    decided.runtime.exposures[EXPOSURE] = {
      workoutId: 'w-0001',
      slotKey: SLOT,
      trackId: OHP,
      matchedBy: 'routine',
      startTime: WORKOUT_AT,
      sets: Array.from({ length: 4 }, () => ({ type: 'normal', weightKg: 100, reps: 8, rpe: null })),
      extras: [],
      droppedSets: 0,
      possiblePlaceholder: false,
      decisionId: DECISION,
    };
    decided.runtime.decisions[DECISION] = {
      trackId: OHP,
      runId: RUN,
      source: 'rule',
      rulesVersion: RULES.version,
      engineVersion: '1.0.0',
      context: {},
      stateBefore: before,
      basis: [EXPOSURE],
      outcome: { kind: 'LOAD_UP_LINEAR', load: 10250 },
      stateAfter: clone(after),
      reason: { code: 'ALL_SETS_DONE', params: { steps: 1 } },
      repairs: [],
    };
    const run = refitUnderProfile(decided);
    const profileUpdate = {
      kind: 'PROFILE_UPDATE',
      scope: { fields: FIELDS },
      paths: [],
      from: null,
      to: null,
      reason: { code: 'CHECKIN_PROFILE_CHANGE', params: { fields: FIELDS } },
      rule: 'progression.profileChanges',
      auto: false,
    };
    const loadUp = {
      kind: 'LOAD_UP',
      scope: { trackId: OHP, slots: [SLOT] },
      paths: [`/tracks/${OHP}/rx`],
      from: clone(before.rx),
      to: clone(after.rx),
      reason: { code: 'ALL_SETS_DONE', params: { steps: 1 } },
      rule: 'progression.linear.loadUp',
      auto: true,
    };
    const changelog = [profileUpdate, loadUp, ...run.changelog].map((c, i) => ({ ...c, id: `c${i + 1}` }));
    return nextVersion(HEAD, (n) => {
      n.profile = clone(run.plan.profile);
      n.prescription = clone(run.plan.prescription);
      n.runtime.exposures = clone(run.plan.runtime.exposures);
      n.runtime.decisions = clone(run.plan.runtime.decisions);
    }, changelog);
  })();

  /** The re-fit of the head's 100 kg track, the decision's stateBefore (no step before the decision changed it). */
  const HEAD_REFIT = refitUnderProfile(HEAD);

  const refitItems = (changelog) => changelog.filter((c) => c.kind === 'REFIT' && c.scope?.trackId === OHP);
  const withoutId = ({ id: _id, ...rest }) => rest;
  const withoutIdOrReason = ({ id: _id, reason: _reason, ...rest }) => rest;
  const allButPress = (prescription) => ({ ...prescription, tracks: { ...prescription.tracks, [OHP]: null } });

  test('test setup: the press is only in B; its decision loads 100 kg to 102.5 kg, and the run re-fits 102.5 kg to 100 kg at RIR 3-4 with one REFIT item', () => {
    assert.deepEqual(sessionsUsing(HEAD, OHP), ['B']);
    assert.deepEqual(HEAD.prescription.tracks[OHP].slots, [SLOT], 'one slot');
    assert.equal(HEAD.prescription.tracks[OHP].rx.load, 10000);
    assert.equal(HEAD.runtime.runCounter + 1, 3, 'run 3 is the next run');
    const decision = CANDIDATE.runtime.decisions[DECISION];
    assert.deepEqual([decision.stateBefore.rx.load, decision.stateAfter.rx.load], [10000, 10250]);
    assert.equal(CANDIDATE.prescription.tracks[OHP].rx.load, 10000, 'floor(10250 x 40 / 41) = 10000');
    assert.deepEqual(CANDIDATE.prescription.tracks[OHP].rx.effort, { rirMin: 3, rirMax: 4 });
    assert.deepEqual(refitItems(CANDIDATE.changelog).map((c) => [c.from.load, c.to.load]), [[10250, 10000]]);
    assert.equal(CANDIDATE.runtime.exposures[EXPOSURE].decisionId, DECISION);
    assert.equal(CANDIDATE.validation.passed, true, 'the candidate passes the validator under the changed profile');
  });

  test("the track is committed as the re-fit of 100 kg (97.5 kg at RIR 3-4): its decision removed, its exposure open, its LOAD_UP dropped and its REFIT item recomputed", () => {
    const plan = deepFreeze(clone(CANDIDATE));
    const { plan: out, tracks } = store('withholdDecisions')(plan, HEAD, x(['B']));
    assert.deepEqual(tracks, [OHP], 'the tracks changed');
    const track = out.prescription.tracks[OHP];
    assert.deepEqual(track, HEAD_REFIT.plan.prescription.tracks[OHP], "the re-fit of the decision's stateBefore, the head's track");
    assert.equal(track.rx.load, 9750, 'floor(10000 x 40 / 41) = 9756: 97.5 kg on the bar grid, in the easier direction');
    assert.deepEqual(track.rx.effort, { rirMin: 3, rirMax: 4 });
    assert.deepEqual(track.base.effort, { rirMin: 3, rirMax: 4 });
    assert.ok(!(DECISION in out.runtime.decisions), 'the decision is removed');
    assert.deepEqual(out.runtime.exposures[EXPOSURE], { ...CANDIDATE.runtime.exposures[EXPOSURE], decisionId: null }, 'the exposure it consumed is open again');
    assert.deepEqual(out.changelog.filter((c) => c.scope?.trackId === OHP && c.kind !== 'REFIT'), [], "the decision's LOAD_UP item is dropped");
    const recomputed = refitItems(out.changelog);
    assert.equal(recomputed.length, 1, 'one REFIT item for the track');
    assert.deepEqual(withoutIdOrReason(recomputed[0]), withoutIdOrReason(refitItems(HEAD_REFIT.changelog)[0]), 'the REFIT item of the re-fit of 100 kg');
    assert.deepEqual([recomputed[0].from.load, recomputed[0].to.load], [10000, 9750], 'from 100 kg to 97.5 kg, no longer from 102.5 kg');
    const others = (changelog) => changelog.filter((c) => c.scope?.trackId !== OHP).map(withoutId);
    assert.deepEqual(others(out.changelog), others(CANDIDATE.changelog), "the PROFILE_UPDATE and the other tracks' REFIT items stay, in order");
    assert.deepEqual(out.changelog.map((c) => c.id), out.changelog.map((_, i) => `c${i + 1}`), 'item ids c1, c2, ... (plan.schema.json)');
    assert.deepEqual(allButPress(out.prescription), allButPress(CANDIDATE.prescription), "every other track, every slot and the plan state stay as the run's re-fit left them");
    assert.deepEqual(out.profile, CANDIDATE.profile, "the run's profile change stays ([SYN] 2.7: its mandatory consequences are committed)");
    assert.equal(out.header.contentHash, contentHash(out.prescription), 'header.contentHash is recomputed');
    assert.deepEqual(out.validation, CANDIDATE.validation, 'the stamp is left for the caller');
    assert.deepEqual(store('uncoveredPaths')(store('diffPrescriptions')(clone(HEAD.prescription), clone(out.prescription)), out.changelog), [], 'what changed is still explained');
  });

  test("the recomputed REFIT item gives the run's cause, PROFILE_CHANGE naming the changed fields ([PRO] 2.22 step 4), never INPUT_CHANGE: no rules file, database or catalog changed", () => {
    const { plan: out } = store('withholdDecisions')(clone(CANDIDATE), HEAD, x(['B']));
    const [recomputed] = refitItems(out.changelog);
    assert.deepEqual(refitItems(CANDIDATE.changelog)[0].reason, { code: 'PROFILE_CHANGE', params: { fields: FIELDS } }, "test setup: the run's REFIT item");
    assert.deepEqual(recomputed?.reason, { code: 'PROFILE_CHANGE', params: { fields: FIELDS } });
  });

  test('with no session of the track in the set, the re-fit changes nothing else: the plan comes back unchanged', () => {
    const { plan: out, tracks } = store('withholdDecisions')(clone(CANDIDATE), HEAD, x(['A', 'C']));
    assert.deepEqual(tracks, []);
    assert.deepEqual(out, CANDIDATE);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// withholdDecisions and the run's proposals, questions and plan set changes (DESIGN.md 4.14; [SYN] 2.7; [PRO] 2.12,
// 2.13, 2.16 steps 3 to 9; S415-RR-07).
//
// Version 2 of the toy plan has switched the lat pulldown to double progression on 8-12 ([PRO] 2.12 SWITCH_TO_DOUBLE,
// METHOD_SWITCH; the build gives the beginner's pull anchor a linear track since D-091, and a plan built before D-091
// keeps it double, a re-fit changing no method) and gives it (only in B, double, 5 kg steps from 5 kg) 40 kg at 8-13 ([PRO] 2.2:
// need = ceil((4500 x 40 - 4000 x 32) / 4000) = 13), the overhead press (only in B, linear) 50 kg and the RDL (in A, B
// and C, linear) 60 kg, the goblet squat (only in B) still calibrating, and a 60-minute cap, so VOLUME_UP's extra sets fit
// the time cap that is its own guard ([PRO] 2.13). Run 3 decides the tracks one B workout (w-0001) trained. The profile
// and the inputs stay the head's, so the re-fit of a decision's stateBefore changes nothing (4.14: "nothing changes
// while that stamp matches the inputs") and a withheld track is its stateBefore.

describe("withholdDecisions: the run's proposals, questions and plan set changes on a track only unwritten routines carry (DESIGN.md 4.14; [SYN] 2.7; S415-RR-07)", () => {
  const PULL = 'tr-6A6C31A5-1';
  const OHP = 'tr-7B8D84E8-1';
  const GOBLET = 'tr-3D0C7C75-1';
  const RDL = 'tr-2B4B7310-1';
  const RUN = 'run-0003';
  const x = (sessions) => ({ sessions, runId: RUN, db: DB, rules: RULES, resolution: RESOLUTION, taxonomy: TAXONOMY });
  /**
   * The key of the slot of session B that carries `trackId`. The layout orders a session's slots (engine/plan/layout.mjs;
   * persona findings P7-03, P5-03 and P8-02), so the tests take the keys from the plan rather than fixing them.
   */
  const slotInB = (trackId) => buildVersion().prescription.sessions.find((s) => s.key === 'B').slots.find((slot) => slot.trackId === trackId).key;
  const [PULL_B, OHP_B, GOBLET_B, RDL_B] = [PULL, OHP, GOBLET, RDL].map(slotInB);

  test('test setup: the pulldown, the press and the goblet squat are only in B, each in one slot; the RDL is in every session', () => {
    const plan = buildVersion();
    for (const [trackId, key] of [[PULL, PULL_B], [OHP, OHP_B], [GOBLET, GOBLET_B]]) {
      assert.deepEqual(sessionsUsing(plan, trackId), ['B'], trackId);
      assert.deepEqual(plan.prescription.tracks[trackId].slots, [key], trackId);
    }
    assert.deepEqual(sessionsUsing(plan, RDL), ['A', 'B', 'C']);
    assert.ok(plan.prescription.tracks[RDL].slots.includes(RDL_B));
  });

  /** [PRO] 2.12 "Ids": the prefix and the first 12 hex digits of sha256(canonical({kind, scope, trigger})); 4.4 for q-. */
  const idOf = (prefix, kind, scope, trigger) => `${prefix}-${createHash('sha256').update(canonicalJson({ kind, scope, trigger })).digest('hex').slice(0, 12)}`;
  const STALL = idOf('pr', 'STALL', { trackId: PULL }, { since: 'w-0000' });
  const OHP_STALL = idOf('pr', 'STALL', { trackId: OHP }, { since: 'w-0000' });
  const RAISED_STALL = idOf('pr', 'STALL', { trackId: OHP }, { since: 'w-0001' });
  const VOLUME_UP = idOf('pr', 'VOLUME_UP', { muscles: ['lats', 'hamstrings'] }, { kind: 'VOLUME_UP', window: 1 });
  const PAIN = idOf('pr', 'PAIN', { trackId: PULL }, { checkinVersion: 2 });
  const PAIN_OHP = idOf('pr', 'PAIN', { trackId: OHP }, { checkinVersion: 3 });
  const HEAD_QUESTION = idOf('q', 'TICKED_DEFAULTS', { trackId: PULL }, { since: 'w-0000' });
  const RAISED_QUESTION = idOf('q', 'FIND_WORKING_WEIGHT', { trackId: GOBLET }, { calibrationRuns: 2 });
  const RDL_QUESTION = idOf('q', 'TICKED_DEFAULTS', { trackId: RDL }, { since: 'w-0001' });

  const optionReason = (kind, option, proposalId) => ({ code: `${kind}_${option}`, params: { proposalId } });
  const stall = (proposalId, trackId, code, options) => ({
    proposalId,
    kind: 'STALL',
    scope: { trackId },
    trigger: { since: 'w-0000' },
    status: 'open',
    openedIn: 2,
    reason: { code, params: {} },
    options,
    recommended: options[0].id,
  });
  /** [PRO] 4.3's pain reduction (the rules' pain.reduction): 40 kg x 8000 bp = 32 kg, 30 kg on the 5 kg grid, easier. */
  const PAIN_OVERLAY = {
    kind: 'PAIN_REDUCTION',
    scope: { tracks: [PULL] },
    effects: { setsBp: 10000, loadBp: 8000, rirAdd: 2 },
    expires: null,
    progress: { sessions: 0 },
    appliedIn: 2,
    appliedAt: PREVIEW_AT,
    reason: { code: 'PAIN_REPORTED', params: { checkinVersion: 2, region: 'elbow' } },
  };

  /** Version 2 of the toy plan (see above) with `edit`, stamped by the validator. */
  function headWith(edit) {
    return nextVersion(buildVersion(), (n) => {
      n.profile.sessionCapMin = 60;
      const T = n.prescription.tracks;
      // SWITCH_TO_DOUBLE's change (recalculate.mjs `switchToDouble`): the method, the base range and the slot's scheme.
      Object.assign(T[PULL], { method: 'double', state: 'PROGRESSING', stateSince: 2, lastAnchor: 4000 });
      delete T[PULL].linearSteps;
      T[PULL].base.repRange = [8, 12];
      for (const s of n.prescription.sessions) for (const slot of s.slots) if (slot.trackId === PULL) slot.scheme = 'double';
      Object.assign(T[PULL].rx, { load: 4000, repRange: [8, 13], target: 9 });
      Object.assign(T[OHP], { state: 'PROGRESSING', stateSince: 2, lastAnchor: 5000 });
      T[OHP].rx.load = 5000;
      T[OHP].counters.resets = 1;
      Object.assign(T[RDL], { state: 'PROGRESSING', stateSince: 2, lastAnchor: 6000 });
      T[RDL].rx.load = 6000;
      T[GOBLET].counters.calibrationRuns = 1;
      n.runtime.questions[HEAD_QUESTION] = { questionId: HEAD_QUESTION, kind: 'TICKED_DEFAULTS', scope: { trackId: PULL }, options: ['REAL_REPS', 'TICKED'], default: 'REAL_REPS' };
      edit(n);
    }, [
      changelogItem('CALIBRATED', [`/tracks/${PULL}/rx`, `/tracks/${OHP}/rx`, `/tracks/${RDL}/rx`]),
      changelogItem('METHOD_SWITCH', [`/tracks/${PULL}/rx`, `/tracks/${PULL}/base`, ...schemePaths(buildVersion(), PULL)], { trackId: PULL, slots: [PULL_B] }, 2),
    ]);
  }
  /** The JSON pointers of the scheme of every slot that carries `trackId`, as `switchToDouble` lists them. */
  function schemePaths(plan, trackId) {
    return plan.prescription.sessions.flatMap((s, i) => s.slots.map((slot, j) => (slot.trackId === trackId ? `/sessions/${i}/slots/${j}/scheme` : null))).filter((x) => x !== null);
  }

  /** The pulldown stalled on a STALL ([PRO] 4.4's options), the press on LINEAR_EXHAUSTED, and VOLUME_UP open. */
  const HEAD_STALLS = headWith((n) => {
    const T = n.prescription.tracks;
    Object.assign(T[PULL], { state: 'STALLED', pending: STALL });
    Object.assign(T[OHP], { state: 'STALLED', pending: OHP_STALL });
    T[OHP].counters.resets = 2;
    n.runtime.proposals[STALL] = stall(STALL, PULL, 'NO_PROGRESS', [
      { id: 'CHANGE_REP_RANGE', effect: { repRange: [10, 15], load: 3500, target: 10 }, validatorOk: true },
      { id: 'SET_COUNT', effect: { sets: 4 }, validatorOk: true },
    ]);
    n.runtime.proposals[OHP_STALL] = stall(OHP_STALL, OHP, 'LINEAR_EXHAUSTED', [
      { id: 'SWITCH_TO_DOUBLE', effect: { repRange: [6, 10] }, validatorOk: true },
      { id: 'SET_COUNT', effect: { sets: 3 }, validatorOk: true },
    ]);
    n.runtime.proposals[VOLUME_UP] = {
      proposalId: VOLUME_UP,
      kind: 'VOLUME_UP',
      scope: { muscles: ['lats', 'hamstrings'] },
      trigger: { kind: 'VOLUME_UP', window: 1 },
      status: 'open',
      openedIn: 2,
      reason: { code: 'GOING_WELL', params: {} },
      options: [{ id: 'ADD_SETS', effect: { tracks: [{ trackId: PULL, muscle: 'lats', sets: 4 }, { trackId: RDL, muscle: 'hamstrings', sets: 3 }] }, validatorOk: true }],
      recommended: 'ADD_SETS',
    };
  });
  const HEAD_PLAIN = headWith(() => {});
  /** The pulldown in PAIN_HOLD under PAIN_OVERLAY, its PAIN proposal open with KEEP_REDUCED at 30 kg. */
  const HEAD_PAIN = headWith((n) => {
    Object.assign(n.prescription.tracks[PULL], { state: 'PAIN_HOLD', pending: PAIN });
    n.prescription.overlays['ov-0001'] = clone(PAIN_OVERLAY);
    n.runtime.proposals[PAIN] = {
      proposalId: PAIN,
      kind: 'PAIN',
      scope: { trackId: PULL },
      trigger: { checkinVersion: 2 },
      status: 'open',
      openedIn: 2,
      reason: { code: 'PAIN_REPORTED', params: { region: 'elbow', status: 'new', quality: 'mild' } },
      options: [
        { id: 'SWAP', effect: {}, validatorOk: false, blockedBy: 'NO_ELIGIBLE_SWAP' },
        { id: 'KEEP_REDUCED', effect: { load: 3000 }, validatorOk: true },
        { id: 'DROP', effect: {}, validatorOk: true },
      ],
      recommended: 'KEEP_REDUCED',
    };
  });

  /**
   * Run 3 on `head`, set-up input as recalculate hands it to its preview: `steps(r)` changes the next version `r.n` in
   * run order. `r.decide(trackId, change, {item, reason, slots})` is [PRO] 2.16 step 6 for the track as the steps before
   * left it: w-0001's exposures on `slots` (default the track's B slots) consumed by the decision, whose stateBefore is
   * that track and whose stateAfter is `change`'s, with an auto item of kind `item` for its rx change; `r.add(item)` adds
   * an item of the steps around it. Stamped by the validator.
   */
  function runThree(head, steps) {
    const items = [];
    return nextVersion(head, (n) => {
      const r = {
        n,
        track: (trackId) => n.prescription.tracks[trackId],
        add: (it) => items.push(it),
        decide(trackId, change, { item: kind = null, reason, slots = head.prescription.tracks[trackId].slots.filter((s) => s.startsWith('B')) }) {
          const before = clone(n.prescription.tracks[trackId]);
          const after = clone(before);
          after.lastExposureAt = WORKOUT_AT;
          change(after);
          n.prescription.tracks[trackId] = after;
          const decisionId = `${RUN}/${trackId}`;
          for (const slot of slots) {
            n.runtime.exposures[`w-0001@${slot}`] = {
              workoutId: 'w-0001',
              slotKey: slot,
              trackId,
              matchedBy: 'routine',
              startTime: WORKOUT_AT,
              sets: [{ type: 'normal', weightKg: before.rx.load === null ? null : before.rx.load / 100, reps: 8, rpe: null }],
              extras: [],
              droppedSets: 0,
              possiblePlaceholder: false,
              decisionId,
            };
          }
          n.runtime.decisions[decisionId] = {
            trackId,
            runId: RUN,
            source: 'rule',
            rulesVersion: RULES.version,
            engineVersion: '1.0.0',
            context: {},
            stateBefore: before,
            basis: slots.map((s) => `w-0001@${s}`),
            outcome: { kind: kind ?? 'HOLD', load: after.rx.load },
            stateAfter: clone(after),
            reason,
            repairs: [],
          };
          if (kind !== null) {
            items.push({
              kind,
              scope: { trackId, slots: [...before.slots] },
              paths: [`/tracks/${trackId}/rx`],
              from: clone(before.rx),
              to: clone(after.rx),
              reason,
              rule: `progression.${kind.toLowerCase()}`,
              auto: true,
            });
          }
        },
      };
      steps(r);
      items.forEach((it, i) => {
        it.id = `c${i + 1}`;
      });
    }, items);
  }

  const pullTargetMet = (r) => r.decide(PULL, (t) => {
    t.rx.target = 10;
  }, { item: 'REPS_UP', reason: { code: 'TARGET_MET', params: {} } });
  const rdlLoadUp = (r) => r.decide(RDL, (t) => {
    t.rx.load = 6250;
    t.lastAnchor = 6250;
  }, { item: 'LOAD_UP', reason: { code: 'ALL_SETS_DONE', params: { steps: 1 } }, slots: [RDL_B] });
  const itemsOf = (plan, trackId) => plan.changelog.filter((c) => c.scope?.trackId === trackId);
  /** The no-silent-change check of [PRO] 2.17 on `plan` against `head`: the diff paths no changelog item covers. */
  const explained = (head, plan) => {
    const ops = store('diffPrescriptions')(clone(head.prescription), clone(plan.prescription));
    return store('uncoveredPaths')(ops, plan.changelog);
  };

  /**
   * [PRO] 2.12's STALL accepted at 2.16 step 9 after the decision (target 9 to 10): CHANGE_REP_RANGE re-anchors the
   * pulldown on 10-15 at 35 kg, target 10 (top(3500) at lo 10: need = ceil((4000 x 42 - 3500 x 32) / 3500) = 16, above
   * the cap of 15, so 15), a new block, PROGRESSING (T8). `stored` is how the candidate keeps the answered proposal.
   */
  const acceptedStall = (stored) => runThree(HEAD_STALLS, (r) => {
    pullTargetMet(r);
    rdlLoadUp(r);
    const t = r.track(PULL);
    const from = clone(t.rx);
    t.base.repRange = [10, 15];
    Object.assign(t.rx, { load: 3500, repRange: [10, 15], target: 10 });
    Object.assign(t, { state: 'PROGRESSING', stateSince: 3, pending: null, remediesTried: ['CHANGE_REP_RANGE'] });
    r.add({
      kind: 'RANGE_CHANGE',
      scope: { trackId: PULL, slots: [PULL_B] },
      paths: [`/tracks/${PULL}/rx`, `/tracks/${PULL}/base`],
      from,
      to: clone(t.rx),
      reason: optionReason('STALL', 'CHANGE_REP_RANGE', STALL),
      rule: 'progression.stall.rangeChange',
      auto: false,
    });
    if (stored === 'removed') delete r.n.runtime.proposals[STALL];
    else r.n.runtime.proposals[STALL].status = 'accepted';
  });

  for (const stored of ['removed', 'accepted']) {
    test(`an option accepted on the track's own STALL waits with its decision: the STALL open again as the head holds it, its items dropped (the answer ${stored} in the candidate)`, () => {
      const plan = deepFreeze(acceptedStall(stored));
      assert.equal(plan.runtime.decisions[`${RUN}/${PULL}`].stateBefore.pending, STALL, 'test setup: the decision found the pulldown waiting on its STALL');
      const { plan: out, tracks } = store('withholdDecisions')(plan, HEAD_STALLS, x(['B']));
      assert.deepEqual(tracks, [PULL]);
      assert.deepEqual(out.prescription.tracks[PULL], HEAD_STALLS.prescription.tracks[PULL], "the head's track: 40 kg at 8-13, STALLED, waiting on the STALL");
      assert.deepEqual(out.runtime.proposals[STALL], HEAD_STALLS.runtime.proposals[STALL], 'the STALL open under its id, offered again with its options');
      assert.deepEqual(itemsOf(out, PULL), [], "neither the option's RANGE_CHANGE nor the decision's REPS_UP is committed");
      assert.ok(!(`${RUN}/${PULL}` in out.runtime.decisions), 'the decision is not made');
      assert.equal(out.runtime.exposures[`w-0001@${PULL_B}`].decisionId, null, 'its exposure is open again');
      assert.deepEqual(out.prescription.tracks[RDL], plan.prescription.tracks[RDL], 'the RDL, which A and C also carry, keeps its decision');
      assert.equal(out.runtime.exposures[`w-0001@${RDL_B}`].decisionId, `${RUN}/${RDL}`);
      assert.deepEqual(itemsOf(out, RDL).map((c) => c.kind), ['LOAD_UP']);
      assert.deepEqual(out.runtime.proposals[VOLUME_UP], HEAD_STALLS.runtime.proposals[VOLUME_UP], 'a proposal the run left unanswered stays');
      assert.deepEqual(explained(HEAD_STALLS, out), []);
      assert.equal(out.header.contentHash, contentHash(out.prescription));
    });
  }

  test('a proposal and a question the decisions raised are not made; a question the head held and one raised on a track that keeps its decision stay', () => {
    const plan = deepFreeze(runThree(HEAD_PLAIN, (r) => {
      r.decide(OHP, (t) => {
        t.rx.load = 4500;
        t.lastAnchor = 4500;
        t.counters.resets = 2;
        Object.assign(t, { state: 'STALLED', stateSince: 3, pending: RAISED_STALL });
      }, { item: 'LINEAR_RESET', reason: { code: 'FAILED_TWICE', params: {} } });
      r.add({
        kind: 'PROPOSAL_OPENED',
        scope: { trackId: OHP, proposalId: RAISED_STALL },
        paths: [],
        from: null,
        to: { kind: 'STALL' },
        reason: { code: 'LINEAR_EXHAUSTED', params: {} },
        rule: 'progression.proposal.stall',
        auto: true,
      });
      const options = [{ id: 'SWITCH_TO_DOUBLE', effect: { repRange: [6, 10] }, validatorOk: true }];
      r.n.runtime.proposals[RAISED_STALL] = { ...stall(RAISED_STALL, OHP, 'LINEAR_EXHAUSTED', options), trigger: { since: 'w-0001' }, openedIn: 3 };
      r.decide(GOBLET, (t) => {
        t.counters.calibrationRuns = 2;
      }, { reason: { code: 'NO_USABLE_LOAD', params: {} } });
      r.n.runtime.questions[RAISED_QUESTION] = {
        questionId: RAISED_QUESTION,
        kind: 'FIND_WORKING_WEIGHT',
        scope: { trackId: GOBLET },
        options: ['KEEP_CALIBRATING', 'ENTER_A_WEIGHT'],
        default: 'KEEP_CALIBRATING',
      };
      r.decide(RDL, (t) => {
        t.counters.placeholderStreak = 2;
      }, { reason: { code: 'ALL_SETS_DONE', params: {} }, slots: [RDL_B] });
      r.n.runtime.questions[RDL_QUESTION] = { questionId: RDL_QUESTION, kind: 'TICKED_DEFAULTS', scope: { trackId: RDL }, options: ['REAL_REPS', 'TICKED'], default: 'REAL_REPS' };
    }));
    const { plan: out, tracks } = store('withholdDecisions')(plan, HEAD_PLAIN, x(['B']));
    assert.deepEqual(tracks, [GOBLET, OHP].sort());
    assert.ok(!(RAISED_STALL in out.runtime.proposals), "the press's LINEAR_EXHAUSTED STALL is not opened");
    assert.deepEqual(itemsOf(out, OHP), [], 'nor listed: its PROPOSAL_OPENED and the LINEAR_RESET are dropped');
    assert.deepEqual(out.prescription.tracks[OHP], HEAD_PLAIN.prescription.tracks[OHP], "the head's press, at 50 kg and waiting on nothing");
    assert.ok(!(RAISED_QUESTION in out.runtime.questions), "the goblet squat's FIND_WORKING_WEIGHT is not asked ([PRO] 2.3 T4)");
    assert.deepEqual(out.prescription.tracks[GOBLET], HEAD_PLAIN.prescription.tracks[GOBLET], 'its calibration run is not counted');
    assert.deepEqual(out.runtime.questions[HEAD_QUESTION], HEAD_PLAIN.runtime.questions[HEAD_QUESTION], 'a question an earlier run raised stays');
    assert.deepEqual(out.runtime.questions[RDL_QUESTION], plan.runtime.questions[RDL_QUESTION], "the RDL's question stays with its decision");
    assert.deepEqual(explained(HEAD_PLAIN, out), []);
  });

  test("VOLUME_UP's set change on the track waits, while its change on a track a written routine carries and its accepted outcome stay ([PRO] 2.13)", () => {
    const plan = deepFreeze(runThree(HEAD_STALLS, (r) => {
      pullTargetMet(r);
      rdlLoadUp(r);
      for (const [trackId, sets] of [[PULL, 4], [RDL, 3]]) {
        const t = r.track(trackId);
        const from = clone(t.rx);
        t.rx.sets = sets;
        t.base.sets = sets;
        r.add({
          kind: 'SETS_CHANGE',
          scope: { trackId, slots: [...t.slots] },
          paths: [`/tracks/${trackId}/rx`, `/tracks/${trackId}/base`],
          from,
          to: clone(t.rx),
          reason: optionReason('VOLUME_UP', 'ADD_SETS', VOLUME_UP),
          rule: 'progression.setCount',
          auto: false,
        });
      }
      r.n.prescription.planState.lastVolumeChange = PREVIEW_AT;
      delete r.n.runtime.proposals[VOLUME_UP];
    }));
    const { plan: out, tracks } = store('withholdDecisions')(plan, HEAD_STALLS, x(['B']));
    assert.deepEqual(tracks, [PULL]);
    assert.deepEqual(out.prescription.tracks[PULL], HEAD_STALLS.prescription.tracks[PULL], "the pulldown keeps the head's 3 sets: its share waits with its decision");
    assert.deepEqual([out.prescription.tracks[RDL].rx.sets, out.prescription.tracks[RDL].base.sets], [3, 3], 'the RDL takes its extra set');
    assert.deepEqual(itemsOf(out, PULL), []);
    assert.deepEqual(itemsOf(out, RDL).map((c) => [c.kind, c.reason.code]), [['LOAD_UP', 'ALL_SETS_DONE'], ['SETS_CHANGE', 'VOLUME_UP_ADD_SETS']]);
    assert.ok(!(VOLUME_UP in out.runtime.proposals), 'VOLUME_UP stays accepted: it is not offered again');
    assert.deepEqual(out.runtime.proposals, plan.runtime.proposals);
    assert.equal(out.prescription.planState.lastVolumeChange, PREVIEW_AT, "the plan state records the run's volume change");
    assert.deepEqual(explained(HEAD_STALLS, out), []);
  });

  test("a PAIN report before the decision ([PRO] 2.3 T14, 2.16 step 5) keeps this run's outcome: the hold, its overlay, its open PAIN proposal and its items", () => {
    const plan = deepFreeze(runThree(HEAD_PLAIN, (r) => {
      const reported = { code: 'PAIN_REPORTED', params: { region: 'shoulder' } };
      r.n.prescription.overlays['ov-0001'] = {
        ...clone(PAIN_OVERLAY),
        scope: { tracks: [OHP] },
        appliedIn: 3,
        reason: { code: 'PAIN_REPORTED', params: { checkinVersion: 3, region: 'shoulder' } },
      };
      r.add({
        kind: 'OVERLAY_ADDED',
        scope: { overlay: 'ov-0001', tracks: [OHP] },
        paths: ['/overlays/ov-0001'],
        from: null,
        to: { kind: 'PAIN_REDUCTION' },
        reason: reported,
        rule: 'progression.pain.reduction',
        auto: true,
      });
      Object.assign(r.track(OHP), { state: 'PAIN_HOLD', stateSince: 3, pending: PAIN_OHP });
      r.add({
        kind: 'PAIN_HOLD',
        scope: { trackId: OHP, slots: [OHP_B] },
        paths: [],
        from: { state: 'PROGRESSING' },
        to: { state: 'PAIN_HOLD' },
        reason: reported,
        rule: 'progression.pain.hold',
        auto: true,
      });
      r.n.runtime.proposals[PAIN_OHP] = {
        proposalId: PAIN_OHP,
        kind: 'PAIN',
        scope: { trackId: OHP },
        trigger: { checkinVersion: 3 },
        status: 'open',
        openedIn: 3,
        reason: { code: 'PAIN_REPORTED', params: { region: 'shoulder', status: 'new', quality: 'mild' } },
        options: [{ id: 'KEEP_REDUCED', effect: { load: 4000 }, validatorOk: true }, { id: 'DROP', effect: {}, validatorOk: true }],
        recommended: 'KEEP_REDUCED',
      };
      r.decide(OHP, () => {}, { reason: { code: 'EVIDENCE_ONLY', params: {} } });
    }));
    const { plan: out, tracks } = store('withholdDecisions')(plan, HEAD_PLAIN, x(['B']));
    assert.deepEqual(tracks, [OHP]);
    assert.deepEqual(out.prescription.tracks[OHP], plan.runtime.decisions[`${RUN}/${OHP}`].stateBefore, 'the track as the check-in left it, in PAIN_HOLD');
    assert.equal(out.prescription.tracks[OHP].state, 'PAIN_HOLD');
    assert.deepEqual(out.prescription.overlays, plan.prescription.overlays, 'the pain overlay stays');
    assert.deepEqual(out.runtime.proposals[PAIN_OHP], plan.runtime.proposals[PAIN_OHP], 'the PAIN proposal stays open: the check-in raised it, not the decision');
    assert.deepEqual(itemsOf(out, OHP).map((c) => c.kind), ['PAIN_HOLD']);
    assert.ok(out.changelog.some((c) => c.kind === 'OVERLAY_ADDED' && c.scope.overlay === 'ov-0001'));
    assert.ok(!(`${RUN}/${OHP}` in out.runtime.decisions));
    assert.equal(out.runtime.exposures[`w-0001@${OHP_B}`].decisionId, null);
    assert.deepEqual(explained(HEAD_PLAIN, out), []);
  });

  test("a SAFETY_SWAP ([PRO] 2.22 step 3, before the decisions) keeps this run's outcome: the new slot and track, the retired one, the SWAP item and the retired track's decision", () => {
    const NEW_TRACK = 'tr-B5D3A742-1';
    const plan = deepFreeze(runThree(HEAD_PLAIN, (r) => {
      const P = r.n.prescription;
      const b = P.sessions.findIndex((s) => s.key === 'B');
      const j = P.sessions[b].slots.findIndex((s) => s.trackId === GOBLET);
      const old = P.sessions[b].slots[j];
      const entry = DB.entries.get('bss_db');
      P.sessions[b].slots[j] = {
        ...clone(old),
        key: 'B6',
        entryId: entry.id,
        templateId: entry.hevy.templateId,
        trackId: NEW_TRACK,
        because: 'safety_swap',
        alternatives: [],
      };
      P.tracks[NEW_TRACK] = {
        ...clone(P.tracks[GOBLET]),
        trackId: NEW_TRACK,
        slots: ['B6'],
        entryId: entry.id,
        templateId: entry.hevy.templateId,
        unilateral: entry.unilateral,
        stateSince: 3,
        counters: { ...clone(P.tracks[GOBLET].counters), calibrationRuns: 0 },
      };
      Object.assign(P.tracks[GOBLET], { slots: [], state: 'RETIRED', stateSince: 3 });
      P.tracks = Object.fromEntries(Object.keys(P.tracks).sort().map((k) => [k, P.tracks[k]]));
      r.add({
        kind: 'SWAP',
        scope: { session: 'B', slot: old.key, newSlot: 'B6', trackId: NEW_TRACK },
        paths: [`/sessions/${b}/slots/${j}`, `/tracks/${NEW_TRACK}`, `/tracks/${GOBLET}`],
        from: { entryId: old.entryId, templateId: old.templateId },
        to: { entryId: entry.id, templateId: entry.hevy.templateId },
        reason: { code: 'PROFILE_CHANGE', params: { cause: 'injury' } },
        rule: 'progression.safetySwap',
        auto: true,
      });
      r.decide(GOBLET, () => {}, { reason: { code: 'NO_USABLE_LOAD', params: {} }, slots: [GOBLET_B] });
      pullTargetMet(r);
    }));
    const { plan: out, tracks } = store('withholdDecisions')(plan, HEAD_PLAIN, x(['B']));
    assert.deepEqual(tracks, [PULL]);
    assert.deepEqual(out.prescription.sessions, plan.prescription.sessions, 'B6 holds the swapped-in Bulgarian split squat');
    assert.deepEqual(out.prescription.tracks[NEW_TRACK], plan.prescription.tracks[NEW_TRACK]);
    assert.deepEqual(out.prescription.tracks[GOBLET], plan.prescription.tracks[GOBLET], 'the goblet squat stays retired');
    assert.deepEqual(out.changelog.filter((c) => c.kind === 'SWAP'), plan.changelog.filter((c) => c.kind === 'SWAP'));
    const kept = 'a track with no active slot is not withheld (4.14: "whose active slots, at least one, all lie in x.sessions")';
    assert.deepEqual(out.runtime.decisions[`${RUN}/${GOBLET}`], plan.runtime.decisions[`${RUN}/${GOBLET}`], kept);
    assert.deepEqual(out.prescription.tracks[PULL], HEAD_PLAIN.prescription.tracks[PULL], 'the pulldown, only in B, still waits');
    assert.deepEqual(explained(HEAD_PLAIN, out), []);
  });

  /** [PRO] 2.3 T16 at 2.16 step 9, after the evidence-only decision: the 30 kg the hold renders becomes the base load. */
  const KEEP_REDUCED = runThree(HEAD_PAIN, (r) => {
    r.decide(PULL, () => {}, { reason: { code: 'EVIDENCE_ONLY', params: {} } });
    const t = r.track(PULL);
    const from = clone(t.rx);
    Object.assign(t.rx, { load: 3000, repRange: [8, 15], target: 8 });
    Object.assign(t, { state: 'PROGRESSING', stateSince: 3, pending: null, remediesTried: ['KEEP_REDUCED'] });
    delete r.n.prescription.overlays['ov-0001'];
    r.n.prescription.planState.overlayHistory = [{ ...clone(PAIN_OVERLAY), id: 'ov-0001' }];
    r.add({
      kind: 'OPTION_APPLIED',
      scope: { trackId: PULL, slots: [PULL_B] },
      paths: [`/tracks/${PULL}/rx`],
      from,
      to: clone(t.rx),
      reason: optionReason('PAIN', 'KEEP_REDUCED', PAIN),
      rule: 'progression.pain.keepReduced',
      auto: false,
    });
    r.add({
      kind: 'OVERLAY_REVERSED',
      scope: { overlay: 'ov-0001' },
      paths: ['/overlays/ov-0001', '/planState'],
      from: { kind: 'PAIN_REDUCTION' },
      to: null,
      reason: { code: 'KEEP_REDUCED', params: {} },
      rule: 'progression.overlay.reverse',
      auto: false,
    });
    delete r.n.runtime.proposals[PAIN];
  });
  /** The load the pulldown is prescribed: its base load with every covering overlay applied (renderTrack, 4.15). */
  const renderedPull = (plan) => renderTrack(plan.prescription.tracks[PULL], Object.values(plan.prescription.overlays), RULES).load;

  test('test setup: under the hold the head prescribes 30 kg (40 kg x 8000 bp = 32 kg, easier on the 5 kg grid); KEEP_REDUCED makes it the base load ([PRO] 2.3 T16)', () => {
    assert.equal(renderedPull(HEAD_PAIN), 3000);
    assert.equal(HEAD_PAIN.prescription.tracks[PULL].rx.load, 4000);
    assert.deepEqual([KEEP_REDUCED.prescription.tracks[PULL].rx.load, renderedPull(KEEP_REDUCED)], [3000, 3000]);
    assert.deepEqual(KEEP_REDUCED.prescription.overlays, {});
    assert.equal(KEEP_REDUCED.validation.passed, true);
  });

  test('a PAIN option accepted on the track (KEEP_REDUCED) keeps the pain reduction: never above the 30 kg the user kept, never in PAIN_HOLD without its overlay (see the readings)', () => {
    const { plan: out } = store('withholdDecisions')(clone(KEEP_REDUCED), HEAD_PAIN, x(['B']));
    const track = out.prescription.tracks[PULL];
    const where = `state ${track.state}, overlays ${JSON.stringify(Object.keys(out.prescription.overlays))}`;
    assert.ok(renderedPull(out) <= 3000, `the committed pulldown is prescribed ${renderedPull(out) / 100} kg (${where}), above the 30 kg under the pain the user reported`);
    if (track.state === 'PAIN_HOLD') {
      const covered = Object.values(out.prescription.overlays).some((o) => o.kind === 'PAIN_REDUCTION' && o.scope?.tracks?.includes(PULL));
      assert.ok(covered, 'a PAIN_HOLD track is covered by a PAIN_REDUCTION overlay ([PRO] 2.3)');
    }
    if (track.pending !== null) {
      const open = out.runtime.proposals[track.pending]?.status === 'open' || Object.hasOwn(out.runtime.questions, track.pending);
      assert.ok(open, `the track waits on ${track.pending}, which is not open (plan.schema.json track.pending)`);
    }
    assert.deepEqual(explained(HEAD_PAIN, out), []);
  });

  test("an option accepted on the track that also changes its slot (SWITCH_TO_DOUBLE's scheme) keeps its decision and the option; another track still waits (reading)", () => {
    const plan = deepFreeze(runThree(HEAD_STALLS, (r) => {
      pullTargetMet(r);
      r.decide(OHP, (t) => {
        t.rx.load = 5250;
        t.lastAnchor = 5250;
      }, { item: 'LOAD_UP', reason: { code: 'ALL_SETS_DONE', params: { steps: 1 } } });
      const t = r.track(OHP);
      const from = clone(t.rx);
      t.method = 'double';
      delete t.linearSteps;
      t.base.repRange = [6, 10];
      Object.assign(t.rx, { repRange: [6, 10], target: 6 });
      t.counters.resets = 0;
      Object.assign(t, { state: 'PROGRESSING', stateSince: 3, pending: null, remediesTried: ['SWITCH_TO_DOUBLE'] });
      const b = r.n.prescription.sessions.findIndex((s) => s.key === 'B');
      const j = r.n.prescription.sessions[b].slots.findIndex((s) => s.trackId === OHP);
      r.n.prescription.sessions[b].slots[j].scheme = 'double';
      r.add({
        kind: 'METHOD_SWITCH',
        scope: { trackId: OHP, slots: [OHP_B] },
        paths: [`/tracks/${OHP}/rx`, `/tracks/${OHP}/base`, `/sessions/${b}/slots/${j}/scheme`],
        from: { ...from, method: 'linear' },
        to: { ...clone(t.rx), method: 'double' },
        reason: optionReason('STALL', 'SWITCH_TO_DOUBLE', OHP_STALL),
        rule: 'progression.linear.switchToDouble',
        auto: false,
      });
      delete r.n.runtime.proposals[OHP_STALL];
    }));
    const { plan: out, tracks } = store('withholdDecisions')(plan, HEAD_STALLS, x(['B']));
    const slot = out.prescription.sessions.find((s) => s.key === 'B').slots.find((s) => s.trackId === OHP);
    assert.equal(slot.scheme, out.prescription.tracks[OHP].method, "the slot's scheme and its track's method still agree");
    assert.deepEqual(out.prescription.tracks[OHP], plan.prescription.tracks[OHP], 'the press keeps its decision and the switch to double progression');
    assert.deepEqual(out.runtime.decisions[`${RUN}/${OHP}`], plan.runtime.decisions[`${RUN}/${OHP}`]);
    assert.equal(out.runtime.exposures[`w-0001@${OHP_B}`].decisionId, `${RUN}/${OHP}`);
    assert.deepEqual(itemsOf(out, OHP).map((c) => c.kind), ['LOAD_UP', 'METHOD_SWITCH']);
    assert.ok(!(OHP_STALL in out.runtime.proposals), 'its STALL stays accepted');
    assert.deepEqual(tracks, [PULL]);
    assert.deepEqual(out.prescription.tracks[PULL], HEAD_STALLS.prescription.tracks[PULL]);
    assert.deepEqual(explained(HEAD_STALLS, out), []);
  });

  test("a result the changelog would not explain is not returned: when only the decision's item covers a change its stateBefore holds, the plan is unchanged (reading; [PRO] 2.17)", () => {
    const plan = deepFreeze(runThree(HEAD_PLAIN, (r) => {
      r.track(PULL).rx.load = 4500;
      r.decide(PULL, (t) => {
        t.rx.load = 5000;
        t.rx.repRange = [8, 12];
        t.lastAnchor = 5000;
      }, { item: 'LOAD_UP', reason: { code: 'ALL_SETS_AT_TOP', params: {} } });
    }));
    assert.equal(plan.runtime.decisions[`${RUN}/${PULL}`].stateBefore.rx.load, 4500, "test setup: 45 kg, against the head's 40 kg, which only the decision's item explains");
    const { plan: out, tracks } = store('withholdDecisions')(plan, HEAD_PLAIN, x(['B']));
    assert.deepEqual(explained(HEAD_PLAIN, out), [], 'every change the result holds is explained');
    assert.deepEqual(tracks, []);
    assert.deepEqual(out, plan);
  });
});
