import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { inspect } from 'node:util';

const KEY_A = 'f4ke0001-7e57-4c0d-9a1b-2c3d4e5f6a7b';
const MASK_A = '****6a7b';
const KEY_B = 'f4ke0002-c0de-4bad-8e11-9f8e7d6c5b4a';
const MASK_B = '****5b4a';
const KEY_SENTINEL = 'f4ke0003-5e47-4e11-8a00-000000000003';

const IMPLAUSIBLE_PASTES = [
  { label: 'words with spaces', text: 'Kumquat Zephyr 4411 Xylo', tokens: ['Kumquat', 'Zephyr', 'Xylo'] },
  { label: 'underscores', text: 'Zxq_9931_Wombat_Quokka_77', tokens: ['Wombat', 'Quokka', 'Zxq_9931'] },
  { label: 'too short (6 characters)', text: 'Qz81Wv', tokens: ['Qz81Wv'] },
  { label: 'too long (201 characters)', text: 'Vq3-'.repeat(51).slice(0, 201), tokens: ['Vq3-Vq3-Vq3-Vq3-Vq3-Vq3-'] },
];

const SECRET_LABELS = new Map([
  [KEY_A, 'test key A'],
  [KEY_B, 'test key B'],
  [KEY_SENTINEL, 'the process.env sentinel key'],
  ...IMPLAUSIBLE_PASTES.map((p) => [p.text, `the implausible paste (${p.label})`]),
]);

const SAFE_WORDS = new Set(['env', 'file', 'none', 'FILE_NO_KEY_LINE', 'FILE_UNREADABLE']);

const savedEnv = {
  HEVY_API_KEY: process.env.HEVY_API_KEY,
  GYM_PLANNER_STATE_DIR: process.env.GYM_PLANNER_STATE_DIR,
};
const savedCwd = process.cwd();

function restoreProcessState() {
  for (const [name, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  process.chdir(savedCwd);
}

// The module under test is imported only after a developer's real HEVY_API_KEY is removed from this process and the
// working directory and GYM_PLANNER_STATE_DIR point into a temporary folder, so no mistake in the implementation can
// reach the real key or the repository's .secrets/ folder.
delete process.env.HEVY_API_KEY;
const base = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gym-planner-key-test-')));
process.env.GYM_PLANNER_STATE_DIR = path.join(base, 'process-env-state');
process.chdir(base);

let keyModule;
let errorsModule;
try {
  keyModule = await import('../../engine/hevy/key.mjs');
  errorsModule = await import('../../engine/util/errors.mjs');
} catch (err) {
  restoreProcessState();
  fs.rmSync(base, { recursive: true, force: true });
  throw err;
}

const { loadKey, isPlausibleKey, maskKey, redact, createKeyFile, storeKeyFromInbox, wipeStaleInbox } = keyModule;
const { EngineError } = errorsModule;

after(() => {
  restoreProcessState();
  fs.rmSync(base, { recursive: true, force: true });
});

let caseNumber = 0;

function freshState({ secretsDir = true, tmpDir = true } = {}) {
  caseNumber += 1;
  const dir = path.join(base, `case-${String(caseNumber).padStart(3, '0')}`);
  const root = path.join(dir, 'repo');
  const state = path.join(dir, 'state');
  const paths = Object.freeze({
    root,
    plans: path.join(state, 'plans'),
    inbox: path.join(state, 'plans', '_inbox'),
    cache: path.join(state, '.cache'),
    secrets: path.join(state, '.secrets'),
    tmp: path.join(state, '.tmp'),
  });
  fs.mkdirSync(root, { recursive: true });
  fs.mkdirSync(paths.inbox, { recursive: true });
  if (secretsDir) fs.mkdirSync(paths.secrets, { recursive: true });
  if (tmpDir) fs.mkdirSync(paths.tmp, { recursive: true });
  return {
    dir,
    root,
    state,
    paths,
    secretsFile: path.join(paths.secrets, 'hevy.env'),
    keyInbox: path.join(paths.tmp, 'key-inbox.txt'),
  };
}

function writeText(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text, { encoding: 'utf8' });
}

function readText(file) {
  return fs.readFileSync(file, { encoding: 'utf8' });
}

const UTF8_BOM = Buffer.from([0xef, 0xbb, 0xbf]);

function assertWrittenText(file, label) {
  const bytes = fs.readFileSync(file);
  assert.ok(!bytes.subarray(0, 3).equals(UTF8_BOM), `${label}: UTF-8 without a BOM (DESIGN 2)`);
  assert.ok(!bytes.includes(0x0d), `${label}: LF line endings, no CR (DESIGN 2)`);
}

function listDir(dir) {
  return fs.existsSync(dir) ? fs.readdirSync(dir).sort() : null;
}

// DESIGN 4.2 does not fix the form of createKeyFile's path: absolute, relative to the repository root, or relative to
// the folder that holds the state folders (the same folder outside test mode) all name the file.
function assertNamesSecretsFile(reported, s, label) {
  assert.equal(typeof reported, 'string', `${label}: path is a string`);
  assert.ok(reported.length > 0, `${label}: path is not empty`);
  const native = reported.split(/[\\/]/).join(path.sep);
  const named = [s.paths.root, path.dirname(s.paths.secrets)].map((from) => path.resolve(from, native));
  assert.ok(named.includes(s.secretsFile), `${label}: path ${JSON.stringify(reported)} does not name the key file`);
}

function filesUnder(dir) {
  const found = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) found.push(...filesUnder(full));
    else found.push(full);
  }
  return found;
}

function filesContaining(dir, needle) {
  const bytes = Buffer.from(needle, 'utf8');
  return filesUnder(dir).filter((file) => fs.readFileSync(file).includes(bytes));
}

const checkModes = process.platform !== 'win32';

function assertOwnerOnly(file, label) {
  if (!checkModes) return;
  const mode = fs.statSync(file).mode & 0o777;
  assert.equal(mode.toString(8), '600', `${label}: ${path.basename(file)} must be mode 0600 (owner only)`);
}

// A hard link shares the inbox's data, so after the inbox is deleted it still shows what the inbox held at the end:
// zeros if the key was overwritten in place before deletion, the pasted text if it was only unlinked or replaced.
function plantWitness(s, file) {
  const dir = path.join(s.dir, 'witness');
  fs.mkdirSync(dir, { recursive: true });
  const link = path.join(dir, `${path.basename(file)}.link`);
  fs.linkSync(file, link);
  return { link, size: fs.statSync(file).size };
}

function assertZeroed(witness, label) {
  const bytes = fs.readFileSync(witness.link);
  if (witness.size > 0) {
    assert.ok(bytes.length > 0, `${label}: the inbox was truncated or unlinked, not overwritten with zeros`);
  }
  assert.ok(
    bytes.every((b) => b === 0),
    `${label}: the inbox was not overwritten with zero bytes before it was deleted`,
  );
}

function entryExists(file) {
  try {
    fs.lstatSync(file);
    return true;
  } catch (err) {
    if (err.code === 'ENOENT') return false;
    throw err;
  }
}

function snapshot(file) {
  return entryExists(file) ? fs.readFileSync(file) : null;
}

function assertUnchanged(file, before, label) {
  if (before === null) {
    assert.equal(entryExists(file), false, `${label}: nothing may be created through the link`);
    return;
  }
  assert.deepEqual(fs.readFileSync(file), before, `${label}: the link's target must stay byte-identical`);
}

function linkInboxOrSkip(t, s, target) {
  try {
    fs.symlinkSync(target, s.keyInbox, 'file');
    return true;
  } catch (err) {
    if (err.code === 'EPERM' || err.code === 'EACCES') {
      t.skip('symbolic links cannot be created here');
      return false;
    }
    throw err;
  }
}

function makeFifoOrSkip(t, file) {
  try {
    execFileSync('mkfifo', [file], { stdio: 'ignore', env: { PATH: process.env.PATH ?? '' } });
  } catch (err) {
    t.skip(`mkfifo could not make a FIFO here (${err.code ?? `exit ${err.status}`})`);
    return false;
  }
  assert.ok(fs.lstatSync(file).isFIFO(), 'mkfifo made a FIFO at the inbox path');
  return true;
}

const CHILD_TIMEOUT_MS = 20_000;
const CHILD_SOURCE = [
  'const [keyUrl, errorsUrl, name, pathsJson] = process.argv.slice(1);',
  'const key = await import(keyUrl);',
  'const { EngineError } = await import(errorsUrl);',
  'const paths = JSON.parse(pathsJson);',
  'let outcome;',
  'try {',
  '  const value =',
  "    name === 'storeKeyFromInbox' ? key.storeKeyFromInbox(paths, { replace: false }) : key.wipeStaleInbox(paths);",
  '  outcome = { threw: false, value };',
  '} catch (error) {',
  '  outcome = {',
  '    threw: true,',
  '    engineError: error instanceof EngineError,',
  '    code: error?.code ?? null,',
  '    exit: error?.exit ?? null,',
  "    message: String(error?.message ?? ''),",
  '  };',
  '}',
  'process.stdout.write(JSON.stringify(outcome));',
].join('\n');

