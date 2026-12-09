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
import { indexTaxonomy } from '../../engine/db/load.mjs';
import { describedRampSets } from '../../engine/plan/layout.mjs';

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

let taxonomyFile = null;
function TAXONOMY() {
  if (taxonomyFile === null) taxonomyFile = JSON.parse(readFileSync(new URL('../../data/taxonomy.json', import.meta.url), 'utf8'));
  return taxonomyFile;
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
  repsCap = 15,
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
    repsCap,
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
// The warm-up line reads each slot's entry from the database and its pattern from the taxonomy (10.3, Stage 6 P1L-01),
// so the routine-note cases render with the toy database below and data/taxonomy.json.
const renderRoutineNote = (session, ctx) => exported('renderRoutineNote')(session, { phrasebook: EN(), R, markers: neutralMarkers(), db: routineDb(), taxonomy: TAXONOMY(), ...ctx });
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
// Toy lifts of the routine note's warm-up line (10.3, Stage 6 P1L-01 and P1F-04): the entry's movement pattern
// (data/taxonomy.json: its kind and side) and Hevy type decide where the ramp sets go.
function toyLift(id, title, movementPattern, type = 'weight_reps', equipmentClass = 'machine') {
  return { ...makeEntry({ id, title, type, equipmentClass, setup: 'Toy setup', cues: ['Toy cue one', 'Toy cue two'] }), movementPattern };
}
const LEG_PRESS = toyLift('toy_single_leg_press', 'Single Leg Press (Machine)', 'single_leg');
const BACK_EXTENSION = toyLift('toy_back_extension', 'Back Extension (Hyperextension)', 'hinge', 'reps_only', 'bodyweight');
const LATERAL_RAISE = toyLift('toy_lateral_raise', 'Lateral Raise (Dumbbell)', 'shoulder_abduction', 'weight_reps', 'dumbbell');
const CHEST_PRESS = toyLift('toy_chest_press', 'Chest Press (Machine)', 'push_horizontal');
const SEATED_ROW = toyLift('toy_seated_row', 'Seated Row (Machine)', 'pull_horizontal');
const CALF_RAISE = toyLift('toy_calf_raise', 'Standing Calf Raise (Machine)', 'plantar_flexion');
const REVERSE_CRUNCH = toyLift('toy_reverse_crunch', 'Reverse Crunch', 'trunk_flexion', 'reps_only', 'bodyweight');
const PULL_UP = toyLift('toy_pull_up', 'Pull Up', 'pull_vertical', 'reps_only', 'bodyweight');
const DIP_LIFT = toyLift('toy_weighted_dip', 'Chest Dip (Weighted)', 'push_vertical', 'bodyweight_weighted', 'bodyweight');
const GOBLET_SQUAT = toyLift('toy_goblet_squat', 'Goblet Squat', 'squat', 'weight_reps', 'dumbbell');
function routineDb() {
  return { entries: new Map([BENCH_EXAMPLE, LEG_PRESS, BACK_EXTENSION, LATERAL_RAISE, CHEST_PRESS, SEATED_ROW, CALF_RAISE, REVERSE_CRUNCH, PULL_UP, DIP_LIFT, GOBLET_SQUAT].map((e) => [e.id, e])) };
}

const EXAMPLE_LINES = {
  DO: 'DO: 3 x 8-12, stop 1-2 reps before failure. Rest 2 min.',
  HOW: 'HOW: Feet planted, shoulder blades pinched. Lower to mid-chest. Press up and slightly back.',
  PROGRESS: 'PROGRESS: all sets at 12 -> add 2.5 kg, restart at 8.',
  SWAP: 'SWAP: Bench Press (Dumbbell) / Chest Press (Machine)',
};
// D-088: the STOP line points pain to the SWAP line's gentler option 2, or to skipping the exercise when there is none
// (86 characters, 31 more than the earlier "stop and swap." line).
const STOP = 'STOP: sharp, rising or lingering pain -> stop; take the gentler swap or skip it today.';
// 10.2's worked cases of a note measured as written with the STOP line counted were derived with the earlier
// 55-character line at the 400-character budget. The budget 31 characters wider gives every such note the same level
// and the same lines rendered again, each 31 characters longer.
const STOP_GROWTH = STOP.length - 'STOP: sharp, rising or lingering pain -> stop and swap.'.length;
const STOP_BUDGET = 400 + STOP_GROWTH;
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
// Under an overlay no step is earned ([PRO 2.14], 2.4 step 5), so PROGRESS holds: data/notes/en.json's progress.paused,
// as long as PROGRESS_A (53), so the measured-as-written lengths of 10.2's worked cases stand.
const PROGRESS_PAUSED = 'PROGRESS: while lighter, hold steady: no step up yet.'; // 53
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
    const names = ['renderExerciseNote', 'placeStopLine', 'renderRoutineNote', 'breathingRule', 'personalMarkers', 'findPersonal', 'phrasesNeeded', 'validatePhrasebook', 'mergeNote', 'noteWritten', 'userOwnedLabels', 'normText'];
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

  test('the 10.1 example with the STOP line last: 341 characters', () => {
    const result = render(makeSlot({ entry: BENCH_EXAMPLE }), { entry: BENCH_EXAMPLE, rx: straightRx(), swaps: EXAMPLE_SWAPS, safetyLine: true });
    expectNote(result, { lines: { ...EXAMPLE_LINES, STOP }, level: 0 });
    assert.equal(result.length, 341);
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

  test('top set plus back-off at the bottom of its range (as built): "DO: 1 x 3-5 top set, then 3 x 5-6 lighter, stop 1-2 reps before failure. Rest 3 min." and "PROGRESS: top set at 5 with 1+ left -> add 2.5 kg." (rirMin 1)', () => {
    const slot = makeSlot({ entry: BENCH_EXAMPLE, scheme: 'top_backoff', restSeconds: 180 });
    const rx = {
      ...straightRx({ sets: 4, lo: 3, hi: 5, load: 10000 }),
      target: 3,
      topSet: { repRange: [3, 5], target: 3 },
      backoff: { sets: 3, repRange: [5, 6], load: 9000 },
      next: { allSetsAt: 5, load: 10250, restartAt: 3 },
    };
    const result = render(slot, { entry: BENCH_EXAMPLE, rx, swaps: EXAMPLE_SWAPS });
    assert.equal(result.lines.DO, 'DO: 1 x 3-5 top set, then 3 x 5-6 lighter, stop 1-2 reps before failure. Rest 3 min.');
    assert.equal(result.lines.PROGRESS, 'PROGRESS: top set at 5 with 1+ left -> add 2.5 kg.');
  });

  test('a top set whose target is RIR 2-3 loads up with 2 or more left: "PROGRESS: top set at 5 with 2+ left -> add 2.5 kg."; its top-set target 4, above the bottom, reads "1 x 3-5 (aim for 4) top set"', () => {
    const slot = makeSlot({ entry: BENCH_EXAMPLE, scheme: 'top_backoff', restSeconds: 180 });
    const rx = {
      ...straightRx({ sets: 4, lo: 3, hi: 5, rirMin: 2, rirMax: 3, load: 10000 }),
      target: 4,
      topSet: { repRange: [3, 5], target: 4 },
      backoff: { sets: 3, repRange: [5, 6], load: 9000 },
      next: { allSetsAt: 5, load: 10250, restartAt: 3 },
    };
    const result = render(slot, { entry: BENCH_EXAMPLE, rx, swaps: EXAMPLE_SWAPS });
    assert.equal(result.lines.DO, 'DO: 1 x 3-5 (aim for 4) top set, then 3 x 5-6 lighter, stop 2-3 reps before failure. Rest 3 min.');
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

  // Review finding P4-07: at the ceiling the line states it and names no option the planner may not have (the old line
  // told the lifter to "ask for a harder variation" while every recalculation said none existed).
  test('at the top of the range with no heavier load, PROGRESS states the ceiling: "PROGRESS: all sets at 15 -> heaviest weight, so stay there; recalculate-plan looks for a next step."', () => {
    const grid = { kind: 'list', unit: 'kg', loads: [1000, 1250, 1500] };
    const rx = straightRx({ lo: 12, hi: 15, load: 1500, grid, next: null });
    const result = render(makeSlot({ entry: BENCH_EXAMPLE }), { entry: BENCH_EXAMPLE, rx, swaps: EXAMPLE_SWAPS });
    assert.equal(result.lines.PROGRESS, 'PROGRESS: all sets at 15 -> heaviest weight, so stay there; recalculate-plan looks for a next step.');
    assert.doesNotMatch(result.text, /harder variation/);
  });

  test('a duration exercise: "DO: 3 x 30 s. Rest 1 min." with no effort phrase and "PROGRESS: all sets at 30 s -> add 5 s."', () => {
    const result = render(plankSlot(), { entry: PLANK, rx: plankRx(30), swaps: ['Dead Bug'] });
    assert.equal(result.lines.DO, 'DO: 3 x 30 s. Rest 1 min.');
    assert.equal(result.lines.PROGRESS, 'PROGRESS: all sets at 30 s -> add 5 s.');
  });

  test('the duration step stops at the database cap of 90 s: 85 s adds 5 s, 88 s adds 2 s, and at 90 s PROGRESS states the ceiling ([PRO 2.10]; review finding P4-07)', () => {
    const progress = (seconds) => render(plankSlot(), { entry: PLANK, rx: plankRx(seconds), swaps: ['Dead Bug'] }).lines.PROGRESS;
    assert.equal(progress(85), 'PROGRESS: all sets at 85 s -> add 5 s.');
    assert.equal(progress(88), 'PROGRESS: all sets at 88 s -> add 2 s.');
    assert.equal(progress(90), 'PROGRESS: all sets at 90 s -> stay there; recalculate-plan looks for a next step.');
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

  test('SWAP names two swaps "first / second", one alone, or none with the swap.none phrase, which says why and what to do in pain (an info, never a block)', () => {
    const slot = makeSlot({ entry: BENCH_EXAMPLE });
    const two = render(slot, { entry: BENCH_EXAMPLE, rx: straightRx(), swaps: ['Floor Press (Dumbbell)', 'Push Up'] });
    assert.equal(two.lines.SWAP, 'SWAP: Floor Press (Dumbbell) / Push Up');
    const one = render(slot, { entry: BENCH_EXAMPLE, rx: straightRx(), swaps: ['Floor Press (Dumbbell)'] });
    assert.equal(one.lines.SWAP, 'SWAP: Floor Press (Dumbbell)');
    const none = render(slot, { entry: BENCH_EXAMPLE, rx: straightRx(), swaps: [] });
    assert.equal(none.lines.SWAP, 'SWAP: none as gentle here; if pain says stop, skip it today.');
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
  const SWAP_NONE = 'SWAP: none as gentle here; if pain says stop, skip it today.';
  const HOME_POOL = [
    'bench_db', 'bss_db', 'calf_db', 'cs_row_db', 'curl_db', 'db_row', 'dead_bug', 'glute_bridge', 'goblet_squat', 'hammer_curl',
    'incline_db', 'lat_raise_db', 'ohp_db', 'plank', 'push_up', 'rdl_db', 'rear_fly_db', 'reverse_lunge_db', 'skull_db',
  ];
  // 10.1 by hand on each entry's swaps in the fixture's order: a machine, cable or barbell target fails the pool, and a
  // target that shares no primary muscle or loads a region more than the entry is harsher (6a "Swap reasons", 8.1
  // change 122): Push Up (wrist 2) for the dumbbell benches, Dumbbell Row (lower back 1) for the chest-supported row,
  // Plank (lower back 1) for the dead bug, Lateral Raise (side delts) for the press, Bench Press
  // (Dumbbell) (elbow 1) for the push-up, Glute Bridge (glutes) for the RDL, and Goblet Squat and the split squat (knee
  // 2) for the reverse lunge. A target the entry lists only as harder is never named (D-071; Stage 6 P7-04): the
  // plank's one swap, Dead Bug, is listed only as harder, so the plank's line names none.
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
    plank: SWAP_NONE,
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

  test('R-08-033: no SWAP line of the 19 notes names a machine or cable exercise; each names what 10.1 picks from the pool, or none (swap.none) where every swap needs other equipment, is harsher or is listed only as harder (D-071)', () => {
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

  test('D-071 (Stage 6 P7-04): the plank\'s note never names Dead Bug, which the plank lists only as harder, from its swaps or from the slot\'s alternatives, at home or at a full gym; listed as harder and for another reason it is named', () => {
    for (const pool of [poolIds(homeGym()), poolIds(fullGym())]) {
      assert.ok(pool.has('dead_bug'), 'Dead Bug passes the pool, so only its harder-only listing keeps it off the line');
      assert.equal(poolNote(poolEntry('plank'), pool).lines.SWAP, SWAP_NONE);
      assert.equal(poolNote(poolEntry('plank'), pool, { alternatives: ['dead_bug'] }).lines.SWAP, SWAP_NONE, 'nor as a slot alternative');
      const plankAlsoMinimal = { ...poolEntry('plank'), swaps: [{ entryId: 'dead_bug', reasons: ['harder', 'home_minimal'] }] };
      assert.equal(poolNote(plankAlsoMinimal, pool).lines.SWAP, 'SWAP: Dead Bug');
    }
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

// R-07-133 and D-088 (amending D-038; BRIEF §8 "SWAP: <option 1> / <joint-friendly option 2>"): option 1 is named
// whenever the exercise has any available swap, for a busy or missing station, and the joint-friendly option 2 is the
// only swap for pain. The options are select.mjs noteSwapOptions' ({first, second}); option 1 carries `gentle` when it
// too is no harsher than the exercise (isNoHarsher). Expected lines: data/notes/en.json's swap phrases filled by hand
// over the generator fixture's swaps (dumped above each case).
function poolOptionsNote(entry, pool, { alternatives = [], sessionEntryIds = [entry.id], phrasebook = EN() } = {}) {
  const db = poolFixture().db;
  const { first, second } = selectExport('noteSwapOptions')(entry, { selfId: entry.id, alternatives, sessionEntryIds, inPool: (id) => pool.has(id), db });
  const item = (id) => (id === null ? null : { entryId: id, title: poolEntry(id).hevy.title });
  const swaps = { first: first === null ? null : { ...item(first), gentle: selectExport('isNoHarsher')(db.entries.get(first), entry) }, second: item(second) };
  const type = entry.hevy.type;
  const duration = type === 'duration';
  const slot = { ...makeSlot({ entry, scheme: duration ? 'duration' : 'double', restSeconds: duration ? 60 : 120, templateType: type }), alternatives: [...alternatives] };
  const rx = duration ? plankRx(30) : type === 'weight_reps' ? straightRx() : pushUpRx();
  return render(slot, { entry, rx, swaps, phrasebook });
}

describe('renderExerciseNote: the SWAP line names option 1 and the joint-friendly option 2 (D-088; R-07-133; BRIEF §8; DESIGN.md 10.1)', () => {
  const SWAP_NONE = 'SWAP: none as gentle here; if pain says stop, skip it today.';
  const NONE_GENTLER = 'none gentler; if pain says stop, skip it today.';
  const A = { entryId: 'push_up', title: 'Push Up' };
  const B = { entryId: 'chest_press_machine', title: 'Chest Press (Machine)' };
  const swapLine = (swaps, ctx = {}) => render(makeSlot({ entry: BENCH_EXAMPLE }), { entry: BENCH_EXAMPLE, rx: straightRx(), swaps, ...ctx }).lines.SWAP;

  test('the five forms: both ("A / gentler: B", or "A / B" when option 1 is no harsher too), option 1 alone ("A / none gentler; ..."), option 2 alone, neither', () => {
    assert.equal(swapLine({ first: A, second: B }), 'SWAP: Push Up / gentler: Chest Press (Machine)');
    assert.equal(swapLine({ first: { ...A, gentle: true }, second: B }), 'SWAP: Push Up / Chest Press (Machine)');
    assert.equal(swapLine({ first: A, second: null }), `SWAP: Push Up / ${NONE_GENTLER}`);
    assert.equal(swapLine({ first: { ...A, gentle: true }, second: null }), 'SWAP: Push Up', 'an option 1 no harsher than the exercise serves for pain too');
    assert.equal(swapLine({ first: null, second: B }), 'SWAP: Chest Press (Machine)');
    assert.equal(swapLine({ first: null, second: null }), SWAP_NONE);
    assert.equal(swapLine({ first: 'Floor Press (Dumbbell)', second: 'Push Up' }), 'SWAP: Floor Press (Dumbbell) / gentler: Push Up', 'names given as text: option 1 is not known to be gentle');
    assert.equal(`SWAP: Push Up / ${NONE_GENTLER}`, `${EN().phrases['label.SWAP']} Push Up / ${EN().phrases['swap.noneGentler']}`);
    assert.equal(EN().phrases['swap.gentler'], 'gentler: {name}');
  });

  test('a name the character rules reject counts as missing, and the same name twice is option 2 alone: the pain route is never lost', () => {
    const PERCENT_RULES = makeRules({ 'notes.forbiddenChars': ['@', '%'] });
    assert.equal(swapLine({ first: { entryId: 'x', title: 'Press 100%' }, second: B }, { R: PERCENT_RULES }), 'SWAP: Chest Press (Machine)');
    assert.equal(swapLine({ first: A, second: { entryId: 'y', title: 'Press 100%' } }, { R: PERCENT_RULES }), `SWAP: Push Up / ${NONE_GENTLER}`);
    assert.equal(swapLine({ first: B, second: B }), 'SWAP: Chest Press (Machine)');
  });

  test('the list form (noteSwapIds, D-038) still reads as before: "A / B", or swap.none', () => {
    assert.equal(swapLine([A, B]), 'SWAP: Push Up / Chest Press (Machine)');
    assert.equal(swapLine([]), SWAP_NONE);
  });

  // Fixture, home pool (dumbbells and a flat bench): bench_db's swaps are the machine chest press (fails the pool) and
  // Push Up (wrist 2 against 0: harsher); cs_row_db's the cable row (fails) and Dumbbell Row (lower back 1 against 0);
  // dead_bug's Plank (lower back 1 against 0); ohp_db's Lateral Raise (Dumbbell) (side delts, no shared primary);
  // rdl_db's the barbell RDL (fails) and Glute Bridge (glutes, no shared primary); reverse_lunge_db's Goblet Squat
  // (knee 2 against 1) and the split squat (listed only as harder, D-071). calf_db, lat_raise_db, rear_fly_db and
  // skull_db list only machine or cable swaps, and glute_bridge, plank and push_up only swaps listed as harder.
  test('R-07-133: of the 13 home-gym notes D-038 left naming no swap, the 6 with an available but harsher swap now name it as option 1 with "none gentler"; the 7 with none available read swap.none', () => {
    const pool = poolIds(homeGym());
    const ids = ['bench_db', 'calf_db', 'cs_row_db', 'dead_bug', 'glute_bridge', 'lat_raise_db', 'ohp_db', 'plank', 'push_up', 'rdl_db', 'rear_fly_db', 'reverse_lunge_db', 'skull_db'];
    for (const id of ids) assert.equal(poolNote(poolEntry(id), pool).lines.SWAP, SWAP_NONE, `${id}: D-038's line names none (the setup)`);
    assert.deepEqual(Object.fromEntries(ids.map((id) => [id, poolOptionsNote(poolEntry(id), pool).lines.SWAP])), {
      bench_db: `SWAP: Push Up / ${NONE_GENTLER}`,
      calf_db: SWAP_NONE,
      cs_row_db: `SWAP: Dumbbell Row / ${NONE_GENTLER}`,
      dead_bug: `SWAP: Plank / ${NONE_GENTLER}`,
      glute_bridge: SWAP_NONE,
      lat_raise_db: SWAP_NONE,
      ohp_db: `SWAP: Lateral Raise (Dumbbell) / ${NONE_GENTLER}`,
      plank: SWAP_NONE,
      push_up: SWAP_NONE,
      rdl_db: `SWAP: Glute Bridge / ${NONE_GENTLER}`,
      rear_fly_db: SWAP_NONE,
      reverse_lunge_db: `SWAP: Goblet Squat / ${NONE_GENTLER}`,
      skull_db: SWAP_NONE,
    });
  });

  test('home pool: an entry with gentle swaps names both, the joint-friendly one second; one with only a gentle option 2 names it alone', () => {
    const pool = poolIds(homeGym());
    // bss_db: Reverse Lunge (joint_friendlier, knee 1 against 2) is option 2; Goblet Squat (knee 2 against 2) option 1,
    // itself no harsher, so the line carries no marker. curl_db: Hammer Curl (joint_friendlier) is option 2 and nothing
    // else is available.
    assert.equal(poolOptionsNote(poolEntry('bss_db'), pool).lines.SWAP, 'SWAP: Goblet Squat / Reverse Lunge (Dumbbell)');
    assert.equal(poolOptionsNote(poolEntry('curl_db'), pool).lines.SWAP, 'SWAP: Hammer Curl (Dumbbell)');
  });

  test('full gym: an option 1 harsher than the exercise marks option 2 "gentler:"; an option 1 no harsher reads as 10.1\'s two names', () => {
    const pool = poolIds(fullGym());
    // bench_db: the machine chest press (same stimulus, shoulder 1, no elbow) is the only gentle swap, so option 2;
    // Push Up (wrist 2) is option 1. goblet_squat: Reverse Lunge (joint_friendlier) is option 2, the leg press (same
    // stimulus, knee 2 against 2) option 1 and no harsher.
    assert.equal(poolOptionsNote(poolEntry('bench_db'), pool).lines.SWAP, 'SWAP: Push Up / gentler: Chest Press (Machine)');
    assert.equal(poolOptionsNote(poolEntry('goblet_squat'), pool).lines.SWAP, 'SWAP: Leg Press (Machine) / Reverse Lunge (Dumbbell)');
  });

  test('in the plan\'s language: the marker and the none-gentler phrase translate, names take name.<entryId>; a translation of swap.gentler without {name} reads in English', () => {
    const german = localized(EN(), 'de', {
      'swap.gentler': 'sanfter: {name}',
      'swap.noneGentler': 'keine sanftere; wenn der Schmerz Stopp sagt, lass sie heute aus.',
      'name.chest_press_machine': 'Brustpresse (Maschine)',
    });
    assert.equal(swapLine({ first: A, second: B }, { phrasebook: german }), 'SWAP: Push Up / sanfter: Brustpresse (Maschine)');
    assert.equal(swapLine({ first: A, second: null }, { phrasebook: german }), 'SWAP: Push Up / keine sanftere; wenn der Schmerz Stopp sagt, lass sie heute aus.');
    const noName = localized(EN(), 'de', { 'swap.gentler': 'sanfter' });
    assert.equal(swapLine({ first: A, second: B }, { phrasebook: noName }), 'SWAP: Push Up / gentler: Chest Press (Machine)');
  });

  test('a carried SWAP line that holds a dropped marker phrase is rendered again (10.6)', () => {
    const phrasebook = localized(EN(), 'de', { 'swap.gentler': 'sanfter: {name}' }, { dropped: { 'swap.gentler': 'sanfter:' } });
    const carried = { SWAP: 'SWAP: Push Up / sanfter: Chest Press (Machine)' };
    const result = render(makeSlot({ entry: BENCH_EXAMPLE }), { entry: BENCH_EXAMPLE, rx: straightRx(), swaps: { first: A, second: B }, carried, phrasebook });
    assert.deepEqual(result.renderedAgain, ['SWAP']);
    assert.equal(result.lines.SWAP, 'SWAP: Push Up / gentler: Chest Press (Machine)');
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

  test('with the base stated (review finding p3-advanced N9), the overlay\'s phrase follows the reserve: "Easier this week." with no load to lower, "Lighter this week." when the load went down', () => {
    const empty = { ...walkRx({ load: null, nextLoad: null }), overlays: ['ov-0003'], lighter: true, baseLoad: null, overlayKinds: ['EASY_WEEK'] };
    const result = render(walkSlot(1), { entry: walk, rx: empty, instruction: { kind: 'find_working_weight', reps: null, rir: null }, swaps: ['Goblet Squat'] });
    assert.equal(result.lines.DO, `DO: 3 x 15 m. Rest 1 min. ${RESERVE} Easier this week. Start light: find a weight you can finish every set with.`);
    const lowered = { ...walkRx({ load: 2500, nextLoad: 3250 }), overlays: ['ov-0003'], lighter: true, baseLoad: 3000, overlayKinds: ['EASY_WEEK'] };
    assert.equal(render(walkSlot(1), { entry: walk, rx: lowered, swaps: ['Goblet Squat'] }).lines.DO, `DO: 3 x 15 m. Rest 1 min. ${RESERVE} Lighter this week.`);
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

  // The cap's PROGRESS line states the ceiling (review finding P4-07; it read "ask for a harder variation").
  test('change 134\'s lines: the Nordic curl at [5, 8] reads "DO: 2 x 5-8" and "PROGRESS: all sets at 8 -> stay there; recalculate-plan looks for a next step.", its range alternative [6, 10] within 8 "6-8", the glute-ham raise "6-12" at its cap 12', () => {
    const cases = [
      [[2, 5, 8], 'DO: 2 x 5-8, stop 2-3 reps before failure. Rest 2 min.', 'PROGRESS: all sets at 8 -> stay there; recalculate-plan looks for a next step.'],
      [[2, 6, 8], 'DO: 2 x 6-8, stop 2-3 reps before failure. Rest 2 min.', 'PROGRESS: all sets at 8 -> stay there; recalculate-plan looks for a next step.'],
      [[2, 6, 12], 'DO: 2 x 6-12, stop 2-3 reps before failure. Rest 2 min.', 'PROGRESS: all sets at 12 -> stay there; recalculate-plan looks for a next step.'],
    ];
    for (const [[sets, lo, hi], doLine, progressLine] of cases) {
      const result = render(makeSlot({ entry: nordic, templateType: 'reps_only' }), { entry: nordic, rx: repsOnlyRx(sets, lo, hi), swaps: ['Glute Ham Raise'] });
      assert.equal(result.lines.DO, doLine, `${lo}-${hi}`);
      assert.equal(result.lines.PROGRESS, progressLine, `${lo}-${hi}`);
      assert.doesNotMatch(result.text, /find a weight|kg|restart at/, `${lo}-${hi}: a reps_only exercise has no weight and no restart below the cap`);
    }
  });
});

// A step too coarse to take without asking ([PRO 2.2] JUMP_TOO_LARGE): a heavier load exists, but the top opens the
// COARSE_STEP proposal instead of loading up ([PRO 2.12], E4), so renderTrack's `next` names that proposal's
// TAKE_THE_JUMP marked `coarse` ([PRO 4.8]). PROGRESS names the jump and says recalculate-plan asks first; "ask for a
// harder variation" is for no heavier load only (10.1; review finding p1-beginner/coach/P1-02). The lines are
// data/notes/en.json's progress.coarse and progress.coarse.short filled by hand, lengths by node as a calculator.
describe('renderExerciseNote: a coarse step names the jump, never a harder variation ([PRO 2.2, 2.12, 4.8]; DESIGN.md 10.1)', () => {
  const press = makeEntry({
    id: 'toy_shoulder_press_dumbbell',
    title: 'Shoulder Press (Dumbbell)',
    equipmentClass: 'dumbbell',
    implementsCount: 2,
    role: 'accessory',
    setup: 'Sit tall, dumbbells at the shoulders',
    cues: ['Press straight up', 'Lower to the shoulders'],
  });
  const facePull = makeEntry({
    id: 'toy_face_pull',
    title: 'Face Pull',
    equipmentClass: 'cable',
    role: 'accessory',
    setup: 'Rope at face height, thumbs back',
    cues: ['Pull to the forehead', 'Elbows high and wide'],
  });
  const DB_KG = { kind: 'list', unit: 'kg', loads: [250, 500, 750, 1000, 1250] };
  const DB_LB = { kind: 'list', unit: 'lb', loads: [500, 1000, 1500, 2000, 2500] };
  const STACK_KG = { kind: 'linear', unit: 'kg', base: 500, step: 500, max: 10000 };
  const COARSE = 'JUMP_TOO_LARGE';
  const pressRx = (spec = {}) => straightRx({ lo: 8, hi: 15, load: 750, grid: DB_KG, next: { allSetsAt: 15, load: 1000, restartAt: 8, coarse: COARSE }, ...spec });
  const pressNote = (ctx = {}) => render(makeSlot({ entry: press }), { entry: press, rx: pressRx(), swaps: ['Shoulder Press (Machine)'], ...ctx });
  const LINES = {
    DO: 'DO: 3 x 8-15, stop 1-2 reps before failure. Rest 2 min.',
    HOW: 'HOW: Sit tall, dumbbells at the shoulders. Press straight up. Lower to the shoulders.',
    PROGRESS: 'PROGRESS: all sets at 15 -> add 2.5 kg per dumbbell, restart at 8; a big step, so recalculate-plan asks first.',
    SWAP: 'SWAP: Shoulder Press (Machine)',
  };
  const SHORT_LINES = {
    ...LINES,
    DO: 'DO: 3 x 8-15, 1-2 reps short. Rest 2 min.',
    PROGRESS: 'PROGRESS: all sets at 15 -> add 2.5 kg per dumbbell, restart at 8; big step, ask first.',
  };

  test('a 7.5 kg dumbbell press at its cap 15 with 10 kg dumbbells available: "all sets at 15 -> add 2.5 kg per dumbbell, restart at 8; a big step, so recalculate-plan asks first." (283 characters, level 0)', () => {
    const result = pressNote();
    expectNote(result, { lines: LINES, level: 0 });
    assert.equal(result.length, 283);
    assert.doesNotMatch(result.text, /harder variation/);
  });

  test('the short form comes with the other short forms from level 2: budget 282 gives level 2 (246 characters), "...restart at 8; big step, ask first."', () => {
    expectNote(pressNote({ R: withBudget(282) }), { lines: SHORT_LINES, level: 2 });
    assert.equal(pressNote({ R: withBudget(282) }).length, 246);
    expectNote(pressNote({ R: withBudget(245) }), { lines: SHORT_LINES, level: 3, overBudget: true });
  });

  test('a cable stack in pounds-free 5 kg steps: "PROGRESS: all sets at 25 -> add 5 kg, restart at 12; a big step, so recalculate-plan asks first."', () => {
    const rx = straightRx({ lo: 12, hi: 25, load: 1500, grid: STACK_KG, next: { allSetsAt: 25, load: 2000, restartAt: 12, coarse: COARSE } });
    const result = render(makeSlot({ entry: facePull }), { entry: facePull, rx, swaps: ['Reverse Fly (Dumbbell)'] });
    assert.equal(result.lines.PROGRESS, 'PROGRESS: all sets at 25 -> add 5 kg, restart at 12; a big step, so recalculate-plan asks first.');
  });

  test('pounds: "PROGRESS: all sets at 15 -> add 5 lb per dumbbell, restart at 8; a big step, so recalculate-plan asks first."', () => {
    const rx = pressRx({ load: 1500, grid: DB_LB, next: { allSetsAt: 15, load: 2000, restartAt: 8, coarse: COARSE } });
    const result = pressNote({ rx, unit: 'lb' });
    assert.equal(result.lines.PROGRESS, 'PROGRESS: all sets at 15 -> add 5 lb per dumbbell, restart at 8; a big step, so recalculate-plan asks first.');
    assert.ok(!result.text.includes('kg'), 'no kilogram value in a pounds note');
  });

  test('assisted work jumps to less assistance: "PROGRESS: all sets at 10 -> use 5 kg less assistance, restart at 6; a big step, so recalculate-plan asks first."', () => {
    const rx = straightRx({ lo: 6, hi: 10, load: 2000, grid: ASSIST_KG, next: { allSetsAt: 10, load: 1500, restartAt: 6, coarse: COARSE } });
    const result = render(makeSlot({ entry: ASSISTED_PULL_UP, templateType: 'bodyweight_assisted' }), { entry: ASSISTED_PULL_UP, rx, swaps: ['Lat Pulldown (Cable)'] });
    assert.equal(result.lines.PROGRESS, 'PROGRESS: all sets at 10 -> use 5 kg less assistance, restart at 6; a big step, so recalculate-plan asks first.');
  });

  test('the same press at the heaviest dumbbell (no heavier load, next null) states the ceiling and names no harder variation (review finding P4-07)', () => {
    const result = pressNote({ rx: pressRx({ load: 1250, next: null }) });
    assert.equal(result.lines.PROGRESS, 'PROGRESS: all sets at 15 -> heaviest weight, so stay there; recalculate-plan looks for a next step.');
    assert.doesNotMatch(result.text, /harder variation/);
  });

  // V8 (10.2) renders each entry's worst case with the find-your-working-weight extra on DO and the plain step line at
  // the entry's default range, and needs it to fit at level 3. A coarse note, even with a target at the top of its
  // widened range [lo, cap], is never longer at level 3, so every note V8 lets fit still fits with the coarse line.
  test('at level 3 a coarse note is never longer than V8\'s find-your-working-weight note of the same entry (8-12 and 5-8 widened to 15; kg, lb, a stack, assistance)', () => {
    const cases = [
      { entry: press, unit: 'kg', grid: DB_KG, load: 750, next: 1000 },
      { entry: press, unit: 'lb', grid: DB_LB, load: 1500, next: 2000 },
      { entry: facePull, unit: 'kg', grid: STACK_KG, load: 1500, next: 2000 },
      { entry: ASSISTED_PULL_UP, unit: 'kg', grid: ASSIST_KG, load: 2000, next: 1500, templateType: 'bodyweight_assisted' },
    ];
    for (const c of cases) {
      for (const [lo, hi] of [[8, 12], [5, 8]]) {
        const slot = makeSlot({ entry: c.entry, templateType: c.templateType });
        const ctx = { entry: c.entry, unit: c.unit, swaps: ['Shoulder Press (Machine)'], R: withBudget(1) };
        const coarseRx = { ...straightRx({ lo, hi: 15, load: c.load, grid: c.grid, next: { allSetsAt: 15, load: c.next, restartAt: lo, coarse: COARSE } }), target: 15 };
        const coarse = render(slot, { ...ctx, rx: coarseRx });
        const v8Rx = straightRx({ lo, hi, load: null, grid: c.grid, next: { allSetsAt: hi, load: c.next, restartAt: lo } });
        const v8 = render(slot, { ...ctx, rx: v8Rx, instruction: { kind: 'find_working_weight', reps: Math.floor((lo + hi) / 2), rir: 2 } });
        const label = `${c.entry.id} ${c.unit} ${lo}-${hi}`;
        assert.equal(coarse.level, 3, label);
        assert.match(coarse.lines.PROGRESS, /; big step, ask first\.$/, label);
        assert.match(v8.lines.DO, /Find a weight for/, label);
        assert.ok(coarse.length <= v8.length, `${label}: coarse ${coarse.length} <= V8's ${v8.length}`);
      }
    }
  });

  // Review finding p7-local-only FR-02: a local-only plan gives recalculate-plan no logged sets, so the COARSE_STEP
  // question the connected line promises never comes. There the line is the step the lifter takes alone, restarting
  // where `next` says, with the down rule ([PRO 2.7]) as the protection a big step needs; progress.coarseLocal and
  // progress.coarseLocal.short filled by hand, lengths by node as a calculator.
  const LOCAL_LINES = { ...LINES, PROGRESS: 'PROGRESS: all sets at 15 -> add 2.5 kg per dumbbell, restart at 8; a big step: under 8 twice -> step back.' };
  const LOCAL_SHORT_LINES = { ...SHORT_LINES, PROGRESS: 'PROGRESS: all sets at 15 -> add 2.5 kg per dumbbell, restart at 8; under 8 twice -> back.' };

  test('local-only: "all sets at 15 -> add 2.5 kg per dumbbell, restart at 8; a big step: under 8 twice -> step back." (279 characters, level 0), never "recalculate-plan asks first"', () => {
    const result = pressNote({ localOnly: true });
    expectNote(result, { lines: LOCAL_LINES, level: 0 });
    assert.equal(result.length, 279);
    assert.doesNotMatch(result.text, /recalculate-plan|ask first/);
    expectNote(pressNote({ localOnly: false }), { lines: LINES, level: 0 });
  });

  test('local-only, from level 2: "...restart at 8; under 8 twice -> back." (248 characters)', () => {
    expectNote(pressNote({ localOnly: true, R: withBudget(278) }), { lines: LOCAL_SHORT_LINES, level: 2 });
    assert.equal(pressNote({ localOnly: true, R: withBudget(278) }).length, 248);
    assert.doesNotMatch(pressNote({ localOnly: true, R: withBudget(247) }).text, /recalculate-plan|ask first/);
  });

  test('local-only, the jump restarting below the shown range (P9-02\'s reachable floor): P7\'s goblet squat at 10 kg reads "all sets at 15 -> add 2.5 kg, restart at 5; a big step: under 5 twice -> step back."', () => {
    const goblet = makeEntry({
      id: 'toy_goblet_squat',
      title: 'Goblet Squat',
      equipmentClass: 'dumbbell',
      implementsCount: 1,
      role: 'accessory',
      setup: 'Dumbbell at the chest, toes out',
      cues: ['Chest up, weight close', 'Drive through whole foot'],
    });
    const rx = straightRx({ sets: 2, lo: 8, hi: 15, rirMin: 3, rirMax: 3, load: 1000, grid: DB_KG, next: { allSetsAt: 15, load: 1250, restartAt: 5, coarse: COARSE } });
    const slot = makeSlot({ entry: goblet });
    const local = render(slot, { entry: goblet, rx, swaps: ['Squat (Bodyweight)'], localOnly: true });
    assert.equal(local.lines.PROGRESS, 'PROGRESS: all sets at 15 -> add 2.5 kg, restart at 5; a big step: under 5 twice -> step back.');
    assert.equal(render(slot, { entry: goblet, rx, swaps: ['Squat (Bodyweight)'] }).lines.PROGRESS, 'PROGRESS: all sets at 15 -> add 2.5 kg, restart at 5; a big step, so recalculate-plan asks first.');
  });

  // Final coach finding P7-S7-04 changed the plain step: in a local-only plan it carries the down rule too (the next
  // describe block); the ceiling and the held line still read as in a connected plan.
  test('local-only: a ceiling and a held line read as in a connected plan; a plain step at the cap carries the down rule alone (P7-S7-04)', () => {
    const plain = pressRx({ next: { allSetsAt: 15, load: 1000, restartAt: 8 } });
    assert.equal(pressNote({ rx: plain }).lines.PROGRESS, 'PROGRESS: all sets at 15 -> add 2.5 kg per dumbbell, restart at 8.');
    assert.equal(pressNote({ rx: plain, localOnly: true }).lines.PROGRESS, 'PROGRESS: all sets at 15 -> add 2.5 kg per dumbbell, restart at 8; under 8 twice in a row -> drop about 10%.');
    assert.equal(pressNote({ rx: pressRx({ load: 1250, next: null }), localOnly: true }).lines.PROGRESS, pressNote({ rx: pressRx({ load: 1250, next: null }) }).lines.PROGRESS);
    const held = { ...pressRx(), lighter: true, overlays: ['ov-0003'] };
    assert.equal(pressNote({ rx: held, localOnly: true }).lines.PROGRESS, 'PROGRESS: while lighter, hold steady: no step up yet.');
  });

  test('local-only at level 3 is never longer than V8\'s find-your-working-weight note of the same entry, with DO\'s aim and a two-digit restart (10.2)', () => {
    const cases = [
      { entry: press, unit: 'kg', grid: DB_KG, load: 750, next: 1000 },
      { entry: press, unit: 'lb', grid: DB_LB, load: 1500, next: 2000 },
      { entry: facePull, unit: 'kg', grid: STACK_KG, load: 1500, next: 2000 },
      { entry: ASSISTED_PULL_UP, unit: 'kg', grid: ASSIST_KG, load: 2000, next: 1500, templateType: 'bodyweight_assisted' },
    ];
    for (const c of cases) {
      for (const [lo, hi] of [[8, 12], [5, 8], [10, 12]]) {
        const slot = makeSlot({ entry: c.entry, templateType: c.templateType });
        const ctx = { entry: c.entry, unit: c.unit, swaps: ['Shoulder Press (Machine)'], R: withBudget(1) };
        const coarseRx = { ...straightRx({ lo, hi: 15, load: c.load, grid: c.grid, next: { allSetsAt: 15, load: c.next, restartAt: lo, coarse: COARSE } }), target: 15 };
        const coarse = render(slot, { ...ctx, rx: coarseRx, localOnly: true });
        const v8Rx = straightRx({ lo, hi, load: null, grid: c.grid, next: { allSetsAt: hi, load: c.next, restartAt: lo } });
        const v8 = render(slot, { ...ctx, rx: v8Rx, instruction: { kind: 'find_working_weight', reps: Math.floor((lo + hi) / 2), rir: 2 } });
        const label = `${c.entry.id} ${c.unit} ${lo}-${hi}`;
        assert.equal(coarse.level, 3, label);
        assert.match(coarse.lines.DO, /\(aim 15\)/, label);
        assert.match(coarse.lines.PROGRESS, new RegExp(`; under ${lo} twice -> back\\.$`), label);
        assert.ok(coarse.length <= v8.length, `${label}: local coarse ${coarse.length} <= V8's ${v8.length}`);
      }
    }
  });

  test('localOnly is true or false', () => {
    for (const localOnly of ['yes', 1, null]) assert.throws(() => pressNote({ localOnly }), TypeError, JSON.stringify(localOnly));
  });
});

// Final coach finding P7-S7-01: a linear track steps up after each session with every set at the reps, however large
// the step (A16: a 10 kg goblet squat moves to 12.5 kg), and its protection is LINEAR_RESET ([PRO 2.8]:
// `progression.linear.failsToReset` sessions in a row with a set short of the reps take the load to `resetBp` of
// itself, at least one step lighter). recalculate-plan applies it from logged sets, which a local-only plan never
// gives it, so a local-only linear line says the rule in plain words with the rules' values (BRIEF §9 "below the range
// in consecutive sessions: reduce the load"). P7's empty-load dumbbell Romanian deadlift at 2 x 8: data/notes/en.json's
// progress.linearLocal and its short form, count.* and reset.* filled by hand, lengths by node as a calculator.
describe('renderExerciseNote: a local-only linear line says when to step back ([PRO 2.8] LINEAR_RESET; final coach finding P7-S7-01)', () => {
  const rdl = makeEntry({
    id: 'toy_romanian_deadlift_dumbbell',
    title: 'Romanian Deadlift (Dumbbell)',
    equipmentClass: 'dumbbell',
    implementsCount: 2,
    role: 'accessory',
    setup: 'Dumbbells at thighs, soft knees',
    cues: ['Push the hips back', 'Back flat, weights close'],
  });
  const DB_KG = { kind: 'list', unit: 'kg', loads: [250, 500, 750, 1000, 1250] };
  const DB_LB = { kind: 'list', unit: 'lb', loads: [500, 1000, 1500, 2000, 2500] };
  const FIND = { kind: 'find_working_weight', reps: 8, rir: 2 };
  const linearSlot = (entry, templateType) => makeSlot({ entry, scheme: 'linear', templateType });
  // renderTrack's empty-load linear track ([PRO 4.8] nextStep): no next load, the grid's step in C.
  const emptyRx = (grid, stepC) => straightRx({ sets: 2, lo: 8, hi: 8, rirMin: 2, rirMax: 2, load: null, grid, next: { allSetsAt: 8, load: null, restartAt: 8, step: { min: stepC, max: stepC } } });
  const rdlNote = (ctx = {}) => render(linearSlot(rdl), { entry: rdl, rx: emptyRx(DB_KG, 250), swaps: ['Glute Bridge'], instruction: FIND, ...ctx });
  const withLinear = (linear, budget = 400) => makeRules({
    'progression.linear': { stepsLowerBody: 1, stepsOther: 1, failsToReset: 2, resetBp: 9000, resetsToStall: 2, ...linear },
    'notes.exerciseBudgetChars': budget,
  });
  const LINES = {
    DO: 'DO: 2 x 8, stop 2 reps before failure. Rest 2 min. Start light: find a weight for about 8 reps with 2 left.',
    HOW: 'HOW: Dumbbells at thighs, soft knees. Push the hips back. Back flat, weights close.',
    PROGRESS: 'PROGRESS: all sets at 8 -> add 2.5 kg per dumbbell next time; under 8 twice in a row -> drop about 10%.',
    SWAP: 'SWAP: Glute Bridge',
  };
  const SHORT_LINES = {
    ...LINES,
    DO: 'DO: 2 x 8, 2 reps short. Rest 2 min. Find a weight for 8 reps, 2 left.',
    PROGRESS: 'PROGRESS: all sets at 8 -> add 2.5 kg per dumbbell; under 8 twice -> drop 10%.',
  };
  const CONNECTED = 'PROGRESS: all sets at 8 -> add 2.5 kg per dumbbell next time.';

  test('local-only: "all sets at 8 -> add 2.5 kg per dumbbell next time; under 8 twice in a row -> drop about 10%." (314 characters, level 0); the connected plan keeps "...next time." (272)', () => {
    const local = rdlNote({ localOnly: true });
    expectNote(local, { lines: LINES, level: 0 });
    assert.equal(local.length, 314);
    for (const connected of [rdlNote(), rdlNote({ localOnly: false })]) {
      expectNote(connected, { lines: { ...LINES, PROGRESS: CONNECTED }, level: 0 });
      assert.equal(connected.length, 272);
    }
  });

  test('from level 2 the short form leaves out "next time", "in a row" and "about": "all sets at 8 -> add 2.5 kg per dumbbell; under 8 twice -> drop 10%." (252 characters)', () => {
    expectNote(rdlNote({ localOnly: true, R: withBudget(313) }), { lines: SHORT_LINES, level: 2 });
    assert.equal(rdlNote({ localOnly: true, R: withBudget(313) }).length, 252);
    expectNote(rdlNote({ localOnly: true, R: withBudget(251) }), { lines: SHORT_LINES, level: 3, overBudget: true });
  });

  test('the count and the drop are progression.linear\'s failsToReset and resetBp, never fixed words', () => {
    const cases = [
      [{ failsToReset: 3 }, 'under 8 3 times in a row -> drop about 10%.', 'under 8 3 times -> drop 10%.'],
      [{ failsToReset: 1 }, 'under 8 once -> drop about 10%.', 'under 8 once -> drop 10%.'],
      [{ resetBp: 8500 }, 'under 8 twice in a row -> drop about 15%.', 'under 8 twice -> drop 15%.'],
      // 12.5% reads as a whole percent, "about 13%"; a share above 9950 rounds to no percent, so the step is the drop.
      [{ resetBp: 8750 }, 'under 8 twice in a row -> drop about 13%.', 'under 8 twice -> drop 13%.'],
      [{ resetBp: 9960 }, 'under 8 twice in a row -> drop one weight step.', 'under 8 twice -> drop one weight step.'],
      [{ resetBp: 10000, failsToReset: 4 }, 'under 8 4 times in a row -> drop one weight step.', 'under 8 4 times -> drop one weight step.'],
    ];
    for (const [linear, long, short] of cases) {
      const label = JSON.stringify(linear);
      assert.equal(rdlNote({ localOnly: true, R: withLinear(linear) }).lines.PROGRESS, `PROGRESS: all sets at 8 -> add 2.5 kg per dumbbell next time; ${long}`, label);
      const compact = rdlNote({ localOnly: true, R: withLinear(linear, 1) });
      assert.equal(compact.level, 3, label);
      assert.equal(compact.lines.PROGRESS, `PROGRESS: all sets at 8 -> add 2.5 kg per dumbbell; ${short}`, label);
    }
  });

  test('a rules value the reset cannot be read from is refused, not rendered: failsToReset 0 or 1.5, resetBp -1, 10001 or 9000.5', () => {
    for (const linear of [{ failsToReset: 0 }, { failsToReset: 1.5 }]) assert.throws(() => rdlNote({ localOnly: true, R: withLinear(linear) }), TypeError, JSON.stringify(linear));
    for (const linear of [{ resetBp: -1 }, { resetBp: 10001 }, { resetBp: 9000.5 }]) assert.throws(() => rdlNote({ localOnly: true, R: withLinear(linear) }), RangeError, JSON.stringify(linear));
  });

  test('pounds: "all sets at 8 -> add 5 lb per dumbbell next time; under 8 twice in a row -> drop about 10%."', () => {
    const result = rdlNote({ localOnly: true, unit: 'lb', rx: emptyRx(DB_LB, 500) });
    assert.equal(result.lines.PROGRESS, 'PROGRESS: all sets at 8 -> add 5 lb per dumbbell next time; under 8 twice in a row -> drop about 10%.');
    assert.ok(!result.text.includes('kg'), 'no kilogram value in a pounds note');
  });

  test('with a load in force the line names the same rule: 7.5 kg dumbbells, 10 kg next', () => {
    const rx = straightRx({ sets: 2, lo: 8, hi: 8, rirMin: 2, rirMax: 2, load: 750, grid: DB_KG, next: { allSetsAt: 8, load: 1000, restartAt: 8 } });
    assert.equal(rdlNote({ localOnly: true, rx, instruction: null }).lines.PROGRESS, LINES.PROGRESS);
    assert.equal(rdlNote({ rx, instruction: null }).lines.PROGRESS, CONNECTED);
  });

  test('a weighted bodyweight exercise counts the body weight, as the reset scales body weight plus the added load: "...drop about 10%, counting body weight."', () => {
    const added = { kind: 'linear', unit: 'kg', base: 0, step: 125, max: null };
    const note = (ctx) => render(linearSlot(WEIGHTED_DIP, 'bodyweight_weighted'), { entry: WEIGHTED_DIP, rx: emptyRx(added, 125), swaps: ['Chest Dip'], instruction: FIND, localOnly: true, ...ctx });
    assert.equal(note().lines.PROGRESS, 'PROGRESS: all sets at 8 -> add 1.25 kg next time; under 8 twice in a row -> drop about 10%, counting body weight.');
    assert.equal(note({ R: withBudget(1) }).lines.PROGRESS, 'PROGRESS: all sets at 8 -> add 1.25 kg; under 8 twice -> drop 10%, counting body weight.');
  });

  test('assisted work steps back with more assistance: "...use more assistance, about 10% easier."; a share above 9950 "use one step more assistance"', () => {
    const rx = straightRx({ sets: 2, lo: 8, hi: 8, rirMin: 2, rirMax: 2, load: 2000, grid: ASSIST_KG, next: { allSetsAt: 8, load: 1500, restartAt: 8 } });
    const note = (ctx) => render(linearSlot(ASSISTED_PULL_UP, 'bodyweight_assisted'), { entry: ASSISTED_PULL_UP, rx, swaps: ['Lat Pulldown (Cable)'], localOnly: true, ...ctx });
    assert.equal(note().lines.PROGRESS, 'PROGRESS: all sets at 8 -> use 5 kg less assistance next time; under 8 twice in a row -> use more assistance, about 10% easier.');
    assert.equal(note({ R: withBudget(1) }).lines.PROGRESS, 'PROGRESS: all sets at 8 -> use 5 kg less assistance; under 8 twice -> more assistance, 10% easier.');
    assert.equal(note({ R: withLinear({ resetBp: 10000 }) }).lines.PROGRESS, 'PROGRESS: all sets at 8 -> use 5 kg less assistance next time; under 8 twice in a row -> use one step more assistance.');
  });

  test('at the heaviest dumbbell the ceiling line says the same rule: "...heaviest weight, so stay there; recalculate-plan looks for a next step; under 8 twice in a row -> drop about 10%."', () => {
    const rx = straightRx({ sets: 2, lo: 8, hi: 8, rirMin: 2, rirMax: 2, load: 1250, grid: DB_KG, next: null });
    assert.equal(rdlNote({ localOnly: true, rx, instruction: null }).lines.PROGRESS, 'PROGRESS: all sets at 8 -> heaviest weight, so stay there; recalculate-plan looks for a next step; under 8 twice in a row -> drop about 10%.');
    assert.equal(rdlNote({ localOnly: true, rx, instruction: null, R: withBudget(1) }).lines.PROGRESS, 'PROGRESS: all sets at 8 -> heaviest weight, stay there; under 8 twice -> drop 10%.');
    assert.equal(rdlNote({ rx, instruction: null }).lines.PROGRESS, 'PROGRESS: all sets at 8 -> heaviest weight, so stay there; recalculate-plan looks for a next step.');
  });

  test('at the easiest load of the grid there is nothing to drop to, so the line asks for an easier exercise ([PRO 2.8] AT_MINIMUM_LOAD): 2.5 kg dumbbells, 0 kg added, the most assistance', () => {
    const lightest = straightRx({ sets: 2, lo: 8, hi: 8, rirMin: 2, rirMax: 2, load: 250, grid: DB_KG, next: { allSetsAt: 8, load: 500, restartAt: 8 } });
    assert.equal(rdlNote({ localOnly: true, rx: lightest, instruction: null }).lines.PROGRESS, 'PROGRESS: all sets at 8 -> add 2.5 kg per dumbbell next time; under 8 twice in a row -> ask for an easier one.');
    assert.equal(rdlNote({ localOnly: true, rx: lightest, instruction: null, R: withBudget(1) }).lines.PROGRESS, 'PROGRESS: all sets at 8 -> add 2.5 kg per dumbbell; under 8 twice -> easier variation.');
    const added = { kind: 'linear', unit: 'kg', base: 0, step: 125, max: null };
    const bodyOnly = straightRx({ sets: 2, lo: 8, hi: 8, rirMin: 2, rirMax: 2, load: 0, grid: added, next: { allSetsAt: 8, load: 125, restartAt: 8 } });
    const dip = render(linearSlot(WEIGHTED_DIP, 'bodyweight_weighted'), { entry: WEIGHTED_DIP, rx: bodyOnly, swaps: ['Chest Dip'], localOnly: true });
    assert.equal(dip.lines.PROGRESS, 'PROGRESS: all sets at 8 -> add 1.25 kg next time; under 8 twice in a row -> ask for an easier one.');
    const most = straightRx({ sets: 2, lo: 8, hi: 8, rirMin: 2, rirMax: 2, load: 5000, grid: ASSIST_KG, next: { allSetsAt: 8, load: 4500, restartAt: 8 } });
    const assisted = render(linearSlot(ASSISTED_PULL_UP, 'bodyweight_assisted'), { entry: ASSISTED_PULL_UP, rx: most, swaps: ['Lat Pulldown (Cable)'], localOnly: true });
    assert.equal(assisted.lines.PROGRESS, 'PROGRESS: all sets at 8 -> use 5 kg less assistance next time; under 8 twice in a row -> ask for an easier one.');
  });

  test('no load to take back, no rule: a kit of one dumbbell pair and an exercise without a weight keep the connected line', () => {
    const one = { kind: 'list', unit: 'kg', loads: [1000] };
    const rx = straightRx({ sets: 2, lo: 8, hi: 8, rirMin: 2, rirMax: 2, load: 1000, grid: one, next: null });
    assert.equal(rdlNote({ localOnly: true, rx, instruction: null }).lines.PROGRESS, rdlNote({ rx, instruction: null }).lines.PROGRESS);
    assert.doesNotMatch(rdlNote({ localOnly: true, rx, instruction: null }).lines.PROGRESS, /under 8/);
    const bodyweight = (ctx) => render(linearSlot(PUSH_UP, 'reps_only'), { entry: PUSH_UP, rx: { ...pushUpRx(), repRange: [8, 8], target: 8 }, swaps: ['Push Up (Knees)'], ...ctx });
    assert.equal(bodyweight({ localOnly: true }).lines.PROGRESS, bodyweight({}).lines.PROGRESS);
    assert.doesNotMatch(bodyweight({ localOnly: true }).lines.PROGRESS, /under 8/);
  });

  test('a held line and week one\'s calibration read as in a connected plan: no step is taken under an overlay, and calibration states its own step down', () => {
    const held = { ...emptyRx(DB_KG, 250), load: 750, overlays: ['ov-0003'], lighter: true };
    assert.equal(rdlNote({ localOnly: true, rx: held, instruction: null }).lines.PROGRESS, 'PROGRESS: while lighter, hold steady: no step up yet.');
    const calibrate = { kind: 'calibrate', upIfRepsAbove: 8, downIfRepsBelow: 8, rir: 2, step: 2.5, unit: 'kg' };
    const rx = { ...emptyRx(DB_KG, 250), load: 750 };
    assert.equal(rdlNote({ localOnly: true, rx, instruction: calibrate }).lines.PROGRESS, rdlNote({ rx, instruction: calibrate }).lines.PROGRESS);
    assert.match(rdlNote({ localOnly: true, rx, instruction: calibrate }).lines.PROGRESS, /^PROGRESS: week 1 = calibration: /);
  });
});

// Final coach finding P7-S7-04: a double track's protection is [PRO 2.7]'s down rule (`progression.belowToReduce`
// exposures in a row below the range take the load to `progression.loadDownBp` of itself, at least one step lighter),
// and on a coarse step [PRO 2.2]'s widened top (`top(L)`, up to the entry's `repsCap`). recalculate-plan applies both
// from logged sets and a known load, which a local-only plan never gives it, so a local-only double line with a load to
// take back says both in plain words with the rules' values (BRIEF §6 "widen the rep range before adding load", §9
// "below the range in consecutive sessions: reduce the load"). P7's empty-load dumbbell lateral raise at 3 x 12-20:
// data/notes/en.json's progress.doubleLocal and its short form, progress.doubleLocalDown, count.* and reset.* filled by
// hand, lengths by node as a calculator.
describe('renderExerciseNote: a local-only double line says when to step back and to widen first ([PRO 2.2, 2.7]; final coach finding P7-S7-04)', () => {
  const raise = makeEntry({
    id: 'toy_lateral_raise_dumbbell',
    title: 'Lateral Raise (Dumbbell)',
    equipmentClass: 'dumbbell',
    implementsCount: 2,
    role: 'accessory',
    setup: 'Dumbbells at sides, elbows soft',
    cues: ['Raise to shoulder height', 'Lower slowly'],
    repsCap: 30,
  });
  const DB_KG = { kind: 'list', unit: 'kg', loads: [250, 500, 750, 1000, 1250] };
  const DB_LB = { kind: 'list', unit: 'lb', loads: [500, 1000, 1500, 2000, 2500] };
  const FIND = { kind: 'find_working_weight', reps: 16, rir: 2 };
  // renderTrack's empty-load double track ([PRO 4.8] nextStep): no next load, the grid's step in C.
  const emptyRx = (grid = DB_KG, stepC = 250) => straightRx({ lo: 12, hi: 20, rirMin: 2, rirMax: 2, load: null, grid, next: { allSetsAt: 20, load: null, restartAt: 12, step: { min: stepC, max: stepC } } });
  const raiseNote = (ctx = {}) => render(makeSlot({ entry: raise, restSeconds: 60 }), { entry: raise, rx: emptyRx(), swaps: ['Upright Row (Dumbbell)'], instruction: FIND, ...ctx });
  const withDown = (values, budget = 400) => makeRules({ 'progression.belowToReduce': 2, 'progression.loadDownBp': 9000, ...values, 'notes.exerciseBudgetChars': budget });
  const LINES = {
    DO: 'DO: 3 x 12-20, stop 2 reps before failure. Rest 1 min. Start light: find a weight for about 16 reps with 2 left.',
    HOW: 'HOW: Dumbbells at sides, elbows soft. Raise to shoulder height. Lower slowly.',
    PROGRESS: 'PROGRESS: all sets at 20 -> add 2.5 kg per dumbbell, restart at 12; under 12 twice in a row -> drop about 10%, then work up to 30 reps before the next step.',
    SWAP: 'SWAP: Upright Row (Dumbbell)',
  };
  const SHORT_LINES = {
    ...LINES,
    DO: 'DO: 3 x 12-20, 2 reps short. Rest 1 min. Find a weight for 16 reps, 2 left.',
    PROGRESS: 'PROGRESS: all sets at 20 -> add 2.5 kg per dumbbell, restart at 12; under 12 twice -> drop 10%, up to 30 reps first.',
  };
  const CONNECTED = 'PROGRESS: all sets at 20 -> add 2.5 kg per dumbbell, restart at 12.';

  test('local-only: "...restart at 12; under 12 twice in a row -> drop about 10%, then work up to 30 reps before the next step." (376 characters, level 0); the connected plan keeps "...restart at 12." (287)', () => {
    const local = raiseNote({ localOnly: true });
    expectNote(local, { lines: LINES, level: 0 });
    assert.equal(local.length, 376);
    for (const connected of [raiseNote(), raiseNote({ localOnly: false })]) {
      expectNote(connected, { lines: { ...LINES, PROGRESS: CONNECTED }, level: 0 });
      assert.equal(connected.length, 287);
    }
  });

  test('from level 2 the short form: "...; under 12 twice -> drop 10%, up to 30 reps first." (299 characters)', () => {
    expectNote(raiseNote({ localOnly: true, R: withBudget(375) }), { lines: SHORT_LINES, level: 2 });
    assert.equal(raiseNote({ localOnly: true, R: withBudget(375) }).length, 299);
  });

  // The clause gives way at level 2, before level 3 drops a caution (the toy raise has none, so its level 3 frees
  // nothing more and the note stays at level 2).
  test('a note that does not fit at level 2 leaves out the widening (278 characters), then the step-back clause (250), still at level 2, and is over budget only when the plain line does not fit either', () => {
    const down = 'PROGRESS: all sets at 20 -> add 2.5 kg per dumbbell, restart at 12; under 12 twice -> drop 10%.';
    expectNote(raiseNote({ localOnly: true, R: withBudget(298) }), { lines: { ...SHORT_LINES, PROGRESS: down }, level: 2 });
    expectNote(raiseNote({ localOnly: true, R: withBudget(278) }), { lines: { ...SHORT_LINES, PROGRESS: down }, level: 2 });
    expectNote(raiseNote({ localOnly: true, R: withBudget(277) }), { lines: { ...SHORT_LINES, PROGRESS: CONNECTED }, level: 2 });
    expectNote(raiseNote({ localOnly: true, R: withBudget(250) }), { lines: { ...SHORT_LINES, PROGRESS: CONNECTED }, level: 2 });
    expectNote(raiseNote({ localOnly: true, R: withBudget(249) }), { lines: SHORT_LINES, level: 3, overBudget: true });
    // A connected note has no clause to leave out: over budget at level 3 as before.
    expectNote(raiseNote({ R: withBudget(249) }), { lines: { ...SHORT_LINES, PROGRESS: CONNECTED }, level: 3, overBudget: true });
  });

  // The clause takes only the room levels 1 and 2 free from this run's own lines (the third cue, the long phrases). It
  // gives way before level 3 drops the caution of a reported region and before a carried line is rendered again
  // (10.2, 10.6), so a local-only note keeps every caution and every carried line its connected note keeps. The toy
  // bench of the measured-as-written cases (two cautions, three cues), its load empty: data/notes/en.json filled by
  // hand, lengths by wc as a calculator (DO 113 and short 76; HOW_L0 202, HOW_L1 178, HOW_L3 140; PROGRESS 141 in
  // full, short 101, without the widening 80, plain 53; SWAP 52).
  const BENCH_FIND = { kind: 'find_working_weight', reps: 10, rir: 2 };
  const benchEmpty = () => straightRx({ load: null, next: { allSetsAt: 12, load: null, restartAt: 8, step: { min: 250, max: 250 } } });
  const benchNote = (ctx = {}) => render(benchSlot(), benchCtx({ rx: benchEmpty(), instruction: BENCH_FIND, ...ctx }));
  const BENCH_DO = 'DO: 3 x 8-12, stop 1-2 reps before failure. Rest 2 min. Start light: find a weight for about 10 reps with 2 left.';
  const BENCH_DO_SHORT = 'DO: 3 x 8-12, 1-2 reps short. Rest 2 min. Find a weight for 10 reps, 2 left.';
  const BENCH_DOWN = 'PROGRESS: all sets at 12 -> add 2.5 kg, restart at 8; under 8 twice -> drop 10%.';

  test('the clause never costs a caution: at 400 the two-caution bench leaves out the widening at level 2, both cautions kept (389 characters), where level 3 would have fitted it with one (372); the connected note is at level 1 (399)', () => {
    const local = benchNote({ localOnly: true });
    expectNote(local, { lines: { DO: BENCH_DO_SHORT, HOW: HOW_L1, PROGRESS: BENCH_DOWN, SWAP: SWAP_52 }, level: 2 });
    assert.equal(local.length, 389);
    const connected = benchNote();
    expectNote(connected, { lines: { DO: BENCH_DO, HOW: HOW_L1, PROGRESS: PROGRESS_A, SWAP: SWAP_52 }, level: 1 });
    assert.equal(connected.length, 399);
  });

  test('a note that needs level 3 without the clause takes it back there when it fits: at 361 the plain line is over at level 2 (362), so level 3 keeps the shoulder caution and the step-back clause (351), as the connected note is at level 3 (324)', () => {
    const local = benchNote({ localOnly: true, R: withBudget(361) });
    expectNote(local, { lines: { DO: BENCH_DO_SHORT, HOW: HOW_L3, PROGRESS: BENCH_DOWN, SWAP: SWAP_52 }, level: 3 });
    assert.equal(local.length, 351);
    const connected = benchNote({ R: withBudget(361) });
    expectNote(connected, { lines: { DO: BENCH_DO_SHORT, HOW: HOW_L3, PROGRESS: PROGRESS_A, SWAP: SWAP_52 }, level: 3 });
    assert.equal(connected.length, 324);
  });

  test('the clause never renders a carried line again: with the stored HOW (202) the note leaves out the clause at level 2 (386) and keeps that HOW, both cautions and three cues, rather than render it again at level 3 with one caution', () => {
    const local = benchNote({ localOnly: true, carried: { HOW: HOW_L0 } });
    expectNote(local, { lines: { DO: BENCH_DO_SHORT, HOW: HOW_L0, PROGRESS: PROGRESS_A, SWAP: SWAP_52 }, level: 2, renderedAgain: [] });
    assert.equal(local.length, 386);
    expectNote(benchNote({ carried: { HOW: HOW_L0 } }), { lines: { DO: BENCH_DO_SHORT, HOW: HOW_L0, PROGRESS: PROGRESS_A, SWAP: SWAP_52 }, level: 2, renderedAgain: [] });
  });

  test('the count, the drop and the cap are progression.belowToReduce, progression.loadDownBp and the entry\'s repsCap, never fixed words', () => {
    const cases = [
      [{ 'progression.belowToReduce': 3 }, 'under 12 3 times in a row -> drop about 10%, then work up to 30 reps before the next step.', 'under 12 3 times -> drop 10%, up to 30 reps first.'],
      [{ 'progression.belowToReduce': 1 }, 'under 12 once -> drop about 10%, then work up to 30 reps before the next step.', 'under 12 once -> drop 10%, up to 30 reps first.'],
      [{ 'progression.loadDownBp': 8500 }, 'under 12 twice in a row -> drop about 15%, then work up to 30 reps before the next step.', 'under 12 twice -> drop 15%, up to 30 reps first.'],
      // 12.5% reads as a whole percent, "about 13%"; a share above 9950 rounds to no percent, so the step is the drop.
      [{ 'progression.loadDownBp': 8750 }, 'under 12 twice in a row -> drop about 13%, then work up to 30 reps before the next step.', 'under 12 twice -> drop 13%, up to 30 reps first.'],
      [{ 'progression.loadDownBp': 9960 }, 'under 12 twice in a row -> drop one weight step, then work up to 30 reps before the next step.', 'under 12 twice -> drop one weight step, up to 30 reps first.'],
      [{ 'progression.loadDownBp': 10000, 'progression.belowToReduce': 4 }, 'under 12 4 times in a row -> drop one weight step, then work up to 30 reps before the next step.', 'under 12 4 times -> drop one weight step, up to 30 reps first.'],
    ];
    for (const [values, long, short] of cases) {
      const label = JSON.stringify(values);
      assert.equal(raiseNote({ localOnly: true, R: withDown(values) }).lines.PROGRESS, `PROGRESS: all sets at 20 -> add 2.5 kg per dumbbell, restart at 12; ${long}`, label);
      const compact = raiseNote({ localOnly: true, R: withDown(values, 299 + short.length - SHORT_LINES.PROGRESS.length + 'PROGRESS: all sets at 20 -> add 2.5 kg per dumbbell, restart at 12; '.length) });
      assert.equal(compact.level, 2, label);
      assert.equal(compact.lines.PROGRESS, `PROGRESS: all sets at 20 -> add 2.5 kg per dumbbell, restart at 12; ${short}`, label);
    }
    const capped = (repsCap) => makeEntry({ ...raise, id: raise.id, title: 'Lateral Raise (Dumbbell)', equipmentClass: 'dumbbell', implementsCount: 2, setup: 'Dumbbells at sides, elbows soft', cues: ['Raise to shoulder height', 'Lower slowly'], repsCap });
    assert.match(raiseNote({ localOnly: true, entry: capped(25) }).lines.PROGRESS, /, then work up to 25 reps before the next step\.$/);
    assert.match(raiseNote({ localOnly: true, entry: capped(21) }).lines.PROGRESS, /, then work up to 21 reps before the next step\.$/);
  });

  test('a rules value the down rule cannot be read from is refused, not rendered: belowToReduce 0 or 1.5, loadDownBp -1, 10001 or 9000.5', () => {
    for (const values of [{ 'progression.belowToReduce': 0 }, { 'progression.belowToReduce': 1.5 }]) assert.throws(() => raiseNote({ localOnly: true, R: withDown(values) }), TypeError, JSON.stringify(values));
    for (const values of [{ 'progression.loadDownBp': -1 }, { 'progression.loadDownBp': 10001 }, { 'progression.loadDownBp': 9000.5 }]) {
      assert.throws(() => raiseNote({ localOnly: true, R: withDown(values) }), RangeError, JSON.stringify(values));
    }
  });

  test('with the top of the range at the cap, or no entry to read the cap from, the line states the down rule alone: "...restart at 10; under 10 twice in a row -> drop about 10%."', () => {
    const atCap = straightRx({ lo: 10, hi: 30, rirMin: 2, rirMax: 2, load: null, grid: DB_KG, next: { allSetsAt: 30, load: null, restartAt: 10, step: { min: 250, max: 250 } } });
    assert.equal(raiseNote({ localOnly: true, rx: atCap }).lines.PROGRESS, 'PROGRESS: all sets at 30 -> add 2.5 kg per dumbbell, restart at 10; under 10 twice in a row -> drop about 10%.');
    assert.equal(raiseNote({ localOnly: true, rx: atCap, R: withBudget(1) }).lines.PROGRESS, 'PROGRESS: all sets at 30 -> add 2.5 kg per dumbbell, restart at 10; under 10 twice -> drop 10%.');
    // A transient slot (8.11) has no entry, so no cap to widen to; its step reads without "per dumbbell".
    const transient = render(makeSlot({ restSeconds: 60 }), { rx: emptyRx(), instruction: FIND, localOnly: true });
    assert.equal(transient.lines.PROGRESS, 'PROGRESS: all sets at 20 -> add 2.5 kg, restart at 12; under 12 twice in a row -> drop about 10%.');
  });

  test('pounds: "all sets at 20 -> add 5 lb per dumbbell, restart at 12; under 12 twice in a row -> drop about 10%, then work up to 30 reps before the next step."', () => {
    const result = raiseNote({ localOnly: true, unit: 'lb', rx: emptyRx(DB_LB, 500) });
    assert.equal(result.lines.PROGRESS, 'PROGRESS: all sets at 20 -> add 5 lb per dumbbell, restart at 12; under 12 twice in a row -> drop about 10%, then work up to 30 reps before the next step.');
    assert.ok(!result.text.includes('kg'), 'no kilogram value in a pounds note');
  });

  test('with a load in force the line names the same rule at the range [PRO 2.2] widened there: 7.5 kg dumbbells in 12-27, 10 kg next', () => {
    const rx = straightRx({ lo: 12, hi: 27, rirMin: 2, rirMax: 2, load: 750, grid: DB_KG, next: { allSetsAt: 27, load: 1000, restartAt: 12 } });
    assert.equal(raiseNote({ localOnly: true, rx, instruction: null }).lines.PROGRESS, 'PROGRESS: all sets at 27 -> add 2.5 kg per dumbbell, restart at 12; under 12 twice in a row -> drop about 10%, then work up to 30 reps before the next step.');
    assert.equal(raiseNote({ rx, instruction: null }).lines.PROGRESS, 'PROGRESS: all sets at 27 -> add 2.5 kg per dumbbell, restart at 12.');
  });

  test('at the easiest load of the grid there is nothing to drop to, so the line asks for an easier exercise and names no widening ([PRO 2.7] AT_MINIMUM_LOAD): 2.5 kg dumbbells', () => {
    const lightest = straightRx({ lo: 12, hi: 20, rirMin: 2, rirMax: 2, load: 250, grid: DB_KG, next: { allSetsAt: 20, load: 500, restartAt: 12 } });
    assert.equal(raiseNote({ localOnly: true, rx: lightest, instruction: null }).lines.PROGRESS, 'PROGRESS: all sets at 20 -> add 2.5 kg per dumbbell, restart at 12; under 12 twice in a row -> ask for an easier one.');
    assert.equal(raiseNote({ localOnly: true, rx: lightest, instruction: null, R: withBudget(1) }).lines.PROGRESS, 'PROGRESS: all sets at 20 -> add 2.5 kg per dumbbell, restart at 12; under 12 twice -> easier variation.');
  });

  test('a weighted bodyweight exercise counts the body weight, as the drop scales body weight plus the added load; assisted work steps back with more assistance', () => {
    const added = { kind: 'linear', unit: 'kg', base: 0, step: 125, max: null };
    const dipRx = straightRx({ lo: 8, hi: 12, load: null, grid: added, next: { allSetsAt: 12, load: null, restartAt: 8, step: { min: 125, max: 125 } } });
    const dip = (ctx) => render(makeSlot({ entry: WEIGHTED_DIP, templateType: 'bodyweight_weighted' }), { entry: WEIGHTED_DIP, rx: dipRx, swaps: ['Chest Dip'], localOnly: true, ...ctx });
    assert.equal(dip().lines.PROGRESS, 'PROGRESS: all sets at 12 -> add 1.25 kg, restart at 8; under 8 twice in a row -> drop about 10%, counting body weight, then work up to 15 reps before the next step.');
    // Over budget even without the clause, the level-3 note keeps the short form in full.
    assert.equal(dip({ R: withBudget(1) }).lines.PROGRESS, 'PROGRESS: all sets at 12 -> add 1.25 kg, restart at 8; under 8 twice -> drop 10%, counting body weight, up to 15 reps first.');
    const pullRx = straightRx({ lo: 6, hi: 10, load: 2000, grid: ASSIST_KG, next: { allSetsAt: 10, load: 1500, restartAt: 6 } });
    const pull = (ctx) => render(makeSlot({ entry: ASSISTED_PULL_UP, templateType: 'bodyweight_assisted' }), { entry: ASSISTED_PULL_UP, rx: pullRx, swaps: ['Lat Pulldown (Cable)'], localOnly: true, ...ctx });
    assert.equal(pull().lines.PROGRESS, 'PROGRESS: all sets at 10 -> use 5 kg less assistance, restart at 6; under 6 twice in a row -> use more assistance, about 10% easier, then work up to 15 reps before the next step.');
    const most = straightRx({ lo: 6, hi: 10, load: 5000, grid: ASSIST_KG, next: { allSetsAt: 10, load: 4500, restartAt: 6 } });
    assert.equal(pull({ rx: most }).lines.PROGRESS, 'PROGRESS: all sets at 10 -> use 5 kg less assistance, restart at 6; under 6 twice in a row -> ask for an easier one.');
  });

  test('no load to take back, no clause: a kit of one dumbbell pair and an exercise without a weight keep the connected line', () => {
    const one = { kind: 'list', unit: 'kg', loads: [1000] };
    const rx = straightRx({ lo: 12, hi: 20, rirMin: 2, rirMax: 2, load: 1000, grid: one, next: null });
    assert.equal(raiseNote({ localOnly: true, rx, instruction: null }).lines.PROGRESS, raiseNote({ rx, instruction: null }).lines.PROGRESS);
    assert.doesNotMatch(raiseNote({ localOnly: true, rx, instruction: null }).lines.PROGRESS, /under 12/);
    const bodyweight = (ctx) => render(pushUpSlot(), { entry: PUSH_UP, rx: pushUpRx(), swaps: ['Push Up (Knees)'], ...ctx });
    assert.equal(bodyweight({ localOnly: true }).lines.PROGRESS, bodyweight({}).lines.PROGRESS);
    assert.doesNotMatch(bodyweight({ localOnly: true }).lines.PROGRESS, /under 8/);
  });

  test('a held line and week one\'s calibration read as in a connected plan; a coarse step keeps the big-step line, its count also from progression.belowToReduce', () => {
    const held = { ...emptyRx(), load: 750, overlays: ['ov-0003'], lighter: true };
    assert.equal(raiseNote({ localOnly: true, rx: held, instruction: null }).lines.PROGRESS, 'PROGRESS: while lighter, hold steady: no step up yet.');
    const calibrate = { kind: 'calibrate', upIfRepsAbove: 20, downIfRepsBelow: 12, rir: 2, step: 2.5, unit: 'kg' };
    const rx = { ...emptyRx(), load: 750 };
    assert.equal(raiseNote({ localOnly: true, rx, instruction: calibrate }).lines.PROGRESS, raiseNote({ rx, instruction: calibrate }).lines.PROGRESS);
    assert.match(raiseNote({ localOnly: true, rx, instruction: calibrate }).lines.PROGRESS, /^PROGRESS: week 1 = calibration: /);
    const coarse = straightRx({ lo: 12, hi: 30, rirMin: 2, rirMax: 2, load: 500, grid: DB_KG, next: { allSetsAt: 30, load: 750, restartAt: 12, coarse: 'JUMP_TOO_LARGE' } });
    assert.equal(raiseNote({ localOnly: true, rx: coarse, instruction: null }).lines.PROGRESS, 'PROGRESS: all sets at 30 -> add 2.5 kg per dumbbell, restart at 12; a big step: under 12 twice -> step back.');
    assert.equal(raiseNote({ localOnly: true, rx: coarse, instruction: null, R: withDown({ 'progression.belowToReduce': 3 }) }).lines.PROGRESS, 'PROGRESS: all sets at 30 -> add 2.5 kg per dumbbell, restart at 12; a big step: under 12 3 times -> step back.');
    assert.equal(raiseNote({ localOnly: true, rx: coarse, instruction: null, R: withDown({ 'progression.belowToReduce': 3 }, 1) }).lines.PROGRESS, 'PROGRESS: all sets at 30 -> add 2.5 kg per dumbbell, restart at 12; under 12 3 times -> back.');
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

// The rep target reaches Hevy on DO (§1: recalculate-plan updates "weights, targets and notes ... in Hevy"; §9 "keep the
// load and raise the rep target"; review finding p1-beginner/coach/P1-05). Hevy's routine sets hold only the range
// (`rep_range` with `reps` null, H-APP-7), so DO states the target after the range when it says more than the range: a
// target above the bottom. Week one states none (its instruction governs), and neither does an empty load on a loaded
// type (the find-your-working-weight phrase governs). Lines are data/notes/en.json's do.aim and do.aim.short filled by
// hand; lengths by node as a calculator.
describe('renderExerciseNote: the rep target on DO, "8-12 (aim for 10)" (§1, §9; H-APP-7; data/notes/en.json do.aim)', () => {
  const aimRx = (target, spec = {}) => ({ ...straightRx(spec), target });
  const benchNote = (ctx = {}) => render(makeSlot({ entry: BENCH_EXAMPLE }), { entry: BENCH_EXAMPLE, rx: aimRx(10), swaps: EXAMPLE_SWAPS, ...ctx });
  const DO_AIM = 'DO: 3 x 8-12 (aim for 10), stop 1-2 reps before failure. Rest 2 min.'; // 68
  const DO_AIM_SHORT = 'DO: 3 x 8-12 (aim 10), 1-2 reps short. Rest 2 min.'; // 50
  const SPLIT_SQUAT = makeEntry({
    id: 'toy_split_squat',
    title: 'Bulgarian Split Squat',
    unilateral: true,
    setup: 'Rear foot on the bench',
    cues: ['Front shin near vertical', 'Drive through the front heel'],
  });

  test('a target above the bottom of the range follows it: the 10.1 example with target 10 is 267 characters at level 0', () => {
    const result = benchNote();
    expectNote(result, { lines: { ...EXAMPLE_LINES, DO: DO_AIM }, level: 0 });
    assert.equal(result.length, 267);
    assert.equal(benchNote({ rx: aimRx(12) }).lines.DO, 'DO: 3 x 8-12 (aim for 12), stop 1-2 reps before failure. Rest 2 min.');
  });

  test('a target at the bottom of the range (as built, after a load increase, under an overlay) adds nothing: 10.1\'s DO line', () => {
    assert.equal(benchNote({ rx: aimRx(8) }).lines.DO, EXAMPLE_LINES.DO);
    assert.equal(benchNote({ rx: withOverlay(aimRx(8)) }).lines.DO, 'DO: 3 x 8-12, stop 1-2 reps before failure. Rest 2 min. Lighter this week.');
  });

  test('a unilateral entry: "DO: 3 x 8-12 (aim for 11) per side, stop 1-2 reps before failure. Rest 1 min 30 s."', () => {
    const result = render(makeSlot({ entry: SPLIT_SQUAT, restSeconds: 90 }), { entry: SPLIT_SQUAT, rx: aimRx(11), swaps: ['Lunge (Dumbbell)'] });
    assert.equal(result.lines.DO, 'DO: 3 x 8-12 (aim for 11) per side, stop 1-2 reps before failure. Rest 1 min 30 s.');
  });

  test('an exercise without a weight (reps_only) states its target: "DO: 3 x 8-12 (aim for 9), stop 1-2 reps before failure. Rest 2 min."', () => {
    const result = render(pushUpSlot(), { entry: PUSH_UP, rx: { ...pushUpRx(), target: 9 }, swaps: ['Incline Push Up'] });
    assert.equal(result.lines.DO, 'DO: 3 x 8-12 (aim for 9), stop 1-2 reps before failure. Rest 2 min.');
    assert.equal(result.lines.PROGRESS, 'PROGRESS: all sets at 12 -> stay there; recalculate-plan looks for a next step.');
  });

  test('week one states no target: a calibrate instruction, a find-your-working-weight instruction, an empty load, or a reps_only exercise\'s instruction', () => {
    const calibrate = { kind: 'calibrate', upIfRepsAbove: 12, downIfRepsBelow: 8, rir: 2, step: 2.5, unit: 'kg' };
    const calibrated = benchNote({ instruction: calibrate });
    assert.equal(calibrated.lines.DO, EXAMPLE_LINES.DO);
    assert.equal(calibrated.lines.PROGRESS, 'PROGRESS: week 1 = calibration: set 1 over 12 -> add 2.5 kg; under 8 -> drop 2.5 kg.');
    const findWeight = 'DO: 3 x 8-12, stop 1-2 reps before failure. Rest 2 min. Start light: find a weight for about 10 reps with 2 left.';
    assert.equal(benchNote({ rx: aimRx(10, { load: null }), instruction: { kind: 'find_working_weight', reps: 10, rir: 2 } }).lines.DO, findWeight);
    assert.equal(benchNote({ rx: aimRx(10, { load: null }) }).lines.DO, findWeight, 'an empty load without an instruction: [STR K3]\'s mid 10 and RIR 2');
    const pushUp = render(pushUpSlot(), { entry: PUSH_UP, rx: { ...pushUpRx(), target: 9 }, instruction: { kind: 'find_working_weight', reps: 10, rir: 2 }, swaps: ['Incline Push Up'] });
    assert.equal(pushUp.lines.DO, 'DO: 3 x 8-12, stop 1-2 reps before failure. Rest 2 min.');
  });

  test('no target, a fixed range or a target outside the range states none', () => {
    const fixed = render(makeSlot({ entry: BENCH_EXAMPLE, scheme: 'linear', restSeconds: 180 }), { entry: BENCH_EXAMPLE, rx: aimRx(5, { lo: 5, hi: 5 }), swaps: EXAMPLE_SWAPS });
    assert.equal(fixed.lines.DO, 'DO: 3 x 5, stop 1-2 reps before failure. Rest 3 min.');
    for (const target of [null, 13, 0, 9.5]) assert.equal(benchNote({ rx: aimRx(target) }).lines.DO, EXAMPLE_LINES.DO, `target ${target}`);
  });

  test('from level 2 the short form goes with the short effort phrase: budget 266 gives level 2 at 249 characters, "DO: 3 x 8-12 (aim 10), 1-2 reps short. Rest 2 min."', () => {
    const result = benchNote({ R: withBudget(266) });
    expectNote(result, { lines: { ...EXAMPLE_LINES, DO: DO_AIM_SHORT }, level: 2 });
    assert.equal(result.length, 249);
  });

  test('a translated do.sets stays in use with the aim in English until do.aim is translated; a do.aim translation without {reps} reads in English', () => {
    const doSets = { 'do.sets': '{sets} x {reps}{perSide}, {effort}. Pause {rest}.' };
    assert.equal(benchNote({ phrasebook: localized(EN(), 'de', doSets) }).lines.DO, 'DO: 3 x 8-12 (aim for 10), stop 1-2 reps before failure. Pause 2 min.');
    assert.equal(benchNote({ phrasebook: localized(EN(), 'de', { ...doSets, 'do.aim': '{reps} (Ziel {target})' }) }).lines.DO, 'DO: 3 x 8-12 (Ziel 10), stop 1-2 reps before failure. Pause 2 min.');
    assert.equal(benchNote({ phrasebook: localized(EN(), 'de', { ...doSets, 'do.aim': '(Ziel {target})' }) }).lines.DO, 'DO: 3 x 8-12 (aim for 10), stop 1-2 reps before failure. Pause 2 min.');
  });

  // V8 (10.2) proves each loaded entry's worst case with the find-your-working-weight extra on DO and a target at the
  // bottom; a later run's note carries the aim on the same line instead, with the same PROGRESS line. So the aim must
  // never be longer than that extra at the same level, for every range up to the C18 cap of 30 and a two-digit target.
  test('the aim never lengthens DO more than the find-your-working-weight extra it stands in for, at level 0 and at level 3 (straight sets and a top set)', () => {
    for (let lo = 1; lo < 30; lo += 1) {
      for (let hi = lo + 1; hi <= 30; hi += 1) {
        for (const [rirMin, rirMax] of [[0, 1], [1, 2], [2, 3]]) {
          for (const R2 of [R, withBudget(1)]) {
            const next = { allSetsAt: hi, load: 6250, restartAt: lo };
            const aim = benchNote({ rx: aimRx(hi, { lo, hi, rirMin, rirMax, next }), R: R2 });
            const v8 = benchNote({ rx: aimRx(lo, { lo, hi, rirMin, rirMax, load: null, next }), instruction: { kind: 'find_working_weight', reps: Math.floor((lo + hi) / 2), rir: rirMax }, R: R2 });
            const label = `${lo}-${hi} RIR ${rirMin}-${rirMax} level ${aim.level}`;
            assert.match(aim.lines.DO, new RegExp(`\\(aim (for )?${hi}\\)`), label);
            assert.equal(aim.lines.PROGRESS, v8.lines.PROGRESS, label);
            assert.equal(aim.level, v8.level, label);
            assert.ok(aim.lines.DO.length < v8.lines.DO.length, `${label}: ${aim.lines.DO} against ${v8.lines.DO}`);
          }
        }
      }
    }
    const topSlot = makeSlot({ entry: BENCH_EXAMPLE, scheme: 'top_backoff', restSeconds: 180 });
    for (const R2 of [R, withBudget(1)]) {
      const top = (target, load, instruction = null) => render(topSlot, {
        entry: BENCH_EXAMPLE,
        rx: { ...straightRx({ sets: 5, lo: 3, hi: 5, load }), target, topSet: { repRange: [3, 5], target }, backoff: { sets: 4, repRange: [5, 6], load }, next: { allSetsAt: 5, load: 10250, restartAt: 3 } },
        swaps: EXAMPLE_SWAPS,
        instruction,
        R: R2,
      });
      const aim = top(5, 10000);
      const v8 = top(3, null, { kind: 'find_working_weight', reps: 4, rir: 2 });
      assert.match(aim.lines.DO, /^DO: 1 x 3-5 \(aim (for )?5\) top set/);
      assert.ok(aim.lines.DO.length < v8.lines.DO.length, `${aim.lines.DO} against ${v8.lines.DO}`);
    }
  });
});

// Review finding P3-05: a caution must never be contradicted by the setup or a cue of the same note. A caution names the
// parts of its entry's note that its advice replaces (`noteReplaces`: "setup", or a cue by its position from 1), and
// HOW leaves them out for as long as the caution is in the slot's caution set (DESIGN.md 10.1 HOW row). The toy entries
// mirror the persona's seated leg curl ("Shorter bend, smooth reps." against "Pause near full bend") and box squat ("Box
// at a pain-free height." against "Box at parallel, ..."); the lines are 10.1's HOW template filled by hand.
describe('renderExerciseNote: a caution replaces the setup or cue it contradicts (DESIGN.md 10.1, 10.6; review finding P3-05)', () => {
  const LEG_CURL = makeEntry({
    id: 'toy_seated_leg_curl',
    title: 'Seated Leg Curl (Machine)',
    equipmentClass: 'machine',
    role: 'accessory',
    setup: 'Knees at the pivot, pad at heels',
    cues: ['Curl the heels under', 'Pause near full bend', 'Lower slowly'],
    joints: { knee: 1, lower_back: 1 },
    cautions: [
      { id: 'shorter_bend', region: 'knee', noteText: 'Shorter bend, smooth reps.', noteReplaces: ['cue2'] },
      { id: 'brace_hips_down', region: 'lower_back', noteText: 'Brace the trunk, hips down.' },
    ],
  });
  const BOX_SQUAT = makeEntry({
    id: 'toy_box_squat',
    title: 'Box Squat (Barbell)',
    setup: 'Box at parallel, bar on upper back',
    cues: ['Sit back to the box', 'Touch lightly, stay tight', 'Drive up through heels'],
    joints: { knee: 1, lower_back: 2 },
    cautions: [
      { id: 'box_height_pain_free', region: 'knee', noteText: 'Box at a pain-free height.', noteReplaces: ['setup'] },
      { id: 'stay_braced_on_box', region: 'lower_back', noteText: 'Stay braced on the box.' },
    ],
  });
  const curlNote = (cautionIds, ctx = {}) => render(makeSlot({ entry: LEG_CURL, cautionIds }), { entry: LEG_CURL, rx: straightRx(), swaps: ['Lying Leg Curl (Machine)'], stressByRegion: { knee: 1, lower_back: 1 }, ...ctx });
  const squatNote = (cautionIds, ctx = {}) => render(makeSlot({ entry: BOX_SQUAT, cautionIds }), { entry: BOX_SQUAT, rx: straightRx(), swaps: ['Leg Press (Machine)'], stressByRegion: { knee: 1, lower_back: 2 }, ...ctx });
  const CURL_FULL = 'HOW: Knees at the pivot, pad at heels. Curl the heels under. Pause near full bend. Lower slowly.';
  const CURL_KNEE = 'HOW: Shorter bend, smooth reps. Knees at the pivot, pad at heels. Curl the heels under. Lower slowly.';

  test('the knee caution leaves out the cue it replaces: "HOW: Shorter bend, smooth reps. Knees at the pivot, pad at heels. Curl the heels under. Lower slowly."', () => {
    const result = curlNote(['shorter_bend']);
    assert.equal(result.lines.HOW, CURL_KNEE);
    assert.doesNotMatch(result.text, /full bend/);
  });

  test('without that caution every cue stays, also under another region\'s caution that replaces nothing', () => {
    assert.equal(curlNote([]).lines.HOW, CURL_FULL);
    assert.equal(curlNote(['brace_hips_down']).lines.HOW, 'HOW: Brace the trunk, hips down. Knees at the pivot, pad at heels. Curl the heels under. Pause near full bend. Lower slowly.');
  });

  test('a caution that replaces the setup: "HOW: Box at a pain-free height. Sit back to the box. Touch lightly, stay tight. Drive up through heels."', () => {
    assert.equal(squatNote(['box_height_pain_free']).lines.HOW, 'HOW: Box at a pain-free height. Sit back to the box. Touch lightly, stay tight. Drive up through heels.');
    assert.equal(squatNote(['box_height_pain_free', 'stay_braced_on_box']).lines.HOW, 'HOW: Box at a pain-free height. Stay braced on the box. Sit back to the box. Touch lightly, stay tight. Drive up through heels.');
    assert.equal(squatNote(['stay_braced_on_box']).lines.HOW, 'HOW: Stay braced on the box. Box at parallel, bar on upper back. Sit back to the box. Touch lightly, stay tight. Drive up through heels.');
  });

  test('level 3 keeps one caution, and the part a caution left off the line replaces stays out: the caution still applies to the lifter', () => {
    const result = curlNote(['shorter_bend', 'brace_hips_down'], { stressByRegion: { knee: 1, lower_back: 2 }, R: withBudget(1) });
    assert.equal(result.level, 3);
    assert.equal(result.lines.HOW, 'HOW: Brace the trunk, hips down. Knees at the pivot, pad at heels. Curl the heels under. Lower slowly.');
    const squat = squatNote(['box_height_pain_free', 'stay_braced_on_box'], { R: withBudget(1) });
    assert.equal(squat.level, 3);
    assert.equal(squat.lines.HOW, 'HOW: Stay braced on the box. Sit back to the box. Touch lightly, stay tight.');
  });

  test('level 1 keeps the first two cues left, in their order; a replaced cue is never put back, even below two (V8 keeps an entry from that, R-08-011)', () => {
    const atLevel1 = curlNote(['shorter_bend'], { R: withBudget(CURL_KNEE.length + 160) });
    assert.ok(atLevel1.level <= 1, `level ${atLevel1.level}`);
    assert.equal(atLevel1.lines.HOW, CURL_KNEE, 'the first two cues left are cue 1 and cue 3');
    const both = makeEntry({ ...LEG_CURL, id: LEG_CURL.id, title: 'Seated Leg Curl (Machine)', setup: LEG_CURL.note.setup, cues: LEG_CURL.note.cues, joints: { knee: 1, lower_back: 1 }, cautions: [
      { id: 'shorter_bend', region: 'knee', noteText: 'Shorter bend, smooth reps.', noteReplaces: ['cue2'] },
      { id: 'brace_hips_down', region: 'lower_back', noteText: 'Brace the trunk, hips down.', noteReplaces: ['cue1'] },
    ] });
    const result = render(makeSlot({ entry: both, cautionIds: ['shorter_bend', 'brace_hips_down'] }), { entry: both, rx: straightRx(), swaps: ['Lying Leg Curl (Machine)'] });
    assert.equal(result.lines.HOW, 'HOW: Shorter bend, smooth reps. Brace the trunk, hips down. Knees at the pivot, pad at heels. Lower slowly.');
  });

  test('a carried HOW that holds the replaced cue (rendered before the database release that added the replacement, caution set unchanged) is rendered again, also when the user owns it', () => {
    const stored = 'HOW: Shorter bend, smooth reps. Knees at the pivot, pad at heels. Curl the heels under. Pause near full bend. Lower slowly.';
    for (const userOwned of [[], ['HOW']]) {
      const result = curlNote(['shorter_bend'], { carried: { HOW: stored, SWAP: 'SWAP: Lying Leg Curl (Machine)' }, userOwned });
      assert.equal(result.lines.HOW, CURL_KNEE, JSON.stringify(userOwned));
      assert.deepEqual(result.renderedAgain, ['HOW'], JSON.stringify(userOwned));
      assert.ok(result.text.includes(CURL_KNEE), 'the rendered-again HOW is counted');
    }
  });

  test('a carried HOW without a replaced part stays, and so does one that holds the cue while no caution of the slot replaces it', () => {
    const kept = curlNote(['shorter_bend'], { carried: { HOW: CURL_KNEE } });
    assert.equal(kept.lines.HOW, CURL_KNEE);
    assert.deepEqual(kept.renderedAgain, []);
    const older = 'HOW: Brace the trunk, hips down. Knees at the pivot, pad at heels. Pause near full bend. Curl the heels under. Lower slowly.';
    const other = curlNote(['brace_hips_down'], { carried: { HOW: older } });
    assert.equal(other.lines.HOW, older);
    assert.deepEqual(other.renderedAgain, []);
  });

  test('a carried line equal to this run\'s render stays although a kept cue ends with the replaced cue\'s text', () => {
    const entry = makeEntry({
      id: 'toy_curl_pause',
      title: 'Leg Curl (Machine)',
      equipmentClass: 'machine',
      role: 'accessory',
      setup: 'Knees at the pivot',
      cues: ['Up fast, Pause', 'Pause', 'Lower slowly'],
      joints: { knee: 1 },
      cautions: [{ id: 'shorter_bend', region: 'knee', noteText: 'Shorter bend, smooth reps.', noteReplaces: ['cue2'] }],
    });
    const ctx = { entry, rx: straightRx(), swaps: ['Lying Leg Curl (Machine)'] };
    const slot = makeSlot({ entry, cautionIds: ['shorter_bend'] });
    const fresh = render(slot, ctx).lines.HOW;
    assert.equal(fresh, 'HOW: Shorter bend, smooth reps. Knees at the pivot. Up fast, Pause. Lower slowly.');
    assert.deepEqual(render(slot, { ...ctx, carried: { HOW: fresh } }).renderedAgain, []);
  });

  test('a carried German HOW that holds the translated replaced cue is rendered again in the plan\'s language', () => {
    const phrasebook = localized(EN(), 'de', {
      'caution.toy_seated_leg_curl.shorter_bend': 'Kürzer beugen, ruhig.',
      'entry.toy_seated_leg_curl.setup': 'Knie am Drehpunkt, Polster an den Fersen',
      'entry.toy_seated_leg_curl.cue.1': 'Fersen nach unten ziehen',
      'entry.toy_seated_leg_curl.cue.2': 'Nahe der vollen Beugung halten',
      'entry.toy_seated_leg_curl.cue.3': 'Langsam ablassen',
    });
    const stored = 'HOW: Kürzer beugen, ruhig. Knie am Drehpunkt, Polster an den Fersen. Fersen nach unten ziehen. Nahe der vollen Beugung halten. Langsam ablassen.';
    const result = curlNote(['shorter_bend'], { phrasebook, carried: { HOW: stored } });
    assert.deepEqual(result.renderedAgain, ['HOW']);
    assert.equal(result.lines.HOW, 'HOW: Kürzer beugen, ruhig. Knie am Drehpunkt, Polster an den Fersen. Fersen nach unten ziehen. Langsam ablassen.');
  });

  test('a replacement naming no part of the entry\'s note is refused, never rendered unchecked; a caution outside the slot\'s set is not read', () => {
    for (const noteReplaces of [['cue4'], ['cue0'], ['foot'], ['Cue2'], [2], 'cue2']) {
      const entry = makeEntry({ ...LEG_CURL, id: LEG_CURL.id, title: 'Seated Leg Curl (Machine)', setup: LEG_CURL.note.setup, cues: LEG_CURL.note.cues, joints: { knee: 1 }, cautions: [{ id: 'shorter_bend', region: 'knee', noteText: 'Shorter bend, smooth reps.', noteReplaces }] });
      const ctx = { entry, rx: straightRx(), swaps: ['Lying Leg Curl (Machine)'] };
      assert.throws(() => render(makeSlot({ entry, cautionIds: ['shorter_bend'] }), ctx), RangeError, JSON.stringify(noteReplaces));
      assert.equal(render(makeSlot({ entry, cautionIds: [] }), ctx).lines.HOW, CURL_FULL, JSON.stringify(noteReplaces));
    }
  });
});

// Review finding P5R-07: a superset's first member rests 0 s (H-APP-8: the round rest comes after the last member), and
// "Rest 0 s." alone read as an error. Its DO line says where the 0 s goes; from level 2, with the other short forms,
// the rest reads "0 s" alone, which is never longer than the rest V8's worst case renders for the entry (10.2).
describe('renderExerciseNote: a superset member\'s rest of 0 s (H-APP-8; DESIGN.md 10.1, 10.2; review finding P5R-07)', () => {
  const inPair = (slot, group = 0) => ({ ...slot, supersetGroup: group });
  const DO_PAIR = 'DO: 3 x 8-12, stop 1-2 reps before failure. Rest 0 s, go straight to the superset partner.';
  const benchPair = (ctx = {}, rest = 0) => render(inPair(makeSlot({ entry: BENCH_EXAMPLE, restSeconds: rest })), { entry: BENCH_EXAMPLE, rx: straightRx(), swaps: EXAMPLE_SWAPS, ...ctx });

  test('the first member: "DO: 3 x 8-12, stop 1-2 reps before failure. Rest 0 s, go straight to the superset partner."', () => {
    const result = benchPair();
    assert.equal(result.level, 0);
    assert.equal(result.lines.DO, DO_PAIR);
  });

  test('from level 2 the rest reads "0 s" alone, with the short effort: "DO: 3 x 8-12, 1-2 reps short. Rest 0 s."', () => {
    const result = benchPair({ R: withBudget(1) });
    assert.equal(result.level, 3);
    assert.equal(result.lines.DO, 'DO: 3 x 8-12, 1-2 reps short. Rest 0 s.');
  });

  test('the last member\'s round rest, and a rest of 0 s outside a superset, read as before', () => {
    assert.equal(benchPair({}, 90).lines.DO, 'DO: 3 x 8-12, stop 1-2 reps before failure. Rest 1 min 30 s.');
    assert.equal(render(makeSlot({ entry: BENCH_EXAMPLE, restSeconds: 0 }), { entry: BENCH_EXAMPLE, rx: straightRx(), swaps: EXAMPLE_SWAPS }).lines.DO, 'DO: 3 x 8-12, stop 1-2 reps before failure. Rest 0 s.');
  });

  test('a hold in a superset: "DO: 3 x 30 s. Rest 0 s, go straight to the superset partner."', () => {
    const slot = inPair({ ...plankSlot(), restSeconds: 0 }, 1);
    assert.equal(render(slot, { entry: PLANK, rx: plankRx(30), swaps: ['Dead Bug'] }).lines.DO, 'DO: 3 x 30 s. Rest 0 s, go straight to the superset partner.');
  });

  test('the phrase reads in the plan\'s language where the phrasebook translates rest.superset, in English where it does not', () => {
    const de = localized(EN(), 'de', { 'rest.superset': '0 s, direkt weiter zum Supersatz-Partner' });
    assert.equal(benchPair({ phrasebook: de }).lines.DO, 'DO: 3 x 8-12, stop 1-2 reps before failure. Rest 0 s, direkt weiter zum Supersatz-Partner.');
    assert.equal(benchPair({ phrasebook: localized(EN(), 'de', {}) }).lines.DO, DO_PAIR);
  });

  test('at level 3 a superset member\'s note is never longer than the same note at the entry\'s default rest outside a superset (V8\'s worst case renders that one)', () => {
    for (const restSeconds of [45, 60, 90, 120, 180]) {
      const paired = benchPair({ R: withBudget(1) });
      const straight = render(makeSlot({ entry: BENCH_EXAMPLE, restSeconds }), { entry: BENCH_EXAMPLE, rx: straightRx(), swaps: EXAMPLE_SWAPS, R: withBudget(1) });
      assert.ok(paired.length <= straight.length, `rest ${restSeconds}: ${paired.length} <= ${straight.length}`);
    }
  });
});

// Review findings P4-07 and P3-11: at a ceiling (no heavier load, no assistance left to take away, the rep cap of an
// exercise without a weight, a hold's cap) PROGRESS_BEYOND looks for a next step that may not exist ([PRO 2.2, 2.12]),
// so the line states the ceiling, says to stay there, and names no option the planner may not have. Lines are
// data/notes/en.json's change.heaviest, change.leastAssistance and change.ceiling (and their short forms) filled by hand.
describe('renderExerciseNote: at a ceiling PROGRESS states it and names no option the planner may not have (DESIGN.md 10.1; [PRO 2.2, 2.12]; review findings P4-07, P3-11)', () => {
  const press = makeEntry({
    id: 'toy_incline_press_dumbbell',
    title: 'Incline Bench Press (Dumbbell)',
    equipmentClass: 'dumbbell',
    implementsCount: 2,
    role: 'accessory',
    setup: 'Bench at 30 degrees, blades back',
    cues: ['Lower toward the upper chest', 'Press up and together'],
  });
  const DB_LB = { kind: 'list', unit: 'lb', loads: [500, 1000, 1500, 2000, 2500, 3000, 3500, 4000, 4500, 5000] };
  const HEAVIEST = 'PROGRESS: all sets at 15 -> heaviest weight, so stay there; recalculate-plan looks for a next step.';
  const HEAVIEST_SHORT = 'PROGRESS: all sets at 15 -> heaviest weight, stay there.';
  const pressNote = (ctx = {}) => render(makeSlot({ entry: press, restSeconds: 60 }), { entry: press, unit: 'lb', rx: { ...straightRx({ lo: 8, hi: 15, load: 5000, grid: DB_LB, next: null }), target: 12 }, swaps: ['Chest Press (Machine)'], ...ctx });

  test('a 50 lb press on a 5-50 lb set: "PROGRESS: all sets at 15 -> heaviest weight, so stay there; recalculate-plan looks for a next step."', () => {
    const result = pressNote();
    assert.equal(result.level, 0);
    assert.equal(result.lines.PROGRESS, HEAVIEST);
    assert.doesNotMatch(result.text, /harder variation|ask for/);
  });

  test('the short form comes from level 2: "PROGRESS: all sets at 15 -> heaviest weight, stay there."', () => {
    assert.equal(pressNote({ R: withBudget(1) }).lines.PROGRESS, HEAVIEST_SHORT);
  });

  test('assisted work with no assistance left to take away: "least assistance, so stay there; recalculate-plan looks for a next step."', () => {
    const rx = straightRx({ lo: 6, hi: 10, load: 0, grid: ASSIST_KG, next: null });
    const slot = makeSlot({ entry: ASSISTED_PULL_UP, templateType: 'bodyweight_assisted' });
    const ctx = { entry: ASSISTED_PULL_UP, rx, swaps: ['Lat Pulldown (Cable)'] };
    assert.equal(render(slot, ctx).lines.PROGRESS, 'PROGRESS: all sets at 10 -> least assistance, so stay there; recalculate-plan looks for a next step.');
    assert.equal(render(slot, { ...ctx, R: withBudget(1) }).lines.PROGRESS, 'PROGRESS: all sets at 10 -> least assistance, stay there.');
  });

  test('a top set and a linear track at the heaviest load state the ceiling in their own templates', () => {
    const topRx = { ...straightRx({ sets: 5, lo: 3, hi: 5, load: 10000, next: null }), topSet: { repRange: [3, 5], target: 3 }, backoff: { sets: 4, repRange: [5, 6], load: 9000 } };
    const top = render(makeSlot({ entry: BENCH_EXAMPLE, scheme: 'top_backoff', restSeconds: 180 }), { entry: BENCH_EXAMPLE, rx: topRx, swaps: EXAMPLE_SWAPS });
    assert.equal(top.lines.PROGRESS, 'PROGRESS: top set at 5 with 1+ left -> heaviest weight, so stay there; recalculate-plan looks for a next step.');
    const linearRx = { ...straightRx({ lo: 5, hi: 5, load: 10000, next: null }), target: 5 };
    const linear = render(makeSlot({ entry: BENCH_EXAMPLE, scheme: 'linear', restSeconds: 180 }), { entry: BENCH_EXAMPLE, rx: linearRx, swaps: EXAMPLE_SWAPS });
    assert.equal(linear.lines.PROGRESS, 'PROGRESS: all sets at 5 -> heaviest weight, so stay there; recalculate-plan looks for a next step.');
  });

  test('a carry with no heavier load: below its cap it adds distance, at its cap it stays there', () => {
    const carry = carryEntry({ id: 'toy_trap_bar_carry', title: 'Trap Bar Carry', distanceCapM: 60 });
    const progress = (distanceM) => render(carrySlot(carry), { entry: carry, rx: carryRx({ distanceM, nextLoad: null, base: { sets: 3, distanceM: 40 } }), swaps: ['Suitcase Carry'] }).lines.PROGRESS;
    assert.equal(progress(40), 'PROGRESS: all sets done -> add 5 m; at 60 m -> heaviest weight, so stay there; recalculate-plan looks for a next step.');
    assert.equal(progress(60), 'PROGRESS: all sets done -> heaviest weight, so stay there; recalculate-plan looks for a next step.');
  });

  test('without a weight (reps_only, a hold at its cap) the line says only to stay there; its short form "stay there"', () => {
    assert.equal(render(pushUpSlot(), { entry: PUSH_UP, rx: pushUpRx(), swaps: ['Incline Push Up'], R: withBudget(1) }).lines.PROGRESS, 'PROGRESS: all sets at 12 -> stay there.');
    assert.equal(render(plankSlot(), { entry: PLANK, rx: plankRx(90), swaps: ['Dead Bug'], R: withBudget(1) }).lines.PROGRESS, 'PROGRESS: all sets at 90 s -> stay there.');
  });

  test('"heaviest weight" only with a load in force: an empty load whose next step has no load says only to stay there', () => {
    const rx = straightRx({ lo: 8, hi: 12, load: null, grid: null, next: { allSetsAt: 12, load: null, restartAt: 8 } });
    const result = render(makeSlot({ entry: BENCH_EXAMPLE }), { entry: BENCH_EXAMPLE, rx, swaps: EXAMPLE_SWAPS });
    assert.equal(result.lines.PROGRESS, 'PROGRESS: all sets at 12 -> stay there; recalculate-plan looks for a next step.');
  });

  test('the week-one calibration at the heaviest load keeps its own line ("keep it, add reps")', () => {
    const calibrate = { kind: 'calibrate', upIfRepsAbove: 15, downIfRepsBelow: 8, rir: 2, step: 5, unit: 'lb' };
    assert.equal(pressNote({ instruction: calibrate }).lines.PROGRESS, 'PROGRESS: week 1 = calibration: set 1 over 15 -> keep it, add reps; under 8 -> drop 5 lb per dumbbell.');
  });

  // V8 (10.2) proves each entry's worst case with the find-your-working-weight extra on DO and the step line; a note at
  // the ceiling carries a target (the aim) on DO and the ceiling line instead. At level 3 it is never longer.
  test('at level 3 a note at the ceiling is never longer than V8\'s find-your-working-weight note of the same entry (straight sets in kg and lb, assistance, a top set)', () => {
    const DB_KG = { kind: 'list', unit: 'kg', loads: [250, 500, 750, 1000, 1250] };
    const cases = [
      // `v8Next`: the next load of V8's variant, one grid step from its starting load (6a V8, `stepChoices`).
      { entry: press, unit: 'kg', grid: DB_KG, load: 1250, v8Next: 1250, lo: 8, hi: 15 },
      { entry: press, unit: 'lb', grid: DB_LB, load: 5000, v8Next: 5000, lo: 8, hi: 15 },
      { entry: press, unit: 'lb', grid: DB_LB, load: 5000, v8Next: 5000, lo: 5, hi: 8 },
      { entry: ASSISTED_PULL_UP, unit: 'kg', grid: ASSIST_KG, load: 0, v8Next: 0, lo: 6, hi: 10, templateType: 'bodyweight_assisted' },
    ];
    for (const c of cases) {
      const slot = makeSlot({ entry: c.entry, templateType: c.templateType });
      const ctx = { entry: c.entry, unit: c.unit, swaps: ['Chest Press (Machine)'], R: withBudget(1) };
      const ceiling = render(slot, { ...ctx, rx: { ...straightRx({ lo: c.lo, hi: c.hi, load: c.load, grid: c.grid, next: null }), target: c.hi } });
      const v8 = render(slot, { ...ctx, rx: straightRx({ lo: c.lo, hi: c.hi, load: null, grid: c.grid, next: { allSetsAt: c.hi, load: c.v8Next, restartAt: c.lo } }), instruction: { kind: 'find_working_weight', reps: Math.floor((c.lo + c.hi) / 2), rir: 2 } });
      assert.match(v8.lines.PROGRESS, /-> (\+|add |use )/, `${c.entry.id}: V8's line names a step`);
      const label = `${c.entry.id} ${c.unit} ${c.lo}-${c.hi}`;
      assert.equal(ceiling.level, 3, label);
      assert.match(ceiling.lines.PROGRESS, /stay there\.$/, label);
      assert.ok(ceiling.length <= v8.length, `${label}: ceiling ${ceiling.length} <= V8's ${v8.length}`);
    }
    const topSlot = makeSlot({ entry: BENCH_EXAMPLE, scheme: 'top_backoff', restSeconds: 180 });
    const top = (target, load, next, instruction = null) => render(topSlot, {
      entry: BENCH_EXAMPLE,
      rx: { ...straightRx({ sets: 5, lo: 3, hi: 5, load, next }), target, topSet: { repRange: [3, 5], target }, backoff: { sets: 4, repRange: [5, 6], load } },
      swaps: EXAMPLE_SWAPS,
      instruction,
      R: withBudget(1),
    });
    const ceiling = top(5, 10000, null);
    const v8 = top(3, null, { allSetsAt: 5, load: 10250, restartAt: 3 }, { kind: 'find_working_weight', reps: 4, rir: 2 });
    assert.ok(ceiling.length <= v8.length, `top set: ceiling ${ceiling.length} <= V8's ${v8.length}`);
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
    expectNote(result, { lines: { DO: DO_A_LIGHTER_SHORT, HOW: HOW_OLD, PROGRESS: PROGRESS_PAUSED, SWAP: SWAP_72 }, level: 2 });
    assert.equal(result.length, 390);
  });

  test('a note of 396 is 415 with the lighter DO and still 401 with the short form: HOW is rendered again at the lowest level that fits (level 1, 391)', () => {
    const plain = render(benchSlot(), benchCtx({ carried: { HOW: HOW_L0, SWAP: SWAP_83 } }));
    assert.equal(plain.length, 396);
    assert.equal(plain.level, 0);

    const result = render(benchSlot(), benchCtx({ rx: withOverlay(straightRx()), carried: { HOW: HOW_L0, SWAP: SWAP_83 } }));
    expectNote(result, { lines: { DO: DO_A_LIGHTER, HOW: HOW_L1, PROGRESS: PROGRESS_PAUSED, SWAP: SWAP_83 }, level: 1, renderedAgain: ['HOW'] });
    assert.equal(result.length, 391);
  });

  test('the same 396-character note whose HOW the user rewrote (userOwned HOW) fits at level 0 with that HOW neither counted nor rendered again (212)', () => {
    const result = render(benchSlot(), benchCtx({ rx: withOverlay(straightRx()), carried: { HOW: HOW_L0, SWAP: SWAP_83 }, userOwned: ['HOW'] }));
    expectNote(result, { lines: { DO: DO_A_LIGHTER, HOW: HOW_L0, PROGRESS: PROGRESS_PAUSED, SWAP: SWAP_83 }, level: 0, userOwned: ['HOW'] });
    assert.equal(result.length, 212);
  });

  test('a SWAP line the user deleted (userOwned SWAP) is not counted either (331)', () => {
    const result = render(benchSlot(), benchCtx({ rx: withOverlay(straightRx()), carried: { HOW: HOW_L0, SWAP: SWAP_83 }, userOwned: ['SWAP'] }));
    expectNote(result, { lines: { DO: DO_A_LIGHTER, HOW: HOW_L0, PROGRESS: PROGRESS_PAUSED, SWAP: SWAP_83 }, level: 0, userOwned: ['SWAP'] });
    assert.equal(result.length, 331);
  });

  test(`the STOP line moved onto a level-0 note of 350 (budget ${STOP_BUDGET}): 437 as carried and 423 with the short form, HOW unchanged`, () => {
    const rules = withBudget(STOP_BUDGET);
    const without = render(benchSlot(), benchCtx({ carried: { HOW: HOW_OLD, SWAP: SWAP_37 }, R: rules }));
    expectNote(without, { lines: { DO: DO_A, HOW: HOW_OLD, PROGRESS: PROGRESS_A, SWAP: SWAP_37 }, level: 0 });
    assert.equal(without.length, 350);

    const withStop = render(benchSlot(), benchCtx({ carried: { HOW: HOW_OLD, SWAP: SWAP_37 }, safetyLine: true, R: rules }));
    expectNote(withStop, { lines: { DO: DO_A_SHORT, HOW: HOW_OLD, PROGRESS: PROGRESS_A, SWAP: SWAP_37, STOP }, level: 2 });
    assert.equal(withStop.length, 423);
  });

  test(`with the lighter DO and the STOP line, a carried HOW that leaves no room is rendered again down to level 3, SWAP kept (426, budget ${STOP_BUDGET})`, () => {
    const result = render(benchSlot(), benchCtx({ rx: withOverlay(straightRx()), carried: { HOW: HOW_L0, SWAP: SWAP_83 }, safetyLine: true, R: withBudget(STOP_BUDGET) }));
    expectNote(result, { lines: { DO: DO_A_LIGHTER_SHORT, HOW: HOW_L3, PROGRESS: PROGRESS_PAUSED, SWAP: SWAP_83, STOP }, level: 3, renderedAgain: ['HOW'] });
    assert.equal(result.length, 426);
  });

  test(`a counted carried-over SWAP is rendered again only when level 3 is still over budget with it (435 -> 395, budget ${STOP_BUDGET})`, () => {
    const result = render(benchSlot(), benchCtx({ rx: withOverlay(straightRx()), carried: { HOW: HOW_L0, SWAP: SWAP_92 }, safetyLine: true, R: withBudget(STOP_BUDGET) }));
    expectNote(result, { lines: { DO: DO_A_LIGHTER_SHORT, HOW: HOW_L3, PROGRESS: PROGRESS_PAUSED, SWAP: SWAP_52, STOP }, level: 3, renderedAgain: ['HOW', 'SWAP'] });
    assert.equal(result.length, 395);
  });

  test(`a SWAP the user owns is never rendered again by the budget: the carried HOW then fits at level 0 (418, budget ${STOP_BUDGET})`, () => {
    const result = render(benchSlot(), benchCtx({ rx: withOverlay(straightRx()), carried: { HOW: HOW_L0, SWAP: SWAP_92 }, safetyLine: true, userOwned: ['SWAP'], R: withBudget(STOP_BUDGET) }));
    expectNote(result, { lines: { DO: DO_A_LIGHTER, HOW: HOW_L0, PROGRESS: PROGRESS_PAUSED, SWAP: SWAP_92, STOP }, level: 0, userOwned: ['SWAP'] });
    assert.equal(result.length, 418);
  });

  test(`a HOW the user owns is never rendered again by the budget, even when the counted SWAP must be (budget ${230 + STOP_GROWTH})`, () => {
    const result = render(benchSlot(), benchCtx({
      rx: withOverlay(straightRx()),
      carried: { HOW: HOW_L0, SWAP: SWAP_92 },
      safetyLine: true,
      userOwned: ['HOW'],
      R: withBudget(230 + STOP_GROWTH),
    }));
    assert.equal(result.lines.HOW, HOW_L0, 'the user\'s HOW stays in lines, unrendered');
    assert.equal(result.lines.SWAP, SWAP_52);
    assert.deepEqual([...result.renderedAgain].sort(), ['SWAP']);
    assert.equal(result.text, [DO_A_LIGHTER_SHORT, PROGRESS_PAUSED, SWAP_52, STOP].join('\n'));
    assert.equal(result.length, 254);
    assert.equal(result.overBudget, false);
  });
});

describe('renderExerciseNote: the STOP line outside the budget (stopOutsideBudget, placeStopLine mode overBudget; DESIGN.md 4.18, 10.1 second step, 10.6)', () => {
  test('a fresh note that cannot carry STOP within 300 (376 at best): at level 3 with STOP written but neither in text nor in length (289), not overBudget', () => {
    const rules = withBudget(300);
    const counted = render(benchSlot(), benchCtx({ safetyLine: true, R: rules }));
    expectNote(counted, { lines: { DO: DO_A_SHORT, HOW: HOW_L3, PROGRESS: PROGRESS_A, SWAP: SWAP_52, STOP }, level: 3, overBudget: true });
    assert.equal(counted.length, 376);

    const outside = render(benchSlot(), benchCtx({ safetyLine: true, stopOutsideBudget: true, R: rules }));
    expectNote(outside, { lines: { DO: DO_A_SHORT, HOW: HOW_L3, PROGRESS: PROGRESS_A, SWAP: SWAP_52, STOP }, level: 3, stopOutside: true });
    assert.equal(outside.length, 289);
  });

  test('a counted carried-over HOW stays while the note without STOP fits: budget 330, 320 at level 3 with HOW and SWAP as carried (with STOP counted it is over even with both rendered again, 376)', () => {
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
    assert.equal(render(benchSlot(), benchCtx(ctx)).overBudget, true, 'with STOP counted: 426, then 395 with SWAP rendered again');

    const result = render(benchSlot(), benchCtx({ ...ctx, stopOutsideBudget: true }));
    expectNote(result, { lines: { DO: DO_A_LIGHTER_SHORT, HOW: HOW_L3, PROGRESS: PROGRESS_PAUSED, SWAP: SWAP_83, STOP }, level: 3, renderedAgain: ['HOW'], stopOutside: true });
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

  test('a stop.line with "**", a do.sets template with "#" and a DO label with "@" each read in English: the 10.1 example with STOP (341 characters)', () => {
    const cases = [
      ['stop.line', '**Schmerz** -> stoppen und tauschen.'],
      ['do.sets', '{sets} x {reps}{perSide} (#Wdh.), {effort}. Pause {rest}.'],
      ['label.DO', 'TU@:'],
    ];
    for (const [key, translation] of cases) {
      const result = exampleWith(key, translation);
      expectNote(result, { lines: { ...EXAMPLE_LINES, STOP }, level: 0 });
      assert.equal(result.length, 341, key);
      for (const banned of ['@', '**', '__', '#', '`']) assert.ok(!result.text.includes(banned), `${key}: the note contains ${banned}`);
    }
  });

  test('the same keys with translations the rules accept are used: the German STOP text, "Pause 2 min." and the label "TUN:"', () => {
    const cases = [
      ['stop.line', 'stechender, zunehmender oder anhaltender Schmerz -> stoppen; nimm die sanftere Alternative oder lass sie heute aus.', 'STOP', 'STOP: stechender, zunehmender oder anhaltender Schmerz -> stoppen; nimm die sanftere Alternative oder lass sie heute aus.'],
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

// `withLength` stands for a render with the line compacted deeper than the one without it (10.2).
function rendered(length, budget = 400, withLength = length + 1 + STOP.length) {
  const without = { lines: {}, text: 'x'.repeat(length), length, level: 0, overBudget: length > budget, renderedAgain: [] };
  const withStop = { lines: { STOP }, text: 'x'.repeat(withLength), length: withLength, level: 0, overBudget: withLength > budget, renderedAgain: [] };
  return { without, with: withStop };
}

// The 10.1 example with its PROGRESS line grown by 60 characters (314 at level 0) and the 86-character STOP line: 401
// at level 0, 387 at level 2 with DO's short form, which fits the 400-character budget.
const EXAMPLE_GROWN_WITH_STOP = 314 - 14 + 1 + STOP.length;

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

  test('a note of exactly the budget with STOP fits (313 + 87 = 400)', () => {
    const s = stopSession([gen('A0'), gen('A1')]);
    assert.deepEqual(placeStopLine(s, new Map([['A0', rendered(313)], ['A1', rendered(10)]])), { slot: 'A0', mode: 'fits' });
    assert.deepEqual(placeStopLine(s, new Map([['A0', rendered(314)], ['A1', rendered(10)]])), { slot: 'A1', mode: 'fits' });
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

  test('the budget comes from the rules: at 300 a note of 250 no longer fits with STOP (337)', () => {
    const s = stopSession([gen('A0'), gen('A1')]);
    const map = new Map([
      ['A0', rendered(250, 300)],
      ['A1', rendered(200, 300)],
    ]);
    assert.deepEqual(placeStopLine(s, map, withBudget(300)), { slot: 'A1', mode: 'fits' });
  });

  test(`the 350-character note measured as written (carried HOW) takes the STOP line after a too-long first note (budget ${STOP_BUDGET})`, () => {
    const rules = withBudget(STOP_BUDGET);
    const first = gen('A0');
    const second = benchSlot({ key: 'A1' });
    const ctx = benchCtx({ carried: { HOW: HOW_OLD, SWAP: SWAP_37 }, R: rules });
    const map = new Map([
      ['A0', rendered(390, STOP_BUDGET)],
      ['A1', { without: render(second, ctx), with: render(second, { ...ctx, safetyLine: true }) }],
    ]);
    assert.deepEqual(placeStopLine(stopSession([first, second]), map, rules), { slot: 'A1', mode: 'fits' });
    assert.equal(map.get('A1').with.lines.HOW, HOW_OLD, 'HOW unchanged');
    assert.equal(map.get('A1').with.length, 423);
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
      ['A0', rendered(314, 400, EXAMPLE_GROWN_WITH_STOP)],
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
    const withCopy = [example, STOP, userText(9608)].join('\n');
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
    assert.deepEqual(written.get('A1'), { capped: true, hasStop: false, withStop: 10097 });
    assert.deepEqual(written.get('A2'), { capped: false, hasStop: false, withStop: 10077 });

    const s = stopSession([gen('A0'), gen('A1'), user('A2')]);
    const map = new Map([
      ['A0', rendered(314, 400, EXAMPLE_GROWN_WITH_STOP)],
      ['A1', rendered(314, 400, EXAMPLE_GROWN_WITH_STOP)],
    ]);
    assert.deepEqual(placeStopLine(s, map, R, written), { slot: 'A0', mode: 'fits' });

    written.set('A0', noteWritten({ ...base, last: { ...EXAMPLE_LINES }, current: withoutCopy, next }));
    assert.equal(placeStopLine(s, map, R, written), null);
  });

  test('a capped note without our copy is passed over although its render with the line, compacted deeper, brings withStop within the cap: renders at levels 0 (396) and 3 (386), a 9,970-character note merges to 10,001 without the line and 9,991 with it (S4-12-RR-01)', () => {
    const instruction = { kind: 'calibrate', upIfRepsAbove: 12, downIfRepsBelow: 8, rir: 2, step: 2.5, unit: 'kg' };
    const slot = benchSlot();
    const without = render(slot, benchCtx({ instruction }));
    const withLine = render(slot, benchCtx({ instruction, safetyLine: true }));
    assert.equal(without.level, 0);
    assert.equal(without.length, 396);
    assert.equal(withLine.level, 3, 'with STOP: 483 at level 0, 459 at level 1 and 337 + 87 = 424 at level 2 pass the budget; HOW 178 -> 140 at level 3 fits');
    assert.equal(withLine.length, 386);
    const last = { DO: DO_A, HOW: HOW_L0, PROGRESS: PROGRESS_A, SWAP: SWAP_52 };
    const ours = [DO_A, HOW_L0, PROGRESS_A, SWAP_52].join('\n');
    assert.equal(ours.length, 365);
    const current = [ours, userText(9604)].join('\n');
    assert.equal(current.length, 9970);
    const measured = noteWritten({ last, current, next: { without: without.lines, with: withLine.lines }, stop: STOP, refreshable: ['DO', 'HOW', 'PROGRESS', 'SWAP'], safetyLabels: ['STOP'], answers: {} });
    // Without the line: PROGRESS 53 -> 84 gives 9,970 + 31. With it: DO 55 -> 41, HOW 202 -> 140, PROGRESS 53 -> 63 and
    // the 87 of "\n" + STOP give 9,970 - 14 - 62 + 10 + 87.
    assert.deepEqual(measured, { capped: true, hasStop: false, withStop: 9991 });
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

// DESIGN.md 8.5 and 10.3 (D-055, D-062, D-074; Stage 6 review findings p1 P1L-01 and P1F-04, p4 P4L-01 and P4F-02):
// without written ramp sets the warm-up line describes exactly the warm-up every session estimate counts, from the
// helper the estimates use (`layout.mjs` `describedWarmup`, which `describedRampSets` reads): the ramp sets per region
// at the plan's cap, before the lifts that take them in the session's own order. The line used to say "before the first
// upper-body and first lower-body lift" with 2 sets whatever the cap: a lateral raise before the chest press, or a
// bodyweight back extension before the leg press, was the lift the lifter ramped up on, and at a 30-minute cap the note
// asked for twice the ramp sets the estimate counted. Expected lines are data/notes/en.json's phrases filled by hand.
const FULL_BODY_CTX = { planName: 'Full Body 3x', noteVersion: 2, fullBodyPlan: true, warmupSets: false };

// D-093 (R-05-063; BRIEF §5 "a range of motion the user owns"): every routine note carries this line, after the warm-up
// line (and the breathing line, when there is one); 57 characters, 58 with its line break.
const RANGE_LINE = 'Range: full, but only as far as you control without pain.';

describe('renderRoutineNote (DESIGN.md 10.3)', () => {
  const FULL_BODY_LINES = [
    'Full Body 3x v2.',
    'Warm-up: 5 min easy, then 2 light ramp sets before Bench Press (Barbell).',
    RANGE_LINE,
    'Missed a day? Just do the next session.',
    'Pain: mild and steady is OK; sharp, rising or lingering means stop and swap.',
    'General guidance, not medical advice.',
  ];

  function routineSession(userRoutineLines = []) {
    return { key: 'A', title: 'A - Full Body', kind: 'FB', status: 'active', agreedCount: 1, userRoutineLines, slots: [makeSlot({ entry: BENCH_EXAMPLE })] };
  }

  // Review findings P5R-07 and Stage 6 P1L-01: the warm-up line names where the ramp sets go, the lifts the session
  // estimate times them before (here the bench press, the session's only lift, so no lower-body lift is named).
  // D-093 changed the note: the range line makes it six lines, 58 characters longer (245 before).
  test('"Full Body 3x" at version 2: six lines, 303 characters (10.1, 10.3; D-093)', () => {
    const result = renderRoutineNote(routineSession(), { planName: 'Full Body 3x', noteVersion: 2, fullBodyPlan: true, warmupSets: false });
    assert.deepEqual(result.lines, FULL_BODY_LINES);
    assert.equal(result.text, FULL_BODY_LINES.join('\n'));
    assert.equal(result.length, 303);
    assert.equal(result.overBudget, false);
  });

  test('a split with warm-up sets in the routine: the split\'s missed-day rule and the short warm-up line (286; 228 before D-093)', () => {
    const result = renderRoutineNote(routineSession(), { planName: 'Upper Lower 4x', noteVersion: 7, fullBodyPlan: false, warmupSets: true });
    const lines = [
      'Upper Lower 4x v7.',
      'Warm-up: 5 min easy; ramp sets are in the routine.',
      RANGE_LINE,
      'Missed a day? Do the next session in order.',
      'Pain: mild and steady is OK; sharp, rising or lingering means stop and swap.',
      'General guidance, not medical advice.',
    ];
    assert.deepEqual(result.lines, lines);
    assert.equal(result.text, lines.join('\n'));
    assert.equal(result.length, 286);
  });

  test('the version label is noteVersion and changes only the first line', () => {
    const v2 = renderRoutineNote(routineSession(), { planName: 'Full Body 3x', noteVersion: 2, fullBodyPlan: true, warmupSets: false });
    const v13 = renderRoutineNote(routineSession(), { planName: 'Full Body 3x', noteVersion: 13, fullBodyPlan: true, warmupSets: false });
    assert.equal(v13.lines[0], 'Full Body 3x v13.');
    assert.deepEqual(v13.lines.slice(1), v2.lines.slice(1));
    assert.equal(v13.length, 304);
  });

  test('the session\'s userRoutineLines follow the generated lines and are not counted', () => {
    const own = ['Gym closes at 9 on Fridays.', 'Bring the lifting belt.'];
    const result = renderRoutineNote(routineSession(own), { planName: 'Full Body 3x', noteVersion: 2, fullBodyPlan: true, warmupSets: false });
    assert.deepEqual(result.lines, FULL_BODY_LINES);
    assert.equal(result.text, [...FULL_BODY_LINES, ...own].join('\n'));
    assert.equal(result.length, 303);
  });

  test('the budget is notes.routineBudgetChars for the generated lines only', () => {
    const session = routineSession(['x'.repeat(2000)]);
    const ctx = { planName: 'Full Body 3x', noteVersion: 2, fullBodyPlan: true, warmupSets: false };
    assert.equal(renderRoutineNote(session, { ...ctx, R: makeRules({ 'notes.routineBudgetChars': 303 }) }).overBudget, false);
    assert.equal(renderRoutineNote(session, { ...ctx, R: makeRules({ 'notes.routineBudgetChars': 302 }) }).overBudget, true);
  });

  test('is deterministic and leaves the session unchanged', () => {
    const session = routineSession(['Own line.']);
    const before = structuredClone(session);
    const ctx = { planName: 'Full Body 3x', noteVersion: 2, fullBodyPlan: true, warmupSets: false };
    assert.deepEqual(renderRoutineNote(session, ctx), renderRoutineNote(session, ctx));
    assert.deepEqual(session, before);
  });

  test('a name with a character the current rules file forbids reads "Plan v3." (a name chosen before the rules were tuned), 295 characters; under the 6b defaults it keeps its name', () => {
    const ctx = { noteVersion: 3, fullBodyPlan: true, warmupSets: false };
    assert.equal(renderRoutineNote(routineSession(), { ...ctx, planName: 'Strength 100%' }).lines[0], 'Strength 100% v3.');
    const result = renderRoutineNote(routineSession(), { ...ctx, planName: 'Strength 100%', R: makeRules({ 'notes.forbiddenChars': ['@', '%'] }) });
    const lines = ['Plan v3.', ...FULL_BODY_LINES.slice(1)];
    assert.deepEqual(result.lines, lines);
    assert.equal(result.length, 295);
  });

  test('a name with a marker the current rules file forbids reads "Plan v3."; so does one with two underscores under the 6b defaults (a name chosen before the profile pattern refused them)', () => {
    const ctx = { noteVersion: 3, fullBodyPlan: true, warmupSets: false, planName: 'Push ~~ Pull' };
    assert.equal(renderRoutineNote(routineSession(), ctx).lines[0], 'Push ~~ Pull v3.');
    const tilde = makeRules({ 'notes.markupMarkers': ['**', '__', '#', '`', '~~'] });
    assert.equal(renderRoutineNote(routineSession(), { ...ctx, R: tilde }).lines[0], 'Plan v3.');
    assert.equal(renderRoutineNote(routineSession(), { ...ctx, planName: 'Push__Pull 4x' }).lines[0], 'Plan v3.');
  });

  test('the markers may come as the current profile and taxonomy: "Knee Strength" after a knee report reads "Plan v5."; with no report it keeps its name', () => {
    const ctx = { planName: 'Knee Strength', noteVersion: 5, fullBodyPlan: true, warmupSets: false, phrasebook: EN(), R, db: routineDb(), ix: indexTaxonomy(TAXONOMY()) };
    assert.equal(exported('renderRoutineNote')(routineSession(), { ...ctx, profile: KNEE_PROFILE, taxonomy: NEUTRAL_TAXONOMY }).lines[0], 'Plan v5.');
    assert.equal(exported('renderRoutineNote')(routineSession(), { ...ctx, profile: NEUTRAL_PROFILE, taxonomy: NEUTRAL_TAXONOMY }).lines[0], 'Knee Strength v5.');
  });

  test('a dropped routine phrase reads in English, the other translated phrases as given (C14 and the payload builder pass the same dropped set)', () => {
    const phrasebook = localized(EN(), 'de', {
      'routine.pain': 'Schmerz: leicht und gleichbleibend ist OK; stechend, zunehmend oder anhaltend heißt stoppen.',
      'routine.disclaimer': 'Allgemeine Hinweise, kein ärztlicher Rat.',
    }, { dropped: ['routine.pain'] });
    const result = renderRoutineNote(routineSession(), { planName: 'Full Body 3x', noteVersion: 2, fullBodyPlan: true, warmupSets: false, phrasebook });
    assert.deepEqual(result.lines, [...FULL_BODY_LINES.slice(0, 5), 'Allgemeine Hinweise, kein ärztlicher Rat.']);
  });

  test('with ramp sets written into the routine the line says so, and the database is not needed', () => {
    for (const capMin of [30, 60]) {
      const result = renderRoutineNote(routineSession(), { ...FULL_BODY_CTX, warmupSets: true, db: undefined, taxonomy: undefined, profile: { ...NEUTRAL_PROFILE, sessionCapMin: capMin } });
      assert.equal(result.lines[1], 'Warm-up: 5 min easy; ramp sets are in the routine.', `cap ${capMin}`);
    }
  });
});


describe('the warm-up line names the lifts the estimate times ramp sets before (DESIGN.md 8.5, 10.3; D-074; Stage 6 P1L-01, P1F-04, P4L-01)', () => {
  const sessionOf = (entries, slotOverrides = []) => ({
    key: 'C',
    title: 'C - Full Body',
    kind: 'FB',
    status: 'active',
    agreedCount: entries.length,
    userRoutineLines: [],
    slots: entries.map((entry, i) => makeSlot({ key: `C${i}`, entry, ...(slotOverrides[i] ?? {}) })),
  });
  const warmupLine = (entries, ctx = {}) => renderRoutineNote(sessionOf(entries), { ...FULL_BODY_CTX, profile: NEUTRAL_PROFILE, ...ctx }).lines[1];
  const capped = (sessionCapMin, acceptedDecisions = []) => ({ profile: { ...NEUTRAL_PROFILE, sessionCapMin, acceptedDecisions } });
  const TWO_PLACES = 'Warm-up: 5 min easy, then 2 light ramp sets before Single Leg Press (Machine) and before Chest Press (Machine).';
  // Session C of the p1 record (P1L-01): the lateral raise, an isolation lift, comes before the chest press.
  const SESSION_C = [LEG_PRESS, BACK_EXTENSION, LATERAL_RAISE, CHEST_PRESS, SEATED_ROW, CALF_RAISE];

  test('P1L-01: an upper-body isolation lift before the first upper compound takes no ramp: the line names the leg press and the chest press', () => {
    assert.equal(warmupLine(SESSION_C), TWO_PLACES);
    const result = renderRoutineNote(sessionOf(SESSION_C), { ...FULL_BODY_CTX, profile: NEUTRAL_PROFILE });
    assert.equal(result.length, 341, 'within notes.routineBudgetChars (600); 283 before the range line of D-093');
    assert.equal(result.overBudget, false);
  });

  test('P1F-04: a bodyweight hinge leading the session (an in-app reorder) takes no ramp; the first loaded lower compound after it does', () => {
    assert.equal(warmupLine([BACK_EXTENSION, REVERSE_CRUNCH, LEG_PRESS, LATERAL_RAISE, SEATED_ROW]),
      'Warm-up: 5 min easy, then 2 light ramp sets before Single Leg Press (Machine) and before Seated Row (Machine).');
    // An unloaded upper compound (a pull-up) leaves the region open too; an added-load compound takes the ramp.
    assert.equal(warmupLine([PULL_UP, GOBLET_SQUAT, DIP_LIFT]),
      'Warm-up: 5 min easy, then 2 light ramp sets before Goblet Squat and before Chest Dip (Weighted).');
  });

  test('P4L-01: at a session cap of 30 minutes or less the line states 1 ramp set per region, the number every estimate counts', () => {
    const ONE = 'Warm-up: 5 min easy, then 1 light ramp set before Single Leg Press (Machine) and before Chest Press (Machine).';
    assert.equal(warmupLine(SESSION_C, capped(30)), ONE);
    assert.equal(warmupLine(SESSION_C, capped(20)), ONE);
    assert.equal(warmupLine(SESSION_C, capped(31)), TWO_PLACES);
    assert.equal(warmupLine(SESSION_C, capped(60)), TWO_PLACES);
    // The plan's cap is an accepted plan-wide CAP_OVERRIDE, else sessionCapMin (D-078), as the estimates read it.
    assert.equal(warmupLine(SESSION_C, capped(30, [{ code: 'CAP_OVERRIDE', scope: {}, value: 40 }])), TWO_PLACES);
    assert.equal(warmupLine(SESSION_C, capped(60, [{ code: 'CAP_OVERRIDE', scope: {}, value: 30 }])), ONE);
    assert.equal(warmupLine(SESSION_C, capped(30, [{ code: 'CAP_OVERRIDE', scope: { session: 'C' }, value: 40 }])), ONE, 'only a plan-wide override is the plan\'s cap');
    // D-097: the phrase states time.generalWarmupSec (300 s, 5 min, in the test fixture) through {minutes}.
    assert.equal(ONE.replace('Single Leg Press (Machine) and before Chest Press (Machine)', '{lifts}').replace('5 min', '{minutes} min'), EN().phrases['routine.warmupOne']);
  });

  test('the line names exactly the lifts describedRampSets counts and states the number it counts, in every order of a session', () => {
    const lifts = [LEG_PRESS, BACK_EXTENSION, LATERAL_RAISE, CHEST_PRESS, PULL_UP];
    const orders = (rest) => (rest.length <= 1 ? [rest] : rest.flatMap((x, i) => orders([...rest.slice(0, i), ...rest.slice(i + 1)]).map((tail) => [x, ...tail])));
    let checked = 0;
    for (const order of orders(lifts)) {
      for (const sessionCapMin of [30, 45]) {
        const profile = { ...NEUTRAL_PROFILE, sessionCapMin, acceptedDecisions: [] };
        const counts = describedRampSets({ warmupSets: false, R, taxonomy: TAXONOMY(), profile }, order);
        const named = order.filter((_, i) => counts[i] > 0).map((e) => e.hevy.title);
        const n = Math.max(...counts);
        const expected = `Warm-up: 5 min easy, then ${n} light ramp set${n === 1 ? '' : 's'} before ${named.join(' and before ')}.`;
        assert.equal(warmupLine(order, { profile }), expected, order.map((e) => e.id).join(', '));
        checked += 1;
      }
    }
    assert.equal(checked, 240);
  });

  test('a session without a loaded compound asks for no ramp set: "Warm-up: 5 min easy."', () => {
    assert.equal(warmupLine([LATERAL_RAISE, PULL_UP, BACK_EXTENSION, REVERSE_CRUNCH, CALF_RAISE]), 'Warm-up: 5 min easy.');
    assert.equal(warmupLine([LATERAL_RAISE, PULL_UP], capped(30)), 'Warm-up: 5 min easy.');
    assert.equal(EN().phrases['routine.warmupEasy'], 'Warm-up: {minutes} min easy.', 'D-097: the 5 minutes are time.generalWarmupSec');
  });

  test('a session with loaded compounds of one region names that lift only', () => {
    assert.equal(warmupLine([LATERAL_RAISE, CHEST_PRESS, SEATED_ROW]), 'Warm-up: 5 min easy, then 2 light ramp sets before Chest Press (Machine).');
    assert.equal(warmupLine([CALF_RAISE, LEG_PRESS, GOBLET_SQUAT], capped(30)), 'Warm-up: 5 min easy, then 1 light ramp set before Single Leg Press (Machine).');
  });

  test('every slot counts in its Hevy order, the user\'s own exercise included; one outside the database is no compound', () => {
    const session = sessionOf([SEATED_ROW, CHEST_PRESS, LEG_PRESS], [{ managed: false, noteMode: 'user' }]);
    assert.equal(renderRoutineNote(session, { ...FULL_BODY_CTX, profile: NEUTRAL_PROFILE }).lines[1],
      'Warm-up: 5 min easy, then 2 light ramp sets before Seated Row (Machine) and before Single Leg Press (Machine).');
    const custom = sessionOf([CHEST_PRESS, LEG_PRESS]);
    custom.slots.unshift({ ...makeSlot({ key: 'C9' }), entryId: null, managed: false, noteMode: 'user' });
    assert.equal(renderRoutineNote(custom, { ...FULL_BODY_CTX, profile: NEUTRAL_PROFILE }).lines[1], TWO_PLACES.replace('Single Leg Press (Machine) and before Chest Press (Machine)', 'Chest Press (Machine) and before Single Leg Press (Machine)'));
  });

  test('a lift is named as the SWAP line names it: the live Hevy title after a rename, the phrasebook\'s name.<entryId> when it supplies one', () => {
    const resolution = { entries: { [CHEST_PRESS.id]: { titleDrift: { live: 'Chest Press Machine' } } } };
    assert.equal(warmupLine(SESSION_C, { resolution }), TWO_PLACES.replace('Chest Press (Machine).', 'Chest Press Machine.'));
    // D-097: the translation keeps {minutes}, as the English phrase does.
    const phrasebook = localized(EN(), 'de', {
      'routine.warmup': 'Aufwärmen: {minutes} Min locker, dann 2 leichte Steigerungssätze vor {lifts}.',
      'routine.warmupLifts': '{first} und vor {second}',
      [`name.${CHEST_PRESS.id}`]: 'Brustpresse (Maschine)',
    });
    assert.equal(warmupLine(SESSION_C, { phrasebook }), 'Aufwärmen: 5 Min locker, dann 2 leichte Steigerungssätze vor Single Leg Press (Machine) und vor Brustpresse (Maschine).');
  });

  test('a stored translation of the old line, without {lifts}, is not used: the line reads in English (10.4)', () => {
    const phrasebook = localized(EN(), 'de', {
      'routine.warmup': 'Aufwärmen: 5 Min locker, dann 2 leichte Steigerungssätze vor der ersten Übung für Ober- und Unterkörper.',
      'routine.warmupOne': 'Aufwärmen: 5 Min locker, dann 1 leichter Steigerungssatz vor der ersten Übung für Ober- und Unterkörper.',
    });
    assert.equal(warmupLine(SESSION_C, { phrasebook }), TWO_PLACES);
    assert.equal(warmupLine(SESSION_C, { phrasebook, ...capped(30) }), TWO_PLACES.replace('2 light ramp sets', '1 light ramp set'));
  });

  test('it fails closed without the database or the taxonomy (TypeError)', () => {
    assert.throws(() => warmupLine(SESSION_C, { db: undefined }), TypeError);
    assert.throws(() => warmupLine(SESSION_C, { db: { entries: 'none' } }), TypeError);
    assert.throws(() => warmupLine(SESSION_C, { taxonomy: undefined }), TypeError);
  });

  // R-06-003: a rules value changes the plan without a code change. warmup.ramp.default may hold any number of ramp
  // sets (rules.schema.json $defs.ramp: minItems 1, no maximum); the line states the number every estimate counts
  // (describedRampSets), through routine.warmupMany above 2. Expected lines: data/notes/en.json's templates filled by
  // hand.
  test('R-06-003: any ramp length the rules schema allows renders: 3, 4 and 6 sets state their number; the short cap\'s count still reads routine.warmupOne or routine.warmup', () => {
    const ramp = (n) => Array.from({ length: n }, (_, i) => [8 - i, 40 + 10 * i]);
    const rulesWith = (n, rampSets = 1) => makeRules({ 'warmup.ramp': { default: ramp(n), strengthMain: ramp(n + 1) }, 'warmup.shortCap': { maxCapMin: 30, rampSets } });
    const many = (n) => `Warm-up: 5 min easy, then ${n} light ramp sets before Single Leg Press (Machine) and before Chest Press (Machine).`;
    for (const n of [3, 4, 6]) {
      const R3 = rulesWith(n);
      assert.equal(warmupLine(SESSION_C, { R: R3 }), many(n), `${n} sets`);
      const counts = describedRampSets({ warmupSets: false, R: R3, taxonomy: TAXONOMY(), profile: NEUTRAL_PROFILE }, SESSION_C);
      assert.equal(Math.max(...counts), n, `the estimate counts the ${n} sets the line states`);
      assert.equal(warmupLine(SESSION_C, { R: R3, ...capped(30) }), TWO_PLACES.replace('2 light ramp sets', '1 light ramp set'), `${n} sets: one at a short cap`);
      assert.equal(warmupLine([LATERAL_RAISE], { R: R3 }), 'Warm-up: 5 min easy.', `${n} sets: no place, no number to state`);
    }
    assert.equal(warmupLine(SESSION_C, { R: rulesWith(3, 2), ...capped(30) }), TWO_PLACES, 'a short cap of 2 sets reads routine.warmup');
    assert.equal(warmupLine(SESSION_C, { R: rulesWith(5, 3), ...capped(25) }), many(3), 'a short cap of 3 sets states 3');
    assert.equal(many(3).replace('3', '{sets}').replace('Single Leg Press (Machine) and before Chest Press (Machine)', '{lifts}').replace('5 min', '{minutes} min'), EN().phrases['routine.warmupMany'], 'D-097: {minutes} is time.generalWarmupSec');
    const one = makeRules({ 'warmup.ramp': { default: ramp(1), strengthMain: ramp(2) }, 'warmup.shortCap': { maxCapMin: 30, rampSets: 1 } });
    assert.equal(warmupLine(SESSION_C, { R: one }), TWO_PLACES.replace('2 light ramp sets', '1 light ramp set'), 'a one-set ramp reads routine.warmupOne');
  });

  test('R-06-003: a stored translation of routine.warmupMany states the number in the plan\'s language; one that drops {sets} reads in English', () => {
    const R4 = makeRules({ 'warmup.ramp': { default: [[8, 40], [6, 55], [4, 70], [3, 80]], strengthMain: [[8, 40], [6, 55], [4, 70], [3, 80], [2, 90]] } });
    // D-097: the translation keeps {minutes}, as the English phrase does.
    const german = localized(EN(), 'de', {
      'routine.warmupMany': 'Aufwärmen: {minutes} Min locker, dann {sets} leichte Steigerungssätze vor {lifts}.',
      'routine.warmupLifts': '{first} und vor {second}',
    });
    assert.equal(warmupLine(SESSION_C, { R: R4, phrasebook: german }), 'Aufwärmen: 5 Min locker, dann 4 leichte Steigerungssätze vor Single Leg Press (Machine) und vor Chest Press (Machine).');
    const noNumber = localized(EN(), 'de', { 'routine.warmupMany': 'Aufwärmen: {minutes} Min locker, dann leichte Steigerungssätze vor {lifts}.' });
    assert.equal(warmupLine(SESSION_C, { R: R4, phrasebook: noNumber }), 'Warm-up: 5 min easy, then 4 light ramp sets before Single Leg Press (Machine) and before Chest Press (Machine).');
  });
});

// ---------------------------------------------------------------------------------------------------------------
// D-097 (R-06-001, R-06-003): the warm-up line states time.generalWarmupSec, the easy minutes every session estimate
// counts (time.mjs sessionSec), in whole minutes, as the cool-down line states time.cooldownSec (D-081); a rules change
// alone changes the note, so the note cannot contradict its own estimate. At 0 the estimate counts no easy warm-up and
// the line names the ramp sets alone (routine.ramp, rampOne, rampMany, rampSets), or is left out when the session has
// no ramp set either. Expected lines are data/notes/en.json's templates filled by hand.

describe('D-097: the warm-up line states time.generalWarmupSec in minutes (R-06-001, R-06-003; DESIGN.md 10.3)', () => {
  const sessionOf = (entries) => ({
    key: 'C', title: 'C - Full Body', kind: 'FB', status: 'active', agreedCount: entries.length, userRoutineLines: [],
    slots: entries.map((entry, i) => makeSlot({ key: `C${i}`, entry })),
  });
  const SESSION_C = [LEG_PRESS, BACK_EXTENSION, LATERAL_RAISE, CHEST_PRESS, SEATED_ROW, CALF_RAISE];
  const NO_COMPOUND = [LATERAL_RAISE, PULL_UP, BACK_EXTENSION];
  const LIFTS = 'Single Leg Press (Machine) and before Chest Press (Machine)';
  const SHORT_CAP = { profile: { ...NEUTRAL_PROFILE, sessionCapMin: 30, acceptedDecisions: [] } };
  const ramp = (n) => Array.from({ length: n }, (_, i) => [8 - i, 40 + 10 * i]);
  const rulesOf = (sec, extra = {}) => makeRules({ 'time.generalWarmupSec': sec, ...extra });
  const note = (entries, sec, ctx = {}, extra = {}) => renderRoutineNote(sessionOf(entries), { ...FULL_BODY_CTX, profile: NEUTRAL_PROFILE, R: rulesOf(sec, extra), ...ctx });
  const THREE = { 'warmup.ramp': { default: ramp(3), strengthMain: ramp(4) } };
  const TAIL = [RANGE_LINE, 'Missed a day? Just do the next session.', 'Pain: mild and steady is OK; sharp, rising or lingering means stop and swap.', 'General guidance, not medical advice.'];

  test('every routine.warmup* sentence takes {minutes}, and no routine phrase states a number of minutes itself', () => {
    const phrases = EN().phrases;
    for (const key of ['routine.warmup', 'routine.warmupOne', 'routine.warmupMany', 'routine.warmupEasy', 'routine.warmupSets']) {
      assert.match(phrases[key], /^Warm-up: \{minutes\} min easy[,;.]/, key);
    }
    for (const [key, text] of Object.entries(phrases)) {
      if (key.startsWith('routine.')) assert.doesNotMatch(text, /\b[0-9]+ min\b/, `${key} states its own minutes`);
    }
  });

  test('a rules change to time.generalWarmupSec changes the note: 60, 120, 300 and 600 s read 1, 2, 5 and 10 min in every form', () => {
    for (const [sec, min] of [[60, 1], [120, 2], [300, 5], [600, 10]]) {
      assert.equal(note(SESSION_C, sec).lines[1], `Warm-up: ${min} min easy, then 2 light ramp sets before ${LIFTS}.`, `${sec} s`);
      assert.equal(note(SESSION_C, sec, SHORT_CAP).lines[1], `Warm-up: ${min} min easy, then 1 light ramp set before ${LIFTS}.`, `${sec} s, short cap`);
      assert.equal(note(SESSION_C, sec, {}, THREE).lines[1], `Warm-up: ${min} min easy, then 3 light ramp sets before ${LIFTS}.`, `${sec} s, a ramp of 3`);
      assert.equal(note(NO_COMPOUND, sec).lines[1], `Warm-up: ${min} min easy.`, `${sec} s, no ramp set`);
      assert.equal(note(SESSION_C, sec, { warmupSets: true }).lines[1], `Warm-up: ${min} min easy; ramp sets are in the routine.`, `${sec} s, written ramp sets`);
    }
    // The note's length follows the digits: 600 s is one character longer than the shipped 300 s.
    assert.equal(note(SESSION_C, 600).length, note(SESSION_C, 300).length + 1);
  });

  test('at 0 s the line names the ramp sets alone, and a session without a ramp set has no warm-up line', () => {
    assert.equal(note(SESSION_C, 0).lines[1], `Warm-up: 2 light ramp sets before ${LIFTS}.`);
    assert.equal(note(SESSION_C, 0, SHORT_CAP).lines[1], `Warm-up: 1 light ramp set before ${LIFTS}.`);
    assert.equal(note(SESSION_C, 0, {}, THREE).lines[1], `Warm-up: 3 light ramp sets before ${LIFTS}.`);
    assert.equal(note(SESSION_C, 0, { warmupSets: true }).lines[1], 'Warm-up: ramp sets are in the routine.');
    const none = note(NO_COMPOUND, 0);
    assert.deepEqual(none.lines, ['Full Body 3x v2.', ...TAIL]);
    assert.equal(none.length, none.lines.join('\n').length);
    const phrases = EN().phrases;
    assert.equal(phrases['routine.ramp'], 'Warm-up: 2 light ramp sets before {lifts}.');
    assert.equal(phrases['routine.rampOne'], 'Warm-up: 1 light ramp set before {lifts}.');
    assert.equal(phrases['routine.rampMany'], 'Warm-up: {sets} light ramp sets before {lifts}.');
    assert.equal(phrases['routine.rampSets'], 'Warm-up: ramp sets are in the routine.');
  });

  test('a time that is not a whole number of minutes, or below 0, cannot be stated as the estimate counts it: RULES_INVALID, never a rounded line', () => {
    const invalid = (error) => error?.name === 'EngineError' && error.code === 'RULES_INVALID' && error.details?.key === 'time.generalWarmupSec';
    for (const sec of [90, 30, 150, 300.5, -60]) {
      for (const [entries, ctx] of [[SESSION_C, {}], [NO_COMPOUND, {}], [SESSION_C, { warmupSets: true }]]) {
        assert.throws(() => note(entries, sec, ctx), invalid, `${sec} s`);
      }
    }
  });

  test('a translation states the rule\'s minutes; one that keeps a fixed "5 Min" (no {minutes}) reads in English until translated again (10.4)', () => {
    const german = localized(EN(), 'de', {
      'routine.warmup': 'Aufwärmen: {minutes} Min locker, dann 2 leichte Steigerungssätze vor {lifts}.',
      'routine.warmupEasy': 'Aufwärmen: {minutes} Min locker.',
      'routine.warmupLifts': '{first} und vor {second}',
    });
    assert.equal(note(SESSION_C, 600, { phrasebook: german }).lines[1], 'Aufwärmen: 10 Min locker, dann 2 leichte Steigerungssätze vor Single Leg Press (Machine) und vor Chest Press (Machine).');
    assert.equal(note(NO_COMPOUND, 600, { phrasebook: german }).lines[1], 'Aufwärmen: 10 Min locker.');
    const fixed = localized(EN(), 'de', {
      'routine.warmup': 'Aufwärmen: 5 Min locker, dann 2 leichte Steigerungssätze vor {lifts}.',
      'routine.warmupEasy': 'Aufwärmen: 5 Min locker.',
    });
    assert.equal(note(SESSION_C, 600, { phrasebook: fixed }).lines[1], `Warm-up: 10 min easy, then 2 light ramp sets before ${LIFTS}.`);
    assert.equal(note(NO_COMPOUND, 600, { phrasebook: fixed }).lines[1], 'Warm-up: 10 min easy.');
  });
});

// ---------------------------------------------------------------------------------------------------------------
// D-093 (R-05-063; BRIEF §5 "a range of motion the user owns", §8's HOW layout unchanged): every routine note carries
// "Range: full, but only as far as you control without pain." (data/notes/en.json routine.range) within
// notes.routineBudgetChars. Lengths with node used as a calculator.

describe('D-093: every routine note carries the range line (R-05-063; DESIGN.md 10.3)', () => {
  const session = (entries) => ({
    key: 'A', title: 'A - Full Body', kind: 'FB', status: 'active', agreedCount: entries.length, userRoutineLines: [],
    slots: entries.map((entry, i) => makeSlot({ key: `A${i}`, entry })),
  });
  const health = (flag) => ({ screen: { heartCondition: flag, chestPainOrDizziness: false, advisedToLimit: false, pregnancy: false, recentSurgery: false }, flag, clearance: flag ? 'recommended' : 'not_needed' });
  const BREATHING = 'Breathe out as you lift; never hold your breath.';
  const MISSED = new Set(['Missed a day? Just do the next session.', 'Missed a day? Do the next session in order.']);

  test('the phrase is routine.range, D-093\'s wording', () => {
    assert.equal(EN().phrases['routine.range'], RANGE_LINE);
  });

  test('in every form it is one line after the warm-up (and breathing) line and before the missed-day rule', () => {
    let checked = 0;
    for (const fullBodyPlan of [true, false]) {
      for (const warmupSets of [false, true]) {
        for (const flag of [false, true]) {
          for (const sec of [0, 300]) {
            for (const entries of [[LEG_PRESS, CHEST_PRESS], [LATERAL_RAISE]]) {
              const profile = { ...NEUTRAL_PROFILE, health: health(flag) };
              const result = renderRoutineNote(session(entries), { planName: 'Upper Lower 4x', noteVersion: 3, fullBodyPlan, warmupSets, profile, R: makeRules({ 'time.generalWarmupSec': sec }) });
              const label = JSON.stringify({ fullBodyPlan, warmupSets, flag, sec, lifts: entries.length });
              assert.equal(result.lines.filter((line) => line === RANGE_LINE).length, 1, label);
              const at = result.lines.indexOf(RANGE_LINE);
              assert.ok(MISSED.has(result.lines[at + 1]), `${label}: the missed-day rule follows`);
              const before = result.lines.slice(1, at);
              assert.deepEqual(before.filter((line) => line !== BREATHING).every((line) => line.startsWith('Warm-up:')), true, `${label}: only the warm-up and breathing lines come before it`);
              assert.equal(before.includes(BREATHING), flag, `${label}: the breathing line before it under the flag`);
              assert.ok(result.length <= 600 && result.overBudget === false, label);
              checked += 1;
            }
          }
        }
      }
    }
    assert.equal(checked, 32);
  });

  test('it reads in the plan\'s language where the phrasebook translates it, in English when the translation is dropped, and a translation of this plan is asked for', () => {
    const range = 'Bewegungsumfang: voll, aber nur so weit, wie du ihn ohne Schmerz kontrollierst.';
    const phrasebook = localized(EN(), 'de', { 'routine.range': range });
    const ctx = { ...FULL_BODY_CTX, profile: NEUTRAL_PROFILE, phrasebook };
    assert.equal(renderRoutineNote(session([BENCH_EXAMPLE]), ctx).lines[2], range);
    const dropped = localized(EN(), 'de', { 'routine.range': range }, { dropped: ['routine.range'] });
    assert.equal(renderRoutineNote(session([BENCH_EXAMPLE]), { ...ctx, phrasebook: dropped }).lines[2], RANGE_LINE);
    const request = exported('phrasesNeeded')(germanDraft(), germanDb(), EN()).find((r) => r.key === 'routine.range');
    assert.deepEqual(request && { en: request.en, placeholders: request.placeholders }, { en: RANGE_LINE, placeholders: [] });
  });

  // The budget proof of 10.3: the longest English routine note the shipped rules render. A 60-character plan name (the
  // profile's maxLength) at version 9999; the warm-up line naming two lifts of 41 characters (the longest built-in Hevy
  // title, 10.2); the breathing and cool-down lines of the health flag; the split's missed-day rule. Lines 67 + 146 +
  // 48 + 57 + 43 + 76 + 22 + 37 = 496, with 7 line breaks 503, within 600. Every other form is shorter.
  test('the longest English routine note fits notes.routineBudgetChars with the range line: 503 of 600 characters', () => {
    const UPPER = toyLift('toy_longest_upper', 'U'.repeat(41), 'push_horizontal');
    const LOWER = toyLift('toy_longest_lower', 'L'.repeat(41), 'single_leg');
    const db = { entries: new Map([...routineDb().entries, [UPPER.id, UPPER], [LOWER.id, LOWER]]) };
    const name = 'P'.repeat(60);
    let longest = null;
    for (const fullBodyPlan of [true, false]) {
      for (const warmupSets of [false, true]) {
        for (const flag of [false, true]) {
          for (const sessionCapMin of [30, 60]) {
            const profile = { ...NEUTRAL_PROFILE, sessionCapMin, acceptedDecisions: [], health: health(flag) };
            const result = renderRoutineNote(session([LOWER, UPPER]), { planName: name, noteVersion: 9999, fullBodyPlan, warmupSets, profile, db });
            assert.equal(result.overBudget, false);
            if (longest === null || result.length > longest.length) longest = result;
          }
        }
      }
    }
    assert.deepEqual(longest.lines, [
      `${name} v9999.`,
      `Warm-up: 5 min easy, then 2 light ramp sets before ${'L'.repeat(41)} and before ${'U'.repeat(41)}.`,
      BREATHING,
      RANGE_LINE,
      'Missed a day? Do the next session in order.',
      'Pain: mild and steady is OK; sharp, rising or lingering means stop and swap.',
      'Cool-down: 5 min easy.',
      'General guidance, not medical advice.',
    ]);
    assert.equal(longest.length, 503);
    assert.ok(longest.length <= R.get('notes.routineBudgetChars'));
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Stage 6 persona review findings P2-01, P3-01, P4-04 (PROGRESS under an overlay), P4-07 (the week-one calibration at
// the ends of the grid) and P6-03 (the routine note under a health flag). Expected lines are data/notes/en.json's
// templates filled by hand; lengths by node as a calculator. The composed cases build the rendered prescription with
// the real renderTrack and overlay constructors (DESIGN.md 4.15) from tracks of the progression tests' harness, so
// the note is checked on the RenderedRx the payload builder and C14 give it.

const progressOverlays = await import(new URL('../../engine/progress/overlays.mjs', import.meta.url));
const progressHarness = await import(new URL('./progress-harness.test.mjs', import.meta.url));

describe('renderExerciseNote: PROGRESS under an overlay holds, never a step ([PRO 2.4, 2.14]; review findings P2-01, P3-01, P4-04)', () => {
  const { makeTrack, GRID } = progressHarness;
  const OVERLAY_APPLIED = { appliedIn: 13, appliedAt: '2026-11-21T10:00:00Z' };
  const easyWeek = () => progressOverlays.easyWeekOverlay({ id: 'ov-0003', scope: 'plan', daysPerWeek: 4, ...OVERLAY_APPLIED, reason: { code: 'BROAD_DROP' } }, R);
  const painHold = (track) => progressOverlays.painOverlay({ id: 'ov-0004', tracks: [track.trackId], region: 'lower_back', ...OVERLAY_APPLIED }, R);
  const rendered = (track, overlays) => progressOverlays.renderTrack(track, overlays, R);
  const PAUSED = 'PROGRESS: while lighter, hold steady: no step up yet.';
  const dumbbellPress = makeEntry({
    id: 'toy_seated_dumbbell_press',
    title: 'Seated Shoulder Press (Dumbbell)',
    equipmentClass: 'dumbbell',
    implementsCount: 2,
    role: 'accessory',
    setup: 'Back on the pad, dumbbells at ears',
    cues: ['Press straight up', 'Lower under control'],
  });

  test('P2-01: a 95 kg squat in an easy week renders 2 x 85 kg while its next step stays the base\'s 97.5 kg; PROGRESS holds instead of "add 12.5 kg"', () => {
    const squat = makeTrack({ templateId: 'D04AC939', grid: GRID.BAR, range: [6, 10], effort: [1, 3], load: 9500, target: 8 });
    const rx = rendered(squat, [easyWeek()]);
    assert.equal(rx.load, 8500, '95 x 0.9 = 85.5, the nearest bar load not above 95 kg');
    assert.equal(rx.next.load, 9750, 'next comes from the base (4.15)');
    const note = render(makeSlot({ restSeconds: 180 }), { rx });
    assert.equal(note.lines.DO, 'DO: 2 x 6-10, stop 3-4 reps before failure. Rest 3 min. Lighter this week.');
    assert.equal(note.lines.PROGRESS, PAUSED);
    assert.equal(render(makeSlot({ restSeconds: 180 }), { rx: rendered(squat, []) }).lines.PROGRESS, 'PROGRESS: all sets at 10 -> add 2.5 kg, restart at 6.', 'without the overlay the base\'s own step');
  });

  test('P3-01 (safety): a 97.5 kg deadlift in a pain hold renders 77.5 kg; PROGRESS holds instead of "add 22.5 kg", and the base\'s step returns once the hold ends', () => {
    const deadlift = makeTrack({ templateId: 'C6272009', grid: GRID.BAR, range: [5, 8], effort: [2, 3], load: 9750, target: 5 });
    const rx = rendered(deadlift, [painHold(deadlift)]);
    assert.equal(rx.load, 7750, '97.5 x 0.8 = 78, rounded the easier way');
    assert.equal(rx.next.load, 10000);
    const note = render(makeSlot({ restSeconds: 180 }), { rx });
    assert.equal(note.lines.PROGRESS, PAUSED);
    assert.doesNotMatch(note.text, /add \d/, 'no load step anywhere in the note');
    assert.equal(render(makeSlot({ restSeconds: 180 }), { rx: rendered(deadlift, []) }).lines.PROGRESS, 'PROGRESS: all sets at 8 -> add 2.5 kg, restart at 5.');
  });

  test('P4-04: a 35 lb dumbbell press in an easy week renders 30 lb on the 5 lb dumbbells; PROGRESS holds instead of "add 10 lb per dumbbell"', () => {
    const press = makeTrack({ templateId: '878CD1D0', grid: GRID.LBDB, unit: 'lb', range: [8, 14], effort: [1, 2], load: 3500, target: 12 });
    const rx = rendered(press, [easyWeek()]);
    assert.equal(rx.load, 3000, '35 x 0.9 = 31.5, the nearest dumbbell not above 35 lb');
    const slot = makeSlot({ entry: dumbbellPress });
    const note = render(slot, { entry: dumbbellPress, rx, unit: 'lb', swaps: ['Shoulder Press (Machine)'] });
    assert.equal(note.lines.PROGRESS, PAUSED);
    assert.doesNotMatch(note.text, /10 lb/);
    const base = render(slot, { entry: dumbbellPress, rx: rendered(press, []), unit: 'lb', swaps: ['Shoulder Press (Machine)'] });
    assert.match(base.lines.PROGRESS, /-> add 5 lb per dumbbell, restart at 8/, 'without the overlay one 5 lb step');
  });

  test('every scheme and the week-one calibration hold under an overlay: double, linear, top set, reps_only, assisted, hold, carry', () => {
    const calibrate = { kind: 'calibrate', upIfRepsAbove: 12, downIfRepsBelow: 8, rir: 2, step: 2.5, unit: 'kg' };
    const topSet = { ...straightRx({ sets: 4, lo: 3, hi: 5, load: 10000 }), topSet: { repRange: [3, 5], target: 3 }, backoff: { sets: 3, repRange: [5, 6], load: 9000 } };
    const walk = carryEntry({ id: 'toy_trap_bar_carry', title: 'Trap Bar Carry', distanceCapM: 60 });
    const cases = [
      ['double', makeSlot({ entry: BENCH_EXAMPLE }), { entry: BENCH_EXAMPLE, rx: withOverlay(straightRx()) }],
      ['calibration', makeSlot({ entry: BENCH_EXAMPLE }), { entry: BENCH_EXAMPLE, rx: withOverlay(straightRx()), instruction: calibrate }],
      ['linear', makeSlot({ entry: BENCH_EXAMPLE, scheme: 'linear' }), { entry: BENCH_EXAMPLE, rx: withOverlay(straightRx({ lo: 5, hi: 5 })) }],
      ['top set', makeSlot({ entry: BENCH_EXAMPLE, scheme: 'top_backoff', restSeconds: 180 }), { entry: BENCH_EXAMPLE, rx: withOverlay(topSet) }],
      ['reps_only', pushUpSlot(), { entry: PUSH_UP, rx: withOverlay(pushUpRx()) }],
      ['assisted', makeSlot({ entry: ASSISTED_PULL_UP, templateType: 'bodyweight_assisted' }), { entry: ASSISTED_PULL_UP, rx: withOverlay(straightRx({ lo: 6, hi: 10, load: 2000, grid: ASSIST_KG, next: { allSetsAt: 10, load: 1500, restartAt: 6 } })) }],
      ['hold', plankSlot(), { entry: PLANK, rx: withOverlay(plankRx(30)) }],
      ['carry', carrySlot(walk), { entry: walk, rx: withOverlay(carryRx({ distanceM: 40, base: { sets: 3, distanceM: 40 } })) }],
    ];
    for (const [label, slot, ctx] of cases) {
      const note = render(slot, { swaps: EXAMPLE_SWAPS, ...ctx });
      assert.equal(note.lines.PROGRESS, PAUSED, label);
      assert.match(note.lines.DO, /Lighter this week\.$/, label);
    }
  });

  test('the overlay is read from either field of RenderedRx: a non-empty overlays list without lighter, or lighter alone', () => {
    assert.equal(render(makeSlot({ entry: BENCH_EXAMPLE }), { entry: BENCH_EXAMPLE, rx: { ...straightRx(), overlays: ['ov-0004'] } }).lines.PROGRESS, PAUSED);
    assert.equal(render(makeSlot({ entry: BENCH_EXAMPLE }), { entry: BENCH_EXAMPLE, rx: { ...straightRx(), lighter: true } }).lines.PROGRESS, PAUSED);
    assert.equal(render(makeSlot({ entry: BENCH_EXAMPLE }), { entry: BENCH_EXAMPLE, rx: { ...straightRx(), overlays: [], lighter: false } }).lines.PROGRESS, PROGRESS_A);
  });

  test('the held line is as long as 10.1\'s step line (53), so a note that fitted with its step fits with it', () => {
    assert.equal(PAUSED.length, 53);
    assert.equal(PAUSED, `${EN().phrases['label.PROGRESS']} ${EN().phrases['progress.paused']}`);
  });
});

// Review finding p3-advanced N9: "Lighter this week." stood on every note under an overlay, also where the 90 % easy-week
// load rounded back to the same dumbbell (lateral raise 7.5 kg, curl 10 kg), on body-weight exercises, and through a
// pain hold, which has no end date. The overlay's phrase now says what the set rows show: "Lighter" only when the
// rendered load is easier than the base's (`baseLoad`), else "Easier"; "this week" only for an easy week, else "for
// now" (`overlayKinds`). The RenderedRx is the real renderTrack's with the two fields N9 adds to it (4.15).
describe('renderExerciseNote: an overlay says "lighter" only when the load went down, "this week" only for an easy week (DESIGN.md 10.1; [PRO 2.14]; review finding p3-advanced N9)', () => {
  const { makeTrack, GRID } = progressHarness;
  const OVERLAY_APPLIED = { appliedIn: 13, appliedAt: '2026-11-21T10:00:00Z' };
  const easyWeek = () => progressOverlays.easyWeekOverlay({ id: 'ov-0003', scope: 'plan', daysPerWeek: 4, ...OVERLAY_APPLIED, reason: { code: 'BROAD_DROP' } }, R);
  const painHold = (track) => progressOverlays.painOverlay({ id: 'ov-0004', tracks: [track.trackId], region: 'shoulder', ...OVERLAY_APPLIED }, R);
  const rendered = (track, overlays) => ({
    ...progressOverlays.renderTrack(track, overlays, R),
    baseLoad: track.rx.load,
    overlayKinds: [...new Set(overlays.map((overlay) => overlay.kind))].sort(),
  });
  const PAUSED = 'PROGRESS: while lighter, hold steady: no step up yet.';
  const PAUSED_EASIER = 'PROGRESS: while easier, hold steady: no step up yet.';
  const lateralRaise = makeEntry({
    id: 'toy_lateral_raise',
    title: 'Lateral Raise (Dumbbell)',
    equipmentClass: 'dumbbell',
    implementsCount: 2,
    role: 'accessory',
    setup: 'Stand tall, slight bend at the elbows',
    cues: ['Raise to shoulder height', 'Lower slowly'],
  });
  const raiseTrack = (load) => makeTrack({ templateId: '422B08F1', grid: GRID.DB25, range: [12, 20], effort: [1, 2], load, role: 'accessory' });
  const raiseNote = (rx) => render(makeSlot({ entry: lateralRaise, restSeconds: 60 }), { entry: lateralRaise, rx, swaps: ['Lateral Raise (Cable)'] });
  const crunchTrack = () => makeTrack({ templateId: 'DCF3B31B', templateType: 'reps_only', grid: null, range: [10, 20], effort: [1, 2], load: null, role: 'accessory' });

  test('P3\'s lateral raise at 7.5 kg per dumbbell in an easy week: 90 % rounds back to 7.5 kg, so DO reads "Easier this week." and PROGRESS "while easier", never "lighter"', () => {
    const track = raiseTrack(750);
    const rx = rendered(track, [easyWeek()]);
    assert.equal(rx.load, 750, '7.5 x 0.9 = 6.75, nearest to 7.5 kg on the 2.5 kg list');
    const note = raiseNote(rx);
    assert.equal(note.lines.DO, 'DO: 2 x 12-20, stop 3-4 reps before failure. Rest 1 min. Easier this week.');
    assert.equal(note.lines.PROGRESS, PAUSED_EASIER);
    assert.doesNotMatch(note.text, /lighter/i);
  });

  test('the same raise at 20 kg per dumbbell renders 17.5 kg: the load went down, so "Lighter this week." and "while lighter" stay', () => {
    const track = raiseTrack(2000);
    const rx = rendered(track, [easyWeek()]);
    assert.equal(rx.load, 1750, '20 x 0.9 = 18, nearest 17.5 kg');
    const note = raiseNote(rx);
    assert.equal(note.lines.DO, 'DO: 2 x 12-20, stop 3-4 reps before failure. Rest 1 min. Lighter this week.');
    assert.equal(note.lines.PROGRESS, PAUSED);
  });

  test('a body-weight exercise (reps_only, no load) in an easy week reads "Easier this week." and "while easier"', () => {
    const rx = rendered(crunchTrack(), [easyWeek()]);
    assert.equal(rx.load, null);
    const note = render(pushUpSlot(), { entry: PUSH_UP, rx, swaps: EXAMPLE_SWAPS });
    assert.equal(note.lines.DO, 'DO: 2 x 10-20, stop 3-4 reps before failure. Rest 2 min. Easier this week.');
    assert.equal(note.lines.PROGRESS, PAUSED_EASIER);
  });

  test('a pain hold has no end date: a 97.5 kg deadlift held at 77.5 kg reads "Lighter for now.", never "this week"', () => {
    const deadlift = makeTrack({ templateId: 'C6272009', grid: GRID.BAR, range: [5, 8], effort: [2, 3], load: 9750, target: 5 });
    const rx = rendered(deadlift, [painHold(deadlift)]);
    assert.equal(rx.load, 7750);
    const note = render(makeSlot({ restSeconds: 180 }), { rx });
    assert.equal(note.lines.DO, 'DO: 3 x 5-8, stop 4 reps before failure. Rest 3 min. Lighter for now.');
    assert.equal(note.lines.PROGRESS, PAUSED);
    assert.doesNotMatch(note.text, /this week/);
  });

  test('a pain hold on a body-weight exercise, or on the lightest dumbbell (nothing lighter), reads "Easier for now." and "while easier"', () => {
    const crunch = crunchTrack();
    const bodyweight = render(pushUpSlot(), { entry: PUSH_UP, rx: rendered(crunch, [painHold(crunch)]), swaps: EXAMPLE_SWAPS });
    assert.equal(bodyweight.lines.DO, 'DO: 3 x 10-20, stop 3-4 reps before failure. Rest 2 min. Easier for now.');
    assert.equal(bodyweight.lines.PROGRESS, PAUSED_EASIER);
    const lightest = raiseTrack(250);
    const rx = rendered(lightest, [painHold(lightest)]);
    assert.equal(rx.load, 250, 'no dumbbell below 2.5 kg');
    const raise = raiseNote(rx);
    assert.equal(raise.lines.DO, 'DO: 3 x 12-20, stop 3-4 reps before failure. Rest 1 min. Easier for now.');
    assert.equal(raise.lines.PROGRESS, PAUSED_EASIER);
  });

  test('an easy week and a pain hold on one track read "for now": the hold outlasts the week', () => {
    const track = raiseTrack(2000);
    const both = [easyWeek(), painHold(track)];
    const note = raiseNote(rendered(track, both));
    assert.equal(note.lines.DO, 'DO: 2 x 12-20, stop 3-4 reps before failure. Rest 1 min. Lighter for now.');
    const lightest = raiseTrack(250);
    assert.equal(raiseNote(rendered(lightest, [easyWeek(), painHold(lightest)])).lines.DO, 'DO: 2 x 12-20, stop 3-4 reps before failure. Rest 1 min. Easier for now.');
  });

  test('assisted work is lighter with more assistance: 25 kg of assistance against a base of 20 kg reads "Lighter this week."; the same 20 kg reads "Easier this week."', () => {
    const slot = makeSlot({ entry: ASSISTED_PULL_UP, templateType: 'bodyweight_assisted' });
    const rx = (load) => ({ ...straightRx({ sets: 2, lo: 6, hi: 10, rirMin: 3, rirMax: 4, load, grid: ASSIST_KG, next: { allSetsAt: 10, load: 1500, restartAt: 6 } }), lighter: true, overlays: ['ov-0003'], baseLoad: 2000, overlayKinds: ['EASY_WEEK'] });
    assert.match(render(slot, { entry: ASSISTED_PULL_UP, rx: rx(2500), swaps: ['Lat Pulldown (Cable)'] }).lines.DO, / Lighter this week\.$/);
    assert.match(render(slot, { entry: ASSISTED_PULL_UP, rx: rx(2000), swaps: ['Lat Pulldown (Cable)'] }).lines.DO, / Easier this week\.$/);
    assert.match(render(slot, { entry: ASSISTED_PULL_UP, rx: rx(1500), swaps: ['Lat Pulldown (Cable)'] }).lines.DO, / Easier this week\.$/, 'less assistance is no lighter');
  });

  test('a grid of one load (a kit of body weight alone) has nothing to lower: "Easier this week."', () => {
    const BODYWEIGHT_ONLY = { kind: 'list', unit: 'kg', loads: [0] };
    const rx = { ...straightRx({ lo: 5, hi: 8, rirMin: 3, rirMax: 4, sets: 2, load: 0, grid: BODYWEIGHT_ONLY, next: null }), lighter: true, overlays: ['ov-0003'], baseLoad: 0, overlayKinds: ['EASY_WEEK'] };
    const note = render(makeSlot({ entry: WEIGHTED_DIP, templateType: 'bodyweight_weighted' }), { entry: WEIGHTED_DIP, rx, swaps: ['Chest Dip'] });
    assert.match(note.lines.DO, / Easier this week\.$/);
    assert.equal(note.lines.PROGRESS, PAUSED_EASIER);
  });

  test('the new phrases are no longer than "Lighter this week." and the "while lighter" line, so a note that fitted still fits (10.2)', () => {
    for (const key of ['extra.easier', 'extra.lighterForNow', 'extra.easierForNow']) assert.ok(EN().phrases[key].length <= EN().phrases['extra.lighter'].length, key);
    assert.ok(EN().phrases['progress.pausedEasier'].length <= EN().phrases['progress.paused'].length);
    assert.equal(PAUSED_EASIER, `${EN().phrases['label.PROGRESS']} ${EN().phrases['progress.pausedEasier']}`);
  });

  test('a translated overlay phrase is used; one the phrasebook lacks reads in English (10.4)', () => {
    const phrasebook = localized(EN(), 'de', { 'extra.easierForNow': 'Vorerst leichter gemacht.' });
    const crunch = crunchTrack();
    const note = render(pushUpSlot(), { entry: PUSH_UP, rx: rendered(crunch, [painHold(crunch)]), swaps: EXAMPLE_SWAPS, phrasebook });
    assert.match(note.lines.DO, / Vorerst leichter gemacht\.$/);
    assert.equal(note.lines.PROGRESS, PAUSED_EASIER);
  });

  test('a RenderedRx that does not state its base (no baseLoad: renderTrack before N9) reads as before N9: "Lighter this week." and "while lighter" on every overlay, a body-weight exercise included', () => {
    const { baseLoad, ...legacy } = rendered(crunchTrack(), [easyWeek()]);
    assert.equal(baseLoad, null);
    const note = render(pushUpSlot(), { entry: PUSH_UP, rx: legacy, swaps: EXAMPLE_SWAPS });
    assert.match(note.lines.DO, / Lighter this week\.$/);
    assert.equal(note.lines.PROGRESS, PAUSED);
  });

  test('a malformed baseLoad or overlayKinds is refused, never read as no overlay', () => {
    const base = { ...straightRx(), lighter: true, overlays: ['ov-0003'] };
    for (const bad of [{ baseLoad: '60' }, { baseLoad: Number.NaN }, { overlayKinds: 'EASY_WEEK' }, { overlayKinds: [1] }]) {
      assert.throws(() => render(makeSlot({ entry: BENCH_EXAMPLE }), { entry: BENCH_EXAMPLE, rx: { ...base, ...bad } }), TypeError, JSON.stringify(bad));
    }
  });
});

describe('renderExerciseNote: the week-one calibration at the ends of the grid (DESIGN.md 10.1; [STR K3], [PRO 2.2, 2.12]; review finding P4-07)', () => {
  const KIT_LB = { kind: 'linear', unit: 'lb', base: 500, step: 500, max: 5000 }; // adjustable dumbbells, 5 to 50 lb
  const incline = makeEntry({
    id: 'toy_incline_dumbbell_press',
    title: 'Incline Bench Press (Dumbbell)',
    equipmentClass: 'dumbbell',
    implementsCount: 2,
    role: 'accessory',
    setup: 'Bench at 30-45 degrees, blades back',
    cues: ['Lower toward the upper chest', 'Press up and together'],
  });
  const LB_CALIBRATE = { kind: 'calibrate', upIfRepsAbove: 10, downIfRepsBelow: 8, rir: 2, step: 5, unit: 'lb' };
  const progress = (load, rules = R) => render(makeSlot({ entry: incline }), {
    entry: incline,
    rx: straightRx({ lo: 8, hi: 15, load, grid: KIT_LB, next: null }),
    unit: 'lb',
    instruction: LB_CALIBRATE,
    swaps: ['Chest Press (Machine)'],
    R: rules,
  }).lines.PROGRESS;

  test('at the heaviest dumbbell (50 lb) set 1 over the range keeps the weight and adds reps, never "add 5 lb" (102); the short form likewise (85)', () => {
    assert.equal(progress(5000), 'PROGRESS: week 1 = calibration: set 1 over 10 -> keep it, add reps; under 8 -> drop 5 lb per dumbbell.');
    assert.equal(progress(5000, withBudget(1)), 'PROGRESS: week 1: set 1 over 10 -> keep it, more reps; under 8 -> -5 lb per dumbbell.');
  });

  test('at the lightest dumbbell (5 lb) set 1 under the range asks for an easier exercise, never "drop 5 lb" (105); the short form likewise (83)', () => {
    assert.equal(progress(500), 'PROGRESS: week 1 = calibration: set 1 over 10 -> add 5 lb per dumbbell; under 8 -> ask for an easier one.');
    assert.equal(progress(500, withBudget(1)), 'PROGRESS: week 1: set 1 over 10 -> +5 lb per dumbbell; under 8 -> easier variation.');
  });

  test('between the ends both steps stay (30 lb, 106)', () => {
    assert.equal(progress(3000), 'PROGRESS: week 1 = calibration: set 1 over 10 -> add 5 lb per dumbbell; under 8 -> drop 5 lb per dumbbell.');
  });

  test('assisted work: with no assistance left set 1 over the range keeps it and adds reps; at the most assistance set 1 under it asks for an easier one (harder is less assistance)', () => {
    const slot = makeSlot({ entry: ASSISTED_PULL_UP, templateType: 'bodyweight_assisted' });
    const instruction = { kind: 'calibrate', upIfRepsAbove: 10, downIfRepsBelow: 6, rir: 2, step: 5, unit: 'kg' };
    const at = (load) => render(slot, { entry: ASSISTED_PULL_UP, rx: straightRx({ lo: 6, hi: 10, load, grid: ASSIST_KG, next: null }), instruction, swaps: ['Lat Pulldown (Cable)'] }).lines.PROGRESS;
    assert.equal(at(0), 'PROGRESS: week 1 = calibration: set 1 over 10 -> keep it, add reps; under 6 -> use 5 kg more assistance.');
    assert.equal(at(5000), 'PROGRESS: week 1 = calibration: set 1 over 10 -> use 5 kg less assistance; under 6 -> ask for an easier one.');
  });

  test('a bar grid without a top keeps its up step; at the empty bar (20 kg) the down step asks for an easier one (94)', () => {
    const instruction = { kind: 'calibrate', upIfRepsAbove: 12, downIfRepsBelow: 8, rir: 2, step: 2.5, unit: 'kg' };
    const result = render(makeSlot({ entry: BENCH_EXAMPLE }), { entry: BENCH_EXAMPLE, rx: straightRx({ load: 2000 }), instruction, swaps: EXAMPLE_SWAPS });
    assert.equal(result.lines.PROGRESS, 'PROGRESS: week 1 = calibration: set 1 over 12 -> add 2.5 kg; under 8 -> ask for an easier one.');
  });

  test('without a grid the instruction\'s step stands in both directions (the ends cannot be told)', () => {
    const instruction = { kind: 'calibrate', upIfRepsAbove: 12, downIfRepsBelow: 8, rir: 2, step: 2.5, unit: 'kg' };
    const result = render(makeSlot({ entry: BENCH_EXAMPLE }), { entry: BENCH_EXAMPLE, rx: straightRx({ load: 6000, grid: null, next: null }), instruction, swaps: EXAMPLE_SWAPS });
    assert.equal(result.lines.PROGRESS, 'PROGRESS: week 1 = calibration: set 1 over 12 -> add 2.5 kg; under 8 -> drop 2.5 kg.');
  });

  test('a calibration without a load step (a carried nominal load, step null) at the end of its grid follows the same rule: with no assistance left set 1 over the range keeps it and adds reps, never a harder variation (review finding p7-local-only N3)', () => {
    const slot = makeSlot({ entry: ASSISTED_PULL_UP, templateType: 'bodyweight_assisted' });
    const instruction = { kind: 'calibrate', upIfRepsAbove: 10, downIfRepsBelow: 6, rir: 2, step: null, unit: 'kg' };
    const at = (load, rules = R) => render(slot, { entry: ASSISTED_PULL_UP, rx: straightRx({ lo: 6, hi: 10, load, grid: ASSIST_KG, next: null }), instruction, swaps: ['Lat Pulldown (Cable)'], R: rules }).lines.PROGRESS;
    assert.equal(at(0), 'PROGRESS: week 1 = calibration: set 1 over 10 -> keep it, add reps; under 6 -> ask for an easier one.');
    assert.equal(at(0, withBudget(1)), 'PROGRESS: week 1: set 1 over 10 -> keep it, more reps; under 6 -> easier variation.');
    assert.equal(at(5000), 'PROGRESS: week 1 = calibration: set 1 over 10 -> ask for a harder variation; under 6 -> ask for an easier one.');
  });
});

// R-08-012 and R-08-013 (Stage 7 audit; coach findings P7-13, P8-08): while a track's load is empty (week one's
// find-your-working-weight, or a local-only plan, whose load recalculate-plan never fills), PROGRESS read "add one weight
// step" even where the user's grid tells the step ("top set at 5 with 1+ left -> add one weight step." on a 2.5 kg
// barbell). [PRO 4.8] `nextStep` now gives the step the grid takes from any load (`next.step`, {min, max} in C), and
// PROGRESS states it in the exercise's unit: one size on an evenly spaced grid, the range of sizes on an uneven list.
// The RenderedRx is the real renderTrack's over tracks of the progression tests' harness (4.15); expected lines are
// data/notes/en.json's templates filled by hand.
describe('renderExerciseNote: an empty load states the step its grid gives, in the user\'s unit (R-08-012, R-08-013; [PRO 4.8] nextStep)', () => {
  const { makeTrack, GRID } = progressHarness;
  const rendered = (track) => progressOverlays.renderTrack(track, [], R);
  const KETTLEBELLS = { kind: 'list', unit: 'kg', loads: [400, 600, 800, 1200, 1600, 2000, 2400, 2800, 3200] };
  const LB_BAR = { kind: 'linear', unit: 'lb', base: 4500, step: 500, max: null };
  const findWeight = (reps, rir) => ({ kind: 'find_working_weight', reps, rir });
  const deadliftEntry = makeEntry({ id: 'toy_deadlift', title: 'Deadlift (Barbell)', setup: 'Bar over mid-foot, back flat', cues: ['Push the floor away', 'Bar stays on the legs'] });
  const dumbbellPress = makeEntry({ id: 'toy_db_shoulder_press', title: 'Shoulder Press (Dumbbell)', equipmentClass: 'dumbbell', implementsCount: 2, role: 'accessory', setup: 'Back on the pad, dumbbells at ears', cues: ['Press straight up', 'Lower under control'] });
  const gobletSquat = makeEntry({ id: 'toy_kb_goblet_squat', title: 'Goblet Squat (Kettlebell)', equipmentClass: 'kettlebell', role: 'accessory', setup: 'Bell at the chest, elbows in', cues: ['Sit between the heels', 'Chest stays up'] });

  test('p2\'s case: a top set on an empty 2.5 kg barbell grid reads "top set at 5 with 1+ left -> add 2.5 kg.", never "add one weight step"', () => {
    const track = makeTrack({ templateId: 'C6272009', method: 'top_backoff', grid: GRID.BAR, range: [3, 5], effort: [1, 2], sets: 4, load: null, topSet: { repRange: [3, 5], target: 3 }, backoff: { sets: 3, repRange: [5, 6], load: null } });
    const rx = rendered(track);
    assert.deepEqual(rx.next, { allSetsAt: 5, load: null, restartAt: 3, step: { min: 250, max: 250 } });
    const note = render(makeSlot({ entry: deadliftEntry, scheme: 'top_backoff', restSeconds: 180 }), { entry: deadliftEntry, rx, instruction: findWeight(4, 2), swaps: ['Trap Bar Deadlift'] });
    assert.equal(note.lines.PROGRESS, 'PROGRESS: top set at 5 with 1+ left -> add 2.5 kg.');
    assert.doesNotMatch(note.text, /one weight step/);
  });

  test('a double track in week one: DO says to find the weight, PROGRESS names the 2.5 kg step and the restart', () => {
    const track = makeTrack({ templateId: 'C6272009', grid: GRID.BAR, range: [5, 8], effort: [2, 3], load: null });
    const note = render(makeSlot({ entry: deadliftEntry, restSeconds: 180 }), { entry: deadliftEntry, rx: rendered(track), instruction: findWeight(6, 3), swaps: ['Trap Bar Deadlift'] });
    assert.equal(note.lines.DO, 'DO: 3 x 5-8, stop 2-3 reps before failure. Rest 3 min. Start light: find a weight for about 6 reps with 3 left.');
    assert.equal(note.lines.PROGRESS, 'PROGRESS: all sets at 8 -> add 2.5 kg, restart at 5.');
  });

  test('R-08-013: a pounds profile states the step in lb: "add 5 lb" on a 5 lb barbell grid, "add 5 lb per dumbbell" on 5 lb dumbbells, no kilogram anywhere', () => {
    const bar = makeTrack({ templateId: 'C6272009', grid: LB_BAR, unit: 'lb', range: [5, 8], effort: [2, 3], load: null });
    const barNote = render(makeSlot({ entry: deadliftEntry, restSeconds: 180 }), { entry: deadliftEntry, rx: rendered(bar), unit: 'lb', instruction: findWeight(6, 3), swaps: ['Trap Bar Deadlift'] });
    assert.equal(barNote.lines.PROGRESS, 'PROGRESS: all sets at 8 -> add 5 lb, restart at 5.');
    const press = makeTrack({ templateId: '878CD1D0', grid: GRID.LBDB, unit: 'lb', range: [8, 14], effort: [1, 2], load: null });
    const pressNote = render(makeSlot({ entry: dumbbellPress }), { entry: dumbbellPress, rx: rendered(press), unit: 'lb', instruction: findWeight(11, 2), swaps: ['Shoulder Press (Machine)'] });
    assert.equal(pressNote.lines.PROGRESS, 'PROGRESS: all sets at 14 -> add 5 lb per dumbbell, restart at 8.');
    for (const note of [barNote, pressNote]) assert.doesNotMatch(note.text, /kg/);
  });

  test('an uneven grid states the range of its steps: kettlebells of 4, 6, 8, 12 ... 32 kg read "add 2-4 kg"', () => {
    const track = makeTrack({ templateId: 'A1B2C3D4', grid: KETTLEBELLS, range: [8, 12], effort: [1, 2], load: null });
    const rx = rendered(track);
    assert.deepEqual(rx.next.step, { min: 200, max: 400 });
    const note = render(makeSlot({ entry: gobletSquat }), { entry: gobletSquat, rx, instruction: findWeight(10, 2), swaps: ['Goblet Squat (Dumbbell)'] });
    assert.equal(note.lines.PROGRESS, 'PROGRESS: all sets at 12 -> add 2-4 kg, restart at 8.');
  });

  test('assisted work steps by less assistance ("use 5 kg less assistance"); a linear track adds its linear steps ("add 5 kg next time" at 2 steps of 2.5 kg)', () => {
    const assisted = makeTrack({ templateId: '5AB7A4E3', templateType: 'bodyweight_assisted', grid: GRID.ASSIST, range: [6, 10], effort: [1, 2], load: null });
    const assistedNote = render(makeSlot({ entry: ASSISTED_PULL_UP, templateType: 'bodyweight_assisted' }), { entry: ASSISTED_PULL_UP, rx: rendered(assisted), swaps: ['Lat Pulldown (Cable)'] });
    assert.equal(assistedNote.lines.PROGRESS, 'PROGRESS: all sets at 10 -> use 5 kg less assistance, restart at 6.');
    const linear = makeTrack({ templateId: 'D04AC939', method: 'linear', linearSteps: 2, grid: GRID.BAR, range: [5, 5], effort: [2, 3], load: null });
    assert.deepEqual(rendered(linear).next.step, { min: 500, max: 500 });
    const linearNote = render(makeSlot({ entry: deadliftEntry, scheme: 'linear', restSeconds: 180 }), { entry: deadliftEntry, rx: rendered(linear), swaps: ['Trap Bar Deadlift'] });
    assert.equal(linearNote.lines.PROGRESS, 'PROGRESS: all sets at 5 -> add 5 kg next time.');
  });

  test('the step size never depends on the end of the grid: a capped grid with fewer loads than the step spans names its whole span; a grid of one load has no step', () => {
    const shortStack = makeTrack({ templateId: 'D04AC939', method: 'linear', linearSteps: 3, grid: { kind: 'linear', unit: 'kg', base: 500, step: 500, max: 1500 }, range: [5, 5], load: null });
    assert.deepEqual(rendered(shortStack).next.step, { min: 1000, max: 1000 }, 'two steps from 5 to 15 kg');
    const oneLoad = makeTrack({ templateId: 'D04AC939', grid: { kind: 'list', unit: 'kg', loads: [1600] }, range: [8, 12], load: null });
    assert.equal(rendered(oneLoad).next, null);
  });

  test('a carry with an empty load states its load step at the cap; without a grid nothing tells the step and "add one weight step" stands', () => {
    const carry = carryEntry({ id: 'toy_trap_bar_carry', title: 'Trap Bar Carry', distanceCapM: 60 });
    const rx = carryRx({ load: null, distanceM: 60, base: { sets: 3, distanceM: 30 } });
    const atCap = render(carrySlot(carry), { entry: carry, rx: { ...rx, next: { allSetsAt: null, load: null, restartAt: null, step: { min: 250, max: 250 } } }, swaps: ['Suitcase Carry'] });
    assert.equal(atCap.lines.PROGRESS, 'PROGRESS: all sets done -> add 2.5 kg, back to 30 m.');
    const noGrid = makeTrack({ templateId: 'C6272009', grid: null, range: [5, 8], effort: [2, 3], load: null });
    assert.equal(rendered(noGrid).next, null);
    const note = render(makeSlot({ entry: deadliftEntry, restSeconds: 180 }), { entry: deadliftEntry, rx: rendered(noGrid), swaps: ['Trap Bar Deadlift'] });
    assert.equal(note.lines.PROGRESS, 'PROGRESS: all sets at 8 -> add one weight step, restart at 5.');
  });

  test('a load in force keeps its own step: the grid range is used only while the load is empty', () => {
    const track = makeTrack({ templateId: 'A1B2C3D4', grid: KETTLEBELLS, range: [8, 12], effort: [1, 2], load: 800 });
    const rx = rendered(track);
    assert.equal(rx.next.load, 1200);
    assert.equal(rx.next.step, undefined);
    assert.match(render(makeSlot({ entry: gobletSquat }), { entry: gobletSquat, rx, swaps: ['Goblet Squat (Dumbbell)'] }).lines.PROGRESS, /^PROGRESS: all sets at 12 -> add 4 kg, restart at /, 'the 8 to 12 kg step, coarse or not');
  });
});

// Review finding p7-local-only N3: a loaded type whose grid holds one load has no weight to find. The Negative Pull Up
// is bodyweight_weighted, but no load item of its own lets a lifter add weight, so its added-load kit is body weight
// alone and its grid [0] (DESIGN.md 4.7 gridFor, 4.16 addedLoadKit, D-040); it progresses by reps up to its cap
// ([PRO 2.2]: with no heavier load the top of the range is the cap), then recalculate-plan looks for a next step
// (PROGRESS_BEYOND, D-055). An assistance grid of no assistance only, one kettlebell and a bar grid whose top is its
// base are the same case on the other load kinds. The note never says to find a weight or to add one: DO leaves the
// find-your-working-weight phrase off whatever the instruction says, PROGRESS states the reps calibration in week one
// (set 1 over the range: keep it, add reps; under it: an easier exercise, [PRO 2.12] AT_MINIMUM_LOAD) and the ceiling
// after it, and an added load of 0 is no weight, so the ceiling names none. Lines are data/notes/en.json's templates
// filled by hand; lengths by node as a calculator.
describe('renderExerciseNote: a grid of one load has no weight to find; PROGRESS follows the reps (DESIGN.md 10.1; [PRO 2.2, 2.12]; review finding p7-local-only N3)', () => {
  const BODY_ONLY_KG = { kind: 'list', unit: 'kg', loads: [0] };
  const negative = makeEntry({
    id: 'toy_negative_pull_up',
    title: 'Negative Pull Up',
    type: 'bodyweight_weighted',
    equipmentClass: 'bodyweight',
    role: 'accessory',
    setup: 'From a box, chin over the bar',
    cues: ['Shoulders down at the top', 'Lower slowly, 3-5 s', 'Step up for each rep'],
  });
  const negativeSlot = () => makeSlot({ entry: negative, templateType: 'bodyweight_weighted' });
  const negativeRx = (overrides = {}) => straightRx({ sets: 2, lo: 5, hi: 8, rirMin: 2, rirMax: 2, load: null, grid: BODY_ONLY_KG, next: null, ...overrides });
  const FIND = { kind: 'find_working_weight', reps: 6, rir: 2 };
  const negativeNote = (ctx = {}) => render(negativeSlot(), { entry: negative, rx: negativeRx(), swaps: ['Pull Up'], ...ctx });
  const DO_5_8 = 'DO: 2 x 5-8, stop 2 reps before failure. Rest 2 min.';
  const WEEK_ONE_5_8 = 'PROGRESS: week 1 = calibration: set 1 over 8 -> keep it, add reps; under 5 -> ask for an easier one.';

  test('week one with the start\'s find-your-working-weight instruction and an empty load: DO names no weight to find, PROGRESS calibrates the reps (set 1 over 8 -> keep it, add reps; under 5 -> an easier exercise)', () => {
    const result = negativeNote({ instruction: FIND });
    assert.equal(result.lines.DO, DO_5_8);
    assert.equal(result.lines.PROGRESS, WEEK_ONE_5_8);
    assert.equal(result.level, 0);
    assert.doesNotMatch(result.text, /weight|kg|lb\b/i);
  });

  test('an empty load without an instruction, which R-08-010 reads as week one, renders the same lines', () => {
    const result = negativeNote({ instruction: null });
    assert.equal(result.lines.DO, DO_5_8);
    assert.equal(result.lines.PROGRESS, WEEK_ONE_5_8);
  });

  test('the short form from level 2 keeps the directions: "PROGRESS: week 1: set 1 over 8 -> keep it, more reps; under 5 -> easier variation."', () => {
    const result = negativeNote({ instruction: FIND, R: withBudget(1) });
    assert.equal(result.level, 3);
    assert.equal(result.lines.DO, 'DO: 2 x 5-8, 2 reps short. Rest 2 min.');
    assert.equal(result.lines.PROGRESS, 'PROGRESS: week 1: set 1 over 8 -> keep it, more reps; under 5 -> easier variation.');
  });

  test('with its load in force (0 added) the range reaches the cap, 5-10, and the ceiling there names no weight: "PROGRESS: all sets at 10 -> stay there; recalculate-plan looks for a next step." (short form "-> stay there.")', () => {
    const rx = negativeRx({ hi: 10, load: 0 });
    const result = negativeNote({ rx });
    assert.equal(result.lines.DO, 'DO: 2 x 5-10, stop 2 reps before failure. Rest 2 min.');
    assert.equal(result.lines.PROGRESS, 'PROGRESS: all sets at 10 -> stay there; recalculate-plan looks for a next step.');
    assert.equal(negativeNote({ rx, R: withBudget(1) }).lines.PROGRESS, 'PROGRESS: all sets at 10 -> stay there.');
    assert.equal(negativeNote({ rx: { ...rx, target: 7 } }).lines.DO, 'DO: 2 x 5-10 (aim for 7), stop 2 reps before failure. Rest 2 min.');
  });

  test('a calibrate instruction at the only load, without a load step or with one, never names a weight: set 1 over 8 keeps it and adds reps (the top rises to the cap), under 5 asks for an easier one', () => {
    const rx = negativeRx({ hi: 10, load: 0 });
    for (const step of [null, 1.25]) {
      const instruction = { kind: 'calibrate', upIfRepsAbove: 8, downIfRepsBelow: 5, rir: 2, step, unit: 'kg' };
      const result = negativeNote({ rx, instruction });
      assert.equal(result.lines.PROGRESS, 'PROGRESS: week 1 = calibration: set 1 over 8 -> keep it, add reps; under 5 -> ask for an easier one.', `step ${step}`);
      assert.doesNotMatch(result.text, /weight|kg/i, `step ${step}`);
    }
  });

  test('in no state and at no level does the note of a kit of body weight alone say to find, add or drop a weight', () => {
    const instructions = [
      null,
      FIND,
      { kind: 'find_working_weight', reps: null, rir: null },
      { kind: 'calibrate', upIfRepsAbove: 8, downIfRepsBelow: 5, rir: 2, step: null, unit: 'kg' },
      { kind: 'calibrate', upIfRepsAbove: 8, downIfRepsBelow: 5, rir: 2, step: 1.25, unit: 'kg' },
    ];
    for (const load of [null, 0]) {
      for (const instruction of instructions) {
        for (const rules of [R, withBudget(250), withBudget(1)]) {
          const note = negativeNote({ rx: negativeRx({ hi: load === null ? 8 : 10, load }), instruction, R: rules });
          const label = `load ${load}, ${JSON.stringify(instruction)}, level ${note.level}`;
          assert.doesNotMatch(note.text, /weight|kg|add one/i, label);
          assert.deepEqual(Object.keys(note.lines), ['DO', 'HOW', 'PROGRESS', 'SWAP'], label);
        }
      }
    }
  });

  test('every load kind with a grid of one load: no assistance only, one kettlebell and a bar grid whose top is its base find no weight; with the load in force the ceiling names it ("least assistance", "heaviest weight")', () => {
    const assistSlot = makeSlot({ entry: ASSISTED_PULL_UP, templateType: 'bodyweight_assisted' });
    const NO_ASSIST = { kind: 'list', unit: 'kg', loads: [0] };
    const assisted = (load, instruction) => render(assistSlot, { entry: ASSISTED_PULL_UP, rx: straightRx({ lo: 6, hi: 10, load, grid: NO_ASSIST, next: null }), instruction, swaps: ['Lat Pulldown (Cable)'] });
    const assistedWeekOne = assisted(null, { kind: 'find_working_weight', reps: 8, rir: 2 });
    assert.equal(assistedWeekOne.lines.DO, 'DO: 3 x 6-10, stop 1-2 reps before failure. Rest 2 min.');
    assert.equal(assistedWeekOne.lines.PROGRESS, 'PROGRESS: week 1 = calibration: set 1 over 10 -> keep it, add reps; under 6 -> ask for an easier one.');
    assert.equal(assisted(0, null).lines.PROGRESS, 'PROGRESS: all sets at 10 -> least assistance, so stay there; recalculate-plan looks for a next step.');

    const swing = makeEntry({ id: 'toy_kettlebell_swing', title: 'Kettlebell Swing', equipmentClass: 'kettlebell', role: 'accessory', setup: 'Feet wide, bell in front', cues: ['Hike it back', 'Snap the hips'] });
    const ONE_BELL = { kind: 'list', unit: 'kg', loads: [1600] };
    const bell = (load, instruction) => render(makeSlot({ entry: swing, restSeconds: 90 }), { entry: swing, rx: straightRx({ lo: 10, hi: 15, load, grid: ONE_BELL, next: null }), instruction, swaps: ['Hip Thrust (Barbell)'] });
    const bellWeekOne = bell(null, { kind: 'find_working_weight', reps: 12, rir: 2 });
    assert.equal(bellWeekOne.lines.DO, 'DO: 3 x 10-15, stop 1-2 reps before failure. Rest 1 min 30 s.');
    assert.equal(bellWeekOne.lines.PROGRESS, 'PROGRESS: week 1 = calibration: set 1 over 15 -> keep it, add reps; under 10 -> ask for an easier one.');
    assert.equal(bell(1600, null).lines.PROGRESS, 'PROGRESS: all sets at 15 -> heaviest weight, so stay there; recalculate-plan looks for a next step.');
    assert.equal(bell(null, null).lines.PROGRESS, 'PROGRESS: week 1 = calibration: set 1 over 15 -> keep it, add reps; under 10 -> ask for an easier one.');

    const BAR_ONLY = { kind: 'linear', unit: 'kg', base: 2000, step: 250, max: 2000 };
    const bar = render(makeSlot({ entry: BENCH_EXAMPLE }), { entry: BENCH_EXAMPLE, rx: straightRx({ load: null, grid: BAR_ONLY, next: null }), instruction: { kind: 'find_working_weight', reps: 10, rir: 2 }, swaps: EXAMPLE_SWAPS });
    assert.equal(bar.lines.DO, 'DO: 3 x 8-12, stop 1-2 reps before failure. Rest 2 min.');
    assert.equal(bar.lines.PROGRESS, 'PROGRESS: week 1 = calibration: set 1 over 12 -> keep it, add reps; under 8 -> ask for an easier one.');
  });

  test('a top set on a grid of one load calibrates over its own range; a carry, which has no reps, keeps its own line and finds no weight either', () => {
    const ONE_BAR = { kind: 'list', unit: 'kg', loads: [6000] };
    const topRx = { ...straightRx({ sets: 5, lo: 3, hi: 5, load: null, grid: ONE_BAR, next: null }), topSet: { repRange: [3, 5], target: 3 }, backoff: { sets: 4, repRange: [5, 6], load: null } };
    const top = render(makeSlot({ entry: BENCH_EXAMPLE, scheme: 'top_backoff', restSeconds: 180 }), { entry: BENCH_EXAMPLE, rx: topRx, instruction: { kind: 'find_working_weight', reps: 4, rir: 2 }, swaps: EXAMPLE_SWAPS });
    assert.equal(top.lines.DO, 'DO: 1 x 3-5 top set, then 4 x 5-6 lighter, stop 1-2 reps before failure. Rest 3 min.');
    assert.equal(top.lines.PROGRESS, 'PROGRESS: week 1 = calibration: set 1 over 5 -> keep it, add reps; under 3 -> ask for an easier one.');

    const carry = carryEntry({ id: 'toy_farmers_walk', title: 'Farmers Walk', equipmentClass: 'kettlebell', implementsCount: 2, distanceCapM: 60 });
    const rx = carryRx({ load: null, nextLoad: null, distanceM: 40, base: { sets: 3, distanceM: 40 }, grid: { kind: 'list', unit: 'kg', loads: [2400] } });
    const walk = render(carrySlot(carry), { entry: carry, rx, instruction: { kind: 'find_working_weight', reps: null, rir: null }, swaps: ['Suitcase Carry'] });
    assert.equal(walk.lines.DO, 'DO: 3 x 40 m. Rest 1 min 30 s.');
    assert.equal(walk.lines.PROGRESS, 'PROGRESS: all sets done -> add 5 m; at 60 m -> heaviest weight, so stay there; recalculate-plan looks for a next step.');
  });

  test('a grid of more than one load keeps the find-your-working-weight phrase: body weight alone is only the first load of a kit that adds weight', () => {
    const kit = { kind: 'list', unit: 'kg', loads: [0, 500, 1000] };
    const result = negativeNote({ rx: negativeRx({ grid: kit, next: null }), instruction: FIND });
    assert.equal(result.lines.DO, 'DO: 2 x 5-8, stop 2 reps before failure. Rest 2 min. Start light: find a weight for about 6 reps with 2 left.');
  });

  // V8 (10.2) proves an entry's worst case with its load class's default grid, the find-your-working-weight extra on DO
  // and the step line; a kit of body weight alone, one load, carries neither, and its PROGRESS line is the reps
  // calibration or the ceiling instead. At level 3 the note is never longer, so a note V8 lets fit still fits.
  test('at level 3 the note of a grid of one load is never longer than V8\'s find-your-working-weight note of the same entry (kg and lb, ranges 5-8, 6-10 and 12-30)', () => {
    const DEFAULT_ADDED = { kg: { kind: 'linear', unit: 'kg', base: 0, step: 125, max: null }, lb: { kind: 'linear', unit: 'lb', base: 0, step: 250, max: null } };
    const rules = withBudget(1);
    for (const unit of ['kg', 'lb']) {
      const only = { kind: 'list', unit, loads: [0] };
      for (const [lo, hi] of [[5, 8], [6, 10], [12, 30]]) {
        const label = `${unit} ${lo}-${hi}`;
        const mid = Math.floor((lo + hi) / 2);
        const find = { kind: 'find_working_weight', reps: mid, rir: 2 };
        const v8 = negativeNote({ unit, R: rules, rx: negativeRx({ lo, hi, grid: DEFAULT_ADDED[unit], next: { allSetsAt: hi, load: DEFAULT_ADDED[unit].step, restartAt: lo } }), instruction: find });
        assert.match(v8.lines.DO, /Find a weight/, `${label}: V8's variant carries the extra`);
        const fixed = [
          negativeNote({ unit, R: rules, rx: negativeRx({ lo, hi, grid: only }), instruction: find }),
          negativeNote({ unit, R: rules, rx: negativeRx({ lo, hi, load: 0, grid: only }), instruction: { kind: 'calibrate', upIfRepsAbove: hi, downIfRepsBelow: lo, rir: 2, step: null, unit } }),
          negativeNote({ unit, R: rules, rx: { ...negativeRx({ lo, hi, load: 0, grid: only }), target: hi - 1 }, instruction: null }),
        ];
        for (const note of fixed) {
          assert.equal(note.level, 3, label);
          assert.ok(note.length <= v8.length, `${label}: ${note.length} <= V8's ${v8.length} (${note.lines.PROGRESS})`);
        }
      }
    }
    // A top set on one bar load against V8's top-set variant (a 2.5 kg and a 5 lb step, the shorter step texts).
    const topSlot = makeSlot({ entry: BENCH_EXAMPLE, scheme: 'top_backoff', restSeconds: 195 });
    for (const [unit, stepC] of [['kg', 250], ['lb', 500]]) {
      const top = (grid, next) => render(topSlot, {
        entry: BENCH_EXAMPLE,
        unit,
        rx: { ...straightRx({ sets: 5, lo: 3, hi: 5, load: null, grid, next }), topSet: { repRange: [3, 5], target: 3 }, backoff: { sets: 4, repRange: [5, 6], load: null } },
        swaps: EXAMPLE_SWAPS,
        instruction: { kind: 'find_working_weight', reps: 4, rir: 2 },
        R: rules,
      });
      const v8 = top({ kind: 'linear', unit, base: 2000, step: stepC, max: null }, { allSetsAt: 5, load: 2000 + stepC, restartAt: 3 });
      const fixed = top({ kind: 'list', unit, loads: [2000] }, null);
      assert.ok(fixed.length <= v8.length, `top set ${unit}: ${fixed.length} <= V8's ${v8.length}`);
    }
  });
});

describe('renderRoutineNote under a health flag (DESIGN.md 10.3, 8.12; SRC-izquierdo-2025#3; review finding P6-03)', () => {
  const BREATHING = 'Breathe out as you lift; never hold your breath.';
  const COOLDOWN = 'Cool-down: 5 min easy.';
  const session = () => ({ key: 'A', title: 'A - Full Body', kind: 'FB', status: 'active', agreedCount: 1, userRoutineLines: [], slots: [makeSlot({ entry: BENCH_EXAMPLE })] });
  const health = (flag) => ({ screen: { heartCondition: flag, chestPainOrDizziness: false, advisedToLimit: false, pregnancy: false, recentSurgery: false }, flag, clearance: flag ? 'recommended' : 'not_needed' });
  const FULL_BODY = {
    planName: 'Full Body 3x', noteVersion: 2, fullBodyPlan: true, warmupSets: false,
  };

  test('the flag adds the breathing line after the warm-up and the cool-down after the pain rule: eight lines with the range line (D-093), 375 characters', () => {
    const result = renderRoutineNote(session(), { ...FULL_BODY, profile: { ...NEUTRAL_PROFILE, health: health(true) } });
    const lines = [
      'Full Body 3x v2.',
      'Warm-up: 5 min easy, then 2 light ramp sets before Bench Press (Barbell).',
      BREATHING,
      RANGE_LINE,
      'Missed a day? Just do the next session.',
      'Pain: mild and steady is OK; sharp, rising or lingering means stop and swap.',
      COOLDOWN,
      'General guidance, not medical advice.',
    ];
    assert.deepEqual(result.lines, lines);
    assert.equal(result.text, lines.join('\n'));
    assert.equal(result.length, 375);
    assert.equal(result.overBudget, false, 'within notes.routineBudgetChars (600)');
  });

  test('a split with warm-up sets under the flag: 358 characters, the user\'s own lines still after the generated ones and not counted', () => {
    const own = { ...session(), userRoutineLines: ['Bring the water bottle.'] };
    const result = renderRoutineNote(own, { planName: 'Upper Lower 4x', noteVersion: 7, fullBodyPlan: false, warmupSets: true, profile: { ...NEUTRAL_PROFILE, health: health(true) } });
    assert.deepEqual(result.lines, [
      'Upper Lower 4x v7.',
      'Warm-up: 5 min easy; ramp sets are in the routine.',
      BREATHING,
      RANGE_LINE,
      'Missed a day? Do the next session in order.',
      'Pain: mild and steady is OK; sharp, rising or lingering means stop and swap.',
      COOLDOWN,
      'General guidance, not medical advice.',
    ]);
    assert.equal(result.length, 358);
    assert.equal(result.text.split('\n').at(-1), 'Bring the water bottle.');
  });

  test('without the flag (false, or no health record) the note is 10.3\'s six lines (303)', () => {
    for (const profile of [{ ...NEUTRAL_PROFILE, health: health(false) }, NEUTRAL_PROFILE]) {
      const result = renderRoutineNote(session(), { ...FULL_BODY, profile });
      assert.equal(result.lines.length, 6);
      assert.ok(!result.lines.includes(BREATHING) && !result.lines.includes(COOLDOWN));
      assert.equal(result.length, 303);
    }
  });

  test('the two lines are general wording that names no condition (D-012) and read in the plan\'s language where the phrasebook translates them', () => {
    for (const line of [BREATHING, COOLDOWN]) assert.doesNotMatch(line, /heart|chest|dizz|pregnan|surgery|blood|pressure|condition/i);
    const phrasebook = localized(EN(), 'de', { 'routine.breathing': 'Beim Heben ausatmen; nie die Luft anhalten.', 'routine.cooldown': 'Ausklang: {minutes} min locker.' });
    const result = renderRoutineNote(session(), { ...FULL_BODY, phrasebook, profile: { ...NEUTRAL_PROFILE, health: health(true) } });
    assert.equal(result.lines[2], 'Beim Heben ausatmen; nie die Luft anhalten.');
    assert.equal(result.lines[6], 'Ausklang: 5 min locker.');
  });

  // D-081 (Stage 6 P6L-01): the cool-down line states time.cooldownSec in minutes, the time every session estimate
  // counts for it, so the note and the estimate cannot drift apart. Expected lines by hand from data/notes/en.json.
  test('the cool-down line states the rule\'s minutes: time.cooldownSec 600 -> "Cool-down: 10 min easy.", 60 -> "1 min"', () => {
    const flagged = { ...FULL_BODY, profile: { ...NEUTRAL_PROFILE, health: health(true) } };
    assert.equal(EN().phrases['routine.cooldown'], 'Cool-down: {minutes} min easy.');
    assert.equal(renderRoutineNote(session(), { ...flagged, R: makeRules({ 'time.cooldownSec': 600 }) }).lines[6], 'Cool-down: 10 min easy.');
    assert.equal(renderRoutineNote(session(), { ...flagged, R: makeRules({ 'time.cooldownSec': 60 }) }).lines[6], 'Cool-down: 1 min easy.');
    const ten = renderRoutineNote(session(), { ...flagged, R: makeRules({ 'time.cooldownSec': 600 }) });
    assert.equal(ten.length, 376, 'one character more than the 5-minute note (375)');
  });

  test('a translation keeps the rule\'s minutes; one that drops the placeholder falls back to the English line', () => {
    const flagged = { ...FULL_BODY, profile: { ...NEUTRAL_PROFILE, health: health(true) }, R: makeRules({ 'time.cooldownSec': 600 }) };
    const kept = localized(EN(), 'de', { 'routine.cooldown': 'Ausklang: {minutes} min locker.' });
    assert.equal(renderRoutineNote(session(), { ...flagged, phrasebook: kept }).lines[6], 'Ausklang: 10 min locker.');
    const fixed = localized(EN(), 'de', { 'routine.cooldown': 'Ausklang: 5 min locker.' });
    assert.equal(renderRoutineNote(session(), { ...flagged, phrasebook: fixed }).lines[6], 'Cool-down: 10 min easy.');
  });

  test('a cool-down time that is not a whole number of minutes, 1 or more, is refused under the flag and unread without it', () => {
    const flagged = { ...FULL_BODY, profile: { ...NEUTRAL_PROFILE, health: health(true) } };
    for (const sec of [90, 30, 0, 300.5]) {
      assert.throws(() => renderRoutineNote(session(), { ...flagged, R: makeRules({ 'time.cooldownSec': sec }) }), TypeError, String(sec));
    }
    const plain = renderRoutineNote(session(), { ...FULL_BODY, profile: NEUTRAL_PROFILE, R: makeRules({ 'time.cooldownSec': 90 }) });
    assert.equal(plain.lines.length, 6);
  });
});

// Stage 6 P6F-01 (DESIGN.md 10.1, 10.3, 8.12; D-016; PLATFORM-FACTS H-APP-5, H-RT-9; SRC-izquierdo-2025#3): the rule
// against breath-holding never lives only in the routine-level note. Under a medical reason the STOP line carries it,
// and a note that coaches bracing (setup, cue or a caution of the slot) states it on DO. Expected lines by hand from
// data/notes/en.json; lengths with node used as a calculator.
describe('the breathing rule in exercise notes (DESIGN.md 10.1, 10.3, 8.12; Stage 6 P6F-01)', () => {
  const STOP_BREATHING = 'STOP: sharp, rising or lingering pain -> stop; take the gentler swap or skip it today. Never hold your breath.';
  const BREATHE = 'Breathe out as you lift; never hold your breath.';
  const BREATHE_SHORT = 'Breathe out as you lift.';
  const SQUAT = makeEntry({
    id: 'smith_squat_toy',
    title: 'Squat (Smith Machine)',
    setup: 'Bar on upper back, feet forward',
    cues: ['Brace, then unhook', 'Sit down between the hips', 'Drive up through mid-foot'],
    cautions: [{ id: 'knee_depth_toy', region: 'knee', noteText: 'Pain-free depth.' }],
    joints: { knee: 2, hip: 1, lower_back: 1 },
  });
  const CURL = makeEntry({
    id: 'curl_toy',
    title: 'Bicep Curl (Cable)',
    setup: 'Elbows at your sides',
    cues: ['Curl without swinging', 'Lower slowly'],
    cautions: [{ id: 'trunk_brace_toy', region: 'lower_back', noteText: 'Brace the trunk, no swinging.' }],
    joints: { elbow: 1, lower_back: 1 },
  });
  const breathingProfile = (reasons, flag = false) => ({ ...NEUTRAL_PROFILE, health: { flag }, conservative: { value: reasons.length > 0, reasons } });

  test('the STOP line says never to hold the breath under the rule, and reads as before without it', () => {
    const on = render(makeSlot({ entry: BENCH_EXAMPLE }), { entry: BENCH_EXAMPLE, rx: straightRx(), swaps: EXAMPLE_SWAPS, safetyLine: true, breathing: true });
    expectNote(on, { lines: { ...EXAMPLE_LINES, STOP: STOP_BREATHING }, level: 0 });
    assert.equal(on.length, 365, '254 + 1 + 110');
    const off = render(makeSlot({ entry: BENCH_EXAMPLE }), { entry: BENCH_EXAMPLE, rx: straightRx(), swaps: EXAMPLE_SWAPS, safetyLine: true });
    assert.equal(off.lines.STOP, STOP);
  });

  test('a note without bracing keeps its DO line under the rule: the bench example', () => {
    const result = render(makeSlot({ entry: BENCH_EXAMPLE }), { entry: BENCH_EXAMPLE, rx: straightRx(), swaps: EXAMPLE_SWAPS, breathing: true });
    expectNote(result, { lines: EXAMPLE_LINES, level: 0 });
  });

  test('a cue that braces ("Brace, then unhook") puts the breathing phrase on DO under the rule, and only under it', () => {
    const slot = makeSlot({ entry: SQUAT });
    const on = render(slot, { entry: SQUAT, rx: straightRx(), swaps: EXAMPLE_SWAPS, breathing: true });
    assert.equal(on.lines.DO, `DO: 3 x 8-12, stop 1-2 reps before failure. Rest 2 min. ${BREATHE}`);
    assert.equal(on.lines.HOW, 'HOW: Bar on upper back, feet forward. Brace, then unhook. Sit down between the hips. Drive up through mid-foot.');
    assert.equal(on.level, 0);
    const off = render(slot, { entry: SQUAT, rx: straightRx(), swaps: EXAMPLE_SWAPS });
    assert.equal(off.lines.DO, 'DO: 3 x 8-12, stop 1-2 reps before failure. Rest 2 min.');
  });

  test('the phrase comes after the injury reserve and before the find-your-working-weight phrase, short from level 2', () => {
    const hold = makeEntry({ id: 'wall_sit_toy', title: 'Wall Sit', type: 'duration', setup: 'Back flat on the wall', cues: ['Brace the trunk', 'Breathe through the hold'], durationCapSec: 60, joints: { knee: 2 } });
    const holdSlot = { ...makeSlot({ entry: hold, scheme: 'duration' }), extraRir: 1 };
    const holdRx = { ...straightRx({ load: null, grid: null, next: null }), repRange: null, effort: null, durationSec: 30 };
    const result = render(holdSlot, { entry: hold, rx: holdRx, swaps: EXAMPLE_SWAPS, breathing: true });
    assert.equal(result.lines.DO, `DO: 3 x 30 s. Rest 2 min. Keep every set short of your limit. ${BREATHE}`);

    const empty = render(makeSlot({ entry: SQUAT }), { entry: SQUAT, rx: straightRx({ load: null }), swaps: EXAMPLE_SWAPS, breathing: true });
    assert.equal(empty.lines.DO, `DO: 3 x 8-12, stop 1-2 reps before failure. Rest 2 min. ${BREATHE} Start light: find a weight for about 10 reps with 2 left.`);

    const tight = render(makeSlot({ entry: SQUAT }), { entry: SQUAT, rx: straightRx({ load: null }), swaps: EXAMPLE_SWAPS, breathing: true, R: withBudget(250) });
    assert.ok(tight.level >= 2, `level ${tight.level}`);
    assert.equal(tight.lines.DO, `DO: 3 x 8-12, 1-2 reps short. Rest 2 min. ${BREATHE_SHORT} Find a weight for 10 reps, 2 left.`);
  });

  test('a caution of the slot\'s caution set that braces counts; the same caution outside the set does not', () => {
    const inSet = makeSlot({ entry: CURL, cautionIds: ['trunk_brace_toy'] });
    const on = render(inSet, { entry: CURL, rx: straightRx(), swaps: EXAMPLE_SWAPS, cautionIds: ['trunk_brace_toy'], stressByRegion: { lower_back: 1 }, breathing: true });
    assert.equal(on.lines.DO, `DO: 3 x 8-12, stop 1-2 reps before failure. Rest 2 min. ${BREATHE}`);
    const outside = render(makeSlot({ entry: CURL }), { entry: CURL, rx: straightRx(), swaps: EXAMPLE_SWAPS, breathing: true });
    assert.equal(outside.lines.DO, 'DO: 3 x 8-12, stop 1-2 reps before failure. Rest 2 min.');
  });

  test('a transient slot (no entry) has no bracing cue: its STOP line still carries the rule', () => {
    const result = render(makeSlot(), { rx: straightRx(), swaps: EXAMPLE_SWAPS, safetyLine: true, breathing: true });
    assert.equal(result.lines.DO, 'DO: 3 x 8-12, stop 1-2 reps before failure. Rest 2 min.');
    assert.equal(result.lines.STOP, STOP_BREATHING);
  });

  test('breathingRule: the health flag or any medical reason of 8.12, as isMedical of engine/plan/select.mjs reads them', () => {
    const breathingRule = exported('breathingRule');
    const isMedical = selectExport('isMedical');
    for (const reason of ['health_flag', 'pregnancy', 'recent_surgery', 'minor', 'older_beginner', 'returning', 'physical_job', 'poor_recovery', 'screen_declined']) {
      assert.equal(breathingRule(breathingProfile([reason])), isMedical([reason]), reason);
    }
    assert.equal(breathingRule(breathingProfile([], true)), true, 'a stored health flag alone');
    assert.equal(breathingRule(breathingProfile(['returning', 'poor_recovery'])), false);
    for (const profile of [null, undefined, {}, NEUTRAL_PROFILE]) assert.equal(breathingRule(profile), false);
  });

  test('the routine note says it under every medical reason; the cool-down stays with the health flag', () => {
    const session = { key: 'A', title: 'A - Full Body', kind: 'FB', status: 'active', agreedCount: 1, userRoutineLines: [], slots: [makeSlot({ entry: BENCH_EXAMPLE })] };
    const ctx = { planName: 'Full Body 3x', noteVersion: 2, fullBodyPlan: true, warmupSets: false };
    for (const reason of ['minor', 'older_beginner']) {
      const result = renderRoutineNote(session, { ...ctx, profile: breathingProfile([reason]) });
      assert.equal(result.lines[2], BREATHE, reason);
      assert.ok(!result.lines.includes('Cool-down: 5 min easy.'), `${reason}: no cool-down without the flag`);
      assert.equal(result.lines.length, 7);
    }
    const plain = renderRoutineNote(session, { ...ctx, profile: breathingProfile(['returning']) });
    assert.equal(plain.lines.length, 6);
    assert.ok(!plain.lines.includes(BREATHE));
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
