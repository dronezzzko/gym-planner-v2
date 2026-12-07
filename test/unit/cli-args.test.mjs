// Tests for the CLI core (package S4-16T; DESIGN.md 4.1 parseArgs, 4.2, 4.19, 5.1, 5.2, 7.7; D-001, D-002).
// Argument parsing runs in process through main() (4.19), with globalThis.fetch replaced so that no in-process run
// can reach a network; exit codes, the key and the clock run `node engine/cli.mjs` as a child process through
// test/helpers/run-cli.mjs, against the local fake only.
//
// Readings of points the design leaves open:
// - db-validate's failing report (exit 1) may come as `ok: true` with `data.pass: false` or as `ok: false`; both
//   are accepted, the exit code is not.
// - A valid command line for a plan that does not exist may end in any refusal but USAGE, and never in exit 70.

import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { REPO_ROOT, makeTempState } from '../helpers/temp-state.mjs';
import { runCli } from '../helpers/run-cli.mjs';
import { DEFAULT_FAKE_KEY, startFakeHevy } from '../fake-hevy/server.mjs';

const NOW_MS = Date.parse('2026-11-26T12:00:00Z');
const PROFILE = 'plans/_inbox/profile.json';
const PHRASEBOOK = 'plans/_inbox/phrasebook.json';
const ANSWERS = 'plans/_inbox/answers.json';
const EDITS = 'plans/_inbox/edits.json';
const PLAN = 'my-plan';
const RUN = 'run-0001';
const TOKEN = '0123456789abcdef';
const TRACK = 'tr-6A6C31A5-1';
const SYNTHETIC_KEY = 'synthetic-test-key-0000-1111-2222-3333';
const OTHER_KEY = 'synthetic-other-key-4444-5555-6666-7777';
const MARK = 'QX7';
const ASCII_ONLY = /^[\x00-\x7f]*$/;
const SEMVER = /^\d+\.\d+\.\d+$/;
const STACK_LINE = /\n\s+at\s/;

const READ_ONLY = [
  'doctor', 'key-file', 'key-store', 'connect', 'catalog-sync', 'history-sync', 'history-summary', 'taxonomy-terms',
  'exercise-search', 'plan-new', 'plan-generate', 'plan-evaluate', 'shortlist', 'phrases', 'plan-preview',
  'plans-list', 'plan-show', 'versions', 'recalc-sync', 'recalc-preview', 'rollback-preview', 'export', 'db-validate',
];
const SUBCOMMANDS = [...READ_ONLY, 'apply'];
const SENDS_REQUESTS = ['connect', 'catalog-sync', 'history-sync'];

const ACCEPTED = {
  doctor: [[]],
  'key-file': [[]],
  'key-store': [[], ['--replace']],
  connect: [[]],
  'catalog-sync': [[], ['--force']],
  'history-sync': [[], ['--full']],
  'history-summary': [[], ['--as-of', '2026-11-26']],
  'taxonomy-terms': ['tags', 'muscles', 'patterns', 'items', 'focus'].map((kind) => ['--kind', kind]),
  'exercise-search': [
    ['--q', 'bench'],
    ['--q', 'bench', '--pattern', 'push_horizontal', '--muscle', 'chest', '--class', 'barbell'],
    ['--templates', '--q', 'bench'],
  ],
  'plan-new': [
    ['--profile', PROFILE],
    ['--profile', PROFILE, '--on-clash', 'replace'],
    ['--on-clash', 'version', '--profile', PROFILE],
    ['--profile', PROFILE, '--plan', PLAN],
    ['--profile', 'plans\\_inbox\\profile.json'],
  ],
  'plan-generate': [
    ['--plan', PLAN],
    ['--plan', PLAN, '--profile', PROFILE, '--phrasebook', PHRASEBOOK, '--as-of', '2026-11-26'],
  ],
  'plan-evaluate': [['--plan', PLAN, '--edits', EDITS], ['--edits', EDITS, '--plan', PLAN]],
  shortlist: [['--plan', PLAN, '--slot', 'A1'], ['--plan', PLAN, '--slot', 'A1', '--reason', 'pain']],
  phrases: [['--plan', PLAN], ['--plan', PLAN, '--lang', 'de']],
  'plan-preview': [['--plan', PLAN], ['--plan', PLAN, '--local-only'], ['--plan', PLAN, '--folder-clash', 'same-name']],
  'plans-list': [[], ['--page', '2']],
  'plan-show': [['--plan', PLAN], ['--plan', PLAN, '--version', '2', '--handover']],
  versions: [['--plan', PLAN], ['--plan', PLAN, '--all'], ['--plan', PLAN, '--all', '--page', '3']],
  'recalc-sync': [['--plan', PLAN], ['--plan', PLAN, '--as-of', '2026-11-26']],
  'recalc-preview': [
    ['--plan', PLAN, '--run', RUN, '--answers', ANSWERS],
    ['--plan', PLAN, '--run', RUN, '--answers', ANSWERS, '--phrasebook', PHRASEBOOK],
  ],
  'rollback-preview': [
    ['--plan', PLAN, '--to', '1'],
    ...['all', 'structure', 'loads'].map((scope) => ['--plan', PLAN, '--to', '1', '--scope', scope, '--track', TRACK]),
  ],
  apply: [
    ['--plan', PLAN, '--run', RUN, '--token', TOKEN],
    ['--plan', PLAN, '--run', RUN, '--token', TOKEN, '--confirm'],
    ['--plan', PLAN, '--run', RUN, '--token', TOKEN, '--discard'],
  ],
  export: [['--plan', PLAN]],
  'db-validate': [[], ['--checks', 'V1:V3']],
};

