// Tests for the version exports of engine/store/ (package S4-15; DESIGN.md 4.14, 6c, 3 "history/"; [PRO] 2.17, E17,
// section 7 "Versions" and property 8; REQUIREMENTS R-09-092 to R-09-094): prescriptionOf, contentHashOf,
// diffPrescriptions, applyDiff, uncoveredPaths, readVersion and listVersions. Expected values come from [PRO] E17 and
// 2.17 and from hand calculation; the contentHash vector is SHA-256 of hand-written canonical JSON (node:crypto as a
// calculator).
//
// Readings of points the design leaves open (listed in the package's test report):
// - Diff paths are JSON pointers into the prescription (DESIGN.md 6c: changelog paths "are JSON pointers into
//   prescription"), at leaf level for objects keyed by id, as E17 writes them (/tracks/<id>/rx/load). How a session or
//   slot element is addressed (by key or by index) is not fixed, so session changes are checked through applyDiff's
//   round trip and through paths taken from the diff itself, never through a guessed path.
// - A new or dropped track, or a new overlay, is one `add` or `remove` at /tracks/<id> or /overlays/<id>.
// - "Covered by prefix" is a prefix of whole path segments: /tracks/tr-79D0BB3A-1 does not cover
//   /tracks/tr-79D0BB3A-10/rx/load.
// - listVersions returns every committed version, `state` ones included; the `versions` command filters to
//   `prescription` versions unless --all (DESIGN.md 5.2), which needs the full list.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';

import { canonicalJson, contentHash } from '../../engine/util/canonical.mjs';
import { clone, deepFreeze, engineError, errorText, fixture, opsView, seal, store, tempState } from './store-harness.test.mjs';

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
