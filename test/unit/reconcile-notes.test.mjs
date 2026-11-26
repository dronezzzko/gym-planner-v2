/**
 * Phase 4's note merge (DESIGN.md 4.13 `mergeNotes(plan, report, rebased, x: {lines, refreshable?, writes?, answers?,
 * rules})`; the reconciliation design 2.3.8, 2.5 steps 3 and 4, 7 item 7; DESIGN.md 4.18, 10.2, 10.5; 8.1 changes
 * 91, 98, 101, 102, 105, 110 and 111): E2's Lat Pulldown note, and the capped write: a note whose merge with this
 * run's lines passes `notes.hardCapChars` is sent as Hevy holds it, the STOP line is never added there (it goes to the
 * note `placeStopLine` names), our intact copy stays where it already is, and the commit stores the stored line of
 * every label still intact in Hevy, while a label the user owns takes this run's line. `mergeNote` itself applies no
 * cap and `placeStopLine` is 4.18's (notes-merge and notes-render tests); here `x.lines` is the note step's output as
 * 4.13 describes it: every managed slot's lines as they will be written, STOP on the slot `placeStopLine` names, a
 * user-mode slot holding only the STOP line when it carries it. `x.written` is the preview's `NoteWritten` of each
 * managed note (DESIGN.md 4.18 `noteWritten`, 8.1 change 102: the measure the validator's C14 and C26 also get), which
 * decides whether a note is capped whenever it names the note; `notes[slot].skipped` (a field 4.13's signature does not
 * name, read as the implementation documents it) lists the labels whose new lines a capped note did not get, for the
 * preview warning `NOTE_REFRESH_SKIPPED` (DESIGN.md 5.3; 7 item 7: "the labels PROGRESS and HOW").
 *
 * `plan` is read as the candidate (its final sessions and slots, with the head's `runtime.pushed`), here the rebased
 * plan; `C` reaches the merge through the report and the rebase, as in the CLI's `recalc-preview` (DESIGN.md 4.19).
 * Lengths are UTF-16 code units (`notes.hardCapChars`), so JavaScript string lengths; every text is ASCII.
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import {
  CUSTOM_TEMPLATE,
  R,
  RS_ROUTINE_ID,
  STOP_LINE,
  T,
  answersFor,
  currentOf,
  exOf,
  fixtureF,
  live,
  noteText,
  planProblems,
  readsFor,
  reconcileCtx,
  routineStatesPlan,
  rsRaw,
  rsWorkout,
  syncFn,
  workoutCache,
} from './reconcile-fixtures.test.mjs';

const reconcile = (...args) => syncFn('reconcile')(...args);
const rebase = (...args) => syncFn('rebase')(...args);
const mergeNotes = (...args) => syncFn('mergeNotes')(...args);

const LATER = '2026-11-25T08:00:00.000Z';
const CAP = R.get('notes.hardCapChars');
const NEW_HOW = 'HOW: Hinge to 45 degrees, pull the bar to the lower ribs, lower it under control.';
const PROGRESS_GROWTH = ' Next: 82.5 kg once every set reaches 10 reps in clean form.';

/** The user's own text, `length` characters of lines that start with no label (so no line reads as one of ours). */
function userText(length) {
  let out = '';
  while (out.length < length) out += `${out === '' ? '' : '\n'}keep the elbows in and breathe out on the way up, line ${String(out.length).padStart(5, '0')}`;
  out = out.slice(0, length);
  while (/\s$/.test(out)) out = `${out.slice(0, -1)}x`;
  return out;
}

/** A note of our lines (label order DO, HOW, PROGRESS, SWAP, STOP) followed by the user's text, `total` characters. */
function withUserText(lines, total) {
  const head = noteText(lines);
  const note = `${head}\n${userText(total - head.length - 1)}`;
  assert.equal(note.length, total);
  return note;
}

const stored = (plan, session, slot) => structuredClone(plan.runtime.pushed[session].generatedLines[slot]);

