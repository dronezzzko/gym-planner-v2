// Tests for the plain-language parts of renderPlanMarkdown (package S4-15; DESIGN.md 6c "Readable twin": "this version's
// changelog in plain language"; 13.5: the user is never told to run commands; [PRO] 2.17 changelog items; BRIEF §1:
// most users are not developers). Persona review P1-06 found plan.md's changelog in engine terms (slot keys, codes such
// as COARSE_STEP), a duration change hidden ("empty load, 4 sets -> empty load, 4 sets"), an edit adopted from the app
// with no question shown as ", on your answer" (the renderer read `auto: false` as an answer), and a roll-back section
// of `node engine/cli.mjs` commands.
//
// Readings (listed in the package's test report):
// - "Plain language" is read as: exercises and sessions by name (never a track id, slot key or engine code), each
//   change as the values that changed with a reason in words, and items about weights, reps and sets that changed none
//   of them left out unless they record the user's choice, which are gathered in one line per reason (persona reviews
//   P5-08 and P7-09).
// - A change is the user's choice only when the item records one: an accepted proposal option (`reason.params.proposalId`,
//   reason `<KIND>_<OPTION>`) or an answered question (`reason.params.questionId`). `auto: false` alone is not one: it
//   is also the flag of an edit adopted from the app with no question ([SYN 2.3.7] V5, S3, E1; plan.schema.json `auto`:
//   "false for an accepted proposal or a user request").
// - The fixture is test/fixtures/engine/store-markdown.json with the toy database, as store-markdown.test.mjs uses it;
//   each test adds the changelog items, proposals or decisions it checks to a copy.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { contentHash } from '../../engine/util/canonical.mjs';
import { loadTaxonomy } from '../../engine/db/load.mjs';
import { setCeiling } from '../../engine/progress/decide.mjs';
import { REPO, clone, deepFreeze, fixture, makeRules, store } from './store-harness.test.mjs';
import { GRID, at, carried, decideContext, makeExposure, makeTrack, proposalOf, runDecide, timed } from './progress-harness.test.mjs';

const MD = fixture('markdown');
const R = makeRules();
const TOY = JSON.parse(fs.readFileSync(path.join(REPO, 'test', 'fixtures', 'db', 'toy-base.json'), 'utf8'));
const SORTED = [...TOY.entries].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
const DB = {
  version: '1.0.0',
  hash: contentHash(SORTED),
  taxonomyVersion: '1.0.0',
  entries: new Map(SORTED.map((entry) => [entry.id, entry])),
  byTemplate: new Map(SORTED.map((entry) => [entry.hevy.templateId, entry.id])),
  slices: ['push-horizontal', 'push-vertical', 'pull-horizontal', 'pull-vertical', 'knee', 'hip', 'arms', 'trunk-calves-neck'],
  pending: [],
};
const TAXONOMY = loadTaxonomy({ root: REPO });

// Fixture tracks (session A: A0 squat, A1 bench press, A2 lat pulldown; session B: B0 Romanian deadlift, B1 incline
// dumbbell press, B2 seated cable row).
const SQUAT = 'tr-D04AC939-1';
const BENCH = 'tr-79D0BB3A-1';
const PULLDOWN = 'tr-6A6C31A5-1';
const RDL = 'tr-2B4B7310-1';
const INCLINE = 'tr-07B38369-1';
const ROW = 'tr-0393F233-1';
const PLANK = 'tr-C6C9B8A0-1';
const PLANK_TEMPLATE = 'C6C9B8A0';
const CATALOG = { templates: [{ id: PLANK_TEMPLATE, title: 'Plank', type: 'duration' }] };

const ENGINE_CODE = /\b[A-Z]{2,}(?:_[A-Z]+)+\b/;
const TRACK_ID = /\btr-[0-9A-F]{8}-\d+\b/;
const SLOT_KEY = /\b[A-Z][0-9]{1,2}\b/;

function render(plan, extra = {}) {
  return store('renderPlanMarkdown')(plan, { db: DB, taxonomy: TAXONOMY, R, rules: R, resolution: null, catalog: CATALOG, links: { links: {} }, phrasebook: null, ...extra });
}

function section(text, heading) {
  const lines = text.split('\n');
  const at = lines.indexOf(`## ${heading}`);
  assert.ok(at >= 0, `plan.md has the section ${heading}`);
  const end = lines.findIndex((line, i) => i > at && line.startsWith('## '));
  return lines.slice(at + 1, end < 0 ? lines.length : end).filter((line) => line.trim() !== '');
}

function rx(track, over = {}) {
  return { ...clone(track.rx), ...over };
}

let ids = 0;
function item(kind, scope, from, to, reason, extra = {}) {
  ids += 1;
  return { id: `c${ids}`, kind, scope, paths: extra.paths ?? [], from, to, reason, rule: extra.rule ?? 'test.rule', auto: extra.auto ?? true };
}

// A copy of the fixture's Hevy plan with a plank track (a `duration` track the catalog names) and the given changelog.
function planWith(changelog, edit = () => {}) {
  const plan = clone(MD.hevyPlan);
  plan.prescription.tracks[PLANK] = {
    ...clone(plan.prescription.tracks[ROW]),
    trackId: PLANK, slots: [], entryId: null, templateId: PLANK_TEMPLATE, templateType: 'duration', method: 'duration',
    rx: { load: null, sets: 4, repRange: null, target: null, effort: { rirMin: 1, rirMax: 2 }, topSet: null, backoff: null, durationSec: 35 },
    grid: null,
  };
  plan.changelog = changelog;
  edit(plan);
  return plan;
}

// The ceiling a pain hold's end leaves on a track, as recalculate.mjs sets it there (`setCeiling` with `pain`): the
// pre-hold load, marked as a pain build-back's (D-096 (2)), unless an earlier re-entry's higher ceiling is kept.
function holdEnded(plan, trackId, ceiling) {
  setCeiling(plan.prescription.tracks[trackId], ceiling, '2026-11-24T09:00:00Z', { pain: true });
}

