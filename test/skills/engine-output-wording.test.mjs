// The skills' wording of what the engine now prints and writes (Stage 6 last round: p3-advanced/last/N8, N9 and N16,
// p7-local-only/final/FR-02, P1L-01). The engine changed; these tests hold the skill and shared-doc text to it, so the
// skills quote the engine's fields and notes and never derive what they do not give.
//
// - N9: under an easy week or a pain hold the exercise note says "Lighter" only when the weight went down, else
//   "Easier", and "this week" only for an easy week, else "for now" (engine/notes/render.mjs `overlayState`). The
//   recalculate-plan preview reference must name every one of those marks, as data/notes/en.json gives them, and its
//   changelog wording for a pain hold must not say "this week".
// - N8 and N16: a generated layout option now prints `removed` (the exercises it takes out of a session) and, on a
//   `RESTRUCTURE_SHORTER` option at a known pace, `paced` ({pace, minutes, fits}). The keys are read from optionView
//   in engine/commands/recalc-preview.mjs, so a key the engine adds there cannot reach the skill undocumented. The skill
//   names every removed exercise before the user chooses, and says before any recommendation when no option fits.
// - FR-02: a local-only plan's big step is a line the lifter takes alone (data/notes/en.json `progress.coarseLocal`),
//   never "asks first"; only a ceiling line waits for a swap. build-plan's local-only hand-over must say so with a line
//   of the engine's template, as recalculate-plan's preview reference does.
// - P1L-01: the routine note names the lifts the ramp sets go before. build-plan's explanation must describe the warm-up
//   line exactly as renderRoutineNote writes it: its example is rendered here from the shipped database, rules and
//   taxonomy, and its other forms (one ramp set at a short cap, no loaded compound, written ramp sets) are checked
//   against the phrases and against renders at the cap it states.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { loadDatabase, loadTaxonomy } from '../../engine/db/load.mjs';
import { renderRoutineNote } from '../../engine/notes/render.mjs';
import { loadRules } from '../../engine/rules/load.mjs';

const REPO_ROOT = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
const PREVIEW_APPLY = '.claude/skills/recalculate-plan/reference/preview-apply.md';
const BUILDING = '.claude/skills/build-plan/reference/building.md';
const SAVING = '.claude/skills/build-plan/reference/saving.md';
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

/** The list item or table row that starts with `opening` (at a line start, after any indent), up to the next item, row,
 * heading or blank line at the same or a lower indent. */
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

const EN = JSON.parse(read('data/notes/en.json')).phrases;

/** A regular expression for a phrase template: each `{placeholder}` matches any text within one sentence. */
function templatePattern(template) {
  return new RegExp(template.split(/\{[A-Za-z]+\}/).map(escapeRegExp).join('[^"]+?'));
}

// ---------------------------------------------------------------------------------------------------------------
// N9: the marks a note carries under an easy week or a pain hold.

