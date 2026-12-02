// Tests for plan.md's account of a new layout, a rebuild and the version before it (package S4-15; DESIGN.md 6c
// "Readable twin": "this version's changelog in plain language"; 4.14 `commitPlan` rewrites plan.md; [PRO] 2.17, 2.21,
// 2.22). Persona reviews of the Stage 6 skill runs found:
// - P5-08: after a new layout that followed an exercise order changed in the app, 8 of 12 progression lines named the
//   wrong exercise (slot keys resolved against the new layout), and the re-fit lines recorded no change;
// - P7-09: the changelog listed items whose from and to were equal and left out the effort, caution, set, order and
//   superset changes of the new layout;
// - P8-06: a rebuild's changelog said only "sessions 4 -> sessions 4 (rebuild)", leaving out the shorter session, the
//   exercises dropped, the set counts cut and the rests shortened;
// - P3-13 and P9-R04: engine codes, track and slot ids and engine commands in plan.md.
//
// Readings (listed in the package's test report):
// - The version a commit replaces (its parent, the head) is what plan.md tells a new layout, a rebuild or a restored
//   layout against: per session, the exercises dropped and added, each kept exercise's sets, rep range, reps in reserve,
//   rest, superset and cautions, and the exercises that moved; loads and rep targets stay the progression lines'.
// - A value another line of the changelog already gives (a re-fit's reps in reserve or rest) is not repeated.
// - A slot key of an item before the new layout names the slot of the layout before it: the parent's, never the slot
//   that now holds the key; without the parent the item names no exercise rather than a wrong one.
// - The fixture is test/fixtures/engine/store-markdown.json (session A: A0 squat, A1 bench press, A2 lat pulldown;
//   session B: B0 Romanian deadlift, B1 incline dumbbell press, B2 seated cable row) with the toy database.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';

import { contentHash } from '../../engine/util/canonical.mjs';
import { loadTaxonomy } from '../../engine/db/load.mjs';
import { REPO, clone, fixture, makeRules, seal, store, tempState } from './store-harness.test.mjs';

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

const SQUAT = 'tr-D04AC939-1';
const BENCH = 'tr-79D0BB3A-1';
const PULLDOWN = 'tr-6A6C31A5-1';
const INCLINE = 'tr-07B38369-1';
const ROW = 'tr-0393F233-1';
const RDL = 'tr-2B4B7310-1';

const ENGINE_CODE = /\b[A-Z]{2,}(?:_[A-Z]+)+\b/;
const TRACK_ID = /\btr-[0-9A-F]{8}-\d+\b/;
const SLOT_KEY = /\b[A-Z][0-9]{1,2}\b/;

function render(plan, extra = {}) {
  return store('renderPlanMarkdown')(plan, { db: DB, taxonomy: TAXONOMY, R, rules: R, resolution: null, catalog: null, links: { links: {} }, phrasebook: null, ...extra });
}

function section(text, heading) {
  const lines = text.split('\n');
  const at = lines.indexOf(`## ${heading}`);
  assert.ok(at >= 0, `plan.md has the section ${heading}`);
  const end = lines.findIndex((line, i) => i > at && line.startsWith('## '));
  return lines.slice(at + 1, end < 0 ? lines.length : end).filter((line) => line.trim() !== '');
}

let ids = 0;
function item(kind, scope, from, to, reason, extra = {}) {
  ids += 1;
  return { id: `c${ids}`, kind, scope, paths: extra.paths ?? [], from, to, reason, rule: extra.rule ?? 'test.rule', auto: extra.auto ?? true };
}

function rx(plan, trackId, over = {}) {
  return { ...clone(plan.prescription.tracks[trackId].rx), ...over };
}

