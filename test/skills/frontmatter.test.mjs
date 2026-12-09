// Skill structure lint (package S5-05; BRIEF §4 "Claude Code skills" and §11; DESIGN.md 11.1, 11.2, 11.3 step 9,
// 11.4 step 8, 13.1; PLATFORM-FACTS CC-SK-2 to CC-SK-4, CC-SK-6, CC-SK-7, CC-SK-9).
//
// Readings:
// - The frontmatter is parsed with a strict YAML subset (scalar `key: value` fields only). Anything a real YAML parser
//   would reject, or read differently from the text (a ": " or " #" in a plain scalar, a flow collection, a tab), is a
//   failure, because Claude Code loads a skill whose YAML does not parse with no fields at all (CC-SK-2).
// - Tokens are approximated as characters divided by 4. After compaction Claude Code re-attaches the first 5,000
//   tokens of a skill's content (CC-SK-7), so "within the first 5,000 tokens" is read as "the rule's text ends within
//   the first 20,000 characters of the SKILL.md body" (the content after the frontmatter).
// - A standing rule counts as present when every pattern of its row below matches; the patterns follow the substance
//   of DESIGN 11.2, not one exact wording.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
const SKILLS_ROOT = path.join(REPO_ROOT, '.claude', 'skills');
const EXPECTED_SKILLS = ['build-plan', 'recalculate-plan'];

const CHARS_PER_TOKEN = 4;
const COMPACTION_TOKENS = 5_000;
const COMPACTION_CHARS = COMPACTION_TOKENS * CHARS_PER_TOKEN;
const MAX_LINES = 500;
const MAX_LISTING_CHARS = 1_536;
const MAX_DESCRIPTION_CHARS = 1_024;
const MAX_NAME_CHARS = 64;
const LISTING_SEPARATOR_CHARS = 1;

const ALLOWED_FIELDS = new Set(['name', 'description', 'when_to_use', 'argument-hint']);
const FORBIDDEN_FIELDS = [
  'context',
  'agent',
  'background',
  'model',
  'effort',
  'paths',
  'allowed-tools',
  'disallowed-tools',
  'hooks',
  'disable-model-invocation',
  'user-invocable',
  'shell',
];

const CONSENT_LABEL = { 'build-plan': 'Save to Hevy', 'recalculate-plan': 'Apply changes' };
const CONFIRMATION_OPTIONS = {
  'build-plan': ['Save to Hevy', 'Change something', 'Save locally only'],
  'recalculate-plan': ['Apply changes', 'Change something', 'Not now'],
};

const COMPACTION_CRITICAL = [
  { rule: 'dry run by default', patterns: [/dry run by default|dry run is the default|defaults? to a dry run/i] },
  {
    rule: 'explicit confirmation before every write',
    patterns: [
      /confirm\w* before every write|explicit\w* confirm/i,
      /--confirm/,
      /never consent|is not consent|never counts as consent/i,
      (skill) => new RegExp(escapeRegExp(CONSENT_LABEL[skill])),
    ],
  },
  {
    rule: 'key masking',
    patterns: [
      /\bAPI key\b|\bthe key\b/i,
      /never[^.]{0,80}\b(?:repeat|print|echo|log|show)\b/i,
      /\bmask(?:ed|ing|s)?\b/i,
      /\.secrets\//,
    ],
  },
  {
    rule: 'safety',
    patterns: [
      /not medical advice/i,
      /docs\/skills\/safety\.md/,
      /pain rule/i,
      /red flags?/i,
      /never diagnose/i,
    ],
  },
  {
    rule: 'nothing personal in Hevy text',
    patterns: [
      /nothing personal (?:reaches|goes (?:in)?to|in|is written to) Hevy/i,
      /injur/i,
      /\btitles?\b/i,
      /\bnotes?\b/i,
      /shared (?:routines|folders)|public profiles?/i,
    ],
  },
];

