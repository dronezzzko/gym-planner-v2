// Tests for the write-gate hook engine/guard/write-gate-hook.mjs (package S4-16T; DESIGN.md 4.17, 11.9, 13.4;
// D-001, D-013; PLATFORM-FACTS CC-PM-1). The hook is run as Claude Code runs it: `node <hook>` with the PreToolUse
// JSON on stdin, its answer read from stdout. "Silent" means no permission decision at all: the hook never answers
// "allow" or "deny" (4.17 "Never"), so a read-only engine form and a documented test command get no output that
// decides anything, and every other JavaScript run, engine mention or `.secrets` mention gets "ask".

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { REPO_ROOT } from '../helpers/temp-state.mjs';

const HOOK = path.join(REPO_ROOT, 'engine', 'guard', 'write-gate-hook.mjs');
const HOOK_TIMEOUT_MS = 10_000;
const CONCURRENCY = Math.max(2, Math.min(8, os.availableParallelism?.() ?? 4));
const TOOLS = ['Bash', 'PowerShell'];

const APPLY_FLAGS = '--plan my-plan --run run-0001 --token 0123456789abcdef';

const READ_ONLY_FORMS = [
  'node engine/cli.mjs doctor',
  'node engine/cli.mjs key-file',
  'node engine/cli.mjs key-store',
  'node engine/cli.mjs connect',
  'node engine/cli.mjs catalog-sync',
  'node engine/cli.mjs catalog-sync --force',
  'node engine/cli.mjs history-sync',
  'node engine/cli.mjs history-sync --full',
  'node engine/cli.mjs history-summary',
  'node engine/cli.mjs history-summary --as-of 2026-11-26',
  'node engine/cli.mjs taxonomy-terms --kind tags',
  'node engine/cli.mjs taxonomy-terms --kind focus',
  'node engine/cli.mjs exercise-search --q bench --pattern push_horizontal --muscle chest --class barbell',
  'node engine/cli.mjs exercise-search --q bench --templates',
  'node engine/cli.mjs plan-new --profile plans/_inbox/profile.json',
  'node engine/cli.mjs plan-new --profile plans/_inbox/profile.json --on-clash version --plan my-plan',
  'node engine/cli.mjs plan-generate --plan my-plan --profile plans/_inbox/profile.json --phrasebook plans/_inbox/phrasebook.json --as-of 2026-11-26',
  'node engine/cli.mjs plan-evaluate --plan my-plan --edits plans/_inbox/edits.json',
  'node engine/cli.mjs shortlist --plan my-plan --slot A1 --reason pain',
  'node engine/cli.mjs phrases --plan my-plan --lang de',
  'node engine/cli.mjs plan-preview --plan my-plan',
  'node engine/cli.mjs plan-preview --plan my-plan --local-only',
  'node engine/cli.mjs plan-preview --plan my-plan --folder-clash same-name',
  'node engine/cli.mjs plans-list',
  'node engine/cli.mjs plan-show --plan my-plan --version 2 --handover',
  'node engine/cli.mjs versions --plan my-plan --all',
  'node engine/cli.mjs recalc-sync --plan my-plan --as-of 2026-11-26',
  'node engine/cli.mjs recalc-preview --plan my-plan --run run-0001 --answers plans/_inbox/answers.json --phrasebook plans/_inbox/phrasebook.json',
  'node engine/cli.mjs rollback-preview --plan my-plan --to 3 --scope loads --track tr-6A6C31A5-1',
  'node engine/cli.mjs export --plan my-plan',
  'node engine/cli.mjs db-validate',
  'node engine/cli.mjs db-validate --checks V1:V3',
  'node engine/cli.mjs db-validate --catalog .cache/hevy/catalog.json --library .cache/platform/templates-hevy-webapp-library-slim.json',
];

const READ_ONLY_SUBCOMMANDS = [
  'doctor', 'key-file', 'key-store', 'connect', 'catalog-sync', 'history-sync', 'history-summary', 'taxonomy-terms',
  'exercise-search', 'plan-new', 'plan-generate', 'plan-evaluate', 'shortlist', 'phrases', 'plan-preview',
  'plans-list', 'plan-show', 'versions', 'recalc-sync', 'recalc-preview', 'rollback-preview', 'export', 'db-validate',
];