/** Reconciles `plan` on Hevy's states `changes`, rebases with no answers, and takes the rebased plan as the candidate. */
function settle(plan, changes, { cache = workoutCache(), reads = null, candidateEdit = null } = {}) {
  const report = reconcile(plan, cache, reads ?? readsFor(plan, changes), reconcileCtx(plan));
  const rebased = rebase(plan, report, answersFor(plan, report, {}));
  const candidate = structuredClone(rebased.plan);
  if (candidateEdit) candidateEdit(candidate);
  return { plan, report, rebased, candidate };
}

function merge(s, lines, extra = {}) {
  return mergeNotes(s.candidate, s.report, s.rebased, { lines, rules: R, writes: Object.keys(lines), answers: answersFor(s.plan, s.report, {}), ...extra });
}

const linesOf = (note) => (note === null ? [] : note.split('\n'));

// ---------------------------------------------------------------------------------------------------------------

describe('E2: the Lat Pulldown note keeps the user\'s line and takes the new DO line (7 item 7; the reconciliation design 6 E2)', () => {
  test('the merged note is the design\'s 239 characters, no question; the Incline Bench Press swapped in gets its full generated note', () => {
    const plan = routineStatesPlan();
    const w = rsWorkout();
    const s = settle(plan, null, { cache: workoutCache({ [w.id]: live(w) }), reads: new Map([[RS_ROUTINE_ID, { status: 'present', routine: rsRaw('c-after-app-edit') }]]) });
    assert.deepEqual(s.report.questions, []);
    const [a6] = s.rebased.adoptedSlots;
    assert.equal(a6, 'A6', 'the swap-in takes the next free index (reconcile-rebase E2)');
    const incline = {
      DO: 'DO: 3 x 8-12, stop 1-2 reps before failure. Rest 2.5 min.',
      HOW: 'HOW: Bench at 30 degrees, lower the dumbbells to the chest, press up.',
      PROGRESS: 'PROGRESS: all sets at 12 -> add 2 kg, restart at 8.',
      SWAP: 'SWAP: Chest Press (Machine)',
    };
    const lines = {
      A: {
        A0: { ...stored(plan, 'A', 'A0'), STOP: STOP_LINE },
        A6: incline,
        A2: stored(plan, 'A', 'A2'),
        A3: { ...stored(plan, 'A', 'A3'), DO: 'DO: 3 x 10-15, stop 1-2 reps before failure. Rest 2 min.' },
        A4: stored(plan, 'A', 'A4'),
        A5: stored(plan, 'A', 'A5'),
      },
    };
    const out = merge(s, lines);
    const A = out.sessions.A;
    assert.equal(A.status, 'merged');
    const expected = [
      'DO: 3 x 10-15, stop 1-2 reps before failure. Rest 2 min.',
      'HOW: Pull the elbows down to the ribs, chest up, control the way up.',
      'PROGRESS: all sets at 15 -> add 5 kg, restart at 10.',
      'SWAP: Pull Up (Assisted)',
      'Use the V handle, not the wide bar.',
    ].join('\n');
    assert.equal(expected.length, 239);
    assert.equal(A.notes.A3.note, expected);
    assert.equal(A.notes.A6.note, noteText(incline), 'a swapped-in exercise whose note is null gets the full generated note');
    assert.equal(A.notes.A0.note, noteText({ ...stored(plan, 'A', 'A0'), STOP: STOP_LINE }), 'the STOP line goes after our last generated line');
    assert.deepEqual(out.questions, []);
    assert.equal(A.generatedLines.A3.DO, lines.A.A3.DO, 'the commit stores this run\'s DO line');
  });
});

