// Skill and docs text lint (package S5-05; BRIEF §11; DESIGN.md 3, 5.1, 5.2, 11.1, 11.3, 11.4, 11.6, 13.1, 13.4;
// D-001; PLATFORM-FACTS CC-SK-3).
//
// The contract is read from docs/DESIGN.md at test time: section 5.2's table gives the subcommands, their flags,
// which flags are required, enumerated flag values and the permission rule; sections 11.3, 11.4 and 11.6 give the
// subcommands each flow runs; section 3's runtime-state table gives the git-ignored names that are not repository
// files. Commands and file references are read from Markdown code spans and fenced blocks (a span may wrap lines);
// file references also from links and from path-like words in prose.
//
// Readings:
// - An engine command is any code span or fenced line that runs `cli.mjs`. It must be exactly
//   `node engine/cli.mjs <subcommand> [flags]` (D-001): no `cd`, `&&`, `;`, pipes, redirects, quotes, `$`, backticks
//   or environment prefixes. `<...>` is a placeholder; `[...]` an optional group (alternatives split by `|`) and
//   `...` are accepted only inside one. `node engine/cli.mjs <subcommand> ...` is a template: only its form is checked.
// - A "project command" is a code span or fenced line starting with npm, npx, pnpm, yarn or node. Each must be a
//   package.json script (`npm test`, `npm run <name>` or a script's exact text), an engine command, or
//   `node --version` (the README's prerequisite check). Other tools (git, claude, curl) are not project commands.
// - A package.json script calls `node` directly (DESIGN 13.4). The files it runs are its entry module (the first word
//   after `node` that is not a flag) or, with `--test`, every word that is not a flag. Each named file must exist and
//   each quoted glob must match at least one repository file: `node --test` exits 1 on a missing file, but a glob that
//   matches nothing runs no tests and exits 0. A documented command that resolves to a script (`npm test`,
//   `npm run <name>` or the script's exact text) gets the same check, so a fresh clone can run what the docs give
//   (BRIEF §12 items 1 and 3).
// - A path-like code span (one word ending in "/" or in a file extension; a bare name only with .md, .mjs, .json or
//   .txt) is a file reference unless it names git-ignored runtime state (DESIGN 3) or holds a placeholder or glob. In
//   a skill folder, a reference resolves against the file, the skill and its reference/ folder, docs/skills, docs
//   and the repository root; README.md, CLAUDE.md and docs/skills may also name a file anywhere in the repository
//   by its bare name.
// - The table-of-contents rule for files over 100 lines (CC-SK-3) also covers docs/skills, which the skills read on
//   demand like their own reference files. A contents entry may shorten its heading.
// - "SKILL.md names its flow's subcommands" reads DESIGN 11.1 ("the flow as numbered steps naming each subcommand")
//   against the subcommands DESIGN 11.3 and 11.4 name; a bare `subcommand` code span counts.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
const SKILLS_ROOT = path.join(REPO_ROOT, '.claude', 'skills');
const DOCS_SKILLS = path.join(REPO_ROOT, 'docs', 'skills');
const DESIGN_FILE = path.join(REPO_ROOT, 'docs', 'DESIGN.md');
const PACKAGE_FILE = path.join(REPO_ROOT, 'package.json');
const TOP_DOCS = ['README.md', 'CLAUDE.md'];
const EXPECTED_SKILLS = ['build-plan', 'recalculate-plan'];
const EXPECTED_SHARED_DOCS = ['safety.md', 'api-key.md', 'local-only.md', 'engine.md'];

const ENGINE_PREFIX = 'node engine/cli.mjs ';
const FLAG_VALUE = /^[A-Za-z0-9._:/\\-]{1,128}$/;
const PLACEHOLDER = /<[A-Za-z][\w .:-]*>/g;
const PLACEHOLDER_TOKEN = '<p>';
const INBOX_PREFIX = 'plans/_inbox/';
const CACHE_PATH_FLAGS = new Set(['catalog', 'library']);
const TOC_MIN_LINES = 100;
const NODE_VERSION_CHECKS = new Set(['node --version', 'node -v']);
const RUNTIME_ROOTS = new Set(['plans', '.cache', '.tmp', '.secrets']);
const PATH_EXTENSIONS = /\.(?:md|mjs|json|txt)$/;

function rel(file) {
  return path.relative(REPO_ROOT, file).split(path.sep).join('/');
}