describe('renderPlanMarkdown: the changelog in plain language (DESIGN.md 6c; persona review P1-06)', () => {
  test('an exercise order changed in the app names the exercises, says it was kept, and claims no answer the user never gave', () => {
    const plan = planWith([
      item('ADOPTED_EDIT', { session: 'A' }, ['A0', 'A1', 'A2'], ['A1', 'A0', 'A2'], { code: 'APP_REORDER', params: {} }, { auto: false, rule: 'sync.adopt' }),
    ], (p) => {
      const slots = p.prescription.sessions[0].slots;
      p.prescription.sessions[0].slots = [slots[1], slots[0], slots[2]];
    });
    const lines = section(render(plan), 'Changes in this version');
    assert.deepEqual(lines, ['- A - Full Body: Bench Press (Barbell) now comes before Squat (Barbell). Why: your change in the app, kept.']);
    assert.doesNotMatch(lines[0], /answer|you chose/i);
  });

  test('`auto: false` alone never reads as an answer: an edit adopted from the app with no question', () => {
    const track = MD.hevyPlan.prescription.tracks[ROW];
    const plan = planWith([
      item('ADOPTED_EDIT', { session: 'B', slot: 'B2', trackId: ROW }, rx(track), rx(track, { sets: 4 }), { code: 'APP_EDIT', params: { items: [], classes: ['edit'] } }, { auto: false }),
    ]);
    const [line] = section(render(plan), 'Changes in this version');
    assert.equal(line, '- Seated Cable Row - V Grip (Cable): sets 3 -> 4. Why: your change in the app, kept.');
  });

  test('an edit adopted from the app after a reconciliation question says so; one adopted with no question does not ([SYN 2.3.7, 2.3.10])', () => {
    const row = MD.hevyPlan.prescription.tracks[ROW];
    const bench = MD.hevyPlan.prescription.tracks[BENCH];
    const adopted = (scope, from, to, code, params) => item('ADOPTED_EDIT', scope, from, to, { code, params }, { auto: false, rule: 'sync.adopt' });
    const plan = planWith([
      adopted({ session: 'B', slot: 'B2', trackId: ROW }, { slot: 'B2', templateId: '0393F233' }, null, 'APP_REMOVAL', { class: 'mirror' }),
      adopted({ session: 'B', slot: 'B2', trackId: ROW }, { slot: 'B2', templateId: '0393F233' }, null, 'APP_REMOVAL', { class: 'edit' }),
      adopted({ session: 'A', slot: 'A1', trackId: BENCH }, rx(bench), rx(bench, { load: 6000 }), 'APP_EDIT', { items: ['d1'], classes: ['ambiguous'] }),
      adopted({ session: 'B', slot: 'B2', trackId: ROW }, rx(row), rx(row, { load: 4500 }), 'APP_EDIT', { items: ['d2'], classes: ['edit'] }),
      adopted({ session: 'B', slot: 'B3', trackId: PLANK }, { slot: 'B2', templateId: '0393F233', entryId: 'cable_row_v' }, { slot: 'B3', templateId: PLANK_TEMPLATE, entryId: null, title: 'Plank' }, 'APP_SWAP', { class: 'mirror', source: 'w-1' }),
    ]);
    assert.deepEqual(section(render(plan), 'Changes in this version'), [
      '- B - Full Body: Seated Cable Row - V Grip (Cable) removed. Why: your change in the app, kept, on your answer.',
      '- B - Full Body: Seated Cable Row - V Grip (Cable) removed. Why: your change in the app, kept.',
      '- Bench Press (Barbell): weight 62.5 kg -> 60 kg. Why: your change in the app, kept, on your answer.',
      '- Seated Cable Row - V Grip (Cable): weight 50 kg -> 45 kg. Why: your change in the app, kept.',
      '- B - Full Body: Seated Cable Row - V Grip (Cable) swapped for Plank. Why: your change in the app, kept.',
    ]);
  });

  test('an accepted proposal option names the proposal and the choice, with the exercise and the values that changed', () => {
    const track = MD.hevyPlan.prescription.tracks[INCLINE];
    const plan = planWith([
      item('PROPOSAL_OPENED', { trackId: INCLINE, proposalId: 'pr-0123456789ab' }, null, { kind: 'COARSE_STEP' }, { code: 'JUMP_TOO_LARGE', params: {} }),
      item('LOAD_UP', { trackId: INCLINE, slots: ['B1'] }, rx(track, { load: 2000, target: 12 }), rx(track, { load: 2200, target: 8 }),
        { code: 'COARSE_STEP_TAKE_THE_JUMP', params: { proposalId: 'pr-0123456789ab' } }, { auto: false, rule: 'progression.coarseStep.takeTheJump' }),
    ]);
    assert.deepEqual(section(render(plan), 'Changes in this version'), [
      '- Incline Bench Press (Dumbbell): new suggestion: the next weight step is a big jump.',
      '- Incline Bench Press (Dumbbell): weight 20 kg each -> 22 kg each, target reps 12 -> 8. Why: the next weight step is a big jump; you chose to take the jump.',
    ]);
  });

  test('a time change on a duration exercise is shown ("30 s -> 35 s"), not hidden behind unchanged sets', () => {
    const track = planWith([]).prescription.tracks[PLANK];
    const plan = planWith([
      item('REPS_UP', { trackId: PLANK, slots: [] }, rx(track, { durationSec: 30 }), rx(track), { code: 'ALL_SETS_AT_TIME', params: { from: 30, step: 5 } }, { rule: 'progression.duration.up' }),
    ]);
    assert.deepEqual(section(render(plan), 'Changes in this version'), ['- Plank: time per set 30 s -> 35 s. Why: every set held for the full time.']);
  });

  test('an answered question is said to be the user\'s answer; a decision the engine made alone is not', () => {
    const squat = MD.hevyPlan.prescription.tracks[SQUAT];
    const bench = MD.hevyPlan.prescription.tracks[BENCH];
    const plan = planWith([
      item('CALIBRATED', { trackId: SQUAT, slots: ['A0'] }, rx(squat, { load: null }), rx(squat), { code: 'ENTERED_WEIGHT', params: { questionId: 'q-0123456789ab' } }, { auto: false }),
      item('REFIT', { trackId: BENCH, slots: ['A1'] }, rx(bench), rx(bench, { effort: { rirMin: 2, rirMax: 3 } }), { code: 'INPUT_CHANGE', params: { questionId: 'q-ba9876543210', codes: ['REST_OUTSIDE_RANGE'] } }, { auto: false }),
      item('LOAD_UP', { trackId: SQUAT, slots: ['A0'] }, rx(squat, { load: 9750, target: 10 }), rx(squat, { target: 6 }), { code: 'ALL_SETS_AT_TOP', params: { top: 10, sets: 3 } }),
    ]);
    assert.deepEqual(section(render(plan), 'Changes in this version'), [
      '- Squat (Barbell): weight set to 100 kg. Why: the weight you entered.',
      "- Bench Press (Barbell): reps in reserve 1-2 -> 2-3. Why: brought in line with the planner's updated rules or exercise data, on your answer.",
      '- Squat (Barbell): weight 97.5 kg -> 100 kg, target reps 10 -> 6. Why: every set reached the top of the rep range.',
    ]);
  });

  test('a top set and its back-off sets show only the fields that changed; "put the plan\'s back" on an app edit reads as the user\'s answer', () => {
    const base = MD.hevyPlan.prescription.tracks[SQUAT];
    const top = { ...rx(base), topSet: { repRange: [3, 5], target: 3 }, backoff: { sets: 2, repRange: [5, 6], load: 8500 } };
    const plan = planWith([
      item('TOP_SET_AUTOREG', { trackId: SQUAT, slots: ['A0'] }, top, { ...top, load: 10250, topSet: { repRange: [3, 5], target: 4 }, backoff: { ...top.backoff, load: 8750 } },
        { code: 'RPE_AUTOREG', params: { eRef: 11083, raw: 9637 } }),
      item('OPTION_APPLIED', { session: 'B', slot: 'B2', trackId: ROW }, rx(MD.hevyPlan.prescription.tracks[ROW], { sets: 4 }), rx(MD.hevyPlan.prescription.tracks[ROW]),
        { code: 'PUT_PLAN_BACK', params: { questionId: 'q-0123456789ab', codes: ['VOLUME_ABOVE_CEILING'], edit: 'APP_EDIT' } }, { auto: false }),
    ], (p) => { p.prescription.tracks[SQUAT].method = 'top_backoff'; });
    assert.deepEqual(section(render(plan), 'Changes in this version'), [
      '- Squat (Barbell): top set weight 100 kg -> 102.5 kg, top set target reps 3 -> 4, back-off weight 85 kg -> 87.5 kg. Why: set from the effort you logged on the top set.',
      "- Seated Cable Row - V Grip (Cable): sets 4 -> 3. Why: a plan check questioned your change in the app, and you chose to put the plan's back.",
    ]);
  });

  test('a track item is named by its own exercise, not by slot keys that a new layout gave to other exercises', () => {
    const track = MD.hevyPlan.prescription.tracks[RDL];
    const plan = planWith([
      item('LOAD_DOWN', { trackId: RDL, slots: ['A0'] }, rx(track, { load: 8250 }), rx(track), { code: 'BELOW_RANGE_TWICE', params: {} }),
    ]);
    const [line] = section(render(plan), 'Changes in this version');
    assert.equal(line, '- Romanian Deadlift (Barbell): weight 82.5 kg -> 80 kg. Why: below the rep range twice in a row.');
  });

  test('the same exercise on two tracks is told apart by the sessions that hold it', () => {
    const plan = planWith([], (p) => {
      const twin = { ...clone(p.prescription.tracks[ROW]), trackId: 'tr-0393F233-2', slots: ['A3'] };
      p.prescription.tracks['tr-0393F233-2'] = twin;
      p.prescription.sessions[0].slots.push({ ...clone(p.prescription.sessions[1].slots[2]), key: 'A3', trackId: 'tr-0393F233-2' });
      const track = p.prescription.tracks[ROW];
      p.changelog = [item('REPS_UP', { trackId: ROW, slots: ['B2'] }, rx(track, { target: 9 }), rx(track), { code: 'TARGET_MET', params: {} })];
    });
    const [line] = section(render(plan), 'Changes in this version');
    assert.equal(line, '- Seated Cable Row - V Grip (Cable) in B - Full Body: target reps 9 -> 10. Why: you reached the rep target.');
  });

  // Persona reviews P5-08 and P7-09: a line whose from and to are the same is not a change, so an item that changed
  // nothing the user sees is left out; one that records the user's choice or answer is acknowledged, one line per reason.
  test('items that changed no weight, reps or sets are left out, unless they record the user\'s choice, which share one line per reason', () => {
    const refits = ['A1', 'A2'].map((slot, i) => {
      const id = [BENCH, PULLDOWN][i];
      const track = MD.hevyPlan.prescription.tracks[id];
      return item('REFIT', { trackId: id, slots: [slot] }, rx(track), rx(track), { code: 'PROFILE_CHANGE', params: { fields: ['sessionCapMin'] } }, { rule: 'progression.refit' });
    });
    assert.deepEqual(section(render(planWith(refits)), 'Changes in this version'), ['No change to your exercises, weights, reps, sets or rests in this version.']);
    const choices = [SQUAT, RDL].map((id) => {
      const track = MD.hevyPlan.prescription.tracks[id];
      return item('OPTION_APPLIED', { trackId: id, slots: [] }, rx(track), rx(track), { code: 'PAIN_KEEP_REDUCED', params: { proposalId: `pr-${id.slice(3, 11).toLowerCase()}0000` } }, { auto: false });
    });
    const squat = MD.hevyPlan.prescription.tracks[SQUAT];
    assert.deepEqual(section(render(planWith([...refits, ...choices, item('REPS_UP', { trackId: SQUAT, slots: ['A0'] }, rx(squat, { target: 6 }), rx(squat), { code: 'TARGET_MET', params: {} })])), 'Changes in this version'), [
      '- Pain reported where this exercise loads; you chose to keep it lighter, with no change to weight, reps or sets: Squat (Barbell) and Romanian Deadlift (Barbell).',
      '- Squat (Barbell): target reps 6 -> 7. Why: you reached the rep target.',
    ]);
  });

  // Persona review P3-02: while a pain hold lasts, the lifter lifts the lighter load its reduction renders; when the pain
  // is better, that load becomes the base and builds back toward the ceiling ([PRO] 2.3 T15, 2.14). The item's `from`
  // holds the base load from before the hold, which the lifter did not lift while it lasted, so the line is never a
  // weight cut the better report caused; an exercise with no weight to build back says nothing beyond the overlay's line.
  // Review finding p3-advanced N12 (D-060) changed the expected line: the hold rendered the target at the bottom of the
  // range (8 here) for as long as it lasted, so the base's target from before the hold (10) is no longer told as
  // "target reps 10 -> 8"; the target the build-back starts at is the one the lifter already had.
  // D-096 (2) changed the pace the line tells: the ceiling the hold's end sets is a pain build-back's (`holdEnded`), so
  // each session that earns a step up closes about half the remaining gap, where the one-step rule before it read "one
  // step at a time".
  test('the end of a pain hold builds back from the lighter load the hold rendered toward the ceiling, never a weight cut the better report caused', () => {
    const row = MD.hevyPlan.prescription.tracks[ROW];
    const plank = { load: null, sets: 4, repRange: null, target: null, effort: { rirMin: 1, rirMax: 2 }, topSet: null, backoff: null, durationSec: 35 };
    const better = { code: 'PAIN_BETTER', params: { region: 'lower_back' } };
    const buildBack = { auto: false, rule: 'progression.pain.buildBack' };
    const plan = planWith([
      item('OVERLAY_REVERSED', { overlay: 'ov-0001', tracks: [ROW, PLANK] }, { kind: 'PAIN_REDUCTION' }, null, better, { auto: false, paths: ['/overlays/ov-0001'] }),
      item('PAIN_HOLD', { trackId: ROW, slots: ['B2'] }, rx(row, { load: 6250, target: 10 }), { ...rx(row, { target: 8 }), ceiling: 6250 }, better, { ...buildBack, paths: [`/tracks/${ROW}/rx`] }),
      item('PAIN_HOLD', { trackId: PLANK, slots: [] }, clone(plank), { ...clone(plank), ceiling: null }, better, { ...buildBack, paths: [`/tracks/${PLANK}/rx`] }),
    ], (p) => holdEnded(p, ROW, 6250));
    const lines = section(render(plan), 'Changes in this version');
    assert.deepEqual(lines, [
      '- Seated Cable Row - V Grip (Cable) and Plank: the lighter loads for the pain end. Why: you said the pain is better.',
      '- Seated Cable Row - V Grip (Cable): the pain hold ends: builds back from the lighter 50 kg toward 62.5 kg, each session that earns a step up closing about half the remaining gap, at least one weight step, never past 62.5 kg. Why: you said the pain is better.',
    ]);
    assert.ok(!lines.some((line) => line.includes('62.5 kg -> 50 kg')), 'the base from before the hold is not told as a cut');
  });

  // Review finding p3-advanced N12 (D-060): "Romanian Deadlift (Barbell): the pain hold ends ... target reps 10 -> 6",
  // although the version before already showed 6, the target the hold rendered. With the version the commit replaced
  // (`parent`, which holds the pain reduction), every value is told from what the hold rendered: its target (the range's
  // bottom), and its reps in reserve (the reduction's +2), which the lifter had while it lasted and loses now.
  test('the end of a pain hold tells its target and effort from what the hold rendered in the version before, not from the base before the hold (N12)', () => {
    const row = MD.hevyPlan.prescription.tracks[ROW];
    const better = { code: 'PAIN_BETTER', params: { region: 'lower_back' } };
    const held = rx(row, { load: 6250, target: 11 });
    const parent = planWith([], (p) => {
      p.prescription.tracks[ROW].rx = clone(held);
      p.prescription.tracks[ROW].state = 'PAIN_HOLD';
      p.prescription.overlays = {
        'ov-0001': {
          kind: 'PAIN_REDUCTION', scope: { tracks: [ROW] }, effects: clone(R.get('pain.reduction')), expires: null, progress: { sessions: 0 },
          appliedIn: 2, appliedAt: '2026-11-10T10:00:00Z', reason: { code: 'PAIN_REPORTED', params: { region: 'lower_back' } },
        },
      };
    });
    const plan = planWith([
      item('OVERLAY_REVERSED', { overlay: 'ov-0001', tracks: [ROW] }, { kind: 'PAIN_REDUCTION' }, null, better, { auto: false, paths: ['/overlays/ov-0001'] }),
      item('PAIN_HOLD', { trackId: ROW, slots: ['B2'] }, clone(held), { ...rx(row, { repRange: [8, 13], target: 8 }), ceiling: 6250 }, better, { auto: false, rule: 'progression.pain.buildBack', paths: [`/tracks/${ROW}/rx`] }),
    ], (p) => {
      p.prescription.tracks[ROW].rx.repRange = [8, 13];
      holdEnded(p, ROW, 6250);
    });
    const reserve = (e) => `${e.rirMin}-${e.rirMax}`;
    const added = R.get('pain.reduction').rirAdd;
    const during = { rirMin: Math.min(R.get('effort.rirCap'), row.rx.effort.rirMin + added), rirMax: Math.min(R.get('effort.rirCap'), row.rx.effort.rirMax + added) };
    assert.ok(added > 0, 'test setup: the pain reduction adds reps in reserve');
    const lines = section(render(plan, { parent }), 'Changes in this version');
    // D-096 (2) changed the pace from "one step at a time" to the half-gap build-back.
    const pace = 'each session that earns a step up closing about half the remaining gap, at least one weight step, never past 62.5 kg';
    assert.equal(lines[1], `- Seated Cable Row - V Grip (Cable): the pain hold ends: builds back from the lighter 50 kg toward 62.5 kg, ${pace}; rep range 8-12 -> 8-13, reps in reserve ${reserve(during)} -> ${reserve(row.rx.effort)}. Why: you said the pain is better.`);
    assert.ok(!lines[1].includes('target reps'), 'the target the hold already showed (the range\'s bottom) is not told as a change');
  });

  test('without the version before, a held top-set target is the bottom of the base range, so the build-back does not tell it as a change (N12)', () => {
    const better = { code: 'PAIN_GONE', params: { region: 'knee' } };
    const plan = planWith([], (p) => {
      const squat = p.prescription.tracks[SQUAT];
      squat.method = 'top_backoff';
      squat.rx = { ...squat.rx, repRange: [6, 10], target: 6, topSet: { repRange: [6, 10], target: 6 }, backoff: { sets: 2, repRange: [8, 10], load: 8500 } };
      const from = { ...clone(squat.rx), load: 10000, target: 9, topSet: { repRange: [6, 10], target: 9 }, backoff: { sets: 2, repRange: [8, 10], load: 8500 } };
      p.changelog = [item('PAIN_HOLD', { trackId: SQUAT, slots: ['A0'] }, from, { ...clone(squat.rx), load: 8000, ceiling: 10000 }, better, { auto: false, rule: 'progression.pain.buildBack', paths: [`/tracks/${SQUAT}/rx`] })];
      holdEnded(p, SQUAT, 10000);
    });
    const [line] = section(render(plan), 'Changes in this version');
    // D-096 (2) changed the pace from "one step at a time" to the half-gap build-back.
    assert.equal(line, '- Squat (Barbell): the pain hold ends: top set weight builds back from the lighter 80 kg toward 100 kg, each session that earns a step up closing about half the remaining gap, at least one weight step, never past 100 kg. Why: you said the pain is gone.');
  });

  // D-096 (2), [PRO 2.14, 2.15]: only a pain build-back's ceiling (the mark the hold's end sets) closes half the gap. A
  // hold that ends under an earlier re-entry's higher ceiling keeps that ceiling with the re-entry rule, and a ceiling
  // set before D-096 carries no mark: both build back `progression.buildBackSteps` grid steps per step up, so the line
  // says so, never the half-gap pace the engine will not take.
  test('a pain hold that ends below a ceiling that is not a pain build-back\'s tells the re-entry pace, not the half-gap one (D-096)', () => {
    const better = { code: 'PAIN_BETTER', params: { region: 'lower_back' } };
    assert.equal(R.get('progression.buildBackSteps'), 1, 'test setup: the re-entry build-back takes one grid step');
    const ended = (ceiling, edit) => {
      const row = MD.hevyPlan.prescription.tracks[ROW];
      const plan = planWith([
        item('PAIN_HOLD', { trackId: ROW, slots: ['B2'] }, rx(row, { load: 6250, target: 10 }), { ...rx(row, { target: 8 }), ceiling }, better, { auto: false, rule: 'progression.pain.buildBack', paths: [`/tracks/${ROW}/rx`] }),
      ], edit);
      return section(render(plan), 'Changes in this version');
    };
    const underReentry = ended(7000, (p) => {
      setCeiling(p.prescription.tracks[ROW], 7000, '2026-11-10T09:00:00Z');
      holdEnded(p, ROW, 6250);
      assert.equal(p.prescription.tracks[ROW].ceiling, 7000, 'test setup: the re-entry\'s higher ceiling is kept');
    });
    assert.deepEqual(underReentry, ['- Seated Cable Row - V Grip (Cable): the pain hold ends: builds back from the lighter 50 kg toward 70 kg, one step at a time. Why: you said the pain is better.']);
    const beforeD096 = ended(6250, (p) => { p.prescription.tracks[ROW].ceiling = 6250; });
    assert.deepEqual(beforeD096, ['- Seated Cable Row - V Grip (Cable): the pain hold ends: builds back from the lighter 50 kg toward 62.5 kg, one step at a time. Why: you said the pain is better.']);
  });

  test('an assisted exercise\'s pain build-back is told in assistance steps, toward the lighter assistance it had before the hold (D-096)', () => {
    const better = { code: 'PAIN_GONE', params: { region: 'shoulder' } };
    const plan = planWith([], (p) => {
      const row = p.prescription.tracks[ROW];
      row.templateType = 'bodyweight_assisted';
      row.rx = { ...row.rx, load: 4000 };
      p.changelog = [item('PAIN_HOLD', { trackId: ROW, slots: ['B2'] }, { ...clone(row.rx), load: 3000 }, { ...clone(row.rx), target: 8, ceiling: 3000 }, better, { auto: false, rule: 'progression.pain.buildBack', paths: [`/tracks/${ROW}/rx`] })];
      holdEnded(p, ROW, 3000);
    });
    const [line] = section(render(plan), 'Changes in this version');
    assert.equal(line, '- Seated Cable Row - V Grip (Cable): the pain hold ends: assistance builds back from the easier 40 kg toward 30 kg, each session that earns a step up closing about half the remaining gap, at least one assistance step, never past 30 kg. Why: you said the pain is gone.');
  });

  test('a re-fit that changed a slot field says which (rest, cautions, extra reserve), from its paths', () => {
    const track = MD.hevyPlan.prescription.tracks[BENCH];
    const plan = planWith([
      item('REFIT', { trackId: BENCH, slots: ['A1'] }, rx(track), rx(track), { code: 'PROFILE_CHANGE', params: { fields: ['injuries'] } },
        { paths: [`/tracks/${BENCH}/rx`, '/sessions/0/slots/1/cautionIds', '/sessions/0/slots/1/extraRir'], rule: 'progression.refit' }),
    ], (p) => { p.prescription.sessions[0].slots[1].extraRir = 1; });
    assert.deepEqual(section(render(plan), 'Changes in this version'), [
      '- Bench Press (Barbell): safety cautions in its note updated, now 1 extra rep in reserve. Why: brought in line with your updated answers (injuries).',
    ]);
  });

  test('no line of a varied changelog shows a track id, a slot key or an engine code', () => {
    const squat = MD.hevyPlan.prescription.tracks[SQUAT];
    const plan = planWith([
      item('ADOPTED_EDIT', { session: 'B', slot: 'B3', trackId: PLANK }, { slot: 'B2', templateId: '0393F233', entryId: 'cable_row_v' },
        { slot: 'B3', templateId: PLANK_TEMPLATE, entryId: null, title: 'Plank', templateType: 'duration' }, { code: 'APP_SWAP', params: { class: 'edit', source: null } }, { auto: false }),
      item('ADOPTED_EDIT', { session: 'A', slots: ['A0', 'A1'] }, { A0: null, A1: null }, { A0: 0, A1: 0 }, { code: 'APP_SUPERSET', params: {} }, { auto: false }),
      item('ADOPTED_EDIT', { session: 'A', slot: 'A2', trackId: PULLDOWN }, { restSeconds: 120, restSource: 'plan' }, { restSeconds: 90, restSource: 'user' }, { code: 'APP_REST', params: { rest: 90 } }, { auto: false }),
      item('PAIN_HOLD', { trackId: SQUAT, slots: ['A0'] }, { state: 'PROGRESSING' }, { state: 'PAIN_HOLD' }, { code: 'PAIN_REPORTED', params: { region: 'knee' } }),
      item('OVERLAY_ADDED', { overlay: 'ov-0001', tracks: [SQUAT] }, null, { kind: 'PAIN_REDUCTION' }, { code: 'PAIN_REPORTED', params: { region: 'knee' } }),
      item('OVERLAY_ADDED', { overlay: 'ov-0002' }, null, { kind: 'EASY_WEEK' }, { code: 'EASY_WEEK_EASY_WEEK', params: { proposalId: 'pr-0d0bd777dbaa' } }, { auto: false }),
      item('OVERLAY_REVERSED', { overlay: 'ov-0002' }, { kind: 'EASY_WEEK' }, null, { code: 'EASY_WEEK_EXPIRED', params: { by: 'sessions' } }),
      item('PROFILE_UPDATE', { fields: ['sessionCapMin'] }, null, null, { code: 'CHECKIN_PROFILE_CHANGE', params: { fields: ['sessionCapMin'] } }, { auto: false }),
      item('RESTRUCTURE', { sessions: ['A', 'B'] }, null, { sessions: 2 }, { code: 'PROFILE_CHANGE', params: { fields: ['sessionCapMin'] } }, { auto: false }),
      item('SETS_CHANGE', { trackId: SQUAT, slots: ['A0'] }, rx(squat), rx(squat, { sets: 4 }), { code: 'VOLUME_DOWN_REMOVE_SETS', params: { proposalId: 'pr-0bf3c716b643' } }, { auto: false }),
      item('METHOD_SWITCH', { trackId: SQUAT, slots: ['A0'] }, { ...rx(squat), method: 'linear' }, { ...rx(squat), method: 'double' }, { code: 'STALL_SWITCH_TO_DOUBLE', params: { proposalId: 'pr-1d0a9b4df9c3' } }, { auto: false }),
      item('REENTRY', { trackId: SQUAT, slots: ['A0'] }, rx(squat), { ...rx(squat, { load: 8500 }), ceiling: 10000 }, { code: 'GAP', params: { gapDays: 21, discountBp: 1500 } }),
      item('RETIRED', { session: 'B', slot: 'B2', trackId: ROW }, { entryId: 'cable_row_v' }, null, { code: 'SKIP_DROP', params: { proposalId: 'pr-aaaaaaaaaaaa' } }, { auto: false }),
      item('OPTION_APPLIED', { session: 'B', slot: 'B1' }, { managed: true }, { managed: false }, { code: 'VALIDATOR_ANSWER', params: { questionId: 'q-0123456789ab', codes: ['SUPERSET_HEAVY'] } }, { auto: false }),
      item('ROLLBACK', { trackId: SQUAT, slots: ['A0'] }, rx(squat, { load: 10500 }), rx(squat), { code: 'ROLLBACK', params: { toVersion: 2, scope: 'all' } }, { auto: false }),
    ], (p) => {
      for (const slot of p.prescription.sessions[0].slots.slice(0, 2)) Object.assign(slot, { supersetGroup: 0, supersetSource: 'user' });
    });
    // The commit renders against the version it replaced (`parent`, the head): the slot keys of the app edits before the
    // new layout name the head's slots, and the new layout is told per session against it (persona review P5-08).
    const later = ' The new layout below shows how the session ends up.';
    const lines = section(render(plan, { parent: clone(MD.hevyPlan) }), 'Changes in this version');
    assert.equal(lines.length, 16);
    for (const line of lines) {
      assert.doesNotMatch(line, ENGINE_CODE, line);
      assert.doesNotMatch(line, TRACK_ID, line);
      assert.doesNotMatch(line, SLOT_KEY, line);
    }
    assert.ok(lines.includes(`- B - Full Body: Seated Cable Row - V Grip (Cable) swapped for Plank. Why: your change in the app, kept.${later}`));
    assert.ok(lines.includes(`- A - Full Body: Squat (Barbell) and Bench Press (Barbell) now done as a superset. Why: your change in the app, kept.${later}`), lines.join('\n'));
    assert.ok(lines.includes(`- Lat Pulldown (Cable): rest timer 2 min -> 1 min 30 s. Why: your change in the app, kept.${later}`));
    assert.ok(lines.includes('  - A - Full Body: Squat (Barbell) and Bench Press (Barbell) now done as a superset.'), lines.join('\n'));
    assert.ok(lines.includes('- Squat (Barbell): no weight increases while it hurts. Why: you reported pain.'));
    assert.ok(lines.includes('- All sessions: an easy week starts: fewer sets, a little lighter and further from failure. Why: an easy week is suggested; you accepted it.'));
    assert.ok(lines.includes('- Your answers: updated session length. Why: your check-in answers.'));
    assert.ok(lines.includes('- The plan: new layout of 2 sessions a week: A - Full Body; B - Full Body. Why: your updated answers (session length).'));
    assert.ok(lines.includes('- Squat (Barbell): sets 3 -> 4. Why: a little less weekly volume is suggested; you chose to remove sets.'));
    assert.ok(lines.includes('- Squat (Barbell): now progresses by adding reps within the range, then weight (was adding weight each session). Why: progress has stalled; you chose to add reps first, then weight.'));
    assert.ok(lines.includes('- All sessions: the easy week is over: the planned weights and sets return. Why: its sessions are done.'));
    assert.ok(lines.includes('- Squat (Barbell): weight 100 kg -> 85 kg, builds back up to 100 kg. Why: back after a break of 21 days, so it restarts lighter and builds back.'));
    assert.ok(lines.includes('- B - Full Body: Seated Cable Row - V Grip (Cable) dropped. Why: it was left out of its routine several times; you chose to drop it.'));
    assert.ok(lines.includes('- Incline Bench Press (Dumbbell): now yours to set in the app: the plan no longer sets its weights and reps. Why: your answer to a plan check.'));
    assert.ok(lines.includes('- Squat (Barbell): weight 105 kg -> 100 kg. Why: rolled back to version 2.'));
  });
});

