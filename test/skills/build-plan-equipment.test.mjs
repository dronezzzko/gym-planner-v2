// build-plan's equipment inventory (reference/interview.md section 7, batch (d); BRIEF §1 priority 2 and §7 question 9;
// Stage 6 P5C-01).
//
// P5C-01: the interview asked "Is anything usual missing, or does it have extras (for example a hack squat, a hip
// thrust machine or a Smith machine)?". The user answered "nothing missing and no extras", but a commercial gym
// assumes every `standard` item, the Smith machine among them, so the profile recorded the opposite of the answer and
// a later stall swap prescribed a Smith machine squat. `taxonomy-terms --kind items` now prints each item's `status`
// (engine/commands/taxonomy-terms.mjs), and these tests hold the skill text to it: the item ids the text names as
// possibly missing are `standard`, the ones it names as extras `varies`, the example question keeps them on the right
// side, the recording rule maps each answer to the list that means it, and the summary shows what is assumed.
//
// Readings:
// - The statuses and the commercial preset are read from data/taxonomy.json at test time, so a status change there
//   that would make the text wrong fails here.
// - A block of interview.md is the text from its bold heading (a line starting "**<title>**") to the next bold
//   heading at the start of a line. Item ids are the code spans of a numbered part. The patterns follow the substance
//   of each rule, not one exact wording.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { run as taxonomyTerms } from '../../engine/commands/taxonomy-terms.mjs';

const REPO_ROOT = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
const INTERVIEW = path.join(REPO_ROOT, '.claude', 'skills', 'build-plan', 'reference', 'interview.md');
const ENGINE_DOC = path.join(REPO_ROOT, 'docs', 'skills', 'engine.md');
const TAXONOMY = path.join(REPO_ROOT, 'data', 'taxonomy.json');
const TAXONOMY_SCHEMA = path.join(REPO_ROOT, 'schemas', 'taxonomy.schema.json');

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

const interview = readText(INTERVIEW);
const taxonomy = JSON.parse(readText(TAXONOMY));
const items = new Map(taxonomy.items.map((item) => [item.id, item]));
const STATUSES = JSON.parse(readText(TAXONOMY_SCHEMA)).$defs.itemStatus.enum;