const MISSING_REQUIRED = [
  ['taxonomy-terms', [], '--kind'],
  ['exercise-search', ['--pattern', 'push_horizontal'], '--q'],
  ['plan-new', ['--on-clash', 'version'], '--profile'],
  ['plan-generate', ['--profile', PROFILE], '--plan'],
  ['plan-evaluate', ['--plan', PLAN], '--edits'],
  ['plan-evaluate', ['--edits', EDITS], '--plan'],
  ['shortlist', ['--plan', PLAN], '--slot'],
  ['shortlist', ['--slot', 'A1'], '--plan'],
  ['phrases', ['--lang', 'de'], '--plan'],
  ['plan-preview', ['--local-only'], '--plan'],
  ['plan-show', ['--handover'], '--plan'],
  ['versions', ['--all'], '--plan'],
  ['recalc-sync', ['--as-of', '2026-11-26'], '--plan'],
  ['recalc-preview', ['--plan', PLAN, '--answers', ANSWERS], '--run'],
  ['recalc-preview', ['--plan', PLAN, '--run', RUN], '--answers'],
  ['recalc-preview', ['--run', RUN, '--answers', ANSWERS], '--plan'],
  ['rollback-preview', ['--plan', PLAN], '--to'],
  ['rollback-preview', ['--to', '1'], '--plan'],
  ['apply', ['--plan', PLAN, '--run', RUN], '--token'],
  ['apply', ['--plan', PLAN, '--token', TOKEN], '--run'],
  ['apply', ['--run', RUN, '--token', TOKEN, '--confirm'], '--plan'],
  ['export', [], '--plan'],
];

const OUTSIDE_VALUES = [
  ['taxonomy-terms', ['--kind', `${MARK}tags`]],
  ['taxonomy-terms', ['--kind', 'TAGS']],
  ['plan-new', ['--profile', PROFILE, '--on-clash', 'rename']],
  ['plan-preview', ['--plan', PLAN, '--folder-clash', 'rename']],
  ['rollback-preview', ['--plan', PLAN, '--to', '1', '--scope', 'everything']],
  ['versions', ['--plan', PLAN, '--page', '0']],
  ['versions', ['--plan', PLAN, '--page', `${MARK}`]],
  ['plans-list', ['--page', '1.5']],
];

const REFUSED_VALUES = [
  ['a space', `${MARK} secret`],
  ['a semicolon', `${MARK};rm`],
  ['an ampersand', `${MARK}&x`],
  ['a pipe', `${MARK}|x`],
  ['command substitution', `$(${MARK})`],
  ['a backtick', `\`${MARK}\``],
  ['a double quote', `${MARK}"x`],
  ['a single quote', `${MARK}'x`],
  ['a line break', `${MARK}\nx`],
  ['a backslash on a flag that is not a path', `${MARK}\\x`],
  ['a non-ASCII letter', `${MARK}café`],
  ['JSON', `{"${MARK}":1}`],
  ['129 characters', `${MARK}${'q'.repeat(126)}`],
  ['an equals sign', `${MARK}=x`],
  ['a comma', `${MARK},x`],
];

let realFetch;
const fetchCalls = [];
let main;
let MATRIX;

before(async () => {
  realFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    fetchCalls.push(String(input?.url ?? input));
    throw new Error('cli-args.test: an in-process CLI run must not reach any network');
  };
  ({ main } = await import('../../engine/main.mjs'));
  MATRIX = makeTempState({ label: 'cli-args-matrix', setProcessEnv: false });
});

after(() => {
  globalThis.fetch = realFetch;
  MATRIX?.cleanup();
});

function parseOne(stdout) {
  try {
    return JSON.parse(stdout);
  } catch {
    return null;
  }
}

/**
 * main() in this process, the way engine/cli.mjs calls it, with an environment built from scratch: the given
 * temporary state folder (test mode) and only the variables named.
 */
async function inProcess(argv, opts = {}) {
  const state = opts.state ?? MATRIX;
  const chunks = [];
  const savedExitCode = process.exitCode;
  const code = await main([...argv], {
    env: { TZ: 'UTC', GYM_PLANNER_STATE_DIR: state.dir, ...(opts.env ?? {}) },
    cwd: REPO_ROOT,
    stdout: { write: (s) => void chunks.push(String(s)) },
    now: () => NOW_MS,
  });
  process.exitCode = savedExitCode;
  const stdout = chunks.join('');
  return { code, stdout, stderr: '', json: parseOne(stdout), args: [...argv] };
}

function describeRun(run) {
  return `${JSON.stringify(run.args)} -> exit ${run.code}; stdout: ${run.stdout.slice(0, 1500)}; stderr: ${String(run.stderr ?? '').slice(0, 800)}`;
}

/** Section 5.1: exactly one ASCII JSON document on stdout, in the envelope's shape. */
function assertEnvelope(run, command) {
  assert.ok(ASCII_ONLY.test(run.stdout), `stdout is not ASCII-only: ${describeRun(run)}`);
  assert.ok(run.json !== null && typeof run.json === 'object' && !Array.isArray(run.json), `stdout is not one JSON object: ${describeRun(run)}`);
  assert.ok(/^\s*\{[\s\S]*\}\s*$/.test(run.stdout), `stdout holds more than the JSON document: ${describeRun(run)}`);
  const out = run.json;
  assert.equal(typeof out.ok, 'boolean', describeRun(run));
  if (command !== undefined) assert.equal(out.command, command, describeRun(run));
  assert.ok(typeof out.engine === 'string' && SEMVER.test(out.engine), `engine version: ${describeRun(run)}`);
  if (out.ok) {
    assert.equal(run.code, 0, describeRun(run));
    assert.ok(Object.hasOwn(out, 'data'), `no data: ${describeRun(run)}`);
    assert.ok(Array.isArray(out.warnings), `warnings is not a list: ${describeRun(run)}`);
    assert.ok(out.truncated !== null && typeof out.truncated === 'object' && !Array.isArray(out.truncated), `truncated: ${describeRun(run)}`);
    assert.equal(out.error, undefined, describeRun(run));
  } else {
    assert.ok(out.error !== null && typeof out.error === 'object', `no error object: ${describeRun(run)}`);
    assert.ok(typeof out.error.code === 'string' && /^[A-Z][A-Z0-9_]*$/.test(out.error.code), describeRun(run));
    assert.ok(typeof out.error.message === 'string' && out.error.message.trim() !== '', describeRun(run));
    if (out.error.details !== undefined && out.error.details !== null) {
      assert.equal(typeof out.error.details, 'object', describeRun(run));
    }
    assert.ok(!STACK_LINE.test(run.stdout), `a stack trace on stdout: ${describeRun(run)}`);
  }
  return out;
}

