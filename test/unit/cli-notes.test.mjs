// Tests for the previews' note step and note change list after a restructure that reorders a session (package S4-16;
// DESIGN.md 5.3 `notes`, 4.19, 10.1, 10.5, 10.6; BRIEF §9 "the note changes"; Stage 6 finding p7 N6), on the store
// harness's toy plan (synthetic, D-010). A restructure lays a session out again and keys its slots by position, so a
// key can name one exercise in the head and another in the staged plan; the head's stored lines (`runtime.pushed`
// `generatedLines`) and Hevy's notes are keyed by the head's keys. Each exercise's note must be merged with, and its
// changes listed against, its own note, never the note of the exercise that held its key before.

import assert from 'node:assert/strict';
import { describe, test } from 'node:test';

import { noteChanges, notesAndMerge } from '../../engine/commands/recalc-preview.mjs';
import { nextStep } from '../../engine/progress/decide.mjs';
import { DB, RULES, buildSessions, buildVersion, inputs } from './store-fake-harness.test.mjs';

const I = { ...inputs(), R: RULES, local: false, mode: 'hevy' };
const USER_LINE = 'Mine: belt on from the second set';

const session = (plan, key) => plan.prescription.sessions.find((s) => s.key === key);
const nameOf = (slot) => DB.entries.get(slot.entryId)?.hevy.title ?? slot.templateId;

/**
 * Version 1 of the toy plan as written to Hevy: session B's routine holds the build's notes, and the user added a line
 * of their own to the first exercise's note in the app. `runtime.pushed.B` holds the generated lines, their inputs and
 * the baseline keyed by the head's slot keys.
 */
function writtenHead() {
  const head = buildVersion();
  const built = buildSessions().B;
  const slots = session(head, 'B').slots;
  head.runtime.pushed.B = {
    runId: 'r-0001',
    payloadHash: 'x',
    baseline: { title: session(head, 'B').title, folderId: 1, notes: '', exercises: slots.map((slot) => ({ trackKey: slot.key, templateId: slot.templateId, note: built.notes[slot.key] ?? null })) },
    routineNote: '',
    routineNoteLines: [],
    generatedLines: structuredClone(built.generatedLines),
    generatedInputs: Object.fromEntries(slots.map((slot) => [slot.key, { cautionIds: [...slot.cautionIds], swapIds: [], databaseVersion: String(DB.version), phrasebookHash: null }])),
    verification: { status: 'verified', fields: [], routineNote: 'not_readable', at: '2026-11-24T10:00:00.000Z' },
  };
  const owned = slots[0];
  const current = {
    title: session(head, 'B').title,
    exercises: slots.map((slot) => ({ templateId: slot.templateId, note: slot === owned ? `${built.notes[slot.key]}\n${USER_LINE}` : built.notes[slot.key] })),
  };
  const report = { routines: [{ session: 'B', routineId: 'rt-b', current }] };
  const rebased = {
    routines: [{ session: 'B', routineId: 'rt-b', status: 'resolved', acknowledge: { exercises: slots.map((slot) => ({ trackKey: slot.key, templateId: slot.templateId })) } }],
    adopted: [],
    adoptedSlots: [],
  };
  return { head, report, rebased, owned };
}

/**
 * The next version: session B laid out again and keyed by position with the head's own keys, so every kept exercise
 * moves to a key another exercise held; the head's last exercise first with one set fewer, the rest one place later.
 */
function reordered(head) {
  const staged = structuredClone(head);
  staged.header = { ...staged.header, version: 2, parentVersion: 1 };
  const b = session(staged, 'B');
  const keys = b.slots.map((s) => s.key);
  const order = [b.slots.at(-1), ...b.slots.slice(0, -1)];
  b.slots = order.map((slot, i) => ({ ...slot, key: keys[i] }));
  for (const t of Object.values(staged.prescription.tracks)) t.slots = t.slots.filter((k) => !keys.includes(k));
  b.slots.forEach((slot) => staged.prescription.tracks[slot.trackId].slots.push(slot.key));
  const moved = staged.prescription.tracks[b.slots[0].trackId];
  moved.rx = { ...moved.rx, sets: moved.rx.sets - 1 };
  moved.base = { ...moved.base, sets: moved.base.sets - 1 };
  staged.changelog = [{ id: 'c1', kind: 'RESTRUCTURE', scope: { sessions: ['B'] }, paths: ['/sessions', '/tracks'], from: null, to: { sessions: 3 }, reason: { code: 'PROFILE_CHANGE', params: {} } }];
  return staged;
}

