// Tests for engine/rules/load.mjs (DESIGN.md 4.8, 6b; schemas/rules.schema.json; DECISIONS D-019; REQUIREMENTS
// R-06-002). Expected values come from the design documents, never from the implementation. The fixture
// test/fixtures/engine/rules-defaults.json holds the 6b defaults; its source ids are synthetic and resolve only in
// the synthetic registry below.

import { after, before, describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { RULE_KEYS, checkRuleSources, loadRules } from '../../engine/rules/load.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const FIXTURE_FILE = path.join(REPO, 'test', 'fixtures', 'engine', 'rules-defaults.json');
const SCHEMA_FILE = path.join(REPO, 'schemas', 'rules.schema.json');
const FIXTURE = JSON.parse(fs.readFileSync(FIXTURE_FILE, 'utf8'));
const SCHEMA = JSON.parse(fs.readFileSync(SCHEMA_FILE, 'utf8'));

// DESIGN.md 6b "Keys and defaults": every key with its kind letter (E evidence-dependent, G engineering, P platform,
// B brief, O owner: a coaching value the project owner decided; R-06-001 moved progression.painBuildBackShareBp,
// D-096 (2), and progression.volumeDownSetsLess, DESIGN.md 16.4 #28, out of the engine's code).
const SECTION_6B = `
premise.loadManagement E
volume.bands E
volume.returningBandLevel E
volume.bandFloorMultiplier E
volume.credit E
volume.setWeight E
volume.goalAnchor E
volume.focusPosition E
volume.maintenancePosition B
volume.perfPositions E
volume.conservative E
volume.cardioLowerBodyPosition E
volume.sessionDirectCap E
volume.trainedMin E
volume.neglectedDirectMin E
volume.neglectedGroups B
volume.upIncrement E
frequency.minSessions E
split.table G
split.maxSessions G
split.kinds G
fullBody.anchorAccepts B
fullBody.coverage B
fullBody.minExercises B
strength.mainLiftsPerWeek E
focus.performanceExposuresPerWeek E
sets.min E
sets.max E
sets.main E
sets.perfVolumeStart E
loadReps.strengthReps E
loadReps.hypertrophyReps E
loadReps.maxReps E
loadReps.smallIsolationMaxReps E
rx.linear E
rx.topBackoff E
rx.doubleCompound E
rx.doubleIsolation E
rx.doubleSmall E
rx.trunk E
effort.rirCap P
effort.rpeToRir P
effort.hypertrophyRir E
effort.heavyCompoundMinRir E
effort.conservativeRirAdd E
effort.injuryExtraRir E
effort.healthMinRir E
effort.dropoffHard E
rest.grid P
rest.ranges E
superset.minRoundRestSec E
superset.maxFatigue E
superset.excludedMainClasses E
superset.beginnerCompoundPairs E
superset.maxSharedJointStress E
order.classes G
warmup.ramp E
warmup.minLoad G
warmup.shortCap E
time.generalWarmupSec G
time.cooldownSec G
time.warmupSetSec G
time.transitionSec G
time.setOverheadSec G
time.secPerRep G
time.unilateralSwitchSec G
time.changeoverSec G
time.carrySecPerMetre G
time.alternatingSecPerMetre G
time.margin G
balance.slack G
balance.ratios G
balance.waiver G
injury.maxStress E
injury.defaultSeverity E
injury.severityFactor E
beginner.maxSkill E
beginner.variantsPerSlot G
health.exclude E
generator.patternCaps G
generator.musclePreference G
generator.familiarityWeeks G
generator.countAutoMax G
generator.options G
generator.loadStepRank G
history.apparent E
history.prefill G
progression.loadUpSteps G
progression.targetAfterLoadUp B
progression.belowToReduce B
progression.loadDownBp E
progression.lighterToFollow E
progression.typoBand G
progression.minUsableShare G
progression.widenRir G
progression.repsCap E
progression.linear E
progression.topSet E
progression.durationStepSec G
progression.carry E
progression.stall E
progression.stallRanking E
progression.rangeChangeBufferReps G
progression.tickedAskAfter G
progression.skip G
progression.calibrationAskAfterRuns G
progression.buildBackSteps E
progression.painBuildBackShareBp O
progression.volumeDownSetsLess E
progression.proposals G
signals.window G
signals.broadDrop E
signals.stalledShareForEasyWeek G
signals.adherence E
signals.planSessionOverlap G
signals.timeCap G
signals.volumeUp G
easyWeek.effects E
easyWeek.expires E
easyWeek.plannedEveryWeeks E
easyWeek.minGapDays E
pain.reduction E
reentry.ceilingMaxDays E
strengthModel.epleyDivisor E
startingLoad.limits G
startingLoad.reliableRepsMax E
startingLoad.rir E
startingLoad.sameLoadToleranceKg G
startingLoad.window G
startingLoad.typoRatio G
startingLoad.unitSlipRatio G
startingLoad.typoReference G
startingLoad.gapKnots E
startingLoad.staleAfterDays G
startingLoad.patternActive E
startingLoad.olderAdult E
startingLoad.maxGapDiscount E
startingLoad.returningAfterDays E
startingLoad.margins E
startingLoad.jumpCap E
startingLoad.weekOne E
startingLoad.hold G
startingLoad.lbPerKg P
startingLoad.unitVote G
startingLoad.defaultGrids G
notes.exerciseBudgetChars G
notes.routineBudgetChars G
notes.hardCapChars P
notes.refreshableLabels B
notes.safetyLabels G
notes.safetyLinePlacement G
notes.forbiddenChars P
notes.markupMarkers G
sync.maxAdoptedHarderChange E
versions.retirePrefix P
`
  .trim()
  .split('\n')
  .map((line) => line.trim().split(/\s+/));

const KEYS_6B = SECTION_6B.map(([key]) => key);
const LETTER = Object.fromEntries(SECTION_6B);
const KINDS_OF_LETTER = { E: ['evidence', 'heuristic'], G: ['engineering'], P: ['platform'], B: ['brief'], O: ['owner'] };
const RECORD_FIELDS = ['value', 'unit', 'kind', 'rationale', 'sources', 'confidence', 'brief', 'facts', 'dissent'];

const VERIFIED = 'SRC-fixture-2026#1';
const UNVERIFIED = 'SRC-fixture-2026#2';
const REFUTED = 'SRC-fixture-2026#3';
const DISSENT_SOURCE = 'SRC-fixture-2025-dissent#1';

let TMP;
let STATE;
let seq = 0;

before(() => {
  TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'rules-load-test-'));
  STATE = path.join(TMP, 'state');
  fs.mkdirSync(STATE);
});

after(() => {
  fs.rmSync(TMP, { recursive: true, force: true });
});

/** The statePaths shape of DESIGN.md 4.1 with the state folders relocated, as the test harness of section 13 does. */
function pathsFor(root) {
  return {
    root,
    plans: path.join(STATE, 'plans'),
    inbox: path.join(STATE, 'plans', '_inbox'),
    cache: path.join(STATE, '.cache'),
    secrets: path.join(STATE, '.secrets'),
    tmp: path.join(STATE, '.tmp'),
  };
}

function writeText(text) {
  seq += 1;
  const file = path.join(TMP, `rules-${seq}.json`);
  fs.writeFileSync(file, text, 'utf8');
  return file;
}

const writeRules = (raw) => writeText(`${JSON.stringify(raw, null, 2)}\n`);
const load = (raw) => loadRules(pathsFor(REPO), { file: writeRules(raw) });
const loadText = (text) => loadRules(pathsFor(REPO), { file: writeText(text) });
const loadFixture = () => loadRules(pathsFor(REPO), { file: FIXTURE_FILE });

function withChange(change) {
  const raw = structuredClone(FIXTURE);
  change(raw);
  return raw;
}

/**
 * A temporary repository root holding the repository files the loader may read besides the rules file (the schema,
 * and the taxonomy that schemas/rules.schema.json says taxonomy ids are checked against), for the tests of where the
 * rules file is looked up. `taxonomy: false` leaves data/taxonomy.json out.
 */
function makeRoot(name, { taxonomy = true } = {}) {
  const root = path.join(TMP, name);
  fs.mkdirSync(root, { recursive: true });
  const files = [['schemas', 'rules.schema.json']];
  if (taxonomy) files.push(['data', 'taxonomy.json']);
  for (const [dir, file] of files) {
    const from = path.join(REPO, dir, file);
    if (!fs.existsSync(from)) continue;
    fs.mkdirSync(path.join(root, dir), { recursive: true });
    fs.copyFileSync(from, path.join(root, dir, file));
  }
  return root;
}

function canonical(value) {
  if (value === null || typeof value !== 'object') return Object.is(value, -0) ? '0' : JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`).join(',')}}`;
}

/** DESIGN.md 4.1 contentHash: "sha256:" + hex SHA-256 of the canonical JSON (keys sorted by code units). */
const expectedHash = (raw) => `sha256:${createHash('sha256').update(canonical(raw), 'utf8').digest('hex')}`;

function reverseKeys(value) {
  if (Array.isArray(value)) return value.map(reverseKeys);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).reverse().map((k) => [k, reverseKeys(value[k])]));
}

function safeJson(value) {
  try {
    return JSON.stringify(value) ?? '';
  } catch {
    return String(value);
  }
}

/**
 * The error's plain-language message (4.1) without the temporary folder and the rules file's name, whose sequence
 * number could otherwise pass for a value the message is expected to name.
 */
const messageOf = (err) => String(err?.message ?? '').split(TMP).join('').replace(/rules-\d+\.json/g, 'rules.json');

const mentions = (text, expected) => (expected instanceof RegExp ? expected.test(text) : text.includes(expected));

function catchError(fn) {
  try {
    fn();
  } catch (err) {
    return err;
  }
  return undefined;
}

/**
 * RULES_INVALID with exit 3 (section 5.1) whose message names every entry of `names`, at least one entry of `anyOf`
 * when given, and every entry of `says` (4.8: "names the key and the failed check"). `says` holds what the failed
 * check is about: a field, the bound, the offending value or id.
 */
function expectRulesInvalid(fn, { names = [], anyOf = [], says = [] } = {}) {
  const err = catchError(fn);
  assert.ok(err !== undefined, 'expected RULES_INVALID, but the rules file loaded');
  assert.ok(err instanceof Error, `an Error is thrown, got ${safeJson(err)}`);
  assert.equal(err.code, 'RULES_INVALID', `error code (message: ${err.message})`);
  assert.equal(err.exit, 3);
  const message = messageOf(err);
  for (const name of names) assert.ok(message.includes(name), `the message names "${name}": ${message}`);
  if (anyOf.length > 0) {
    assert.ok(anyOf.some((n) => message.includes(n)), `the message names one of ${anyOf.join(', ')}: ${message}`);
  }
  expectSays(message, says);
}

function expectSays(text, says) {
  for (const expected of says) assert.ok(mentions(text, expected), `the error says what failed (${expected}): ${text}`);
}

/** Runs fn and ignores the TypeError that writing to a frozen object throws in strict mode. */
function attempt(fn) {
  try {
    fn();
  } catch (err) {
    if (!(err instanceof TypeError)) throw err;
  }
}

/** A registry in the shape of data/evidence/README.md, holding only the ids the fixture and these tests cite. */
function syntheticRegistry() {
  const claim = (id, status) => ({
    id,
    claim: 'Synthetic claim for the rules-loader tests.',
    locator: 'not applicable',
    quote: null,
    confidence: 'moderate',
    applies_to: ['rules.volume'],
    dissent: null,
    status,
    status_note: `verify:fixture: synthetic ${status} claim.`,
  });
  const source = (id, claims) => ({
    id,
    citation: 'Synthetic source for the rules-loader tests.',
    url: `https://example.org/${id}`,
    doi: null,
    type: 'other',
    evidence_level: 4,
    preprint: false,
    expert: null,
    access: 'page-text',
    found_in_units: ['fixture'],
    verification: { checked_by: ['verify:fixture'], checked_on: '2026-11-21', opened: [], notes: '' },
    claims,
  });
  return {
    registry_version: '1.0.0',
    generated: '2026-11-21',
    policy: 'Synthetic registry for tests.',
    applies_to_vocabulary: ['rules.volume'],
    sources: [
      source('SRC-fixture-2025-dissent', [claim(DISSENT_SOURCE, 'verified')]),
      source('SRC-fixture-2026', [claim(VERIFIED, 'verified'), claim(UNVERIFIED, 'unverified'), claim(REFUTED, 'refuted')]),
    ],
  };
}

/**
 * R-06-002's "rules-file check": loadRules (RULES_INVALID) or checkRuleSources (a problem) must reject the file, and
 * the rejection names the key and says what failed (`says`, as in expectRulesInvalid). 4.8 does not say which of the
 * two holds each kind rule, so either is accepted.
 */
