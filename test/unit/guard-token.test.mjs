// Tests for engine/guard/token.mjs (package S4-15; DESIGN.md 4.17, 5.1, 5.2 "apply", 7.3 "run age", 16.3; 8.1
// changes 15 and 24; REQUIREMENTS R-07-152). Expected tokens are SHA-256 digests of hand-written canonical JSON,
// computed with node:crypto as a calculator, never by running the implementation. The token inputs of a preview.json
// record follow 4.17's formula, with contentHash (DESIGN.md 4.1) as the calculator of each hash.
//
// Reading of a point the design leaves open (listed in the package's test report): DESIGN.md 4.17 defines RunFolder
// as preview.json (`schema: "preview/1"`), read by loadRun (4.14), but not how loadRun hands verifyRun the journal
// state or the recomputed inputs. The run object of the verifyRun tests carries the seven previewToken inputs
// (planId, runId, fromVersion, headHash, entries, payloadHashes, localCommitHash) at its top level and again as
// `tokenInput`, the preview time as `createdAt` (ISO) and `createdAtMs`, and the journal state as `journalOpen` plus
// `journal` (the open journal, or null). runFolder() below is the only place that shapes it.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';

import { canonicalJson, contentHash, sha256Hex } from '../../engine/util/canonical.mjs';
import { clone, deepFreeze, engineError, fixture, makeRules, token } from './store-harness.test.mjs';

const R = makeRules();
const HOUR_MS = 3_600_000;
const sha = (text) => createHash('sha256').update(text, 'utf8').digest('hex');

// ---------------------------------------------------------------------------------------------------------------
// previewToken: the first 16 hex digits of sha256(canonicalJson(x)).

const H = (c) => `sha256:${c.repeat(64)}`;

const X = Object.freeze({
  planId: 'full-body-3x',
  runId: 'run-0006',
  fromVersion: 5,
  headHash: H('a'),
  entries: [
    { op: 'PUT', kind: 'content', session: 'A', routineId: 'r-a' },
    { op: 'PUT', kind: 'retire', session: 'C', routineId: 'r-c', title: 'RETIRED - C - Full Body' },
  ],
  payloadHashes: [H('b'), H('d')],
  localCommitHash: H('c'),
});

// Keys sorted by code unit at every depth, no whitespace (DESIGN.md 4.1 canonicalJson), written out by hand.
const X_CANONICAL =
  '{"entries":[{"kind":"content","op":"PUT","routineId":"r-a","session":"A"},' +
  '{"kind":"retire","op":"PUT","routineId":"r-c","session":"C","title":"RETIRED - C - Full Body"}],' +
  `"fromVersion":5,"headHash":"${H('a')}","localCommitHash":"${H('c')}",` +
  `"payloadHashes":["${H('b')}","${H('d')}"],"planId":"full-body-3x","runId":"run-0006"}`;
const X_TOKEN = '241e2d3e13d72a71';

// A build preview: no head yet, so fromVersion and headHash are null.
const BUILD = Object.freeze({
  planId: 'dumbbell-basics',
  runId: 'run-0001',
  fromVersion: null,
  headHash: null,
  entries: [{ op: 'POST', kind: 'folder' }],
  payloadHashes: [H('f')],
  localCommitHash: H('e'),
});
const BUILD_CANONICAL =
  '{"entries":[{"kind":"folder","op":"POST"}],"fromVersion":null,"headHash":null,' +
  `"localCommitHash":"${H('e')}","payloadHashes":["${H('f')}"],"planId":"dumbbell-basics","runId":"run-0001"}`;
const BUILD_TOKEN = 'beb79d68d5eca79d';

function reversedKeys(value) {
  if (Array.isArray(value)) return value.map(reversedKeys);
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).reverse().map((key) => [key, reversedKeys(value[key])]));
  }
  return value;
}

