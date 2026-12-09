// recalculate-plan's wording of what the engine now prints for the Stage 6 close-out (D-082, D-083, D-084; findings
// p3-advanced/closeout/N16, N17 and p4-pounds/coach/P4-02). The engine changed; these tests hold the skill's preview
// reference and the shared engine reference to it, so the skill presents what the engine gives, by the engine's own
// fields, and never derives a number it does not give.
//
// - N17 (D-083): RESTRUCTURE_SHORTER also lays out "Fewer sets" (`FEWER_SETS`), which keeps every exercise in its
//   session and trims working sets evenly. The layouts are read from engine/commands/recalc-preview.mjs
//   (`layoutVariants`) and their labels from the preview's own `proposalsOf`, so a layout the engine adds cannot
//   reach the user unnamed, and the references name each one by label and id in the engine's order.
// - N16 (D-084): when no layout fits at the lifter's pace, the layout closest to the cap is recommended whatever it
//   costs, its costs are stated before the user chooses, "Not now" is never recommended over it, and the proposal
//   carries `capQuestion` (raise the cap, or keep it). Its keys are read from a real `proposalsOf` view, and both
//   references document every one; the skill asks it with neither answer recommended.
// - P4-02 (D-082): a lift held at the heaviest weight of the user's equipment is described plainly (no next step
//   within the equipment; heavier weights unlock it), never as good news, and the PROGRESS_BEYOND row lists every
//   option decide gives that proposal (a linear track's SWITCH_TO_DOUBLE included), read from engine/progress/decide.mjs.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { proposalsOf } from '../../engine/commands/recalc-preview.mjs';

const REPO_ROOT = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
const PREVIEW_APPLY = '.claude/skills/recalculate-plan/reference/preview-apply.md';
const ENGINE_DOC = 'docs/skills/engine.md';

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