describe('renderPlanMarkdown: proposals, decisions, the version line and the roll-back in plain language', () => {
  test('the roll-back section points to recalculate-plan and names this version, never an engine command', () => {
    const text = render(planWith([]));
    const lines = section(text, 'How to roll back');
    assert.equal(lines.length, 1);
    assert.match(lines[0], /run recalculate-plan and ask it to roll back to an earlier version \(this is version 3\)/);
    assert.doesNotMatch(text, /engine\/cli\.mjs|\bnode\b|--plan|rollback-preview/);
  });

  test('an open proposal names the exercise, what it is about and the suggested option, with no id or code', () => {
    const plan = planWith([], (p) => {
      p.runtime.proposals = {
        'pr-da0b548048f7': {
          proposalId: 'pr-da0b548048f7', kind: 'PROGRESS_BEYOND', scope: { trackId: PULLDOWN }, trigger: { load: 5500 }, status: 'open', openedIn: 3,
          reason: { code: 'NO_HEAVIER_LOAD', params: {} }, options: [{ id: 'SWAP_VARIATION', effect: {}, validatorOk: true }, { id: 'SET_COUNT', effect: {}, validatorOk: true }],
          recommended: 'SWAP_VARIATION',
        },
        'pr-6e65e974e50d': {
          proposalId: 'pr-6e65e974e50d', kind: 'STALL', scope: { trackId: RDL }, trigger: {}, status: 'open', openedIn: 3,
          reason: { code: 'NO_PROGRESS', params: {} }, options: [{ id: 'CHANGE_REP_RANGE', effect: {}, validatorOk: true }], recommended: 'CHANGE_REP_RANGE',
        },
        'pr-000000000000': { proposalId: 'pr-000000000000', kind: 'SKIP', scope: { trackId: SQUAT }, status: 'declined', reason: { code: 'SKIPPED', params: {} }, options: [] },
      };
    });
    assert.deepEqual(section(render(plan), 'Open proposals'), [
      '- Romanian Deadlift (Barbell): progress has stalled (no progress for a while); suggested: use a new rep range.',
      '- Lat Pulldown (Cable): you have outgrown the heaviest weight available; suggested: swap to a similar exercise.',
      'You choose on these the next time you run recalculate-plan.',
    ]);
  });

  test('accepted decisions read as sentences naming the muscle, the balance or the session, with no code', () => {
    const plan = planWith([], (p) => {
      p.profile.acceptedDecisions = [
        { code: 'VOLUME_BELOW_FLOOR', scope: { muscle: 'biceps' }, choice: 'accept', at: '2026-11-23' },
        { code: 'BALANCE_OUT_OF_TOLERANCE', scope: { check: 'kneeHip' }, choice: 'accept', at: '2026-12-02' },
        { code: 'PATTERN_WAIVED', scope: { session: 'A', anchor: 'hip' }, choice: 'accept', at: '2026-12-02' },
        { code: 'SUPERSET_DECLINED', scope: { session: 'A', slots: ['A0', 'A1'] }, choice: 'keep', at: '2026-12-02' },
        { code: 'CAP_OVERRIDE', scope: {}, choice: 'accept', value: 55, at: '2026-12-02' },
      ];
    });
    const label = TAXONOMY.muscle('biceps').label;
    assert.deepEqual(section(render(plan), 'Trade-offs and accepted decisions'), [
      `- ${label}: fewer sets a week than the usual minimum for your profile; you accepted this on 2026-11-23.`,
      '- Knee and hip work: out of balance over the week; you accepted this on 2026-12-02.',
      '- A - Full Body: no hip exercise, which a full-body session normally has; you accepted this on 2026-12-02.',
      '- A - Full Body, Squat (Barbell) and Bench Press (Barbell): done as a superset although your answers say no supersets; you chose to keep it on 2026-12-02.',
      '- The plan: time limit raised to 55 minutes; you accepted this on 2026-12-02.',
    ]);
  });

  test('the version line says how the version came about in words, not the header fields', () => {
    const lines = render(planWith([])).split('\n');
    assert.equal(lines[2], 'Version 3: updated from your workouts and check-in; created 2026-11-22, applied 2026-11-22.');
    const rolled = planWith([], (p) => { p.header = { ...p.header, version: 6, source: 'rollback', rollbackOf: 4, kind: 'state', appliedAt: null }; });
    assert.equal(render(rolled).split('\n')[2], 'Version 6: a rollback to version 4; created 2026-11-22. Only the progress records changed in this version; the routines are as they were.');
  });

  test('is deterministic and does not modify the plan, a changelog included', () => {
    const track = MD.hevyPlan.prescription.tracks[INCLINE];
    const plan = deepFreeze(planWith([
      item('LOAD_UP', { trackId: INCLINE, slots: ['B1'] }, rx(track, { load: 2000 }), rx(track), { code: 'COARSE_STEP_TAKE_THE_JUMP', params: { proposalId: 'pr-0123456789ab' } }, { auto: false }),
    ]));
    const copy = clone(plan);
    assert.equal(render(plan), render(plan));
    assert.deepEqual(plan, copy);
  });
});