// The slots of a session in a new order with new keys (`<session><index>`), as a new layout gives them, each track's
// `slots` following its slot.
function relayout(plan, sessionKey, order) {
  const session = plan.prescription.sessions.find((s) => s.key === sessionKey);
  const byTrack = new Map(session.slots.map((slot) => [slot.trackId, slot]));
  session.slots = order.map((trackId, i) => ({ ...byTrack.get(trackId), key: `${sessionKey}${i}` }));
  for (const track of Object.values(plan.prescription.tracks)) {
    track.slots = plan.prescription.sessions.flatMap((s) => s.slots.filter((slot) => slot.trackId === track.trackId).map((slot) => slot.key));
  }
}

function dropSlot(plan, sessionKey, trackId) {
  const session = plan.prescription.sessions.find((s) => s.key === sessionKey);
  session.slots = session.slots.filter((slot) => slot.trackId !== trackId).map((slot, i) => ({ ...slot, key: `${sessionKey}${i}` }));
  plan.prescription.tracks[trackId] = { ...plan.prescription.tracks[trackId], slots: [], state: 'RETIRED' };
  for (const track of Object.values(plan.prescription.tracks)) {
    if (track.state === 'RETIRED') continue;
    track.slots = plan.prescription.sessions.flatMap((s) => s.slots.filter((slot) => slot.trackId === track.trackId).map((slot) => slot.key));
  }
}

function slotOf(plan, trackId) {
  return plan.prescription.sessions.flatMap((s) => s.slots).find((slot) => slot.trackId === trackId);
}