function step(staged, w) {
  return notesAndMerge({ plan: staged, head: w.head, I, report: w.report, rebased: w.rebased, answers: {}, refreshNotes: false, mode: 'recalc', draftLoads: [] });
}

describe('notes after a restructure that reorders a session (p7 N6)', () => {
  test('the fixture: every exercise of B is still there, and each kept one sits at a key another exercise held', () => {
    const w = writtenHead();
    const staged = reordered(w.head);
    const before = session(w.head, 'B').slots;
    const after = session(staged, 'B').slots;
    assert.ok(before.length >= 3);
    assert.deepEqual(after.map((s) => s.entryId).sort(), before.map((s) => s.entryId).sort());
    for (const slot of after) assert.notEqual(before.find((s) => s.key === slot.key).entryId, slot.entryId, `${slot.key}: another exercise in the head`);
  });

  test('the merge reads each exercise\'s own note in Hevy: the user\'s line follows its exercise to its new key', () => {
    const w = writtenHead();
    const staged = reordered(w.head);
    const s = step(staged, w);
    assert.equal(s.merged.B?.status, 'merged', `the routine merges without a question: ${JSON.stringify(s.questions)}`);
    const notes = s.sessions.B.notes;
    const home = session(staged, 'B').slots.find((slot) => slot.trackId === w.owned.trackId);
    assert.notEqual(home.key, w.owned.key, 'the exercise with the user\'s line moved');
    assert.ok(notes[home.key].split('\n').includes(USER_LINE), `${home.key} ${nameOf(home)}: the user's line stays on their exercise: ${notes[home.key]}`);
    for (const [slot, note] of Object.entries(notes)) {
      if (slot !== home.key) assert.ok(!String(note ?? '').includes(USER_LINE), `${slot}: never on another exercise's note`);
    }
  });

  test('each note row compares an exercise\'s line with its own line in the head; a moved exercise whose lines did not change has none', () => {
    const w = writtenHead();
    const staged = reordered(w.head);
    const s = step(staged, w);
    const rows = noteChanges(staged, w.head, s, [{ op: 'PUT', kind: 'update', session: 'B' }], [], false);
    const stored = w.head.runtime.pushed.B.generatedLines;
    const headB = session(w.head, 'B').slots;
    const lines = s.merged.B.generatedLines;
    const expected = [];
    for (const slot of session(staged, 'B').slots) {
      const own = stored[headB.find((x) => x.trackId === slot.trackId).key];
      for (const [label, line] of Object.entries(lines[slot.key])) {
        if (line !== own[label]) expected.push({ slot: slot.key, label, ...(typeof own[label] === 'string' ? { before: own[label] } : {}), after: line });
      }
    }
    assert.deepEqual(rows, expected);
    const first = session(staged, 'B').slots[0];
    const doRow = rows.find((r) => r.slot === first.key && r.label === 'DO');
    assert.ok(doRow, `${first.key} ${nameOf(first)}: the set fewer is a DO change`);
    assert.equal(doRow.before, stored[headB.find((x) => x.trackId === first.trackId).key].DO, 'before is that exercise\'s own DO line, not the line of the exercise that held its key');
    assert.notEqual(doRow.before, stored[first.key].DO);
    const unchanged = session(staged, 'B').slots.slice(1).filter((slot) => ['DO', 'HOW', 'PROGRESS'].every((label) => lines[slot.key][label] === stored[headB.find((x) => x.trackId === slot.trackId).key][label]));
    assert.ok(unchanged.length > 0, 'some moved exercises keep their DO, HOW and PROGRESS lines');
    for (const slot of unchanged) {
      assert.deepEqual(rows.filter((r) => r.slot === slot.key && ['DO', 'HOW', 'PROGRESS'].includes(r.label)), [], `${slot.key} ${nameOf(slot)}: no DO, HOW or PROGRESS row for a line that did not change`);
    }
  });

  test('a routine the run does not write lists no note row, unless the plan is local-only, where every session is listed as if written', () => {
    const w = writtenHead();
    const staged = reordered(w.head);
    const s = step(staged, w);
    assert.deepEqual(noteChanges(staged, w.head, s, [], [], false), [], 'a connected run that writes nothing lists no note change');
    const local = noteChanges(staged, w.head, s, [], [], true);
    assert.deepEqual(local, noteChanges(staged, w.head, s, [{ op: 'PUT', kind: 'update', session: 'B' }, { op: 'PUT', kind: 'update', session: 'A' }, { op: 'PUT', kind: 'update', session: 'C' }], [], false));
    assert.ok(local.some((r) => r.slot.startsWith('B')));
    assert.deepEqual(noteChanges(staged, w.head, s, [], ['B'], true).filter((r) => r.slot.startsWith('B')), [], 'a session NOTE_AT_CAP holds back is not listed');
  });
});