function expectRejectedByRulesCheck(raw, key, says = []) {
  const err = catchError(() => load(raw));
  if (err !== undefined) {
    assert.equal(err.code, 'RULES_INVALID', `error code (message: ${err?.message})`);
    const message = messageOf(err);
    assert.ok(message.includes(key), `the message names ${key}: ${message}`);
    expectSays(message, says);
    return;
  }
  const problems = checkRuleSources(raw, syntheticRegistry());
  assert.ok(Array.isArray(problems), 'checkRuleSources returns an array');
  assert.ok(problems.length > 0, `neither loadRules nor checkRuleSources rejected the change to ${key}`);
  const text = safeJson(problems);
  assert.ok(text.includes(key), `a problem names ${key}: ${text}`);
  expectSays(text, says);
}

/** checkRuleSources reports at least one problem; the problems name every key of `keys` and say `says`. */
function expectProblems(raw, keys, says = [], registry = syntheticRegistry()) {
  const problems = checkRuleSources(raw, registry);
  assert.ok(Array.isArray(problems), 'checkRuleSources returns an array');
  const least = Math.max(1, keys.length);
  assert.ok(problems.length >= least, `expected at least ${least} problem(s), got ${safeJson(problems)}`);
  const text = safeJson(problems);
  for (const key of keys) assert.ok(text.includes(key), `a problem names ${key}: ${text}`);
  expectSays(text, says);
}

function expectNoProblems(raw, registry = syntheticRegistry()) {
  const problems = checkRuleSources(raw, registry);
  assert.ok(Array.isArray(problems), 'checkRuleSources returns an array');
  assert.deepEqual(problems, []);
}

const param = (raw, key) => raw.parameters[key];

describe('RULE_KEYS', () => {
  // Stage 7 R-06-001 added warmup.shortCap (D-074's short-cap ramp, out of layout.mjs) after warmup.minLoad, and
  // progression.painBuildBackShareBp (decide.mjs's PAIN_BUILD_BACK_SHARE_BP) and progression.volumeDownSetsLess
  // (overlays.mjs's VOLUME_DOWN_SETS_LESS) after progression.buildBackSteps.
  test('is exactly the 155 keys of DESIGN.md 6b, in its order', () => {
    assert.equal(KEYS_6B.length, 155);
    assert.ok(Array.isArray(RULE_KEYS));
    assert.equal(RULE_KEYS.length, 155);
    assert.equal(new Set(RULE_KEYS).size, 155);
    for (const key of RULE_KEYS) assert.equal(typeof key, 'string');
    assert.deepEqual([...RULE_KEYS], KEYS_6B);
  });

  test('matches the parameters that schemas/rules.schema.json requires and allows', () => {
    const { parameters } = SCHEMA.properties;
    assert.deepEqual([...RULE_KEYS].sort(), [...parameters.required].sort());
    assert.deepEqual([...RULE_KEYS].sort(), Object.keys(parameters.properties).sort());
    assert.equal(parameters.additionalProperties, false);
  });
});

describe('the 6b defaults fixture', () => {
  test('holds exactly the 6b keys, each a full record of its kind letter: 82 E, 57 G, 8 B, 7 P, 1 O', () => {
    assert.deepEqual(Object.keys(FIXTURE.parameters).sort(), [...KEYS_6B].sort());
    const counts = { E: 0, G: 0, B: 0, P: 0, O: 0 };
    for (const [key, letter] of SECTION_6B) {
      const record = FIXTURE.parameters[key];
      assert.deepEqual(Object.keys(record).sort(), [...RECORD_FIELDS].sort(), key);
      assert.ok(KINDS_OF_LETTER[letter].includes(record.kind), `${key}: kind ${record.kind} for letter ${letter}`);
      assert.equal(SCHEMA.properties.parameters.properties[key].$ref, `#/$defs/record${letter}`, key);
      counts[letter] += 1;
    }
    assert.deepEqual(counts, { E: 82, G: 57, B: 8, P: 7, O: 1 });
  });

  test('the keys 6b added or changed carry its units', () => {
    const units = {
      'superset.excludedMainClasses': 'equipment classes',
      'superset.beginnerCompoundPairs': 'rule',
      'time.carrySecPerMetre': 's/m',
      'time.alternatingSecPerMetre': 's/m',
      'time.cooldownSec': 's',
      'startingLoad.unitSlipRatio': 'ratio',
      'progression.topSet': 'exposures, steps',
      'volume.sessionDirectCap': 'direct sets / muscle / session',
      'startingLoad.gapKnots': 'days, fraction',
      'progression.painBuildBackShareBp': 'bp of the remaining gap',
      'progression.volumeDownSetsLess': 'working sets / covered track',
    };
    for (const [key, unit] of Object.entries(units)) assert.equal(FIXTURE.parameters[key].unit, unit, key);
  });

  test('has the file header of 6b', () => {
    assert.equal(FIXTURE.schemaVersion, 1);
    assert.equal(FIXTURE.rulesVersion, '1.0.0');
    assert.equal(FIXTURE.registryVersion, '1.0.0');
    assert.equal(FIXTURE.generated, '2026-11-21');
  });

  test('the E keys the design names as unsourced are heuristic with low confidence; every other E key is evidence', () => {
    // 6b and 16.4 item 14 (premise.loadManagement), 16.1 question 2 and [PRO 9] question 2 (effort.dropoffHard).
    const heuristic = KEYS_6B.filter((key) => FIXTURE.parameters[key].kind === 'heuristic').sort();
    assert.deepEqual(heuristic, ['effort.dropoffHard', 'premise.loadManagement']);
    for (const key of heuristic) assert.equal(FIXTURE.parameters[key].confidence, 'low', key);
    for (const key of KEYS_6B.filter((k) => LETTER[k] === 'E' && !heuristic.includes(k))) {
      assert.equal(FIXTURE.parameters[key].kind, 'evidence', key);
    }
  });
});

// R-06-001: the two coaching values that lived in engine code are now rules keys of the shipped file, so tuning them
// needs no code. The build-back share is the owner's answer to D-065 (D-096 (2): half the remaining gap); the set cut
// is [PRO 2.13]'s "SET_COUNT −1" (DESIGN.md 16.4 #28). "@" is no longer banned: the gate-5 live check (2026-12-07)
// sent "3x8 @ RPE 8" in an exercise note and read it back intact (PLATFORM-FACTS H-LM-5).
describe('the shipped data/rules.json (R-06-001)', () => {
  test('holds the pain build-back share as the owner\'s 5000 bp naming D-096, the one-set cut, and bans no character', () => {
    const rules = loadRules(pathsFor(REPO));
    const share = rules.meta('progression.painBuildBackShareBp');
    assert.deepEqual([share.value, share.kind], [5000, 'owner']);
    assert.match(share.rationale, /\bD-096\b/);
    assert.ok(share.sources.length > 0 && share.confidence !== null, 'a coaching rule cites sources and records a confidence');
    assert.equal(rules.get('progression.volumeDownSetsLess'), 1);
    assert.deepEqual(rules.get('notes.forbiddenChars'), []);
  });
});

describe('loadRules on the 6b defaults', () => {
  test('version is rulesVersion and hash is contentHash of the file', () => {
    const rules = loadFixture();
    assert.equal(rules.version, '1.0.0');
    assert.match(rules.hash, /^sha256:[0-9a-f]{64}$/);
    assert.equal(rules.hash, expectedHash(FIXTURE));
  });

  test('get returns every key exactly as the file holds it', () => {
    const rules = loadFixture();
    for (const key of RULE_KEYS) assert.deepEqual(rules.get(key), FIXTURE.parameters[key].value, key);
  });

  test('meta returns every key\'s parameter record', () => {
    const rules = loadFixture();
    for (const key of RULE_KEYS) {
      const meta = rules.meta(key);
      const record = FIXTURE.parameters[key];
      for (const field of ['unit', 'kind', 'rationale', 'sources', 'confidence', 'brief', 'facts', 'dissent']) {
        assert.deepEqual(meta[field], record[field], `${key}.${field}`);
      }
    }
  });

  test('values equal the defaults written in DESIGN.md 6b and the tables it cites', () => {
    const rules = loadFixture();
    const expected = {
      'volume.bands': { beginner: [6, 10], intermediate: [10, 20], advanced: [10, 20] },
      'volume.returningBandLevel': 'beginner',
      'volume.credit': { direct: 1, indirect: 0.5 },
      'volume.maintenancePosition': 0,
      'volume.cardioLowerBodyPosition': 0,
      'volume.sessionDirectCap': { beginner: 6, intermediate: 10, advanced: 10 },
      'volume.neglectedGroups': ['rear_delts', 'upper_back', 'hamstrings', 'calves', 'trunk'],
      'fullBody.anchorAccepts': { knee: [['squat', 'single_leg']], hip: [['hinge'], ['bridge']], push: 'alternate', pull: 'alternate' },
      'loadReps.strengthReps': [1, 6],
      'loadReps.hypertrophyReps': [5, 15],
      'loadReps.maxReps': 15,
      'loadReps.smallIsolationMaxReps': 30,
      'progression.repsCap': { compound: 15, isolation: 15, smallIsolation: 30 },
      'rx.doubleCompound': { beginner: [8, 12], other: [6, 10], rirBeginner: [2, 3], rirOther: [1, 2], restSec: [150, 120], strengthMainRestSec: [180, 180] },
      'effort.rpeToRir': { 6: 4, 7: 3, '7.5': 2, 8: 2, '8.5': 1, 9: 1, '9.5': 0, 10: 0, failure: 0 },
      'rest.grid': { segments: [[0, 0, 0], [5, 120, 5], [135, 300, 15]], max: 300 },
      'rest.ranges': { compound: [120, 180], heavyStrength: [180, 300], isolation: [60, 120] },
      'superset.maxFatigue': 'medium',
      'superset.excludedMainClasses': ['barbell'],
      'superset.beginnerCompoundPairs': 'push_pull_stable_only',
      'order.classes': { perfHeavy: 0, perfExposure: 0.25, focusFirst: 0.5, focusAfterStrength: 1.5, strengthMain: 1, anchor: 2, compound: 3, isolation: 4, trunk: 5, trunkWhenAbsFocus: 4 },
      'warmup.shortCap': { maxCapMin: 30, rampSets: 1 },
      'time.setOverheadSec': 15,
      'time.secPerRep': 3,
      'time.unilateralSwitchSec': 10,
      'time.changeoverSec': 15,
      'time.carrySecPerMetre': 1,
      'time.alternatingSecPerMetre': 3,
      'time.cooldownSec': 300,
      'balance.waiver': true,
      'health.exclude': { skill: 'high', fatigue: 'high', failureTargets: false },
      'progression.loadDownBp': 9000,
      'progression.topSet': { e1rmWindow: 3, clampDownSteps: 2, clampUpSteps: 1 },
      'signals.broadDrop': { minEligible: 3, regressingShareBp: 5000, e1rmBp: 9500, minWorkouts: 2, previousExposures: 3 },
      'easyWeek.expires': { sessions: 'daysPerWeek', days: 7 },
      'reentry.ceilingMaxDays': 28,
      'progression.painBuildBackShareBp': 5000,
      'progression.volumeDownSetsLess': 1,
      'startingLoad.typoRatio': 2,
      'startingLoad.unitSlipRatio': 1.6,
      'startingLoad.gapKnots': [[21, 0], [56, 0.1], [182, 0.2], [365, 0.3]],
      'startingLoad.margins': { calibration: 0.05, calibrationCautious: 0.1, related: 0.15, reported: 0.1, variant: 0 },
      'startingLoad.lbPerKg': 2.20462,
      'notes.exerciseBudgetChars': 400,
      'notes.routineBudgetChars': 600,
      'notes.hardCapChars': 10000,
      'notes.safetyLinePlacement': 'first_fitting_generated',
      'notes.forbiddenChars': ['@'],
      'notes.markupMarkers': ['**', '__', '#', '`'],
      'versions.retirePrefix': 'RETIRED - ',
    };
    for (const [key, value] of Object.entries(expected)) assert.deepEqual(rules.get(key), value, key);

    const table = rules.get('split.table');
    assert.deepEqual(Object.keys(table).sort(), ['balanced', 'full_body', 'push_pull_legs', 'upper_lower']);
    assert.deepEqual(table.balanced.reliable['4'], ['U', 'L', 'U', 'L']);
    assert.deepEqual(table.balanced.reliable['5'], ['U', 'L', 'PUSH', 'PULL', 'LEGS']);
    assert.deepEqual(table.balanced.reliable['7'], ['PUSH', 'PULL', 'LEGS', 'PUSH', 'PULL', 'LEGS']);
    assert.deepEqual(table.balanced.unreliable['7'], ['FB', 'FB', 'FB', 'FB', 'FB', 'FB']);
    assert.deepEqual(table.full_body.reliable['7'], ['FB', 'FB', 'FB', 'FB', 'FB', 'FB', 'FB']);
    assert.deepEqual(table.upper_lower.reliable['1'], ['FB']);
    assert.deepEqual(table.push_pull_legs.reliable['2'], ['FB', 'FB']);
    assert.deepEqual(table.push_pull_legs.reliable['4'], ['PUSH', 'PULL', 'LEGS', 'FB']);

    const kinds = rules.get('split.kinds');
    assert.deepEqual(kinds.FB, { anchors: ['knee', 'hip', 'push', 'pull'], muscles: 'all' });
    assert.deepEqual(kinds.PUSH.muscles, ['chest', 'front_delts', 'side_delts', 'triceps', 'abs']);
    assert.deepEqual(kinds.PULL.muscles, ['lats', 'upper_back', 'rear_delts', 'biceps', 'traps', 'forearms', 'neck', 'abs']);

    const grids = rules.get('startingLoad.defaultGrids');
    assert.deepEqual(grids.barbell, { kg: { min: 20, step: 2.5 }, lb: { min: 45, step: 5 } });
    assert.deepEqual(grids.assistance, { kg: { min: 0, step: 5 }, lb: { min: 0, step: 10 } });
    assert.deepEqual(grids.kettlebell, { kg: [4, 6, 8, 12, 16, 20, 24, 28, 32], lb: [10, 15, 20, 25, 30, 35, 40, 45, 50, 53, 62, 70] });
    assert.deepEqual(grids.plate_held, { kg: [1.25, 2.5, 5, 10, 15, 20, 25], lb: [2.5, 5, 10, 25, 35, 45] });
    assert.equal(grids.dumbbell.kg.length, 20);
    assert.deepEqual([grids.dumbbell.kg[0], grids.dumbbell.kg[19]], [2.5, 50]);
    assert.equal(grids.dumbbell.lb.length, 24);
    assert.deepEqual([grids.dumbbell.lb[0], grids.dumbbell.lb[23]], [5, 120]);

    assert.deepEqual(rules.get('generator.musclePreference').quads, ['isolation', ['squat', 'single_leg']]);
    assert.equal(rules.meta('premise.loadManagement').kind, 'heuristic');
    assert.equal(rules.meta('premise.loadManagement').confidence, 'low');
  });

  test('get and meta refuse a key that is not a rules key, including inherited property names', () => {
    const rules = loadFixture();
    for (const key of ['volume.nope', 'volume', '', 'constructor', 'toString', '__proto__', 'hasOwnProperty']) {
      assert.throws(() => rules.get(key), undefined, `get(${JSON.stringify(key)})`);
      assert.throws(() => rules.meta(key), undefined, `meta(${JSON.stringify(key)})`);
    }
  });

  test('the Rules object and the values it hands out cannot be changed', () => {
    const rules = loadFixture();
    const bands = rules.get('volume.bands');
    attempt(() => {
      bands.beginner[0] = 99;
    });
    attempt(() => {
      bands.extra = [1, 2];
    });
    attempt(() => {
      delete bands.advanced;
    });
    assert.deepEqual(rules.get('volume.bands'), { beginner: [6, 10], intermediate: [10, 20], advanced: [10, 20] });

    const meta = rules.meta('volume.bands');
    attempt(() => {
      meta.sources.push('SRC-other-2020');
    });
    attempt(() => {
      meta.unit = 'kg';
    });
    assert.deepEqual(rules.meta('volume.bands').sources, FIXTURE.parameters['volume.bands'].sources);
    assert.equal(rules.meta('volume.bands').unit, FIXTURE.parameters['volume.bands'].unit);

    attempt(() => {
      rules.version = '9.9.9';
    });
    attempt(() => {
      rules.hash = 'sha256:0';
    });
    attempt(() => {
      rules.get = () => 'patched';
    });
    assert.equal(rules.version, '1.0.0');
    assert.equal(rules.hash, expectedHash(FIXTURE));
    assert.equal(rules.get('sets.min'), 2);
  });

  test('every call reads the file it is given (no stale result from an earlier call)', () => {
    const first = loadFixture();
    const changed = withChange((raw) => {
      param(raw, 'volume.bands').value.beginner = [8, 12];
    });
    const file = writeRules(changed);
    const second = loadRules(pathsFor(REPO), { file });
    assert.deepEqual(second.get('volume.bands').beginner, [8, 12]);
    assert.equal(second.hash, expectedHash(changed));

    const again = withChange((raw) => {
      param(raw, 'sets.min').value = 3;
    });
    fs.writeFileSync(file, `${JSON.stringify(again, null, 2)}\n`, 'utf8');
    const third = loadRules(pathsFor(REPO), { file });
    assert.equal(third.get('sets.min'), 3);
    assert.deepEqual(third.get('volume.bands').beginner, [6, 10]);

    assert.deepEqual(first.get('volume.bands').beginner, [6, 10]);
    assert.equal(loadFixture().hash, expectedHash(FIXTURE));
  });
});

