import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * The write gate (DESIGN.md 4.17, 11.9): a Claude Code PreToolUse hook for the Bash and PowerShell tools, run in exec
 * form (`node ${CLAUDE_PROJECT_DIR}/engine/guard/write-gate-hook.mjs`). It reads the hook's JSON on stdin and answers
 * "ask" for every command that runs JavaScript at all (a JavaScript runtime or package runner named anywhere in it, or
 * a JavaScript file), or that mentions the engine or `.secrets`, unless the whole command, normalised, is one of the
 * silent forms: a read-only engine subcommand in its D-001 form (`key-store` only bare) or a documented test command
 * of 13.4. A silent command gets no output, so it still meets the normal permission rules: silence is not approval.
 * The hook never answers "allow" or "deny", reads no file (its lists are fixed here; test/skills/settings.test.mjs
 * compares them with the allow rules and package.json), makes no network call and imports nothing from the engine.
 * It answers "ask" on any error of its own and on malformed input (fail closed), and always exits 0, since another
 * exit code would let the command through.
 */

const FLAG_VALUE = '[A-Za-z0-9._:/-]{1,128}';
const RUNTIME_WORD = /(?:^|[^a-z0-9_])(?:node|nodejs|npm|npx|pnpm|pnpx|yarn|yarnpkg|bun|bunx|deno|corepack)(?![a-z0-9_])/i;
const SCRIPT_FILE = /\.(?:mjs|cjs|js|mts|cts|ts)(?![a-z0-9_])/i;
const ENGINE_MENTION = /engine[/\\]|cli\.mjs|main\.mjs/i;
const SECRETS_MENTION = /\.secrets/i;
const APPLY_MENTION = /(?:^|[^a-z0-9_-])apply(?![a-z0-9_-])/i;
const KEY_STORE_MENTION = /key-store/i;
const CONTROL_CHARACTERS = /[\u0000-\u0008\u000a-\u001f\u007f]/;
const QUOTES = /["']/g;
const ESCAPE_CHARACTERS = /["'`\\^]/g;
const WHITESPACE = /\s+/g;
const CALL_OPERATOR = /^&\s*/;

/** The subcommands of DESIGN.md 11.9 that have allow rules, matched in their D-001 form with any flags. */
export const READ_ONLY_SUBCOMMANDS = Object.freeze([
  'doctor',
  'key-file',
  'connect',
  'catalog-sync',
  'history-sync',
  'history-summary',
  'taxonomy-terms',
  'exercise-search',
  'plan-new',
  'plan-generate',
  'plan-evaluate',
  'shortlist',
  'phrases',
  'plan-preview',
  'plans-list',
  'plan-show',
  'versions',
  'recalc-sync',
  'recalc-preview',
  'rollback-preview',
  'export',
  'db-validate',
]);

/** Allowed only with no flag at all, so `key-store --replace` asks (it overwrites a secret). */
export const BARE_ONLY_SUBCOMMANDS = Object.freeze(['key-store']);

/** The scripts of package.json (DESIGN.md 13.4): `npm run <name>` is silent for each, `npm test` too. */
export const PACKAGE_SCRIPTS = Object.freeze({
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

const NODE_TEST_PREFIX = 'node --test ';

/**
 * Every documented test command, in normalised form (quotes removed): the `node --test` forms of the scripts, `npm
 * test` and `npm run <script>`. The scripts' engine forms are covered by the subcommand rule; the persona driver's
 * plain `node` form is not a test command and asks.
 */
export const TEST_COMMANDS = Object.freeze([
  ...Object.values(PACKAGE_SCRIPTS)
    .map((command) => normalizeCommand(command))
    .filter((command) => command.startsWith(NODE_TEST_PREFIX)),
  'npm test',
  ...Object.keys(PACKAGE_SCRIPTS).map((name) => `npm run ${name}`),
]);

const ENGINE_FORM = new RegExp(
  `^node engine/cli\\.mjs (?:${READ_ONLY_SUBCOMMANDS.map(escapeRegExp).join('|')})(?: --[a-z-]+(?: ${FLAG_VALUE})?)*$`,
);
const BARE_FORMS = new Set(BARE_ONLY_SUBCOMMANDS.map((sub) => `node engine/cli.mjs ${sub}`));
const SILENT_COMMANDS = new Set(TEST_COMMANDS);

const REASONS = Object.freeze({
  apply:
    'This command can save changes to your Hevy account (apply). Approve it only after you said "Save to Hevy" or ' +
    '"Apply changes" for the preview just shown: nothing created in Hevy can be deleted through its API.',
  keyStore: 'This command replaces the Hevy API key stored in .secrets/hevy.env, so it needs your approval.',
  secrets: 'This command touches the secrets folder (.secrets), so it needs your approval.',
  javascript:
    "This command runs JavaScript or uses the planner's engine outside its read-only forms, so the planner's write " +
    'gate asks for your approval.',
  unreadable: "The planner's write gate could not read this command, so it asks for your approval to be safe.",
});

/**
 * The command as the silent forms are compared: quotes removed, `\` read as `/`, whitespace collapsed and trimmed,
 * and a leading PowerShell `&` call operator removed.
 * @param {string} command
 * @returns {string}
 */
export function normalizeCommand(command) {
  return String(command).replace(QUOTES, '').replace(/\\/g, '/').replace(WHITESPACE, ' ').trim().replace(CALL_OPERATOR, '');
}

/**
 * Whether the whole command is a silent form. A command holding a line break or another control character is never
 * one, since collapsing it would join two commands into what looks like one.
 * @param {string} command the raw command text
 * @returns {boolean}
 */
export function isSilentForm(command) {
  if (typeof command !== 'string' || CONTROL_CHARACTERS.test(command)) return false;
  const normalized = normalizeCommand(command);
  return ENGINE_FORM.test(normalized) || BARE_FORMS.has(normalized) || SILENT_COMMANDS.has(normalized);
}

/**
 * The gate's answer for one command: "ask" with a reason, or null (no output) for a silent form or a command that
 * neither runs JavaScript nor mentions the engine or `.secrets`. Each check also runs on the command with quotes,
 * backticks, backslashes and carets removed, so `n"o"de`, `n\ode`, PowerShell's ``n`ode`` and cmd's `n^ode` still ask.
 * @param {string} command
 * @returns {{decision: 'ask', reason: string} | null}
 */
export function gateCommand(command) {
  if (typeof command !== 'string') return { decision: 'ask', reason: REASONS.unreadable };
  if (isSilentForm(command)) return null;
  const variants = [command, command.replace(ESCAPE_CHARACTERS, ''), normalizeCommand(command)];
  const hit = (pattern) => variants.some((text) => pattern.test(text));
  const engine = hit(ENGINE_MENTION);
  if (engine && hit(APPLY_MENTION)) return { decision: 'ask', reason: REASONS.apply };
  if (engine && hit(KEY_STORE_MENTION)) return { decision: 'ask', reason: REASONS.keyStore };
  if (hit(SECRETS_MENTION)) return { decision: 'ask', reason: REASONS.secrets };
  if (engine || hit(RUNTIME_WORD) || hit(SCRIPT_FILE)) return { decision: 'ask', reason: REASONS.javascript };
  return null;
}

/**
 * The hook's stdout for its stdin text: the PreToolUse "ask" document, or an empty string for silence. Input that is
 * not a JSON object with a string `tool_input.command` asks.
 * @param {string} stdinText
 * @returns {string}
 */
export function hookOutput(stdinText) {
  try {
    const input = JSON.parse(String(stdinText));
    const command = input !== null && typeof input === 'object' ? input.tool_input?.command : undefined;
    const answer = gateCommand(command);
    return answer === null ? '' : askDocument(answer.reason);
  } catch {
    return askDocument(REASONS.unreadable);
  }
}

/**
 * @param {string} reason
 * @returns {string} the PreToolUse "ask" answer, one JSON line
 */
export function askDocument(reason) {
  return `${JSON.stringify({
    hookSpecificOutput: { hookEventName: 'PreToolUse', permissionDecision: 'ask', permissionDecisionReason: reason },
  })}\n`;
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
  return Buffer.concat(chunks).toString('utf8');
}

// Run as the hook whenever this file is the entry script; imported (by a test), it only exports. The basename check
// keeps it fail closed should the path comparison miss (a symbolic link, a drive letter's case).
function isEntryScript() {
  const entry = process.argv[1];
  if (typeof entry !== 'string' || entry === '') return false;
  if (path.basename(entry) === path.basename(fileURLToPath(import.meta.url))) return true;
  try {
    return fs.realpathSync(entry) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isEntryScript()) {
  readStdin()
    .then((text) => hookOutput(text), () => askDocument(REASONS.unreadable))
    .then(
      (out) => {
        if (out !== '') process.stdout.write(out);
      },
      () => process.stdout.write(askDocument(REASONS.unreadable)),
    )
    .finally(() => {
      process.exitCode = 0;
    });
}
