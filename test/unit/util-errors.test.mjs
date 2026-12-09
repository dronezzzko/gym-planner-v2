import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as errors from '../../engine/util/errors.mjs';

const { EngineError, fail } = errors;

const DOCUMENTED_EXITS = new Set([1, 2, 3, 4, 5, 6, 70]);

const EXIT_TABLE = {
  2: [
    'USAGE',
    'INPUT_NOT_FOUND',
    'INPUT_INVALID_JSON',
    'INPUT_SCHEMA',
    'INPUT_OUTSIDE_PLANS',
    'PLAN_NOT_FOUND',
    'RUN_NOT_FOUND',
    'PLAN_NAME_PERSONAL',
    'PLAN_IN_HEVY',
    'CUSTOM_SESSIONS_EXCEED_DAYS',
    'CONSERVATIVE_MISMATCH',
  ],
  3: [
    'NODE_TOO_OLD',
    'RULES_INVALID',
    'DB_INVALID',
    'TAXONOMY_INVALID',
    'PLAN_HASH_MISMATCH',
    'CACHE_CORRUPT',
    'PLAN_LOCKED',
    'BASE_URL_REFUSED',
  ],
  4: [
    'HEVY_NO_KEY',
    'HEVY_KEY_INVALID',
    'HEVY_NOT_PRO',
    'HEVY_ROUTINE_LIMIT',
    'HEVY_CUSTOM_EXERCISE_LIMIT',
    'HEVY_FORBIDDEN',
    'HEVY_ROUTINE_NOT_FOUND',
    'HEVY_NOT_FOUND',
    'HEVY_ENDPOINT_CHANGED',
    'HEVY_REQUEST_REJECTED',
    'HEVY_RATE_LIMITED',
    'HEVY_SERVER_ERROR',
    'HEVY_UNREACHABLE',
  ],
  5: [
    'TOKEN_MISMATCH',
    'RUN_STALE',
    'RUN_SUPERSEDED',
    'QUESTIONS_OPEN',
    'VALIDATION_STAMP_MISSING',
    'WRITE_GUARD',
    'KEY_FILE_EXISTS',
    'JOURNAL_OPEN',
    'JOURNAL_NOT_DISCARDABLE',
  ],
  6: ['PARTIAL_APPLY', 'WRITE_BUDGET_WAIT'],
  70: ['INTERNAL', 'GENERATOR_SELF_CHECK', 'SILENT_CHANGE'],
};

const PREVIEW_CHECK_EXIT = 1;
const APPLY_RECHECK_EXIT = 5;
const INTERNAL_EXIT = 70;

const CODES_THE_TABLE_DOES_NOT_KNOW = [
  'NOT_A_DOCUMENTED_CODE',
  'usage',
  'toString',
  'constructor',
  '__proto__',
  'hasOwnProperty',
  'valueOf',
];

const EXPECTED_FAILURES_OUTSIDE_THE_TABLE = [
  { code: 'KEY_INBOX_MISSING', exits: [2], why: 'the input file of key-store is missing (4.2, 5.2), as INPUT_NOT_FOUND' },
  { code: 'KEY_IMPLAUSIBLE', exits: [2], why: 'the text in the key inbox is not a plausible key (4.2): bad input' },
  { code: 'ASOF_MISSING', exits: [2], why: 'the asOf input is missing (4.6)' },
  { code: 'INVALID_PRESCRIPTION', exits: [2], why: 'an input prescription has start > end or start < 1 (4.6)' },
  { code: 'INPUT_INVALID', exits: [2], why: 'invalid input refused before any work (4.11), as the other INPUT_ codes' },
  { code: 'PLAN_NAME_CLASH', exits: [2], why: 'a plan-name refusal (4.14, 8.15), as PLAN_IN_HEVY and PLAN_NAME_PERSONAL' },
  { code: 'PHRASE_PERSONAL', exits: [2], why: 'a phrasebook refusal by the personal-text check (10.7), as PLAN_NAME_PERSONAL' },
  { code: 'RULES_VERSION_UNSUPPORTED', exits: [3], why: 'a rules-file refusal by the loader (4.8), as RULES_INVALID' },
  { code: 'PLAN_VERSION_MISSING', exits: [3], why: 'stored plan data is gone (4.13), as PLAN_HASH_MISMATCH' },
  { code: 'TEST_MODE_REAL_HOST', exits: [3], why: 'the environment guard that pairs with BASE_URL_REFUSED (7.5)' },
  { code: 'STATE_DIR_INVALID', exits: [3], why: 'an unusable GYM_PLANNER_STATE_DIR is an environment error' },
  { code: 'ENDPOINT_NOT_ALLOWED', exits: [5], why: 'refused by the client guard before any request (7.1), as WRITE_GUARD' },
  { code: 'GRID_INVALID', exits: [2, 3], why: 'a grid from the interview answers (input) or the rules file (data) (4.7)' },
  { code: 'CATALOG_EMPTY', exits: [3, 4], why: 'the synced template list has no built-ins (4.5): bad data or a Hevy access problem' },
  { code: 'READ_BUDGET_WAIT', exits: [4, 6], why: 'a wait before a read, with nothing written (7.3)' },
];