describe('loadRules: finding and reading the file', () => {
  test('without opts.file it reads data/rules.json under paths.root', () => {
    const root = makeRoot('default-root');
    const raw = withChange((r) => {
      r.rulesVersion = '1.0.7';
    });
    fs.mkdirSync(path.join(root, 'data'), { recursive: true });
    fs.writeFileSync(path.join(root, 'data', 'rules.json'), `${JSON.stringify(raw, null, 2)}\n`, 'utf8');
    for (const rules of [loadRules(pathsFor(root)), loadRules(pathsFor(root), {})]) {
      assert.equal(rules.version, '1.0.7');
      assert.equal(rules.hash, expectedHash(raw));
    }
  });

  test('a relative opts.file resolves against paths.root, not the working directory', () => {
    const root = makeRoot('relative-root');
    const raw = withChange((r) => {
      r.rulesVersion = '1.0.8';
    });
    fs.mkdirSync(path.join(root, 'custom'), { recursive: true });
    fs.writeFileSync(path.join(root, 'custom', 'rules.json'), `${JSON.stringify(raw, null, 2)}\n`, 'utf8');
    const elsewhere = path.join(TMP, 'elsewhere');
    fs.mkdirSync(elsewhere, { recursive: true });
    const cwd = process.cwd();
    process.chdir(elsewhere);
    try {
      const rules = loadRules(pathsFor(root), { file: 'custom/rules.json' });
      assert.equal(rules.version, '1.0.8');
    } finally {
      process.chdir(cwd);
    }
  });

  test('the hash depends on the content only: whitespace, key order and CRLF line endings do not change it', () => {
    const texts = [
      JSON.stringify(FIXTURE),
      JSON.stringify(FIXTURE, null, '\t'),
      `${JSON.stringify(FIXTURE, null, 2).replace(/\n/g, '\r\n')}\r\n`,
      `${JSON.stringify(reverseKeys(FIXTURE), null, 1)}\n`,
    ];
    for (const text of texts) {
      const rules = loadText(text);
      assert.equal(rules.hash, expectedHash(FIXTURE));
      assert.equal(rules.version, '1.0.0');
    }
  });

  test('a changed value changes get and the hash (tunable without code)', () => {
    const raw = withChange((r) => {
      param(r, 'volume.bands').value = { beginner: [8, 12], intermediate: [12, 22], advanced: [12, 24] };
      param(r, 'notes.exerciseBudgetChars').value = 380;
    });
    const rules = load(raw);
    assert.deepEqual(rules.get('volume.bands'), { beginner: [8, 12], intermediate: [12, 22], advanced: [12, 24] });
    assert.equal(rules.get('notes.exerciseBudgetChars'), 380);
    assert.equal(rules.hash, expectedHash(raw));
    assert.notEqual(rules.hash, expectedHash(FIXTURE));
  });

  test('the hash covers the whole file: a changed rationale changes it while every value stays', () => {
    const raw = withChange((r) => {
      param(r, 'balance.slack').rationale = 'Tuned: a different reason for the same value.';
    });
    const rules = load(raw);
    assert.equal(rules.get('balance.slack'), 2);
    assert.equal(rules.meta('balance.slack').rationale, 'Tuned: a different reason for the same value.');
    assert.equal(rules.version, '1.0.0');
    assert.equal(rules.hash, expectedHash(raw));
    assert.notEqual(rules.hash, expectedHash(FIXTURE));
  });

  test('version follows rulesVersion', () => {
    const raw = withChange((r) => {
      r.rulesVersion = '1.2.3';
    });
    const rules = load(raw);
    assert.equal(rules.version, '1.2.3');
    assert.equal(rules.hash, expectedHash(raw));
  });

  test('a file that is not valid JSON is RULES_INVALID', () => {
    expectRulesInvalid(() => loadText('{"schemaVersion": 1, "rulesVersion": "1.0.0",'));
    expectRulesInvalid(() => loadText(''));
  });

  test('a missing rules file is RULES_INVALID', () => {
    expectRulesInvalid(() => loadRules(pathsFor(REPO), { file: path.join(TMP, 'no-such-rules.json') }));
  });

  test('JSON that is not a rules object fails with a rules error, not a crash', () => {
    for (const text of ['null', '[]', '"rules"', '42', '{}']) {
      const err = catchError(() => loadText(text));
      assert.ok(err !== undefined, `${text} loaded`);
      assert.ok(['RULES_INVALID', 'RULES_VERSION_UNSUPPORTED'].includes(err.code), `${text}: code ${err.code}, ${err.message}`);
      assert.equal(err.exit, 3, text);
    }
  });
});

describe('loadRules: RULES_VERSION_UNSUPPORTED', () => {
  test('a file format other than schemaVersion 1', () => {
    const err = catchError(() => load(withChange((r) => {
      r.schemaVersion = 2;
    })));
    assert.ok(err !== undefined, 'schemaVersion 2 loaded');
    assert.equal(err.code, 'RULES_VERSION_UNSUPPORTED', err.message);
    assert.equal(err.exit, 3);
  });

  test('a file of a later format is reported as unsupported, not as invalid, although its layout differs', () => {
    const err = catchError(() => load({ schemaVersion: 2, rulesVersion: '2.0.0', rules: [] }));
    assert.ok(err !== undefined, 'a schemaVersion 2 file loaded');
    assert.equal(err.code, 'RULES_VERSION_UNSUPPORTED', err.message);
    assert.equal(err.exit, 3);
  });
});

