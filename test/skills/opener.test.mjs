// The skills' opener as engine output (D-063, BRIEF §10 "say so once, briefly"; Stage 6 P8-F03, its recurrence in
// p5-returning, and LR-01).
//
// P8-F03: build-plan's first message skipped the general-guidance opener about one session in four, although it was
// the first section of SKILL.md. LR-01: a recalculate-plan conversation never said it. The opener now has a
// structural carrier: `doctor`, the first command both skills run on every path, prints each skill's opener as
// `data.opener` (engine/commands/doctor.mjs, OPENERS), and each skill begins its first message with it word for word.
// These tests hold the skill text to that: the opener section comes first and names the engine field, step 1 points
// at it, the build-plan fallback for a `doctor` without JSON is the engine's own text, interview batch (a) (the
// message that lapsed) begins with it, and the shared docs describe it.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { GENERAL_GUIDANCE_SENTENCE, OPENERS } from '../../engine/commands/doctor.mjs';

const REPO_ROOT = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
const SKILLS = ['build-plan', 'recalculate-plan'];

function read(rel) {
  return fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8').replace(/\r\n/g, '\n');
}

function collapse(text) {
  return text.replace(/\s+/g, ' ');
}

/** The body after the frontmatter. */
function bodyOf(text) {
  const match = /^---\n[\s\S]*?\n---\n/.exec(text);
  return match ? text.slice(match[0].length) : text;
}