describe('renderPlanMarkdown: a new layout told per session against the version before (persona reviews P5-08, P7-09)', () => {
  // The head: session A in the order an app edit left it (bench press first; the keys keep their exercises).
  function head() {
    const plan = clone(MD.hevyPlan);
    const a = plan.prescription.sessions[0];
    a.slots = [a.slots[1], a.slots[0], a.slots[2]];
    return plan;
  }

  // This version: progression decided on the head's slots, then a shorter session cap and a new layout that gives the
  // keys of session A to other exercises (squat A0, lat pulldown A1, bench press A2), cuts the bench press to two sets
  // with a shorter rest, drops the seated cable row, then a re-fit that adds reserve and shortens the pulldown's rest.
  function restructured() {
    const parent = head();
    const plan = clone(parent);
    plan.profile.sessionCapMin = 50;
    plan.prescription.tracks[SQUAT].rx.load = 10250;
    plan.prescription.tracks[SQUAT].rx.target = 6;
    plan.prescription.tracks[BENCH].rx.target = 9;
    relayout(plan, 'A', [SQUAT, PULLDOWN, BENCH]);
    plan.prescription.tracks[BENCH].rx.sets = 2;
    slotOf(plan, BENCH).restSeconds = 120;
    dropSlot(plan, 'B', ROW);
    plan.prescription.tracks[PULLDOWN].rx.effort = { rirMin: 2, rirMax: 3 };
    slotOf(plan, PULLDOWN).restSeconds = 90;
    plan.changelog = [
      // decided before the new layout: the slot keys are the head's (A1 was the squat's key there, A0 the bench press's)
      item('LOAD_UP', { trackId: SQUAT, slots: ['A1'] }, rx(parent, SQUAT), rx(plan, SQUAT), { code: 'ALL_SETS_AT_TOP', params: {} }),
      item('REPS_UP', { trackId: BENCH, slots: ['A0'] }, rx(parent, BENCH), { ...rx(parent, BENCH), target: 9 }, { code: 'TARGET_MET', params: {} }),
      item('PROFILE_UPDATE', { fields: ['sessionCapMin'] }, null, null, { code: 'CHECKIN_PROFILE_CHANGE', params: { fields: ['sessionCapMin'] } }, { auto: false }),
      item('RESTRUCTURE', { sessions: ['A', 'B'] }, null, { sessions: 2 }, { code: 'PROFILE_CHANGE', params: { fields: ['sessionCapMin'] } }, { auto: false, paths: ['/sessions', '/tracks'] }),
      item('REFIT', { trackId: PULLDOWN, slots: ['A1'] }, rx(parent, PULLDOWN), rx(plan, PULLDOWN), { code: 'PROFILE_CHANGE', params: { fields: ['sessionCapMin'] } },
        { paths: [`/tracks/${PULLDOWN}/rx`, '/sessions/0/slots/1/restSeconds', '/sessions/0/slots/1/restSource'] }),
      item('REFIT', { trackId: INCLINE, slots: ['B1'] }, rx(plan, INCLINE), rx(plan, INCLINE), { code: 'PROFILE_CHANGE', params: { fields: ['sessionCapMin'] } },
        { paths: [`/tracks/${INCLINE}/rx`, `/tracks/${INCLINE}/base`] }),
    ];
    return { parent, plan };
  }

  test('progression decided before the new layout names its own exercise, never the one the new layout gave its key', () => {
    const { parent, plan } = restructured();
    for (const lines of [section(render(plan, { parent }), 'Changes in this version'), section(render(plan), 'Changes in this version')]) {
      assert.equal(lines[0], '- Squat (Barbell): weight 100 kg -> 102.5 kg, target reps 7 -> 6. Why: every set reached the top of the rep range.');
      assert.equal(lines[1], '- Bench Press (Barbell): target reps 8 -> 9. Why: you reached the rep target.');
    }
  });

  test('the new layout lists per session what changed against the version before, and the answer that reshaped it', () => {
    const { parent, plan } = restructured();
    assert.deepEqual(section(render(plan, { parent }), 'Changes in this version'), [
      '- Squat (Barbell): weight 100 kg -> 102.5 kg, target reps 7 -> 6. Why: every set reached the top of the rep range.',
      '- Bench Press (Barbell): target reps 8 -> 9. Why: you reached the rep target.',
      '- Your answers: updated session length (60 -> 50 min). Why: your check-in answers.',
      '- The plan: new layout of 2 sessions a week: A - Full Body; B - Full Body. Why: your updated answers (session length).',
      '  - A - Full Body: Bench Press (Barbell) sets 3 -> 2, rest timer 2 min 30 s -> 2 min; Bench Press (Barbell) now comes after Lat Pulldown (Cable).',
      '  - B - Full Body: Seated Cable Row - V Grip (Cable) dropped.',
      '- Lat Pulldown (Cable): reps in reserve 1-2 -> 2-3, rest timer 2 min -> 1 min 30 s. Why: brought in line with your updated answers (session length).',
    ]);
  });

  test('a re-fit that changed nothing the user sees is left out; without the version before, the new layout is one line', () => {
    const { plan } = restructured();
    const lines = section(render(plan), 'Changes in this version');
    assert.ok(!lines.some((line) => line.includes('Incline Bench Press')), lines.join('\n'));
    assert.ok(lines.includes('- The plan: new layout of 2 sessions a week: A - Full Body; B - Full Body. Why: your updated answers (session length).'));
    assert.ok(!lines.some((line) => line.startsWith('  - ')), 'no per-session lines without the version before');
  });

  test('an order changed in the app before a new layout in the same version names the exercises the keys held then', () => {
    const parent = clone(MD.hevyPlan);
    const plan = clone(parent);
    relayout(plan, 'A', [PULLDOWN, BENCH, SQUAT]);
    plan.changelog = [
      item('ADOPTED_EDIT', { session: 'A' }, ['A0', 'A1', 'A2'], ['A1', 'A0', 'A2'], { code: 'APP_REORDER', params: {} }, { auto: false, paths: ['/sessions/A/slots'] }),
      item('RESTRUCTURE', { sessions: ['A', 'B'] }, null, { sessions: 2 }, { code: 'VALIDATOR_ANSWER', params: { fields: [] } }, { auto: false, paths: ['/sessions', '/tracks'] }),
    ];
    const lines = section(render(plan, { parent }), 'Changes in this version');
    assert.equal(lines[0], '- A - Full Body: Bench Press (Barbell) now comes before Squat (Barbell). Why: your change in the app, kept. The new layout below shows how the session ends up.');
    assert.equal(lines[1], '- The plan: new layout of 2 sessions a week: A - Full Body; B - Full Body. Why: your answer to a plan check.');
    assert.match(lines[2], /^ {2}- A - Full Body: .*now comes (before|after)/);
    // Without the version before, the keys cannot be told apart from the slots the new layout gave them: no names.
    const bare = section(render(plan), 'Changes in this version');
    assert.equal(bare[0], '- A - Full Body: exercise order changed. Why: your change in the app, kept.');
  });

  test('a new layout that leaves every session as it was says so against the version it replaced', () => {
    const parent = clone(MD.hevyPlan);
    const plan = clone(parent);
    plan.changelog = [item('RESTRUCTURE', { sessions: ['A', 'B'] }, null, { sessions: 2 }, { code: 'VALIDATOR_ANSWER', params: { fields: [] } }, { auto: false })];
    plan.header.parentVersion = 2;
    parent.header.version = 2;
    assert.deepEqual(section(render(plan, { parent }), 'Changes in this version'), [
      '- The plan: new layout of 2 sessions a week: A - Full Body; B - Full Body. Why: your answer to a plan check.',
      "  - Against version 2, nothing else changes in the sessions' exercises, order, sets, rests or supersets.",
    ]);
  });
});