// Each case changes one thing; the error must be RULES_INVALID and its message must name `key` and, where a case
// lists them, what the failed check is about (the optional fourth element, `says` of expectRulesInvalid).
const MISSING = /missing|required|absent/i;
const INVALID = [
  // Keys (4.8: missing key, unknown key; "never fill a missing key with a default").
  ['the first key is missing', 'premise.loadManagement', (r) => delete r.parameters['premise.loadManagement'], [MISSING]],
  ['a middle key is missing', 'volume.bands', (r) => delete r.parameters['volume.bands'], [MISSING]],
  ['the last key is missing', 'versions.retirePrefix', (r) => delete r.parameters['versions.retirePrefix'], [MISSING]],
  ['the superset class exclusion is missing', 'superset.excludedMainClasses', (r) => delete r.parameters['superset.excludedMainClasses'], [MISSING]],
  ['the carry pace is missing', 'time.carrySecPerMetre', (r) => delete r.parameters['time.carrySecPerMetre'], [MISSING]],
  ['the alternating pace is missing', 'time.alternatingSecPerMetre', (r) => delete r.parameters['time.alternatingSecPerMetre'], [MISSING]],
  ['the cool-down time is missing', 'time.cooldownSec', (r) => delete r.parameters['time.cooldownSec'], [MISSING]],
  ['the unit-slip ratio is missing', 'startingLoad.unitSlipRatio', (r) => delete r.parameters['startingLoad.unitSlipRatio'], [MISSING]],
  ['an unknown key', 'volume.extraBand', (r) => {
    r.parameters['volume.extraBand'] = structuredClone(param(r, 'volume.bands'));
  }, [/unknown|not a rules key|not allowed/i]],
  ['a bare value instead of a parameter record', 'sets.min', (r) => {
    r.parameters['sets.min'] = 2;
  }],
  ['a record without its value', 'sets.min', (r) => delete param(r, 'sets.min').value, ['value']],
  ['a value of null', 'sets.max', (r) => {
    param(r, 'sets.max').value = null;
  }],

  // The parameter record (6b field table).
  ['a record without its unit', 'rest.ranges', (r) => delete param(r, 'rest.ranges').unit, ['unit']],
  ['an empty unit', 'rest.ranges', (r) => {
    param(r, 'rest.ranges').unit = '';
  }, ['unit']],
  // Text of only spaces passes the schema's minLength 1, so only the loader's own check rejects this unit, and the
  // brief clause and dissent text of only spaces further down.
  ['a unit of only spaces', 'sets.min', (r) => {
    param(r, 'sets.min').unit = '   ';
  }, ['unit']],
  ['a record with a field 6b does not define', 'sets.max', (r) => {
    param(r, 'sets.max').note = 'extra';
  }, ['note']],
  ['a record without facts', 'sets.main', (r) => delete param(r, 'sets.main').facts, ['facts']],
  ['a record without dissent', 'sets.main', (r) => delete param(r, 'sets.main').dissent, ['dissent']],
  ['a rationale over 300 characters', 'balance.slack', (r) => {
    param(r, 'balance.slack').rationale = 'x'.repeat(301);
  }, ['rationale']],
  ['a source id that is not a registry id', 'volume.credit', (r) => {
    param(r, 'volume.credit').sources = ['PMID-12345'];
  }],
  ['a source id cited twice', 'volume.credit', (r) => {
    param(r, 'volume.credit').sources = [VERIFIED, VERIFIED];
  }],
  ['a fact id that is not a PLATFORM-FACTS id', 'notes.hardCapChars', (r) => {
    param(r, 'notes.hardCapChars').facts = ['h-lm-5'];
  }],

  // Kinds and confidence (6b: E evidence or heuristic, G engineering with confidence null, P platform with facts,
  // B brief with its clause).
  ['an evidence-dependent key marked engineering', 'volume.bands', (r) => {
    param(r, 'volume.bands').kind = 'engineering';
  }, ['kind']],
  ['an engineering key marked evidence', 'time.secPerRep', (r) => {
    Object.assign(param(r, 'time.secPerRep'), { kind: 'evidence', sources: [VERIFIED], confidence: 'moderate' });
  }],
  ['a brief key marked platform', 'fullBody.coverage', (r) => {
    Object.assign(param(r, 'fullBody.coverage'), { kind: 'platform', facts: ['H-LM-1'] });
  }, ['kind']],
  ['a platform key marked brief', 'rest.grid', (r) => {
    Object.assign(param(r, 'rest.grid'), { kind: 'brief', brief: '§6 Rest' });
  }, ['kind']],
  // O: the owner's decision (R-06-001, D-096 (2)) is its own kind, and no other letter's key may claim it.
  ['an owner key marked evidence', 'progression.painBuildBackShareBp', (r) => {
    param(r, 'progression.painBuildBackShareBp').kind = 'evidence';
  }, ['kind']],
  ['an evidence-dependent key marked owner', 'volume.bands', (r) => {
    Object.assign(param(r, 'volume.bands'), { kind: 'owner', rationale: 'The owner chose it (D-096).' });
  }, ['kind']],

  // The two values R-06-001 moved out of the engine's code: a pain build-back share closes some of the gap and never
  // passes the pre-hold load ([PRO 2.14], D-096 (2)); a set cut takes at least one set off ([PRO 2.13]).
  ['a pain build-back share of 0 bp', 'progression.painBuildBackShareBp', (r) => {
    param(r, 'progression.painBuildBackShareBp').value = 0;
  }],
  ['a pain build-back share above 10,000 bp', 'progression.painBuildBackShareBp', (r) => {
    param(r, 'progression.painBuildBackShareBp').value = 10001;
  }],
  ['a pain build-back share that is not a whole number of bp', 'progression.painBuildBackShareBp', (r) => {
    param(r, 'progression.painBuildBackShareBp').value = 2500.5;
  }],
  ['a set cut of no set', 'progression.volumeDownSetsLess', (r) => {
    param(r, 'progression.volumeDownSetsLess').value = 0;
  }],
  ['a set cut of half a set', 'progression.volumeDownSetsLess', (r) => {
    param(r, 'progression.volumeDownSetsLess').value = 0.5;
  }],
  ['an unknown kind', 'sets.min', (r) => {
    param(r, 'sets.min').kind = 'opinion';
  }, ['kind']],
  ['an evidence key without a confidence', 'sets.min', (r) => {
    param(r, 'sets.min').confidence = null;
  }, ['confidence']],
  ['a confidence outside high, moderate and low', 'sets.min', (r) => {
    param(r, 'sets.min').confidence = 'certain';
  }, ['confidence']],
  ['an engineering key with a confidence', 'balance.slack', (r) => {
    param(r, 'balance.slack').confidence = 'low';
  }, ['confidence']],
  ['a brief key without its clause', 'fullBody.minExercises', (r) => {
    param(r, 'fullBody.minExercises').brief = null;
  }, ['brief']],
  ['a brief key with an empty clause', 'fullBody.minExercises', (r) => {
    param(r, 'fullBody.minExercises').brief = '';
  }, ['brief']],
  ['a brief key whose clause is only spaces', 'fullBody.coverage', (r) => {
    param(r, 'fullBody.coverage').brief = '  ';
  }, ['brief']],
  ['a platform key without a PLATFORM-FACTS id', 'startingLoad.lbPerKg', (r) => {
    param(r, 'startingLoad.lbPerKg').facts = [];
  }, ['facts']],

  // Dissent ({text, sources (at least 1)} or null).
  ['a dissent without sources', 'volume.bands', (r) => {
    param(r, 'volume.bands').dissent = { text: 'Some argue for more sets.', sources: [] };
  }, ['dissent']],
  ['a dissent whose text is only spaces', 'volume.bands', (r) => {
    param(r, 'volume.bands').dissent = { text: '  ', sources: [DISSENT_SOURCE] };
  }, ['dissent']],
  ['a dissent of two lines', 'volume.bands', (r) => {
    param(r, 'volume.bands').dissent = { text: 'Some argue\nfor more sets.', sources: [DISSENT_SOURCE] };
  }],
  ['a dissent over 300 characters', 'volume.bands', (r) => {
    param(r, 'volume.bands').dissent = { text: 'x'.repeat(301), sources: [DISSENT_SOURCE] };
  }],
  ['a dissent with an extra field', 'volume.bands', (r) => {
    param(r, 'volume.bands').dissent = { text: 'Some argue for more sets.', sources: [DISSENT_SOURCE], by: 'someone' };
  }],
  ['a dissent written as a bare string', 'volume.bands', (r) => {
    param(r, 'volume.bands').dissent = 'Some argue for more sets.';
  }],

  // Wrong type.
  ['a number written as a string', 'sets.min', (r) => {
    param(r, 'sets.min').value = '2';
  }, [/integer|number/i]],
  ['a boolean written as a string', 'balance.waiver', (r) => {
    param(r, 'balance.waiver').value = 'true';
  }],
  ['an array where an object is expected', 'volume.bands', (r) => {
    param(r, 'volume.bands').value = [6, 10];
  }, [/object/i]],
  ['a fraction where an integer is expected', 'effort.rirCap', (r) => {
    param(r, 'effort.rirCap').value = 4.5;
  }, [/integer|whole/i]],
  ['a fractional character budget', 'notes.exerciseBudgetChars', (r) => {
    param(r, 'notes.exerciseBudgetChars').value = 400.5;
  }],
  ['a number where a level name is expected', 'superset.maxFatigue', (r) => {
    param(r, 'superset.maxFatigue').value = 2;
  }],
  ['a misspelled easy-week length', 'easyWeek.expires', (r) => {
    param(r, 'easyWeek.expires').value.sessions = 'daysperweek';
  }],
  ['a session kind whose muscles are neither "all" nor a list', 'split.kinds', (r) => {
    param(r, 'split.kinds').value.FB.muscles = 'everything';
  }],
  ['a full-body anchor that is neither a pattern list nor "alternate"', 'fullBody.anchorAccepts', (r) => {
    param(r, 'fullBody.anchorAccepts').value.push = 'alternating';
  }],
  ['a session kind with an unknown anchor', 'split.kinds', (r) => {
    param(r, 'split.kinds').value.U.anchors = ['push', 'pull', 'carry'];
  }],

  // superset.excludedMainClasses (6b: a list of equipment classes; rules.schema.json: equipment-class ids of
  // data/taxonomy.json, each once), an evidence-dependent key.
  ['excluded main classes written as one class, not a list', 'superset.excludedMainClasses', (r) => {
    param(r, 'superset.excludedMainClasses').value = 'barbell';
  }, [/array|list/i]],
  ['an excluded main class that is not an equipment class', 'superset.excludedMainClasses', (r) => {
    param(r, 'superset.excludedMainClasses').value = ['barbell', 'trap_bar'];
  }, ['trap_bar']],
  ['an excluded main class listed twice', 'superset.excludedMainClasses', (r) => {
    param(r, 'superset.excludedMainClasses').value = ['barbell', 'barbell'];
  }, [/unique|repeat/i]],
  ['excluded main classes marked engineering', 'superset.excludedMainClasses', (r) => {
    Object.assign(param(r, 'superset.excludedMainClasses'), { kind: 'engineering', sources: [], confidence: null });
  }, ['kind']],
  // superset.beginnerCompoundPairs (6b: "push_pull_stable_only", or "push_pull_only" without the stability condition).
  ['a beginner compound-pair rule 6b does not define', 'superset.beginnerCompoundPairs', (r) => {
    param(r, 'superset.beginnerCompoundPairs').value = 'any_pair';
  }, ['any_pair']],
  ['a beginner compound-pair rule written as true', 'superset.beginnerCompoundPairs', (r) => {
    param(r, 'superset.beginnerCompoundPairs').value = true;
  }],
  // time.carrySecPerMetre (6b: seconds per metre, 0 or more), an engineering key.
  ['a negative carry pace', 'time.carrySecPerMetre', (r) => {
    param(r, 'time.carrySecPerMetre').value = -1;
  }, [/\b0\b/]],
  ['a carry pace written as a string', 'time.carrySecPerMetre', (r) => {
    param(r, 'time.carrySecPerMetre').value = '1';
  }, [/number/i]],
  ['a carry pace with a confidence', 'time.carrySecPerMetre', (r) => {
    param(r, 'time.carrySecPerMetre').confidence = 'low';
  }, ['confidence']],
  ['a carry pace marked evidence', 'time.carrySecPerMetre', (r) => {
    Object.assign(param(r, 'time.carrySecPerMetre'), { kind: 'evidence', sources: [VERIFIED], confidence: 'moderate' });
  }],
  // time.alternatingSecPerMetre (6b: seconds per metre of an alternating carry, 0 or more), an engineering key.
  ['a negative alternating pace', 'time.alternatingSecPerMetre', (r) => {
    param(r, 'time.alternatingSecPerMetre').value = -3;
  }, [/\b0\b/]],
  ['an alternating pace written as a string', 'time.alternatingSecPerMetre', (r) => {
    param(r, 'time.alternatingSecPerMetre').value = '3';
  }, [/number/i]],
  ['an alternating pace written as an object', 'time.alternatingSecPerMetre', (r) => {
    param(r, 'time.alternatingSecPerMetre').value = { secPerStride: 3, strideM: 1 };
  }, [/number/i]],
  ['an alternating pace with a confidence', 'time.alternatingSecPerMetre', (r) => {
    param(r, 'time.alternatingSecPerMetre').confidence = 'low';
  }, ['confidence']],
  ['an alternating pace marked evidence', 'time.alternatingSecPerMetre', (r) => {
    Object.assign(param(r, 'time.alternatingSecPerMetre'), { kind: 'evidence', sources: [VERIFIED], confidence: 'moderate' });
  }],
  // time.cooldownSec (6b, D-081: the cool-down the routine note prescribes, a whole number of minutes in seconds, at
  // least 1 minute, since the note states it in minutes), an engineering key.
  ['a cool-down of 90 s, not a whole number of minutes', 'time.cooldownSec', (r) => {
    param(r, 'time.cooldownSec').value = 90;
  }, [/whole number of minutes/, /\b90\b/]],
  ['a cool-down of 330 s, not a whole number of minutes', 'time.cooldownSec', (r) => {
    param(r, 'time.cooldownSec').value = 330;
  }, [/whole number of minutes/]],
  ['a cool-down of 0 s', 'time.cooldownSec', (r) => {
    param(r, 'time.cooldownSec').value = 0;
  }, [/60/]],
  ['a cool-down below a minute', 'time.cooldownSec', (r) => {
    param(r, 'time.cooldownSec').value = 30;
  }, [/60/]],
  ['a cool-down in half seconds', 'time.cooldownSec', (r) => {
    param(r, 'time.cooldownSec').value = 300.5;
  }],
  ['a cool-down written as a string', 'time.cooldownSec', (r) => {
    param(r, 'time.cooldownSec').value = '300';
  }],
  ['a cool-down written in minutes as an object', 'time.cooldownSec', (r) => {
    param(r, 'time.cooldownSec').value = { minutes: 5 };
  }],
  ['a cool-down with a confidence', 'time.cooldownSec', (r) => {
    param(r, 'time.cooldownSec').confidence = 'low';
  }, ['confidence']],
  ['a cool-down marked evidence', 'time.cooldownSec', (r) => {
    Object.assign(param(r, 'time.cooldownSec'), { kind: 'evidence', sources: [VERIFIED], confidence: 'moderate' });
  }],
  // startingLoad.unitSlipRatio (6b: a ratio above 1, like startingLoad.typoRatio), an engineering key.
  ['a unit-slip ratio of 1', 'startingLoad.unitSlipRatio', (r) => {
    param(r, 'startingLoad.unitSlipRatio').value = 1;
  }, [/\b1\b/]],
  ['a unit-slip ratio written as a string', 'startingLoad.unitSlipRatio', (r) => {
    param(r, 'startingLoad.unitSlipRatio').value = '1.6';
  }, [/number/i]],
  ['a unit-slip ratio with a confidence', 'startingLoad.unitSlipRatio', (r) => {
    param(r, 'startingLoad.unitSlipRatio').confidence = 'moderate';
  }, ['confidence']],
  // progression.topSet: 6b retires backoffBp, since the back-off load follows the top load by the e1RM relation
  // ([PRO 2.9]).
  ['a top-set record that still holds the retired back-off share', 'progression.topSet', (r) => {
    param(r, 'progression.topSet').value.backoffBp = 9000;
  }, ['backoffBp']],
  ['a top-set record without its e1RM window', 'progression.topSet', (r) => delete param(r, 'progression.topSet').value.e1rmWindow, ['e1rmWindow']],

  // A value written in another unit than the key's.
  ['a fraction where basis points are expected', 'progression.loadDownBp', (r) => {
    param(r, 'progression.loadDownBp').value = 0.9;
  }],
  ['a percentage where a fraction is expected', 'startingLoad.maxGapDiscount', (r) => {
    param(r, 'startingLoad.maxGapDiscount').value = 40;
  }, ['40']],
  ['a percentage where a share is expected', 'signals.adherence', (r) => {
    param(r, 'signals.adherence').value.threshold = 75;
  }, ['threshold']],

  // Out of range: the message names the bound (6b: no rep limit above 30; 7 days a week; 10,000 bp).
  ['a rep limit above 30', 'loadReps.maxReps', (r) => {
    param(r, 'loadReps.maxReps').value = 31;
  }, [/\b30\b/]],
  ['a weekly frequency of 0', 'frequency.minSessions', (r) => {
    param(r, 'frequency.minSessions').value = 0;
  }],
  ['a weekly frequency of 8', 'frequency.minSessions', (r) => {
    param(r, 'frequency.minSessions').value = 8;
  }, [/\b7\b/]],
  ['basis points above 10,000', 'progression.loadDownBp', (r) => {
    param(r, 'progression.loadDownBp').value = 10001;
  }, [/\b10,?000\b/]],
  ['a band position above 1', 'volume.goalAnchor', (r) => {
    param(r, 'volume.goalAnchor').value.mass = 1.5;
  }, ['mass']],
  ['a conservative set change above 0', 'volume.conservative', (r) => {
    param(r, 'volume.conservative').value.mainSetsDelta = 1;
  }],
  ['a medical floor factor of 0', 'volume.conservative', (r) => {
    param(r, 'volume.conservative').value.medicalFloorFactor = 0;
  }],
  ['a typo ratio of 1', 'startingLoad.typoRatio', (r) => {
    param(r, 'startingLoad.typoRatio').value = 1;
  }],
  ['a jump cap below 1', 'startingLoad.jumpCap', (r) => {
    param(r, 'startingLoad.jumpCap').value = 0.95;
  }],
  ['a "trained" threshold of 0', 'volume.trainedMin', (r) => {
    param(r, 'volume.trainedMin').value = 0;
  }],
  ['an Epley divisor of 0', 'strengthModel.epleyDivisor', (r) => {
    param(r, 'strengthModel.epleyDivisor').value = 0;
  }],
  ['a joint stress level of 4', 'effort.injuryExtraRir', (r) => {
    param(r, 'effort.injuryExtraRir').value.atStress = 4;
  }],
  ['an RPE above 10', 'startingLoad.rir', (r) => {
    param(r, 'startingLoad.rir').value.evidenceMinRpe = 10.5;
  }],
  ['reps in reserve above 4', 'rx.linear', (r) => {
    param(r, 'rx.linear').value.rir = [2, 5];
  }],
  ['a rep range starting at 0', 'rx.doubleCompound', (r) => {
    param(r, 'rx.doubleCompound').value.beginner = [0, 12];
  }],
  ['a rest above Hevy\'s 300 s', 'rx.doubleCompound', (r) => {
    param(r, 'rx.doubleCompound').value.restSec = [150, 310];
  }],
  ['a superset round rest above 300 s', 'superset.minRoundRestSec', (r) => {
    param(r, 'superset.minRoundRestSec').value = 301;
  }],
  ['more than 7 sessions', 'split.maxSessions', (r) => {
    param(r, 'split.maxSessions').value.default = 8;
  }],
  ['an empty split cell', 'split.table', (r) => {
    param(r, 'split.table').value.balanced.reliable['1'] = [];
  }],
  ['a split cell of 8 sessions', 'split.table', (r) => {
    param(r, 'split.table').value.full_body.reliable['7'] = Array(8).fill('FB');
  }],
  ['an unknown session kind', 'split.table', (r) => {
    param(r, 'split.table').value.balanced.reliable['2'] = ['FB', 'ARMS'];
  }],
  ['a split row without day 7', 'split.table', (r) => delete param(r, 'split.table').value.balanced.reliable['7']],
  ['a split table without a plan type', 'split.table', (r) => delete param(r, 'split.table').value.push_pull_legs],
  ['a linear grid without a step', 'startingLoad.defaultGrids', (r) => {
    param(r, 'startingLoad.defaultGrids').value.barbell.kg = { min: 20 };
  }],
  ['a linear grid with step 0', 'startingLoad.defaultGrids', (r) => {
    param(r, 'startingLoad.defaultGrids').value.barbell.kg = { min: 20, step: 0 };
  }],
  ['an empty list grid', 'startingLoad.defaultGrids', (r) => {
    param(r, 'startingLoad.defaultGrids').value.dumbbell.kg = [];
  }],
  ['default grids without plate_held', 'startingLoad.defaultGrids', (r) => delete param(r, 'startingLoad.defaultGrids').value.plate_held],
  ['a muscle preference list without abs', 'generator.musclePreference', (r) => delete param(r, 'generator.musclePreference').value.abs],
  ['a muscle preference key that is not a taxonomy id', 'generator.musclePreference', (r) => {
    param(r, 'generator.musclePreference').value.Front_Delts = ['isolation'];
  }],
  ['an RPE table without 7.5', 'effort.rpeToRir', (r) => delete param(r, 'effort.rpeToRir').value['7.5']],
  ['a rest grid without segments', 'rest.grid', (r) => {
    param(r, 'rest.grid').value.segments = [];
  }],
  ['a rest grid segment of two numbers', 'rest.grid', (r) => {
    param(r, 'rest.grid').value.segments = [[0, 0]];
  }],
  ['an empty warm-up ramp', 'warmup.ramp', (r) => {
    param(r, 'warmup.ramp').value.default = [];
  }],
  ['a warm-up ramp set of three numbers', 'warmup.ramp', (r) => {
    param(r, 'warmup.ramp').value.default = [[8, 50, 1]];
  }],
  // Stage 7 R-06-001: D-074's short-cap ramp and the broad drop's comparison window are rules values.
  ['the short-cap ramp is missing', 'warmup.shortCap', (r) => delete r.parameters['warmup.shortCap'], [MISSING]],
  ['a short-cap ramp without its cap', 'warmup.shortCap', (r) => delete param(r, 'warmup.shortCap').value.maxCapMin, ['maxCapMin']],
  ['a short-cap ramp of 0 sets', 'warmup.shortCap', (r) => {
    param(r, 'warmup.shortCap').value.rampSets = 0;
  }, ['rampSets']],
  ['a short-cap ramp cap of 22.5 minutes', 'warmup.shortCap', (r) => {
    param(r, 'warmup.shortCap').value.maxCapMin = 22.5;
  }, ['maxCapMin']],
  ['a broad drop without its comparison window', 'signals.broadDrop', (r) => delete param(r, 'signals.broadDrop').value.previousExposures, ['previousExposures']],
  ['a broad drop compared with 0 earlier exposures', 'signals.broadDrop', (r) => {
    param(r, 'signals.broadDrop').value.previousExposures = 0;
  }, ['previousExposures']],
  ['an order without the performance focus exposures\' class', 'order.classes', (r) => delete param(r, 'order.classes').value.perfExposure, ['perfExposure']],
  ['no safety label', 'notes.safetyLabels', (r) => {
    param(r, 'notes.safetyLabels').value = [];
  }],
  ['an unknown note label', 'notes.safetyLabels', (r) => {
    param(r, 'notes.safetyLabels').value = ['CAUTION'];
  }],
  ['a forbidden "character" of two characters', 'notes.forbiddenChars', (r) => {
    param(r, 'notes.forbiddenChars').value = ['@@'];
  }],
  ['a markup marker of four characters', 'notes.markupMarkers', (r) => {
    param(r, 'notes.markupMarkers').value = ['****'];
  }],
  ['no neglected group', 'volume.neglectedGroups', (r) => {
    param(r, 'volume.neglectedGroups').value = [];
  }],
  ['a neglected group listed twice', 'volume.neglectedGroups', (r) => {
    param(r, 'volume.neglectedGroups').value = ['calves', 'calves'];
  }],
  ['a balance ratio with a 0 term', 'balance.ratios', (r) => {
    param(r, 'balance.ratios').value.pushOverPull = [5, 0];
  }],
  ['no gap knots', 'startingLoad.gapKnots', (r) => {
    param(r, 'startingLoad.gapKnots').value = [];
  }],
  // 6b: at least three knots, since STR reads the first knot's days and the third's ([STR 2.6, 2.8, 2.13]).
  ['two gap knots, fewer than the three 6b requires', 'startingLoad.gapKnots', (r) => {
    param(r, 'startingLoad.gapKnots').value = [[21, 0], [56, 0.1]];
  }, [/\b3\b/]],
  ['a gap knot without its fraction', 'startingLoad.gapKnots', (r) => {
    param(r, 'startingLoad.gapKnots').value = [[21, 0], [56], [182, 0.2]];
  }, [/\b2\b/]],
  ['a default severity of "excluded"', 'injury.defaultSeverity', (r) => {
    param(r, 'injury.defaultSeverity').value = 'excluded';
  }],
  ['a load-up target other than "lo"', 'progression.targetAfterLoadUp', (r) => {
    param(r, 'progression.targetAfterLoadUp').value = 'hi';
  }],
  ['an empty premise statement', 'premise.loadManagement', (r) => {
    param(r, 'premise.loadManagement').value = '';
  }],
  ['an empty retire prefix', 'versions.retirePrefix', (r) => {
    param(r, 'versions.retirePrefix').value = '';
  }],

  // Taxonomy ids that the schema's pattern accepts but data/taxonomy.json does not have (rules.schema.json
  // taxonomyId: "membership is checked in code"). The message names the unknown id.
  ['a neglected group the taxonomy does not have', 'volume.neglectedGroups', (r) => {
    param(r, 'volume.neglectedGroups').value = ['rear_delts', 'wings'];
  }, ['wings']],
  ['a session kind muscle the taxonomy does not have', 'split.kinds', (r) => {
    param(r, 'split.kinds').value.PUSH.muscles = ['chest', 'pecs'];
  }, ['pecs']],
  ['a full-body anchor pattern the taxonomy does not have', 'fullBody.anchorAccepts', (r) => {
    param(r, 'fullBody.anchorAccepts').value.knee = [['squat', 'leg_press']];
  }, ['leg_press']],
  ['a muscle preference pattern the taxonomy does not have', 'generator.musclePreference', (r) => {
    param(r, 'generator.musclePreference').value.chest = ['isolation', 'push_sideways'];
  }, ['push_sideways']],
  ['a muscle preference pattern group holding a pattern the taxonomy does not have', 'generator.musclePreference', (r) => {
    param(r, 'generator.musclePreference').value.quads = ['isolation', ['squat', 'leg_press']];
  }, ['leg_press']],
  ['a muscle preference for a muscle the taxonomy does not have', 'generator.musclePreference', (r) => {
    param(r, 'generator.musclePreference').value.wings = ['isolation'];
  }, ['wings']],

  // Per-key value specs that the schema cannot express (4.8), each on a value the schema accepts.
  // rest.grid is Hevy's rest picker (H-APP-8, [GEN 2.7] "0, 5 to 120 s in 5 s steps, 135 to 300 s in 15 s steps, at
  // most 300"): a segment [from, to, step] runs from `from` up to `to` in steps of `step`, and max is its longest rest.
  ['a rest grid whose longest rest is not one of its values', 'rest.grid', (r) => {
    param(r, 'rest.grid').value.max = 301;
  }, ['301']],
  ['a rest grid segment that runs backwards', 'rest.grid', (r) => {
    param(r, 'rest.grid').value.segments = [[0, 0, 0], [120, 5, 5], [135, 300, 15]];
  }, ['segments']],
  ['a rest grid segment with step 0 between two different ends', 'rest.grid', (r) => {
    param(r, 'rest.grid').value.segments = [[0, 0, 0], [5, 120, 0], [135, 300, 15]];
  }, ['segments']],
  ['a rest grid segment whose steps never reach its end', 'rest.grid', (r) => {
    param(r, 'rest.grid').value.segments = [[0, 0, 0], [5, 120, 7], [135, 300, 15]];
  }, ['segments']],
  // warmup.ramp: light ramp sets of [reps, % of working load] that rise towards the working load (8.5).
  ['a warm-up ramp whose loads fall', 'warmup.ramp', (r) => {
    param(r, 'warmup.ramp').value.default = [[8, 70], [5, 50]];
  }, ['default']],
  ['a strength warm-up ramp whose last set is lighter than the one before', 'warmup.ramp', (r) => {
    param(r, 'warmup.ramp').value.strengthMain = [[8, 50], [5, 70], [3, 60]];
  }, ['strengthMain']],
  ['a warm-up set at the working load', 'warmup.ramp', (r) => {
    param(r, 'warmup.ramp').value.default = [[5, 100]];
  }, ['100']],
  ['a warm-up set of 0 reps', 'warmup.ramp', (r) => {
    param(r, 'warmup.ramp').value.default = [[0, 50]];
  }, [/rep/i]],
  // startingLoad.gapKnots: [STR 2.7] "piecewise linear through (21, 0), (56, 0.10), ...", a discount fraction by days.
  ['gap knots out of day order', 'startingLoad.gapKnots', (r) => {
    param(r, 'startingLoad.gapKnots').value = [[56, 0.1], [21, 0], [182, 0.2]];
  }, ['21']],
  ['two gap knots on the same day', 'startingLoad.gapKnots', (r) => {
    param(r, 'startingLoad.gapKnots').value = [[21, 0], [21, 0.1], [182, 0.2]];
  }, ['21']],
  ['a gap discount above 1', 'startingLoad.gapKnots', (r) => {
    param(r, 'startingLoad.gapKnots').value = [[21, 0], [56, 1.5], [182, 0.2]];
  }, ['1.5']],
  // startingLoad.defaultGrids: [STR 3.1] scales of loads, in C: whole hundredths of the unit (4.7, [PRO 2.2]).
  ['a list grid whose loads fall', 'startingLoad.defaultGrids', (r) => {
    param(r, 'startingLoad.defaultGrids').value.dumbbell.kg = [5, 2.5];
  }, ['dumbbell']],
  ['a list grid load that is not whole hundredths', 'startingLoad.defaultGrids', (r) => {
    param(r, 'startingLoad.defaultGrids').value.dumbbell.kg = [2.505, 5];
  }, ['2.505']],
  ['a linear grid step that is not whole hundredths', 'startingLoad.defaultGrids', (r) => {
    param(r, 'startingLoad.defaultGrids').value.barbell.lb = { min: 45, step: 2.555 };
  }, ['2.555']],
  ['a linear grid whose highest load is below its lowest', 'startingLoad.defaultGrids', (r) => {
    param(r, 'startingLoad.defaultGrids').value.barbell.kg = { min: 20, step: 2.5, max: 10 };
  }, ['barbell']],
  // split.table: [GEN 2.3] one session per training day at most (7 days give 6 sessions, DAYS_CAPPED).
  ['a split cell with more sessions than training days', 'split.table', (r) => {
    param(r, 'split.table').value.balanced.reliable['2'] = ['FB', 'FB', 'FB'];
  }, ['balanced']],

  // A [lo, hi] pair with lo above hi (rules.schema.json numPair and repPair: "lo <= hi is checked in code"); the
  // describe block "every range of 6b" below covers the other pairs.
  ['a volume band whose floor is above its ceiling', 'volume.bands', (r) => {
    param(r, 'volume.bands').value.beginner = [10, 6];
  }, [/\b10\b/, /\b6\b/]],
  ['a hypertrophy rep range written high to low', 'loadReps.hypertrophyReps', (r) => {
    param(r, 'loadReps.hypertrophyReps').value = [15, 5];
  }],
  ['a back-off rep range written high to low', 'rx.topBackoff', (r) => {
    param(r, 'rx.topBackoff').value.backoff = [6, 5];
  }],
  ['an isolation rep range written high to low', 'rx.doubleIsolation', (r) => {
    param(r, 'rx.doubleIsolation').value.reps = [15, 10];
  }],

  // The file header.
  ['a rulesVersion that is not MAJOR.MINOR.PATCH', 'rulesVersion', (r) => {
    r.rulesVersion = '1.0';
  }],
  ['a rulesVersion with a leading zero', 'rulesVersion', (r) => {
    r.rulesVersion = '01.0.0';
  }],
  ['a registryVersion that is not MAJOR.MINOR.PATCH', 'registryVersion', (r) => {
    r.registryVersion = 'v1.0.0';
  }],
  ['a generated date with month 13', 'generated', (r) => {
    r.generated = '2026-13-01';
  }],
  // The schema's date pattern accepts these two; rules.schema.json's date is a "Calendar date", which they are not.
  ['a generated date of 30 February', 'generated', (r) => {
    r.generated = '2026-02-30';
  }, ['2026-02-30']],
  ['a generated date of 29 February in a year that is not a leap year', 'generated', (r) => {
    r.generated = '2026-02-29';
  }, ['2026-02-29']],
  ['no generated date', 'generated', (r) => delete r.generated],
  ['a top-level field 6b does not define', 'comment', (r) => {
    r.comment = 'tuned by hand';
  }],
  ['no parameters', 'parameters', (r) => delete r.parameters],
  ['parameters written as a list', 'parameters', (r) => {
    r.parameters = Object.values(r.parameters);
  }],
];