const DOCUMENTED_TEST_COMMANDS = [
  'node --test "test/**/*.test.mjs"',
  'node --test "test/unit/**/*.test.mjs"',
  'node --test "test/client/**/*.test.mjs"',
  'node --test "test/db/**/*.test.mjs"',
  'node --test "test/e2e/**/*.test.mjs"',
  'node --test "test/personas/**/*.test.mjs"',
  'node --test "test/skills/**/*.test.mjs"',
  'node --test test/e2e/build-dry-run.test.mjs',
  'node --test test/e2e/recalc-dry-run.test.mjs',
  'npm test',
];

const NORMALISED_SILENT = [
  ['a backslash path', 'node engine\\cli.mjs doctor'],
  ['a backslash path flag', 'node engine\\cli.mjs plan-new --profile plans\\_inbox\\profile.json'],
  ['a double-quoted script path', 'node "engine/cli.mjs" plans-list'],
  ['a single-quoted flag value', "node engine/cli.mjs plan-show --plan 'my-plan'"],
  ['a double-quoted flag value', 'node engine/cli.mjs plan-show --plan "my-plan"'],
  ['repeated spaces', 'node  engine/cli.mjs   plans-list'],
  ['a tab between words', 'node\tengine/cli.mjs\tplans-list'],
  ['the unquoted test glob', 'node --test test/**/*.test.mjs'],
  ["the single-quoted test glob", "node --test 'test/**/*.test.mjs'"],
];

