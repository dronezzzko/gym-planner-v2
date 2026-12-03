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

// The cell under `column` in the session-table row that names `title` (the first such row), read by the header row
// of that table, so a test names the column it checks rather than its position.
function tableCell(text, title, column) {
  const lines = text.split('\n');
  const at = lines.findIndex((line) => line.startsWith('|') && line.includes(` ${title} `));
  assert.ok(at >= 0, `a table row names ${title}`);
  let head = at;
  while (head > 0 && !lines[head].startsWith('| # |')) head -= 1;
  const cellsOf = (line) => line.split('|').slice(1, -1).map((cell) => cell.trim());
  const index = cellsOf(lines[head]).indexOf(column);
  assert.ok(index >= 0, `the table of ${title} has the column ${column}: ${lines[head]}`);
  return cellsOf(lines[at])[index];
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
    const text = render(plan);
    // 6c's session table: order, exercise, sets x reps, target reps, load, effort, rest, superset.
    const supersetCell = (slot) => tableCell(text, titleOf(slot.entryId), 'Superset');
    assert.equal(supersetCell(slots[0]), 'pair 1', 'the first member shows the pair');
    assert.equal(supersetCell(slots[1]), 'pair 1', 'both members show the same pair');
    assert.equal(supersetCell(slots[2]), '-', 'an exercise outside the pair shows none');
  });

  // §1 and §9: a recalculation's rep targets reach the user; Hevy holds only the range, so the note's DO line names the
  // target (10.1) and plan.md, the plan file's readable twin (D-016: the plan file is the source of every target), gives
  // it a column (review finding p1-beginner/coach/P1-05). The fixture's tracks hold targets 7, 8 and 10 in session A.
  test('gives each exercise its rep target in a "Target reps" column after "Sets x reps" (§1, §9; D-016)', () => {
    const plan = MD.hevyPlan;
    const text = render(plan);
    const header = text.split('\n').find((line) => line.startsWith('| # |'));
    assert.equal(header, '| # | Exercise | Sets x reps | Target reps | Load | Effort | Rest | Superset |');
    for (const session of plan.prescription.sessions) {
      for (const slot of session.slots) {
        const target = plan.prescription.tracks[slot.trackId].rx.target;
        assert.equal(tableCell(text, titleOf(slot.entryId), 'Target reps'), String(target), `${slot.key}: target ${target}`);
      }
    }
  });

  test('the target column reads "week 1: see note" while a track holds its week-one instruction, "see note" for an empty load, "N (top set)" for a top set, and "-" for an exercise the user keeps', () => {
    const plan = clone(MD.hevyPlan);
    const [first, second, third] = plan.prescription.sessions[0].slots;
    const tracks = plan.prescription.tracks;
    tracks[first.trackId].weekOne = { kind: 'calibrate', upIfRepsAbove: 10, downIfRepsBelow: 6, rir: 3, step: 2.5, unit: 'kg' };
    tracks[second.trackId].rx.load = null;
    tracks[third.trackId].method = 'top_backoff';
    tracks[third.trackId].rx = { ...tracks[third.trackId].rx, repRange: [3, 5], target: 4, topSet: { repRange: [3, 5], target: 4 }, backoff: { sets: 2, repRange: [5, 6], load: 5000 } };
    const kept = plan.prescription.sessions[1].slots[0];
    kept.managed = false;
    seal(plan);
    const text = render(plan);
    assert.equal(tableCell(text, titleOf(first.entryId), 'Target reps'), 'week 1: see note');
    assert.equal(tableCell(text, titleOf(second.entryId), 'Target reps'), 'see note');
    assert.equal(tableCell(text, titleOf(third.entryId), 'Target reps'), '4 (top set)');
    assert.equal(tableCell(text, titleOf(kept.entryId), 'Target reps'), '-');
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

// D-062 (Stage 6 finding P8-03): with warm-up sets off, the routine note tells the lifter to do 2 light ramp sets before
// the first upper-body and the first lower-body compound, and every session estimate counts them like written ramp sets
// at time.warmupSetSec each. In the fixture those are A0 (squat, lower) and A1 (bench press, upper) in A, and B0
// (Romanian deadlift, lower) and B1 (incline dumbbell press, upper) in B: 4 ramp sets a session.
describe('renderPlanMarkdown: the estimated minutes count the ramp sets the routine note describes (D-062; Stage 6 finding P8-03)', () => {
  const RAMP_AT = ['A0', 'A1', 'B0', 'B1'];
  const RAMP = R.get('warmup.ramp').default.map(([reps, loadPct]) => ({ reps, loadPct }));
  const minutesOf = (plan) => {
    const lines = store('renderPlanMarkdown')(clone(plan), ctxFor(plan)).split('\n');
    const at = lines.indexOf('## Estimated minutes per session');
    assert.ok(at >= 0, 'plan.md has the estimated minutes');
    const out = {};
    for (const line of lines.slice(at + 1)) {
      if (line.startsWith('## ')) break;
      const m = /^- (.+): about (\d+) min$/.exec(line);
      if (m) out[m[1]] = Number(m[2]);
    }
    return out;
  };
  const withWarmups = (written) => {
    const plan = clone(MD.hevyPlan);
    plan.profile.warmupSets = true;
    for (const session of plan.prescription.sessions) {
      for (const slot of session.slots) slot.warmups = written && RAMP_AT.includes(slot.key) ? clone(RAMP) : [];
    }
    return plan;
  };

  test('warm-up sets off: each session is timed with the described ramp sets, the same minutes as the routine writing them', () => {
    assert.equal(MD.hevyPlan.profile.warmupSets, false, 'test setup: the fixture has warm-up sets off');
    assert.ok(MD.hevyPlan.prescription.sessions.every((s) => s.slots.every((slot) => slot.warmups.length === 0)), 'test setup: no ramp set is written');
    const described = minutesOf(MD.hevyPlan);
    assert.deepEqual(Object.keys(described), ['A - Full Body', 'B - Full Body']);
    assert.deepEqual(described, minutesOf(withWarmups(true)));
  });

  test('the described ramp sets add 4 x time.warmupSetSec to each session against a routine that writes none', () => {
    const added = (RAMP.length * 2 * R.get('time.warmupSetSec')) / 60;
    assert.ok(Number.isInteger(added), 'test setup: the ramp sets come to whole minutes');
    const described = minutesOf(MD.hevyPlan);
    const none = minutesOf(withWarmups(false));
    for (const title of Object.keys(described)) assert.equal(described[title] - none[title], added, title);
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
