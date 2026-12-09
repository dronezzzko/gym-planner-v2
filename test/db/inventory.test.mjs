// Tests for inventoryOf and addedLoadKit (DESIGN.md 4.16; [TAX T5]; 4.7 gridFor's kit; 8.1 change 125; [STR J3]).
// inventoryOf is the one inventory the generator's pool, the strength input, assembly and recalculation share;
// addedLoadKit says what a bodyweight_weighted entry's added load is made of for this user. Expected results come from
// the design documents and the shipped taxonomy's item statuses, never from the implementation.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { addedLoadKit, indexTaxonomy, inventoryOf } from '../../engine/db/load.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TAXONOMY = JSON.parse(fs.readFileSync(path.join(REPO, 'data', 'taxonomy.json'), 'utf8'));
const IX = indexTaxonomy(TAXONOMY);
const statusOf = (status) => TAXONOMY.items.filter((item) => item.status === status).map((item) => item.id).sort();
const profileAt = (location, { items = [], confirmed = [], exclude = [] } = {}) => ({ equipment: { location, items, confirmed, exclude } });
const sorted = (set) => [...set].sort();

describe('inventoryOf [TAX T5] (DESIGN.md 4.16)', () => {
  test('test setup: the shipped taxonomy has always, household, standard and varies items, and a barbell brings weight plates', () => {
    for (const status of ['always', 'household', 'standard', 'varies']) assert.ok(statusOf(status).length > 0, status);
    assert.deepEqual(IX.items.get('barbell').implies, ['weight_plates']);
    assert.equal(IX.items.get('dip_belt').status, 'varies');
    assert.equal(IX.items.get('weight_plates').status, 'standard');
  });

  test('a commercial gym holds the always, household and standard items, and a varies item only once confirmed', () => {
    const expected = [...statusOf('always'), ...statusOf('household'), ...statusOf('standard')].sort();
    assert.deepEqual(sorted(inventoryOf(profileAt('commercial_gym'), IX)), expected);
    const withBelt = inventoryOf(profileAt('commercial_gym', { confirmed: ['dip_belt'] }), IX);
    assert.deepEqual(sorted(withBelt), [...expected, 'dip_belt'].sort());
  });

  test('a commercial gym ignores the listed items: it has its standard items and the confirmed ones', () => {
    const inv = inventoryOf(profileAt('commercial_gym', { items: ['sled'] }), IX);
    assert.equal(inv.has('sled'), false);
  });

  for (const location of ['home_gym', 'limited_equipment']) {
    test(`at ${location} the inventory is the always and household items with the listed ones, closed under implies`, () => {
      const inv = inventoryOf(profileAt(location, { items: ['barbell', 'dumbbells'] }), IX);
      assert.deepEqual(sorted(inv), [...statusOf('always'), ...statusOf('household'), 'barbell', 'dumbbells', 'weight_plates'].sort());
      assert.equal(inv.has('rack'), false, 'a standard item is not assumed at home');
    });
  }

  test('an excluded item is removed after the closure, so an implied item can be excluded too', () => {
    const inv = inventoryOf(profileAt('home_gym', { items: ['barbell'], exclude: ['weight_plates'] }), IX);
    assert.equal(inv.has('barbell'), true);
    assert.equal(inv.has('weight_plates'), false);
    const gym = inventoryOf(profileAt('commercial_gym', { exclude: ['dumbbells'] }), IX);
    assert.equal(gym.has('dumbbells'), false);
  });

  for (const list of ['items', 'confirmed', 'exclude']) {
    test(`an item id the taxonomy lacks in equipment.${list} is INPUT_INVALID, naming the field`, () => {
      assert.throws(
        () => inventoryOf(profileAt('home_gym', { [list]: ['hover_board'] }), IX),
        (error) => error.code === 'INPUT_INVALID' && error.details?.field === `equipment.${list}` && /hover_board/.test(error.message),
      );
    });
  }

  test('a profile without an equipment block holds the always and household items', () => {
    assert.deepEqual(sorted(inventoryOf({}, IX)), [...statusOf('always'), ...statusOf('household')].sort());
  });

  test('each call returns a fresh set', () => {
    const profile = profileAt('commercial_gym');
    const first = inventoryOf(profile, IX);
    first.delete('dumbbells');
    assert.equal(inventoryOf(profile, IX).has('dumbbells'), true);
  });
});

