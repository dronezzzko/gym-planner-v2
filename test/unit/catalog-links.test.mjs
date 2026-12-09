// Unit tests for loadLinks and saveLinks of engine/catalog/ (DESIGN.md 3 "Git-ignored runtime state", 4.5;
// taxonomy-and-mapping.md 4.3; PLATFORM-FACTS H-EX-5). The links file is user data at `plans/exercise-links.json`,
// kept apart from `.cache/` so clearing the cache keeps the user's confirmations. Every test runs in its own temporary
// state folder (test/helpers/temp-state.mjs); nothing reads or writes the repository's real `plans/`.
//
// Reading: a state with no links file yet loads as empty `entries`, `aliases` and `overrides` maps (the `Links` type
// of [TAX 4.3]), and a map missing from the file loads empty; other top-level fields, if the implementation adds any,
// are not checked. A hand-edited file may carry a byte-order mark and CRLF line ends (Windows, DESIGN.md 2 "Files
// read"); files written are UTF-8 without a byte-order mark, with LF line ends (DESIGN.md 2 "Files written").
//
// Errors: the file is user data, so a file loadLinks cannot use is reported, never replaced or repaired. Text that is
// not JSON is INPUT_INVALID_JSON (DESIGN.md 4.1 readJson); a file that is not [TAX 4.3]'s three maps (entry id ->
// template id, template id -> entry id, template id -> anatomy object, every id a non-empty string) is INPUT_INVALID,
// the code DESIGN.md 4.11 uses for malformed input; both are input errors, exit 2 (DESIGN.md 5.1), and name the file
// so the user can fix it. saveLinks refuses links of that kind with a TypeError and writes nothing, so it never leaves
// a file that every later loadLinks would refuse.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, rmSync } from 'node:fs';
import path from 'node:path';

import { makeTempState } from '../helpers/temp-state.mjs';
import { statePaths } from '../../engine/util/fsx.mjs';
import { EngineError } from '../../engine/util/errors.mjs';

const CATALOG_MODULES = ['links', 'sync', 'resolve', 'search'];

async function catalogExport(name, first) {
  const problems = [];
  for (const file of [first, ...CATALOG_MODULES.filter((m) => m !== first)]) {
    try {
      const mod = await import(`../../engine/catalog/${file}.mjs`);
      if (typeof mod[name] === 'function') return mod[name];
      problems.push(`${file}.mjs does not export ${name}`);
    } catch (error) {
      problems.push(`${file}.mjs: ${error.message}`);
    }
  }
  throw new Error(`no engine/catalog module exports ${name}: ${problems.join('; ')}`);
}

const loadLinks = await catalogExport('loadLinks', 'links');
const saveLinks = await catalogExport('saveLinks', 'links');

const LINKS_FILE = 'plans/exercise-links.json';

const SAMPLE = Object.freeze({
  entries: { reverse_nordic: 'c0ffee00-11c5-4000-8000-000000000001', adductor_side_plank: 'c0ffee00-11c5-4000-8000-000000000002' },
  aliases: { 'c0ffee00-11c5-4000-8000-000000000003': 'bench_press_barbell', F2FCE72D: 'box_squat_barbell' },
  overrides: {
    'c0ffee00-11c5-4000-8000-000000000004': {
      primary: ['side_delts'], secondary: [], pattern: 'shoulder_abduction', confirmedAt: '2026-11-21',
    },
  },
});

function withState(t) {
  const state = makeTempState({ label: 'catalog-links' });
  t.after(() => state.cleanup());
  return { state, paths: statePaths(state.env) };
}

function threeMaps(links) {
  return { entries: links?.entries, aliases: links?.aliases, overrides: links?.overrides };
}