// Stage 6 finding P3-11: plan.md said "you have outgrown the heaviest weight available" about a reps-only exercise at
// its rep cap (the Hanging Leg Raise). PROGRESS_BEYOND is worded by what holds the exercise, read from the proposal as
// progression records it (reason code and the load it opened at): the proposals below are decide()'s own, so a change
// to the record that plan.md reads shows here.
describe('renderPlanMarkdown: PROGRESS_BEYOND in words by what holds the exercise (Stage 6 finding P3-11)', () => {
  const day = (d) => `2026-11-${String(d).padStart(2, '0')}T17:00:00Z`;
  const beyondOf = (spec, sets, ctx = decideContext()) => {
    const track = makeTrack(spec);
    return proposalOf(runDecide(track, [makeExposure({ id: 'w-951', trackId: track.trackId, at: day(10), sets })], ctx), 'PROGRESS_BEYOND');
  };
  const CASES = [
    {
      name: 'the heaviest dumbbell at the top of the range',
      code: 'NO_HEAVIER_LOAD',
      words: 'you have outgrown the heaviest weight available',
      make: () => beyondOf({ templateId: '422B08F1', entryId: 'lateral_raise_dumbbell', grid: GRID.DB, range: [10, 15], repsCap: 30, role: 'accessory', load: 3000, target: 29, shownTop: 30 },
        at(30, 30, 30, 30), decideContext({ repClass: 'smallIsolation' })),
    },
    {
      name: 'a reps-only exercise at its rep cap',
      code: 'NO_HEAVIER_LOAD',
      words: 'you have reached the most reps this exercise allows',
      make: () => beyondOf({ templateId: '392887AA', entryId: 'push_up', templateType: 'reps_only', grid: null, range: [8, 12], load: null, target: 14, shownTop: 15, state: 'PROGRESSING', confidence: null },
        at(null, 15, 15, 15)),
    },
    {
      name: 'body weight alone (an added-load exercise whose only load is 0) at its rep cap',
      code: 'NO_HEAVIER_LOAD',
      words: 'you have reached the most reps this exercise allows',
      make: () => beyondOf({ templateId: 'BBBB0001', entryId: 'negative_pull_up', templateType: 'bodyweight_weighted', grid: { kind: 'list', unit: 'kg', loads: [0] }, range: [5, 8], repsCap: 10, load: 0, target: 9, shownTop: 10, bodyweight: 8000 },
        at(null, 10, 10, 10), decideContext({ bodyweightC: 8000 })),
    },
    {
      name: 'a hold at its most seconds',
      code: 'AT_DURATION_CAP',
      words: 'you have reached the most seconds this exercise allows',
      make: () => beyondOf({ templateId: PLANK_TEMPLATE, entryId: 'plank', templateType: 'duration', method: 'duration', grid: null, range: null, load: null, target: null, durationSec: 90, state: 'PROGRESSING', confidence: null, role: 'accessory' },
        [90, 95, 90].map((sec) => timed(sec)), decideContext({ durationCapSec: 90, entry: { id: 'plank', durationCapSec: 90, distanceCapM: null } })),
    },
    {
      name: 'an assisted exercise with no assistance left',
      code: 'NO_ASSISTANCE_LEFT',
      words: 'you no longer need assistance',
      make: () => beyondOf({ templateId: '2C37EC5E', entryId: 'pull_up_assisted', templateType: 'bodyweight_assisted', grid: GRID.ASSIST, range: [6, 10], load: 500, target: 8, bodyweight: 8000 },
        at(5, 10, 10, 10), decideContext({ bodyweightC: 8000 })),
    },
    {
      name: 'a carry at its distance cap with the heaviest load',
      code: 'NO_HEAVIER_LOAD',
      words: 'you have outgrown the heaviest weight available',
      make: () => beyondOf({ templateId: 'AAAA0002', entryId: 'farmers_walk_dumbbell', templateType: 'short_distance_weight', method: 'carry', grid: GRID.DB25, range: null, load: 5000, target: null, distanceM: 60, role: 'accessory' },
        [60, 60, 60].map((m) => carried(50, m)), decideContext({ distanceCapM: 60, entry: { id: 'farmers_walk_dumbbell', durationCapSec: null, distanceCapM: 60 } })),
    },
  ];

  test('an open proposal says what holds the exercise: the heaviest weight, the most reps or seconds, or no assistance left', () => {
    for (const c of CASES) {
      const p = { ...c.make(), scope: { trackId: PULLDOWN } };
      assert.equal(p.reason.code, c.code, `test setup: ${c.name}`);
      const plan = planWith([], (x) => { x.runtime.proposals = { [p.proposalId]: p }; });
      assert.deepEqual(section(render(plan), 'Open proposals'), [
        `- Lat Pulldown (Cable): ${c.words}; suggested: swap to a similar exercise.`,
        'You choose on these the next time you run recalculate-plan.',
      ], c.name);
    }
  });

  test('a body-weight exercise is never said to have outgrown a weight: the new suggestion and the swap the user chose', () => {
    const p = { ...CASES[1].make(), scope: { trackId: PULLDOWN }, status: 'accepted' };
    const plan = planWith([
      item('PROPOSAL_OPENED', { trackId: PULLDOWN, proposalId: p.proposalId }, null, { kind: 'PROGRESS_BEYOND' }, { code: p.reason.code, params: {} }),
      item('SWAP', { session: 'B', slot: 'B2', newSlot: 'B3', trackId: PLANK }, { entryId: 'cable_row_v', templateId: MD.hevyPlan.prescription.tracks[ROW].templateId }, { entryId: null, templateId: PLANK_TEMPLATE },
        { code: 'PROGRESS_BEYOND_SWAP_VARIATION', params: { proposalId: p.proposalId } }, { auto: false, rule: 'progression.progress_beyond.swap' }),
    ], (x) => { x.runtime.proposals = { [p.proposalId]: p }; });
    const lines = section(render(plan), 'Changes in this version');
    assert.deepEqual(lines, [
      '- Lat Pulldown (Cable): new suggestion: you have reached the most reps this exercise allows.',
      '- B - Full Body: Seated Cable Row - V Grip (Cable) swapped for Plank. Why: you have reached the most reps this exercise allows; you chose to swap to a similar exercise.',
    ]);
    assert.doesNotMatch(lines.join('\n'), /heaviest weight/);
  });

  test('a proposal the plan holds no record of keeps words true of every reason, never a weight it may not have', () => {
    const plan = planWith([
      item('PROPOSAL_OPENED', { trackId: PULLDOWN, proposalId: 'pr-0123456789ab' }, null, { kind: 'PROGRESS_BEYOND' }, { code: 'NO_HEAVIER_LOAD', params: {} }),
      item('PROPOSAL_OPENED', { trackId: PLANK, proposalId: 'pr-ba9876543210' }, null, { kind: 'PROGRESS_BEYOND' }, { code: 'AT_DURATION_CAP', params: {} }),
    ]);
    assert.deepEqual(section(render(plan), 'Changes in this version'), [
      '- Lat Pulldown (Cable): new suggestion: you have outgrown what this exercise can offer.',
      '- Plank: new suggestion: you have reached the most seconds this exercise allows.',
    ]);
  });
});

