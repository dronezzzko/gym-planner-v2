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
