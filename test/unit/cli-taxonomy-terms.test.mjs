// Tests for `taxonomy-terms --kind items` (DESIGN.md 5.2; BRIEF §1 priority 2 and §7 question 9; Stage 6 P5C-01).
//
// P5C-01: the interview called a Smith machine an "extra", the user answered "no extras", and the profile still
// assumed one, because a commercial gym assumes every `standard` item and the skill could not tell a standard item
// from one that varies: the command printed `{id, label, group}` only. A later stall swap then prescribed a Smith
// machine squat. Item terms now carry the taxonomy's `status`, and these tests hold that status to what the engine's
// inventory (engine/db/load.mjs `inventoryOf`) actually assumes for each location, so the skill's reading of it
// (reference/interview.md, batch (d)) records the user's equipment answer as given. The CLI runs as a child process
// against a temporary state folder only; nothing contacts Hevy.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';

import { run as taxonomyTerms } from '../../engine/commands/taxonomy-terms.mjs';
import { indexTaxonomy, inventoryOf, loadTaxonomy } from '../../engine/db/load.mjs';
import { makeTempState } from '../helpers/temp-state.mjs';
import { runCli } from '../helpers/run-cli.mjs';

const KINDS = ['tags', 'muscles', 'patterns', 'items', 'focus'];
const STATUSES = ['always', 'household', 'standard', 'varies'];

const taxonomy = loadTaxonomy({});
const ix = indexTaxonomy(taxonomy);

async function terms(kind, source = taxonomy) {
  const out = await taxonomyTerms({ kind }, { taxonomy: () => source });
  return out.data.terms;
}

/** The ids of the item terms whose status is one of `statuses`. */
function idsWithStatus(itemTerms, statuses) {
  return itemTerms.filter((term) => statuses.includes(term.status)).map((term) => term.id).sort();
}

function profileAt(location, equipment = {}) {
  return { equipment: { location, items: [], confirmed: [], exclude: [], ...equipment } };
}

describe('taxonomy-terms --kind items: every item term carries its status (P5C-01)', () => {
  test('each term is {id, label, group, status}, in taxonomy order, with the taxonomy\'s own status', async () => {
    const itemTerms = await terms('items');
    assert.equal(itemTerms.length, taxonomy.items.length);
    itemTerms.forEach((term, i) => {
      const item = taxonomy.items[i];
      assert.deepEqual(Object.keys(term), ['id', 'label', 'group', 'status'], `${item.id}: fields`);
      assert.deepEqual(term, { id: item.id, label: item.label, group: item.group, status: item.status }, item.id);
      assert.ok(STATUSES.includes(term.status), `${item.id}: status ${term.status}`);
    });
  });

  test('the items that vary are told apart from the standard kit: the Smith machine is standard, the hack squat and hip thrust machines vary', async () => {
    const byId = new Map((await terms('items')).map((term) => [term.id, term]));
    assert.equal(byId.get('smith_machine')?.status, 'standard');
    assert.equal(byId.get('hack_squat_machine')?.status, 'varies');
    assert.equal(byId.get('hip_thrust_machine')?.status, 'varies');
    for (const status of ['standard', 'varies']) {
      assert.ok([...byId.values()].some((term) => term.status === status && ['machine', 'smith'].includes(term.group)), `no ${status} machine`);
    }
  });

  test('a synthetic item keeps the status it is given, and an item without one gets no status field', async () => {
    const source = {
      items: [
        { id: 'a', label: 'A', group: 'machine', status: 'varies', implies: [] },
        { id: 'b', label: 'B', group: 'machine', implies: [] },
        { id: 'c', label: 'C', status: 'standard', implies: [] },
      ],
    };
    assert.deepEqual(await terms('items', source), [
      { id: 'a', label: 'A', group: 'machine', status: 'varies' },
      { id: 'b', label: 'B', group: 'machine' },
      { id: 'c', label: 'C', status: 'standard' },
    ]);
  });

  test('no other kind prints a status, even from a source object that has one', async () => {
    const source = {
      movementTags: [{ id: 't', label: 'T', region: 'knee', status: 'varies' }],
      muscles: [{ id: 'm', label: 'M', region: 'legs', status: 'varies' }],
      patterns: [{ id: 'p', label: 'P', status: 'varies' }],
      focusAliases: [{ words: ['legs'], muscles: ['m'], preferEmphasis: [], status: 'varies' }],
    };
    for (const kind of KINDS.filter((k) => k !== 'items')) {
      for (const term of await terms(kind, source)) assert.ok(!Object.hasOwn(term, 'status'), `${kind}: ${JSON.stringify(term)}`);
    }
  });
});