/** The text of the `##` section whose heading matches, up to the next `##` heading. */
function section(text, heading) {
  const headings = [...text.matchAll(/^##[ \t]+(.+)$/gm)];
  const at = headings.findIndex((h) => heading.test(h[1]));
  assert.ok(at >= 0, `no "## ${heading}" section`);
  const end = at + 1 < headings.length ? headings[at + 1].index : text.length;
  return text.slice(headings[at].index, end);
}

/** The flow's step 1, from its heading or numbered item to step 2. */
function stepOne(body, skill) {
  const start = skill === 'build-plan' ? body.indexOf('1. **Check.**') : body.indexOf('### 1. Check');
  const end = skill === 'build-plan' ? body.indexOf('2. **Connect.**') : body.indexOf('### 2.');
  assert.ok(start >= 0 && end > start, `${skill}: step 1 not found`);
  return body.slice(start, end);
}

for (const skill of SKILLS) {
  const rel = `.claude/skills/${skill}/SKILL.md`;
  const body = bodyOf(read(rel));
  const field = `data.opener["${skill}"]`;

  describe(`${rel}: the first message opens with doctor's ${field}`, () => {
    test('the engine prints an opener for this skill', () => {
      assert.equal(typeof OPENERS[skill], 'string');
      assert.ok(OPENERS[skill].endsWith(GENERAL_GUIDANCE_SENTENCE));
    });

    test('the first section is the opener, before the standing rules and the flow, and names the engine field', () => {
      const headings = [...body.matchAll(/^##[ \t]+(.+)$/gm)];
      assert.equal(headings[0]?.[1], 'The opener', `${rel}: the first section is "${headings[0]?.[1]}"`);
      const opener = section(body, /^The opener$/);
      assert.ok(opener.includes(`\`${field}\``), `${rel}: the opener section does not name \`${field}\``);
      assert.match(collapse(opener), /word for word/, `${rel}: the opener is quoted word for word`);
      assert.match(collapse(opener), /every path/, `${rel}: on every path`);
      assert.match(collapse(opener), /message that ends your first turn/, `${rel}: in the message the user reads`);
      assert.match(collapse(opener), /red flag/, `${rel}: only a red flag's words may come before it (safety first)`);
      assert.ok(collapse(opener).includes(GENERAL_GUIDANCE_SENTENCE), `${rel}: the fallback keeps the sentence`);
    });

    test('step 1 runs doctor and points at the field, so the opener is read where doctor\'s output is', () => {
      const step = collapse(stepOne(body, skill));
      assert.match(step, /node engine\/cli\.mjs doctor/);
      assert.ok(step.includes(`\`${field}\` opens your first message`), `${rel}: step 1 does not point at \`${field}\``);
    });

    test('the safety rule says the opener gives the disclaimer once, and no other place repeats it', () => {
      assert.match(collapse(body), /\*\*Safety\.\*\* The opener \(above\) gives the disclaimer once\./);
      const count = collapse(body).split(GENERAL_GUIDANCE_SENTENCE).length - 1;
      assert.equal(count, 1, `${rel}: the sentence appears ${count} times`);
    });
  });
}

describe('build-plan: the fallback for a doctor without JSON is the engine\'s own opener (D-063)', () => {
  test('the opener section quotes OPENERS["build-plan"] exactly', () => {
    const opener = collapse(section(bodyOf(read('.claude/skills/build-plan/SKILL.md')), /^The opener$/));
    assert.ok(opener.includes(`"${OPENERS['build-plan']}"`), 'the quoted fallback differs from doctor\'s opener');
  });
});

describe('build-plan reference/interview.md: batch (a), the message that lapsed (P8-F03, P5), begins with the opener', () => {
  const text = read('.claude/skills/build-plan/reference/interview.md');

  test('section 3 says so before its first question', () => {
    const batch = section(text, /^3\. Batch \(a\)/);
    const at = batch.indexOf('`data.opener["build-plan"]`');
    assert.ok(at >= 0, 'section 3 does not name doctor\'s data.opener["build-plan"]');
    assert.ok(at < batch.indexOf('**a1.'), 'the opener comes after the first question');
    assert.match(collapse(batch.slice(0, batch.indexOf('**a1.'))), /first message/);
  });

  test('section 5 keeps its check for the sentence, pointing at the same field', () => {
    const batch = collapse(section(text, /^5\. Batch \(c\)/));
    assert.ok(batch.includes('`data.opener["build-plan"]`'));
    assert.ok(batch.includes(`"${GENERAL_GUIDANCE_SENTENCE}"`));
  });
});

describe('the shared docs describe the opener doctor prints', () => {
  test('docs/skills/safety.md section 1: the sentence, said once, ends the opener of data.opener', () => {
    const rules = collapse(section(read('docs/skills/safety.md'), /^1\. Rules that always hold$/));
    assert.ok(rules.includes(`"${GENERAL_GUIDANCE_SENTENCE}"`));
    assert.match(rules, /`doctor` prints for each skill \(`data\.opener`\)/);
    assert.match(rules, /One sentence, once; no further disclaimers\./);
  });

  test('docs/skills/engine.md: the doctor row documents opener for both skills', () => {
    const row = read('docs/skills/engine.md').split('\n').find((line) => line.startsWith('| `doctor` |'));
    assert.ok(row, 'engine.md has no doctor row');
    assert.match(row, /`opener` \(first\): `\{"build-plan": text, "recalculate-plan": text\}`/);
    assert.match(row, /printed on every outcome/);
  });
});

// Stage 6 tail and verification (D-086; findings P1T-01, N19, P4T-01, P5T-01, P6T-01, P4V-01). The opener lapsed in about
// one session in two once the clause "(text between commands may not be shown)" was dropped from the opener sections:
// the model said the opener between commands, where a headless run does not record it, and ended its first turn
// without it. The nothing-new path of recalculate-plan still lapsed once after the clause was restored, because its
// step told the model to "say" its line with no place relative to the opener. These tests keep both in place.
describe('the opener heads the message that ends the first turn, on every path (D-086)', () => {
  for (const skill of SKILLS) {
    test(`${skill}: the opener section keeps the clause that places it in the first turn's last message`, () => {
      const opener = collapse(section(bodyOf(read(`.claude/skills/${skill}/SKILL.md`)), /^The opener$/));
      assert.ok(opener.includes('It heads the message that ends your first turn (text between commands may not be shown).'),
        `${skill}: the opener section lost "(text between commands may not be shown)"`);
      assert.match(opener, /Never repeat it later\./, `${skill}: the opener section no longer says it is said once`);
    });
  }

  test('recalculate-plan: the nothing-new step says its line after the opener, not in its place', () => {
    const body = collapse(bodyOf(read('.claude/skills/recalculate-plan/SKILL.md')));
    const at = body.indexOf('- **Nothing new** (`nothingNew`):');
    assert.ok(at >= 0, 'the nothing-new step is missing');
    const step = body.slice(at, at + 200);
    assert.match(step, /^- \*\*Nothing new\*\* \(`nothingNew`\): after the opener, say "Nothing new since your last run;/,
      'the nothing-new step does not place its line after the opener');
  });
});