describe('previewToken (DESIGN.md 4.17)', () => {
  test('the vectors are what the formula gives (calculator check of the expected values)', () => {
    assert.equal(canonicalJson(X), X_CANONICAL);
    assert.equal(sha(X_CANONICAL).slice(0, 16), X_TOKEN);
    assert.equal(canonicalJson(BUILD), BUILD_CANONICAL);
    assert.equal(sha(BUILD_CANONICAL).slice(0, 16), BUILD_TOKEN);
  });

  test('is the first 16 hex digits of sha256(canonicalJson(x)) for a recalculation preview', () => {
    assert.equal(token('previewToken')(clone(X)), X_TOKEN);
  });

  test('a build preview with no head (fromVersion and headHash null) gets its own token', () => {
    assert.equal(token('previewToken')(clone(BUILD)), BUILD_TOKEN);
  });

  test('is 16 lowercase hex digits', () => {
    const previewToken = token('previewToken');
    for (const x of [X, BUILD, { ...X, runId: 'run-0123' }, { ...X, entries: [] }]) {
      assert.match(previewToken(clone(x)), /^[0-9a-f]{16}$/);
    }
  });

  test('does not depend on the order of keys, at the top level or inside entries', () => {
    assert.equal(token('previewToken')(reversedKeys(X)), X_TOKEN);
  });

  test('an entry key whose value is undefined counts as absent (canonical JSON drops it)', () => {
    const x = clone(X);
    x.entries[0].consent = undefined;
    assert.equal(token('previewToken')(x), X_TOKEN);
  });

  test('changes when any of the seven inputs changes (an edited run folder or a wrong flag never matches)', () => {
    const previewToken = token('previewToken');
    const variants = {
      planId: { ...clone(X), planId: 'full-body-3x-2' },
      runId: { ...clone(X), runId: 'run-0007' },
      fromVersion: { ...clone(X), fromVersion: 6 },
      fromVersionNull: { ...clone(X), fromVersion: null },
      headHash: { ...clone(X), headHash: H('9') },
      localCommitHash: { ...clone(X), localCommitHash: H('8') },
      payloadHash: { ...clone(X), payloadHashes: [H('b'), H('e')] },
      payloadOrder: { ...clone(X), payloadHashes: [H('d'), H('b')] },
      entryField: { ...clone(X), entries: [{ ...X.entries[0], routineId: 'r-x' }, X.entries[1]] },
      entryOrder: { ...clone(X), entries: [X.entries[1], X.entries[0]] },
      entryDropped: { ...clone(X), entries: [X.entries[0]] },
    };
    const seen = new Map([[X_TOKEN, 'original']]);
    for (const [label, x] of Object.entries(variants)) {
      const value = previewToken(x);
      assert.ok(!seen.has(value), `${label} gives the same token as ${seen.get(value)}`);
      seen.set(value, label);
    }
  });

  test('is deterministic and does not modify its input', () => {
    const frozen = deepFreeze(clone(X));
    const previewToken = token('previewToken');
    assert.equal(previewToken(frozen), X_TOKEN);
    assert.equal(previewToken(frozen), X_TOKEN);
    assert.equal(canonicalJson(frozen), X_CANONICAL);
  });

  test('a non-finite number in the input is refused with NON_FINITE_NUMBER (canonical JSON, DESIGN.md 4.1)', () => {
    assert.throws(() => token('previewToken')({ ...clone(X), fromVersion: Number.NaN }), engineError('NON_FINITE_NUMBER'));
  });
});

// ---------------------------------------------------------------------------------------------------------------
// tokenInputOf: the token's inputs from a preview.json record (DESIGN.md 4.17 RunFolder, section 3 run-folder row).

const routineBody = (title, kg) => ({
  routine: {
    title,
    folder_id: 4242,
    notes: 'Full Body 3x v8.',
    exercises: [
      {
        exercise_template_id: '79D0BB3A',
        superset_id: null,
        rest_seconds: 150,
        notes: 'DO: 3 x 6-10, stop 1-2 reps before failure. Rest 2 min 30 s.',
        sets: [0, 1, 2].map(() => ({ type: 'normal', weight_kg: kg, reps: null, distance_meters: null, duration_seconds: null, custom_metric: null, rep_range: { start: 6, end: 10 } })),
      },
    ],
  },
});