function readText(file) {
  return fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function listDirs(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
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

// ---- Markdown scanning --------------------------------------------------------------------------------------------

function scanInline(block, code, prose) {
  const text = block.map((b) => b.raw).join('\n');
  const isTable = block.length === 1 && block[0].isTable;
  const lineOf = (index) => block[0].lineNo + text.slice(0, index).split('\n').length - 1;
  let proseText = '';
  let i = 0;
  while (i < text.length) {
    if (text[i] === '\\' && i + 1 < text.length) {
      proseText += text.slice(i, i + 2);
      i += 2;
      continue;
    }
    if (text[i] !== '`') {
      proseText += text[i];
      i += 1;
      continue;
    }
    let n = 0;
    while (text[i + n] === '`') n += 1;
    let j = i + n;
    let close = -1;
    while (j < text.length) {
      if (text[j] !== '`') {
        j += 1;
        continue;
      }
      let m = 0;
      while (text[j + m] === '`') m += 1;
      if (m === n) {
        close = j;
        break;
      }
      j += m;
    }
    if (close < 0) {
      proseText += text.slice(i, i + n);
      i += n;
      continue;
    }
    let content = text.slice(i + n, close).replace(/\n/g, ' ');
    if (content.length > 1 && content.startsWith(' ') && content.endsWith(' ') && content.trim() !== '') {
      content = content.slice(1, -1);
    }
    if (isTable) content = content.replace(/\\\|/g, '|');
    code.push({ text: content, line: lineOf(i), kind: 'inline' });
    proseText += ' \u0000 ';
    i = close + n;
  }
  prose.push({ text: proseText, line: block[0].lineNo });
}

function scanMarkdown(text) {
  const lines = text.split('\n');
  const code = [];
  const prose = [];
  const headings = [];
  let fence = null;
  let block = [];
  const flush = () => {
    if (block.length > 0) scanInline(block, code, prose);
    block = [];
  };
  lines.forEach((raw, index) => {
    const lineNo = index + 1;
    if (fence) {
      const close = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(raw);
      if (close && close[1][0] === fence.ch && close[1].length >= fence.len) {
        fence = null;
        return;
      }
      code.push({ text: raw, line: lineNo, kind: 'fence' });
      return;
    }
    const open = /^ {0,3}(`{3,}|~{3,})/.exec(raw);
    if (open) {
      flush();
      fence = { ch: open[1][0], len: open[1].length };
      return;
    }
    if (raw.trim() === '') {
      flush();
      return;
    }
    const heading = /^(#{1,6})\s+(.*?)\s*#*\s*$/.exec(raw);
    const isTable = /^\s*\|/.test(raw);
    const startsItem = /^\s*(?:[-*+]|\d+[.)])\s/.test(raw);
    if (heading || isTable || startsItem) flush();
    if (heading) headings.push({ level: heading[1].length, text: heading[2], line: lineNo });
    block.push({ raw, lineNo, isTable });
    if (heading || isTable) flush();
  });
  flush();
  return { code, prose, headings };
}

function githubSlugs(headings) {
  const seen = new Map();
  const slugs = new Set();
  for (const heading of headings) {
    const rendered = heading.text.replace(/`/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\*/g, '');
    const base = rendered
      .toLowerCase()
      .replace(/[^\p{L}\p{N}\s_-]/gu, '')
      .replace(/\s/g, '-');
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    slugs.add(count === 0 ? base : `${base}-${count}`);
  }
  return slugs;
}

function normalizeHeading(text) {
  return text
    .replace(/`/g, '')
    .replace(/^\d+(?:\.\d+)*\.?\s+/, '')
    .replace(/\s+/g, ' ')
    .replace(/[.:]+$/, '')
    .trim()
    .toLowerCase();
}

// ---- The DESIGN contract ------------------------------------------------------------------------------------------

function designSection(text, startHeading, endPattern) {
  const start = text.indexOf(startHeading);
  if (start < 0) return '';
  const rest = text.slice(start + startHeading.length);
  const end = rest.search(endPattern);
  return end < 0 ? rest : rest.slice(0, end);
}

function parseSignature(signature) {
  const tokens = signature.replace(/\[/g, ' [ ').replace(/\]/g, ' ] ').trim().split(/\s+/);
  const name = tokens.shift();
  const flags = new Map();
  let depth = 0;
  let group = 0;
  let alternative = 0;
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token === '[') {
      depth += 1;
      group += 1;
      alternative = 0;
      continue;
    }
    if (token === ']') {
      depth -= 1;
      continue;
    }
    if (token === '|') {
      alternative += 1;
      continue;
    }
    if (!token.startsWith('--')) continue;
    const next = tokens[i + 1];
    const takesValue = next !== undefined && !next.startsWith('--') && !['[', ']', '|'].includes(next);
    flags.set(token.slice(2), {
      takesValue,
      required: depth === 0,
      values: takesValue && next.includes('|') ? next.split('|') : null,
      group: depth > 0 ? group : null,
      alternative,
    });
    if (takesValue) i += 1;
  }
  return { name, flags, signature };
}

function parseDesignSubcommands(designText) {
  const section = designSection(designText, '### 5.2 Subcommands', /^### 5\.3/m);
  const subcommands = new Map();
  for (const line of section.split('\n')) {
    if (!line.startsWith('| `')) continue;
    const cells = line.split(/(?<!\\)\|/).map((cell) => cell.trim());
    const first = cells[1];
    const signature = first.slice(1, first.lastIndexOf('`')).replace(/\\\|/g, '|');
    const parsed = parseSignature(signature);
    parsed.rule = (cells[5] ?? '').replace(/\*/g, '').trim();
    subcommands.set(parsed.name, parsed);
  }
  return subcommands;
}

function subcommandsNamedIn(sectionText, subcommands) {
  const { code } = scanMarkdown(sectionText);
  const named = new Set();
  for (const item of code) {
    const first = item.text.trim().split(/\s+/)[0];
    if (subcommands.has(first)) named.add(first);
  }
  return named;
}

function runtimeNames(designText) {
  const section = designSection(designText, '**Git-ignored runtime state**', /^## 4\./m);
  const inbox = designSection(designText, '### 5.4 Input files written by the skills', /^## 6\./m)
    .split('\n')
    .filter((line) => line.startsWith('| `'))
    .map((line) => line.split(/(?<!\\)\|/)[1])
    .join('\n');
  const names = new Set();
  for (const item of scanMarkdown(`${section}\n\n${inbox}`).code) {
    for (const word of item.text.split(/\s+/)) {
      for (const segment of word.split('/')) {
        if (/^[\w.-]+$/.test(segment) && segment !== '.' && segment !== '..') names.add(segment);
      }
    }
  }
  return names;
}

const designText = fs.existsSync(DESIGN_FILE) ? readText(DESIGN_FILE) : '';
const SUBCOMMANDS = parseDesignSubcommands(designText);
const RUNTIME_NAMES = runtimeNames(designText);
const FLOWS = {
  'build-plan': subcommandsNamedIn(designSection(designText, '### 11.3 build-plan flow', /^### 11\.4/m), SUBCOMMANDS),
  'recalculate-plan': subcommandsNamedIn(
    designSection(designText, '### 11.4 recalculate-plan flow', /^### 11\.5/m),
    SUBCOMMANDS,
  ),
};
const KEY_FLOW = subcommandsNamedIn(designSection(designText, '### 11.6 The API-key conversation', /^### 11\.7/m), SUBCOMMANDS);
const SCRIPTS = fs.existsSync(PACKAGE_FILE) ? (JSON.parse(readText(PACKAGE_FILE)).scripts ?? {}) : {};

// ---- Command checks -----------------------------------------------------------------------------------------------

function isEngineCandidate(text, kind) {
  if (!/cli\.mjs/.test(text)) return false;
  if (/^(?:\.\/)?(?:engine\/)?cli\.mjs$/.test(text.trim())) return false;
  if (/\bnode\b.*cli\.mjs/.test(text)) return true;
  return kind === 'inline' && /^\S*cli\.mjs\s+[a-z]/.test(text.trim());
}

function fenceCommand(text) {
  return text.trim().replace(/^(?:\$|>|PS>|PS [^>]*>)\s+/, '');
}

function shellProblems(command) {
  const problems = [];
  const masked = command
    .replace(PLACEHOLDER, PLACEHOLDER_TOKEN)
    .replace(/\[[^\]]*\]/g, (group) => group.replace(/\|/g, ' '));
  const unmasked = masked.replace(/<p>/g, '');
  const checks = [
    [/&&/, '"&&" (a chained command)'],
    [/\|\|/, '"||" (a chained command)'],
    [/;/, '";" (a chained command)'],
    [/\|/, 'a pipe'],
    [/[<>]/, 'a redirect'],
    [/(?<!&)&(?!&)/, '"&" (a background command)'],
    [/`/, 'a backtick'],
    [/\$/, '"$" (a variable or substitution)'],
    [/["']/, 'quotes'],
  ];
  for (const [pattern, what] of checks) if (pattern.test(unmasked)) problems.push(`holds ${what}`);
  return problems;
}

function prefixProblems(command) {
  if (command.startsWith(ENGINE_PREFIX)) return [];
  if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(command)) return ['starts with an environment assignment'];
  if (/^cd\b/.test(command)) return ['starts with cd'];
  if (/^(?:npx|npm|pnpm|yarn)\b/.test(command)) return ['runs the engine through a package runner'];
  const enginePath = /\bnode\s+(\S*cli\.mjs)/.exec(command)?.[1];
  if (enginePath && enginePath !== 'engine/cli.mjs') {
    return [`calls the engine as "${enginePath}", not the repository-relative engine/cli.mjs`];
  }
  return [`is not of the form "${ENGINE_PREFIX}<subcommand> [flags]"`];
}

function valueProblems(subcommand, flag, spec, value) {
  if (value === PLACEHOLDER_TOKEN) return [];
  const problems = [];
  if (!FLAG_VALUE.test(value)) problems.push(`--${flag} value "${value}" does not match the 5.1 value form`);
  if (spec.values && !spec.values.includes(value)) {
    problems.push(`--${flag} value "${value}" is not one of ${spec.values.join(', ')} (DESIGN 5.2 ${subcommand})`);
  }
  const pathLike = value.includes('/') || value.includes('\\') || /\.json$/.test(value);
  if (pathLike && !CACHE_PATH_FLAGS.has(flag) && !value.startsWith(INBOX_PREFIX)) {
    problems.push(`--${flag} names "${value}"; input files are repository-relative paths inside ${INBOX_PREFIX} (5.1)`);
  }
  return problems;
}

function flagProblems(command) {
  const rest = command.slice(ENGINE_PREFIX.length).replace(PLACEHOLDER, PLACEHOLDER_TOKEN);
  const tokens = rest.replace(/\[/g, ' [ ').replace(/\]/g, ' ] ').replace(/\|/g, ' | ').trim().split(/\s+/);
  const subcommand = tokens.shift();
  if (subcommand === PLACEHOLDER_TOKEN) return [];
  const spec = SUBCOMMANDS.get(subcommand);
  if (!spec) return [`"${subcommand}" is not a subcommand of DESIGN 5.2`];
  const problems = [];
  const seen = new Map();
  let depth = 0;
  for (let i = 0; i < tokens.length; i += 1) {
    const token = tokens[i];
    if (token === '[') {
      depth += 1;
      continue;
    }
    if (token === ']') {
      depth -= 1;
      continue;
    }
    if (token === '|' || token === '...') {
      if (depth === 0) problems.push(`"${token}" outside an optional group`);
      continue;
    }
    if (!token.startsWith('--')) {
      problems.push(`unexpected argument "${token}"`);
      continue;
    }
    const flag = token.slice(2);
    const flagSpec = spec.flags.get(flag);
    if (!flagSpec) {
      problems.push(`--${flag} is not a flag of ${subcommand} (DESIGN 5.2: ${spec.signature})`);
      continue;
    }
    if (seen.has(flag)) problems.push(`--${flag} is given twice`);
    seen.set(flag, flagSpec);
    const next = tokens[i + 1];
    const hasValue = next !== undefined && !next.startsWith('--') && !['[', ']', '|', '...'].includes(next);
    if (flagSpec.takesValue && !hasValue) problems.push(`--${flag} needs a value`);
    if (flagSpec.takesValue && hasValue) {
      problems.push(...valueProblems(subcommand, flag, flagSpec, next));
      i += 1;
    }
  }
  for (const [flag, flagSpec] of spec.flags) {
    if (flagSpec.required && !seen.has(flag)) problems.push(`required --${flag} is missing (DESIGN 5.2: ${spec.signature})`);
  }
  const byGroup = new Map();
  for (const [flag, flagSpec] of seen) {
    if (flagSpec.group === null) continue;
    const alternatives = byGroup.get(flagSpec.group) ?? new Map();
    alternatives.set(flagSpec.alternative, flag);
    byGroup.set(flagSpec.group, alternatives);
  }
  for (const alternatives of byGroup.values()) {
    if (alternatives.size > 1) problems.push(`--${[...alternatives.values()].join(' and --')} exclude each other`);
  }
  return problems;
}

function engineCommandProblems(command) {
  const prefix = prefixProblems(command);
  const shell = shellProblems(command);
  if (prefix.length > 0 || shell.length > 0) return [...prefix, ...shell];
  return flagProblems(command);
}

function engineSubcommand(command) {
  if (!command.startsWith(ENGINE_PREFIX)) return null;
  return command.slice(ENGINE_PREFIX.length).split(/\s+/)[0];
}

const GLOB_TOKENS = new Map([
  ['**/', '(?:[^/]+/)*'],
  ['*', '[^/]*'],
  ['?', '[^/]'],
]);

function scriptWords(script) {
  return [...script.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map((match) => match[1] ?? match[2] ?? match[3]);
}

function globRegExp(glob) {
  const source = glob
    .split(/(\*\*\/|\*|\?)/)
    .map((part) => GLOB_TOKENS.get(part) ?? escapeRegExp(part))
    .join('');
  return new RegExp(`^${source}$`);
}

function scriptFileProblems(script) {
  const [program, ...words] = scriptWords(script);
  if (program !== 'node') return ['does not call node directly (DESIGN 13.4)'];
  const operands = words.filter((word) => !word.startsWith('-'));
  const named = words.includes('--test') ? operands : operands.slice(0, 1);
  const problems = [];
  for (const target of named) {
    if (/[*?]/.test(target)) {
      const pattern = globRegExp(target);
      if (!repoFiles().some((file) => pattern.test(file))) problems.push(`names the glob "${target}", which matches no file`);
    } else if (!fs.existsSync(path.join(REPO_ROOT, target))) {
      problems.push(`names "${target}", which does not exist`);
    }
  }
  return problems;
}

function scriptProblems(command, name) {
  return scriptFileProblems(SCRIPTS[name]).map((problem) => `"${command}" (package.json script "${name}") ${problem}`);
}

function projectCommandProblems(command) {
  const normalized = command.replace(/\s+/g, ' ').trim();
  if (/^(?:npx|pnpm|yarn)\b/.test(normalized)) return [`"${normalized}" uses a package runner the project does not document`];
  const npm = /^npm(?: (.*))?$/.exec(normalized);
  if (npm) {
    const args = npm[1] ?? '';
    const name = args === 'test' ? 'test' : /^run ([\w:.-]+)$/.exec(args)?.[1];
    if (name !== undefined && Object.hasOwn(SCRIPTS, name)) return scriptProblems(normalized, name);
    return [`"${normalized}" is not a package.json script`];
  }
  if (normalized.startsWith(ENGINE_PREFIX)) return [];
  if (NODE_VERSION_CHECKS.has(normalized)) return [];
  const script = Object.keys(SCRIPTS).find((name) => SCRIPTS[name].replace(/\s+/g, ' ').trim() === normalized);
  if (script !== undefined) return scriptProblems(normalized, script);
  return [`"${normalized}" is neither a package.json script, an engine subcommand nor the node version check`];
}

function commandItems(scan) {
  const items = [];
  for (const item of scan.code) {
    const text = item.kind === 'fence' ? fenceCommand(item.text) : item.text.trim();
    if (text === '') continue;
    items.push({ text, line: item.line, kind: item.kind });
  }
  return items;
}

function engineCommandsOf(scan) {
  return commandItems(scan).filter((item) => isEngineCandidate(item.text, item.kind));
}

function projectCommandsOf(scan) {
  return commandItems(scan).filter((item) => {
    if (!/^(?:npm|npx|pnpm|yarn|node)\s+\S/.test(item.text) || isEngineCandidate(item.text, item.kind)) return false;
    if (!item.text.startsWith('node ')) return true;
    const words = item.text.split(/\s+/).slice(1);
    return NODE_VERSION_CHECKS.has(item.text) || words.some((word) => !word.startsWith('-'));
  });
}

// ---- File references ----------------------------------------------------------------------------------------------

function isRuntimePath(word) {
  const segments = word.replace(/^\.\//, '').replace(/\/$/, '').split('/');
  if (RUNTIME_ROOTS.has(segments[0])) return true;
  return RUNTIME_NAMES.has(segments[0]) && !fs.existsSync(path.join(REPO_ROOT, segments[0]));
}

function isPathLike(word) {
  if (!/^[\w./-]+$/.test(word) || /^\.+$/.test(word) || /^\d/.test(word) || word.startsWith('--')) return false;
  if (word.includes('*') || word.includes('...') || /^\.[a-z]+$/.test(word) || /^\/[\w-]+$/.test(word)) return false;
  if (!word.includes('/')) return PATH_EXTENSIONS.test(word);
  return /[A-Za-z]/.test(word) && (word.endsWith('/') || /\.[A-Za-z]+$/.test(word));
}

const INDEX_SKIP = new Set(['.git', 'node_modules', ...RUNTIME_ROOTS]);
let repoIndex = null;

function indexRepo() {
  if (!repoIndex) {
    repoIndex = { basenames: new Set(), files: [] };
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        if (INDEX_SKIP.has(entry.name)) continue;
        const full = path.join(dir, entry.name);
        repoIndex.basenames.add(entry.name);
        if (entry.isDirectory()) walk(full);
        else repoIndex.files.push(rel(full));
      }
    };
    walk(REPO_ROOT);
  }
  return repoIndex;
}

function repoHasBasename(name) {
  return indexRepo().basenames.has(name.replace(/\/$/, ''));
}

function repoFiles() {
  return indexRepo().files;
}

function candidateBases(context) {
  const bases = [context.dir];
  if (context.skillDir) bases.push(context.skillDir, path.join(context.skillDir, 'reference'));
  else for (const skill of context.allSkillDirs) bases.push(skill, path.join(skill, 'reference'));
  bases.push(DOCS_SKILLS, path.join(REPO_ROOT, 'docs'), REPO_ROOT);
  return bases;
}

function resolveReference(target, context) {
  if (target.startsWith('${CLAUDE_SKILL_DIR}/')) {
    const tail = target.slice('${CLAUDE_SKILL_DIR}/'.length);
    const dirs = context.skillDir ? [context.skillDir] : context.allSkillDirs;
    const found = dirs.map((dir) => path.join(dir, tail));
    return found.every((file) => fs.existsSync(file)) ? found[0] : null;
  }
  if (target.startsWith('${CLAUDE_PROJECT_DIR}/')) {
    const file = path.join(REPO_ROOT, target.slice('${CLAUDE_PROJECT_DIR}/'.length));
    return fs.existsSync(file) ? file : null;
  }
  for (const base of candidateBases(context)) {
    const file = path.resolve(base, target);
    if (fs.existsSync(file)) return file;
  }
  if (!context.skillDir && !target.includes('/') && repoHasBasename(target)) return target;
  return null;
}

function referencesOf(scan, context) {
  const refs = [];
  const add = (target, line, how) => refs.push({ target: target.replace(/[.,:;)]+$/, ''), line, how });
  const variable = /\$\{CLAUDE_(?:SKILL|PROJECT)_DIR\}\/[\w./-]+/g;
  for (const item of scan.code) {
    for (const match of item.text.matchAll(variable)) add(match[0], item.line, 'path variable');
    const word = item.text.trim();
    if (word.includes('${') || item.kind === 'fence') continue;
    if (isPathLike(word) && !isRuntimePath(word)) add(word, item.line, 'code span');
  }
  for (const block of scan.prose) {
    const text = block.text.replace(/https?:\/\/[^\s)>\]]+/g, ' ');
    for (const match of text.matchAll(variable)) add(match[0], block.line, 'path variable');
    for (const match of text.matchAll(/\[[^\]\n]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g)) {
      const target = match[1];
      if (/^[a-z][a-z+.-]*:/i.test(target)) continue;
      refs.push({ target, line: block.line, how: 'link' });
    }
    const words = text.replace(/\[[^\]\n]*\]\([^)\s]+\)/g, ' ').replace(variable, ' ');
    for (const match of words.matchAll(/(?<![\w/.@$-])((?:\.{1,2}\/)?(?:[\w-]+\/)*[\w-]+(?:\.[\w-]+)*\.(?:md|mjs|json))(?![\w/-])/g)) {
      if (!isRuntimePath(match[1])) add(match[1], block.line, 'prose');
    }
  }
  return refs;
}

function sectionReferencesOf(text) {
  const flat = text.replace(/\s+/g, ' ');
  const pattern =
    /`?((?:\$\{CLAUDE_(?:SKILL|PROJECT)_DIR\}\/)?(?:[\w.-]+\/)*[\w-]+\.md)`?(?:, ["“]([^"”]{2,80})["”]| section (\d+(?:\.\d+)*))/g;
  return [...flat.matchAll(pattern)].map((match) => ({ file: match[1], heading: match[2] ?? null, number: match[3] ?? null }));
}

// ---- Files under test ---------------------------------------------------------------------------------------------

const skillNames = listDirs(SKILLS_ROOT);
const allSkillDirs = skillNames.map((name) => path.join(SKILLS_ROOT, name));
const files = [];
for (const name of skillNames) {
  const skillDir = path.join(SKILLS_ROOT, name);
  for (const file of listMarkdown(skillDir)) files.push({ file, owner: name, skill: name, skillDir });
}
for (const file of listMarkdown(DOCS_SKILLS)) files.push({ file, owner: 'docs', skill: null, skillDir: null });
for (const name of TOP_DOCS) {
  const file = path.join(REPO_ROOT, name);
  if (fs.existsSync(file)) files.push({ file, owner: 'docs', skill: null, skillDir: null });
}
const scans = new Map(files.map(({ file }) => [file, scanMarkdown(readText(file))]));

function headingsOf(file) {
  if (scans.has(file)) return scans.get(file).headings;
  return scanMarkdown(readText(file)).headings;
}

describe('the contract read from docs/DESIGN.md', () => {
  test('section 5.2 parses into the subcommand table, with apply the only "ask" subcommand', () => {
    assert.ok(SUBCOMMANDS.size >= 20, `only ${SUBCOMMANDS.size} subcommands parsed from DESIGN 5.2`);
    const asked = [...SUBCOMMANDS.values()].filter((s) => /\bask\b/.test(s.rule)).map((s) => s.name);
    assert.deepEqual(asked, ['apply']);
    assert.ok(SUBCOMMANDS.get('apply').flags.get('token')?.required, 'apply --token parsed as required');
    assert.deepEqual(SUBCOMMANDS.get('taxonomy-terms').flags.get('kind')?.values, ['tags', 'muscles', 'patterns', 'items', 'focus']);
  });

  test('sections 11.3, 11.4 and 11.6 name the flows\' subcommands', () => {
    for (const sub of ['doctor', 'connect', 'plan-new', 'plan-generate', 'plan-preview', 'apply', 'plan-show']) {
      assert.ok(FLOWS['build-plan'].has(sub), `11.3 parse lacks ${sub}`);
    }
    for (const sub of ['plans-list', 'recalc-sync', 'recalc-preview', 'apply', 'rollback-preview']) {
      assert.ok(FLOWS['recalculate-plan'].has(sub), `11.4 parse lacks ${sub}`);
    }
    for (const sub of ['key-file', 'key-store', 'connect']) assert.ok(KEY_FLOW.has(sub), `11.6 parse lacks ${sub}`);
  });

  test('package.json has scripts and the docs to check exist (BRIEF §11)', () => {
    assert.ok(Object.keys(SCRIPTS).length > 0, 'package.json has no scripts');
    for (const name of TOP_DOCS) assert.ok(fs.existsSync(path.join(REPO_ROOT, name)), `${name} is missing`);
    for (const name of EXPECTED_SHARED_DOCS) assert.ok(fs.existsSync(path.join(DOCS_SKILLS, name)), `docs/skills/${name} is missing`);
  });
});

describe('every package.json script runs files that exist (DESIGN 13.4; BRIEF §12 items 1 and 3)', () => {
  for (const [name, script] of Object.entries(SCRIPTS)) {
    test(`${name}: ${script}`, () => {
      const problems = scriptFileProblems(script);
      assert.deepEqual(problems, [], `package.json script "${name}" (${script}) ${problems.join('; ')}`);
    });
  }
});

for (const { file, skillDir } of files) {
  const relFile = rel(file);
  const scan = scans.get(file);
  const context = { dir: path.dirname(file), skillDir, allSkillDirs };

  describe(`${relFile}: commands`, () => {
    test('every engine command is one D-001 command naming a DESIGN 5.2 subcommand with its flags', () => {
      const problems = [];
      for (const item of engineCommandsOf(scan)) {
        for (const problem of engineCommandProblems(item.text)) problems.push(`line ${item.line}: \`${item.text}\` ${problem}`);
      }
      for (const block of scan.prose) {
        for (const match of block.text.matchAll(/\bnode\s+\S*cli\.mjs\s+([a-z][\w-]*)/g)) {
          if (!SUBCOMMANDS.has(match[1])) problems.push(`line ${block.line}: prose names "${match[1]}", not a DESIGN 5.2 subcommand`);
        }
      }
      assert.deepEqual(problems, [], `${relFile}:\n${problems.join('\n')}`);
    });

    test('every npm or node command is a package.json script, an engine subcommand or the node version check', () => {
      const problems = [];
      for (const item of projectCommandsOf(scan)) {
        for (const problem of projectCommandProblems(item.text)) problems.push(`line ${item.line}: ${problem}`);
      }
      assert.deepEqual(problems, [], `${relFile}:\n${problems.join('\n')}`);
    });
  });

  describe(`${relFile}: references`, () => {
    test('every referenced file exists', () => {
      const problems = [];
      for (const ref of referencesOf(scan, context)) {
        const [target] = ref.target.split('#');
        if (target === '') continue;
        if (!resolveReference(target, context)) problems.push(`line ${ref.line}: ${ref.how} "${ref.target}" does not exist`);
      }
      assert.deepEqual(problems, [], `${relFile}:\n${problems.join('\n')}`);
    });

    test('every link anchor and every named section exists', () => {
      const problems = [];
      for (const ref of referencesOf(scan, context).filter((r) => r.how === 'link' && r.target.includes('#'))) {
        const [target, anchor] = ref.target.split('#');
        const linked = target === '' ? file : resolveReference(target, context);
        if (!linked || !linked.endsWith('.md')) continue;
        if (!githubSlugs(headingsOf(linked)).has(anchor)) problems.push(`line ${ref.line}: anchor "#${anchor}" not found in ${rel(linked)}`);
      }
      for (const ref of sectionReferencesOf(readText(file))) {
        const target = resolveReference(ref.file, context);
        if (!target) continue;
        const headings = headingsOf(target);
        const found = ref.heading
          ? headings.some((h) => normalizeHeading(h.text).startsWith(normalizeHeading(ref.heading)))
          : headings.some((h) => new RegExp(`^${escapeRegExp(ref.number)}(?:\\.|\\s)`).test(h.text));
        const what = ref.heading ? `"${ref.heading}"` : `section ${ref.number}`;
        if (!found) problems.push(`${ref.file}, ${what}: no such heading in ${rel(target)}`);
      }
      assert.deepEqual(problems, [], `${relFile}:\n${problems.join('\n')}`);
    });
  });
}

const tocFiles = files.filter(({ file }) => file.includes(`${path.sep}reference${path.sep}`) || file.startsWith(DOCS_SKILLS));
describe(`reference files over ${TOC_MIN_LINES} lines open with a table of contents (DESIGN 11.1, CC-SK-3)`, () => {
  for (const { file } of tocFiles) {
    const lines = readText(file).replace(/\n$/, '').split('\n').length;
    if (lines <= TOC_MIN_LINES) continue;
    test(`${rel(file)} (${lines} lines)`, () => {
      const { headings } = scans.get(file);
      const sections = headings.filter((h) => h.level === 2);
      const tocIndex = sections.findIndex((h) => /^(?:table of )?contents$/i.test(h.text.trim()));
      assert.equal(tocIndex, 0, `${rel(file)}: the first "##" heading is "${sections[0]?.text}", not "Contents"`);
      const text = readText(file).split('\n');
      const next = sections[1]?.line ?? text.length + 1;
      const tocText = text.slice(sections[0].line, next - 1).join('\n');
      const listed = [...tocText.matchAll(/^\s*(?:[-*+]|\d+[.)])\s+(.*)$/gm)].map((m) =>
        normalizeHeading(m[1].replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')),
      );
      const isListed = (heading) => listed.some((item) => item !== '' && (heading.startsWith(item) || item.startsWith(heading)));
      const missing = sections.slice(1).filter((h) => !isListed(normalizeHeading(h.text))).map((h) => h.text);
      assert.deepEqual(missing, [], `${rel(file)}: sections missing from the contents list: ${missing.join('; ')}`);
    });
  }
});

for (const name of skillNames) {
  const skillDir = path.join(SKILLS_ROOT, name);
  const skillFile = path.join(skillDir, 'SKILL.md');
  if (!fs.existsSync(skillFile)) continue;
  const relSkill = rel(skillFile);
  const skillText = readText(skillFile);
  const skillScan = scans.get(skillFile);
  const flow = FLOWS[name] ?? new Set();

  describe(`${relSkill}: structure`, () => {
    test('every reference file is linked from SKILL.md as ${CLAUDE_SKILL_DIR}/reference/<file>.md, one level deep (DESIGN 11.1)', () => {
      const referenceDir = path.join(skillDir, 'reference');
      const nested = listMarkdown(skillDir).filter(
        (file) => file !== skillFile && path.dirname(file) !== referenceDir,
      );
      assert.deepEqual(nested.map(rel), [], `${relSkill}: files outside reference/ or nested below it`);
      const unlinked = listMarkdown(referenceDir)
        .map((file) => path.basename(file))
        .filter((base) => !skillText.includes(`\${CLAUDE_SKILL_DIR}/reference/${base}`));
      assert.deepEqual(unlinked, [], `${relSkill}: reference files never linked with \${CLAUDE_SKILL_DIR}`);
    });

    test('every shared doc is linked from SKILL.md as ${CLAUDE_PROJECT_DIR}/docs/skills/<file>.md (DESIGN 11.1)', () => {
      const unlinked = listMarkdown(DOCS_SKILLS)
        .map((file) => path.basename(file))
        .filter((base) => !skillText.includes(`\${CLAUDE_PROJECT_DIR}/docs/skills/${base}`));
      assert.deepEqual(unlinked, [], `${relSkill}: shared docs never linked with \${CLAUDE_PROJECT_DIR}`);
    });

    test(`SKILL.md names every subcommand of its DESIGN flow (${name === 'build-plan' ? '11.3' : '11.4'}; DESIGN 11.1 "naming each subcommand")`, () => {
      const named = new Set();
      for (const item of skillScan.code) {
        const words = item.text.trim().split(/\s+/);
        const sub = item.text.trim().startsWith(ENGINE_PREFIX) ? words[2] : words[0];
        if (SUBCOMMANDS.has(sub)) named.add(sub);
      }
      const missing = [...flow].filter((sub) => !named.has(sub)).sort();
      assert.deepEqual(missing, [], `${relSkill}: flow subcommands not named: ${missing.join(', ')}`);
    });

    test('the skill\'s files and the shared docs give every flow subcommand as a runnable engine command', () => {
      const runnable = new Set();
      for (const entry of files.filter((f) => f.skill === name || f.file.startsWith(DOCS_SKILLS))) {
        for (const item of engineCommandsOf(scans.get(entry.file))) {
          const sub = engineSubcommand(item.text);
          if (sub) runnable.add(sub);
        }
      }
      const missing = [...flow, ...KEY_FLOW].filter((sub) => !runnable.has(sub)).sort();
      assert.deepEqual([...new Set(missing)], [], `${name}: no "node engine/cli.mjs <subcommand>" form for: ${missing.join(', ')}`);
    });
  });
}

describe('docs/skills/engine.md documents every DESIGN 5.2 subcommand (DESIGN 3, 11.1)', () => {
  const file = path.join(DOCS_SKILLS, 'engine.md');
  test('its subcommand tables list each 5.2 subcommand, no other, with 5.2 flags only', () => {
    assert.ok(fs.existsSync(file), 'docs/skills/engine.md is missing');
    const listed = new Set();
    const problems = [];
    for (const line of readText(file).split('\n')) {
      const match = /^\|\s*`([^`]+)`\s*\|/.exec(line);
      if (!match) continue;
      const signature = match[1].replace(/\\\|/g, '|');
      const sub = signature.split(/\s+/)[0];
      if (!/^[a-z][a-z-]*$/.test(sub) || ['Command', 'Exit'].includes(sub)) continue;
      if (!SUBCOMMANDS.has(sub)) {
        problems.push(`"${sub}" is not a DESIGN 5.2 subcommand`);
        continue;
      }
      listed.add(sub);
      for (const flag of parseSignature(signature).flags.keys()) {
        if (!SUBCOMMANDS.get(sub).flags.has(flag)) problems.push(`${sub} --${flag} is not a DESIGN 5.2 flag`);
      }
    }
    const missing = [...SUBCOMMANDS.keys()].filter((sub) => !listed.has(sub));
    if (missing.length > 0) problems.push(`not listed: ${missing.join(', ')}`);
    assert.deepEqual(problems, [], `docs/skills/engine.md:\n${problems.join('\n')}`);
  });
});

describe('docs/skills/api-key.md gives the key conversation\'s commands (DESIGN 11.6)', () => {
  const file = path.join(DOCS_SKILLS, 'api-key.md');
  test('it names key-file, key-store, key-store --replace and connect as engine commands', () => {
    assert.ok(fs.existsSync(file), 'docs/skills/api-key.md is missing');
    const commands = engineCommandsOf(scans.get(file)).map((item) => item.text.replace(/\s+/g, ' '));
    const wanted = ['node engine/cli.mjs key-file', 'node engine/cli.mjs key-store', 'node engine/cli.mjs key-store --replace', 'node engine/cli.mjs connect'];
    const missing = wanted.filter((form) => !commands.includes(form));
    assert.deepEqual(missing, [], `docs/skills/api-key.md: missing ${missing.join(', ')}`);
  });
});