describe('loadRules: RULES_INVALID names the key and the failed check', () => {
  for (const [name, key, change, says = []] of INVALID) {
    test(`${name} (${key})`, () => {
      expectRulesInvalid(() => load(withChange(change)), { names: [key], says });
    });
  }
});

/** The fixture with the value at `at` inside `key`'s value replaced (`at` empty: the whole value). */
function withValueAt(key, at, value) {
  return withChange((r) => {
    if (at.length === 0) {
      param(r, key).value = value;
      return;
    }
    let node = param(r, key).value;
    for (const segment of at.slice(0, -1)) node = node[segment];
    node[at.at(-1)] = value;
  });
}

// Every range of 6b, with its default and the same range written high to low: numPair and repPair ("lo <= hi is
// checked in code"), rirPair ("[min, max] reps in reserve"), rest.ranges' restPair ("[lo, hi] for rest.ranges") and
// rx.trunk.seconds ("hold range in seconds").
const RANGES = [
  ['volume.bands', ['beginner'], [6, 10]],
  ['volume.bands', ['intermediate'], [10, 20]],
  ['volume.bands', ['advanced'], [10, 20]],
  ['loadReps.strengthReps', [], [1, 6]],
  ['loadReps.hypertrophyReps', [], [5, 15]],
  ['rx.linear', ['rir'], [2, 3]],
  ['rx.topBackoff', ['top'], [3, 5]],
  ['rx.topBackoff', ['backoff'], [5, 6]],
  ['rx.topBackoff', ['topRir'], [1, 2]],
  ['rx.topBackoff', ['backoffRir'], [2, 3]],
  ['rx.doubleCompound', ['beginner'], [8, 12]],
  ['rx.doubleCompound', ['other'], [6, 10]],
  ['rx.doubleCompound', ['rirBeginner'], [2, 3]],
  ['rx.doubleCompound', ['rirOther'], [1, 2]],
  ['rx.doubleIsolation', ['reps'], [10, 15]],
  ['rx.doubleIsolation', ['rirBeginner'], [2, 3]],
  ['rx.doubleIsolation', ['rirOther'], [1, 2]],
  ['rx.doubleIsolation', ['rirFailureLowRisk'], [0, 2]],
  ['rx.doubleSmall', ['reps'], [12, 20]],
  ['rx.trunk', ['reps'], [10, 15]],
  ['rx.trunk', ['seconds'], [30, 45]],
  ['rx.trunk', ['rirBeginner'], [2, 3]],
  ['rx.trunk', ['rirOther'], [1, 2]],
  ['effort.hypertrophyRir', [], [0, 3]],
  ['rest.ranges', ['compound'], [120, 180]],
  ['rest.ranges', ['heavyStrength'], [180, 300]],
  ['rest.ranges', ['isolation'], [60, 120]],
];

