// Tests for renderPlanMarkdown and renderManualEntry (package S4-15; DESIGN.md 4.14, 6c "Readable twin" and "Manual
// entry guide", 2 "Files written", 5.2 export, 7.5 step 6, 11.8; [PRO] 2.17; REQUIREMENTS R-07-157). The expected
// text is the fixture's own data (plan name, routine titles, the toy database's exact Hevy titles, the notes as read
// back from Hevy, loads formatted as DESIGN.md 5.3 shows them: "62.5 kg").
//
// Readings of points the design leaves open (listed in the package's test report):
// - The `ctx` of both functions is not defined by DESIGN.md 4.14. It is given here as {db, taxonomy, rules, R,
//   resolution, catalog, links, phrasebook}: the toy database of test/fixtures/db/toy-base.json as a Database
//   (DESIGN.md 4.16 shape), the repository taxonomy and the 6b rules defaults, with no catalog, resolution or
//   phrasebook (English).
// - "Each exercise's note exactly as written to Hevy" is the note of runtime.pushed[<session>].baseline (the read-back),
//   checked line by line; the routine note is runtime.pushed[<session>].routineNote.
// - A pounds user's guide shows no load in kilograms, and an empty load reads "empty" (6c).
// - "Weekly sets per muscle against the band" (6c) is read as a line per checked muscle, naming it by its taxonomy
//   label or id, with the floor and the ceiling of `volumeBands` (4.12), the validator's own band, which 4.12 makes the
//   one source of those numbers for plan.md.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { contentHash } from '../../engine/util/canonical.mjs';
import { loadTaxonomy } from '../../engine/db/load.mjs';
import { volumeBands } from '../../engine/plan/validate.mjs';
import { REPO, clone, deepFreeze, fixture, makeRules, seal, store } from './store-harness.test.mjs';

const MD = fixture('markdown');
const R = makeRules();

const TOY = JSON.parse(fs.readFileSync(path.join(REPO, 'test', 'fixtures', 'db', 'toy-base.json'), 'utf8'));

function toyDatabase(entries) {
  const sorted = [...entries].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  return {
    version: '1.0.0',
    hash: contentHash(sorted),
    taxonomyVersion: '1.0.0',
    entries: new Map(sorted.map((entry) => [entry.id, entry])),
    byTemplate: new Map(sorted.map((entry) => [entry.hevy.templateId, entry.id])),
    slices: ['push-horizontal', 'push-vertical', 'pull-horizontal', 'pull-vertical', 'knee', 'hip', 'arms', 'trunk-calves-neck'],
    pending: [],
  };
}

const DB = toyDatabase(TOY.entries);
const TAXONOMY = loadTaxonomy({ root: REPO });

function ctxFor(plan) {
  return {
    db: DB,
    taxonomy: TAXONOMY,
    rules: R,
    R,
    resolution: null,
    catalog: null,
    links: { links: {} },
    phrasebook: null,
    unit: plan.profile.units.weight,
  };
}

const titleOf = (entryId) => DB.entries.get(entryId).hevy.title;

function exerciseTitles(plan) {
  return plan.prescription.sessions.flatMap((s) => s.slots.map((slot) => titleOf(slot.entryId)));
}

function assertLfText(text) {
  assert.equal(typeof text, 'string');
  assert.ok(text.trim().length > 0, 'not empty');
  assert.ok(!text.includes('\r'), 'LF line endings only');
}