function assertOk(run, command) {
  const out = assertEnvelope(run, command);
  assert.equal(out.ok, true, describeRun(run));
  assert.equal(run.code, 0, describeRun(run));
  return out;
}

function assertError(run, command, code, exit) {
  const out = assertEnvelope(run, command);
  assert.equal(out.ok, false, describeRun(run));
  assert.equal(out.error.code, code, describeRun(run));
  assert.equal(run.code, exit, describeRun(run));
  return out;
}

function assertUsage(run, command) {
  return assertError(run, command, 'USAGE', 2);
}

function assertNoText(run, text, what) {
  for (const [stream, value] of [['stdout', run.stdout], ['stderr', String(run.stderr ?? '')]]) {
    assert.ok(!value.includes(text), `${what} appears on ${stream}: ${describeRun(run)}`);
  }
}

function freshState(label) {
  return makeTempState({ label, setProcessEnv: false });
}

describe('argument parsing: every subcommand of section 5.2 accepts its documented flags', () => {
  for (const sub of SUBCOMMANDS) {
    for (const flags of ACCEPTED[sub]) {
      test(`${sub} ${flags.join(' ')}`.trim(), async () => {
        const run = await inProcess([sub, ...flags]);
        const out = assertEnvelope(run, sub);
        if (!out.ok) assert.notEqual(out.error.code, 'USAGE', `a documented command line was refused: ${describeRun(run)}`);
        assert.notEqual(run.code, 70, `a documented command line ended in an internal error: ${describeRun(run)}`);
      });
    }
  }

  test('the accepted-flag table covers every subcommand of section 5.2', () => {
    assert.deepEqual(Object.keys(ACCEPTED).sort(), [...SUBCOMMANDS].sort());
  });
});

describe('argument parsing: the subcommand comes first and is one of section 5.2', () => {
  const cases = [
    ['no arguments at all', []],
    ['a flag before the subcommand', ['--plan', PLAN, 'plan-show']],
    ['a boolean flag before the subcommand', ['--confirm', 'apply', '--plan', PLAN, '--run', RUN, '--token', TOKEN]],
    ['an unknown subcommand', ['bogus-command']],
    ['a subcommand in upper case', ['Doctor']],
    ['a subcommand with an underscore', ['plans_list']],
    ['a path before the subcommand', ['engine/cli.mjs', 'doctor']],
    ['an empty first argument', ['', 'doctor']],
  ];
  for (const [name, argv] of cases) {
    test(`${name} is USAGE (exit 2)`, async () => {
      assertUsage(await inProcess(argv));
    });
  }

  test('a mistyped secret given as the subcommand is not echoed', async () => {
    const typed = `${MARK}-sk-live-9f8e7d6c5b4a39281706f5e4d3c2b1a0`;
    const run = await inProcess([typed]);
    assertUsage(run);
    assertNoText(run, MARK, 'the typed subcommand');
  });
});

describe('argument parsing: flags are lower-case --name tokens of that subcommand', () => {
  const cases = [
    ['a stray positional argument', ['doctor', 'extra']],
    ['a positional argument after a flag value', ['plan-show', '--plan', PLAN, 'extra']],
    ['a flag of another subcommand', ['doctor', '--plan', PLAN]],
    ['--all on plans-list', ['plans-list', '--all']],
    ['an unknown flag', ['key-store', '--force']],
    ['a repeated flag', ['plan-show', '--plan', PLAN, '--plan', 'other-plan']],
    ['a repeated boolean flag', ['key-store', '--replace', '--replace']],
    ['the --name=value form', ['plan-show', `--plan=${PLAN}`]],
    ['a single-dash flag', ['plan-show', '-p', PLAN]],
    ['an upper-case flag', ['plan-show', '--PLAN', PLAN]],
    ['a bare --', ['doctor', '--']],
    ['a value after a boolean flag', ['catalog-sync', '--force', 'yes']],
    ['a value flag at the end without its value', ['plan-show', '--plan']],
    ['--confirm and --discard together', ['apply', '--plan', PLAN, '--run', RUN, '--token', TOKEN, '--confirm', '--discard']],
  ];
  for (const [name, argv] of cases) {
    test(`${name} is USAGE (exit 2)`, async () => {
      assertUsage(await inProcess(argv), argv[0] === '' ? undefined : argv[0]);
    });
  }
});

describe('argument parsing: a missing required flag is USAGE and names the flag', () => {
  for (const [sub, flags, missing] of MISSING_REQUIRED) {
    test(`${sub} without ${missing}`, async () => {
      const run = await inProcess([sub, ...flags]);
      const out = assertUsage(run, sub);
      assert.ok(JSON.stringify(out.error).includes(missing), `the error does not name ${missing}: ${describeRun(run)}`);
    });
  }
});