// An open() or read() that blocks on a FIFO cannot be interrupted from inside the process, so a call that might block
// runs in a child process that is killed after CHILD_TIMEOUT_MS. The child's environment is built from scratch.
function callInChild(s, name) {
  const run = spawnSync(
    process.execPath,
    [
      '--input-type=module',
      '--eval',
      CHILD_SOURCE,
      new URL('../../engine/hevy/key.mjs', import.meta.url).href,
      new URL('../../engine/util/errors.mjs', import.meta.url).href,
      name,
      JSON.stringify(s.paths),
    ],
    {
      cwd: s.dir,
      env: { GYM_PLANNER_STATE_DIR: s.state },
      encoding: 'utf8',
      timeout: CHILD_TIMEOUT_MS,
      killSignal: 'SIGKILL',
    },
  );
  assert.equal(run.signal, null, `${name} was still blocked after ${CHILD_TIMEOUT_MS} ms: it opened or read the FIFO`);
  assert.equal(run.status, 0, `${name} ended its process with exit ${run.status}: ${run.stderr}`);
  try {
    return JSON.parse(run.stdout);
  } catch {
    return assert.fail(
      `${name} wrote ${run.stdout.length} characters to stdout, which belongs to the CLI's JSON document`,
    );
  }
}

function describeValue(value) {
  if (value === null || value === undefined || typeof value === 'boolean' || typeof value === 'number') {
    return String(value);
  }
  if (typeof value === 'string') {
    if (SECRET_LABELS.has(value)) return `<${SECRET_LABELS.get(value)}>`;
    if (SAFE_WORDS.has(value)) return JSON.stringify(value);
    return `<a string of length ${value.length}>`;
  }
  if (Array.isArray(value)) return `[${value.map(describeValue).join(', ')}]`;
  if (typeof value === 'object') {
    if (typeof value.then === 'function') return '<a Promise>';
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${k}: ${describeValue(value[k])}`)
      .join(', ')}}`;
  }
  return `<${typeof value}>`;
}

function assertLoaded(actual, expected, label = 'loadKey') {
  const same =
    actual !== null &&
    typeof actual === 'object' &&
    !Array.isArray(actual) &&
    Object.keys(actual).sort().join(',') === 'key,problem,source' &&
    actual.key === expected.key &&
    actual.source === expected.source &&
    actual.problem === expected.problem;
  if (!same) assert.fail(`${label}: expected ${describeValue(expected)}, got ${describeValue(actual)}`);
}

function quietly(fn) {
  const captured = { stdout: '', stderr: '' };
  const originalWrite = { stdout: process.stdout.write, stderr: process.stderr.write };
  const originalConsole = {};
  const sink = (stream) =>
    function write(chunk, encoding, callback) {
      captured[stream] += typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8');
      const done = typeof encoding === 'function' ? encoding : callback;
      if (typeof done === 'function') done();
      return true;
    };
  const consoleStreams = {
    log: 'stdout',
    info: 'stdout',
    debug: 'stdout',
    dir: 'stdout',
    table: 'stdout',
    warn: 'stderr',
    error: 'stderr',
    trace: 'stderr',
  };
  process.stdout.write = sink('stdout');
  process.stderr.write = sink('stderr');
  for (const [name, stream] of Object.entries(consoleStreams)) {
    originalConsole[name] = console[name];
    console[name] = (...args) => {
      captured[stream] += `${args.map((a) => (typeof a === 'string' ? a : inspect(a))).join(' ')}\n`;
    };
  }
  try {
    return { value: fn(), threw: false, error: undefined, captured };
  } catch (error) {
    return { value: undefined, threw: true, error, captured };
  } finally {
    process.stdout.write = originalWrite.stdout;
    process.stderr.write = originalWrite.stderr;
    for (const [name, original] of Object.entries(originalConsole)) console[name] = original;
  }
}

function call(fn, label) {
  const run = quietly(fn);
  assert.ok(
    run.captured.stdout.length === 0,
    `${label} wrote ${run.captured.stdout.length} characters to stdout, which belongs to the CLI's one JSON document`,
  );
  for (const [secret, name] of SECRET_LABELS) {
    assert.ok(!run.captured.stdout.includes(secret), `${label} printed ${name}`);
    assert.ok(!run.captured.stderr.includes(secret), `${label} printed ${name} to stderr`);
  }
  if (run.threw) throw run.error;
  assert.ok(
    !(run.value && typeof run.value.then === 'function'),
    `${label} returned a Promise; DESIGN 4.2 defines a synchronous result`,
  );
  return run.value;
}

const load = (env, s) => call(() => loadKey(env, s.paths), 'loadKey');
const create = (s) => call(() => createKeyFile(s.paths), 'createKeyFile');
const store = (s, replace) => call(() => storeKeyFromInbox(s.paths, { replace }), 'storeKeyFromInbox');
const wipe = (s) => call(() => wipeStaleInbox(s.paths), 'wipeStaleInbox');

function thrown(fn, label) {
  try {
    fn();
  } catch (err) {
    if (err instanceof assert.AssertionError) throw err;
    return err;
  }
  return assert.fail(`${label}: expected an error, but it returned normally`);
}

function assertNoSecretIn(err, secrets, label) {
  let details;
  try {
    details = JSON.stringify(err?.details ?? null);
  } catch {
    details = String(err?.details);
  }
  for (const secret of secrets) {
    const name = SECRET_LABELS.get(secret) ?? 'secret text';
    assert.ok(!String(err?.message).includes(secret), `${label}: the error message quotes ${name}`);
    assert.ok(!details.includes(secret), `${label}: the error details quote ${name}`);
    assert.ok(!String(err?.stack).includes(secret), `${label}: the error stack quotes ${name}`);
  }
}

function assertEngineError(err, code, { exit, secrets = [] } = {}) {
  assert.ok(
    err instanceof EngineError,
    `expected an EngineError with code ${code}, got ${err?.constructor?.name ?? typeof err} with code ${err?.code}`,
  );
  assert.equal(err.code, code);
  if (exit === undefined) {
    assert.ok(
      [1, 2, 3, 4, 5, 6].includes(err.exit),
      `${code} is an expected failure, so its exit code is one of section 5.1's codes 1 to 6, not ${err.exit}`,
    );
  } else {
    assert.equal(err.exit, exit, `${code} exits with ${exit} (DESIGN 5.1)`);
  }
  assert.equal(typeof err.message, 'string');
  assert.ok(err.message.trim().length > 0, `${code} carries a plain-language message`);
  assertNoSecretIn(err, secrets, code);
}

