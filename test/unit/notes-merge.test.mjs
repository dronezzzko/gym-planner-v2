// Unit tests for the merge half of engine/notes/ (package S4-12): mergeNote, noteWritten, userOwnedLabels and normText
// (DESIGN.md 4.18, 10.1, 10.2, 10.3, 10.5, 10.6; reconciliation-and-sync.md 2.3.8, 2.3.10, 4.5, E2, E11a to k and test
// list item 7; REQUIREMENTS R-08-028 to R-08-032). Every expected note and length comes from those sections or from
// hand calculation (node used as a calculator), never from running the implementation.
//
// Readings where the design leaves a detail open:
// - The exports are looked up across engine/notes/render.mjs, merge.mjs and phrasebook.mjs, because 4.18 names the
//   package's exports without assigning them to files.
// - A question has the reconcile-report form of [SYN 4.5] ({id, kind, header, text, options: [{id, label}],
//   recommended}) with 4.18's ids and option ids, 2.3.10's headers and option labels, and the recommended option first.
// - "Restore note" writes every line of `next`; "Leave it empty" writes nothing (status `cleared`); "Restore line" puts
//   the STOP line where 10.5 puts a new label, after our last generated line.
// - An intact STOP line whose text changed (a new wording, or a new `language`, 10.4) is our generated line (10.5), so
//   this run's STOP line replaces it: keeping the old text would leave a second pain rule after a later move (10.1:
//   exactly one STOP line per routine).
// - noteWritten: "passes the cap" is a length above notes.hardCapChars (10.2 "a merged note above"); a cleared note
//   measures as "Restore note" writes it, every line of `next` (10.2: "Restore note" writes every line); a user-mode
//   note's `last` holds at most our STOP line.
// - A pasted routine note merges under the keys R1 to R5, one per generated line (10.3); they are neither note labels
//   nor safety labels.
// - Input the merge cannot work on throws the module's documented TypeError (or a RangeError).

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const NOTES_FILES = ['render', 'merge', 'phrasebook'];
const api = {};
const loadErrors = [];
for (const name of NOTES_FILES) {
  try {
    Object.assign(api, await import(new URL(`../../engine/notes/${name}.mjs`, import.meta.url)));
  } catch (error) {
    loadErrors.push(`engine/notes/${name}.mjs: ${error.message}`);
  }
}

function exported(name) {
  const value = api[name];
  if (typeof value !== 'function') {
    assert.fail(`engine/notes/ exports no function ${name}${loadErrors.length > 0 ? ` (${loadErrors.join('; ')})` : ''}`);
  }
  return value;
}

// ---------------------------------------------------------------------------------------------------------------
// Rules (the 6b defaults of the test fixture, with per-test overrides).

const RULE_PARAMETERS = JSON.parse(readFileSync(new URL('../fixtures/engine/rules-defaults.json', import.meta.url), 'utf8')).parameters;

function makeRules(overrides = {}) {
  const values = new Map(Object.entries(RULE_PARAMETERS).map(([key, record]) => [key, record.value]));
  for (const [key, value] of Object.entries(overrides)) {
    if (!values.has(key)) throw new Error(`test override names an unknown rules key: ${key}`);
    values.set(key, value);
  }
  return Object.freeze({
    version: 'test-defaults',
    hash: 'sha256:test-defaults',
    get(key) {
      if (!values.has(key)) throw new Error(`rules key not defined: ${key}`);
      return structuredClone(values.get(key));
    },
    meta(key) {
      if (!values.has(key)) throw new Error(`rules key not defined: ${key}`);
      const { value: _value, ...record } = RULE_PARAMETERS[key];
      return structuredClone(record);
    },
  });
}

const R = makeRules();
const HARD_CAP = 10000;

const mergeNote = (x) => exported('mergeNote')(x);
const noteWritten = (x, rules = R) => exported('noteWritten')(x, rules);
const userOwnedLabels = (last, current) => exported('userOwnedLabels')(last, current);
const normText = (s) => exported('normText')(s);
const argumentError = (error) => error instanceof TypeError || error instanceof RangeError;

const REFRESHABLE = ['DO', 'PROGRESS'];
const SAFETY_LABELS = ['STOP'];
const STOP = 'STOP: sharp, rising or lingering pain -> stop and swap.';

// ---------------------------------------------------------------------------------------------------------------
// Fixtures: the recorded routine states of test/fixtures/hevy/routine-states (synthetic, D-010).

function fixtureRoutine(state) {
  const raw = JSON.parse(readFileSync(new URL(`../fixtures/hevy/routine-states/${state}/routine.json`, import.meta.url), 'utf8'));
  return raw.response.body.routine;
}

function fixtureNote(state, title) {
  const exercise = fixtureRoutine(state).exercises.find((e) => e.title === title);
  assert.ok(exercise, `fixture ${state} has no exercise titled ${title}`);
  return exercise.notes;
}

function labelled(text) {
  const out = {};
  for (const line of text.split('\n')) {
    const label = line.slice(0, line.indexOf(':'));
    out[label] = line;
  }
  return out;
}

const join = (...lines) => lines.join('\n');

// The user's own text of a given length: whole lines of a diary sentence, then a shorter last line; no blank at either
// end, so normText keeps every character.
const DIARY = 'Slow tempo, clean bar path, no pain today.';
function userText(length) {
  const lines = [];
  let used = -1;
  while (used + 1 + DIARY.length <= length) {
    lines.push(DIARY);
    used += 1 + DIARY.length;
  }
  const rest = length - used - 1;
  if (rest > 0) lines.push('u'.repeat(rest));
  else if (rest === 0) lines[lines.length - 1] += 'u';
  return lines.join('\n');
}

// [SYN E11]: `last` is the Squat note of a-planner-written (250 characters).
const SQUAT_NOTE = fixtureNote('a-planner-written', 'Squat (Barbell)');
const LAST = Object.freeze(labelled(SQUAT_NOTE));
const NEW_DO = 'DO: 3 x 6-10, stop 2-3 reps before failure (easy week). Rest 3 min.';
const NEXT = Object.freeze({ ...LAST, DO: NEW_DO });
const GENERATED = join(NEW_DO, LAST.HOW, LAST.PROGRESS, LAST.SWAP);
const USER_DO = `${LAST.DO} Use the rack by the window.`;
const USER_HOW = 'HOW: Bar on the upper back. Brace hard. Sit between the hips, knees track over the toes.';
const KNEE_HOW = 'HOW: Box depth, slow descent. Bar on the upper back, brace before each rep. Sit between the hips, knees track over the toes.';
const LOST_MACHINE_SWAP = 'SWAP: Goblet Squat / Split Squat (Dumbbell)';

