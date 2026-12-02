/**
 * The permission host of the Stage 6 persona skill runs (docs/DESIGN.md 13.5): a stdio MCP server whose one tool
 * `claude -p --permission-prompt-tool mcp__personas__approve` asks about every tool call that needs approval. It
 * stands in for the person at Claude Code's permission prompt and approves exactly two things:
 *
 * - `node engine/cli.mjs apply --plan <id> --run <run> --token <token>` without `--confirm`: a dry run, which sends
 *   nothing to Hevy;
 * - the same command with `--confirm`, only while the driver's current turn (`--turn`, written before each `claude -p`
 *   call) is the persona's scripted explicit confirmation of the preview shown in the turn before, and only for a run
 *   folder a preview wrote (`plans/<id>/runs/<run>/preview.json` in `--state`).
 *
 * It denies every other request, `apply --discard` included, and appends each request with its answer to `--log`
 * (JSON lines), with the names of any other arguments Claude Code sent and the text of the string ones
 * (`requestContext`), so the record shows what reason, if any, came with the prompt. Synthetic and test-only; it never contacts Hevy and imports no engine module.
 *
 *   node test/personas/driver/approve-server.mjs --turn <turn.json> --log <permissions.jsonl> --state <state folder>
 */

import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { fileURLToPath } from 'node:url';

export const SERVER_NAME = 'personas';
export const TOOL_NAME = 'approve';
export const PROMPT_TOOL = `mcp__${SERVER_NAME}__${TOOL_NAME}`;

const SERVER_VERSION = '1.0.0';
const DEFAULT_PROTOCOL_VERSION = '2025-06-18';
const SHELL_TOOLS = new Set(['Bash', 'PowerShell']);
const APPLY_FORM = ['node', 'engine/cli.mjs', 'apply'];
const PRINTABLE_ASCII = /^[ -~]+$/;
const FLAG_WORD = /^--([a-z]+)$/;
const VALUE_FLAGS = Object.freeze({
  plan: /^[a-z0-9][a-z0-9-]{0,39}$/,
  run: /^run-[0-9]{4,}$/,
  token: /^[0-9a-f]{16}$/,
});
const SWITCH_FLAGS = new Set(['confirm', 'discard']);
const USER_DENIED = 'The user denied this request.';

const TOOL_DEFINITION = Object.freeze({
  name: TOOL_NAME,
  description: 'Answers a Claude Code permission prompt for a scripted persona run.',
  inputSchema: {
    type: 'object',
    properties: {
      tool_name: { type: 'string' },
      input: { type: 'object' },
      tool_use_id: { type: 'string' },
    },
    required: ['tool_name'],
    additionalProperties: true,
  },
});

/**
 * The engine's `apply` command in its exact D-001 form (DESIGN.md 5.2: `--plan`, `--run` and `--token` once each, in
 * any order, plus `--confirm` or `--discard`), or null for anything else: other spellings, quotes, chained or
 * substituted commands, line breaks, unknown or repeated flags.
 * @param {unknown} command
 * @returns {{plan: string, run: string, token: string, confirm: boolean, discard: boolean} | null}
 */
export function parseApplyCommand(command) {
  if (typeof command !== 'string' || !PRINTABLE_ASCII.test(command)) return null;
  const words = command.trim().split(/ +/);
  if (APPLY_FORM.some((word, i) => words[i] !== word)) return null;
  const flags = {};
  for (let i = APPLY_FORM.length; i < words.length; i += 1) {
    const name = FLAG_WORD.exec(words[i])?.[1];
    if (name === undefined || Object.hasOwn(flags, name)) return null;
    if (SWITCH_FLAGS.has(name)) {
      flags[name] = true;
      continue;
    }
    const pattern = VALUE_FLAGS[name];
    const value = words[i + 1];
    if (pattern === undefined || value === undefined || !pattern.test(value)) return null;
    flags[name] = value;
    i += 1;
  }
  if (!flags.plan || !flags.run || !flags.token || (flags.confirm && flags.discard)) return null;
  return { plan: flags.plan, run: flags.run, token: flags.token, confirm: flags.confirm === true, discard: flags.discard === true };
}

/**
 * The answer to one permission request.
 * @param {{toolName: unknown, input: any}} request
 * @param {{confirm?: boolean, reply?: string} | null} turn the driver's current turn, null when it cannot be read
 * @param {{runExists: (planId: string, runId: string) => boolean}} facts
 * @returns {{behavior: 'allow' | 'deny', reason: string}}
 */
export function decide({ toolName, input }, turn, { runExists }) {
  if (!SHELL_TOOLS.has(toolName)) {
    return { behavior: 'deny', reason: `${String(toolName)} is not an engine apply command` };
  }
  const apply = parseApplyCommand(input?.command);
  if (apply === null) return { behavior: 'deny', reason: 'not an engine apply command in its D-001 form' };
  if (apply.discard) return { behavior: 'deny', reason: 'apply --discard is not approved in a persona run' };
  if (!apply.confirm) return { behavior: 'allow', reason: 'apply without --confirm is a dry run that sends nothing to Hevy' };
  if (turn?.confirm !== true) {
    return { behavior: 'deny', reason: "this turn's scripted reply is not the persona's explicit confirmation" };
  }
  if (!runExists(apply.plan, apply.run)) {
    return { behavior: 'deny', reason: `no preview wrote plans/${apply.plan}/runs/${apply.run}/preview.json` };
  }
  return { behavior: 'allow', reason: `the persona confirmed with "${turn.reply}" after the preview of the turn before` };
}

/** What Claude Code gets back: one text block holding the allow or deny object, and no structured content. */
export function promptToolResult(answer, input) {
  const body = answer.behavior === 'allow'
    ? { behavior: 'allow', updatedInput: input }
    : { behavior: 'deny', message: USER_DENIED };
  return { content: [{ type: 'text', text: JSON.stringify(body) }] };
}

