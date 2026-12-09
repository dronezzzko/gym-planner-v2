/**
 * A stand-in for `claude -p` in the tests of the persona driver (test/personas/skill-driver.test.mjs), so the driver
 * runs in `npm test` without Claude. It refuses a call that lacks a flag DESIGN.md 13.5 names or an
 * `--append-system-prompt` that gives today's date (the driver's `todayPrompt`), keeps its sessions in the working
 * folder (`--session-id` must be new, `--resume` must name one it started), and answers each prompt as the
 * scenario file in `FAKE_CLAUDE_SCENARIO` says: `{"answers": {"<prompt>": {"result": "...", "actions": [...]}}}`.
 * Actions run in order:
 *
 * - `{"write": "<path in the working folder>", "content": <text or JSON>}`: a file change, as a tool or the engine
 *   would make it;
 * - `{"tool": "Bash", "input": {"command": "..."}, "then": [...]}`: a tool call that needs approval: the permission
 *   prompt tool of `--permission-prompt-tool` is asked over MCP (the server `--mcp-config` names, spoken to as Claude
 *   Code does), and `then` runs only on "allow"; a denial lands in the result's `permission_denials`. `{cwd}` in an
 *   input string becomes the working folder. With `CLAUDE_CONFIG_DIR` set (and no `"sessionLog": false` at the
 *   scenario's top level), the call is also written to a session log
 *   in `$CLAUDE_CONFIG_DIR/projects/<working folder, each other character a hyphen>/<session id>.jsonl` the way
 *   Claude Code writes its own: the tool use, a PreToolUse hook attachment when the action's `sessionLog.hook` gives
 *   one (`{"permissionDecision": "ask", "permissionDecisionReason": "..."}`), and the tool result carrying the
 *   action's `sessionLog.permissionDecision` (for example `{"decision": "accept", "ruleSource": "projectSettings"}`);
 * - `{"request": "POST /v1/routine_folders", "body": {...}}`: a request to `HEVY_BASE_URL` with the key the engine
 *   would load (`HEVY_API_KEY`, else the state folder's `.secrets/hevy.env`);
 * - `{"exec": "node engine/cli.mjs connect"}`: a command run in the working folder with the environment the driver
 *   gave, as Claude's Bash tool runs an allowed engine command; its stdout is added to the answer;
 * - `{"leakKey": true}`: the key is added to the answer (a test of the driver's key check).
 *
 * `total_cost_usd` is 0.01 per call so far in the session, a running total as Claude Code reports it on `--resume`.
 * `--help` lists a few subcommands, so the driver's check of replies against them can be tested.
 *
 * Each call is appended to `FAKE_CLAUDE_LOG` (JSON lines: the flags, the prompt, the appended system prompt, the
 * working folder and the environment the driver gave, never the key's value). Test-only; it reaches nothing but the
 * loopback fake.
 */

import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';

const VERSION = '0.0.0 (fake claude of the persona driver tests)';
const VALUE_FLAGS = new Set([
  '-p', '--session-id', '--resume', '--output-format', '--permission-mode', '--permission-prompts',
  '--permission-prompt-tool', '--mcp-config', '--setting-sources', '--append-system-prompt',
]);
const TODAY_PROMPT = /^Today's date is \d{4}-\d{2}-\d{2}\. /;
const LIST_FLAGS = new Set(['--allowedTools', '--disallowedTools']);
const SWITCHES = new Set(['--strict-mcp-config']);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const REQUIRED = Object.freeze({
  '--output-format': 'json',
  '--permission-mode': 'manual',
  '--permission-prompts': 'host',
  '--setting-sources': 'project',
});

