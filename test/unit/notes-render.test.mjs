// Unit tests for the rendering half of engine/notes/ (package S4-12): renderExerciseNote, placeStopLine,
// renderRoutineNote and renderRetiredNote (DESIGN.md 4.6 NoteInstruction, 4.15 renderTrack, 4.18, 10.1 to 10.4, 10.6,
// 10.7, 8.11; generator.md 6.2 and Appendix A; progression-and-versions.md 2.10, 2.14, 2.18, 2.23 and edge case 73;
// reconciliation-and-sync.md 2.3.8 and test list items 7 and 24; strength-and-starting-load.md K3; REQUIREMENTS
// R-08-001 to R-08-022 and R-08-033). Every expected line and length comes from those sections or from hand
// calculation (node used as a calculator), never from running the implementation. Toy entries only: the SWAP
// availability cases use the generator's fixture database (test/fixtures/db/generator-fixture.json, generator.md
// Appendix A: public built-in titles, synthetic swaps) with the shipped taxonomy, whose equipment items its
// requirements name. The rules are test/fixtures/engine/rules-defaults.json; the English phrasebook is the package's
// own data/notes/en.json.
//
// Readings where the design leaves a detail open:
// - RenderedRx is 4.15's renderTrack result (the rx fields plus `next`, `grid`, `base`, `lighter` and `overlays`, the
//   covering overlay ids); it carries no rest, so the rest is the slot's restSeconds (6c).
// - A caution's noteText ends with its own full stop, so HOW reads "HOW: <noteText> <setup>. <cue>. <cue>."; with
//   several cautions they follow the slot's cautionIds (the tests keep that order equal to the region order).
// - A duration is fixed per set ([PRO 2.10]), so its DO reads "3 x 30 s" (10.1's example "30-45 s" has no source in a
//   single `durationSec`); the duration PROGRESS line is 10.1's template with the seconds as its top and no restart.
// - The top-set PROGRESS line's {rir} is the target's rirMin: a top set loads up unless its RIR is below rirMin
//   ([PRO 2.5], 2.9). An RIR target of exactly 1 reads "stop 1 rep before failure" (10.1's phrase, singular).
// - The duration step stops at the database cap ([PRO 2.10] "+5 s, up to the database cap; at the cap,
//   PROGRESS_BEYOND"); a carry at its cap states the load step and the reset to its base ([PRO 2.23]); a two-implement
//   carry that is not a dumbbell exercise states its step "per hand" ([PRO 2.10] and 2.23 "load per hand or
//   implement", [STR] E14 "27.5 kg per hand").
// - 10.1 gives the week-one calibration without a load step and the hold's calibration "for example", in
//   data/notes/en.json's wording, so their long forms are checked as 10.1 writes them; the short forms and the carry's
//   and the assisted lines, which 10.1 does not write out, as data/notes/en.json's templates give them (filled by
//   hand). Whole lines are checked so that each outcome keeps its direction: set 1 over the range or easy makes the
//   work harder, under it or not finished easier, and for assisted work harder is less assistance ([PRO 2.10]).
// - A calibrate instruction without 4.6's `unit` (K3's shape as written) on a duration exercise, which has no weight
//   (10.1), steps in seconds.
// - With an empty load on a loaded type (10.1: weight_reps, bodyweight_weighted, bodyweight_assisted, carries) and no
//   NoteInstruction, the find-your-working-weight phrase still comes (R-08-010: a null weight always comes with it),
//   with [STR K3]'s values: {mid} floor((lo + hi) / 2) and {rir} max(startingLoad.weekOne.minRir, rirMax).
// - The routine note of a retired routine is [PRO 2.18]'s sentence, data/notes/en.json's routine.retired. 4.18 lists no
//   export for it; the module's is renderRetiredNote({phrasebook, R}). Like the routine note's templates (10.3, 10.4)
//   it reads in the plan's language where the phrasebook holds a translation the current character rules accept, and
//   in English where the phrase is missing, dropped or rejected.
// - Input a note cannot be rendered from throws the module's documented argument errors (TypeError or RangeError;
//   section 4: anything but an EngineError is a bug, exit 70) instead of yielding a partial note.
// - A stored translation that the current character rules reject (a character of notes.forbiddenChars or a marker of
//   notes.markupMarkers; the rules file may have tightened since the phrasebook was validated) is not used: that phrase
//   reads in English, as a missing or dropped one does (10.4, 10.7), since generated text never holds such a character
//   (4.18 "Never") and a carried line rendered again for it (10.6's fourth trigger) must come out acceptable. Phrase
//   keys are those schemas/phrasebook.schema.json documents.
// - A phrase dropped with its text (`dropped` as key to text, 4.18) renders a carried line again only when the line
//   holds that text; with keys only, whenever the line could have used the key.
// - SWAP availability (4.18's dumbbells-and-bench case, R-08-033) and the choice of the two names (R-08-014) are
//   checked as the note step produces them (10.1: "noteSwapIds computes the list, assembleDraft and the note step at
//   recalculation call it"): the current profile's pool (4.11 buildPool), noteSwapIds over it with the parameters its
//   module documents and assembleDraft passes ({selfId, alternatives, sessionEntryIds, inPool, db}: the database for
//   10.1's no-harsher test, 8.1 change 122), and renderExerciseNote naming each pick by its Hevy title.
// - The reserve phrase of 10.1 (8.1 change 133) goes on the DO line of a hold or a carry (the duration and carry
//   schemes, whose DO forms state no RIR) whose slot has `extraRir` above 0, and takes its short form from level 2
//   with DO's effort phrase, which it stands in for (10.2's level-2 row predates the phrase).
// Not covered here: the C14 halves of the 4.18 cases (the validator's tests).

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

const planSelect = {};
let planSelectError = null;
try {
  Object.assign(planSelect, await import(new URL('../../engine/plan/select.mjs', import.meta.url)));
} catch (error) {
  planSelectError = `engine/plan/select.mjs: ${error.message}`;
}

function selectExport(name) {
  const value = planSelect[name];
  if (typeof value !== 'function') {
    assert.fail(`engine/plan/select.mjs exports no function ${name}${planSelectError === null ? '' : ` (${planSelectError})`}`);
  }
  return value;
}

