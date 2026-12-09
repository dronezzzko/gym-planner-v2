// The skill texts' wording of the SWAP line, the pain rule and the other engine behaviours of Stage 7's final round,
// read against the engine so the texts and the engine cannot drift apart unnoticed.
//
// - P1S-01 and R-07-133 (safety; D-088, which amends D-038): option 1 of a SWAP line is for a busy or missing station
//   and may be harsher than the exercise, so it is never the pain route; pain takes the gentler option, the one the
//   line marks "gentler:" (or either one of an unmarked "A / B" line), and with none ("none gentler", "none as gentle
//   here") skips the exercise today. The lines are rendered here with engine/notes/render.mjs, so the texts quote the
//   forms and the STOP line exactly as Hevy shows them. Every text of both skills, docs/skills and README.md is
//   scanned: none may send a user in pain to an unqualified swap ("use its swap"), to option 1, or describe the SWAP
//   line as naming only exercises no harsher than the exercise (D-038's wording), and every quoted STOP line is the
//   current one.
// - D-096 (2): after a pain hold each session that earns a step up closes about half the remaining gap to the pre-hold
//   weight, at least one weight step, never past it; the share is read from the rules (or the engine) so the words
//   "half" follow it.
// - R-04-040 (H-EX-6): the custom-exercise consent says it is created with an exercise type that can never be edited
//   and that the API cannot delete it, and names the exercise's own type: the engine's `customType` (catalog-sync's
//   `unavailable` items, exercise-search's hits) and a template write's `type` in the preview, each the create-side
//   `exercise_type` its POST sends (D-015), in words building.md section 7 gives for every type Hevy can create.
// - SUPERSET_OUT_OF_ORDER (D-092, D-098): building.md section 11 and docs/skills/engine.md word the trade-off with the
//   scope and params the generator gives it (read from engine/plan/generate.mjs).

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { CREATABLE_TYPES } from '../../engine/hevy/config.mjs';
import { renderExerciseNote } from '../../engine/notes/render.mjs';
import { renderTrack } from '../../engine/progress/overlays.mjs';
import { R, makeSlot, makeTrack } from '../unit/progress-harness.test.mjs';

const REPO_ROOT = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
const SAFETY = 'docs/skills/safety.md';
const ENGINE_DOC = 'docs/skills/engine.md';
const BUILDING = '.claude/skills/build-plan/reference/building.md';
const SAVING = '.claude/skills/build-plan/reference/saving.md';
const RECALC_SKILL = '.claude/skills/recalculate-plan/SKILL.md';
const CHECKIN = '.claude/skills/recalculate-plan/reference/checkin.md';
const PREVIEW_APPLY = '.claude/skills/recalculate-plan/reference/preview-apply.md';
const RECONCILE = '.claude/skills/recalculate-plan/reference/reconcile.md';
const README = 'README.md';

function read(rel) {
  return fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8').replace(/\r\n/g, '\n');
}

