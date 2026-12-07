// The skills' wording of the Stage 7 audit's skill-text rows (REQUIREMENTS R-01-033, R-04-046, R-04-075, R-07-064,
// R-07-128, R-09-004, R-09-042, R-09-071) and the live-status scan's reconcile.md:30 finding. Where the engine decides
// what the skill may say, the expected words are read from the engine (its source, a render, or a generator run on the
// shipped database and rules), so the text and the engine cannot drift apart unnoticed.
//
// - R-01-033: both skills plan no diet or supplements, and a request for one gets a short statement that this planner
//   does not plan them: a standing rule of each SKILL.md (BRIEF §1 "Out of scope").
// - R-04-046: the build hand-over says that sharing shows the notes, that a public profile lets other Hevy users browse
//   the routines, and that Private Profile limits that (PLATFORM-FACTS H-APP-10).
// - R-04-075: no AskUserQuestion call of the build interview holds more than 4 questions (CC-AQ-1); batch (f) was the
//   one that could reach 5.
// - R-07-064: batch (f) asks a question only when its answer can change this user's plan. Recovery and Work add the
//   conservative reasons `poor_recovery` and `physical_job` (DESIGN 8.12), which change nothing once another reason
//   other than `returning` holds; the conditions the interview names are checked here against the generator. Existing
//   cardio is asked exactly when a cardio answer can change a plan under the shipped rules.
// - R-07-128: each starting weight names the set or lift it came from: plan-generate's `basedOn` (its keys read from
//   the command's source) is documented in docs/skills/engine.md and used by building.md section 12.
// - R-09-004: recalculate-plan names the plan it uses on every path, the fixed nothing-new line included.
// - R-09-042: a swap request that changed nothing is told from the preview's `suggestions`, by every cause the engine
//   gives `NO_ELIGIBLE_SWAP` (read from recalculate.mjs), and `SWAP_ENTRY_BLOCKED`.
// - R-09-071: the reactive set cut (`VOLUME_DOWN`, option `REMOVE_SETS`) is a timed overlay that the run after it
//   expires reverses (`VOLUME_DOWN_EXPIRED`); preview-apply.md words it so, and quotes the note's mark as the renderer
//   writes it.
// - Live status, reconcile.md: the routine-level note's line states H-RT-9 as the gate-5 live check settled it
//   (2026-12-07, API part, consented in D-096): the API does not return the routine-level note.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { renderExerciseNote } from '../../engine/notes/render.mjs';
import { TIMED_OVERLAY_KINDS, VOLUME_DOWN_SETS_LESS, renderTrack, volumeDownOverlay } from '../../engine/progress/overlays.mjs';
import { canonical, generateShipped } from '../unit/generator-harness.test.mjs';
import { GRID, R, makeSlot, makeTrack } from '../unit/progress-harness.test.mjs';

const REPO_ROOT = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
const BUILD_SKILL = '.claude/skills/build-plan/SKILL.md';
const RECALC_SKILL = '.claude/skills/recalculate-plan/SKILL.md';
const INTERVIEW = '.claude/skills/build-plan/reference/interview.md';
const BUILDING = '.claude/skills/build-plan/reference/building.md';
const SAVING = '.claude/skills/build-plan/reference/saving.md';
const PREVIEW_APPLY = '.claude/skills/recalculate-plan/reference/preview-apply.md';
const RECONCILE = '.claude/skills/recalculate-plan/reference/reconcile.md';
const CHECKIN = '.claude/skills/recalculate-plan/reference/checkin.md';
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

/** The section under `## <heading>` (a number such as `9.` or a title such as `Standing rules`) up to the next `## `. */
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

/** The SKILL.md body (after the frontmatter). */
function bodyOf(text) {
  const lines = text.split('\n');
  const end = lines.indexOf('---', 1);
  return lines.slice(end + 1).join('\n');
}

/** The body of `function <name>(` in a source file, up to its closing brace at the start of a line. */
function functionBody(rel, name) {
  const source = read(rel);
  const start = source.indexOf(`function ${name}(`);
  assert.ok(start >= 0, `${rel} has no function ${name}`);
  return source.slice(start, source.indexOf('\n}\n', start));
}