const BUG_CODES_OUTSIDE_THE_TABLE = ['NON_FINITE_NUMBER'];

const BUG_CODES = new Set([...EXIT_TABLE[70], ...BUG_CODES_OUTSIDE_THE_TABLE]);

const DOCUMENTED_CODES = [
  ...Object.values(EXIT_TABLE).flat(),
  'VALIDATION_FAILED',
  ...EXPECTED_FAILURES_OUTSIDE_THE_TABLE.map(({ code }) => code),
  ...BUG_CODES_OUTSIDE_THE_TABLE,
];

function caught(fn) {
  try {
    fn();
  } catch (err) {
    return err;
  }
  assert.fail('expected the call to throw');
}

describe('EngineError', () => {
  test('is a class that extends Error', () => {
    assert.equal(typeof EngineError, 'function');
    assert.ok(EngineError.prototype instanceof Error);
  });

  test('built directly, carries the code, the message, the details and the exit of the section 5.1 table', () => {
    const err = new EngineError('PLAN_LOCKED', 'Another engine command is working on this plan right now.', {
      clearsInSec: 540,
    });
    assert.ok(err instanceof Error);
    assert.equal(err.code, 'PLAN_LOCKED');
    assert.equal(err.message, 'Another engine command is working on this plan right now.');
    assert.deepEqual(err.details, { clearsInSec: 540 });
    assert.equal(err.exit, 3);
  });

  test('built directly without details, has details null (T? is T | null)', () => {
    const err = new EngineError('USAGE', 'Unknown flag --colour for plan-generate.');
    assert.equal(err.details, null);
    assert.equal(err.exit, 2);
  });

  test('is named EngineError, whether built directly or thrown by fail', () => {
    assert.equal(new EngineError('USAGE', 'm').name, 'EngineError');
    assert.equal(caught(() => fail('USAGE', 'm')).name, 'EngineError');
    assert.equal(caught(() => fail('NOT_A_DOCUMENTED_CODE', 'm')).name, 'EngineError');
  });

  test('always has a plain-language message, even when built with an empty or missing one', () => {
    const errs = [
      new EngineError('PLAN_NOT_FOUND', ''),
      new EngineError('PLAN_NOT_FOUND'),
      caught(() => fail('PLAN_NOT_FOUND', '')),
    ];
    for (const err of errs) {
      assert.equal(typeof err.message, 'string');
      assert.ok(err.message.trim().length > 0, 'the message is empty');
      assert.equal(err.code, 'PLAN_NOT_FOUND');
    }
  });
});