const TOKEN_INPUT_FIELDS = ['planId', 'runId', 'fromVersion', 'headHash', 'entries', 'payloadHashes', 'localCommitHash'];

/** A preview/1 record with every field 4.17 lists, written out by hand (values synthetic). */
const PREVIEW = Object.freeze({
  schema: 'preview/1',
  planId: 'full-body-3x',
  runId: 'run-0008',
  createdAt: '2026-11-24T10:00:00.000Z',
  source: 'recalc',
  kind: 'prescription',
  mode: 'hevy',
  validationMode: 'recalc',
  fromVersion: 7,
  headHash: H('a'),
  entries: [
    { op: 'PUT', kind: 'content', session: 'A', routineId: 'r-a' },
    { op: 'PUT', kind: 'content', session: 'B', routineId: 'r-b' },
  ],
  requests: [
    {
      method: 'PUT',
      path: '/v1/routines/{id}',
      routineId: 'r-a',
      entryId: null,
      title: 'A - Full Body',
      body: routineBody('A - Full Body', 62.5),
      fill: null,
      trackKeys: ['A0'],
      preUpdatedAt: '2026-11-24T09:58:00.000Z',
      preHash: H('1'),
      pushed: { routineNote: 'Full Body 3x v8.', routineNoteLines: ['Full Body 3x v8.'], generatedLines: {}, generatedInputs: {} },
    },
    {
      method: 'PUT',
      path: '/v1/routines/{id}',
      routineId: 'r-b',
      entryId: null,
      title: 'B - Full Body',
      body: routineBody('B - Full Body', 80),
      fill: null,
      trackKeys: ['B0'],
      preUpdatedAt: '2026-11-24T09:58:30.000Z',
      preHash: H('2'),
      pushed: { routineNote: 'Full Body 3x v8.', routineNoteLines: ['Full Body 3x v8.'], generatedLines: {}, generatedInputs: {} },
    },
  ],
  manual: null,
  staged: { planId: 'full-body-3x', header: { version: 8, contentHash: H('c') } },
  held: ['C'],
  routines: [
    { session: 'A', routineId: 'r-a', status: 'resolved' },
    { session: 'B', routineId: 'r-b', status: 'resolved' },
    { session: 'C', routineId: 'r-c', status: 'resolved' },
  ],
  userOwned: { A: { A0: ['HOW'] } },
  written: { A: { A0: { capped: false, hasStop: true, withStop: 310 } } },
  draftLoads: null,
  account: { isPro: true },
  retiredCount: 0,
  refreshNotes: false,
  folderClash: null,
  questions: [],
  token: '0123456789abcdef',
});

/** 4.17's formula, by hand: the rest of the record is everything but `token`, `entries` and the request bodies. */
function expectedInputs(preview) {
  const { token: _token, entries: _entries, ...rest } = clone(preview);
  rest.requests = preview.requests.map(({ body: _body, ...request }) => clone(request));
  return {
    planId: preview.planId,
    runId: preview.runId,
    fromVersion: preview.fromVersion,
    headHash: preview.headHash,
    entries: clone(preview.entries),
    payloadHashes: preview.requests.map((request) => contentHash(request.body)),
    localCommitHash: contentHash(rest),
  };
}