describe('the status means what the engine\'s inventory assumes (engine/db/load.mjs inventoryOf, [TAX T5])', () => {
  test('a commercial gym assumes exactly the items whose status is one of its preset\'s statuses: always, household and standard', async () => {
    assert.deepEqual([...taxonomy.presets.commercial_gym.statuses].sort(), ['always', 'household', 'standard']);
    const assumed = idsWithStatus(await terms('items'), taxonomy.presets.commercial_gym.statuses);
    assert.deepEqual([...inventoryOf(profileAt('commercial_gym'), ix)].sort(), assumed);
  });

  test('at a commercial gym, "nothing missing and no extras" keeps every standard item and adds no item that varies', async () => {
    const inventory = inventoryOf(profileAt('commercial_gym'), ix);
    const itemTerms = await terms('items');
    for (const term of itemTerms) {
      assert.equal(inventory.has(term.id), term.status !== 'varies', `${term.id} (${term.status})`);
    }
    assert.ok(inventory.has('smith_machine'), 'the Smith machine is assumed unless the user says it is missing');
  });

  test('a standard item the user lacks is removed only through exclude, an item that varies is added only through confirmed', async () => {
    const itemTerms = await terms('items');
    const standard = idsWithStatus(itemTerms, ['standard']);
    const varies = idsWithStatus(itemTerms, ['varies']);
    for (const id of standard) {
      assert.ok(!inventoryOf(profileAt('commercial_gym', { exclude: [id] }), ix).has(id), `${id}: exclude`);
      assert.ok(inventoryOf(profileAt('commercial_gym', { items: [] }), ix).has(id), `${id}: assumed`);
    }
    for (const id of varies) {
      assert.ok(inventoryOf(profileAt('commercial_gym', { confirmed: [id] }), ix).has(id), `${id}: confirmed`);
      assert.ok(!inventoryOf(profileAt('commercial_gym', { items: [id] }), ix).has(id), `${id}: items is not read at a commercial gym`);
    }
  });

  test('every home assumes the always and household items, so a home checklist that leaves one out does not remove it: only exclude does', async () => {
    const itemTerms = await terms('items');
    const everyHome = idsWithStatus(itemTerms, ['always', 'household']);
    for (const location of ['home_gym', 'limited_equipment']) {
      assert.deepEqual([...taxonomy.presets[location].statuses].sort(), ['always', 'household'], location);
      assert.deepEqual([...inventoryOf(profileAt(location), ix)].sort(), everyHome, `${location}: nothing listed`);
      for (const id of everyHome) {
        assert.ok(!inventoryOf(profileAt(location, { exclude: [id] }), ix).has(id), `${location}: ${id} excluded`);
      }
      for (const id of idsWithStatus(itemTerms, ['standard', 'varies'])) {
        assert.ok(!inventoryOf(profileAt(location, { confirmed: [id] }), ix).has(id), `${location}: confirmed is not read for ${id}`);
      }
    }
  });
});

describe('the CLI prints the status (DESIGN.md 5.2 envelope)', () => {
  test('exit 0, and every item term of data/taxonomy.json has its status', async () => {
    const state = makeTempState({ label: 'taxonomy-terms-items', setProcessEnv: false });
    try {
      const result = await runCli(['taxonomy-terms', '--kind', 'items'], { state });
      assert.equal(result.code, 0, result.stdout + result.stderr);
      assert.equal(result.json?.ok, true, result.stdout);
      const printed = new Map(result.json.data.terms.map((term) => [term.id, term.status]));
      assert.deepEqual(printed, new Map(taxonomy.items.map((item) => [item.id, item.status])));
    } finally {
      state.cleanup();
    }
  });
});