describe('argument parsing: a value never starts with a dash', () => {
  const cases = [
    ['apply --token --confirm (4.1)', ['apply', '--plan', PLAN, '--run', RUN, '--token', '--confirm']],
    ['a flag name as the value', ['plan-show', '--plan', '--handover']],
    ['a value with one dash', ['plan-show', '--plan', `-${MARK}`]],
    ['a value that is one dash', ['plan-show', '--plan', '-']],
    ['a value that is two dashes', ['plan-show', '--plan', '--']],
    ['a path value with a dash first', ['plan-new', '--profile', `-${MARK}/profile.json`]],
    ['a date value with a dash first', ['history-summary', '--as-of', '-2026-11-26']],
  ];
  for (const [name, argv] of cases) {
    test(`${name} is USAGE (exit 2)`, async () => {
      const run = await inProcess(argv);
      assertUsage(run, argv[0]);
      assertNoText(run, MARK, 'the refused value');
    });
  }
});

describe('argument parsing: values hold only letters, digits and . _ : / - (1 to 128), and are never echoed', () => {
  for (const [name, value] of REFUSED_VALUES) {
    test(`a value with ${name} is USAGE and the message names the flag, not the value`, async () => {
      const run = await inProcess(['plan-show', '--plan', value]);
      const out = assertUsage(run, 'plan-show');
      assert.ok(JSON.stringify(out.error).includes('--plan'), `the error does not name --plan: ${describeRun(run)}`);
      assertNoText(run, MARK, 'the refused value');
    });
  }

  test('an empty value is USAGE', async () => {
    assertUsage(await inProcess(['plan-show', '--plan', '']), 'plan-show');
  });

  test('a value of exactly 128 characters passes the parser', async () => {
    const run = await inProcess(['exercise-search', '--q', 'b'.repeat(128)]);
    const out = assertEnvelope(run, 'exercise-search');
    if (!out.ok) assert.notEqual(out.error.code, 'USAGE', describeRun(run));
  });

  test('free text and JSON are refused on a path flag too', async () => {
    for (const value of [`plans/_inbox/${MARK} profile.json`, `{"${MARK}":true}`, `plans/_inbox/${MARK};x.json`]) {
      const run = await inProcess(['plan-new', '--profile', value]);
      assertUsage(run, 'plan-new');
      assertNoText(run, MARK, 'the refused path');
    }
  });

  test('a path flag accepts a backslash and reads it as a forward slash', async () => {
    const slash = await inProcess(['plan-new', '--profile', 'plans/_inbox/absent.json']);
    const backslash = await inProcess(['plan-new', '--profile', 'plans\\_inbox\\absent.json']);
    assertError(slash, 'plan-new', 'INPUT_NOT_FOUND', 2);
    assertError(backslash, 'plan-new', 'INPUT_NOT_FOUND', 2);
    assert.equal(backslash.stdout, slash.stdout);
  });

  test('db-validate reads its path flags with a backslash as with a forward slash', async () => {
    const flags = (sep) => ['--checks', 'V7', '--catalog', `.cache${sep}hevy${sep}absent.json`, '--library', `.cache${sep}absent.json`];
    const slash = await inProcess(['db-validate', ...flags('/')]);
    const backslash = await inProcess(['db-validate', ...flags('\\')]);
    assertError(slash, 'db-validate', 'INPUT_NOT_FOUND', 2);
    assertError(backslash, 'db-validate', 'INPUT_NOT_FOUND', 2);
    assert.equal(backslash.stdout, slash.stdout);
  });
});

describe('argument parsing: flags with a fixed set of values refuse any other', () => {
  for (const [sub, argv] of OUTSIDE_VALUES) {
    test(`${sub} ${argv.join(' ')}`, async () => {
      const run = await inProcess([sub, ...argv]);
      assertUsage(run, sub);
      assertNoText(run, MARK, 'the refused value');
    });
  }
});

describe('the base URL in test mode (4.19, 4.3): refused before the key and before any request', () => {
  const realHost = ['https://api.hevyapp.com', 'https://API.HevyApp.COM/', 'http://api.hevyapp.com:8080'];
  const refused = [
    'http://example.com:4010',
    'https://127.0.0.1:4010',
    'http://127.0.0.1:4010/v1',
    'http://user:secret@127.0.0.1:4010',
    'http://127.0.0.1:4010/?page=1',
    'http://127.0.0.1:4010/#top',
    'not a url',
  ];
  for (const sub of SENDS_REQUESTS) {
    test(`${sub} without HEVY_BASE_URL is TEST_MODE_REAL_HOST (exit 3), with or without a key`, async () => {
      assertError(await inProcess([sub]), sub, 'TEST_MODE_REAL_HOST', 3);
      const withKey = await inProcess([sub], { env: { HEVY_API_KEY: SYNTHETIC_KEY } });
      assertError(withKey, sub, 'TEST_MODE_REAL_HOST', 3);
      assertNoText(withKey, SYNTHETIC_KEY, 'the key');
    });
    for (const url of realHost) {
      test(`${sub} with the real host spelled ${url} is TEST_MODE_REAL_HOST (exit 3)`, async () => {
        const run = await inProcess([sub], { env: { HEVY_BASE_URL: url, HEVY_API_KEY: SYNTHETIC_KEY } });
        assertError(run, sub, 'TEST_MODE_REAL_HOST', 3);
        assertNoText(run, SYNTHETIC_KEY, 'the key');
      });
    }
    for (const url of refused) {
      test(`${sub} with HEVY_BASE_URL ${url} is BASE_URL_REFUSED (exit 3), also without a key`, async () => {
        const run = await inProcess([sub], { env: { HEVY_BASE_URL: url, HEVY_API_KEY: SYNTHETIC_KEY } });
        assertError(run, sub, 'BASE_URL_REFUSED', 3);
        assertNoText(run, SYNTHETIC_KEY, 'the key');
        assertError(await inProcess([sub], { env: { HEVY_BASE_URL: url } }), sub, 'BASE_URL_REFUSED', 3);
      });
    }
  }

  test('doctor sends no request, so it needs no base URL in test mode', async () => {
    const state = freshState('cli-args-doctor-nourl');
    try {
      assertOk(await inProcess(['doctor'], { state }), 'doctor');
    } finally {
      state.cleanup();
    }
  });

  test('no in-process run reached the network', () => {
    assert.deepEqual(fetchCalls, []);
  });
});