/** The section of interview.md under `## <n>.` up to the next `## ` heading. */
function section(n) {
  const start = interview.search(new RegExp(`^## ${n}\\. `, 'm'));
  assert.ok(start >= 0, `interview.md has no section ${n}`);
  const rest = interview.slice(start + 1);
  const next = rest.search(/^## /m);
  return next < 0 ? interview.slice(start) : interview.slice(start, start + 1 + next);
}

/** The block that opens with the bold title at the start of a line, up to the next such block. */
function block(text, title) {
  const start = text.indexOf(`\n**${title}**`);
  assert.ok(start >= 0, `no block opening with "**${title}**"`);
  const rest = text.slice(start + 1);
  const next = rest.slice(1).search(/\n\*\*[^*\n]+\*\*/);
  return next < 0 ? rest : rest.slice(0, next + 1);
}

/** The list item of a block that starts with "- <lead>", up to the next item at the same indent or the block end. */
function bullet(text, lead) {
  const start = text.indexOf(`\n- ${lead}`);
  assert.ok(start >= 0, `no list item starting "- ${lead}"`);
  const rest = text.slice(start + 1);
  const next = rest.slice(1).search(/\n- /);
  return next < 0 ? rest : rest.slice(0, next + 1);
}

/** Part <n> of a numbered list ("  1. ..."), up to the next part or the first blank line. */
function part(text, n) {
  const start = text.search(new RegExp(`^\\s+${n}\\. `, 'm'));
  assert.ok(start >= 0, `no part ${n}.`);
  const rest = text.slice(start);
  const end = rest.slice(1).search(new RegExp(`\\n\\s+${n + 1}\\. |\\n\\n`));
  return end < 0 ? rest : rest.slice(0, end + 1);
}

/** Parsed inside each test, so text that lacks a part fails that test, not the whole file. */
const inventoryBlock = () => block(section(7), 'Inventory.');
const commercialBullet = () => bullet(inventoryBlock(), 'Commercial gym:');
const missingPart = () => part(commercialBullet(), 2);
const extrasPart = () => part(commercialBullet(), 3);

function itemIds(text) {
  return codeSpans(text).filter((span) => items.has(span));
}

describe('the engine gives the skill each item\'s status (P5C-01)', () => {
  test('taxonomy-terms --kind items prints a status from the schema\'s list for every item', async () => {
    const out = await taxonomyTerms({ kind: 'items' }, { taxonomy: () => taxonomy });
    assert.equal(out.data.terms.length, items.size);
    for (const term of out.data.terms) {
      assert.ok(STATUSES.includes(term.status), `${term.id}: ${term.status}`);
      assert.equal(term.status, items.get(term.id).status, term.id);
    }
  });

  test('docs/skills/engine.md: the taxonomy-terms row documents status and every value it can take', () => {
    const row = readText(ENGINE_DOC).split('\n').find((line) => line.startsWith('| `taxonomy-terms '));
    assert.ok(row, 'engine.md has no taxonomy-terms row');
    assert.match(row, /item terms also `status`/);
    for (const status of STATUSES) assert.ok(row.includes(`\`${status}\``), `the row does not name ${status}`);
    assert.match(row, /`standard` \(assumed in a commercial gym, where one the user lacks goes in `equipment\.exclude`\)/);
    assert.match(row, /never call a `standard` item an extra/);
  });
});

describe('interview.md batch (d): the inventory reads the status and says what is assumed', () => {
  const text = () => collapse(inventoryBlock());

  test('it runs taxonomy-terms --kind items and reads each term\'s status', () => {
    assert.ok(text().includes('`node engine/cli.mjs taxonomy-terms --kind items`'));
    assert.match(text(), /each term has `id`, `label`, `group` and `status`/);
  });

  test('the statuses it says a commercial gym assumes are the commercial preset\'s, and an item that varies needs the user', () => {
    const statuses = taxonomy.presets.commercial_gym.statuses;
    const listed = /A commercial gym assumes every item whose `status` is ([^.;]+?) \(the usual kit\)/.exec(text());
    assert.ok(listed, 'the inventory does not say which statuses a commercial gym assumes');
    assert.deepEqual(codeSpans(listed[1]).sort(), [...statuses].sort());
    assert.match(text(), /an item whose `status` is `varies` is there only when the user confirms it/);
    const home = /Every home assumes the ([^.]+?) items\./.exec(text());
    assert.ok(home, 'the inventory does not say what every home assumes');
    assert.deepEqual(codeSpans(home[1]).sort(), [...taxonomy.presets.home_gym.statuses].sort());
  });

  test('equipment is recorded as the user describes it, never as its opposite, and @machine is no item', () => {
    assert.match(text(), /record each item as the user describes it/);
    assert.match(text(), /never as its opposite/);
    assert.match(text(), /`@machine`[^.]*: it is no item, so never write it into the profile/);
  });
});

describe('interview.md batch (d): a commercial gym\'s missing items and extras (P5C-01)', () => {
  test('part 2 asks what is missing, naming only standard items, the Smith machine among them', () => {
    const missing = itemIds(missingPart());
    assert.match(collapse(missingPart()), /assume the usual kit and ask what is missing/);
    assert.ok(missing.includes('smith_machine'), 'the Smith machine is not named as possibly missing');
    assert.ok(missing.length >= 5, `only ${missing.length} standard items named`);
    for (const id of missing) assert.equal(items.get(id).status, 'standard', `${id} is named as possibly missing but is ${items.get(id).status}`);
    assert.equal(new Set(missing).size, missing.length, 'an item is named twice');
  });

  test('part 3 gives as examples of extras only items whose status is varies', () => {
    const extras = itemIds(extrasPart());
    assert.match(collapse(extrasPart()), /naming as examples only items whose `status` is `varies`/);
    assert.ok(extras.length >= 3, `only ${extras.length} examples of extras`);
    for (const id of extras) assert.equal(items.get(id).status, 'varies', `${id} is named as an extra but is ${items.get(id).status}`);
  });

  test('every code span in parts 2 and 3 is an item of the taxonomy', () => {
    for (const span of [...codeSpans(missingPart()), ...codeSpans(extrasPart())].filter((s) => /^[a-z_]+$/.test(s) && s !== 'status' && s !== 'varies')) {
      assert.ok(items.has(span), `${span} is not an item of data/taxonomy.json`);
    }
  });

  test('the example question names the Smith machine as assumed and no standard item as an extra', () => {
    const quoted = /For example: "([^"]+)"/.exec(collapse(commercialBullet()));
    assert.ok(quoted, 'the commercial-gym inventory gives no example question');
    const at = quoted[1].indexOf('extras');
    assert.ok(at > 0, 'the example does not ask about extras after what is missing');
    const assumedClause = quoted[1].slice(0, at).toLowerCase();
    const extrasClause = quoted[1].slice(at).toLowerCase();
    assert.ok(assumedClause.includes('smith machine'), 'the example does not name the Smith machine as assumed');
    assert.match(assumedClause, /missing\?/);
    for (const item of items.values()) {
      const label = item.label.toLowerCase();
      if (item.status !== 'varies') assert.ok(!extrasClause.includes(label), `the example calls ${item.id} (${item.status}) an extra`);
      if (item.status === 'varies') assert.ok(!assumedClause.includes(label), `the example calls ${item.id} (varies) usual`);
    }
    for (const id of itemIds(missingPart())) {
      const label = items.get(id).label.toLowerCase().replace(/ machine$/, '');
      assert.ok(!extrasClause.includes(label), `the example names ${id} among the extras`);
    }
    assert.match(collapse(commercialBullet()), /Never call a `standard` item an extra or a `varies` item usual/);
  });

  test('the recording rule maps each answer to the list that means it', () => {
    const rule = collapse(commercialBullet());
    assert.match(rule, /each `standard` \(or `always`, `household`\) item the user says the gym lacks goes in `equipment\.exclude`/);
    assert.match(rule, /each used item they confirmed, and each extra they have \(a `varies` item\), goes in `equipment\.confirmed`/);
    assert.match(rule, /"Nothing missing" adds nothing to `exclude`; "no extras" adds no extra to `confirmed`/);
    assert.match(rule, /A `standard` item they name as an extra is already assumed: record nothing/);
    assert.match(rule, /not sure about keeps its default \(a `standard` item stays assumed, a `varies` item stays out\), and the summary names it/);
  });

  test('after New gym the history\'s items are asked about, not assumed', () => {
    assert.match(collapse(part(commercialBullet(), 1)), /After `New gym` \(d2\) that history is from another gym: ask whether the new gym has them/);
  });
});