/** The section under `## <n>.` up to the next `## ` heading. */
function section(text, n, rel) {
  const start = text.search(new RegExp(`^## ${n}\\. `, 'm'));
  assert.ok(start >= 0, `${rel} has no section ${n}`);
  const rest = text.slice(start + 1);
  const next = rest.search(/^## /m);
  return next < 0 ? text.slice(start) : text.slice(start, start + 1 + next);
}

/** The list item, paragraph or table row that starts with `opening` (at a line start, after any indent), up to the
 * next item, row, heading or blank line at the same or a lower indent, white space collapsed. */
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

/** Asserts that each needle occurs in `text`, each after the one before it. */
function assertInOrder(text, needles, what) {
  let from = 0;
  for (const needle of needles) {
    const at = text.indexOf(needle, from);
    assert.ok(at >= 0, `${what}: ${JSON.stringify(needle)} missing, or out of the engine's order ${JSON.stringify(needles)}`);
    from = at + needle.length;
  }
}

/** The ids of the option helpers a source block calls (`const name = (...) => { ... option('ID', ...`). */
function helperOptionId(source, name) {
  const at = source.indexOf(`const ${name} = `);
  assert.ok(at >= 0, `no helper ${name}`);
  const m = /\boption\('([A-Z_]+)'/.exec(source.slice(at));
  assert.ok(m, `${name} makes no option`);
  return m[1];
}

// ---------------------------------------------------------------------------------------------------------------
// What the engine gives, read from its code.

const RECALC_PREVIEW = read('engine/commands/recalc-preview.mjs');
const DECIDE = read('engine/progress/decide.mjs');

/** RESTRUCTURE_SHORTER's layouts in the engine's order (`layoutVariants`), each a literal id or a variant function's. */
function shorterLayoutIds() {
  const fn = RECALC_PREVIEW.indexOf('function layoutVariants(');
  assert.ok(fn >= 0, 'recalc-preview.mjs has no layoutVariants');
  const start = RECALC_PREVIEW.indexOf("if (x.kind === 'RESTRUCTURE_SHORTER') {", fn);
  assert.ok(start >= 0, 'layoutVariants has no RESTRUCTURE_SHORTER branch');
  const block = RECALC_PREVIEW.slice(start, RECALC_PREVIEW.indexOf('return out;', start));
  const ids = [];
  for (const m of block.matchAll(/\bid: '([A-Z_]+)'|out\.push\((\w+)\(/g)) {
    if (m[1]) {
      ids.push(m[1]);
      continue;
    }
    const at = RECALC_PREVIEW.indexOf(`function ${m[2]}(`);
    assert.ok(at >= 0, `no function ${m[2]}`);
    const ret = /return \{ id: '([A-Z_]+)'/.exec(RECALC_PREVIEW.slice(at));
    assert.ok(ret, `${m[2]} returns no layout id`);
    ids.push(ret[1]);
  }
  return ids;
}

/** The option ids decide gives a PROGRESS_BEYOND, in its order, once each. */
function progressBeyondOptionIds() {
  const start = DECIDE.indexOf("} else if (spec.kind === 'PROGRESS_BEYOND') {");
  assert.ok(start >= 0, 'decide.mjs has no PROGRESS_BEYOND options');
  const block = DECIDE.slice(start + 1, DECIDE.indexOf('} else if', start + 1));
  const ids = [];
  for (const m of block.matchAll(/\boption\('([A-Z_]+)'|\b(\w+Option)\(/g)) {
    const id = m[1] ?? helperOptionId(DECIDE, m[2]);
    if (!ids.includes(id)) ids.push(id);
  }
  return ids;
}

const HEAD = { profile: { sessionCapMin: 60 }, prescription: { sessions: [], tracks: {} } };
const I = { db: { entries: new Map() } };

/** A RESTRUCTURE_SHORTER as the preview shows it, one passing layout per id, none fitting the 60-minute cap at pace 2.2;
 * the last is the closest and recommended. Synthetic (D-010). */
function shorterView(ids) {
  const options = ids.map((id, i) => {
    const longest = 90 - i * 5;
    return {
      id,
      validatorOk: true,
      effect: { generated: true, minutes: { A: Math.round(longest / 2.2) }, paced: { pace: 2.2, minutes: { A: longest }, fits: false }, removed: [] },
    };
  });
  const [view] = proposalsOf([{
    proposalId: 'pr-000000000084', kind: 'RESTRUCTURE_SHORTER', scope: {},
    reason: { code: 'OVER_TIME_CAP', params: { share: 1, pace: 2.2, sessions: { A: { loggedMin: 121, estimatedMin: 55 } } } },
    options, recommended: ids.at(-1),
  }], HEAD, I, []);
  return view;
}

const LAYOUT_IDS = shorterLayoutIds();
const VIEW = shorterView(LAYOUT_IDS);
const LAYOUTS = VIEW.options.map((o) => ({ id: o.id, label: o.label }));

const PREVIEW = section(read(PREVIEW_APPLY), 3, PREVIEW_APPLY);
const ENGINE = section(read(ENGINE_DOC), 5, ENGINE_DOC);
// Read in each test, so a missing item fails that test alone.
const SHORTER_ROW = () => item(PREVIEW, '| `RESTRUCTURE_SHORTER` |', PREVIEW_APPLY);
const SHORTER = () => item(PREVIEW, '- `RESTRUCTURE_SHORTER`:', PREVIEW_APPLY);
const CAP_QUESTION = () => item(PREVIEW, '- A `RESTRUCTURE_SHORTER` with `capQuestion`', PREVIEW_APPLY);
const ENGINE_SHORTER = () => item(ENGINE, "- A `RESTRUCTURE_SHORTER` proposal's", ENGINE_DOC);

// ---------------------------------------------------------------------------------------------------------------
// N17 (D-083): "Fewer sets".

describe('a time restructure\'s layouts, "Fewer sets" among them, are named as the engine gives them (D-083, N17)', () => {
  test('the engine lays out "Fewer sets" for a time restructure, as this reading expects', () => {
    assert.ok(LAYOUT_IDS.includes('FEWER_SETS'), `RESTRUCTURE_SHORTER's layouts: ${LAYOUT_IDS.join(', ')}`);
    assert.deepEqual(LAYOUTS.map((l) => l.id), LAYOUT_IDS);
    assert.equal(LAYOUTS.find((l) => l.id === 'FEWER_SETS').label, 'Fewer sets');
  });

  test(`${PREVIEW_APPLY}: the RESTRUCTURE_SHORTER row names every layout by its label and id, in the engine's order`, () => {
    assertInOrder(SHORTER_ROW(), LAYOUTS.map((l) => `"${l.label}" (\`${l.id}\`)`), 'the row');
  });

  test(`${PREVIEW_APPLY}: the RESTRUCTURE_SHORTER rule presents every layout in the engine's order, "Fewer sets" keeping every exercise`, () => {
    assertInOrder(SHORTER(), LAYOUTS.map((l) => `"${l.label}" (\`${l.id}\`)`), 'the rule');
    assert.match(SHORTER(), /"Fewer sets" \(`FEWER_SETS`\) keeps every exercise in its session \(its `removed` is empty\)/);
    assert.match(SHORTER(), /trims working sets evenly[^.]*never below the planner's minimum[^.]*never adding one/);
    assert.match(SHORTER(), /for "Fewer sets", the sets it takes: `volume\.setsBefore` and `setsAfter`, and the muscles in `lowered`/,
      'its cost is the sets it takes, from the option\'s own volume');
  });

  test(`${ENGINE_DOC}: the RESTRUCTURE_SHORTER item lists every layout by id and label, in the engine's order`, () => {
    assertInOrder(ENGINE_SHORTER(), LAYOUTS.map((l) => `\`${l.id}\` ("${l.label}"`), 'the engine reference');
    assert.match(ENGINE_SHORTER(), /`FEWER_SETS` \("Fewer sets": every exercise stays in its session, so its `removed` is empty/);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// N16 (D-084): the closest layout, its costs, and the cap question.

describe('when no layout fits, the closest is recommended with its costs and the cap question (D-084, N16)', () => {
  const q = VIEW.capQuestion;

  test('the preview carries the cap question beside the closest layout, neither answer recommended, as this reading expects', () => {
    assert.equal(VIEW.recommended, LAYOUT_IDS.at(-1));
    assert.ok(q, 'no layout fits, so the proposal carries capQuestion');
    assert.deepEqual(q.options.map((o) => o.id), ['RAISE_CAP', 'KEEP_CAP']);
    assert.equal(q.recommended, null);
    assert.ok(q.options.find((o) => o.id === 'RAISE_CAP').profileChanges, 'raising the limit carries its profile change');
  });

  test(`${ENGINE_DOC} documents capQuestion with every key it and its options carry`, () => {
    const fields = item(ENGINE, '- **Preview** (', ENGINE_DOC);
    assert.ok(fields.includes('`capQuestion`'), 'the preview\'s proposal fields name capQuestion');
    const keys = [...Object.keys(q), ...new Set(q.options.flatMap((o) => Object.keys(o).filter((k) => k !== 'id'))), ...q.options.map((o) => o.id)];
    for (const key of keys) assert.ok(ENGINE_SHORTER().includes(`\`${key}\``), `${ENGINE_DOC}: capQuestion's \`${key}\``);
    assert.ok(ENGINE_SHORTER().includes(`\`${q.kind}\``), `its kind, ${q.kind}`);
    for (const key of Object.keys(q.options.find((o) => o.id === 'RAISE_CAP').profileChanges)) {
      assert.ok(ENGINE_SHORTER().includes(key), `RAISE_CAP's profileChanges.${key}`);
    }
  });

  test(`${PREVIEW_APPLY} asks the cap question by its own fields, every number its own`, () => {
    for (const key of Object.keys(q).filter((k) => k !== 'kind' && k !== 'options')) {
      assert.ok(CAP_QUESTION().includes(`\`${key}\``), `capQuestion's \`${key}\`: ${CAP_QUESTION()}`);
    }
    for (const key of new Set(q.options.flatMap((o) => Object.keys(o).filter((k) => k !== 'id')))) {
      assert.ok(CAP_QUESTION().includes(`\`${key}\``), `an option's \`${key}\``);
    }
    for (const o of q.options) assert.ok(CAP_QUESTION().includes(`\`${o.id}\``), o.id);
    assert.match(CAP_QUESTION(), /never work one out/);
    assert.match(CAP_QUESTION(), /same AskUserQuestion call as the layouts/);
  });

  test(`${PREVIEW_APPLY}: neither answer is marked recommended, "Keep" comes first, and a time-out keeps the limit`, () => {
    assert.match(CAP_QUESTION(), /Neither answer is recommended \(`recommended` is null: a longer session is the user's call\)/);
    assert.match(CAP_QUESTION(), /"Keep" \(`KEEP_CAP`\) goes first, since a question that times out can be submitted with its first option/);
    assert.match(CAP_QUESTION(), /a timed-out, empty or away-submitted answer keeps the limit/);
  });

  test('"Raise" goes into the answers\' profileChanges with no decision for the proposal, then the preview runs again', () => {
    assert.match(CAP_QUESTION(), /"Raise" \(`RAISE_CAP`\): write its `profileChanges` into the answers' `profileChanges`, record no decision for the proposal/);
    assert.match(CAP_QUESTION(), /preview again/);
    assert.match(ENGINE_SHORTER(), /"Raise" goes into the answers' `profileChanges` as given, with no decision for the proposal/);
  });

  test('the closest layout is recommended whatever it costs, its costs come before the choice, and "Not now" never over it', () => {
    for (const [what, text] of [[PREVIEW_APPLY, SHORTER()], [ENGINE_DOC, ENGINE_SHORTER()]]) {
      assert.match(text, /`fits`[^]*before any recommendation/, what);
      assert.match(text, /closest to the limit at (that|their) pace, whatever it costs \(D-084/, what);
      assert.match(text, /muscle its `decisions` take below the weekly minimum/, what);
      assert.match(text, /exercise in its `removed`/, what);
      assert.match(text, /before the user chooses/i, what);
      assert.match(text, /"Not now" \(the plan (stays )?as it is, further past the limit\)[^.]*never[^.]*recommended over/, what);
    }
    assert.match(SHORTER(), /Keep it first, marked Recommended, as the engine gives it/);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// P4-02 (D-082): the ceiling hold.

describe('a lift held at the heaviest weight is described plainly, never as good news (D-082, P4-02)', () => {
  const row = () => item(PREVIEW, '| `PROGRESS_BEYOND` |', PREVIEW_APPLY);
  const hold = () => item(PREVIEW, '**The ceiling hold**', PREVIEW_APPLY);
  const blocked = () => item(ENGINE, '- `recommended` can name a blocked option', ENGINE_DOC);

  test('"good news" is named only to forbid it', () => {
    for (const [what, text] of [[PREVIEW_APPLY, collapse(read(PREVIEW_APPLY))], [ENGINE_DOC, collapse(read(ENGINE_DOC))]]) {
      for (const m of text.matchAll(/good news/gi)) {
        const before = text.slice(Math.max(0, m.index - 60), m.index);
        assert.match(before, /\bnever\b/i, `${what}: "...${before}${m[0]}" asks for good news`);
      }
    }
  });

  test('the PROGRESS_BEYOND row lists every option decide gives that proposal, SWITCH_TO_DOUBLE included', () => {
    const ids = progressBeyondOptionIds();
    assert.ok(ids.includes('SWITCH_TO_DOUBLE'), `decide's PROGRESS_BEYOND options: ${ids.join(', ')}`);
    assertInOrder(row(), ids.map((id) => `\`${id}\``), 'the PROGRESS_BEYOND row');
    assert.match(row(), /`SWITCH_TO_DOUBLE` \(only for an exercise with fixed reps: the same weight with a rep range to climb/);
  });

  test(`${PREVIEW_APPLY}: the ceiling hold states the trade-off plainly, from the reason's own numbers`, () => {
    assert.match(hold(), /no next step within their equipment/);
    assert.match(hold(), /the reason's `load`, as given/);
    assert.match(hold(), /`top`, when the reason gives it/);
    assert.match(hold(), /heavier weights unlock it \(a check-in equipment change: heavier dumbbells, for example, or a gym\)/);
    assert.match(hold(), /Never call it good news/);
    assert.match(hold(), /no slower tempo, paused reps or reps past the top/, 'no lever the planner has no rule for');
  });

  test(`${ENGINE_DOC}: a proposal whose options all fail suggests nothing, and the ceiling hold is said plainly`, () => {
    assert.match(blocked(), /no option passes at all/);
    assert.match(blocked(), /`PROGRESS_BEYOND` at the heaviest weight/);
    assert.match(blocked(), /no next step within the user's equipment/);
    assert.match(blocked(), /heavier weights unlock it/);
    assert.match(blocked(), new RegExp(escapeRegExp('`plan.md` names no suggestion')));
  });
});