// Every rx rest of 6b, written [default, low] (6b rx.linear's unit "s (default, low)"; [GEN 2.7] "Rest default / low"),
// with its default and a rest whose low end lies above the default: the low end is what the time-saving allocation
// mode uses ([GEN 2.9] mode 2: "every rest at the low end of its range"), so it is never longer than the default.
const RESTS = [
  ['rx.linear', ['restSec', 'reps5'], [180, 180], [180, 195]],
  ['rx.linear', ['restSec', 'other'], [150, 120], [120, 150]],
  ['rx.topBackoff', ['restSec'], [180, 180], [180, 195]],
  ['rx.doubleCompound', ['restSec'], [150, 120], [120, 150]],
  ['rx.doubleCompound', ['strengthMainRestSec'], [180, 180], [180, 195]],
  ['rx.doubleIsolation', ['restSec'], [90, 60], [60, 90]],
  ['rx.doubleSmall', ['restSec'], [75, 60], [60, 75]],
  ['rx.trunk', ['restSec'], [60, 60], [60, 75]],
];

const valueAt = (raw, key, at) => at.reduce((node, segment) => node[segment], param(raw, key).value);
/** Matches `n` as a number of its own: not part of "10", "1.5" or "6b". */
const numberIn = (n) => new RegExp(`(?<![\\w.])${String(n).replace('.', '\\.')}(?!\\w|\\.\\d)`);

describe('loadRules: every range of 6b written high to low, and every rx rest whose low end is above its default', () => {
  test('the fixture holds the 6b default of each range and rest listed here', () => {
    for (const [key, at, pair] of RANGES) assert.deepEqual(valueAt(FIXTURE, key, at), pair, `${key} ${at.join('.')}`);
    for (const [key, at, pair] of RESTS) assert.deepEqual(valueAt(FIXTURE, key, at), pair, `${key} ${at.join('.')}`);
  });

  for (const [key, at, [lo, hi]] of RANGES) {
    test(`${key} ${at.join('.') || 'value'} written [${hi}, ${lo}] is RULES_INVALID naming both bounds`, () => {
      const raw = withValueAt(key, at, [hi, lo]);
      expectRulesInvalid(() => load(raw), { names: [key], says: [numberIn(hi), numberIn(lo)] });
    });
  }

  for (const [key, at, , bad] of RESTS) {
    test(`${key} ${at.join('.')} written [${bad.join(', ')}] (low above default) is RULES_INVALID naming both`, () => {
      expectRulesInvalid(() => load(withValueAt(key, at, bad)), { names: [key], says: bad.map(numberIn) });
    });
  }

  test('a range whose bounds are equal, and a rest whose low end equals its default, load', () => {
    const raw = withChange((r) => {
      param(r, 'rest.ranges').value.isolation = [90, 90];
      param(r, 'rx.trunk').value.seconds = [30, 30];
      param(r, 'rx.doubleIsolation').value.restSec = [90, 90];
    });
    const rules = load(raw);
    assert.deepEqual(rules.get('rest.ranges').isolation, [90, 90]);
    assert.deepEqual(rules.get('rx.trunk').seconds, [30, 30]);
    assert.deepEqual(rules.get('rx.doubleIsolation').restSec, [90, 90]);
  });
});

describe('loadRules: the taxonomy that the taxonomy ids are checked against', () => {
  test('a valid rules file whose root has no data/taxonomy.json does not load: exit 3, naming the taxonomy', () => {
    const root = makeRoot('bare-root', { taxonomy: false });
    const err = catchError(() => loadRules(pathsFor(root), { file: FIXTURE_FILE }));
    assert.ok(err !== undefined, 'the rules file loaded although its taxonomy ids could not be checked');
    assert.ok(['TAXONOMY_INVALID', 'RULES_INVALID'].includes(err.code), `code ${err.code}: ${err.message}`);
    assert.equal(err.exit, 3);
    assert.match(messageOf(err), /taxonomy/i);
  });

  test('the same file loads under a root that has data/taxonomy.json', () => {
    const root = makeRoot('root-with-tax');
    const rules = loadRules(pathsFor(root), { file: FIXTURE_FILE });
    assert.equal(rules.hash, expectedHash(FIXTURE));
  });
});