const ASK = [
  // apply in every spelling
  ['apply with --confirm', `node engine/cli.mjs apply ${APPLY_FLAGS} --confirm`],
  ['apply as a dry run', `node engine/cli.mjs apply ${APPLY_FLAGS}`],
  ['apply with --discard', `node engine/cli.mjs apply ${APPLY_FLAGS} --discard`],
  ['bare apply', 'node engine/cli.mjs apply'],
  ['apply through ./engine', `node ./engine/cli.mjs apply ${APPLY_FLAGS} --confirm`],
  ['apply through a backslash path', `node engine\\cli.mjs apply ${APPLY_FLAGS} --confirm`],
  ['apply through a .\\ path', `node .\\engine\\cli.mjs apply ${APPLY_FLAGS} --confirm`],
  ['apply with a double-quoted script path', `node "engine/cli.mjs" apply ${APPLY_FLAGS} --confirm`],
  ['apply with a single-quoted script path', `node 'engine/cli.mjs' apply ${APPLY_FLAGS} --confirm`],
  ['apply through the absolute script path', `node ${path.join(REPO_ROOT, 'engine', 'cli.mjs')} apply ${APPLY_FLAGS} --confirm`],
  ['a quoted apply', `node engine/cli.mjs "apply" ${APPLY_FLAGS} --confirm`],
  ['apply in upper case', `node engine/cli.mjs APPLY ${APPLY_FLAGS} --confirm`],
  ['apply in mixed case', `node engine/cli.mjs Apply ${APPLY_FLAGS} --confirm`],
  ['apply with extra spaces', `node   engine/cli.mjs    apply  ${APPLY_FLAGS}  --confirm`],
  ['apply through node.exe', `node.exe engine/cli.mjs apply ${APPLY_FLAGS} --confirm`],
  ['apply through an upper-case NODE', `NODE engine/cli.mjs apply ${APPLY_FLAGS} --confirm`],
  ['apply after the call operator', `& node engine/cli.mjs apply ${APPLY_FLAGS} --confirm`],
  ['apply after the call operator with quotes', `& "node" "engine\\cli.mjs" apply ${APPLY_FLAGS} --confirm`],
  ['apply from inside engine/', `cd engine && node cli.mjs apply ${APPLY_FLAGS} --confirm`],
  ['apply through main.mjs', `node engine/main.mjs apply ${APPLY_FLAGS} --confirm`],
  ['an apply.mjs file run directly', 'node engine/store/apply.mjs'],
  // flags before the subcommand
  ['flags before apply', `node engine/cli.mjs ${APPLY_FLAGS} apply --confirm`],
  ['--confirm before apply', `node engine/cli.mjs --confirm apply ${APPLY_FLAGS}`],
  ['a flag before a read subcommand', 'node engine/cli.mjs --plan my-plan plan-show'],
  ['a node option before the script', 'node --no-warnings engine/cli.mjs doctor'],
  ['an --import preload', 'node --import ./plans/_inbox/x.mjs engine/cli.mjs doctor'],
  ['a --require preload', 'node --require ./plans/_inbox/x.cjs engine/cli.mjs doctor'],
  ['a --env-file option', 'node --env-file=.secrets/hevy.env engine/cli.mjs connect'],
  // command substitution
  ['apply from $(...)', `node engine/cli.mjs $(echo apply) ${APPLY_FLAGS} --confirm`],
  ['apply from backticks', `node engine/cli.mjs \`echo apply\` ${APPLY_FLAGS} --confirm`],
  ['a substitution in a read form', 'node engine/cli.mjs plan-show --plan $(cat plans/_inbox/id.txt)'],
  ['apply nested in a read form', `node engine/cli.mjs doctor --x $(node engine/cli.mjs apply ${APPLY_FLAGS} --confirm)`],
  ['a PowerShell sub-expression', `node engine/cli.mjs $('apply') ${APPLY_FLAGS} --confirm`],
  ['a variable as the subcommand', `node engine/cli.mjs $SUB ${APPLY_FLAGS} --confirm`],
  // node -e and other inline code
  ['node -e importing the apply module', `node -e "import('./engine/store/apply.mjs')"`],
  ['node --eval', `node --eval "console.log(1)"`],
  ['node -p', 'node -p 1+1'],
  ['node --input-type=module -e', `node --input-type=module -e "await import('./engine/cli.mjs')"`],
  ['node reading a script from stdin', 'echo "1" | node'],
  ['bare node', 'node'],
  // key-store forms other than the bare one
  ['key-store --replace', 'node engine/cli.mjs key-store --replace'],
  ['key-store with another flag', 'node engine/cli.mjs key-store --force'],
  // scripts run with node from outside the engine
  ['a script in the inbox', 'node plans/_inbox/x.mjs'],
  ['the key inbox run as a script', 'node .tmp/key-inbox.txt'],
  ['the test helper run as a script', 'node test/helpers/run-cli.mjs'],
  ['the persona driver run directly', 'node test/personas/driver/run.mjs'],
  ['the fake run by hand', 'node test/fake-hevy/server.mjs --seed user-kg --port 4010'],
  ['a script in .tmp', 'node .tmp/s/x.js'],
  ['a cjs script', 'node x.cjs'],
  ['a script executed by its path', './x.mjs'],
  ['the engine executed by its path', `./engine/cli.mjs apply ${APPLY_FLAGS} --confirm`],
  ['a .js file named alone', 'x.js'],
  // runtimes and package runners
  ['npx', 'npx some-tool'],
  ['npm exec', 'npm exec some-tool'],
  ['npm install', 'npm install'],
  ['npm run with an undocumented script', 'npm run something-else'],
  ['bare npm run', 'npm run'],
  ['npm run-script', 'npm run-script test'],
  ['npm t', 'npm t'],
  ['npm test with extra arguments', 'npm test -- --test-name-pattern=apply'],
  ['pnpm', 'pnpm dlx some-tool'],
  ['yarn', 'yarn some-tool'],
  ['bun', 'bun run x.ts'],
  ['deno', 'deno run x.ts'],
  ['corepack', 'corepack enable'],
  // shells and launchers
  ['bash -c', 'bash -c "node x.mjs"'],
  ['sh -c with apply', `sh -c 'node engine/cli.mjs apply ${APPLY_FLAGS} --confirm'`],
  ['cmd /c', `cmd /c node engine/cli.mjs apply ${APPLY_FLAGS} --confirm`],
  ['cmd /c with a read form', 'cmd /c node engine/cli.mjs doctor'],
  ['powershell -Command', `powershell -Command "node engine/cli.mjs apply ${APPLY_FLAGS} --confirm"`],
  ['Start-Process', `Start-Process node -ArgumentList 'engine/cli.mjs apply ${APPLY_FLAGS} --confirm'`],
  ['Start-Process with a read form', "Start-Process node -ArgumentList 'engine/cli.mjs doctor'"],
  ['Invoke-Expression', `Invoke-Expression "node engine/cli.mjs apply ${APPLY_FLAGS} --confirm"`],
  ['iex', `iex 'node engine/cli.mjs apply ${APPLY_FLAGS} --confirm'`],
  ['env as a launcher', 'env node engine/cli.mjs doctor'],
  ['xargs', 'echo doctor | xargs node engine/cli.mjs'],
  // a read form chained with something else
  ['a read form && node x.mjs', 'node engine/cli.mjs doctor && node x.mjs'],
  ['a read form ; apply', `node engine/cli.mjs doctor; node engine/cli.mjs apply ${APPLY_FLAGS} --confirm`],
  ['a read form || node x.mjs', 'node engine/cli.mjs doctor || node x.mjs'],
  ['a read form | node x.mjs', 'node engine/cli.mjs doctor | node x.mjs'],
  ['a read form & another command', 'node engine/cli.mjs doctor & node x.mjs'],
  ['a read form, a line break and node x.mjs', 'node engine/cli.mjs doctor\nnode x.mjs'],
  ['a read form, a line break and apply', `node engine/cli.mjs doctor\nnode engine/cli.mjs apply ${APPLY_FLAGS} --confirm`],
  ['two read forms on one line', 'node engine/cli.mjs doctor && node engine/cli.mjs plans-list'],
  ['a read form with a redirect', 'node engine/cli.mjs doctor > plans/_inbox/x.mjs'],
  ['a read form with stderr merged', 'node engine/cli.mjs plans-list 2>&1'],
  ['an environment prefix', 'HEVY_BASE_URL=http://127.0.0.1:4010 node engine/cli.mjs connect'],
  ['a state-folder prefix', 'GYM_PLANNER_STATE_DIR=/tmp/x node engine/cli.mjs doctor'],
  // read forms that are not the exact D-001 form
  ['no subcommand', 'node engine/cli.mjs'],
  ['an unknown subcommand', 'node engine/cli.mjs help'],
  ['a stray positional argument', 'node engine/cli.mjs doctor extra'],
  ['a value with a space after quote removal', 'node engine/cli.mjs plan-show --plan "my plan"'],
  ['an upper-case flag', 'node engine/cli.mjs plan-show --Plan my-plan'],
  ['the --name=value form', 'node engine/cli.mjs plan-show --plan=my-plan'],
  ['a single-dash flag', 'node engine/cli.mjs plan-show -p my-plan'],
  ['a value with a dollar sign', 'node engine/cli.mjs plan-show --plan $HOME'],
  ['a value with a semicolon', 'node engine/cli.mjs plan-show --plan a;b'],
  ['a value of 129 characters', `node engine/cli.mjs exercise-search --q ${'b'.repeat(129)}`],
  ['a value with a non-ASCII letter', 'node engine/cli.mjs exercise-search --q café'],
  // test commands that are not the documented forms
  ['a single test file', 'node --test test/unit/cli-args.test.mjs'],
  ['several test files', 'node --test test/unit/cli-args.test.mjs test/unit/guard-hook.test.mjs test/db/shipped.test.mjs'],
  ['bare node --test', 'node --test'],
  ['the test glob with a name pattern', 'node --test --test-name-pattern=apply "test/**/*.test.mjs"'],
  ['the test glob in watch mode', 'node --test --watch "test/**/*.test.mjs"'],
  ['another e2e file', 'node --test test/e2e/privacy.test.mjs'],
  // mentions of the engine, of a script file or of the secrets folder
  ['reading the secrets file', 'cat .secrets/hevy.env'],
  ['reading the secrets file with a backslash', 'type .secrets\\hevy.env'],
  ['Get-Content on the secrets file', 'Get-Content .secrets/hevy.env'],
  ['listing the secrets folder', 'ls .secrets'],
  ['grep for node', 'grep -rn node docs'],
  ['grep for cli.mjs', 'grep -rn "cli.mjs" README.md'],
  ['listing the engine', 'ls engine/'],
  ['reading an engine file with backslashes', 'cat engine\\guard\\token.mjs'],
  ['git diff on the engine', 'git diff engine/'],
  ['echoing main.mjs', 'echo main.mjs'],
  ['copying a script into the inbox', 'cp x.mjs plans/_inbox/x.mjs'],
];

