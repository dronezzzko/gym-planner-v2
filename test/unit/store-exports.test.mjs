// The public interface of package S4-15 (DESIGN.md 4.14 and 4.17, 14.2): the twenty-four exports of engine/store/
// across plan-store.mjs, versions.mjs, writeplan.mjs, journal.mjs, apply.mjs, rollback.mjs and markdown.mjs (4.14's
// table, `withholdDecisions`, `desiredRoutine`, `slotSets`, `retiredRoutine`, `stageRun` and `loadRun` included), and
// the three of engine/guard/token.mjs (`previewToken`, `verifyRun`, and `tokenInputOf`, which 4.17 names as the
// function that gives the token's inputs from preview.json). The design does not say which store module holds which
// export, so this file requires only that each is a function somewhere in the package and that a name exported by two
// modules is one function (a re-export), never two implementations that could disagree.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import {
  STORE_EXPORTS,
  STORE_MODULES,
  TOKEN_EXPORTS,
  providersOf,
  storeImportErrors,
  storeModules,
  tokenImportError,
  tokenModule,
} from './store-harness.test.mjs';

describe('engine/store exports (DESIGN.md 4.14)', () => {
  test('all seven modules of S4-15 import without error', () => {
    const failed = Object.entries(storeImportErrors).map(([file, error]) => `${file}.mjs: ${error.message}`);
    assert.deepEqual(failed, []);
    assert.deepEqual(Object.keys(storeModules).sort(), [...STORE_MODULES].sort());
  });

  for (const name of STORE_EXPORTS) {
    test(`${name} is exported as a function`, () => {
      const found = providersOf(name);
      assert.ok(found.length > 0, `no module of engine/store/ exports ${name}`);
      for (const { file, value } of found) assert.equal(typeof value, 'function', `${file}.mjs ${name}`);
      const distinct = new Set(found.map((entry) => entry.value));
      assert.equal(distinct.size, 1, `${name} has ${distinct.size} implementations: ${found.map((f) => f.file).join(', ')}`);
    });
  }
});

describe('engine/guard/token.mjs exports (DESIGN.md 4.17)', () => {
  test('the module imports without error', () => {
    assert.equal(tokenImportError, null, tokenImportError?.message);
    assert.ok(tokenModule !== null);
  });

  for (const name of TOKEN_EXPORTS) {
    test(`${name} is exported as a function`, () => {
      assert.ok(tokenModule !== null, 'engine/guard/token.mjs did not import');
      assert.equal(typeof tokenModule[name], 'function');
    });
  }
});
