// Tests for `doctor`'s opener (D-063, BRIEF §10; Stage 6 findings P8-F03, P5 P8-F03, LR-01): the first command both
// skills run on every path prints each skill's opener as `data.opener`, so the skill quotes engine output instead of
// remembering a skill section. Every key mode, broken data files, a damaged save record and an error inside the
// command keep it. The CLI runs as a child process against a temporary state folder only; nothing contacts Hevy.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { makeTempState } from '../helpers/temp-state.mjs';
import { runCli } from '../helpers/run-cli.mjs';
import { createContext } from '../../engine/commands/_context.mjs';
import { GENERAL_GUIDANCE_SENTENCE, OPENERS, run as doctor } from '../../engine/commands/doctor.mjs';
import { EngineError } from '../../engine/util/errors.mjs';
import { statePaths } from '../../engine/util/fsx.mjs';

const SYNTHETIC_KEY = 'synthetic-doctor-key-0000-1111-2222-3333';
const NOW_MS = Date.parse('2026-12-03T09:00:00Z');
// D-063's outline and sentence, as build-plan's first message must give them.
const BUILD_PLAN_OPENER =
  'Here is how this works: I ask you some questions, build your plan and explain it, then show you a preview of what ' +
  'will be saved. Nothing reaches Hevy until you say so. This is general fitness guidance, not medical advice.';

function freshState(label) {
  return makeTempState({ label, setProcessEnv: false });
}

async function doctorJson(state, opts = {}) {
  const result = await runCli(['doctor'], { state, ...opts });
  assert.ok(result.json, `doctor printed no JSON document: ${result.stdout}${result.stderr}`);
  return result;
}

function assertOpener(data, where) {
  assert.ok(data && typeof data === 'object', `${where}: no data`);
  assert.equal(Object.keys(data)[0], 'opener', `${where}: data.opener is not the first field`);
  assert.deepEqual(data.opener, { ...OPENERS }, `${where}: data.opener`);
}

function stubContext(state, overrides) {
  const ctx = createContext({ command: 'doctor', env: state.env, cwd: state.dir, now: () => NOW_MS, paths: statePaths(state.env) });
  return { ...ctx, ...overrides };
}

describe('the openers doctor prints (D-063, BRIEF §10)', () => {
  test('one per skill, each a short outline ending in the general-guidance sentence said once', () => {
    assert.deepEqual(Object.keys(OPENERS).sort(), ['build-plan', 'recalculate-plan']);
    assert.ok(Object.isFrozen(OPENERS));
    assert.equal(GENERAL_GUIDANCE_SENTENCE, 'This is general fitness guidance, not medical advice.');
    for (const [skill, text] of Object.entries(OPENERS)) {
      assert.ok(text.startsWith('Here is how this works: '), `${skill}: the outline comes first`);
      assert.ok(text.endsWith(` ${GENERAL_GUIDANCE_SENTENCE}`), `${skill}: ends with the sentence`);
      assert.equal(text.split('medical advice').length, 2, `${skill}: the sentence appears once`);
      assert.match(text, /until you say so/, `${skill}: says nothing is written before the user's answer`);
      assert.match(text, /^[\x20-\x7e]+$/, `${skill}: one line of plain ASCII text`);
      assert.ok(text.length <= 300, `${skill}: brief (${text.length} characters)`);
    }
  });

  test('build-plan\'s is D-063\'s outline: questions, the plan explained, a preview, nothing in Hevy until the user says so', () => {
    assert.equal(OPENERS['build-plan'], BUILD_PLAN_OPENER);
  });

  test('recalculate-plan\'s outline promises no Hevy read, so it also fits a local-only plan (local-only.md)', () => {
    const text = OPENERS['recalculate-plan'];
    assert.match(text, /check-in/);
    assert.match(text, /preview/);
    assert.doesNotMatch(text, /Hevy|workouts?\b/, 'a local-only plan reads no workouts from Hevy');
  });
});

