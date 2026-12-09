// The skills' wording for the final coach reviews' skill-side findings (Stage 7 final round), read against the engine
// and the rules where they decide what the skill may say, so the texts and the engine cannot drift apart unnoticed.
//
// - P7-S7-03 (BRIEF §2 never fabricate, §1 careful coach): a skill invented how long a knee had ached ("about two
//   weeks") and applied safety.md's couple-of-weeks rule to it. The shared safety text now states that nothing about
//   the user's condition is said unless the user said it or the plan records it with a date, that its duration rule
//   applies only to a duration the user gave, and that otherwise the skill asks; the check-in follow-ups say the same.
// - P11F-01 (BRIEF §9 "ask why, then swap"): a skipped exercise whose station is busy was told a swap is impossible
//   because the one swap the SKIP proposal priced did not fit, while other exercises passed. preview-apply.md now
//   offers the priced swap and, when it is blocked, the shortlist's options as a swap request (which the engine tries
//   named pick first, then its own swaps), and says no swap fits only from an empty shortlist or the request's
//   NO_ELIGIBLE_SWAP.
// - The notes refresh (P2X-01, P4S7-01, P5S7-01, P6S-01, skill side): the engine gives `notesOutdated` as a count with
//   no reason, and skills told users the lines came from "an older version of the planner's data". The question now
//   gives only what the count means, never an older-text or safety reason, and never claims a refresh the preview's
//   `notes` do not show.
// - P7-S7-01 (BRIEF §9 "below the range in consecutive sessions: reduce the load", §1): a local-only plan's linear main
//   lifts have no step-back rule the lifter can see, and recalculate-plan never sees their logged sets. build-plan's
//   local-only hand-over now says the rule in plain words, with the number of sessions and the size of the drop read
//   from the shipped rules (progression.linear failsToReset and resetBp), so the words follow the rules.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
const SAFETY = 'docs/skills/safety.md';
const RECALC_SKILL = '.claude/skills/recalculate-plan/SKILL.md';
const CHECKIN = '.claude/skills/recalculate-plan/reference/checkin.md';
const PREVIEW_APPLY = '.claude/skills/recalculate-plan/reference/preview-apply.md';
const SAVING = '.claude/skills/build-plan/reference/saving.md';

function read(rel) {
  return fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8').replace(/\r\n/g, '\n');
}

