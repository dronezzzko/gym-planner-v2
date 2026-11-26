// Permission settings lint (package S5-05; DESIGN.md 4.17, 5.2 "Rule" column, 11.9, 13.4; D-001, D-013;
// PLATFORM-FACTS CC-PM-1, CC-WIN-1).
//
// Two parts:
// - The write-gate hook's fixed lists (engine/guard/write-gate-hook.mjs) against DESIGN 5.2 and package.json. These
//   run now.
// - The committed `.claude/settings.json` (S5-03, installed by the lead). While it is missing, one test fails and the
//   rule checks are skipped with that reason; the suite as a whole fails until it is installed.
//
// Rules are matched as Claude Code documents them (permissions.md, "Wildcard patterns"): `*` matches any text, a
// trailing ` *` (or `:*`) that is the rule's only wildcard also matches the bare command, Bash rules are
// case-sensitive and PowerShell rules case-insensitive, and an ask rule wins over an allow rule. Commands are sampled
// from every `node engine/cli.mjs ...` code span or fenced line of the skills and shared docs, with placeholders
// filled in, plus each subcommand's bare form.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const REPO_ROOT = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
const SETTINGS_FILE = path.join(REPO_ROOT, '.claude', 'settings.json');
const DESIGN_FILE = path.join(REPO_ROOT, 'docs', 'DESIGN.md');
const PACKAGE_FILE = path.join(REPO_ROOT, 'package.json');
const HOOK_FILE = path.join(REPO_ROOT, 'engine', 'guard', 'write-gate-hook.mjs');
const SKILLS_ROOT = path.join(REPO_ROOT, '.claude', 'skills');
const DOCS_SKILLS = path.join(REPO_ROOT, 'docs', 'skills');
const TOOLS = ['Bash', 'PowerShell'];
const ENGINE_PREFIX = 'node engine/cli.mjs ';
const HOOK_ARG = '${CLAUDE_PROJECT_DIR}/engine/guard/write-gate-hook.mjs';
const EDIT_ALLOW = ['Edit(./plans/_inbox/*.json)', 'Edit(./.tmp/key-inbox.txt)'];
const SECRET_DENY = ['Read(./.secrets/**)', 'Edit(./.secrets/**)'];
const FILE_TOOLS = /^(?:Edit|Write|MultiEdit|NotebookEdit)\(/;
const APPLY_FLAGS = '--plan my-plan --run run-0001 --token 0123456789abcdef';
const SAMPLE_VALUES = {
  plan: 'my-plan',
  run: 'run-0001',
  token: '0123456789abcdef',
  slot: 'A1',
  to: '2',
  version: '2',
  lang: 'de',
  q: 'bench',
  track: 'tr-1',
};
const NOT_ALLOWED_PROBES = [
  'node -e process.exit(0)',
  'node plans/_inbox/script.mjs',
  'node engine/main.mjs doctor',
  'node --import ./x.mjs engine/cli.mjs doctor',
  'npm install',
  'npx some-package',
];

function readText(file) {
  return fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function listMarkdown(dir) {
  if (!fs.existsSync(dir)) return [];
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...listMarkdown(full));
    else if (entry.name.endsWith('.md')) out.push(full);
  }
  return out.sort();
}