describe('renderPlanMarkdown: a rebuild in plain words (persona review P8-06)', () => {
  // A rebuild records one item and no PROFILE_UPDATE: the shorter session, an exercise dropped, a set count cut, a rest
  // shortened and a new superset are told from the version before.
  function rebuilt() {
    const parent = clone(MD.hevyPlan);
    const plan = clone(parent);
    plan.header.source = 'rebuild';
    plan.profile.sessionCapMin = 50;
    dropSlot(plan, 'A', BENCH);
    plan.prescription.tracks[SQUAT].rx.sets = 2;
    slotOf(plan, PULLDOWN).restSeconds = 90;
    Object.assign(slotOf(plan, INCLINE), { supersetGroup: 0, restSeconds: 0 });
    Object.assign(slotOf(plan, ROW), { supersetGroup: 0, restSeconds: 90 });
    plan.changelog = [item('RESTRUCTURE', { sessions: ['A', 'B'] }, { sessions: 2 }, { sessions: 2 }, { code: 'REBUILD', params: {} }, { auto: false, paths: ['/sessions', '/tracks', '/overlays'] })];
    return { parent, plan };
  }

  test('names the shorter session, the exercises dropped, the sets cut, the rests and the new superset, with no code', () => {
    const { parent, plan } = rebuilt();
    const lines = section(render(plan, { parent }), 'Changes in this version');
    assert.deepEqual(lines, [
      '- The plan: new layout of 2 sessions a week: A - Full Body; B - Full Body. Why: you asked for the plan to be rebuilt.',
      '  - Your answers: session length 60 -> 50 min.',
      '  - A - Full Body: Bench Press (Barbell) dropped; Squat (Barbell) sets 3 -> 2; Lat Pulldown (Cable) rest timer 2 min -> 1 min 30 s.',
      '  - B - Full Body: Incline Bench Press (Dumbbell) rest timer 2 min -> off; Seated Cable Row - V Grip (Cable) rest timer 2 min -> 1 min 30 s; Incline Bench Press (Dumbbell) and Seated Cable Row - V Grip (Cable) now done as a superset.',
    ]);
    for (const line of lines) {
      assert.doesNotMatch(line, ENGINE_CODE, line);
      assert.doesNotMatch(line, TRACK_ID, line);
      assert.doesNotMatch(line, SLOT_KEY, line);
    }
  });

  test('a superset that ended and an exercise added are told once each', () => {
    const { parent, plan } = rebuilt();
    Object.assign(slotOf(parent, INCLINE), { supersetGroup: 0, restSeconds: 0 });
    Object.assign(slotOf(parent, ROW), { supersetGroup: 0, restSeconds: 90 });
    Object.assign(slotOf(plan, INCLINE), { supersetGroup: null, restSeconds: 120 });
    Object.assign(slotOf(plan, ROW), { supersetGroup: null, restSeconds: 90 });
    const session = plan.prescription.sessions[1];
    session.slots.push({ ...clone(parent.prescription.sessions[0].slots[1]), key: 'B3' });
    plan.prescription.tracks[BENCH] = { ...clone(parent.prescription.tracks[BENCH]), slots: ['B3'] };
    const lines = section(render(plan, { parent }), 'Changes in this version');
    assert.equal(lines[3], '  - B - Full Body: Incline Bench Press (Dumbbell) rest timer off -> 2 min; Bench Press (Barbell) added (3 x 8-12); Incline Bench Press (Dumbbell) and Seated Cable Row - V Grip (Cable) no longer done as a superset.');
    assert.equal(lines[2], '  - A - Full Body: Bench Press (Barbell) dropped; Squat (Barbell) sets 3 -> 2; Lat Pulldown (Cable) rest timer 2 min -> 1 min 30 s.');
  });
});