/** One space for every run of white space, so a rule may wrap lines. */
function collapse(text) {
  return text.replace(/\s+/g, ' ');
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** The section under `## <heading>` up to the next `## `. */
function section(text, heading, rel) {
  const start = text.search(new RegExp(`^## ${escapeRegExp(heading)}`, 'm'));
  assert.ok(start >= 0, `${rel} has no section "${heading}"`);
  const rest = text.slice(start + 1);
  const next = rest.search(/^## /m);
  return next < 0 ? text.slice(start) : text.slice(start, start + 1 + next);
}

/** The list item, paragraph or table row that starts with `opening` (after any indent), up to the next item, row,
 * heading or blank line at the same or a lower indent, white space collapsed. */
function item(text, opening, rel) {
  const lines = text.split('\n');
  const at = lines.findIndex((line) => line.trimStart().startsWith(opening));
  assert.ok(at >= 0, `${rel} has no item opening with ${JSON.stringify(opening)}`);
  const indent = lines[at].length - lines[at].trimStart().length;
  const out = [lines[at]];
  for (const line of lines.slice(at + 1)) {
    const own = line.length - line.trimStart().length;
    if (line.trim() === '' || /^\s*(#|\|)/.test(line) || (own <= indent && /^\s*(-|\d+\.|\*\*)/.test(line))) break;
    out.push(line);
  }
  return collapse(out.join('\n'));
}

/** The SKILL.md body (after the frontmatter). */
function bodyOf(text) {
  const lines = text.split('\n');
  const end = lines.indexOf('---', 1);
  return lines.slice(end + 1).join('\n');
}

/** The body of `function <name>(` in a source file, up to its closing brace at the start of a line. */
function functionBody(rel, name) {
  const source = read(rel);
  const start = source.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${rel} has no function ${name}`);
  return source.slice(start, source.indexOf('\n}\n', start));
}

/** Every Markdown file of both skills (recursively) and of docs/skills: the texts that teach the skills. */
function skillTexts() {
  const out = [];
  const walk = (rel) => {
    for (const entry of fs.readdirSync(path.join(REPO_ROOT, rel), { withFileTypes: true })) {
      const child = `${rel}/${entry.name}`;
      if (entry.isDirectory()) walk(child);
      else if (entry.name.endsWith('.md')) out.push(child);
    }
  };
  walk('.claude/skills/build-plan');
  walk('.claude/skills/recalculate-plan');
  walk('docs/skills');
  return out.sort();
}

/** The sentences of a Markdown text, white space collapsed (blocks split at blank lines, headings, list items, table
 * rows and quotes, then at a full stop followed by a capital, a quote, a backtick or a bracket). */
function sentences(text) {
  const blocks = [];
  let current = [];
  for (const line of text.split('\n')) {
    if (line.trim() === '' || /^\s*(#|\||[-*] |\d+\. )/.test(line)) {
      if (current.length > 0) blocks.push(current.join(' '));
      current = line.trim() === '' ? [] : [line];
      continue;
    }
    current.push(line.replace(/^\s*>\s?/, ''));
  }
  if (current.length > 0) blocks.push(current.join(' '));
  return blocks.flatMap((block) => collapse(block).split(/(?<=\.)\s+(?=[A-Z"`*(])/)).filter((s) => s.trim() !== '');
}

const NUMBER_WORDS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six'];

// ---------------------------------------------------------------------------------------------------------------
// P7-S7-03: nothing about the user's condition is invented; the duration rule needs a duration the user gave.

describe('P7-S7-03: no fact about the user\'s condition unless the user said it or the plan records it with a date', () => {
  const safety = read(SAFETY);
  const always = collapse(section(safety, '1. ', SAFETY));
  const pain = collapse(section(safety, '5. ', SAFETY));

  test(`${SAFETY} section 1 states the rule among the rules that always hold`, () => {
    assert.match(always, /Never invent a fact about the user's condition\./);
    assert.match(always, /Say how long a problem has lasted, when it began, how it is changing or anything else about it only when the user said it \(now, or in an answer the plan records\) or the plan records it with a date/);
    assert.match(always, /never work a duration out from the dates of earlier runs or check-ins/);
    assert.match(always, /A cautious guess is still invented/);
    assert.match(always, /applies only to a duration the user gave: when it matters and they have not said, ask/);
  });

  test(`${SAFETY} section 5: the couple-of-weeks rule applies only to a duration the user gave, otherwise ask`, () => {
    const rule = /Pain that keeps coming back for more than a couple of weeks is worth having assessed \([^)]*\)\. ([^.]*)\./.exec(pain);
    assert.ok(rule, `${SAFETY} section 5 no longer gives the couple-of-weeks rule as read here`);
    assert.match(rule[1], /^Apply this only to a duration the user gave: never one worked out from the plan's or the runs' dates; when you do not know how long it has been, ask \(section 1\)$/);
  });

  test(`${CHECKIN} section 4: what the skill says back about any pain answer, a pain-hold region's included`, () => {
    const back = item(section(read(CHECKIN), '4. ', CHECKIN), '**What you say back**', CHECKIN);
    assert.match(back, /a pain-hold region's \(section 2\) included: only what the user said \(now, or in an answer the plan records\) or the plan records with a date/);
    assert.match(back, /Never state how long a problem has lasted, when it began or how it is changing unless they told you/);
    assert.match(back, /ask how long it has been, and advise from their answer/);
  });

  test('both skills read the safety text before a pain or health question', () => {
    assert.match(collapse(bodyOf(read(RECALC_SKILL))), /Read `\$\{CLAUDE_PROJECT_DIR\}\/docs\/skills\/safety\.md` before the check-in/);
    assert.match(collapse(bodyOf(read('.claude/skills/build-plan/SKILL.md'))), /Read `\$\{CLAUDE_PROJECT_DIR\}\/docs\/skills\/safety\.md` before the health and injury questions/);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// P11F-01: a skipped exercise at a busy or missing station is offered a swap while one can still fit.

describe('P11F-01: a skip at a busy or missing station is offered a swap, never told one is impossible from a blocked SWAP', () => {
  const preview = read(PREVIEW_APPLY);
  const row = item(section(preview, '3. ', PREVIEW_APPLY), '| `SKIP` |', PREVIEW_APPLY);
  const skip = item(section(preview, '3. ', PREVIEW_APPLY), '- `SKIP` for a busy or missing station', PREVIEW_APPLY);
  const swaps = functionBody('engine/progress/recalculate.mjs', 'applySwapRequests');
  const shortlist = read('engine/commands/shortlist.mjs');

  test('the engine tries a requested exercise first, then its own swaps, and the shortlist lists exercises beyond them', () => {
    assert.match(swaps, /if \(requested && poolFailure\(run, requested\) === null[^\n]*candidates\.push\(requested\)/);
    assert.match(swaps, /for \(const e of swapCandidates\(run, entry, session, slot, cause\)\) if \(!candidates\.includes\(e\)\) candidates\.push\(e\)/);
    assert.match(swaps, /for \(const e of candidates\) \{\s*const blocked = optionBlock\(/);
    assert.match(shortlist, /\[--reason pain\|equipment\|dislike\|other\]/);
    assert.match(functionBody('engine/commands/shortlist.mjs', 'entryCandidates'), /consider\(r\.entry\.id, \[SAME_MUSCLE\]\)/);
  });

  test(`${PREVIEW_APPLY} section 3's SKIP row sends a busy station or a dislike to the swap and the bullet below`, () => {
    assert.match(row, /Busy or missing equipment, or a dislike: a swap is the way forward, and never call one impossible from a blocked `SWAP` alone \(see below\)/);
  });

  test('a passing SWAP is offered by the exercise its swapTo names', () => {
    assert.match(skip, /A passing `SWAP` names in `swapTo` the exercise the planner priced: lead with it and name that exercise/);
  });

  test('a blocked SWAP leads to the shortlist and a swap request, and "no swap fits" needs an empty shortlist or NO_ELIGIBLE_SWAP', () => {
    assert.match(skip, /never tell the user a swap is impossible from it/);
    assert.ok(skip.includes('`node engine/cli.mjs shortlist --plan <id> --slot <key> --reason equipment` (`--reason dislike` for a dislike)'), skip);
    assert.match(skip, /A swap picked there is a `SWAP` request with that reason and the picked `entryId` \(reference\/checkin\.md section 5\)/);
    assert.match(skip, /a named pick is tried first, then the planner's own swaps/);
    assert.match(skip, /Say that no swap fits only when that shortlist is empty or the request's `NO_ELIGIBLE_SWAP` says so/);
    assert.match(skip, /\(section 6, "Requested swaps"\)/);
  });

  test('no recalculate-plan text says only dropping or removing is possible for a skipped exercise', () => {
    const problems = [];
    for (const rel of skillTexts().filter((r) => r.startsWith('.claude/skills/recalculate-plan'))) {
      for (const sentence of sentences(read(rel))) {
        if (/\bSKIP\b|\bskipped exercise\b/.test(sentence) && /\bonly (?:dropping|drop|removing)\b.*\bpossible\b/i.test(sentence)) problems.push(`${rel}: ${sentence}`);
      }
    }
    assert.deepEqual(problems, []);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// The notes refresh: the engine's count, and no reason the engine does not give.

describe('the notes refresh is offered with the engine\'s meaning only, never an older-text or safety reason (P2X-01, P4S7-01, P5S7-01, P6S-01)', () => {
  const preview = read(PREVIEW_APPLY);
  const refresh = item(section(preview, '6. ', PREVIEW_APPLY), '- **The notes refresh**', PREVIEW_APPLY);

  test('the engine gives notesOutdated as a bare count on a recalculation preview', () => {
    const source = read('engine/commands/recalc-preview.mjs');
    assert.match(source, /out\.notesOutdated \+= 1;/);
    assert.match(source, /notesOutdated: x\.notesOutdated \?\? 0/);
  });

  test(`${RECALC_SKILL} step 7 points the offer to section 6 and keeps its labels`, () => {
    const body = collapse(bodyOf(read(RECALC_SKILL)));
    assert.match(body, /When `notesOutdated` is above 0, offer once to refresh the HOW and SWAP lines \(section 6; "Refresh notes" \/ "Keep them"\)/);
  });

  test(`${PREVIEW_APPLY} section 6 words the question from the count and forbids the invented reasons`, () => {
    assert.match(refresh, /the engine gives a count and no reason: on that many exercises a HOW \(setup and cues\) or SWAP line would read differently if the planner wrote it again now/);
    assert.match(refresh, /give a reason only where the engine's output names one: never "older planner text", "an older version of the planner's data", wording that is out of date, or a safety reason/);
    assert.match(refresh, /No safety change waits for this question: the planner rewrites such a line by itself/);
  });

  test('after a refresh only the changes the new preview shows are reported', () => {
    assert.match(refresh, /After "Refresh notes", report only the HOW and SWAP changes the new preview's `notes` show; when it shows none, say that no line changed, never that the lines were refreshed/);
  });

  test('no skill text gives an older planner version or older text as the reason for the refresh, outside a "never"', () => {
    const problems = [];
    for (const rel of skillTexts()) {
      for (const sentence of sentences(read(rel))) {
        const match = /\bolder (?:planner|version of the planner)|\bolder (?:wording|notes?|lines?)\b/i.exec(sentence);
        if (match && !/\bnever\b/i.test(sentence.slice(0, match.index))) problems.push(`${rel}: ${sentence}`);
      }
    }
    assert.deepEqual(problems, []);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// P7-S7-01: the linear step-back of a local-only plan, in the lifter's hands.

describe(`P7-S7-01: ${SAVING}'s local-only hand-over gives the linear step-back rule in plain words`, () => {
  const rules = JSON.parse(read('data/rules.json'));
  const linear = rules.parameters['progression.linear'].value;
  const EN = JSON.parse(read('data/notes/en.json')).phrases;
  const handover = section(read(SAVING), '11. ', SAVING);
  const local = handover.slice(handover.indexOf('**A local-only plan**'));
  const itemThree = item(local, '- Item 3:', SAVING);

  test('the engine resets a linear lift after two short sessions in a row, to about 90% of the load', () => {
    assert.equal(linear.failsToReset, 2, `progression.linear.failsToReset is ${linear.failsToReset}: the hand-over's words follow it`);
    assert.equal(linear.resetBp, 9000, `progression.linear.resetBp is ${linear.resetBp}: the hand-over's words follow it`);
    const decide = functionBody('engine/progress/decide.mjs', 'decideLinear');
    assert.match(decide, /const fail = x\.S\.some\(\(s\) => s\.reps < reps\);/);
    assert.match(decide, /if \(tf >= lin\.failsToReset\)/);
    assert.match(decide, /const to = reduced\(A, lin\.resetBp, env\);/);
    // `reduced` takes the lighter of the scaled load and one weight step down, so the drop is at least one step.
    const reduced = functionBody('engine/progress/decide.mjs', 'reduced');
    assert.match(reduced, /const step = easierG\(A, env\.lctx\);/);
    assert.match(reduced, /candidates\.reduce\(\(a, b\) => \(harderBy\(a, b, 0, env\.assisted\) \? b : a\)\)/);
  });

  test('item 3 quotes a local-only linear PROGRESS line as the phrasebook and the rules give it', () => {
    // The renderer's local-only linear form (engine/notes/render.mjs linearBody): the count and the reset in words
    // from progression.linear, so the example follows the rules.
    const fill = (template, values) => template.replace(/\{(\w+)\}/g, (_, key) => String(values[key]));
    const count = linear.failsToReset === 2 ? EN['count.twice'] : fill(EN['count.times'], { n: linear.failsToReset });
    const reset = fill(EN['reset.drop'], { pct: 100 - linear.resetBp / 100 });
    const line = fill(EN['progress.linearLocal'], { reps: 8, change: fill(EN['change.add'], { step: '2.5 kg' }), count, reset });
    assert.ok(itemThree.includes(`"${line}"`), `item 3 does not quote "${line}": ${itemThree}`);
    // The shorter note's step-back, the tail of progress.linearLocal.short with the short count and reset.
    const shortCount = linear.failsToReset === 2 ? EN['count.twice.short'] : fill(EN['count.times.short'], { n: linear.failsToReset });
    const shortReset = fill(EN['reset.drop.short'], { pct: 100 - linear.resetBp / 100 });
    const shortLine = fill(EN['progress.linearLocal.short'], { reps: 8, change: fill(EN['change.add'], { step: '2.5 kg' }), count: shortCount, reset: shortReset });
    const tail = shortLine.slice(shortLine.indexOf('; ') + 2).replace(/\.$/, '');
    assert.ok(itemThree.includes(`in a shorter note "${tail}"`), `item 3 does not quote the shorter note's "${tail}": ${itemThree}`);
  });

  test('item 3 says the rule in plain words with the rules\' numbers', () => {
    const sessions = NUMBER_WORDS[linear.failsToReset];
    const drop = 100 - linear.resetBp / 100;
    assert.ok(itemThree.includes(`when any set falls short of those reps at a weight in ${sessions} sessions in a row`), itemThree);
    assert.ok(itemThree.includes(`they drop the weight by about ${drop}% next time (at least one weight step;`), itemThree);
    assert.match(itemThree, /and build up again from there/);
  });

  test('item 3 says why the lifter takes it: the planner never sees a local-only plan\'s logged sets', () => {
    assert.match(itemThree, /the planner, which never sees their logged sets, cannot do it for them/);
  });
});
