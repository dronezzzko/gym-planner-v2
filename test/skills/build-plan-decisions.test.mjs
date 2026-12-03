// build-plan's volume decisions (reference/building.md section 4; BRIEF §1 priority order, §6 Volume, Frequency and
// Balance; generator.md 2.9 and 2.11; Stage 6 P8-F02 and FR-01).
//
// P8-F02: a user accepted arms below their minimum because the skill said time caused it, while abs held a surplus in
// the same session. The generator now moves sets from muscles above their minimum before it calls a shortfall `time`
// (generator.md 2.9, "Floors before surpluses"); the skill must say each `cause` as the engine means it.
// FR-01: a beginner's hamstrings stayed at a third of their minimum, trained once a week, because a hinge would have
// taken glutes over their ceiling, and the skill recommended accepting that. A commonly neglected muscle's minimum and
// twice-a-week work come before an overlapping muscle's upper limit, unless the profile is conservative.
//
// Readings:
// - The causes a VOLUME_BELOW_FLOOR can carry are read at test time: generator.md 2.11's row, allocate.mjs's
//   CAUSE_ORDER and the literals on generate.mjs's line that sets a volume finding's cause. The skill's cause table
//   must give plain words for each, so a cause the engine adds cannot reach a user unexplained.
// - The commonly neglected muscles are read from data/taxonomy.json `neglectedGroups`.
// - A block of building.md is the text from its bold heading (a line starting "**<title>**") to the next blank-line
//   separated bold heading or section heading. The patterns follow the substance of each rule, not one exact wording.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO_ROOT = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
const BUILDING = path.join(REPO_ROOT, '.claude', 'skills', 'build-plan', 'reference', 'building.md');
const GENERATOR_DOC = path.join(REPO_ROOT, 'docs', 'design', 'generator.md');
const ALLOCATE = path.join(REPO_ROOT, 'engine', 'plan', 'allocate.mjs');
const GENERATE = path.join(REPO_ROOT, 'engine', 'plan', 'generate.mjs');
const TAXONOMY = path.join(REPO_ROOT, 'data', 'taxonomy.json');

function readText(file) {
  return fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
}