function designRules() {
  const text = fs.existsSync(DESIGN_FILE) ? readText(DESIGN_FILE) : '';
  const start = text.indexOf('### 5.2 Subcommands');
  const end = text.indexOf('### 5.3', start);
  const rules = new Map();
  for (const line of text.slice(start, end).split('\n')) {
    if (!line.startsWith('| `')) continue;
    const cells = line.split(/(?<!\\)\|/).map((cell) => cell.trim());
    const name = cells[1].replace(/`/g, '').split(/\s+/)[0];
    rules.set(name, (cells[5] ?? '').replace(/\*/g, '').trim());
  }
  return rules;
}

function engineCommandsIn(text) {
  const commands = [];
  const kept = [];
  let inFence = false;
  for (const line of text.split('\n')) {
    if (/^ {0,3}(?:```|~~~)/.test(line)) {
      inFence = !inFence;
      kept.push('');
      continue;
    }
    if (inFence) {
      if (line.trim().startsWith(ENGINE_PREFIX)) commands.push(line.trim());
      kept.push('');
      continue;
    }
    kept.push(line);
  }
  for (const match of kept.join('\n').matchAll(/`([^`]+)`/g)) {
    const span = match[1].replace(/\s+/g, ' ').trim();
    if (span.startsWith(ENGINE_PREFIX)) commands.push(span);
  }
  return commands;
}

function fillPlaceholders(command) {
  const tokens = command.replace(/\[[^\]]*\]/g, ' ').trim().split(/\s+/);
  return tokens
    .map((token, i) => {
      if (!/^<[^>]+>$/.test(token)) return token;
      const flag = tokens[i - 1]?.startsWith('--') ? tokens[i - 1].slice(2) : null;
      return SAMPLE_VALUES[flag] ?? 'a1';
    })
    .join(' ');
}

function skillCommandSamples() {
  const files = [...listMarkdown(SKILLS_ROOT), ...listMarkdown(DOCS_SKILLS)];
  const samples = new Set();
  for (const file of files) {
    for (const command of engineCommandsIn(readText(file))) {
      const sub = command.slice(ENGINE_PREFIX.length).split(/\s+/)[0];
      if (/^</.test(sub)) continue;
      samples.add(fillPlaceholders(command));
    }
  }
  return [...samples].sort();
}

function parseRule(rule) {
  const match = /^([A-Za-z]+)\((.*)\)$/s.exec(rule);
  return match ? { tool: match[1], pattern: match[2] } : { tool: rule, pattern: null };
}

function patternMatches(pattern, command, ignoreCase) {
  let text = pattern.endsWith(':*') ? `${pattern.slice(0, -2)} *` : pattern;
  const wildcards = (text.match(/\*/g) ?? []).length;
  let source;
  if (wildcards === 1 && text.endsWith(' *')) {
    source = `^${escapeRegExp(text.slice(0, -2))}(?: .*)?$`;
  } else {
    text = text.split('*').map(escapeRegExp).join('.*');
    source = `^${text}$`;
  }
  return new RegExp(source, ignoreCase ? 'is' : 's').test(command);
}

function ruleMatches(rule, tool, command) {
  const parsed = parseRule(rule);
  if (parsed.tool !== tool) return false;
  if (parsed.pattern === null || parsed.pattern === '*') return true;
  return patternMatches(parsed.pattern, command, tool === 'PowerShell');
}

function matching(list, tool, command) {
  return (list ?? []).filter((rule) => ruleMatches(rule, tool, command));
}

function decision(permissions, tool, command) {
  if (matching(permissions.deny, tool, command).length > 0) return 'deny';
  if (matching(permissions.ask, tool, command).length > 0) return 'ask';
  if (matching(permissions.allow, tool, command).length > 0) return 'allow';
  return 'none';
}

function engineAllowRules(allow) {
  const out = [];
  for (const rule of allow ?? []) {
    const { tool, pattern } = parseRule(rule);
    if (!TOOLS.includes(tool) || pattern === null || !/cli\.mjs/.test(pattern)) continue;
    const match = /^node engine\/cli\.mjs ([a-z][a-z-]*)( \*)?$/.exec(pattern);
    out.push({ rule, tool, pattern, sub: match?.[1] ?? null, bare: match ? !match[2] : null });
  }
  return out;
}

const DESIGN_RULES = designRules();
const ALLOWED_SUBCOMMANDS = [...DESIGN_RULES].filter(([, rule]) => /^allow\b/.test(rule)).map(([name]) => name);
const ASKED_SUBCOMMANDS = [...DESIGN_RULES].filter(([, rule]) => /^ask\b/.test(rule)).map(([name]) => name);
const BARE_ONLY = [...DESIGN_RULES].filter(([, rule]) => /bare form only/.test(rule)).map(([name]) => name);
const SCRIPTS = fs.existsSync(PACKAGE_FILE) ? (JSON.parse(readText(PACKAGE_FILE)).scripts ?? {}) : {};

let hook = null;
let hookError = null;
try {
  hook = await import(pathToFileURL(HOOK_FILE).href);
} catch (error) {
  hookError = error;
}

describe('the write-gate hook\'s fixed lists (DESIGN 4.17, 11.9, 13.4)', () => {
  test('DESIGN 5.2 marks apply as the only "ask" subcommand and key-store as bare form only', () => {
    assert.ok(DESIGN_RULES.size >= 20, `only ${DESIGN_RULES.size} subcommands parsed from DESIGN 5.2`);
    assert.deepEqual(ASKED_SUBCOMMANDS, ['apply']);
    assert.deepEqual(BARE_ONLY, ['key-store']);
  });

  test('the hook module loads', () => {
    assert.equal(hookError, null, `cannot import ${path.relative(REPO_ROOT, HOOK_FILE)}: ${hookError?.message}`);
  });

  test('its read-only and bare-only lists are exactly the DESIGN 5.2 "allow" subcommands', { skip: hookError ? 'hook not loadable' : false }, () => {
    const hookAll = [...hook.READ_ONLY_SUBCOMMANDS, ...hook.BARE_ONLY_SUBCOMMANDS].sort();
    assert.deepEqual(hookAll, [...ALLOWED_SUBCOMMANDS].sort());
    assert.deepEqual([...hook.BARE_ONLY_SUBCOMMANDS].sort(), [...BARE_ONLY].sort());
    for (const sub of ASKED_SUBCOMMANDS) assert.ok(!hookAll.includes(sub), `the hook treats ${sub} as read-only`);
  });

  test('its test-command list equals the scripts of package.json', { skip: hookError ? 'hook not loadable' : false }, () => {
    assert.deepEqual({ ...hook.PACKAGE_SCRIPTS }, SCRIPTS);
  });
});

const settingsExists = fs.existsSync(SETTINGS_FILE);
let settings = null;
let settingsError = null;
if (settingsExists) {
  try {
    settings = JSON.parse(readText(SETTINGS_FILE));
  } catch (error) {
    settingsError = error.message;
  }
}
const permissions = settings?.permissions ?? {};
const needsSettings = !settingsExists
  ? { skip: '.claude/settings.json is not installed yet (S5-03)' }
  : settingsError
    ? { skip: `.claude/settings.json does not parse: ${settingsError}` }
    : {};

describe('.claude/settings.json (DESIGN 11.9)', () => {
  test('exists and parses as a JSON object with allow, ask and deny lists', () => {
    assert.ok(settingsExists, '.claude/settings.json is missing: the committed permission rules of DESIGN 11.9 (S5-03)');
    assert.equal(settingsError, null, `.claude/settings.json: ${settingsError}`);
    for (const list of ['allow', 'ask', 'deny']) {
      assert.ok(Array.isArray(permissions[list]), `permissions.${list} is not a list`);
      for (const rule of permissions[list]) assert.equal(typeof rule, 'string', `permissions.${list} holds a non-string`);
    }
  });

  test('sets CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR to "1"', needsSettings, () => {
    assert.equal(settings.env?.CLAUDE_BASH_MAINTAIN_PROJECT_WORKING_DIR, '1');
  });

  test('every read-only subcommand the skills and shared docs run is allowed without a prompt, in Bash and PowerShell', needsSettings, () => {
    const samples = skillCommandSamples().filter((command) => {
      const sub = command.slice(ENGINE_PREFIX.length).split(/\s+/)[0];
      return ALLOWED_SUBCOMMANDS.includes(sub) && !(BARE_ONLY.includes(sub) && command !== `${ENGINE_PREFIX}${sub}`);
    });
    assert.ok(samples.length > 0, 'no read-only engine commands found in the skills');
    const problems = [];
    for (const command of samples) {
      for (const tool of TOOLS) {
        const got = decision(permissions, tool, command);
        if (got !== 'allow') problems.push(`${tool}: "${command}" -> ${got}`);
      }
    }
    assert.deepEqual(problems, []);
  });

  test('every DESIGN 5.2 "allow" subcommand has an allow pair; key-store only in its bare form', needsSettings, () => {
    const problems = [];
    for (const sub of ALLOWED_SUBCOMMANDS) {
      const bare = BARE_ONLY.includes(sub);
      const expected = bare ? `node engine/cli.mjs ${sub}` : `node engine/cli.mjs ${sub} *`;
      for (const tool of TOOLS) {
        if (!(permissions.allow ?? []).includes(`${tool}(${expected})`)) problems.push(`missing ${tool}(${expected})`);
        const sample = `${ENGINE_PREFIX}${sub}`;
        if (decision(permissions, tool, sample) !== 'allow') problems.push(`${tool}: "${sample}" is not allowed`);
      }
    }
    assert.deepEqual(problems, []);
  });

  test('apply is never allowed and always asks, in every spelling the rules cover (D-013)', needsSettings, () => {
    const forms = new Set([
      `node engine/cli.mjs apply ${APPLY_FLAGS}`,
      `node engine/cli.mjs apply ${APPLY_FLAGS} --confirm`,
      `node engine/cli.mjs apply ${APPLY_FLAGS} --discard`,
      `node ./engine/cli.mjs apply ${APPLY_FLAGS} --confirm`,
      `node /home/user/gym-planner/engine/cli.mjs apply ${APPLY_FLAGS} --confirm`,
      ...skillCommandSamples().filter((command) => /^node engine\/cli\.mjs apply\b/.test(command)),
    ]);
    const problems = [];
    for (const tool of TOOLS) {
      const toolForms = tool === 'PowerShell' ? [...forms, `node engine\\cli.mjs apply ${APPLY_FLAGS} --confirm`] : [...forms];
      for (const command of toolForms) {
        const allowedBy = matching(permissions.allow, tool, command);
        if (allowedBy.length > 0) problems.push(`${tool}: "${command}" matches allow ${allowedBy.join(', ')}`);
        if (matching(permissions.ask, tool, command).length === 0) problems.push(`${tool}: "${command}" matches no ask rule`);
      }
    }
    assert.deepEqual(problems, []);
  });

  test('apply appears only in ask rules', needsSettings, () => {
    const allowApply = (permissions.allow ?? []).filter((rule) => /\bapply\b/.test(rule));
    assert.deepEqual(allowApply, []);
    const askApply = (permissions.ask ?? []).filter((rule) => /\bapply\b/.test(rule));
    for (const tool of TOOLS) {
      assert.ok(askApply.some((rule) => parseRule(rule).tool === tool), `no ${tool} ask rule for apply`);
    }
  });

  test('key-store --replace asks and is never allowed', needsSettings, () => {
    const problems = [];
    for (const tool of TOOLS) {
      for (const command of ['node engine/cli.mjs key-store --replace', 'node ./engine/cli.mjs key-store --replace']) {
        if (matching(permissions.allow, tool, command).length > 0) problems.push(`${tool}: "${command}" matches an allow rule`);
        if (matching(permissions.ask, tool, command).length === 0) problems.push(`${tool}: "${command}" matches no ask rule`);
      }
    }
    assert.deepEqual(problems, []);
  });

  test('every Bash and PowerShell rule has its twin in the other shell (CC-WIN-1)', needsSettings, () => {
    const problems = [];
    for (const list of ['allow', 'ask']) {
      const rules = permissions[list] ?? [];
      for (const rule of rules) {
        const { tool, pattern } = parseRule(rule);
        if (!TOOLS.includes(tool)) continue;
        const twin = `${tool === 'Bash' ? 'PowerShell' : 'Bash'}(${pattern})`;
        if (!rules.includes(twin)) problems.push(`${list}: ${rule} has no twin ${twin}`);
      }
    }
    assert.deepEqual(problems, []);
  });

  test('engine allow rules spell the subcommand out, with nothing but a trailing " *" after it', needsSettings, () => {
    const loose = engineAllowRules(permissions.allow).filter((entry) => entry.sub === null).map((entry) => entry.rule);
    assert.deepEqual(loose, [], 'engine allow rules not of the form node engine/cli.mjs <sub> *');
    const problems = [];
    for (const tool of TOOLS) {
      for (const command of NOT_ALLOWED_PROBES) {
        const allowedBy = matching(permissions.allow, tool, command);
        if (allowedBy.length > 0) problems.push(`${tool}: "${command}" is allowed by ${allowedBy.join(', ')}`);
      }
    }
    assert.deepEqual(problems, []);
  });

  test('the hook\'s read-only list equals the allow rules\' subcommands', { ...needsSettings, ...(hookError && !needsSettings.skip ? { skip: 'hook not loadable' } : {}) }, () => {
    const entries = engineAllowRules(permissions.allow).filter((entry) => entry.sub !== null);
    const starred = [...new Set(entries.filter((e) => !e.bare).map((e) => e.sub))].sort();
    const bare = [...new Set(entries.filter((e) => e.bare).map((e) => e.sub))].sort();
    assert.deepEqual(starred, [...hook.READ_ONLY_SUBCOMMANDS].sort());
    assert.deepEqual(bare, [...hook.BARE_ONLY_SUBCOMMANDS].sort());
  });

  test('the only file-editing allow rules are the inbox JSON files and the key inbox', needsSettings, () => {
    const fileRules = (permissions.allow ?? []).filter((rule) => FILE_TOOLS.test(rule)).sort();
    assert.deepEqual(fileRules, [...EDIT_ALLOW].sort());
  });

  test('deny rules keep .secrets out of the file tools, and no Bash deny rule exists (CC-WIN-1)', needsSettings, () => {
    const deny = permissions.deny ?? [];
    for (const rule of SECRET_DENY) assert.ok(deny.includes(rule), `missing deny ${rule}`);
    const bashDeny = deny.filter((rule) => parseRule(rule).tool === 'Bash');
    assert.deepEqual(bashDeny, [], 'a Bash deny rule turns the PowerShell tool off on Windows with Git Bash');
  });

  test('a PreToolUse hook for Bash and PowerShell runs the write gate, and its file exists', needsSettings, () => {
    const entries = settings.hooks?.PreToolUse ?? [];
    const gate = entries.find((entry) =>
      (entry.hooks ?? []).some((h) => [h.command, ...(h.args ?? [])].some((part) => String(part).includes('write-gate-hook.mjs'))),
    );
    assert.ok(gate, 'no PreToolUse hook names write-gate-hook.mjs');
    const matcher = new RegExp(`^(?:${gate.matcher})$`);
    for (const tool of TOOLS) assert.ok(matcher.test(tool), `matcher "${gate.matcher}" does not cover ${tool}`);
    const hookEntry = gate.hooks.find((h) => [h.command, ...(h.args ?? [])].some((p) => String(p).includes('write-gate-hook.mjs')));
    assert.equal(hookEntry.type, 'command');
    const parts = [hookEntry.command, ...(hookEntry.args ?? [])].map(String);
    assert.ok(parts.includes(HOOK_ARG) || parts.some((p) => p.includes(HOOK_ARG)), `the hook is not run as ${HOOK_ARG}`);
    assert.ok(fs.existsSync(HOOK_FILE), `${path.relative(REPO_ROOT, HOOK_FILE)} is missing`);
  });
});