/** A generated plan without its `generator` stamp, whose input hash differs whenever the profile does. */
function planOf(o) {
  const { generator, ...rest } = generateShipped(o).plan;
  assert.equal(typeof generator, 'object');
  return canonical(rest);
}

// ---------------------------------------------------------------------------------------------------------------
// R-01-033

describe('R-01-033: both skills plan no diet or supplements and say so when asked for one (BRIEF §1)', () => {
  for (const rel of [BUILD_SKILL, RECALC_SKILL]) {
    test(`${rel}: a standing rule states the limit and the short answer`, () => {
      const rules = collapse(section(bodyOf(read(rel)), 'Standing rules', rel));
      assert.match(rules, /\bno diet or supplements?\b/i, 'the standing rules do not rule out diet and supplement plans');
      assert.match(rules, /say in a sentence that this planner does not plan them/i, 'no short statement for a request');
    });
  }
});

// ---------------------------------------------------------------------------------------------------------------
// R-04-046

describe(`R-04-046: ${SAVING}: the hand-over's sharing point names Private Profile (PLATFORM-FACTS H-APP-10)`, () => {
  const sharing = item(section(read(SAVING), '11. ', SAVING), '9. **Sharing.**', SAVING);

  test('sharing a routine or the folder shows its notes, and a public profile lets other users browse the routines', () => {
    assert.match(sharing, /routine or the plan folder/);
    assert.match(sharing, /notes/);
    assert.match(sharing, /no account needed/);
    assert.match(sharing, /public profile lets other Hevy users browse its routines/);
  });

  test('Private Profile limits that to approved followers', () => {
    assert.match(sharing, /Private Profile[^.]*limits that to followers they approve/);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// R-04-075 and R-07-064

const NUMBER_WORDS = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6 };
const LIFESTYLE = { sleepStress: 'poor', physicalJob: true };

describe(`R-04-075: no AskUserQuestion call of ${INTERVIEW} asks more than 4 questions (CC-AQ-1)`, () => {
  const text = read(INTERVIEW);

  test('every batch that gives its question count gives 4 or fewer', () => {
    const counts = [...collapse(text).matchAll(/AskUserQuestion call with (one|two|three|four|five|six|\d+) questions/gi)].map((m) => m[1].toLowerCase());
    assert.ok(counts.length >= 2, `batches (a) and (c) state their counts; found ${counts.length}`);
    for (const word of counts) assert.ok((NUMBER_WORDS[word] ?? Number(word)) <= 4, `a call with ${word} questions`);
  });

  test('batch (f) puts at most 4 questions in its call and says so', () => {
    const batch = section(text, '9. ', INTERVIEW);
    const rows = batch.split('\n').filter((l) => /^\|/.test(l) && !/^\|\s*-/.test(l) && !/^\|\s*Question/.test(l));
    const extra = batch.split('\n').filter((l) => /^\s*-\s/.test(l) && /\(header `/.test(l));
    assert.ok(rows.length + extra.length <= 4, `batch (f) can ask ${rows.length} table questions and ${extra.length} more in one call`);
    assert.match(collapse(batch), /at most these 4, never more/);
  });
});

describe(`R-07-064: ${INTERVIEW} batch (f) asks Recovery and Work only when they can change the plan`, () => {
  const batch = collapse(section(read(INTERVIEW), '9. ', INTERVIEW));
  // Each condition the interview names, with a profile (generator-harness makeProfile options) that answers it.
  const BASE = { level: 'intermediate', goals: ['strength'], days: 3, planType: 'full_body', cap: 60 };
  const SKIPPED = [
    { words: /health-screen item answered yes or recorded as null \(declined, or still unsure/, profile: { ...BASE, screen: { heartCondition: true } } },
    { words: /health-screen item answered yes or recorded as null \(declined, or still unsure/, profile: { ...BASE, screen: { advisedToLimit: null } } },
    { words: /an injury recorded `severe`/, profile: { ...BASE, injuries: [{ region: 'knee', severity: 'severe', tags: [] }] } },
    { words: /an area `excluded` after surgery/, profile: { ...BASE, injuries: [{ region: 'shoulder', severity: 'excluded', tags: [] }] } },
    { words: /`adviceUnmapped`/, profile: { ...BASE, injuries: [{ region: 'knee', severity: 'mild', tags: [], adviceUnmapped: true }] } },
    { words: /age `Under 18`/, profile: { ...BASE, level: 'beginner', ageRange: 'under_18' } },
    { words: /age `65 or over` with experience `Beginner` or `Returning`/, profile: { ...BASE, level: 'beginner', ageRange: '65_plus' } },
    { words: /age `65 or over` with experience `Beginner` or `Returning`/, profile: { ...BASE, returning: true, ageRange: '65_plus' } },
  ];
  // Profiles with no conservative reason but a return from a break: there the answers can change the plan.
  const ASKED = [
    { name: 'no other reason', profile: { ...BASE, goals: ['mass'] } },
    { name: 'a return from a break alone', profile: { ...BASE, returning: true } },
    { name: '65 or over at an intermediate level', profile: { ...BASE, ageRange: '65_plus' } },
  ];

  test('the interview names each condition that leaves both out, and asks them after a return from a break alone', () => {
    for (const { words } of SKIPPED) assert.match(batch, words);
    assert.match(batch, /Leave both out when an earlier answer already keeps the plan conservative/);
    assert.match(batch, /A return from a break alone does not count: ask them then, and in every other case/);
  });

  for (const { words, profile } of SKIPPED) {
    test(`under ${words.source.replace(/\\/g, '')} (${canonical(profile.screen ?? profile.injuries ?? profile.ageRange ?? '')}) the answers change nothing in the plan`, () => {
      assert.equal(planOf({ ...profile, lifestyle: LIFESTYLE }), planOf(profile));
    });
  }

  for (const { name, profile } of ASKED) {
    test(`with ${name} the answers can change the plan, so they are asked`, () => {
      assert.notEqual(planOf({ ...profile, lifestyle: LIFESTYLE }), planOf(profile));
    });
  }
});

describe(`R-07-064, R-07-018: ${INTERVIEW} asks about existing cardio exactly when a cardio answer can change a plan`, () => {
  test('the shipped rules decide: no cardio question while high lower-body cardio changes nothing', () => {
    const profile = { level: 'intermediate', goals: ['mass'], days: 3, planType: 'full_body', cap: 60 };
    const canChange = planOf({ ...profile, lifestyle: { cardio: 'high_lower_body' } }) !== planOf(profile);
    const batch = section(read(INTERVIEW), '9. ', INTERVIEW);
    const asks = /\(header `Cardio`\)|\(`Cardio`\)/.test(batch);
    assert.equal(asks, canChange, canChange ? 'a cardio answer changes the plan, but batch (f) does not ask it' : 'batch (f) asks about cardio, which changes no plan');
  });
});

// ---------------------------------------------------------------------------------------------------------------
// R-07-128

describe('R-07-128: each starting weight names the set or the lift it came from (plan-generate `basedOn`)', () => {
  const PLAN_GENERATE = 'engine/commands/plan-generate.mjs';
  const assigned = (body) => [...body.matchAll(/\bout\.(\w+) =/g)].map((m) => m[1]);
  const basedOnKeys = assigned(functionBody(PLAN_GENERATE, 'basedOnOf'));
  const setBody = functionBody(PLAN_GENERATE, 'basisSetLine');
  const setKeys = [...[...setBody.matchAll(/const out = \{ (\w+):/g)].map((m) => m[1]), ...assigned(setBody)];

  test('the engine builds basedOn from a lift, a ratio, a set and a session count', () => {
    assert.deepEqual([...basedOnKeys].sort(), ['lift', 'ratio', 'sessions', 'set']);
    assert.deepEqual([...setKeys].sort(), ['date', 'load', 'metres', 'reps', 'rpe', 'seconds']);
  });

  test(`${ENGINE_DOC} lists basedOn on every load and documents each of its fields`, () => {
    const doc = collapse(read(ENGINE_DOC));
    assert.match(doc, /`loads\[\]` \(`slot`, `value`, `basis`, `basedOn`,/);
    for (const key of [...basedOnKeys, ...setKeys]) assert.match(doc, new RegExp(`\`${key}\``), `${key} is not documented`);
  });

  test(`${BUILDING} section 12 names the set, the sessions and the lift from basedOn, and labels an estimated ratio`, () => {
    const loads = collapse(section(read(BUILDING), '12. ', BUILDING));
    for (const field of ['basedOn.set', 'basedOn.sessions', 'basedOn.lift', 'basedOn.ratio']) {
      assert.ok(loads.includes(`\`${field}\``), `section 12 does not use ${field}`);
    }
    assert.match(loads, /`estimated_ratio`[^.]*planner's own estimate/);
    assert.match(loads, /never work out a ratio, a percentage or a converted weight/);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// R-09-004

describe(`R-09-004: ${RECALC_SKILL} names the plan it uses on every path`, () => {
  const body = collapse(bodyOf(read(RECALC_SKILL)));

  test('step 2 names the plan in the first message after the opener, whichever way it was picked', () => {
    assert.match(body, /Name the plan in use \(its `name`\) in your first message after the opener, on every path\./);
  });

  test('the nothing-new line carries the plan name', () => {
    assert.match(body, /say "Nothing new since your last run; <plan name> is up to date\."/);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// R-09-042

describe('R-09-042: a swap request that changed nothing is told from the preview\'s suggestions', () => {
  const swaps = functionBody('engine/progress/recalculate.mjs', 'applySwapRequests');
  // Every quoted value a `cause:` property of NO_ELIGIBLE_SWAP can take (`cause: entry ? 'a' : 'b'` gives both).
  const allCauses = [...new Set([...swaps.matchAll(/cause: ([^,}]*)/g)].flatMap((m) => [...m[1].matchAll(/'(\w+)'/g)].map((q) => q[1])))].sort();
  const preview = read(PREVIEW_APPLY);
  const requested = item(section(preview, '6. ', PREVIEW_APPLY), '- Requested swaps:', PREVIEW_APPLY);

  test('the engine gives NO_ELIGIBLE_SWAP these causes, a blocking check besides, and SWAP_ENTRY_BLOCKED', () => {
    assert.deepEqual(allCauses, ['harsher', 'no_pool_safe_swap', 'not_in_database', 'slot_not_found']);
    assert.match(swaps, /code: 'NO_ELIGIBLE_SWAP', params: \{ slot: slot\.key, cause: blockedBy \}/);
    assert.match(swaps, /code: 'SWAP_ENTRY_BLOCKED'/);
    assert.match(read('engine/commands/recalc-preview.mjs'), /suggestions: suggestionsOf\(/);
  });

  test(`${PREVIEW_APPLY} section 6 accounts for every swap request from changes or suggestions, by each cause`, () => {
    assert.match(requested, /every `SWAP` request of the answers file is either a swap in `changes` or a line in the preview's `suggestions`/);
    assert.match(requested, /`SWAP_ENTRY_BLOCKED`/);
    assert.match(requested, /`NO_ELIGIBLE_SWAP`/);
    for (const cause of allCauses) assert.ok(requested.includes(`\`${cause}\``), `cause ${cause} has no words`);
    assert.match(requested, /the code of a plan check/);
  });

  test('a kind none preview still tells why a request changed nothing', () => {
    assert.match(collapse(section(preview, '1. ', PREVIEW_APPLY)), /A kind `none` preview still carries `suggestions`/);
    assert.match(collapse(bodyOf(read(RECALC_SKILL))), /kind `none` without `pendingApply`: nothing to change; say so, and why a request changed nothing \(`suggestions`\)/);
    assert.match(collapse(read(CHECKIN)), /its `suggestions` say why none was made/);
  });

  test(`${ENGINE_DOC} documents suggestions on recalc-preview, with each cause`, () => {
    const doc = collapse(read(ENGINE_DOC));
    assert.match(doc, /preview, plus `notesOutdated` and `suggestions`/);
    const bullet = item(read(ENGINE_DOC), '- `suggestions[]`', ENGINE_DOC);
    for (const key of ['code', 'params', 'name?', 'entryName?']) assert.ok(bullet.includes(key), `suggestions row lacks ${key}`);
    for (const cause of allCauses) assert.ok(bullet.includes(`\`${cause}\``), `cause ${cause} is not documented`);
    assert.match(bullet, /`SWAP_ENTRY_BLOCKED`/);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// R-09-071

describe('R-09-071: the set cut (VOLUME_DOWN) is worded as the temporary overlay the engine builds', () => {
  const EN = JSON.parse(read('data/notes/en.json')).phrases;
  const preview = read(PREVIEW_APPLY);
  const recalc = read('engine/progress/recalculate.mjs');

  test('the engine: a timed overlay of one set fewer at the same load and effort, reversed with VOLUME_DOWN_EXPIRED', () => {
    assert.ok(TIMED_OVERLAY_KINDS.includes('VOLUME_DOWN'), 'VOLUME_DOWN is no longer a timed overlay');
    assert.match(recalc, /case 'REMOVE_SETS': return addVolumeDown\(/);
    assert.match(recalc, /'VOLUME_DOWN_EXPIRED'/);
  });

  test('a covered exercise renders one set fewer at its load and effort, and its note says "Easier for now."', () => {
    const track = makeTrack({ templateId: '7B8D84E8', grid: GRID.BAR, range: [6, 10], effort: [1, 2], load: 5000, target: 8 });
    const overlay = volumeDownOverlay({ id: 'ov-0009', tracks: [track.trackId], daysPerWeek: 3, appliedIn: 13, appliedAt: '2026-11-21T10:00:00Z', reason: { code: 'POOR_RECOVERY', params: {} } }, R);
    const rx = renderTrack(track, [overlay], R);
    assert.deepEqual([rx.sets, rx.load, rx.effort], [track.rx.sets - VOLUME_DOWN_SETS_LESS, track.rx.load, track.rx.effort]);
    const lines = renderExerciseNote(makeSlot({ key: 'A0', templateId: track.templateId, templateType: 'weight_reps' }), {
      entry: null, rx, unit: 'kg', swaps: [], instruction: null, cautionIds: [], stressByRegion: {}, safetyLine: false, carried: {}, phrasebook: EN, R,
    }).lines;
    assert.ok(lines.DO.endsWith(` ${EN['extra.easierForNow']}`), lines.DO);
    assert.equal(lines.PROGRESS, `PROGRESS: ${EN['progress.pausedEasier']}`);
  });

  test(`${PREVIEW_APPLY} section 3: a VOLUME_DOWN row and its own bullet describe REMOVE_SETS as temporary`, () => {
    const proposals = section(preview, '3. ', PREVIEW_APPLY);
    const row = item(proposals, '| `VOLUME_DOWN` |', PREVIEW_APPLY);
    assert.match(row, /`REMOVE_SETS`/);
    assert.match(row, /temporary set cut, one working set fewer[^|]*same weights and effort/);
    assert.match(row, /come back by themselves/);
    const bullet = item(proposals, '- `VOLUME_DOWN` (a set cut)', PREVIEW_APPLY);
    assert.match(bullet, /describe `REMOVE_SETS` as temporary/);
    assert.match(bullet, /Never present it as a lasting cut of the plan's sets/);
    assert.match(bullet, /`END_EASY_WEEK` does not end it/);
    assert.match(bullet, /whether anything else is going on/);
  });

  test(`${PREVIEW_APPLY} section 6: the set cut's rows, its note mark as rendered, and its end`, () => {
    const diff = section(preview, '6. ', PREVIEW_APPLY);
    const overlays = item(diff, '- **An easy week or a pain hold**', PREVIEW_APPLY);
    assert.match(overlays, /A set cut \(`VOLUME_DOWN`, section 3\) is the same kind of temporary state/);
    assert.match(overlays, /`to\.setsLess`/);
    assert.ok(overlays.includes(`Its note reads "${EN['extra.easierForNow']}" with "${EN['progress.pausedEasier']}"`), overlays);
    const changelog = item(diff, '| `OVERLAY_ADDED`, `OVERLAY_REVERSED` |', PREVIEW_APPLY);
    assert.match(changelog, /`VOLUME_DOWN_EXPIRED`, the set cut has run its course and the plan's own sets return/);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Live-status scan: reconcile.md:30

describe(`${RECONCILE}: the routine-level note's readability is stated as the live check settled it (H-RT-9, gate-5 live check 2026-12-07)`, () => {
  test('the unexplained-update line says the API does not return the routine-level note, and no line says it may', () => {
    const text = collapse(read(RECONCILE));
    assert.match(text, /most likely its routine-level note, which the API does not return\)/);
    assert.doesNotMatch(text, /has not returned so far/);
  });
});
