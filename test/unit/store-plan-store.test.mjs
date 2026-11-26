// Tests for the plan folder exports of engine/store/ (package S4-15; DESIGN.md 4.14, 2 "Files written", 3, 6c, 8.15;
// [PRO] 2.17, edge cases 38 and 40; REQUIREMENTS R-07-157, R-07-167, R-09-092, R-09-094, R-11-104): newPlanId,
// findNameClash, listPlans, readPlan and commitPlan. Expected ids come from the slug rule of DESIGN.md 4.14 applied by
// hand; the fallback ids are `plan-` plus the first 8 hex digits of SHA-256 of the NFC name, computed with
// node:crypto as a calculator.
//
// Readings of points the design leaves open (listed in the package's test report):
// - listPlans' `sessions` is the number of sessions of the head, or a list of them; both are accepted.
// - findNameClash's `name` is the clashing name as stored or as asked; both are accepted, compared NFC, trimmed and
//   case-insensitively. A clash with a local plan carries its planId; one with a folder carries the folder id.
// - commitPlan is where the module's rule "never commit a candidate that fails the no-silent-change check" bites when
//   a version with an unexplained prescription change is handed to it (SILENT_CHANGE, exit 70, nothing written).
// - A plan folder with no committed plan.json (a build staged but not applied: runs/ or draft/ only) is not a plan
//   (4.14 listPlans and findNameClash).

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { clone, engineError, errorText, fixture, seal, store, tempState, writeJsonFile } from './store-harness.test.mjs';

const PLAN_ID = /^[a-z0-9][a-z0-9-]{0,39}$/;
const sha8 = (text) => createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 8);

const E17 = fixture('e17');
const ROLLBACK = fixture('rollback');
const MARKDOWN = fixture('markdown');

// ---------------------------------------------------------------------------------------------------------------
// newPlanId