let englishPhrasebook = null;
function EN() {
  if (englishPhrasebook === null) {
    englishPhrasebook = JSON.parse(readFileSync(new URL('../../data/notes/en.json', import.meta.url), 'utf8'));
  }
  return englishPhrasebook;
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
const withBudget = (chars) => makeRules({ 'notes.exerciseBudgetChars': chars });
const HARD_CAP = 10000;

// ---------------------------------------------------------------------------------------------------------------
// Builders (toy data, D-010).

const NO_STRESS = { shoulder: 0, elbow: 0, wrist: 0, neck: 0, lower_back: 0, hip: 0, knee: 0, ankle: 0 };

function makeEntry({
  id,
  title,
  type = 'weight_reps',
  unilateral = false,
  implementsCount = 1,
  equipmentClass = 'barbell',
  role = 'main',
  progression = 'double',
  setup,
  cues,
  cautions = [],
  joints = {},
  distanceCapM = null,
  durationCapSec = null,
}) {
  return {
    id,
    name: title,
    status: 'active',
    hevy: {
      status: 'resolved',
      templateId: `T${id.replaceAll('_', '').slice(0, 7).toUpperCase()}`,
      title,
      type,
      verifiedAt: '2026-11-20',
      snapshot: { equipment: equipmentClass, primary: 'chest', secondary: [] },
      aliases: [],
      reviewOk: [],
    },
    muscles: { primary: ['chest'], secondary: ['triceps'], emphasis: [] },
    movementPattern: 'push_horizontal',
    unilateral,
    liftFamily: null,
    role,
    assistance: [],
    equipment: { class: equipmentClass, requires: [[equipmentClass]], loadClass: null },
    implements: implementsCount,
    bodyweightFraction: type.startsWith('bodyweight') ? 0.9 : null,
    loadModel: 'standard',
    durationKind: type === 'duration' ? 'hold' : null,
    setup: 'medium',
    skill: 'moderate',
    stability: 'medium',
    fatigue: 'medium',
    smallestStep: { kg: 2.5, lb: 5, basis: 'toy entry' },
    failure: { lowRisk: false, note: 'Toy entry.' },
    portable: false,
    station: null,
    repsCap: 15,
    durationCapSec,
    distanceCapM,
    adjustments: [],
    joints: { ...NO_STRESS, ...joints },
    tags: [],
    cautions: cautions.map((c) => ({
      complaint: 'toy complaint',
      modify: 'toy modification',
      avoid: 'toy avoidance',
      why: 'toy reason',
      confidence: 'low',
      sources: ['SRC-toy-2026#1'],
      attributions: [],
      basis: 'general_practice',
      dissent: null,
      ...c,
    })),
    swaps: [{ entryId: 'toy_swap_target', reasons: ['same_stimulus_other_equipment', 'joint_friendlier'] }],
    proxies: [],
    coaching: {
      setup: 'Toy coaching setup.',
      cues: ['Toy cue one.', 'Toy cue two.'],
      rom: 'Full range.',
      commonError: 'Toy error.',
      progression,
      defaults: {
        hypertrophy: { repRange: [8, 12], rir: [1, 2], restSec: 120 },
        strength: { repRange: [3, 5], rir: [1, 2], restSec: 180 },
      },
      rangeAlternatives: [],
    },
    note: { setup, cues },
  };
}

// A slot in the plan file's shape (plan.schema.json $defs.slot: every required field).
function makeSlot({ key = 'A0', entry = null, scheme = 'double', restSeconds = 120, cautionIds = [], noteMode = 'generated', managed = true, templateType } = {}) {
  const templateId = entry?.hevy?.templateId ?? 'C0FFEE01';
  return {
    key,
    entryId: entry?.id ?? null,
    templateId,
    templateType: templateType ?? entry?.hevy?.type ?? 'weight_reps',
    trackId: `tr-${templateId}-1`,
    managed,
    noteMode,
    origin: { slotType: 'anchor', anchor: 'push' },
    scheme,
    warmups: [],
    restSeconds,
    restSource: 'plan',
    supersetGroup: null,
    supersetSource: 'plan',
    cautionIds,
    extraRir: 0,
    alternatives: [],
    because: 'tier',
    clearedRegions: [],
  };
}

const LINEAR_KG = { kind: 'linear', unit: 'kg', base: 2000, step: 250, max: null };

function straightRx({ sets = 3, lo = 8, hi = 12, rirMin = 1, rirMax = 2, load = 6000, stepC = 250, grid = LINEAR_KG, next } = {}) {
  return {
    load,
    sets,
    repRange: [lo, hi],
    target: lo,
    effort: { rirMin, rirMax },
    topSet: null,
    backoff: null,
    durationSec: null,
    distanceM: null,
    next: next !== undefined ? next : { allSetsAt: hi, load: load === null ? null : load + stepC, restartAt: lo },
    grid,
  };
}

function withOverlay(rx) {
  return { ...rx, overlays: ['ov-0003'], lighter: true };
}

function render(slot, ctx) {
  return exported('renderExerciseNote')(slot, {
    entry: null,
    unit: 'kg',
    swaps: [],
    instruction: null,
    cautionIds: slot.cautionIds,
    stressByRegion: {},
    safetyLine: false,
    carried: {},
    phrasebook: EN(),
    R,
    ...ctx,
  });
}

function placeStopLine(session, rendered, rules = R, written) {
  const fn = exported('placeStopLine');
  return written === undefined ? fn(session, rendered, rules) : fn(session, rendered, rules, written);
}
const noteWritten = (x, rules = R) => exported('noteWritten')(x, rules);
// The current profile's markers (10.7): a profile with no injury and no free text marks nothing as personal.
const NEUTRAL_PROFILE = Object.freeze({ injuries: [], preferences: { notes: '' }, anythingElse: '' });
const NEUTRAL_TAXONOMY = Object.freeze({ movementTags: [] });
const KNEE_PROFILE = Object.freeze({
  injuries: [{ region: 'knee', severity: 'mild', aggravatingTags: [], restrictionTags: [], adviceUnmapped: false, description: '', professionalAdvice: null }],
  preferences: { notes: '' },
  anythingElse: '',
});
const neutralMarkers = () => exported('personalMarkers')(NEUTRAL_PROFILE, NEUTRAL_TAXONOMY);
const renderRoutineNote = (session, ctx) => exported('renderRoutineNote')(session, { phrasebook: EN(), R, markers: neutralMarkers(), ...ctx });
const argumentError = (error) => error instanceof TypeError || error instanceof RangeError;

// `uncounted` labels stay in `lines` but are left out of `text` and `length`: a carried line the user owns
// (`userOwned`) and the STOP line of 10.1's second step (`stopOutsideBudget`).
function expectNote(result, { lines, level, overBudget = false, renderedAgain = [], userOwned = [], stopOutside = false }) {
  assert.deepEqual(Object.keys(result.lines), Object.keys(lines), 'the labels in the fixed layout order (10.1)');
  assert.deepEqual(result.lines, lines);
  const uncounted = new Set([...userOwned, ...(stopOutside ? ['STOP'] : [])]);
  const text = Object.entries(lines)
    .filter(([label]) => !uncounted.has(label))
    .map(([, line]) => line)
    .join('\n');
  assert.equal(result.text, text, 'text holds the counted lines, joined by LF');
  assert.equal(result.length, text.length, 'length is the UTF-16 length of the counted text (10.2)');
  assert.equal(result.level, level, 'compaction level');
  assert.equal(result.overBudget, overBudget, 'overBudget');
  assert.ok(Array.isArray(result.renderedAgain), 'renderedAgain is an array');
  assert.deepEqual([...result.renderedAgain].sort(), [...renderedAgain].sort(), 'renderedAgain');
}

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

// ---------------------------------------------------------------------------------------------------------------
// The DESIGN.md 10.1 example entry (the 6a bench press example's note text).

const BENCH_EXAMPLE = makeEntry({
  id: 'bench_press_barbell',
  title: 'Bench Press (Barbell)',
  setup: 'Feet planted, shoulder blades pinched',
  cues: ['Lower to mid-chest', 'Press up and slightly back'],
  cautions: [{ id: 'moderate_grip_controlled_lowering', region: 'shoulder', noteText: 'Moderate grip, slow lowering.' }],
  joints: { shoulder: 2, elbow: 1, wrist: 1 },
});
const EXAMPLE_LINES = {
  DO: 'DO: 3 x 8-12, stop 1-2 reps before failure. Rest 2 min.',
  HOW: 'HOW: Feet planted, shoulder blades pinched. Lower to mid-chest. Press up and slightly back.',
  PROGRESS: 'PROGRESS: all sets at 12 -> add 2.5 kg, restart at 8.',
  SWAP: 'SWAP: Bench Press (Dumbbell) / Chest Press (Machine)',
};
const STOP = 'STOP: sharp, rising or lingering pain -> stop and swap.';
const EXAMPLE_SWAPS = ['Bench Press (Dumbbell)', 'Chest Press (Machine)'];
const EXAMPLE_KEYS = Object.freeze({
  setup: 'entry.bench_press_barbell.setup',
  cue1: 'entry.bench_press_barbell.cue.1',
  cue2: 'entry.bench_press_barbell.cue.2',
});

// The toy entry of the measured-as-written cases: two cautions, a 38-character setup and three cues.
const BENCH = makeEntry({
  id: 'toy_bench_press',
  title: 'Bench Press (Barbell)',
  setup: 'Feet planted, shoulder blades squeezed',
  cues: ['Lower the bar to the sternum', 'Press up and slightly back', 'Light touch, no bounce'],
  cautions: [
    { id: 'grip_slow_lowering', region: 'shoulder', noteText: 'Moderate grip, lower slowly to chest.' },
    { id: 'bar_low_in_palm', region: 'wrist', noteText: 'Bar low in the palm, wrists straight.' },
  ],
  joints: { shoulder: 2, elbow: 1, wrist: 1 },
});
const BENCH_CAUTIONS = ['grip_slow_lowering', 'bar_low_in_palm'];
const BENCH_STRESS = { shoulder: 2, wrist: 1 };
const benchSlot = (overrides = {}) => makeSlot({ entry: BENCH, cautionIds: BENCH_CAUTIONS, ...overrides });

const DO_A = 'DO: 3 x 8-12, stop 1-2 reps before failure. Rest 2 min.'; // 55
const DO_A_SHORT = 'DO: 3 x 8-12, 1-2 reps short. Rest 2 min.'; // 41
const DO_A_LIGHTER = 'DO: 3 x 8-12, stop 1-2 reps before failure. Rest 2 min. Lighter this week.'; // 74
const DO_A_LIGHTER_SHORT = 'DO: 3 x 8-12, 1-2 reps short. Rest 2 min. Lighter this week.'; // 60
const PROGRESS_A = 'PROGRESS: all sets at 12 -> add 2.5 kg, restart at 8.'; // 53
const HOW_L0 = 'HOW: Moderate grip, lower slowly to chest. Bar low in the palm, wrists straight. Feet planted, shoulder blades squeezed. Lower the bar to the sternum. Press up and slightly back. Light touch, no bounce.'; // 202
const HOW_L1 = 'HOW: Moderate grip, lower slowly to chest. Bar low in the palm, wrists straight. Feet planted, shoulder blades squeezed. Lower the bar to the sternum. Press up and slightly back.'; // 178
const HOW_L3 = 'HOW: Moderate grip, lower slowly to chest. Feet planted, shoulder blades squeezed. Lower the bar to the sternum. Press up and slightly back.'; // 140
// An older wording of the same HOW (an earlier database release ordered the first two cues the other way): 202.
const HOW_OLD = 'HOW: Moderate grip, lower slowly to chest. Bar low in the palm, wrists straight. Feet planted, shoulder blades squeezed. Press up and slightly back. Lower the bar to the sternum. Light touch, no bounce.';
const SWAP_37 = 'SWAP: Chest Press (Machine) / Push Up';
const SWAP_52 = 'SWAP: Bench Press (Dumbbell) / Chest Press (Machine)';
const SWAP_72 = 'SWAP: Bench Press (Dumbbell) / Iso-Lateral Incline Chest Press (Machine)';
const SWAP_83 = 'SWAP: Iso-Lateral Chest Press (Machine) / Iso-Lateral Incline Chest Press (Machine)';
const SWAP_92 = 'SWAP: Iso-Lateral Incline Chest Press (Machine) / Hammer Strength Chest Press (Plate Loaded)';

function benchCtx(overrides = {}) {
  return {
    entry: BENCH,
    rx: straightRx(),
    cautionIds: BENCH_CAUTIONS,
    stressByRegion: BENCH_STRESS,
    swaps: EXAMPLE_SWAPS,
    ...overrides,
  };
}

// A hold with a database cap of 90 s ([PRO 2.10]) and loaded carries ([PRO 2.23]).
const PLANK = makeEntry({
  id: 'toy_plank',
  title: 'Plank',
  type: 'duration',
  equipmentClass: 'none',
  role: 'accessory',
  progression: 'duration',
  durationCapSec: 90,
  setup: 'Forearms under the shoulders',
  cues: ['Squeeze the glutes', 'Ribs down, breathe'],
});
const plankSlot = () => makeSlot({ entry: PLANK, scheme: 'duration', restSeconds: 60, templateType: 'duration' });

function plankRx(durationSec) {
  return { load: null, sets: 3, repRange: null, target: null, effort: { rirMin: 1, rirMax: 2 }, topSet: null, backoff: null, durationSec, distanceM: null, next: null, grid: null };
}

function carryEntry({ id, title, type = 'short_distance_weight', equipmentClass = 'barbell', implementsCount = 1, distanceCapM = null, durationCapSec = null }) {
  return makeEntry({
    id,
    title,
    type,
    equipmentClass,
    implementsCount,
    role: 'accessory',
    progression: 'carry',
    distanceCapM,
    durationCapSec,
    setup: 'Tall posture, handles centred',
    cues: ['Short quick steps', 'Shoulders packed down'],
  });
}

function carryRx({ load = 3000, nextLoad = 3250, distanceM = null, durationSec = null, base, grid = LINEAR_KG } = {}) {
  return {
    load,
    sets: 3,
    repRange: null,
    target: null,
    effort: { rirMin: 1, rirMax: 2 },
    topSet: null,
    backoff: null,
    durationSec,
    distanceM,
    base,
    next: nextLoad === null ? null : { allSetsAt: null, load: nextLoad, restartAt: null },
    grid,
  };
}

const carrySlot = (entry) => makeSlot({ entry, scheme: 'carry', restSeconds: 90, templateType: entry.hevy.type });

// Unloaded and bodyweight entries (D-015: reps_only has no load; bodyweight_weighted's load is the added weight;
// bodyweight_assisted's the assistance).
const PUSH_UP = makeEntry({
  id: 'toy_push_up',
  title: 'Push Up',
  type: 'reps_only',
  equipmentClass: 'none',
  role: 'accessory',
  setup: 'Hands under the shoulders',
  cues: ['Body in one straight line', 'Chest to the floor'],
});
const pushUpSlot = () => makeSlot({ entry: PUSH_UP, templateType: 'reps_only' });
const pushUpRx = () => straightRx({ load: null, grid: null, next: null });
const WEIGHTED_DIP = makeEntry({
  id: 'toy_weighted_dip',
  title: 'Chest Dip (Weighted)',
  type: 'bodyweight_weighted',
  equipmentClass: 'other',
  role: 'accessory',
  setup: 'Belt on, lean slightly forward',
  cues: ['Only as deep as you control', 'Shoulders down and back'],
});
const ASSISTED_PULL_UP = makeEntry({
  id: 'toy_assisted_pull_up',
  title: 'Pull Up (Assisted)',
  type: 'bodyweight_assisted',
  equipmentClass: 'machine',
  role: 'accessory',
  setup: 'Set the assistance, knees on the pad',
  cues: ['Chest up to the bar', 'Lower all the way'],
});
const ASSIST_KG = { kind: 'linear', unit: 'kg', base: 0, step: 500, max: 5000 };

// ---------------------------------------------------------------------------------------------------------------

describe('engine/notes exports (DESIGN.md 4.18)', () => {
  test('every export of 4.18 is a function', () => {
    const names = ['renderExerciseNote', 'placeStopLine', 'renderRoutineNote', 'personalMarkers', 'findPersonal', 'phrasesNeeded', 'validatePhrasebook', 'mergeNote', 'noteWritten', 'userOwnedLabels', 'normText'];
    const missing = names.filter((name) => typeof api[name] !== 'function');
    assert.deepEqual(missing, [], `missing exports${loadErrors.length > 0 ? ` (${loadErrors.join('; ')})` : ''}`);
  });

  test('the English phrasebook data/notes/en.json exists and parses', () => {
    assert.equal(typeof EN(), 'object');
    assert.notEqual(EN(), null);
  });

  test('the fixture rules hold the 6b values these cases rest on: budget 400, hard cap 10,000, week-one minimum RIR 1', () => {
    assert.equal(R.get('notes.exerciseBudgetChars'), 400);
    assert.equal(R.get('notes.hardCapChars'), HARD_CAP);
    assert.equal(R.get('startingLoad.weekOne').minRir, 1);
  });
});

describe('renderExerciseNote: the templates of DESIGN.md 10.1', () => {
  test('the 10.1 example: four lines in the fixed order, 254 characters with line breaks', () => {
    const result = render(makeSlot({ entry: BENCH_EXAMPLE }), { entry: BENCH_EXAMPLE, rx: straightRx(), swaps: EXAMPLE_SWAPS });
    expectNote(result, { lines: EXAMPLE_LINES, level: 0 });
    assert.equal(result.length, 254);
  });

  test('the 10.1 example with the STOP line last: 310 characters', () => {
    const result = render(makeSlot({ entry: BENCH_EXAMPLE }), { entry: BENCH_EXAMPLE, rx: straightRx(), swaps: EXAMPLE_SWAPS, safetyLine: true });
    expectNote(result, { lines: { ...EXAMPLE_LINES, STOP }, level: 0 });
    assert.equal(result.length, 310);
  });

  test('HOW starts with the caution of a reported region the entry loads, in general wording', () => {
    const slot = makeSlot({ entry: BENCH_EXAMPLE, cautionIds: ['moderate_grip_controlled_lowering'] });
    const result = render(slot, {
      entry: BENCH_EXAMPLE,
      rx: straightRx(),
      swaps: EXAMPLE_SWAPS,
      cautionIds: ['moderate_grip_controlled_lowering'],
      stressByRegion: { shoulder: 2 },
    });
    assert.equal(result.lines.HOW, 'HOW: Moderate grip, slow lowering. Feet planted, shoulder blades pinched. Lower to mid-chest. Press up and slightly back.');
    assert.equal(result.level, 0);
  });

  test('HOW with three cues and both cautions at level 0 (202 characters)', () => {
    const result = render(benchSlot(), benchCtx({ swaps: EXAMPLE_SWAPS }));
    expectNote(result, { lines: { DO: DO_A, HOW: HOW_L0, PROGRESS: PROGRESS_A, SWAP: SWAP_52 }, level: 0 });
    assert.equal(result.length, 365);
  });

  test('DO states the effort target from the RIR range: 2-3 reads "stop 2-3 reps before failure" (R-08-007)', () => {
    const result = render(makeSlot({ entry: BENCH_EXAMPLE }), { entry: BENCH_EXAMPLE, rx: straightRx({ rirMin: 2, rirMax: 3 }), swaps: EXAMPLE_SWAPS });
    assert.equal(result.lines.DO, 'DO: 3 x 8-12, stop 2-3 reps before failure. Rest 2 min.');
  });

  test('DO where a failure set is allowed (RIR 0): "last set to failure" (10.1)', () => {
    const result = render(makeSlot({ entry: BENCH_EXAMPLE }), { entry: BENCH_EXAMPLE, rx: straightRx({ rirMin: 0, rirMax: 0 }), swaps: EXAMPLE_SWAPS });
    assert.equal(result.lines.DO, 'DO: 3 x 8-12, last set to failure. Rest 2 min.');
    assert.equal(result.level, 0);
  });

  test('DO for an RIR target of exactly 1: "stop 1 rep before failure" (251), short form "1 rep short" at level 2 (budget 250: 251, 251, then 237)', () => {
    const slot = makeSlot({ entry: BENCH_EXAMPLE });
    const ctx = { entry: BENCH_EXAMPLE, rx: straightRx({ rirMin: 1, rirMax: 1 }), swaps: EXAMPLE_SWAPS };
    const full = render(slot, ctx);
    expectNote(full, { lines: { ...EXAMPLE_LINES, DO: 'DO: 3 x 8-12, stop 1 rep before failure. Rest 2 min.' }, level: 0 });
    assert.equal(full.length, 251);
    const short = render(slot, { ...ctx, R: withBudget(250) });
    expectNote(short, { lines: { ...EXAMPLE_LINES, DO: 'DO: 3 x 8-12, 1 rep short. Rest 2 min.' }, level: 2 });
    assert.equal(short.length, 237);
  });

  test('DO always states the rest (R-08-009), read from the slot: 90 s, 60 s, 150 s, 180 s and 45 s', () => {
    const cases = [
      [90, 'Rest 1 min 30 s.'],
      [60, 'Rest 1 min.'],
      [150, 'Rest 2 min 30 s.'],
      [180, 'Rest 3 min.'],
      [45, 'Rest 45 s.'],
    ];
    for (const [restSeconds, phrase] of cases) {
      const slot = makeSlot({ entry: BENCH_EXAMPLE, restSeconds });
      const result = render(slot, { entry: BENCH_EXAMPLE, rx: straightRx(), swaps: EXAMPLE_SWAPS });
      assert.equal(result.lines.DO, `DO: 3 x 8-12, stop 1-2 reps before failure. ${phrase}`, `rest ${restSeconds} s`);
    }
  });

  test('a unilateral entry says "per side" after the reps', () => {
    const lunge = makeEntry({
      id: 'toy_split_squat',
      title: 'Bulgarian Split Squat',
      unilateral: true,
      setup: 'Rear foot on the bench',
      cues: ['Front shin near vertical', 'Drive through the front heel'],
    });
    const slot = makeSlot({ entry: lunge, restSeconds: 90 });
    const result = render(slot, { entry: lunge, rx: straightRx(), swaps: ['Lunge (Dumbbell)'] });
    assert.equal(result.lines.DO, 'DO: 3 x 8-12 per side, stop 1-2 reps before failure. Rest 1 min 30 s.');
  });

  test('a fixed range reads as one number in DO and in the linear PROGRESS line', () => {
    const slot = makeSlot({ entry: BENCH_EXAMPLE, scheme: 'linear', restSeconds: 180 });
    const rx = straightRx({ lo: 5, hi: 5 });
    const result = render(slot, { entry: BENCH_EXAMPLE, rx, swaps: EXAMPLE_SWAPS });
    assert.equal(result.lines.DO, 'DO: 3 x 5, stop 1-2 reps before failure. Rest 3 min.');
    assert.equal(result.lines.PROGRESS, 'PROGRESS: all sets at 5 -> add 2.5 kg next time.');
  });

  test('top set plus back-off: "DO: 1 x 3-5 top set, then 3 x 5-6 lighter, stop 1-2 reps before failure. Rest 3 min." and "PROGRESS: top set at 5 with 1+ left -> add 2.5 kg." (rirMin 1)', () => {
    const slot = makeSlot({ entry: BENCH_EXAMPLE, scheme: 'top_backoff', restSeconds: 180 });
    const rx = {
      ...straightRx({ sets: 4, lo: 3, hi: 5, load: 10000 }),
      target: 4,
      topSet: { repRange: [3, 5], target: 4 },
      backoff: { sets: 3, repRange: [5, 6], load: 9000 },
      next: { allSetsAt: 5, load: 10250, restartAt: 3 },
    };
    const result = render(slot, { entry: BENCH_EXAMPLE, rx, swaps: EXAMPLE_SWAPS });
    assert.equal(result.lines.DO, 'DO: 1 x 3-5 top set, then 3 x 5-6 lighter, stop 1-2 reps before failure. Rest 3 min.');
    assert.equal(result.lines.PROGRESS, 'PROGRESS: top set at 5 with 1+ left -> add 2.5 kg.');
  });

  test('a top set whose target is RIR 2-3 loads up with 2 or more left: "PROGRESS: top set at 5 with 2+ left -> add 2.5 kg."', () => {
    const slot = makeSlot({ entry: BENCH_EXAMPLE, scheme: 'top_backoff', restSeconds: 180 });
    const rx = {
      ...straightRx({ sets: 4, lo: 3, hi: 5, rirMin: 2, rirMax: 3, load: 10000 }),
      target: 4,
      topSet: { repRange: [3, 5], target: 4 },
      backoff: { sets: 3, repRange: [5, 6], load: 9000 },
      next: { allSetsAt: 5, load: 10250, restartAt: 3 },
    };
    const result = render(slot, { entry: BENCH_EXAMPLE, rx, swaps: EXAMPLE_SWAPS });
    assert.equal(result.lines.DO, 'DO: 1 x 3-5 top set, then 3 x 5-6 lighter, stop 2-3 reps before failure. Rest 3 min.');
    assert.equal(result.lines.PROGRESS, 'PROGRESS: top set at 5 with 2+ left -> add 2.5 kg.');
  });

  test('pounds: the step is stated in the exercise\'s unit, "add 5 lb" (R-08-013)', () => {
    const grid = { kind: 'linear', unit: 'lb', base: 4500, step: 500, max: null };
    const rx = straightRx({ load: 13500, stepC: 500, grid });
    const result = render(makeSlot({ entry: BENCH_EXAMPLE }), { entry: BENCH_EXAMPLE, rx, unit: 'lb', swaps: EXAMPLE_SWAPS });
    assert.equal(result.lines.PROGRESS, 'PROGRESS: all sets at 12 -> add 5 lb, restart at 8.');
    assert.ok(!result.text.includes('kg'), 'no kilogram value in a pounds note');
  });

  test('a dumbbell entry states its step per dumbbell: "PROGRESS: all sets at 12 -> add 2.5 kg per dumbbell, restart at 8."', () => {
    const press = makeEntry({
      id: 'toy_dumbbell_press',
      title: 'Bench Press (Dumbbell)',
      equipmentClass: 'dumbbell',
      implementsCount: 2,
      role: 'accessory',
      setup: 'Feet planted, shoulder blades back',
      cues: ['Elbows slightly tucked', 'Press up and together'],
    });
    const grid = { kind: 'list', unit: 'kg', loads: [1750, 2000, 2250, 2500] };
    const rx = straightRx({ load: 2000, stepC: 250, grid });
    const result = render(makeSlot({ entry: press }), { entry: press, rx, swaps: ['Chest Press (Machine)'] });
    assert.equal(result.lines.PROGRESS, 'PROGRESS: all sets at 12 -> add 2.5 kg per dumbbell, restart at 8.');
  });

  test('an assisted exercise progresses by using less assistance: "PROGRESS: all sets at 10 -> use 5 kg less assistance, restart at 6."', () => {
    const dip = makeEntry({
      id: 'toy_assisted_dip',
      title: 'Chest Dip (Assisted)',
      type: 'bodyweight_assisted',
      equipmentClass: 'machine',
      role: 'accessory',
      setup: 'Set assistance, lean forward',
      cues: ['Only as deep as you control', 'Shoulders down and back'],
    });
    const rx = straightRx({ lo: 6, hi: 10, load: 2000, grid: ASSIST_KG, next: { allSetsAt: 10, load: 1500, restartAt: 6 } });
    const result = render(makeSlot({ entry: dip, templateType: 'bodyweight_assisted' }), { entry: dip, rx, swaps: ['Chest Press (Machine)'] });
    assert.equal(result.lines.PROGRESS, 'PROGRESS: all sets at 10 -> use 5 kg less assistance, restart at 6.');
  });

  test('at the top of the range with no heavier load, PROGRESS asks for a harder variation: "PROGRESS: all sets at 15 -> ask for a harder variation."', () => {
    const grid = { kind: 'list', unit: 'kg', loads: [1000, 1250, 1500] };
    const rx = straightRx({ lo: 12, hi: 15, load: 1500, grid, next: null });
    const result = render(makeSlot({ entry: BENCH_EXAMPLE }), { entry: BENCH_EXAMPLE, rx, swaps: EXAMPLE_SWAPS });
    assert.equal(result.lines.PROGRESS, 'PROGRESS: all sets at 15 -> ask for a harder variation.');
  });

  test('a duration exercise: "DO: 3 x 30 s. Rest 1 min." with no effort phrase and "PROGRESS: all sets at 30 s -> add 5 s."', () => {
    const result = render(plankSlot(), { entry: PLANK, rx: plankRx(30), swaps: ['Dead Bug'] });
    assert.equal(result.lines.DO, 'DO: 3 x 30 s. Rest 1 min.');
    assert.equal(result.lines.PROGRESS, 'PROGRESS: all sets at 30 s -> add 5 s.');
  });

  test('the duration step stops at the database cap of 90 s: 85 s adds 5 s, 88 s adds 2 s, and at 90 s PROGRESS asks for a harder variation ([PRO 2.10])', () => {
    const progress = (seconds) => render(plankSlot(), { entry: PLANK, rx: plankRx(seconds), swaps: ['Dead Bug'] }).lines.PROGRESS;
    assert.equal(progress(85), 'PROGRESS: all sets at 85 s -> add 5 s.');
    assert.equal(progress(88), 'PROGRESS: all sets at 88 s -> add 2 s.');
    assert.equal(progress(90), 'PROGRESS: all sets at 90 s -> ask for a harder variation.');
  });

  test('a carry: "DO: 3 x 40 m. Rest 1 min 30 s." and "PROGRESS: all sets done -> add 5 m; at 60 m -> add 2.5 kg, back to 40 m." [PRO 2.23]', () => {
    const carry = carryEntry({ id: 'toy_trap_bar_carry', title: 'Trap Bar Carry', distanceCapM: 60 });
    const result = render(carrySlot(carry), { entry: carry, rx: carryRx({ distanceM: 40, base: { sets: 3, distanceM: 40 } }), swaps: ['Suitcase Carry'] });
    assert.equal(result.lines.DO, 'DO: 3 x 40 m. Rest 1 min 30 s.');
    assert.equal(result.lines.PROGRESS, 'PROGRESS: all sets done -> add 5 m; at 60 m -> add 2.5 kg, back to 40 m.');
  });

  test('a carry at its database cap: the next step is the load, back to the base distance ([PRO 2.23]): "PROGRESS: all sets done -> add 2.5 kg, back to 40 m."', () => {
    const carry = carryEntry({ id: 'toy_trap_bar_carry', title: 'Trap Bar Carry', distanceCapM: 60 });
    const result = render(carrySlot(carry), { entry: carry, rx: carryRx({ distanceM: 60, base: { sets: 3, distanceM: 40 } }), swaps: ['Suitcase Carry'] });
    assert.equal(result.lines.DO, 'DO: 3 x 60 m. Rest 1 min 30 s.');
    assert.equal(result.lines.PROGRESS, 'PROGRESS: all sets done -> add 2.5 kg, back to 40 m.');
  });

  test('a carry by time (weight_duration): "DO: 3 x 30 s. Rest 1 min 30 s." and "PROGRESS: all sets done -> add 5 s; at 60 s -> add 2.5 kg, back to 30 s." ([PRO 2.23])', () => {
    const hold = carryEntry({ id: 'toy_trap_bar_hold', title: 'Trap Bar Hold', type: 'weight_duration', durationCapSec: 60 });
    const result = render(carrySlot(hold), { entry: hold, rx: carryRx({ durationSec: 30, base: { sets: 3, durationSec: 30 } }), swaps: ['Suitcase Carry'] });
    assert.equal(result.lines.DO, 'DO: 3 x 30 s. Rest 1 min 30 s.');
    assert.equal(result.lines.PROGRESS, 'PROGRESS: all sets done -> add 5 s; at 60 s -> add 2.5 kg, back to 30 s.');
  });

  test('a two-implement carry states its load step per hand, and per dumbbell when the implements are dumbbells', () => {
    const kettlebells = carryEntry({ id: 'toy_kettlebell_carry', title: 'Farmers Walk (Kettlebell)', equipmentClass: 'kettlebell', implementsCount: 2, distanceCapM: 60 });
    const kettlebellGrid = { kind: 'list', unit: 'kg', loads: [1200, 1600, 2000, 2400] };
    const perHand = render(carrySlot(kettlebells), {
      entry: kettlebells,
      rx: carryRx({ load: 1600, nextLoad: 2000, distanceM: 40, base: { sets: 3, distanceM: 40 }, grid: kettlebellGrid }),
      swaps: ['Suitcase Carry'],
    });
    assert.equal(perHand.lines.PROGRESS, 'PROGRESS: all sets done -> add 5 m; at 60 m -> add 4 kg per hand, back to 40 m.');

    const dumbbells = carryEntry({ id: 'toy_dumbbell_carry', title: 'Farmers Walk (Dumbbell)', equipmentClass: 'dumbbell', implementsCount: 2, distanceCapM: 60 });
    const dumbbellGrid = { kind: 'list', unit: 'kg', loads: [2000, 2250, 2500] };
    const perDumbbell = render(carrySlot(dumbbells), {
      entry: dumbbells,
      rx: carryRx({ load: 2000, nextLoad: 2250, distanceM: 40, base: { sets: 3, distanceM: 40 }, grid: dumbbellGrid }),
      swaps: ['Suitcase Carry'],
    });
    assert.equal(perDumbbell.lines.PROGRESS, 'PROGRESS: all sets done -> add 5 m; at 60 m -> add 2.5 kg per dumbbell, back to 40 m.');
  });

  test('a carry with an empty weight still states a find-your-working-weight instruction after the rest (R-08-010; a carry has no reps or RIR)', () => {
    const carry = carryEntry({ id: 'toy_trap_bar_carry', title: 'Trap Bar Carry', distanceCapM: 60 });
    const instruction = { kind: 'find_working_weight', reps: null, rir: null };
    const result = render(carrySlot(carry), { entry: carry, rx: carryRx({ load: null, nextLoad: null, distanceM: 40, base: { sets: 3, distanceM: 40 } }), instruction, swaps: ['Suitcase Carry'] });
    assert.ok(result.lines.DO.startsWith('DO: 3 x 40 m. Rest 1 min 30 s. '), result.lines.DO);
    assert.match(result.lines.DO, /find a weight|find your working weight/i);
  });

  test('an empty load with find-your-working-weight: the DO extra in its long form (R-08-010)', () => {
    const instruction = { kind: 'find_working_weight', reps: 10, rir: 2 };
    const rx = straightRx({ load: null });
    const result = render(makeSlot({ entry: BENCH_EXAMPLE }), { entry: BENCH_EXAMPLE, rx, instruction, swaps: EXAMPLE_SWAPS });
    assert.equal(result.lines.DO, 'DO: 3 x 8-12, stop 1-2 reps before failure. Rest 2 min. Start light: find a weight for about 10 reps with 2 left.');
    assert.ok(result.lines.PROGRESS.startsWith('PROGRESS: '));
    assert.equal(result.level, 0);
  });

  test('find-your-working-weight in its short form from level 2 on', () => {
    const instruction = { kind: 'find_working_weight', reps: 10, rir: 2 };
    const result = render(makeSlot({ entry: BENCH_EXAMPLE }), {
      entry: BENCH_EXAMPLE,
      rx: straightRx({ load: null }),
      instruction,
      swaps: EXAMPLE_SWAPS,
      R: withBudget(100),
    });
    assert.equal(result.lines.DO, 'DO: 3 x 8-12, 1-2 reps short. Rest 2 min. Find a weight for 10 reps, 2 left.');
    assert.equal(result.level, 3);
    assert.equal(result.overBudget, true);
  });

  test('week-one calibration: the PROGRESS line in its long form at level 0 (396 characters)', () => {
    const instruction = { kind: 'calibrate', upIfRepsAbove: 12, downIfRepsBelow: 8, rir: 2, step: 2.5, unit: 'kg' };
    const result = render(benchSlot(), benchCtx({ instruction, swaps: EXAMPLE_SWAPS }));
    expectNote(result, {
      lines: { DO: DO_A, HOW: HOW_L0, PROGRESS: 'PROGRESS: week 1 = calibration: set 1 over 12 -> add 2.5 kg; under 8 -> drop 2.5 kg.', SWAP: SWAP_52 },
      level: 0,
    });
    assert.equal(result.length, 396);
  });

  test('week-one calibration: the short PROGRESS form at level 2 (budget 371: 396, 372, then 337)', () => {
    const instruction = { kind: 'calibrate', upIfRepsAbove: 12, downIfRepsBelow: 8, rir: 2, step: 2.5, unit: 'kg' };
    const result = render(benchSlot(), benchCtx({ instruction, swaps: EXAMPLE_SWAPS, R: withBudget(371) }));
    expectNote(result, {
      lines: { DO: DO_A_SHORT, HOW: HOW_L1, PROGRESS: 'PROGRESS: week 1: set 1 over 12 -> +2.5 kg; under 8 -> -2.5 kg.', SWAP: SWAP_52 },
      level: 2,
    });
    assert.equal(result.length, 337);
  });

  test('a transient slot (no database entry) uses the general HOW line (8.11)', () => {
    const slot = makeSlot({ entry: null });
    const result = render(slot, { entry: null, rx: straightRx(), swaps: ['Chest Press (Machine)'] });
    assert.equal(result.lines.HOW, 'HOW: Set up as usual. Slow, full range you own. Stop if it hurts.');
    assert.equal(result.lines.DO, DO_A);
    assert.equal(result.lines.SWAP, 'SWAP: Chest Press (Machine)');
  });

  test('SWAP names two swaps "first / second", one alone, or none with the "none fits" phrase (an info, never a block)', () => {
    const slot = makeSlot({ entry: BENCH_EXAMPLE });
    const two = render(slot, { entry: BENCH_EXAMPLE, rx: straightRx(), swaps: ['Floor Press (Dumbbell)', 'Push Up'] });
    assert.equal(two.lines.SWAP, 'SWAP: Floor Press (Dumbbell) / Push Up');
    const one = render(slot, { entry: BENCH_EXAMPLE, rx: straightRx(), swaps: ['Floor Press (Dumbbell)'] });
    assert.equal(one.lines.SWAP, 'SWAP: Floor Press (Dumbbell)');
    const none = render(slot, { entry: BENCH_EXAMPLE, rx: straightRx(), swaps: [] });
    assert.equal(none.lines.SWAP, 'SWAP: none fits your setup; ask when you run recalculate-plan.');
    assert.equal(none.overBudget, false);
  });

  test('generated text holds no "@" and no Markdown marker (R-08-005, R-08-016)', () => {
    const instruction = { kind: 'calibrate', upIfRepsAbove: 12, downIfRepsBelow: 8, rir: 2, step: 2.5, unit: 'kg' };
    const result = render(benchSlot(), benchCtx({ instruction, safetyLine: true }));
    for (const marker of ['@', '**', '__', '#', '`']) assert.ok(!result.text.includes(marker), `contains ${marker}`);
  });

  test('is deterministic and never changes its inputs', () => {
    const slot = benchSlot();
    const ctx = benchCtx({ rx: withOverlay(straightRx()), carried: { HOW: HOW_OLD, SWAP: SWAP_72 }, safetyLine: true });
    const before = structuredClone({ slot, entry: ctx.entry, rx: ctx.rx, carried: ctx.carried, swaps: ctx.swaps });
    const first = render(slot, ctx);
    const second = render(slot, ctx);
    assert.deepEqual(first, second);
    assert.deepEqual({ slot, entry: ctx.entry, rx: ctx.rx, carried: ctx.carried, swaps: ctx.swaps }, before);
  });
});

describe('renderExerciseNote: swaps given as {entryId, title} (DESIGN.md 4.18, 10.1, 10.4)', () => {
  const SWAP_ITEMS = [
    { entryId: 'bench_press_dumbbell', title: 'Bench Press (Dumbbell)' },
    { entryId: 'chest_press_machine', title: 'Chest Press (Machine)' },
  ];

  test('in English the items name their Hevy titles: the 10.1 example note (254)', () => {
    const result = render(makeSlot({ entry: BENCH_EXAMPLE }), { entry: BENCH_EXAMPLE, rx: straightRx(), swaps: SWAP_ITEMS });
    expectNote(result, { lines: EXAMPLE_LINES, level: 0 });
    assert.equal(result.length, 254);
  });

  test('an item takes the phrasebook\'s name.<entryId> where it has one and its title elsewhere (256)', () => {
    const phrasebook = localized(EN(), 'de', { 'name.bench_press_dumbbell': 'Bankdrücken (Kurzhantel)' });
    const result = render(makeSlot({ entry: BENCH_EXAMPLE }), { entry: BENCH_EXAMPLE, rx: straightRx(), swaps: SWAP_ITEMS, phrasebook });
    expectNote(result, { lines: { ...EXAMPLE_LINES, SWAP: 'SWAP: Bankdrücken (Kurzhantel) / Chest Press (Machine)' }, level: 0 });
    assert.equal(result.length, 256);
  });

  test('names and items mix in one list, in order', () => {
    const result = render(makeSlot({ entry: BENCH_EXAMPLE }), { entry: BENCH_EXAMPLE, rx: straightRx(), swaps: ['Floor Press (Dumbbell)', { entryId: 'push_up', title: 'Push Up' }] });
    assert.equal(result.lines.SWAP, 'SWAP: Floor Press (Dumbbell) / Push Up');
  });
});

// ---------------------------------------------------------------------------------------------------------------
// The SWAP line's names from the current profile's pool (DESIGN.md 4.18 tests, 10.1), over the generator's fixture
// database.

let poolCache = null;
function poolFixture() {
  if (poolCache === null) {
    const entries = JSON.parse(readFileSync(new URL('../fixtures/db/generator-fixture.json', import.meta.url), 'utf8')).entries;
    const taxonomy = JSON.parse(readFileSync(new URL('../../data/taxonomy.json', import.meta.url), 'utf8'));
    const available = (e) => [e.id, { status: 'available', via: 'id', templateId: e.hevy.templateId, reason: null, titleDrift: null, candidates: [], keptBy: null }];
    poolCache = {
      db: { version: 'generator-fixture', entries: new Map(entries.map((e) => [e.id, e])) },
      taxonomy,
      resolution: { entries: Object.fromEntries(entries.map(available)) },
      items: [...new Set(entries.flatMap((e) => e.equipment.requires.flat()))].sort(),
    };
  }
  return poolCache;
}

// The profile fields the pool reads (6c): an intermediate with no injury, health answer or preference.
function poolProfile(equipment) {
  return {
    experience: { stated: 'intermediate', confirmed: 'intermediate', returning: false },
    focus: null,
    injuries: [],
    health: { screen: { heartCondition: false, chestPainOrDizziness: false, advisedToLimit: false, pregnancy: false, recentSurgery: false }, flag: false, clearance: 'not_needed' },
    population: { ageRange: '18_39', ageYears: null },
    lifestyle: { sleepStress: null, physicalJob: null, cardio: null },
    equipment: { items: [], confirmed: [], exclude: [], grids: {}, dumbbellConvention: 'per_dumbbell', gymChanged: false, ...equipment },
    preferences: { loved: [], disliked: [], mustInclude: [], mustExclude: [], notes: '' },
    overrides: { ban: [], pin: [], setsDelta: [], forcePair: [], forbidPair: [] },
  };
}

// generator.md 6.2's home gym "dumbbell, bench" (the fixture's items dumbbells and flat_bench), and section 6's
// commercial gym with every item the fixture uses.
const homeGym = () => poolProfile({ location: 'home_gym', items: ['dumbbells', 'flat_bench'] });
const fullGym = () => poolProfile({ location: 'commercial_gym', confirmed: poolFixture().items });
const poolEntry = (id) => poolFixture().db.entries.get(id);

function poolIds(profile) {
  const { db, taxonomy, resolution } = poolFixture();
  return new Set(selectExport('buildPool')({ profile, db, rules: R, taxonomy, resolution }).pool.map((e) => e.id));
}

function poolNote(entry, pool, { alternatives = [], sessionEntryIds = [entry.id] } = {}) {
  const ids = selectExport('noteSwapIds')(entry, { selfId: entry.id, alternatives, sessionEntryIds, inPool: (id) => pool.has(id), db: poolFixture().db });
  const swaps = ids.map((id) => ({ entryId: id, title: poolEntry(id).hevy.title }));
  const type = entry.hevy.type;
  const duration = type === 'duration';
  const slot = { ...makeSlot({ entry, scheme: duration ? 'duration' : 'double', restSeconds: duration ? 60 : 120, templateType: type }), alternatives: [...alternatives] };
  const rx = duration ? plankRx(30) : type === 'weight_reps' ? straightRx() : pushUpRx();
  return render(slot, { entry, rx, swaps });
}

describe('renderExerciseNote: SWAP availability for a dumbbells-and-bench profile and the choice of the names (DESIGN.md 4.18 tests, 10.1; generator.md 6.2; R-08-033, R-08-014)', () => {
  const SWAP_NONE = 'SWAP: none fits your setup; ask when you run recalculate-plan.';
  const HOME_POOL = [
    'bench_db', 'bss_db', 'calf_db', 'cs_row_db', 'curl_db', 'db_row', 'dead_bug', 'glute_bridge', 'goblet_squat', 'hammer_curl',
    'incline_db', 'lat_raise_db', 'ohp_db', 'plank', 'push_up', 'rdl_db', 'rear_fly_db', 'reverse_lunge_db', 'skull_db',
  ];
  // 10.1 by hand on each entry's swaps in the fixture's order: a machine, cable or barbell target fails the pool, and a
  // target that shares no primary muscle or loads a region more than the entry is harsher (6a "Swap reasons", 8.1
  // change 122): Push Up (wrist 2) for the dumbbell benches, Dumbbell Row (lower back 1) for the chest-supported row,
  // Plank (lower back 1) for the dead bug, Lateral Raise (side delts) for the press, Bench Press
  // (Dumbbell) (elbow 1) for the push-up, Glute Bridge (glutes) for the RDL, and Goblet Squat and the split squat (knee
  // 2) for the reverse lunge.
  const HOME_SWAPS = {
    bench_db: SWAP_NONE,
    bss_db: 'SWAP: Reverse Lunge (Dumbbell) / Goblet Squat',
    calf_db: SWAP_NONE,
    cs_row_db: SWAP_NONE,
    curl_db: 'SWAP: Hammer Curl (Dumbbell)',
    db_row: 'SWAP: Chest Supported Incline Row (Dumbbell)',
    dead_bug: SWAP_NONE,
    glute_bridge: SWAP_NONE,
    goblet_squat: 'SWAP: Reverse Lunge (Dumbbell)',
    hammer_curl: 'SWAP: Bicep Curl (Dumbbell)',
    incline_db: 'SWAP: Bench Press (Dumbbell)',
    lat_raise_db: SWAP_NONE,
    ohp_db: SWAP_NONE,
    plank: 'SWAP: Dead Bug',
    push_up: SWAP_NONE,
    rdl_db: SWAP_NONE,
    rear_fly_db: SWAP_NONE,
    reverse_lunge_db: SWAP_NONE,
    skull_db: SWAP_NONE,
  };
  const namesOf = (line) => (line === SWAP_NONE ? [] : line.slice('SWAP: '.length).split(' / '));

  test('the pool of a home gym with dumbbells and a bench is generator.md 6.2\'s 19 entries (the setup the lines below rest on)', () => {
    assert.deepEqual([...poolIds(homeGym())].sort(), HOME_POOL);
  });

  test('R-08-033: no SWAP line of the 19 notes names a machine or cable exercise; each names what 10.1 picks from the pool, or "none fits" where every swap needs other equipment', () => {
    const pool = poolIds(homeGym());
    const entries = [...poolFixture().db.entries.values()];
    const machineOrCable = new Set(entries.filter((e) => ['machine', 'cable'].includes(e.equipment.class)).map((e) => e.hevy.title));
    const poolTitles = new Set([...pool].map((id) => poolEntry(id).hevy.title));
    const lines = {};
    for (const id of HOME_POOL) {
      lines[id] = poolNote(poolEntry(id), pool).lines.SWAP;
      for (const name of namesOf(lines[id])) {
        assert.ok(!machineOrCable.has(name), `${id}: "${lines[id]}" names a machine or cable exercise`);
        assert.ok(poolTitles.has(name), `${id}: "${name}" is not an exercise of the home pool`);
      }
    }
    assert.deepEqual(lines, HOME_SWAPS);
  });

  test('at a commercial gym with every item the fixture uses, the same notes name those machine, cable and barbell swaps: only the pool keeps them off the home notes', () => {
    const pool = poolIds(fullGym());
    const ids = ['bench_db', 'calf_db', 'cs_row_db', 'glute_bridge', 'goblet_squat', 'lat_raise_db', 'rear_fly_db', 'skull_db'];
    assert.deepEqual(Object.fromEntries(ids.map((id) => [id, poolNote(poolEntry(id), pool).lines.SWAP])), {
      bench_db: 'SWAP: Chest Press (Machine)',
      calf_db: 'SWAP: Standing Calf Raise (Machine)',
      cs_row_db: 'SWAP: Seated Cable Row - Bar Grip',
      glute_bridge: SWAP_NONE,
      goblet_squat: 'SWAP: Leg Press (Machine) / Reverse Lunge (Dumbbell)',
      lat_raise_db: 'SWAP: Lateral Raise (Cable)',
      rear_fly_db: 'SWAP: Face Pull',
      skull_db: 'SWAP: Triceps Rope Pushdown',
    });
  });

  test('the slot\'s alternatives fill in only with exercises that pass the pool and are no harsher than the entry, and a swap already in the session is never named (10.1, 8.1 change 122)', () => {
    const pool = poolIds(homeGym());
    const bench = poolNote(poolEntry('bench_db'), pool, { alternatives: ['chest_press_m', 'cable_fly', 'push_up', 'incline_db'] });
    assert.equal(bench.lines.SWAP, 'SWAP: Incline Bench Press (Dumbbell)', 'Push Up (wrist 2 against 0) is harsher; the machine and cable fail the pool');
    const incline = poolNote(poolEntry('incline_db'), pool, { sessionEntryIds: ['bench_db', 'incline_db'] });
    assert.equal(incline.lines.SWAP, SWAP_NONE, 'its only other swap, Push Up, is harsher');
  });

  test('R-08-014: first the first available same-stimulus swap, then the first available joint-friendlier one: the fixture\'s barbell bench gives 10.1\'s example line, and both preferences hold against the list order', () => {
    const pool = poolIds(fullGym());
    const bench = poolEntry('bench_bb');
    assert.equal(poolNote(bench, pool).lines.SWAP, EXAMPLE_LINES.SWAP);
    const benchReordered = {
      ...bench,
      swaps: [
        { entryId: 'bench_db', reasons: ['same_stimulus_other_equipment', 'joint_friendlier'] },
        { entryId: 'push_up', reasons: ['home_minimal'] },
        { entryId: 'chest_press_m', reasons: ['joint_friendlier', 'easier'] },
      ],
    };
    assert.equal(poolNote(benchReordered, pool).lines.SWAP, 'SWAP: Bench Press (Dumbbell) / Chest Press (Machine)');
    const gobletReordered = {
      ...poolEntry('goblet_squat'),
      swaps: [
        { entryId: 'reverse_lunge_db', reasons: ['joint_friendlier'] },
        { entryId: 'leg_press', reasons: ['same_stimulus_other_equipment', 'easier'] },
      ],
    };
    assert.equal(poolNote(gobletReordered, pool).lines.SWAP, 'SWAP: Leg Press (Machine) / Reverse Lunge (Dumbbell)');
  });
});

describe('renderExerciseNote: the week-one instruction on every prescription type (DESIGN.md 4.6 NoteInstruction, 10.1; [STR K3]; R-08-010)', () => {
  test('a reps_only calibration has no load step (step and unit null): 10.1\'s line, set 1 over 12 -> a harder variation, under 8 -> an easier one, naming no load; the short form keeps that direction', () => {
    const instruction = { kind: 'calibrate', upIfRepsAbove: 12, downIfRepsBelow: 8, rir: 2, step: null, unit: null };
    const ctx = { entry: PUSH_UP, rx: pushUpRx(), instruction, swaps: ['Incline Push Up'] };
    const result = render(pushUpSlot(), ctx);
    assert.equal(result.lines.DO, 'DO: 3 x 8-12, stop 1-2 reps before failure. Rest 2 min.');
    assert.equal(result.lines.PROGRESS, 'PROGRESS: week 1 = calibration: set 1 over 12 -> ask for a harder variation; under 8 -> ask for an easier one.');
    assert.equal(result.level, 0);
    assert.equal(result.overBudget, false);
    const short = render(pushUpSlot(), { ...ctx, R: withBudget(100) });
    assert.equal(short.level, 3);
    assert.equal(short.lines.PROGRESS, 'PROGRESS: week 1: set 1 over 12 -> harder variation; under 8 -> easier variation.');
  });

  test('a carried-forward nominal load calibrates without a load step too (step null): 10.1\'s line, over 10 -> a harder variation, under 6 -> an easier one, no step named', () => {
    const instruction = { kind: 'calibrate', upIfRepsAbove: 10, downIfRepsBelow: 6, rir: 2, step: null, unit: null };
    const rx = straightRx({ lo: 6, hi: 10, load: 2000, grid: ASSIST_KG, next: { allSetsAt: 10, load: 1500, restartAt: 6 } });
    const result = render(makeSlot({ entry: ASSISTED_PULL_UP, templateType: 'bodyweight_assisted' }), { entry: ASSISTED_PULL_UP, rx, instruction, swaps: ['Lat Pulldown (Cable)'] });
    assert.equal(result.lines.PROGRESS, 'PROGRESS: week 1 = calibration: set 1 over 10 -> ask for a harder variation; under 6 -> ask for an easier one.');
  });

  test('a band logged within 21 days (a nominal weight_reps entry): the instruction startingLoads gives it, {step: null, unit: "kg"}, renders 10.1\'s line without a step instead of throwing, so the plan build goes on (arms NEW-1)', () => {
    const band = { ...makeEntry({ id: 'toy_band_hammer_curl', title: 'Hammer Curl (Band)', equipmentClass: 'band', role: 'accessory', setup: 'Stand on the band, palms in', cues: ['Elbows at your sides', 'Slow on the way down'] }), loadModel: 'nominal', smallestStep: { kg: null, lb: null, basis: 'toy band' } };
    const instruction = { kind: 'calibrate', upIfRepsAbove: 15, downIfRepsBelow: 12, rir: 2, step: null, unit: 'kg' };
    const rx = straightRx({ sets: 5, lo: 12, hi: 15, rirMin: 0, rirMax: 2, load: 1000, grid: null, next: null });
    const ctx = { entry: band, rx, instruction, swaps: [] };
    const result = render(makeSlot({ entry: band, restSeconds: 60 }), ctx);
    assert.equal(result.lines.DO, 'DO: 5 x 12-15, last set to failure. Rest 1 min.');
    assert.equal(result.lines.PROGRESS, 'PROGRESS: week 1 = calibration: set 1 over 15 -> ask for a harder variation; under 12 -> ask for an easier one.');
    assert.equal(result.overBudget, false);
    const short = render(makeSlot({ entry: band, restSeconds: 60 }), { ...ctx, R: withBudget(100) });
    assert.equal(short.lines.PROGRESS, 'PROGRESS: week 1: set 1 over 15 -> harder variation; under 12 -> easier variation.');
  });

  test('a hold calibrates in seconds ({step: 5, unit: "s"}): 10.1\'s line, set 1 easy -> add 5 s, not finished -> drop 5 s, never a load; the short form keeps that direction', () => {
    const instruction = { kind: 'calibrate', upIfRepsAbove: null, downIfRepsBelow: null, rir: null, step: 5, unit: 's' };
    const ctx = { entry: PLANK, rx: plankRx(30), instruction, swaps: ['Dead Bug'] };
    const result = render(plankSlot(), ctx);
    assert.equal(result.lines.DO, 'DO: 3 x 30 s. Rest 1 min.');
    assert.equal(result.lines.PROGRESS, 'PROGRESS: week 1 = calibration: set 1 easy -> add 5 s; set 1 not finished -> drop 5 s.');
    assert.equal(result.level, 0);
    const short = render(plankSlot(), { ...ctx, R: withBudget(100) });
    assert.equal(short.level, 3);
    assert.equal(short.lines.PROGRESS, 'PROGRESS: week 1: set 1 easy -> +5 s; not finished -> -5 s.');
  });

  test('a calibrate step without a unit on a duration exercise, which has no weight, is in seconds as well, never a load', () => {
    const instruction = { kind: 'calibrate', upIfRepsAbove: null, downIfRepsBelow: null, rir: null, step: 5 };
    const result = render(plankSlot(), { entry: PLANK, rx: plankRx(30), instruction, swaps: ['Dead Bug'] });
    assert.equal(result.lines.PROGRESS, 'PROGRESS: week 1 = calibration: set 1 easy -> add 5 s; set 1 not finished -> drop 5 s.');
  });

  test('an assisted exercise calibrates with its assistance step ({step: 5, unit: "kg"}): over 10 -> 5 kg less assistance, under 6 -> 5 kg more, the short form likewise ([PRO 2.10]: harder is less assistance)', () => {
    const instruction = { kind: 'calibrate', upIfRepsAbove: 10, downIfRepsBelow: 6, rir: 2, step: 5, unit: 'kg' };
    const rx = straightRx({ lo: 6, hi: 10, load: 2000, grid: ASSIST_KG, next: { allSetsAt: 10, load: 1500, restartAt: 6 } });
    const slot = makeSlot({ entry: ASSISTED_PULL_UP, templateType: 'bodyweight_assisted' });
    const ctx = { entry: ASSISTED_PULL_UP, rx, instruction, swaps: ['Lat Pulldown (Cable)'] };
    const result = render(slot, ctx);
    assert.equal(result.lines.PROGRESS, 'PROGRESS: week 1 = calibration: set 1 over 10 -> use 5 kg less assistance; under 6 -> use 5 kg more assistance.');
    assert.equal(result.level, 0);
    const short = render(slot, { ...ctx, R: withBudget(100) });
    assert.equal(short.level, 3);
    assert.equal(short.lines.PROGRESS, 'PROGRESS: week 1: set 1 over 10 -> -5 kg assistance; under 6 -> +5 kg assistance.');
  });

  test('a carry calibrates with its load step and no rep fields: set 1 easy -> add 2.5 kg, not finished -> drop 2.5 kg, no empty field', () => {
    const carry = carryEntry({ id: 'toy_trap_bar_carry', title: 'Trap Bar Carry', distanceCapM: 60 });
    const instruction = { kind: 'calibrate', upIfRepsAbove: null, downIfRepsBelow: null, rir: null, step: 2.5, unit: 'kg' };
    const result = render(carrySlot(carry), { entry: carry, rx: carryRx({ distanceM: 40, base: { sets: 3, distanceM: 40 } }), instruction, swaps: ['Suitcase Carry'] });
    assert.equal(result.lines.PROGRESS, 'PROGRESS: week 1 = calibration: set 1 easy -> add 2.5 kg; set 1 not finished -> drop 2.5 kg.');
  });

  test('find_working_weight on a reps_only or a duration exercise adds no find-a-weight phrase: neither has a weight (10.1)', () => {
    const repsOnly = render(pushUpSlot(), { entry: PUSH_UP, rx: pushUpRx(), instruction: { kind: 'find_working_weight', reps: 10, rir: 2 }, swaps: ['Incline Push Up'] });
    assert.equal(repsOnly.lines.DO, 'DO: 3 x 8-12, stop 1-2 reps before failure. Rest 2 min.');
    assert.doesNotMatch(repsOnly.text, /find a weight/i);

    const hold = render(plankSlot(), { entry: PLANK, rx: plankRx(30), instruction: { kind: 'find_working_weight', reps: null, rir: null, seconds: 30 }, swaps: ['Dead Bug'] });
    assert.equal(hold.lines.DO, 'DO: 3 x 30 s. Rest 1 min.');
    assert.equal(hold.lines.PROGRESS, 'PROGRESS: all sets at 30 s -> add 5 s.');
    assert.doesNotMatch(hold.text, /find a weight/i);
  });

  test('an empty load on a loaded type without an instruction still states find-your-working-weight, with [STR K3]\'s {mid} 10 of 8-12 and {rir} max(1, rirMax): RIR 0-0 reads "with 1 left", 1-2 "with 2 left", 2-3 "with 3 left"', () => {
    const cases = [
      [0, 0, 'DO: 3 x 8-12, last set to failure. Rest 2 min. Start light: find a weight for about 10 reps with 1 left.'],
      [1, 2, 'DO: 3 x 8-12, stop 1-2 reps before failure. Rest 2 min. Start light: find a weight for about 10 reps with 2 left.'],
      [2, 3, 'DO: 3 x 8-12, stop 2-3 reps before failure. Rest 2 min. Start light: find a weight for about 10 reps with 3 left.'],
    ];
    for (const [rirMin, rirMax, line] of cases) {
      const result = render(makeSlot({ entry: BENCH_EXAMPLE }), { entry: BENCH_EXAMPLE, rx: straightRx({ load: null, rirMin, rirMax }), instruction: null, swaps: EXAMPLE_SWAPS });
      assert.equal(result.lines.DO, line, `RIR ${rirMin}-${rirMax}`);
    }
  });

  test('the same for a weighted bodyweight exercise whose added weight is not known yet: 3 x 6-10 reads "about 8 reps with 2 left"', () => {
    const rx = straightRx({ lo: 6, hi: 10, load: null, grid: { kind: 'linear', unit: 'kg', base: 0, step: 250, max: null } });
    const result = render(makeSlot({ entry: WEIGHTED_DIP, templateType: 'bodyweight_weighted' }), { entry: WEIGHTED_DIP, rx, instruction: null, swaps: ['Chest Dip'] });
    assert.equal(result.lines.DO, 'DO: 3 x 6-10, stop 1-2 reps before failure. Rest 2 min. Start light: find a weight for about 8 reps with 2 left.');
  });

  test('the same for an assisted bodyweight exercise whose assistance is not known yet (10.1 lists bodyweight_assisted among the loaded types): 3 x 6-10 reads "about 8 reps with 2 left", with or without K3\'s instruction', () => {
    const rx = straightRx({ lo: 6, hi: 10, load: null, grid: ASSIST_KG, next: null });
    const slot = makeSlot({ entry: ASSISTED_PULL_UP, templateType: 'bodyweight_assisted' });
    for (const instruction of [null, { kind: 'find_working_weight', reps: 8, rir: 2 }]) {
      const result = render(slot, { entry: ASSISTED_PULL_UP, rx, instruction, swaps: ['Lat Pulldown (Cable)'] });
      assert.equal(result.lines.DO, 'DO: 3 x 6-10, stop 1-2 reps before failure. Rest 2 min. Start light: find a weight for about 8 reps with 2 left.', `instruction ${JSON.stringify(instruction)}`);
    }
  });
});

describe('renderExerciseNote: the injury reserve of a hold or a carry in words (DESIGN.md 10.1 DO row, 8.1 change 133, 16.4 #33; C2)', () => {
  const RESERVE = 'Keep every set short of your limit.';
  const RESERVE_SHORT = 'Stay short of your limit.';
  const walk = carryEntry({ id: 'toy_walking_lunge', title: 'Walking Lunge (Dumbbell)', equipmentClass: 'dumbbell', implementsCount: 2, distanceCapM: 30 });
  const walkSlot = (extraRir) => ({ ...carrySlot(walk), restSeconds: 60, extraRir });
  const walkRx = (overrides = {}) => carryRx({ distanceM: 15, base: { sets: 3, distanceM: 15 }, ...overrides });
  const holdSlot = (extraRir) => ({ ...plankSlot(), extraRir });

  test('a carry whose slot carries the reserve (extraRir 1) reads 10.1\'s example: "DO: 3 x 15 m. Rest 1 min. Keep every set short of your limit."', () => {
    const result = render(walkSlot(1), { entry: walk, rx: walkRx(), swaps: ['Goblet Squat'] });
    assert.equal(result.lines.DO, `DO: 3 x 15 m. Rest 1 min. ${RESERVE}`);
    assert.equal(result.level, 0);
  });

  test('without the reserve (extraRir 0) the carry\'s DO line states no reserve, as before', () => {
    const result = render(walkSlot(0), { entry: walk, rx: walkRx(), swaps: ['Goblet Squat'] });
    assert.equal(result.lines.DO, 'DO: 3 x 15 m. Rest 1 min.');
  });

  test('a hold with the reserve says it too: "DO: 3 x 30 s. Rest 1 min. Keep every set short of your limit."', () => {
    assert.equal(render(holdSlot(2), { entry: PLANK, rx: plankRx(30), swaps: ['Dead Bug'] }).lines.DO, `DO: 3 x 30 s. Rest 1 min. ${RESERVE}`);
    assert.equal(render(holdSlot(0), { entry: PLANK, rx: plankRx(30), swaps: ['Dead Bug'] }).lines.DO, 'DO: 3 x 30 s. Rest 1 min.');
  });

  test('the reserve phrase comes before every other extra: "Lighter this week." and the find-your-working-weight phrase follow it', () => {
    const rx = { ...walkRx({ load: null, nextLoad: null }), overlays: ['ov-0003'], lighter: true };
    const result = render(walkSlot(1), { entry: walk, rx, instruction: { kind: 'find_working_weight', reps: null, rir: null }, swaps: ['Goblet Squat'] });
    assert.equal(result.lines.DO, `DO: 3 x 15 m. Rest 1 min. ${RESERVE} Lighter this week. Start light: find a weight you can finish every set with.`);
  });

  test('from level 2 the reserve takes its short form, with the other short forms (10.2)', () => {
    const result = render(walkSlot(1), { entry: walk, rx: walkRx(), swaps: ['Goblet Squat'], R: withBudget(100) });
    assert.equal(result.level, 3);
    assert.equal(result.lines.DO, `DO: 3 x 15 m. Rest 1 min. ${RESERVE_SHORT}`);
  });

  test('a rep scheme states its reserve in its effort phrase, so its DO line gets no reserve phrase', () => {
    const slot = { ...benchSlot(), extraRir: 1 };
    assert.equal(render(slot, benchCtx({ rx: straightRx({ rirMin: 2, rirMax: 3 }) })).lines.DO, 'DO: 3 x 8-12, stop 2-3 reps before failure. Rest 2 min.');
  });

  test('the phrase reads in the plan\'s language where the phrasebook translates it (10.4), English otherwise', () => {
    const phrasebook = localized(EN(), 'de', { 'extra.reserve': 'Bleib bei jedem Satz unter deinem Limit.' });
    assert.equal(render(walkSlot(1), { entry: walk, rx: walkRx(), swaps: ['Goblet Squat'], phrasebook }).lines.DO, 'DO: 3 x 15 m. Rest 1 min. Bleib bei jedem Satz unter deinem Limit.');
  });
});

describe('renderExerciseNote: a reps_only track shows [lo, cap] (DESIGN.md 8.1 change 134, 10.1; [GEN 2.7], [PRO 2.2, 2.10])', () => {
  const nordic = makeEntry({ id: 'toy_nordic_curl', title: 'Nordic Hamstring Curl', type: 'reps_only', equipmentClass: 'none', role: 'accessory', setup: 'Knees on a pad, heels anchored', cues: ['Hips straight', 'Lower as slowly as you can'] });
  const repsOnlyRx = (sets, lo, hi) => straightRx({ sets, lo, hi, rirMin: 2, rirMax: 3, load: null, grid: null, next: null });

  test('change 134\'s lines: the Nordic curl at [5, 8] reads "DO: 2 x 5-8" and "PROGRESS: all sets at 8 -> ask for a harder variation.", its range alternative [6, 10] within 8 "6-8", the glute-ham raise "6-12" at its cap 12', () => {
    const cases = [
      [[2, 5, 8], 'DO: 2 x 5-8, stop 2-3 reps before failure. Rest 2 min.', 'PROGRESS: all sets at 8 -> ask for a harder variation.'],
      [[2, 6, 8], 'DO: 2 x 6-8, stop 2-3 reps before failure. Rest 2 min.', 'PROGRESS: all sets at 8 -> ask for a harder variation.'],
      [[2, 6, 12], 'DO: 2 x 6-12, stop 2-3 reps before failure. Rest 2 min.', 'PROGRESS: all sets at 12 -> ask for a harder variation.'],
    ];
    for (const [[sets, lo, hi], doLine, progressLine] of cases) {
      const result = render(makeSlot({ entry: nordic, templateType: 'reps_only' }), { entry: nordic, rx: repsOnlyRx(sets, lo, hi), swaps: ['Glute Ham Raise'] });
      assert.equal(result.lines.DO, doLine, `${lo}-${hi}`);
      assert.equal(result.lines.PROGRESS, progressLine, `${lo}-${hi}`);
      assert.doesNotMatch(result.text, /find a weight|kg|restart at/, `${lo}-${hi}: a reps_only exercise has no weight and no restart below the cap`);
    }
  });
});

describe('renderExerciseNote: the compaction levels of DESIGN.md 10.2', () => {
  // Fresh render of the toy bench note: level 0 is 365, level 1 (two cues) 341, level 2 (DO's short effort) 327 and
  // level 3 (only the shoulder caution, the region of highest stress) 289 characters.
  const LEVELS = [
    { DO: DO_A, HOW: HOW_L0, PROGRESS: PROGRESS_A, SWAP: SWAP_52 },
    { DO: DO_A, HOW: HOW_L1, PROGRESS: PROGRESS_A, SWAP: SWAP_52 },
    { DO: DO_A_SHORT, HOW: HOW_L1, PROGRESS: PROGRESS_A, SWAP: SWAP_52 },
    { DO: DO_A_SHORT, HOW: HOW_L3, PROGRESS: PROGRESS_A, SWAP: SWAP_52 },
  ];
  const cases = [
    [400, 0, 365],
    [365, 0, 365],
    [364, 1, 341],
    [341, 1, 341],
    [340, 2, 327],
    [327, 2, 327],
    [326, 3, 289],
    [289, 3, 289],
  ];
  for (const [budget, level, length] of cases) {
    test(`budget ${budget}: the lowest level that fits is ${level} (${length} characters)`, () => {
      const result = render(benchSlot(), benchCtx({ R: withBudget(budget) }));
      expectNote(result, { lines: LEVELS[level], level });
      assert.equal(result.length, length);
    });
  }

  test('budget 288: still over at level 3, reported overBudget, never cutting the rest, a swap name or a cue below two', () => {
    const result = render(benchSlot(), benchCtx({ R: withBudget(288) }));
    expectNote(result, { lines: LEVELS[3], level: 3, overBudget: true });
    assert.equal(result.length, 289);
    assert.ok(result.lines.DO.includes('Rest 2 min.'));
    assert.ok(result.lines.SWAP.includes('Bench Press (Dumbbell)') && result.lines.SWAP.includes('Chest Press (Machine)'));
  });

  test('level 3 keeps the caution of the region where the entry\'s stress is highest', () => {
    const wristHeavy = { ...BENCH, joints: { ...BENCH.joints, shoulder: 1, wrist: 3 } };
    const result = render(benchSlot(), benchCtx({ entry: wristHeavy, stressByRegion: { shoulder: 1, wrist: 3 }, R: withBudget(250) }));
    assert.equal(result.level, 3);
    assert.equal(result.lines.HOW, 'HOW: Bar low in the palm, wrists straight. Feet planted, shoulder blades squeezed. Lower the bar to the sternum. Press up and slightly back.');
  });

  test('level 3 breaks a stress tie by region order: shoulder before wrist, whatever the order of cautionIds', () => {
    const even = { ...BENCH, joints: { ...BENCH.joints, shoulder: 2, wrist: 2 } };
    const reversed = ['bar_low_in_palm', 'grip_slow_lowering'];
    const result = render(benchSlot({ cautionIds: reversed }), benchCtx({ entry: even, cautionIds: reversed, stressByRegion: { shoulder: 2, wrist: 2 }, R: withBudget(250) }));
    assert.equal(result.level, 3);
    assert.equal(result.lines.HOW, HOW_L3);
  });

  test('an entry with two cues keeps both at every level', () => {
    const result = render(makeSlot({ entry: BENCH_EXAMPLE }), { entry: BENCH_EXAMPLE, rx: straightRx(), swaps: EXAMPLE_SWAPS, R: withBudget(100) });
    assert.equal(result.level, 3);
    assert.equal(result.overBudget, true);
    assert.equal(result.lines.HOW, EXAMPLE_LINES.HOW);
    assert.equal(result.lines.SWAP, EXAMPLE_LINES.SWAP);
  });

  test('the worst case of V8 (top set with 4 back-off sets, calibration, a 36-character caution, 38-character setup, three 28-character cues, two 41-character swap titles) fits within 400: kg at level 2 (432, 402, 367), lb at level 1 (428, 398)', () => {
    const worst = makeEntry({
      id: 'toy_worst_case',
      title: 'Bench Press (Barbell)',
      setup: 'Feet planted, shoulder blades squeezed',
      cues: ['Lower the bar to the sternum', 'Drive up and back to lockout', 'Keep the glutes on the bench'],
      cautions: [{ id: 'long_caution', region: 'shoulder', noteText: 'Use a lighter load, stop if painful.' }],
      joints: { shoulder: 2, elbow: 1, wrist: 1 },
    });
    const swaps = ['Iso-Lateral Incline Chest Press (Machine)', 'Iso-Lateral Decline Chest Press (Machine)'];
    const how = 'HOW: Use a lighter load, stop if painful. Feet planted, shoulder blades squeezed. Lower the bar to the sternum. Drive up and back to lockout.';
    const swap = 'SWAP: Iso-Lateral Incline Chest Press (Machine) / Iso-Lateral Decline Chest Press (Machine)';
    const expected = {
      kg: {
        level: 2,
        length: 367,
        lines: {
          DO: 'DO: 1 x 3-5 top set, then 4 x 5-6 lighter, 1-2 reps short. Rest 3 min.',
          HOW: how,
          PROGRESS: 'PROGRESS: week 1: set 1 over 5 -> +2.5 kg; under 3 -> -2.5 kg.',
          SWAP: swap,
        },
      },
      lb: {
        level: 1,
        length: 398,
        lines: {
          DO: 'DO: 1 x 3-5 top set, then 4 x 5-6 lighter, stop 1-2 reps before failure. Rest 3 min.',
          HOW: how,
          PROGRESS: 'PROGRESS: week 1 = calibration: set 1 over 5 -> add 5 lb; under 3 -> drop 5 lb.',
          SWAP: swap,
        },
      },
    };
    for (const [unit, grid, stepDisplay] of [
      ['kg', LINEAR_KG, 2.5],
      ['lb', { kind: 'linear', unit: 'lb', base: 4500, step: 500, max: null }, 5],
    ]) {
      const rx = {
        ...straightRx({ sets: 5, lo: 3, hi: 5, load: 10000, stepC: grid.step, grid }),
        target: 4,
        topSet: { repRange: [3, 5], target: 4 },
        backoff: { sets: 4, repRange: [5, 6], load: 9000 },
      };
      const slot = makeSlot({ entry: worst, scheme: 'top_backoff', restSeconds: 180, cautionIds: ['long_caution'] });
      const instruction = { kind: 'calibrate', upIfRepsAbove: 5, downIfRepsBelow: 3, rir: 2, step: stepDisplay, unit };
      const result = render(slot, { entry: worst, rx, unit, swaps, instruction, cautionIds: ['long_caution'], stressByRegion: { shoulder: 2 } });
      expectNote(result, { lines: expected[unit].lines, level: expected[unit].level });
      assert.equal(result.length, expected[unit].length, unit);
      assert.ok(result.length <= 400);
    }
  });
});

describe('renderExerciseNote: notes measured as written (DESIGN.md 10.2; [PRO] edge case 73; [SYN] test list item 24)', () => {
  test('a level-0 note of 385 characters with a carried-over HOW and SWAP is written as it stands', () => {
    const result = render(benchSlot(), benchCtx({ carried: { HOW: HOW_OLD, SWAP: SWAP_72 } }));
    expectNote(result, { lines: { DO: DO_A, HOW: HOW_OLD, PROGRESS: PROGRESS_A, SWAP: SWAP_72 }, level: 0 });
    assert.equal(result.length, 385);
  });

  test('its DO gains " Lighter this week.": 404 with the carried HOW, written at 390 with DO\'s short form and HOW unchanged', () => {
    const result = render(benchSlot(), benchCtx({ rx: withOverlay(straightRx()), carried: { HOW: HOW_OLD, SWAP: SWAP_72 } }));
    expectNote(result, { lines: { DO: DO_A_LIGHTER_SHORT, HOW: HOW_OLD, PROGRESS: PROGRESS_A, SWAP: SWAP_72 }, level: 2 });
    assert.equal(result.length, 390);
  });

  test('a note of 396 is 415 with the lighter DO and still 401 with the short form: HOW is rendered again at the lowest level that fits (level 1, 391)', () => {
    const plain = render(benchSlot(), benchCtx({ carried: { HOW: HOW_L0, SWAP: SWAP_83 } }));
    assert.equal(plain.length, 396);
    assert.equal(plain.level, 0);

    const result = render(benchSlot(), benchCtx({ rx: withOverlay(straightRx()), carried: { HOW: HOW_L0, SWAP: SWAP_83 } }));
    expectNote(result, { lines: { DO: DO_A_LIGHTER, HOW: HOW_L1, PROGRESS: PROGRESS_A, SWAP: SWAP_83 }, level: 1, renderedAgain: ['HOW'] });
    assert.equal(result.length, 391);
  });

  test('the same 396-character note whose HOW the user rewrote (userOwned HOW) fits at level 0 with that HOW neither counted nor rendered again (212)', () => {
    const result = render(benchSlot(), benchCtx({ rx: withOverlay(straightRx()), carried: { HOW: HOW_L0, SWAP: SWAP_83 }, userOwned: ['HOW'] }));
    expectNote(result, { lines: { DO: DO_A_LIGHTER, HOW: HOW_L0, PROGRESS: PROGRESS_A, SWAP: SWAP_83 }, level: 0, userOwned: ['HOW'] });
    assert.equal(result.length, 212);
  });

  test('a SWAP line the user deleted (userOwned SWAP) is not counted either (331)', () => {
    const result = render(benchSlot(), benchCtx({ rx: withOverlay(straightRx()), carried: { HOW: HOW_L0, SWAP: SWAP_83 }, userOwned: ['SWAP'] }));
    expectNote(result, { lines: { DO: DO_A_LIGHTER, HOW: HOW_L0, PROGRESS: PROGRESS_A, SWAP: SWAP_83 }, level: 0, userOwned: ['SWAP'] });
    assert.equal(result.length, 331);
  });

  test('the STOP line moved onto a level-0 note of 350: 406 as carried and 392 with the short form, HOW unchanged', () => {
    const without = render(benchSlot(), benchCtx({ carried: { HOW: HOW_OLD, SWAP: SWAP_37 } }));
    expectNote(without, { lines: { DO: DO_A, HOW: HOW_OLD, PROGRESS: PROGRESS_A, SWAP: SWAP_37 }, level: 0 });
    assert.equal(without.length, 350);

    const withStop = render(benchSlot(), benchCtx({ carried: { HOW: HOW_OLD, SWAP: SWAP_37 }, safetyLine: true }));
    expectNote(withStop, { lines: { DO: DO_A_SHORT, HOW: HOW_OLD, PROGRESS: PROGRESS_A, SWAP: SWAP_37, STOP }, level: 2 });
    assert.equal(withStop.length, 392);
  });

  test('with the lighter DO and the STOP line, a carried HOW that leaves no room is rendered again down to level 3, SWAP kept (395)', () => {
    const result = render(benchSlot(), benchCtx({ rx: withOverlay(straightRx()), carried: { HOW: HOW_L0, SWAP: SWAP_83 }, safetyLine: true }));
    expectNote(result, { lines: { DO: DO_A_LIGHTER_SHORT, HOW: HOW_L3, PROGRESS: PROGRESS_A, SWAP: SWAP_83, STOP }, level: 3, renderedAgain: ['HOW'] });
    assert.equal(result.length, 395);
  });

  test('a counted carried-over SWAP is rendered again only when level 3 is still over budget with it (404 -> 364)', () => {
    const result = render(benchSlot(), benchCtx({ rx: withOverlay(straightRx()), carried: { HOW: HOW_L0, SWAP: SWAP_92 }, safetyLine: true }));
    expectNote(result, { lines: { DO: DO_A_LIGHTER_SHORT, HOW: HOW_L3, PROGRESS: PROGRESS_A, SWAP: SWAP_52, STOP }, level: 3, renderedAgain: ['HOW', 'SWAP'] });
    assert.equal(result.length, 364);
  });

  test('a SWAP the user owns is never rendered again by the budget: the carried HOW then fits at level 0 (387)', () => {
    const result = render(benchSlot(), benchCtx({ rx: withOverlay(straightRx()), carried: { HOW: HOW_L0, SWAP: SWAP_92 }, safetyLine: true, userOwned: ['SWAP'] }));
    expectNote(result, { lines: { DO: DO_A_LIGHTER, HOW: HOW_L0, PROGRESS: PROGRESS_A, SWAP: SWAP_92, STOP }, level: 0, userOwned: ['SWAP'] });
    assert.equal(result.length, 387);
  });

  test('a HOW the user owns is never rendered again by the budget, even when the counted SWAP must be (budget 230)', () => {
    const result = render(benchSlot(), benchCtx({
      rx: withOverlay(straightRx()),
      carried: { HOW: HOW_L0, SWAP: SWAP_92 },
      safetyLine: true,
      userOwned: ['HOW'],
      R: withBudget(230),
    }));
    assert.equal(result.lines.HOW, HOW_L0, 'the user\'s HOW stays in lines, unrendered');
    assert.equal(result.lines.SWAP, SWAP_52);
    assert.deepEqual([...result.renderedAgain].sort(), ['SWAP']);
    assert.equal(result.text, [DO_A_LIGHTER_SHORT, PROGRESS_A, SWAP_52, STOP].join('\n'));
    assert.equal(result.length, 223);
    assert.equal(result.overBudget, false);
  });
});

describe('renderExerciseNote: the STOP line outside the budget (stopOutsideBudget, placeStopLine mode overBudget; DESIGN.md 4.18, 10.1 second step, 10.6)', () => {
  test('a fresh note that cannot carry STOP within 300 (345 at best): at level 3 with STOP written but neither in text nor in length (289), not overBudget', () => {
    const rules = withBudget(300);
    const counted = render(benchSlot(), benchCtx({ safetyLine: true, R: rules }));
    expectNote(counted, { lines: { DO: DO_A_SHORT, HOW: HOW_L3, PROGRESS: PROGRESS_A, SWAP: SWAP_52, STOP }, level: 3, overBudget: true });
    assert.equal(counted.length, 345);

    const outside = render(benchSlot(), benchCtx({ safetyLine: true, stopOutsideBudget: true, R: rules }));
    expectNote(outside, { lines: { DO: DO_A_SHORT, HOW: HOW_L3, PROGRESS: PROGRESS_A, SWAP: SWAP_52, STOP }, level: 3, stopOutside: true });
    assert.equal(outside.length, 289);
  });

  test('a counted carried-over HOW stays while the note without STOP fits: budget 330, 320 at level 3 with HOW and SWAP as carried (with STOP counted it is over even with both rendered again, 345)', () => {
    const rules = withBudget(330);
    const carried = { HOW: HOW_L3, SWAP: SWAP_83 };
    assert.equal(render(benchSlot(), benchCtx({ carried, safetyLine: true, R: rules })).overBudget, true);

    const result = render(benchSlot(), benchCtx({ carried, safetyLine: true, stopOutsideBudget: true, R: rules }));
    expectNote(result, { lines: { DO: DO_A_SHORT, HOW: HOW_L3, PROGRESS: PROGRESS_A, SWAP: SWAP_83, STOP }, level: 3, stopOutside: true });
    assert.equal(result.length, 320);
  });

  test('a counted carried-over HOW is rendered again when the note without STOP does not fit: budget 360, 401 with the lighter DO and the carried HOW, 339 with HOW at level 3, SWAP kept', () => {
    const rules = withBudget(360);
    const ctx = { rx: withOverlay(straightRx()), carried: { HOW: HOW_L0, SWAP: SWAP_83 }, safetyLine: true, R: rules };
    assert.equal(render(benchSlot(), benchCtx(ctx)).overBudget, true, 'with STOP counted: 395, then 364 with SWAP rendered again');

    const result = render(benchSlot(), benchCtx({ ...ctx, stopOutsideBudget: true }));
    expectNote(result, { lines: { DO: DO_A_LIGHTER_SHORT, HOW: HOW_L3, PROGRESS: PROGRESS_A, SWAP: SWAP_83, STOP }, level: 3, renderedAgain: ['HOW'], stopOutside: true });
    assert.equal(result.length, 339);
  });
});

describe('renderExerciseNote: what may render HOW or SWAP again (DESIGN.md 10.6)', () => {
  test('nothing else does: a newer database text, a better swap now available or a named swap now in the session keeps both carried lines', () => {
    const changed = { ...BENCH, note: { setup: 'Feet flat, blades tight', cues: ['Bar to the sternum', 'Press back over the shoulders'] } };
    const result = render(benchSlot(), benchCtx({ entry: changed, swaps: ['Floor Press (Dumbbell)', 'Push Up'], carried: { HOW: HOW_OLD, SWAP: SWAP_52 } }));
    expectNote(result, { lines: { DO: DO_A, HOW: HOW_OLD, PROGRESS: PROGRESS_A, SWAP: SWAP_52 }, level: 0 });
  });

  test('a run whose re-fit is skipped and whose catalog lost a template the SWAP line names: SWAP rendered from the current pool, HOW kept', () => {
    const result = render(benchSlot(), benchCtx({ swaps: ['Floor Press (Dumbbell)', 'Push Up'], carried: { HOW: HOW_OLD } }));
    expectNote(result, { lines: { DO: DO_A, HOW: HOW_OLD, PROGRESS: PROGRESS_A, SWAP: 'SWAP: Floor Press (Dumbbell) / Push Up' }, level: 0 });
  });

  test('the exercise changed, a caution changed, REFRESH_NOTES or a new language: nothing carried, both lines rendered from the current inputs', () => {
    const result = render(benchSlot(), benchCtx({ carried: {} }));
    expectNote(result, { lines: { DO: DO_A, HOW: HOW_L0, PROGRESS: PROGRESS_A, SWAP: SWAP_52 }, level: 0 });
  });

  test('a carried line that the current character rules reject is rendered again', () => {
    const percentHow = 'HOW: Grip at 100% of shoulder width. Feet planted, shoulder blades squeezed. Lower the bar to the sternum.';
    const rules = makeRules({ 'notes.forbiddenChars': ['@', '%'] });
    const result = render(benchSlot(), benchCtx({ carried: { HOW: percentHow, SWAP: SWAP_52 }, R: rules }));
    expectNote(result, { lines: { DO: DO_A, HOW: HOW_L0, PROGRESS: PROGRESS_A, SWAP: SWAP_52 }, level: 0, renderedAgain: ['HOW'] });
  });

  test('a carried SWAP holding a Markdown marker is rendered again', () => {
    const marked = 'SWAP: **Bench Press (Dumbbell)** / Chest Press (Machine)';
    const result = render(benchSlot(), benchCtx({ carried: { HOW: HOW_OLD, SWAP: marked } }));
    expectNote(result, { lines: { DO: DO_A, HOW: HOW_OLD, PROGRESS: PROGRESS_A, SWAP: SWAP_52 }, level: 0, renderedAgain: ['SWAP'] });
  });

  test('the character rules apply to a line the user owns as well: it is rendered again and counted', () => {
    const percentHow = 'HOW: Grip at 100% of shoulder width. Feet planted, shoulder blades squeezed. Lower the bar to the sternum.';
    const rules = makeRules({ 'notes.forbiddenChars': ['@', '%'] });
    const result = render(benchSlot(), benchCtx({ carried: { HOW: percentHow, SWAP: SWAP_52 }, userOwned: ['HOW'], R: rules }));
    expectNote(result, { lines: { DO: DO_A, HOW: HOW_L0, PROGRESS: PROGRESS_A, SWAP: SWAP_52 }, level: 0, renderedAgain: ['HOW'] });
    assert.equal(result.length, 365);
  });

  test('a German HOW the user rewrote, whose setup phrase named the knee: after a knee report drops that phrase, HOW is rendered again, listed and counted although userOwned names it', () => {
    const requests = exported('phrasesNeeded')(germanDraft(), germanDb(), EN());
    const keyFor = (en) => {
      const request = requests.find((r) => r.en === en);
      assert.ok(request, `phrasesNeeded lists no phrase for ${JSON.stringify(en)}`);
      return request.key;
    };
    const setupKey = keyFor(GERMAN_BENCH.note.setup);
    const translations = {
      [keyFor(GERMAN_BENCH.note.cues[0])]: 'Stange zur Brustmitte senken',
      [keyFor(GERMAN_BENCH.note.cues[1])]: 'Nach oben und leicht zurück',
    };
    const storedHow = 'HOW: Füße fest, Knie über den Füßen. Stange zur Brustmitte senken. Nach oben und leicht zurück.';
    const phrasebook = localized(EN(), 'de', translations, { dropped: [setupKey] });
    const slot = makeSlot({ entry: GERMAN_BENCH });
    const result = render(slot, {
      entry: GERMAN_BENCH,
      rx: straightRx(),
      swaps: ['Chest Press (Machine)'],
      carried: { HOW: storedHow, SWAP: 'SWAP: Chest Press (Machine)' },
      userOwned: ['HOW'],
      phrasebook,
    });
    assert.ok(result.renderedAgain.includes('HOW'), `renderedAgain ${JSON.stringify(result.renderedAgain)}`);
    assert.notEqual(result.lines.HOW, storedHow);
    assert.ok(!/knie/i.test(result.lines.HOW), 'the dropped phrase is gone');
    assert.ok(result.lines.HOW.includes(GERMAN_BENCH.note.setup), 'the setup falls back to English until a new translation arrives (10.7)');
    assert.ok(result.text.includes(result.lines.HOW), 'the rendered-again HOW is counted');
    assert.equal(result.length, result.text.length);
  });
});

describe('renderExerciseNote: a carried line whose label was re-translated (DESIGN.md 10.6 fourth trigger, 16.4 #2)', () => {
  const V1 = Object.freeze({
    'label.HOW': 'WIE:',
    [EXAMPLE_KEYS.setup]: 'Füße fest, Schulterblätter zusammen',
    [EXAMPLE_KEYS.cue1]: 'Zur Brustmitte senken',
    [EXAMPLE_KEYS.cue2]: 'Nach oben und leicht zurück',
  });
  const STORED_WIE = 'WIE: Füße fest, Schulterblätter zusammen. Zur Brustmitte senken. Nach oben und leicht zurück.';
  const WIE_ENGLISH = 'WIE: Feet planted, shoulder blades pinched. Lower to mid-chest. Press up and slightly back.';
  const renderWith = (translations, overrides = {}) =>
    render(makeSlot({ entry: BENCH_EXAMPLE }), { entry: BENCH_EXAMPLE, rx: straightRx(), swaps: EXAMPLE_SWAPS, phrasebook: localized(EN(), 'de', translations), ...overrides });

  test('an English HOW carried into a phrasebook that translates the label as "WIE:" is rendered again under the new label, listed and counted (254)', () => {
    const result = renderWith({ 'label.HOW': 'WIE:' }, { carried: { HOW: EXAMPLE_LINES.HOW, SWAP: EXAMPLE_LINES.SWAP } });
    expectNote(result, { lines: { ...EXAMPLE_LINES, HOW: WIE_ENGLISH }, level: 0, renderedAgain: ['HOW'] });
    assert.equal(result.length, 254);
  });

  test('the same when the user owns that HOW (userOwned HOW): a re-translated label applies to it as well, so it is rendered again and counted', () => {
    const result = renderWith({ 'label.HOW': 'WIE:' }, { carried: { HOW: EXAMPLE_LINES.HOW, SWAP: EXAMPLE_LINES.SWAP }, userOwned: ['HOW'] });
    expectNote(result, { lines: { ...EXAMPLE_LINES, HOW: WIE_ENGLISH }, level: 0, renderedAgain: ['HOW'] });
  });

  test('a newer phrasebook that re-translates the HOW and SWAP labels renders both carried lines again under the new labels', () => {
    const result = renderWith({ ...V1, 'label.HOW': 'ANLEITUNG:', 'label.SWAP': 'TAUSCH:' }, { carried: { HOW: STORED_WIE, SWAP: EXAMPLE_LINES.SWAP } });
    expectNote(result, {
      lines: {
        DO: EXAMPLE_LINES.DO,
        HOW: 'ANLEITUNG: Füße fest, Schulterblätter zusammen. Zur Brustmitte senken. Nach oben und leicht zurück.',
        PROGRESS: EXAMPLE_LINES.PROGRESS,
        SWAP: 'TAUSCH: Bench Press (Dumbbell) / Chest Press (Machine)',
      },
      level: 0,
      renderedAgain: ['HOW', 'SWAP'],
    });
  });

  test('a changed translation of any other phrase changes nothing on its own: the carried "WIE:" line stays as stored (notesOutdated offers the refresh)', () => {
    const result = renderWith({ ...V1, [EXAMPLE_KEYS.cue1]: 'Zur Brustmitte absenken' }, { carried: { HOW: STORED_WIE, SWAP: EXAMPLE_LINES.SWAP } });
    expectNote(result, { lines: { ...EXAMPLE_LINES, HOW: STORED_WIE }, level: 0 });
  });
});

describe('renderExerciseNote: a phrase dropped after a later report (DESIGN.md 4.18 Phrasebook.dropped, 10.6, 10.7)', () => {
  const TRANSLATIONS = Object.freeze({
    [EXAMPLE_KEYS.setup]: 'Füße fest, Knie über den Füßen',
    [EXAMPLE_KEYS.cue1]: 'Stange zur Brustmitte senken',
    [EXAMPLE_KEYS.cue2]: 'Nach oben und leicht zurück',
  });
  const STORED_HOW = 'HOW: Füße fest, Knie über den Füßen. Stange zur Brustmitte senken. Nach oben und leicht zurück.';
  const HOW_ENGLISH_SETUP = 'HOW: Feet planted, shoulder blades pinched. Stange zur Brustmitte senken. Nach oben und leicht zurück.';
  const renderWith = (dropped, overrides = {}) =>
    render(makeSlot({ entry: BENCH_EXAMPLE }), { entry: BENCH_EXAMPLE, rx: straightRx(), swaps: EXAMPLE_SWAPS, phrasebook: localized(EN(), 'de', TRANSLATIONS, { dropped }), ...overrides });

  test('a dropped phrase renders in English, the other phrases as translated', () => {
    const result = renderWith([EXAMPLE_KEYS.setup]);
    expectNote(result, { lines: { ...EXAMPLE_LINES, HOW: HOW_ENGLISH_SETUP }, level: 0 });
  });

  test('dropped as key to text: a carried HOW that holds the dropped text is rendered again, listed and counted', () => {
    const result = renderWith({ [EXAMPLE_KEYS.setup]: TRANSLATIONS[EXAMPLE_KEYS.setup] }, { carried: { HOW: STORED_HOW, SWAP: EXAMPLE_LINES.SWAP } });
    expectNote(result, { lines: { ...EXAMPLE_LINES, HOW: HOW_ENGLISH_SETUP }, level: 0, renderedAgain: ['HOW'] });
  });

  test('dropped as key to text: a carried HOW that never used the dropped text (an English line stored before the translation) stays as it is', () => {
    const result = renderWith({ [EXAMPLE_KEYS.setup]: TRANSLATIONS[EXAMPLE_KEYS.setup] }, { carried: { HOW: EXAMPLE_LINES.HOW, SWAP: EXAMPLE_LINES.SWAP } });
    expectNote(result, { lines: EXAMPLE_LINES, level: 0 });
  });
});

// German fixtures for the dropped-phrase case (a synthetic profile; DESIGN.md 10.7).
const GERMAN_BENCH = makeEntry({
  id: 'bench_press_barbell',
  title: 'Bench Press (Barbell)',
  setup: 'Feet planted, shoulder blades pinched',
  cues: ['Lower to mid-chest', 'Press up and slightly back'],
  joints: { shoulder: 2, elbow: 1, wrist: 1 },
});

function germanDb() {
  return {
    version: '1.0.0',
    hash: 'sha256:toy',
    taxonomyVersion: '1.0.0',
    entries: new Map([[GERMAN_BENCH.id, GERMAN_BENCH]]),
    byTemplate: new Map([[GERMAN_BENCH.hevy.templateId, GERMAN_BENCH.id]]),
    slices: ['push-horizontal'],
  };
}

function germanDraft() {
  const slot = makeSlot({ entry: GERMAN_BENCH });
  return {
    schema: 'plan/1',
    planId: 'oberkoerper',
    name: 'Oberkörper 2x',
    profile: {
      schema: 'profile/1',
      planName: 'Oberkörper 2x',
      language: 'de',
      injuries: [{ region: 'knee', severity: 'mild', aggravatingTags: ['deep_knee_flexion'], restrictionTags: [], adviceUnmapped: false, description: 'Knie schmerzt beim Treppensteigen', professionalAdvice: null }],
      preferences: { loved: [], disliked: [], mustInclude: [], mustExclude: [], notes: '' },
      anythingElse: '',
    },
    prescription: {
      sessions: [{ key: 'A', title: 'A - Upper', kind: 'U', status: 'active', agreedCount: 1, userRoutineLines: [], slots: [slot] }],
      tracks: {},
      overlays: {},
      planState: { state: 'ACTIVE', lastEasyWeekEnd: null, lastVolumeChange: null, overlayHistory: [] },
    },
    draft: { loads: [], findings: [] },
  };
}

function localized(base, lang, translations, extra = {}) {
  const phrases = base !== null && typeof base.phrases === 'object' ? { ...base.phrases, ...translations } : { ...translations };
  return { ...base, lang, phrases, ...extra };
}

describe('renderExerciseNote: a stored translation that the current character rules reject (DESIGN.md 4.18, 10.4, 10.6)', () => {
  const PERCENT_RULES = makeRules({ 'notes.forbiddenChars': ['@', '%'] });
  const CAUTION_ID = 'moderate_grip_controlled_lowering';
  const KEYS = { ...EXAMPLE_KEYS, caution: `caution.bench_press_barbell.${CAUTION_ID}` };
  // Validated while the rules allowed "%"; the rules file has since added it to notes.forbiddenChars.
  const TRANSLATIONS = {
    [KEYS.setup]: 'Füße fest, Schulterblätter zusammen',
    [KEYS.cue1]: 'Zur Brustmitte 100%',
    [KEYS.cue2]: 'Nach oben und leicht zurück',
    [KEYS.caution]: 'Griff 80% breit, langsam ablassen.',
  };
  const STORED_HOW = 'HOW: Griff 80% breit, langsam ablassen. Füße fest, Schulterblätter zusammen. Zur Brustmitte 100%. Nach oben und leicht zurück.'; // 126
  const ENGLISH_FOR_REJECTED_HOW = 'HOW: Moderate grip, slow lowering. Füße fest, Schulterblätter zusammen. Lower to mid-chest. Nach oben und leicht zurück.'; // 120
  const slot = () => makeSlot({ entry: BENCH_EXAMPLE, cautionIds: [CAUTION_ID] });
  const ctx = (overrides = {}) => ({
    entry: BENCH_EXAMPLE,
    rx: straightRx(),
    swaps: EXAMPLE_SWAPS,
    cautionIds: [CAUTION_ID],
    stressByRegion: { shoulder: 2 },
    phrasebook: localized(EN(), 'de', TRANSLATIONS),
    ...overrides,
  });
  const exampleWith = (key, translation) =>
    render(makeSlot({ entry: BENCH_EXAMPLE }), { entry: BENCH_EXAMPLE, rx: straightRx(), swaps: EXAMPLE_SWAPS, safetyLine: true, phrasebook: localized(EN(), 'de', { [key]: translation }) });

  test('under the rules they were validated with, the translations are used as stored (289 characters)', () => {
    const result = render(slot(), ctx());
    expectNote(result, { lines: { ...EXAMPLE_LINES, HOW: STORED_HOW }, level: 0 });
    assert.equal(result.length, 289);
  });

  test('under notes.forbiddenChars ["@", "%"] the cue and the caution holding "%" read in English, the other phrases stay German (283 characters)', () => {
    const result = render(slot(), ctx({ R: PERCENT_RULES }));
    expectNote(result, { lines: { ...EXAMPLE_LINES, HOW: ENGLISH_FOR_REJECTED_HOW }, level: 0 });
    assert.equal(result.length, 283);
    assert.ok(!result.text.includes('%'), 'no forbidden character in the note');
  });

  test('a stop.line with "**", a do.sets template with "#" and a DO label with "@" each read in English: the 10.1 example with STOP (310 characters)', () => {
    const cases = [
      ['stop.line', '**Schmerz** -> stoppen und tauschen.'],
      ['do.sets', '{sets} x {reps}{perSide} (#Wdh.), {effort}. Pause {rest}.'],
      ['label.DO', 'TU@:'],
    ];
    for (const [key, translation] of cases) {
      const result = exampleWith(key, translation);
      expectNote(result, { lines: { ...EXAMPLE_LINES, STOP }, level: 0 });
      assert.equal(result.length, 310, key);
      for (const banned of ['@', '**', '__', '#', '`']) assert.ok(!result.text.includes(banned), `${key}: the note contains ${banned}`);
    }
  });

  test('the same keys with translations the rules accept are used: the German STOP text, "Pause 2 min." and the label "TUN:"', () => {
    const cases = [
      ['stop.line', 'stechender, zunehmender oder anhaltender Schmerz -> stoppen und tauschen.', 'STOP', 'STOP: stechender, zunehmender oder anhaltender Schmerz -> stoppen und tauschen.'],
      ['do.sets', '{sets} x {reps}{perSide}, {effort}. Pause {rest}.', 'DO', 'DO: 3 x 8-12, stop 1-2 reps before failure. Pause 2 min.'],
      ['label.DO', 'TUN:', 'DO', 'TUN: 3 x 8-12, stop 1-2 reps before failure. Rest 2 min.'],
    ];
    for (const [key, translation, label, line] of cases) {
      expectNote(exampleWith(key, translation), { lines: { ...EXAMPLE_LINES, STOP, [label]: line }, level: 0 });
    }
  });

  test('a carried HOW built from the rejected phrases is rendered again without them, listed in renderedAgain and counted (283)', () => {
    const result = render(slot(), ctx({ R: PERCENT_RULES, carried: { HOW: STORED_HOW, SWAP: EXAMPLE_LINES.SWAP } }));
    expectNote(result, { lines: { ...EXAMPLE_LINES, HOW: ENGLISH_FOR_REJECTED_HOW }, level: 0, renderedAgain: ['HOW'] });
    assert.equal(result.length, 283);
    assert.ok(!result.text.includes('%'), 'the new render holds no forbidden character');
  });

  test('the same when the user owns that HOW (userOwned HOW): the character rules apply to it as well, so it is rendered again and counted (283)', () => {
    const result = render(slot(), ctx({ R: PERCENT_RULES, carried: { HOW: STORED_HOW, SWAP: EXAMPLE_LINES.SWAP }, userOwned: ['HOW'] }));
    expectNote(result, { lines: { ...EXAMPLE_LINES, HOW: ENGLISH_FOR_REJECTED_HOW }, level: 0, renderedAgain: ['HOW'] });
    assert.equal(result.length, 283);
    assert.ok(!result.text.includes('%'), 'the new render holds no forbidden character');
  });
});

// ---------------------------------------------------------------------------------------------------------------
// placeStopLine: rendered notes stand in as {without, with} of a given counted length.

function rendered(length, budget = 400) {
  const without = { lines: {}, text: 'x'.repeat(length), length, level: 0, overBudget: length > budget, renderedAgain: [] };
  const withLength = length + 1 + STOP.length;
  const withStop = { lines: { STOP }, text: 'x'.repeat(withLength), length: withLength, level: 0, overBudget: withLength > budget, renderedAgain: [] };
  return { without, with: withStop };
}

function stopSession(slots) {
  return { key: 'A', title: 'A - Upper', kind: 'U', status: 'active', agreedCount: slots.filter((s) => s.managed).length, userRoutineLines: [], slots };
}

const gen = (key) => makeSlot({ key, entry: BENCH_EXAMPLE });
const user = (key) => makeSlot({ key, entry: BENCH_EXAMPLE, noteMode: 'user' });
const unmanaged = (key) => makeSlot({ key, entry: BENCH_EXAMPLE, managed: false });
const measure = (withStop, { capped = false, hasStop = false } = {}) => ({ capped, hasStop, withStop });

describe('placeStopLine (DESIGN.md 10.1 STOP order; C26)', () => {
  test('past an unmanaged note, a user-mode note and a note too long for STOP: the first generated note it fits', () => {
    const s = stopSession([unmanaged('A0'), user('A1'), gen('A2'), gen('A3'), gen('A4')]);
    const map = new Map([
      ['A0', rendered(200)],
      ['A2', rendered(380)],
      ['A3', rendered(300)],
      ['A4', rendered(100)],
    ]);
    assert.deepEqual(placeStopLine(s, map), { slot: 'A3', mode: 'fits' });
  });

  test('a note of exactly the budget with STOP fits (344 + 56 = 400)', () => {
    const s = stopSession([gen('A0'), gen('A1')]);
    assert.deepEqual(placeStopLine(s, new Map([['A0', rendered(344)], ['A1', rendered(10)]])), { slot: 'A0', mode: 'fits' });
    assert.deepEqual(placeStopLine(s, new Map([['A0', rendered(345)], ['A1', rendered(10)]])), { slot: 'A1', mode: 'fits' });
  });

  test('every generated note too long: the first generated note carries STOP outside its budget', () => {
    const s = stopSession([user('A0'), gen('A1'), gen('A2')]);
    const map = new Map([
      ['A1', rendered(390)],
      ['A2', rendered(399)],
    ]);
    assert.deepEqual(placeStopLine(s, map), { slot: 'A1', mode: 'overBudget' });
  });

  test('every managed note in the user\'s mode: STOP appended to the first of them, after any unmanaged exercise', () => {
    const s = stopSession([unmanaged('A0'), user('A1'), user('A2')]);
    assert.deepEqual(placeStopLine(s, new Map()), { slot: 'A1', mode: 'appended' });
  });

  test('a session without a managed exercise gives null', () => {
    const s = stopSession([unmanaged('A0'), unmanaged('A1')]);
    assert.equal(placeStopLine(s, new Map()), null);
  });

  test('the session\'s slot order decides, not the order of the rendered map (a reorder moves the STOP line)', () => {
    const s = stopSession([gen('A2'), gen('A0'), gen('A1')]);
    const map = new Map([
      ['A0', rendered(100)],
      ['A1', rendered(100)],
      ['A2', rendered(100)],
    ]);
    assert.deepEqual(placeStopLine(s, map), { slot: 'A2', mode: 'fits' });
  });

  test('the budget comes from the rules: at 300 a note of 250 no longer fits with STOP (306)', () => {
    const s = stopSession([gen('A0'), gen('A1')]);
    const map = new Map([
      ['A0', rendered(250, 300)],
      ['A1', rendered(200, 300)],
    ]);
    assert.deepEqual(placeStopLine(s, map, withBudget(300)), { slot: 'A1', mode: 'fits' });
  });

  test('the 350-character note measured as written (carried HOW) takes the STOP line after a too-long first note', () => {
    const first = gen('A0');
    const second = benchSlot({ key: 'A1' });
    const ctx = benchCtx({ carried: { HOW: HOW_OLD, SWAP: SWAP_37 } });
    const map = new Map([
      ['A0', rendered(390)],
      ['A1', { without: render(second, ctx), with: render(second, { ...ctx, safetyLine: true }) }],
    ]);
    assert.deepEqual(placeStopLine(stopSession([first, second]), map), { slot: 'A1', mode: 'fits' });
    assert.equal(map.get('A1').with.lines.HOW, HOW_OLD, 'HOW unchanged');
    assert.equal(map.get('A1').with.length, 392);
  });
});

describe('placeStopLine with the merge\'s measure of every managed note (written: NoteWritten; DESIGN.md 4.18, 10.1, 10.2; C26)', () => {
  test('every note able to take the line: the same place as without written', () => {
    const s = stopSession([unmanaged('A0'), user('A1'), gen('A2'), gen('A3'), gen('A4')]);
    const map = new Map([
      ['A2', rendered(380)],
      ['A3', rendered(300)],
      ['A4', rendered(100)],
    ]);
    const written = new Map([
      ['A1', measure(300)],
      ['A2', measure(436)],
      ['A3', measure(356)],
      ['A4', measure(156)],
    ]);
    assert.deepEqual(placeStopLine(s, map, R, written), { slot: 'A3', mode: 'fits' });
  });

  test('a first note whose withStop passes notes.hardCapChars (10,001) is passed over for the next note; one of exactly 10,000 qualifies', () => {
    const s = stopSession([gen('A0'), gen('A1')]);
    const map = new Map([
      ['A0', rendered(200)],
      ['A1', rendered(200)],
    ]);
    assert.deepEqual(placeStopLine(s, map, R, new Map([['A0', measure(10001)], ['A1', measure(300)]])), { slot: 'A1', mode: 'fits' });
    assert.deepEqual(placeStopLine(s, map, R, new Map([['A0', measure(HARD_CAP)], ['A1', measure(300)]])), { slot: 'A0', mode: 'fits' });
  });

  test('a capped note without our STOP line is passed over: its withStop, 10,066, is over the cap', () => {
    const s = stopSession([gen('A0'), gen('A1')]);
    const map = new Map([
      ['A0', rendered(200)],
      ['A1', rendered(200)],
    ]);
    const written = new Map([
      ['A0', measure(10066, { capped: true })],
      ['A1', measure(300)],
    ]);
    assert.deepEqual(placeStopLine(s, map, R, written), { slot: 'A1', mode: 'fits' });
  });

  test('a capped note that carries our intact copy keeps the line at no cost, first in 10.1\'s order, while no other note could take it', () => {
    const s = stopSession([gen('A0'), gen('A1'), user('A2')]);
    const map = new Map([
      ['A0', rendered(314)],
      ['A1', rendered(200)],
    ]);
    const written = new Map([
      ['A0', measure(9950, { capped: true, hasStop: true })],
      ['A1', measure(10066, { capped: true })],
      ['A2', measure(10046)],
    ]);
    assert.deepEqual(placeStopLine(s, map, R, written), { slot: 'A0', mode: 'fits' });
  });

  test('the same capped note keeps the line when its own render cannot carry STOP within the budget: the second step names it', () => {
    const s = stopSession([gen('A0'), gen('A1')]);
    const map = new Map([
      ['A0', rendered(380)],
      ['A1', rendered(200)],
    ]);
    const written = new Map([
      ['A0', measure(9950, { capped: true, hasStop: true })],
      ['A1', measure(10066, { capped: true })],
    ]);
    assert.deepEqual(placeStopLine(s, map, R, written), { slot: 'A0', mode: 'overBudget' });
  });

  test('our intact copy gives a note no priority: an earlier note that fits and qualifies takes the line (the merge removes the old copy)', () => {
    const s = stopSession([gen('A0'), gen('A1')]);
    const map = new Map([
      ['A0', rendered(200)],
      ['A1', rendered(200)],
    ]);
    const written = new Map([
      ['A0', measure(300)],
      ['A1', measure(9950, { capped: true, hasStop: true })],
    ]);
    assert.deepEqual(placeStopLine(s, map, R, written), { slot: 'A0', mode: 'fits' });
  });

  test('the second step passes over a generated note that cannot take the line within the cap', () => {
    const s = stopSession([gen('A0'), gen('A1')]);
    const map = new Map([
      ['A0', rendered(390)],
      ['A1', rendered(399)],
    ]);
    const written = new Map([
      ['A0', measure(10001)],
      ['A1', measure(500)],
    ]);
    assert.deepEqual(placeStopLine(s, map, R, written), { slot: 'A1', mode: 'overBudget' });
  });

  test('every generated note passed over and a first user-mode note of about 10,000 characters: the next user-mode note that can take the line gets it; null when there is none', () => {
    const map = new Map([['A0', rendered(200)]]);
    const written = new Map([
      ['A0', measure(10066, { capped: true })],
      ['A1', measure(10046)],
      ['A2', measure(300)],
    ]);
    assert.deepEqual(placeStopLine(stopSession([gen('A0'), user('A1'), user('A2')]), map, R, written), { slot: 'A2', mode: 'appended' });
    assert.equal(placeStopLine(stopSession([gen('A0'), user('A1')]), map, R, written), null);
  });

  test('a user-mode note that already carries our intact copy keeps it at the third step, capped or not', () => {
    const written = new Map([
      ['A0', measure(10066, { capped: true })],
      ['A1', measure(10046, { capped: true, hasStop: true })],
    ]);
    assert.deepEqual(placeStopLine(stopSession([gen('A0'), user('A1')]), new Map([['A0', rendered(200)]]), R, written), { slot: 'A1', mode: 'appended' });
  });

  test('no managed note able to take the line within the cap and none carrying it: null, which C26 blocks', () => {
    const s = stopSession([unmanaged('A0'), gen('A1'), gen('A2'), user('A3')]);
    const map = new Map([
      ['A1', rendered(100)],
      ['A2', rendered(390)],
    ]);
    const written = new Map([
      ['A1', measure(10066, { capped: true })],
      ['A2', measure(10001)],
      ['A3', measure(10046)],
    ]);
    assert.equal(placeStopLine(s, map, R, written), null);
  });

  test('measured by noteWritten (computed with node): a 9,950-character note carrying our intact STOP line whose PROGRESS grows by 60 (10,010 with the line kept) keeps the line ahead of a capped note without one and a 9,990-character user-mode note; without its copy no note can take the line', () => {
    const progressGrown = `${EXAMPLE_LINES.PROGRESS} Keep the load until every set reaches 12 reps in good form.`;
    assert.equal(progressGrown.length - EXAMPLE_LINES.PROGRESS.length, 60);
    const example = [EXAMPLE_LINES.DO, EXAMPLE_LINES.HOW, EXAMPLE_LINES.PROGRESS, EXAMPLE_LINES.SWAP].join('\n');
    const withCopy = [example, STOP, userText(9639)].join('\n');
    const withoutCopy = [example, userText(9695)].join('\n');
    assert.equal(withCopy.length, 9950);
    assert.equal(withoutCopy.length, 9950);
    const lines = { ...EXAMPLE_LINES, PROGRESS: progressGrown };
    const next = { without: lines, with: { ...lines, STOP } };
    const base = { stop: STOP, refreshable: ['DO', 'PROGRESS'], safetyLabels: ['STOP'], answers: {} };
    const written = new Map([
      ['A0', noteWritten({ ...base, last: { ...EXAMPLE_LINES, STOP }, current: withCopy, next })],
      ['A1', noteWritten({ ...base, last: { ...EXAMPLE_LINES }, current: withoutCopy, next })],
      ['A2', noteWritten({ ...base, last: {}, current: userText(9990), next: null })],
    ]);
    assert.deepEqual(written.get('A0'), { capped: true, hasStop: true, withStop: 9950 });
    assert.deepEqual(written.get('A1'), { capped: true, hasStop: false, withStop: 10066 });
    assert.deepEqual(written.get('A2'), { capped: false, hasStop: false, withStop: 10046 });

    const s = stopSession([gen('A0'), gen('A1'), user('A2')]);
    const map = new Map([
      ['A0', rendered(314)],
      ['A1', rendered(314)],
    ]);
    assert.deepEqual(placeStopLine(s, map, R, written), { slot: 'A0', mode: 'fits' });

    written.set('A0', noteWritten({ ...base, last: { ...EXAMPLE_LINES }, current: withoutCopy, next }));
    assert.equal(placeStopLine(s, map, R, written), null);
  });

  test('a capped note without our copy is passed over although its render with the line, compacted deeper, brings withStop within the cap: renders at levels 0 (396) and 2 (393), a 9,970-character note merges to 10,001 without the line and 9,998 with it (S4-12-RR-01)', () => {
    const instruction = { kind: 'calibrate', upIfRepsAbove: 12, downIfRepsBelow: 8, rir: 2, step: 2.5, unit: 'kg' };
    const slot = benchSlot();
    const without = render(slot, benchCtx({ instruction }));
    const withLine = render(slot, benchCtx({ instruction, safetyLine: true }));
    assert.equal(without.level, 0);
    assert.equal(without.length, 396);
    assert.equal(withLine.level, 2, 'with STOP: 452 at level 0 and 428 at level 1 pass the budget, 337 + 56 fits');
    assert.equal(withLine.length, 393);
    const last = { DO: DO_A, HOW: HOW_L0, PROGRESS: PROGRESS_A, SWAP: SWAP_52 };
    const ours = [DO_A, HOW_L0, PROGRESS_A, SWAP_52].join('\n');
    assert.equal(ours.length, 365);
    const current = [ours, userText(9604)].join('\n');
    assert.equal(current.length, 9970);
    const measured = noteWritten({ last, current, next: { without: without.lines, with: withLine.lines }, stop: STOP, refreshable: ['DO', 'HOW', 'PROGRESS', 'SWAP'], safetyLabels: ['STOP'], answers: {} });
    // Without the line: PROGRESS 53 -> 84 gives 9,970 + 31. With it: DO 55 -> 41, HOW 202 -> 178, PROGRESS 53 -> 63 and
    // the 56 of "\n" + STOP give 9,970 - 14 - 24 + 10 + 56.
    assert.deepEqual(measured, { capped: true, hasStop: false, withStop: 9998 });
    assert.equal(placeStopLine(stopSession([slot]), new Map([['A0', { without, with: withLine }]]), R, new Map([['A0', measured]])), null, 'the only managed note: C26 blocks');
    const s = stopSession([slot, gen('A1')]);
    const map = new Map([
      ['A0', { without, with: withLine }],
      ['A1', rendered(200)],
    ]);
    assert.deepEqual(placeStopLine(s, map, R, new Map([['A0', measured], ['A1', measure(300)]])), { slot: 'A1', mode: 'fits' });
  });

  test('a capped measure whose withStop is within the cap never qualifies, at any of the three steps', () => {
    const written = new Map([
      ['A0', measure(9998, { capped: true })],
      ['A1', measure(9990, { capped: true })],
    ]);
    assert.equal(placeStopLine(stopSession([gen('A0'), user('A1')]), new Map([['A0', rendered(200)]]), R, written), null);
    assert.equal(placeStopLine(stopSession([gen('A0')]), new Map([['A0', rendered(390)]]), R, written), null, 'the second step too');
  });
});

describe('renderRoutineNote (DESIGN.md 10.3)', () => {
  const FULL_BODY_LINES = [
    'Full Body 3x v2.',
    'Warm-up: 5 min easy, then 2 light ramp sets before the first lift of each half.',
    'Missed a day? Just do the next session.',
    'Pain: mild and steady is OK; sharp, rising or lingering means stop and swap.',
    'General guidance, not medical advice.',
  ];

  function routineSession(userRoutineLines = []) {
    return { key: 'A', title: 'A - Full Body', kind: 'FB', status: 'active', agreedCount: 1, userRoutineLines, slots: [makeSlot({ entry: BENCH_EXAMPLE })] };
  }

  test('"Full Body 3x" at version 2: five lines, 251 characters (10.1)', () => {
    const result = renderRoutineNote(routineSession(), { planName: 'Full Body 3x', noteVersion: 2, fullBodyPlan: true, warmupSets: false });
    assert.deepEqual(result.lines, FULL_BODY_LINES);
    assert.equal(result.text, FULL_BODY_LINES.join('\n'));
    assert.equal(result.length, 251);
    assert.equal(result.overBudget, false);
  });

  test('a split with warm-up sets in the routine: the split\'s missed-day rule and the short warm-up line (228)', () => {
    const result = renderRoutineNote(routineSession(), { planName: 'Upper Lower 4x', noteVersion: 7, fullBodyPlan: false, warmupSets: true });
    const lines = [
      'Upper Lower 4x v7.',
      'Warm-up: 5 min easy; ramp sets are in the routine.',
      'Missed a day? Do the next session in order.',
      'Pain: mild and steady is OK; sharp, rising or lingering means stop and swap.',
      'General guidance, not medical advice.',
    ];
    assert.deepEqual(result.lines, lines);
    assert.equal(result.text, lines.join('\n'));
    assert.equal(result.length, 228);
  });

  test('the version label is noteVersion and changes only the first line', () => {
    const v2 = renderRoutineNote(routineSession(), { planName: 'Full Body 3x', noteVersion: 2, fullBodyPlan: true, warmupSets: false });
    const v13 = renderRoutineNote(routineSession(), { planName: 'Full Body 3x', noteVersion: 13, fullBodyPlan: true, warmupSets: false });
    assert.equal(v13.lines[0], 'Full Body 3x v13.');
    assert.deepEqual(v13.lines.slice(1), v2.lines.slice(1));
    assert.equal(v13.length, 252);
  });

  test('the session\'s userRoutineLines follow the generated lines and are not counted', () => {
    const own = ['Gym closes at 9 on Fridays.', 'Bring the lifting belt.'];
    const result = renderRoutineNote(routineSession(own), { planName: 'Full Body 3x', noteVersion: 2, fullBodyPlan: true, warmupSets: false });
    assert.deepEqual(result.lines, FULL_BODY_LINES);
    assert.equal(result.text, [...FULL_BODY_LINES, ...own].join('\n'));
    assert.equal(result.length, 251);
  });

  test('the budget is notes.routineBudgetChars for the generated lines only', () => {
    const session = routineSession(['x'.repeat(2000)]);
    const ctx = { planName: 'Full Body 3x', noteVersion: 2, fullBodyPlan: true, warmupSets: false };
    assert.equal(renderRoutineNote(session, { ...ctx, R: makeRules({ 'notes.routineBudgetChars': 251 }) }).overBudget, false);
    assert.equal(renderRoutineNote(session, { ...ctx, R: makeRules({ 'notes.routineBudgetChars': 250 }) }).overBudget, true);
  });

  test('is deterministic and leaves the session unchanged', () => {
    const session = routineSession(['Own line.']);
    const before = structuredClone(session);
    const ctx = { planName: 'Full Body 3x', noteVersion: 2, fullBodyPlan: true, warmupSets: false };
    assert.deepEqual(renderRoutineNote(session, ctx), renderRoutineNote(session, ctx));
    assert.deepEqual(session, before);
  });

  test('a name with a character the current rules file forbids reads "Plan v3." (a name chosen before the rules were tuned), 243 characters; under the 6b defaults it keeps its name', () => {
    const ctx = { noteVersion: 3, fullBodyPlan: true, warmupSets: false };
    assert.equal(renderRoutineNote(routineSession(), { ...ctx, planName: 'Strength 100%' }).lines[0], 'Strength 100% v3.');
    const result = renderRoutineNote(routineSession(), { ...ctx, planName: 'Strength 100%', R: makeRules({ 'notes.forbiddenChars': ['@', '%'] }) });
    const lines = ['Plan v3.', ...FULL_BODY_LINES.slice(1)];
    assert.deepEqual(result.lines, lines);
    assert.equal(result.length, 243);
  });

  test('a name with a marker the current rules file forbids reads "Plan v3."; so does one with two underscores under the 6b defaults (a name chosen before the profile pattern refused them)', () => {
    const ctx = { noteVersion: 3, fullBodyPlan: true, warmupSets: false, planName: 'Push ~~ Pull' };
    assert.equal(renderRoutineNote(routineSession(), ctx).lines[0], 'Push ~~ Pull v3.');
    const tilde = makeRules({ 'notes.markupMarkers': ['**', '__', '#', '`', '~~'] });
    assert.equal(renderRoutineNote(routineSession(), { ...ctx, R: tilde }).lines[0], 'Plan v3.');
    assert.equal(renderRoutineNote(routineSession(), { ...ctx, planName: 'Push__Pull 4x' }).lines[0], 'Plan v3.');
  });

  test('the markers may come as the current profile and taxonomy: "Knee Strength" after a knee report reads "Plan v5."; with no report it keeps its name', () => {
    const ctx = { planName: 'Knee Strength', noteVersion: 5, fullBodyPlan: true, warmupSets: false, phrasebook: EN(), R };
    assert.equal(exported('renderRoutineNote')(routineSession(), { ...ctx, profile: KNEE_PROFILE, taxonomy: NEUTRAL_TAXONOMY }).lines[0], 'Plan v5.');
    assert.equal(exported('renderRoutineNote')(routineSession(), { ...ctx, profile: NEUTRAL_PROFILE, taxonomy: NEUTRAL_TAXONOMY }).lines[0], 'Knee Strength v5.');
  });

  test('a dropped routine phrase reads in English, the other translated phrases as given (C14 and the payload builder pass the same dropped set)', () => {
    const phrasebook = localized(EN(), 'de', {
      'routine.pain': 'Schmerz: leicht und gleichbleibend ist OK; stechend, zunehmend oder anhaltend heißt stoppen.',
      'routine.disclaimer': 'Allgemeine Hinweise, kein ärztlicher Rat.',
    }, { dropped: ['routine.pain'] });
    const result = renderRoutineNote(routineSession(), { planName: 'Full Body 3x', noteVersion: 2, fullBodyPlan: true, warmupSets: false, phrasebook });
    assert.deepEqual(result.lines, [...FULL_BODY_LINES.slice(0, 4), 'Allgemeine Hinweise, kein ärztlicher Rat.']);
  });
});

describe('renderRetiredNote: the routine note of a retired routine ([PRO 2.18]; DESIGN.md 10.3, 10.4)', () => {
  const renderRetiredNote = (ctx) => exported('renderRetiredNote')(ctx);
  const RETIRED = 'Retired by recalculate-plan. Delete this routine in the Hevy app.';
  const GERMAN = 'Von recalculate-plan stillgelegt. Lösche diese Routine in der Hevy-App.';
  const german = (text, extra) => localized(EN(), 'de', { 'routine.retired': text }, extra);

  test('in English it is [PRO 2.18]\'s sentence, with the English phrasebook or with none (an English plan\'s phrasebook is null, 4.12)', () => {
    assert.equal(renderRetiredNote({ phrasebook: EN(), R }), RETIRED);
    assert.equal(renderRetiredNote({ phrasebook: null, R }), RETIRED);
  });

  test('a translation the current character rules accept is used as given, and the phrasebook is left unchanged', () => {
    const phrasebook = german(GERMAN);
    const before = structuredClone(phrasebook);
    assert.equal(renderRetiredNote({ phrasebook, R }), GERMAN);
    assert.deepEqual(phrasebook, before);
  });

  test('English where the phrasebook lacks the phrase, dropped it (as a key or as key to text) or holds a translation the current character rules reject ("@", "**", a line break, or "%" once notes.forbiddenChars adds it)', () => {
    const percentRules = makeRules({ 'notes.forbiddenChars': ['@', '%'] });
    const percent = 'Von recalculate-plan stillgelegt (100%). Lösche diese Routine in der Hevy-App.';
    assert.equal(renderRetiredNote({ phrasebook: german(percent), R }), percent, 'the 6b defaults allow "%"');
    const cases = [
      ['a phrasebook stored without the phrase', { schema: 'phrasebook/1', lang: 'de', phrases: { 'routine.disclaimer': 'Allgemeine Hinweise, kein ärztlicher Rat.' } }, R],
      ['dropped as a key', german(GERMAN, { dropped: ['routine.retired'] }), R],
      ['dropped as key to text', german(GERMAN, { dropped: { 'routine.retired': GERMAN } }), R],
      ['"@"', german('Von recalculate-plan stillgelegt. Lösche diese Routine @ Hevy.'), R],
      ['"**"', german('**Stillgelegt** von recalculate-plan. Lösche diese Routine in der Hevy-App.'), R],
      ['a line break', german('Von recalculate-plan stillgelegt.\nLösche diese Routine in der Hevy-App.'), R],
      ['"%" under notes.forbiddenChars ["@", "%"]', german(percent), percentRules],
    ];
    for (const [what, phrasebook, rules] of cases) assert.equal(renderRetiredNote({ phrasebook, R: rules }), RETIRED, what);
  });
});

describe('input a note cannot be rendered from is refused, never rendered in part (the module\'s documented TypeError and RangeError)', () => {
  const exampleSlot = (overrides = {}) => makeSlot({ entry: BENCH_EXAMPLE, ...overrides });
  const exampleCtx = (overrides = {}) => ({ entry: BENCH_EXAMPLE, rx: straightRx(), swaps: EXAMPLE_SWAPS, ...overrides });

  test('renderExerciseNote without a slot, a rendered prescription or the rules', () => {
    assert.throws(() => exported('renderExerciseNote')(null, { ...exampleCtx(), unit: 'kg', cautionIds: [], carried: {}, phrasebook: EN(), R }), argumentError);
    assert.throws(() => render(exampleSlot(), exampleCtx({ rx: undefined })), argumentError);
    assert.throws(() => render(exampleSlot(), exampleCtx({ rx: null })), argumentError);
    assert.throws(() => render(exampleSlot(), exampleCtx({ R: undefined })), argumentError);
    assert.throws(() => render(exampleSlot(), exampleCtx({ R: { version: 'x' } })), argumentError);
  });

  test('renderExerciseNote with a rest that is not a whole number of seconds (R-08-009: the rest is always stated)', () => {
    assert.throws(() => render(exampleSlot({ restSeconds: 90.5 }), exampleCtx()), argumentError);
    assert.throws(() => render(exampleSlot({ restSeconds: -30 }), exampleCtx()), argumentError);
    assert.throws(() => render(exampleSlot({ restSeconds: null }), exampleCtx()), argumentError);
  });

  test('renderExerciseNote with a set count or rep range that is not whole numbers (R-08-006)', () => {
    assert.throws(() => render(exampleSlot(), exampleCtx({ rx: straightRx({ sets: 2.5 }) })), argumentError);
    assert.throws(() => render(exampleSlot(), exampleCtx({ rx: straightRx({ sets: 0 }) })), argumentError);
    assert.throws(() => render(exampleSlot(), exampleCtx({ rx: { ...straightRx(), repRange: [8.5, 12], target: null } })), argumentError);
  });

  test('renderExerciseNote for an entry without its note text (R-08-011: HOW is the entry\'s setup and cues)', () => {
    const noNote = { ...BENCH_EXAMPLE, note: undefined };
    assert.throws(() => render(exampleSlot(), exampleCtx({ entry: noNote })), argumentError);
    const badCues = { ...BENCH_EXAMPLE, note: { setup: 'Feet planted', cues: [1, 2] } };
    assert.throws(() => render(exampleSlot(), exampleCtx({ entry: badCues })), argumentError);
  });

  test('renderExerciseNote for a caution id the entry lacks: never a HOW line without the caution (C2)', () => {
    const slot = exampleSlot({ cautionIds: ['no_such_caution'] });
    assert.throws(() => render(slot, exampleCtx({ cautionIds: ['no_such_caution'], stressByRegion: { shoulder: 2 } })), argumentError);
  });

  test('renderExerciseNote for a calibrate instruction whose step is zero or negative ([STR K3]: a load step is positive; null is 10.1\'s form without a load step)', () => {
    const calibrate = { kind: 'calibrate', upIfRepsAbove: 12, downIfRepsBelow: 8, rir: 2, unit: 'kg' };
    for (const step of [0, -2.5]) {
      assert.throws(() => render(exampleSlot(), exampleCtx({ instruction: { ...calibrate, step } })), argumentError, `step ${step}`);
    }
  });

  test('renderExerciseNote for a load step without a unit of kg or lb (R-08-013)', () => {
    const unitless = { kind: 'linear', base: 2000, step: 250, max: null };
    assert.throws(() => render(exampleSlot(), exampleCtx({ unit: undefined, rx: straightRx({ grid: unitless }) })), argumentError);
    assert.throws(() => render(exampleSlot(), exampleCtx({ unit: 'stone', rx: straightRx({ grid: unitless }) })), argumentError);
  });

  test('placeStopLine without a session with slots, or without the rules', () => {
    const session = { key: 'A', userRoutineLines: [], slots: [exampleSlot({ key: 'A0' })] };
    assert.throws(() => placeStopLine(null, new Map()), TypeError);
    assert.throws(() => placeStopLine({ key: 'A' }, new Map()), TypeError);
    assert.throws(() => placeStopLine(session, new Map(), null), TypeError);
    assert.throws(() => placeStopLine(session, new Map(), { version: 'x' }), TypeError);
  });

  test('placeStopLine with a notes.safetyLinePlacement other than the "first_fitting_generated" of 6b', () => {
    const session = { key: 'A', userRoutineLines: [], slots: [exampleSlot({ key: 'A0' })] };
    assert.throws(() => placeStopLine(session, new Map(), makeRules({ 'notes.safetyLinePlacement': 'last_generated' })), RangeError);
  });

  test('renderRoutineNote without a session, the rules or a plan name, or with a note version that is not a whole number of 1 or more', () => {
    const session = { key: 'A', userRoutineLines: [], slots: [] };
    const ctx = { planName: 'Full Body 3x', noteVersion: 2, fullBodyPlan: true, warmupSets: false };
    assert.throws(() => renderRoutineNote(null, ctx), TypeError);
    assert.throws(() => renderRoutineNote(session, { ...ctx, R: null }), TypeError);
    for (const planName of [undefined, '', '   ']) {
      assert.throws(() => renderRoutineNote(session, { ...ctx, planName }), TypeError, `planName ${JSON.stringify(planName)}`);
    }
    for (const noteVersion of [0, -1, 1.5, '2', null, undefined]) {
      assert.throws(() => renderRoutineNote(session, { ...ctx, noteVersion }), TypeError, `noteVersion ${JSON.stringify(noteVersion)}`);
    }
  });

  test('renderRoutineNote without the current profile\'s markers, or its profile and taxonomy, is refused: the name is never written unchecked (4.18, 10.7, D-012)', () => {
    const session = { key: 'A', userRoutineLines: [], slots: [] };
    const ctx = { planName: 'Knee Strength', noteVersion: 2, fullBodyPlan: true, warmupSets: false, phrasebook: EN(), R };
    for (const extra of [{}, { markers: undefined }, { markers: null }, { profile: KNEE_PROFILE }, { taxonomy: NEUTRAL_TAXONOMY }]) {
      assert.throws(() => exported('renderRoutineNote')(session, { ...ctx, ...extra }), argumentError, `context with ${JSON.stringify(Object.keys(extra))}`);
    }
  });

  test('renderRetiredNote without the Rules object, which a translation is checked against: refused, never rendered unchecked', () => {
    const contexts = [
      ['no context', undefined],
      ['a null context', null],
      ['no rules', { phrasebook: EN() }],
      ['null rules', { phrasebook: EN(), R: null }],
      ['rules without get', { phrasebook: EN(), R: { version: 'x' } }],
    ];
    for (const [what, ctx] of contexts) assert.throws(() => exported('renderRetiredNote')(ctx), TypeError, what);
  });
});