describe('interview.md batch (d): home and limited kits, and later answers', () => {
  test('a home checklist offers only standard and varies items; an always or household item the user lacks is excluded', () => {
    const home = collapse(bullet(inventoryBlock(), 'Home gym:'));
    assert.match(home, /built from the labels of the items whose `status` is `standard` or `varies`/);
    assert.match(home, /The `always` and `household` items .* are assumed in every home, so leaving one unticked does not remove it: never offer them as options; one the user says they lack goes in `equipment\.exclude`/);
  });

  test('a limited kit records a missing always or household item in exclude too', () => {
    const limited = collapse(bullet(inventoryBlock(), 'Limited equipment:'));
    assert.match(limited, /an `always` or `household` item the user says they lack goes in `equipment\.exclude`/);
  });

  test('an item the user later says is missing is excluded, so no other session uses it', () => {
    const later = collapse(bullet(inventoryBlock(), 'Later answers:'));
    assert.match(later, /an item the user says is missing at any later step .* also goes in `equipment\.exclude`/);
    assert.match(later, /busy or out of order for now is not recorded as missing/);
  });

  test('the load grids add an EZ bar entry in a commercial gym only when the user did not say it lacks one', () => {
    const grids = collapse(block(section(7), 'Load grids'));
    assert.match(grids, /standard in a commercial gym unless `equipment\.exclude` holds `ez_bar`/);
  });
});

describe('interview.md section 11: the summary shows what the profile assumes', () => {
  test('a commercial gym\'s equipment line names the assumed standard items, then the missing ones and the extras', () => {
    const summary = collapse(section(11));
    assert.match(summary, /For a commercial gym, the equipment line says what the profile records/);
    assert.match(summary, /naming the standard items you asked about that are not missing \(such as the Smith machine\), then each missing item and each extra/);
  });
});