describe('loadKey: sources and their order (DESIGN 4.2, D-002, R-10-003, R-10-004, R-10-062)', () => {
  test('returns the HEVY_API_KEY value with source "env" when only the environment has a key', () => {
    const s = freshState();
    assertLoaded(load({ HEVY_API_KEY: KEY_A }, s), { key: KEY_A, source: 'env', problem: null });
  });

  test('trims surrounding whitespace from HEVY_API_KEY', () => {
    const s = freshState();
    assertLoaded(load({ HEVY_API_KEY: `  ${KEY_A}\t\r\n` }, s), { key: KEY_A, source: 'env', problem: null });
  });

  const quotedEnv = [
    ['double quotes (a Windows set HEVY_API_KEY="...")', `"${KEY_A}"`],
    ['single quotes', `'${KEY_A}'`],
    ['quotes with whitespace outside them', ` \t"${KEY_A}"\r\n`],
    ['quotes with whitespace inside them', `"  ${KEY_A}\t"`],
  ];
  for (const [label, value] of quotedEnv) {
    test(`removes one pair of matching surrounding quotes from HEVY_API_KEY: ${label}`, () => {
      const s = freshState();
      writeText(s.secretsFile, `HEVY_API_KEY=${KEY_B}\n`);
      assertLoaded(load({ HEVY_API_KEY: value }, s), { key: KEY_A, source: 'env', problem: null }, `loadKey with ${label}`);
    });
  }

  const keptQuotes = [
    ['only one pair of quotes is removed', `""${KEY_A}""`, `"${KEY_A}"`],
    ['only the outer pair of mixed quotes is removed', `'"${KEY_A}"'`, `"${KEY_A}"`],
    ['an unmatched leading quote is kept', `"${KEY_A}`, `"${KEY_A}`],
    ['an unmatched trailing quote is kept', `${KEY_A}'`, `${KEY_A}'`],
    ['different opening and closing quotes are kept', `"${KEY_A}'`, `"${KEY_A}'`],
    ['an internal quote is kept', `${KEY_A.slice(0, 8)}"${KEY_A.slice(8)}`, `${KEY_A.slice(0, 8)}"${KEY_A.slice(8)}`],
    ['a lone quote is kept', '"', '"'],
  ];
  for (const [label, value, expected] of keptQuotes) {
    test(`HEVY_API_KEY quote removal: ${label}`, () => {
      const s = freshState();
      const loaded = load({ HEVY_API_KEY: value }, s);
      assert.equal(loaded.source, 'env', `${label}: source`);
      assert.equal(loaded.problem, null, `${label}: problem`);
      assert.ok(loaded.key === expected, `${label}: the key is not the expected text (length ${loaded.key?.length})`);
    });
  }

  for (const [label, value] of [['empty double quotes', '""'], ['empty single quotes', "''"], ['quoted whitespace', '" \t "']]) {
    test(`a HEVY_API_KEY of ${label} is treated as missing, so the secrets file is used`, () => {
      const s = freshState();
      writeText(s.secretsFile, `HEVY_API_KEY=${KEY_B}\n`);
      assertLoaded(load({ HEVY_API_KEY: value }, s), { key: KEY_B, source: 'file', problem: null }, `loadKey with ${label}`);
    });
  }

  test('HEVY_API_KEY wins over a key in .secrets/hevy.env', () => {
    const s = freshState();
    writeText(s.secretsFile, `HEVY_API_KEY=${KEY_B}\n`);
    assertLoaded(load({ HEVY_API_KEY: KEY_A }, s), { key: KEY_A, source: 'env', problem: null });
  });

  test('an empty HEVY_API_KEY is treated as missing, so the secrets file is used', () => {
    const s = freshState();
    writeText(s.secretsFile, `HEVY_API_KEY=${KEY_B}\n`);
    assertLoaded(load({ HEVY_API_KEY: '' }, s), { key: KEY_B, source: 'file', problem: null });
  });

  test('a whitespace-only HEVY_API_KEY is treated as missing, so the secrets file is used', () => {
    const s = freshState();
    writeText(s.secretsFile, `HEVY_API_KEY=${KEY_B}\n`);
    assertLoaded(load({ HEVY_API_KEY: ' \t\r\n ' }, s), { key: KEY_B, source: 'file', problem: null });
  });

  test('a null or undefined HEVY_API_KEY is treated as missing, so the secrets file is used', () => {
    const s = freshState();
    writeText(s.secretsFile, `HEVY_API_KEY=${KEY_B}\n`);
    assertLoaded(load({ HEVY_API_KEY: null }, s), { key: KEY_B, source: 'file', problem: null });
    assertLoaded(load({ HEVY_API_KEY: undefined }, s), { key: KEY_B, source: 'file', problem: null });
  });

  test('an environment without HEVY_API_KEY falls through to the secrets file', () => {
    const s = freshState();
    writeText(s.secretsFile, `HEVY_API_KEY=${KEY_B}\n`);
    assertLoaded(load({}, s), { key: KEY_B, source: 'file', problem: null });
  });

  test('only HEVY_API_KEY is read from the environment, not similarly named variables', () => {
    const s = freshState();
    const env = { HEVY_KEY: KEY_SENTINEL, HEVY_API_TOKEN: KEY_SENTINEL, API_KEY: KEY_SENTINEL, HEVY_API_KEY_OLD: KEY_SENTINEL };
    assertLoaded(load(env, s), { key: null, source: 'none', problem: null });
  });

  test('with HEVY_API_KEY set, an unreadable secrets file is not consulted and reports no problem', () => {
    const s = freshState();
    fs.mkdirSync(s.secretsFile);
    assertLoaded(load({ HEVY_API_KEY: KEY_A }, s), { key: KEY_A, source: 'env', problem: null });
  });

  test('with neither source, returns key null, source "none" and no problem', () => {
    const s = freshState();
    assertLoaded(load({}, s), { key: null, source: 'none', problem: null });
  });

  test('a missing .secrets folder is the same as no secrets file, and loadKey creates nothing', () => {
    const s = freshState({ secretsDir: false, tmpDir: false });
    assertLoaded(load({}, s), { key: null, source: 'none', problem: null });
    assert.equal(fs.existsSync(s.paths.secrets), false, 'loadKey does not create the .secrets folder');
    assert.equal(fs.existsSync(s.paths.tmp), false, 'loadKey does not create the .tmp folder');
  });

  test('reads only the env object it is given, never process.env or process.argv', () => {
    const s = freshState();
    const savedArgv = process.argv;
    process.env.HEVY_API_KEY = KEY_SENTINEL;
    process.argv = [...savedArgv, '--key', KEY_SENTINEL, `--api-key=${KEY_SENTINEL}`, KEY_SENTINEL];
    let result;
    try {
      result = load({}, s);
    } finally {
      delete process.env.HEVY_API_KEY;
      process.argv = savedArgv;
    }
    assertLoaded(result, { key: null, source: 'none', problem: null });
  });

  test('never takes a key from any file but the state folder\'s .secrets/hevy.env', () => {
    const s = freshState();
    writeText(s.keyInbox, `${KEY_B}\n`);
    writeText(path.join(s.root, '.secrets', 'hevy.env'), `HEVY_API_KEY=${KEY_B}\n`);
    writeText(path.join(s.root, '.env'), `HEVY_API_KEY=${KEY_B}\n`);
    writeText(path.join(s.state, '.env'), `HEVY_API_KEY=${KEY_B}\n`);
    writeText(path.join(s.paths.secrets, 'hevy.env.bak'), `HEVY_API_KEY=${KEY_B}\n`);
    writeText(path.join(s.paths.secrets, '.env'), `HEVY_API_KEY=${KEY_B}\n`);
    writeText(path.join(s.paths.secrets, 'other.env'), `${KEY_B}\n`);
    writeText(path.join(s.paths.tmp, 'hevy.env'), `HEVY_API_KEY=${KEY_B}\n`);
    writeText(path.join(s.paths.inbox, 'key.txt'), `${KEY_B}\n`);
    writeText(path.join(base, 'process-env-state', '.secrets', 'hevy.env'), `HEVY_API_KEY=${KEY_B}\n`);
    assert.equal(process.cwd(), base);
    writeText(path.join(base, '.secrets', 'hevy.env'), `HEVY_API_KEY=${KEY_B}\n`);
    writeText(path.join(base, '.env'), `HEVY_API_KEY=${KEY_B}\n`);
    try {
      assertLoaded(load({}, s), { key: null, source: 'none', problem: null });
    } finally {
      fs.rmSync(path.join(base, 'process-env-state'), { recursive: true, force: true });
      fs.rmSync(path.join(base, '.secrets'), { recursive: true, force: true });
      fs.rmSync(path.join(base, '.env'), { force: true });
    }
  });

  test('leaves the secrets file byte-identical', () => {
    const s = freshState();
    writeText(s.secretsFile, `# my key\r\nexport HEVY_API_KEY="${KEY_A}"\r\n`);
    const before = fs.readFileSync(s.secretsFile);
    assertLoaded(load({}, s), { key: KEY_A, source: 'file', problem: null });
    assert.deepEqual(fs.readFileSync(s.secretsFile), before);
  });
});

describe('loadKey: secrets file formats (DESIGN 4.2, D-002, section 2 "Files read")', () => {
  const formats = [
    ['a HEVY_API_KEY= line', `HEVY_API_KEY=${KEY_A}\n`],
    ['an export prefix', `export HEVY_API_KEY=${KEY_A}\n`],
    ['double quotes', `HEVY_API_KEY="${KEY_A}"\n`],
    ['single quotes', `HEVY_API_KEY='${KEY_A}'\n`],
    ['an export prefix with double quotes', `export HEVY_API_KEY="${KEY_A}"\n`],
    ['a bare key on its own line', `${KEY_A}\n`],
    ['a HEVY_API_KEY= line with CRLF line endings', `# key\r\nHEVY_API_KEY=${KEY_A}\r\n`],
    ['a bare key with CRLF line endings', `# key\r\n${KEY_A}\r\n`],
    ['a file without a trailing newline', `HEVY_API_KEY=${KEY_A}`],
    ['trailing whitespace after the value', `HEVY_API_KEY=${KEY_A}   \t\n`],
    ['trailing whitespace after a bare key', `${KEY_A} \t\n`],
    [
      'comment lines (including non-ASCII text) and blank lines before the key line',
      `# Paste your key below. Schlüssel hier einfügen.\n\n   \n# another comment\nHEVY_API_KEY=${KEY_A}\n`,
    ],
    ['another setting before the key line', `OTHER_SETTING=1\nHEVY_API_KEY=${KEY_A}\n`],
    ['two HEVY_API_KEY= lines: the first one wins', `HEVY_API_KEY=${KEY_A}\nHEVY_API_KEY=${KEY_B}\n`],
    ['a commented-out key line before the real one', `# HEVY_API_KEY=${KEY_B}\nHEVY_API_KEY=${KEY_A}\n`],
    ['a longer variable name (HEVY_API_KEY_OLD=) before the real line', `HEVY_API_KEY_OLD=${KEY_B}\nHEVY_API_KEY=${KEY_A}\n`],
  ];
  for (const [label, content] of formats) {
    test(`reads ${label}`, () => {
      const s = freshState();
      writeText(s.secretsFile, content);
      assertLoaded(load({}, s), { key: KEY_A, source: 'file', problem: null }, `loadKey with ${label}`);
    });
  }
});

describe('loadKey: problems with the secrets file (DESIGN 4.2)', () => {
  const noKeyLine = [
    ['an empty file', ''],
    ['comments and blank lines only', '# only a comment\n\n   \n'],
    ['the key-file template with nothing after HEVY_API_KEY=', '# Paste your Hevy API key after the equals sign.\nHEVY_API_KEY=\n'],
    ['HEVY_API_KEY= followed by whitespace only', 'HEVY_API_KEY=   \t\n'],
    ['HEVY_API_KEY= with empty double quotes', 'HEVY_API_KEY=""\n'],
    ['HEVY_API_KEY= with empty single quotes', "HEVY_API_KEY=''\n"],
    ['a key only inside a comment', `# HEVY_API_KEY=${KEY_A}\n# ${KEY_A}\n`],
    ['other settings and prose without a key', 'OTHER_SETTING=1\npaste the key on the line above\n'],
  ];
  for (const [label, content] of noKeyLine) {
    test(`${label} gives key null, source "none" and FILE_NO_KEY_LINE`, () => {
      const s = freshState();
      writeText(s.secretsFile, content);
      assertLoaded(load({}, s), { key: null, source: 'none', problem: 'FILE_NO_KEY_LINE' }, `loadKey with ${label}`);
    });
  }

  test('a secrets path that cannot be read as a file (a folder named hevy.env) gives FILE_UNREADABLE', () => {
    const s = freshState();
    fs.mkdirSync(s.secretsFile);
    assertLoaded(load({}, s), { key: null, source: 'none', problem: 'FILE_UNREADABLE' });
  });

  test(
    'a secrets file without read permission gives FILE_UNREADABLE',
    { skip: process.platform === 'win32' || process.getuid?.() === 0 ? 'needs POSIX permissions and a non-root user' : false },
    () => {
      const s = freshState();
      writeText(s.secretsFile, `HEVY_API_KEY=${KEY_A}\n`);
      fs.chmodSync(s.secretsFile, 0o000);
      let result;
      try {
        result = load({}, s);
      } finally {
        fs.chmodSync(s.secretsFile, 0o600);
      }
      assertLoaded(result, { key: null, source: 'none', problem: 'FILE_UNREADABLE' });
    },
  );
});

