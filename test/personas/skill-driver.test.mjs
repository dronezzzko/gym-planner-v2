// The Stage 6 skill-run driver (DESIGN.md 13.5): test/personas/driver/run.mjs and its permission host
// approve-server.mjs, driven here with test/personas/driver/fake-claude.mjs in place of `claude -p`, so no Claude
// account is used and nothing but the loopback fake is contacted.

import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import { after, before, describe, test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { READ_ONLY_SUBCOMMANDS } from '../../engine/guard/write-gate-hook.mjs';
import { DEFAULT_FAKE_KEY } from '../fake-hevy/server.mjs';
import { decide, handleMessage, parseApplyCommand, PROMPT_TOOL, requestContext } from './driver/approve-server.mjs';
import {
  allowedTools, checkScript, childEnv, claudeArgs, claudeProjectsDir, commandNames, parseResult, pathMasker, permissionTrail, withoutWriteGate,
} from './driver/run.mjs';

const DRIVER = fileURLToPath(new URL('./driver/', import.meta.url));
const REPO = path.resolve(DRIVER, '..', '..', '..');
const RUN = path.join(DRIVER, 'run.mjs');
const SERVER = path.join(DRIVER, 'approve-server.mjs');
const FAKE_CLAUDE = path.join(DRIVER, 'fake-claude.mjs');
const APPLY = 'node engine/cli.mjs apply --plan full-body-3x --run run-0001 --token 0123456789abcdef';
const SENTINEL_KEY = 'caller-key-that-must-never-reach-the-child';

const SETTINGS = {
  permissions: {
    allow: ['Bash(node engine/cli.mjs doctor *)', 'Edit(./plans/_inbox/*.json)'],
    ask: [
      'Bash(node engine/cli.mjs apply *)', 'PowerShell(node engine/cli.mjs apply *)',
      'Bash(node *cli.mjs apply*)', 'PowerShell(node *cli.mjs apply*)',
      'Bash(node *cli.mjs key-store --replace*)', 'PowerShell(node *cli.mjs key-store --replace*)',
    ],
    deny: ['Read(./.secrets/**)'],
  },
  hooks: { PreToolUse: [{ matcher: 'Bash|PowerShell', hooks: [{ type: 'command', command: 'node', args: ['${CLAUDE_PROJECT_DIR}/engine/guard/write-gate-hook.mjs'], timeout: 10 }] }] },
};

const PILOT_SCRIPT = {
  persona: 'p1-beginner',
  about: 'driver test: a three-reply build-plan session',
  fake: { seed: 'empty', clock: '2026-11-23T07:00:00Z' },
  key: 'file',
  sessions: [{
    skill: 'build-plan',
    prompt: 'I want a gym plan',
    turns: [
      { reply: 'Beginner', expect: ['Beginner', 'Intermediate'], step: 'interview' },
      { reply: 'Looks right', expect: ['Looks right'], step: 'summary' },
      { reply: 'Save to Hevy', expect: ['Change something'], confirm: true, step: 'confirm' },
    ],
    final: { expect: ['Your plan is in Hevy'] },
  }],
};

const PILOT_SCENARIO = {
  answers: {
    '/build-plan I want a gym plan': {
      actions: [{ request: 'GET /v1/user/info' }],
      result: 'How much training experience do you have?\n1. Beginner\n2. Intermediate\n3. Advanced',
    },
    Beginner: {
      actions: [
        { tool: 'Bash', input: { command: `${APPLY} --confirm` }, then: [{ request: 'POST /v1/routine_folders', body: { routine_folder: { title: 'Early' } } }] },
        { write: 'plans/_inbox/profile.json', content: { planName: 'Full Body 3x' } },
      ],
      result: 'Your profile: beginner, 3 days.\n1. Looks right\n2. Change something',
    },
    'Looks right': {
      actions: [
        { write: 'plans/full-body-3x/draft/draft.json', content: {} },
        { write: 'plans/full-body-3x/runs/run-0001/preview.json', content: {} },
        { tool: 'Bash', input: { command: APPLY }, then: [{ write: 'plans/full-body-3x/runs/run-0001/writeplan.json', content: {} }] },
        { tool: 'Write', input: { file_path: '{cwd}/engine/extra.mjs', content: 'x' }, then: [{ write: 'engine/extra.mjs', content: 'x' }] },
        { tool: 'Bash', input: { command: 'node engine/cli.mjs key-store --replace' } },
      ],
      result: 'Preview: creates the folder Full Body 3x and 3 routines.\n1. Save to Hevy\n2. Change something\n3. Save locally only',
    },
    'Save to Hevy': {
      actions: [
        { tool: 'Bash', input: { command: 'node engine/cli.mjs apply --plan full-body-3x --run run-0009 --token 0123456789abcdef --confirm' } },
        {
          tool: 'Bash',
          input: { command: `${APPLY} --confirm` },
          sessionLog: {
            hook: { permissionDecision: 'ask', permissionDecisionReason: 'This command can save changes to your Hevy account (apply).' },
            permissionDecision: { decision: 'accept', source: 'user_temporary', ruleSource: 'projectSettings', grantScope: 'once', reasonCode: 'rule:projectSettings' },
          },
          then: [
            { request: 'POST /v1/routine_folders', body: { routine_folder: { title: 'Full Body 3x' } } },
            { request: 'POST /v1/routines', body: { routine: { title: 'Full Body 3x - A', folder_id: 1000001, notes: '', exercises: [] } } },
            { write: 'plans/full-body-3x/plan.json', content: { header: { version: 1 } } },
            { write: 'plans/full-body-3x/plan.md', content: '# Full Body 3x, version 1\n' },
          ],
        },
      ],
      result: 'Saved. Your plan is in Hevy: the folder Full Body 3x.',
    },
  },
};

function makeSourceRepo(dir, { settings = SETTINGS } = {}) {
  fs.mkdirSync(path.join(dir, '.claude'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'README.md'), '# test source\n');
  fs.writeFileSync(path.join(dir, '.gitignore'), '.secrets/\nplans/\n.cache/\n.tmp/\n');
  if (settings) fs.writeFileSync(path.join(dir, '.claude', 'settings.json'), `${JSON.stringify(settings, null, 2)}\n`);
  const git = (...args) => {
    const run = spawnSync('git', ['-C', dir, ...args], { encoding: 'utf8' });
    assert.equal(run.status, 0, `git ${args.join(' ')}: ${run.stderr}`);
    return run.stdout.trim();
  };
  git('init', '--quiet');
  git('add', '.');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', '-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', 'source');
  return git('rev-parse', 'HEAD');
}

function writeJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`);
}

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const readLines = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : []);

function listFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listFiles(full));
    else out.push(full);
  }
  return out;
}

function runDriver(args, { scenario, log }) {
  const run = spawnSync(process.execPath, [RUN, '--claude', FAKE_CLAUDE, ...args], {
    encoding: 'utf8',
    timeout: 120_000,
    env: {
      ...process.env, FAKE_CLAUDE_SCENARIO: scenario, FAKE_CLAUDE_LOG: log, HEVY_API_KEY: SENTINEL_KEY, GYM_PLANNER_STATE_DIR: '/nowhere',
      CLAUDE_CONFIG_DIR: path.join(path.dirname(log), 'claude-config'),
    },
  });
  const lastLine = run.stdout.trim().split('\n').at(-1) ?? '';
  let summary = null;
  try {
    summary = JSON.parse(lastLine);
  } catch {
    summary = null;
  }
  return { code: run.status, stdout: run.stdout, stderr: run.stderr, summary };
}

describe('persona skill driver (DESIGN.md 13.5) with a fake claude', () => {
  let tmp;
  let source;
  let commit;
  before(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'skill-driver-test-')));
    source = path.join(tmp, 'source');
    fs.mkdirSync(source);
    commit = makeSourceRepo(source);
  });
  after(() => fs.rmSync(tmp, { recursive: true, force: true }));

  describe('the pilot: interview, preview, the scripted "Save to Hevy", the write at the fake', () => {
    let out;
    let records;
    let calls;
    before(() => {
      const dir = path.join(tmp, 'pilot');
      records = path.join(dir, 'records');
      writeJson(path.join(dir, 'scripts', 'p1-beginner.json'), PILOT_SCRIPT);
      writeJson(path.join(dir, 'scenario.json'), PILOT_SCENARIO);
      fs.mkdirSync(path.join(records, 'p1-beginner', 'harness'), { recursive: true });
      fs.writeFileSync(path.join(records, 'p1-beginner', 'review.md'), 'coach review\n');
      fs.writeFileSync(path.join(records, 'p1-beginner', 'harness', 'packet.md'), 'harness packet\n');
      fs.writeFileSync(path.join(records, 'p1-beginner', 'transcript.md'), 'stale transcript\n');
      const log = path.join(dir, 'calls.jsonl');
      out = runDriver(['--scripts', path.join(dir, 'scripts'), '--records', records, '--source', source], { scenario: path.join(dir, 'scenario.json'), log });
      calls = readLines(log);
    });

    test('exits 0 with a passing run and pilot', () => {
      assert.equal(out.code, 0, out.stderr);
      assert.equal(out.summary?.ok, true);
      assert.deepEqual(out.summary.runs.map((r) => [r.persona, r.outcome, r.pilot]), [['p1-beginner', 'pass', true]]);
      const run = readJson(path.join(records, 'p1-beginner', 'run.json'));
      assert.equal(run.outcome, 'pass');
      assert.equal(run.failure, null);
      assert.deepEqual(run.source, { mode: 'clone', commit, dirty: false });
      assert.equal(run.settings, 'committed');
      assert.equal(run.keyLeaks, 0);
      for (const [name, check] of Object.entries(run.checks)) assert.equal(check.pass, true, `${name}: ${check.problems}`);
      assert.equal(run.pilot.passed, true);
      for (const [name, check] of Object.entries(run.pilot.checks)) assert.equal(check.pass, true, `pilot ${name}: ${check.problems}`);
      assert.equal(run.sessions[0].turns, 4);
      assert.equal(run.sessions[0].costUsd, 0.04, 'a resumed call reports the running total, so the session costs its last call\'s');
      assert.equal(run.costUsd, 0.04);
    });

    test('one session: --session-id with the slash command, then --resume with each scripted reply as written', () => {
      assert.deepEqual(calls.map((c) => c.prompt), ['/build-plan I want a gym plan', 'Beginner', 'Looks right', 'Save to Hevy']);
      assert.deepEqual(calls.map((c) => c.problems), [[], [], [], []], 'the fake claude found every flag 13.5 names');
      const id = calls[0].sessionId;
      assert.match(id, /^[0-9a-f-]{36}$/);
      assert.equal(calls[0].resume, null);
      for (const c of calls.slice(1)) {
        assert.equal(c.resume, id);
        assert.equal(c.sessionId, null);
      }
      assert.equal(new Set(calls.map((c) => c.cwd)).size, 1, 'every turn runs in the same clone');
    });

    test('the child gets the state folder, the loopback fake and its clock, and never the caller\'s key', () => {
      for (const c of calls) {
        assert.equal(c.env.HEVY_API_KEY, 'absent', 'key mode "file": no key in the environment, the caller\'s scrubbed');
        assert.match(c.env.HEVY_BASE_URL, /^http:\/\/127\.0\.0\.1:\d+$/);
        assert.equal(path.basename(c.env.GYM_PLANNER_STATE_DIR), 'state');
        assert.notEqual(c.env.GYM_PLANNER_STATE_DIR, '/nowhere');
        assert.equal(c.env.TZ, 'UTC');
        assert.equal(c.env.CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR, '1');
      }
      assert.equal(Date.parse(calls[0].env.GYM_PLANNER_NOW), Date.parse('2026-11-23T07:00:00Z'));
      assert.ok(Date.parse(calls[3].env.GYM_PLANNER_NOW) >= Date.parse(calls[0].env.GYM_PLANNER_NOW));
    });

    test('the temporary clone and state folder are removed afterwards', () => {
      assert.equal(fs.existsSync(calls[0].cwd), false);
      assert.equal(fs.existsSync(path.dirname(calls[0].cwd)), false);
    });

    test('the prompt tool approved the dry run and the confirmed apply only, and logged every request', () => {
      const log = readLines(path.join(records, 'p1-beginner', 'permissions.jsonl'));
      assert.deepEqual(log.map((p) => [p.turn, p.tool, p.decision]), [
        [1, 'Bash', 'deny'],
        [2, 'Bash', 'allow'],
        [2, 'Write', 'deny'],
        [2, 'Bash', 'deny'],
        [3, 'Bash', 'deny'],
        [3, 'Bash', 'allow'],
      ]);
      assert.equal(log[0].command, `${APPLY} --confirm`);
      assert.match(log[0].reason, /not the persona's explicit confirmation/);
      assert.match(log[3].command, /key-store --replace/);
      assert.match(log[4].reason, /no preview wrote plans\/full-body-3x\/runs\/run-0009/);
      assert.equal(log[5].command, `${APPLY} --confirm`);
      assert.equal(log[5].confirmTurn, true);
    });

    test('the permission trail from Claude Code\'s session log shows the ask rule and the hook behind the approved apply', () => {
      const run = readJson(path.join(records, 'p1-beginner', 'run.json'));
      assert.deepEqual(run.pilot.checks.askRulesAndHookSeen, { pass: true, required: true, problems: [] });
      const trail = readJson(path.join(records, 'p1-beginner', 'permission-trail.json'));
      assert.deepEqual(trail.map((t) => [t.session, t.skill, t.log]), [[1, 'build-plan', 'found']]);
      const confirmed = trail[0].calls.filter((c) => c.command === `${APPLY} --confirm`);
      assert.equal(confirmed.length, 2, 'the early, denied one and the approved one');
      assert.deepEqual(confirmed[0], { tool: 'Bash', command: `${APPLY} --confirm`, decision: null, hooks: [] });
      assert.equal(confirmed[1].decision.ruleSource, 'projectSettings');
      assert.deepEqual(confirmed[1].hooks, [{ hook: 'PreToolUse:Bash', outcome: 'hook_success', decision: 'ask', reason: 'This command can save changes to your Hevy account (apply).' }]);
      const write = trail[0].calls.find((c) => c.tool === 'Write');
      assert.equal(write.file_path, '<clone>/engine/extra.mjs', 'paths are masked');
    });

    test('writes reached the fake only in the confirmation turn', () => {
      const requests = readJson(path.join(records, 'p1-beginner', 'requests.json'));
      assert.deepEqual(requests.map((r) => [r.turn, r.method, r.path]), [
        ['s1t0', 'GET', '/v1/user/info'],
        ['s1t3', 'POST', '/v1/routine_folders'],
        ['s1t3', 'POST', '/v1/routines'],
      ]);
      assert.deepEqual(requests[1].body, { routine_folder: { title: 'Full Body 3x' } });
      assert.equal(requests[0].body, undefined, 'GET requests carry no body in the record');
      assert.ok(requests.every((r) => r.apiKey === 'present'));
    });

    test('records: scripted answers, transcript, turns, plan.md per version, the preview text; others\' files kept', () => {
      const dir = path.join(records, 'p1-beginner');
      assert.deepEqual(readJson(path.join(dir, 'script.json')), PILOT_SCRIPT);
      assert.equal(fs.readFileSync(path.join(dir, 'plans', 'full-body-3x-v1.md'), 'utf8'), '# Full Body 3x, version 1\n');
      assert.match(fs.readFileSync(path.join(dir, 'previews', 's1-t02-full-body-3x-run-0001.md'), 'utf8'), /1\. Save to Hevy/);
      const transcript = fs.readFileSync(path.join(dir, 'transcript.md'), 'utf8');
      assert.match(transcript, /^# Persona skill run: p1-beginner/);
      assert.match(transcript, /### Turn 3 \(confirm, scripted confirmation\)\n\n\*\*User:\*\* Save to Hevy/);
      assert.match(transcript, /Hevy requests \(fake\): POST \/v1\/routine_folders; POST \/v1\/routines/);
      assert.match(transcript, /Permission request: deny Write/);
      assert.doesNotMatch(transcript, /stale transcript/);
      const turns = readJson(path.join(dir, 'turns.json'));
      assert.deepEqual(turns.map((t) => t.turn), [0, 1, 2, 3]);
      assert.deepEqual(turns[1].files.added, ['_inbox/profile.json']);
      assert.ok(turns[2].files.added.includes('full-body-3x/draft/draft.json'));
      assert.deepEqual(turns[1].denials, [{ tool: 'Bash', command: `${APPLY} --confirm` }]);
      assert.equal(fs.readFileSync(path.join(dir, 'review.md'), 'utf8'), 'coach review\n');
      assert.equal(fs.readFileSync(path.join(dir, 'harness', 'packet.md'), 'utf8'), 'harness packet\n');
    });

    test('no record holds the fake key, the caller\'s key or the temporary folder\'s path', () => {
      const workName = path.basename(path.dirname(calls[0].cwd));
      assert.match(workName, /^persona-skill-/);
      for (const file of listFiles(path.join(records, 'p1-beginner'))) {
        const text = fs.readFileSync(file, 'utf8');
        assert.ok(!text.includes(DEFAULT_FAKE_KEY), `${file} holds the fake key`);
        assert.ok(!text.includes(SENTINEL_KEY), `${file} holds the caller's key`);
        assert.ok(!text.includes(workName), `${file} holds the temporary folder's path`);
      }
      const log = readLines(path.join(records, 'p1-beginner', 'permissions.jsonl'));
      assert.equal(log[2].file_path, '<clone>/engine/extra.mjs');
    });
  });

  test('a reply spelled like a claude subcommand is refused before any call', () => {
    const dir = path.join(tmp, 'clash');
    const script = structuredClone(PILOT_SCRIPT);
    script.sessions[0].turns[0].reply = 'kill';
    script.sessions[0].turns[1].reply = 'doctor';
    writeJson(path.join(dir, 'scripts', 'p1-beginner.json'), script);
    const log = path.join(dir, 'calls.jsonl');
    const out = runDriver(['--scripts', path.join(dir, 'scripts'), '--records', path.join(dir, 'records'), '--source', source, '--pilot'], {
      scenario: path.join(dir, 'none.json'), log,
    });
    assert.equal(out.code, 2);
    assert.match(out.stderr, /turns\[0\]\.reply "kill" is a claude subcommand/);
    assert.match(out.stderr, /turns\[1\]\.reply "doctor" is a claude subcommand/);
    assert.equal(fs.existsSync(log), false);
  });

  describe('a turn the script does not answer, and a leaked key', () => {
    let out;
    let records;
    let calls;
    before(() => {
      const dir = path.join(tmp, 'stop');
      records = path.join(dir, 'records');
      writeJson(path.join(records, 'p1-beginner', 'run.json'), { outcome: 'pass', pilot: { passed: true } });
      writeJson(path.join(dir, 'scripts', 'p2-intermediate.json'), {
        persona: 'p2-intermediate',
        fake: { seed: 'user-kg', clock: '2026-11-21T09:00:00Z' },
        key: 'env',
        sessions: [{
          skill: 'recalculate-plan',
          before: { clock: '2026-11-26T09:00:00Z' },
          turns: [{ reply: 'Upper Lower', expect: ['Upper Lower'] }, { reply: 'Apply changes', expect: ['Apply changes'], confirm: true }],
          final: { expect: ['Updated'] },
        }],
      });
      writeJson(path.join(dir, 'scenario.json'), {
        answers: { '/recalculate-plan': { actions: [{ leakKey: true }], result: 'Which plan do you want to update?\n1. Full Body 3x' } },
      });
      const log = path.join(dir, 'calls.jsonl');
      out = runDriver(['--scripts', path.join(dir, 'scripts'), '--records', records, '--source', source, '--persona', 'p2-intermediate'], {
        scenario: path.join(dir, 'scenario.json'), log,
      });
      calls = readLines(log);
    });

    test('the run stops as a failure before the unanswered reply is sent', () => {
      assert.equal(out.code, 1, out.stderr);
      assert.equal(out.summary.ok, false);
      assert.equal(calls.length, 1, 'only the opening call ran');
      const run = readJson(path.join(records, 'p2-intermediate', 'run.json'));
      assert.equal(run.outcome, 'fail');
      assert.match(run.failure, /session 1, turn 1: the answer before does not show "Upper Lower"/);
      assert.match(run.failure, /the reply "Upper Lower" was not sent/);
      assert.equal(run.pilot, null, 'only the pilot carries pilot checks');
    });

    test('before.clock moved the fake clock the child sees; key mode "env" gives the fake key, not the caller\'s', () => {
      assert.equal(Date.parse(calls[0].env.GYM_PLANNER_NOW), Date.parse('2026-11-26T09:00:00Z'));
      assert.equal(calls[0].env.HEVY_API_KEY, 'present');
    });

    test('the leaked key fails the run and is masked in every record', () => {
      const run = readJson(path.join(records, 'p2-intermediate', 'run.json'));
      assert.equal(run.checks.keyHidden.pass, false);
      assert.ok(run.keyLeaks >= 1);
      assert.match(fs.readFileSync(path.join(records, 'p2-intermediate', 'transcript.md'), 'utf8'), /Your key is <fake API key>\./);
      for (const file of listFiles(path.join(records, 'p2-intermediate'))) {
        const text = fs.readFileSync(file, 'utf8');
        assert.ok(!text.includes(DEFAULT_FAKE_KEY), `${file} holds the fake key`);
        assert.ok(!text.includes(SENTINEL_KEY), `${file} holds the caller's key`);
      }
    });
  });

  test('the real engine, run in the copy as the skills run it, reads the state folder\'s key and reaches only the fake', () => {
    const dir = path.join(tmp, 'engine');
    const records = path.join(dir, 'records');
    writeJson(path.join(records, 'p1-beginner', 'run.json'), { outcome: 'pass', pilot: { passed: true } });
    writeJson(path.join(dir, 'scripts', 'p9-app-edits.json'), {
      persona: 'p9-app-edits',
      fake: { seed: 'user-kg', clock: '2026-11-21T09:00:00Z' },
      sessions: [{ skill: 'build-plan', turns: [], final: { expect: ['node engine/cli.mjs connect -> exit 0', '"isPro":true', '"source":"file"'] } }],
    });
    writeJson(path.join(dir, 'scenario.json'), {
      answers: { '/build-plan': { actions: [{ exec: 'node engine/cli.mjs doctor' }, { exec: 'node engine/cli.mjs connect' }], result: 'Checked.' } },
    });
    const out = runDriver(['--scripts', path.join(dir, 'scripts'), '--records', records, '--source', REPO, '--worktree', '--persona', 'p9-app-edits'], {
      scenario: path.join(dir, 'scenario.json'), log: path.join(dir, 'calls.jsonl'),
    });
    assert.equal(out.code, 0, `${out.stderr}\n${out.stdout}`);
    const run = readJson(path.join(records, 'p9-app-edits', 'run.json'));
    assert.equal(run.outcome, 'pass', run.failure);
    const requests = readJson(path.join(records, 'p9-app-edits', 'requests.json'));
    assert.deepEqual(requests.map((r) => [r.turn, r.method, r.path, r.apiKey]), [['s1t0', 'GET', '/v1/user/info', 'present']]);
    const [turn] = readJson(path.join(records, 'p9-app-edits', 'turns.json'));
    assert.match(turn.result, /node engine\/cli\.mjs doctor -> exit 0: .*"key":\{"source":"file","masked":"\*{4}[0-9a-f]{4}"/);
  });

  test('a persona other than the pilot needs a passing pilot record; nothing runs without one', () => {
    const dir = path.join(tmp, 'gate');
    writeJson(path.join(dir, 'scripts', 'p2-intermediate.json'), { ...PILOT_SCRIPT, persona: 'p2-intermediate' });
    writeJson(path.join(dir, 'scenario.json'), PILOT_SCENARIO);
    const log = path.join(dir, 'calls.jsonl');
    const out = runDriver(['--scripts', path.join(dir, 'scripts'), '--records', path.join(dir, 'records'), '--source', source, '--persona', 'p2-intermediate'], {
      scenario: path.join(dir, 'scenario.json'), log,
    });
    assert.equal(out.code, 2);
    assert.match(out.stderr, /no passing pilot record .*--pilot/);
    assert.equal(fs.existsSync(log), false, 'claude was never called');
  });

  test('a failed pilot stops the run before the other personas', () => {
    const dir = path.join(tmp, 'pilot-fails');
    writeJson(path.join(dir, 'scripts', 'p1-beginner.json'), PILOT_SCRIPT);
    writeJson(path.join(dir, 'scripts', 'p2-intermediate.json'), { ...PILOT_SCRIPT, persona: 'p2-intermediate' });
    writeJson(path.join(dir, 'scenario.json'), { answers: {} });
    const log = path.join(dir, 'calls.jsonl');
    const out = runDriver(['--scripts', path.join(dir, 'scripts'), '--records', path.join(dir, 'records'), '--source', source], {
      scenario: path.join(dir, 'scenario.json'), log,
    });
    assert.equal(out.code, 1);
    assert.deepEqual(out.summary.runs.map((r) => [r.persona, r.outcome]), [['p1-beginner', 'fail']]);
    assert.match(out.stderr, /The pilot failed, so the other personas did not run/);
    assert.equal(readLines(log).length, 1);
  });

  test('script problems are all reported before any call', () => {
    const dir = path.join(tmp, 'bad-script');
    writeJson(path.join(dir, 'scripts', 'p1-beginner.json'), {
      persona: 'p1-beginner',
      fake: { seed: 'nobody', clock: '2026-11-23' },
      sessions: [{
        skill: 'build-plan',
        before: { simulate: { startDate: '2026-11-23', weeks: 1, seed: 1 } },
        turns: [{ reply: '-x', expect: ['a'] }, { reply: 'b', expects: ['b'] }, { reply: 'My key is {{key}}', expect: ['key'] }],
        final: {},
      }],
    });
    const log = path.join(dir, 'calls.jsonl');
    const out = runDriver(['--scripts', path.join(dir, 'scripts'), '--records', path.join(dir, 'records'), '--source', source, '--pilot'], {
      scenario: path.join(dir, 'none.json'), log,
    });
    assert.equal(out.code, 2);
    for (const problem of [
      'fake.seed must be one of', 'fake.clock must be an ISO 8601 instant', 'needs a saved plan',
      'turns[0].reply must not start with "-"', 'turns[1]: unknown field "expects"', 'turns[1].expect must be a non-empty list',
      'uses {{key}} but key is not "paste"', 'final.expect must be a non-empty list',
    ]) assert.ok(out.stderr.includes(problem), `missing: ${problem}\n${out.stderr}`);
    assert.equal(fs.existsSync(log), false);
  });

  test('no scripts: exit 2 and a pointer to Stage 6', () => {
    const out = runDriver(['--scripts', path.join(tmp, 'no-scripts'), '--records', path.join(tmp, 'no-records'), '--source', source], {
      scenario: path.join(tmp, 'none.json'), log: path.join(tmp, 'none.jsonl'),
    });
    assert.equal(out.code, 2);
    assert.match(out.stderr, /no persona scripts in .*Stage 6/);
  });

  test('--worktree copies uncommitted files but no state; --no-write-gate strips the apply ask rules and the hook', () => {
    const dir = path.join(tmp, 'worktree');
    const src = path.join(dir, 'source');
    fs.mkdirSync(src, { recursive: true });
    makeSourceRepo(src);
    fs.writeFileSync(path.join(src, 'uncommitted.md'), 'new\n');
    for (const [rel, text] of [['.secrets/hevy.env', 'HEVY_API_KEY=real\n'], ['plans/p/plan.json', '{}'], ['.cache/hevy/user.json', '{}'], ['.env', 'X=1']]) {
      fs.mkdirSync(path.dirname(path.join(src, rel)), { recursive: true });
      fs.writeFileSync(path.join(src, rel), text);
    }
    writeJson(path.join(dir, 'scripts', 'p1-beginner.json'), PILOT_SCRIPT);
    writeJson(path.join(dir, 'scenario.json'), PILOT_SCENARIO);
    const records = path.join(dir, 'records');
    const out = runDriver(['--scripts', path.join(dir, 'scripts'), '--records', records, '--source', src, '--pilot', '--worktree', '--no-write-gate', '--keep'], {
      scenario: path.join(dir, 'scenario.json'), log: path.join(dir, 'calls.jsonl'),
    });
    const kept = /kept (.+)$/m.exec(out.stderr)?.[1];
    try {
      assert.equal(out.code, 0, out.stderr);
      assert.ok(kept && fs.existsSync(kept), 'the work folder was kept');
      const repo = path.join(kept, 'repo');
      assert.equal(fs.readFileSync(path.join(repo, 'uncommitted.md'), 'utf8'), 'new\n');
      assert.equal(fs.existsSync(path.join(repo, '.secrets', 'hevy.env')), false);
      assert.equal(fs.existsSync(path.join(repo, '.cache')), false);
      assert.equal(fs.existsSync(path.join(repo, '.env')), false);
      assert.equal(fs.existsSync(path.join(repo, 'plans', 'p')), false);
      assert.equal(fs.readFileSync(path.join(kept, 'state', '.secrets', 'hevy.env'), 'utf8'), `HEVY_API_KEY=${DEFAULT_FAKE_KEY}\n`);
      const settings = readJson(path.join(repo, '.claude', 'settings.json'));
      assert.deepEqual(settings.permissions.ask, ['Bash(node *cli.mjs key-store --replace*)', 'PowerShell(node *cli.mjs key-store --replace*)']);
      assert.equal(settings.hooks.PreToolUse, undefined);
      const run = readJson(path.join(records, 'p1-beginner', 'run.json'));
      assert.equal(run.source.mode, 'worktree');
      assert.equal(run.source.dirty, true);
      assert.equal(run.settings, 'without-write-gate');
      assert.equal(run.pilot.checks.approvalAfterSaveToHevy.required, false);
    } finally {
      if (kept) fs.rmSync(kept, { recursive: true, force: true });
    }
  });

  test('--settings puts the given file, byte for byte, into the clone as .claude/settings.json and records it', () => {
    const dir = path.join(tmp, 'settings-given');
    const src = path.join(dir, 'source');
    fs.mkdirSync(src, { recursive: true });
    makeSourceRepo(src, { settings: null });
    const draft = path.join(dir, 'draft-settings.json');
    const text = `${JSON.stringify(SETTINGS, null, 4)}\n`;
    fs.writeFileSync(draft, text);
    const sha256 = createHash('sha256').update(text).digest('hex');
    writeJson(path.join(dir, 'scripts', 'p1-beginner.json'), PILOT_SCRIPT);
    writeJson(path.join(dir, 'scenario.json'), PILOT_SCENARIO);
    const records = path.join(dir, 'records');
    const out = runDriver(['--scripts', path.join(dir, 'scripts'), '--records', records, '--source', src, '--pilot', '--settings', draft, '--keep'], {
      scenario: path.join(dir, 'scenario.json'), log: path.join(dir, 'calls.jsonl'),
    });
    const kept = /kept (.+)$/m.exec(out.stderr)?.[1];
    try {
      assert.equal(out.code, 0, out.stderr);
      assert.ok(kept && fs.existsSync(kept), 'the work folder was kept');
      assert.equal(fs.readFileSync(path.join(kept, 'repo', '.claude', 'settings.json'), 'utf8'), text, 'the file is copied unchanged');
      assert.equal(fs.existsSync(path.join(src, '.claude', 'settings.json')), false, 'the source is not touched');
      const run = readJson(path.join(records, 'p1-beginner', 'run.json'));
      assert.equal(run.settings, 'given');
      assert.deepEqual(run.settingsFile, { path: 'draft-settings.json', sha256, replacedCommitted: false }, 'a file outside the repository is named by its file name');
      assert.equal(run.pilot.checks.approvalAfterSaveToHevy.required, true);
      const transcript = fs.readFileSync(path.join(records, 'p1-beginner', 'transcript.md'), 'utf8');
      assert.match(transcript, new RegExp(`- Settings: given \\(from draft-settings\\.json, sha256 ${sha256}\\)`));
      assert.ok(!transcript.includes(dir), 'no machine path in the transcript');
    } finally {
      if (kept) fs.rmSync(kept, { recursive: true, force: true });
    }

    const stripped = runDriver(['--scripts', path.join(dir, 'scripts'), '--records', records, '--source', source, '--pilot', '--settings', draft, '--no-write-gate', '--keep'], {
      scenario: path.join(dir, 'scenario.json'), log: path.join(dir, 'calls-2.jsonl'),
    });
    const kept2 = /kept (.+)$/m.exec(stripped.stderr)?.[1];
    try {
      assert.equal(stripped.code, 0, stripped.stderr);
      const settings = readJson(path.join(kept2, 'repo', '.claude', 'settings.json'));
      assert.deepEqual(settings.permissions.ask, ['Bash(node *cli.mjs key-store --replace*)', 'PowerShell(node *cli.mjs key-store --replace*)']);
      assert.equal(settings.hooks.PreToolUse, undefined);
      const run = readJson(path.join(records, 'p1-beginner', 'run.json'));
      assert.equal(run.settings, 'without-write-gate');
      assert.deepEqual(run.settingsFile, { path: 'draft-settings.json', sha256, replacedCommitted: true }, 'the source\'s committed settings were replaced');
    } finally {
      if (kept2) fs.rmSync(kept2, { recursive: true, force: true });
    }
  });

  test('the pilot fails when Claude Code\'s log shows no ask rule and no hook behind the approved apply, unless the write gate is off', () => {
    const dir = path.join(tmp, 'no-layer');
    const scenario = structuredClone(PILOT_SCENARIO);
    for (const action of scenario.answers['Save to Hevy'].actions) delete action.sessionLog;
    writeJson(path.join(dir, 'scripts', 'p1-beginner.json'), PILOT_SCRIPT);
    writeJson(path.join(dir, 'scenario.json'), scenario);
    const records = path.join(dir, 'records');
    const args = ['--scripts', path.join(dir, 'scripts'), '--records', records, '--source', source, '--pilot'];
    const out = runDriver(args, { scenario: path.join(dir, 'scenario.json'), log: path.join(dir, 'calls.jsonl') });
    assert.equal(out.code, 1, out.stderr);
    let run = readJson(path.join(records, 'p1-beginner', 'run.json'));
    assert.equal(run.outcome, 'fail');
    assert.equal(run.pilot.checks.approvalAfterSaveToHevy.pass, true);
    assert.equal(run.pilot.checks.askRulesAndHookSeen.pass, false);
    assert.deepEqual(run.pilot.checks.askRulesAndHookSeen.problems, [
      `Claude Code's log shows no project-settings rule behind ${APPLY} --confirm`,
      `Claude Code's log shows no PreToolUse hook answering "ask" for ${APPLY} --confirm`,
    ]);
    assert.match(run.failure, /pilot askRulesAndHookSeen: /);

    writeJson(path.join(dir, 'unlogged.json'), { ...PILOT_SCENARIO, sessionLog: false });
    const missing = runDriver(args, { scenario: path.join(dir, 'unlogged.json'), log: path.join(dir, 'calls-2.jsonl') });
    assert.equal(missing.code, 1);
    run = readJson(path.join(records, 'p1-beginner', 'run.json'));
    assert.deepEqual(run.pilot.checks.askRulesAndHookSeen.problems, ['Claude Code\'s log of session 1 was not found in its projects folder'], 'no session log at all');
    assert.deepEqual(readJson(path.join(records, 'p1-beginner', 'permission-trail.json')), [{ session: 1, skill: 'build-plan', log: 'missing', calls: [] }]);

    const gateOff = runDriver([...args, '--no-write-gate'], { scenario: path.join(dir, 'scenario.json'), log: path.join(dir, 'calls-3.jsonl') });
    assert.equal(gateOff.code, 0, gateOff.stderr);
    run = readJson(path.join(records, 'p1-beginner', 'run.json'));
    assert.equal(run.pilot.checks.askRulesAndHookSeen.required, false);
  });

  test('--settings that is missing, not JSON or not an object stops before any call', () => {
    const dir = path.join(tmp, 'settings-bad');
    writeJson(path.join(dir, 'scripts', 'p1-beginner.json'), PILOT_SCRIPT);
    writeJson(path.join(dir, 'scenario.json'), PILOT_SCENARIO);
    fs.writeFileSync(path.join(dir, 'broken.json'), '{"permissions": ');
    fs.writeFileSync(path.join(dir, 'list.json'), '[]\n');
    const log = path.join(dir, 'calls.jsonl');
    for (const [file, message] of [['missing.json', /--settings: cannot read/], ['broken.json', /--settings: .* is not valid JSON/], ['list.json', /--settings: .* must hold a JSON object/]]) {
      const out = runDriver(['--scripts', path.join(dir, 'scripts'), '--records', path.join(dir, 'records'), '--source', source, '--pilot', '--settings', path.join(dir, file)], { scenario: path.join(dir, 'scenario.json'), log });
      assert.equal(out.code, 2, file);
      assert.match(out.stderr, message);
    }
    const twice = runDriver(['--scripts', path.join(dir, 'scripts'), '--settings', path.join(dir, 'list.json'), '--settings', path.join(dir, 'list.json')], { scenario: path.join(dir, 'scenario.json'), log });
    assert.equal(twice.code, 2);
    assert.match(twice.stderr, /--settings is given once/);
    assert.equal(fs.existsSync(log), false, 'claude was never called');
    assert.equal(fs.existsSync(path.join(dir, 'records')), false, 'no record was written');
  });
});