describe('the hard cap (2.3.8; 7 item 7; DESIGN.md 10.2, 10.5): a note whose merge passes notes.hardCapChars is sent as Hevy holds it', () => {
  test('the 6b cap is 10,000 characters', () => {
    assert.equal(CAP, 10_000);
  });

  /**
   * Fixture F routine-A: Bench (A0, which carries the STOP line) removed in the editor; Row's note (A1) holds our four
   * intact lines and the user's text, `hevyLength` characters; this run renders a new PROGRESS line and, at a
   * REFRESH_NOTES request, a new HOW. `placeStopLine` passes the capped A1 over, so the note step puts STOP on A2.
   */
  function removedBenchCappedRow({ hevyLength = 9_980, hevyLines = null } = {}) {
    const plan = fixtureF();
    const a1 = stored(plan, 'A', 'A1');
    const hevyA1 = withUserText(hevyLines ? hevyLines(a1) : a1, hevyLength);
    const C = currentOf(plan, 'A', LATER, (c) => {
      c.exercises.shift();
      exOf(c, T.ROW).note = hevyA1;
    });
    const s = settle(plan, { A: C });
    assert.deepEqual(s.report.questions, [], 'an editor removal and a note change: nothing to ask in phase 2');
    const next = { ...a1, HOW: NEW_HOW, PROGRESS: `${a1.PROGRESS} Next: 72.5 kg.` };
    const lines = {
      A: {
        A1: next,
        A2: { ...stored(plan, 'A', 'A2'), STOP: STOP_LINE },
        A3: stored(plan, 'A', 'A3'),
        A4: stored(plan, 'A', 'A4'),
      },
    };
    return { s, plan, a1, hevyA1, next, out: merge(s, lines, { refreshable: { A: { A1: ['HOW'] } } }) };
  }

  test('Hevy\'s text of the capped note is sent unchanged, its stored DO, HOW, PROGRESS and SWAP lines are kept for the commit, and the STOP line goes to the next managed note', () => {
    const { plan, a1, hevyA1, next, out } = removedBenchCappedRow();
    const mergedLength = hevyA1.replace(a1.HOW, next.HOW).replace(a1.PROGRESS, next.PROGRESS).length;
    assert.ok(mergedLength > CAP, `the premise: the merge would be ${mergedLength} characters`);
    const A = out.sessions.A;
    assert.equal(A.status, 'merged');
    assert.equal(A.notes.A1.note, hevyA1);
    assert.equal(A.notes.A1.hardCap, true);
    assert.deepEqual(A.notes.A1.skipped, ['HOW', 'PROGRESS'], 'NOTE_REFRESH_SKIPPED lists the HOW and PROGRESS lines not written, in the note\'s label order');
    assert.deepEqual(A.generatedLines.A1, a1, 'every label still intact in Hevy keeps its stored line');
    for (const line of Object.values(a1)) assert.ok(linesOf(A.notes.A1.note).includes(line), `the next run finds "${line}" intact`);
    assert.ok(!linesOf(A.notes.A1.note).includes(STOP_LINE), 'the STOP line is never added to a capped note');
    const a2 = { ...stored(plan, 'A', 'A2'), STOP: STOP_LINE };
    assert.equal(A.notes.A2.note, noteText(a2), 'A2 takes the STOP line after its last generated line');
    assert.equal(A.notes.A2.hardCap, false);
    assert.equal(A.generatedLines.A2.STOP, STOP_LINE);
    assert.ok(!Object.hasOwn(A.notes, 'A0'), 'the removed exercise has no note to write');
    assert.deepEqual(out.questions, [], 'no note-line and no note-safety question');
  });

  test('a variant whose HOW the user deleted in the app: Hevy\'s text is still sent, HOW takes this run\'s render for the commit, the intact labels keep their stored lines', () => {
    const { a1, hevyA1, out } = removedBenchCappedRow({ hevyLength: 9_990, hevyLines: (lines) => ({ DO: lines.DO, PROGRESS: lines.PROGRESS, SWAP: lines.SWAP }) });
    assert.ok(hevyA1.replace(a1.PROGRESS, `${a1.PROGRESS} Next: 72.5 kg.`).length > CAP, 'the premise: the merge passes the cap');
    const A = out.sessions.A;
    assert.equal(A.status, 'merged');
    assert.deepEqual([A.notes.A1.note, A.notes.A1.hardCap], [hevyA1, true]);
    assert.deepEqual(A.notes.A1.skipped, ['PROGRESS'], 'the HOW the user deleted is theirs, never re-added, so it is no skipped refresh');
    assert.deepEqual(A.generatedLines.A1, { DO: a1.DO, HOW: NEW_HOW, PROGRESS: a1.PROGRESS, SWAP: a1.SWAP });
    assert.deepEqual(out.questions, [], 'a deleted HOW is reported, not asked');
  });

  test('a merge of exactly 10,000 characters is not over the cap: the refresh is written', () => {
    const plan = fixtureF();
    const a1 = stored(plan, 'A', 'A1');
    const grown = `${a1.PROGRESS} Next: 72.5 kg.`;
    const hevyA1 = withUserText(a1, CAP - (grown.length - a1.PROGRESS.length));
    const s = settle(plan, { A: currentOf(plan, 'A', LATER, (c) => { exOf(c, T.ROW).note = hevyA1; }) });
    const lines = { A: Object.fromEntries(['A0', 'A1', 'A2', 'A3', 'A4'].map((k) => [k, stored(plan, 'A', k)])) };
    lines.A.A1.PROGRESS = grown;
    const A = merge(s, lines).sessions.A;
    assert.equal(A.notes.A1.note, hevyA1.replace(a1.PROGRESS, grown));
    assert.equal(A.notes.A1.note.length, CAP);
    assert.equal(A.notes.A1.hardCap, false);
    assert.deepEqual(A.notes.A1.skipped ?? [], [], 'nothing skipped');
    assert.equal(A.generatedLines.A1.PROGRESS, grown);
  });

  test('a skipped refresh that would hide a safety change (C14 NOTE_AT_CAP): a health flag turns the stored 47-character DO into a 56-character one on a 9,995-character note whose merge reaches 10,004; the note is still sent as Hevy holds it and the stored DO is kept', () => {
    const OLD_DO = 'DO: 3 x 10-15, last set to failure. Rest 1 min.';
    const NEW_DO = 'DO: 3 x 10-15, stop 2-3 reps before failure. Rest 1 min.';
    assert.deepEqual([OLD_DO.length, NEW_DO.length], [47, 56]);
    const plan = fixtureF((spec) => {
      const c1 = spec.sessions[2].slots[1];
      c1.lines = { DO: OLD_DO, HOW: 'HOW: Pull the elbows down to the ribs, chest up, control the way up.', PROGRESS: 'PROGRESS: all sets at 15 -> add 5 kg, restart at 10.', SWAP: 'SWAP: Pull Up (Assisted)' };
    });
    const c1 = stored(plan, 'C', 'C1');
    const hevyC1 = withUserText(c1, 9_995);
    assert.equal(hevyC1.replace(OLD_DO, NEW_DO).length, 10_004);
    const s = settle(plan, { C: currentOf(plan, 'C', LATER, (c) => { exOf(c, T.LAT_PULLDOWN).note = hevyC1; }) });
    const lines = { C: { C0: stored(plan, 'C', 'C0'), C1: { ...c1, DO: NEW_DO }, C2: stored(plan, 'C', 'C2') } };
    const C = merge(s, lines).sessions.C;
    assert.deepEqual([C.notes.C1.note, C.notes.C1.hardCap], [hevyC1, true]);
    assert.deepEqual(C.notes.C1.skipped, ['DO'], 'the skipped DO line, which C14\'s NOTE_AT_CAP names');
    assert.equal(C.generatedLines.C1.DO, OLD_DO, 'the stored DO stays, so nothing claims the new effort was written');
    assert.ok(linesOf(C.notes.C0.note).includes(STOP_LINE), 'the STOP line stays on C0');
  });

  /**
   * The HOW and SWAP variants of 7 item 7's skipped refresh that would hide a safety change: Lat Pulldown's note (C1)
   * holds our four intact lines and the user's text, 9,995 characters, and a 10.6 safety trigger renders one carried
   * line again (`x.refreshable`), so its merge passes the cap. DO and PROGRESS are this run's and unchanged.
   */
  const SAFETY_RENDERS = [
    ['HOW', 'a new injury\'s caution is missing from the stored HOW', (how) => how.replace('HOW: ', 'HOW: Never behind the neck, modest grip. ')],
    ['SWAP', 'the stored SWAP names a swap the injury now excludes', () => 'SWAP: Lat Pulldown (Machine) / Rope Straight Arm Pulldown'],
  ];
  for (const [label, why, render] of SAFETY_RENDERS) {
    test(`a skipped refresh that would hide a safety change (C14 NOTE_AT_CAP), ${label}: ${why}, so ${label} is rendered again on a 9,995-character note whose merge then passes the cap; the note is sent as Hevy holds it, skipped lists ${label}, and the stored ${label} is kept`, () => {
      const plan = fixtureF();
      const c1 = stored(plan, 'C', 'C1');
      const hevyC1 = withUserText(c1, 9_995);
      const next = { ...c1, [label]: render(c1[label]) };
      assert.notEqual(next[label], c1[label]);
      assert.ok(hevyC1.replace(c1[label], next[label]).length > CAP, 'the premise: the merge with the new line passes the cap');
      const s = settle(plan, { C: currentOf(plan, 'C', LATER, (c) => { exOf(c, T.LAT_PULLDOWN).note = hevyC1; }) });
      assert.deepEqual(s.report.questions, []);
      const lines = { C: { C0: stored(plan, 'C', 'C0'), C1: next, C2: stored(plan, 'C', 'C2') } };
      const out = merge(s, lines, { refreshable: { C: { C1: [label] } } });
      const C = out.sessions.C;
      assert.equal(C.status, 'merged');
      assert.deepEqual([C.notes.C1.note, C.notes.C1.hardCap], [hevyC1, true]);
      assert.deepEqual(C.notes.C1.skipped, [label], `the skipped ${label} line, which C14's NOTE_AT_CAP names`);
      assert.deepEqual(C.generatedLines.C1, c1, `the stored ${label} stays with the other intact lines, so nothing claims the safe line was written`);
      assert.ok(!linesOf(C.notes.C1.note).includes(next[label]));
      assert.ok(linesOf(C.notes.C0.note).includes(STOP_LINE), 'the STOP line stays on C0');
      assert.deepEqual(out.questions, [], 'an intact line the cap leaves is no note-line question');
    });
  }

  test('our intact STOP line already on the capped note, first in 10.1\'s order: it stays there and the note is sent as Hevy holds it, though its merge with a 60-character longer PROGRESS reaches 10,010', () => {
    const plan = fixtureF();
    const a0 = stored(plan, 'A', 'A0');
    assert.equal(a0.STOP, STOP_LINE, 'fixture F writes STOP on A0');
    const hevyA0 = withUserText(a0, 9_950);
    assert.equal(PROGRESS_GROWTH.length, 60);
    const next = { ...a0, PROGRESS: `${a0.PROGRESS}${PROGRESS_GROWTH}` };
    assert.equal(hevyA0.replace(a0.PROGRESS, next.PROGRESS).length, 10_010);
    const s = settle(plan, { A: currentOf(plan, 'A', LATER, (c) => { exOf(c, T.BENCH).note = hevyA0; }) });
    const lines = { A: { A0: next, A1: stored(plan, 'A', 'A1'), A2: stored(plan, 'A', 'A2'), A3: stored(plan, 'A', 'A3'), A4: stored(plan, 'A', 'A4') } };
    const out = merge(s, lines);
    const A = out.sessions.A;
    assert.deepEqual([A.notes.A0.note, A.notes.A0.hardCap], [hevyA0, true]);
    assert.deepEqual(A.notes.A0.skipped, ['PROGRESS']);
    assert.ok(linesOf(A.notes.A0.note).includes(STOP_LINE), 'our copy stays where it is, at no cost');
    assert.deepEqual(A.generatedLines.A0, a0, 'the stored lines, STOP included, are kept');
    for (const key of ['A1', 'A2', 'A3', 'A4']) assert.ok(!linesOf(A.notes[key].note).includes(STOP_LINE), `${key} gets no second STOP line`);
    assert.deepEqual(out.questions, []);
  });

  test('our intact STOP line moves away from a capped note when a reorder puts another note first: it is removed from Hevy\'s text, the rest is sent as Hevy holds it, and the line is stored with the note it moved to', () => {
    const plan = fixtureF();
    const a0 = stored(plan, 'A', 'A0');
    const a1 = stored(plan, 'A', 'A1');
    const hevyA0 = withUserText(a0, 9_990);
    const grown = { ...a0, PROGRESS: `${a0.PROGRESS}${PROGRESS_GROWTH}` };
    assert.ok(hevyA0.replace(a0.PROGRESS, grown.PROGRESS).length > CAP, 'the premise: A0\'s merge passes the cap with our copy kept');
    const C = currentOf(plan, 'A', LATER, (c) => {
      const [bench, row] = c.exercises.splice(0, 2);
      bench.note = hevyA0;
      c.exercises.unshift(row, bench);
    });
    const s = settle(plan, { A: C });
    assert.deepEqual(s.report.questions, []);
    assert.deepEqual(s.candidate.prescription.sessions[0].slots.map((x) => x.key), ['A1', 'A0', 'A2', 'A3', 'A4'], 'the reorder is adopted');
    const { STOP: _stop, ...a0Lines } = grown;
    const lines = { A: { A1: { ...a1, STOP: STOP_LINE }, A0: a0Lines, A2: stored(plan, 'A', 'A2'), A3: stored(plan, 'A', 'A3'), A4: stored(plan, 'A', 'A4') } };
    const out = merge(s, lines);
    const A = out.sessions.A;
    assert.equal(A.status, 'merged');
    assert.equal(A.notes.A0.note, linesOf(hevyA0).filter((line) => line !== STOP_LINE).join('\n'), 'Hevy\'s text less our intact STOP line');
    assert.equal(A.notes.A0.hardCap, true);
    assert.deepEqual(A.notes.A0.skipped, ['PROGRESS'], 'the STOP line moved with the lines, so only PROGRESS is a skipped refresh');
    const { STOP: _a0Stop, ...a0Stored } = a0;
    assert.deepEqual(A.generatedLines.A0, a0Stored, 'the intact labels keep their stored lines; the STOP line went with the note it moved to');
    assert.equal(A.notes.A1.note, noteText({ ...a1, STOP: STOP_LINE }));
    assert.equal(A.generatedLines.A1.STOP, STOP_LINE);
    assert.deepEqual(out.questions, [], 'a moved line is ours: no note-safety question');
  });

  test('the STOP line is never added to a capped note, even where the lines put it: the note is sent as Hevy holds it', () => {
    const plan = fixtureF();
    const a1 = stored(plan, 'A', 'A1');
    const hevyA1 = withUserText(a1, 9_995);
    const s = settle(plan, { A: currentOf(plan, 'A', LATER, (c) => { c.exercises.shift(); exOf(c, T.ROW).note = hevyA1; }) });
    const lines = { A: { A1: { ...a1, STOP: STOP_LINE }, A2: stored(plan, 'A', 'A2'), A3: stored(plan, 'A', 'A3'), A4: stored(plan, 'A', 'A4') } };
    assert.ok(hevyA1.length + 1 + STOP_LINE.length > CAP, 'the premise: the note with the line would pass the cap');
    const A = merge(s, lines).sessions.A;
    assert.equal(A.notes.A1.note, hevyA1);
    assert.ok(!linesOf(A.notes.A1.note).includes(STOP_LINE));
  });

  test('every generated note passed over and the first user-mode note at about 10,000 characters: the STOP line is appended after the next user-mode note\'s text, never over the cap', () => {
    const plan = fixtureF();
    const userNotes = { A2: userText(9_990), A3: 'my incline cues: elbows at 45 degrees.', A4: 'my curl cues: no swinging.' };
    for (const [key, note] of Object.entries(userNotes)) {
      plan.prescription.sessions[0].slots.find((x) => x.key === key).noteMode = 'user';
      plan.runtime.pushed.A.generatedLines[key] = {};
      plan.runtime.pushed.A.baseline.exercises.find((e) => e.trackKey === key).note = note;
    }
    assert.deepEqual(planProblems(plan), []);
    const a1 = stored(plan, 'A', 'A1');
    const hevyA1 = withUserText(a1, 9_980);
    const C = currentOf(plan, 'A', LATER, (c) => {
      c.exercises.shift();
      exOf(c, T.ROW).note = hevyA1;
    });
    const s = settle(plan, { A: C });
    assert.deepEqual(s.report.questions, []);
    const lines = { A: { A1: { ...a1, PROGRESS: `${a1.PROGRESS}${PROGRESS_GROWTH}` }, A2: {}, A3: { STOP: STOP_LINE }, A4: {} } };
    const A = merge(s, lines).sessions.A;
    assert.equal(A.status, 'merged');
    assert.deepEqual([A.notes.A1.note, A.notes.A1.hardCap], [hevyA1, true]);
    assert.equal(A.notes.A3.note, `${userNotes.A3}\n${STOP_LINE}`, 'the user\'s text unchanged, the line after it');
    for (const key of ['A2', 'A4']) {
      const sent = A.notes[key]?.note ?? userNotes[key];
      assert.equal(sent, userNotes[key], `${key}'s note is the user's, untouched`);
    }
  });
});