describe('fail', () => {
  test('throws an EngineError carrying the code, the message and the exit', () => {
    const err = caught(() => fail('USAGE', 'Unknown flag --colour for plan-generate.'));
    assert.ok(err instanceof EngineError);
    assert.ok(err instanceof Error);
    assert.equal(err.code, 'USAGE');
    assert.equal(err.message, 'Unknown flag --colour for plan-generate.');
    assert.equal(err.exit, 2);
    assert.equal(typeof err.exit, 'number');
  });

  test('never returns', () => {
    let reachedTheLineAfter = false;
    assert.throws(() => {
      fail('INTERNAL', 'unreachable');
      reachedTheLineAfter = true;
    });
    assert.equal(reachedTheLineAfter, false);
  });

  test('passes details through unchanged', () => {
    const details = { path: 'plans/_inbox/profile.json', errors: [{ at: '/sessions/0', why: 'required' }], count: 2 };
    const err = caught(() => fail('INPUT_SCHEMA', 'The profile does not match its schema.', details));
    assert.deepEqual(err.details, { path: 'plans/_inbox/profile.json', errors: [{ at: '/sessions/0', why: 'required' }], count: 2 });
  });

  test('sets details to null when none are given (T? is T | null)', () => {
    const err = caught(() => fail('PLAN_NOT_FOUND', 'There is no plan with that id.'));
    assert.equal(err.details, null);
  });

  test('keeps the message verbatim, punctuation and non-ASCII included', () => {
    const message = 'Hevy rejected the request and saved nothing: "Ung\u00FCltiger Wert" (400).';
    const err = caught(() => fail('HEVY_REQUEST_REJECTED', message, { status: 400 }));
    assert.equal(err.message, message);
  });

  for (const [exit, codes] of Object.entries(EXIT_TABLE)) {
    test(`takes exit ${exit} from the section 5.1 table for ${codes.length} codes`, () => {
      for (const code of codes) {
        const err = caught(() => fail(code, `message for ${code}`));
        assert.ok(err instanceof EngineError, `${code} did not throw an EngineError`);
        assert.equal(err.code, code);
        assert.equal(err.exit, Number(exit), `${code} should exit ${exit}, got ${err.exit}`);
      }
    });
  }

  test('gives VALIDATION_FAILED exit 1 by default, the plan-preview check of section 5.1', () => {
    const err = caught(() => fail('VALIDATION_FAILED', 'The plan fails validation.'));
    assert.ok(err instanceof EngineError, 'VALIDATION_FAILED did not throw an EngineError');
    assert.equal(err.code, 'VALIDATION_FAILED');
    assert.equal(err.exit, PREVIEW_CHECK_EXIT);
    for (const none of [undefined, null]) {
      assert.equal(caught(() => fail('VALIDATION_FAILED', 'm', null, none)).exit, PREVIEW_CHECK_EXIT, `override ${none}`);
    }
  });

  test('gives VALIDATION_FAILED exit 5 when the apply-time re-check passes that exit (section 5.1)', () => {
    const err = caught(() =>
      fail('VALIDATION_FAILED', 'The plan no longer passes validation; nothing was written.', { findings: 2 }, APPLY_RECHECK_EXIT),
    );
    assert.ok(err instanceof EngineError, 'VALIDATION_FAILED did not throw an EngineError');
    assert.equal(err.code, 'VALIDATION_FAILED');
    assert.equal(err.exit, APPLY_RECHECK_EXIT);
    assert.deepEqual(err.details, { findings: 2 });
    const direct = new EngineError('VALIDATION_FAILED', 'm', null, APPLY_RECHECK_EXIT);
    assert.equal(direct.exit, APPLY_RECHECK_EXIT);
    assert.equal(direct.details, null);
  });

  test('never takes an exit override outside 1|2|3|4|5|6|70, and keeps the code', () => {
    for (const exit of [7, 0, -1, 1.5, 71, 255, Number.NaN, Number.POSITIVE_INFINITY]) {
      const err = caught(() => fail('VALIDATION_FAILED', 'm', null, exit));
      assert.ok(err instanceof EngineError, `override ${exit} did not throw an EngineError`);
      assert.equal(err.code, 'VALIDATION_FAILED');
      assert.equal(typeof err.exit, 'number');
      assert.ok(DOCUMENTED_EXITS.has(err.exit), `override ${exit} gave exit ${err.exit}`);
    }
  });

  test('gives each expected failure a section 4 module documents outside the 5.1 table the exit of its 5.1 category', () => {
    for (const { code, exits, why } of EXPECTED_FAILURES_OUTSIDE_THE_TABLE) {
      const err = caught(() => fail(code, `message for ${code}`));
      assert.ok(err instanceof EngineError, `${code} did not throw an EngineError`);
      assert.equal(err.code, code);
      assert.ok(exits.includes(err.exit), `${code} has exit ${err.exit}, expected ${exits.join(' or ')}: ${why}`);
    }
  });

  test('gives NON_FINITE_NUMBER the bug exit 70: inputs are checked first, so a non-finite number is one the engine computed', () => {
    const err = caught(() => fail('NON_FINITE_NUMBER', 'A number at $.load is not finite.', { path: '$.load' }));
    assert.ok(err instanceof EngineError, 'NON_FINITE_NUMBER did not throw an EngineError');
    assert.equal(err.code, 'NON_FINITE_NUMBER');
    assert.equal(err.exit, INTERNAL_EXIT);
    assert.deepEqual(err.details, { path: '$.load' });
  });

  test('throws an EngineError with exit 70, the bug exit, for a code the table does not know, and keeps the code', () => {
    for (const code of CODES_THE_TABLE_DOES_NOT_KNOW) {
      const err = caught(() => fail(code, 'something unexpected'));
      assert.ok(err instanceof EngineError, `${code} did not throw an EngineError`);
      assert.equal(err.code, code);
      assert.equal(err.exit, INTERNAL_EXIT, `${code} has exit ${err.exit}`);
    }
  });

  test('gives every documented code a numeric exit from 1|2|3|4|5|6|70, and the bug exit 70 only to the codes for bugs', () => {
    for (const code of DOCUMENTED_CODES) {
      const err = caught(() => fail(code, 'm'));
      assert.equal(typeof err.exit, 'number', `${code}: exit is not a number`);
      assert.ok(DOCUMENTED_EXITS.has(err.exit), `${code}: exit ${err.exit}`);
      const what = BUG_CODES.has(code) ? 'a bug' : 'an expected failure';
      assert.equal(err.exit === INTERNAL_EXIT, BUG_CODES.has(code), `${code} is ${what} but has exit ${err.exit}`);
    }
  });
});