// Stage 6 finding p4-pounds/coach/P4-02 (D-082: plan.md prints "suggested" only for an option that passes; D-055: never
// name an option the planner may not have). plan.md v2 to v4 said "suggested: swap to a similar exercise" for a
// dumbbell exercise at the heaviest dumbbell whose every option the engine blocked. A proposal's `recommended` names a
// blocked option only when no option it may recommend passes ([PRO 2.12] "When nothing passes"), the sign that the
// skill recommends "Not now"; so the plan file names the recommended option only when it passes (`validatorOk` true),
// and otherwise names no suggestion. The proposals below are decide()'s own.
describe('renderPlanMarkdown: an open proposal names a suggestion only when the recommended option passes (Stage 6 finding P4-02, D-082)', () => {
  const INCLINE_TITLE = DB.entries.get('incline_press_dumbbell').hevy.title;
  const SETS_MAX = R.get('sets.max').other;
  const openProposals = (p) => section(render(planWith([], (x) => { x.runtime.proposals = { [p.proposalId]: p }; })), 'Open proposals');
  const optionOf = (p, id) => p.options.find((o) => o.id === id);
  // Incline dumbbell press on a double track at 30 kg, the heaviest dumbbell of the list, already at sets.max, with every
  // set at the rep cap (15): no heavier load, no further set.
  const ceiling = (ctx) => proposalOf(runDecide(
    makeTrack({ templateId: '07B38369', entryId: 'incline_press_dumbbell', grid: GRID.DB, range: [8, 12], shownTop: 15, repsCap: 15, load: 3000, target: 15, sets: SETS_MAX }),
    [makeExposure({ id: 'w-961', trackId: INCLINE, at: '2026-11-20T17:00:00Z', sets: at(30, ...Array(SETS_MAX).fill(15)) })],
    ctx,
  ), 'PROGRESS_BEYOND');

  test('at the heaviest dumbbell with no swap past it and the sets at their most, nothing passes: the line names no suggestion', () => {
    const p = ceiling(decideContext({ swaps: { harder: null } }));
    assert.deepEqual(p.options.map((o) => [o.id, o.validatorOk, o.blockedBy]), [['SWAP_VARIATION', false, 'NO_ELIGIBLE_SWAP'], ['SET_COUNT', false, 'SETS_MAX']], 'test setup: every option is blocked');
    assert.equal(optionOf(p, p.recommended).validatorOk, false, 'test setup: the recommended option is a blocked one');
    const lines = openProposals(p);
    assert.deepEqual(lines, [
      `- ${INCLINE_TITLE}: you have outgrown the heaviest weight available.`,
      'You choose on these the next time you run recalculate-plan.',
    ]);
    assert.doesNotMatch(lines.join('\n'), /suggest|swap/i);
  });

  test('the same ceiling with a swap that passes: the line names it as the suggestion', () => {
    const p = ceiling(decideContext());
    assert.equal(optionOf(p, p.recommended).validatorOk, true, 'test setup: the recommended swap passes');
    assert.deepEqual(openProposals(p), [
      `- ${INCLINE_TITLE}: you have outgrown the heaviest weight available; suggested: swap to a similar exercise.`,
      'You choose on these the next time you run recalculate-plan.',
    ]);
  });

  // A stall that waits (Stage 6 finding P2F-04): the user keeps the exercise and the track is young, so the swap that
  // passes is never recommended; one more set is blocked by the time cap and the easy week is recent, so the
  // recommendation names a blocked option. The plan file suggests neither the blocked set nor the swap.
  test('a stall that waits: a passing option that is not recommended is not suggested either, nor the blocked recommendation', () => {
    const band = { entryId: 'lat_pulldown_band', templateId: 'B5C3E2A1', method: 'double' };
    const lat = (wid, date) => makeExposure({ id: wid, trackId: PULLDOWN, at: `${date}T17:00:00Z`, sets: at(55, 10, 9, 8) });
    const p = proposalOf(runDecide(
      makeTrack({ templateId: '6A6C31A5', entryId: 'lat_pulldown_cable', grid: GRID.STACK, range: [8, 12], effort: [1, 2], load: 5500, target: 10, blockBest: { load: 5500, sum: 27 } }),
      [lat('p1', '2026-11-02'), lat('p2', '2026-11-09'), lat('p3', '2026-11-16')],
      decideContext({
        entry: { id: 'lat_pulldown_cable', repsCap: 15, coaching: { rangeAlternatives: [] } }, swaps: { same: band }, setCount: { plus: 'TIME_CAP', minus: null },
        ranking: { stalledShare: 0.25, volumeLow: true, trackAgeWeeks: 5, keepExercise: true, easyWeekAllowed: false },
      }),
    ), 'STALL');
    assert.equal(optionOf(p, 'SWAP_VARIATION').validatorOk, true, 'test setup: the swap passes');
    assert.notEqual(p.recommended, 'SWAP_VARIATION', 'test setup: the swap is not recommended');
    assert.equal(optionOf(p, p.recommended).validatorOk, false, 'test setup: the recommended option is a blocked one');
    const lines = openProposals(p);
    assert.equal(lines[0], '- Lat Pulldown (Cable): progress has stalled (no progress for a while).');
    assert.doesNotMatch(lines.join('\n'), /suggest/i);
  });

  test('a recommendation that names no option of the record is not suggested', () => {
    const p = { ...ceiling(decideContext()), recommended: 'TAKE_THE_JUMP' };
    assert.equal(optionOf(p, p.recommended), undefined, 'test setup: no such option');
    assert.deepEqual(openProposals(p)[0], `- ${INCLINE_TITLE}: you have outgrown the heaviest weight available.`);
  });
});