describe('exit codes and the envelope of the real entry point (5.1)', () => {
  let state;
  before(() => {
    state = freshState('cli-args-exit');
  });
  after(() => state?.cleanup());

  test('exit 0: plans-list on an empty state gives ok, data, warnings and truncated', async () => {
    const out = assertOk(await runCli(['plans-list'], { state }), 'plans-list');
    assert.deepEqual(out.data.plans, []);
  });

  test('exit 0: taxonomy-terms prints ASCII-only terms for every kind', async () => {
    for (const kind of ['tags', 'muscles', 'patterns', 'items', 'focus']) {
      const out = assertOk(await runCli(['taxonomy-terms', '--kind', kind], { state }), 'taxonomy-terms');
      assert.ok(Array.isArray(out.data.terms) && out.data.terms.length > 0, `no ${kind} terms`);
      for (const term of out.data.terms) assert.equal(typeof term.id, 'string');
    }
  });

  test('exit 0: the same output from another working directory', async () => {
    const here = await runCli(['plans-list'], { state });
    const elsewhere = await runCli(['plans-list'], { state, cwd: os.tmpdir() });
    assertOk(elsewhere, 'plans-list');
    assert.equal(elsewhere.stdout, here.stdout);
  });

  test('exit 2: USAGE from the binary, with nothing on stdout but the envelope', async () => {
    assertUsage(await runCli(['plans-list', '--bogus'], { state }), 'plans-list');
    assertUsage(await runCli(['apply', '--plan', PLAN, '--run', RUN, '--token', '--confirm'], { state }), 'apply');
    assertUsage(await runCli([], { state }));
  });

  test('exit 2: PLAN_NOT_FOUND for a plan that does not exist', async () => {
    assertError(await runCli(['plan-show', '--plan', 'no-such-plan'], { state }), 'plan-show', 'PLAN_NOT_FOUND', 2);
  });

  test('exit 2: INPUT_NOT_FOUND, with the backslash form of the path giving the same output', async () => {
    const slash = await runCli(['plan-new', '--profile', 'plans/_inbox/absent.json'], { state });
    const backslash = await runCli(['plan-new', '--profile', 'plans\\_inbox\\absent.json'], { state });
    assertError(slash, 'plan-new', 'INPUT_NOT_FOUND', 2);
    assertError(backslash, 'plan-new', 'INPUT_NOT_FOUND', 2);
    assert.equal(backslash.stdout, slash.stdout);
    assert.ok(!slash.stdout.includes(state.dir), `an absolute path on stdout: ${slash.stdout}`);
  });

  test('exit 2: INPUT_OUTSIDE_PLANS for an input file outside plans/', async () => {
    for (const file of ['data/rules.json', '../outside.json', 'plans/../outside.json', '.cache/hevy/catalog.json']) {
      assertError(await runCli(['plan-new', '--profile', file], { state }), 'plan-new', 'INPUT_OUTSIDE_PLANS', 2);
    }
    for (const file of ['data/rules.json', '../outside.json', 'plans/../../outside.json', '.cache/../.secrets/hevy.env']) {
      assertError(
        await runCli(['db-validate', '--checks', 'V7', '--catalog', file, '--library', '.cache/library.json'], { state }),
        'db-validate',
        'INPUT_OUTSIDE_PLANS',
        2,
      );
    }
  });

  test('exit 2: INPUT_NOT_FOUND and INPUT_INVALID_JSON for db-validate catalog files, with relative paths only', async () => {
    const cache = freshState('cli-args-catalogjson');
    try {
      cache.writeFile('.cache/library.json', []);
      const flags = ['db-validate', '--checks', 'V7', '--catalog', '.cache/hevy/catalog.json', '--library', '.cache/library.json'];
      const missing = await runCli(flags, { state: cache });
      assertError(missing, 'db-validate', 'INPUT_NOT_FOUND', 2);
      assert.ok(!missing.stdout.includes(cache.dir) && !missing.stdout.includes(REPO_ROOT), `an absolute path: ${missing.stdout}`);
      cache.writeFile('.cache/hevy/catalog.json', '{"templates": [');
      assertError(await runCli(flags, { state: cache }), 'db-validate', 'INPUT_INVALID_JSON', 2);
    } finally {
      cache.cleanup();
    }
  });

  test('exit 2: INPUT_INVALID_JSON for an inbox file that is not JSON', async () => {
    const inbox = freshState('cli-args-badjson');
    try {
      inbox.writeInbox('profile.json', '{"planName": ');
      assertError(await runCli(['plan-new', '--profile', PROFILE], { state: inbox }), 'plan-new', 'INPUT_INVALID_JSON', 2);
    } finally {
      inbox.cleanup();
    }
  });

  test('exit 1: db-validate whose report fails (catalog mode against an empty catalog)', async () => {
    const cache = freshState('cli-args-dbfail');
    try {
      cache.writeFile('.cache/hevy/catalog.json', { fetchedAt: '2026-11-26T00:00:00Z', templates: [] });
      cache.writeFile('.cache/library.json', []);
      const run = await runCli(
        ['db-validate', '--checks', 'V7', '--catalog', '.cache/hevy/catalog.json', '--library', '.cache/library.json'],
        { state: cache },
      );
      const out = assertEnvelope(run, 'db-validate');
      assert.equal(run.code, 1, describeRun(run));
      assert.ok(out.ok === false || out.data?.pass === false, describeRun(run));
    } finally {
      cache.cleanup();
    }
  });

  test('exit 3: TEST_MODE_REAL_HOST from the binary when the test run has no base URL', async () => {
    assertError(await runCli(['connect'], { state, key: SYNTHETIC_KEY }), 'connect', 'TEST_MODE_REAL_HOST', 3);
  });

  test('exit 3: GYM_PLANNER_NOW that is not an instant with a zone is TEST_CLOCK_INVALID before anything runs', async () => {
    for (const value of ['yesterday', '2026-11-26T10:00:00', '2026-13-40T10:00:00Z']) {
      const run = await runCli(['doctor'], { state, env: { GYM_PLANNER_NOW: value } });
      assertError(run, 'doctor', 'TEST_CLOCK_INVALID', 3);
    }
    assertOk(await runCli(['doctor'], { state, env: { GYM_PLANNER_NOW: '2026-11-26T10:00:00Z' } }), 'doctor');
    assertOk(await runCli(['doctor'], { state, env: { GYM_PLANNER_NOW: '2026-11-26T10:00:00+01:00' } }), 'doctor');
  });
});

