import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as args from '../../engine/util/args.mjs';
import * as errors from '../../engine/util/errors.mjs';

const { parseArgs } = args;

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

const SPEC = {
  doctor: {},
  'key-store': { replace: 'boolean' },
  'plan-new': {
    profile: { type: 'path', required: true },
    'on-clash': { type: 'string', values: ['replace', 'version'] },
    plan: 'string',
  },
  'plan-generate': { plan: { type: 'string', required: true }, profile: 'path', phrasebook: 'path', 'as-of': 'string' },
  'plan-evaluate': { plan: { type: 'string', required: true }, edits: { type: 'path', required: true } },
  apply: { plan: 'string', run: 'string', token: 'string', confirm: 'boolean', discard: 'boolean' },
  'taxonomy-terms': { kind: { type: 'string', required: true, values: ['tags', 'muscles', 'patterns', 'items', 'focus'] } },
  'history-summary': { 'as-of': { type: 'string', pattern: /^\d{4}-\d{2}-\d{2}$/ } },
  'db-validate': { catalog: 'path', library: 'path', checks: 'string' },
  'inbox-only': { file: { type: 'path', pattern: /^plans\/_inbox\/[a-z]+\.json$/ } },
};

function usage(err) {
  assert.ok(err instanceof errors.EngineError, `expected an EngineError, got ${err && err.name}: ${err && err.message}`);
  assert.equal(err.code, 'USAGE');
  assert.equal(err.exit, 2);
  assert.ok(typeof err.message === 'string' && err.message.trim().length > 0, 'USAGE has no message');
  return true;
}

function refuses(argv, spec = SPEC) {
  assert.throws(() => parseArgs(argv, spec), usage, `accepted ${JSON.stringify(argv)}`);
}