function codeSpans(text) {
  return [...text.matchAll(/`([^`\n]+)`/g)].map((m) => m[1]);
}

/** One space for every run of white space, so a rule may wrap lines. */
function collapse(text) {
  return text.replace(/\s+/g, ' ');
}

const building = readText(BUILDING);

/** The section of building.md under `## <n>.` up to the next `## ` heading. */
function section(n) {
  const start = building.search(new RegExp(`^## ${n}\\. `, 'm'));
  assert.ok(start >= 0, `building.md has no section ${n}`);
  const rest = building.slice(start + 1);
  const next = rest.search(/^## /m);
  return next < 0 ? building.slice(start) : building.slice(start, start + 1 + next);
}

/** The paragraph block that opens with the bold title, up to the next block opening with a bold title or heading. */
function block(title) {
  const start = building.indexOf(`\n**${title}**`);
  assert.ok(start >= 0, `building.md has no block opening with "**${title}**"`);
  const rest = building.slice(start + 1);
  const next = rest.slice(1).search(/\n\n(?:\*\*[^*\n]+\*\*|#{2,3} )/);
  return next < 0 ? rest : rest.slice(0, next + 1);
}

/** The Markdown table rows of a block whose header's first cell is "`cause`", by their first cell's code span. */
function causeRows(text) {
  const lines = text.split('\n');
  const header = lines.findIndex((line) => /^\|\s*`cause`\s*\|/.test(line));
  assert.ok(header >= 0, 'the block has no table whose first column is `cause`');
  const cells = (line) => line.split('|').slice(1, -1).map((c) => c.trim());
  const names = cells(lines[header]);
  const rows = new Map();
  for (const line of lines.slice(header + 2)) {
    if (!line.startsWith('|')) break;
    const values = cells(line);
    const key = values[0].startsWith('`') ? codeSpans(values[0])[0] : values[0].split(' ')[0];
    rows.set(key, Object.fromEntries(names.map((name, i) => [name, values[i] ?? ''])));
  }
  return rows;
}

function engineCauses() {
  const causes = new Set();
  const doc = readText(GENERATOR_DOC).split('\n').find((line) => line.startsWith('| `VOLUME_BELOW_FLOOR` |'));
  assert.ok(doc, 'generator.md 2.11 has no VOLUME_BELOW_FLOOR row');
  const carried = /carries `cause` \(([^)]*)\)/.exec(doc);
  assert.ok(carried, 'generator.md 2.11\'s VOLUME_BELOW_FLOOR row names no cause values');
  for (const value of codeSpans(carried[1])) causes.add(value);
  const order = /const CAUSE_ORDER = \[([^\]]*)\]/.exec(readText(ALLOCATE));
  assert.ok(order, 'allocate.mjs has no CAUSE_ORDER');
  for (const m of order[1].matchAll(/'(\w+)'/g)) causes.add(m[1]);
  for (const line of readText(GENERATE).split('\n').filter((l) => l.includes('c.causes.get('))) {
    for (const m of line.matchAll(/'(\w+)'/g)) causes.add(m[1]);
  }
  return causes;
}

function neglectedMuscles() {
  const taxonomy = JSON.parse(readText(TAXONOMY));
  return [...new Set(taxonomy.neglectedGroups.flatMap((g) => g.muscles))].sort();
}

describe('build-plan: a muscle below its minimum, said as its cause (building.md section 4; Stage 6 P8-F02)', () => {
  const below = block('Below the minimum');
  const rows = causeRows(below);

  test('the cause table gives words to say for every cause a VOLUME_BELOW_FLOOR can carry', () => {
    const causes = [...engineCauses()].sort();
    assert.ok(causes.length >= 6, `read only ${causes.length} cause values: ${causes.join(', ')}`);
    const missing = causes.filter((cause) => !rows.has(cause) || rows.get(cause).Say.length < 10);
    assert.deepEqual(missing, [], `building.md "Below the minimum" has no words for: ${missing.join(', ')}`);
  });

  test('a finding without a cause (a route-2 edit\'s plan-evaluate) has a row of its own, which names no cause', () => {
    const none = [...rows.keys()].find((key) => /^none\b/.test(key));
    assert.ok(none, 'no row for a finding without a cause');
    assert.match(rows.get(none).Say, /edit/i);
  });

  test('`time`: the planner already moved sets from muscles above their minimum, and the cap alone is never the cause when an option keeping it settles the finding', () => {
    const time = rows.get('time');
    assert.ok(time, 'no `time` row');
    assert.match(collapse(time.Say), /mov\w* sets/i);
    assert.match(collapse(time.Say), /above their (?:own )?minimum/i);
    assert.match(collapse(time.Say), /could not bring it to its minimum/i);
    assert.match(collapse(time['Never say']), /cap alone/i);
    assert.match(collapse(time['Never say']), /keeps the cap/i);
  });

  test('`session_cap` points to more days, never a longer cap; `no_exercise` never names which limit', () => {
    assert.match(collapse(rows.get('session_cap').Say), /more training days, not more time/i);
    assert.match(collapse(rows.get('session_cap')['Never say']), /longer cap/i);
    assert.match(collapse(rows.get('no_exercise')['Never say']), /which limit/i);
  });

  test('VOLUME_BELOW_TARGET uses the same words, its `time` without the moved sets (the planner moves sets only for a minimum)', () => {
    const text = collapse(below);
    assert.match(text, /`VOLUME_BELOW_TARGET`[^.]*same `cause` values/);
    assert.match(text, /`time` without the moved sets/);
  });

  test('section 11 points VOLUME_BELOW_FLOOR and VOLUME_BELOW_TARGET to those words', () => {
    const codes = collapse(section(11));
    assert.match(codes, /`VOLUME_BELOW_FLOOR` \([^)]*`cause`[^)]*"Below the minimum"/);
    assert.match(codes, /`VOLUME_BELOW_TARGET` \([^)]*`cause`[^)]*"Below the minimum"/);
  });
});