// Stage 6 finding p7-local-only/final/FR-02 (BRIEF §8 the PROGRESS line, §10 local-only mode; DESIGN.md 10.1): a
// local-only plan gives recalculate-plan no logged sets, so it never asks about a big step ([PRO 2.2] `JUMP_TOO_LARGE`).
// The note step of recalc-preview and rollback-preview renders such a step as one the lifter takes alone, restarting at
// the shown range's floor (the bottom of the set rows) with the down rule, and a plan saved in Hevy keeps the question.
describe('a big step in a local-only plan is the lifter\'s own (p7 FR-02)', () => {
  const LOCAL = /^PROGRESS: all sets at (\d+) -> (.+), restart at (\d+); (?:a big step: under (\d+) twice -> step back|under (\d+) twice -> back)\.$/;

  /** Version 2 of the toy plan in `mode`, every loaded double track at the lightest load of its grid and past week one. */
  function atLightest(mode) {
    const head = buildVersion(mode);
    const staged = structuredClone(head);
    staged.header = { ...staged.header, version: 2, parentVersion: 1 };
    const coarse = [];
    for (const track of Object.values(staged.prescription.tracks)) {
      if (track.method !== 'double' || track.grid?.kind !== 'linear') continue;
      track.rx = { ...track.rx, load: track.grid.base, target: track.rx.repRange[0] };
      track.state = 'PROGRESSING';
      delete track.weekOne;
      if (nextStep(track, RULES, { entry: DB.entries.get(track.entryId) ?? null })?.coarse === 'JUMP_TOO_LARGE') coarse.push(track);
    }
    return { head, staged, coarse };
  }

  function progressLines(mode) {
    const { head, staged, coarse } = atLightest(mode);
    const step = notesAndMerge({
      plan: staged, head, I: { ...inputs(), R: RULES, local: mode === 'local-only', mode }, report: { routines: [] },
      rebased: { routines: [], adopted: [], adoptedSlots: [] }, answers: {}, refreshNotes: false, mode: 'recalc', draftLoads: [],
    });
    const out = [];
    for (const track of coarse) {
      for (const s of staged.prescription.sessions) {
        for (const slot of s.slots) if (slot.trackId === track.trackId) out.push({ slot: slot.key, track, line: step.lines[s.key]?.[slot.key]?.PROGRESS });
      }
    }
    return out;
  }

  test('the fixture: at the lightest load of its grid some loaded double track\'s next step is a big one', () => {
    assert.ok(atLightest('local-only').coarse.length > 0);
  });

  test('local-only: the PROGRESS line restarts at the shown range\'s floor with the down rule and promises no question', () => {
    const lines = progressLines('local-only');
    assert.ok(lines.length > 0);
    for (const { slot, track, line } of lines) {
      const m = LOCAL.exec(line ?? '');
      assert.ok(m, `${slot}: the lifter takes the big step alone: ${line}`);
      const [lo, hi] = track.rx.repRange;
      assert.equal(Number(m[1]), hi, `${slot}: once every set reaches the top of the rows' range`);
      assert.equal(Number(m[3]), lo, `${slot}: the restart is the bottom of the set rows`);
      assert.equal(Number(m[4] ?? m[5]), lo, `${slot}: the down rule names the same floor`);
      assert.doesNotMatch(line, /ask|recalculate-plan/, `${slot}: no question a local-only plan never asks`);
    }
  });

  test('saved in Hevy: the same step says recalculate-plan asks first, as its COARSE_STEP proposal does', () => {
    const lines = progressLines('hevy');
    assert.ok(lines.length > 0);
    for (const { slot, line } of lines) assert.match(line ?? '', /asks? first\.$/, `${slot}: ${line}`);
  });
});