describe('loadLinks and saveLinks: the per-user links file (taxonomy-and-mapping.md 4.3)', () => {
  test('a state without a links file loads empty entries, aliases and overrides', (t) => {
    const { paths } = withState(t);
    assert.deepEqual(threeMaps(loadLinks(paths)), { entries: {}, aliases: {}, overrides: {} });
  });

  test('saveLinks writes plans/exercise-links.json, and loadLinks reads back the same links', (t) => {
    const { state, paths } = withState(t);
    saveLinks(paths, structuredClone(SAMPLE));
    assert.ok(state.exists(LINKS_FILE), `${LINKS_FILE} exists`);
    assert.deepEqual(threeMaps(loadLinks(paths)), threeMaps(SAMPLE));
  });

  test('the file is UTF-8 JSON holding the three maps', (t) => {
    const { paths } = withState(t);
    saveLinks(paths, structuredClone(SAMPLE));
    const parsed = JSON.parse(readFileSync(path.join(paths.plans, 'exercise-links.json'), 'utf8'));
    assert.deepEqual(threeMaps(parsed), threeMaps(SAMPLE));
  });

  test('links are user data: deleting .cache keeps them', (t) => {
    const { paths } = withState(t);
    saveLinks(paths, structuredClone(SAMPLE));
    rmSync(paths.cache, { recursive: true, force: true });
    assert.deepEqual(threeMaps(loadLinks(paths)), threeMaps(SAMPLE));
  });

  test('a second save replaces the first; nothing of the first survives', (t) => {
    const { paths } = withState(t);
    saveLinks(paths, structuredClone(SAMPLE));
    const next = { entries: { wall_slide: 'c0ffee00-11c5-4000-8000-000000000009' }, aliases: {}, overrides: {} };
    saveLinks(paths, structuredClone(next));
    assert.deepEqual(threeMaps(loadLinks(paths)), next);
  });

  test('saving creates the plans folder of a fresh state and writes no other file (atomic replace, no leftovers)', (t) => {
    const { state, paths } = withState(t);
    assert.deepEqual(state.listFiles(), []);
    saveLinks(paths, structuredClone(SAMPLE));
    assert.deepEqual(state.listFiles(), [LINKS_FILE]);
    saveLinks(paths, structuredClone(SAMPLE));
    assert.deepEqual(state.listFiles(), [LINKS_FILE]);
  });

  test('saveLinks leaves the links object it was given unchanged', (t) => {
    const { paths } = withState(t);
    const links = structuredClone(SAMPLE);
    saveLinks(paths, links);
    assert.deepEqual(links, structuredClone(SAMPLE));
  });

  test('template ids are opaque: one character, non-hex and UUID ids round-trip unchanged (H-EX-5)', (t) => {
    const { paths } = withState(t);
    const links = {
      entries: { odd_entry: 'Z', uuid_entry: 'c0ffee00-11c5-4000-8000-00000000000a' },
      aliases: { '32HKJ34K': 'walking_lunge' },
      overrides: {
        'c0ffee00-11c5-4000-8000-00000000000b': { primary: ['abs'], secondary: ['erectors'], pattern: 'trunk_bracing', confirmedAt: '2026-11-22' },
      },
    };
    saveLinks(paths, structuredClone(links));
    assert.deepEqual(threeMaps(loadLinks(paths)), threeMaps(links));
  });

  test('a file holding only "aliases" loads with empty entries and overrides; an empty object loads as empty links', (t) => {
    const { state, paths } = withState(t);
    state.writeFile(LINKS_FILE, { aliases: { F2FCE72D: 'box_squat_barbell' } });
    assert.deepEqual(threeMaps(loadLinks(paths)), { entries: {}, aliases: { F2FCE72D: 'box_squat_barbell' }, overrides: {} });
    state.writeFile(LINKS_FILE, {});
    assert.deepEqual(threeMaps(loadLinks(paths)), { entries: {}, aliases: {}, overrides: {} });
  });

  test('a hand-edited file with a byte-order mark and CRLF line ends (Windows) loads; saving it back writes no BOM and no CR', (t) => {
    const { state, paths } = withState(t);
    const windowsText = `﻿${JSON.stringify(SAMPLE, null, 2).replace(/\n/g, '\r\n')}\r\n`;
    state.writeFile(LINKS_FILE, windowsText);
    const before = state.fileHashes();
    const links = loadLinks(paths);
    assert.deepEqual(threeMaps(links), threeMaps(SAMPLE));
    assert.deepEqual(state.fileHashes(), before, 'loading never rewrites the file');
    saveLinks(paths, links);
    const bytes = readFileSync(path.join(paths.plans, 'exercise-links.json'));
    assert.notDeepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf], 'no byte-order mark');
    assert.equal(bytes.includes(0x0d), false, 'no CR');
    assert.equal(bytes.at(-1), 0x0a, 'a trailing newline');
    assert.deepEqual(threeMaps(loadLinks(paths)), threeMaps(SAMPLE));
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Error paths. Every invalid file is written by hand into a fresh state; the state's file hashes before and after
// show that nothing was replaced, repaired or added.

const ENTRY_TEMPLATE = 'c0ffee00-11c5-4000-8000-000000000001';
const OVERRIDE_TEMPLATE = 'c0ffee00-11c5-4000-8000-000000000004';
const ANATOMY = '{"primary": ["side_delts"], "secondary": [], "pattern": "shoulder_abduction", "confirmedAt": "2026-11-21"}';

const INVALID_SHAPES = [
  ['a top level that is a list', '[]'],
  ['a top level that is a string', '"reverse_nordic"'],
  ['a top level that is null', 'null'],
  ['"entries" that is a list', '{"entries": [], "aliases": {}, "overrides": {}}'],
  ['"aliases" that is a string', '{"entries": {}, "aliases": "F2FCE72D", "overrides": {}}'],
  ['"overrides" that is a number', '{"entries": {}, "aliases": {}, "overrides": 3}'],
  ['an empty entry id in "entries"', `{"entries": {"": "${ENTRY_TEMPLATE}"}}`],
  ['an empty template id in "aliases"', '{"aliases": {"": "box_squat_barbell"}}'],
  ['an empty template id in "overrides"', `{"overrides": {"": ${ANATOMY}}}`],
  ['an entry whose template id is a number', '{"entries": {"reverse_nordic": 42}}'],
  ['an entry whose template id is empty', '{"entries": {"reverse_nordic": ""}}'],
  ['an alias whose entry id is null', '{"aliases": {"F2FCE72D": null}}'],
  ['an alias whose entry id is empty', '{"aliases": {"F2FCE72D": ""}}'],
  ['an override that is a string', `{"overrides": {"${OVERRIDE_TEMPLATE}": "side_delts"}}`],
  ['an override that is a list', `{"overrides": {"${OVERRIDE_TEMPLATE}": ["side_delts"]}}`],
];

const NOT_JSON = [
  ['text that is not JSON', 'not json'],
  ['a file cut off part-way', `{"entries": {"reverse_nordic": "${ENTRY_TEMPLATE}",`],
];

function expectInputError(code) {
  return (error) => {
    assert.ok(error instanceof EngineError, `an EngineError, got ${error?.name}: ${error?.message}`);
    assert.equal(error.code, code);
    assert.equal(error.exit, 2);
    assert.match(error.message, /exercise-links\.json/, 'the message names the file');
    return true;
  };
}

describe('loadLinks: a links file it cannot use is reported and left as it is (user data)', () => {
  for (const [label, text] of INVALID_SHAPES) {
    test(`INPUT_INVALID, exit 2: ${label}`, (t) => {
      const { state, paths } = withState(t);
      state.writeFile(LINKS_FILE, `${text}\n`);
      const before = state.fileHashes();
      assert.throws(() => loadLinks(paths), expectInputError('INPUT_INVALID'));
      assert.deepEqual(state.fileHashes(), before, 'the file is neither replaced nor repaired, and no file is added');
    });
  }

  for (const [label, text] of NOT_JSON) {
    test(`INPUT_INVALID_JSON, exit 2: ${label}`, (t) => {
      const { state, paths } = withState(t);
      state.writeFile(LINKS_FILE, text);
      const before = state.fileHashes();
      assert.throws(() => loadLinks(paths), expectInputError('INPUT_INVALID_JSON'));
      assert.deepEqual(state.fileHashes(), before, 'the file is neither replaced nor repaired, and no file is added');
    });
  }
});

const INVALID_LINKS = [
  ['null', null],
  ['a list', []],
  ['"entries" that is a list', { entries: [], aliases: {}, overrides: {} }],
  ['an empty entry id', { entries: { '': ENTRY_TEMPLATE }, aliases: {}, overrides: {} }],
  ['an entry whose template id is empty', { entries: { reverse_nordic: '' }, aliases: {}, overrides: {} }],
  ['an alias whose entry id is a number', { entries: {}, aliases: { F2FCE72D: 5 }, overrides: {} }],
  ['an override that is a string', { entries: {}, aliases: {}, overrides: { [OVERRIDE_TEMPLATE]: 'side_delts' } }],
];

describe('saveLinks: links that loadLinks would refuse are never written', () => {
  test('a TypeError for each, and a fresh state stays without any file', (t) => {
    const { state, paths } = withState(t);
    for (const [label, links] of INVALID_LINKS) {
      assert.throws(() => saveLinks(paths, links), TypeError, label);
    }
    assert.deepEqual(state.listFiles(), []);
  });

  test('a TypeError for each, and an existing links file stays byte for byte', (t) => {
    const { state, paths } = withState(t);
    saveLinks(paths, structuredClone(SAMPLE));
    const before = state.fileHashes();
    for (const [label, links] of INVALID_LINKS) {
      assert.throws(() => saveLinks(paths, links), TypeError, label);
    }
    assert.deepEqual(state.fileHashes(), before);
    assert.deepEqual(threeMaps(loadLinks(paths)), threeMaps(SAMPLE));
  });
});
