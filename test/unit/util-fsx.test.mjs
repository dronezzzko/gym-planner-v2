import { after, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { syncBuiltinESMExports } from 'node:module';
import * as fsx from '../../engine/util/fsx.mjs';
import * as errors from '../../engine/util/errors.mjs';
import * as canonical from '../../engine/util/canonical.mjs';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const FSX_URL = new URL('../../engine/util/fsx.mjs', import.meta.url).href;
const MINUTE_MS = 60_000;
const RETRY_GAP_MS = 50;
const RENAME_RETRIES = 5;
const TIMER_SLACK_MS = 15;
const OLD_CONTENT = 'old content\n';

const TMP_ROOT = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'gp-util-fsx-')));
const removeTmpRoot = () => fs.rmSync(TMP_ROOT, { recursive: true, force: true });
after(removeTmpRoot);
process.on('exit', removeTmpRoot);

let dirCount = 0;
function freshDir(label) {
  const dir = path.join(TMP_ROOT, `${label}-${++dirCount}`);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

let instanceCount = 0;
function freshFsx() {
  return import(`${FSX_URL}?instance=${++instanceCount}`);
}

function engineError(code, exit) {
  return (err) => {
    assert.ok(err instanceof errors.EngineError, `expected an EngineError, got ${err && err.name}: ${err && err.message}`);
    assert.equal(err.code, code);
    if (exit !== undefined) assert.equal(err.exit, exit);
    assert.equal(typeof err.message, 'string');
    assert.ok(err.message.trim().length > 0, `${code} has no message`);
    return true;
  };
}

function withCwd(dir, fn) {
  const saved = process.cwd();
  process.chdir(dir);
  try {
    return fn();
  } finally {
    process.chdir(saved);
  }
}

function removeLinkOnly(link) {
  let stats;
  try {
    stats = fs.lstatSync(link);
  } catch (err) {
    if (err.code === 'ENOENT') return;
    throw err;
  }
  if (!stats.isSymbolicLink()) throw new Error(`${link} is not a link; the test leaves it alone`);
  try {
    fs.unlinkSync(link);
  } catch (err) {
    if (err.code !== 'EPERM' && err.code !== 'EISDIR') throw err;
    fs.rmdirSync(link);
  }
}

async function withPatchedFs(patches, fn) {
  const originals = {};
  for (const [name, makePatch] of Object.entries(patches)) {
    originals[name] = fs[name];
    fs[name] = makePatch(originals[name]);
  }
  syncBuiltinESMExports();
  try {
    return await fn();
  } finally {
    for (const [name, original] of Object.entries(originals)) fs[name] = original;
    syncBuiltinESMExports();
  }
}

async function asWindows(fn) {
  const saved = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.defineProperty(process, 'platform', { ...saved, value: 'win32' });
  try {
    return await fn();
  } finally {
    Object.defineProperty(process, 'platform', saved);
  }
}

function simulatedErrno(code, src, dest) {
  const err = new Error(`${code}: simulated failure, rename '${src}' -> '${dest}'`);
  err.code = code;
  err.syscall = 'rename';
  err.path = String(src);
  err.dest = String(dest);
  return err;
}

function failingRename(target, code, failures) {
  const state = { attempts: 0, failuresLeft: failures };
  const patch = (original) =>
    function renameSync(src, dest) {
      if (path.resolve(String(dest)) === target) {
        state.attempts += 1;
        if (state.failuresLeft > 0) {
          state.failuresLeft -= 1;
          throw simulatedErrno(code, src, dest);
        }
      }
      return original.call(fs, src, dest);
    };
  return { state, patch };
}

async function windowsWrite({ target, code, failures, write }) {
  const rename = failingRename(target, code, failures);
  return asWindows(() =>
    withPatchedFs({ renameSync: rename.patch }, async () => {
      const mod = await freshFsx();
      const started = performance.now();
      let error = null;
      try {
        write(mod);
      } catch (err) {
        error = err;
      }
      return { attempts: rename.state.attempts, elapsedMs: performance.now() - started, error };
    }),
  );
}

function simulatedIoError(code, syscall) {
  const err = new Error(`${code}: simulated failure, ${syscall}`);
  err.code = code;
  err.syscall = syscall;
  return err;
}

function injectedRename({ code = 'EPERM', failures = 0 } = {}) {
  const events = [];
  const renames = [];
  return {
    events,
    renames,
    fs: {
      renameSync(src, dest) {
        renames.push({ src: path.resolve(String(src)), dest: path.resolve(String(dest)) });
        events.push('rename');
        if (renames.length <= failures) throw simulatedErrno(code, src, dest);
        return fs.renameSync(src, dest);
      },
    },
    sleep(ms) {
      events.push(`sleep ${ms}`);
    },
  };
}

function renamesWithGaps(renameCount) {
  return Array.from({ length: renameCount }, (_, i) => (i === 0 ? ['rename'] : [`sleep ${RETRY_GAP_MS}`, 'rename'])).flat();
}

function fileWithOldContent(label, fileName) {
  const dir = freshDir(label);
  const file = path.join(dir, fileName);
  fs.writeFileSync(file, OLD_CONTENT, 'utf8');
  return { dir, file };
}

const ATOMIC_WRITERS = [
  {
    name: 'writeJsonAtomic',
    file: 'plan.json',
    write: (file, opts) => fsx.writeJsonAtomic(file, { version: 2 }, opts),
    written: '{\n  "version": 2\n}\n',
  },
  {
    name: 'writeTextAtomic',
    file: 'plan.md',
    write: (file, opts) => fsx.writeTextAtomic(file, '# Plan\r\nversion 2\n', opts),
    written: '# Plan\nversion 2\n',
  },
];

function ageFile(file, minutes) {
  const then = new Date(Date.now() - minutes * MINUTE_MS);
  fs.utimesSync(file, then, then);
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function holdLock(dir) {
  const acquired = deferred();
  const release = deferred();
  const done = fsx.withLock(dir, async () => {
    acquired.resolve();
    return release.promise;
  });
  done.catch((err) => acquired.reject(err));
  return { acquired: acquired.promise, release: release.resolve, done };
}

describe('statePaths', () => {
  const expectedIn = (base) => ({
    plans: path.join(base, 'plans'),
    inbox: path.join(base, 'plans', '_inbox'),
    cache: path.join(base, '.cache'),
    secrets: path.join(base, '.secrets'),
    tmp: path.join(base, '.tmp'),
  });

  const pick = (paths, keys) => Object.fromEntries(keys.map((key) => [key, path.resolve(paths[key])]));

  test('puts plans, the inbox, .cache, .secrets and .tmp in the repository root by default', () => {
    const paths = fsx.statePaths({});
    for (const key of ['root', 'plans', 'inbox', 'cache', 'secrets', 'tmp']) {
      assert.equal(typeof paths[key], 'string', `${key} is missing`);
      assert.ok(path.isAbsolute(paths[key]), `${key} is not absolute: ${paths[key]}`);
    }
    assert.equal(path.resolve(paths.root), REPO_ROOT);
    assert.deepEqual(pick(paths, ['plans', 'inbox', 'cache', 'secrets', 'tmp']), expectedIn(REPO_ROOT));
  });

  test('does not depend on the working directory', () => {
    const fromRoot = fsx.statePaths({});
    const elsewhere = withCwd(TMP_ROOT, () => fsx.statePaths({}));
    assert.deepEqual(elsewhere, fromRoot);
  });

  test('reads the env it is given, not process.env', () => {
    const decoy = freshDir('decoy-state');
    const saved = process.env.GYM_PLANNER_STATE_DIR;
    process.env.GYM_PLANNER_STATE_DIR = decoy;
    try {
      const paths = fsx.statePaths({});
      assert.equal(path.resolve(paths.plans), path.join(REPO_ROOT, 'plans'));
      assert.equal(path.resolve(paths.secrets), path.join(REPO_ROOT, '.secrets'));
      assert.equal(paths.testMode, false);
    } finally {
      if (saved === undefined) delete process.env.GYM_PLANNER_STATE_DIR;
      else process.env.GYM_PLANNER_STATE_DIR = saved;
    }
  });

  test('GYM_PLANNER_STATE_DIR relocates plans, the inbox, .cache, .secrets and .tmp', () => {
    const state = freshDir('state');
    const paths = fsx.statePaths({ GYM_PLANNER_STATE_DIR: state });
    assert.deepEqual(pick(paths, ['plans', 'inbox', 'cache', 'secrets', 'tmp']), expectedIn(state));
    for (const key of ['plans', 'inbox', 'cache', 'secrets', 'tmp']) {
      const rel = path.relative(REPO_ROOT, path.resolve(paths[key]));
      assert.ok(rel.startsWith('..') || path.isAbsolute(rel), `${key} still points into the repository: ${paths[key]}`);
    }
  });

  test('a null GYM_PLANNER_STATE_DIR leaves the state in the repository root', () => {
    assert.deepEqual(fsx.statePaths({ GYM_PLANNER_STATE_DIR: null }), fsx.statePaths({}));
  });

  test('GYM_PLANNER_STATE_DIR leaves root at the repository root (the engine still finds its own files)', () => {
    const paths = fsx.statePaths({ GYM_PLANNER_STATE_DIR: freshDir('state-root') });
    assert.equal(path.resolve(paths.root), REPO_ROOT);
  });

  test('stays independent of the working directory whatever GYM_PLANNER_STATE_DIR holds', () => {
    const otherCwd = freshDir('other-cwd');
    const attempt = (cwd, env) => {
      try {
        return { paths: withCwd(cwd, () => fsx.statePaths(env)) };
      } catch (err) {
        assert.ok(err instanceof errors.EngineError, `statePaths threw ${err && err.message}`);
        return { refused: err.code };
      }
    };
    const cases = [
      { value: '', refused: 'STATE_DIR_INVALID' },
      { value: '.', refused: 'STATE_DIR_INVALID' },
      { value: 'relative/state' },
    ];
    for (const { value, refused } of cases) {
      const env = { GYM_PLANNER_STATE_DIR: value };
      const fromRoot = attempt(REPO_ROOT, env);
      const elsewhere = attempt(otherCwd, env);
      assert.deepEqual(elsewhere, fromRoot, `GYM_PLANNER_STATE_DIR=${JSON.stringify(value)} follows the working directory`);
      if (refused !== undefined) {
        assert.deepEqual(fromRoot, { refused }, `GYM_PLANNER_STATE_DIR=${JSON.stringify(value)} was not refused`);
        continue;
      }
      assert.ok(fromRoot.paths !== undefined, `GYM_PLANNER_STATE_DIR=${JSON.stringify(value)} was refused: ${fromRoot.refused}`);
      for (const key of ['root', 'plans', 'inbox', 'cache', 'secrets', 'tmp']) {
        assert.ok(path.isAbsolute(fromRoot.paths[key]), `${key} is not absolute for ${JSON.stringify(value)}`);
      }
    }
  });

  test('resolves a relative GYM_PLANNER_STATE_DIR against the repository root, never the working directory', () => {
    const otherCwd = freshDir('cwd-relative-state');
    const expected = expectedIn(path.join(REPO_ROOT, 'relative', 'state'));
    for (const cwd of [REPO_ROOT, otherCwd]) {
      const paths = withCwd(cwd, () => fsx.statePaths({ GYM_PLANNER_STATE_DIR: 'relative/state' }));
      assert.deepEqual(pick(paths, ['plans', 'inbox', 'cache', 'secrets', 'tmp']), expected, `from ${cwd}`);
      assert.equal(path.resolve(paths.root), REPO_ROOT, `root moved, from ${cwd}`);
    }
  });

  describe('test mode (GYM_PLANNER_STATE_DIR set, sections 4.2, 4.3, 7.5 and 13)', () => {
    const refusedStateDir = (value, cwd = REPO_ROOT) =>
      assert.throws(
        () => withCwd(cwd, () => fsx.statePaths({ GYM_PLANNER_STATE_DIR: value })),
        engineError('STATE_DIR_INVALID', 3),
        `GYM_PLANNER_STATE_DIR=${JSON.stringify(value)} was accepted with the working directory at ${cwd}`,
      );

    test('is off when GYM_PLANNER_STATE_DIR is unset or null, whatever else the environment holds', () => {
      const envs = [
        ['no variables', {}],
        ['an undefined value', { GYM_PLANNER_STATE_DIR: undefined }],
        ['a null value', { GYM_PLANNER_STATE_DIR: null }],
        ['HEVY_BASE_URL alone', { HEVY_BASE_URL: 'http://127.0.0.1:8123' }],
      ];
      for (const [label, env] of envs) {
        assert.equal(fsx.statePaths(env).testMode, false, `testMode with ${label}`);
      }
    });

    test('is on exactly when GYM_PLANNER_STATE_DIR relocates the state folders', () => {
      const state = freshDir('state-test-mode');
      for (const value of [state, 'relative/state']) {
        const paths = fsx.statePaths({ GYM_PLANNER_STATE_DIR: value });
        assert.equal(paths.testMode, true, `testMode with GYM_PLANNER_STATE_DIR=${value}`);
        assert.notEqual(path.resolve(paths.secrets), path.join(REPO_ROOT, '.secrets'));
      }
    });

    test('refuses a blank GYM_PLANNER_STATE_DIR with STATE_DIR_INVALID (exit 3) rather than use the real state', () => {
      for (const value of ['', ' ', '   ', '\t', '\n', ' \r\n ']) refusedStateDir(value);
    });

    test('refuses a GYM_PLANNER_STATE_DIR that names the repository itself with STATE_DIR_INVALID (exit 3)', () => {
      const otherCwd = freshDir('cwd-repo-state');
      const values = [REPO_ROOT, `${REPO_ROOT}${path.sep}`, `${REPO_ROOT}/`, '.', './', `.${path.sep}`, 'engine/..'];
      for (const value of values) {
        refusedStateDir(value, REPO_ROOT);
        refusedStateDir(value, otherCwd);
      }
    });

    test('refuses a GYM_PLANNER_STATE_DIR that reaches the repository through a symbolic link', (t) => {
      const holder = fs.mkdtempSync(path.join(os.tmpdir(), 'gp-util-fsx-repo-alias-'));
      const alias = path.join(holder, 'repo');
      try {
        try {
          fs.symlinkSync(REPO_ROOT, alias, 'junction');
        } catch (err) {
          if (err.code === 'EPERM' || err.code === 'EACCES') {
            t.skip('symbolic links cannot be created here');
            return;
          }
          throw err;
        }
        refusedStateDir(alias);
        refusedStateDir(`${alias}${path.sep}`);
      } finally {
        removeLinkOnly(alias);
        fs.rmdirSync(holder);
      }
    });
  });
});

describe('resolveInput', () => {
  const OUTSIDE = (paths) => (rel) =>
    assert.throws(() => fsx.resolveInput(rel, paths), engineError('INPUT_OUTSIDE_PLANS', 2), `accepted ${rel}`);

  test('resolves a repository-relative path inside plans/ against the repository root', () => {
    const paths = fsx.statePaths({});
    assert.equal(fsx.resolveInput('plans/_inbox/profile.json', paths), path.join(REPO_ROOT, 'plans', '_inbox', 'profile.json'));
    assert.equal(fsx.resolveInput('plans/my-plan/plan.json', paths), path.join(REPO_ROOT, 'plans', 'my-plan', 'plan.json'));
  });

  test('ignores the working directory', () => {
    const paths = fsx.statePaths({});
    const resolved = withCwd(TMP_ROOT, () => fsx.resolveInput('plans/_inbox/answers.json', paths));
    assert.equal(resolved, path.join(REPO_ROOT, 'plans', '_inbox', 'answers.json'));
  });

  test('does not resolve against the working directory even when that is the plans folder', () => {
    const state = freshDir('state-cwd');
    fs.mkdirSync(path.join(state, 'plans', '_inbox'), { recursive: true });
    const paths = fsx.statePaths({ GYM_PLANNER_STATE_DIR: state });
    withCwd(path.join(state, 'plans'), () => OUTSIDE(paths)('_inbox/profile.json'));
  });

  test('normalises dot segments that stay inside plans/', () => {
    const paths = fsx.statePaths({});
    assert.equal(
      fsx.resolveInput('plans/_inbox/./drafts/../profile.json', paths),
      path.join(REPO_ROOT, 'plans', '_inbox', 'profile.json'),
    );
  });

  test('refuses traversal out of plans/ with INPUT_OUTSIDE_PLANS (exit 2)', () => {
    const outside = OUTSIDE(fsx.statePaths({}));
    for (const rel of [
      '../outside.json',
      'plans/../.secrets/hevy.env',
      'plans/_inbox/../../.secrets/hevy.env',
      'plans/../../../etc/passwd',
      '.secrets/hevy.env',
      '.cache/hevy/workouts.json',
      '.tmp/key-inbox.txt',
      'data/rules.json',
      'engine/cli.mjs',
      '',
      '.',
      'plans',
      'plans/',
      'C:/Windows/win.ini',
      '//server/share/plans/x.json',
      '..\\.secrets\\hevy.env',
      'plans\\..\\.secrets\\hevy.env',
    ]) {
      outside(rel);
    }
  });

  test('refuses neighbours whose names merely start with "plans"', () => {
    const outside = OUTSIDE(fsx.statePaths({}));
    for (const rel of ['plans-evil/x.json', 'plans2/_inbox/x.json', 'plans_inbox/profile.json', 'plans.json']) {
      outside(rel);
    }
  });

  test('accepts an absolute path inside plans/ and refuses absolute paths elsewhere', () => {
    const paths = fsx.statePaths({});
    const inside = path.join(path.resolve(paths.plans), '_inbox', 'edits.json');
    assert.equal(fsx.resolveInput(inside, paths), inside);
    const outside = OUTSIDE(paths);
    outside(path.join(TMP_ROOT, 'elsewhere.json'));
    outside(path.join(REPO_ROOT, '.secrets', 'hevy.env'));
  });

  test('in test mode, an absolute path inside the relocated plans folder is accepted', () => {
    const state = freshDir('state-abs');
    const paths = fsx.statePaths({ GYM_PLANNER_STATE_DIR: state });
    const inside = path.join(state, 'plans', '_inbox', 'profile.json');
    assert.equal(fsx.resolveInput(inside, paths), inside);
  });

  test('in test mode, the real plans folder and the real secrets are out of reach', () => {
    const state = freshDir('state-real');
    const outside = OUTSIDE(fsx.statePaths({ GYM_PLANNER_STATE_DIR: state }));
    outside(path.join(REPO_ROOT, 'plans', '_inbox', 'profile.json'));
    outside(path.join(REPO_ROOT, '.secrets', 'hevy.env'));
    outside('plans/../.secrets/hevy.env');
    outside('plans/../../outside.json');
  });

  test('in test mode, a repository-relative plans/ path lands in the relocated plans folder', () => {
    const state = freshDir('state-rel');
    const paths = fsx.statePaths({ GYM_PLANNER_STATE_DIR: state });
    assert.equal(fsx.resolveInput('plans/_inbox/profile.json', paths), path.join(state, 'plans', '_inbox', 'profile.json'));
  });

  test('refuses a symbolic link inside plans/ that resolves outside it', (t) => {
    const state = freshDir('state-link');
    const inbox = path.join(state, 'plans', '_inbox');
    const secrets = path.join(state, '.secrets');
    fs.mkdirSync(inbox, { recursive: true });
    fs.mkdirSync(secrets, { recursive: true });
    fs.writeFileSync(path.join(secrets, 'hevy.env'), 'HEVY_API_KEY=\n', 'utf8');
    try {
      fs.symlinkSync(path.join(secrets, 'hevy.env'), path.join(inbox, 'profile.json'), 'file');
      fs.symlinkSync(secrets, path.join(inbox, 'linked'), 'dir');
    } catch (err) {
      if (err.code === 'EPERM' || err.code === 'EACCES') {
        t.skip('symbolic links cannot be created here');
        return;
      }
      throw err;
    }
    const outside = OUTSIDE(fsx.statePaths({ GYM_PLANNER_STATE_DIR: state }));
    outside('plans/_inbox/profile.json');
    outside('plans/_inbox/linked/hevy.env');
  });

  test('accepts files inside plans/ when the state folder itself is reached through a symbolic link', (t) => {
    const real = freshDir('state-target');
    const link = path.join(TMP_ROOT, `state-alias-${++dirCount}`);
    try {
      fs.symlinkSync(real, link, 'dir');
    } catch (err) {
      if (err.code === 'EPERM' || err.code === 'EACCES') {
        t.skip('symbolic links cannot be created here');
        return;
      }
      throw err;
    }
    const inbox = path.join(real, 'plans', '_inbox');
    fs.mkdirSync(inbox, { recursive: true });
    fs.writeFileSync(path.join(inbox, 'profile.json'), '{"ok":true}\n', 'utf8');
    const paths = fsx.statePaths({ GYM_PLANNER_STATE_DIR: link });
    assert.equal(fs.readFileSync(fsx.resolveInput('plans/_inbox/profile.json', paths), 'utf8'), '{"ok":true}\n');
    const viaLink = path.join(link, 'plans', '_inbox', 'profile.json');
    assert.equal(fs.readFileSync(fsx.resolveInput(viaLink, paths), 'utf8'), '{"ok":true}\n');
    const absent = fsx.resolveInput('plans/_inbox/answers.json', paths);
    assert.equal(path.basename(absent), 'answers.json');
    assert.equal(fs.realpathSync(path.dirname(absent)), fs.realpathSync(inbox));
  });

  test('refuses a path holding a NUL byte, with or without allowCache', () => {
    const paths = fsx.statePaths({});
    for (const rel of ['plans/_inbox/profile.json\0', 'plans/_inbox/\0../../.secrets/hevy.env', '.cache/hevy/catalog.json\0']) {
      for (const opts of [undefined, { allowCache: true }]) {
        assert.throws(
          () => fsx.resolveInput(rel, paths, opts),
          engineError('INPUT_OUTSIDE_PLANS', 2),
          `accepted ${JSON.stringify(rel)} with ${JSON.stringify(opts)}`,
        );
      }
    }
  });

  test("refuses a value that is not a string, a bare flag's true included", () => {
    const paths = fsx.statePaths({});
    const notStrings = [undefined, null, true, 42, ['plans/_inbox/profile.json'], { toString: () => 'plans/_inbox/profile.json' }];
    for (const value of notStrings) {
      for (const opts of [undefined, { allowCache: true }]) {
        assert.throws(
          () => fsx.resolveInput(value, paths, opts),
          engineError('INPUT_OUTSIDE_PLANS', 2),
          `accepted ${String(value)} with ${JSON.stringify(opts)}`,
        );
      }
    }
  });

  describe('with allowCache, for db-validate --catalog and --library (section 13.4)', () => {
    const ALLOW_CACHE = { allowCache: true };
    const OUTSIDE_EVEN_WITH_CACHE = (paths) => (rel) =>
      assert.throws(
        () => fsx.resolveInput(rel, paths, ALLOW_CACHE),
        engineError('INPUT_OUTSIDE_PLANS', 2),
        `accepted ${rel} with allowCache`,
      );

    test("accepts the maintainer's catalog-mode files inside .cache/, written with / or \\", () => {
      const paths = fsx.statePaths({});
      const catalog = path.join(REPO_ROOT, '.cache', 'hevy', 'catalog.json');
      const library = path.join(REPO_ROOT, '.cache', 'platform', 'templates-hevy-webapp-library-slim.json');
      assert.equal(fsx.resolveInput('.cache/hevy/catalog.json', paths, ALLOW_CACHE), catalog);
      assert.equal(fsx.resolveInput('.cache/platform/templates-hevy-webapp-library-slim.json', paths, ALLOW_CACHE), library);
      assert.equal(fsx.resolveInput('.cache\\hevy\\catalog.json', paths, ALLOW_CACHE), catalog);
      assert.equal(fsx.resolveInput('.cache\\platform\\templates-hevy-webapp-library-slim.json', paths, ALLOW_CACHE), library);
      assert.equal(fsx.resolveInput('.cache/platform/x.json', paths, ALLOW_CACHE), path.join(REPO_ROOT, '.cache', 'platform', 'x.json'));
    });

    test('still accepts files inside plans/', () => {
      const paths = fsx.statePaths({});
      assert.equal(
        fsx.resolveInput('plans/_inbox/profile.json', paths, ALLOW_CACHE),
        path.join(REPO_ROOT, 'plans', '_inbox', 'profile.json'),
      );
    });

    test('refuses everything outside plans/ and .cache/, the folders themselves and look-alike neighbours included', () => {
      const outside = OUTSIDE_EVEN_WITH_CACHE(fsx.statePaths({}));
      for (const rel of [
        '.cache/../.secrets/hevy.env',
        '.cache\\..\\.secrets\\hevy.env',
        '.cache/hevy/../../.secrets/hevy.env',
        '.cache/../../outside.json',
        '.secrets/hevy.env',
        '.tmp/key-inbox.txt',
        '.cache',
        '.cache/',
        '.cache/.',
        'plans',
        '.cache-evil/catalog.json',
        '.cache2/hevy/catalog.json',
        '.cache.json',
        'cache/hevy/catalog.json',
        'data/rules.json',
        '../outside.json',
        '',
        path.join(TMP_ROOT, '.cache', 'hevy', 'catalog.json'),
      ]) {
        outside(rel);
      }
    });

    test('without allowCache, .cache/ stays out of reach', () => {
      const paths = fsx.statePaths({});
      for (const opts of [undefined, {}, { allowCache: false }]) {
        for (const rel of ['.cache/hevy/catalog.json', '.cache\\hevy\\catalog.json', '.cache/platform/x.json']) {
          assert.throws(
            () => fsx.resolveInput(rel, paths, opts),
            engineError('INPUT_OUTSIDE_PLANS', 2),
            `accepted ${rel} with ${JSON.stringify(opts)}`,
          );
        }
      }
    });

    test("in test mode, .cache/ paths land in the relocated .cache and the repository's .cache is out of reach", () => {
      const state = freshDir('state-cache');
      const paths = fsx.statePaths({ GYM_PLANNER_STATE_DIR: state });
      assert.equal(
        fsx.resolveInput('.cache/hevy/catalog.json', paths, ALLOW_CACHE),
        path.join(state, '.cache', 'hevy', 'catalog.json'),
      );
      const inside = path.join(state, '.cache', 'platform', 'x.json');
      assert.equal(fsx.resolveInput(inside, paths, ALLOW_CACHE), inside);
      const outside = OUTSIDE_EVEN_WITH_CACHE(paths);
      outside(path.join(REPO_ROOT, '.cache', 'hevy', 'catalog.json'));
      outside(path.join(REPO_ROOT, 'plans', '_inbox', 'profile.json'));
      outside('.cache/../.secrets/hevy.env');
      outside('.cache/../../outside.json');
    });

    test('refuses a symbolic link inside .cache/ that resolves outside plans/ and .cache/', (t) => {
      const state = freshDir('state-cache-link');
      const hevyCache = path.join(state, '.cache', 'hevy');
      const secrets = path.join(state, '.secrets');
      fs.mkdirSync(hevyCache, { recursive: true });
      fs.mkdirSync(secrets, { recursive: true });
      fs.writeFileSync(path.join(secrets, 'hevy.env'), 'HEVY_API_KEY=\n', 'utf8');
      try {
        fs.symlinkSync(path.join(secrets, 'hevy.env'), path.join(hevyCache, 'catalog.json'), 'file');
        fs.symlinkSync(secrets, path.join(state, '.cache', 'linked'), 'dir');
      } catch (err) {
        if (err.code === 'EPERM' || err.code === 'EACCES') {
          t.skip('symbolic links cannot be created here');
          return;
        }
        throw err;
      }
      const outside = OUTSIDE_EVEN_WITH_CACHE(fsx.statePaths({ GYM_PLANNER_STATE_DIR: state }));
      outside('.cache/hevy/catalog.json');
      outside('.cache/linked/hevy.env');
      outside('.cache\\linked\\hevy.env');
    });
  });
});

describe('readJson', () => {
  test('parses a UTF-8 JSON file', () => {
    const file = path.join(freshDir('read'), 'profile.json');
    fs.writeFileSync(file, Buffer.from('{"name":"\u00DCbung \u2013 Knie \u{1F4AA}","sets":[1,2],"ok":true}\n', 'utf8'));
    assert.deepEqual(fsx.readJson(file), { name: '\u00DCbung \u2013 Knie \u{1F4AA}', sets: [1, 2], ok: true });
  });

  test('normalises CRLF, so a CRLF copy parses and hashes the same as the LF original', () => {
    const dir = freshDir('crlf');
    const lfText =
      '{\n  "name": "Bench Press (Barbell)",\n  "sets": [\n    {"reps": 8, "kg": 60}\n  ],\n  "note": "line one\\nline two"\n}\n';
    const crlfText = lfText.replace(/\n/g, '\r\n');
    assert.ok(crlfText.includes('\r\n'));
    fs.writeFileSync(path.join(dir, 'lf.json'), lfText, 'utf8');
    fs.writeFileSync(path.join(dir, 'crlf.json'), crlfText, 'utf8');
    const lf = fsx.readJson(path.join(dir, 'lf.json'));
    const crlf = fsx.readJson(path.join(dir, 'crlf.json'));
    assert.deepEqual(crlf, lf);
    assert.equal(lf.note, 'line one\nline two');
    assert.equal(canonical.contentHash(crlf), canonical.contentHash(lf));
  });

  test('throws INPUT_NOT_FOUND (exit 2) for a missing file', () => {
    const dir = freshDir('missing');
    assert.throws(() => fsx.readJson(path.join(dir, 'absent.json')), engineError('INPUT_NOT_FOUND', 2));
    assert.throws(() => fsx.readJson(path.join(dir, 'no-such-folder', 'absent.json')), engineError('INPUT_NOT_FOUND', 2));
  });

  test('throws INPUT_INVALID_JSON (exit 2) for text that is not JSON', () => {
    const dir = freshDir('invalid');
    ['{"a": 1,}', 'not json', '', '{"a":', "{'a': 1}"].forEach((text, i) => {
      const file = path.join(dir, `bad-${i}.json`);
      fs.writeFileSync(file, text, 'utf8');
      assert.throws(() => fsx.readJson(file), engineError('INPUT_INVALID_JSON', 2), `accepted ${JSON.stringify(text)}`);
    });
  });

  test('does not repeat the file content in its INPUT_INVALID_JSON error', () => {
    const file = path.join(freshDir('invalid-private'), 'profile.json');
    fs.writeFileSync(file, '{"injuryNote": left knee 9f8e7d6c5b4a39281706}\n', 'utf8');
    let err;
    try {
      fsx.readJson(file);
    } catch (caught) {
      err = caught;
    }
    engineError('INPUT_INVALID_JSON', 2)(err);
    for (const secret of ['9f8e7d6c5b4a39281706', 'left knee']) {
      assert.equal(err.message.includes(secret), false, `the message repeats "${secret}"`);
      assert.equal(JSON.stringify(err.details ?? null).includes(secret), false, `the details repeat "${secret}"`);
    }
  });

  test('leaves the file as it was', () => {
    const file = path.join(freshDir('untouched'), 'answers.json');
    const bytes = Buffer.from('{\r\n  "a": 1\r\n}\r\n', 'utf8');
    fs.writeFileSync(file, bytes);
    fsx.readJson(file);
    assert.deepEqual(fs.readFileSync(file), bytes);
  });

  test('reads back what writeJsonAtomic wrote', () => {
    const file = path.join(freshDir('round-trip'), 'draft.json');
    const value = { planId: 'ppl', loads: [6250, 13500], name: 'Kniebeuge \u2013 Plan' };
    fsx.writeJsonAtomic(file, value);
    assert.deepEqual(fsx.readJson(file), value);
  });
});

describe('.gitattributes (section 3)', () => {
  test('checks text files out with LF line endings', () => {
    const text = fs.readFileSync(path.join(REPO_ROOT, '.gitattributes'), 'utf8');
    assert.equal(text.includes('\r'), false);
    const lines = text.split('\n').map((line) => line.trim());
    assert.ok(lines.includes('* text=auto eol=lf'), `.gitattributes lacks "* text=auto eol=lf": ${JSON.stringify(text)}`);
  });
});

describe('writeJsonAtomic', () => {
  const VALUE = { a: 1, b: { c: [1, 2, { d: '\u00DCbung \u{1F4AA}' }], e: null }, f: 'tab\there', g: true, h: [] };
  const EXPECTED_TEXT = [
    '{',
    '  "a": 1,',
    '  "b": {',
    '    "c": [',
    '      1,',
    '      2,',
    '      {',
    '        "d": "\u00DCbung \u{1F4AA}"',
    '      }',
    '    ],',
    '    "e": null',
    '  },',
    '  "f": "tab\\there",',
    '  "g": true,',
    '  "h": []',
    '}',
    '',
  ].join('\n');

  test('writes 2-space JSON as UTF-8 without BOM, with LF and exactly one trailing newline', () => {
    const file = path.join(freshDir('write-json'), 'plan.json');
    fsx.writeJsonAtomic(file, VALUE);
    const bytes = fs.readFileSync(file);
    assert.equal(bytes.toString('utf8'), EXPECTED_TEXT);
    assert.notDeepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
    assert.equal(bytes.includes(0x0d), false, 'the file contains a carriage return');
    assert.equal(bytes.at(-1), 0x0a);
    assert.notEqual(bytes.at(-2), 0x0a);
  });

  test('round-trips a value whatever its key order', () => {
    const file = path.join(freshDir('write-order'), 'baseline.json');
    const value = { z: 1, a: { y: [3, 1], b: 'x' } };
    fsx.writeJsonAtomic(file, value);
    assert.deepEqual(JSON.parse(fs.readFileSync(file, 'utf8')), value);
    assert.deepEqual(fsx.readJson(file), value);
  });

  test('returns synchronously with the file already in place', () => {
    const file = path.join(freshDir('write-sync'), 'loads.json');
    const result = fsx.writeJsonAtomic(file, { loads: [6250] });
    assert.equal(result, undefined);
    assert.equal(fs.readFileSync(file, 'utf8'), '{\n  "loads": [\n    6250\n  ]\n}\n');
  });

  test('replaces an existing file and leaves no temporary file behind', () => {
    const dir = freshDir('write-replace');
    const file = path.join(dir, 'plan.json');
    fs.writeFileSync(file, '{"old": true}\n', 'utf8');
    fsx.writeJsonAtomic(file, { version: 2 });
    assert.equal(fs.readFileSync(file, 'utf8'), '{\n  "version": 2\n}\n');
    assert.deepEqual(fs.readdirSync(dir), ['plan.json']);
  });

  test('writes a temporary file in the same folder, flushes it, then renames it over the target', async () => {
    const dir = freshDir('write-steps');
    const file = path.join(dir, 'plan.json');
    fs.writeFileSync(file, '{"old": true}\n', 'utf8');
    const events = [];
    const flushed = () => events.push({ op: 'flush' });
    await withPatchedFs(
      {
        renameSync: (original) =>
          function renameSync(src, dest) {
            events.push({ op: 'rename', src: path.resolve(String(src)), dest: path.resolve(String(dest)) });
            return original.apply(fs, arguments);
          },
        fsyncSync: (original) =>
          function fsyncSync() {
            flushed();
            return original.apply(fs, arguments);
          },
        fdatasyncSync: (original) =>
          function fdatasyncSync() {
            flushed();
            return original.apply(fs, arguments);
          },
        writeFileSync: (original) =>
          function writeFileSync(target, data, options) {
            if (options && typeof options === 'object' && options.flush === true) flushed();
            return original.apply(fs, arguments);
          },
      },
      async () => {
        const mod = await freshFsx();
        mod.writeJsonAtomic(file, { version: 3 });
      },
    );
    const renameAt = events.findLastIndex((event) => event.op === 'rename' && event.dest === file);
    assert.ok(renameAt >= 0, 'the target was not replaced by a rename');
    const { src } = events[renameAt];
    assert.notEqual(src, file);
    assert.equal(path.dirname(src), dir, `the temporary file ${src} is not in the target's folder`);
    assert.ok(events.slice(0, renameAt).some((event) => event.op === 'flush'), 'nothing was fsynced before the rename');
    assert.equal(fs.readFileSync(file, 'utf8'), '{\n  "version": 3\n}\n');
    assert.deepEqual(fs.readdirSync(dir), ['plan.json']);
  });

  describe('on Windows with nothing injected (process.platform reads win32, node:fs renameSync fails)', () => {
    test('retries EPERM, 50 ms apart, and then succeeds', async () => {
      const dir = freshDir('win-eperm');
      const file = path.join(dir, 'plan.json');
      fs.writeFileSync(file, '{"old": true}\n', 'utf8');
      const outcome = await windowsWrite({
        target: file,
        code: 'EPERM',
        failures: 2,
        write: (mod) => mod.writeJsonAtomic(file, { version: 2 }),
      });
      assert.equal(outcome.error, null, `the write failed: ${outcome.error && outcome.error.message}`);
      assert.equal(outcome.attempts, 3);
      assert.ok(outcome.elapsedMs >= 2 * RETRY_GAP_MS - TIMER_SLACK_MS, `retried after only ${outcome.elapsedMs} ms`);
      assert.equal(fs.readFileSync(file, 'utf8'), '{\n  "version": 2\n}\n');
      assert.deepEqual(fs.readdirSync(dir), ['plan.json']);
    });

    test('retries EBUSY the same way', async () => {
      const dir = freshDir('win-ebusy');
      const file = path.join(dir, 'plan.json');
      fs.writeFileSync(file, '{"old": true}\n', 'utf8');
      const outcome = await windowsWrite({
        target: file,
        code: 'EBUSY',
        failures: 1,
        write: (mod) => mod.writeJsonAtomic(file, { version: 2 }),
      });
      assert.equal(outcome.error, null, `the write failed: ${outcome.error && outcome.error.message}`);
      assert.equal(outcome.attempts, 2);
      assert.equal(fs.readFileSync(file, 'utf8'), '{\n  "version": 2\n}\n');
      assert.deepEqual(fs.readdirSync(dir), ['plan.json']);
    });

    test('gives up after 5 retries, 50 ms apart, and keeps the previous file intact', async () => {
      const dir = freshDir('win-stuck');
      const file = path.join(dir, 'plan.json');
      fs.writeFileSync(file, '{"old": true}\n', 'utf8');
      const outcome = await windowsWrite({
        target: file,
        code: 'EPERM',
        failures: Number.POSITIVE_INFINITY,
        write: (mod) => mod.writeJsonAtomic(file, { version: 2 }),
      });
      assert.ok(outcome.error instanceof Error, 'a rename that never succeeds must throw');
      assert.equal(outcome.attempts, 1 + RENAME_RETRIES, 'expected the first attempt plus exactly 5 retries');
      assert.ok(
        outcome.elapsedMs >= RENAME_RETRIES * RETRY_GAP_MS - TIMER_SLACK_MS,
        `gave up after only ${outcome.elapsedMs} ms`,
      );
      assert.equal(fs.readFileSync(file, 'utf8'), '{"old": true}\n');
      assert.deepEqual(fs.readdirSync(dir), ['plan.json'], 'the failed write left a temporary file behind');
    });

    test('does not retry other errors', async () => {
      const dir = freshDir('win-eio');
      const file = path.join(dir, 'plan.json');
      fs.writeFileSync(file, '{"old": true}\n', 'utf8');
      const outcome = await windowsWrite({
        target: file,
        code: 'EIO',
        failures: 1,
        write: (mod) => mod.writeJsonAtomic(file, { version: 2 }),
      });
      assert.ok(outcome.error instanceof Error, 'an EIO rename failure must throw');
      assert.equal(outcome.attempts, 1);
      assert.equal(fs.readFileSync(file, 'utf8'), '{"old": true}\n');
      assert.deepEqual(fs.readdirSync(dir), ['plan.json'], 'the failed write left a temporary file behind');
    });

    test('writeTextAtomic retries the same way', async () => {
      const dir = freshDir('win-text');
      const file = path.join(dir, 'plan.md');
      fs.writeFileSync(file, 'old\n', 'utf8');
      const outcome = await windowsWrite({
        target: file,
        code: 'EPERM',
        failures: 1,
        write: (mod) => mod.writeTextAtomic(file, '# Plan\n'),
      });
      assert.equal(outcome.error, null, `the write failed: ${outcome.error && outcome.error.message}`);
      assert.equal(outcome.attempts, 2);
      assert.equal(fs.readFileSync(file, 'utf8'), '# Plan\n');
      assert.deepEqual(fs.readdirSync(dir), ['plan.md']);
    });
  });
});

describe('the atomic replace through an injected fs, platform and sleep (sections 2 and 4.1)', () => {
  for (const writer of ATOMIC_WRITERS) {
    describe(writer.name, () => {
      test('on win32, retries EPERM after each of 5 failed renames, 50 ms apart, and the sixth rename succeeds', () => {
        const { dir, file } = fileWithOldContent('inject-eperm', writer.file);
        const probe = injectedRename({ code: 'EPERM', failures: RENAME_RETRIES });
        assert.equal(writer.write(file, { platform: 'win32', fs: probe.fs, sleep: probe.sleep }), undefined);
        assert.deepEqual(probe.events, renamesWithGaps(1 + RENAME_RETRIES));
        for (const { src, dest } of probe.renames) {
          assert.equal(dest, file);
          assert.notEqual(src, file);
          assert.equal(path.dirname(src), dir, `the temporary file ${src} is not in the target's folder`);
        }
        assert.equal(fs.readFileSync(file, 'utf8'), writer.written);
        assert.deepEqual(fs.readdirSync(dir), [writer.file]);
      });

      test('on win32, retries EBUSY the same way', () => {
        const { dir, file } = fileWithOldContent('inject-ebusy', writer.file);
        const probe = injectedRename({ code: 'EBUSY', failures: 2 });
        writer.write(file, { platform: 'win32', fs: probe.fs, sleep: probe.sleep });
        assert.deepEqual(probe.events, renamesWithGaps(3));
        assert.equal(fs.readFileSync(file, 'utf8'), writer.written);
        assert.deepEqual(fs.readdirSync(dir), [writer.file]);
      });

      test('on win32, gives up after 5 retries: 6 renames 50 ms apart, then throws, keeps the old file and leaves no temporary file', () => {
        const { dir, file } = fileWithOldContent('inject-stuck', writer.file);
        const probe = injectedRename({ code: 'EPERM', failures: Number.POSITIVE_INFINITY });
        assert.throws(() => writer.write(file, { platform: 'win32', fs: probe.fs, sleep: probe.sleep }), Error);
        assert.deepEqual(probe.events, renamesWithGaps(1 + RENAME_RETRIES));
        assert.equal(fs.readFileSync(file, 'utf8'), OLD_CONTENT);
        assert.deepEqual(fs.readdirSync(dir), [writer.file], 'the failed write left a temporary file behind');
      });

      test('on win32, does not retry a rename error other than EPERM or EBUSY', () => {
        for (const code of ['EACCES', 'EIO', 'ENOENT', 'EXDEV', 'ENOSPC']) {
          const { dir, file } = fileWithOldContent(`inject-${code.toLowerCase()}`, writer.file);
          const probe = injectedRename({ code, failures: 1 });
          assert.throws(() => writer.write(file, { platform: 'win32', fs: probe.fs, sleep: probe.sleep }), Error, code);
          assert.deepEqual(probe.events, ['rename'], `${code} was retried`);
          assert.equal(fs.readFileSync(file, 'utf8'), OLD_CONTENT);
          assert.deepEqual(fs.readdirSync(dir), [writer.file], `${code} left a temporary file behind`);
        }
      });

      test('on linux and darwin, does not retry EPERM or EBUSY', () => {
        for (const platform of ['linux', 'darwin']) {
          for (const code of ['EPERM', 'EBUSY']) {
            const { dir, file } = fileWithOldContent(`inject-${platform}-${code.toLowerCase()}`, writer.file);
            const probe = injectedRename({ code, failures: 1 });
            assert.throws(() => writer.write(file, { platform, fs: probe.fs, sleep: probe.sleep }), Error);
            assert.deepEqual(probe.events, ['rename'], `${code} was retried on ${platform}`);
            assert.equal(fs.readFileSync(file, 'utf8'), OLD_CONTENT);
            assert.deepEqual(fs.readdirSync(dir), [writer.file], `${code} on ${platform} left a temporary file behind`);
          }
        }
      });

      test('a write or fsync that fails throws before any rename, keeps the old file and leaves no temporary file', () => {
        const failingSteps = { write: ['writeFileSync', 'writeSync'], fsync: ['fsyncSync', 'fdatasyncSync'] };
        for (const [step, methods] of Object.entries(failingSteps)) {
          for (const platform of ['linux', 'darwin', 'win32']) {
            const { dir, file } = fileWithOldContent(`inject-${step}-${platform}`, writer.file);
            const probe = injectedRename();
            const injected = { ...probe.fs };
            for (const method of methods) {
              injected[method] = () => {
                throw simulatedIoError('EIO', method);
              };
            }
            const what = `a failed ${step} on ${platform}`;
            assert.throws(() => writer.write(file, { platform, fs: injected, sleep: probe.sleep }), Error, what);
            assert.deepEqual(probe.events, [], `${what} still renamed or slept`);
            assert.equal(fs.readFileSync(file, 'utf8'), OLD_CONTENT, `${what} changed the old file`);
            assert.deepEqual(fs.readdirSync(dir), [writer.file], `${what} left a temporary file behind`);
          }
        }
      });
    });
  }
});

describe('writeTextAtomic', () => {
  test('writes the text exactly, as UTF-8 without BOM', () => {
    const file = path.join(freshDir('write-text'), 'plan.md');
    const text = '# Plan\n\u00DCbung \u{1F4AA}\nlast line\n';
    fsx.writeTextAtomic(file, text);
    const bytes = fs.readFileSync(file);
    assert.deepEqual(bytes, Buffer.from(text, 'utf8'));
    assert.notDeepEqual([...bytes.subarray(0, 3)], [0xef, 0xbb, 0xbf]);
  });

  test('writes LF line endings and no BOM whatever the text holds (section 2, "Files written")', () => {
    const file = path.join(freshDir('write-text-crlf'), 'plan.md');
    fsx.writeTextAtomic(file, '\uFEFF# Plan\r\nline two\r\n');
    assert.deepEqual(fs.readFileSync(file), Buffer.from('# Plan\nline two\n', 'utf8'));
  });

  test('returns synchronously and replaces an existing file without leftovers', () => {
    const dir = freshDir('write-text-replace');
    const file = path.join(dir, 'hevy-entry.md');
    fs.writeFileSync(file, 'old text\n', 'utf8');
    const result = fsx.writeTextAtomic(file, 'new text\n');
    assert.equal(result, undefined);
    assert.equal(fs.readFileSync(file, 'utf8'), 'new text\n');
    assert.deepEqual(fs.readdirSync(dir), ['hevy-entry.md']);
  });
});

describe('withLock', () => {
  test('runs the function while <dir>/.lock exists, returns its value and removes the lock', async () => {
    const dir = freshDir('lock-basic');
    const lockFile = path.join(dir, '.lock');
    let sawLock = false;
    const value = await fsx.withLock(dir, async () => {
      sawLock = fs.existsSync(lockFile);
      return { version: 3 };
    });
    assert.equal(sawLock, true);
    assert.deepEqual(value, { version: 3 });
    assert.equal(fs.existsSync(lockFile), false);
    assert.deepEqual(fs.readdirSync(dir), []);
  });

  test('releases the lock and passes the error on when the function fails', async () => {
    const dir = freshDir('lock-throw');
    const boom = new Error('boom');
    await assert.rejects(
      async () =>
        fsx.withLock(dir, async () => {
          throw boom;
        }),
      (err) => err === boom,
    );
    assert.equal(fs.existsSync(path.join(dir, '.lock')), false);
    assert.equal(await fsx.withLock(dir, async () => 'again'), 'again');
  });

  test('refuses a second holder with PLAN_LOCKED (exit 3) while the first runs', async () => {
    const dir = freshDir('lock-busy');
    const holder = holdLock(dir);
    await holder.acquired;
    let ran = false;
    await assert.rejects(
      async () =>
        fsx.withLock(dir, async () => {
          ran = true;
        }),
      engineError('PLAN_LOCKED', 3),
    );
    assert.equal(ran, false);
    assert.equal(fs.existsSync(path.join(dir, '.lock')), true, "the refused call removed the holder's lock");
    holder.release('first');
    assert.equal(await holder.done, 'first');
    assert.equal(await fsx.withLock(dir, async () => 'next'), 'next');
  });

  test('locks one folder at a time', async () => {
    const dirA = freshDir('lock-a');
    const dirB = freshDir('lock-b');
    const holder = holdLock(dirA);
    await holder.acquired;
    assert.equal(await fsx.withLock(dirB, async () => 'b'), 'b');
    holder.release('a');
    assert.equal(await holder.done, 'a');
  });

  test('a fresh lock file left by another process blocks and is left in place', async () => {
    const dir = freshDir('lock-foreign');
    const lockFile = path.join(dir, '.lock');
    fs.writeFileSync(lockFile, '', { flag: 'wx' });
    let ran = false;
    await assert.rejects(
      async () =>
        fsx.withLock(dir, async () => {
          ran = true;
        }),
      engineError('PLAN_LOCKED', 3),
    );
    assert.equal(ran, false);
    assert.equal(fs.existsSync(lockFile), true);
  });

  test('a lock 9 minutes old still blocks', async () => {
    const dir = freshDir('lock-nine');
    const lockFile = path.join(dir, '.lock');
    const holder = holdLock(dir);
    await holder.acquired;
    ageFile(lockFile, 9);
    let ran = false;
    await assert.rejects(
      async () =>
        fsx.withLock(dir, async () => {
          ran = true;
        }),
      engineError('PLAN_LOCKED', 3),
    );
    assert.equal(ran, false);
    holder.release('first');
    assert.equal(await holder.done, 'first');
    assert.equal(fs.existsSync(lockFile), false);
  });

  test('a lock 11 minutes old is stale and is taken over', async () => {
    const dir = freshDir('lock-stale');
    const lockFile = path.join(dir, '.lock');
    const holder = holdLock(dir);
    await holder.acquired;
    assert.equal(fs.existsSync(lockFile), true);
    ageFile(lockFile, 11);
    let sawLock = false;
    const value = await fsx.withLock(dir, async () => {
      sawLock = fs.existsSync(lockFile);
      return 'taken over';
    });
    assert.equal(value, 'taken over');
    assert.equal(sawLock, true);
    assert.equal(fs.existsSync(lockFile), false);
    holder.release('first');
    await holder.done.catch(() => {});
  });

  test('after a stale takeover, the old holder finishing does not unlock the new holder', async () => {
    const dir = freshDir('lock-owner');
    const lockFile = path.join(dir, '.lock');
    const first = holdLock(dir);
    await first.acquired;
    ageFile(lockFile, 11);
    const second = holdLock(dir);
    await second.acquired;
    first.release('first');
    await first.done.catch(() => {});
    assert.equal(fs.existsSync(lockFile), true, "the old holder removed the new holder's lock");
    let ran = false;
    await assert.rejects(
      async () =>
        fsx.withLock(dir, async () => {
          ran = true;
        }),
      engineError('PLAN_LOCKED', 3),
    );
    assert.equal(ran, false);
    second.release('second');
    assert.equal(await second.done, 'second');
    assert.equal(fs.existsSync(lockFile), false);
  });

  test('a lock file another process last touched 9 minutes ago still blocks', async () => {
    const dir = freshDir('lock-file-nine');
    const lockFile = path.join(dir, '.lock');
    fs.writeFileSync(lockFile, '', { flag: 'wx' });
    const nineMinutesAgo = new Date(Date.now() - 9 * MINUTE_MS);
    fs.utimesSync(lockFile, nineMinutesAgo, nineMinutesAgo);
    let ran = false;
    await assert.rejects(
      async () =>
        fsx.withLock(dir, async () => {
          ran = true;
        }),
      engineError('PLAN_LOCKED', 3),
    );
    assert.equal(ran, false);
    assert.equal(fs.existsSync(lockFile), true);
  });

  test('a lock file another process last touched 11 minutes ago is stale and is taken over', async () => {
    const dir = freshDir('lock-file-eleven');
    const lockFile = path.join(dir, '.lock');
    fs.writeFileSync(lockFile, '', { flag: 'wx' });
    const elevenMinutesAgo = new Date(Date.now() - 11 * MINUTE_MS);
    fs.utimesSync(lockFile, elevenMinutesAgo, elevenMinutesAgo);
    let sawLock = false;
    const value = await fsx.withLock(dir, async () => {
      sawLock = fs.existsSync(lockFile);
      return 'taken over';
    });
    assert.equal(value, 'taken over');
    assert.equal(sawLock, true);
    assert.equal(fs.existsSync(lockFile), false);
  });
});

describe('fsx.mjs design rules (sections 2 and 4)', () => {
  const RULES = [
    [/['"](node:)?(child_process|http|https|net|dgram|tls|dns|worker_threads)['"]/, 'spawns processes or uses the network'],
    [/\bfetch\s*\(/, 'uses the network'],
    [/\bprocess\.(cwd|chdir)\b/, 'depends on the working directory'],
    [/\bprocess\.env\b/, 'reads process.env instead of the env it is given'],
    [/\bprocess\.(stdout|stderr|exit)\b|\bconsole\.\w+/, 'prints or exits'],
  ];

  test('never spawns a process, uses the network, reads the working directory or process.env, or prints', () => {
    const text = fs.readFileSync(new URL('../../engine/util/fsx.mjs', import.meta.url), 'utf8');
    const code = text.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[\s;{}(),])\/\/.*$/gm, '$1');
    for (const [pattern, what] of RULES) {
      assert.doesNotMatch(code, pattern, `fsx.mjs ${what}`);
    }
  });
});
