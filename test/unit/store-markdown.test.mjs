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
import { renderExerciseNote } from '../../engine/notes/render.mjs';
import { slotSets } from '../../engine/store/writeplan.mjs';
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

// D-081 (Stage 6 P6L-01): under the health flag every routine note prescribes "Cool-down: 5 min easy.", and every
// session estimate counts it once at time.cooldownSec, so plan.md's minutes are 5 more a session than the same plan's
// without the flag (300 s adds exactly 5 to a rounded minute count).
describe('renderPlanMarkdown: the estimated minutes count the cool-down the routine note prescribes under the health flag (D-081)', () => {
  const minutesOf = (plan, ctx = ctxFor(plan)) => {
    const lines = store('renderPlanMarkdown')(clone(plan), ctx).split('\n');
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
  const flagged = () => {
    const plan = clone(MD.hevyPlan);
    plan.profile.health = { ...plan.profile.health, screen: { ...plan.profile.health.screen, heartCondition: true }, flag: true, clearance: 'recommended' };
    return plan;
  };

  test('each session is 5 minutes longer with the flag; without it no cool-down is counted', () => {
    assert.equal(MD.hevyPlan.profile.health.flag, false, 'test setup: the fixture has no health flag');
    const plain = minutesOf(MD.hevyPlan);
    const withFlag = minutesOf(flagged());
    assert.deepEqual(Object.keys(withFlag), ['A - Full Body', 'B - Full Body']);
    for (const title of Object.keys(plain)) assert.equal(withFlag[title] - plain[title], R.get('time.cooldownSec') / 60, title);
  });

  test('the minutes follow the rules file: time.cooldownSec 600 adds 10 minutes a session', () => {
    const plain = minutesOf(MD.hevyPlan);
    const plan = flagged();
    const rules = makeRules({ 'time.cooldownSec': { ...R.meta('time.cooldownSec'), value: 600 } });
    const longer = minutesOf(plan, { ...ctxFor(plan), rules, R: rules });
    for (const title of Object.keys(plain)) assert.equal(longer[title] - plain[title], 10, title);
  });
});

// Every session estimate times the same thing (Stage 6 finding P8-F01, D-074): a `reps_only` entry's `double` track on
// the range its DO line shows from week one ([lo, cap], `layout.mjs` `timedRepRange`), never on its base range; and
// the ramp sets the routine note describes at the plan's cap (1 per region at 30 minutes or less, else 2), less those a
// slot writes itself. The fixture's cap is 60 minutes, with warm-up sets off: 2 regions a session, 2 ramp sets each.
describe('renderPlanMarkdown: the estimated minutes time what every session estimate times (P8-F01, D-074)', () => {
  const RAMP = R.get('warmup.ramp').default.map(([reps, loadPct]) => ({ reps, loadPct }));
  const CRUNCH = 'tr-crunch-1';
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
  // Session A with a body-weight crunch on a double track: its base range [12, top] and its shown range [12, cap].
  const withCrunch = (top) => {
    const plan = clone(MD.hevyPlan);
    const entry = DB.entries.get('crunch');
    const row = plan.prescription.tracks['tr-0393F233-1'];
    plan.prescription.tracks[CRUNCH] = {
      ...clone(row), trackId: CRUNCH, slots: ['A3'], entryId: 'crunch', templateId: entry.hevy.templateId, templateType: 'reps_only', method: 'double',
      rx: { load: null, sets: 3, repRange: [12, 30], target: 14, effort: { rirMin: 0, rirMax: 2 }, topSet: null, backoff: null },
      base: { sets: 3, repRange: [12, top], effort: { rirMin: 0, rirMax: 2 } }, grid: null,
    };
    plan.prescription.sessions[0].slots.push({ ...clone(plan.prescription.sessions[0].slots[2]), key: 'A3', entryId: 'crunch', templateId: entry.hevy.templateId, templateType: 'reps_only', trackId: CRUNCH, restSeconds: 60, warmups: [], cautionIds: [] });
    return plan;
  };

  test('a reps_only double track is timed on the range its DO line shows, whatever the top of its base range', () => {
    assert.equal(DB.entries.get('crunch').hevy.type, 'reps_only', 'test setup: the crunch has no load');
    const narrow = minutesOf(withCrunch(15));
    const wide = minutesOf(withCrunch(30));
    assert.equal(narrow['A - Full Body'], wide['A - Full Body'], 'the base range 12-15 is not what the lifter is told to do');
    assert.ok(narrow['A - Full Body'] > minutesOf(MD.hevyPlan)['A - Full Body'], 'the crunch adds to the session');
  });

  test('a loaded double track stays timed on its base range (DESIGN.md 8.3)', () => {
    const wider = clone(MD.hevyPlan);
    wider.prescription.tracks['tr-6A6C31A5-1'].base.repRange = [8, 30];
    assert.ok(minutesOf(wider)['A - Full Body'] > minutesOf(MD.hevyPlan)['A - Full Body'], 'the lat pulldown is timed on its base range');
  });

  test('at a cap of 30 minutes or less each session counts 1 described ramp set per region, as the routine note states (D-074)', () => {
    const short = clone(MD.hevyPlan);
    short.profile.sessionCapMin = 30;
    const saved = (2 * R.get('time.warmupSetSec')) / 60;
    assert.ok(Number.isInteger(saved), 'test setup: one ramp set fewer in each of 2 regions is whole minutes');
    const full = minutesOf(MD.hevyPlan);
    const at30 = minutesOf(short);
    for (const title of Object.keys(full)) assert.equal(full[title] - at30[title], saved, title);
  });

  test('an accepted longer cap (CAP_OVERRIDE) is the plan\'s cap for the described ramp sets (D-074, planCapMin)', () => {
    const raised = clone(MD.hevyPlan);
    raised.profile.sessionCapMin = 30;
    raised.profile.acceptedDecisions = [{ code: 'CAP_OVERRIDE', scope: {}, value: 45, choice: 'accept', at: '2026-12-01T10:00:00Z' }];
    assert.deepEqual(minutesOf(raised), minutesOf(MD.hevyPlan));
  });

  test('a slot that writes its own ramp sets with warm-up sets off is described only max(0, n - written) more (D-074)', () => {
    const written = clone(MD.hevyPlan);
    assert.equal(written.profile.warmupSets, false, 'test setup: the fixture describes its ramp sets');
    written.prescription.sessions[0].slots[0].warmups = clone(RAMP);
    assert.deepEqual(minutesOf(written), minutesOf(MD.hevyPlan), 'the squat\'s written ramp sets stand in for the 2 the note describes before it');
  });
});

// Review findings p3-advanced N9 and N12: under an overlay ([PRO 2.14]: an easy week, a pain hold) the session table
// renders the temporary prescription, and plan.md must not contradict itself: "lighter" only where the rendered load
// is lighter than the base's, "this week" only for an easy week (a pain hold ends on the lifter's report: "for now"),
// and the weekly sets against the band the validator checked are the base plan's, with the easy week's beside them.
describe('renderPlanMarkdown under an easy week or a pain hold (review findings p3-advanced N9 and N12)', () => {
  const render = (plan) => store('renderPlanMarkdown')(clone(plan), ctxFor(plan));
  const INCLINE = 'tr-07B38369-1';
  const ROW = 'tr-0393F233-1';
  const overlay = (kind, scope) => ({
    kind,
    scope,
    effects: clone(kind === 'EASY_WEEK' ? R.get('easyWeek.effects') : R.get('pain.reduction')),
    expires: kind === 'EASY_WEEK' ? { sessions: 2, days: 7 } : null,
    progress: { sessions: 0 },
    appliedIn: 3,
    appliedAt: '2026-11-20T10:00:00Z',
    reason: kind === 'EASY_WEEK' ? { code: 'EASY_WEEK_EASY_WEEK', params: {} } : { code: 'PAIN_REPORTED', params: { region: 'shoulder' } },
  });
  // The incline press on a coarse dumbbell grid, where 90 % of 7.5 kg rounds back to 7.5 kg.
  const coarse = (plan) => {
    plan.prescription.tracks[INCLINE].grid = { kind: 'list', unit: 'kg', loads: [500, 750, 1000] };
    plan.prescription.tracks[INCLINE].rx.load = 750;
    return plan;
  };
  const section = (text, heading) => {
    const lines = text.split('\n');
    const at = lines.indexOf(`## ${heading}`);
    assert.ok(at >= 0, `plan.md has the section ${heading}`);
    const end = lines.findIndex((line, i) => i > at && line.startsWith('## '));
    return lines.slice(at + 1, end < 0 ? lines.length : end).filter((line) => line.trim() !== '');
  };
  const weeklyTable = (text) => {
    const table = section(text, 'Weekly sets per muscle').filter((line) => line.startsWith('|'));
    const cells = (line) => line.split('|').slice(1, -1).map((c) => c.trim());
    const head = cells(table[0]);
    return { head, rows: table.slice(2).map((line) => Object.fromEntries(cells(line).map((c, i) => [head[i], c]))) };
  };

  test('the load cell says "lighter this week" only where the easy week lowered the load, "same weight, easier this week" where the grid rounded back', () => {
    const plan = coarse(clone(MD.hevyPlan));
    plan.prescription.overlays = { 'ov-0001': overlay('EASY_WEEK', 'plan') };
    const text = render(plan);
    assert.equal(tableCell(text, titleOf('incline_press_dumbbell'), 'Load'), '7.5 kg each (same weight, easier this week)');
    assert.equal(tableCell(text, titleOf('cable_row_v'), 'Load'), '45 kg (lighter this week)', '90 % of 50 kg is 45 kg');
    assert.doesNotMatch(text, /for now/, 'an easy week lasts a week');
  });

  test('a body-weight exercise under an easy week is "easier this week", never "lighter"', () => {
    const plan = clone(MD.hevyPlan);
    const entry = DB.entries.get('crunch');
    plan.prescription.tracks['tr-crunch-1'] = {
      ...clone(plan.prescription.tracks[ROW]), trackId: 'tr-crunch-1', slots: ['B3'], entryId: 'crunch', templateId: entry.hevy.templateId, templateType: 'reps_only',
      rx: { load: null, sets: 3, repRange: [12, 30], target: 14, effort: { rirMin: 0, rirMax: 2 }, topSet: null, backoff: null },
      base: { sets: 3, repRange: [12, 20], effort: { rirMin: 0, rirMax: 2 } }, grid: null,
    };
    plan.prescription.sessions[1].slots.push({ ...clone(plan.prescription.sessions[1].slots[2]), key: 'B3', entryId: 'crunch', templateId: entry.hevy.templateId, templateType: 'reps_only', trackId: 'tr-crunch-1', restSeconds: 60 });
    plan.prescription.overlays = { 'ov-0001': overlay('EASY_WEEK', 'plan') };
    assert.equal(tableCell(render(plan), entry.hevy.title, 'Load'), 'bodyweight (easier this week)');
  });

  test('a pain hold says "for now", lighter or not, and leaves the exercises it does not cover unmarked', () => {
    const plan = coarse(clone(MD.hevyPlan));
    plan.prescription.overlays = { 'ov-0001': overlay('PAIN_REDUCTION', { tracks: [INCLINE, ROW] }) };
    const text = render(plan);
    assert.equal(tableCell(text, titleOf('cable_row_v'), 'Load'), '40 kg (lighter for now)', '80 % of 50 kg is 40 kg');
    assert.equal(tableCell(text, titleOf('incline_press_dumbbell'), 'Load'), '5 kg each (lighter for now)', 'a pain reduction rounds to the easier load');
    assert.equal(tableCell(text, titleOf('squat_barbell'), 'Load'), '100 kg', 'the squat is not covered');
    assert.doesNotMatch(text, /this week/);
    plan.prescription.tracks[INCLINE].rx.load = 500;
    assert.equal(tableCell(render(plan), titleOf('incline_press_dumbbell'), 'Load'), '5 kg each (same weight, easier for now)', 'no lighter dumbbell than the lightest');
  });

  test('without an overlay no load cell carries a mark', () => {
    assert.doesNotMatch(render(MD.hevyPlan), /\((lighter|easier|same weight)/);
  });

  test('under an easy week the weekly sets are the base plan\'s, which the validator checked, with the easy week\'s in a labelled column beside them', () => {
    const plan = clone(MD.hevyPlan);
    plan.prescription.overlays = { 'ov-0001': overlay('EASY_WEEK', 'plan') };
    const text = render(plan);
    const base = weeklyTable(render(MD.hevyPlan));
    const easy = weeklyTable(text);
    assert.deepEqual(base.head, ['Muscle', 'Sets a week', 'Direct sets', 'Floor', 'Ceiling']);
    assert.deepEqual(easy.head, ['Muscle', 'Sets a week', 'Direct sets', 'This easy week', 'Floor', 'Ceiling']);
    assert.deepEqual(easy.rows.map(({ 'This easy week': _now, ...row }) => row), base.rows, 'every base column is the plan without the easy week');
    assert.ok(easy.rows.some((row) => Number(row['This easy week']) < Number(row['Sets a week'])), 'the easy week has fewer sets');
    assert.ok(easy.rows.every((row) => Number(row['This easy week']) <= Number(row['Sets a week'])));
    assert.ok(text.includes('An easy week is under way.'), 'the column is explained');
    assert.equal(section(text, 'Balance').join('\n'), section(render(MD.hevyPlan), 'Balance').join('\n'), 'the balance is the base plan\'s');
  });

  test('a pain hold that keeps the sets adds no column', () => {
    assert.equal(R.get('pain.reduction').setsBp, 10_000, 'test setup: a pain reduction keeps the sets');
    const plan = clone(MD.hevyPlan);
    plan.prescription.overlays = { 'ov-0001': overlay('PAIN_REDUCTION', { tracks: [ROW] }) };
    assert.deepEqual(weeklyTable(render(plan)), weeklyTable(render(MD.hevyPlan)));
  });
});

// Review finding p4-pounds P4F-04: at a ceiling hold (every set at the top of the range at a load with no next step)
// the engine holds the track with the target it had, often the range's bottom; the notes tell the lifter to stay at the
// top, so plan.md's target column gives that top and why, from the proposal the engine stored for the hold.
describe('renderPlanMarkdown: the target column at a ceiling (review finding p4-pounds P4F-04)', () => {
  const render = (plan) => store('renderPlanMarkdown')(clone(plan), ctxFor(plan));
  const INCLINE = 'tr-07B38369-1';
  const HEAVIEST = 3000;
  const proposal = (kind, code, trigger, params, status = 'open') => ({
    proposalId: `pr-${kind === 'COARSE_STEP' ? 'c' : 'b'}0000000000${status === 'open' ? 'a' : 'b'}`,
    kind, scope: { trackId: INCLINE }, trigger, status, openedIn: 2, reason: { code, params },
    options: [{ id: 'SWAP_VARIATION', effect: { direction: 'harder' }, validatorOk: true }], recommended: 'SWAP_VARIATION',
  });
  const atTop = (proposals, load = HEAVIEST) => {
    const plan = clone(MD.hevyPlan);
    const track = plan.prescription.tracks[INCLINE];
    track.rx = { ...track.rx, load, repRange: [8, 15], target: 8 };
    track.state = 'STALLED';
    plan.runtime.proposals = Object.fromEntries(proposals.map((p) => [p.proposalId, p]));
    return plan;
  };
  const cellOf = (plan) => tableCell(render(plan), titleOf('incline_press_dumbbell'), 'Target reps');

  test('held at the heaviest weight with every set at the top: the top and "heaviest weight", open or declined', () => {
    assert.equal(MD.hevyPlan.prescription.tracks[INCLINE].grid.loads.at(-1), HEAVIEST, 'test setup: 30 kg is the heaviest dumbbell');
    const beyond = (status) => proposal('PROGRESS_BEYOND', 'NO_HEAVIER_LOAD', { load: HEAVIEST }, { load: HEAVIEST, top: 15 }, status);
    assert.equal(cellOf(atTop([beyond('open')])), '15 (heaviest weight)');
    assert.equal(cellOf(atTop([beyond('declined')])), '15 (heaviest weight)');
  });

  test('a jump too large to take: the top and why', () => {
    const coarse = proposal('COARSE_STEP', 'JUMP_TOO_LARGE', { load: 2800 }, { load: 2800, top: 15 });
    assert.equal(cellOf(atTop([coarse], 2800)), '15 (next weight is a big jump)');
  });

  test('a hold the track has left (another load, another range top) and a stall are not a ceiling', () => {
    assert.equal(cellOf(atTop([proposal('PROGRESS_BEYOND', 'NO_HEAVIER_LOAD', { load: HEAVIEST }, { load: HEAVIEST, top: 15 })], 2800)), '8');
    assert.equal(cellOf(atTop([proposal('PROGRESS_BEYOND', 'NO_HEAVIER_LOAD', { load: HEAVIEST }, { load: HEAVIEST, top: 12 })])), '8');
    assert.equal(cellOf(atTop([proposal('STALL', 'NO_PROGRESS', { since: 'w-1' }, { exposures: 4 })])), '8');
    assert.equal(cellOf(atTop([])), '8');
  });

  test('under an easy week the rendered target stands (the range\'s bottom)', () => {
    const plan = atTop([proposal('PROGRESS_BEYOND', 'NO_HEAVIER_LOAD', { load: HEAVIEST }, { load: HEAVIEST, top: 15 })]);
    plan.prescription.overlays = { 'ov-0001': { kind: 'EASY_WEEK', scope: 'plan', effects: clone(R.get('easyWeek.effects')), expires: { sessions: 2, days: 7 }, progress: { sessions: 0 }, appliedIn: 3, appliedAt: '2026-11-20T10:00:00Z', reason: { code: 'EASY_WEEK_EASY_WEEK', params: {} } } };
    assert.equal(cellOf(plan), '8');
  });

  test('a body-weight exercise at its rep cap: the cap and "most reps"', () => {
    const plan = clone(MD.hevyPlan);
    const entry = DB.entries.get('crunch');
    const id = 'tr-crunch-1';
    plan.prescription.tracks[id] = {
      ...clone(plan.prescription.tracks[INCLINE]), trackId: id, slots: ['B3'], entryId: 'crunch', templateId: entry.hevy.templateId, templateType: 'reps_only',
      rx: { load: null, sets: 3, repRange: [12, 30], target: 14, effort: { rirMin: 0, rirMax: 2 }, topSet: null, backoff: null },
      base: { sets: 3, repRange: [12, 20], effort: { rirMin: 0, rirMax: 2 } }, grid: null, state: 'STALLED',
    };
    plan.prescription.sessions[1].slots.push({ ...clone(plan.prescription.sessions[1].slots[2]), key: 'B3', entryId: 'crunch', templateId: entry.hevy.templateId, templateType: 'reps_only', trackId: id, restSeconds: 60 });
    const p = { ...proposal('PROGRESS_BEYOND', 'NO_HEAVIER_LOAD', { load: null }, { load: null, top: 30 }), scope: { trackId: id } };
    plan.runtime.proposals = { [p.proposalId]: p };
    assert.equal(tableCell(render(plan), entry.hevy.title, 'Target reps'), '30 (most reps)');
  });
});

// Review finding p5-returning P5L-02: plan.md gave a body-weight back extension "week 1: see note" while its note had
// no week-one line, since a find-your-working-weight instruction on an exercise without a weight renders nothing
// (10.1). The cell points to the note only when the note carries the track's week-one instruction; each case is
// checked against the note renderer itself, so the cell and the note cannot drift apart.
describe('renderPlanMarkdown: "week 1: see note" only when the note carries a week-one line (review finding P5L-02)', () => {
  const render = (plan) => store('renderPlanMarkdown')(clone(plan), ctxFor(plan));
  const ROW = 'tr-0393F233-1';
  const BACK = 'tr-back-1';
  const EN = JSON.parse(fs.readFileSync(path.join(REPO, 'data', 'notes', 'en.json'), 'utf8'));
  const FIND_BACK = Object.freeze({ kind: 'find_working_weight', reps: 12, rir: 3 });
  const CALIBRATE_BACK = Object.freeze({ kind: 'calibrate', upIfRepsAbove: 15, downIfRepsBelow: 10, rir: 3, step: null, unit: null });
  const CALIBRATE_ROW = Object.freeze({ kind: 'calibrate', upIfRepsAbove: 12, downIfRepsBelow: 8, rir: 2, step: 5, unit: 'kg' });
  const FIND_ROW = Object.freeze({ kind: 'find_working_weight', reps: 10, rir: 2 });
  const easyWeek = () => ({
    'ov-0001': {
      kind: 'EASY_WEEK', scope: 'plan', effects: clone(R.get('easyWeek.effects')), expires: { sessions: 2, days: 7 }, progress: { sessions: 0 },
      appliedIn: 3, appliedAt: '2026-11-20T10:00:00Z', reason: { code: 'EASY_WEEK_EASY_WEEK', params: {} },
    },
  });
  // Session B with a body-weight back extension (reps_only, 3 x 10-15 at 2-3 RIR) that has never been done.
  const withBack = (weekOne) => {
    const plan = clone(MD.hevyPlan);
    const entry = DB.entries.get('back_extension_45');
    plan.prescription.tracks[BACK] = {
      ...clone(plan.prescription.tracks[ROW]), trackId: BACK, slots: ['B3'], entryId: entry.id, templateId: entry.hevy.templateId, templateType: 'reps_only',
      confidence: null, blockBest: null, lastAnchor: null, lastExposureAt: null, grid: null,
      rx: { load: null, sets: 3, repRange: [10, 15], target: 10, effort: { rirMin: 2, rirMax: 3 }, topSet: null, backoff: null },
      base: { sets: 3, repRange: [10, 15], effort: { rirMin: 2, rirMax: 3 } },
      ...(weekOne === null ? {} : { weekOne: clone(weekOne) }),
    };
    plan.prescription.sessions[1].slots.push({
      ...clone(plan.prescription.sessions[1].slots[2]), key: 'B3', entryId: entry.id, templateId: entry.hevy.templateId, templateType: 'reps_only', trackId: BACK,
      restSeconds: 60, alternatives: [],
    });
    return plan;
  };
  const withRow = (weekOne, rx = {}) => {
    const plan = clone(MD.hevyPlan);
    const track = plan.prescription.tracks[ROW];
    track.weekOne = clone(weekOne);
    Object.assign(track.rx, rx);
    return plan;
  };
  const slotOf = (plan, trackId) => plan.prescription.sessions.flatMap((s) => s.slots).find((s) => s.trackId === trackId);
  const cellOf = (plan, trackId) => tableCell(render(plan), titleOf(slotOf(plan, trackId).entryId), 'Target reps');
  // The note the renderer writes for the slot from the same rendered prescription plan.md shows: whether its DO line
  // says to find a weight or its PROGRESS line holds a week-one calibration.
  const noteCarriesWeekOne = (plan, trackId) => {
    const slot = slotOf(plan, trackId);
    const track = plan.prescription.tracks[trackId];
    const planned = slotSets(plan, slot, { R, db: DB, lenient: true });
    const note = renderExerciseNote(slot, {
      entry: DB.entries.get(slot.entryId), rx: planned.rendered, unit: track.unit, swaps: [], instruction: track.weekOne ?? null,
      cautionIds: [], stressByRegion: {}, safetyLine: false, carried: {}, phrasebook: EN, R,
    });
    return /week 1/.test(note.lines.PROGRESS) || /find a weight/i.test(note.lines.DO);
  };
  const expectCell = (plan, trackId, expected, why) => {
    assert.equal(cellOf(plan, trackId), expected, why);
    assert.equal(noteCarriesWeekOne(plan, trackId), expected === 'week 1: see note', `${why}: the note agrees`);
  };

  test('a body-weight exercise with a find-your-working-weight instruction shows its target: its note has no weight to find', () => {
    expectCell(withBack(FIND_BACK), BACK, '10', 'find_working_weight on reps_only');
  });

  test('a body-weight exercise whose week one calibrates the reps points to the note', () => {
    expectCell(withBack(CALIBRATE_BACK), BACK, 'week 1: see note', 'calibrate on reps_only');
    expectCell(withBack(null), BACK, '10', 'no instruction');
  });

  test('an overlay holds a calibration back, so the rendered target stands; a find-a-weight line on a loaded exercise stays', () => {
    const back = withBack(CALIBRATE_BACK);
    back.prescription.overlays = easyWeek();
    expectCell(back, BACK, '10', 'calibrate on reps_only under an easy week');
    const row = withRow(CALIBRATE_ROW);
    row.prescription.overlays = easyWeek();
    expectCell(row, ROW, '8', 'calibrate on a loaded exercise under an easy week: the range\'s bottom');
    const empty = withRow(FIND_ROW, { load: null });
    empty.prescription.overlays = easyWeek();
    expectCell(empty, ROW, 'week 1: see note', 'an empty load under an easy week still says to find the weight');
  });

  test('a loaded exercise points to the note while it calibrates or finds its weight, also on a grid of one load', () => {
    expectCell(withRow(CALIBRATE_ROW), ROW, 'week 1: see note', 'calibrate on a loaded exercise');
    expectCell(withRow(FIND_ROW, { load: null }), ROW, 'week 1: see note', 'find_working_weight on an empty load');
    const fixed = withRow(FIND_ROW, { load: null });
    fixed.prescription.tracks[ROW].grid = { kind: 'list', unit: 'kg', loads: [2000] };
    expectCell(fixed, ROW, 'week 1: see note', 'one load: the PROGRESS line calibrates the reps');
  });

  test('a note the user writes carries no week-one line of the plan\'s, so the target shows', () => {
    const plan = withRow(CALIBRATE_ROW);
    slotOf(plan, ROW).noteMode = 'user';
    assert.equal(cellOf(plan, ROW), '10');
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