describe('the preview\'s measure decides which notes are capped (DESIGN.md 4.13 mergeNotes "a note whose written.capped holds", 4.18 NoteWritten; 8.1 change 102; the reconciliation design 2.5 step 3: the merge, C14 and C26 measure the same notes)', () => {
  test('written.capped true on a note whose merge fits: it is sent as Hevy holds it, its stored lines are kept, and the skipped refresh lists PROGRESS', () => {
    const plan = fixtureF();
    const a1 = stored(plan, 'A', 'A1');
    const hevyA1 = withUserText(a1, 600);
    const s = settle(plan, { A: currentOf(plan, 'A', LATER, (c) => { exOf(c, T.ROW).note = hevyA1; }) });
    const lines = { A: Object.fromEntries(['A0', 'A1', 'A2', 'A3', 'A4'].map((k) => [k, stored(plan, 'A', k)])) };
    lines.A.A1.PROGRESS = `${a1.PROGRESS} Next: 72.5 kg.`;
    const refreshed = hevyA1.replace(a1.PROGRESS, lines.A.A1.PROGRESS);
    const measured = merge(s, lines).sessions.A;
    assert.deepEqual([measured.notes.A1.note, measured.notes.A1.hardCap], [refreshed, false], 'the premise: without written, the refresh fits and is written');
    const written = { A: { A1: { capped: true, hasStop: false, withStop: refreshed.length + 1 + STOP_LINE.length } } };
    const A = merge(s, lines, { written }).sessions.A;
    assert.equal(A.status, 'merged');
    assert.deepEqual([A.notes.A1.note, A.notes.A1.hardCap, A.notes.A1.skipped], [hevyA1, true, ['PROGRESS']]);
    assert.deepEqual(A.generatedLines.A1, a1, 'the stored lines stay, so the next run finds them intact');
    assert.deepEqual([A.notes.A0.note, A.notes.A0.hardCap], [noteText(stored(plan, 'A', 'A0')), false], 'a note written does not name is measured here, as before');
  });

  test('written.capped false on a note that, measured here with our intact STOP line counted, passes the cap: the merge writes its refresh, our moved STOP line removed, within the cap', () => {
    const plan = fixtureF();
    const a0 = stored(plan, 'A', 'A0');
    const a1 = stored(plan, 'A', 'A1');
    const hevyA0 = withUserText(a0, 9_990);
    const grown = { ...a0, PROGRESS: `${a0.PROGRESS}${PROGRESS_GROWTH}` };
    const s = settle(plan, { A: currentOf(plan, 'A', LATER, (c) => { const [bench, row] = c.exercises.splice(0, 2); bench.note = hevyA0; c.exercises.unshift(row, bench); }) });
    const { STOP: _stop, ...a0Lines } = grown;
    const lines = { A: { A1: { ...a1, STOP: STOP_LINE }, A0: a0Lines, A2: stored(plan, 'A', 'A2'), A3: stored(plan, 'A', 'A3'), A4: stored(plan, 'A', 'A4') } };
    assert.equal(merge(s, lines).sessions.A.notes.A0.hardCap, true, 'the premise: without written, A0 is capped');
    const expected = linesOf(hevyA0).filter((line) => line !== STOP_LINE).map((line) => (line === a0.PROGRESS ? grown.PROGRESS : line)).join('\n');
    assert.ok(expected.length <= CAP, `the merge fits: ${expected.length} characters`);
    const written = { A: { A0: { capped: false, hasStop: true, withStop: expected.length + 1 + STOP_LINE.length } } };
    const A = merge(s, lines, { written }).sessions.A;
    assert.equal(A.status, 'merged');
    assert.deepEqual([A.notes.A0.note, A.notes.A0.hardCap], [expected, false]);
    assert.deepEqual(A.notes.A0.skipped ?? [], []);
    assert.deepEqual(A.generatedLines.A0, a0Lines, 'the commit stores this run\'s lines');
    assert.equal(A.notes.A1.note, noteText({ ...a1, STOP: STOP_LINE }), 'the STOP line is on A1 alone');
  });
});