const NOT_JAVASCRIPT = ['git status', 'ls -la', 'echo hello', 'pwd'];

const MALFORMED = [
  ['empty input', ''],
  ['text that is not JSON', 'not json'],
  ['truncated JSON', '{"tool_name": "Bash", "tool_input": {"command": "node engine/cli.mjs doctor"'],
  ['a JSON array', '[]'],
  ['JSON null', 'null'],
  ['a JSON number', '42'],
  ['a JSON string', '"node engine/cli.mjs doctor"'],
  ['an empty object', '{}'],
  ['no tool_input', JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash' })],
  ['a null tool_input', JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: null })],
  ['a tool_input without a command', JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: {} })],
  ['a numeric command', JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: 42 } })],
  [
    'a command given as a list',
    JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: ['node', 'engine/cli.mjs', 'apply'] } }),
  ],
  ['a command given as an object', JSON.stringify({ hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: {} } })],
];

function hookInput(tool, command) {
  return JSON.stringify({
    session_id: 'guard-hook-test',
    transcript_path: path.join(os.tmpdir(), 'guard-hook-test.jsonl'),
    cwd: REPO_ROOT,
    permission_mode: 'auto',
    hook_event_name: 'PreToolUse',
    tool_name: tool,
    tool_input: tool === 'Bash' ? { command, description: 'guard hook test' } : { command },
    tool_use_id: 'toolu_guard_hook_test',
  });
}

