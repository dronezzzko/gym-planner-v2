// Unit tests for the merge half of engine/notes/ (package S4-12): mergeNote, userOwnedLabels and normText (DESIGN.md
// 4.18, 10.1, 10.3, 10.5, 10.6; reconciliation-and-sync.md 2.3.8, 2.3.10, E2, E11a to k and test list item 7;
// REQUIREMENTS R-08-028 to R-08-032). Every expected note and length comes from those sections or from hand calculation
// (node used as a calculator), never from running the implementation.
//
// Readings where the design leaves the shape open (each is also reported to the lead):
// - mergeNote's questions use the reconcile-report form [SYN 4.5] {id, kind, header, text, options: [{id, label}],
//   recommended}. A question is identified by its kind (`note-line`, `note-cleared`, `note-safety`; a code-style
//   NOTE_LINE is accepted too) and the label it is about ([SYN E11] writes `note-line:DO`). Answers go in under the
//   2.3.8 pseudo-code key `note-line:<label>` (and under the question's own id when it has one), with the id of the
//   option whose label 2.3.10 names ("Keep mine + new", "Use new line", "Keep mine only").
// - The exports are looked up across engine/notes/render.mjs, merge.mjs and phrasebook.mjs, because 4.18 names the
//   package's exports without assigning them to files.
// - The other answers go in under `note-cleared` and `note-safety:<label>` (2.3.8's `ask(\`note-safety:${L}\`)`), with
//   the id of the option 2.3.10 names. "Restore note" writes every line of `next` (10.2, 4.18 `userOwnedLabels`);
//   "Leave it empty" keeps the note empty and writes nothing (status `cleared`, the caller sets `noteMode: "user"`);
//   "Restore line" puts the STOP line back where 10.5 puts a new label, after our last generated line; "Not now" skips
//   the routine this run (2.3.10), which the merge reports as status `asked` with no note to write and without asking
//   again in the same run.
// - "Every managed note in the routine was cleared at once" (2.3.8) is routine-level knowledge that 4.18's mergeNote
//   input does not carry; the module documents the input `routineCleared: true` for it.
// - Input the merge cannot work on (no `next`, a note that is not text) throws the module's documented TypeError.
// - The merge also reports how the user changed our stored lines (2.3.8 "others: reported only", E11g "SWAP reported as
//   deleted", E11i "reported only"; R-08-031 "the preview shows the edit"), which 4.18's return shape lacks: the result's
//   label lists `edited` (a line starting with the label stands where our stored line was, 2.3.8 rule 2) and `deleted`
//   (found neither way, 2.3.8's `deletedLabels`, safety labels included), the names the module documents, compared
//   as sets. They describe Hevy's note against `last` whatever the answers, so an asked merge carries them too; a
//   cleared note returns before its lines are classified (2.3.8's pseudo-code), so both are empty for it.
// - An intact STOP line whose text changed (a new wording, or a new `language`, 10.4) is our generated line (10.5), so
//   this run's STOP line replaces it, as for a refreshable label. 10.5 and 10.6 leave this open (reported to the lead),
//   but keeping the old text would leave a second pain rule after a later move or raise a false `note-safety` question
//   once the stored line is the new text (10.1: exactly one STOP line per routine).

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

const mergeNote = (x) => exported('mergeNote')(x);
const userOwnedLabels = (last, current) => exported('userOwnedLabels')(last, current);
const normText = (s) => exported('normText')(s);

const REFRESHABLE = ['DO', 'PROGRESS'];
const SAFETY = ['STOP'];
const STOP = 'STOP: sharp, rising or lingering pain -> stop and swap.';
const NOTE_LINE_OPTIONS = ['Keep mine + new', 'Use new line', 'Keep mine only'];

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
    safetyLabels: SAFETY,
    answers: {},
    ...overrides,
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Question helpers (see the header for the reading).

const kindText = (value) => String(value).toLowerCase().replaceAll('_', '-');

function isQuestion(q, kind, label) {
  const text = JSON.stringify(q);
  if (!kindText(text).includes(kind)) return false;
  if (label === undefined) return true;
  return (
    text.includes(`${kind}:${label}`) ||
    q?.label === label ||
    q?.scope?.label === label ||
    text.includes(`"${label}"`)
  );
}

function questionsOf(result) {
  assert.ok(Array.isArray(result.questions), `questions must be an array, got ${JSON.stringify(result.questions)}`);
  return result.questions;
}