const OTHER_STANDING_RULES = [
  {
    rule: 'command form (D-001)',
    patterns: [/node engine\/cli\.mjs <subcommand>/, /\bcd\b/, /\bpipe/i, /\bredirect/i, /plans\/_inbox\//],
  },
  { rule: 'the validator has the final say', patterns: [/validator has the final say/i, /plan\.json/] },
  { rule: 'compact output', patterns: [/raw (?:engine )?JSON/i, /\bdatabase\b/i] },
  {
    rule: 're-invoke after compaction before any write',
    patterns: [/after compaction/i, /invoke this skill again before any write|invoke the skill again before any write/i],
  },
];

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function rel(file) {
  return path.relative(REPO_ROOT, file).split(path.sep).join('/');
}

function readText(file) {
  return fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
}

function listSkillDirs() {
  if (!fs.existsSync(SKILLS_ROOT)) return [];
  return fs
    .readdirSync(SKILLS_ROOT, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();
}

class FrontmatterError extends Error {}

function unescapeDoubleQuoted(text) {
  const ESCAPES = { '"': '"', '\\': '\\', '/': '/', n: '\n', t: '\t', r: '\r', b: '\b', f: '\f', 0: '\0', ' ': ' ' };
  return text.replace(/\\(x[0-9A-Fa-f]{2}|u[0-9A-Fa-f]{4}|U[0-9A-Fa-f]{8}|.)/g, (whole, code) => {
    if (/^[xuU]/.test(code) && code.length > 1) return String.fromCodePoint(Number.parseInt(code.slice(1), 16));
    if (code in ESCAPES) return ESCAPES[code];
    throw new FrontmatterError(`unknown escape "${whole}" in a double-quoted value`);
  });
}

function foldLines(lines) {
  let out = '';
  let pendingBreaks = 0;
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed === '') {
      pendingBreaks += 1;
      continue;
    }
    if (out !== '') out += pendingBreaks > 0 ? '\n'.repeat(pendingBreaks) : ' ';
    out += trimmed;
    pendingBreaks = 0;
  }
  return out;
}

function parseQuoted(first, continuation, quote) {
  const joined = foldLines([first.slice(1), ...continuation]);
  let i = 0;
  let value = '';
  while (i < joined.length) {
    const ch = joined[i];
    if (quote === '"' && ch === '\\') {
      value += joined.slice(i, i + 2);
      i += 2;
      continue;
    }
    if (ch === quote) {
      if (quote === "'" && joined[i + 1] === "'") {
        value += "'";
        i += 2;
        continue;
      }
      const rest = joined.slice(i + 1).trim();
      if (rest !== '' && !rest.startsWith('#')) {
        throw new FrontmatterError(`text after the closing quote: "${rest.slice(0, 40)}"`);
      }
      return quote === '"' ? unescapeDoubleQuoted(value) : value;
    }
    value += ch;
    i += 1;
  }
  throw new FrontmatterError('a quoted value has no closing quote');
}