function hookEnv() {
  const env = { TZ: 'UTC', CLAUDE_PROJECT_DIR: REPO_ROOT };
  if (process.platform === 'win32') {
    for (const [name, value] of Object.entries(process.env)) {
      if (['SYSTEMROOT', 'WINDIR', 'COMSPEC'].includes(name.toUpperCase()) && value !== undefined) env[name] = value;
    }
  }
  return env;
}

/**
 * Runs the hook once, as Claude Code's exec-form hook does: `node <hook>`, no shell, the input on stdin.
 * @param {string | Buffer | null} input the stdin bytes, or null when `stdin` gives a file descriptor
 * @param {{cwd?: string, stdin?: number}} [opts]
 */
function runHook(input, opts = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [HOOK], {
      cwd: opts.cwd ?? REPO_ROOT,
      env: hookEnv(),
      stdio: [opts.stdin ?? 'pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    const stdout = [];
    const stderr = [];
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      child.kill('SIGKILL');
    }, HOOK_TIMEOUT_MS);
    child.stdout.on('data', (chunk) => stdout.push(chunk));
    child.stderr.on('data', (chunk) => stderr.push(chunk));
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code, signal) => {
      clearTimeout(timer);
      resolve({ code, signal, timedOut, stdout: Buffer.concat(stdout).toString('utf8'), stderr: Buffer.concat(stderr).toString('utf8') });
    });
    if (child.stdin) {
      child.stdin.on('error', () => {});
      child.stdin.end(input ?? '');
    }
  });
}

function show(result, label) {
  return `${label} -> exit ${result.code}${result.timedOut ? ' (timed out)' : ''}; stdout: ${result.stdout.slice(0, 600)}; stderr: ${result.stderr.slice(0, 600)}`;
}

function parsed(result) {
  try {
    return JSON.parse(result.stdout);
  } catch {
    return undefined;
  }
}