function onlyQuestion(result, kind, label) {
  const questions = questionsOf(result);
  assert.equal(questions.length, 1, `expected exactly one question, got ${JSON.stringify(questions)}`);
  assert.ok(isQuestion(questions[0], kind, label), `expected a ${kind} question about ${label}, got ${JSON.stringify(questions[0])}`);
  return questions[0];
}

function options(q) {
  assert.ok(Array.isArray(q.options), `question options must be an array: ${JSON.stringify(q)}`);
  return q.options.map((o) => (typeof o === 'string' ? { id: o, label: null } : { id: o.id ?? o.value ?? o.label, label: o.label ?? null }));
}

function optionLabels(q) {
  return options(q).map((o) => o.label);
}

function optionId(q, label, fallbackIndex) {
  const list = options(q);
  const byLabel = list.find((o) => o.label === label);
  if (byLabel) return byLabel.id;
  if (list.every((o) => o.label === null) && list[fallbackIndex] !== undefined) return list[fallbackIndex].id;
  return assert.fail(`question ${JSON.stringify(q)} has no option labelled ${JSON.stringify(label)}`);
}

function recommendedLabel(q) {
  const id = q.recommended ?? q.default;
  const option = options(q).find((o) => o.id === id);
  return option?.label ?? id;
}

function answerNoteLine(q, label, choice) {
  return answerAs(q, `note-line:${label}`, choice, NOTE_LINE_OPTIONS.indexOf(choice));
}

function answerAs(q, key, choice, fallbackIndex) {
  const id = optionId(q, choice, fallbackIndex);
  const answers = { [key]: id };
  for (const questionKey of [q.id, q.questionId]) if (typeof questionKey === 'string') answers[questionKey] = id;
  return answers;
}

const CLEARED_OPTIONS = ['Leave it empty', 'Restore note'];
const SAFETY_OPTIONS = ['Restore line', 'Not now'];
const answerCleared = (q, choice) => answerAs(q, 'note-cleared', choice, CLEARED_OPTIONS.indexOf(choice));
const answerSafety = (q, label, choice) => answerAs(q, `note-safety:${label}`, choice, SAFETY_OPTIONS.indexOf(choice));

function assertNoQuestions(result) {
  assert.deepEqual(questionsOf(result), [], `expected no question, got ${JSON.stringify(result.questions)}`);
}

function assertUnchanged(result, current) {
  assert.equal(result.status, 'unchanged');
  assertNoQuestions(result);
  if (result.note !== null && result.note !== undefined) assert.equal(result.note, current);
}

// ---------------------------------------------------------------------------------------------------------------