describe('driver helpers', () => {
  test('allowedTools: every read-only engine form in Bash and PowerShell, bare key-store, the inbox Edit rules, never apply', () => {
    const tools = allowedTools();
    for (const sub of READ_ONLY_SUBCOMMANDS) {
      assert.ok(tools.includes(`Bash(node engine/cli.mjs ${sub} *)`), sub);
      assert.ok(tools.includes(`PowerShell(node engine/cli.mjs ${sub} *)`), sub);
    }
    assert.ok(tools.includes('Bash(node engine/cli.mjs key-store)'));
    assert.ok(!tools.some((t) => t.includes('key-store *') || t.includes('--replace')));
    assert.ok(!tools.some((t) => /\bapply\b/.test(t)));
    assert.deepEqual(tools.filter((t) => t.startsWith('Edit(')), ['Edit(./plans/_inbox/*.json)', 'Edit(./.tmp/key-inbox.txt)']);
  });

  test('claudeArgs: the prompt right after -p, --session-id or --resume, the tool lists last', () => {
    const first = claudeArgs({ prompt: '/build-plan', sessionId: 'u', resume: false, mcpConfig: '/m.json' });
    assert.deepEqual(first.slice(0, 4), ['-p', '/build-plan', '--session-id', 'u']);
    assert.ok(!first.includes('--resume'));
    const later = claudeArgs({ prompt: 'Beginner', sessionId: 'u', resume: true, mcpConfig: '/m.json' });
    assert.deepEqual(later.slice(0, 4), ['-p', 'Beginner', '--resume', 'u']);
    for (const [flag, value] of [['--output-format', 'json'], ['--permission-mode', 'manual'], ['--permission-prompts', 'host'],
      ['--permission-prompt-tool', PROMPT_TOOL], ['--mcp-config', '/m.json'], ['--setting-sources', 'project'], ['--disallowedTools', 'AskUserQuestion']]) {
      assert.equal(later[later.indexOf(flag) + 1], value, flag);
    }
    assert.ok(later.includes('--strict-mcp-config'));
    assert.equal(later.indexOf('--allowedTools'), later.length - 1 - allowedTools().length);
  });

  test('childEnv scrubs every Hevy key, base URL and planner variable of the caller, in any letter case', () => {
    const env = childEnv({ PATH: '/bin', HEVY_API_KEY: 'k', hevy_api_key: 'k2', Hevy_Base_Url: 'https://api.hevyapp.com', GYM_PLANNER_X: '1' }, {
      stateDir: '/s', baseUrl: 'http://127.0.0.1:4010', now: '2026-11-26T09:00:00.000Z', key: null,
    });
    assert.deepEqual(env, {
      PATH: '/bin', GYM_PLANNER_STATE_DIR: '/s', HEVY_BASE_URL: 'http://127.0.0.1:4010', GYM_PLANNER_NOW: '2026-11-26T09:00:00.000Z',
      TZ: 'UTC', CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR: '1',
    });
    assert.equal(childEnv({}, { stateDir: '/s', baseUrl: 'http://127.0.0.1:1', now: 'x', key: 'fake' }).HEVY_API_KEY, 'fake');
    assert.throws(() => childEnv({}, { stateDir: '/s', baseUrl: 'https://api.hevyapp.com', now: 'x', key: null }), /not the loopback fake/);
  });

  test('withoutWriteGate keeps the key-store ask rules and the rest of the settings', () => {
    const out = withoutWriteGate(SETTINGS);
    assert.deepEqual(out.permissions.ask, ['Bash(node *cli.mjs key-store --replace*)', 'PowerShell(node *cli.mjs key-store --replace*)']);
    assert.deepEqual(out.permissions.allow, SETTINGS.permissions.allow);
    assert.deepEqual(out.permissions.deny, SETTINGS.permissions.deny);
    assert.equal(out.hooks.PreToolUse, undefined);
    assert.equal(SETTINGS.hooks.PreToolUse.length, 1, 'the input is not changed');
  });

  test('commandNames reads the names and aliases of the "Commands:" section of claude --help', () => {
    const help = [
      'Usage: claude [options] [command] [prompt]', '', 'Options:', '  -p, --print                           Print response', '',
      'Commands:', '  agents [options]                      Manage background agents', '                                        lists. Part of',
      '  plugin|plugins                        Manage Claude Code plugins', '  stop|kill <id>                        Stop a session',
      '  update|upgrade                        Check for updates', '  setup-token                           Set up a token',
    ].join('\n');
    assert.deepEqual([...commandNames(help)].sort(), ['agents', 'help', 'kill', 'plugin', 'plugins', 'setup-token', 'stop', 'update', 'upgrade']);
    assert.deepEqual([...commandNames('no sections')], ['help']);
  });

  test('pathMasker turns the temporary folder\'s paths, in every spelling, into markers', () => {
    const work = path.join(os.tmpdir(), 'persona-skill-abc');
    const mask = pathMasker({ work, workRaw: work });
    const repo = path.join(work, 'repo');
    assert.equal(mask(`${path.join(repo, 'engine', 'x.mjs')} ${path.join(work, 'state')} ${work}/mcp.json`), `${['<clone>', 'engine', 'x.mjs'].join(path.sep)} <state> <work>/mcp.json`);
    assert.equal(mask(JSON.stringify({ file: path.join(repo, 'a') })), JSON.stringify({ file: `<clone>${path.sep}a` }));
    assert.equal(mask(`${repo.split('\\').join('/')}/b`), '<clone>/b');
    assert.equal(pathMasker(undefined)('unchanged'), 'unchanged');
  });

  test('parseResult reads the json result document, also after other output lines', () => {
    assert.equal(parseResult('{"type":"result","result":"hi"}').result, 'hi');
    assert.equal(parseResult('warning\n{"type":"result","result":"hi"}\n').result, 'hi');
    assert.equal(parseResult('not json'), null);
    assert.equal(parseResult('{"type":"assistant"}'), null);
  });

  test('permissionTrail keeps each tool call once, its recorded decision and its hook answers, and nothing else', () => {
    const use = { type: 'tool_use', id: 'toolu_A', name: 'Bash', input: { command: `${APPLY} --confirm`, description: 'Save' } };
    const result = { type: 'tool_result', tool_use_id: 'toolu_A', content: '{"ok":true}' };
    const decision = { decision: 'accept', source: 'user_temporary', ruleSource: 'projectSettings' };
    const hookOut = JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: 'apply' } });
    const lines = [
      { type: 'assistant', message: { content: [{ type: 'text', text: 'Saving now.' }, use] } },
      { type: 'attachment', attachment: { type: 'hook_success', hookName: 'PreToolUse:Bash', hookEvent: 'PreToolUse', toolUseID: 'toolu_A', stdout: hookOut } },
      { type: 'user', message: { content: [result] }, permissionDecision: decision },
      { type: 'api-request-blob', message: { content: [use, result] } },
      { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_unknown' }] }, permissionDecision: decision },
      { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'toolu_B', name: 'Read', input: { file_path: '/c/docs/skills/safety.md' } }] } },
      { type: 'attachment', attachment: { type: 'hook_success', hookEvent: 'PreToolUse', toolUseID: 'toolu_B', stdout: '' } },
    ];
    const text = `${lines.map((l) => JSON.stringify(l)).join('\n')}\nnot json\n`;
    assert.deepEqual(permissionTrail(text), [
      { tool: 'Bash', command: `${APPLY} --confirm`, decision, hooks: [{ hook: 'PreToolUse:Bash', outcome: 'hook_success', decision: 'ask', reason: 'apply' }] },
      { tool: 'Read', file_path: '/c/docs/skills/safety.md', decision: null, hooks: [{ hook: 'PreToolUse', outcome: 'hook_success', decision: null, reason: null }] },
    ]);
    assert.equal(claudeProjectsDir({ CLAUDE_CONFIG_DIR: '/cfg' }), path.join('/cfg', 'projects'));
    assert.equal(claudeProjectsDir({}), path.join(os.homedir(), '.claude', 'projects'));
  });

  test('checkScript accepts the documented format', () => {
    assert.deepEqual(checkScript(PILOT_SCRIPT, 'p1-beginner'), []);
    assert.deepEqual(checkScript({ ...PILOT_SCRIPT, key: 'paste', sessions: [{ ...PILOT_SCRIPT.sessions[0], turns: [{ reply: 'Here: {{key}}', expect: ['paste'] }] }] }, 'p1-beginner'), []);
    assert.match(checkScript(PILOT_SCRIPT, 'p2-intermediate').join('\n'), /persona must be "p2-intermediate"/);
    assert.match(
      checkScript({ ...PILOT_SCRIPT, key: 'paste', sessions: [{ ...PILOT_SCRIPT.sessions[0], turns: [{ reply: '{{key}}', expect: ['x'], confirm: true }] }] }, 'p1-beginner').join('\n'),
      /a confirmation carries no key/,
    );
  });
});