// D-088 (R-07-133; DESIGN.md 10.1, 10.6): recalc-preview's note step keeps a stored SWAP line by the validator's test
// (`carriedSwapSafe`): every name still in the pool, and only the line's pain route no harsher than the exercise. In
// the toy plan the goblet squat's line names the barbell squat, which loads the knee and back more, for a busy station
// and marks the leg press "gentler", the pain route; the lat pulldown's names the dumbbell row with "none gentler".
describe('a carried SWAP line with a harsher option 1 stays while its pain route is no harsher (D-088)', () => {
  const idOf = (title) => [...DB.entries.values()].find((e) => e.hevy.title === title).id;
  const slotOf = (plan, entryId) => session(plan, 'B').slots.find((slot) => slot.entryId === entryId);

  /** The head with stored SWAP lines and their recorded ids for some of B's exercises, and the next version. */
  function withStored(lines) {
    const w = writtenHead();
    const pushed = w.head.runtime.pushed.B;
    for (const [entryId, { swap, swapIds }] of Object.entries(lines)) {
      const key = slotOf(w.head, entryId).key;
      pushed.generatedLines[key].SWAP = swap;
      pushed.generatedInputs[key] = { ...pushed.generatedInputs[key], swapIds };
      const current = w.report.routines[0].current.exercises.find((e) => e.templateId === slotOf(w.head, entryId).templateId);
      current.note = Object.values(pushed.generatedLines[key]).join('\n');
      w.head.runtime.pushed.B.baseline.exercises.find((e) => e.trackKey === key).note = current.note;
    }
    const staged = structuredClone(w.head);
    staged.header = { ...staged.header, version: 2, parentVersion: 1 };
    return { w, staged };
  }

  test('the fixture: the build\'s lines name a harsher option 1, marked or with "none gentler"', () => {
    const lines = buildSessions().B.generatedLines;
    assert.equal(lines[slotOf(buildVersion(), 'goblet_squat').key].SWAP, 'SWAP: Squat (Barbell) / gentler: Leg Press (Machine)');
    assert.equal(lines[slotOf(buildVersion(), 'lat_pulldown').key].SWAP, 'SWAP: Dumbbell Row / none gentler; if pain says stop, skip it today.');
  });

  // The stored goblet-squat line names the leg extension (no harsher: the knee at 2, no hip) as option 2, where a fresh
  // render names the leg press, so a carried line is told from one rendered again by its text.
  test('a stored line that marks option 2 stays while option 1 is harsher; the same names unmarked are rendered again', () => {
    const ids = [idOf('Squat (Barbell)'), idOf('Leg Extension (Machine)')];
    const marked = 'SWAP: Squat (Barbell) / gentler: Leg Extension (Machine)';
    const kept = withStored({ goblet_squat: { swap: marked, swapIds: ids } });
    const s = step(kept.staged, kept.w);
    const squat = slotOf(kept.staged, 'goblet_squat').key;
    assert.equal(s.lines.B[squat].SWAP, marked, 'carried over');
    assert.deepEqual(s.sessions.B.generatedInputs[squat].swapIds, ids);

    const unmarked = withStored({ goblet_squat: { swap: 'SWAP: Squat (Barbell) / Leg Extension (Machine)', swapIds: ids } });
    const again = step(unmarked.staged, unmarked.w);
    assert.equal(again.lines.B[squat].SWAP, 'SWAP: Squat (Barbell) / gentler: Leg Press (Machine)', 'rendered again: both names were offered for pain');
    assert.deepEqual(again.sessions.B.generatedInputs[squat].swapIds, [idOf('Squat (Barbell)'), idOf('Leg Press (Machine)')], 'the names it now holds, in line order');
  });

  test('a stored "none gentler" line naming a harsher option 1 stays; with that option out of the pool it is rendered again', () => {
    const line = 'SWAP: Squat (Barbell) / none gentler; if pain says stop, skip it today.';
    const kept = withStored({ goblet_squat: { swap: line, swapIds: [idOf('Squat (Barbell)')] } });
    const squat = slotOf(kept.staged, 'goblet_squat').key;
    assert.equal(step(kept.staged, kept.w).lines.B[squat].SWAP, line);
    const banned = withStored({ goblet_squat: { swap: line, swapIds: [idOf('Squat (Barbell)')] } });
    banned.staged.profile.overrides.ban = [idOf('Squat (Barbell)')];
    assert.notEqual(step(banned.staged, banned.w).lines.B[squat].SWAP, line);
  });

  test('a line rendered in this run records the ids it names in line order, option 1 first (generatedInputs.swapIds)', () => {
    const w = writtenHead();
    const staged = structuredClone(w.head);
    staged.header = { ...staged.header, version: 2, parentVersion: 1 };
    const s = notesAndMerge({ plan: staged, head: w.head, I, report: w.report, rebased: w.rebased, answers: {}, refreshNotes: true, mode: 'recalc', draftLoads: [] });
    const inputsB = s.sessions.B.generatedInputs;
    assert.deepEqual(inputsB[slotOf(staged, 'goblet_squat').key].swapIds, [idOf('Squat (Barbell)'), idOf('Leg Press (Machine)')]);
    assert.deepEqual(inputsB[slotOf(staged, 'lat_pulldown').key].swapIds, [idOf('Dumbbell Row')]);
    assert.deepEqual(inputsB[slotOf(staged, 'rdl_bb').key].swapIds, [], 'the none line names no swap');
  });
});