describe('doctor prints data.opener on every path (Stage 6 P8-F03, LR-01)', () => {
  test('no key, the key file template, a stored key and an environment key: the same openers, first in data', async () => {
    const state = freshState('cli-doctor-keys');
    try {
      let result = await doctorJson(state);
      assert.equal(result.code, 0);
      assert.equal(result.json.data.key.source, 'none', 'no key (local-only mode or the key conversation)');
      assertOpener(result.json.data, 'no key');

      assert.equal((await runCli(['key-file'], { state })).code, 0);
      result = await doctorJson(state);
      assert.equal(result.json.data.key.problem, 'FILE_NO_KEY_LINE');
      assertOpener(result.json.data, 'the empty key-file template');

      state.writeKeyFile(SYNTHETIC_KEY);
      result = await doctorJson(state);
      assert.equal(result.json.data.key.source, 'file');
      assertOpener(result.json.data, 'a stored key');
      assert.ok(!result.stdout.includes(SYNTHETIC_KEY), 'never the key');

      result = await doctorJson(state, { key: SYNTHETIC_KEY });
      assert.equal(result.json.data.key.source, 'env');
      assertOpener(result.json.data, 'an environment key');
      assert.ok(!result.stdout.includes(SYNTHETIC_KEY), 'never the key');
    } finally {
      state.cleanup();
    }
  });

  test('with problems doctor reports and exits 0 for: a damaged save record, a broken workout cache, a stale key inbox', async () => {
    const state = freshState('cli-doctor-problems');
    try {
      state.writeFile('plans/full-body-3x/journal.json', '{ not json');
      state.writeFile('.cache/hevy/workouts.json', '{ not json');
      state.writeFile('.tmp/key-inbox.txt', `${SYNTHETIC_KEY}\n`);
      const result = await doctorJson(state);
      assert.equal(result.code, 0, result.stdout);
      assert.equal(result.json.ok, true);
      assert.equal(result.json.data.pendingApply[0]?.damaged, true, 'the damaged save record is reported');
      assert.equal(typeof result.json.data.cache.workoutsProblem, 'string', 'the broken cache is reported');
      assert.equal(result.json.data.staleKeyInboxRemoved, true);
      assertOpener(result.json.data, 'reported problems');
      assert.ok(!result.stdout.includes(SYNTHETIC_KEY), 'never the inbox key');
    } finally {
      state.cleanup();
    }
  });

  test('broken data files (taxonomy, database, rules) are reported with ok false, and the openers stay', async () => {
    const state = freshState('cli-doctor-data');
    try {
      const broken = (code) => () => {
        throw new EngineError(code, `The ${code} file does not load.`);
      };
      const out = await doctor({}, stubContext(state, { taxonomy: broken('TAXONOMY_INVALID'), rules: broken('RULES_INVALID') }));
      assert.equal(out.failure, undefined, 'a broken data file is reported, not thrown');
      assert.equal(out.data.data.taxonomy.ok, false);
      assert.equal(out.data.data.database.ok, false);
      assert.equal(out.data.data.rules.ok, false);
      assertOpener(out.data, 'broken data files');
    } finally {
      state.cleanup();
    }
  });

  test('an error raised inside doctor keeps its code, message and exit, and still prints the openers', async () => {
    const state = freshState('cli-doctor-error');
    try {
      const out = await doctor({}, stubContext(state, {
        loadKey: () => {
          throw new EngineError('STATE_UNREADABLE', 'The planner cannot read its state folder.', { folder: 'plans' }, 3);
        },
      }));
      assert.deepEqual(out.failure, {
        code: 'STATE_UNREADABLE', message: 'The planner cannot read its state folder.', details: { folder: 'plans' }, exit: 3,
      });
      assertOpener(out.data, 'an error inside doctor');
      assert.equal(out.data.staleKeyInboxRemoved, false);
      assert.equal(typeof out.data.node, 'string');
    } finally {
      state.cleanup();
    }
  });

  test('an error that is not an EngineError (a bug) is not hidden: it still escapes as an internal error', async () => {
    const state = freshState('cli-doctor-bug');
    try {
      const ctx = stubContext(state, {
        loadKey: () => {
          throw new TypeError('a bug');
        },
      });
      await assert.rejects(doctor({}, ctx), TypeError);
    } finally {
      state.cleanup();
    }
  });
});
