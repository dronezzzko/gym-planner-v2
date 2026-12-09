// Skill trigger-evaluation record check (BRIEF §11 "usable both as a slash command and from natural language";
// requirements R-11-004 and R-11-005; PLATFORM-FACTS 4.5 "Evaluating skills"). The record is
// test/skills/trigger-eval.md, written from fresh headless `claude -p` sessions; this test does not run Claude Code.
//
// Readings:
// - "Every should-trigger prompt passed for at least 80%" is read per prompt: each should-trigger prompt loaded its
//   expected skill in at least 80% of its runs (which also makes each skill's share of passing runs at least 80%).
// - "Every should-not prompt never triggered" is read per run: no run of a should-not-trigger prompt loaded build-plan
//   or recalculate-plan.
// - The record is evidence only for the descriptions it tested, so it carries a SHA-256 fingerprint of each skill's
//   raw `name`, `description` and `when_to_use` frontmatter values; when either skill's values change, this test fails
//   until the evaluation is run again.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
const RECORD = path.join(REPO_ROOT, 'test', 'skills', 'trigger-eval.md');
const SKILLS = ['build-plan', 'recalculate-plan'];
const NONE = 'none';
const EXPECTED_VALUES = new Set([...SKILLS, NONE]);
const MIN_SHOULD_TRIGGER = 8;
const MIN_SHOULD_NOT = 6;
const MIN_PASS_SHARE = 0.8;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SKILL_CALL = /Skill\(([^)]+)\)/g;

const text = fs.readFileSync(RECORD, 'utf8');