// Final coach findings P2X-01, P4S7-01, P5S7-01 and P6S-01 (DESIGN.md 5.3 `notesOutdated`, 10.1, 10.2, 10.6): the
// preview counts a carried HOW or SWAP line only when a refresh (`REFRESH_NOTES`) would write it differently, so the
// refresh it offers can change what it counted. The toy entries have two cues each; here the deadlift and the goblet
// squat have a third, as a database release may add one. The deadlift holds the routine's STOP line, and with that
// line in the 400-character budget its HOW keeps two cues, the line the build wrote; a refresh renders the note with
// the STOP line again and compacts it the same way. The goblet squat's note has room for the third cue, so a refresh
// lengthens its HOW line.
describe('notesOutdated counts only lines a refresh would change, never a HOW compacted for the STOP line (P2X-01)', () => {
  const THIRD = {
    rdl_bb: 'Keep the bar close to the legs on the way down and on the way up',
    goblet_squat: 'Sit down between the heels and keep the chest up to the last rep',
  };
  const db = { ...DB, entries: new Map([...DB.entries].map(([id, e]) => [id, Object.hasOwn(THIRD, id) ? { ...e, note: { ...e.note, cues: [...e.note.cues, THIRD[id]] } } : e])) };
  const BUDGET = RULES.get('notes.exerciseBudgetChars');
  const slotOf = (plan, entryId) => session(plan, 'B').slots.find((slot) => slot.entryId === entryId);

  function run(refreshNotes) {
    const w = writtenHead();
    const staged = structuredClone(w.head);
    staged.header = { ...staged.header, version: 2, parentVersion: 1 };
    const s = notesAndMerge({ plan: staged, head: w.head, I: { ...I, db }, report: w.report, rebased: w.rebased, answers: {}, refreshNotes, mode: 'recalc', draftLoads: [] });
    return { stored: w.head.runtime.pushed.B.generatedLines, rdl: slotOf(staged, 'rdl_bb').key, goblet: slotOf(staged, 'goblet_squat').key, s };
  }

  test('the fixture: the deadlift holds the STOP line, which alone leaves no room for its third cue; the goblet squat has room for its own', () => {
    const { stored, rdl, goblet } = run(false);
    assert.equal(typeof stored[rdl].STOP, 'string', 'the deadlift\'s note carries the STOP line');
    assert.equal(stored[rdl].HOW, 'HOW: Synthetic setup. Cue one. Cue two.');
    const written = Object.values(stored[rdl]).join('\n').length;
    const cue = THIRD.rdl_bb.length + 2;
    assert.ok(written + cue > BUDGET, `with the STOP line the third cue does not fit (${written} + ${cue} > ${BUDGET})`);
    assert.ok(written - stored[rdl].STOP.length - 1 + cue <= BUDGET, 'without the STOP line it would');
    assert.equal(stored[goblet].STOP, undefined);
    assert.ok(Object.values(stored[goblet]).join('\n').length + THIRD.goblet_squat.length + 2 <= BUDGET, 'the goblet squat\'s note has room for its third cue');
  });

  test('the deadlift\'s HOW, compacted only for the STOP line, is not counted; the goblet squat\'s, which a refresh lengthens, is', () => {
    const { stored, rdl, goblet, s } = run(false);
    assert.equal(s.lines.B[rdl].HOW, stored[rdl].HOW, 'the deadlift\'s HOW is carried over');
    assert.equal(s.lines.B[goblet].HOW, stored[goblet].HOW, 'so is the goblet squat\'s');
    assert.equal(s.notesOutdated, 1, 'only the goblet squat counts');
  });

  test('a refresh changes exactly the line counted: the goblet squat\'s HOW gains its cue, the deadlift\'s HOW and STOP stay', () => {
    const { stored, rdl, goblet, s } = run(true);
    assert.equal(s.lines.B[rdl].HOW, stored[rdl].HOW);
    assert.equal(s.lines.B[rdl].STOP, stored[rdl].STOP);
    assert.equal(s.lines.B[goblet].HOW, `HOW: Synthetic setup. Cue one. Cue two. ${THIRD.goblet_squat}.`);
    assert.equal(s.notesOutdated, 0, 'nothing is carried over, so nothing is outdated');
  });
});