describe(`${PREVIEW_APPLY}: the notes' marks under an easy week or a pain hold (p3-advanced/last/N9)`, () => {
  const doc = read(PREVIEW_APPLY);
  const diff = section(doc, 6, PREVIEW_APPLY);
  const bullet = item(diff, '- **An easy week or a pain hold**', PREVIEW_APPLY);
  const marks = Object.keys(EN).filter((key) => /^extra\.(lighter|easier)(ForNow)?$/.test(key));
  const holds = Object.keys(EN).filter((key) => /^progress\.paused/.test(key));

  test('the phrasebook gives the four DO-line marks and the two hold-steady lines this reading expects', () => {
    assert.deepEqual(marks.sort(), ['extra.easier', 'extra.easierForNow', 'extra.lighter', 'extra.lighterForNow']);
    assert.deepEqual(holds.sort(), ['progress.paused', 'progress.pausedEasier']);
  });

  for (const key of [...marks, ...holds]) {
    test(`quotes ${key} ("${EN[key]}") as the note writes it`, () => {
      assert.ok(bullet.includes(EN[key]), `the easy-week bullet does not quote "${EN[key]}": ${bullet}`);
    });
  }

  test('says "lighter" only where the weight went down, and "this week" only for an easy week', () => {
    assert.match(bullet, /"lighter" only where the weight is lower/i);
    assert.match(bullet, /"this week" only for an easy week/i);
    assert.match(bullet, /whatever its weight/, 'the `lighter: true` flag is not read as a lower weight');
  });

  test('the changelog wording of a pain hold quotes the "for now" marks and never "this week"', () => {
    const row = item(diff, '| `PAIN_HOLD` |', PREVIEW_APPLY);
    assert.ok(row.includes(EN['extra.lighterForNow']) && row.includes(EN['extra.easierForNow']), row);
    assert.doesNotMatch(row, /this week/i);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// N8 and N16: what a generated layout option prints.

/** The keys optionView prints for a generated option (`effect.generated === true && ... ? { <key>: ... }`). */
function generatedOptionKeys() {
  const source = read('engine/commands/recalc-preview.mjs');
  const start = source.indexOf('function optionView(');
  assert.ok(start >= 0, 'recalc-preview.mjs has no optionView');
  const body = source.slice(start, source.indexOf('\n}\n', start));
  return [...body.matchAll(/effect\.generated === true && [^?]+\? \{ (\w+):/g)].map((m) => m[1]);
}

/** The keys a function's object literal is built with, after `marker` in its source. */
function literalKeys(file, fn, marker) {
  const source = read(file);
  const start = source.indexOf(`function ${fn}(`);
  assert.ok(start >= 0, `${file} has no ${fn}`);
  const at = source.indexOf(marker, start);
  assert.ok(at >= 0, `${fn} has no ${JSON.stringify(marker)}`);
  const literal = source.slice(at + marker.length, source.indexOf('}', at));
  return [...literal.matchAll(/(?:^|,)\s*(\w+)\s*(?=[:,]|$)/g)].map((m) => m[1]);
}

describe('a generated layout option names what it removes and its fit at the logged pace (p3-advanced/last/N8, N16)', () => {
  const keys = generatedOptionKeys();
  const pacedKeys = literalKeys('engine/progress/recalculate.mjs', 'pacedMinutes', 'return {');
  const removedKeys = literalKeys('engine/commands/recalc-preview.mjs', 'withRemoved', 'removed.push({');
  const preview = section(read(PREVIEW_APPLY), 3, PREVIEW_APPLY);
  const layouts = item(preview, "- A new layout's options", PREVIEW_APPLY);
  const shorter = item(preview, '- `RESTRUCTURE_SHORTER`:', PREVIEW_APPLY);
  const engine = section(read(ENGINE_DOC), 5, ENGINE_DOC);
  const generated = item(engine, '- A generated option (a restructure', ENGINE_DOC);
  const engineShorter = item(engine, "- A `RESTRUCTURE_SHORTER` proposal's", ENGINE_DOC);

  test('the engine prints removed and paced on a generated option, as this reading expects', () => {
    assert.ok(keys.includes('removed') && keys.includes('paced'), `optionView's generated keys: ${keys.join(', ')}`);
    assert.deepEqual(pacedKeys, ['pace', 'minutes', 'fits']);
    assert.deepEqual(removedKeys, ['session', 'entryId', 'name']);
  });

  for (const key of keys) {
    test(`${ENGINE_DOC} and ${PREVIEW_APPLY} document \`${key}\``, () => {
      const span = `\`${key}\``;
      assert.ok(generated.includes(span) || engineShorter.includes(span), `${ENGINE_DOC} section 5 does not document ${span}`);
      assert.ok(layouts.includes(span), `${PREVIEW_APPLY} "A new layout's options" does not document ${span}`);
    });
  }

  test('removed: each of its fields is documented, and every exercise is named before the user chooses', () => {
    for (const key of removedKeys) assert.ok(generated.includes(`\`${key}\``), `${ENGINE_DOC}: removed's \`${key}\``);
    for (const text of [generated, layouts]) {
      assert.match(text, /`removed`[^]*before the user chooses/);
      assert.match(text, /never (say it leaves )?the plan/, 'an exercise leaving one session is not said to leave the plan');
    }
    assert.ok(layouts.includes('`session`') && layouts.includes('`name`'), layouts);
  });

  test('paced: each of its fields is documented, and when none fits the skill says so before any recommendation', () => {
    for (const text of [shorter, engineShorter]) {
      assert.ok(text.includes('`paced`'), text);
      for (const key of pacedKeys) assert.ok(text.includes(`\`${key}\``), `paced's \`${key}\`: ${text}`);
      assert.match(text, /`fits`[^]*before any recommendation/);
      assert.match(text, /"Not now"/, 'keeping the plan as it is is named as a way when no layout fits');
    }
    assert.match(shorter, /longest session/, 'each option is said against the limit by its longest session at the pace');
  });

  test('the RESTRUCTURE_SHORTER row names no "fewer sets" layout the engine does not build', () => {
    const row = item(preview, '| `RESTRUCTURE_SHORTER` |', PREVIEW_APPLY);
    assert.doesNotMatch(row, /fewer sets/);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// FR-02: a local-only plan's big step.

describe(`${SAVING}: a local-only plan's big step is the lifter's to take (p7-local-only/final/FR-02)`, () => {
  const handover = section(read(SAVING), 11, SAVING);
  const local = handover.slice(handover.indexOf('**A local-only plan**'));
  const itemThree = item(local, '- Item 3:', SAVING);
  const bigStep = templatePattern(EN['progress.coarseLocal']);

  test('gives a big-step line of the engine\'s local-only template, as recalculate-plan does', () => {
    assert.match(itemThree, bigStep, `no line of "${EN['progress.coarseLocal']}" in: ${itemThree}`);
    const recalc = item(section(read(PREVIEW_APPLY), 3, PREVIEW_APPLY), '- In a local-only plan', PREVIEW_APPLY);
    assert.match(recalc, bigStep);
    assert.match(itemThree, /a big step included/);
  });

  test('only a ceiling line waits for a swap; a big step never waits for a question', () => {
    assert.doesNotMatch(itemThree, /asks first or looks for a next step/);
    assert.match(itemThree, /never says `recalculate-plan` asks first/);
    assert.match(itemThree, /Only a ceiling line \([^)]*looks for a next step[^)]*\) waits/);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// P1L-01: the warm-up line, as the routine note renders it.

describe(`${BUILDING}: the warm-up is described as the routine note writes it (P1L-01)`, () => {
  const building = read(BUILDING);
  const start = building.indexOf('4. **Session time and warm-up.**');
  const end = building.indexOf('5. **Trade-offs.**', start);
  assert.ok(start >= 0 && end > start, `${BUILDING}: section 9 item 4 not found`);
  const warmup = collapse(building.slice(start, end));

  const taxonomy = loadTaxonomy({ root: REPO_ROOT });
  const db = loadDatabase({ root: REPO_ROOT }, taxonomy);
  const R = loadRules({ root: REPO_ROOT });
  // No personal marker can match the neutral plan name, so the name check passes with an empty marker set.
  const markers = { phrases: [], freeTokens: new Set(), freeText: [] };
  const context = (capMin) => ({
    planName: 'Plan', noteVersion: 1, fullBodyPlan: true, warmupSets: false, phrasebook: null,
    R, markers, db, taxonomy, profile: { sessionCapMin: capMin },
  });
  // The routine note's warm-up line (its second line, 10.3) for a session of these entries in this order.
  const line = (entryIds, capMin) => renderRoutineNote({ slots: entryIds.map((entryId) => ({ entryId })) }, context(capMin)).lines[1];
  const title = (id) => db.entries.get(id).hevy.title;
  // The item's example: an upper-body isolation lift before the first upper compound (session C of the p1 record).
  const EXAMPLE = ['single_leg_press', 'dumbbell_lateral_raise', 'machine_chest_press', 'machine_row'];

  test('its example line is the line the routine note renders for its example session', () => {
    const rendered = line(EXAMPLE, 60);
    assert.ok(warmup.includes(`"${rendered}"`), `the item does not quote the rendered line "${rendered}": ${warmup}`);
    for (const id of EXAMPLE) assert.ok(warmup.includes(title(id)), `the example session's ${title(id)} is not named`);
    assert.ok(!rendered.includes(title('dumbbell_lateral_raise')), 'the isolation lift takes no ramp set');
  });

  test('the one-ramp-set form holds at the cap it states, and not above it', () => {
    const one = EN['routine.warmupOne'].split('{lifts}')[0];
    const stated = one.slice(one.indexOf('then')).trim();
    assert.ok(warmup.includes(`"${stated} ..."`), `the item does not quote "${stated} ...": ${warmup}`);
    const cap = /At a session cap of (\d+) minutes or less the line reads "then 1 light ramp set/.exec(warmup);
    assert.ok(cap, 'the item states the cap of the one-ramp-set form');
    const capMin = Number(cap[1]);
    assert.ok(line(EXAMPLE, capMin).includes(stated), `at ${capMin} minutes the note says "${stated}"`);
    assert.ok(!line(EXAMPLE, capMin + 1).includes(stated), `above ${capMin} minutes the note does not say "${stated}"`);
  });

  // D-097: the phrases state the shipped rules' time.generalWarmupSec through {minutes}; the item quotes them filled.
  test('the no-compound and written-ramp forms are quoted as the phrases give them', () => {
    const minutes = (text) => text.replace('{minutes}', String(R.get('time.generalWarmupSec') / 60));
    const easy = line(['dumbbell_lateral_raise', 'back_extension', 'bodyweight_calf_raise'], 60);
    assert.equal(easy, minutes(EN['routine.warmupEasy']));
    assert.ok(warmup.includes(`"${minutes(EN['routine.warmupEasy'])}"`), warmup);
    assert.ok(warmup.includes(`"${minutes(EN['routine.warmupSets'])}"`), warmup);
  });

  test('a bodyweight exercise or an isolation lift earlier in the session takes none, as the note renders it', () => {
    assert.match(warmup, /isolation lift[^.]*bodyweight exercise[^.]*takes none/);
    const rendered = line(['back_extension', 'single_leg_press', 'machine_chest_press'], 60);
    assert.ok(!rendered.includes(title('back_extension')) && rendered.includes(title('single_leg_press')), rendered);
  });

  test('the old wording that sent the ramp sets to the first lift of each half is gone', () => {
    assert.ok(!warmup.includes('first upper-body and first lower-body lift'), warmup);
    for (const m of warmup.matchAll(/first upper-body lift|wherever that comes/g)) {
      assert.match(warmup.slice(Math.max(0, m.index - 60), m.index), /never/, `"${m[0]}" is used, not refused`);
    }
  });
});