function parse(argv) {
  const flags = {};
  const problems = [];
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (VALUE_FLAGS.has(flag)) {
      if (argv[i + 1] === undefined) problems.push(`${flag} has no value`);
      flags[flag] = argv[i + 1];
      i += 1;
    } else if (LIST_FLAGS.has(flag)) {
      const items = [];
      while (argv[i + 1] !== undefined && !argv[i + 1].startsWith('--')) items.push(argv[(i += 1)]);
      flags[flag] = items;
    } else if (SWITCHES.has(flag)) {
      flags[flag] = true;
    } else {
      problems.push(`unexpected argument ${JSON.stringify(flag)}`);
    }
  }
  return { flags, problems };
}

function flagProblems(flags) {
  const problems = [];
  if (typeof flags['-p'] !== 'string' || flags['-p'] === '') problems.push('no prompt after -p');
  const id = flags['--session-id'] ?? flags['--resume'];
  if ((flags['--session-id'] === undefined) === (flags['--resume'] === undefined)) problems.push('exactly one of --session-id and --resume');
  else if (!UUID.test(id)) problems.push(`session id ${id} is not a UUID`);
  for (const [flag, value] of Object.entries(REQUIRED)) if (flags[flag] !== value) problems.push(`${flag} must be ${value}`);
  if (!/^mcp__[a-z0-9_-]+__[a-z0-9_-]+$/i.test(flags['--permission-prompt-tool'] ?? '')) problems.push('--permission-prompt-tool must name an MCP tool');
  if (!flags['--mcp-config'] || !fs.existsSync(flags['--mcp-config'])) problems.push('--mcp-config must name a file');
  if (!TODAY_PROMPT.test(flags['--append-system-prompt'] ?? '')) problems.push('--append-system-prompt must give today\'s date');
  if (flags['--strict-mcp-config'] !== true) problems.push('--strict-mcp-config is missing');
  if (!(flags['--disallowedTools'] ?? []).includes('AskUserQuestion')) problems.push('--disallowedTools must hold AskUserQuestion');
  const allowed = flags['--allowedTools'] ?? [];
  for (const rule of ['Bash(node engine/cli.mjs doctor *)', 'PowerShell(node engine/cli.mjs doctor *)', 'Edit(./plans/_inbox/*.json)', 'Edit(./.tmp/key-inbox.txt)']) {
    if (!allowed.includes(rule)) problems.push(`--allowedTools lacks ${rule}`);
  }
  if (allowed.some((rule) => /\bapply\b/.test(rule))) problems.push('--allowedTools must not pre-approve apply');
  return problems;
}

function engineKey() {
  if (process.env.HEVY_API_KEY) return process.env.HEVY_API_KEY;
  const file = path.join(process.env.GYM_PLANNER_STATE_DIR ?? '', '.secrets', 'hevy.env');
  if (!fs.existsSync(file)) return null;
  return /^HEVY_API_KEY=(.*)$/m.exec(fs.readFileSync(file, 'utf8'))?.[1]?.trim() ?? null;
}

function withCwd(value) {
  if (typeof value === 'string') return value.split('{cwd}').join(process.cwd());
  if (Array.isArray(value)) return value.map(withCwd);
  if (value !== null && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, withCwd(v)]));
  return value;
}