describe('Hevy access and the key, against the local fake (4.2, 5.2 connect, 7.6, 7.7)', () => {
  let fake;
  before(async () => {
    fake = await startFakeHevy({ seed: 'user-kg' });
  });
  after(async () => {
    await fake?.close();
  });

  test('connect with the fake key: online, masked key, no user name, GET requests only', async () => {
    const state = freshState('cli-args-connect');
    try {
      fake.requests.length = 0;
      const run = await runCli(['connect'], { state, fake, key: DEFAULT_FAKE_KEY });
      const out = assertOk(run, 'connect');
      assert.equal(out.data.mode, 'online');
      assert.deepEqual(
        { weightUnit: out.data.account.weightUnit, isPro: out.data.account.isPro },
        { weightUnit: 'kg', isPro: true },
      );
      assert.deepEqual(out.data.key, { source: 'env', masked: `****${DEFAULT_FAKE_KEY.slice(-4)}` });
      assertNoText(run, DEFAULT_FAKE_KEY, 'the key');
      for (const personal of ['fixture_kg', 'Fixture Kg', '98dcb1fd-b370-4b46-aed6-833e341cdc64']) {
        assertNoText(run, personal, 'a personal user field');
      }
      assert.ok(fake.requests.length > 0, 'connect sent no request');
      assert.deepEqual([...new Set(fake.requests.map((r) => r.method))], ['GET']);
      assert.ok(fake.requests.some((r) => r.path === '/v1/user/info'));
      assert.ok(fake.requests.every((r) => r.apiKey === 'present' && !r.path.includes(DEFAULT_FAKE_KEY)));
    } finally {
      state.cleanup();
    }
  });

  test('connect with a wrong key: HEVY_KEY_INVALID (exit 4), localOnlyAvailable, the key never shown', async () => {
    const state = freshState('cli-args-badkey');
    try {
      const run = await runCli(['connect'], { state, fake, key: OTHER_KEY });
      const out = assertError(run, 'connect', 'HEVY_KEY_INVALID', 4);
      assert.equal(out.error.details?.localOnlyAvailable, true, describeRun(run));
      assertNoText(run, OTHER_KEY, 'the rejected key');
    } finally {
      state.cleanup();
    }
  });

  test('connect without a key: HEVY_NO_KEY (exit 4) and nothing sent; keyProblem names the empty key file', async () => {
    const state = freshState('cli-args-nokey');
    try {
      fake.requests.length = 0;
      let out = assertError(await runCli(['connect'], { state, fake }), 'connect', 'HEVY_NO_KEY', 4);
      assert.equal(out.error.details?.localOnlyAvailable, true);
      assert.equal(out.error.details?.keyProblem ?? null, null);
      assertOk(await runCli(['key-file'], { state }), 'key-file');
      out = assertError(await runCli(['connect'], { state, fake }), 'connect', 'HEVY_NO_KEY', 4);
      assert.equal(out.error.details?.keyProblem, 'FILE_NO_KEY_LINE');
      assert.equal(fake.requests.length, 0, 'a request was sent without a key');
    } finally {
      state.cleanup();
    }
  });

  test('connect warns KEY_ENV_OVERRIDES when the secrets file also holds a key', async () => {
    const state = freshState('cli-args-override');
    try {
      state.writeKeyFile(OTHER_KEY);
      const run = await runCli(['connect'], { state, fake, key: DEFAULT_FAKE_KEY });
      const out = assertOk(run, 'connect');
      assert.equal(out.data.key.source, 'env');
      assert.ok(out.warnings.some((w) => w?.code === 'KEY_ENV_OVERRIDES'), describeRun(run));
      assertNoText(run, OTHER_KEY, 'the file key');
      assertNoText(run, DEFAULT_FAKE_KEY, 'the environment key');
    } finally {
      state.cleanup();
    }
  });
});