describe('isPlausibleKey (DESIGN 4.2: 20 to 200 characters of [A-Za-z0-9-], no whitespace)', () => {
  const pattern = 'Ab3-'.repeat(50);

  test('accepts UUID-shaped keys like the ones Hevy issues', () => {
    assert.equal(isPlausibleKey(KEY_A), true);
    assert.equal(isPlausibleKey(KEY_B), true);
    assert.equal(isPlausibleKey('00000000-0000-0000-0000-000000000000'), true);
  });

  test('accepts any mix of upper-case and lower-case letters, digits and hyphens', () => {
    assert.equal(isPlausibleKey('ABCDEFGHIJKLMNOPQRSTUVWXYZ'), true);
    assert.equal(isPlausibleKey('abcdefghijklmnopqrstuvwxyz'), true);
    assert.equal(isPlausibleKey('01234567890123456789'), true);
    assert.equal(isPlausibleKey('-aB3-cD4-eF5-gH6-iJ7-'), true);
  });

  test('length bounds: 20 and 200 characters are accepted, 19 and 201 are not', () => {
    assert.equal(isPlausibleKey(pattern.slice(0, 19)), false);
    assert.equal(isPlausibleKey(pattern.slice(0, 20)), true);
    assert.equal(isPlausibleKey(pattern.slice(0, 200)), true);
    assert.equal(isPlausibleKey(`${pattern}A`), false);
  });

  test('rejects the empty string', () => {
    assert.equal(isPlausibleKey(''), false);
  });

  test('rejects whitespace anywhere: leading, trailing, inside, a newline or a tab', () => {
    for (const candidate of [` ${KEY_A}`, `${KEY_A} `, `${KEY_A}\n`, `${KEY_A}\r\n`, `\t${KEY_A}`, KEY_A.replace('-', ' '), KEY_A.replace('-', '\t')]) {
      assert.equal(isPlausibleKey(candidate), false, `whitespace in ${JSON.stringify(candidate)}`);
    }
  });

  test('rejects every character outside [A-Za-z0-9-]', () => {
    for (const ch of ['_', '.', '+', '/', '=', ':', '"', "'", '@', '%', '~', 'é', 'а', '０', 'ß', '\u0000']) {
      const candidate = `${KEY_A.slice(0, 18)}${ch}${KEY_A.slice(18)}`;
      assert.equal(isPlausibleKey(candidate), false, `character ${JSON.stringify(ch)}`);
    }
  });

  test('returns booleans', () => {
    assert.equal(typeof isPlausibleKey(KEY_A), 'boolean');
    assert.equal(typeof isPlausibleKey('short'), 'boolean');
  });
});

describe('maskKey (DESIGN 4.2: "****" plus the last 4 characters from 12 characters up, else "****")', () => {
  test('shows **** plus the last four characters of a UUID key', () => {
    assert.equal(maskKey(KEY_A), MASK_A);
    assert.equal(maskKey(KEY_B), MASK_B);
  });

  test('masks a 12-character key as **** plus its last four', () => {
    assert.equal(maskKey('abcdefghijkl'), '****ijkl');
  });

  test('masks keys shorter than 12 characters as **** only', () => {
    for (const key of ['abcdefghijk', 'abcd', 'a', '']) assert.equal(maskKey(key), '****', `length ${key.length}`);
  });

  test('masks a missing key (null) as ****', () => {
    assert.equal(maskKey(null), '****');
  });

  test('never reveals more than the last four characters, for every length from 0 to 64', () => {
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-Q';
    for (let n = 0; n <= alphabet.length; n += 1) {
      const key = alphabet.slice(0, n);
      const expected = n >= 12 ? `****${alphabet.slice(n - 4, n)}` : '****';
      assert.equal(maskKey(key), expected, `length ${n}`);
    }
  });
});

describe('redact (DESIGN 4.2 and 7.7)', () => {
  test('replaces the key inside error text with maskKey(key)', () => {
    assert.equal(
      redact(`Hevy rejected the api-key header ${KEY_A} (401)`, KEY_A),
      `Hevy rejected the api-key header ${MASK_A} (401)`,
    );
  });

  test('replaces every occurrence, and only the given key', () => {
    assert.equal(
      redact(`${KEY_A} then ${KEY_A}${KEY_A} and ${KEY_B}`, KEY_A),
      `${MASK_A} then ${MASK_A}${MASK_A} and ${KEY_B}`,
    );
  });

  test('replaces the key inside a JSON document, which stays valid JSON', () => {
    const doc = {
      ok: false,
      command: 'connect',
      error: {
        code: 'HEVY_KEY_INVALID',
        message: `Hevy rejected the API key ${KEY_A}.`,
        details: { header: KEY_A, list: [KEY_A, 'x'], [KEY_A]: true },
      },
    };
    const masked = {
      ok: false,
      command: 'connect',
      error: {
        code: 'HEVY_KEY_INVALID',
        message: `Hevy rejected the API key ${MASK_A}.`,
        details: { header: MASK_A, list: [MASK_A, 'x'], [MASK_A]: true },
      },
    };
    for (const indent of [undefined, 2]) {
      const out = redact(JSON.stringify(doc, null, indent), KEY_A);
      assert.equal(out, JSON.stringify(masked, null, indent));
      assert.deepEqual(JSON.parse(out), masked);
    }
  });

  test('replaces the key inside a multi-line stack trace', () => {
    const stack = `Error: request failed for ${KEY_A}\n    at send (file:///engine/hevy/client.mjs:10:5)\n    key=${KEY_A}`;
    assert.equal(
      redact(stack, KEY_A),
      `Error: request failed for ${MASK_A}\n    at send (file:///engine/hevy/client.mjs:10:5)\n    key=${MASK_A}`,
    );
  });

  // The test keys use only characters that encodeURIComponent and form encoding (URLSearchParams) write the same way, so
  // the test holds for either reading of "its URL-encoded form".
  test('replaces the URL-encoded form of the key as well as the key itself', () => {
    const key = 'Kq7+Lm/Np9=Rs3Tu5Vw8Xy1z';
    assert.equal(key.length, 24);
    assert.equal(encodeURIComponent(key), 'Kq7%2BLm%2FNp9%3DRs3Tu5Vw8Xy1z');
    assert.equal(new URLSearchParams({ k: key }).toString(), 'k=Kq7%2BLm%2FNp9%3DRs3Tu5Vw8Xy1z');
    assert.equal(
      redact('GET /v1/user/info?api-key=Kq7%2BLm%2FNp9%3DRs3Tu5Vw8Xy1z&page=1', key),
      'GET /v1/user/info?api-key=****Xy1z&page=1',
    );
    assert.equal(
      redact(`key "${key}" and Kq7%2BLm%2FNp9%3DRs3Tu5Vw8Xy1z`, key),
      'key "****Xy1z" and ****Xy1z',
    );
  });

  test('replaces a run of 32 or more characters that equals a substring of the key', () => {
    assert.equal(KEY_A.slice(4).length, 32);
    assert.equal(redact(`id=${KEY_A.slice(4)};`, KEY_A), `id=${MASK_A};`);
    assert.equal(KEY_A.slice(0, 32).length, 32);
    assert.equal(redact(`id=${KEY_A.slice(0, 32)};`, KEY_A), `id=${MASK_A};`);
    assert.equal(KEY_A.slice(2, 35).length, 33);
    assert.equal(redact(`id=${KEY_A.slice(2, 35)};`, KEY_A), `id=${MASK_A};`);
  });

  test('replaces a 32-character run of the key even when other letters touch it', () => {
    assert.equal(redact(`zz${KEY_A.slice(4)}zz`, KEY_A), `zz${MASK_A}zz`);
  });

  test('leaves runs of 31 characters or fewer alone', () => {
    assert.equal(KEY_A.slice(5).length, 31);
    assert.equal(redact(`id=${KEY_A.slice(5)};`, KEY_A), `id=${KEY_A.slice(5)};`);
    assert.equal(redact(`id=${KEY_A.slice(0, 31)};`, KEY_A), `id=${KEY_A.slice(0, 31)};`);
  });

  test('replaces a fragment of the key inside JSON', () => {
    assert.equal(redact(JSON.stringify({ id: KEY_A.slice(3) }), KEY_A), '{"id":"****6a7b"}');
  });

  test('uses the short mask **** for a key under 12 characters', () => {
    assert.equal(redact('a=shortkey1;', 'shortkey1'), 'a=****;');
  });

  test('treats the key as literal text, not as a regular expression', () => {
    assert.equal(redact('abcXdefXghiXjkl abc.def.ghi.jkl', 'abc.def.ghi.jkl'), 'abcXdefXghiXjkl ****.jkl');
    const key = 'k3y.with[brackets]{x}*+?|^';
    assert.equal(key.length, 26);
    const encoded = 'k3y.with%5Bbrackets%5D%7Bx%7D*%2B%3F%7C%5E';
    assert.equal(encodeURIComponent(key), encoded);
    assert.equal(new URLSearchParams({ k: key }).toString(), `k=${encoded}`);
    assert.equal(redact(`a ${key} b ${encoded} c`, key), 'a ****+?|^ b ****+?|^ c');
    assert.equal(redact('k3yXwith[brackets]{x}*+?|^ k3y.withb{x}xxx', key), 'k3yXwith[brackets]{x}*+?|^ k3y.withb{x}xxx');
  });

  test('replaces two different 32-character fragments of the key in the same text', () => {
    const text = `a=${KEY_A.slice(0, 32)} b=${KEY_A.slice(4)} c=${KEY_A.slice(5)}`;
    assert.equal(redact(text, KEY_A), `a=${MASK_A} b=${MASK_A} c=${KEY_A.slice(5)}`);
  });

  test('inserts the mask literally even when the key ends in "$&" (no replacement patterns)', () => {
    assert.equal(redact('k=abcdefghij$&;', 'abcdefghij$&'), 'k=****ij$&;');
    assert.equal(redact("k=abcdefghij$';", "abcdefghij$'"), "k=****ij$';");
  });

  test('returns text that does not contain the key unchanged', () => {
    const text = 'Hevy could not be reached (offline or blocked). Schlüssel: none.';
    assert.equal(redact(text, KEY_A), text);
    assert.equal(redact('', KEY_A), '');
  });

  test('returns the text unchanged when there is no key (null or empty)', () => {
    const text = `nothing to hide ${KEY_A}`;
    assert.equal(redact(text, null), text);
    assert.equal(redact(text, ''), text);
  });

  test('is idempotent', () => {
    for (const text of [`x ${KEY_A} y`, `id=${KEY_A.slice(3)}`, JSON.stringify({ k: KEY_A, f: KEY_A.slice(0, 33) })]) {
      const once = redact(text, KEY_A);
      assert.equal(redact(once, KEY_A), once);
      assert.ok(!once.includes(KEY_A));
    }
  });
});