describe('renderPlanMarkdown: effort, cautions and the changes that are not changes (persona review P7-09)', () => {
  test('a re-fit gives the reps in reserve, the rest and the cautions it changed against the version before', () => {
    const parent = clone(MD.hevyPlan);
    const plan = clone(parent);
    plan.prescription.tracks[SQUAT].rx.effort = { rirMin: 3, rirMax: 3 };
    parent.prescription.tracks[SQUAT].rx.effort = { rirMin: 2, rirMax: 2 };
    Object.assign(slotOf(plan, SQUAT), { cautionIds: ['knees_follow_toes', 'depth_you_control'], extraRir: 1, restSeconds: 180 });
    plan.changelog = [
      item('REFIT', { trackId: SQUAT, slots: ['A0'] }, rx(parent, SQUAT), rx(plan, SQUAT), { code: 'PROFILE_CHANGE', params: { fields: ['injuries'] } },
        { paths: [`/tracks/${SQUAT}/rx`, '/sessions/0/slots/0/cautionIds', '/sessions/0/slots/0/extraRir', '/sessions/0/slots/0/restSeconds'] }),
    ];
    assert.deepEqual(section(render(plan, { parent }), 'Changes in this version'), [
      '- Squat (Barbell): reps in reserve 2 -> 3, 2 new safety cautions in its note, now 1 extra rep in reserve, rest timer 2 min 30 s -> 3 min. Why: brought in line with your updated answers (injuries).',
    ]);
  });

  test('a pain reduction kept for good names its exercise and says it stays, not that it ends', () => {
    const plan = clone(MD.hevyPlan);
    const squat = rx(plan, SQUAT, { load: null });
    plan.changelog = [
      item('OVERLAY_ADDED', { overlay: 'ov-0001', tracks: [SQUAT] }, null, { kind: 'PAIN_REDUCTION' }, { code: 'PAIN_REPORTED', params: { region: 'knee' } }),
      item('OVERLAY_REVERSED', { overlay: 'ov-0001' }, { kind: 'PAIN_REDUCTION' }, null, { code: 'KEEP_REDUCED', params: {} }, { auto: false }),
      item('OPTION_APPLIED', { trackId: SQUAT, slots: ['A0'] }, squat, squat, { code: 'PAIN_KEEP_REDUCED', params: { proposalId: 'pr-d36ba364e595' } }, { auto: false }),
      item('REFIT', { trackId: BENCH, slots: ['A1'] }, rx(plan, BENCH), rx(plan, BENCH), { code: 'PROFILE_CHANGE', params: { fields: ['injuries'] } }),
    ];
    assert.deepEqual(section(render(plan), 'Changes in this version'), [
      '- Squat (Barbell): lighter loads while it hurts. Why: you reported pain.',
      '- Squat (Barbell): the temporary pain reduction becomes part of the plan. Why: you chose to keep it lighter.',
      '- Pain reported where this exercise loads; you chose to keep it lighter, with no change to weight, reps or sets: Squat (Barbell).',
    ]);
  });

  // [PRO] 2.3 T16 on an exercise with no weight yet: the kept reduction lives in its week-one instruction, the reserve
  // to find the weight with (recalculate's KEEP_REDUCED, Stage 6 finding P7-02), so the line names that reserve.
  test('a pain reduction kept on an exercise with no weight yet names the reserve to find the weight with, not "no change"', () => {
    const parent = clone(MD.hevyPlan);
    parent.prescription.tracks[SQUAT].rx.load = null;
    parent.prescription.tracks[SQUAT].weekOne = { kind: 'find_working_weight', reps: 8, rir: 2 };
    parent.prescription.overlays['ov-0001'] = {
      kind: 'PAIN_REDUCTION', scope: { tracks: [SQUAT] }, effects: { setsBp: 10000, loadBp: 8000, rirAdd: 2 }, expires: null, progress: { sessions: 0 },
      appliedIn: 3, appliedAt: '2026-11-24T10:00:00.000Z', reason: { code: 'PAIN_REPORTED', params: { checkinVersion: 3, region: 'knee' } },
    };
    const plan = clone(parent);
    delete plan.prescription.overlays['ov-0001'];
    plan.prescription.tracks[SQUAT].weekOne.rir = 4;
    const squat = rx(plan, SQUAT);
    plan.changelog = [
      item('OVERLAY_REVERSED', { overlay: 'ov-0001' }, { kind: 'PAIN_REDUCTION' }, null, { code: 'KEEP_REDUCED', params: {} }, { auto: false }),
      item('OPTION_APPLIED', { trackId: SQUAT, slots: ['A0'] }, squat, squat, { code: 'PAIN_KEEP_REDUCED', params: { proposalId: 'pr-d36ba364e595' } }, { auto: false, paths: [`/tracks/${SQUAT}/rx`] }),
    ];
    const why = 'Why: pain reported where this exercise loads; you chose to keep it lighter.';
    assert.deepEqual(section(render(plan, { parent }), 'Changes in this version'), [
      '- Squat (Barbell): the temporary pain reduction becomes part of the plan. Why: you chose to keep it lighter.',
      `- Squat (Barbell): find a weight for about 8 reps with 4 left (was 2). ${why}`,
    ]);
    assert.ok(section(render(plan), 'Changes in this version').includes(`- Squat (Barbell): find a weight for about 8 reps with 4 left. ${why}`), 'without the version before, the reserve it asks for now');
  });

  test('an updated answer that shapes the plan gives its old and new value; a personal one is only named', () => {
    const parent = clone(MD.hevyPlan);
    const plan = clone(parent);
    plan.profile.schedule = { days: 3, reliable: true };
    plan.profile.injuries = [{ region: 'knee', severity: 'mild', aggravatingTags: [], restrictionTags: [], adviceUnmapped: false, description: 'private words', professionalAdvice: null }];
    plan.changelog = [item('PROFILE_UPDATE', { fields: ['schedule', 'injuries'] }, null, null, { code: 'CHECKIN_PROFILE_CHANGE', params: { fields: ['schedule', 'injuries'] } }, { auto: false })];
    const text = render(plan, { parent });
    assert.deepEqual(section(text, 'Changes in this version'), ['- Your answers: updated days a week (2 -> 3) and injuries. Why: your check-in answers.']);
    assert.ok(!text.includes('private words'), 'an injury description never appears');
  });
});

