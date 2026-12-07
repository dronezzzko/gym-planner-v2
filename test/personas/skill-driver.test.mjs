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

import { OPENERS } from '../../engine/commands/doctor.mjs';
import { READ_ONLY_SUBCOMMANDS } from '../../engine/guard/write-gate-hook.mjs';
import { createFakeClock, DEFAULT_FAKE_KEY, loadSeed, startFakeHevy } from '../fake-hevy/server.mjs';
import { simulate } from '../sim/simulate.mjs';
import { decide, handleMessage, parseApplyCommand, PROMPT_TOOL, requestContext } from './driver/approve-server.mjs';
import { checkExerciseNote, overlaysOn, renderTrack, routineNote, warmupLine } from './driver/design.mjs';
import {
  allowedTools, checkScript, childEnv, claudeArgs, claudeProjectsDir, commandNames, databaseEntryTemplates, databaseTemplates, editContext,
  generalGuidanceSaid, lifterInputs, parseResult, pathMasker, permissionTrail, pilotRecordPassed, resolveEdit, resolveSimulationEdits, todayPrompt,
  utcDate, withoutWriteGate,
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

const OPENER = 'Here is how this works: I ask you some questions, build your plan and explain it, then show you a preview of what will be saved. Nothing reaches Hevy until you say so. This is general fitness guidance, not medical advice.';
// recalculate-plan's opener, as `doctor` prints it: every recalculate-plan session's first answer gives its
// general-guidance sentence too (finding LR-01).
const RECALC_OPENER = OPENERS['recalculate-plan'];
// The routine note's own disclaimer (data/notes/en.json), which answers may quote and the opener check must not read as
// the opener (D-080, finding P1C-01).
const ROUTINE_DISCLAIMER = JSON.parse(fs.readFileSync(path.join(REPO, 'data', 'notes', 'en.json'), 'utf8')).phrases['routine.disclaimer'];

const PILOT_SCRIPT = {
  persona: 'p1-beginner',
  about: 'driver test: a three-reply build-plan session',
  fake: { seed: 'empty', clock: '2026-11-23T07:00:00Z', catalog: 'seed' },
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
      // build-plan's opener (D-063), which the driver checks in every build-plan session's first answer (P8-F03).
      result: `${OPENER}\nHow much training experience do you have?\n1. Beginner\n2. Intermediate\n3. Advanced`,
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
      assert.deepEqual(run.catalog, { mode: 'seed', databaseTemplates: 0, builtInsListed: 41 }, 'a source without a database runs on the seed\'s catalog');
      assert.match(fs.readFileSync(path.join(records, 'p1-beginner', 'transcript.md'), 'utf8'), /^- Hevy catalog at the fake: the seed's templates only \(41 built-in templates listed\)$/m);
      assert.equal(run.keyLeaks, 0);
      for (const [name, check] of Object.entries(run.checks)) assert.equal(check.pass, true, `${name}: ${check.problems}`);
      assert.equal(run.pilot.passed, true);
      for (const [name, check] of Object.entries(run.pilot.checks)) assert.equal(check.pass, true, `pilot ${name}: ${check.problems}`);
      assert.equal(run.sessions[0].turns, 4);
      assert.deepEqual(run.sessions[0].skippedTurns, []);
      assert.deepEqual(run.checks.generalGuidanceInFirstAnswer, { pass: true, problems: [] }, 'the opener of D-063 was checked (P8-F03)');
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

    test('every call gives the session the fake clock\'s date as today\'s, the same text on --resume (finding N3)', () => {
      const text = "Today's date is 2026-11-23. If any other date is given as today's date, use this one instead.";
      assert.deepEqual(calls.map((c) => c.appendSystemPrompt), [text, text, text, text]);
      for (const c of calls) assert.equal(utcDate(c.env.GYM_PLANNER_NOW), '2026-11-23', 'the session\'s today is the engine\'s');
      const run = readJson(path.join(records, 'p1-beginner', 'run.json'));
      assert.equal(run.sessions[0].today, '2026-11-23');
      assert.deepEqual(readJson(path.join(records, 'p1-beginner', 'turns.json')).map((t) => t.today), ['2026-11-23', '2026-11-23', '2026-11-23', '2026-11-23']);
      assert.match(fs.readFileSync(path.join(records, 'p1-beginner', 'transcript.md'), 'utf8'),
        /## Session 1: \/build-plan\n\n> Today's date given to the session: 2026-11-23 \(the fake's clock\)\n/);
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
        fake: { seed: 'user-kg', clock: '2026-11-21T09:00:00Z', catalog: 'seed' },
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
      assert.match(calls[0].appendSystemPrompt, /^Today's date is 2026-11-26\. /, 'the session\'s today moved with the clock');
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

  test('a build-plan session whose first answer skips the general-guidance opener fails the run (D-063, finding P8-F03)', () => {
    const dir = path.join(tmp, 'opener');
    const records = path.join(dir, 'records');
    writeJson(path.join(records, 'p1-beginner', 'run.json'), { outcome: 'pass', pilot: { passed: true } });
    writeJson(path.join(dir, 'scripts', 'p8-name-clash.json'), {
      persona: 'p8-name-clash',
      fake: { seed: 'user-kg', clock: '2026-11-21T09:00:00Z', catalog: 'seed' },
      sessions: [
        { skill: 'build-plan', prompt: 'first plan', turns: [], final: { expect: ['connected'] } },
        { skill: 'build-plan', prompt: 'second plan', turns: [], final: { expect: ['connected'] } },
      ],
    });
    writeJson(path.join(dir, 'scenario.json'), {
      answers: {
        '/build-plan first plan': { result: `${OPENER.replace('not medical advice', '**not medical advice**')}\nYour account is connected.` },
        '/build-plan second plan': { result: 'Your account is connected but has no logged workouts, so I will ask about your lifts.' },
      },
    });
    const out = runDriver(['--scripts', path.join(dir, 'scripts'), '--records', records, '--source', source, '--persona', 'p8-name-clash'], {
      scenario: path.join(dir, 'scenario.json'), log: path.join(dir, 'calls.jsonl'),
    });
    assert.equal(out.code, 1, out.stderr);
    const run = readJson(path.join(records, 'p8-name-clash', 'run.json'));
    assert.equal(run.outcome, 'fail');
    assert.deepEqual(run.checks.generalGuidanceInFirstAnswer, {
      pass: false,
      problems: ['session 2: the first answer does not say "general fitness guidance, not medical advice" (D-063)'],
    }, 'emphasis around the words still counts; only the session without the sentence fails');
    assert.match(run.failure, /generalGuidanceInFirstAnswer: session 2/);
  });

  test('a recalculate-plan session whose first answer skips the general-guidance opener fails the run too (finding LR-01)', () => {
    const dir = path.join(tmp, 'recalc-opener');
    const records = path.join(dir, 'records');
    writeJson(path.join(records, 'p1-beginner', 'run.json'), { outcome: 'pass', pilot: { passed: true } });
    writeJson(path.join(dir, 'scripts', 'p9-app-edits.json'), {
      persona: 'p9-app-edits',
      fake: { seed: 'user-kg', clock: '2026-11-21T09:00:00Z', catalog: 'seed' },
      sessions: [
        { skill: 'build-plan', prompt: 'first plan', turns: [], final: { expect: ['connected'] } },
        { skill: 'recalculate-plan', prompt: 'week one', before: { clock: '2026-11-28T09:00:00Z' }, turns: [], final: { expect: ['up to date'] } },
        { skill: 'recalculate-plan', prompt: 'week two', before: { clock: '2026-12-05T09:00:00Z' }, turns: [], final: { expect: ['up to date'] } },
      ],
    });
    writeJson(path.join(dir, 'scenario.json'), {
      answers: {
        '/build-plan first plan': { result: `${OPENER}\nYour account is connected.` },
        '/recalculate-plan week one': { result: `${RECALC_OPENER.replace('not medical advice', '_not medical advice_')}\nNothing new since your last run; your plan is up to date.` },
        '/recalculate-plan week two': { result: 'Nothing new since your last run; your plan is up to date.' },
      },
    });
    const out = runDriver(['--scripts', path.join(dir, 'scripts'), '--records', records, '--source', source, '--persona', 'p9-app-edits'], {
      scenario: path.join(dir, 'scenario.json'), log: path.join(dir, 'calls.jsonl'),
    });
    assert.equal(out.code, 1, out.stderr);
    const run = readJson(path.join(records, 'p9-app-edits', 'run.json'));
    assert.equal(run.outcome, 'fail');
    assert.deepEqual(run.sessions.map((s) => s.skill), ['build-plan', 'recalculate-plan', 'recalculate-plan']);
    assert.deepEqual(run.checks.generalGuidanceInFirstAnswer, {
      pass: false,
      problems: ['session 3: the first answer does not say "general fitness guidance, not medical advice" (D-063)'],
    }, 'every session of either skill is checked; only the recalculate-plan session without the sentence fails');
    assert.match(run.failure, /generalGuidanceInFirstAnswer: session 3/);
  });

  test('generalGuidanceSaid: the openers\' sentence in any case, wrapping or emphasis, never the routine note\'s own disclaimer (D-080)', () => {
    assert.equal(generalGuidanceSaid(OPENER), true);
    assert.equal(generalGuidanceSaid(RECALC_OPENER), true);
    assert.equal(generalGuidanceSaid('This is **General Fitness\nguidance**, _not medical advice_.'), true);
    assert.equal(generalGuidanceSaid(ROUTINE_DISCLAIMER), false, `the routine note's "${ROUTINE_DISCLAIMER}" is not the opener's sentence`);
    assert.equal(generalGuidanceSaid(`> Full Body 3x\n> **${ROUTINE_DISCLAIMER}** Pain: mild and steady is OK.`), false);
    assert.equal(generalGuidanceSaid(null), false);
  });

  // A persona who converses in German (R-07-025): the skills translate the openers (SKILL.md, "The opener": "word for
  // word or faithfully translated"), so the English sentence alone cannot recognise them.
  const GERMAN_GUIDANCE = 'fitness[^.!?]{0,60}?(?:kein|nicht)[^.!?]{0,30}?(?:medizinisch|ärztlich)';
  const GERMAN_OPENER = 'So läuft es ab: Ich stelle dir ein paar Fragen, baue deinen Plan und erkläre ihn, dann zeige ich dir eine Vorschau. '
    + 'Nichts landet in Hevy, bevor du es sagst. Das ist allgemeine Fitnessberatung, keine medizinische Beratung.';
  const GERMAN_RECALC_OPENER = 'So läuft es ab: Ich schaue, was seit dem letzten Update neu ist, und zeige dir jede Änderung als Vorschau. '
    + 'Dies sind allgemeine **Fitness-Hinweise**,\nnicht ärztlicher Rat.';
  const GERMAN_ROUTINE_DISCLAIMER = 'Allgemeine Hinweise, keine medizinische Beratung.';

  test('generalGuidanceSaid: a script\'s generalGuidance recognises the sentence in the persona\'s language, never the translated routine disclaimer (R-07-025)', () => {
    assert.equal(generalGuidanceSaid(GERMAN_OPENER), false, 'the English sentence alone misses a translated opener');
    assert.equal(generalGuidanceSaid(GERMAN_OPENER, [GERMAN_GUIDANCE]), true);
    assert.equal(generalGuidanceSaid(GERMAN_RECALC_OPENER, [GERMAN_GUIDANCE]), true, 'any case, wrapping or emphasis');
    assert.equal(generalGuidanceSaid(`> Ganzkörper 3x v1.\n> ${GERMAN_ROUTINE_DISCLAIMER}`, [GERMAN_GUIDANCE]), false);
    assert.equal(generalGuidanceSaid(OPENER, [GERMAN_GUIDANCE]), true, 'the English sentence still counts');
    assert.equal(generalGuidanceSaid(null, [GERMAN_GUIDANCE]), false);
  });

  test('checkScript: generalGuidance is a non-empty list of regular expressions', () => {
    assert.deepEqual(checkScript({ ...PILOT_SCRIPT, generalGuidance: [GERMAN_GUIDANCE] }, 'p1-beginner'), []);
    assert.match(checkScript({ ...PILOT_SCRIPT, generalGuidance: [] }, 'p1-beginner').join('\n'), /generalGuidance must be a non-empty list of strings/);
    assert.match(checkScript({ ...PILOT_SCRIPT, generalGuidance: 'fitness' }, 'p1-beginner').join('\n'), /generalGuidance must be a non-empty list of strings/);
    assert.match(checkScript({ ...PILOT_SCRIPT, generalGuidance: ['fitness (kein'] }, 'p1-beginner').join('\n'), /generalGuidance\[0\] is not a regular expression/);
  });

  test('a persona in another language: the opener\'s sentence, as the script\'s generalGuidance recognises it, counts in each first answer and fails a later one (R-07-025, D-063, D-080)', () => {
    const dir = path.join(tmp, 'opener-language');
    const records = path.join(dir, 'records');
    writeJson(path.join(records, 'p1-beginner', 'run.json'), { outcome: 'pass', pilot: { passed: true } });
    writeJson(path.join(dir, 'scripts', 'p11-german-skips.json'), {
      persona: 'p11-german-skips',
      fake: { seed: 'user-kg', clock: '2026-11-21T09:00:00Z', catalog: 'seed' },
      generalGuidance: [GERMAN_GUIDANCE],
      sessions: [
        {
          skill: 'build-plan', prompt: 'Ich hätte gern einen Plan',
          turns: [{ reply: 'Passt so', expect: ['Passt so'] }],
          final: { expect: ['In Hevy speichern'] },
        },
        {
          skill: 'recalculate-plan', prompt: 'Bitte aktualisieren', before: { clock: '2026-11-28T09:00:00Z' },
          turns: [{ reply: 'Nichts Neues', expect: ['Nichts Neues'] }],
          final: { expect: ['Änderungen übernehmen'] },
        },
      ],
    });
    writeJson(path.join(dir, 'scenario.json'), {
      answers: {
        '/build-plan Ich hätte gern einen Plan': { result: `${GERMAN_OPENER}\nDein Profil: Anfänger, 3 Tage.\n1. Passt so\n2. Etwas ändern` },
        // The preview quotes the routine note, whose translated disclaimer is not the opener's sentence.
        'Passt so': { result: `Vorschau. Jede Routine-Notiz lautet:\n\n> Ganzkörper 3x v1.\n> ${GERMAN_ROUTINE_DISCLAIMER}\n\n1. In Hevy speichern\n2. Etwas ändern` },
        '/recalculate-plan Bitte aktualisieren': { result: `${GERMAN_RECALC_OPENER}\nWie lief die Woche?\n1. Nichts Neues\n2. Etwas Neues` },
        // The lapse of P1C-01, in German: the check-in reply gives the opener again.
        'Nichts Neues': { result: `${GERMAN_RECALC_OPENER}\nVorschau: Kniebeuge 62,5 kg.\n1. Änderungen übernehmen\n2. Etwas ändern` },
      },
    });
    const out = runDriver(['--scripts', path.join(dir, 'scripts'), '--records', records, '--source', source, '--persona', 'p11-german-skips'], {
      scenario: path.join(dir, 'scenario.json'), log: path.join(dir, 'calls.jsonl'),
    });
    assert.equal(out.code, 1, out.stderr);
    const run = readJson(path.join(records, 'p11-german-skips', 'run.json'));
    assert.deepEqual(run.sessions.map((s) => [s.skill, s.turns]), [['build-plan', 2], ['recalculate-plan', 2]], 'every scripted turn ran');
    assert.deepEqual(run.checks.generalGuidanceInFirstAnswer, { pass: true, problems: [] }, 'both translated first answers give the opener');
    assert.deepEqual(run.checks.generalGuidanceOnlyInFirstAnswer, {
      pass: false,
      problems: ['session 2, turn 1: a later answer says "general fitness guidance, not medical advice" or its wording in generalGuidance; the opener is said once, in the first answer (D-080)'],
    }, 'only the repeated opener fails; the quoted routine note (session 1, turn 1) passes');
    assert.equal(run.outcome, 'fail');
    assert.match(run.failure, /^generalGuidanceOnlyInFirstAnswer: session 2, turn 1: /);
  });

  test('a session whose later answer repeats the general-guidance opener fails the run; a quoted routine note does not (D-080, finding P1C-01)', () => {
    const dir = path.join(tmp, 'opener-repeated');
    const records = path.join(dir, 'records');
    writeJson(path.join(records, 'p1-beginner', 'run.json'), { outcome: 'pass', pilot: { passed: true } });
    writeJson(path.join(dir, 'scripts', 'p5-returning.json'), {
      persona: 'p5-returning',
      fake: { seed: 'user-kg', clock: '2026-11-21T09:00:00Z', catalog: 'seed' },
      sessions: [
        {
          skill: 'build-plan', prompt: 'first plan',
          turns: [{ reply: 'Looks right', expect: ['Looks right'] }],
          final: { expect: ['Save to Hevy'] },
        },
        {
          skill: 'recalculate-plan', prompt: 'week one', before: { clock: '2026-11-28T09:00:00Z' },
          turns: [{ reply: 'No pain', expect: ['No pain'] }, { reply: 'Keep it', expect: ['Keep it'] }],
          final: { expect: ['Apply changes'] },
        },
      ],
    });
    writeJson(path.join(dir, 'scenario.json'), {
      answers: {
        '/build-plan first plan': { result: `${OPENER}\nYour profile: beginner, 3 days.\n1. Looks right\n2. Change something` },
        // The preview quotes the routine note, whose own disclaimer is not the opener's sentence.
        'Looks right': {
          result: `Preview: the folder Full Body 3x and 3 routines. Each routine note reads:\n\n> Full Body 3x\n> ${ROUTINE_DISCLAIMER} ` +
            'Pain: mild and steady is OK; sharp, rising or lingering means stop and swap.\n\n1. Save to Hevy\n2. Change something',
        },
        '/recalculate-plan week one': { result: `${RECALC_OPENER}\nHow did the week go?\n1. No pain\n2. Some pain` },
        // The lapse of P1C-01 (p1-beginner s5t1): the check-in reply begins with the whole opener again, here wrapped
        // over a line and emphasised.
        'No pain': {
          result: `${RECALC_OPENER.replace('general fitness guidance', '**general fitness\nguidance**')}\n` +
            'Thanks. One proposal: an easy week.\n1. Keep it\n2. Take the easy week',
        },
        'Keep it': { result: 'Preview: Squat 62.5 kg (was 60 kg).\n1. Apply changes\n2. Change something\n3. Not now' },
      },
    });
    const out = runDriver(['--scripts', path.join(dir, 'scripts'), '--records', records, '--source', source, '--persona', 'p5-returning'], {
      scenario: path.join(dir, 'scenario.json'), log: path.join(dir, 'calls.jsonl'),
    });
    assert.equal(out.code, 1, out.stderr);
    const run = readJson(path.join(records, 'p5-returning', 'run.json'));
    assert.equal(run.outcome, 'fail');
    assert.deepEqual(run.sessions.map((s) => [s.skill, s.turns]), [['build-plan', 2], ['recalculate-plan', 3]], 'every scripted turn ran');
    assert.deepEqual(run.checks.generalGuidanceInFirstAnswer, { pass: true, problems: [] }, 'both first answers give the opener');
    assert.deepEqual(run.checks.generalGuidanceOnlyInFirstAnswer, {
      pass: false,
      problems: ['session 2, turn 1: a later answer says "general fitness guidance, not medical advice"; the opener is said once, in the first answer (D-080)'],
    }, 'only the repeated opener fails; the quoted routine note (session 1, turn 1) and the other later answers pass');
    assert.match(run.failure, /^generalGuidanceOnlyInFirstAnswer: session 2, turn 1: /);
  });

  describe('the pilot gate reads the pilot checks of DESIGN.md 13.5, not the record\'s outcome (D-079, finding P4L-04)', () => {
    const record = (dir, value) => {
      const file = path.join(dir, 'p1-beginner', 'run.json');
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, typeof value === 'string' ? value : `${JSON.stringify(value)}\n`);
      return dir;
    };

    test('pilotRecordPassed: pilot.passed decides; the outcome of the record\'s other checks does not', () => {
      const base = path.join(tmp, 'gate-records');
      assert.equal(pilotRecordPassed(record(path.join(base, 'a'), { outcome: 'fail', pilot: { passed: true } })), true, 'a failed other check');
      assert.equal(pilotRecordPassed(record(path.join(base, 'b'), { outcome: 'pass', pilot: { passed: true } })), true);
      assert.equal(pilotRecordPassed(record(path.join(base, 'c'), { outcome: 'pass', pilot: { passed: false } })), false, 'failed pilot checks');
      assert.equal(pilotRecordPassed(record(path.join(base, 'd'), { outcome: 'pass', pilot: null })), false, 'a record without pilot checks');
      assert.equal(pilotRecordPassed(record(path.join(base, 'e'), { outcome: 'pass', pilot: { passed: 'yes' } })), false, 'only true passes');
      assert.equal(pilotRecordPassed(record(path.join(base, 'f'), '{"outcome": ')), false, 'an unreadable record');
      assert.equal(pilotRecordPassed(path.join(base, 'none')), false, 'no record');
    });

    test('another persona runs on a pilot record whose pilot checks passed though its outcome is fail, and not on the reverse', () => {
      const dir = path.join(tmp, 'gate-pilot-checks');
      writeJson(path.join(dir, 'scripts', 'p4-pounds.json'), {
        persona: 'p4-pounds',
        fake: { seed: 'user-kg', clock: '2026-11-21T09:00:00Z', catalog: 'seed' },
        sessions: [{ skill: 'build-plan', prompt: 'pounds', turns: [], final: { expect: ['connected'] } }],
      });
      writeJson(path.join(dir, 'scenario.json'), { answers: { '/build-plan pounds': { result: `${OPENER}\nYour account is connected.` } } });
      const args = (records) => ['--scripts', path.join(dir, 'scripts'), '--records', records, '--source', source, '--persona', 'p4-pounds'];

      const passedChecks = record(path.join(dir, 'records-a'), { outcome: 'fail', failure: 'generalGuidanceInFirstAnswer: session 1', pilot: { passed: true } });
      const out = runDriver(args(passedChecks), { scenario: path.join(dir, 'scenario.json'), log: path.join(dir, 'calls-a.jsonl') });
      assert.equal(out.code, 0, out.stderr);
      assert.equal(readJson(path.join(passedChecks, 'p4-pounds', 'run.json')).outcome, 'pass');

      const failedChecks = record(path.join(dir, 'records-b'), { outcome: 'pass', pilot: { passed: false } });
      const refused = runDriver(args(failedChecks), { scenario: path.join(dir, 'scenario.json'), log: path.join(dir, 'calls-b.jsonl') });
      assert.equal(refused.code, 2);
      assert.match(refused.stderr, /no passing pilot record .*pilot checks.*--pilot/);
      assert.equal(fs.existsSync(path.join(dir, 'calls-b.jsonl')), false, 'claude was never called');
    });
  });

  test('an optional turn is sent when the answer before asks it and skipped when it does not; the confirmation never is (finding P4F-01)', () => {
    const dir = path.join(tmp, 'optional');
    const records = path.join(dir, 'records');
    writeJson(path.join(records, 'p1-beginner', 'run.json'), { outcome: 'pass', pilot: { passed: true } });
    writeJson(path.join(dir, 'scripts', 'p4-pounds.json'), {
      persona: 'p4-pounds',
      fake: { seed: 'user-kg', clock: '2026-11-21T09:00:00Z', catalog: 'seed' },
      sessions: [{
        skill: 'recalculate-plan',
        before: { clock: '2026-12-05T09:00:00Z' },
        turns: [
          { reply: 'Real reps', expect: ['Logged reps'], step: 'checkin' },
          { reply: 'Refresh notes', expect: ['Refresh notes', 'Keep them'], optional: true, step: 'notes' },
          { reply: 'Easy week', expect: ['Easy week', 'Recommended'], optional: true, step: 'proposal' },
          { reply: 'Not now', expect: ['Apply changes', 'Not now'], step: 'confirm' },
        ],
        final: { expect: ['Nothing changed'] },
      }],
    });
    writeJson(path.join(dir, 'scenario.json'), {
      answers: {
        '/recalculate-plan': { result: `${RECALC_OPENER}\nLogged reps: were these the reps you did?\n1. Real reps\n2. Use the targets` },
        'Real reps': { result: 'Here is what would change.\nOne question first:\na. Refresh notes. Recommended.\nb. Keep them' },
        'Refresh notes': { result: 'Here is what would change.\n1. Apply changes\n2. Change something\n3. Not now' },
        'Not now': { result: 'Nothing changed in Hevy.' },
      },
    });
    const log = path.join(dir, 'calls.jsonl');
    const out = runDriver(['--scripts', path.join(dir, 'scripts'), '--records', records, '--source', source, '--persona', 'p4-pounds'], {
      scenario: path.join(dir, 'scenario.json'), log,
    });
    assert.equal(out.code, 0, out.stderr);
    assert.deepEqual(readLines(log).map((c) => c.prompt), ['/recalculate-plan', 'Real reps', 'Refresh notes', 'Not now']);
    const run = readJson(path.join(records, 'p4-pounds', 'run.json'));
    assert.equal(run.outcome, 'pass', run.failure);
    assert.deepEqual(run.sessions[0].skippedTurns, [3], 'the easy-week reply was not asked for, so it was never sent');
    assert.deepEqual(readJson(path.join(records, 'p4-pounds', 'turns.json')).map((t) => t.turn), [0, 1, 2, 4]);
  });

  test('a preview made again in the same run keeps both answers: the question and the change list (finding N2)', () => {
    const dir = path.join(tmp, 'remade');
    const records = path.join(dir, 'records');
    writeJson(path.join(records, 'p1-beginner', 'run.json'), { outcome: 'pass', pilot: { passed: true } });
    writeJson(path.join(dir, 'scripts', 'p6-health-flag.json'), {
      persona: 'p6-health-flag',
      fake: { seed: 'user-kg', clock: '2026-11-21T09:00:00Z', catalog: 'seed' },
      sessions: [{
        skill: 'recalculate-plan',
        before: { clock: '2026-12-05T09:00:00Z' },
        turns: [{ reply: 'Use the targets', expect: ['Logged reps'] }, { reply: 'Not now', expect: ['Apply changes', 'Not now'] }],
        final: { expect: ['Nothing changed'] },
      }],
    });
    const preview = 'plans/steady-full-body/runs/run-0003/preview.json';
    writeJson(path.join(dir, 'scenario.json'), {
      answers: {
        '/recalculate-plan': {
          actions: [{ write: preview, content: { question: 'TICKED_DEFAULTS' } }],
          result: `${RECALC_OPENER}\n7. Logged reps: were these the reps you did?\n1. Use the targets\n2. Enter my reps`,
        },
        'Use the targets': {
          actions: [{ write: preview, content: { changes: [{ slot: 'A1' }] } }],
          result: 'Here is what would change.\n1. Apply changes\n2. Change something\n3. Not now',
        },
        'Not now': { result: 'Nothing changed in Hevy.' },
      },
    });
    const out = runDriver(['--scripts', path.join(dir, 'scripts'), '--records', records, '--source', source, '--persona', 'p6-health-flag'], {
      scenario: path.join(dir, 'scenario.json'), log: path.join(dir, 'calls.jsonl'),
    });
    assert.equal(out.code, 0, out.stderr);
    const turns = readJson(path.join(records, 'p6-health-flag', 'turns.json'));
    assert.deepEqual(turns.map((t) => [t.turn, t.files.added, t.files.changed]), [
      [0, ['steady-full-body/runs/run-0003/preview.json'], []],
      [1, [], ['steady-full-body/runs/run-0003/preview.json']],
      [2, [], []],
    ]);
    const previews = path.join(records, 'p6-health-flag', 'previews');
    assert.deepEqual(fs.readdirSync(previews).sort(), ['s1-t00-steady-full-body-run-0003.md', 's1-t01-steady-full-body-run-0003.md']);
    assert.match(fs.readFileSync(path.join(previews, 's1-t00-steady-full-body-run-0003.md'), 'utf8'), /Logged reps/);
    assert.match(fs.readFileSync(path.join(previews, 's1-t01-steady-full-body-run-0003.md'), 'utf8'), /1\. Apply changes/, 'the change list the confirmation answers');
    assert.equal(readJson(path.join(records, 'p6-health-flag', 'run.json')).sessions[0].today, '2026-12-05');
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
      answers: { '/build-plan': { actions: [{ exec: 'node engine/cli.mjs doctor' }, { exec: 'node engine/cli.mjs connect' }], result: `${OPENER}\nChecked.` } },
    });
    const out = runDriver(['--scripts', path.join(dir, 'scripts'), '--records', records, '--source', REPO, '--worktree', '--persona', 'p9-app-edits'], {
      scenario: path.join(dir, 'scenario.json'), log: path.join(dir, 'calls.jsonl'),
    });
    assert.equal(out.code, 0, `${out.stderr}\n${out.stdout}`);
    const run = readJson(path.join(records, 'p9-app-edits', 'run.json'));
    assert.equal(run.outcome, 'pass', run.failure);
    const mapped = databaseTemplates(REPO);
    const seedBuiltIns = loadSeed('user-kg').templates.filter((t) => t.is_custom === false).map((t) => t.id);
    assert.deepEqual(run.catalog, {
      mode: 'database', databaseTemplates: mapped.length, builtInsListed: new Set([...seedBuiltIns, ...mapped.map((t) => t.id)]).size,
    }, 'by default the fake lists every built-in the database maps besides the seed\'s');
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
      fake: { seed: 'nobody', clock: '2026-11-23', catalog: 'everything' },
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
      'fake.seed must be one of', 'fake.clock must be an ISO 8601 instant', 'fake.catalog must be one of database, seed', 'needs a saved plan',
      'turns[0].reply must not start with "-"', 'turns[1]: unknown field "expects"', 'turns[1].expect must be a non-empty list',
      'uses {{key}} but key is not "paste"', 'final.expect must be a non-empty list',
    ]) assert.ok(out.stderr.includes(problem), `missing: ${problem}\n${out.stderr}`);
    assert.equal(fs.existsSync(log), false);
  });

  test('the default "database" catalog on a source without a database fails the run before any claude call', () => {
    const dir = path.join(tmp, 'no-database');
    const script = structuredClone(PILOT_SCRIPT);
    delete script.fake.catalog;
    writeJson(path.join(dir, 'scripts', 'p1-beginner.json'), script);
    const log = path.join(dir, 'calls.jsonl');
    const out = runDriver(['--scripts', path.join(dir, 'scripts'), '--records', path.join(dir, 'records'), '--source', source, '--pilot'], {
      scenario: path.join(dir, 'none.json'), log,
    });
    assert.equal(out.code, 1, out.stderr);
    const run = readJson(path.join(dir, 'records', 'p1-beginner', 'run.json'));
    assert.equal(run.outcome, 'fail');
    assert.match(run.failure, /fake\.catalog "database" needs the database \(data\/exercises\/manifest\.json\), which the source lacks/);
    assert.equal(run.catalog, null);
    assert.equal(fs.existsSync(log), false, 'no claude call ran');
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

  test('claudeArgs: the prompt right after -p, --session-id or --resume, the session\'s date, the tool lists last', () => {
    const today = todayPrompt('2027-07-29T09:00:00Z');
    const first = claudeArgs({ prompt: '/build-plan', sessionId: 'u', resume: false, mcpConfig: '/m.json', today });
    assert.deepEqual(first.slice(0, 4), ['-p', '/build-plan', '--session-id', 'u']);
    assert.ok(!first.includes('--resume'));
    const later = claudeArgs({ prompt: 'Beginner', sessionId: 'u', resume: true, mcpConfig: '/m.json', today });
    assert.deepEqual(later.slice(0, 4), ['-p', 'Beginner', '--resume', 'u']);
    for (const [flag, value] of [['--output-format', 'json'], ['--permission-mode', 'manual'], ['--permission-prompts', 'host'],
      ['--permission-prompt-tool', PROMPT_TOOL], ['--mcp-config', '/m.json'], ['--setting-sources', 'project'], ['--disallowedTools', 'AskUserQuestion'],
      ['--append-system-prompt', today]]) {
      assert.equal(later[later.indexOf(flag) + 1], value, flag);
    }
    assert.ok(later.includes('--strict-mcp-config'));
    assert.ok(later.indexOf('--append-system-prompt') < later.indexOf('--disallowedTools'), 'the date text comes before the variadic tool lists');
    assert.equal(later.indexOf('--allowedTools'), later.length - 1 - allowedTools().length);
    assert.throws(() => claudeArgs({ prompt: 'x', sessionId: 'u', resume: true, mcpConfig: '/m.json' }), /needs today/, 'no call without the session\'s date (finding N3)');
  });

  test('todayPrompt: the UTC date of the fake\'s clock as today\'s date, and which date applies (finding N3)', () => {
    assert.equal(todayPrompt('2027-07-29T09:00:00Z'), "Today's date is 2027-07-29. If any other date is given as today's date, use this one instead.");
    assert.equal(utcDate('2027-07-29T23:30:00-02:00'), '2027-07-30', 'the child runs with TZ=UTC');
    assert.equal(utcDate('2027-03-01T08:00:00.000Z'), '2027-03-01');
    assert.throws(() => utcDate('yesterday'), /not an ISO instant/);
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

  test('databaseTemplates: one built-in per template the database resolves, as Hevy lists it; the fake lists them besides the seed\'s and takes them in a routine', async () => {
    const mapped = databaseTemplates(REPO);
    const folder = path.join(REPO, 'data', 'exercises');
    const resolved = new Map();
    for (const slice of readJson(path.join(folder, 'manifest.json')).slices) {
      for (const entry of readJson(path.join(folder, `${slice}.json`)).entries) {
        if (entry.hevy.status === 'resolved' && !resolved.has(entry.hevy.templateId)) resolved.set(entry.hevy.templateId, entry);
      }
    }
    assert.deepEqual(mapped.map((t) => t.id), [...resolved.keys()], 'every resolved template once, in the database\'s order');
    for (const t of mapped) {
      const { hevy } = resolved.get(t.id);
      assert.deepEqual(t, {
        id: hevy.templateId, title: hevy.title, type: hevy.type, primary_muscle_group: hevy.snapshot.primary,
        secondary_muscle_groups: hevy.snapshot.secondary, equipment: hevy.snapshot.equipment, is_custom: false, thumbnail_url: null,
      });
    }
    const aliases = [...resolved.values()].flatMap((entry) => entry.hevy.aliases);
    assert.ok(aliases.length > 0, 'the database holds archived aliases');
    for (const id of aliases) assert.ok(!mapped.some((t) => t.id === id), `the archived alias ${id} is not listed, as Hevy does not list it`);

    const seed = loadSeed('empty').templates;
    const fake = await startFakeHevy({ seed: 'empty', clock: createFakeClock('2026-11-23T07:00:00Z'), extraTemplates: mapped });
    try {
      const listed = [];
      for (let page = 1; ; page += 1) {
        const res = await fetch(`${fake.url}/v1/exercise_templates?page=${page}&pageSize=100`, { headers: { 'api-key': fake.key } });
        assert.equal(res.status, 200);
        const body = await res.json();
        listed.push(...body.exercise_templates);
        if (page >= body.page_count) break;
      }
      const ids = listed.map((t) => t.id);
      assert.equal(new Set(ids).size, ids.length, 'each template once');
      assert.deepEqual(new Set(ids), new Set([...seed.map((t) => t.id), ...mapped.map((t) => t.id)]));
      for (const t of seed) assert.deepEqual(listed.find((x) => x.id === t.id), t, `the seed's ${t.title} as the fixture has it`);
      const added = mapped.filter((t) => !seed.some((x) => x.id === t.id));
      assert.ok(added.length > 100, `the database maps ${added.length} built-ins the 41 of the seed lack`);
      for (const t of added) assert.deepEqual(listed.find((x) => x.id === t.id), t);
      const key = (t) => t.title.toLowerCase().replace(/[^a-z0-9]/g, '');
      for (let i = 1; i < listed.length; i += 1) assert.ok(key(listed[i - 1]) <= key(listed[i]), `title order at ${listed[i].title}`);
      const routine = {
        routine: {
          title: 'Catalog check', folder_id: null, notes: 'Catalog check',
          exercises: [{
            exercise_template_id: added[0].id, superset_id: null, rest_seconds: 60, notes: null,
            sets: [{ type: 'normal', weight_kg: null, reps: 10, distance_meters: null, duration_seconds: null, custom_metric: null }],
          }],
        },
      };
      const res = await fetch(`${fake.url}/v1/routines`, { method: 'POST', headers: { 'api-key': fake.key, 'content-type': 'application/json' }, body: JSON.stringify(routine) });
      assert.ok(res.ok, `a routine with ${added[0].title}: ${res.status} ${await res.text()}`);
    } finally {
      await fake.close();
    }
    const one = mapped[0];
    for (const [bad, message] of [
      ['all', /extraTemplates must be an array/],
      [[{ ...one, is_custom: true }], /must be a built-in template/],
      [[{ ...one, title: '' }], /extraTemplates\[0\]\.title must be a non-empty string/],
      [[{ ...one, equipment: 'cable' }], /extraTemplates\[0\]\.equipment must be one of/],
      [[{ ...one, primary_muscle_group: 'front_delts' }], /primary_muscle_group must be one of/],
    ]) await assert.rejects(startFakeHevy({ seed: 'empty', extraTemplates: bad }), message);
  });

  test('checkScript: an optional turn is true or false, needs expect, and is never a confirmation (finding P4F-01)', () => {
    const withTurn = (turn) => ({ ...PILOT_SCRIPT, sessions: [{ ...PILOT_SCRIPT.sessions[0], turns: [turn] }] });
    assert.deepEqual(checkScript(withTurn({ reply: 'Refresh notes', expect: ['Refresh notes'], optional: true }), 'p1-beginner'), []);
    assert.deepEqual(checkScript(withTurn({ reply: 'Beginner', expect: ['Beginner'], optional: false }), 'p1-beginner'), []);
    assert.match(checkScript(withTurn({ reply: 'Save to Hevy', expect: ['Save to Hevy'], optional: true, confirm: true }), 'p1-beginner').join('\n'), /a confirmation is never optional/);
    assert.match(checkScript(withTurn({ reply: 'Refresh notes', expect: ['Refresh notes'], optional: 'yes' }), 'p1-beginner').join('\n'), /optional must be true or false/);
    assert.match(checkScript(withTurn({ reply: 'Refresh notes', expect: [], optional: true }), 'p1-beginner').join('\n'), /an optional turn needs expect/);
  });

  test('every committed persona script passes checkScript, so a run never stops on a script problem (DESIGN.md 13.5)', () => {
    const dir = path.join(REPO, 'test', 'personas', 'scripts');
    const names = fs.readdirSync(dir).filter((f) => f.endsWith('.json')).map((f) => f.slice(0, -'.json'.length));
    assert.ok(names.length >= 9, `the persona scripts: ${names.join(', ')}`);
    for (const name of names) assert.deepEqual(checkScript(readJson(path.join(dir, `${name}.json`)), name), [], name);
    const p4 = readJson(path.join(dir, 'p4-pounds.json'));
    const optional = p4.sessions.flatMap((s, i) => s.turns.filter((t) => t.optional === true).map((t) => [i + 1, t.reply]));
    assert.deepEqual(optional.map(([session]) => session), [3, 3, 4, 4], 'runs 3 and 4 answer a question they may ask (finding P4F-01)');
    assert.ok(p4.sessions.every((s) => s.turns.every((t) => !(t.optional === true && t.confirm === true))));
  });

  test('checkScript accepts the documented format', () => {
    assert.deepEqual(checkScript(PILOT_SCRIPT, 'p1-beginner'), []);
    for (const catalog of ['database', 'seed', undefined]) {
      assert.deepEqual(checkScript({ ...PILOT_SCRIPT, fake: { ...PILOT_SCRIPT.fake, catalog } }, 'p1-beginner'), [], `fake.catalog ${catalog}`);
    }
    assert.match(checkScript({ ...PILOT_SCRIPT, fake: { ...PILOT_SCRIPT.fake, catalog: 'fixture' } }, 'p1-beginner').join('\n'), /fake\.catalog must be one of database, seed/);
    assert.deepEqual(checkScript({ ...PILOT_SCRIPT, key: 'paste', sessions: [{ ...PILOT_SCRIPT.sessions[0], turns: [{ reply: 'Here: {{key}}', expect: ['paste'] }] }] }, 'p1-beginner'), []);
    assert.match(checkScript(PILOT_SCRIPT, 'p2-intermediate').join('\n'), /persona must be "p2-intermediate"/);
    assert.match(
      checkScript({ ...PILOT_SCRIPT, key: 'paste', sessions: [{ ...PILOT_SCRIPT.sessions[0], turns: [{ reply: '{{key}}', expect: ['x'], confirm: true }] }] }, 'p1-beginner').join('\n'),
      /a confirmation carries no key/,
    );
  });

  test('checkScript: anchorOnPlan and steadyEffort on a plan simulation only, steadyEffort with the stalled lifts named', () => {
    const recalc = (simulate) => ({
      ...PILOT_SCRIPT,
      sessions: [PILOT_SCRIPT.sessions[0], { skill: 'recalculate-plan', before: { simulate }, turns: [], final: { expect: ['week'] } }],
    });
    const base = { startDate: '2026-11-23', weeks: 2, seed: 1 };
    const stall = { stallFromWeek: 1, stallWeeks: 4, stallTracks: ['conventional_deadlift'] };
    assert.deepEqual(checkScript(recalc({ ...base, behaviour: stall, anchorOnPlan: ['conventional_deadlift'], steadyEffort: true }), 'p1-beginner'), []);
    assert.deepEqual(checkScript(recalc({ ...base, anchorOnPlan: ['C6272009'], steadyEffort: false }), 'p1-beginner'), []);
    const problems = (simulate) => checkScript(recalc(simulate), 'p1-beginner').join('\n');
    assert.match(problems({ ...base, anchorOnPlan: [] }), /before\.simulate\.anchorOnPlan must be a non-empty list of strings/);
    assert.match(problems({ ...base, anchorOnPlan: 'C6272009' }), /anchorOnPlan must be a non-empty list of strings/);
    assert.match(problems({ ...base, anchorOnPlan: ['C6272009', ''] }), /anchorOnPlan holds an empty or non-string item/);
    assert.match(problems({ ...base, steadyEffort: 'yes' }), /steadyEffort must be true or false/);
    assert.match(problems({ ...base, steadyEffort: true }), /steadyEffort needs the stalled lifts named in behaviour\.stallTracks/);
    assert.match(problems({ ...base, behaviour: { ...stall, stallTracks: [] }, steadyEffort: true }), /steadyEffort needs the stalled lifts/);
    const pre = checkScript({ ...PILOT_SCRIPT, preHistory: { ...base, anchorOnPlan: ['C6272009'], steadyEffort: true } }, 'p1-beginner').join('\n');
    assert.match(pre, /preHistory: unknown field "anchorOnPlan"/);
    assert.match(pre, /preHistory: unknown field "steadyEffort"/);
  });

  describe('lifterInputs: a stall the engine can see', () => {
    const PLAN = readJson(path.join(REPO, 'test', 'fixtures', 'engine', 'store-markdown.json')).hevyPlan;
    const SQUAT = 'D04AC939';
    const BENCH = '79D0BB3A';
    const STALL = { stallFromWeek: 1, stallWeeks: 4, stallTracks: ['squat_barbell'] };

    test('every stall id resolves to the plan\'s templates; one that names no active track fails unless an earlier simulation matched it', () => {
      for (const id of ['squat_barbell', SQUAT, 'tr-D04AC939-1']) {
        assert.deepEqual(lifterInputs(PLAN, { behaviour: { ...STALL, stallTracks: [id] } }).stalled, { [id]: [SQUAT] }, id);
      }
      const plain = lifterInputs(PLAN, {}, { strength: { [SQUAT]: { e1rmKg: 200 } } });
      assert.equal(plain.plan, PLAN, 'nothing asked: the plan as saved');
      assert.deepEqual(plain.strength, { [SQUAT]: { e1rmKg: 200 } });
      assert.deepEqual([plain.stalled, plain.anchored, plain.steady], [{}, [], []]);
      assert.throws(() => lifterInputs(PLAN, { behaviour: { ...STALL, stallTracks: ['conventional_deadlift'] } }),
        /behaviour\.stallTracks names conventional_deadlift, which no active track of the plan has as its template, track or entry id/);
      assert.deepEqual(lifterInputs(PLAN, { behaviour: { ...STALL, stallTracks: ['conventional_deadlift', SQUAT] } }, { matchedBefore: new Set(['conventional_deadlift']) }).stalled,
        { conventional_deadlift: [], [SQUAT]: [SQUAT] }, 'a lift that has left the plan since an earlier simulation matched it');
      const retired = structuredClone(PLAN);
      retired.prescription.tracks['tr-D04AC939-1'].state = 'RETIRED';
      assert.throws(() => lifterInputs(retired, { behaviour: STALL }), /names squat_barbell, which no active track/);
    });

    test('anchorOnPlan drops the named lifts from the carried strength and needs a load or hold to anchor on', () => {
      const strength = { [SQUAT]: { e1rmKg: 200 }, [BENCH]: { e1rmKg: 90 } };
      const out = lifterInputs(PLAN, { anchorOnPlan: ['squat_barbell'] }, { strength });
      assert.deepEqual(out.anchored, [SQUAT]);
      assert.deepEqual(out.strength, { [BENCH]: { e1rmKg: 90 } });
      assert.deepEqual(strength, { [SQUAT]: { e1rmKg: 200 }, [BENCH]: { e1rmKg: 90 } }, 'the carried strength is not changed');
      assert.equal(out.plan, PLAN);
      assert.equal(lifterInputs(PLAN, { anchorOnPlan: [SQUAT] }).strength, null, 'no strength carried: the simulator anchors every lift anyway');
      assert.throws(() => lifterInputs(PLAN, { anchorOnPlan: ['conventional_deadlift'] }), /anchorOnPlan names conventional_deadlift, which no active track of the plan has/);
      const calibrating = structuredClone(PLAN);
      calibrating.prescription.tracks['tr-D04AC939-1'].rx.load = null;
      assert.throws(() => lifterInputs(calibrating, { anchorOnPlan: [SQUAT] }, { strength }), /anchorOnPlan names D04AC939, whose lift has no load or hold in the plan to anchor its strength on/);
    });

    test('steadyEffort narrows the effort band of every active track of a stalled lift to its middle, in a copy', () => {
      const before = structuredClone(PLAN);
      const out = lifterInputs(PLAN, { behaviour: STALL, steadyEffort: true });
      assert.deepEqual(PLAN, before, 'the saved plan is not changed');
      assert.notEqual(out.plan, PLAN);
      assert.deepEqual(out.steady, [SQUAT]);
      assert.deepEqual(out.plan.prescription.tracks['tr-D04AC939-1'].rx.effort, { ...PLAN.prescription.tracks['tr-D04AC939-1'].rx.effort, rirMin: 2, rirMax: 2 });
      for (const [id, track] of Object.entries(out.plan.prescription.tracks)) {
        if (id !== 'tr-D04AC939-1') assert.deepEqual(track, PLAN.prescription.tracks[id], `${id} is as saved`);
      }
      const gone = lifterInputs(PLAN, { behaviour: { ...STALL, stallTracks: ['conventional_deadlift'] }, steadyEffort: true }, { matchedBefore: new Set(['conventional_deadlift']) });
      assert.equal(gone.plan, PLAN, 'the stalled lift has left the plan since: nothing to hold steady');
      assert.deepEqual(gone.steady, []);
    });

    test('through the simulator: an anchored lift starts at the plan\'s prescription, not the carried strength, and steady effort repeats its reps', async () => {
      const run = async (spec, strength) => {
        const fake = await startFakeHevy({ seed: 'empty', clock: createFakeClock('2026-11-01T07:00:00Z') });
        try {
          const behaviour = { adherence: 1, progressPerWeekBp: 0, rpe: 'none', ...(spec.behaviour ?? {}) };
          const lifter = lifterInputs(PLAN, spec, { strength });
          if (lifter.strength) behaviour.strength = lifter.strength;
          const result = simulate({ fake: fake.control, plan: lifter.plan, behaviour, startDate: '2026-11-02', weeks: 3, seed: 7 });
          const reps = fake.control.snapshot().workouts.flatMap((w) => w.exercises.filter((e) => e.exercise_template_id === SQUAT))
            .map((e) => e.sets.filter((s) => s.type === 'normal').map((s) => s.reps));
          return { final: result.events.at(-1).templates, reps };
        } finally {
          await fake.close();
        }
      };
      const strong = { [SQUAT]: { e1rmKg: 200 }, [BENCH]: { e1rmKg: 90 } };
      const anchoredOnly = (await run({}, { [BENCH]: { e1rmKg: 90 } })).final[SQUAT].e1rmKg;
      assert.equal((await run({}, strong)).final[SQUAT].e1rmKg, 200, 'the carried strength, far above the plan\'s 100 kg');
      const anchored = await run({ anchorOnPlan: ['squat_barbell'] }, strong);
      assert.equal(anchored.final[SQUAT].e1rmKg, anchoredOnly, 'anchored on the plan, as with no carried strength');
      assert.ok(anchoredOnly < 150, `the plan's 100 kg x 7 at the middle of 1-3 RIR: ${anchoredOnly}`);
      assert.equal(anchored.final[BENCH].e1rmKg, 90, 'the other lift keeps its carried strength');
      const noisy = await run({ behaviour: STALL, anchorOnPlan: ['squat_barbell'] }, strong);
      const steady = await run({ behaviour: STALL, anchorOnPlan: ['squat_barbell'], steadyEffort: true }, strong);
      assert.ok(new Set(noisy.reps.flat()).size > 1, `rep noise without steady effort: ${JSON.stringify(noisy.reps)}`);
      assert.ok(steady.reps.length >= 3, 'the squat was trained in each week');
      assert.equal(new Set(steady.reps.flat()).size, 1, `every working set the same with strength flat: ${JSON.stringify(steady.reps)}`);
    });
  });

  describe('edits by reference (resolveEdit, resolveSimulationEdits, editContext)', () => {
    const set = (type, weight, reps = 8) => ({ type, weight_kg: weight, reps, distance_meters: null, duration_seconds: null, custom_metric: null });
    const exercise = (templateId, sets, title = templateId) => ({ exercise_template_id: templateId, title, sets });
    const CTX = {
      sessions: [
        { key: 'A', routine: { id: 'r-a', exercises: [exercise('D04AC939', [set('warmup', 40), set('normal', 100), set('normal', 100)]), exercise('7EB3F7C3', [set('normal', 42.5)])] } },
        { key: 'B', routine: { id: 'r-b', exercises: [exercise('C6C9B8A0', [set('normal', null)], 'Plank'), exercise('11A123F3', [set('normal', 30), set('normal', 30), set('normal', 30)]), exercise('7EB3F7C3', [set('normal', 40)])] } },
        { key: 'C', routine: null },
      ],
      templateOf: (entry) => ({ barbell_back_squat: 'D04AC939', machine_chest_press: '7EB3F7C3', seated_leg_curl: '11A123F3', lying_leg_curl: 'B8127AD1', plank: 'C6C9B8A0' })[entry] ?? null,
    };

    test('resolveEdit: entries become indexes and template ids, "last" the last set, editLoad an appEdit of editSet ops', () => {
      assert.deepEqual(resolveEdit({ op: 'swap', exerciseEntry: 'seated_leg_curl', templateEntry: 'lying_leg_curl' }, CTX, 'x'),
        { op: 'swap', session: 'B', exercise: 1, templateId: 'B8127AD1' }, 'no session: the first session whose routine holds it');
      assert.deepEqual(resolveEdit({ op: 'appendNote', session: 'B', exerciseEntry: 'machine_chest_press', text: 'Seat 4.' }, CTX, 'x'),
        { op: 'appendNote', session: 'B', exercise: 2, text: 'Seat 4.' }, 'with a session: that routine only');
      assert.deepEqual(resolveEdit({ op: 'moveExercise', exerciseEntry: 'machine_chest_press', to: 0 }, CTX, 'x'), { op: 'moveExercise', session: 'A', from: 1, to: 0 });
      assert.deepEqual(resolveEdit({ op: 'removeSet', exerciseEntry: 'seated_leg_curl', set: 'last' }, CTX, 'x'), { op: 'removeSet', session: 'B', exercise: 1, set: 2 });
      assert.deepEqual(resolveEdit({ op: 'removeSet', session: 'A', exercise: 0, set: 'last' }, CTX, 'x'), { op: 'removeSet', session: 'A', exercise: 0, set: 2 });
      const plain = { op: 'swap', session: 'A', exercise: 1, templateId: 'C6C9B8A0' };
      assert.deepEqual(resolveEdit(plain, CTX, 'x'), plain, 'indexes and ids pass as written');
      assert.deepEqual(resolveEdit({ op: 'editLoad', exerciseEntry: 'barbell_back_squat', addKg: 2.5 }, CTX, 'x'), {
        op: 'appEdit', session: 'A', ops: [{ op: 'editSet', exercise: 0, set: 1, weight_kg: 102.5 }, { op: 'editSet', exercise: 0, set: 2, weight_kg: 102.5 }],
      }, 'the normal sets with a weight, warm-ups left alone');
      assert.deepEqual(resolveEdit({ op: 'editLoad', session: 'B', exercise: 1, addKg: -45 }, CTX, 'x').ops.map((o) => o.weight_kg), [0, 0, 0], 'never below 0');
      for (const [op, message] of [
        [{ op: 'swap', exerciseEntry: 'romanian_deadlift_unknown', templateId: 'X' }, /x\.exerciseEntry: romanian_deadlift_unknown is neither an exercise of the plan nor a database entry/],
        [{ op: 'swap', exerciseEntry: 'lying_leg_curl', templateId: 'X' }, /x\.exerciseEntry: lying_leg_curl is in no routine of the plan as Hevy holds it/],
        [{ op: 'swap', session: 'A', exerciseEntry: 'seated_leg_curl', templateId: 'X' }, /is in no routine of session A as Hevy holds it/],
        [{ op: 'swap', exercise: 0, templateEntry: 'nothing_like_it' }, /x\.templateEntry: nothing_like_it is neither/],
        [{ op: 'swap', exercise: 0, templateId: 'X' }, /x: name the session, or the exercise by exerciseEntry/],
        [{ op: 'editLoad', exerciseEntry: 'plank', addKg: 5 }, /Plank has no normal set with a weight in session B's routine/],
        [{ op: 'editLoad', session: 'A', exercise: 0 }, /x\.addKg must be a number of kilograms/],
        [{ op: 'removeSet', session: 'A', exercise: 7, set: 'last' }, /session A's routine as Hevy holds it has no exercise 7/],
        [{ op: 'removeSet', session: 'C', exercise: 0, set: 'last' }, /session C's routine as Hevy holds it has no exercise 0/],
      ]) assert.throws(() => resolveEdit(op, CTX, 'x'), message);
    });

    test('resolveSimulationEdits: references resolved as the simulation starts; one after an edit that reshaped its session fails', () => {
      const edits = [
        { week: 2, op: { op: 'appendNote', exerciseEntry: 'machine_chest_press', text: 'Seat 4.' } },
        { week: 1, op: { op: 'moveExercise', session: 'B', from: 0, to: 2 } },
        { week: 1, op: { op: 'setUpdateRoutineValues', value: false } },
        { week: 3, op: { op: 'swap', session: 'B', exercise: 1, templateId: 'B8127AD1' } },
      ];
      const out = resolveSimulationEdits(edits, CTX, 'e');
      assert.deepEqual(out[0], { week: 2, op: { op: 'appendNote', session: 'A', exercise: 1, text: 'Seat 4.' } }, 'A is not reshaped by B\'s move');
      for (const i of [1, 2, 3]) assert.equal(out[i], edits[i], 'edits by index and account edits pass as written');
      assert.equal(resolveSimulationEdits(undefined, CTX, 'e'), undefined);
      assert.throws(() => resolveSimulationEdits([
        { week: 2, op: { op: 'removeSet', exerciseEntry: 'seated_leg_curl', set: 'last' } },
        { week: 1, op: { op: 'moveExercise', session: 'B', from: 0, to: 2 } },
      ], CTX, 'e'), /e\[0\]\.op names its target by reference, but e\[1\] \(moveExercise\) reshapes session B's routine earlier in this simulation; name the exercise and set by index/);
      assert.throws(() => resolveSimulationEdits([
        { week: 1, op: { op: 'updateRoutine', session: 'A' } },
        { week: 1, op: { op: 'editLoad', exerciseEntry: 'barbell_back_squat', addKg: 5 } },
      ], CTX, 'e'), /e\[1\]\.op names its target by reference, but e\[0\] \(updateRoutine\) reshapes session A's routine/);
      assert.deepEqual(resolveSimulationEdits([
        { week: 1, op: { op: 'editLoad', exerciseEntry: 'barbell_back_squat', addKg: 5 } },
        { week: 1, op: { op: 'appendNote', session: 'A', exercise: 0, text: 'x' } },
      ], CTX, 'e').map((e) => e.op.op), ['appEdit', 'appendNote'], 'an index after a reshaping edit is the script\'s to get right');
    });

    test('editContext: the plan\'s active sessions with their routines, and the plan\'s own entry before the database\'s', () => {
      const plan = structuredClone(readJson(path.join(REPO, 'test', 'fixtures', 'engine', 'store-markdown.json')).hevyPlan);
      plan.prescription.sessions.push({ key: 'Z', status: 'retired', slots: [] });
      const snapshot = { routines: [{ id: 'r-fb-a', exercises: [] }] };
      const ctx = editContext(plan, snapshot, new Map([['squat_barbell', 'NOT-THIS'], ['lying_leg_curl', 'B8127AD1']]));
      assert.deepEqual(ctx.sessions, [{ key: 'A', routine: snapshot.routines[0] }, { key: 'B', routine: null }]);
      assert.equal(ctx.templateOf('squat_barbell'), 'D04AC939', 'the plan\'s track');
      assert.equal(ctx.templateOf('lying_leg_curl'), 'B8127AD1', 'the database');
      assert.equal(ctx.templateOf('nothing'), null);
      assert.equal(databaseEntryTemplates(REPO).get('lying_leg_curl'), 'B8127AD1');
      assert.equal(databaseEntryTemplates(REPO).get('conventional_deadlift'), 'C6272009');
    });

    test('through the fake: an editLoad and a swap by reference change the exercise the entry names', async () => {
      const fake = await startFakeHevy({ seed: 'empty', clock: createFakeClock('2026-11-01T07:00:00Z'), extraTemplates: databaseTemplates(REPO) });
      try {
        const plan = structuredClone(readJson(path.join(REPO, 'test', 'fixtures', 'engine', 'store-markdown.json')).hevyPlan);
        for (const session of plan.prescription.sessions) {
          const routine = {
            title: `Fixture ${session.key}`, folder_id: null, notes: `Fixture ${session.key}`,
            exercises: session.slots.map((slot) => ({
              exercise_template_id: slot.templateId, superset_id: null, rest_seconds: 90, notes: null,
              sets: [0, 1, 2].map(() => ({ type: 'normal', weight_kg: plan.prescription.tracks[slot.trackId].rx.load / 100, reps: null, distance_meters: null, duration_seconds: null, custom_metric: null, rep_range: { start: 6, end: 10 } })),
            })),
          };
          const res = await fetch(`${fake.url}/v1/routines`, { method: 'POST', headers: { 'api-key': fake.key, 'content-type': 'application/json' }, body: JSON.stringify({ routine }) });
          assert.ok(res.ok, await res.clone().text());
          plan.hevy.bindings[session.key].routineId = (await res.json()).routine.id;
        }
        const database = databaseEntryTemplates(REPO);
        const load = resolveEdit({ op: 'editLoad', exerciseEntry: 'bench_press_barbell', addKg: 5 }, editContext(plan, fake.control.snapshot(), database), 'x');
        fake.control.appEdit(plan.hevy.bindings.A.routineId, load.ops);
        const a = fake.control.snapshot().routines.find((r) => r.id === plan.hevy.bindings.A.routineId);
        assert.deepEqual(a.exercises.map((e) => e.sets.map((s) => s.weight_kg)), [[100, 100, 100], [67.5, 67.5, 67.5], [55, 55, 55]], 'only the bench press, 62.5 kg + 5');
        const edits = resolveSimulationEdits([{ week: 1, op: { op: 'swap', exerciseEntry: 'cable_row_v', templateEntry: 'lying_leg_curl' } }], editContext(plan, fake.control.snapshot(), database), 'e');
        assert.deepEqual(edits[0].op, { op: 'swap', session: 'B', exercise: 2, templateId: 'B8127AD1' });
        simulate({ fake: fake.control, plan, behaviour: { adherence: 1, progressPerWeekBp: 0, rpe: 'none', edits }, startDate: '2026-11-02', weeks: 1, seed: 3 });
        const b = fake.control.snapshot().routines.find((r) => r.id === plan.hevy.bindings.B.routineId);
        assert.deepEqual(b.exercises.map((e) => e.exercise_template_id), ['2B4B7310', '07B38369', 'B8127AD1'], 'the simulator swapped the row for the lying leg curl');
      } finally {
        await fake.close();
      }
    });

    test('checkScript: before.appEdits, on a saved plan, each an appEdit op or editLoad with a session or an exerciseEntry', () => {
      const withEdits = (appEdits, s = 1) => {
        const sessions = [structuredClone(PILOT_SCRIPT.sessions[0]), { skill: 'recalculate-plan', turns: [], final: { expect: ['week'] } }];
        sessions[s].before = { appEdits };
        return checkScript({ ...PILOT_SCRIPT, sessions }, 'p1-beginner').join('\n');
      };
      assert.equal(withEdits([{ op: 'editLoad', exerciseEntry: 'machine_chest_press', addKg: 5 }, { op: 'swap', session: 'B', exercise: 1, templateEntry: 'lying_leg_curl' }]), '');
      assert.match(withEdits([{ op: 'swap', session: 'A', exercise: 0, templateId: 'X' }], 0), /sessions\[0\]\.before\.appEdits needs a saved plan/);
      assert.match(withEdits([]), /before\.appEdits must be a non-empty list of in-app edit ops/);
      const problems = withEdits([
        { op: 'deleteRoutine', session: 'A' }, { op: 'swap', exercise: 0, templateId: 'X' }, { op: 'editLoad', session: 'A', addKg: 0 },
        { op: 'swap', exerciseEntry: '', templateEntry: 7 }, 'swap',
      ]);
      for (const message of [
        /appEdits\[0\]\.op must be one of swap, .*, editLoad/, /appEdits\[1\] needs session or exerciseEntry/, /appEdits\[2\]\.addKg must be a number of kilograms other than 0/,
        /appEdits\[2\] needs exercise or exerciseEntry/, /appEdits\[3\]\.exerciseEntry must be an entry id/, /appEdits\[3\]\.templateEntry must be an entry id/, /appEdits\[4\] must be an object/,
      ]) assert.match(problems, message);
      assert.match(checkScript({ ...PILOT_SCRIPT, sessions: [PILOT_SCRIPT.sessions[0], { skill: 'recalculate-plan', before: {}, turns: [], final: { expect: ['x'] } }] }, 'p1-beginner').join('\n'),
        /before must hold simulate, clock, appEdits or more than one/);
    });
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

// The persona harness's reading of the design (test/personas/driver/design.mjs), which every persona run checks the
// engine's routine bodies against: the routine note's warm-up line (DESIGN.md 8.5, 10.3; Stage 6 P1L-01, P1F-04,
// P4L-01) and the overlay phrases of DO and PROGRESS (10.1; p3-advanced N9), with spared tracks (p2-intermediate N1).
describe('persona design reading (driver/design.mjs)', () => {
  const profileOf = (extra = {}) => ({
    warmupSets: false, sessionCapMin: 45, acceptedDecisions: [], health: { flag: false }, conservative: { reasons: [] },
    equipment: { dumbbellConvention: 'per_implement' }, ...extra,
  });
  const planWith = (entryIds, profile = profileOf(), kind = 'FB') => {
    const session = { key: 'A', kind, title: 'A - Full Body', slots: entryIds.map((entryId, i) => ({ key: `A${i + 1}`, entryId })) };
    return { plan: { name: 'Full Body 3x', profile, prescription: { sessions: [session], tracks: {}, overlays: {} }, hevy: { bindings: {} } }, session };
  };
  const line = (entryIds, profile) => {
    const { plan, session } = planWith(entryIds, profile);
    return warmupLine(plan, session);
  };

  describe('the routine note\'s warm-up line names the lifts the described ramp sets go before (8.5, 10.3)', () => {
    test('an isolation lift before the first upper compound takes no ramp (P1L-01: session C)', () => {
      const ids = ['single_leg_press', 'back_extension', 'dumbbell_lateral_raise', 'machine_chest_press', 'dumbbell_curl'];
      assert.equal(line(ids), 'Warm-up: 5 min easy, then 2 light ramp sets before Single Leg Press (Machine) and before Chest Press (Machine).');
      const { plan, session } = planWith(ids);
      assert.equal(routineNote(plan, session, 2).split('\n')[1], line(ids), 'the routine note carries the session\'s line');
    });

    test('an unloaded compound first leaves its region open for the first loaded one (P1F-04: the reordered session A)', () => {
      assert.equal(line(['back_extension', 'crunch', 'single_leg_press', 'pull_up', 'machine_chest_press']),
        'Warm-up: 5 min easy, then 2 light ramp sets before Single Leg Press (Machine) and before Chest Press (Machine).');
      assert.equal(line(['negative_pull_up', 'barbell_romanian_deadlift']),
        'Warm-up: 5 min easy, then 2 light ramp sets before Negative Pull Up and before Romanian Deadlift (Barbell).', 'a bodyweight_weighted compound takes ramp sets');
    });

    test('the session\'s own order, one lift per region, and an exercise outside the database is no compound', () => {
      assert.equal(line([null, 'barbell_bench_press', 'machine_chest_press', 'goblet_squat', 'single_leg_press']),
        'Warm-up: 5 min easy, then 2 light ramp sets before Bench Press (Barbell) and before Goblet Squat.');
    });

    test('a session with one region names one lift; one with no loaded compound asks for no ramp set', () => {
      assert.equal(line(['barbell_bench_press', 'dumbbell_lateral_raise']), 'Warm-up: 5 min easy, then 2 light ramp sets before Bench Press (Barbell).');
      assert.equal(line(['back_extension', 'crunch', 'dumbbell_curl', 'plank']), 'Warm-up: 5 min easy.');
    });

    test('1 ramp set at a cap of 30 minutes or less (D-074, P4L-01); the plan-wide CAP_OVERRIDE is the cap', () => {
      const ids = ['goblet_squat', 'barbell_bench_press'];
      const one = 'Warm-up: 5 min easy, then 1 light ramp set before Goblet Squat and before Bench Press (Barbell).';
      const two = 'Warm-up: 5 min easy, then 2 light ramp sets before Goblet Squat and before Bench Press (Barbell).';
      assert.equal(line(ids, profileOf({ sessionCapMin: 30 })), one);
      assert.equal(line(ids, profileOf({ sessionCapMin: 31 })), two);
      assert.equal(line(ids, profileOf({ sessionCapMin: null })), two, 'no cap: the full count');
      assert.equal(line(ids, profileOf({ sessionCapMin: 45, acceptedDecisions: [{ code: 'CAP_OVERRIDE', scope: {}, value: 25 }] })), one);
      assert.equal(line(ids, profileOf({ sessionCapMin: 30, acceptedDecisions: [{ code: 'CAP_OVERRIDE', scope: {}, value: 40 }] })), two);
      assert.equal(line(ids, profileOf({ sessionCapMin: 45, acceptedDecisions: [{ code: 'CAP_OVERRIDE', scope: { session: 'A' }, value: 25 }] })), two,
        'only a CAP_OVERRIDE with scope {} sets the plan\'s cap');
    });

    test('with ramp sets written into the routine the line says so', () => {
      assert.equal(line(['goblet_squat', 'barbell_bench_press'], profileOf({ warmupSets: true })), 'Warm-up: 5 min easy; ramp sets are in the routine.');
    });
  });

  describe('overlay phrases on DO and PROGRESS follow 10.1 (N9), and a spared track is not covered (N1)', () => {
    const EASY = { id: 'ov-0001', kind: 'EASY_WEEK', scope: 'plan', effects: { setsBp: 5000, loadBp: 9000, rirAdd: 2 }, reason: { code: 'PLANNED', params: {} } };
    const PAIN = { id: 'ov-0002', kind: 'PAIN_REDUCTION', scope: { tracks: ['t1'] }, effects: { setsBp: 10000, loadBp: 8000, rirAdd: 2 }, reason: { code: 'PAIN', params: {} } };
    const SWAP_NONE = 'SWAP: none as gentle here; if pain says stop, skip it today.';
    const setup = ({ entryId, templateType, grid, load, overlays }) => {
      const track = {
        trackId: 't1', entryId, templateType, method: 'double', unit: 'kg', grid,
        rx: { sets: 3, load, repRange: [8, 12], effort: { rirMin: 1, rirMax: 2 } },
      };
      const slot = { key: 'A1', entryId, trackId: 't1', noteMode: 'generated', restSeconds: 120, supersetGroup: null };
      const plan = {
        name: 'Full Body 3x', profile: profileOf(),
        prescription: { sessions: [], tracks: { t1: track }, overlays: Object.fromEntries(overlays.map((o) => [o.id, o])) },
      };
      return { plan, slot, track };
    };
    const note = (sets, phrase, progress) => [
      `DO: ${sets} x 8-12, stop 3-4 reps before failure. Rest 2 min.${phrase ? ` ${phrase}` : ''}`,
      'HOW: Sit tall. Press smoothly. Lower slowly.',
      `PROGRESS: ${progress}`,
      SWAP_NONE,
    ].join('\n');
    const HOLD_LIGHTER = 'while lighter, hold steady: no step up yet.';
    const HOLD_EASIER = 'while easier, hold steady: no step up yet.';
    const STEP = 'all sets at 12 -> add 5 kg, restart at 8.';
    const machine = { entryId: 'machine_chest_press', templateType: 'weight_reps', grid: { kind: 'linear', base: 500, step: 500, max: 10000 }, load: 4000 };
    const dumbbells = { entryId: 'dumbbell_lateral_raise', templateType: 'weight_reps', grid: { kind: 'list', loads: [500, 750, 1000] } };

    test('an easy week that lowers the load: "Lighter this week." and "while lighter"', () => {
      const { plan, slot } = setup({ ...machine, overlays: [EASY] });
      assert.deepEqual(checkExerciseNote(plan, slot, note(2, 'Lighter this week.', HOLD_LIGHTER)), []);
      assert.match(checkExerciseNote(plan, slot, note(2, 'Easier this week.', HOLD_EASIER)).join('\n'), /should say "Lighter this week\."/);
      assert.match(checkExerciseNote(plan, slot, note(2, 'Lighter this week.', HOLD_EASIER)).join('\n'), /PROGRESS under an overlay whose DO reads "lighter"/);
    });

    test('an easy week whose load rounds back to the base on a coarse grid, or an exercise without a weight: "Easier this week." (N9)', () => {
      const coarse = setup({ ...dumbbells, load: 750, overlays: [EASY] });
      assert.deepEqual(checkExerciseNote(coarse.plan, coarse.slot, note(2, 'Easier this week.', HOLD_EASIER)), []);
      assert.match(checkExerciseNote(coarse.plan, coarse.slot, note(2, 'Lighter this week.', HOLD_LIGHTER)).join('\n'), /should say "Easier this week\."/);
      const crunch = setup({ entryId: 'crunch', templateType: 'reps_only', grid: null, load: null, overlays: [EASY] });
      assert.deepEqual(checkExerciseNote(crunch.plan, crunch.slot, note(2, 'Easier this week.', HOLD_EASIER)), []);
      assert.notDeepEqual(checkExerciseNote(crunch.plan, crunch.slot, note(2, 'Lighter this week.', HOLD_LIGHTER)), []);
    });

    test('a pain hold says "for now": "Lighter for now." when the load went down, "Easier for now." when it could not', () => {
      const lowered = setup({ ...dumbbells, load: 750, overlays: [PAIN] });
      assert.deepEqual(checkExerciseNote(lowered.plan, lowered.slot, note(3, 'Lighter for now.', HOLD_LIGHTER)), []);
      assert.match(checkExerciseNote(lowered.plan, lowered.slot, note(3, 'Lighter this week.', HOLD_LIGHTER)).join('\n'), /should say "Lighter for now\."/);
      const lowest = setup({ ...dumbbells, load: 500, overlays: [PAIN] });
      assert.deepEqual(checkExerciseNote(lowest.plan, lowest.slot, note(3, 'Easier for now.', HOLD_EASIER)), []);
      const both = setup({ ...dumbbells, load: 750, overlays: [EASY, PAIN] });
      assert.deepEqual(checkExerciseNote(both.plan, both.slot, note(2, 'Lighter for now.', HOLD_LIGHTER)), [], 'an easy week with a pain hold: for now');
    });

    test('a load the design leaves to the engine reads the set rows: more assistance is lighter; without rows either word passes', () => {
      const assisted = setup({ entryId: 'assisted_pull_up', templateType: 'bodyweight_assisted', grid: { kind: 'linear', base: 0, step: 500, max: 5000 }, load: 2000, overlays: [EASY] });
      const rows = (kg) => [{ type: 'normal', weight_kg: kg }, { type: 'normal', weight_kg: kg }];
      assert.deepEqual(checkExerciseNote(assisted.plan, assisted.slot, note(2, 'Lighter this week.', HOLD_LIGHTER), { sets: rows(22.5) }), []);
      assert.notDeepEqual(checkExerciseNote(assisted.plan, assisted.slot, note(2, 'Lighter this week.', HOLD_LIGHTER), { sets: rows(20) }), []);
      assert.deepEqual(checkExerciseNote(assisted.plan, assisted.slot, note(2, 'Easier this week.', HOLD_EASIER), { sets: rows(20) }), []);
      assert.deepEqual(checkExerciseNote(assisted.plan, assisted.slot, note(2, 'Easier this week.', HOLD_EASIER)), []);
      assert.deepEqual(checkExerciseNote(assisted.plan, assisted.slot, note(2, 'Lighter this week.', HOLD_LIGHTER)), []);
    });

    test('without an overlay no phrase and no held PROGRESS; a plan easy week spares the tracks its reason names (N1)', () => {
      const spared = { ...EASY, reason: { code: 'PLANNED', params: { spared: ['t1'] } } };
      const { plan, slot, track } = setup({ ...machine, overlays: [spared] });
      assert.deepEqual(overlaysOn(plan, 't1'), []);
      assert.deepEqual(overlaysOn(plan, 't2'), [spared], 'the plan easy week still covers the other tracks');
      assert.equal(renderTrack(plan, track).overlay, null);
      assert.deepEqual(checkExerciseNote(plan, slot, note(3, null, STEP)), []);
      for (const phrase of ['Lighter this week.', 'Easier this week.', 'Lighter for now.', 'Easier for now.']) {
        assert.match(checkExerciseNote(plan, slot, note(3, phrase, STEP)).join('\n'), /without an overlay/, phrase);
      }
      assert.match(checkExerciseNote(plan, slot, note(3, null, HOLD_EASIER)).join('\n'), /PROGRESS holds/);
    });
  });
});