describe('newPlanId (DESIGN.md 4.14, 8.15; R-11-104)', () => {
  const slugCases = [
    ['Full Body 3x', 'full-body-3x'],
    ['Upper/Lower 4x', 'upper-lower-4x'],
    ['  --Push   Pull__Legs!!  ', 'push-pull-legs'],
    ['Back -- to -- basics', 'back-to-basics'],
    ['5/3/1', '5-3-1'],
    ['💪 Strength', 'strength'],
    ['Pré-saison', 'pr-saison'],
  ];
  for (const [name, expected] of slugCases) {
    test(`${JSON.stringify(name)} -> ${expected}`, () => {
      assert.equal(store('newPlanId')(name, []), expected);
    });
  }

  test('the name is NFC-normalised before the slug is taken (a decomposed é is one character outside [a-z0-9])', () => {
    assert.equal(store('newPlanId')('Pré-saison', []), 'pr-saison');
  });

  test('the slug is cut to 40 characters', () => {
    assert.equal(store('newPlanId')('a'.repeat(45), []), 'a'.repeat(40));
    assert.equal(
      store('newPlanId')('Strength and Hypertrophy Block for Spring Training', []),
      'strength-and-hypertrophy-block-for-sprin',
    );
  });

  const deviceCases = [
    ['CON', 'con-plan'],
    ['aux', 'aux-plan'],
    ['Prn', 'prn-plan'],
    ['NUL', 'nul-plan'],
    ['COM1', 'com1-plan'],
    ['com9', 'com9-plan'],
    ['LPT1', 'lpt1-plan'],
    ['lpt9', 'lpt9-plan'],
    ['CON!', 'con-plan'],
  ];
  for (const [name, expected] of deviceCases) {
    test(`the Windows device name ${JSON.stringify(name)} gets -plan appended: ${expected}`, () => {
      assert.equal(store('newPlanId')(name, []), expected);
    });
  }

  test('names that only resemble device names keep their slug', () => {
    assert.equal(store('newPlanId')('com10', []), 'com10');
    assert.equal(store('newPlanId')('Con plan', []), 'con-plan');
    assert.equal(store('newPlanId')('console', []), 'console');
  });

  const fallbackCases = [
    ['💪💪', `plan-${sha8('💪💪')}`, 'plan-a23db2e8'],
    ['Жим лёжа', `plan-${sha8('Жим лёжа')}`, 'plan-07873c02'],
    ['训练计划', `plan-${sha8('训练计划')}`, 'plan-ef05deb4'],
    ['Πρόγραμμα', `plan-${sha8('Πρόγραμμα')}`, 'plan-0caf9bd8'],
  ];
  for (const [name, computed, literal] of fallbackCases) {
    test(`a name with no ASCII letter or digit (${name}) becomes plan- plus 8 hex digits of SHA-256 of the NFC name`, () => {
      assert.equal(computed, literal);
      assert.equal(store('newPlanId')(name, []), literal);
    });
  }

  test('the fallback hashes the NFC form: a decomposed Cyrillic name gets the same id', () => {
    const decomposed = 'Жим лёжа';
    assert.notEqual(decomposed, 'Жим лёжа');
    assert.equal(store('newPlanId')(decomposed, []), 'plan-07873c02');
  });

  test('collisions take -2, then -3', () => {
    const newPlanId = store('newPlanId');
    assert.equal(newPlanId('Full Body 3x', ['full-body-3x']), 'full-body-3x-2');
    assert.equal(newPlanId('Full Body 3x', ['full-body-3x', 'full-body-3x-2']), 'full-body-3x-3');
    assert.equal(newPlanId('Full Body 3x', ['full-body-3x-2']), 'full-body-3x');
    assert.equal(newPlanId('CON', ['con-plan']), 'con-plan-2');
    assert.equal(newPlanId('💪💪', ['plan-a23db2e8']), 'plan-a23db2e8-2');
  });

  test('collisions are compared case-insensitively', () => {
    assert.equal(store('newPlanId')('Full Body 3x', ['FULL-BODY-3X']), 'full-body-3x-2');
    assert.equal(store('newPlanId')('Full Body 3x', ['Full-Body-3x', 'FULL-BODY-3X-2']), 'full-body-3x-3');
  });

  test('a 40-character slug that collides still fits the id pattern with its suffix', () => {
    const base = 'strength-and-hypertrophy-block-for-sprin';
    const id = store('newPlanId')('Strength and Hypertrophy Block for Spring Training', [base]);
    assert.match(id, PLAN_ID);
    assert.ok(id.endsWith('-2'), id);
    assert.ok(id.startsWith('strength-and-hypertrophy-block-for-sp'), id);
    assert.notEqual(id, base);
  });

  test('plans created one after another with awkward names get distinct ids that are safe folder names', () => {
    const names = [
      'Full Body 3x',
      'full body 3x',
      'FULL BODY 3X',
      'Full/Body\\3x',
      'CON',
      'con',
      'Con plan',
      'con-plan',
      '💪💪',
      '💪',
      '🏋️ 💪',
      '训练计划',
      'Жим лёжа',
      'Жим лёжа',
      'aux',
      'COM1',
      'lpt1',
      'Upper Lower',
      ' upper - lower ',
      'a'.repeat(60),
      'a'.repeat(59),
      `${'b'.repeat(39)}-x`,
      '.',
      '..',
      'plan',
      'x',
    ];
    const existing = [];
    for (const name of names) {
      const id = store('newPlanId')(name, [...existing]);
      assert.match(id, PLAN_ID, `${JSON.stringify(name)} -> ${JSON.stringify(id)}`);
      assert.ok(!existing.some((other) => other.toLowerCase() === id.toLowerCase()), `${JSON.stringify(name)} reused ${id}`);
      existing.push(id);
    }
    assert.equal(new Set(existing).size, names.length);
  });

  test('does not modify the list of existing ids', () => {
    const existing = Object.freeze(['full-body-3x']);
    assert.equal(store('newPlanId')('Full Body 3x', existing), 'full-body-3x-2');
  });
});

// ---------------------------------------------------------------------------------------------------------------
// readPlan