// A new layout's per-exercise items (recalculate's restructure, Stage 6 finding P7-01): per session, an exercise that
// stays gets an item when its sets, rest, superset or place (`position`, from 1) change, with only those fields; one new
// to the session gets one from null and one the session no longer holds one to null, each with its exercise, sets, rest,
// superset and place; scope `{session, slot, trackId}`.
describe("renderPlanMarkdown: a new layout's per-exercise items (persona review P7-09)", () => {
  const ROW_B = 'tr-0393F233-2';
  const why = 'Why: your updated answers (session length).';
  const reason = { code: 'PROFILE_CHANGE', params: { fields: ['sessionCapMin'] } };
  const slotItem = (session, slot, trackId, from, to, paths = []) => item('OPTION_APPLIED', { session, slot, trackId }, from, to, reason, { auto: false, paths, rule: 'progression.restructure.slot' });
  const restructure = () => item('RESTRUCTURE', { sessions: ['A', 'B'] }, null, { sessions: 2 }, reason, { auto: false, paths: ['/sessions', '/tracks'] });

  // B reordered (the row first) and re-paired (the RDL with the incline press, which drops a set): the row's item holds
  // only its place, the RDL's its place and superset.
  function reordered() {
    const parent = clone(MD.hevyPlan);
    const plan = clone(parent);
    relayout(plan, 'B', [ROW, RDL, INCLINE]);
    for (const trackId of [RDL, INCLINE]) slotOf(plan, trackId).supersetGroup = 0;
    plan.prescription.tracks[INCLINE].rx.sets = 2;
    plan.changelog = [
      restructure(),
      slotItem('B', 'B0', ROW, { position: 3 }, { position: 1 }, ['/sessions/1/slots/0']),
      slotItem('B', 'B1', RDL, { supersetGroup: null, position: 1 }, { supersetGroup: 0, position: 2 }, ['/sessions/1/slots/1']),
      slotItem('B', 'B2', INCLINE, { sets: 3, supersetGroup: null, position: 2 }, { sets: 2, supersetGroup: 0, position: 3 }, ['/sessions/1/slots/2', `/tracks/${INCLINE}/rx`]),
    ];
    return { parent, plan };
  }

  test("an exercise's new place or superset is told once, in its session's line, and an item that changed nothing else is left out, never \"your choice applied\"", () => {
    const { parent, plan } = reordered();
    assert.deepEqual(section(render(plan, { parent }), 'Changes in this version'), [
      `- The plan: new layout of 2 sessions a week: A - Full Body; B - Full Body. ${why}`,
      '  - B - Full Body: Romanian Deadlift (Barbell) and Incline Bench Press (Dumbbell) now done as a superset; Seated Cable Row - V Grip (Cable) now comes before Romanian Deadlift (Barbell).',
      `- Incline Bench Press (Dumbbell): sets 3 -> 2. ${why}`,
    ]);
  });

  test('without the version before, which the session lines need, each item says where its exercise moved and whom it is paired with', () => {
    const { plan } = reordered();
    const lines = section(render(plan), 'Changes in this version');
    assert.deepEqual(lines, [
      `- The plan: new layout of 2 sessions a week: A - Full Body; B - Full Body. ${why}`,
      `- Seated Cable Row - V Grip (Cable): moved from 3rd to 1st in the session. ${why}`,
      `- Romanian Deadlift (Barbell): moved from 1st to 2nd in the session, now in a superset with Incline Bench Press (Dumbbell). ${why}`,
      `- Incline Bench Press (Dumbbell): sets 3 -> 2, moved from 2nd to 3rd in the session, now in a superset with Romanian Deadlift (Barbell). ${why}`,
    ]);
  });

  // The row shared by A (A3) and B (B2); the new layout gives B's row two sets on a track of its own and drops the lat
  // pulldown from A. The engine records B's row as a removal of the shared track's slot and an addition of the new one.
  function splitAndDropped() {
    const parent = clone(MD.hevyPlan);
    const rowSlot = clone(slotOf(parent, ROW));
    parent.prescription.sessions[0].slots.push({ ...rowSlot, key: 'A3' });
    parent.prescription.tracks[ROW].slots = ['A3', 'B2'];
    const plan = clone(parent);
    dropSlot(plan, 'A', PULLDOWN);
    plan.prescription.tracks[ROW].slots = ['A2'];
    plan.prescription.tracks[ROW_B] = { ...clone(plan.prescription.tracks[ROW]), trackId: ROW_B, slots: ['B2'], rx: rx(plan, ROW, { sets: 2 }) };
    plan.prescription.sessions[1].slots[2].trackId = ROW_B;
    const view = (slot, sets, position) => ({ entryId: slot.entryId, templateId: slot.templateId, sets, restSeconds: slot.restSeconds, supersetGroup: null, position });
    const pulldown = slotOf(parent, PULLDOWN);
    plan.changelog = [
      restructure(),
      slotItem('A', 'A2', PULLDOWN, view(pulldown, 3, 3), null, ['/sessions/0/slots']),
      slotItem('B', 'B2', ROW_B, null, view(rowSlot, 2, 3), ['/sessions/1/slots/2']),
      slotItem('B', 'B2', ROW, view(rowSlot, 3, 3), null, ['/sessions/1/slots']),
    ];
    return { parent, plan };
  }

  test("an exercise a session keeps on a track of its own is one line under that session, from the values it had; an exercise dropped is told under its own session, once", () => {
    const { parent, plan } = splitAndDropped();
    const lines = section(render(plan, { parent }), 'Changes in this version');
    assert.deepEqual(lines, [
      `- The plan: new layout of 2 sessions a week: A - Full Body; B - Full Body. ${why}`,
      "  - Against version 3, nothing else changes in the sessions' exercises, order, sets, rests or supersets.",
      `- A - Full Body: Lat Pulldown (Cable) dropped. ${why}`,
      `- Seated Cable Row - V Grip (Cable) in B - Full Body: sets 3 -> 2. ${why}`,
    ]);
    const bare = section(render(plan), 'Changes in this version');
    assert.deepEqual(bare.slice(1), lines.slice(2), 'the same lines without the version before');
    assert.ok(!lines.some((line) => line.includes('Seated Cable Row - V Grip (Cable) in A')), "B's row is never told under A, the session its old track still serves");
  });
});