describe('EXIT_CODES and exitCodeFor, the exported code table', () => {
  test('agree with the section 5.1 table for every code in it, VALIDATION_FAILED at its default exit 1', () => {
    for (const [exit, codes] of Object.entries(EXIT_TABLE)) {
      for (const code of codes) {
        assert.equal(errors.EXIT_CODES[code], Number(exit), `EXIT_CODES.${code}`);
        assert.equal(errors.exitCodeFor(code), Number(exit), `exitCodeFor(${code})`);
      }
    }
    assert.equal(errors.EXIT_CODES.VALIDATION_FAILED, PREVIEW_CHECK_EXIT);
    assert.equal(errors.exitCodeFor('VALIDATION_FAILED'), PREVIEW_CHECK_EXIT);
  });

  test('has an entry of its own for every documented code, so none falls back to the exit for unknown codes', () => {
    for (const code of DOCUMENTED_CODES) {
      assert.ok(Object.hasOwn(errors.EXIT_CODES, code), `EXIT_CODES has no entry for ${code}`);
    }
  });

  test('exitCodeFor gives 70 for a code the table does not know, inherited object keys included', () => {
    for (const code of CODES_THE_TABLE_DOES_NOT_KNOW) {
      assert.equal(errors.exitCodeFor(code), INTERNAL_EXIT, `exitCodeFor(${code})`);
    }
  });

  test('every exit in EXIT_CODES is one of 1|2|3|4|5|6|70 and is the exit fail gives that code', () => {
    const entries = Object.entries(errors.EXIT_CODES);
    assert.ok(entries.length > 0, 'EXIT_CODES is empty');
    for (const [code, exit] of entries) {
      assert.ok(DOCUMENTED_EXITS.has(exit), `EXIT_CODES.${code} is ${exit}`);
      assert.equal(caught(() => fail(code, 'm')).exit, exit, code);
    }
  });
});

describe('errors.mjs design rules (section 4 conventions)', () => {
  const PURE_MODULE_RULES = [
    [/\bDate\.now\b|\bDate\s*\(\s*\)|\bperformance\.now\b|\bprocess\.hrtime\b/, 'reads the clock'],
    [/\bMath\.random\b|\brandom(Bytes|UUID|Int)\b/, 'uses randomness'],
    [/\bprocess\.(env|cwd|chdir|argv|platform|exit|stdout|stderr)\b/, 'reads or changes the process environment'],
    [/\bconsole\.\w+/, 'prints'],
    [/\bfetch\s*\(/, 'uses the network'],
    [/['"](node:)?(fs|fs\/promises|child_process|http|https|net|dgram|tls|dns|os|worker_threads)['"]/, 'imports an I/O module'],
    [/['"]\.\/fsx\.mjs['"]/, 'imports the file module'],
  ];

  test('never reads the clock, randomness, the environment, files or the network, and never prints', () => {
    const text = fs.readFileSync(new URL('../../engine/util/errors.mjs', import.meta.url), 'utf8');
    const code = text.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[\s;{}(),])\/\/.*$/gm, '$1');
    for (const [pattern, what] of PURE_MODULE_RULES) {
      assert.doesNotMatch(code, pattern, `errors.mjs ${what}`);
    }
  });
});