/** One space for every run of white space, so a rule may wrap lines. */
function collapse(text) {
  return text.replace(/\s+/g, ' ');
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Every Markdown file of both skills (recursively), of docs/skills, and the README: the texts that teach a user. */
function skillTexts() {
  const out = [];
  const walk = (rel) => {
    for (const entry of fs.readdirSync(path.join(REPO_ROOT, rel), { withFileTypes: true })) {
      const child = `${rel}/${entry.name}`;
      if (entry.isDirectory()) walk(child);
      else if (entry.name.endsWith('.md')) out.push(child);
    }
  };
  walk('.claude/skills/build-plan');
  walk('.claude/skills/recalculate-plan');
  walk('docs/skills');
  out.push(README);
  return out.sort();
}

/** The section under `## <heading>` up to the next `## `. */
function section(text, heading, rel) {
  const start = text.search(new RegExp(`^## ${escapeRegExp(heading)}`, 'm'));
  assert.ok(start >= 0, `${rel} has no section "${heading}"`);
  const rest = text.slice(start + 1);
  const next = rest.search(/^## /m);
  return next < 0 ? text.slice(start) : text.slice(start, start + 1 + next);
}

/** The list item, paragraph or table row that starts with `opening` (after any indent), up to the next item, row,
 * heading or blank line at the same or a lower indent, white space collapsed. */
function item(text, opening, rel) {
  const lines = text.split('\n');
  const at = lines.findIndex((line) => line.trimStart().startsWith(opening));
  assert.ok(at >= 0, `${rel} has no item opening with ${JSON.stringify(opening)}`);
  const indent = lines[at].length - lines[at].trimStart().length;
  const out = [lines[at]];
  for (const line of lines.slice(at + 1)) {
    const own = line.length - line.trimStart().length;
    if (line.trim() === '' || /^\s*(#|\|)/.test(line) || (own <= indent && /^\s*(-|\d+\.|\*\*)/.test(line))) break;
    out.push(line);
  }
  return collapse(out.join('\n'));
}

/**
 * The sentences of a Markdown text, white space collapsed: blocks split at blank lines, headings, list items, table
 * rows and quotes, then at a full stop followed by a capital, a quote, a backtick or a bracket.
 */
function sentences(text) {
  const blocks = [];
  let current = [];
  for (const line of text.split('\n')) {
    if (line.trim() === '' || /^\s*(#|\||[-*] |\d+\. )/.test(line)) {
      if (current.length > 0) blocks.push(current.join(' '));
      current = line.trim() === '' ? [] : [line];
      continue;
    }
    current.push(line.replace(/^\s*>\s?/, ''));
  }
  if (current.length > 0) blocks.push(current.join(' '));
  return blocks.flatMap((block) => collapse(block).split(/(?<=\.)\s+(?=[A-Z"`*(])/)).filter((s) => s.trim() !== '');
}

// ---------------------------------------------------------------------------------------------------------------
// The SWAP and STOP lines as the engine renders them (DESIGN 10.1, 10.3; D-088)

const EN = JSON.parse(read('data/notes/en.json'));
const RX = renderTrack(makeTrack({ templateId: '7B8D84E8', range: [8, 12], effort: [1, 2], target: 8 }), [], R);
const A = { entryId: 'swap_option_a', title: 'Option A' };
const B = { entryId: 'swap_option_b', title: 'Option B' };

/** The note's lines for these swaps, with the STOP line (and the breathing rule when asked). */
function note(swaps, breathing = false) {
  return renderExerciseNote(makeSlot({ key: 'A0', templateId: '7B8D84E8', templateType: 'weight_reps' }), {
    entry: null, rx: RX, unit: 'kg', swaps, instruction: null, cautionIds: [], stressByRegion: {}, safetyLine: true,
    breathing, carried: {}, phrasebook: EN, R,
  }).lines;
}

/** A rendered SWAP line with the option titles written as the texts write them, "A" and "B". */
function swapForm(swaps) {
  return note(swaps).SWAP.replaceAll(A.title, 'A').replaceAll(B.title, 'B');
}

const FORMS = {
  bothGentle: swapForm({ first: { ...A, gentle: true }, second: B }),
  gentler: swapForm({ first: { ...A, gentle: false }, second: B }),
  noneGentler: swapForm({ first: { ...A, gentle: false }, second: null }),
  gentleOnly: swapForm({ first: null, second: B }),
  none: swapForm({ first: null, second: null }),
};
const STOP_LINE = note({ first: null, second: B }).STOP;
const STOP_BREATHING = note({ first: null, second: B }, true).STOP;
const SWAP_LABEL = `${EN.phrases['label.SWAP']} `;
const GENTLER_MARK = EN.phrases['swap.gentler'].replace('{name}', '').trim();
const NONE_GENTLER = EN.phrases['swap.noneGentler'].split(';')[0];
const NONE_AS_GENTLE = EN.phrases['swap.none'].split(';')[0];

describe('the SWAP line forms the engine renders (D-088), the ground truth of the checks below', () => {
  test('five forms: "A / B", "A / gentler: B", "A / none gentler; ...", "B" and "none as gentle here; ..."', () => {
    assert.equal(FORMS.bothGentle, `${SWAP_LABEL}A / B`);
    assert.equal(FORMS.gentler, `${SWAP_LABEL}A / ${GENTLER_MARK} B`);
    assert.equal(FORMS.noneGentler, `${SWAP_LABEL}A / ${EN.phrases['swap.noneGentler']}`);
    assert.equal(FORMS.gentleOnly, `${SWAP_LABEL}B`);
    assert.equal(FORMS.none, `${SWAP_LABEL}${EN.phrases['swap.none']}`);
  });

  test('the STOP line points pain to the gentler swap or to skipping the exercise', () => {
    assert.match(STOP_LINE, /take the gentler swap or skip it today\.$/);
    assert.ok(STOP_BREATHING.startsWith(STOP_LINE), STOP_BREATHING);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// P1S-01, R-07-133: what every text says about the SWAP line and the pain route

describe('P1S-01 and R-07-133: no skill or doc text sends a user in pain to option 1 or calls every SWAP option no harsher (D-088)', () => {
  const texts = skillTexts().map((rel) => ({ rel, text: read(rel) }));

  test('the scan covers both skills, docs/skills and the README', () => {
    const rels = texts.map((t) => t.rel);
    for (const rel of [SAFETY, ENGINE_DOC, BUILDING, SAVING, RECALC_SKILL, CHECKIN, PREVIEW_APPLY, RECONCILE, README]) {
      assert.ok(rels.includes(rel), `${rel} is not scanned`);
    }
  });

  test('every quoted STOP line is the one the engine renders now', () => {
    const tail = STOP_LINE.slice(STOP_LINE.indexOf('->'));
    const problems = [];
    for (const { rel, text } of texts) {
      const flat = collapse(text);
      for (const match of flat.matchAll(/rising or lingering pain ->/g)) {
        const quoted = flat.slice(match.index + match[0].length - 2, match.index + match[0].length - 2 + tail.length);
        if (quoted !== tail) problems.push(`${rel}: "${flat.slice(match.index, match.index + 90)}"`);
      }
    }
    assert.deepEqual(problems, [], `quoted STOP lines that differ from "${STOP_LINE}"`);
  });

  test('no text tells a user in pain to take an unqualified swap ("use its swap", "take the swap")', () => {
    const problems = [];
    for (const { rel, text } of texts) {
      for (const sentence of sentences(text)) {
        if (/\b(?:use|take|pick|choose)\s+(?:its|the|their|that|this)\s+swap\b/i.test(sentence)) problems.push(`${rel}: ${sentence}`);
      }
    }
    assert.deepEqual(problems, []);
  });

  test('no text tells a user in pain to take option 1 or the first exercise of a SWAP line', () => {
    const problems = [];
    const route = /\b(?:take|use|pick|choose|offer|do)\s+(?:its\s+|the\s+)?(?:option 1|first option|first swap|first exercise)\b/i;
    for (const { rel, text } of texts) {
      for (const sentence of sentences(text)) {
        const match = route.exec(sentence);
        if (match === null || !/\bpain|\bhurts?\b/i.test(sentence)) continue;
        if (!/\bnever\b/i.test(sentence.slice(0, match.index))) problems.push(`${rel}: ${sentence}`);
      }
    }
    assert.deepEqual(problems, []);
  });

  test('no text describes the SWAP line as naming only exercises no harsher than the exercise (D-038\'s wording)', () => {
    const mentionsLine = /\bSWAP lines?\b|\bSWAP \(|\bSWAP: |\bnames? no swap\b/;
    const noHarsher = /\bno (?:harsher|harder)\b|\bnever harsher\b|\bas gentle on every joint\b/i;
    const saysWhich = /\boption [12]\b|\bgentler\b|\bjoint-friendl/i;
    const problems = [];
    for (const { rel, text } of texts) {
      for (const sentence of sentences(text)) {
        if (mentionsLine.test(sentence) && noHarsher.test(sentence) && !saysWhich.test(sentence)) problems.push(`${rel}: ${sentence}`);
      }
    }
    assert.deepEqual(problems, []);
  });
});

describe('P1S-01: the shared safety text gives the pain rule and every SWAP form as rendered', () => {
  const pain = section(read(SAFETY), '5. ', SAFETY);
  const flat = collapse(pain);

  test('the pain rule (all three sentences) sends pain to the gentler swap, else to skipping the exercise today', () => {
    const rule = collapse(pain.split('\n').filter((line) => line.startsWith('>')).map((line) => line.replace(/^>\s?/, '')).join(' '));
    assert.match(rule, /^Pain-free or mild, non-worsening discomfort is fine\. /);
    assert.match(rule, /Sharp, increasing or lingering pain means stop that exercise and take its gentler swap/);
    assert.ok(rule.includes(`marks "${GENTLER_MARK}"`), rule);
    assert.ok(rule.includes(`"${NONE_GENTLER}"`) && rule.includes(`"${NONE_AS_GENTLE}"`), rule);
    assert.match(rule, /skip that exercise for today, carry on with the rest of the session under the same rule, and report the pain the next time you run recalculate-plan\.$/);
  });

  test('every form is quoted as the engine renders it, with the option it gives for pain', () => {
    for (const form of Object.values(FORMS)) assert.ok(flat.includes(`"${form}"`), `${SAFETY} section 5 lacks "${form}"`);
    assert.match(flat, /Option 1, named first, is for a busy or missing station and may load a joint more than the exercise/);
    assert.match(flat, /Option 2, named last, is the joint-friendly one: no harsher on any joint than the exercise/);
    assert.match(flat, /Never tell a user in pain to take option 1/);
  });

  test('the STOP line is quoted as rendered, with its breathing variant', () => {
    assert.ok(flat.includes(`"${STOP_LINE}"`), `${SAFETY} section 5 does not quote "${STOP_LINE}"`);
    assert.ok(flat.includes(`"${STOP_BREATHING.slice(STOP_LINE.length + 1)}"`), 'the breathing variant is not described');
  });
});

describe('P1S-01: the texts that teach the SWAP line explain its forms and quote the STOP line', () => {
  const body = (form) => form.slice(SWAP_LABEL.length);
  const pair = (form) => body(form).split(';')[0];

  test(`${SAVING}: the build hand-over explains the "A / B", "A / gentler: B" and "A / none gentler" forms`, () => {
    const run = item(section(read(SAVING), '11. ', SAVING), '2. **How to run a session.**', SAVING);
    for (const form of [FORMS.bothGentle, FORMS.gentler, FORMS.noneGentler]) assert.ok(run.includes(`"${pair(form)}`), `the hand-over lacks "${pair(form)}"`);
    assert.match(run, /option 1 for a busy or missing station, which may be harder on a joint/);
    assert.match(run, /take the gentler swap or skip it today/);
    assert.doesNotMatch(run, /no harsher on any joint/);
  });

  test(`${SAVING}: the preview describes the SWAP line by its options, not as exercises no harsher`, () => {
    const notes = item(read(SAVING), '3. **The notes.**', SAVING);
    assert.match(notes, /SWAP \(up to two exercises: option 1 for a busy or missing station, which may be harder on a joint, and option 2, the gentler one, marked "gentler:"/);
    assert.doesNotMatch(notes, /one or two exercises no harsher on any joint/);
  });

  test(`${ENGINE_DOC} section 5: the SWAP line's options and forms`, () => {
    const line = item(read(ENGINE_DOC), "- The note's SWAP line", ENGINE_DOC);
    for (const form of Object.values(FORMS)) assert.ok(line.includes(`"${form}"`), `${ENGINE_DOC} lacks "${form}"`);
    assert.match(line, /D-088/);
  });

  test(`${BUILDING} section 11: SWAP_NONE means no swap at all; a harsher option 1 alone says "none gentler"`, () => {
    const none = item(section(read(BUILDING), '11. ', BUILDING), '**`SWAP_NONE`**', BUILDING);
    assert.match(none, /names no swap at all/);
    assert.ok(none.includes(`"${NONE_GENTLER}"`), none);
    assert.doesNotMatch(none, /no harder on any joint than the exercise itself/);
  });

  test(`${README} and ${RECONCILE} quote the current STOP line`, () => {
    assert.ok(collapse(read(README)).includes(`"${STOP_LINE}"`), `${README} does not quote the STOP line`);
    assert.ok(collapse(read(RECONCILE)).includes(`\`${STOP_LINE}\``), `${RECONCILE} does not quote the STOP line`);
  });

  test(`${README}: the SWAP line's forms for the user`, () => {
    const flat = collapse(read(README));
    for (const form of Object.values(FORMS)) assert.ok(flat.includes(`"${form}"`), `${README} lacks "${form}"`);
  });

  test(`${RECALC_SKILL}, ${CHECKIN} and ${PREVIEW_APPLY}: pain goes to the gentler swap or skipping the exercise`, () => {
    assert.match(collapse(read(RECALC_SKILL)), /For worse, sharp, increasing or lingering pain, say plainly: stop that exercise; take its gentler swap or skip it\./);
    const checkin = collapse(read(CHECKIN));
    assert.match(checkin, /pain rule still holds \(stop any exercise that hurts and take its gentler swap or skip it today\)/);
    assert.match(checkin, /\*\*Active pain hold answered "Worse"\*\*:[^|]*take its gentler swap or skip it today/);
    const summary = item(read(PREVIEW_APPLY), '- When pain came up:', PREVIEW_APPLY);
    assert.match(summary, /all three sentences/);
    assert.match(summary, /take its gentler swap, never option 1 of a SWAP line marked "gentler:" or "none gentler"/);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// D-096 (2): the build-back after a pain hold

describe('D-096: the build-back after a pain hold closes about half the remaining gap per step up', () => {
  // The share the engine applies: the rules key once it is there (D-097: values from the rules), else the constant.
  // Below a higher ceiling that a break's re-entry set, the re-entry's one step at a time still applies (decide.mjs
  // setCeiling), which the texts name as the exception.
  const rules = JSON.parse(read('data/rules.json'));
  const fromRules = rules.parameters?.['progression.painBuildBackShareBp']?.value;
  const fromEngine = /const PAIN_BUILD_BACK_SHARE_BP = (\d+);/.exec(read('engine/progress/decide.mjs'))?.[1];
  const share = Number(fromRules ?? fromEngine);
  const words = 'each session that earns a step up closes about half the remaining gap to that weight, at least one weight step, never past it';

  test('the engine closes half the gap (5000 bp), the share the wording below says', () => {
    assert.equal(share, 5000, `the build-back share is ${share} bp: the texts below say "half"`);
  });

  test(`${PREVIEW_APPLY} section 6: "Building back after pain" and the PAIN_BETTER / PAIN_GONE row`, () => {
    const preview = read(PREVIEW_APPLY);
    const back = item(preview, '- **Building back after pain**', PREVIEW_APPLY);
    assert.ok(back.includes(words), back);
    assert.doesNotMatch(back, /builds back step by step/);
    assert.match(back, /never "a step at a time"/);
    assert.match(back, /already building back from a break to a higher weight, it keeps that build-back's one step at a time/);
    const row = item(preview, '| `OVERLAY_ADDED`, `OVERLAY_REVERSED` |', PREVIEW_APPLY);
    assert.match(row, /`PAIN_BETTER` or `PAIN_GONE`, the hold ends and the weight builds back toward its weight before the hold: each session that earns a step up closes about half the remaining gap to it, at least one weight step, never past it;/);
  });

  test(`${ENGINE_DOC}: \`base\` with \`buildsBack\``, () => {
    const base = item(read(ENGINE_DOC), '- `base` (`from`, `to`)', ENGINE_DOC);
    assert.ok(base.includes(words), base);
    assert.doesNotMatch(base, /lighter weight one step at a time/);
    assert.match(base, /a break's build-back had already set, one step at a time/);
  });

  test(`${CHECKIN}: the "Better" answer of a pain-hold question`, () => {
    const better = item(read(CHECKIN), '| Better |', CHECKIN);
    assert.match(better, /about half the gap at each step up/);
    assert.doesNotMatch(better, /step by step/);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// R-04-040: the custom-exercise consent

describe('R-04-040: the custom-exercise consent states the type is fixed and the exercise cannot be deleted (H-EX-6)', () => {
  test(`${BUILDING} section 7`, () => {
    const custom = collapse(section(read(BUILDING), '7. ', BUILDING));
    assert.match(custom, /created in their Hevy account with an exercise type, the way Hevy logs its sets/);
    assert.match(custom, /that type can never be edited afterwards, not even in the app/);
    assert.match(custom, /the API cannot delete it \(only the app can\)/);
    assert.match(custom, /free accounts are capped at 7 custom exercises/);
  });
});

describe('R-04-040: the consent names the exercise\'s own type, from the engine\'s customType (H-EX-2, H-EX-6, D-015)', () => {
  const custom = section(read(BUILDING), '7. ', BUILDING);
  const flat = collapse(custom);
  /** The `customType` table rows of building.md section 7 (its header row left out): type to the words to say. */
  const rows = new Map([...custom.matchAll(/^\| `(\w+)` \| ([^|]+?) \|$/gm)].filter((m) => m[2] !== 'Say').map((m) => [m[1], m[2]]));

  test('the engine gives customType on catalog-sync\'s unavailable items and exercise-search\'s hits, and type on a template write', () => {
    const view = read('engine/commands/_view.mjs');
    assert.match(view, /export function customTypeOf\(entry, record, taxonomy\)/);
    assert.match(view, /return buildCustomTemplateBody\(entry, taxonomy\)\.exercise\.exercise_type;/);
    assert.match(read('engine/commands/catalog-sync.mjs'), /const customType = customTypeOf\(entry, record, taxonomy\);\s*return \{ entryId, reason: record\.reason, \.\.\.\(customType === null \? \{\} : \{ customType \}\) \};/);
    assert.match(read('engine/commands/exercise-search.mjs'), /return customType === null \? hit : \{ \.\.\.hit, customType \};/);
    assert.match(read('engine/commands/plan-preview.mjs'), /\.\.\.\(e\.kind === 'template' \? \{ type: customWriteType\(p\.requests\[i\]\) \} : \{\}\)/);
  });

  test(`${BUILDING} section 7 has words for every type Hevy can create, and for no other`, () => {
    assert.deepEqual([...rows.keys()].sort(), [...CREATABLE_TYPES].sort());
    for (const [type, words] of rows) assert.ok(words.trim().length > 0, `no words for ${type}`);
  });

  test(`${BUILDING} section 7 names the exercise's own type from customType, never one of its own`, () => {
    assert.match(flat, /That `unavailable` item, and an `exercise-search` hit for the exercise, give `customType`: the exercise type it would be created with/);
    assert.match(flat, /name its own type from `customType` in these words \(never another type, and never one you work out yourself\)/);
    assert.match(flat, /An exercise with no `customType` cannot be created/);
    assert.doesNotMatch(flat, /for example weight and reps, reps only, or a timed hold/);
  });

  test(`${SAVING} section 7: the save option names the type of each custom exercise the writes create`, () => {
    const save = collapse(section(read(SAVING), '7. ', SAVING));
    assert.match(save, /adding "and the custom exercise E, logged as T \(a type that can never be changed\)" for each custom exercise the writes create: its `writes\[\]` row has `kind` `template`, and T is that row's `type` in the words of building\.md section 7/);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// SUPERSET_OUT_OF_ORDER (D-092, D-098)

describe('SUPERSET_OUT_OF_ORDER is explained with the scope and params the generator gives it (D-092, D-098)', () => {
  const source = read('engine/plan/generate.mjs');
  const emit = /finding\('SUPERSET_OUT_OF_ORDER', '(\w+)', \{([^}]*)\}, \{([^}]*)\}\)/.exec(source);
  const keys = (list) => [...list.matchAll(/(\w+):/g)].map((m) => m[1]);

  test('the generator emits it as a trade-off with scope {session, slots} and params {slot, entryId, ahead}', () => {
    assert.ok(emit, 'engine/plan/generate.mjs no longer emits SUPERSET_OUT_OF_ORDER in the form read here');
    assert.equal(emit[1], 'tradeoff');
    assert.deepEqual(keys(emit[2]), ['session', 'slots']);
    assert.deepEqual(keys(emit[3]), ['slot', 'entryId', 'ahead']);
  });

  test(`${ENGINE_DOC} section 5 documents every scope and params key`, () => {
    const doc = item(read(ENGINE_DOC), '- `SUPERSET_OUT_OF_ORDER`', ENGINE_DOC);
    for (const key of [...keys(emit[2]), ...keys(emit[3])]) assert.ok(doc.includes(`\`${key}\``), `${ENGINE_DOC} lacks \`${key}\``);
    assert.match(doc, /`tradeoff`/);
    assert.match(doc, /the focus below its target \(D-098\)/);
    assert.match(doc, /unpairing it by a route-2 edit would take the session over the cap/);
  });

  test(`${BUILDING} section 11 lists it as a trade-off and says what it means and what removes it`, () => {
    const codes = section(read(BUILDING), '11. ', BUILDING);
    assert.match(collapse(codes), /\*\*Trade-offs and information\*\*[^*]*`SUPERSET_OUT_OF_ORDER`/);
    const text = item(codes, '**`SUPERSET_OUT_OF_ORDER`**', BUILDING);
    assert.match(text, /`params\.slot` the exercise moved, `params\.ahead` the bigger lifts it now comes before/);
    assert.match(text, /a muscle below its weekly minimum, the focus below its target or a decision open/);
    assert.match(text, /Name the exercises by their summary names/);
    assert.match(text, /never suggest unpairing it with a route-2 edit, which would take the session over the cap/);
  });
});