/** An MCP client for the prompt tool, speaking newline-delimited JSON-RPC over stdio. */
async function promptTool(configFile, toolName) {
  const [, server, tool] = /^mcp__(.+)__([^_].*)$/.exec(toolName);
  const spec = JSON.parse(fs.readFileSync(configFile, 'utf8')).mcpServers?.[server];
  if (!spec) throw new Error(`--mcp-config has no server ${server}`);
  const child = spawn(spec.command, spec.args ?? [], { stdio: ['pipe', 'pipe', 'inherit'], env: { ...process.env, ...(spec.env ?? {}) } });
  const pending = new Map();
  let nextId = 1;
  readline.createInterface({ input: child.stdout }).on('line', (line) => {
    const message = JSON.parse(line);
    pending.get(message.id)?.(message);
    pending.delete(message.id);
  });
  const request = (method, params) => new Promise((resolve) => {
    const id = nextId;
    nextId += 1;
    pending.set(id, resolve);
    child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
  });
  await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'fake-claude', version: '0' } });
  child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
  const listed = await request('tools/list', {});
  if (!listed.result?.tools?.some((t) => t.name === tool)) throw new Error(`MCP tool ${toolName} (passed via --permission-prompt-tool) not found`);
  return {
    async ask(toolUse) {
      const answer = await request('tools/call', { name: tool, arguments: { tool_name: toolUse.name, input: toolUse.input, tool_use_id: toolUse.id } });
      const content = answer.result?.content;
      if (!Array.isArray(content) || content.length !== 1 || content[0].type !== 'text' || answer.result.structuredContent !== undefined) {
        return { behavior: 'deny', message: 'Permission prompt tool returned an invalid result.' };
      }
      return JSON.parse(content[0].text);
    },
    async close() {
      child.stdin.end();
      if (child.exitCode === null) await once(child, 'close');
    },
  };
}

/** Claude Code's session log of this session, when `CLAUDE_CONFIG_DIR` names a folder for it; else null. */
function sessionLogFile(sessionId) {
  const config = process.env.CLAUDE_CONFIG_DIR;
  if (!config) return null;
  const dir = path.join(config, 'projects', process.cwd().replace(/[^a-zA-Z0-9]/g, '-'));
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, `${sessionId}.jsonl`);
}

function logSession(ctx, entry) {
  if (ctx.sessionLog) fs.appendFileSync(ctx.sessionLog, `${JSON.stringify({ ...entry, sessionId: ctx.sessionId })}\n`, 'utf8');
}

async function runActions(actions, ctx) {
  for (const action of actions ?? []) {
    if (action.write !== undefined) {
      const file = path.join(process.cwd(), action.write);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, typeof action.content === 'string' ? action.content : `${JSON.stringify(action.content ?? {}, null, 2)}\n`, 'utf8');
    } else if (action.tool !== undefined) {
      ctx.tool ??= await promptTool(ctx.flags['--mcp-config'], ctx.flags['--permission-prompt-tool']);
      const toolUse = { id: `toolu_${ctx.call}_${String((ctx.uses += 1)).padStart(4, '0')}`, name: action.tool, input: withCwd(action.input ?? {}) };
      const logged = action.sessionLog ?? {};
      logSession(ctx, { type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', ...toolUse }] } });
      if (logged.hook) {
        const stdout = JSON.stringify({ hookSpecificOutput: { hookEventName: 'PreToolUse', ...logged.hook } });
        logSession(ctx, { type: 'attachment', attachment: { type: 'hook_success', hookName: `PreToolUse:${toolUse.name}`, hookEvent: 'PreToolUse', toolUseID: toolUse.id, stdout } });
      }
      const answer = await ctx.tool.ask(toolUse);
      logSession(ctx, {
        type: 'user', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUse.id, content: answer.behavior }] },
        ...(logged.permissionDecision ? { permissionDecision: logged.permissionDecision } : {}),
      });
      if (answer.behavior === 'allow') await runActions(action.then, ctx);
      else ctx.denials.push({ tool_name: toolUse.name, tool_use_id: toolUse.id, tool_input: toolUse.input });
    } else if (action.request !== undefined) {
      const [method, route] = action.request.split(' ');
      const key = engineKey();
      await fetch(new URL(route, process.env.HEVY_BASE_URL), {
        method,
        headers: { 'content-type': 'application/json', ...(key ? { 'api-key': key } : {}) },
        body: action.body === undefined ? undefined : JSON.stringify(action.body),
      }).then((response) => response.arrayBuffer());
    } else if (action.exec !== undefined) {
      const [program, ...args] = action.exec.split(' ');
      const run = spawnSync(program === 'node' ? process.execPath : program, args, { cwd: process.cwd(), env: process.env, encoding: 'utf8' });
      ctx.extra.push(`${action.exec} -> exit ${run.status}: ${run.stdout.trim()}`);
    } else if (action.leakKey) {
      ctx.extra.push(`Your key is ${engineKey()}.`);
    }
  }
}