describe('createKeyFile (DESIGN 4.2, 11.6 "store it yourself")', () => {
  test('creates .secrets/hevy.env, and the folder, with an empty HEVY_API_KEY= line and a comment line', () => {
    const s = freshState({ secretsDir: false });
    const result = create(s);
    assert.deepEqual(Object.keys(result).sort(), ['created', 'path']);
    assert.equal(result.created, true);
    assertNamesSecretsFile(result.path, s, 'createKeyFile');
    assert.ok(fs.statSync(s.secretsFile).isFile());
    assert.deepEqual(listDir(s.paths.secrets), ['hevy.env'], 'no temporary file is left in .secrets');
    assertWrittenText(s.secretsFile, 'createKeyFile');
    const text = readText(s.secretsFile);
    const lines = text.split('\n');
    assert.equal(lines.filter((l) => l === 'HEVY_API_KEY=').length, 1, 'exactly one empty HEVY_API_KEY= line');
    assert.ok(lines.some((l) => l.startsWith('#')), 'a comment line');
    for (const line of lines) {
      assert.ok(line === '' || line === 'HEVY_API_KEY=' || line.startsWith('#'), `unexpected template line ${JSON.stringify(line)}`);
    }
    assert.deepEqual(fs.readdirSync(s.root), [], 'nothing is written under the repository root');
  });

  test(
    'creates the file owner-only (0600)',
    { skip: checkModes ? false : 'POSIX file modes' },
    () => {
      const s = freshState();
      assert.equal(create(s).created, true);
      assertOwnerOnly(s.secretsFile, 'createKeyFile');
    },
  );

  test('never overwrites an existing key file', () => {
    const s = freshState();
    writeText(s.secretsFile, `# mine\nHEVY_API_KEY=${KEY_A}\n`);
    const before = fs.readFileSync(s.secretsFile);
    const result = create(s);
    assert.deepEqual(Object.keys(result).sort(), ['created', 'path']);
    assert.equal(result.created, false);
    assertNamesSecretsFile(result.path, s, 'createKeyFile on an existing file');
    assert.deepEqual(fs.readFileSync(s.secretsFile), before);
    assert.deepEqual(listDir(s.paths.secrets), ['hevy.env']);
    assert.ok(!JSON.stringify(result).includes(KEY_A), 'the result never carries the key');
  });

  test('never overwrites an existing empty file', () => {
    const s = freshState();
    writeText(s.secretsFile, '');
    assert.equal(create(s).created, false);
    assert.equal(readText(s.secretsFile), '');
  });

  test('a second call leaves the template it created alone', () => {
    const s = freshState();
    assert.equal(create(s).created, true);
    const before = fs.readFileSync(s.secretsFile);
    assert.equal(create(s).created, false);
    assert.deepEqual(fs.readFileSync(s.secretsFile), before);
  });

  test('the template loads as no key (FILE_NO_KEY_LINE); once the key is typed after "=", it loads from the file', () => {
    const s = freshState();
    create(s);
    assertLoaded(load({}, s), { key: null, source: 'none', problem: 'FILE_NO_KEY_LINE' });
    const filled = readText(s.secretsFile).replace(/^HEVY_API_KEY=$/m, `HEVY_API_KEY=${KEY_A}`);
    writeText(s.secretsFile, filled);
    assertLoaded(load({}, s), { key: KEY_A, source: 'file', problem: null });
  });
});

describe('storeKeyFromInbox: success (DESIGN 4.2, 11.6 "paste it here", R-10-012)', () => {
  test('stores the pasted key in .secrets/hevy.env and returns only the masked form', () => {
    const s = freshState();
    writeText(s.keyInbox, `${KEY_A}\n`);
    const result = store(s, false);
    assert.deepEqual(result, { stored: true, masked: MASK_A });
    const text = readText(s.secretsFile);
    assert.ok(text.split('\n').includes(`HEVY_API_KEY=${KEY_A}`), 'a HEVY_API_KEY=<key> line (DESIGN 3)');
    assert.equal(text.split(KEY_A).length - 1, 1, 'the key appears once');
    assertWrittenText(s.secretsFile, 'storeKeyFromInbox');
    assert.equal(fs.existsSync(s.keyInbox), false, 'the inbox is deleted');
    assert.deepEqual(listDir(s.paths.tmp), [], 'nothing is left in .tmp');
    assert.deepEqual(listDir(s.paths.secrets), ['hevy.env'], 'no temporary file is left in .secrets');
    assert.deepEqual(fs.readdirSync(s.root), [], 'nothing is written under the repository root');
  });

  test('the stored key loads back from the file', () => {
    const s = freshState();
    writeText(s.keyInbox, `${KEY_A}\n`);
    store(s, false);
    assertLoaded(load({}, s), { key: KEY_A, source: 'file', problem: null });
  });

  test('creates the .secrets folder when it does not exist yet (a fresh clone)', () => {
    const s = freshState({ secretsDir: false });
    writeText(s.keyInbox, `${KEY_A}\n`);
    assert.deepEqual(store(s, false), { stored: true, masked: MASK_A });
    assertLoaded(load({}, s), { key: KEY_A, source: 'file', problem: null });
  });

  test(
    'writes the secrets file owner-only (0600)',
    { skip: checkModes ? false : 'POSIX file modes' },
    () => {
      const s = freshState();
      writeText(s.keyInbox, `${KEY_A}\n`);
      store(s, false);
      assertOwnerOnly(s.secretsFile, 'storeKeyFromInbox');
    },
  );

  const pastes = [
    ['a trailing LF', `${KEY_A}\n`],
    ['a trailing CRLF', `${KEY_A}\r\n`],
    ['surrounding spaces', `  ${KEY_A}  \n`],
    ['no trailing newline', KEY_A],
  ];
  for (const [label, content] of pastes) {
    test(`accepts a pasted key with ${label}`, () => {
      const s = freshState();
      writeText(s.keyInbox, content);
      assert.deepEqual(store(s, false), { stored: true, masked: MASK_A });
      assert.ok(readText(s.secretsFile).split('\n').includes(`HEVY_API_KEY=${KEY_A}`));
      assert.equal(fs.existsSync(s.keyInbox), false);
    });
  }

  test('writes the key nowhere but the secrets file', () => {
    const s = freshState();
    writeText(s.keyInbox, `${KEY_A}\n`);
    const result = store(s, false);
    assert.ok(!JSON.stringify(result).includes(KEY_A), 'the result carries the mask only');
    assert.deepEqual(filesContaining(s.dir, KEY_A), [s.secretsFile]);
  });

  test('overwrites the inbox with zeros and deletes it after a success', () => {
    const s = freshState();
    writeText(s.keyInbox, `${KEY_A}\n`);
    const witness = plantWitness(s, s.keyInbox);
    store(s, false);
    assert.equal(fs.existsSync(s.keyInbox), false);
    assertZeroed(witness, 'success');
  });

  test('replace: true replaces the stored key and leaves the file owner-only', () => {
    const s = freshState();
    writeText(s.secretsFile, `HEVY_API_KEY=${KEY_B}\n`);
    if (checkModes) fs.chmodSync(s.secretsFile, 0o644);
    writeText(s.keyInbox, `${KEY_A}\n`);
    const witness = plantWitness(s, s.keyInbox);
    assert.deepEqual(store(s, true), { stored: true, masked: MASK_A });
    const text = readText(s.secretsFile);
    assert.ok(text.split('\n').includes(`HEVY_API_KEY=${KEY_A}`));
    assert.ok(!text.includes(KEY_B), 'the old key is gone');
    assertOwnerOnly(s.secretsFile, 'storeKeyFromInbox with replace');
    assert.equal(fs.existsSync(s.keyInbox), false);
    assertZeroed(witness, 'replace');
    assertLoaded(load({}, s), { key: KEY_A, source: 'file', problem: null });
  });

  test('replace: true also stores a key when no key file exists', () => {
    const s = freshState();
    writeText(s.keyInbox, `${KEY_A}\n`);
    assert.deepEqual(store(s, true), { stored: true, masked: MASK_A });
    assertLoaded(load({}, s), { key: KEY_A, source: 'file', problem: null });
  });

  test('without replace, fills key-file\'s empty template (FILE_NO_KEY_LINE), owner-only, and wipes the inbox', () => {
    const s = freshState({ secretsDir: false });
    assert.equal(create(s).created, true);
    assertLoaded(load({}, s), { key: null, source: 'none', problem: 'FILE_NO_KEY_LINE' });
    if (checkModes) fs.chmodSync(s.secretsFile, 0o644);
    writeText(s.keyInbox, `${KEY_A}\n`);
    const witness = plantWitness(s, s.keyInbox);
    assert.deepEqual(store(s, false), { stored: true, masked: MASK_A });
    assert.ok(readText(s.secretsFile).split('\n').includes(`HEVY_API_KEY=${KEY_A}`));
    assertWrittenText(s.secretsFile, 'storeKeyFromInbox filling the template');
    assertOwnerOnly(s.secretsFile, 'storeKeyFromInbox filling the template');
    assert.deepEqual(listDir(s.paths.secrets), ['hevy.env'], 'no temporary file is left in .secrets');
    assert.equal(fs.existsSync(s.keyInbox), false, 'the inbox is deleted');
    assertZeroed(witness, 'filling the template');
    assertLoaded(load({}, s), { key: KEY_A, source: 'file', problem: null });
    assert.deepEqual(filesContaining(s.dir, KEY_A), [s.secretsFile]);
  });

  const keyless = [
    ['an empty file', ''],
    ['comments and blank lines only', '# only a comment\n\n'],
    ['HEVY_API_KEY= with empty quotes', 'HEVY_API_KEY=""\n'],
    ['a key only inside a comment', `# HEVY_API_KEY=${KEY_B}\n`],
  ];
  for (const [label, content] of keyless) {
    test(`without replace, replaces a readable key file that holds no key: ${label}`, () => {
      const s = freshState();
      writeText(s.secretsFile, content);
      writeText(s.keyInbox, `${KEY_A}\n`);
      assert.deepEqual(store(s, false), { stored: true, masked: MASK_A });
      assertLoaded(load({}, s), { key: KEY_A, source: 'file', problem: null }, `loadKey after filling ${label}`);
      assert.equal(fs.existsSync(s.keyInbox), false, 'the inbox is deleted');
      assert.deepEqual(listDir(s.paths.secrets), ['hevy.env']);
    });
  }

  test('without replace, a keyless key file that is a symbolic link is replaced, never written through', (t) => {
    const s = freshState();
    const target = path.join(s.dir, 'outside', 'hevy.env');
    writeText(target, 'HEVY_API_KEY=\n');
    try {
      fs.symlinkSync(target, s.secretsFile, 'file');
    } catch (err) {
      if (err.code === 'EPERM' || err.code === 'EACCES') return t.skip('symbolic links cannot be created here');
      throw err;
    }
    assertLoaded(load({}, s), { key: null, source: 'none', problem: 'FILE_NO_KEY_LINE' });
    writeText(s.keyInbox, `${KEY_A}\n`);
    assert.deepEqual(store(s, false), { stored: true, masked: MASK_A });
    assert.equal(readText(target), 'HEVY_API_KEY=\n', 'the link\'s target is byte-identical');
    assert.ok(fs.lstatSync(s.secretsFile).isFile(), 'the key file is now a regular file');
    assertOwnerOnly(s.secretsFile, 'storeKeyFromInbox replacing a link');
    assertLoaded(load({}, s), { key: KEY_A, source: 'file', problem: null });
    assert.deepEqual(filesContaining(s.dir, KEY_A), [s.secretsFile]);
    return undefined;
  });
});