describe('loadRules: cross-key checks at load (4.8)', () => {
  test('a compound reps cap above loadReps.maxReps', () => {
    expectRulesInvalid(() => load(withChange((r) => {
      param(r, 'progression.repsCap').value.compound = 16;
    })), { names: ['repsCap'] });
  });

  test('an isolation reps cap above loadReps.maxReps, although below the small-isolation limit', () => {
    expectRulesInvalid(() => load(withChange((r) => {
      param(r, 'progression.repsCap').value.isolation = 20;
    })), { names: ['repsCap'] });
  });

  test('a small-isolation reps cap above loadReps.smallIsolationMaxReps', () => {
    expectRulesInvalid(() => load(withChange((r) => {
      param(r, 'loadReps.smallIsolationMaxReps').value = 25;
    })), { anyOf: ['repsCap', 'loadReps.smallIsolationMaxReps'] });
  });

  test('loadReps.maxReps lowered below the default compound and isolation caps', () => {
    expectRulesInvalid(() => load(withChange((r) => {
      param(r, 'loadReps.maxReps').value = 12;
    })), { anyOf: ['repsCap', 'loadReps.maxReps'] });
  });

  // 4.8: startingLoad.unitSlipRatio is below startingLoad.lbPerKg, since at or above it the typo guard's upward test
  // lets pounds logged as kilograms through ([STR 2.6] E2; a safety check). The schema accepts each value these tests
  // use, so only the cross-key check refuses them.
  test('a unit-slip ratio of 2.3, above startingLoad.lbPerKg (2.20462), is refused naming the key and both values', () => {
    const raw = withChange((r) => {
      param(r, 'startingLoad.unitSlipRatio').value = 2.3;
    });
    expectRulesInvalid(() => load(raw), {
      names: ['startingLoad.unitSlipRatio', 'startingLoad.lbPerKg'],
      says: [numberIn(2.3), numberIn(2.20462)],
    });
    const err = catchError(() => load(raw));
    assert.equal(err.details.key, 'startingLoad.unitSlipRatio');
    assert.equal(err.details.count, 1);
  });

  test('a unit-slip ratio equal to startingLoad.lbPerKg is refused', () => {
    expectRulesInvalid(() => load(withChange((r) => {
      param(r, 'startingLoad.unitSlipRatio').value = 2.20462;
    })), { names: ['startingLoad.unitSlipRatio'], says: [numberIn(2.20462)] });
  });

  test('startingLoad.lbPerKg set to the unit-slip ratio or below it', () => {
    for (const lbPerKg of [1.6, 1.5]) {
      expectRulesInvalid(() => load(withChange((r) => {
        param(r, 'startingLoad.lbPerKg').value = lbPerKg;
      })), { anyOf: ['startingLoad.unitSlipRatio', 'startingLoad.lbPerKg'], says: [numberIn(lbPerKg)] });
    }
  });

  // D-074 (Stage 7 R-06-001): at a short cap the routine note describes a shorter ramp than warmup.ramp.default, never a
  // longer one; the schema accepts 3 sets, so only the cross-key check refuses them.
  test('a short-cap ramp of 3 sets, longer than warmup.ramp.default (2), is refused naming both keys', () => {
    const raw = withChange((r) => {
      param(r, 'warmup.shortCap').value.rampSets = 3;
    });
    expectRulesInvalid(() => load(raw), { names: ['warmup.shortCap', 'warmup.ramp'], says: [/\b3\b/, /\b2\b/] });
    const err = catchError(() => load(raw));
    assert.equal(err.details.key, 'warmup.shortCap');
    assert.equal(err.details.check, 'SHORT_CAP_RAMP');
  });

  test('a short-cap ramp as long as warmup.ramp.default loads (it shortens nothing)', () => {
    const rules = load(withChange((r) => {
      param(r, 'warmup.shortCap').value.rampSets = 2;
    }));
    assert.deepEqual(rules.get('warmup.shortCap'), { maxCapMin: 30, rampSets: 2 });
  });

  // 4.8 does not list "the rules texts the notes use". The note labels (DO, PROGRESS, STOP) are such texts; the free
  // texts premise.loadManagement and versions.retirePrefix may be read as such too. "O", "OP" and "RE" occur in the
  // labels and "-", "RE" and "Mos" in the free texts (and in no other rules value), so each case must fail whichever
  // of these sets the loader checks.
  const NOTE_TEXT_KEYS = ['notes.refreshableLabels', 'notes.safetyLabels', 'premise.loadManagement', 'versions.retirePrefix'];

  test('a forbidden-character list that bans a character of a rules text the notes use', () => {
    expectRulesInvalid(() => load(withChange((r) => {
      param(r, 'notes.forbiddenChars').value = ['@', 'O', '-'];
    })), { anyOf: ['notes.forbiddenChars', ...NOTE_TEXT_KEYS] });
  });

  test('a markup-marker list that names a sequence of a rules text the notes use', () => {
    expectRulesInvalid(() => load(withChange((r) => {
      param(r, 'notes.markupMarkers').value = ['**', '__', '#', '`', 'OP', 'RE', 'Mos'];
    })), { anyOf: ['notes.markupMarkers', ...NOTE_TEXT_KEYS] });
  });
});

describe('loadRules: valid edge values load', () => {
  const VALID = [
    ['reps caps equal to lowered limits', (r) => {
      param(r, 'loadReps.maxReps').value = 12;
      param(r, 'loadReps.smallIsolationMaxReps').value = 20;
      param(r, 'loadReps.hypertrophyReps').value = [5, 12];
      param(r, 'rx.doubleIsolation').value.reps = [10, 12];
      param(r, 'rx.trunk').value.reps = [10, 12];
      param(r, 'progression.repsCap').value = { compound: 12, isolation: 12, smallIsolation: 20 };
    }, (rules) => assert.deepEqual(rules.get('progression.repsCap'), { compound: 12, isolation: 12, smallIsolation: 20 })],
    ['a small-isolation reps cap above loadReps.maxReps but within its own limit', (r) => {
      param(r, 'progression.repsCap').value.smallIsolation = 20;
    }, (rules) => assert.equal(rules.get('progression.repsCap').smallIsolation, 20)],
    ['the largest rep limit, 30', (r) => {
      param(r, 'loadReps.maxReps').value = 30;
    }, (rules) => assert.equal(rules.get('loadReps.maxReps'), 30)],
    ['a frequency of 1 and of 7', (r) => {
      param(r, 'frequency.minSessions').value = 7;
      param(r, 'focus.performanceExposuresPerWeek').value = 1;
    }, (rules) => assert.deepEqual([rules.get('frequency.minSessions'), rules.get('focus.performanceExposuresPerWeek')], [7, 1])],
    ['basis points of 10,000', (r) => {
      param(r, 'progression.loadDownBp').value = 10000;
    }, (rules) => assert.equal(rules.get('progression.loadDownBp'), 10000)],
    ['a band position of 1', (r) => {
      param(r, 'volume.goalAnchor').value.mass = 1;
    }, (rules) => assert.equal(rules.get('volume.goalAnchor').mass, 1)],
    ['a rationale of exactly 300 characters', (r) => {
      param(r, 'balance.slack').rationale = 'y'.repeat(300);
    }, (rules) => assert.equal(rules.meta('balance.slack').rationale.length, 300)],
    ['a pair whose bounds are equal', (r) => {
      param(r, 'loadReps.strengthReps').value = [5, 5];
      param(r, 'volume.bands').value.advanced = [20, 20];
    }, (rules) => assert.deepEqual(rules.get('loadReps.strengthReps'), [5, 5])],
    ['an easy week of a fixed number of sessions', (r) => {
      param(r, 'easyWeek.expires').value.sessions = 3;
    }, (rules) => assert.equal(rules.get('easyWeek.expires').sessions, 3)],
    ['a barbell grid given as a list of loads', (r) => {
      param(r, 'startingLoad.defaultGrids').value.barbell.kg = [20, 22.5, 25];
    }, (rules) => assert.deepEqual(rules.get('startingLoad.defaultGrids').barbell.kg, [20, 22.5, 25])],
    ['a muscle preference for a minor muscle a focus may promote', (r) => {
      param(r, 'generator.musclePreference').value.front_delts = ['isolation'];
    }, (rules) => assert.deepEqual(rules.get('generator.musclePreference').front_delts, ['isolation'])],
    ['a dissent with its source', (r) => {
      param(r, 'volume.bands').dissent = { text: 'Some argue for more sets.', sources: [DISSENT_SOURCE] };
    }, (rules) => assert.deepEqual(rules.meta('volume.bands').dissent, { text: 'Some argue for more sets.', sources: [DISSENT_SOURCE] })],
    ['an evidence-dependent key turned heuristic with low confidence and an unverified claim', (r) => {
      Object.assign(param(r, 'volume.bands'), {
        kind: 'heuristic',
        confidence: 'low',
        sources: [UNVERIFIED],
        rationale: 'Unverified: no verified registry source yet, so a heuristic with low confidence.',
      });
    }, (rules) => assert.equal(rules.meta('volume.bands').kind, 'heuristic')],
    ['a platform key with a confidence', (r) => {
      param(r, 'startingLoad.lbPerKg').confidence = 'high';
    }, (rules) => assert.equal(rules.meta('startingLoad.lbPerKg').confidence, 'high')],
    ['a generated date of 29 February in a leap year', (r) => {
      r.generated = '2024-02-29';
    }, (rules) => assert.equal(rules.version, '1.0.0')],
    ['a unit-slip ratio just below startingLoad.lbPerKg', (r) => {
      param(r, 'startingLoad.unitSlipRatio').value = 2.2;
    }, (rules) => assert.equal(rules.get('startingLoad.unitSlipRatio'), 2.2)],
    ['a unit-slip ratio below a raised startingLoad.lbPerKg', (r) => {
      param(r, 'startingLoad.unitSlipRatio').value = 2.3;
      param(r, 'startingLoad.lbPerKg').value = 2.5;
    }, (rules) => assert.deepEqual([rules.get('startingLoad.unitSlipRatio'), rules.get('startingLoad.lbPerKg')], [2.3, 2.5])],
    ['no excluded main class (every main entry may pair under the other rules)', (r) => {
      param(r, 'superset.excludedMainClasses').value = [];
    }, (rules) => assert.deepEqual(rules.get('superset.excludedMainClasses'), [])],
    ['several excluded main classes', (r) => {
      param(r, 'superset.excludedMainClasses').value = ['barbell', 'smith', 'kettlebell'];
    }, (rules) => assert.deepEqual(rules.get('superset.excludedMainClasses'), ['barbell', 'smith', 'kettlebell'])],
    ['excluded main classes kept as a heuristic with low confidence', (r) => {
      Object.assign(param(r, 'superset.excludedMainClasses'), {
        kind: 'heuristic',
        confidence: 'low',
        sources: [UNVERIFIED],
        rationale: 'Unverified: no verified registry source yet, so a heuristic with low confidence.',
      });
    }, (rules) => assert.equal(rules.meta('superset.excludedMainClasses').kind, 'heuristic')],
    ['the beginner compound-pair rule without the stability condition', (r) => {
      param(r, 'superset.beginnerCompoundPairs').value = 'push_pull_only';
    }, (rules) => assert.equal(rules.get('superset.beginnerCompoundPairs'), 'push_pull_only')],
    ['a carry pace of 0', (r) => {
      param(r, 'time.carrySecPerMetre').value = 0;
    }, (rules) => assert.equal(rules.get('time.carrySecPerMetre'), 0)],
    ['a carry pace of 1.5 s per metre', (r) => {
      param(r, 'time.carrySecPerMetre').value = 1.5;
    }, (rules) => assert.equal(rules.get('time.carrySecPerMetre'), 1.5)],
    ['an alternating pace of 0', (r) => {
      param(r, 'time.alternatingSecPerMetre').value = 0;
    }, (rules) => assert.equal(rules.get('time.alternatingSecPerMetre'), 0)],
    ['an alternating pace of 2.5 s per metre, beside the carry pace unchanged', (r) => {
      param(r, 'time.alternatingSecPerMetre').value = 2.5;
    }, (rules) => assert.deepEqual([rules.get('time.alternatingSecPerMetre'), rules.get('time.carrySecPerMetre')], [2.5, 1])],
    ['a cool-down of one minute, the shortest whole number of minutes', (r) => {
      param(r, 'time.cooldownSec').value = 60;
    }, (rules) => assert.equal(rules.get('time.cooldownSec'), 60)],
    ['a cool-down of 10 minutes', (r) => {
      param(r, 'time.cooldownSec').value = 600;
    }, (rules) => assert.equal(rules.get('time.cooldownSec'), 600)],
    ['exactly three gap knots', (r) => {
      param(r, 'startingLoad.gapKnots').value = [[21, 0], [56, 0.1], [182, 0.2]];
    }, (rules) => assert.deepEqual(rules.get('startingLoad.gapKnots'), [[21, 0], [56, 0.1], [182, 0.2]])],
    ['a pain build-back share of 1 bp (the one-step minimum carries it)', (r) => {
      param(r, 'progression.painBuildBackShareBp').value = 1;
    }, (rules) => assert.equal(rules.get('progression.painBuildBackShareBp'), 1)],
    ['a pain build-back share of 10,000 bp (straight back, D-065 option (c))', (r) => {
      param(r, 'progression.painBuildBackShareBp').value = 10000;
    }, (rules) => assert.equal(rules.get('progression.painBuildBackShareBp'), 10000)],
    ['a set cut of 2 sets', (r) => {
      param(r, 'progression.volumeDownSetsLess').value = 2;
    }, (rules) => assert.equal(rules.get('progression.volumeDownSetsLess'), 2)],
    ['no forbidden character (the gate-5 live check found none that breaks a note)', (r) => {
      param(r, 'notes.forbiddenChars').value = [];
    }, (rules) => assert.deepEqual(rules.get('notes.forbiddenChars'), [])],
    ['a forbidden character and a markup marker that no rules text uses', (r) => {
      param(r, 'notes.forbiddenChars').value = ['@', '~'];
      param(r, 'notes.markupMarkers').value = ['**', '__', '#', '`', '~~'];
    }, (rules) => {
      assert.deepEqual(rules.get('notes.forbiddenChars'), ['@', '~']);
      assert.deepEqual(rules.get('notes.markupMarkers'), ['**', '__', '#', '`', '~~']);
    }],
  ];

  for (const [name, change, check] of VALID) {
    test(name, () => {
      const raw = withChange(change);
      const rules = load(raw);
      check(rules);
      assert.equal(rules.hash, expectedHash(raw));
    });
  }
});