describe('parseArgs', () => {
  test('returns the subcommand and no flags for a bare subcommand', () => {
    assert.deepEqual(parseArgs(['doctor'], SPEC), { sub: 'doctor', flags: {} });
    assert.deepEqual(parseArgs(['key-store'], SPEC), { sub: 'key-store', flags: {} });
  });

  test('reads --name value pairs, keyed by the flag name without dashes', () => {
    assert.deepEqual(parseArgs(['plan-generate', '--plan', 'push-pull-legs', '--as-of', '2026-11-21'], SPEC), {
      sub: 'plan-generate',
      flags: { plan: 'push-pull-legs', 'as-of': '2026-11-21' },
    });
  });

  test('reads bare boolean flags as true', () => {
    assert.deepEqual(
      parseArgs(['apply', '--plan', 'ppl', '--run', 'run-0001', '--token', '0123456789abcdef', '--confirm'], SPEC),
      { sub: 'apply', flags: { plan: 'ppl', run: 'run-0001', token: '0123456789abcdef', confirm: true } },
    );
    assert.deepEqual(parseArgs(['key-store', '--replace'], SPEC), { sub: 'key-store', flags: { replace: true } });
  });

  test('accepts the flags in any order after the subcommand', () => {
    const { flags } = parseArgs(['apply', '--confirm', '--token', 'abc123', '--run', 'run-0002', '--plan', 'ppl'], SPEC);
    assert.deepEqual(flags, { confirm: true, token: 'abc123', run: 'run-0002', plan: 'ppl' });
  });

  test('accepts every character of the value alphabet and values of exactly 128 characters', () => {
    assert.equal(parseArgs(['plan-generate', '--plan', 'Az09._:/-mix'], SPEC).flags.plan, 'Az09._:/-mix');
    assert.equal(parseArgs(['db-validate', '--checks', 'V1:V3:V10'], SPEC).flags.checks, 'V1:V3:V10');
    const longest = 'a'.repeat(128);
    assert.equal(parseArgs(['plan-generate', '--plan', longest], SPEC).flags.plan, longest);
    const longestPath = 'p'.repeat(127) + '\\';
    assert.equal(parseArgs(['plan-generate', '--plan', 'x', '--profile', longestPath], SPEC).flags.profile, 'p'.repeat(127) + '/');
  });

  test('normalises backslashes in path-valued flags to forward slashes', () => {
    assert.equal(
      parseArgs(['plan-new', '--profile', 'plans\\_inbox\\profile.json'], SPEC).flags.profile,
      'plans/_inbox/profile.json',
    );
    assert.equal(
      parseArgs(['plan-new', '--profile', 'plans/_inbox\\profile.json'], SPEC).flags.profile,
      'plans/_inbox/profile.json',
    );
    assert.deepEqual(
      parseArgs(['db-validate', '--catalog', '.cache\\hevy\\catalog.json', '--library', '.cache/platform/lib.json'], SPEC).flags,
      { catalog: '.cache/hevy/catalog.json', library: '.cache/platform/lib.json' },
    );
    assert.equal(
      parseArgs(['plan-evaluate', '--plan', 'ppl', '--edits', 'C:\\Users\\me\\gym\\plans\\_inbox\\edits.json'], SPEC).flags.edits,
      'C:/Users/me/gym/plans/_inbox/edits.json',
    );
  });

  test('refuses a backslash in a flag that is not path-valued', () => {
    refuses(['plan-generate', '--plan', 'my\\plan']);
    refuses(['apply', '--plan', 'ppl', '--token', 'ab\\cd']);
  });

  test('requires the subcommand as the first argument', () => {
    refuses(['--plan', 'ppl', 'plan-generate']);
    refuses(['plans/_inbox/profile.json', 'plan-new', '--profile', 'plans/_inbox/profile.json']);
    refuses(['engine/cli.mjs', 'doctor']);
    refuses(['node', 'doctor']);
  });

  test('refuses an unknown subcommand, an empty argument list and an empty subcommand', () => {
    refuses(['make-coffee']);
    refuses(['Doctor']);
    refuses(['doctor2']);
    refuses(['']);
    refuses([]);
  });

  test('refuses names that only exist on the object prototype', () => {
    for (const sub of ['toString', 'constructor', '__proto__', 'hasOwnProperty', 'valueOf']) {
      refuses([sub]);
    }
    for (const flag of ['--toString', '--constructor', '--__proto__', '--hasOwnProperty']) {
      refuses(['doctor', flag]);
      refuses(['doctor', flag, 'x']);
    }
  });

  test('refuses a flag the subcommand does not have', () => {
    refuses(['doctor', '--plan', 'ppl']);
    refuses(['plan-generate', '--plan', 'ppl', '--confirm']);
    refuses(['apply', '--plan', 'ppl', '--force']);
  });

  test('refuses a value flag without its value', () => {
    refuses(['plan-generate', '--plan']);
    refuses(['plan-generate', '--plan', '--as-of', '2026-11-21']);
  });

  test('refuses a value flag given twice with different values', () => {
    refuses(['plan-generate', '--plan', 'one', '--plan', 'two']);
    refuses(['apply', '--plan', 'ppl', '--run', 'run-0001', '--token', 'aaaa', '--token', 'bbbb', '--confirm']);
  });

  test('refuses stray tokens that are neither flags nor values', () => {
    refuses(['doctor', 'extra']);
    refuses(['apply', '--plan', 'ppl', '--confirm', 'yes']);
    refuses(['plan-generate', '--plan', 'one', 'two']);
  });

  test('refuses values with characters outside [A-Za-z0-9._:/-]', () => {
    const bad = [
      'a b', 'a;b', 'a&b', 'a|b', 'a,b', 'a=b', 'a"b', "a'b", 'a$b', 'a`b', 'a>b', 'a<b',
      '{"a":1}', 'a*b', 'a~b', 'a@b', 'a#b', 'a%b', 'a+b', 'a(b)', '\u00dcbung', 'a\tb', 'a\nb', 'a\u00a0b',
    ];
    for (const value of bad) {
      refuses(['plan-generate', '--plan', value]);
      refuses(['plan-new', '--profile', value]);
    }
  });

  test('refuses an empty value and a value of 129 characters', () => {
    refuses(['plan-generate', '--plan', '']);
    refuses(['plan-generate', '--plan', 'a'.repeat(129)]);
    refuses(['plan-new', '--profile', 'p'.repeat(129)]);
    refuses(['plan-new', '--profile', '\\'.repeat(129)]);
  });

  test('refuses other flag spellings', () => {
    refuses(['plan-generate', '--plan=ppl']);
    refuses(['plan-generate', '-p', 'ppl']);
    refuses(['plan-generate', '---plan', 'ppl']);
    refuses(['plan-generate', '--PLAN', 'ppl']);
    refuses(['plan-generate', '--', 'ppl']);
    refuses(['plan-generate', '--plan', 'ppl', '--']);
  });

  test('does not repeat what was typed in its error, wherever the mistyped token sits', () => {
    const secret = '9f8e7d6c5b4a39281706';
    const cases = [
      ['plan-generate', '--plan', `hevy key ${secret}`],
      [secret],
      [`--${secret}`, 'doctor'],
      ['doctor', secret],
      ['doctor', `--${secret}`],
      ['taxonomy-terms', '--kind', secret],
      ['history-summary', '--as-of', secret],
      ['plan-generate', '--plan', 'ppl', '--plan', secret],
    ];
    for (const argv of cases) {
      let err;
      try {
        parseArgs(argv, SPEC);
      } catch (caught) {
        err = caught;
      }
      assert.ok(err, `${JSON.stringify(argv)} must be refused`);
      usage(err);
      assert.equal(err.message.includes(secret), false, `the message repeats the token for ${JSON.stringify(argv)}`);
      assert.equal(JSON.stringify(err.details ?? null).includes(secret), false, `the details repeat the token for ${JSON.stringify(argv)}`);
    }
  });

  test('does not change argv', () => {
    const argv = ['plan-new', '--profile', 'plans\\_inbox\\profile.json', '--on-clash', 'version'];
    const copy = [...argv];
    parseArgs(argv, SPEC);
    assert.deepEqual(argv, copy);
  });

  describe('flag definitions (FlagDef)', () => {
    test('refuses a missing required flag', () => {
      refuses(['plan-evaluate', '--plan', 'ppl']);
      refuses(['taxonomy-terms']);
      refuses(['plan-new', '--on-clash', 'replace']);
    });

    test('accepts only the listed values', () => {
      assert.deepEqual(parseArgs(['taxonomy-terms', '--kind', 'muscles'], SPEC).flags, { kind: 'muscles' });
      assert.deepEqual(
        parseArgs(['plan-new', '--profile', 'plans/_inbox/profile.json', '--on-clash', 'version'], SPEC).flags,
        { profile: 'plans/_inbox/profile.json', 'on-clash': 'version' },
      );
      refuses(['taxonomy-terms', '--kind', 'colours']);
      refuses(['taxonomy-terms', '--kind', 'Muscles']);
      refuses(['plan-new', '--profile', 'plans/_inbox/profile.json', '--on-clash', 'rename']);
    });

    test('checks a pattern, for path flags after the backslashes are normalised', () => {
      assert.equal(parseArgs(['history-summary', '--as-of', '2026-11-21'], SPEC).flags['as-of'], '2026-11-21');
      refuses(['history-summary', '--as-of', '21-11-2026']);
      assert.equal(parseArgs(['inbox-only', '--file', 'plans\\_inbox\\answers.json'], SPEC).flags.file, 'plans/_inbox/answers.json');
      refuses(['inbox-only', '--file', 'plans\\other\\answers.json']);
    });
  });
});