describe('tokenInputOf: the token inputs of a preview.json record (DESIGN.md 4.17)', () => {
  test('plan, run, version, head hash and entries as stored; each body hashed in order; the rest hashed without the token, the entries and the bodies', () => {
    const inputs = token('tokenInputOf')(clone(PREVIEW));
    const expected = expectedInputs(PREVIEW);
    assert.deepEqual(
      Object.fromEntries(TOKEN_INPUT_FIELDS.map((key) => [key, inputs[key]])),
      expected,
    );
    assert.equal(token('previewToken')(inputs), sha(canonicalJson(expected)).slice(0, 16), 'the printed token is previewToken over those inputs');
  });

  test('the token field itself is not an input: any value of it gives the same inputs', () => {
    const tokenInputOf = token('tokenInputOf');
    const base = tokenInputOf({ ...clone(PREVIEW), token: null });
    assert.deepEqual(tokenInputOf({ ...clone(PREVIEW), token: 'ffffffffffffffff' }), base);
  });

  test('every other byte of the record is covered: editing any field changes the token', () => {
    const edits = {
      createdAt: (p) => {
        p.createdAt = '2026-11-24T11:00:00.000Z';
      },
      source: (p) => {
        p.source = 'rollback';
      },
      kind: (p) => {
        p.kind = 'state';
      },
      validationMode: (p) => {
        p.validationMode = 'rollback';
      },
      body: (p) => {
        p.requests[1].body.routine.exercises[0].sets[2].weight_kg = 82.5;
      },
      bodyOrder: (p) => {
        p.requests.reverse();
      },
      preUpdatedAt: (p) => {
        p.requests[0].preUpdatedAt = '2026-11-24T09:59:00.000Z';
      },
      preHash: (p) => {
        p.requests[0].preHash = H('3');
      },
      fill: (p) => {
        p.requests[0].fill = { folder: true };
      },
      trackKeys: (p) => {
        p.requests[0].trackKeys = ['A1'];
      },
      pushed: (p) => {
        p.requests[1].pushed.routineNote = 'Full Body 3x v9.';
      },
      staged: (p) => {
        p.staged.header.contentHash = H('d');
      },
      held: (p) => {
        p.held = [];
      },
      routines: (p) => {
        p.routines[2].status = 'skipped';
      },
      userOwned: (p) => {
        p.userOwned = {};
      },
      written: (p) => {
        p.written.A.A0.capped = true;
      },
      draftLoads: (p) => {
        p.draftLoads = [{ slot: 'A0', instruction: null }];
      },
      account: (p) => {
        p.account.isPro = false;
      },
      retiredCount: (p) => {
        p.retiredCount = 2;
      },
      refreshNotes: (p) => {
        p.refreshNotes = true;
      },
      folderClash: (p) => {
        p.folderClash = { choice: 'same-name', folderIds: [9001] };
      },
      questions: (p) => {
        p.questions = [{ id: 'q-0123456789ab' }];
      },
      manual: (p) => {
        p.manual = {};
      },
      entries: (p) => {
        p.entries[1].routineId = 'r-x';
      },
      fromVersion: (p) => {
        p.fromVersion = 6;
      },
    };
    const tokenOf = (p) => token('previewToken')(token('tokenInputOf')(p));
    const seen = new Map([[tokenOf(clone(PREVIEW)), 'original']]);
    for (const [label, edit] of Object.entries(edits)) {
      const p = clone(PREVIEW);
      edit(p);
      const value = tokenOf(p);
      assert.ok(!seen.has(value), `${label} gives the same token as ${seen.get(value)}`);
      seen.set(value, label);
    }
  });

  test('does not modify the record', () => {
    const frozen = deepFreeze(clone(PREVIEW));
    assert.doesNotThrow(() => token('tokenInputOf')(frozen));
    assert.deepEqual(frozen, PREVIEW);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// verifyRun: TOKEN_MISMATCH, RUN_SUPERSEDED, RUN_STALE (24 hours), and the open-journal exemption.

const E17 = fixture('e17');
const HEAD = deepFreeze(E17.v7);
const PREVIEW_AT = '2026-11-24T10:00:00.000Z';
const PREVIEW_MS = Date.parse(PREVIEW_AT);
const TOKEN_FIELDS = ['planId', 'runId', 'fromVersion', 'headHash', 'entries', 'payloadHashes', 'localCommitHash'];

function runFolder(over = {}) {
  const base = {
    planId: HEAD.planId,
    runId: 'run-0008',
    fromVersion: HEAD.header.version,
    headHash: HEAD.header.contentHash,
    entries: [
      { op: 'PUT', kind: 'content', session: 'A', routineId: 'r-a' },
      { op: 'PUT', kind: 'content', session: 'B', routineId: 'r-b' },
    ],
    payloadHashes: [`sha256:${sha256Hex('PUT r-a v8')}`, `sha256:${sha256Hex('PUT r-b v8')}`],
    localCommitHash: `sha256:${sha256Hex('full-body-3x v8 staged')}`,
    createdAt: PREVIEW_AT,
    journalOpen: false,
    ...over,
  };
  const tokenInput = Object.fromEntries(TOKEN_FIELDS.map((key) => [key, clone(base[key])]));
  const journal = base.journalOpen
    ? {
        schema: 'journal/1',
        runId: base.runId,
        fromVersion: base.fromVersion,
        toVersion: (base.fromVersion ?? 0) + 1,
        entries: base.entries.map((entry, index) => ({ ...clone(entry), status: index === 0 ? 'verified' : 'pending' })),
      }
    : null;
  return {
    ...clone(tokenInput),
    tokenInput,
    createdAt: base.createdAt,
    createdAtMs: Date.parse(base.createdAt),
    journalOpen: base.journalOpen,
    journal,
  };
}

/** The token the preview printed for a run: the formula of 4.17 over its seven inputs. */
function printedToken(run) {
  return sha256Hex(canonicalJson(Object.fromEntries(TOKEN_FIELDS.map((key) => [key, run[key]])))).slice(0, 16);
}

function editedRun(run, edit) {
  const out = clone(run);
  edit(out);
  edit(out.tokenInput);
  if (out.journal) out.journal.entries = out.entries.map((entry) => ({ ...clone(entry), status: 'pending' }));
  return out;
}

function nextVersion(plan) {
  const out = clone(plan);
  out.header.parentVersion = out.header.version;
  out.header.parentHash = out.header.contentHash;
  out.header.version += 1;
  out.header.noteVersion = out.header.version;
  out.prescription.tracks['tr-0393F233-1'].rx.target = 11;
  out.header.contentHash = `sha256:${sha256Hex(canonicalJson(out.prescription))}`;
  return out;
}

describe('verifyRun (DESIGN.md 4.17, 5.2)', () => {
  test('accepts the token the preview printed for an unchanged head within 24 hours', () => {
    const run = runFolder();
    assert.doesNotThrow(() => token('verifyRun')(run, printedToken(run), HEAD, PREVIEW_MS + 30 * 60_000, R));
  });

  test('a mistyped token is TOKEN_MISMATCH (exit 5)', () => {
    const run = runFolder();
    const right = printedToken(run);
    const typo = `${right.slice(0, 15)}${right[15] === '0' ? '1' : '0'}`;
    assert.throws(() => token('verifyRun')(run, typo, HEAD, PREVIEW_MS + 60_000, R), engineError('TOKEN_MISMATCH', 5));
    assert.throws(() => token('verifyRun')(run, 'not-a-token', HEAD, PREVIEW_MS + 60_000, R), engineError('TOKEN_MISMATCH', 5));
    assert.throws(() => token('verifyRun')(run, '', HEAD, PREVIEW_MS + 60_000, R), engineError('TOKEN_MISMATCH', 5));
  });

  test("another run's token is TOKEN_MISMATCH", () => {
    const run = runFolder();
    const other = runFolder({ runId: 'run-0007' });
    assert.throws(() => token('verifyRun')(run, printedToken(other), HEAD, PREVIEW_MS + 60_000, R), engineError('TOKEN_MISMATCH', 5));
  });

  test('a run folder edited after the preview is TOKEN_MISMATCH: an entry, a payload hash, the local commit', () => {
    const run = runFolder();
    const printed = printedToken(run);
    const edits = [
      (r) => {
        r.entries[1].routineId = 'r-x';
      },
      (r) => {
        r.entries.push({ op: 'POST', kind: 'create', session: 'D' });
      },
      (r) => {
        r.payloadHashes[0] = `sha256:${sha256Hex('a different body')}`;
      },
      (r) => {
        r.localCommitHash = `sha256:${sha256Hex('a different staged plan')}`;
      },
    ];
    for (const edit of edits) {
      assert.throws(
        () => token('verifyRun')(editedRun(run, edit), printed, HEAD, PREVIEW_MS + 60_000, R),
        engineError('TOKEN_MISMATCH', 5),
      );
    }
  });

  test('a head that moved since the preview is RUN_SUPERSEDED (exit 5)', () => {
    const run = runFolder();
    const moved = nextVersion(HEAD);
    assert.throws(() => token('verifyRun')(run, printedToken(run), moved, PREVIEW_MS + 60_000, R), engineError('RUN_SUPERSEDED', 5));
  });

  test('a head of the same version but other content is RUN_SUPERSEDED', () => {
    const run = runFolder();
    const other = clone(HEAD);
    other.prescription.tracks['tr-0393F233-1'].rx.target = 11;
    other.header.contentHash = `sha256:${sha256Hex(canonicalJson(other.prescription))}`;
    assert.throws(() => token('verifyRun')(run, printedToken(run), other, PREVIEW_MS + 60_000, R), engineError('RUN_SUPERSEDED', 5));
  });

  test('a build preview (no head then) is accepted with no head and superseded once a version exists', () => {
    const run = runFolder({ fromVersion: null, headHash: null, runId: 'run-0001' });
    const printed = printedToken(run);
    assert.doesNotThrow(() => token('verifyRun')(run, printed, null, PREVIEW_MS + 60_000, R));
    assert.throws(() => token('verifyRun')(run, printed, HEAD, PREVIEW_MS + 60_000, R), engineError('RUN_SUPERSEDED', 5));
  });

  test('a run older than 24 hours is RUN_STALE (exit 5); exactly 24 hours is not older', () => {
    const run = runFolder();
    const printed = printedToken(run);
    assert.doesNotThrow(() => token('verifyRun')(run, printed, HEAD, PREVIEW_MS + 24 * HOUR_MS - 1, R));
    assert.doesNotThrow(() => token('verifyRun')(run, printed, HEAD, PREVIEW_MS + 24 * HOUR_MS, R));
    assert.throws(() => token('verifyRun')(run, printed, HEAD, PREVIEW_MS + 24 * HOUR_MS + 1, R), engineError('RUN_STALE', 5));
    assert.throws(() => token('verifyRun')(run, printed, HEAD, PREVIEW_MS + 30 * HOUR_MS, R), engineError('RUN_STALE', 5));
  });

  test('a clock earlier than the preview time is not stale', () => {
    const run = runFolder();
    assert.doesNotThrow(() => token('verifyRun')(run, printedToken(run), HEAD, PREVIEW_MS - 5 * 60_000, R));
  });

  test('a run whose journal is open is exempt from RUN_STALE: an interrupted apply resumes 30 hours later (R-07-152)', () => {
    const run = runFolder({ journalOpen: true });
    assert.doesNotThrow(() => token('verifyRun')(run, printedToken(run), HEAD, PREVIEW_MS + 30 * HOUR_MS, R));
    assert.doesNotThrow(() => token('verifyRun')(run, printedToken(run), HEAD, PREVIEW_MS + 7 * 24 * HOUR_MS, R));
  });

  test('a run whose journal is open is exempt from RUN_SUPERSEDED', () => {
    const run = runFolder({ journalOpen: true });
    assert.doesNotThrow(() => token('verifyRun')(run, printedToken(run), nextVersion(HEAD), PREVIEW_MS + 60_000, R));
  });

  test('an open journal is no exemption from TOKEN_MISMATCH', () => {
    const run = runFolder({ journalOpen: true });
    const printed = printedToken(run);
    const wrong = `${printed.slice(0, 15)}${printed[15] === 'f' ? 'e' : 'f'}`;
    assert.throws(() => token('verifyRun')(run, wrong, HEAD, PREVIEW_MS + 30 * HOUR_MS, R), engineError('TOKEN_MISMATCH', 5));
    const edited = editedRun(run, (r) => {
      r.entries[0].routineId = 'r-x';
    });
    assert.throws(() => token('verifyRun')(edited, printed, HEAD, PREVIEW_MS + 60_000, R), engineError('TOKEN_MISMATCH', 5));
  });

  test('does not modify the run folder or the head', () => {
    const run = deepFreeze(runFolder());
    assert.doesNotThrow(() => token('verifyRun')(run, printedToken(run), HEAD, PREVIEW_MS + 60_000, R));
  });
});