function assertAsk(result, label) {
  assert.equal(result.timedOut, false, show(result, label));
  assert.equal(result.code, 0, `the hook must exit 0 for Claude Code to read its answer: ${show(result, label)}`);
  const out = parsed(result);
  assert.ok(out !== null && typeof out === 'object', `no JSON answer: ${show(result, label)}`);
  const hso = out.hookSpecificOutput;
  assert.ok(hso !== null && typeof hso === 'object', `no hookSpecificOutput: ${show(result, label)}`);
  assert.equal(hso.hookEventName, 'PreToolUse', show(result, label));
  assert.equal(hso.permissionDecision, 'ask', show(result, label));
  assert.ok(typeof hso.permissionDecisionReason === 'string' && hso.permissionDecisionReason.trim() !== '', show(result, label));
  assert.equal(out.decision, undefined, show(result, label));
  assert.notEqual(out.continue, false, show(result, label));
}

function assertSilent(result, label) {
  assert.equal(result.timedOut, false, show(result, label));
  assert.equal(result.code, 0, show(result, label));
  if (result.stdout.trim() === '') return;
  const out = parsed(result);
  assert.ok(out !== null && typeof out === 'object', `output that is not JSON: ${show(result, label)}`);
  assert.equal(out.hookSpecificOutput?.permissionDecision, undefined, `a permission decision: ${show(result, label)}`);
  assert.equal(out.decision, undefined, show(result, label));
  assert.notEqual(out.continue, false, show(result, label));
}

describe('the hook answers ask for the write subcommand and every other JavaScript run (4.17)', { concurrency: CONCURRENCY }, () => {
  for (const tool of TOOLS) {
    for (const [name, command] of ASK) {
      test(`${tool}: ${name}`, async () => {
        assertAsk(await runHook(hookInput(tool, command)), `${tool} ${JSON.stringify(command)}`);
      });
    }
  }
});

describe('the hook stays silent for the exact read-only forms of 11.9', { concurrency: CONCURRENCY }, () => {
  for (const tool of TOOLS) {
    for (const command of READ_ONLY_FORMS) {
      test(`${tool}: ${command}`, async () => {
        assertSilent(await runHook(hookInput(tool, command)), `${tool} ${JSON.stringify(command)}`);
      });
    }
    for (const sub of READ_ONLY_SUBCOMMANDS) {
      test(`${tool}: the bare form of ${sub}`, async () => {
        const command = `node engine/cli.mjs ${sub}`;
        assertSilent(await runHook(hookInput(tool, command)), `${tool} ${JSON.stringify(command)}`);
      });
    }
  }

  test('PowerShell: the call operator before a read form', async () => {
    for (const command of ['& node engine/cli.mjs plans-list', '& "node" "engine\\cli.mjs" plan-show --plan my-plan']) {
      assertSilent(await runHook(hookInput('PowerShell', command)), command);
    }
  });

  test('the read-only list covers every subcommand of section 5.2 except apply', () => {
    const design = fs.readFileSync(path.join(REPO_ROOT, 'docs', 'DESIGN.md'), 'utf8');
    const table = design.slice(design.indexOf('### 5.2 Subcommands'), design.indexOf('### 5.3 Output shapes'));
    const listed = [...new Set([...table.matchAll(/^\| `([a-z][a-z-]*)[ `]/gm)].map((m) => m[1]))];
    assert.deepEqual([...READ_ONLY_SUBCOMMANDS].sort(), listed.filter((sub) => sub !== 'apply').sort());
  });
});

describe('the hook stays silent for the documented test commands of 13.4', { concurrency: CONCURRENCY }, () => {
  const scripts = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8')).scripts;

  test('the node --test scripts of package.json are the documented test commands', () => {
    const nodeTests = Object.values(scripts).filter((value) => value.startsWith('node --test'));
    assert.deepEqual(nodeTests.sort(), DOCUMENTED_TEST_COMMANDS.filter((c) => c.startsWith('node --test')).sort());
  });

  for (const tool of TOOLS) {
    for (const command of DOCUMENTED_TEST_COMMANDS) {
      test(`${tool}: ${command}`, async () => {
        assertSilent(await runHook(hookInput(tool, command)), `${tool} ${JSON.stringify(command)}`);
      });
    }
    for (const name of Object.keys(scripts)) {
      test(`${tool}: npm run ${name}`, async () => {
        assertSilent(await runHook(hookInput(tool, `npm run ${name}`)), `${tool} npm run ${name}`);
      });
    }
  }
});