describe('readPlan (DESIGN.md 4.14; [PRO] 2.17, edge case 38)', () => {
  test('returns the head as written', (t) => {
    const ts = tempState(t, 'read-ok');
    ts.writeHead(E17.v7);
    assert.deepEqual(store('readPlan')(ts.paths, 'full-body-3x'), E17.v7);
  });

  test('the hash covers the prescription only: runtime, hevy and changelog edits do not fail it', (t) => {
    const ts = tempState(t, 'read-runtime');
    const plan = clone(E17.v7);
    plan.runtime.runCounter = 99;
    plan.runtime.sync.lastRunAt = '2026-11-25T09:00:00Z';
    plan.hevy.folderTitle = 'Full Body 3x';
    plan.changelog = [];
    ts.writeHead(plan);
    assert.deepEqual(store('readPlan')(ts.paths, 'full-body-3x'), plan);
  });

  test('CRLF line endings, other indentation and another key order still verify (the hash is over canonical JSON)', (t) => {
    const ts = tempState(t, 'read-crlf');
    const reordered = Object.fromEntries(Object.entries(clone(E17.v7)).reverse());
    const text = JSON.stringify(reordered, null, 4).replace(/\n/g, '\r\n');
    fs.mkdirSync(ts.planDir('full-body-3x'), { recursive: true });
    fs.writeFileSync(ts.planFile('full-body-3x'), text, 'utf8');
    assert.deepEqual(store('readPlan')(ts.paths, 'full-body-3x'), E17.v7);
  });

  test('a hand-edited prescription is PLAN_HASH_MISMATCH (exit 3), naming the file', (t) => {
    const ts = tempState(t, 'read-edited');
    const plan = clone(E17.v7);
    plan.prescription.tracks['tr-79D0BB3A-1'].rx.load = 6500;
    ts.writeHead(plan);
    assert.throws(
      () => store('readPlan')(ts.paths, 'full-body-3x'),
      (error) => engineError('PLAN_HASH_MISMATCH', 3)(error) && /plan\.json/.test(errorText(error)),
    );
  });

  test('an edited contentHash is PLAN_HASH_MISMATCH', (t) => {
    const ts = tempState(t, 'read-hash');
    const plan = clone(E17.v7);
    plan.header.contentHash = E17.v6.header.contentHash;
    ts.writeHead(plan);
    assert.throws(() => store('readPlan')(ts.paths, 'full-body-3x'), engineError('PLAN_HASH_MISMATCH', 3));
  });

  test('a corrupted plan.json is refused with an error that names the file (never a crash)', (t) => {
    const ts = tempState(t, 'read-corrupt');
    fs.mkdirSync(ts.planDir('full-body-3x'), { recursive: true });
    fs.writeFileSync(ts.planFile('full-body-3x'), '{"schema": "plan/1", "header": ', 'utf8');
    assert.throws(
      () => store('readPlan')(ts.paths, 'full-body-3x'),
      (error) =>
        error?.name === 'EngineError' &&
        ['PLAN_HASH_MISMATCH', 'INPUT_INVALID_JSON'].includes(error.code) &&
        error.exit !== 70 &&
        /plan\.json/.test(errorText(error)),
    );
  });

  test('a plan that does not exist is PLAN_NOT_FOUND (exit 2)', (t) => {
    const ts = tempState(t, 'read-missing');
    assert.throws(() => store('readPlan')(ts.paths, 'full-body-3x'), engineError('PLAN_NOT_FOUND', 2));
    ts.writeHead(E17.v7);
    assert.throws(() => store('readPlan')(ts.paths, 'upper-lower-2x'), engineError('PLAN_NOT_FOUND', 2));
  });

  test('reading changes no file', (t) => {
    const ts = tempState(t, 'read-pure');
    ts.writeHead(E17.v7);
    const before = ts.planHashes('full-body-3x');
    store('readPlan')(ts.paths, 'full-body-3x');
    assert.deepEqual(ts.planHashes('full-body-3x'), before);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// listPlans

function sessionCount(value) {
  return typeof value === 'number' ? value : Array.isArray(value) ? value.length : NaN;
}

describe('listPlans (DESIGN.md 4.14, 5.2 plans-list)', () => {
  test('a state folder with no plans folder lists nothing', (t) => {
    const ts = tempState(t, 'list-empty');
    assert.deepEqual(store('listPlans')(ts.paths), []);
  });

  test('lists every plan folder with its id, name, version, mode and sessions; the inbox and the links file are not plans', (t) => {
    const ts = tempState(t, 'list-two');
    ts.writeHead(E17.v7);
    ts.writeHead(ROLLBACK.head);
    ts.writeHead(MARKDOWN.localPlan);
    writeJsonFile(path.join(ts.paths.inbox, 'profile.json'), { ...clone(E17.v7.profile), planName: 'Inbox Plan' });
    writeJsonFile(path.join(ts.paths.plans, 'exercise-links.json'), { schema: 'links/1', links: {} });
    const rows = [...store('listPlans')(ts.paths)].sort((a, b) => (a.planId < b.planId ? -1 : 1));
    assert.deepEqual(
      rows.map((row) => ({ planId: row.planId, name: row.name, version: row.version, mode: row.mode })),
      [
        { planId: 'dumbbell-basics', name: 'Dumbbell Basics', version: 1, mode: 'local-only' },
        { planId: 'full-body-3x', name: 'Full Body 3x', version: 7, mode: 'hevy' },
        { planId: 'upper-lower-2x', name: 'Upper Lower 2x', version: 12, mode: 'hevy' },
      ],
    );
    assert.deepEqual(rows.map((row) => sessionCount(row.sessions)), [1, 2, 2]);
  });

  test('a plan folder without a committed plan.json (a staged build not yet applied) is not listed (4.14)', (t) => {
    const ts = tempState(t, 'list-staged');
    ts.writeHead(E17.v7);
    writeJsonFile(path.join(ts.planDir('upper-lower-2x'), 'runs', 'run-0001', 'preview.json'), { schema: 'preview/1', planId: 'upper-lower-2x', runId: 'run-0001', staged: clone(ROLLBACK.head) });
    writeJsonFile(path.join(ts.planDir('dumbbell-basics'), 'draft', 'draft.json'), { schema: 'draft/1' });
    assert.deepEqual(store('listPlans')(ts.paths).map((row) => row.planId), ['full-body-3x']);
  });

  test('changes no file', (t) => {
    const ts = tempState(t, 'list-pure');
    ts.writeHead(E17.v7);
    const before = ts.planHashes('full-body-3x');
    store('listPlans')(ts.paths);
    assert.deepEqual(ts.planHashes('full-body-3x'), before);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// findNameClash

const normal = (text) => String(text).normalize('NFC').trim().toLowerCase();

function renamed(plan, name, planId) {
  const out = clone(plan);
  out.name = name;
  out.planId = planId;
  out.profile.planName = name;
  out.hevy.folderTitle = name;
  return out;
}

describe('findNameClash (DESIGN.md 4.14, 8.15; R-07-167)', () => {
  test('finds a local plan by name, case-insensitively and trimmed', (t) => {
    const ts = tempState(t, 'clash-local');
    ts.writeHead(E17.v7);
    const clash = store('findNameClash')(ts.paths, '  full body 3X ');
    assert.ok(clash, 'expected a clash');
    assert.equal(clash.planId, 'full-body-3x');
    assert.equal(normal(clash.name), 'full body 3x');
  });

  test('compares NFC forms: a decomposed accent matches the stored composed name', (t) => {
    const ts = tempState(t, 'clash-nfc');
    ts.writeHead(renamed(E17.v7, 'Pré-saison', 'pr-saison'));
    const clash = store('findNameClash')(ts.paths, 'Pré-saison');
    assert.ok(clash, 'expected a clash');
    assert.equal(clash.planId, 'pr-saison');
  });

  test('no clash: null', (t) => {
    const ts = tempState(t, 'clash-none');
    ts.writeHead(E17.v7);
    assert.equal(store('findNameClash')(ts.paths, 'Upper Lower 2x'), null);
    assert.equal(store('findNameClash')(ts.paths, 'Upper Lower 2x', []), null);
  });

  test('a fresh state folder has no clash', (t) => {
    const ts = tempState(t, 'clash-fresh');
    assert.equal(store('findNameClash')(ts.paths, 'Full Body 3x'), null);
  });

  test('the profile waiting in the inbox is not a plan', (t) => {
    const ts = tempState(t, 'clash-inbox');
    writeJsonFile(path.join(ts.paths.inbox, 'profile.json'), clone(E17.v7.profile));
    assert.equal(store('findNameClash')(ts.paths, 'Full Body 3x'), null);
  });

  test("in Hevy mode, a routine folder with the plan's name is a clash with that folder's id", (t) => {
    const ts = tempState(t, 'clash-folder');
    const folders = [
      { id: 101, title: 'Push Day' },
      { id: 5151, title: ' UPPER lower 2x ' },
    ];
    const clash = store('findNameClash')(ts.paths, 'Upper Lower 2x', folders);
    assert.ok(clash, 'expected a clash');
    assert.equal(clash.folderId, 5151);
    assert.equal(clash.planId ?? null, null);
    assert.equal(normal(clash.name), 'upper lower 2x');
  });

  test('a folder title is compared NFC too', (t) => {
    const ts = tempState(t, 'clash-folder-nfc');
    const clash = store('findNameClash')(ts.paths, 'Pré-saison', [{ id: 77, title: 'Pré-saison' }]);
    assert.ok(clash, 'expected a clash');
    assert.equal(clash.folderId, 77);
  });

  test('local plans come first: a local plan of that name wins over folders with the same title', (t) => {
    const ts = tempState(t, 'clash-order');
    ts.writeHead(E17.v7);
    const folders = [
      { id: 9999, title: 'Full Body 3x' },
      { id: 4242, title: 'Full Body 3x' },
    ];
    const clash = store('findNameClash')(ts.paths, 'Full Body 3x', folders);
    assert.ok(clash, 'expected a clash');
    assert.equal(clash.planId, 'full-body-3x');
  });

  test('without folders (local-only mode) only local plans are checked', (t) => {
    const ts = tempState(t, 'clash-local-only');
    ts.writeHead(E17.v7);
    assert.equal(store('findNameClash')(ts.paths, 'Upper Lower 2x'), null);
  });

  test('the plan asking and its own folder never clash with it (self: {planId, folderId}, as previews pass it)', (t) => {
    const ts = tempState(t, 'clash-self');
    ts.writeHead(E17.v7);
    const folders = [{ id: 4242, title: 'Full Body 3x' }];
    assert.equal(store('findNameClash')(ts.paths, 'Full Body 3x', folders, { planId: 'full-body-3x', folderId: 4242 }), null);
  });

  test('self excludes only itself: another folder with the name still clashes, and so does another local plan', (t) => {
    const ts = tempState(t, 'clash-self-other');
    ts.writeHead(E17.v7);
    ts.writeHead(renamed(E17.v7, 'Full Body 3x', 'full-body-3x-2'));
    const folders = [
      { id: 4242, title: 'Full Body 3x' },
      { id: 9999, title: 'Full Body 3x' },
    ];
    const local = store('findNameClash')(ts.paths, 'Full Body 3x', folders, { planId: 'full-body-3x', folderId: 4242 });
    assert.equal(local?.planId, 'full-body-3x-2', 'the other local plan of that name');
    const ts2 = tempState(t, 'clash-self-folder');
    ts2.writeHead(E17.v7);
    const folder = store('findNameClash')(ts2.paths, 'Full Body 3x', folders, { planId: 'full-body-3x', folderId: 4242 });
    assert.equal(folder?.folderId, 9999, 'a folder that is not this plan\'s');
  });

  test('a staged build of another plan (a folder without plan.json) does not clash (4.14)', (t) => {
    const ts = tempState(t, 'clash-staged');
    const staged = renamed(ROLLBACK.head, 'Full Body 3x', 'full-body-3x-2');
    writeJsonFile(path.join(ts.planDir('full-body-3x-2'), 'runs', 'run-0001', 'preview.json'), { schema: 'preview/1', planId: 'full-body-3x-2', runId: 'run-0001', staged });
    assert.equal(store('findNameClash')(ts.paths, 'Full Body 3x'), null);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// commitPlan

function chain() {
  const v1 = clone(E17.v5);
  v1.header = { ...v1.header, version: 1, parentVersion: null, source: 'build', parentHash: null, noteVersion: 1 };
  v1.runtime.runCounter = 1;
  v1.changelog = [];
  seal(v1);

  const v2 = clone(v1);
  v2.header = { ...v2.header, version: 2, parentVersion: 1, source: 'recalc', parentHash: v1.header.contentHash, noteVersion: 2 };
  v2.header.createdAt = '2026-11-17T09:00:00Z';
  v2.header.appliedAt = '2026-11-17T09:02:00Z';
  v2.prescription.tracks['tr-79D0BB3A-1'].rx.load = 6250;
  v2.prescription.tracks['tr-79D0BB3A-1'].rx.target = 8;
  v2.runtime.runCounter = 2;
  v2.changelog = [
    {
      id: 'c1',
      kind: 'LOAD_UP',
      scope: { trackId: 'tr-79D0BB3A-1', slots: ['C0'] },
      paths: ['/tracks/tr-79D0BB3A-1/rx'],
      from: { load: 6000, target: 12 },
      to: { load: 6250, target: 8 },
      reason: { code: 'ALL_SETS_AT_TOP', params: { top: 12, sets: 3 } },
      rule: 'progression.double.loadUp',
      auto: true,
    },
  ];
  seal(v2);

  const v3 = clone(v2);
  v3.header = { ...v3.header, version: 3, parentVersion: 2, parentHash: v2.header.contentHash, noteVersion: 3 };
  v3.header.createdAt = '2026-11-24T09:00:00Z';
  v3.header.appliedAt = '2026-11-24T09:02:00Z';
  v3.prescription.tracks['tr-0393F233-1'].rx.target = 11;
  v3.runtime.runCounter = 3;
  v3.changelog = [
    {
      id: 'c1',
      kind: 'REPS_UP',
      scope: { trackId: 'tr-0393F233-1', slots: ['A1'] },
      paths: ['/tracks/tr-0393F233-1/rx'],
      from: { target: 10 },
      to: { target: 11 },
      reason: { code: 'IN_RANGE', params: { weakest: 10 } },
      rule: 'progression.double.repsUp',
      auto: true,
    },
  ];
  seal(v3);
  return { v1, v2, v3 };
}

function assertWrittenAsJson(text, value) {
  assert.notEqual(text.charCodeAt(0), 0xfeff, 'no byte-order mark');
  assert.ok(!text.includes('\r'), 'LF line endings');
  assert.ok(text.endsWith('\n'), 'a trailing newline');
  assert.ok(text.startsWith('{\n  "'), '2-space JSON');
  assert.deepEqual(JSON.parse(text), value);
}

describe('commitPlan (DESIGN.md 4.14, 2, 3; [PRO] 2.17; [SYN] 2.7)', () => {
  test('the first commit writes plan.json, keeps no history and returns the version', (t) => {
    const ts = tempState(t, 'commit-first');
    const { v1 } = chain();
    assert.equal(store('commitPlan')(ts.paths, 'full-body-3x', clone(v1)).version, 1);
    assertWrittenAsJson(ts.readText(ts.planFile('full-body-3x')), v1);
    const history = path.join(ts.planDir('full-body-3x'), 'history');
    assert.ok(!ts.exists(history) || fs.readdirSync(history).length === 0, 'no earlier head to keep');
  });

  test('the next commit copies the head to history/v0001.json byte for byte and replaces plan.json', (t) => {
    const ts = tempState(t, 'commit-second');
    const { v1, v2 } = chain();
    store('commitPlan')(ts.paths, 'full-body-3x', clone(v1));
    const headBytes = ts.readText(ts.planFile('full-body-3x'));
    assert.equal(store('commitPlan')(ts.paths, 'full-body-3x', clone(v2)).version, 2);
    assert.equal(ts.readText(ts.historyFile('full-body-3x', 1)), headBytes);
    assertWrittenAsJson(ts.readText(ts.planFile('full-body-3x')), v2);
  });

  test('earlier versions are kept and never edited (R-09-092, R-09-094)', (t) => {
    const ts = tempState(t, 'commit-third');
    const { v1, v2, v3 } = chain();
    store('commitPlan')(ts.paths, 'full-body-3x', clone(v1));
    store('commitPlan')(ts.paths, 'full-body-3x', clone(v2));
    const v1Bytes = ts.readText(ts.historyFile('full-body-3x', 1));
    const v2Bytes = ts.readText(ts.planFile('full-body-3x'));
    assert.equal(store('commitPlan')(ts.paths, 'full-body-3x', clone(v3)).version, 3);
    assert.equal(ts.readText(ts.historyFile('full-body-3x', 1)), v1Bytes);
    assert.equal(ts.readText(ts.historyFile('full-body-3x', 2)), v2Bytes);
    assert.deepEqual(fs.readdirSync(path.join(ts.planDir('full-body-3x'), 'history')).sort(), ['v0001.json', 'v0002.json']);
    assertWrittenAsJson(ts.readText(ts.planFile('full-body-3x')), v3);
  });

  test('deletes the journal of the apply it ends', (t) => {
    const ts = tempState(t, 'commit-journal');
    const { v1, v2 } = chain();
    store('commitPlan')(ts.paths, 'full-body-3x', clone(v1));
    const journal = writeJsonFile(path.join(ts.planDir('full-body-3x'), 'journal.json'), {
      schema: 'journal/1',
      runId: 'run-0002',
      fromVersion: 1,
      toVersion: 2,
      staged: clone(v2),
      entries: [],
    });
    store('commitPlan')(ts.paths, 'full-body-3x', clone(v2));
    assert.ok(!ts.exists(journal), 'journal.json is deleted');
  });

  test('keeps the last 20 run folders and deletes older ones', (t) => {
    const ts = tempState(t, 'commit-runs');
    const { v1, v2 } = chain();
    store('commitPlan')(ts.paths, 'full-body-3x', clone(v1));
    const runs = path.join(ts.planDir('full-body-3x'), 'runs');
    for (let n = 1; n <= 25; n += 1) {
      writeJsonFile(path.join(runs, `run-${String(n).padStart(4, '0')}`, 'preview.json'), { runId: n });
    }
    const next = clone(v2);
    next.runtime.runCounter = 25;
    store('commitPlan')(ts.paths, 'full-body-3x', next);
    const kept = fs.readdirSync(runs).sort();
    assert.deepEqual(kept, Array.from({ length: 20 }, (_, i) => `run-${String(i + 6).padStart(4, '0')}`));
  });

  test('keeps the run folder named by opts.runId when it prunes, even the oldest (4.14 commitPlan)', (t) => {
    const ts = tempState(t, 'commit-runs-kept');
    const { v1, v2 } = chain();
    store('commitPlan')(ts.paths, 'full-body-3x', clone(v1));
    const runs = path.join(ts.planDir('full-body-3x'), 'runs');
    for (let n = 1; n <= 25; n += 1) {
      writeJsonFile(path.join(runs, `run-${String(n).padStart(4, '0')}`, 'preview.json'), { runId: n });
    }
    const next = clone(v2);
    next.runtime.runCounter = 25;
    store('commitPlan')(ts.paths, 'full-body-3x', next, { runId: 'run-0001' });
    const kept = fs.readdirSync(runs).sort();
    assert.ok(kept.includes('run-0001'), `the named run is kept: ${kept.join(', ')}`);
    for (let n = 6; n <= 25; n += 1) assert.ok(kept.includes(`run-${String(n).padStart(4, '0')}`), `run ${n}, one of the last 20, is kept`);
    for (let n = 2; n <= 5; n += 1) assert.ok(!kept.includes(`run-${String(n).padStart(4, '0')}`), `run ${n} is pruned`);
  });

  test('rewrites plan.md, the readable twin (UTF-8, LF), naming the plan', (t) => {
    const ts = tempState(t, 'commit-md');
    const { v1, v2 } = chain();
    store('commitPlan')(ts.paths, 'full-body-3x', clone(v1));
    const mdFile = path.join(ts.planDir('full-body-3x'), 'plan.md');
    assert.ok(ts.exists(mdFile), 'plan.md is written at the first commit');
    const first = ts.readText(mdFile);
    store('commitPlan')(ts.paths, 'full-body-3x', clone(v2));
    const second = ts.readText(mdFile);
    for (const text of [first, second]) {
      assert.ok(text.includes('Full Body 3x'), 'the plan name');
      assert.ok(!text.includes('\r'), 'LF line endings');
      assert.notEqual(text.charCodeAt(0), 0xfeff, 'no byte-order mark');
    }
  });

  test('leaves no lock file behind', (t) => {
    const ts = tempState(t, 'commit-lock');
    const { v1, v2 } = chain();
    store('commitPlan')(ts.paths, 'full-body-3x', clone(v1));
    store('commitPlan')(ts.paths, 'full-body-3x', clone(v2));
    assert.ok(!ts.exists(path.join(ts.planDir('full-body-3x'), '.lock')));
  });

  test('refuses a version whose prescription change no changelog item explains (SILENT_CHANGE, nothing written)', (t) => {
    const ts = tempState(t, 'commit-silent');
    const { v1, v2 } = chain();
    store('commitPlan')(ts.paths, 'full-body-3x', clone(v1));
    const before = ts.planHashes('full-body-3x');
    const unexplained = clone(v2);
    unexplained.changelog = [];
    assert.throws(() => store('commitPlan')(ts.paths, 'full-body-3x', unexplained), engineError('SILENT_CHANGE', 70));
    assert.deepEqual(ts.planHashes('full-body-3x'), before);
  });

  test('a committed version reads back through readPlan', (t) => {
    const ts = tempState(t, 'commit-read');
    const { v1, v2 } = chain();
    store('commitPlan')(ts.paths, 'full-body-3x', clone(v1));
    store('commitPlan')(ts.paths, 'full-body-3x', clone(v2));
    assert.deepEqual(store('readPlan')(ts.paths, 'full-body-3x'), v2);
  });

  test('opts.phrasebook becomes the plan\'s phrasebook.json, null removes it, and without it the file is left alone (REG-01)', (t) => {
    const ts = tempState(t, 'commit-phrasebook');
    const { v1, v2, v3 } = chain();
    const file = path.join(ts.planDir('full-body-3x'), 'phrasebook.json');
    const german = { schema: 'phrasebook/1', lang: 'de', phrases: { 'routine.disclaimer': 'Allgemeine Hinweise, keine medizinische Beratung.' } };
    store('commitPlan')(ts.paths, 'full-body-3x', clone(v1), { phrasebook: german });
    assertWrittenAsJson(ts.readText(file), german);
    store('commitPlan')(ts.paths, 'full-body-3x', clone(v2));
    assert.deepEqual(JSON.parse(ts.readText(file)), german, 'a commit without opts.phrasebook leaves the plan\'s as it is');
    store('commitPlan')(ts.paths, 'full-body-3x', clone(v3), { phrasebook: null });
    assert.equal(fs.existsSync(file), false, 'a version without a phrasebook leaves the plan none');
  });

  test('a refused commit installs no phrasebook', (t) => {
    const ts = tempState(t, 'commit-phrasebook-refused');
    const { v2 } = chain();
    assert.throws(() => store('commitPlan')(ts.paths, 'full-body-3x', clone(v2), { phrasebook: { schema: 'phrasebook/1', lang: 'de', phrases: {} } }), engineError('INTERNAL', 70));
    assert.equal(fs.existsSync(path.join(ts.planDir('full-body-3x'), 'phrasebook.json')), false);
  });
});