const HELP = `Usage: claude [options] [command] [prompt]

Options:
  -p, --print                           Print response and exit

Commands:
  doctor                                Check the health of your installation
  plugin|plugins                        Manage plugins
  stop|kill <id>                        Stop a background session
`;

async function main(argv) {
  if (argv.includes('--version')) {
    process.stdout.write(`${VERSION}\n`);
    return 0;
  }
  if (argv.includes('--help')) {
    process.stdout.write(HELP);
    return 0;
  }
  const { flags, problems } = parse(argv);
  problems.push(...flagProblems(flags));
  const sessionId = flags['--session-id'] ?? flags['--resume'];
  const sessions = path.join(process.cwd(), '.tmp', 'fake-claude');
  const marker = path.join(sessions, `${sessionId}.session`);
  if (flags['--session-id'] && fs.existsSync(marker)) problems.push(`session ${sessionId} already exists`);
  if (flags['--resume'] && !fs.existsSync(marker)) problems.push(`No conversation found with session ID: ${sessionId}`);
  if (process.env.FAKE_CLAUDE_LOG) {
    const entry = {
      prompt: flags['-p'] ?? null, sessionId: flags['--session-id'] ?? null, resume: flags['--resume'] ?? null, cwd: process.cwd(),
      appendSystemPrompt: flags['--append-system-prompt'] ?? null,
      problems,
      env: {
        GYM_PLANNER_STATE_DIR: process.env.GYM_PLANNER_STATE_DIR ?? null,
        HEVY_BASE_URL: process.env.HEVY_BASE_URL ?? null,
        GYM_PLANNER_NOW: process.env.GYM_PLANNER_NOW ?? null,
        HEVY_API_KEY: process.env.HEVY_API_KEY === undefined ? 'absent' : 'present',
        TZ: process.env.TZ ?? null,
        CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR: process.env.CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR ?? null,
      },
      allowedTools: flags['--allowedTools'] ?? [],
    };
    fs.appendFileSync(process.env.FAKE_CLAUDE_LOG, `${JSON.stringify(entry)}\n`, 'utf8');
  }
  if (problems.length > 0) {
    process.stderr.write(`fake claude: ${problems.join('; ')}\n`);
    return 1;
  }
  fs.mkdirSync(sessions, { recursive: true });
  const callsInSession = (flags['--resume'] ? Number(fs.readFileSync(marker, 'utf8')) : 0) + 1;
  fs.writeFileSync(marker, String(callsInSession), 'utf8');
  const scenario = JSON.parse(fs.readFileSync(process.env.FAKE_CLAUDE_SCENARIO, 'utf8'));
  const answer = scenario.answers?.[flags['-p']] ?? { result: `(the scenario has no answer to ${JSON.stringify(flags['-p'])})` };
  const sessionLog = scenario.sessionLog === false ? null : sessionLogFile(sessionId);
  const ctx = { flags, call: callsInSession, sessionId, sessionLog, uses: 0, denials: [], extra: [], tool: null };
  try {
    await runActions(answer.actions, ctx);
  } finally {
    await ctx.tool?.close();
  }
  const result = [answer.result, ...ctx.extra].join('\n');
  process.stdout.write(`${JSON.stringify({
    type: 'result', subtype: 'success', is_error: false, duration_ms: 1, num_turns: 1, result, session_id: sessionId,
    total_cost_usd: callsInSession / 100, permission_denials: ctx.denials,
  })}\n`);
  return 0;
}

main(process.argv.slice(2)).then(
  (code) => {
    process.exitCode = code;
  },
  (error) => {
    process.stderr.write(`fake claude: ${error?.stack ?? error}\n`);
    process.exitCode = 1;
  },
);
