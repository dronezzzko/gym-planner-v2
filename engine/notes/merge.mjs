/**
 * The line merge of DESIGN.md 10.5 and [SYN 2.3.8]: Hevy's current note against the lines last generated, so the
 * user's text is never removed, moved or rewritten, and the questions of [SYN 2.3.10] that the merge raises.
 *
 * @typedef {'DO' | 'HOW' | 'PROGRESS' | 'SWAP' | 'STOP' | string} Label
 * @typedef {{id: string, label: string, description?: string}} QuestionOption
 * @typedef {{id: string, kind: 'note-line' | 'note-cleared' | 'note-safety', header: string, text: string,
 *   label?: Label, yours?: string, planned?: string, options: QuestionOption[], recommended: string}} Question
 *   the reconcile-report question form [SYN 4.5]; `id` is the answer key the merge reads (`note-line:<label>`,
 *   `note-cleared`, `note-safety:<label>`), which the reconcile layer may map onto its routine-scoped ids
 */

const NOTE_LABELS = new Set(['DO', 'HOW', 'PROGRESS', 'SWAP', 'STOP']);
const OWNABLE = ['HOW', 'SWAP'];
const TRAILING_BLANKS = /[^\S\n]+$/gm;
const LINE_ENDINGS = /\r\n?/g;
const LABEL_END = ':';

const NOTE_LINE = Object.freeze({
  keepBoth: 'keep-mine-add-new',
  useNew: 'use-new',
  keepMine: 'keep-mine-only',
});
const CLEARED = Object.freeze({ leave: 'leave-empty', restore: 'restore-note' });
const SAFETY = Object.freeze({ restore: 'restore-line', notNow: 'not-now' });

/**
 * A note in the form the merge compares: NFC, LF line breaks, trailing blanks removed from every line, the whole text
 * trimmed, and empty text as null (DESIGN.md 4.18).
 * @param {string | null | undefined} s
 * @returns {string | null}
 * @throws {TypeError} for a value that is neither a string nor null
 */
export function normText(s) {
  if (s === null || s === undefined) return null;
  if (typeof s !== 'string') throw new TypeError('normText needs a string or null.');
  const text = s.normalize('NFC').replace(LINE_ENDINGS, '\n').replace(TRAILING_BLANKS, '').trim();
  return text === '' ? null : text;
}

/**
 * The labels among HOW and SWAP whose stored line (`generatedLines`, 10.5) is not found intact in Hevy's current
 * note: the user edited or deleted it, or the merge kept their version and stored a line it never wrote. Empty for a
 * cleared note, where `note-cleared` decides (DESIGN.md 4.18, 10.2).
 * @param {Record<Label, string>} last
 * @param {string | null} current Hevy's current note
 * @returns {('HOW' | 'SWAP')[]} in label order
 */
export function userOwnedLabels(last, current) {
  const cur = normText(current);
  if (cur === null || !isObject(last)) return [];
  const lines = new Set(cur.split('\n'));
  return OWNABLE.filter((label) => {
    const stored = storedLine(last[label]);
    return stored !== null && !lines.has(stored);
  });
}

/**
 * Merges this run's generated lines into Hevy's current note ([SYN 2.3.8]). A line equal to a stored line (`last`)
 * is ours wherever the user moved it (the first copy per label): it becomes `next`'s line when its label is
 * refreshable or a safety label (an intact pain-rule line is our text, so a new wording or language of it reaches
 * Hevy and the stored line stays the text written), is removed when `next` no longer has its label (the STOP line
 * moving to another note), and otherwise stays. A line starting with a label whose stored line is not intact is the
 * user's edit and stays; when the label is refreshable and the plan's line changed, `note-line:<label>` is asked
 * ("Keep mine + new", "Use new line", "Keep mine only") unless answered. Every other line is the user's and stays in
 * place. A stored line found neither way was deleted: it is never re-added, only reported, except a safety line, for
 * which `note-safety:<label>` is asked ("Restore line", "Not now"). Labels new in `next` go after our last generated
 * line. A cleared note raises `note-cleared` ("Leave it empty" recommended, or "Restore note" when the note held a
 * safety line or `routineCleared` is set).
 * @param {object} x
 * @param {Record<Label, string>} x.last the stored lines (`generatedLines`); for a swapped-in exercise the replaced
 *   exercise's lines, empty for an added one
 * @param {string | null} x.current Hevy's current note
 * @param {Record<Label, string>} x.next this run's lines, as the note step gives them (in note order)
 * @param {Label[]} x.refreshable `notes.refreshableLabels`, plus HOW or SWAP where a trigger of 10.6 renders it again
 * @param {Label[]} x.safetyLabels `notes.safetyLabels`
 * @param {Record<string, string>} [x.answers] option ids by question id (`note-line:<label>`, `note-cleared`,
 *   `note-safety:<label>`)
 * @param {boolean} [x.routineCleared] every managed note of the routine was cleared at once (2.3.8): "Restore note"
 *   is then recommended
 * @returns {{status: 'refreshed' | 'unchanged' | 'asked' | 'cleared', note: string | null, questions: Question[],
 *   edited: Label[], deleted: Label[]}} `note` is the merged note for `refreshed` and `unchanged`, null otherwise.
 *   `asked` with questions: nothing is written for the routine until they are answered; `asked` without a question:
 *   the user chose "Not now" for a safety line, so the routine is skipped this run (2.3.10). `cleared`: the note stays
 *   empty (`note-cleared` asked, or answered "Leave it empty", which sets `noteMode: "user"`). `edited` and `deleted`
 *   report how the user changed our stored lines in Hevy's current note, in `last`'s label order, for the preview
 *   ("others: reported only", [SYN 2.3.8], E11g, E11i): the labels whose stored line they edited (a line starting with
 *   the label that is not the stored line) and those whose stored line they deleted (found neither way); both are
 *   empty for a cleared note, which `note-cleared` covers
 * @throws {TypeError} when `next` is not an object
 */
