// Load steps on shared loading stations (Stage 7 final coach findings P10F-01 and P11F-03; BRIEF §6 "add the smallest
// available load", §7 starting weights rounded to the user's own equipment). The single-leg press was classed as a
// weight stack (load class machine, 5 kg steps) on the same plate-loaded leg press whose two-leg press stepped 2.5 kg,
// so a lifter with 1.25 kg plates got 5 kg jumps on one exercise and 2.5 kg jumps on the other at one machine. Entries
// that share a loading station put their load on it the same way, so they share its load class, whose step rule
// (TAX 2.3) and the user's equipment answer for that class set the step, and the same database step.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { REPOSITORY_ROOT, indexTaxonomy, loadClassFor, loadDatabase, loadTaxonomy } from '../../engine/db/load.mjs';
import { gridFor } from '../../engine/load/grid.mjs';
import { loadRules } from '../../engine/rules/load.mjs';

const ROOT = { root: REPOSITORY_ROOT };
const TAXONOMY = loadTaxonomy(ROOT);
const IX = indexTaxonomy(TAXONOMY);
const DB = loadDatabase(ROOT, TAXONOMY);
const R = loadRules(ROOT);
const ACTIVE = [...DB.entries.values()].filter((e) => e.status === 'active');
/** Taxonomy item groups whose stations carry the load: a stack, a plate-loaded sled or carriage, a counterweight. */
const LOADING_GROUPS = new Set(['machine', 'cable', 'smith']);
const byId = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

/** The active entries of each station, by station item id. */
function entriesByStation() {
  const out = new Map();
  for (const entry of ACTIVE) {
    if (typeof entry.station !== 'string') continue;
    if (!out.has(entry.station)) out.set(entry.station, []);
    out.get(entry.station).push(entry);
  }
  return out;
}

/**
 * A loading station carries the load: a machine, cable or Smith machine item of the taxonomy, or a station loaded
 * with plates (load class plate_loaded: "Smith machine, plate-loaded machines, landmine, sled"). A rack, a bar, a dip
 * station or a bench is not one: the barbell, the body, a belt or a band carries the load there.
 */
function isLoadingStation(station, entries) {
  return LOADING_GROUPS.has(IX.items.get(station)?.group) || entries.some((e) => loadClassFor(e, IX) === 'plate_loaded');
}

const step = (entry) => [entry.smallestStep?.kg ?? null, entry.smallestStep?.lb ?? null];
const describeEntries = (entries) => entries.map((e) => `${e.id} (${loadClassFor(e, IX)}, ${JSON.stringify(step(e))})`).join(', ');

test('entries that share a loading station share its load class and its load step', () => {
  const checked = [];
  for (const [station, entries] of entriesByStation()) {
    if (entries.length < 2 || !isLoadingStation(station, entries)) continue;
    checked.push(station);
    const classes = new Set(entries.map((e) => loadClassFor(e, IX)));
    assert.equal(classes.size, 1, `${station}: one load class for every entry on the station, got ${describeEntries(entries)}`);
    const steps = new Set(entries.map((e) => JSON.stringify(step(e))));
    assert.equal(steps.size, 1, `${station}: one load step for every entry on the station, got ${describeEntries(entries)}`);
  }
  const covered = checked.sort(byId).join(', ');
  for (const station of ['cable_station', 'landmine', 'leg_press', 'pulldown_row_station', 'smith_machine']) {
    assert.ok(checked.includes(station), `${station} is a shared loading station the check covers (checked: ${covered})`);
  }
});

test('stations where a bar, the body, a belt or a band carries the load are not loading stations', () => {
  const stations = entriesByStation();
  for (const station of ['dip_station', 'pull_up_bar', 'rack']) {
    assert.ok(stations.has(station), `${station} has entries`);
    assert.equal(isLoadingStation(station, stations.get(station)), false, station);
  }
});

test('the single-leg press steps like the plate-loaded leg press it shares: two of the smallest plates', () => {
  const legPress = DB.entries.get('leg_press');
  const single = DB.entries.get('single_leg_press');
  assert.equal(single.station, legPress.station);
  assert.deepEqual(single.equipment.requires, legPress.equipment.requires);
  assert.equal(loadClassFor(legPress, IX), 'plate_loaded');
  assert.equal(loadClassFor(single, IX), 'plate_loaded');
  assert.deepEqual(step(single), [2.5, 5]);
  assert.match(single.smallestStep.basis, /\btwo of the smallest plates\b/i, single.smallestStep.basis);
});

test("the user's plates set the single-leg press's step, as they set the leg press's", () => {
  const legPress = DB.entries.get('leg_press');
  const single = DB.entries.get('single_leg_press');
  for (const [unit, smallestPlate, stepC] of [['kg', 1.25, 250], ['kg', 0.5, 100], ['lb', 2.5, 500]]) {
    const answers = { plate_loaded: { unit, smallestPlate } };
    const grid = gridFor(loadClassFor(single, IX), unit, answers, R);
    assert.deepEqual(grid, gridFor(loadClassFor(legPress, IX), unit, answers, R), `${unit} ${smallestPlate}`);
    assert.equal(grid.kind, 'linear');
    assert.equal(grid.step, stepC, `${smallestPlate} ${unit} plates: one step is one plate per side`);
  }
});
