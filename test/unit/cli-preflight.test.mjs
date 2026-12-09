// Tests for the entry point's Node.js version guard (R-11-031; BRIEF §11 "a missing or too-old prerequisite fails with
// a clear plain-language message, not a stack trace"; DESIGN.md 2, 4.19, 5.1 exit 3 NODE_TOO_OLD). engine/cli.mjs is
// run as a child process the way the skills run it, with `process.versions.node` replaced before the entry point loads
// (an `--import` of a data URL), so an old Node is simulated on the Node running the tests. Below 22 the guard prints
// one JSON document naming Node.js 22 and the version found, exits 3 and writes nothing to stderr; from 22 on the
// command runs.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { describe, test } from 'node:test';

import { buildChildEnv, CLI_RELATIVE_PATH } from '../helpers/run-cli.mjs';
import { REPO_ROOT, makeTempState } from '../helpers/temp-state.mjs';

const STACK_LINE = /\n\s+at\s/;

/** Runs `node engine/cli.mjs doctor` with `process.versions.node` reading `version`. */
function doctorUnder(version) {
  const preload = `data:text/javascript,Object.defineProperty(process.versions,"node",{value:${encodeURIComponent(JSON.stringify(version))}})`;
  const state = makeTempState({ label: 'cli-preflight', setProcessEnv: false });
  try {
    const run = spawnSync(process.execPath, ['--import', preload, CLI_RELATIVE_PATH, 'doctor'], {
      cwd: REPO_ROOT,
      env: buildChildEnv({ state }),
      encoding: 'utf8',
      timeout: 60_000,
      windowsHide: true,
    });
    return { code: run.status, stdout: run.stdout, stderr: run.stderr };
  } finally {
    state.cleanup();
  }
}

describe('the Node.js version guard (R-11-031)', () => {
  for (const version of ['20.11.1', '21.7.3', '18.0.0', '12.22.12']) {
    test(`Node ${version}: NODE_TOO_OLD in plain language naming Node.js 22, exit 3, no stack trace`, () => {
      const run = doctorUnder(version);
      assert.equal(run.code, 3, `exit code: ${run.stdout}${run.stderr}`);
      assert.equal(run.stderr, '', 'nothing on stderr');
      const lines = run.stdout.split('\n').filter((line) => line !== '');
      assert.equal(lines.length, 1, `one line on stdout: ${run.stdout}`);
      const out = JSON.parse(lines[0]);
      assert.equal(out.ok, false);
      assert.equal(out.error.code, 'NODE_TOO_OLD');
      assert.match(out.error.message, /Node\.js 22 or newer/);
      assert.ok(out.error.message.includes(version), `the version found is named: ${out.error.message}`);
      assert.match(out.error.message, /https:\/\/nodejs\.org/, 'it says where to get a current Node');
      assert.ok(!STACK_LINE.test(run.stdout), 'no stack trace');
    });
  }

  test('a version that does not read as a number is treated as too old', () => {
    const run = doctorUnder('unknown');
    assert.equal(run.code, 3);
    assert.equal(JSON.parse(run.stdout).error.code, 'NODE_TOO_OLD');
  });

  test('Node 22.0.0 passes the guard and the command runs', () => {
    const run = doctorUnder('22.0.0');
    assert.equal(run.code, 0, `exit code: ${run.stdout.slice(0, 2000)}${run.stderr}`);
    const out = JSON.parse(run.stdout);
    assert.equal(out.ok, true);
    assert.equal(out.command, 'doctor');
    assert.equal(out.data.node, '22.0.0', 'doctor reports the version it runs on');
  });
});