// R-10-032 (H-LM-4): connect reads is_pro, and on a free account warns, at build step 2 and so before any save, that
// Hevy caps free accounts at 4 routines and 7 custom exercises; the account it caches carries isPro false for the
// previews' C20 check (DESIGN.md 5.2 connect, section 9).
describe('a free Hevy account at connect: the HEVY_NOT_PRO warning with the caps (R-10-032)', () => {
  let fake;
  before(async () => {
    fake = await startFakeHevy({ seed: 'user-not-pro' });
  });
  after(async () => {
    await fake?.close();
  });

  test('connect: online, isPro false, a warning naming 4 routines and 7 custom exercises, local-only offered, GET only', async () => {
    const state = freshState('cli-args-not-pro');
    try {
      fake.requests.length = 0;
      const run = await runCli(['connect'], { state, fake, key: DEFAULT_FAKE_KEY });
      const out = assertOk(run, 'connect');
      assert.equal(out.data.mode, 'online');
      assert.equal(out.data.account.isPro, false);
      const notPro = out.warnings.filter((w) => w?.code === 'HEVY_NOT_PRO');
      assert.equal(notPro.length, 1, describeRun(run));
      assert.match(notPro[0].message, /4 routines/);
      assert.match(notPro[0].message, /7 custom exercises/);
      assert.equal(notPro[0].localOnlyAvailable, true);
      assert.deepEqual([...new Set(fake.requests.map((r) => r.method))], ['GET']);
      assert.equal(state.readJson('.cache/hevy/user.json').isPro, false, 'the cached account tells the previews it is a free one');
      for (const personal of ['fixture_free', 'Fixture Free', 'b65ec6d9-2e02-4c9d-a99b-2cf391670644']) {
        assertNoText(run, personal, 'a personal user field');
      }
    } finally {
      state.cleanup();
    }
  });

  test('a Pro account gets no HEVY_NOT_PRO warning', async () => {
    const pro = await startFakeHevy({ seed: 'empty' });
    const state = freshState('cli-args-pro');
    try {
      const out = assertOk(await runCli(['connect'], { state, fake: pro, key: DEFAULT_FAKE_KEY }), 'connect');
      assert.equal(out.data.account.isPro, true);
      assert.equal(out.warnings.some((w) => w?.code === 'HEVY_NOT_PRO'), false);
    } finally {
      state.cleanup();
      await pro.close();
    }
  });
});

describe('key masking in errors and results (4.19, 7.7)', () => {
  test('a key typed as a flag value is masked in the error that names it', async () => {
    const state = freshState('cli-args-keyflag');
    try {
      const run = await runCli(['plan-show', '--plan', DEFAULT_FAKE_KEY], { state, key: DEFAULT_FAKE_KEY });
      assertError(run, 'plan-show', 'PLAN_NOT_FOUND', 2);
      assertNoText(run, DEFAULT_FAKE_KEY, 'the key');
    } finally {
      state.cleanup();
    }
  });

  test('a key inside a path flag is masked in the file name the error gives', async () => {
    const state = freshState('cli-args-keypath');
    try {
      const run = await runCli(
        ['db-validate', '--checks', 'V7', '--catalog', `.cache/${DEFAULT_FAKE_KEY}.json`, '--library', `.cache/${DEFAULT_FAKE_KEY}.json`],
        { state, key: DEFAULT_FAKE_KEY },
      );
      assertError(run, 'db-validate', 'INPUT_NOT_FOUND', 2);
      assertNoText(run, DEFAULT_FAKE_KEY, 'the key');
      assert.ok(run.stdout.includes(`****${DEFAULT_FAKE_KEY.slice(-4)}`), `the mask is missing: ${describeRun(run)}`);
    } finally {
      state.cleanup();
    }
  });

  const quotedKeys = [
    ['an internal double quote', 'abcdefghij"klmnopqrstuvwxyz0123456789'],
    ['an unmatched leading double quote', '"abcdefghijklmnopqrstuvwxyz0123456789'],
    ['a backslash', 'abcdefghij\\klmnopqrstuvwxyz0123456789'],
  ];
  for (const [name, key] of quotedKeys) {
    test(`doctor shows only the mask of a key holding ${name}`, async () => {
      const state = freshState('cli-args-quotekey');
      try {
        const run = await runCli(['doctor'], { state, key });
        const out = assertOk(run, 'doctor');
        assert.equal(out.data.key.source, 'env');
        assert.equal(out.data.key.masked, `****${key.slice(-4)}`);
        assertNoText(run, key, 'the key');
        assertNoText(run, JSON.stringify(key).slice(1, -1), 'the JSON-escaped key');
      } finally {
        state.cleanup();
      }
    });
  }

  test('doctor reports the key source, its mask and the empty-template problem, never the key', async () => {
    const state = freshState('cli-args-doctor');
    try {
      let out = assertOk(await runCli(['doctor'], { state }), 'doctor');
      assert.equal(out.data.key.source, 'none');
      assert.equal(out.data.key.problem ?? null, null);
      assert.equal(out.data.plans, 0);
      assert.equal(out.data.staleKeyInboxRemoved, false);
      assertOk(await runCli(['key-file'], { state }), 'key-file');
      out = assertOk(await runCli(['doctor'], { state }), 'doctor');
      assert.equal(out.data.key.source, 'none');
      assert.equal(out.data.key.problem, 'FILE_NO_KEY_LINE');
      state.writeKeyFile(SYNTHETIC_KEY);
      const run = await runCli(['doctor'], { state });
      out = assertOk(run, 'doctor');
      assert.equal(out.data.key.source, 'file');
      assert.equal(out.data.key.masked, `****${SYNTHETIC_KEY.slice(-4)}`);
      assertNoText(run, SYNTHETIC_KEY, 'the key');
    } finally {
      state.cleanup();
    }
  });

  test('doctor removes a stale key inbox and says so, without showing it', async () => {
    const state = freshState('cli-args-stale');
    try {
      state.writeFile('.tmp/key-inbox.txt', `${SYNTHETIC_KEY}\n`);
      const run = await runCli(['doctor'], { state });
      const out = assertOk(run, 'doctor');
      assert.equal(out.data.staleKeyInboxRemoved, true);
      assert.equal(state.exists('.tmp/key-inbox.txt'), false);
      assertNoText(run, SYNTHETIC_KEY, 'the inbox key');
    } finally {
      state.cleanup();
    }
  });
});