describe('storeKeyFromInbox: refusals, each wiping the inbox (DESIGN 4.2, 5.1)', () => {
  test('KEY_INBOX_MISSING when there is no inbox; nothing is written', () => {
    for (const tmpDir of [true, false]) {
      const s = freshState({ tmpDir });
      const err = thrown(() => store(s, false), 'storeKeyFromInbox without an inbox');
      assertEngineError(err, 'KEY_INBOX_MISSING');
      assert.equal(fs.existsSync(s.secretsFile), false, 'no secrets file is created');
    }
  });

  test('KEY_INBOX_MISSING leaves an existing key file untouched, even with replace', () => {
    const s = freshState();
    writeText(s.secretsFile, `HEVY_API_KEY=${KEY_B}\n`);
    const before = fs.readFileSync(s.secretsFile);
    assertEngineError(thrown(() => store(s, true), 'storeKeyFromInbox'), 'KEY_INBOX_MISSING', { secrets: [KEY_B] });
    assert.deepEqual(fs.readFileSync(s.secretsFile), before);
  });

  for (const paste of IMPLAUSIBLE_PASTES) {
    test(`KEY_IMPLAUSIBLE for ${paste.label}: never quotes the text, wipes the inbox, writes nothing`, () => {
      const s = freshState();
      writeText(s.keyInbox, `${paste.text}\n`);
      const witness = plantWitness(s, s.keyInbox);
      const err = thrown(() => store(s, false), 'storeKeyFromInbox');
      assertEngineError(err, 'KEY_IMPLAUSIBLE', { secrets: [paste.text, ...paste.tokens] });
      assert.equal(fs.existsSync(s.keyInbox), false, 'the inbox is deleted');
      assertZeroed(witness, `KEY_IMPLAUSIBLE (${paste.label})`);
      assert.equal(fs.existsSync(s.secretsFile), false, 'no secrets file is created');
      assert.deepEqual(listDir(s.paths.secrets), [], 'nothing is written to .secrets');
      assert.deepEqual(listDir(s.paths.tmp), [], 'nothing is left in .tmp');
    });
  }

  test('KEY_IMPLAUSIBLE leaves an existing key file untouched, even with replace', () => {
    const s = freshState();
    writeText(s.secretsFile, `HEVY_API_KEY=${KEY_B}\n`);
    const before = fs.readFileSync(s.secretsFile);
    writeText(s.keyInbox, `${IMPLAUSIBLE_PASTES[0].text}\n`);
    const err = thrown(() => store(s, true), 'storeKeyFromInbox');
    assertEngineError(err, 'KEY_IMPLAUSIBLE', { secrets: [IMPLAUSIBLE_PASTES[0].text, KEY_B] });
    assert.deepEqual(fs.readFileSync(s.secretsFile), before);
    assert.equal(fs.existsSync(s.keyInbox), false);
  });

  test('an empty inbox is refused and deleted', () => {
    const s = freshState();
    writeText(s.keyInbox, '');
    const err = thrown(() => store(s, false), 'storeKeyFromInbox');
    assert.ok(err instanceof EngineError, 'an EngineError');
    assert.ok(['KEY_IMPLAUSIBLE', 'KEY_INBOX_MISSING'].includes(err.code), `refused as implausible or missing, not ${err.code}`);
    assert.equal(fs.existsSync(s.keyInbox), false);
    assert.equal(fs.existsSync(s.secretsFile), false);
    assert.deepEqual(listDir(s.paths.tmp), []);
  });

  test('KEY_FILE_EXISTS (exit 5) for an existing key file without replace: file unchanged, inbox wiped', () => {
    const s = freshState();
    writeText(s.secretsFile, `HEVY_API_KEY=${KEY_B}\n`);
    const before = fs.readFileSync(s.secretsFile);
    writeText(s.keyInbox, `${KEY_A}\n`);
    const witness = plantWitness(s, s.keyInbox);
    const err = thrown(() => store(s, false), 'storeKeyFromInbox');
    assertEngineError(err, 'KEY_FILE_EXISTS', { exit: 5, secrets: [KEY_A, KEY_B] });
    assert.deepEqual(fs.readFileSync(s.secretsFile), before);
    assert.deepEqual(listDir(s.paths.secrets), ['hevy.env']);
    assert.equal(fs.existsSync(s.keyInbox), false, 'the inbox is deleted');
    assert.deepEqual(listDir(s.paths.tmp), [], 'nothing is left in .tmp');
    assertZeroed(witness, 'KEY_FILE_EXISTS');
    assertLoaded(load({}, s), { key: KEY_B, source: 'file', problem: null });
    assert.deepEqual(filesContaining(s.dir, KEY_A), [], 'the refused key is left nowhere');
  });

  const keyHolders = [
    ['a bare plausible key', `# mine\n${KEY_B}\n`],
    ['an export line with a quoted key', `export HEVY_API_KEY="${KEY_B}"\n`],
    ['an assigned value that is not a plausible key', 'HEVY_API_KEY=not a key\n'],
  ];
  for (const [label, content] of keyHolders) {
    test(`KEY_FILE_EXISTS without replace for a key file that holds ${label}: file unchanged, inbox wiped`, () => {
      const s = freshState();
      writeText(s.secretsFile, content);
      const before = fs.readFileSync(s.secretsFile);
      writeText(s.keyInbox, `${KEY_A}\n`);
      const witness = plantWitness(s, s.keyInbox);
      assertEngineError(thrown(() => store(s, false), 'storeKeyFromInbox'), 'KEY_FILE_EXISTS', { exit: 5, secrets: [KEY_A, KEY_B] });
      assert.deepEqual(fs.readFileSync(s.secretsFile), before, `${label}: the key file is byte-identical`);
      assert.deepEqual(listDir(s.paths.secrets), ['hevy.env']);
      assert.equal(fs.existsSync(s.keyInbox), false, 'the inbox is deleted');
      assertZeroed(witness, `KEY_FILE_EXISTS (${label})`);
      assert.deepEqual(filesContaining(s.dir, KEY_A), [], 'the refused key is left nowhere');
    });
  }

  test('KEY_FILE_EXISTS without replace for a key file that cannot be read as a regular file (a folder)', () => {
    const s = freshState();
    const inside = path.join(s.secretsFile, 'notes.txt');
    writeText(inside, 'mine\n');
    writeText(s.keyInbox, `${KEY_A}\n`);
    assertEngineError(thrown(() => store(s, false), 'storeKeyFromInbox'), 'KEY_FILE_EXISTS', { exit: 5, secrets: [KEY_A] });
    assert.ok(fs.lstatSync(s.secretsFile).isDirectory(), 'the folder is kept');
    assert.equal(readText(inside), 'mine\n');
    assert.equal(fs.existsSync(s.keyInbox), false, 'the inbox is deleted');
    assert.deepEqual(filesContaining(s.dir, KEY_A), [], 'the refused key is left nowhere');
  });

  test(
    'KEY_FILE_EXISTS without replace for a key file without read permission: file unchanged, inbox wiped',
    { skip: process.platform === 'win32' || process.getuid?.() === 0 ? 'needs POSIX permissions and a non-root user' : false },
    () => {
      const s = freshState();
      writeText(s.secretsFile, 'HEVY_API_KEY=\n');
      fs.chmodSync(s.secretsFile, 0o000);
      writeText(s.keyInbox, `${KEY_A}\n`);
      let err;
      try {
        err = thrown(() => store(s, false), 'storeKeyFromInbox');
      } finally {
        fs.chmodSync(s.secretsFile, 0o600);
      }
      assertEngineError(err, 'KEY_FILE_EXISTS', { exit: 5, secrets: [KEY_A] });
      assert.equal(readText(s.secretsFile), 'HEVY_API_KEY=\n');
      assert.equal(fs.existsSync(s.keyInbox), false, 'the inbox is deleted');
      assert.deepEqual(filesContaining(s.dir, KEY_A), [], 'the refused key is left nowhere');
    },
  );

  test('a write failure still wipes and deletes the inbox and leaks no key', () => {
    const s = freshState({ secretsDir: false });
    writeText(s.paths.secrets, 'a file where the .secrets folder should be\n');
    writeText(s.keyInbox, `${KEY_A}\n`);
    const witness = plantWitness(s, s.keyInbox);
    const err = thrown(() => store(s, false), 'storeKeyFromInbox with an unwritable secrets folder');
    assertNoSecretIn(err, [KEY_A], 'the write failure');
    assert.equal(fs.existsSync(s.keyInbox), false, 'the inbox is deleted');
    assert.deepEqual(listDir(s.paths.tmp), [], 'nothing is left in .tmp');
    assertZeroed(witness, 'write failure');
    assert.equal(readText(s.paths.secrets), 'a file where the .secrets folder should be\n');
    assert.deepEqual(filesContaining(s.dir, KEY_A), [], 'the key is left nowhere');
  });
});