function parseBlockScalar(header, continuation) {
  const match = /^([|>])([+-]?)([1-9]?)\s*(?:#.*)?$/.exec(header);
  if (!match) throw new FrontmatterError(`malformed block scalar header "${header}"`);
  const [, style, chomp] = match;
  const contentLines = continuation.slice();
  while (contentLines.length > 0 && contentLines[contentLines.length - 1].trim() === '') contentLines.pop();
  const indent = Math.min(...contentLines.filter((l) => l.trim() !== '').map((l) => /^ */.exec(l)[0].length));
  const stripped = contentLines.map((l) => l.slice(Math.min(indent, l.length)));
  let value = style === '|' ? stripped.join('\n') : foldLines(stripped);
  if (chomp !== '-') value += '\n';
  return value;
}

function parsePlain(first, continuation) {
  const value = foldLines([first, ...continuation]);
  if (/^[-?:,[\]{}#&*!|>'"%@`]/.test(value) && !/^[-?:](?=\S)/.test(value)) {
    throw new FrontmatterError(`a plain value cannot start with "${value[0]}" (YAML reads it as an indicator)`);
  }
  if (/:\s/.test(value) || value.endsWith(':')) {
    throw new FrontmatterError('a plain value holds ": " (YAML rejects it: quote the value)');
  }
  if (/\s#/.test(value)) {
    throw new FrontmatterError('a plain value holds " #", which YAML reads as the start of a comment');
  }
  if (/^(?:true|false|yes|no|on|off|null|~|[-+]?\d[\d_]*(?:\.\d*)?(?:e[-+]?\d+)?)$/i.test(value)) {
    throw new FrontmatterError(`"${value}" is not read as a string by YAML (quote it)`);
  }
  return value;
}

function parseScalar(raw, continuation) {
  const first = raw.trim();
  if (first === '' && continuation.every((l) => l.trim() === '')) throw new FrontmatterError('empty value');
  if (first === '') throw new FrontmatterError('a nested mapping or list, not a string');
  if (first[0] === '|' || first[0] === '>') return parseBlockScalar(first, continuation);
  if (first[0] === '"' || first[0] === "'") return parseQuoted(first, continuation, first[0]);
  if (first[0] === '[' || first[0] === '{') throw new FrontmatterError('a flow collection, not a string (quote it)');
  if (/^- /.test(first)) throw new FrontmatterError('a list, not a string');
  return parsePlain(first, continuation);
}

function parseSkillFile(text) {
  const lines = text.split('\n');
  if (lines[0] !== '---') throw new FrontmatterError('line 1 is not "---" (Claude Code then reads no frontmatter)');
  const end = lines.indexOf('---', 1);
  if (end < 0) throw new FrontmatterError('no closing "---" line');
  const yaml = lines.slice(1, end);
  const fields = {};
  for (let i = 0; i < yaml.length; i += 1) {
    const line = yaml[i];
    if (/^\s*(?:#.*)?$/.test(line)) continue;
    if (line.includes('\t')) throw new FrontmatterError(`frontmatter line ${i + 2} holds a tab`);
    const match = /^([A-Za-z_][A-Za-z0-9_-]*):(?:[ ]+(.*))?$/.exec(line);
    if (!match) throw new FrontmatterError(`frontmatter line ${i + 2} is not "key: value": ${line.slice(0, 60)}`);
    const [, key, raw = ''] = match;
    if (Object.hasOwn(fields, key)) throw new FrontmatterError(`duplicate field "${key}"`);
    const continuation = [];
    while (i + 1 < yaml.length && (yaml[i + 1].trim() === '' || /^\s/.test(yaml[i + 1]))) {
      continuation.push(yaml[i + 1]);
      i += 1;
    }
    try {
      fields[key] = parseScalar(raw, continuation);
    } catch (error) {
      if (error instanceof FrontmatterError) throw new FrontmatterError(`field "${key}": ${error.message}`);
      throw error;
    }
  }
  const bodyLines = lines.slice(end + 1);
  return { fields, yamlText: yaml.join('\n'), body: bodyLines.join('\n'), bodyStartLine: end + 2 };
}

function lineCount(text) {
  if (text === '') return 0;
  const lines = text.split('\n');
  return lines[lines.length - 1] === '' ? lines.length - 1 : lines.length;
}

function lineAt(text, index) {
  return text.slice(0, index).split('\n').length;
}

function collapseWhitespace(text) {
  let flat = '';
  const origin = [];
  for (let i = 0; i < text.length; i += 1) {
    if (/\s/.test(text[i])) {
      if (flat.endsWith(' ')) continue;
      flat += ' ';
    } else {
      flat += text[i];
    }
    origin.push(i);
  }
  origin.push(text.length);
  return { flat, origin };
}

function firstMatch(collapsed, pattern) {
  const match = new RegExp(pattern.source, pattern.flags.replace('g', '')).exec(collapsed.flat);
  if (!match) return null;
  const index = collapsed.origin[match.index];
  const end = collapsed.origin[match.index + match[0].length - 1] + 1;
  return { index, end };
}

function resolvePatterns(rule, skill) {
  return rule.patterns.map((p) => (typeof p === 'function' ? p(skill) : p));
}

function ruleReport(body, rule, skill, limit) {
  const collapsed = collapseWhitespace(body);
  const missing = [];
  let lastEnd = 0;
  for (const pattern of resolvePatterns(rule, skill)) {
    const hit = firstMatch(collapsed, pattern);
    if (!hit) {
      missing.push(`${pattern} not found`);
      continue;
    }
    if (hit.end > limit) missing.push(`${pattern} first matches at character ${hit.index} (line ${lineAt(body, hit.index)})`);
    lastEnd = Math.max(lastEnd, hit.end);
  }
  return { missing, lastEnd };
}

function flowHeadingIndex(body) {
  const match = /^#{2,3}[ \t]+[^\n]*\bflow\b[^\n]*$/im.exec(body);
  return match ? match.index : null;
}

const skillDirs = listSkillDirs();

describe('skill folders', () => {
  test('.claude/skills holds build-plan and recalculate-plan, each with a SKILL.md (BRIEF §11)', () => {
    for (const skill of EXPECTED_SKILLS) {
      const file = path.join(SKILLS_ROOT, skill, 'SKILL.md');
      assert.ok(fs.existsSync(file), `${rel(file)} is missing`);
    }
  });
});

for (const skill of skillDirs) {
  const file = path.join(SKILLS_ROOT, skill, 'SKILL.md');
  const relFile = rel(file);
  if (!fs.existsSync(file)) continue;
  const text = readText(file);
  let parsed = null;
  let parseError = null;
  try {
    parsed = parseSkillFile(text);
  } catch (error) {
    if (!(error instanceof FrontmatterError)) throw error;
    parseError = error.message;
  }
  const needsParse = parseError ? { skip: `the frontmatter does not parse: ${parseError}` } : {};
  const fields = parsed?.fields ?? {};
  const body = parsed?.body ?? text;

  describe(`${relFile}: frontmatter`, () => {
    test('starts with "---" on line 1 and parses as YAML scalar fields (CC-SK-2, CC-SK-9)', () => {
      assert.equal(parseError, null, `${relFile}: ${parseError}`);
    });

    test('uses only name, description, when_to_use and argument-hint (DESIGN 11.1, CC-SK-6, CC-SK-8, CC-SK-9)', needsParse, () => {
      const extra = Object.keys(fields).filter((key) => !ALLOWED_FIELDS.has(key));
      assert.deepEqual(extra, [], `${relFile}: fields not allowed: ${extra.join(', ')}`);
      const forbidden = FORBIDDEN_FIELDS.filter((key) => Object.hasOwn(fields, key));
      assert.deepEqual(forbidden, [], `${relFile}: forbidden fields: ${forbidden.join(', ')}`);
    });

    test('has no context: fork, so the skill runs in the main conversation (BRIEF §4, CC-SK-6)', () => {
      const yamlText = parsed?.yamlText ?? text.split('\n---')[0];
      assert.doesNotMatch(yamlText, /^\s*context\s*:/m, `${relFile}: sets context`);
      assert.doesNotMatch(yamlText, /^\s*agent\s*:/m, `${relFile}: sets agent`);
    });

    test('name equals the folder name and meets the naming rules (CC-SK-2, CC-SK-4)', needsParse, () => {
      assert.equal(fields.name, skill, `${relFile}: name "${fields.name}" differs from the folder "${skill}"`);
      assert.match(fields.name, /^[a-z0-9]+(?:-[a-z0-9]+)*$/, `${relFile}: name is not lowercase-hyphenated`);
      assert.ok(fields.name.length <= MAX_NAME_CHARS, `${relFile}: name over ${MAX_NAME_CHARS} characters`);
      assert.doesNotMatch(fields.name, /anthropic|claude/i, `${relFile}: name uses a reserved word`);
    });

    test(`description plus when_to_use fits the ${MAX_LISTING_CHARS}-character skill listing (BRIEF §4, CC-SK-4)`, needsParse, () => {
      assert.equal(typeof fields.description, 'string', `${relFile}: no description`);
      const whenToUse = fields.when_to_use ?? '';
      const total =
        fields.description.length + (whenToUse === '' ? 0 : LISTING_SEPARATOR_CHARS + whenToUse.length);
      assert.ok(
        total <= MAX_LISTING_CHARS,
        `${relFile}: description (${fields.description.length}) + when_to_use (${whenToUse.length}) = ${total} characters`,
      );
    });

    test(`description is non-empty, at most ${MAX_DESCRIPTION_CHARS} characters, with no angle brackets (DESIGN 11.1, CC-SK-4)`, needsParse, () => {
      const description = fields.description ?? '';
      assert.ok(description.trim().length > 0, `${relFile}: empty description`);
      assert.ok(
        description.length <= MAX_DESCRIPTION_CHARS,
        `${relFile}: description is ${description.length} characters`,
      );
      for (const key of ['description', 'when_to_use']) {
        if (typeof fields[key] !== 'string') continue;
        assert.doesNotMatch(fields[key], /[<>]/, `${relFile}: ${key} holds "<" or ">" (shown as &lt; &gt;)`);
      }
    });

    test('description is third person, key use first, and says when to use the skill (DESIGN 11.1, CC-SK-4)', needsParse, () => {
      const description = fields.description ?? '';
      const firstWord = description.split(/\s+/)[0] ?? '';
      assert.match(firstWord, /^[A-Z][a-z]+s$/, `${relFile}: description starts "${firstWord}", not a third-person verb`);
      assert.doesNotMatch(description, /\b(?:I|me|my|we|our|us)\b/, `${relFile}: description uses the first person`);
      assert.doesNotMatch(description, /\b(?:you|your|yours)\b/i, `${relFile}: description uses the second person`);
      const firstSentence = description.split(/(?<=\.)\s/)[0];
      assert.match(firstSentence, /\bplan\b/i, `${relFile}: the first sentence does not name the plan`);
      assert.match(firstSentence, /\bHevy\b/, `${relFile}: the first sentence does not name Hevy`);
      assert.match(description, /\bUse (?:when|whenever|for)\b/, `${relFile}: description has no "Use when" clause`);
    });
  });

  describe(`${relFile}: size`, () => {
    test(`the body is under ${MAX_LINES} lines (BRIEF §4, CC-SK-3)`, () => {
      const lines = lineCount(body);
      assert.ok(lines < MAX_LINES, `${relFile}: body has ${lines} lines`);
    });

    test(`the whole file is under ${MAX_LINES} lines (BRIEF §4)`, () => {
      const lines = lineCount(text);
      assert.ok(lines < MAX_LINES, `${relFile}: file has ${lines} lines`);
    });

    test(`the body fits in ${COMPACTION_TOKENS} tokens (approximated as ${COMPACTION_CHARS} characters, chars / ${CHARS_PER_TOKEN}), so all of it survives compaction (DESIGN 11.1, CC-SK-3, CC-SK-7)`, () => {
      assert.ok(
        body.length <= COMPACTION_CHARS,
        `${relFile}: body is ${body.length} characters, about ${Math.ceil(body.length / CHARS_PER_TOKEN)} tokens`,
      );
    });
  });

  describe(`${relFile}: compaction-critical rules within the first ${COMPACTION_TOKENS} tokens (approximated as characters / ${CHARS_PER_TOKEN}; BRIEF §4, DESIGN 11.2, CC-SK-7)`, () => {
    const flowIndex = flowHeadingIndex(body);
    for (const rule of COMPACTION_CRITICAL) {
      test(`${rule.rule}: stated within the first ${COMPACTION_CHARS} characters of the body`, () => {
        const { missing } = ruleReport(body, rule, skill, COMPACTION_CHARS);
        assert.deepEqual(missing, [], `${relFile}, rule "${rule.rule}": ${missing.join('; ')}`);
      });

      test(`${rule.rule}: stated in the opening standing rules, before the flow (DESIGN 11.2)`, () => {
        const limit = flowIndex ?? COMPACTION_CHARS;
        const { missing } = ruleReport(body, rule, skill, limit);
        assert.deepEqual(missing, [], `${relFile}, rule "${rule.rule}" (flow starts at line ${flowIndex === null ? 'n/a' : lineAt(body, flowIndex)}): ${missing.join('; ')}`);
      });
    }
  });

  describe(`${relFile}: the other standing rules of DESIGN 11.2, before the flow`, () => {
    const flowIndex = flowHeadingIndex(body);
    for (const rule of OTHER_STANDING_RULES) {
      test(rule.rule, () => {
        const limit = Math.min(flowIndex ?? COMPACTION_CHARS, COMPACTION_CHARS);
        const { missing } = ruleReport(body, rule, skill, limit);
        assert.deepEqual(missing, [], `${relFile}, rule "${rule.rule}": ${missing.join('; ')}`);
      });
    }
  });

  if (CONFIRMATION_OPTIONS[skill]) {
    describe(`${relFile}: the write confirmation (DESIGN 11.3 step 9, 11.4 step 8)`, () => {
      test(`offers ${CONFIRMATION_OPTIONS[skill].map((o) => `"${o}"`).join(', ')}`, () => {
        const missing = CONFIRMATION_OPTIONS[skill].filter((label) => !body.includes(`"${label}"`));
        assert.deepEqual(missing, [], `${relFile}: confirmation options not named: ${missing.join(', ')}`);
      });
    });
  }

  if (skill === 'build-plan') {
    // D-063, BRIEF §10 (Stage 6 P8-F03): the opener, with the general-guidance sentence, is the first thing the body
    // says, before the standing rules, the reference table and the flow, so no path's first message starts without it.
    describe(`${relFile}: the opener comes first (D-063, Stage 6 P8-F03)`, () => {
      const OPENER = 'This is general fitness guidance, not medical advice.';
      test('the general-guidance sentence of the opener is in the body before every other section', () => {
        const at = body.indexOf(OPENER);
        assert.ok(at >= 0, `${relFile}: the opener's sentence "${OPENER}" is not in the body`);
        const headings = [...body.matchAll(/^##[ \t]+(.+)$/gm)];
        assert.ok(headings.length > 0, `${relFile}: the body has no sections`);
        const own = headings.filter((h) => h.index < at);
        assert.equal(own.length, 1, `${relFile}: the opener sits under ${own.length} section headings before it (${own.map((h) => h[1]).join(', ')}), not under the first one`);
        assert.match(own[0][1], /first message|opener/i, `${relFile}: the first section is "${own[0][1]}", not the opener`);
        for (const later of [/^##[ \t]+Standing rules/m, /^##[ \t]+Where the detail is/m, /^##[ \t]+Flow/m]) {
          const match = later.exec(body);
          assert.ok(match && match.index > at, `${relFile}: ${later} comes before the opener`);
        }
      });
    });
  }

  if (skill === 'recalculate-plan') {
    describe(`${relFile}: arguments (DESIGN 11.1)`, () => {
      test('declares argument-hint "[plan-id]" and reads $ARGUMENTS', needsParse, () => {
        assert.equal(fields['argument-hint'], '[plan-id]', `${relFile}: argument-hint is ${JSON.stringify(fields['argument-hint'])}`);
        assert.match(body, /\$ARGUMENTS\b/, `${relFile}: the body never reads $ARGUMENTS`);
      });
    });
  }
}