export function mergeNote(x) {
  if (!isObject(x) || !isObject(x.next)) throw new TypeError('mergeNote needs {last, current, next, refreshable, safetyLabels, answers}.');
  const last = linesOf(x.last);
  const next = linesOf(x.next);
  const refreshable = new Set(listOf(x.refreshable));
  const safety = new Set(listOf(x.safetyLabels));
  const answers = isObject(x.answers) ? x.answers : {};
  const cur = normText(x.current);

  if (cur === null) {
    const untouched = { edited: [], deleted: [] };
    if (last.size === 0) {
      return next.size === 0
        ? { status: 'unchanged', note: null, questions: [], ...untouched }
        : { status: 'refreshed', note: [...next.values()].join('\n'), questions: [], ...untouched };
    }
    const answer = answers[questionId('note-cleared')];
    if (answer === CLEARED.restore) {
      return next.size > 0
        ? { status: 'refreshed', note: [...next.values()].join('\n'), questions: [], ...untouched }
        : { status: 'unchanged', note: null, questions: [], ...untouched };
    }
    if (answer === CLEARED.leave) return { status: 'cleared', note: null, questions: [], ...untouched };
    const restore = x.routineCleared === true || [...last.keys()].some((label) => safety.has(label));
    return { status: 'cleared', note: null, questions: [clearedQuestion(restore)], ...untouched };
  }

  const lines = cur.split('\n');
  const role = classify(lines, last, next, safety);
  const editedLabels = new Set(role.edited.values());
  const changes = {
    edited: [...last.keys()].filter((label) => editedLabels.has(label)),
    deleted: [...last.keys()].filter((label) => role.deleted.has(label)),
  };
  const out = [];
  const ours = [];
  const questions = [];
  const push = (line, isOurs) => {
    out.push(line);
    ours.push(isOurs);
  };
  lines.forEach((line, i) => {
    const intact = role.intact.get(i);
    if (intact !== undefined) {
      if (!next.has(intact)) return;
      push(refreshable.has(intact) || safety.has(intact) ? next.get(intact) : line, true);
      return;
    }
    const edited = role.edited.get(i);
    if (edited === undefined || !refreshable.has(edited) || !next.has(edited) || next.get(edited) === last.get(edited)) {
      push(line, false);
      return;
    }
    const answer = answers[questionId('note-line', edited)];
    if (answer === NOTE_LINE.useNew) {
      push(next.get(edited), true);
    } else if (answer === NOTE_LINE.keepBoth) {
      push(line, false);
      push(next.get(edited), true);
    } else {
      push(line, false);
      if (answer !== NOTE_LINE.keepMine) questions.push(lineQuestion(edited, line, next.get(edited)));
    }
  });

  const present = new Set(role.intact.values());
  const inserts = [...next.keys()].filter((label) => !last.has(label) && !present.has(label)).map((label) => next.get(label));
  let skipRoutine = false;
  for (const label of last.keys()) {
    if (!role.deleted.has(label) || !safety.has(label) || !next.has(label)) continue;
    const answer = answers[questionId('note-safety', label)];
    if (answer === SAFETY.restore) inserts.push(next.get(label));
    else if (answer === SAFETY.notNow) skipRoutine = true;
    else questions.push(safetyQuestion(label, next.get(label)));
  }
  if (inserts.length > 0) {
    const after = ours.lastIndexOf(true);
    out.splice(after === -1 ? out.length : after + 1, 0, ...inserts);
  }

  if (questions.length > 0 || skipRoutine) return { status: 'asked', note: null, questions, ...changes };
  const note = out.join('\n');
  return { status: normText(note) === cur ? 'unchanged' : 'refreshed', note: normText(note), questions: [], ...changes };
}