describe('key-file and key-store (4.2, 5.2)', () => {
  test('key-file creates the template once and never overwrites it', async () => {
    const state = freshState('cli-args-keyfile');
    try {
      let out = assertOk(await runCli(['key-file'], { state }), 'key-file');
      assert.equal(out.data.created, true);
      assert.equal(out.data.path, '.secrets/hevy.env');
      assert.equal(out.data.staleKeyInboxRemoved, false);
      const before = state.readText('.secrets/hevy.env');
      out = assertOk(await runCli(['key-file'], { state }), 'key-file');
      assert.equal(out.data.created, false);
      assert.equal(state.readText('.secrets/hevy.env'), before);
    } finally {
      state.cleanup();
    }
  });

  test('key-store without an inbox is KEY_INBOX_MISSING (exit 2)', async () => {
    const state = freshState('cli-args-noinbox');
    try {
      assertError(await runCli(['key-store'], { state }), 'key-store', 'KEY_INBOX_MISSING', 2);
    } finally {
      state.cleanup();
    }
  });

  test('key-store refuses an implausible inbox (exit 2), never quotes it, and wipes it', async () => {
    const state = freshState('cli-args-implausible');
    try {
      state.writeFile('.tmp/key-inbox.txt', `${MARK} not a key at all\n`);
      const run = await runCli(['key-store'], { state });
      assertError(run, 'key-store', 'KEY_IMPLAUSIBLE', 2);
      assertNoText(run, MARK, 'the inbox text');
      assert.equal(state.exists('.tmp/key-inbox.txt'), false);
      assert.equal(state.exists('.secrets/hevy.env'), false);
    } finally {
      state.cleanup();
    }
  });

  test('key-store stores a plausible key, prints its mask only and wipes the inbox', async () => {
    const state = freshState('cli-args-store');
    try {
      state.writeFile('.tmp/key-inbox.txt', `  ${SYNTHETIC_KEY}\r\n`);
      const run = await runCli(['key-store'], { state });
      const out = assertOk(run, 'key-store');
      assert.deepEqual(out.data, { stored: true, masked: `****${SYNTHETIC_KEY.slice(-4)}` });
      assert.deepEqual(out.warnings, []);
      assertNoText(run, SYNTHETIC_KEY, 'the key');
      assert.equal(state.exists('.tmp/key-inbox.txt'), false);
      assert.ok(state.readText('.secrets/hevy.env').includes(SYNTHETIC_KEY));
      if (process.platform !== 'win32') {
        assert.equal(fs.statSync(state.resolve('.secrets/hevy.env')).mode & 0o777, 0o600);
      }
    } finally {
      state.cleanup();
    }
  });

  test('key-store fills the empty template without --replace', async () => {
    const state = freshState('cli-args-fill');
    try {
      assertOk(await runCli(['key-file'], { state }), 'key-file');
      state.writeFile('.tmp/key-inbox.txt', `${SYNTHETIC_KEY}\n`);
      assertOk(await runCli(['key-store'], { state }), 'key-store');
      assert.ok(state.readText('.secrets/hevy.env').includes(SYNTHETIC_KEY));
    } finally {
      state.cleanup();
    }
  });

  test('key-store refuses to replace a stored key without --replace (KEY_FILE_EXISTS, exit 5) and wipes the inbox', async () => {
    const state = freshState('cli-args-exists');
    try {
      state.writeKeyFile(SYNTHETIC_KEY);
      const before = state.readText('.secrets/hevy.env');
      state.writeFile('.tmp/key-inbox.txt', `${OTHER_KEY}\n`);
      const run = await runCli(['key-store'], { state });
      assertError(run, 'key-store', 'KEY_FILE_EXISTS', 5);
      assertNoText(run, OTHER_KEY, 'the inbox key');
      assertNoText(run, SYNTHETIC_KEY, 'the stored key');
      assert.equal(state.exists('.tmp/key-inbox.txt'), false);
      assert.equal(state.readText('.secrets/hevy.env'), before);

      state.writeFile('.tmp/key-inbox.txt', `${OTHER_KEY}\n`);
      const replaced = await runCli(['key-store', '--replace'], { state });
      const out = assertOk(replaced, 'key-store');
      assert.equal(out.data.masked, `****${OTHER_KEY.slice(-4)}`);
      assert.ok(state.readText('.secrets/hevy.env').includes(OTHER_KEY));
      assert.ok(!state.readText('.secrets/hevy.env').includes(SYNTHETIC_KEY));
      assert.equal(state.exists('.tmp/key-inbox.txt'), false);
    } finally {
      state.cleanup();
    }
  });

  test('key-store warns KEY_ENV_OVERRIDES while HEVY_API_KEY is set', async () => {
    const state = freshState('cli-args-envwarn');
    try {
      state.writeFile('.tmp/key-inbox.txt', `${SYNTHETIC_KEY}\n`);
      const run = await runCli(['key-store'], { state, key: OTHER_KEY });
      const out = assertOk(run, 'key-store');
      assert.ok(out.warnings.some((w) => w?.code === 'KEY_ENV_OVERRIDES'), describeRun(run));
      assertNoText(run, OTHER_KEY, 'the environment key');
      assertNoText(run, SYNTHETIC_KEY, 'the stored key');
    } finally {
      state.cleanup();
    }
  });
});

test('the test file names every subcommand the CLI contract lists', () => {
  const design = fs.readFileSync(path.join(REPO_ROOT, 'docs', 'DESIGN.md'), 'utf8');
  const table = design.slice(design.indexOf('### 5.2 Subcommands'), design.indexOf('### 5.3 Output shapes'));
  const listed = [...table.matchAll(/^\| `([a-z][a-z-]*)[ `]/gm)].map((m) => m[1]);
  assert.deepEqual([...new Set(listed)].sort(), [...SUBCOMMANDS].sort());
});