describe('our intact STOP line on an exercise that becomes unmanaged (2.3.8 unmanaged bullet; 7 item 7; DESIGN.md 8.1 change 110)', () => {
  test('Bench swapped in the app for a custom template that brought our note along, then "Keep mine unmanaged": the STOP line goes on the managed note placeStopLine names, and the merge leaves the unmanaged exercise alone', () => {
    const plan = fixtureF();
    const a0Note = noteText(stored(plan, 'A', 'A0'));
    assert.ok(linesOf(a0Note).includes(STOP_LINE));
    const C = currentOf(plan, 'A', LATER, (c) => {
      c.exercises[0] = { templateId: CUSTOM_TEMPLATE, trackKey: null, supersetId: null, restSeconds: 180, note: a0Note, sets: [0, 1, 2].map(() => ({ type: 'normal', weightKg: 40, reps: null, repRange: { start: 6, end: 10 }, durationSeconds: null, distanceMeters: null })) };
    });
    let swapIn = null;
    const s = settle(plan, { A: C }, {
      candidateEdit: (candidate) => {
        const slot = candidate.prescription.sessions[0].slots.find((x) => x.templateId === CUSTOM_TEMPLATE);
        assert.ok(slot, 'the swap-in has a slot');
        slot.managed = false;
        swapIn = slot.key;
      },
    });
    const a1 = { ...stored(plan, 'A', 'A1'), STOP: STOP_LINE };
    const lines = { A: { A1: a1, A2: stored(plan, 'A', 'A2'), A3: stored(plan, 'A', 'A3'), A4: stored(plan, 'A', 'A4') } };
    const A = merge(s, lines).sessions.A;
    assert.equal(A.status, 'merged');
    assert.equal(A.notes.A1.note, noteText(a1), 'A1 takes the STOP line');
    assert.ok(!Object.hasOwn(A.notes, swapIn) || !linesOf(A.notes[swapIn].note).includes(STOP_LINE), 'the merge writes no copy on the unmanaged exercise (its note is C\'s, less our STOP line, 2.5 step 4)');
  });
});