describe('commitPlan renders plan.md against the head it replaces (DESIGN.md 4.14, 6c)', () => {
  test('a committed new layout lists its per-session changes in plan.md', (t) => {
    const ts = tempState(t, 'commit-md-layout');
    const v1 = clone(MD.hevyPlan);
    v1.header = { ...v1.header, version: 1, parentVersion: null, source: 'build', parentHash: null, noteVersion: 1 };
    v1.changelog = [];
    seal(v1);
    const v2 = clone(v1);
    v2.header = { ...v2.header, version: 2, parentVersion: 1, source: 'recalc', parentHash: v1.header.contentHash, noteVersion: 2 };
    dropSlot(v2, 'B', ROW);
    v2.prescription.tracks[SQUAT].rx.sets = 2;
    v2.changelog = [item('RESTRUCTURE', { sessions: ['A', 'B'] }, null, { sessions: 2 }, { code: 'PROFILE_CHANGE', params: { fields: ['sessionCapMin'] } }, { auto: false, paths: ['/sessions', '/tracks'] })];
    seal(v2);
    store('commitPlan')(ts.paths, v1.planId, clone(v1), { markdown: { db: DB, taxonomy: TAXONOMY, R } });
    store('commitPlan')(ts.paths, v1.planId, clone(v2), { markdown: { db: DB, taxonomy: TAXONOMY, R } });
    const md = ts.readText(path.join(ts.planDir(v1.planId), 'plan.md'));
    const lines = section(md, 'Changes in this version');
    assert.ok(lines.includes('  - A - Full Body: Squat (Barbell) sets 3 -> 2.'), lines.join('\n'));
    assert.ok(lines.includes('  - B - Full Body: Seated Cable Row - V Grip (Cable) dropped.'), lines.join('\n'));
  });
});