describe('renderPlanMarkdown, the readable twin (DESIGN.md 6c)', () => {
  const render = (plan) => store('renderPlanMarkdown')(clone(plan), ctxFor(plan));

  test('names the plan and every session', () => {
    const text = render(MD.hevyPlan);
    assertLfText(text);
    assert.ok(text.includes('Full Body 2x'));
    assert.ok(text.includes('A - Full Body'));
    assert.ok(text.includes('B - Full Body'));
  });

  test('names every exercise by its exact Hevy title', () => {
    const text = render(MD.hevyPlan);
    for (const title of exerciseTitles(MD.hevyPlan)) assert.ok(text.includes(title), title);
  });

  test("shows each exercise's note exactly as written to Hevy, line by line", () => {
    const text = render(MD.hevyPlan);
    for (const session of Object.values(MD.hevyPlan.runtime.pushed)) {
      for (const exercise of session.baseline.exercises) {
        for (const line of exercise.note.split('\n')) assert.ok(text.includes(line), line);
      }
    }
  });

  test('shows the routine note as last sent', () => {
    const text = render(MD.hevyPlan);
    for (const line of MD.hevyPlan.runtime.pushed.A.routineNoteLines) assert.ok(text.includes(line), line);
  });

  test("shows loads in the user's unit and the rep ranges", () => {
    const text = render(MD.hevyPlan);
    for (const load of ['100 kg', '62.5 kg', '55 kg', '80 kg', '22 kg', '50 kg']) assert.ok(text.includes(load), load);
    for (const range of ['6-10', '8-12']) assert.ok(text.includes(range), range);
  });

  test('says when a plan lives only on this computer (local-only mode)', () => {
    const text = render(MD.localPlan);
    assertLfText(text);
    assert.ok(text.includes('Dumbbell Basics'));
    assert.match(text, /local.only/i);
  });

  test("shows a superset pair in the superset column of both members' rows, a pair the user formed included (6c)", () => {
    const plan = clone(MD.hevyPlan);
    const slots = plan.prescription.sessions[0].slots;
    for (const slot of slots.slice(0, 2)) {
      slot.supersetGroup = 0;
      slot.supersetSource = 'user';
    }
    seal(plan);
    const lines = render(plan).split('\n');
    // 6c's session table: order, exercise, sets x reps, load, effort, rest, superset (the seventh column).
    const supersetCell = (slot) => {
      const row = lines.find((line) => line.startsWith('|') && line.includes(titleOf(slot.entryId)));
      assert.ok(row, `a table row names ${titleOf(slot.entryId)}`);
      const cells = row.split('|').slice(1, -1).map((cell) => cell.trim());
      assert.ok(cells.length >= 7, `the row has the seven columns of 6c: ${row}`);
      return cells[6];
    };
    assert.equal(supersetCell(slots[0]), supersetCell(slots[1]), 'both members show the same pair');
    assert.notEqual(supersetCell(slots[0]), supersetCell(slots[2]), 'an exercise outside the pair shows none');
  });

  test("shows the weekly sets of every checked muscle against the validator's band, its floor and its ceiling (6c; 4.12 volumeBands; S415-R09)", () => {
    const bands = volumeBands(clone(MD.hevyPlan.profile), { rules: R, taxonomy: TAXONOMY });
    assert.ok(Object.keys(bands).length > 0, 'test setup: the profile has checked muscles');
    const lines = render(MD.hevyPlan).split('\n');
    const number = (n) => new RegExp(`(^|[^0-9.])${String(n).replace('.', '\\.')}([^0-9.]|$)`);
    for (const [muscle, band] of Object.entries(bands)) {
      const label = TAXONOMY.muscle(muscle)?.label ?? muscle;
      const names = [label, muscle, muscle.replaceAll('_', ' ')].map((n) => n.toLowerCase());
      const line = lines.find((l) => names.some((n) => l.toLowerCase().includes(n)) && number(band.floor).test(l) && number(band.ceiling).test(l));
      assert.ok(line, `${label}: a line gives its weekly sets with the band ${band.floor} to ${band.ceiling}`);
    }
  });

  test('reports an unverified read-back', () => {
    const plan = clone(MD.hevyPlan);
    plan.header.verification = 'unverified';
    plan.runtime.pushed.B.verification = { status: 'mismatch', fields: ['ex0.s2.weightKg'], routineNote: 'not_readable', at: '2026-11-22T10:02:06Z' };
    const text = render(plan);
    assert.match(text, /unverified|did not match|not match|mismatch/i);
  });

  test('is deterministic and does not modify the plan', () => {
    const plan = deepFreeze(clone(MD.hevyPlan));
    const first = store('renderPlanMarkdown')(plan, ctxFor(plan));
    const second = store('renderPlanMarkdown')(plan, ctxFor(plan));
    assert.equal(first, second);
    assert.deepEqual(plan, MD.hevyPlan);
  });
});

describe('renderManualEntry, the local-only entry guide (DESIGN.md 6c, 11.8)', () => {
  const render = (plan) => store('renderManualEntry')(clone(plan), ctxFor(plan));

  test('gives the folder title, each routine title and each exercise by its exact Hevy title', () => {
    const text = render(MD.localPlan);
    assertLfText(text);
    assert.ok(text.includes('Dumbbell Basics'));
    assert.ok(text.includes('A - Full Body'));
    for (const title of ['Goblet Squat', 'Incline Bench Press (Dumbbell)', 'Dumbbell Row']) assert.ok(text.includes(title), title);
  });

  test('gives each weight in the user\'s unit, "empty" for an empty load, and the rep ranges', () => {
    const text = render(MD.localPlan);
    assert.ok(text.includes('40 lb'), '40 lb goblet squat');
    assert.ok(text.includes('55 lb'), '55 lb row');
    assert.match(text, /empty/i);
    assert.ok(text.includes('8-12'));
    assert.ok(text.includes('10-15'));
    assert.doesNotMatch(text, /\b\d+(\.\d+)? ?kg\b/, 'a pounds user sees no kilograms');
  });

  test('also renders a Hevy-mode plan (export writes both files)', () => {
    const text = render(MD.hevyPlan);
    assertLfText(text);
    assert.ok(text.includes('Full Body 2x'));
    for (const title of exerciseTitles(MD.hevyPlan)) assert.ok(text.includes(title), title);
    assert.ok(text.includes('62.5 kg'));
  });

  test('is deterministic and does not modify the plan', () => {
    const plan = deepFreeze(clone(MD.localPlan));
    assert.equal(store('renderManualEntry')(plan, ctxFor(plan)), store('renderManualEntry')(plan, ctxFor(plan)));
    assert.deepEqual(plan, MD.localPlan);
  });

  test('a changed load changes the guide', () => {
    const plan = clone(MD.localPlan);
    plan.prescription.tracks['tr-07B38369-1'].rx.load = 2500;
    plan.prescription.tracks['tr-07B38369-1'].state = 'PROGRESSING';
    seal(plan);
    const text = render(plan);
    assert.ok(text.includes('25 lb'));
    assert.notEqual(text, render(MD.localPlan));
  });
});