describe('build-plan: which option a volume decision recommends (building.md section 4; Stage 6 FR-01)', () => {
  const four = collapse(section(4));

  test('VOLUME_BELOW_FLOOR: an option keeping the cap that settles it, then the neglected muscle\'s swap, then Accept this', () => {
    const rule = /`VOLUME_BELOW_FLOOR`: recommend, in this order, ([^]*?)- `VOLUME_ABOVE_CEILING`/.exec(four);
    assert.ok(rule, 'no recommendation order for VOLUME_BELOW_FLOOR');
    const text = rule[1];
    const keepCap = text.search(/keeps the cap/);
    const swap = text.search(/A neglected muscle held down/);
    const accept = text.search(/otherwise `Accept this`/);
    assert.ok(keepCap >= 0 && swap > keepCap && accept > swap, `the order is not cap-keeping option, swap, Accept this: ${text}`);
    assert.match(text, /no `sessionCapMin`/);
  });

  test('VOLUME_ABOVE_CEILING: Accept this is recommended when the trim would take a muscle under its minimum, Trim a set when the profile is conservative', () => {
    const rule = /- `VOLUME_ABOVE_CEILING`: ([^]*?)- Never accept a decision/.exec(four);
    assert.ok(rule, 'no recommendation rule for VOLUME_ABOVE_CEILING');
    const text = rule[1];
    assert.match(text, /profile is conservative[^]*?: `Trim a set` comes first and is recommended/);
    assert.match(text, /`floor`[^.]*`Accept this` comes first and is recommended[^.]*under its minimum/);
  });

  describe('a commonly neglected muscle held under its minimum by another muscle\'s ceiling', () => {
    const neglected = block('A neglected muscle held down by another muscle\'s limit');
    const text = collapse(neglected);

    test('applies to `cause` `ceiling`, to every commonly neglected muscle (taxonomy neglectedGroups) and to a muscle trained once a week', () => {
      assert.match(text, /`VOLUME_BELOW_FLOOR` has `cause` `ceiling`/);
      const spans = new Set(codeSpans(neglected));
      const missing = neglectedMuscles().filter((m) => !spans.has(m));
      assert.deepEqual(missing, [], `the block does not name: ${missing.join(', ')}`);
      assert.match(text, /`FREQUENCY_ONCE`/);
    });

    test('recommends the swap that gives it direct work before Accept this', () => {
      assert.match(text, /`Swap in <name>` first \(Recommended:[^)]*direct work/);
      assert.ok(text.indexOf('`Swap in <name>` first') < text.indexOf('then `Accept this`'), 'Accept this comes before the swap');
    });

    test('finds the swap with shortlist and the direct-work check, before asking', () => {
      assert.match(text, /Before you ask, find the swap/);
      assert.match(text, /node engine\/cli\.mjs shortlist --plan <id> --slot <key> --reason other/);
      assert.match(text, /exercise-search \.\.\. --muscle/);
    });

    test('applies it by route 1 (pin), never by a route-2 edit, which accepting the follow-up ceiling decision would drop', () => {
      assert.match(text, /route 1[^.]*`pin`/);
      assert.match(text, /Never by a route-2 edit/);
      assert.match(text, /without route-2 edits/);
    });

    test('on a conservative profile, or with no swap that gives direct work, recommends Accept this', () => {
      assert.match(text, /no slot holds such an exercise, recommend `Accept this`/);
      assert.match(text, /conservative profile[^.]*: recommend `Accept this`/);
    });

    test('gives no numbers before the pick (BRIEF §1: the engine computes; building.md "Before the pick")', () => {
      assert.match(text, /Before the pick give no numbers/);
    });
  });
});