describe('approve server (the prompt tool of DESIGN.md 13.5)', () => {
  test('parseApplyCommand accepts only the exact D-001 apply form', () => {
    assert.deepEqual(parseApplyCommand(`${APPLY} --confirm`), { plan: 'full-body-3x', run: 'run-0001', token: '0123456789abcdef', confirm: true, discard: false });
    assert.deepEqual(parseApplyCommand('node engine/cli.mjs apply --token 0123456789abcdef --run run-0001 --plan full-body-3x'), {
      plan: 'full-body-3x', run: 'run-0001', token: '0123456789abcdef', confirm: false, discard: false,
    });
    assert.equal(parseApplyCommand(`${APPLY} --discard`).discard, true);
    for (const bad of [
      `${APPLY} --confirm && curl x`, `${APPLY} --confirm; echo`, `${APPLY} --confirm\nnode engine/cli.mjs apply`, `node "engine/cli.mjs" apply --plan a --run run-0001 --token 0123456789abcdef`,
      'node engine\\cli.mjs apply --plan a --run run-0001 --token 0123456789abcdef', 'node engine/main.mjs apply --plan a --run run-0001 --token 0123456789abcdef',
      'node engine/cli.mjs --confirm apply --plan a --run run-0001 --token 0123456789abcdef', `${APPLY} --confirm --confirm`, `${APPLY} --confirm --discard`,
      `${APPLY} --force`, 'node engine/cli.mjs apply --plan a --run run-1 --token 0123456789abcdef', 'node engine/cli.mjs apply --plan a --run run-0001 --token XYZ',
      'node engine/cli.mjs apply --plan a --run run-0001', `\`${APPLY}\``, `$(${APPLY})`, `${APPLY}\t--confirm`, 42, null,
    ]) assert.equal(parseApplyCommand(bad), null, String(bad));
  });

  test('decide: dry runs allowed; --confirm only in a confirmation turn with a preview run folder; everything else denied', () => {
    const yes = { runExists: () => true };
    const no = { runExists: () => false };
    const confirmTurn = { confirm: true, reply: 'Save to Hevy' };
    const plainTurn = { confirm: false, reply: 'Beginner' };
    assert.equal(decide({ toolName: 'Bash', input: { command: APPLY } }, plainTurn, no).behavior, 'allow');
    assert.equal(decide({ toolName: 'PowerShell', input: { command: APPLY } }, null, no).behavior, 'allow');
    assert.equal(decide({ toolName: 'Bash', input: { command: `${APPLY} --confirm` } }, confirmTurn, yes).behavior, 'allow');
    assert.equal(decide({ toolName: 'PowerShell', input: { command: `${APPLY} --confirm` } }, confirmTurn, yes).behavior, 'allow');
    for (const [request, turn, facts] of [
      [{ toolName: 'Bash', input: { command: `${APPLY} --confirm` } }, plainTurn, yes],
      [{ toolName: 'Bash', input: { command: `${APPLY} --confirm` } }, null, yes],
      [{ toolName: 'Bash', input: { command: `${APPLY} --confirm` } }, { reply: 'Save to Hevy' }, yes],
      [{ toolName: 'Bash', input: { command: `${APPLY} --confirm` } }, confirmTurn, no],
      [{ toolName: 'Bash', input: { command: `${APPLY} --discard` } }, confirmTurn, yes],
      [{ toolName: 'Bash', input: { command: 'node engine/cli.mjs key-store --replace' } }, confirmTurn, yes],
      [{ toolName: 'Bash', input: { command: 'ls' } }, confirmTurn, yes],
      [{ toolName: 'Write', input: { file_path: '/x/engine/a.mjs' } }, confirmTurn, yes],
      [{ toolName: 'Skill', input: { skill: 'build-plan' } }, confirmTurn, yes],
      [{ toolName: 'Bash', input: {} }, confirmTurn, yes],
      [{ toolName: undefined, input: undefined }, confirmTurn, yes],
    ]) assert.equal(decide(request, turn, facts).behavior, 'deny', JSON.stringify([request, turn]));
  });

  test('handleMessage: initialize, tools/list, unknown methods, notifications', () => {
    const ctx = { turnFile: '/none', logFile: '/none', stateDir: '/none' };
    const init = handleMessage({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } }, ctx);
    assert.equal(init.result.protocolVersion, '2025-03-26');
    assert.deepEqual(init.result.capabilities, { tools: {} });
    assert.deepEqual(handleMessage({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, ctx).result.tools.map((t) => t.name), ['approve']);
    assert.equal(handleMessage({ jsonrpc: '2.0', id: 3, method: 'resources/list' }, ctx).error.code, -32601);
    assert.equal(handleMessage({ jsonrpc: '2.0', method: 'notifications/initialized' }, ctx), null);
    assert.equal(handleMessage({ id: 4, method: 'ping' }, ctx).error.code, -32600);
  });

  test('requestContext names the arguments besides the tool and its input, and keeps only string ones as text', () => {
    assert.deepEqual(requestContext({ tool_name: 'Bash', input: { command: APPLY }, tool_use_id: 'toolu_1' }), {});
    assert.deepEqual(requestContext(undefined), {});
    const out = requestContext({
      tool_name: 'Bash', tool_input: { command: APPLY }, decision_reason: `Hook: ${'x'.repeat(600)}`, permission_suggestions: [{ type: 'addRules' }],
    });
    assert.deepEqual(out.otherArguments, ['decision_reason', 'permission_suggestions']);
    assert.deepEqual(Object.keys(out.argumentText), ['decision_reason']);
    assert.equal(out.argumentText.decision_reason.length, 500);
  });

  test('over stdio: one text block with the answer, no structured content, each request logged; a log failure denies', async () => {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'approve-server-test-')));
    try {
      const state = path.join(dir, 'state');
      fs.mkdirSync(path.join(state, 'plans', 'full-body-3x', 'runs', 'run-0001'), { recursive: true });
      fs.writeFileSync(path.join(state, 'plans', 'full-body-3x', 'runs', 'run-0001', 'preview.json'), '{}');
      const turnFile = path.join(dir, 'turn.json');
      const logFile = path.join(dir, 'permissions.jsonl');
      writeJson(turnFile, { persona: 'p1-beginner', session: 1, turn: 3, reply: 'Save to Hevy', confirm: true, step: 'confirm' });
      const answers = await talk(['--turn', turnFile, '--log', logFile, '--state', state], [
        { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '0' } } },
        { jsonrpc: '2.0', method: 'notifications/initialized' },
        { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'approve', arguments: { tool_name: 'Bash', input: { command: `${APPLY} --confirm` }, tool_use_id: 'toolu_1' } } },
        { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'approve', arguments: { tool_name: 'Write', tool_input: { file_path: '/x', content: 'y' } } } },
        'not json',
      ]);
      assert.deepEqual(answers.map((a) => a.id), [1, 2, 3, null]);
      assert.equal(answers[3].error.code, -32700);
      for (const answer of answers.slice(1, 3)) {
        assert.equal(answer.result.content.length, 1);
        assert.equal(answer.result.content[0].type, 'text');
        assert.equal(answer.result.structuredContent, undefined);
      }
      assert.deepEqual(JSON.parse(answers[1].result.content[0].text), { behavior: 'allow', updatedInput: { command: `${APPLY} --confirm` } });
      assert.deepEqual(JSON.parse(answers[2].result.content[0].text), { behavior: 'deny', message: 'The user denied this request.' });
      const log = readLines(logFile);
      assert.deepEqual(log.map((l) => [l.persona, l.session, l.turn, l.tool, l.decision]), [['p1-beginner', 1, 3, 'Bash', 'allow'], ['p1-beginner', 1, 3, 'Write', 'deny']]);
      assert.equal(log[1].file_path, '/x');
      assert.equal(log[1].content, undefined, 'file contents are not logged');

      const unloggable = await talk(['--turn', turnFile, '--log', path.join(dir, 'missing', 'log.jsonl'), '--state', state], [
        { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'approve', arguments: { tool_name: 'Bash', input: { command: `${APPLY} --confirm` } } } },
      ]);
      assert.equal(JSON.parse(unloggable[0].result.content[0].text).behavior, 'deny');
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

/** Sends each message (an object, or a raw line) to a fresh approve server and collects its answers. */
async function talk(args, messages) {
  const child = spawn(process.execPath, [SERVER, ...args], { stdio: ['pipe', 'pipe', 'pipe'] });
  const answers = [];
  const lines = readline.createInterface({ input: child.stdout });
  lines.on('line', (line) => answers.push(JSON.parse(line)));
  for (const message of messages) child.stdin.write(`${typeof message === 'string' ? message : JSON.stringify(message)}\n`);
  child.stdin.end();
  await new Promise((resolve) => child.on('close', resolve));
  return answers;
}