function merge(overrides) {
  return mergeNote({
    last: LAST,
    current: SQUAT_NOTE,
    next: NEXT,
    refreshable: REFRESHABLE,
    safetyLabels: SAFETY_LABELS,
    answers: {},
    ...overrides,
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Questions: 4.18's ids and option ids, [SYN 2.3.10]'s headers and labels, recommended first.

const NOTE_LINE = Object.freeze({ keepBoth: 'keep-mine-add-new', useNew: 'use-new', keepMine: 'keep-mine-only' });
const CLEARED = Object.freeze({ leave: 'leave-empty', restore: 'restore-note' });
const SAFETY = Object.freeze({ restore: 'restore-line', notNow: 'not-now' });
const HEADERS = Object.freeze({ 'note-line': 'Note line', 'note-cleared': 'Note', 'note-safety': 'Safety line' });
const NOTE_LINE_OPTIONS = [
  [NOTE_LINE.keepBoth, 'Keep mine + new'],
  [NOTE_LINE.useNew, 'Use new line'],
  [NOTE_LINE.keepMine, 'Keep mine only'],
];
const SAFETY_OPTIONS = [
  [SAFETY.restore, 'Restore line'],
  [SAFETY.notNow, 'Not now'],
];
const LEAVE_FIRST = [
  [CLEARED.leave, 'Leave it empty'],
  [CLEARED.restore, 'Restore note'],
];
const RESTORE_FIRST = [LEAVE_FIRST[1], LEAVE_FIRST[0]];

function questionsOf(result) {
  assert.ok(Array.isArray(result.questions), `questions must be an array, got ${JSON.stringify(result.questions)}`);
  return result.questions;
}

function onlyQuestion(result, id, options) {
  const questions = questionsOf(result);
  assert.equal(questions.length, 1, `expected exactly one question, got ${JSON.stringify(questions)}`);
  const q = questions[0];
  const kind = id.split(':')[0];
  assert.equal(q.id, id, 'the question id of 4.18');
  assert.equal(q.kind, kind);
  assert.equal(q.header, HEADERS[kind], 'the header of [SYN 2.3.10]');
  assert.ok(typeof q.text === 'string' && q.text.length > 0, 'a question text');
  assert.ok(Array.isArray(q.options), `options must be an array: ${JSON.stringify(q)}`);
  assert.deepEqual(q.options.map((o) => [o.id, o.label]), options, 'the options of [SYN 2.3.10], recommended first');
  assert.equal(q.recommended, options[0][0], 'the first option is the recommended one');
  return q;
}

function assertNoQuestions(result) {
  assert.deepEqual(questionsOf(result), [], `expected no question, got ${JSON.stringify(result.questions)}`);
}

function assertUnchanged(result, current) {
  assert.equal(result.status, 'unchanged');
  assertNoQuestions(result);
  if (result.note !== null && result.note !== undefined) assert.equal(result.note, current);
}

function labelSet(labels, what) {
  assert.ok(Array.isArray(labels), `${what} must be an array of labels, got ${JSON.stringify(labels)}`);
  return [...labels].sort();
}

const changes = (result) => ({ edited: labelSet(result.edited, 'edited'), deleted: labelSet(result.deleted, 'deleted') });

// ---------------------------------------------------------------------------------------------------------------

describe('engine/notes exports (DESIGN.md 4.18)', () => {
  test('mergeNote, noteWritten, userOwnedLabels and normText are exported functions', () => {
    for (const name of ['mergeNote', 'noteWritten', 'userOwnedLabels', 'normText']) {
      assert.equal(typeof api[name], 'function', `${name} missing${loadErrors.length > 0 ? `: ${loadErrors.join('; ')}` : ''}`);
    }
  });

  test('the fixture rules hold the 6b hard cap of 10,000 characters', () => {
    assert.equal(R.get('notes.hardCapChars'), HARD_CAP);
  });
});

describe('normText (DESIGN.md 4.18: NFC, LF, trailing blanks removed, trimmed, empty to null)', () => {
  test('null, undefined, the empty string and whitespace-only text are null', () => {
    assert.equal(normText(null), null);
    assert.equal(normText(undefined) ?? null, null);
    assert.equal(normText(''), null);
    assert.equal(normText('   \n  '), null);
    assert.equal(normText('\r\n\t \r\n'), null);
  });

  test('CRLF becomes LF and trailing blanks go from every line ([SYN E11e])', () => {
    const crlf = SQUAT_NOTE.split('\n').map((line) => `${line}  `).join('\r\n');
    assert.equal(normText(crlf), SQUAT_NOTE);
    assert.equal(normText('DO: x \t\r\nHOW: y   '), 'DO: x\nHOW: y');
  });

  test('the text is trimmed as a whole, while a later line keeps its leading spaces and inner blank lines stay', () => {
    assert.equal(normText('\n\n  DO: x\n\n'), 'DO: x');
    assert.equal(normText('DO: x\n  my own line'), 'DO: x\n  my own line');
    assert.equal(normText('DO: x\n\nmy own line'), 'DO: x\n\nmy own line');
  });

  test('NFC: a decomposed accent equals its composed form', () => {
    assert.equal(normText('Kniebeuge mit Gewichtsweste: Füße fest'), 'Kniebeuge mit Gewichtsweste: Füße fest');
    assert.equal(normText('café'), 'café');
  });

  test('is idempotent and leaves a canonical note as it is', () => {
    assert.equal(normText(SQUAT_NOTE), SQUAT_NOTE);
    const messy = ' \r\nDO: a  \r\nHOW: b\t\r\n\r\n';
    assert.equal(normText(normText(messy)), normText(messy));
  });
});

describe('mergeNote: [SYN E11] a to k (the Squat note of a-planner-written)', () => {
  test('the fixture note and the new generated note have the lengths E11 states (250 and 262)', () => {
    assert.equal(SQUAT_NOTE.length, 250);
    assert.equal(GENERATED.length, 262);
    assert.deepEqual(Object.keys(LAST), ['DO', 'HOW', 'PROGRESS', 'SWAP']);
  });

  test('a. a user line after our lines: refreshed to the new DO with the user line kept (279 characters)', () => {
    const result = merge({ current: `${SQUAT_NOTE}\nBelt from set 2.` });
    assert.equal(result.status, 'refreshed');
    assert.equal(result.note, join(NEW_DO, LAST.HOW, LAST.PROGRESS, LAST.SWAP, 'Belt from set 2.'));
    assert.equal(result.note.length, 279);
    assertNoQuestions(result);
  });

  test('b. a user-modified DO line while the plan changes DO asks note-line:DO, "Keep mine + new" first and recommended', () => {
    const current = join(USER_DO, LAST.HOW, LAST.PROGRESS, LAST.SWAP);
    const result = merge({ current });
    assert.equal(result.status, 'asked');
    assert.equal(result.note ?? null, null, 'nothing is written until the question is answered');
    onlyQuestion(result, 'note-line:DO', NOTE_LINE_OPTIONS);
  });

  test('b. answered "Keep mine + new": the user\'s DO, then the new DO, then HOW, PROGRESS, SWAP (346 characters)', () => {
    const current = join(USER_DO, LAST.HOW, LAST.PROGRESS, LAST.SWAP);
    const result = merge({ current, answers: { 'note-line:DO': NOTE_LINE.keepBoth } });
    assert.equal(result.status, 'refreshed');
    assert.equal(result.note, join(USER_DO, NEW_DO, LAST.HOW, LAST.PROGRESS, LAST.SWAP));
    assert.equal(result.note.length, 346);
    assertNoQuestions(result);
  });

  test('b. answered "Use new line": the new DO replaces the user\'s version (262 characters)', () => {
    const current = join(USER_DO, LAST.HOW, LAST.PROGRESS, LAST.SWAP);
    const result = merge({ current, answers: { 'note-line:DO': NOTE_LINE.useNew } });
    assert.equal(result.status, 'refreshed');
    assert.equal(result.note, GENERATED);
    assertNoQuestions(result);
  });

  test('b. answered "Keep mine only": the user\'s DO stays alone and nothing of ours is written (278 characters, unchanged)', () => {
    const current = join(USER_DO, LAST.HOW, LAST.PROGRESS, LAST.SWAP);
    const result = merge({ current, answers: { 'note-line:DO': NOTE_LINE.keepMine } });
    assert.equal(current.length, 278);
    assertUnchanged(result, current);
  });

  test('c. a rewritten HOW stays the user\'s, the new DO is written, and nothing is asked (251 characters)', () => {
    const current = join(LAST.DO, USER_HOW, LAST.PROGRESS, LAST.SWAP);
    const result = merge({ current });
    assert.equal(result.status, 'refreshed');
    assert.equal(result.note, join(NEW_DO, USER_HOW, LAST.PROGRESS, LAST.SWAP));
    assert.equal(result.note.length, 251);
    assertNoQuestions(result);
    assert.deepEqual(userOwnedLabels(LAST, current), ['HOW']);
    assert.equal(join(NEW_DO, LAST.PROGRESS, LAST.SWAP).length, 162, 'the budget counts only DO, PROGRESS and SWAP (162)');
  });

  test('d. only spaces and a newline: cleared, one note-cleared question, "Leave it empty" recommended (no safety line)', () => {
    const result = merge({ current: '   \n ' });
    assert.equal(result.status, 'cleared');
    assert.equal(result.note ?? null, null);
    onlyQuestion(result, 'note-cleared', LEAVE_FIRST);
  });

  test('d. a cleared note that held the STOP line recommends "Restore note"', () => {
    const result = merge({ last: { ...LAST, STOP }, next: { ...NEXT, STOP }, current: null });
    assert.equal(result.status, 'cleared');
    onlyQuestion(result, 'note-cleared', RESTORE_FIRST);
  });

  test('e. the same note with CRLF and two trailing spaces per line is ours: refreshed to the new note (262 characters)', () => {
    const current = SQUAT_NOTE.split('\n').map((line) => `${line}  `).join('\r\n');
    const result = merge({ current });
    assert.equal(result.status, 'refreshed');
    assert.equal(result.note, GENERATED);
    assertNoQuestions(result);
    assert.deepEqual(userOwnedLabels(LAST, current), []);
  });

  test('f. the run after b with the plan unchanged: user line, intact DO, HOW, PROGRESS, SWAP, nothing to write', () => {
    const last = { ...LAST, DO: NEW_DO };
    const current = join(USER_DO, NEW_DO, LAST.HOW, LAST.PROGRESS, LAST.SWAP);
    assertUnchanged(merge({ last, next: last, current }), current);
  });

  test('g. a deleted SWAP line is not re-added, not asked about and not counted (221 characters)', () => {
    const current = join(LAST.DO, LAST.HOW, LAST.PROGRESS);
    const result = merge({ current });
    assert.equal(result.status, 'refreshed');
    assert.equal(result.note, join(NEW_DO, LAST.HOW, LAST.PROGRESS));
    assert.equal(result.note.length, 221);
    assertNoQuestions(result);
    assert.deepEqual(userOwnedLabels(LAST, current), ['SWAP']);
  });

  test('h. a deleted safety line asks note-safety, "Restore line" first and no "Leave it out" (E11h\'s PAIN label)', () => {
    const pain = 'PAIN: sharp or worsening pain -> stop and use the swap.';
    const last = { ...LAST, PAIN: pain };
    const result = merge({ last, next: { ...NEXT, PAIN: pain }, safetyLabels: ['PAIN'], current: SQUAT_NOTE });
    assert.equal(result.status, 'asked');
    onlyQuestion(result, 'note-safety:PAIN', SAFETY_OPTIONS);
  });

  test('h. the same with the plan\'s STOP label: a deleted STOP line asks note-safety:STOP', () => {
    const result = merge({ last: { ...LAST, STOP }, next: { ...NEXT, STOP }, current: SQUAT_NOTE });
    assert.equal(result.status, 'asked');
    const q = onlyQuestion(result, 'note-safety:STOP', SAFETY_OPTIONS);
    assert.ok(!q.options.some((o) => o.label === 'Leave it out'), 'no "Leave it out" for the pain rule (D-016)');
  });

  test('i. after g, a trigger renders SWAP again (a named swap left the pool): not re-added, no question', () => {
    const last = { ...LAST, DO: NEW_DO };
    const current = join(NEW_DO, LAST.HOW, LAST.PROGRESS);
    const result = merge({
      last,
      current,
      next: { ...last, SWAP: LOST_MACHINE_SWAP },
      refreshable: [...REFRESHABLE, 'SWAP'],
    });
    assertUnchanged(result, current);
    assert.ok(!String(result.note ?? '').includes('SWAP:'), 'the deleted SWAP line is never re-added');
  });

  test('j. the run after i with nothing new: SWAP is still the user\'s, nothing is inserted, no question', () => {
    const last = { ...LAST, DO: NEW_DO, SWAP: LOST_MACHINE_SWAP };
    const current = join(NEW_DO, LAST.HOW, LAST.PROGRESS);
    assert.deepEqual(userOwnedLabels(last, current), ['SWAP']);
    assertUnchanged(merge({ last, next: last, current }), current);
  });

  test('k. after c, a changed caution set renders HOW again: the edited HOW raises note-line:HOW', () => {
    const last = { ...LAST, DO: NEW_DO };
    const current = join(NEW_DO, USER_HOW, LAST.PROGRESS, LAST.SWAP);
    const result = merge({ last, current, next: { ...last, HOW: KNEE_HOW }, refreshable: [...REFRESHABLE, 'HOW'] });
    assert.equal(result.status, 'asked');
    onlyQuestion(result, 'note-line:HOW', NOTE_LINE_OPTIONS);
  });

  test('k. answered "Keep mine only": the user\'s HOW stays alone; the next run with nothing new asks nothing and adds no HOW', () => {
    const last = { ...LAST, DO: NEW_DO };
    const current = join(NEW_DO, USER_HOW, LAST.PROGRESS, LAST.SWAP);
    const next = { ...last, HOW: KNEE_HOW };
    const refreshable = [...REFRESHABLE, 'HOW'];
    const answered = merge({ last, current, next, refreshable, answers: { 'note-line:HOW': NOTE_LINE.keepMine } });
    assertUnchanged(answered, current);

    // The commit stores the render (10.5): lastGenerated.HOW is KNEE_HOW although Hevy's note lacks it.
    const stored = next;
    assert.deepEqual(userOwnedLabels(stored, current), ['HOW']);
    const nextRun = merge({ last: stored, current, next: stored });
    assertUnchanged(nextRun, current);
    assert.ok(!String(nextRun.note ?? current).includes(KNEE_HOW));
  });

  test('k. answered "Keep mine + new": the user\'s HOW, then our new HOW', () => {
    const last = { ...LAST, DO: NEW_DO };
    const current = join(NEW_DO, USER_HOW, LAST.PROGRESS, LAST.SWAP);
    const next = { ...last, HOW: KNEE_HOW };
    const result = merge({ last, current, next, refreshable: [...REFRESHABLE, 'HOW'], answers: { 'note-line:HOW': NOTE_LINE.keepBoth } });
    assert.equal(result.status, 'refreshed');
    assert.equal(result.note, join(NEW_DO, USER_HOW, KNEE_HOW, LAST.PROGRESS, LAST.SWAP));
    assertNoQuestions(result);
  });
});

describe('mergeNote: the answered note-cleared and note-safety questions (reconciliation-and-sync.md 2.3.8, 2.3.10; DESIGN.md 4.18, 10.2, 10.5)', () => {
  const CLEARED_NOTE = '   \n ';

  test('E11d answered "Restore note": every line of next is written, the new generated note (262 characters)', () => {
    const result = merge({ current: CLEARED_NOTE, answers: { 'note-cleared': CLEARED.restore } });
    assert.equal(result.status, 'refreshed');
    assert.equal(result.note, GENERATED);
    assert.equal(result.note.length, 262);
    assertNoQuestions(result);
  });

  test('"Restore note" on a cleared note that held the STOP line writes it back as well, last (318 characters)', () => {
    const result = merge({ last: { ...LAST, STOP }, next: { ...NEXT, STOP }, current: null, answers: { 'note-cleared': CLEARED.restore } });
    assert.equal(result.status, 'refreshed');
    assert.equal(result.note, join(NEW_DO, LAST.HOW, LAST.PROGRESS, LAST.SWAP, STOP));
    assert.equal(result.note.length, 318);
    assertNoQuestions(result);
  });

  test('E11d answered "Leave it empty": the note stays empty, nothing is written and nothing is asked again', () => {
    const result = merge({ current: CLEARED_NOTE, answers: { 'note-cleared': CLEARED.leave } });
    assert.equal(result.status, 'cleared');
    assert.equal(result.note ?? null, null, 'no note to write');
    assertNoQuestions(result);
  });

  test('every managed note of the routine cleared at once (routineCleared): "Restore note" is recommended and first, with no safety line', () => {
    const result = merge({ current: CLEARED_NOTE, routineCleared: true });
    assert.equal(result.status, 'cleared');
    onlyQuestion(result, 'note-cleared', RESTORE_FIRST);
  });

  test('a deleted STOP line answered "Restore line": STOP goes back after our last generated line, before the user\'s line, and DO is refreshed (335 characters)', () => {
    const current = join(SQUAT_NOTE, 'Belt from set 2.');
    const result = merge({ last: { ...LAST, STOP }, next: { ...NEXT, STOP }, current, answers: { 'note-safety:STOP': SAFETY.restore } });
    assert.equal(result.status, 'refreshed');
    assert.equal(result.note, join(NEW_DO, LAST.HOW, LAST.PROGRESS, LAST.SWAP, STOP, 'Belt from set 2.'));
    assert.equal(result.note.length, 335);
    assertNoQuestions(result);
  });

  test('a deleted STOP line answered "Not now": status asked with no question, so nothing of the routine is written this run; the next run asks again', () => {
    const last = { ...LAST, STOP };
    const next = { ...NEXT, STOP };
    const current = join(SQUAT_NOTE, 'Belt from set 2.');
    const result = merge({ last, next, current, answers: { 'note-safety:STOP': SAFETY.notNow } });
    assert.equal(result.status, 'asked', 'the routine waits: nothing of it is written (2.3.10)');
    assert.equal(result.note ?? null, null, 'no note to write, neither the STOP line nor the new DO');
    assertNoQuestions(result);

    const nextRun = merge({ last, next, current });
    assert.equal(nextRun.status, 'asked');
    onlyQuestion(nextRun, 'note-safety:STOP', SAFETY_OPTIONS);
  });
});

describe('mergeNote: further cases of [SYN] test list item 7 and DESIGN.md 10.5', () => {
  test('[SYN E2] Lat Pulldown: intact lines and one user line; the new DO drops the first-session clause (239 characters)', () => {
    const lastText = fixtureNote('a-planner-written', 'Lat Pulldown (Cable)');
    const current = fixtureNote('c-after-app-edit', 'Lat Pulldown (Cable)');
    const last = labelled(lastText);
    const next = { ...last, DO: 'DO: 3 x 10-15, stop 1-2 reps before failure. Rest 2 min.' };
    const result = mergeNote({ last, current, next, refreshable: REFRESHABLE, safetyLabels: SAFETY_LABELS, answers: {} });
    const expected = join(next.DO, last.HOW, last.PROGRESS, last.SWAP, 'Use the V handle, not the wide bar.');
    assert.equal(result.status, 'refreshed');
    assert.equal(result.note, expected);
    assert.equal(result.note.length, 239);
    assertNoQuestions(result);
    assert.deepEqual(userOwnedLabels(last, current), []);
  });

  test('an intact line the user moved is still ours: refreshed in its new place, the user line stays first', () => {
    const current = join('Belt from set 2.', LAST.PROGRESS, LAST.DO, LAST.HOW, LAST.SWAP);
    const result = merge({ current });
    assert.equal(result.status, 'refreshed');
    assert.equal(result.note, join('Belt from set 2.', LAST.PROGRESS, NEW_DO, LAST.HOW, LAST.SWAP));
    assertNoQuestions(result);
  });

  test('a deleted DO line is not re-added, in this run or two runs later', () => {
    const current = join(LAST.HOW, LAST.PROGRESS, LAST.SWAP);
    const first = merge({ current });
    assert.ok(!String(first.note ?? current).includes('DO:'), 'not re-added in the first run');
    assertNoQuestions(first);

    const stored = { ...NEXT };
    const nextDo = 'DO: 3 x 6-10, stop 1-2 reps before failure. Rest 3 min. Lighter this week.';
    const second = merge({ last: stored, current, next: { ...stored, DO: nextDo } });
    assert.ok(!String(second.note ?? current).includes('DO:'), 'not re-added two runs later');
    assertNoQuestions(second);
  });

  test('every generated line deleted while the user\'s own text remains: not cleared, nothing re-added, nothing asked', () => {
    const current = 'Seat at notch 4, slow tempo.';
    const result = merge({ current });
    assertUnchanged(result, current);
    assert.deepEqual(userOwnedLabels(LAST, current), ['HOW', 'SWAP']);
  });

  test('the first exact copy of a line is ours; a second identical copy is a user line and stays as it is', () => {
    const current = join(LAST.DO, LAST.HOW, LAST.PROGRESS, LAST.SWAP, LAST.DO);
    const result = merge({ current });
    assert.equal(result.note, join(NEW_DO, LAST.HOW, LAST.PROGRESS, LAST.SWAP, LAST.DO));
    assertNoQuestions(result);
  });

  test('a label new in this version goes after our last generated line, before a user line that follows it', () => {
    const current = join(LAST.DO, LAST.HOW, LAST.PROGRESS, LAST.SWAP, 'Belt from set 2.');
    const result = merge({ next: { ...LAST, STOP }, current });
    assert.equal(result.status, 'refreshed');
    assert.equal(result.note, join(LAST.DO, LAST.HOW, LAST.PROGRESS, LAST.SWAP, STOP, 'Belt from set 2.'));
    assertNoQuestions(result);
  });

  test('a label new in this run whose exact line is already in Hevy\'s note (an apply whose commit did not store it) is ours where it stands and is not inserted again', () => {
    const current = join(STOP, SQUAT_NOTE, 'Belt from set 2.');
    const result = merge({ next: { ...NEXT, STOP }, current });
    assert.equal(result.status, 'refreshed');
    assert.equal(result.note, join(STOP, NEW_DO, LAST.HOW, LAST.PROGRESS, LAST.SWAP, 'Belt from set 2.'));
    assert.equal(result.note.split('\n').filter((line) => line === STOP).length, 1, 'one STOP line, never doubled');
    assertNoQuestions(result);
    assert.deepEqual(changes(result), { edited: [], deleted: [] });
  });

  test('a HOW line that a 10.6 trigger renders again replaces our intact HOW without a question (10.6)', () => {
    const result = merge({ next: { ...NEXT, HOW: KNEE_HOW }, refreshable: [...REFRESHABLE, 'HOW'] });
    assert.equal(result.status, 'refreshed');
    assert.equal(result.note, join(NEW_DO, KNEE_HOW, LAST.PROGRESS, LAST.SWAP));
    assertNoQuestions(result);
  });

  test('HOW and SWAP that no trigger renders again keep the line last written (R-08-028)', () => {
    const result = merge({ next: { ...NEXT, HOW: KNEE_HOW, SWAP: LOST_MACHINE_SWAP } });
    assert.equal(result.status, 'refreshed');
    assert.equal(result.note, GENERATED);
    assertNoQuestions(result);
  });

  test('an added exercise whose note holds the user\'s own text: the generated lines are appended after it', () => {
    const own = 'Use the blue band for the first set.';
    const result = mergeNote({ last: {}, current: own, next: NEXT, refreshable: Object.keys(NEXT), safetyLabels: SAFETY_LABELS, answers: {} });
    assert.equal(result.status, 'refreshed');
    assert.equal(result.note, join(own, GENERATED));
    assertNoQuestions(result);
  });

  test('an added exercise with an empty note gets the generated note', () => {
    const result = mergeNote({ last: {}, current: null, next: NEXT, refreshable: Object.keys(NEXT), safetyLabels: SAFETY_LABELS, answers: {} });
    assert.equal(result.status, 'refreshed');
    assert.equal(result.note, GENERATED);
    assertNoQuestions(result);
  });

  test('a swapped-in exercise: our carried-over plan note of the replaced exercise is replaced line for line', () => {
    const benchLast = labelled(fixtureNote('a-planner-written', 'Bench Press (Barbell)'));
    const incline = {
      DO: 'DO: 3 x 8-12, stop 1-2 reps before failure. Rest 2 min.',
      HOW: 'HOW: Bench at 30-45 degrees, blades back. Lower toward the upper chest. Press up and together.',
      PROGRESS: 'PROGRESS: all sets at 12 -> add 2 kg per dumbbell, restart at 8.',
      SWAP: 'SWAP: Incline Bench Press (Barbell) / Chest Press (Machine)',
    };
    const current = fixtureNote('a-planner-written', 'Bench Press (Barbell)');
    const result = mergeNote({ last: benchLast, current, next: incline, refreshable: Object.keys(incline), safetyLabels: SAFETY_LABELS, answers: {} });
    assert.equal(result.status, 'refreshed');
    assert.equal(result.note, join(incline.DO, incline.HOW, incline.PROGRESS, incline.SWAP));
    assertNoQuestions(result);
  });

  test('the STOP line moving after a reorder: our intact copy leaves the old note, the new note gets it after SWAP', () => {
    const old = mergeNote({ last: { ...LAST, STOP }, current: join(SQUAT_NOTE, STOP), next: { ...LAST }, refreshable: REFRESHABLE, safetyLabels: SAFETY_LABELS, answers: {} });
    assert.equal(old.status, 'refreshed');
    assert.equal(old.note, SQUAT_NOTE);
    assertNoQuestions(old);

    const benchText = fixtureNote('a-planner-written', 'Bench Press (Barbell)');
    const benchLast = labelled(benchText);
    const moved = mergeNote({ last: benchLast, current: benchText, next: { ...benchLast, STOP }, refreshable: REFRESHABLE, safetyLabels: SAFETY_LABELS, answers: {} });
    assert.equal(moved.status, 'refreshed');
    assert.equal(moved.note, join(benchText, STOP));
    assertNoQuestions(moved);
  });

  test('a STOP line the user edited stays in the old note as their line when the STOP place moves', () => {
    const userStop = 'STOP: sharp pain -> stop, then the leg press.';
    const current = join(SQUAT_NOTE, userStop);
    const result = mergeNote({ last: { ...LAST, STOP }, current, next: { ...LAST }, refreshable: REFRESHABLE, safetyLabels: SAFETY_LABELS, answers: {} });
    assert.ok(['unchanged', 'refreshed'].includes(result.status), `status ${result.status}`);
    assert.equal(result.note ?? normText(current), current);
    assertNoQuestions(result);
  });

  test('every note of a routine cleared and left empty: STOP appended to the first user-mode note, its text byte-identical', () => {
    const own = 'Slow tempo today.\nSeat at notch 4.';
    const result = mergeNote({ last: {}, current: own, next: { STOP }, refreshable: [], safetyLabels: SAFETY_LABELS, answers: {} });
    assert.equal(result.status, 'refreshed');
    assert.equal(result.note, `${own}\n${STOP}`);
    assert.ok(result.note.startsWith(own));

    const empty = mergeNote({ last: {}, current: null, next: { STOP }, refreshable: [], safetyLabels: SAFETY_LABELS, answers: {} });
    assert.equal(empty.note, STOP);
  });

  test('a pasted routine note: lines equal to a pushed line are ours and refreshed, the others are kept in place (10.3)', () => {
    const pushed = {
      R1: 'Full Body 3x v2.',
      R2: 'Warm-up: 5 min easy, then 2 light ramp sets before the first lift of each half.',
      R3: 'Missed a day? Just do the next session.',
      R4: 'Pain: mild and steady is OK; sharp, rising or lingering means stop and swap.',
      R5: 'General guidance, not medical advice.',
    };
    const next = { ...pushed, R1: 'Full Body 3x v3.' };
    const pasted = join(pushed.R1, pushed.R2, 'Gym closes at 9 on Fridays.', pushed.R3, pushed.R4, pushed.R5, 'Bring the lifting belt.');
    const result = mergeNote({ last: pushed, current: pasted, next, refreshable: Object.keys(pushed), safetyLabels: [], answers: {} });
    assert.equal(result.status, 'refreshed');
    assert.equal(result.note, join(next.R1, pushed.R2, 'Gym closes at 9 on Fridays.', pushed.R3, pushed.R4, pushed.R5, 'Bring the lifting belt.'));
    assertNoQuestions(result);
  });

  test('nothing new: a current note equal to last and next is unchanged', () => {
    assertUnchanged(merge({ next: LAST }), SQUAT_NOTE);
  });

  test('mergeNote reads its arguments only and never changes them', () => {
    const last = structuredClone(LAST);
    const next = structuredClone(NEXT);
    const answers = {};
    const refreshable = [...REFRESHABLE];
    mergeNote({ last, current: `${SQUAT_NOTE}\nBelt from set 2.`, next, refreshable, safetyLabels: [...SAFETY_LABELS], answers });
    assert.deepEqual(last, LAST);
    assert.deepEqual(next, NEXT);
    assert.deepEqual(answers, {});
    assert.deepEqual(refreshable, REFRESHABLE);
  });

  test('is deterministic: the same input gives the same result', () => {
    const input = { current: join(USER_DO, LAST.HOW, LAST.PROGRESS, LAST.SWAP, 'Belt from set 2.') };
    assert.deepEqual(merge(input), merge(input));
  });
});

describe('mergeNote: labels read from the stored lines (DESIGN.md 10.5: a translated label is the stored line\'s prefix up to its first ":", for the note and safety labels only)', () => {
  const GERMAN = Object.freeze({
    DO: 'TUN: 3 x 6-10, 1-2 Wdh. vor dem Versagen aufhören. Pause 3 min.',
    HOW: 'WIE: Stange auf dem oberen Rücken, vor jeder Wdh. anspannen. Zwischen die Hüften setzen, Knie über den Zehen.',
    PROGRESS: 'FORTSCHRITT: alle Sätze bei 10 -> 2,5 kg mehr, wieder bei 6 beginnen.',
    SWAP: 'TAUSCH: Leg Press (Machine) / Goblet Squat',
  });
  const USER_WIE = 'WIE: Stange tief, Knie raus.';
  const german = (overrides) => mergeNote({ last: GERMAN, current: join(GERMAN.DO, USER_WIE, GERMAN.PROGRESS, GERMAN.SWAP), next: GERMAN, refreshable: REFRESHABLE, safetyLabels: SAFETY_LABELS, answers: {}, ...overrides });

  test('a German HOW the user rewrote under the stored label "WIE:" is their edit of HOW: kept in place, reported as edited (not deleted), nothing asked', () => {
    const current = join(GERMAN.DO, USER_WIE, GERMAN.PROGRESS, GERMAN.SWAP);
    const result = german({});
    assertUnchanged(result, current);
    assert.deepEqual(changes(result), { edited: ['HOW'], deleted: [] });
    assert.deepEqual(userOwnedLabels(GERMAN, current), ['HOW']);
  });

  test('when a 10.6 trigger renders that HOW again, the German edit raises note-line:HOW', () => {
    const newHow = 'WIE: Kastentiefe, langsam ab. Stange auf dem oberen Rücken, vor jeder Wdh. anspannen.';
    const result = german({ next: { ...GERMAN, HOW: newHow }, refreshable: [...REFRESHABLE, 'HOW'] });
    assert.equal(result.status, 'asked');
    onlyQuestion(result, 'note-line:HOW', NOTE_LINE_OPTIONS);
    assert.deepEqual(changes(result), { edited: ['HOW'], deleted: [] });
  });

  test('a pasted routine note: the user\'s own version of a routine line that starts like it ("Warm-up:") is a user line, never an edited one, so nothing is asked', () => {
    const pushed = {
      R1: 'Full Body 3x v2.',
      R2: 'Warm-up: 5 min easy, then 2 light ramp sets before the first lift of each half.',
      R3: 'Missed a day? Just do the next session.',
      R4: 'Pain: mild and steady is OK; sharp, rising or lingering means stop and swap.',
      R5: 'General guidance, not medical advice.',
    };
    const next = { ...pushed, R1: 'Full Body 3x v3.', R2: 'Warm-up: 5 min easy; ramp sets are in the routine.' };
    const own = 'Warm-up: 10 min on the bike first.';
    const pasted = join(pushed.R1, own, pushed.R3, pushed.R4, pushed.R5);
    const result = mergeNote({ last: pushed, current: pasted, next, refreshable: Object.keys(pushed), safetyLabels: [], answers: {} });
    assertNoQuestions(result);
    assert.equal(result.status, 'refreshed');
    assert.equal(result.note, join(next.R1, own, pushed.R3, pushed.R4, pushed.R5), 'the user\'s line stays in place; our deleted line is not re-added');
    assert.deepEqual(labelSet(result.edited, 'edited'), [], 'a routine-note line is never an edited line');
  });
});

describe('mergeNote reports how the user changed our lines ([SYN 2.3.8] "others: reported only", E11g, E11i; R-08-031)', () => {
  test('E11g: the deleted SWAP line is reported as deleted, nothing as edited', () => {
    const result = merge({ current: join(LAST.DO, LAST.HOW, LAST.PROGRESS) });
    assert.equal(result.status, 'refreshed');
    assert.deepEqual(changes(result), { edited: [], deleted: ['SWAP'] });
  });

  test('E11i: the SWAP line a trigger rendered again is not re-added, only reported as deleted, with no question', () => {
    const last = { ...LAST, DO: NEW_DO };
    const current = join(NEW_DO, LAST.HOW, LAST.PROGRESS);
    const result = merge({ last, current, next: { ...last, SWAP: LOST_MACHINE_SWAP }, refreshable: [...REFRESHABLE, 'SWAP'] });
    assertUnchanged(result, current);
    assert.deepEqual(changes(result), { edited: [], deleted: ['SWAP'] });
  });

  test('E11c: the rewritten HOW is reported as edited, nothing as deleted', () => {
    const result = merge({ current: join(LAST.DO, USER_HOW, LAST.PROGRESS, LAST.SWAP) });
    assert.equal(result.status, 'refreshed');
    assert.deepEqual(changes(result), { edited: ['HOW'], deleted: [] });
  });

  test('E11b: the user-modified DO is reported as edited while note-line:DO is open and after "Keep mine + new"', () => {
    const current = join(USER_DO, LAST.HOW, LAST.PROGRESS, LAST.SWAP);
    const asked = merge({ current });
    assert.equal(asked.status, 'asked');
    assert.deepEqual(changes(asked), { edited: ['DO'], deleted: [] });
    const answered = merge({ current, answers: { 'note-line:DO': NOTE_LINE.keepBoth } });
    assert.equal(answered.status, 'refreshed');
    assert.deepEqual(changes(answered), { edited: ['DO'], deleted: [] });
  });

  test('intact lines report nothing: E11a\'s added user line, E11e\'s CRLF and trailing blanks, an intact line the user moved', () => {
    const variants = [
      `${SQUAT_NOTE}\nBelt from set 2.`,
      SQUAT_NOTE.split('\n').map((line) => `${line}  `).join('\r\n'),
      join('Belt from set 2.', LAST.PROGRESS, LAST.DO, LAST.HOW, LAST.SWAP),
    ];
    for (const current of variants) {
      assert.deepEqual(changes(merge({ current })), { edited: [], deleted: [] }, JSON.stringify(current));
    }
  });

  test('E11d: a cleared note reports nothing; note-cleared covers it', () => {
    const result = merge({ current: '   \n ' });
    assert.equal(result.status, 'cleared');
    assert.deepEqual(changes(result), { edited: [], deleted: [] });
  });

  test('a deleted STOP line is asked about (note-safety:STOP) and reported as deleted', () => {
    const result = merge({ last: { ...LAST, STOP }, next: { ...NEXT, STOP } });
    assert.equal(result.status, 'asked');
    onlyQuestion(result, 'note-safety:STOP', SAFETY_OPTIONS);
    assert.deepEqual(changes(result), { edited: [], deleted: ['STOP'] });
  });

  test('every generated line deleted while the user\'s own text remains: all four labels are reported as deleted', () => {
    const result = merge({ current: 'Seat at notch 4, slow tempo.' });
    assertUnchanged(result, 'Seat at notch 4, slow tempo.');
    assert.deepEqual(changes(result), { edited: [], deleted: ['DO', 'HOW', 'PROGRESS', 'SWAP'] });
  });
});

describe('mergeNote: a new wording or language of our intact STOP line (DESIGN.md 10.1, 10.4, 10.5, 10.6; D-016)', () => {
  const NEW_STOP = 'STOP: sharp, rising or lingering pain -> stop, then use a swap.';
  const GERMAN = Object.freeze({
    DO: 'TUN: 3 x 6-10, 1-2 Wdh. vor dem Versagen aufhören. Pause 3 min.',
    HOW: 'WIE: Stange auf dem oberen Rücken, vor jeder Wdh. anspannen. Zwischen die Hüften setzen, Knie über den Zehen.',
    PROGRESS: 'FORTSCHRITT: alle Sätze bei 10 -> 2,5 kg mehr, wieder bei 6 beginnen.',
    SWAP: 'TAUSCH: Leg Press (Machine) / Goblet Squat',
    STOP: 'STOPP: stechender, zunehmender oder anhaltender Schmerz -> stoppen und tauschen.',
  });

  test('a new STOP wording replaces our intact STOP line; the next run asks nothing; a later move of the STOP place leaves no STOP line', () => {
    const last = { ...LAST, STOP };
    const current = join(SQUAT_NOTE, STOP, 'Belt from set 2.');
    const next = { ...NEXT, STOP: NEW_STOP };
    const first = merge({ last, current, next });
    assert.equal(first.status, 'refreshed');
    assert.equal(first.note, join(NEW_DO, LAST.HOW, LAST.PROGRESS, LAST.SWAP, NEW_STOP, 'Belt from set 2.'));
    assertNoQuestions(first);

    // The commit stores this run's lines (10.5) and Hevy holds the note just written.
    const second = merge({ last: next, current: first.note, next });
    assertUnchanged(second, first.note);

    const moved = merge({ last: next, current: first.note, next: { ...NEXT } });
    assert.equal(moved.status, 'refreshed');
    assert.equal(moved.note, join(NEW_DO, LAST.HOW, LAST.PROGRESS, LAST.SWAP, 'Belt from set 2.'));
    assert.ok(!moved.note.includes('STOP:'), 'no pain-rule line is left behind in the old note');
    assertNoQuestions(moved);
  });

  test('a language change (REFRESH_NOTES implied): the German lines, STOP included, replace our intact English ones; the next run asks no note-safety:STOP', () => {
    const last = { ...LAST, STOP };
    const current = join(SQUAT_NOTE, STOP, 'Belt from set 2.');
    const first = merge({ last, current, next: GERMAN, refreshable: [...REFRESHABLE, 'HOW', 'SWAP'] });
    assert.equal(first.status, 'refreshed');
    assert.equal(first.note, join(GERMAN.DO, GERMAN.HOW, GERMAN.PROGRESS, GERMAN.SWAP, GERMAN.STOP, 'Belt from set 2.'));
    assert.ok(!first.note.includes(STOP), 'the English pain rule is not left beside the German one');
    assertNoQuestions(first);

    const second = merge({ last: GERMAN, current: first.note, next: GERMAN });
    assertUnchanged(second, first.note);
  });
});

describe('noteWritten: the merge\'s measure of one managed note against notes.hardCapChars (DESIGN.md 4.18, 10.1, 10.2; [SYN 2.3.8], test list item 7)', () => {
  // This run's PROGRESS line grows by 60 characters; DO, HOW and SWAP stay, so the skipped refresh hides no safety
  // change (10.2, NOTE_AT_CAP).
  const PROGRESS_GROWN = `${LAST.PROGRESS} Keep the load until every set reaches 10 reps in good form.`;
  const WITHOUT = Object.freeze({ ...LAST, PROGRESS: PROGRESS_GROWN });
  const WITH = Object.freeze({ ...WITHOUT, STOP });
  const CAPPED_WITH_STOP = join(SQUAT_NOTE, STOP, userText(9643));
  const CAPPED_WITHOUT_STOP = join(SQUAT_NOTE, userText(9699));
  const measure = (overrides, rules = R) =>
    noteWritten({ last: LAST, current: SQUAT_NOTE, next: { without: WITHOUT, with: WITH }, stop: STOP, refreshable: REFRESHABLE, safetyLabels: SAFETY_LABELS, answers: {}, ...overrides }, rules);

  test('the fixtures: PROGRESS grows by 60 characters; both Hevy notes are 9,950 characters, the user-mode note 9,990', () => {
    assert.equal(PROGRESS_GROWN.length - LAST.PROGRESS.length, 60);
    assert.equal(CAPPED_WITH_STOP.length, 9950);
    assert.equal(CAPPED_WITHOUT_STOP.length, 9950);
    assert.equal(normText(CAPPED_WITH_STOP), CAPPED_WITH_STOP);
    assert.equal(userText(9990).length, 9990);
  });

  test('a 9,950-character note carrying our intact STOP line: 10,010 with the line kept, so capped; hasStop; withStop 9,950, the note as Hevy holds it', () => {
    assert.deepEqual(measure({ last: { ...LAST, STOP }, current: CAPPED_WITH_STOP }), { capped: true, hasStop: true, withStop: 9950 });
  });

  test('the same note without our STOP line: capped (10,010), and withStop 10,066 with the line added, over the cap, so it never qualifies', () => {
    assert.deepEqual(measure({ current: CAPPED_WITHOUT_STOP }), { capped: true, hasStop: false, withStop: 10066 });
  });

  test('the cap is the rules file\'s notes.hardCapChars: under a cap of 10,010 the note with our STOP line is not capped and measures 10,010 with it; under 10,009 it is', () => {
    const x = { last: { ...LAST, STOP }, current: CAPPED_WITH_STOP };
    assert.deepEqual(measure(x, makeRules({ 'notes.hardCapChars': 10010 })), { capped: false, hasStop: true, withStop: 10010 });
    assert.deepEqual(measure(x, makeRules({ 'notes.hardCapChars': 10009 })), { capped: true, hasStop: true, withStop: 9950 });
  });

  test('a user-mode note of 9,990 characters (next null): its text alone is within the cap, and 10,046 with the STOP line appended after it, over the cap', () => {
    assert.deepEqual(measure({ last: {}, current: userText(9990), next: null }), { capped: false, hasStop: false, withStop: 10046 });
  });

  test('a user-mode note that already carries our intact STOP line after the user\'s text: hasStop, measured with the line where it is', () => {
    const own = join('Slow tempo today.', 'Seat at notch 4.', STOP);
    assert.deepEqual(measure({ last: { STOP }, current: own, next: null }), { capped: false, hasStop: true, withStop: own.length });
  });

  test('a cleared note measures as the merge writes it, every line restored: 318 with the STOP line, not capped, and no STOP line in Hevy', () => {
    for (const current of ['   \n ', null]) {
      const result = measure({ last: { ...LAST, STOP }, current, next: { without: NEXT, with: { ...NEXT, STOP } } });
      assert.deepEqual(result, { capped: false, hasStop: false, withStop: 318 }, JSON.stringify(current));
    }
  });

  test('a short note: 318 with the STOP line added after SWAP; with our intact copy already there, 318 with it where it is', () => {
    const next = { without: NEXT, with: { ...NEXT, STOP } };
    assert.deepEqual(measure({ next }), { capped: false, hasStop: false, withStop: 318 });
    assert.deepEqual(measure({ last: { ...LAST, STOP }, current: join(SQUAT_NOTE, STOP), next }), { capped: false, hasStop: true, withStop: 318 });
  });

  test('a STOP line the user edited is not our intact copy (hasStop false)', () => {
    const userStop = 'STOP: sharp pain -> stop, then the leg press.';
    const result = measure({ last: { ...LAST, STOP }, current: join(SQUAT_NOTE, userStop), next: { without: NEXT, with: { ...NEXT, STOP } } });
    assert.equal(result.hasStop, false);
    assert.equal(result.capped, false);
  });

  test('an open note-line question counts its longer outcome, "Keep mine + new" (10.2: every line the merge may write counts, so the measure is never below what is sent): [SYN E11b]\'s edited DO in a note of 9,990 measures 10,058, capped, and 10,114 with the STOP line', () => {
    const current = join(USER_DO, LAST.HOW, LAST.PROGRESS, LAST.SWAP, userText(9711));
    assert.equal(current.length, 9990);
    const asked = { last: LAST, current, next: NEXT, refreshable: REFRESHABLE, safetyLabels: SAFETY_LABELS, answers: {} };
    onlyQuestion(mergeNote(asked), 'note-line:DO', NOTE_LINE_OPTIONS);
    const keepBoth = mergeNote({ ...asked, answers: { 'note-line:DO': NOTE_LINE.keepBoth } });
    assert.equal(keepBoth.note, join(USER_DO, NEW_DO, LAST.HOW, LAST.PROGRESS, LAST.SWAP, userText(9711)));
    assert.equal(keepBoth.note.length, 10058);

    const x = { current, next: { without: NEXT, with: { ...NEXT, STOP } } };
    const open = measure(x);
    assert.deepEqual(open, { capped: true, hasStop: false, withStop: 10114 });
    assert.deepEqual(measure({ ...x, answers: { 'note-line:DO': NOTE_LINE.keepBoth } }), open);
    assert.deepEqual(measure({ ...x, answers: { 'note-line:DO': NOTE_LINE.useNew } }), { capped: false, hasStop: false, withStop: 10030 });
    assert.deepEqual(measure({ ...x, answers: { 'note-line:DO': NOTE_LINE.keepMine } }), { capped: false, hasStop: false, withStop: 10046 });
  });

  test('an open note-safety question counts its longer outcome, "Restore line": [SYN E11h]\'s PAIN line, a safety label, deleted from a note of 9,950 measures 10,006, capped, and 10,062 with the STOP line', () => {
    // withStop counts this run's STOP line whether or not the merge restores it, so the 6b default safety label (STOP
    // alone) cannot show the outcome; another label of notes.safetyLabels does.
    const pain = 'PAIN: sharp or worsening pain -> stop and use the swap.';
    const last = { ...LAST, PAIN: pain };
    const safetyLabels = [...SAFETY_LABELS, 'PAIN'];
    const asked = { last, current: CAPPED_WITHOUT_STOP, next: last, refreshable: REFRESHABLE, safetyLabels, answers: {} };
    onlyQuestion(mergeNote(asked), 'note-safety:PAIN', SAFETY_OPTIONS);
    const restored = mergeNote({ ...asked, answers: { 'note-safety:PAIN': SAFETY.restore } });
    assert.equal(restored.note, join(SQUAT_NOTE, pain, userText(9699)));
    assert.equal(restored.note.length, 10006);

    const x = { last, current: CAPPED_WITHOUT_STOP, next: { without: last, with: { ...last, STOP } }, safetyLabels };
    const open = measure(x);
    assert.deepEqual(open, { capped: true, hasStop: false, withStop: 10062 });
    assert.deepEqual(measure({ ...x, answers: { 'note-safety:PAIN': SAFETY.restore } }), open);
  });

  test('mergeNote applies no length cap: the merge of the capped note is the whole 10,010 characters; only noteWritten measures it against the cap', () => {
    const result = mergeNote({ last: { ...LAST, STOP }, current: CAPPED_WITH_STOP, next: WITH, refreshable: REFRESHABLE, safetyLabels: SAFETY_LABELS, answers: {} });
    assert.equal(result.status, 'refreshed');
    assert.equal(result.note, join(LAST.DO, LAST.HOW, PROGRESS_GROWN, LAST.SWAP, STOP, userText(9643)));
    assert.equal(result.note.length, 10010);
    assert.ok(result.note.length > HARD_CAP);
  });

  test('reads its arguments only and is deterministic', () => {
    const x = { last: { ...LAST, STOP }, current: CAPPED_WITH_STOP, next: { without: { ...WITHOUT }, with: { ...WITH } }, stop: STOP, refreshable: [...REFRESHABLE], safetyLabels: [...SAFETY_LABELS], answers: {} };
    const before = structuredClone(x);
    assert.deepEqual(noteWritten(x), noteWritten(x));
    assert.deepEqual(x, before);
  });
});

describe('userOwnedLabels (DESIGN.md 4.18, 10.2, 10.5)', () => {
  test('[SYN E11c] a rewritten HOW is the user\'s', () => {
    assert.deepEqual(userOwnedLabels(LAST, join(LAST.DO, USER_HOW, LAST.PROGRESS, LAST.SWAP)), ['HOW']);
  });

  test('[SYN E11g] a deleted SWAP is the user\'s', () => {
    assert.deepEqual(userOwnedLabels(LAST, join(LAST.DO, LAST.HOW, LAST.PROGRESS)), ['SWAP']);
  });

  test('an intact line the user moved is still ours: nothing is the user\'s', () => {
    assert.deepEqual(userOwnedLabels(LAST, join(LAST.SWAP, 'Belt from set 2.', LAST.HOW, LAST.DO, LAST.PROGRESS)), []);
  });

  test('[SYN E11d] a cleared note gives nothing (note-cleared decides, and "Restore note" writes every line)', () => {
    assert.deepEqual(userOwnedLabels(LAST, '   \n '), []);
    assert.deepEqual(userOwnedLabels(LAST, null), []);
    assert.deepEqual(userOwnedLabels(LAST, ''), []);
  });

  test('both HOW and SWAP edited or deleted, in label order', () => {
    const current = join(LAST.DO, 'HOW: my way.', LAST.PROGRESS);
    assert.deepEqual(userOwnedLabels(LAST, current), ['HOW', 'SWAP']);
  });

  test('only HOW and SWAP are ever named: edited or deleted DO, PROGRESS and STOP lines are not', () => {
    const current = join(USER_DO, LAST.HOW, LAST.SWAP);
    assert.deepEqual(userOwnedLabels({ ...LAST, STOP }, current), []);
  });

  test('a copy that differs only by CRLF and trailing blanks is intact', () => {
    const current = SQUAT_NOTE.split('\n').map((line) => `${line} `).join('\r\n');
    assert.deepEqual(userOwnedLabels(LAST, current), []);
  });

  test('after "Keep mine + new" our new HOW is intact beside the user\'s version: HOW is ours again', () => {
    const stored = { ...LAST, HOW: KNEE_HOW };
    const current = join(LAST.DO, USER_HOW, KNEE_HOW, LAST.PROGRESS, LAST.SWAP);
    assert.deepEqual(userOwnedLabels(stored, current), []);
  });

  test('a stored line that the merge never wrote (E11i, E11k) is not intact in Hevy\'s note, so the label stays the user\'s', () => {
    const stored = { ...LAST, HOW: KNEE_HOW };
    assert.deepEqual(userOwnedLabels(stored, join(LAST.DO, USER_HOW, LAST.PROGRESS, LAST.SWAP)), ['HOW']);
  });
});

describe('input the merge cannot work on is refused (the module\'s documented TypeError)', () => {
  test('mergeNote without its input object or without next, this run\'s lines', () => {
    assert.throws(() => mergeNote(undefined), TypeError);
    assert.throws(() => mergeNote(null), TypeError);
    assert.throws(() => mergeNote({ last: LAST, current: SQUAT_NOTE, refreshable: REFRESHABLE, safetyLabels: SAFETY_LABELS, answers: {} }), TypeError);
    assert.throws(() => mergeNote({ last: LAST, current: SQUAT_NOTE, next: GENERATED, refreshable: REFRESHABLE, safetyLabels: SAFETY_LABELS, answers: {} }), TypeError);
    assert.throws(() => mergeNote({ last: LAST, current: SQUAT_NOTE, next: null, refreshable: REFRESHABLE, safetyLabels: SAFETY_LABELS, answers: {} }), TypeError);
  });

  test('noteWritten without its input or without the rules that hold the cap', () => {
    const x = { last: LAST, current: SQUAT_NOTE, next: { without: NEXT, with: { ...NEXT, STOP } }, stop: STOP, refreshable: REFRESHABLE, safetyLabels: SAFETY_LABELS, answers: {} };
    assert.throws(() => exported('noteWritten')(undefined, R), argumentError);
    assert.throws(() => exported('noteWritten')(x, undefined), argumentError);
    assert.throws(() => exported('noteWritten')(x, { version: 'x' }), argumentError);
  });

  test('normText of a value that is neither text nor null', () => {
    for (const value of [42, true, {}, ['DO: x'], new Date(0)]) {
      assert.throws(() => normText(value), TypeError, `normText(${JSON.stringify(value)})`);
    }
  });
});