describe('the rules-file check of sources, confidence and rationale (R-06-002, D-019)', () => {
  const SOURCES = /source|cite/i;

  test('an evidence key that cites no source', () => {
    expectRejectedByRulesCheck(withChange((r) => {
      param(r, 'volume.credit').sources = [];
    }), 'volume.credit', [SOURCES]);
  });

  test('a heuristic key that cites no source (D-019: kinds evidence, heuristic and brief cite registry sources)', () => {
    expectRejectedByRulesCheck(withChange((r) => {
      param(r, 'effort.dropoffHard').sources = [];
    }), 'effort.dropoffHard', [SOURCES]);
  });

  test('a brief key that cites no source (D-019)', () => {
    expectRejectedByRulesCheck(withChange((r) => {
      param(r, 'fullBody.coverage').sources = [];
    }), 'fullBody.coverage', [SOURCES]);
  });

  test('a heuristic key whose confidence is not low', () => {
    expectRejectedByRulesCheck(withChange((r) => {
      param(r, 'premise.loadManagement').confidence = 'moderate';
    }), 'premise.loadManagement', ['confidence']);
  });

  test('a heuristic key without a rationale', () => {
    expectRejectedByRulesCheck(withChange((r) => {
      param(r, 'effort.dropoffHard').rationale = '';
    }), 'effort.dropoffHard', ['rationale']);
  });

  // 6b: a heuristic is "an evidence question without a verified source", and its rationale "says so"; the premise row
  // and 16.4 item 14 call this "labelled unverified" (R-02-024, R-05-052). These rationales are not empty, but two say
  // nothing of the kind and one says the opposite.
  const UNLABELLED_HEURISTICS = [
    ['a heuristic key whose rationale does not say the value is unverified', 'premise.loadManagement', (r) => {
      param(r, 'premise.loadManagement').rationale = 'Chosen from common coaching practice.';
    }],
    ['a heuristic key whose rationale calls the value verified', 'effort.dropoffHard', (r) => {
      param(r, 'effort.dropoffHard').rationale = 'Verified in coaching practice; a common threshold.';
    }],
    ['an evidence-dependent key turned heuristic whose rationale does not say the value is unverified', 'volume.bands', (r) => {
      Object.assign(param(r, 'volume.bands'), {
        kind: 'heuristic',
        confidence: 'low',
        sources: [UNVERIFIED],
        rationale: 'Chosen from common coaching practice.',
      });
    }],
  ];

  for (const [name, key, change] of UNLABELLED_HEURISTICS) {
    test(name, () => {
      expectRejectedByRulesCheck(withChange(change), key, ['rationale', /verified/i]);
    });
  }

  // The same label in other words: anywhere and in any case, "not verified", and 6b's own "without a verified source".
  const LABELLED_HEURISTICS = [
    ['in lower case after the reason', 'effort.dropoffHard', 'Chosen from common coaching practice; unverified until a registry source confirms it.'],
    ['as "not verified"', 'effort.dropoffHard', 'Not verified: chosen from common coaching practice.'],
    ['in the words of 6b', 'premise.loadManagement', 'A coaching premise without a verified source, kept as a heuristic.'],
  ];

  for (const [name, key, rationale] of LABELLED_HEURISTICS) {
    test(`a heuristic key whose rationale says the value is unverified ${name} passes`, () => {
      const raw = withChange((r) => {
        param(r, key).rationale = rationale;
      });
      assert.equal(load(raw).meta(key).rationale, rationale);
      expectNoProblems(raw);
    });
  }

  test('an engineering key without a rationale', () => {
    expectRejectedByRulesCheck(withChange((r) => {
      param(r, 'time.secPerRep').rationale = '';
    }), 'time.secPerRep', ['rationale']);
  });

  test('an engineering key with neither a brief clause nor a PLATFORM-FACTS id', () => {
    expectRejectedByRulesCheck(withChange((r) => {
      Object.assign(param(r, 'time.secPerRep'), { brief: null, facts: [] });
    }), 'time.secPerRep', [/brief|facts|PLATFORM-FACTS/]);
  });

  test('a platform key without a rationale', () => {
    expectRejectedByRulesCheck(withChange((r) => {
      param(r, 'notes.hardCapChars').rationale = '';
    }), 'notes.hardCapChars', ['rationale']);
  });

  test('a brief key without a confidence (D-019, R-03-010: kinds evidence, heuristic and brief need one)', () => {
    expectRejectedByRulesCheck(withChange((r) => {
      param(r, 'fullBody.minExercises').confidence = null;
    }), 'fullBody.minExercises', ['confidence']);
  });

  // Kind owner (R-06-001): a coaching value the owner decided (BRIEF §2) is still a coaching rule, so it cites sources
  // and records a confidence (D-019, R-03-010), and its rationale names the decision that set it.
  test('an owner key whose rationale names no decision', () => {
    expectRejectedByRulesCheck(withChange((r) => {
      param(r, 'progression.painBuildBackShareBp').rationale = 'Half the remaining gap per pain-free step up, as the owner chose.';
    }), 'progression.painBuildBackShareBp', ['rationale', 'D-096', 'DECISIONS.md']);
  });

  test('an owner key whose rationale names a decision in other words passes ("D-065 option (b), confirmed by D-096")', () => {
    const rationale = 'Half the remaining gap: D-065 option (b), confirmed by D-096.';
    const raw = withChange((r) => {
      param(r, 'progression.painBuildBackShareBp').rationale = rationale;
    });
    assert.equal(load(raw).meta('progression.painBuildBackShareBp').rationale, rationale);
    expectNoProblems(raw);
  });

  test('an owner key that cites no source (D-019: an owner\'s value is a coaching rule)', () => {
    expectRejectedByRulesCheck(withChange((r) => {
      param(r, 'progression.painBuildBackShareBp').sources = [];
    }), 'progression.painBuildBackShareBp', [SOURCES]);
  });

  test('an owner key without a confidence (R-03-010)', () => {
    expectRejectedByRulesCheck(withChange((r) => {
      param(r, 'progression.painBuildBackShareBp').confidence = null;
    }), 'progression.painBuildBackShareBp', ['confidence']);
  });

  test('an owner key may cite an unverified claim, as a heuristic does: its value is the owner\'s, not the claim\'s', () => {
    const raw = withChange((r) => {
      param(r, 'progression.painBuildBackShareBp').sources = [UNVERIFIED];
    });
    assert.deepEqual(load(raw).meta('progression.painBuildBackShareBp').sources, [UNVERIFIED]);
    expectNoProblems(raw);
  });
});

describe('checkRuleSources', () => {
  test('the defaults cite only existing ids, and their evidence keys only verified claims', () => {
    expectNoProblems(structuredClone(FIXTURE));
  });

  // Each problem names the key and what failed (as `says` of expectRulesInvalid): the cited id that does not exist or
  // is not a verified claim.
  const PROBLEMS = [
    ['an evidence key citing an unknown source', 'volume.credit', (r) => {
      param(r, 'volume.credit').sources = ['SRC-nosuch-2020#1'];
    }, ['SRC-nosuch-2020#1']],
    ['an evidence key citing an unknown claim of a known source', 'volume.credit', (r) => {
      param(r, 'volume.credit').sources = ['SRC-fixture-2026#9'];
    }, ['SRC-fixture-2026#9']],
    ['an evidence key citing an unverified claim', 'volume.credit', (r) => {
      param(r, 'volume.credit').sources = [UNVERIFIED];
    }, [UNVERIFIED]],
    ['an evidence key citing a refuted claim', 'volume.credit', (r) => {
      param(r, 'volume.credit').sources = [REFUTED];
    }, [REFUTED]],
    ['an evidence key citing a verified and an unverified claim', 'volume.credit', (r) => {
      param(r, 'volume.credit').sources = [VERIFIED, UNVERIFIED];
    }, [UNVERIFIED]],
    // R-03-002: an evidence key cites at least one verified claim id, and a whole source is not a claim.
    ['an evidence key citing only a whole source by its id', 'volume.credit', (r) => {
      param(r, 'volume.credit').sources = ['SRC-fixture-2026'];
    }, [/verified/i]],
    ['a heuristic key citing an unknown claim', 'premise.loadManagement', (r) => {
      param(r, 'premise.loadManagement').sources = ['SRC-fixture-2026#9'];
    }, ['SRC-fixture-2026#9']],
    ['an engineering key citing an unknown source', 'time.secPerRep', (r) => {
      param(r, 'time.secPerRep').sources = ['SRC-nosuch-2020'];
    }, ['SRC-nosuch-2020']],
    ['a brief key citing an unknown claim', 'fullBody.coverage', (r) => {
      param(r, 'fullBody.coverage').sources = ['SRC-nosuch-2020#4'];
    }, ['SRC-nosuch-2020#4']],
    ['a dissent whose only source does not exist', 'volume.bands', (r) => {
      param(r, 'volume.bands').dissent = { text: 'Some argue for more sets.', sources: ['SRC-nosuch-2021#1'] };
    }, ['SRC-nosuch-2021#1']],
    // 4.8: checkRuleSources itself checks that every dissent cites at least one id, not only the schema at load.
    ['a dissent that cites no source', 'volume.bands', (r) => {
      param(r, 'volume.bands').dissent = { text: 'Some argue for more sets.', sources: [] };
    }, ['dissent']],
  ];

  for (const [name, key, change, says] of PROBLEMS) {
    test(`reports ${name}`, () => {
      expectProblems(withChange(change), [key], says);
    });
  }

  // 6b: sources "must exist in the registry version named at the top" (registryVersion), which a registry of another
  // version cannot show. The problem names the field and both versions.
  for (const [named, actual] of [['1.0.0', '1.0.1'], ['1.1.0', '1.0.0']]) {
    test(`reports a rules file naming registry ${named} checked against registry ${actual}`, () => {
      const raw = withChange((r) => {
        r.registryVersion = named;
      });
      const registry = { ...syntheticRegistry(), registry_version: actual };
      expectProblems(raw, [], [/registryVersion|registry_version/, named, actual], registry);
    });
  }

  test('accepts a registry of the version the rules file names, other than 1.0.0', () => {
    const raw = withChange((r) => {
      r.registryVersion = '1.2.0';
    });
    expectNoProblems(raw, { ...syntheticRegistry(), registry_version: '1.2.0' });
  });

  const ACCEPTED = [
    ['a heuristic key citing an unverified claim', (r) => {
      Object.assign(param(r, 'volume.bands'), {
        kind: 'heuristic',
        confidence: 'low',
        sources: [UNVERIFIED],
        rationale: 'Unverified: no verified registry source yet, so a heuristic with low confidence.',
      });
    }],
    ['an engineering key citing a whole source by its id', (r) => {
      param(r, 'time.secPerRep').sources = ['SRC-fixture-2026'];
    }],
    ['an evidence key citing two verified claims of two sources', (r) => {
      param(r, 'volume.credit').sources = [VERIFIED, DISSENT_SOURCE];
    }],
    ['a dissent citing a verified claim', (r) => {
      param(r, 'volume.bands').dissent = { text: 'Some argue for more sets.', sources: [DISSENT_SOURCE] };
    }],
    ['a dissent citing an existing claim that is not verified', (r) => {
      param(r, 'volume.bands').dissent = { text: 'Some argue for more sets.', sources: [UNVERIFIED] };
    }],
  ];

  for (const [name, change] of ACCEPTED) {
    test(`accepts ${name}`, () => {
      expectNoProblems(withChange(change));
    });
  }

  test('reports every offending key, not only the first', () => {
    expectProblems(withChange((r) => {
      param(r, 'volume.credit').sources = [UNVERIFIED];
      param(r, 'sync.maxAdoptedHarderChange').sources = ['SRC-nosuch-2020#1'];
    }), ['volume.credit', 'sync.maxAdoptedHarderChange']);
  });

  test('does not change the rules or the registry it reads', () => {
    const raw = withChange((r) => {
      param(r, 'volume.credit').sources = [UNVERIFIED];
    });
    const registry = syntheticRegistry();
    const rawBefore = structuredClone(raw);
    const registryBefore = structuredClone(registry);
    checkRuleSources(raw, registry);
    assert.deepEqual(raw, rawBefore);
    assert.deepEqual(registry, registryBefore);
  });
});

describe('RULE_KEYS is read-only', () => {
  test('pushing to or overwriting RULE_KEYS leaves it unchanged', () => {
    const before = [...RULE_KEYS];
    attempt(() => {
      RULE_KEYS.push('volume.extra');
    });
    attempt(() => {
      RULE_KEYS[0] = 'volume.renamed';
    });
    const afterChange = [...RULE_KEYS];
    if (JSON.stringify(afterChange) !== JSON.stringify(before)) {
      RULE_KEYS.length = 0;
      RULE_KEYS.push(...before);
    }
    assert.deepEqual(afterChange, before);
  });
});