// Our lines are found by exact text, the first copy per label: the stored line of each label, and for a label new in
// `next` its new line when it is already in the note (written by an apply whose commit did not store it), so it is
// never inserted twice.
function classify(lines, last, next, safety) {
  const intact = new Map();
  const claimed = new Set();
  const claim = (label, text) => {
    const i = lines.findIndex((line, index) => !claimed.has(index) && line === text);
    if (i !== -1) {
      intact.set(i, label);
      claimed.add(i);
    }
  };
  for (const [label, stored] of last) claim(label, stored);
  for (const [label, line] of next) if (!last.has(label)) claim(label, line);
  const found = new Set(intact.values());
  const edited = new Map();
  for (const label of last.keys()) {
    if (found.has(label)) continue;
    const prefix = labelPrefix(label, last.get(label) ?? next.get(label), safety);
    if (prefix === null) continue;
    const i = lines.findIndex((line, index) => !claimed.has(index) && line.startsWith(prefix));
    if (i !== -1) {
      edited.set(i, label);
      claimed.add(i);
      found.add(label);
    }
  }
  const deleted = new Set([...last.keys()].filter((label) => !found.has(label)));
  return { intact, edited, deleted };
}

// A line starts with "<label>:"; a localised label (10.4) is read from the stored line itself, which starts with it,
// for the note labels only, so other keys (a pasted routine note's lines) never count as edited lines.
function labelPrefix(label, sample, safety) {
  if (typeof sample !== 'string') return null;
  const plain = `${label}${LABEL_END}`;
  if (sample.startsWith(plain)) return plain;
  if (!NOTE_LABELS.has(label) && !safety.has(label)) return null;
  const end = sample.indexOf(LABEL_END);
  return end > 0 ? sample.slice(0, end + 1) : null;
}

function lineQuestion(label, yours, planned) {
  return {
    id: questionId('note-line', label),
    kind: 'note-line',
    header: 'Note line',
    label,
    text: `You changed the ${label} line of this exercise's note, and the plan has a new version of it. Yours: "${yours}" New: "${planned}"`,
    yours,
    planned,
    options: [
      { id: NOTE_LINE.keepBoth, label: 'Keep mine + new', description: 'Your line stays and the plan\'s new line goes right after it.' },
      { id: NOTE_LINE.useNew, label: 'Use new line', description: 'The plan\'s new line replaces yours.' },
      { id: NOTE_LINE.keepMine, label: 'Keep mine only', description: 'Your line stays and the plan writes none of its own for this label.' },
    ],
    recommended: NOTE_LINE.keepBoth,
  };
}

function clearedQuestion(restoreFirst) {
  const leave = {
    id: CLEARED.leave,
    label: 'Leave it empty',
    description: 'The planner writes nothing in this note until you ask; only if no other note of the session can carry the pain-rule line does it go after your text.',
  };
  const restore = { id: CLEARED.restore, label: 'Restore note', description: 'The plan\'s lines are written into this note again.' };
  return {
    id: questionId('note-cleared'),
    kind: 'note-cleared',
    header: 'Note',
    text: 'This exercise\'s note is empty in Hevy now. Keep it empty, or write the plan\'s note again?',
    options: restoreFirst ? [restore, leave] : [leave, restore],
    recommended: restoreFirst ? CLEARED.restore : CLEARED.leave,
  };
}

function safetyQuestion(label, planned) {
  return {
    id: questionId('note-safety', label),
    kind: 'note-safety',
    header: 'Safety line',
    label,
    text: `The ${label} line (the pain rule) is missing from this exercise's note. It stays on one exercise of every session for your safety.`,
    planned,
    options: [
      { id: SAFETY.restore, label: 'Restore line', description: 'The pain-rule line is written again where it fits.' },
      { id: SAFETY.notNow, label: 'Not now', description: 'This session is not updated this time, and you are asked again next time.' },
    ],
    recommended: SAFETY.restore,
  };
}

function questionId(kind, label) {
  return label === undefined ? kind : `${kind}:${label}`;
}

function linesOf(record) {
  const lines = new Map();
  if (!isObject(record)) return lines;
  for (const [label, value] of Object.entries(record)) {
    const line = storedLine(value);
    if (line !== null) lines.set(label, line);
  }
  return lines;
}

function storedLine(value) {
  return typeof value === 'string' ? normText(value) : null;
}

function listOf(value) {
  return Array.isArray(value) ? value : [];
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