describe('engine/notes exports (DESIGN.md 4.18)', () => {
  test('mergeNote, userOwnedLabels and normText are exported functions', () => {
    for (const name of ['mergeNote', 'userOwnedLabels', 'normText']) {
      assert.equal(typeof api[name], 'function', `${name} missing${loadErrors.length > 0 ? `: ${loadErrors.join('; ')}` : ''}`);
    }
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
    assert.equal(normText('Kniebeuge mit Gewichtsweste: Fu\u0308\u00dfe fest'), 'Kniebeuge mit Gewichtsweste: F\u00fc\u00dfe fest');
    assert.equal(normText('cafe\u0301'), 'caf\u00e9');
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

  test('b. a user-modified DO line while the plan changes DO asks note-line:DO with the three options, "Keep mine + new" first', () => {
    const current = join(USER_DO, LAST.HOW, LAST.PROGRESS, LAST.SWAP);
    const result = merge({ current });
    assert.equal(result.status, 'asked');
    const q = onlyQuestion(result, 'note-line', 'DO');
    const labels = optionLabels(q);
    assert.equal(labels.length, 3);
    if (labels.every((label) => label !== null)) {
      assert.deepEqual(labels, NOTE_LINE_OPTIONS);
      assert.equal(recommendedLabel(q), 'Keep mine + new');
    }
  });

  test('b. answered "Keep mine + new": the user\'s DO, then the new DO, then HOW, PROGRESS, SWAP (346 characters)', () => {
    const current = join(USER_DO, LAST.HOW, LAST.PROGRESS, LAST.SWAP);
    const q = onlyQuestion(merge({ current }), 'note-line', 'DO');
    const result = merge({ current, answers: answerNoteLine(q, 'DO', 'Keep mine + new') });
    assert.equal(result.status, 'refreshed');
    assert.equal(result.note, join(USER_DO, NEW_DO, LAST.HOW, LAST.PROGRESS, LAST.SWAP));
    assert.equal(result.note.length, 346);
    assertNoQuestions(result);
  });

  test('b. answered "Use new line": the new DO replaces the user\'s version (262 characters)', () => {
    const current = join(USER_DO, LAST.HOW, LAST.PROGRESS, LAST.SWAP);
    const q = onlyQuestion(merge({ current }), 'note-line', 'DO');
    const result = merge({ current, answers: answerNoteLine(q, 'DO', 'Use new line') });
    assert.equal(result.status, 'refreshed');
    assert.equal(result.note, GENERATED);
    assertNoQuestions(result);
  });

  test('b. answered "Keep mine only": the user\'s DO stays alone and nothing of ours is written (278 characters, unchanged)', () => {
    const current = join(USER_DO, LAST.HOW, LAST.PROGRESS, LAST.SWAP);
    const q = onlyQuestion(merge({ current }), 'note-line', 'DO');
    const result = merge({ current, answers: answerNoteLine(q, 'DO', 'Keep mine only') });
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
    const q = onlyQuestion(result, 'note-cleared');
    const labels = optionLabels(q);
    if (labels.every((label) => label !== null)) {
      assert.deepEqual([...labels].sort(), ['Leave it empty', 'Restore note']);
      assert.equal(recommendedLabel(q), 'Leave it empty');
      assert.equal(labels[0], 'Leave it empty', 'the recommended option comes first (2.3.10)');
    }
  });

  test('d. a cleared note that held the STOP line recommends "Restore note"', () => {
    const last = { ...LAST, STOP };
    const result = merge({ last, next: { ...NEXT, STOP }, current: null });
    assert.equal(result.status, 'cleared');
    const q = onlyQuestion(result, 'note-cleared');
    if (optionLabels(q).every((label) => label !== null)) {
      assert.equal(recommendedLabel(q), 'Restore note');
      assert.equal(optionLabels(q)[0], 'Restore note');
    }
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
    const q = onlyQuestion(result, 'note-safety', 'PAIN');
    const labels = optionLabels(q);
    if (labels.every((label) => label !== null)) {
      assert.deepEqual(labels, ['Restore line', 'Not now']);
      assert.equal(recommendedLabel(q), 'Restore line');
    }
  });

  test('h. the same with the plan\'s STOP label: a deleted STOP line asks note-safety:STOP', () => {
    const last = { ...LAST, STOP };
    const result = merge({ last, next: { ...NEXT, STOP }, current: SQUAT_NOTE });
    assert.equal(result.status, 'asked');
    const q = onlyQuestion(result, 'note-safety', 'STOP');
    const labels = optionLabels(q);
    if (labels.every((label) => label !== null)) {
      assert.ok(!labels.includes('Leave it out'), 'no "Leave it out" for the pain rule (D-016)');
      assert.equal(recommendedLabel(q), 'Restore line');
    }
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
    onlyQuestion(result, 'note-line', 'HOW');
  });

  test('k. answered "Keep mine only": the user\'s HOW stays alone; the next run with nothing new asks nothing and adds no HOW', () => {
    const last = { ...LAST, DO: NEW_DO };
    const current = join(NEW_DO, USER_HOW, LAST.PROGRESS, LAST.SWAP);
    const next = { ...last, HOW: KNEE_HOW };
    const refreshable = [...REFRESHABLE, 'HOW'];
    const q = onlyQuestion(merge({ last, current, next, refreshable }), 'note-line', 'HOW');
    const answered = merge({ last, current, next, refreshable, answers: answerNoteLine(q, 'HOW', 'Keep mine only') });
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
    const refreshable = [...REFRESHABLE, 'HOW'];
    const q = onlyQuestion(merge({ last, current, next, refreshable }), 'note-line', 'HOW');
    const result = merge({ last, current, next, refreshable, answers: answerNoteLine(q, 'HOW', 'Keep mine + new') });
    assert.equal(result.status, 'refreshed');
    assert.equal(result.note, join(NEW_DO, USER_HOW, KNEE_HOW, LAST.PROGRESS, LAST.SWAP));
    assertNoQuestions(result);
  });
});

describe('mergeNote: the answered note-cleared and note-safety questions (reconciliation-and-sync.md 2.3.8, 2.3.10; DESIGN.md 10.2, 10.5)', () => {
  const CLEARED = '   \n ';

  test('E11d answered "Restore note": every line of next is written, the new generated note (262 characters)', () => {
    const q = onlyQuestion(merge({ current: CLEARED }), 'note-cleared');
    const result = merge({ current: CLEARED, answers: answerCleared(q, 'Restore note') });
    assert.equal(result.status, 'refreshed');
    assert.equal(result.note, GENERATED);
    assert.equal(result.note.length, 262);
    assertNoQuestions(result);
  });

  test('"Restore note" on a cleared note that held the STOP line writes it back as well, last (318 characters)', () => {
    const last = { ...LAST, STOP };
    const next = { ...NEXT, STOP };
    const q = onlyQuestion(merge({ last, next, current: null }), 'note-cleared');
    const result = merge({ last, next, current: null, answers: answerCleared(q, 'Restore note') });
    assert.equal(result.status, 'refreshed');
    assert.equal(result.note, join(NEW_DO, LAST.HOW, LAST.PROGRESS, LAST.SWAP, STOP));
    assert.equal(result.note.length, 318);
    assertNoQuestions(result);
  });

  test('E11d answered "Leave it empty": the note stays empty, nothing is written and nothing is asked again', () => {
    const q = onlyQuestion(merge({ current: CLEARED }), 'note-cleared');
    const result = merge({ current: CLEARED, answers: answerCleared(q, 'Leave it empty') });
    assert.equal(result.status, 'cleared');
    assert.equal(result.note ?? null, null, 'no note to write');
    assertNoQuestions(result);
  });

  test('every managed note of the routine cleared at once (routineCleared): "Restore note" is recommended and first, with no safety line', () => {
    const result = merge({ current: CLEARED, routineCleared: true });
    assert.equal(result.status, 'cleared');
    const q = onlyQuestion(result, 'note-cleared');
    if (optionLabels(q).every((label) => label !== null)) {
      assert.deepEqual(optionLabels(q), ['Restore note', 'Leave it empty']);
      assert.equal(recommendedLabel(q), 'Restore note');
    }
  });

  test('a deleted STOP line answered "Restore line": STOP goes back after our last generated line, before the user\'s line, and DO is refreshed (335 characters)', () => {
    const last = { ...LAST, STOP };
    const next = { ...NEXT, STOP };
    const current = join(SQUAT_NOTE, 'Belt from set 2.');
    const q = onlyQuestion(merge({ last, next, current }), 'note-safety', 'STOP');
    const result = merge({ last, next, current, answers: answerSafety(q, 'STOP', 'Restore line') });
    assert.equal(result.status, 'refreshed');
    assert.equal(result.note, join(NEW_DO, LAST.HOW, LAST.PROGRESS, LAST.SWAP, STOP, 'Belt from set 2.'));
    assert.equal(result.note.length, 335);
    assertNoQuestions(result);
  });

  test('a deleted STOP line answered "Not now": nothing is written for the routine this run and the question is not repeated in it; the next run asks again', () => {
    const last = { ...LAST, STOP };
    const next = { ...NEXT, STOP };
    const current = join(SQUAT_NOTE, 'Belt from set 2.');
    const q = onlyQuestion(merge({ last, next, current }), 'note-safety', 'STOP');
    const result = merge({ last, next, current, answers: answerSafety(q, 'STOP', 'Not now') });
    assert.equal(result.status, 'asked', 'the routine waits: nothing of it is written (2.3.10)');
    assert.equal(result.note ?? null, null, 'no note to write, neither the STOP line nor the new DO');
    assert.ok(!questionsOf(result).some((question) => isQuestion(question, 'note-safety', 'STOP')), 'not asked again in this run');

    const nextRun = merge({ last, next, current });
    assert.equal(nextRun.status, 'asked');
    onlyQuestion(nextRun, 'note-safety', 'STOP');
  });
});

describe('mergeNote: further cases of [SYN] test list item 7 and DESIGN.md 10.5', () => {
  test('[SYN E2] Lat Pulldown: intact lines and one user line; the new DO drops the first-session clause (239 characters)', () => {
    const lastText = fixtureNote('a-planner-written', 'Lat Pulldown (Cable)');
    const current = fixtureNote('c-after-app-edit', 'Lat Pulldown (Cable)');
    const last = labelled(lastText);
    const next = { ...last, DO: 'DO: 3 x 10-15, stop 1-2 reps before failure. Rest 2 min.' };
    const result = mergeNote({ last, current, next, refreshable: REFRESHABLE, safetyLabels: SAFETY, answers: {} });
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
    const result = mergeNote({ last: {}, current: own, next: NEXT, refreshable: Object.keys(NEXT), safetyLabels: SAFETY, answers: {} });
    assert.equal(result.status, 'refreshed');
    assert.equal(result.note, join(own, GENERATED));
    assertNoQuestions(result);
  });

  test('an added exercise with an empty note gets the generated note', () => {
    const result = mergeNote({ last: {}, current: null, next: NEXT, refreshable: Object.keys(NEXT), safetyLabels: SAFETY, answers: {} });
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
    const result = mergeNote({ last: benchLast, current, next: incline, refreshable: Object.keys(incline), safetyLabels: SAFETY, answers: {} });
    assert.equal(result.status, 'refreshed');
    assert.equal(result.note, join(incline.DO, incline.HOW, incline.PROGRESS, incline.SWAP));
    assertNoQuestions(result);
  });

  test('the STOP line moving after a reorder: our intact copy leaves the old note, the new note gets it after SWAP', () => {
    const oldLast = { ...LAST, STOP };
    const oldCurrent = join(SQUAT_NOTE, STOP);
    const old = mergeNote({ last: oldLast, current: oldCurrent, next: { ...LAST }, refreshable: REFRESHABLE, safetyLabels: SAFETY, answers: {} });
    assert.equal(old.status, 'refreshed');
    assert.equal(old.note, SQUAT_NOTE);
    assertNoQuestions(old);

    const benchText = fixtureNote('a-planner-written', 'Bench Press (Barbell)');
    const benchLast = labelled(benchText);
    const moved = mergeNote({ last: benchLast, current: benchText, next: { ...benchLast, STOP }, refreshable: REFRESHABLE, safetyLabels: SAFETY, answers: {} });
    assert.equal(moved.status, 'refreshed');
    assert.equal(moved.note, join(benchText, STOP));
    assertNoQuestions(moved);
  });

  test('a STOP line the user edited stays in the old note as their line when the STOP place moves', () => {
    const userStop = 'STOP: sharp pain -> stop, then the leg press.';
    const current = join(SQUAT_NOTE, userStop);
    const result = mergeNote({ last: { ...LAST, STOP }, current, next: { ...LAST }, refreshable: REFRESHABLE, safetyLabels: SAFETY, answers: {} });
    assert.ok(['unchanged', 'refreshed'].includes(result.status), `status ${result.status}`);
    assert.equal(result.note ?? normText(current), current);
    assertNoQuestions(result);
  });

  test('every note of a routine cleared and left empty: STOP appended to the first user-mode note, its text byte-identical', () => {
    const own = 'Slow tempo today.\nSeat at notch 4.';
    const result = mergeNote({ last: {}, current: own, next: { STOP }, refreshable: [], safetyLabels: SAFETY, answers: {} });
    assert.equal(result.status, 'refreshed');
    assert.equal(result.note, `${own}\n${STOP}`);
    assert.ok(result.note.startsWith(own));

    const empty = mergeNote({ last: {}, current: null, next: { STOP }, refreshable: [], safetyLabels: SAFETY, answers: {} });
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
    mergeNote({ last, current: `${SQUAT_NOTE}\nBelt from set 2.`, next, refreshable, safetyLabels: [...SAFETY], answers });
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

describe('mergeNote reports how the user changed our lines ([SYN 2.3.8] "others: reported only", E11g, E11i; R-08-031)', () => {
  const labelSet = (labels, what) => {
    assert.ok(Array.isArray(labels), `${what} must be an array of labels, got ${JSON.stringify(labels)}`);
    return [...labels].sort();
  };
  const changes = (result) => ({ edited: labelSet(result.edited, 'edited'), deleted: labelSet(result.deleted, 'deleted') });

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
    const q = onlyQuestion(asked, 'note-line', 'DO');
    const answered = merge({ current, answers: answerNoteLine(q, 'DO', 'Keep mine + new') });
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
    onlyQuestion(result, 'note-safety', 'STOP');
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
    assert.ok(!questionsOf(second).some((q) => isQuestion(q, 'note-safety')), 'no note-safety question about a pain rule that is there');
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
    const last = { ...LAST, STOP };
    const current = join(USER_DO, LAST.HOW, LAST.SWAP);
    assert.deepEqual(userOwnedLabels(last, current), []);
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
    assert.throws(() => mergeNote({ last: LAST, current: SQUAT_NOTE, refreshable: REFRESHABLE, safetyLabels: SAFETY, answers: {} }), TypeError);
    assert.throws(() => mergeNote({ last: LAST, current: SQUAT_NOTE, next: GENERATED, refreshable: REFRESHABLE, safetyLabels: SAFETY, answers: {} }), TypeError);
    assert.throws(() => mergeNote({ last: LAST, current: SQUAT_NOTE, next: null, refreshable: REFRESHABLE, safetyLabels: SAFETY, answers: {} }), TypeError);
  });

  test('normText of a value that is neither text nor null', () => {
    for (const value of [42, true, {}, ['DO: x'], new Date(0)]) {
      assert.throws(() => normText(value), TypeError, `normText(${JSON.stringify(value)})`);
    }
  });
});