/** The body of the `## <heading>` section, up to the next `## ` heading. */
function section(heading) {
  const parts = text.split(/^## /m);
  const found = parts.find((part) => part.split('\n', 1)[0].trim() === heading);
  assert.ok(found, `the record has a "## ${heading}" section`);
  return found.slice(found.indexOf('\n') + 1);
}

/** The rows of the first Markdown table in a section, as arrays of trimmed cells; checks the column count. */
function table(heading, columns) {
  const lines = section(heading).split('\n').filter((line) => line.startsWith('|'));
  assert.ok(lines.length >= 2, `"## ${heading}" has a table`);
  const cells = (line) => line.split('|').slice(1, -1).map((cell) => cell.trim());
  assert.deepEqual(cells(lines[0]).length, columns.length, `"## ${heading}" table has ${columns.length} columns`);
  columns.forEach((column, i) => assert.match(cells(lines[0])[i], column, `"## ${heading}" column ${i + 1}`));
  assert.match(lines[1], /^\|(?:\s*:?-+:?\s*\|)+$/, `"## ${heading}" table has a separator row`);
  return lines.slice(2).map((line, i) => {
    const row = cells(line);
    assert.equal(row.length, columns.length, `"## ${heading}" row ${i + 1} has ${columns.length} cells: ${line}`);
    return row;
  });
}

function field(label, pattern) {
  const match = section('Method').match(new RegExp(`^- ${label}: (${pattern.source})`, 'm'));
  assert.ok(match, `the Method section states "${label}"`);
  return match[1];
}

/** SHA-256 of the raw `name`, `description` and `when_to_use` values (the text after `key: `), joined by newlines. */
function fingerprint(skill) {
  const lines = fs.readFileSync(path.join(REPO_ROOT, '.claude', 'skills', skill, 'SKILL.md'), 'utf8').split(/\r?\n/);
  assert.equal(lines[0], '---', `${skill} SKILL.md starts with frontmatter`);
  const end = lines.indexOf('---', 1);
  assert.ok(end > 0, `${skill} SKILL.md frontmatter is closed`);
  const values = {};
  for (const line of lines.slice(1, end)) {
    const colon = line.indexOf(': ');
    if (colon > 0) values[line.slice(0, colon)] = line.slice(colon + 2);
  }
  for (const key of ['name', 'description', 'when_to_use']) assert.ok(values[key], `${skill} frontmatter has ${key}`);
  return createHash('sha256').update([values.name, values.description, values.when_to_use].join('\n')).digest('hex');
}

const runsPerPrompt = Number(field('Runs per prompt', /\d+/));
const results = table('Results', [/^ID$/, /^Prompt$/, /^Expected$/, /^Observed/, /^Passed$/, /^Result$/]).map(
  ([id, prompt, expected, observed, passed, result]) => ({
    id, prompt, expected, observed: observed.split(',').map((s) => s.trim()), passed, result,
  }),
);
const passingRuns = (row) => row.observed.filter((skill) => skill === row.expected).length;
const shouldTrigger = (skill) => results.filter((row) => row.expected === skill);
const shouldNot = results.filter((row) => row.expected === NONE);

describe('skill trigger-evaluation record (test/skills/trigger-eval.md)', () => {
  test('states the date, Claude Code version, model, runs per prompt and a fresh, write-free headless command', () => {
    const date = field('Date', /\d{4}-\d{2}-\d{2}/);
    assert.equal(new Date(`${date}T00:00:00Z`).toISOString().slice(0, 10), date, 'the date is a real calendar date');
    field('Claude Code', /\d+\.\d+\.\d+/);
    field('Model', /\S+/);
    assert.ok(Number.isInteger(runsPerPrompt) && runsPerPrompt >= 1, 'at least one run per prompt');
    const command = section('Method').match(/`(claude -p "<prompt>"[^`]*)`/);
    assert.ok(command, 'the Method section gives the claude -p command');
    const flags = command[1];
    for (const flag of ['--output-format json', '--max-turns 2', '--session-id']) assert.ok(flags.includes(flag), `command has ${flag}`);
    assert.match(flags, /--allowedTools Skill$/, 'Skill is the only pre-approved tool');
    assert.match(flags, /--permission-mode (dontAsk|plan)\b/, 'a permission mode that denies unapproved tools');
    assert.doesNotMatch(flags, /--resume|--continue|(?:^|\s)-c(?:\s|$)|--dangerously-skip-permissions|bypassPermissions/, 'fresh, guarded sessions');
  });

  test('its fingerprints match both skills\' current name, description and when_to_use', () => {
    const rows = table('Descriptions tested', [/^Skill$/, /^Fingerprint$/]);
    assert.deepEqual(rows.map(([skill]) => skill).sort(), [...SKILLS].sort(), 'one fingerprint per skill');
    for (const [skill, recorded] of rows) {
      assert.equal(recorded, fingerprint(skill), `${skill}'s frontmatter changed since the evaluation; run it again`);
    }
  });

  test('every result row is well formed and its Passed and Result cells follow from its runs', () => {
    assert.ok(results.length > 0, 'the Results table has rows');
    assert.equal(new Set(results.map((row) => row.id)).size, results.length, 'prompt IDs are unique');
    assert.equal(new Set(results.map((row) => row.prompt.toLowerCase())).size, results.length, 'prompts are unique');
    for (const row of results) {
      assert.ok(row.prompt.length > 0 && !row.prompt.startsWith('/'), `${row.id}: a natural-language prompt, not a slash command`);
      assert.ok(EXPECTED_VALUES.has(row.expected), `${row.id}: expected is build-plan, recalculate-plan or none`);
      assert.equal(row.observed.length, runsPerPrompt, `${row.id}: one observed skill per run`);
      for (const skill of row.observed) assert.ok(EXPECTED_VALUES.has(skill), `${row.id}: observed "${skill}"`);
      assert.equal(row.passed, `${passingRuns(row)}/${runsPerPrompt}`, `${row.id}: Passed counts the matching runs`);
      const ok = row.expected === NONE ? passingRuns(row) === runsPerPrompt : passingRuns(row) / runsPerPrompt >= MIN_PASS_SHARE;
      assert.equal(row.result, ok ? 'pass' : 'fail', `${row.id}: Result follows the pass rule`);
    }
  });

  test(`has at least ${MIN_SHOULD_TRIGGER} should-trigger prompts per skill and ${MIN_SHOULD_NOT} should-not-trigger prompts`, () => {
    for (const skill of SKILLS) {
      assert.ok(shouldTrigger(skill).length >= MIN_SHOULD_TRIGGER, `${skill}: ${shouldTrigger(skill).length} should-trigger prompts`);
    }
    assert.ok(shouldNot.length >= MIN_SHOULD_NOT, `${shouldNot.length} should-not-trigger prompts`);
  });

  test('every should-trigger prompt loaded its skill in at least 80% of its runs', () => {
    for (const skill of SKILLS) {
      const rows = shouldTrigger(skill);
      for (const row of rows) {
        assert.ok(passingRuns(row) / runsPerPrompt >= MIN_PASS_SHARE, `${row.id} "${row.prompt}": ${row.passed} (observed ${row.observed.join(', ')})`);
      }
      const share = rows.reduce((sum, row) => sum + passingRuns(row), 0) / (rows.length * runsPerPrompt);
      assert.ok(share >= MIN_PASS_SHARE, `${skill}: ${Math.round(share * 100)}% of should-trigger runs passed`);
    }
  });

  test('no should-not-trigger prompt ever loaded either skill', () => {
    for (const row of shouldNot) {
      assert.deepEqual(row.observed.filter((skill) => skill !== NONE), [], `${row.id} "${row.prompt}" triggered a skill`);
    }
  });

  test('the Totals table matches the Results table', () => {
    const groups = {
      'build-plan should-trigger': shouldTrigger('build-plan'),
      'recalculate-plan should-trigger': shouldTrigger('recalculate-plan'),
      'should-not-trigger': shouldNot,
      all: results,
    };
    const rows = table('Totals', [/^Group$/, /^Prompts$/, /^Prompts passed$/, /^Runs$/, /^Runs passed$/]);
    assert.deepEqual(rows.map(([group]) => group), Object.keys(groups), 'one totals row per group, all last');
    for (const [group, prompts, promptsPassed, runs, runsPassed] of rows) {
      const list = groups[group];
      assert.deepEqual(
        [prompts, promptsPassed, runs, runsPassed].map(Number),
        [list.length, list.filter((row) => row.result === 'pass').length, list.length * runsPerPrompt,
          list.reduce((sum, row) => sum + passingRuns(row), 0)],
        `${group} totals`,
      );
    }
  });

  test('the Runs table has one fresh session per prompt run, and its tool calls agree with the observed skill', () => {
    const rows = table('Runs', [/^Run$/, /^Session$/, /^Tool calls$/, /^End$/]);
    assert.equal(rows.length, results.length * runsPerPrompt, 'one row per prompt run');
    assert.equal(new Set(rows.map(([, session]) => session)).size, rows.length, 'every run has its own session');
    const byRun = new Map(rows.map((row) => [row[0], row]));
    assert.equal(byRun.size, rows.length, 'run labels are unique');
    for (const row of results) {
      row.observed.forEach((observed, i) => {
        const label = `${row.id}#${i + 1}`;
        const run = byRun.get(label);
        assert.ok(run, `the Runs table lists ${label}`);
        const [, session, tools, end] = run;
        assert.match(session, UUID, `${label}: session id`);
        assert.ok(end.length > 0, `${label}: how the session ended`);
        const firstPlanSkill = [...tools.matchAll(SKILL_CALL)].map((m) => m[1]).find((skill) => SKILLS.includes(skill)) ?? NONE;
        assert.equal(firstPlanSkill, observed, `${label}: tool calls "${tools}" against observed ${observed}`);
      });
    }
  });
});