function readTurn(file) {
  try {
    const turn = JSON.parse(fs.readFileSync(file, 'utf8'));
    return turn !== null && typeof turn === 'object' ? turn : null;
  } catch {
    return null;
  }
}

const KNOWN_ARGUMENTS = new Set(['tool_name', 'input', 'tool_input', 'tool_use_id']);
const CONTEXT_TEXT_LIMIT = 500;

/**
 * What else Claude Code sent with a request besides the tool and its input: the names of the other arguments, and the
 * text of those that are strings (cut to 500 characters), such as a reason an ask rule or a hook gave, so the record
 * can show which layer asked. Objects and lists are named, never copied.
 * @param {Record<string, unknown> | null | undefined} args
 */
export function requestContext(args) {
  const names = Object.keys(args ?? {}).filter((name) => !KNOWN_ARGUMENTS.has(name)).sort();
  if (names.length === 0) return {};
  const text = {};
  for (const name of names) if (typeof args[name] === 'string') text[name] = args[name].slice(0, CONTEXT_TEXT_LIMIT);
  return { otherArguments: names, ...(Object.keys(text).length > 0 ? { argumentText: text } : {}) };
}

function inputSummary(toolName, input) {
  if (SHELL_TOOLS.has(toolName) && typeof input?.command === 'string') return { command: input.command };
  if (input === null || typeof input !== 'object') return {};
  const summary = { keys: Object.keys(input).sort() };
  if (typeof input.file_path === 'string') summary.file_path = input.file_path;
  return summary;
}

/**
 * Handles one JSON-RPC message of the MCP stdio transport; returns the response, or null for a notification.
 * @param {any} message
 * @param {{turnFile: string, logFile: string, stateDir: string, now?: () => string}} ctx
 */
export function handleMessage(message, ctx) {
  const id = message?.id;
  const isRequest = id !== undefined && id !== null;
  const reply = (result) => ({ jsonrpc: '2.0', id, result });
  const error = (code, text) => ({ jsonrpc: '2.0', id: isRequest ? id : null, error: { code, message: text } });
  if (message === null || typeof message !== 'object' || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
    return error(-32600, 'Invalid request');
  }
  switch (message.method) {
    case 'initialize':
      return reply({
        protocolVersion: typeof message.params?.protocolVersion === 'string' ? message.params.protocolVersion : DEFAULT_PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: { name: SERVER_NAME, version: SERVER_VERSION },
      });
    case 'ping':
      return isRequest ? reply({}) : null;
    case 'tools/list':
      return reply({ tools: [TOOL_DEFINITION] });
    case 'tools/call':
      return reply(callApprove(message.params, ctx));
    default:
      return isRequest ? error(-32601, `Method not found: ${message.method}`) : null;
  }
}

function callApprove(params, ctx) {
  if (params?.name !== TOOL_NAME) {
    return { content: [{ type: 'text', text: `Unknown tool: ${String(params?.name)}` }], isError: true };
  }
  const args = params.arguments ?? {};
  const toolName = args.tool_name;
  const input = args.input ?? args.tool_input ?? null;
  const turn = readTurn(ctx.turnFile);
  const runExists = (planId, runId) => fs.existsSync(path.join(ctx.stateDir, 'plans', planId, 'runs', runId, 'preview.json'));
  const answer = decide({ toolName, input }, turn, { runExists });
  const entry = {
    at: (ctx.now ?? (() => new Date().toISOString()))(),
    persona: turn?.persona ?? null,
    session: turn?.session ?? null,
    turn: turn?.turn ?? null,
    confirmTurn: turn?.confirm === true,
    tool: typeof toolName === 'string' ? toolName : null,
    ...inputSummary(toolName, input),
    ...requestContext(args),
    decision: answer.behavior,
    reason: answer.reason,
  };
  try {
    fs.appendFileSync(ctx.logFile, `${JSON.stringify(entry)}\n`, 'utf8');
  } catch (problem) {
    process.stderr.write(`approve-server.mjs: cannot log to ${ctx.logFile} (${problem.message}); denied\n`);
    return promptToolResult({ behavior: 'deny', reason: 'the request could not be logged' }, input);
  }
  return promptToolResult(answer, input);
}

function parseServerArgs(argv) {
  const out = {};
  const names = { '--turn': 'turnFile', '--log': 'logFile', '--state': 'stateDir' };
  for (let i = 0; i < argv.length; i += 2) {
    const key = names[argv[i]];
    if (key === undefined || argv[i + 1] === undefined) throw new Error(`usage: approve-server.mjs --turn F --log F --state D (got ${argv[i]})`);
    out[key] = path.resolve(argv[i + 1]);
  }
  for (const key of Object.values(names)) if (!out[key]) throw new Error(`approve-server.mjs: ${key} is required`);
  return out;
}

function serve(ctx) {
  const lines = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  lines.on('line', (line) => {
    if (line.trim() === '') return;
    let response;
    try {
      response = handleMessage(JSON.parse(line), ctx);
    } catch (problem) {
      response = problem instanceof SyntaxError
        ? { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }
        : { jsonrpc: '2.0', id: null, error: { code: -32603, message: String(problem?.message ?? problem) } };
    }
    if (response !== null) process.stdout.write(`${JSON.stringify(response)}\n`);
  });
}

function startedAsScript() {
  if (!process.argv[1]) return false;
  try {
    return fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (startedAsScript()) {
  try {
    serve(parseServerArgs(process.argv.slice(2)));
  } catch (problem) {
    process.stderr.write(`${problem.message}\n`);
    process.exit(2);
  }
}