describe('project files (section 3, section 13.4)', () => {
  const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));

  test('package.json is a private ES-module package for Node 22 or newer', () => {
    assert.equal(typeof pkg.name, 'string');
    assert.ok(pkg.name.length > 0);
    assert.equal(pkg.private, true);
    assert.equal(pkg.type, 'module');
    assert.deepEqual(pkg.engines, { node: '>=22' });
  });

  test('package.json declares no dependencies of any kind', () => {
    for (const field of ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies', 'bundleDependencies', 'bundledDependencies']) {
      const declared = pkg[field];
      const empty = declared === undefined || (Array.isArray(declared) ? declared.length === 0 : Object.keys(declared).length === 0);
      assert.ok(empty, `${field} must be absent or empty`);
    }
  });

  test('package.json has exactly the scripts of section 13.4', () => {
    assert.deepEqual(pkg.scripts, {
      test: 'node --test "test/**/*.test.mjs"',
      'test:unit': 'node --test "test/unit/**/*.test.mjs"',
      'test:client': 'node --test "test/client/**/*.test.mjs"',
      'test:db': 'node --test "test/db/**/*.test.mjs"',
      'test:e2e': 'node --test "test/e2e/**/*.test.mjs"',
      'test:personas': 'node --test "test/personas/**/*.test.mjs"',
      'test:skills': 'node --test "test/skills/**/*.test.mjs"',
      validate: 'node engine/cli.mjs db-validate',
      doctor: 'node engine/cli.mjs doctor',
      'demo:build': 'node --test test/e2e/build-dry-run.test.mjs',
      'demo:recalc': 'node --test test/e2e/recalc-dry-run.test.mjs',
      'personas:skills': 'node test/personas/driver/run.mjs',
    });
  });

  test('every script calls node directly, with no shell chaining', () => {
    for (const [name, command] of Object.entries(pkg.scripts)) {
      assert.match(command, /^node /, `${name} does not start with node`);
      assert.doesNotMatch(command, /&&|\|\||[;|<>`$]|\bnpm\b|\bnpx\b/, `${name} chains or nests commands`);
    }
  });
});

describe('args.mjs design rules (section 4 conventions)', () => {
  const PURE_MODULE_RULES = [
    [/\bDate\.now\b|\bDate\s*\(\s*\)|\bperformance\.now\b|\bprocess\.hrtime\b/, 'reads the clock'],
    [/\bMath\.random\b|\brandom(Bytes|UUID|Int)\b/, 'uses randomness'],
    [/\bprocess\.(env|cwd|chdir|argv|platform|exit|stdout|stderr)\b/, 'reads or changes the process environment'],
    [/\bconsole\.\w+/, 'prints'],
    [/\bfetch\s*\(/, 'uses the network'],
    [/['"](node:)?(fs|fs\/promises|child_process|http|https|net|dgram|tls|dns|os|worker_threads)['"]/, 'imports an I/O module'],
    [/['"]\.\/fsx\.mjs['"]/, 'imports the file module'],
  ];

  test('parses only the argv it is given: no clock, randomness, environment, files, network or printing', () => {
    const text = fs.readFileSync(path.join(REPO_ROOT, 'engine', 'util', 'args.mjs'), 'utf8');
    const code = text.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[\s;{}(),])\/\/.*$/gm, '$1');
    for (const [pattern, what] of PURE_MODULE_RULES) {
      assert.doesNotMatch(code, pattern, `args.mjs ${what}`);
    }
  });
});
