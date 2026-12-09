// Per-stack load steps on the shipped database (exercise.schema.json smallestStep.stacks; Stage 6 finding p1-beginner
// N-7, carried as P1F-05). The cable lateral raise, the cable reverse fly and the cable crossover fly put the same weight
// on two stacks and prescribe the weight per stack, with implements 1 (the strength design reads implements 2 as a pair
// of dumbbells). A 5 kg plate on each stack moves 10 kg in all, so a swap's finer-step comparison has to count both
// stacks; with one counted, every truly finer swap (a dumbbell or machine lateral raise, a machine or dumbbell reverse
// fly) was judged not finer and a coarse-step proposal found no exercise with smaller steps. Each such entry declares
// smallestStep.stacks, and nothing else does.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { REPOSITORY_ROOT, indexTaxonomy, loadClassFor, loadDatabase, loadTaxonomy } from '../../engine/db/load.mjs';

const ROOT = { root: REPOSITORY_ROOT };
const TAXONOMY = loadTaxonomy(ROOT);
const IX = indexTaxonomy(TAXONOMY);
const DB = loadDatabase(ROOT, TAXONOMY);
const ACTIVE = [...DB.entries.values()].filter((e) => e.status === 'active');
/** A setup that loads the same weight on each of several stacks: "the same weight on each stack", "... on both stacks". */
const SAME_WEIGHT_ON_STACKS = /\bsame weight on (each|both) stacks?\b/i;
const byId = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

test('every active entry that loads the same weight on two stacks declares smallestStep.stacks 2, and no other entry declares stacks', () => {
  const perStack = ACTIVE.filter((e) => SAME_WEIGHT_ON_STACKS.test(e.coaching.setup)).map((e) => e.id).sort(byId);
  assert.deepEqual(perStack, ['cable_crossover_fly', 'cable_lateral_raise', 'cable_reverse_fly']);
  const declared = ACTIVE.filter((e) => Object.hasOwn(e.smallestStep, 'stacks')).map((e) => e.id).sort(byId);
  assert.deepEqual(declared, perStack);
  for (const id of perStack) assert.equal(DB.entries.get(id).smallestStep.stacks, 2, id);
});

test('a per-stack entry is a weight-stack entry for one implement, both sides together, with the step on each stack in its basis', () => {
  for (const entry of ACTIVE.filter((e) => Object.hasOwn(e.smallestStep, 'stacks'))) {
    assert.equal(loadClassFor(entry, IX), 'machine', `${entry.id}: load class`);
    assert.equal(entry.implements, 1, `${entry.id}: implements stays 1`);
    assert.equal(entry.unilateral, false, `${entry.id}: both sides together`);
    assert.deepEqual([entry.smallestStep.kg, entry.smallestStep.lb], [5, 10], `${entry.id}: one stack plate`);
    assert.match(entry.smallestStep.basis, /\beach (weight )?stack\b/i, `${entry.id}: ${entry.smallestStep.basis}`);
    assert.match(entry.smallestStep.basis, /\bper stack\b/i, `${entry.id}: ${entry.smallestStep.basis}`);
  }
});

test('one-stack cable entries, the single-arm lateral raise among them, declare no stacks', () => {
  for (const id of ['single_arm_cable_lateral_raise', 'cable_curl', 'seated_cable_row', 'cable_front_raise']) {
    assert.equal(Object.hasOwn(DB.entries.get(id).smallestStep, 'stacks'), false, id);
  }
});