describe('wipeStaleInbox (DESIGN 4.2, 11.6)', () => {
  test('overwrites and deletes a leftover inbox and reports removed: true', () => {
    const s = freshState();
    writeText(s.keyInbox, `${KEY_A}\n`);
    const witness = plantWitness(s, s.keyInbox);
    assert.deepEqual(wipe(s), { removed: true });
    assert.equal(fs.existsSync(s.keyInbox), false);
    assertZeroed(witness, 'wipeStaleInbox');
    assert.deepEqual(filesContaining(s.dir, KEY_A), []);
  });

  test('touches nothing else in .tmp or .secrets', () => {
    const s = freshState();
    writeText(s.secretsFile, `HEVY_API_KEY=${KEY_B}\n`);
    const other = path.join(s.paths.tmp, 'other.txt');
    writeText(other, 'keep me\n');
    writeText(s.keyInbox, `${KEY_A}\n`);
    const secretsBefore = fs.readFileSync(s.secretsFile);
    assert.deepEqual(wipe(s), { removed: true });
    assert.equal(readText(other), 'keep me\n');
    assert.deepEqual(listDir(s.paths.tmp), ['other.txt']);
    assert.deepEqual(fs.readFileSync(s.secretsFile), secretsBefore);
    assert.deepEqual(listDir(s.paths.secrets), ['hevy.env']);
  });

  test('removes an empty leftover inbox', () => {
    const s = freshState();
    writeText(s.keyInbox, '');
    assert.deepEqual(wipe(s), { removed: true });
    assert.equal(fs.existsSync(s.keyInbox), false);
  });

  test('reports removed: false when there is no inbox', () => {
    const s = freshState();
    assert.deepEqual(wipe(s), { removed: false });
  });

  test('reports removed: false when there is no .tmp folder at all, and does not create one', () => {
    const s = freshState({ tmpDir: false });
    assert.deepEqual(wipe(s), { removed: false });
    assert.equal(fs.existsSync(s.paths.tmp), false);
  });

  test('a second call after a removal reports removed: false', () => {
    const s = freshState();
    writeText(s.keyInbox, `${KEY_A}\n`);
    assert.deepEqual(wipe(s), { removed: true });
    assert.deepEqual(wipe(s), { removed: false });
  });
});

// DESIGN 4.2 never accepts a key from a file other than the two it names (.secrets/hevy.env, .tmp/key-inbox.txt) and
// never overwrites the key file without replace; 4.1 never follows a path outside the state folders. So a link at the
// inbox path is only unlinked, never read or written through. A folder there is not a pasted key left behind, and
// deleting it would delete files the planner never wrote, so it is left alone. A FIFO holds no data and reading or
// writing it would block, so it is refused and unlinked.
describe('an inbox that is not a regular file: a link, a folder or a FIFO (DESIGN 4.2 "Never", 4.1 "Never")', () => {
  const storedKeyTarget = {
    label: 'the stored key file .secrets/hevy.env',
    make: (s) => {
      writeText(s.secretsFile, `HEVY_API_KEY=${KEY_B}\n`);
      return s.secretsFile;
    },
    loaded: { key: KEY_B, source: 'file', problem: null },
  };
  const outsideTargets = [
    {
      label: 'a file outside the state folders that holds a plausible key',
      make: (s) => {
        const target = path.join(s.dir, 'outside', 'pasted-key.txt');
        writeText(target, `${KEY_A}\n`);
        return target;
      },
      loaded: { key: null, source: 'none', problem: null },
    },
    {
      label: 'a missing file (a dangling link)',
      make: (s) => {
        const target = path.join(s.dir, 'outside', 'absent.txt');
        fs.mkdirSync(path.dirname(target), { recursive: true });
        return target;
      },
      loaded: { key: null, source: 'none', problem: null },
    },
  ];

  for (const target of outsideTargets) {
    test(`storeKeyFromInbox refuses a link to ${target.label} with KEY_INBOX_MISSING and only unlinks it`, (t) => {
      const s = freshState();
      const file = target.make(s);
      const before = snapshot(file);
      if (!linkInboxOrSkip(t, s, file)) return;
      const err = thrown(() => store(s, false), 'storeKeyFromInbox with a linked inbox');
      assertEngineError(err, 'KEY_INBOX_MISSING', { secrets: [KEY_A] });
      assert.equal(entryExists(s.keyInbox), false, 'the link is deleted, as the inbox is on every outcome');
      assert.deepEqual(listDir(s.paths.tmp), [], 'nothing is left in .tmp');
      assertUnchanged(file, before, target.label);
      assert.deepEqual(listDir(s.paths.secrets), [], 'no key is taken from a file other than the two named');
      assertLoaded(load({}, s), target.loaded);
    });
  }

  test('storeKeyFromInbox refuses a link to the stored key file, with or without replace, and the key survives', (t) => {
    for (const replace of [true, false]) {
      const s = freshState();
      const file = storedKeyTarget.make(s);
      const before = fs.readFileSync(file);
      if (!linkInboxOrSkip(t, s, file)) return;
      const label = `replace: ${replace}`;
      const err = thrown(() => store(s, replace), `storeKeyFromInbox with the inbox linked to the key file (${label})`);
      // Without replace, DESIGN 4.2 does not say whether the inbox or the existing key file is checked first.
      const codes = replace ? ['KEY_INBOX_MISSING'] : ['KEY_INBOX_MISSING', 'KEY_FILE_EXISTS'];
      assert.ok(codes.includes(err?.code), `${label}: refused with ${codes.join(' or ')}, not ${err?.code}`);
      assertEngineError(err, err.code, { secrets: [KEY_B] });
      assert.deepEqual(fs.readFileSync(file), before, `${label}: the stored key file is byte-identical`);
      assertLoaded(load({}, s), storedKeyTarget.loaded, `${label}: loadKey`);
      assert.equal(entryExists(s.keyInbox), false, `${label}: the link is deleted`);
      assert.deepEqual(listDir(s.paths.tmp), [], `${label}: nothing is left in .tmp`);
      assert.deepEqual(listDir(s.paths.secrets), ['hevy.env'], `${label}: nothing else is written to .secrets`);
    }
  });

  for (const target of [storedKeyTarget, ...outsideTargets]) {
    test(`wipeStaleInbox unlinks a link to ${target.label} without writing through it and reports removed: true`, (t) => {
      const s = freshState();
      const file = target.make(s);
      const before = snapshot(file);
      if (!linkInboxOrSkip(t, s, file)) return;
      assert.deepEqual(wipe(s), { removed: true });
      assert.equal(entryExists(s.keyInbox), false, 'the link is deleted');
      assert.deepEqual(listDir(s.paths.tmp), [], 'nothing is left in .tmp');
      assertUnchanged(file, before, target.label);
      assertLoaded(load({}, s), target.loaded);
    });
  }

  test('wipeStaleInbox leaves a folder named key-inbox.txt and its contents alone and reports removed: false', () => {
    const s = freshState();
    const inside = path.join(s.keyInbox, 'notes.txt');
    writeText(inside, `${KEY_A}\n`);
    const before = fs.readFileSync(inside);
    assert.deepEqual(wipe(s), { removed: false });
    assert.ok(fs.lstatSync(s.keyInbox).isDirectory(), 'the folder is kept');
    assert.deepEqual(listDir(s.keyInbox), ['notes.txt'], 'its contents are kept');
    assert.deepEqual(fs.readFileSync(inside), before, 'its file is byte-identical');
  });

  test('storeKeyFromInbox refuses a folder named key-inbox.txt with KEY_INBOX_MISSING, takes no key from it, keeps it', () => {
    const s = freshState();
    const inside = path.join(s.keyInbox, 'key.txt');
    writeText(inside, `${KEY_A}\n`);
    const before = fs.readFileSync(inside);
    for (const replace of [false, true]) {
      const err = thrown(() => store(s, replace), `storeKeyFromInbox with a folder inbox (replace: ${replace})`);
      assertEngineError(err, 'KEY_INBOX_MISSING', { secrets: [KEY_A] });
    }
    assert.ok(fs.lstatSync(s.keyInbox).isDirectory(), 'the folder is kept');
    assert.deepEqual(listDir(s.keyInbox), ['key.txt'], 'its contents are kept');
    assert.deepEqual(fs.readFileSync(inside), before, 'its file is byte-identical');
    assert.deepEqual(listDir(s.paths.secrets), [], 'no key is taken from inside the folder');
    assertLoaded(load({}, s), { key: null, source: 'none', problem: null });
  });

  const posixOnly = { skip: process.platform === 'win32' ? 'FIFOs are POSIX only' : false };

  test('storeKeyFromInbox refuses a FIFO with KEY_INBOX_MISSING without blocking on it, and deletes it', posixOnly, (t) => {
    const s = freshState();
    if (!makeFifoOrSkip(t, s.keyInbox)) return;
    const outcome = callInChild(s, 'storeKeyFromInbox');
    assert.equal(outcome.threw, true, 'storeKeyFromInbox refuses the FIFO');
    assert.equal(outcome.engineError, true, `an EngineError, not a raw ${outcome.code} error`);
    assert.equal(outcome.code, 'KEY_INBOX_MISSING');
    assert.ok([1, 2, 3, 4, 5, 6].includes(outcome.exit), `an expected failure (exit 1 to 6), not exit ${outcome.exit}`);
    assert.ok(outcome.message.trim().length > 0, 'a plain-language message');
    assert.equal(entryExists(s.keyInbox), false, 'the FIFO is deleted, as the inbox is on every outcome');
    assert.deepEqual(listDir(s.paths.tmp), [], 'nothing is left in .tmp');
    assert.deepEqual(listDir(s.paths.secrets), [], 'nothing is written to .secrets');
  });

  test('wipeStaleInbox deletes a FIFO without blocking on it and reports removed: true', posixOnly, (t) => {
    const s = freshState();
    if (!makeFifoOrSkip(t, s.keyInbox)) return;
    assert.deepEqual(callInChild(s, 'wipeStaleInbox'), { threw: false, value: { removed: true } });
    assert.equal(entryExists(s.keyInbox), false, 'the FIFO is deleted');
    assert.deepEqual(listDir(s.paths.tmp), [], 'nothing is left in .tmp');
  });
});