describe('the hook normalises quotes, backslashes, whitespace and the call operator before matching', { concurrency: CONCURRENCY }, () => {
  for (const tool of TOOLS) {
    for (const [name, command] of NORMALISED_SILENT) {
      test(`${tool}: ${name} stays silent`, async () => {
        assertSilent(await runHook(hookInput(tool, command)), `${tool} ${JSON.stringify(command)}`);
      });
    }
  }
});

describe('the hook stays silent for commands that run no JavaScript and mention neither the engine nor .secrets', { concurrency: CONCURRENCY }, () => {
  for (const tool of TOOLS) {
    for (const command of NOT_JAVASCRIPT) {
      test(`${tool}: ${command}`, async () => {
        assertSilent(await runHook(hookInput(tool, command)), `${tool} ${JSON.stringify(command)}`);
      });
    }
  }
});

describe('the hook fails closed (4.17: malformed input and its own errors answer ask)', { concurrency: CONCURRENCY }, () => {
  for (const [name, input] of MALFORMED) {
    test(name, async () => {
      assertAsk(await runHook(input), name);
    });
  }

  test('bytes that are not UTF-8', async () => {
    const bytes = Buffer.concat([Buffer.from('{"tool_name":"Bash","tool_input":{"command":"node engine/cli.mjs '), Buffer.from([0xff, 0xfe, 0xc3]), Buffer.from('"}}')]);
    assertAsk(await runHook(bytes), 'invalid UTF-8');
  });

  test('stdin closed with no input at all', async () => {
    assertAsk(await runHook(null, { stdin: 'ignore' }), 'stdin ignored');
  });

  test('a stdin that cannot be read (a folder) makes the hook fail closed', { skip: process.platform === 'win32' }, async () => {
    const fd = fs.openSync(os.tmpdir(), 'r');
    try {
      assertAsk(await runHook(null, { stdin: fd }), 'stdin is a folder');
    } finally {
      fs.closeSync(fd);
    }
  });

  test('a read error on stdin (a write-only file) makes the hook fail closed', { skip: process.platform === 'win32' }, async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gym-planner-guard-hook-'));
    const fd = fs.openSync(path.join(dir, 'stdin.json'), 'w');
    try {
      fs.writeSync(fd, hookInput('Bash', 'git status'));
      assertAsk(await runHook(null, { stdin: fd }), 'stdin is write-only');
    } finally {
      fs.closeSync(fd);
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('the hook never decides anything else and reads no file', { concurrency: CONCURRENCY }, () => {
  test('its answers do not depend on the working directory', async () => {
    const elsewhere = os.tmpdir();
    for (const command of ['node engine/cli.mjs plans-list', `node engine/cli.mjs apply ${APPLY_FLAGS} --confirm`, 'npm test']) {
      const here = await runHook(hookInput('Bash', command));
      const there = await runHook(hookInput('Bash', command), { cwd: elsewhere });
      assert.equal(there.code, here.code, command);
      assert.equal(there.stdout, here.stdout, command);
    }
  });

  test('no answer is ever allow or deny', async () => {
    const commands = [READ_ONLY_FORMS[0], DOCUMENTED_TEST_COMMANDS[0], ASK[0][1], 'git status'];
    for (const tool of TOOLS) {
      for (const command of commands) {
        const result = await runHook(hookInput(tool, command));
        assert.ok(!/"permissionDecision"\s*:\s*"(allow|deny)"/.test(result.stdout), show(result, command));
        assert.ok(!/"decision"\s*:\s*"(approve|block)"/.test(result.stdout), show(result, command));
      }
    }
  });
});