describe('addedLoadKit (DESIGN.md 4.16, 4.7; 8.1 change 125; [STR J3])', () => {
  /** A bodyweight_weighted entry with the given requires (the shape of 6a's equipment block). */
  const weighted = (requires, extra = {}) => ({
    id: 'toy_weighted',
    hevy: { type: 'bodyweight_weighted' },
    equipment: { class: 'bodyweight', requires, loadClass: null },
    ...extra,
  });
  const WEIGHTED_PULL_UP = weighted([['pull_up_bar'], ['dip_belt', 'dumbbells']]);
  const WEIGHTED_CRUNCH = weighted([['floor'], ['weight_plates', 'dumbbells']]);
  const gym = (confirmed = []) => inventoryOf(profileAt('commercial_gym', { confirmed }), IX);
  const home = (items) => inventoryOf(profileAt('home_gym', { items }), IX);

  test('4.16\'s weighted pull-up in a commercial gym without a confirmed dip belt holds a dumbbell, never the plates it cannot hang', () => {
    assert.equal(gym().has('weight_plates'), true, 'test setup: plates are standard');
    assert.equal(addedLoadKit(WEIGHTED_PULL_UP, gym()), 'dumbbells');
  });

  test('with a confirmed dip belt the same pull-up hangs plates (a belt carries a plate)', () => {
    assert.equal(addedLoadKit(WEIGHTED_PULL_UP, gym(['dip_belt'])), 'plates');
  });

  test('a dip belt carries a held bell too: with a belt, kettlebells and no plates or dumbbells, kettlebells', () => {
    assert.equal(addedLoadKit(WEIGHTED_PULL_UP, home(['pull_up_bar', 'dip_belt', 'kettlebells'])), 'kettlebells');
  });

  test('a dip belt with nothing to hang gives bodyweight', () => {
    assert.equal(addedLoadKit(WEIGHTED_PULL_UP, home(['pull_up_bar', 'dip_belt'])), 'bodyweight');
  });

  test('4.16\'s weighted crunch in a dumbbell-only home gym holds a dumbbell', () => {
    assert.equal(addedLoadKit(WEIGHTED_CRUNCH, home(['dumbbells'])), 'dumbbells');
  });

  test('plates come first: a weighted crunch in a commercial gym takes plates', () => {
    assert.equal(addedLoadKit(WEIGHTED_CRUNCH, gym()), 'plates');
  });

  test('an item the entry does not list is never its kit: kettlebells alone leave the weighted crunch at bodyweight', () => {
    assert.equal(addedLoadKit(WEIGHTED_CRUNCH, home(['kettlebells'])), 'bodyweight');
  });

  test('plates implied by a barbell count: the inventory is the closed one', () => {
    assert.equal(addedLoadKit(WEIGHTED_CRUNCH, home(['barbell'])), 'plates');
  });

  test('an excluded item is never the kit', () => {
    const inv = inventoryOf(profileAt('commercial_gym', { exclude: ['weight_plates'] }), IX);
    assert.equal(addedLoadKit(WEIGHTED_CRUNCH, inv), 'dumbbells');
  });

  test('an entry whose load class is not added_load gives null', () => {
    const cases = [
      { hevy: { type: 'reps_only' }, equipment: { class: 'bodyweight', requires: [['floor'], ['dumbbells']], loadClass: null } },
      { hevy: { type: 'bodyweight_assisted' }, equipment: { class: 'machine', requires: [['assisted_pull_up_machine']], loadClass: null } },
      { hevy: { type: 'weight_reps' }, equipment: { class: 'dumbbell', requires: [['dumbbells']], loadClass: null } },
    ];
    for (const entry of cases) assert.equal(addedLoadKit(entry, gym(), IX), null, entry.hevy.type);
  });

  test('with the taxonomy index, an entry whose class defaults to added_load has a kit (a held plate on a bodyweight-class weight_reps entry)', () => {
    assert.equal(IX.classes.get('bodyweight').defaultLoadClass, 'added_load', 'test setup');
    const heldPlate = { hevy: { type: 'weight_reps' }, equipment: { class: 'bodyweight', requires: [['floor'], ['weight_plates']], loadClass: null } };
    assert.equal(addedLoadKit(heldPlate, gym(), IX), 'plates');
    assert.equal(addedLoadKit(heldPlate, gym()), null, 'without the index only the read-side type and a stated load class decide');
  });

  test('a stated load class added_load decides without the index', () => {
    const stated = { hevy: { type: 'weight_reps' }, equipment: { class: 'other', requires: [['floor'], ['dumbbells']], loadClass: 'added_load' } };
    assert.equal(addedLoadKit(stated, home(['dumbbells'])), 'dumbbells');
  });

  test('an inventory that is not a Set is refused', () => {
    assert.throws(() => addedLoadKit(WEIGHTED_CRUNCH, ['dumbbells']), TypeError);
  });
});