describe('the key never leaves through output or results (DESIGN 4.2 "Never", 7.7, R-10-002)', () => {
  test('no export prints anything to stdout, and no result except loadKey\'s carries the key', () => {
    const s = freshState();
    const outputs = [];
    const record = (label, fn) => {
      const run = quietly(fn);
      outputs.push({ label, run });
      return run;
    };
    record('createKeyFile', () => createKeyFile(s.paths));
    fs.rmSync(s.secretsFile, { force: true });
    writeText(s.keyInbox, `${KEY_A}\n`);
    record('storeKeyFromInbox', () => storeKeyFromInbox(s.paths, { replace: false }));
    writeText(s.keyInbox, `${KEY_B}\n`);
    record('storeKeyFromInbox refused', () => storeKeyFromInbox(s.paths, { replace: false }));
    writeText(s.keyInbox, `${KEY_B}\n`);
    record('wipeStaleInbox', () => wipeStaleInbox(s.paths));
    record('loadKey', () => loadKey({}, s.paths));
    record('maskKey', () => maskKey(KEY_A));
    record('redact', () => redact(`x ${KEY_A}`, KEY_A));
    record('isPlausibleKey', () => isPlausibleKey(KEY_A));
    for (const { label, run } of outputs) {
      assert.equal(run.captured.stdout.length, 0, `${label} wrote to stdout`);
      assert.ok(!run.captured.stderr.includes(KEY_A) && !run.captured.stderr.includes(KEY_B), `${label} printed a key`);
      if (label === 'loadKey') continue;
      let serialized;
      try {
        serialized = JSON.stringify(run.threw ? { message: run.error?.message, details: run.error?.details } : run.value);
      } catch {
        serialized = String(run.value);
      }
      assert.ok(!String(serialized).includes(KEY_A) && !String(serialized).includes(KEY_B), `${label}'s result carries a key`);
    }
    const loaded = outputs.find((o) => o.label === 'loadKey').run;
    assertLoaded(loaded.value, { key: KEY_A, source: 'file', problem: null });
    const refused = outputs.find((o) => o.label === 'storeKeyFromInbox refused').run;
    assert.equal(refused.threw, true);
    assert.equal(refused.error?.code, 'KEY_FILE_EXISTS');
  });
});

describe('the three ways to provide a key, end to end (DESIGN 11.6)', () => {
  test('store it yourself: key-file template, then the user fills it in; an environment key still wins', () => {
    const s = freshState({ secretsDir: false, tmpDir: false });
    assertLoaded(load({}, s), { key: null, source: 'none', problem: null });
    assert.equal(create(s).created, true);
    assertLoaded(load({}, s), { key: null, source: 'none', problem: 'FILE_NO_KEY_LINE' });
    writeText(s.secretsFile, readText(s.secretsFile).replace(/^HEVY_API_KEY=$/m, `HEVY_API_KEY=${KEY_A}`));
    assertLoaded(load({}, s), { key: KEY_A, source: 'file', problem: null });
    assertLoaded(load({ HEVY_API_KEY: KEY_B }, s), { key: KEY_B, source: 'env', problem: null });
  });

  test('store it yourself, then paste it here instead: the template is filled by a bare key-store', () => {
    const s = freshState({ secretsDir: false });
    assert.equal(create(s).created, true);
    writeText(s.keyInbox, `${KEY_A}\n`);
    assert.deepEqual(store(s, false), { stored: true, masked: MASK_A });
    assertLoaded(load({}, s), { key: KEY_A, source: 'file', problem: null });
    writeText(s.keyInbox, `${KEY_B}\n`);
    assertEngineError(thrown(() => store(s, false), 'second paste'), 'KEY_FILE_EXISTS', { exit: 5, secrets: [KEY_A, KEY_B] });
    assertLoaded(load({}, s), { key: KEY_A, source: 'file', problem: null });
    assert.deepEqual(filesContaining(s.dir, KEY_B), []);
  });

  test('paste it here: stored, then a replacement is refused without replace and accepted with it', () => {
    const s = freshState({ secretsDir: false });
    writeText(s.keyInbox, `${KEY_A}\n`);
    assert.deepEqual(store(s, false), { stored: true, masked: MASK_A });
    assertLoaded(load({}, s), { key: KEY_A, source: 'file', problem: null });

    writeText(s.keyInbox, `${KEY_B}\n`);
    assertEngineError(thrown(() => store(s, false), 'second paste'), 'KEY_FILE_EXISTS', { exit: 5, secrets: [KEY_A, KEY_B] });
    assert.equal(fs.existsSync(s.keyInbox), false);
    assertLoaded(load({}, s), { key: KEY_A, source: 'file', problem: null });

    writeText(s.keyInbox, `${KEY_B}\n`);
    assert.deepEqual(store(s, true), { stored: true, masked: MASK_B });
    assertLoaded(load({}, s), { key: KEY_B, source: 'file', problem: null });
    assert.deepEqual(filesContaining(s.dir, KEY_B), [s.secretsFile]);
    assert.deepEqual(filesContaining(s.dir, KEY_A), []);
  });

  test('an interrupted paste: the leftover inbox is wiped, never loaded, and cannot be stored later', () => {
    const s = freshState();
    writeText(s.keyInbox, `${KEY_A}\n`);
    assertLoaded(load({}, s), { key: null, source: 'none', problem: null });
    assert.deepEqual(wipe(s), { removed: true });
    assertEngineError(thrown(() => store(s, false), 'key-store after the wipe'), 'KEY_INBOX_MISSING');
    assertLoaded(load({}, s), { key: null, source: 'none', problem: null });
    assert.deepEqual(filesContaining(s.dir, KEY_A), []);
  });
});
