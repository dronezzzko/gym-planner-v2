// Unit tests for the phrasebook half of engine/notes/ (package S4-12): personalMarkers, findPersonal, phrasesNeeded and
// validatePhrasebook, plus the routine note's plan label after a later report (DESIGN.md 4.18, 7.3, 10.3, 10.4, 10.7,
// 16.4 #16; DECISIONS D-012; REQUIREMENTS R-08-015, R-08-025, R-08-026, R-10-044). Every expectation comes from those
// sections or from hand calculation, never from running the implementation. The profiles, the taxonomy subset and the
// database entries are synthetic toy data (D-010); the English phrasebook is the package's own data/notes/en.json.
//
// Readings where the design leaves a detail open:
// - A phrasebook is the inbox form of 5.4, {schema: "phrasebook/1", lang, phrases: {<key>: text}}; a region's label is
//   phrases["region.<id>"] (10.7). For English, personalMarkers gets no phrasebook (the parameter is optional).
// - findPersonal returns the offending words; the tests check that the list is empty or not and that it names the
//   offending word, case-insensitively.
// - validatePhrasebook's ctx (4.18) is mostly {R, markers}, the markers built with the phrasebook under validation. On
//   a first build no validated phrasebook exists yet, so the markers may also come from the profile alone: the
//   `region.<id>` labels of the phrasebook under validation are marker phrases of their regions either way (10.7), as
//   are those of every region the requests list (10.4: the `region.<id>` requests are the reported regions' labels).
// - Problems are {code, key, message}; a fault of the whole phrasebook has key null.
// - The label phrases that 10.4 lets a translation change are the requests whose English text is the label with its
//   colon ("DO:" ... "STOP:"); the templates are the requests whose English text is a phrase of data/notes/en.json.
// - "Every word of the database's English text" (10.7) includes the entries' note setup; "every word of the taxonomy"
//   includes its movement-tag labels.

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { indexTaxonomy } from '../../engine/db/load.mjs';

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

const personalMarkers = (...args) => exported('personalMarkers')(...args);
const findPersonal = (...args) => exported('findPersonal')(...args);
const phrasesNeeded = (...args) => exported('phrasesNeeded')(...args);

let englishPhrasebook = null;
function EN() {
  if (englishPhrasebook === null) {
    englishPhrasebook = JSON.parse(readFileSync(new URL('../../data/notes/en.json', import.meta.url), 'utf8'));
  }
  return englishPhrasebook;
}

// ---------------------------------------------------------------------------------------------------------------
// Rules.

const RULE_PARAMETERS = JSON.parse(readFileSync(new URL('../fixtures/engine/rules-defaults.json', import.meta.url), 'utf8')).parameters;

function makeRules(overrides = {}) {
  const values = new Map(Object.entries(RULE_PARAMETERS).map(([key, record]) => [key, record.value]));
  for (const [key, value] of Object.entries(overrides)) {
    if (!values.has(key)) throw new Error(`test override names an unknown rules key: ${key}`);
    values.set(key, value);
  }
  const get = (key) => {
    if (!values.has(key)) throw new Error(`rules key not defined: ${key}`);
    return structuredClone(values.get(key));
  };
  const meta = (key) => {
    if (!values.has(key)) throw new Error(`rules key not defined: ${key}`);
    const { value: _value, ...record } = RULE_PARAMETERS[key];
    return structuredClone(record);
  };
  const rules = { version: 'test-defaults', hash: 'sha256:test-defaults', get, meta };
  rules.R = rules;
  rules.rules = rules;
  return Object.freeze(rules);
}

const R = makeRules();
const isPlainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
// The run's profile is the toy draft's (a German knee report); its markers read the phrasebook under validation.
const draftMarkers = (pb) => personalMarkers(toyDraft().profile, TAXONOMY, isPlainObject(pb) ? pb : null);
const validatePhrasebook = (pb, requests, markers = draftMarkers(pb)) => exported('validatePhrasebook')(pb, requests, { R, markers });
// The warm-up line names the lifts the ramp sets go before (DESIGN.md 10.3, Stage 6 P1L-01): it reads each slot's
// entry from the database and its pattern from data/taxonomy.json (`ix`; the toy taxonomy below has no patterns and
// still gives the markers).
let realIx = null;
const REAL_IX = () => {
  if (realIx === null) realIx = indexTaxonomy(JSON.parse(readFileSync(new URL('../../data/taxonomy.json', import.meta.url), 'utf8')));
  return realIx;
};
const renderRoutineNote = (session, ctx) => exported('renderRoutineNote')(session, { phrasebook: EN(), R, db: toyDb(), ix: REAL_IX(), ...ctx });
const problemList = (problems) => problems.map((p) => [p.code, p.key]);

// ---------------------------------------------------------------------------------------------------------------
// Toy taxonomy (the shape loadTaxonomy returns: the file's lists plus muscle, pattern and item lookups).

const TAXONOMY = Object.freeze({
  schemaVersion: 1,
  taxonomyVersion: '1.0.0',
  jointRegions: ['shoulder', 'elbow', 'wrist', 'neck', 'lower_back', 'hip', 'knee', 'ankle'],
  movementTags: [
    { id: 'overhead_press', label: 'Overhead press', region: 'shoulder' },
    { id: 'horizontal_press', label: 'Horizontal press', region: 'shoulder' },
    { id: 'hinge', label: 'Hip hinge', region: 'lower_back' },
    { id: 'axial_load', label: 'Axial loading', region: 'lower_back' },
    { id: 'deep_knee_flexion', label: 'Deep knee flexion', region: 'knee' },
    { id: 'lunge', label: 'Lunge', region: 'knee' },
  ],
  muscle: () => null,
  pattern: () => null,
  item: () => null,
});

function makeProfile({ planName = 'Upper Lower 4x', language = 'en', injuries = [], notes = '', anythingElse = '' } = {}) {
  return {
    schema: 'profile/1',
    planName,
    language,
    confirmedAt: '2026-11-24',
    experience: { stated: 'intermediate', confirmed: 'intermediate', returning: false },
    goals: ['mass'],
    schedule: { days: 4, reliable: true },
    sessionCapMin: 60,
    exercisesPerSession: 'auto',
    focus: null,
    injuries: injuries.map((injury) => ({
      severity: 'mild',
      aggravatingTags: [],
      restrictionTags: [],
      adviceUnmapped: false,
      description: '',
      professionalAdvice: null,
      ...injury,
    })),
    health: {
      screen: { heartCondition: false, chestPainOrDizziness: false, advisedToLimit: false, pregnancy: false, recentSurgery: false },
      flag: false,
      clearance: 'not_needed',
    },
    population: { ageRange: '18_39', ageYears: null },
    conservative: { value: false, reasons: [] },
    planType: 'upper_lower',
    customSessions: null,
    equipment: { location: 'commercial_gym', items: [], confirmed: true, exclude: [], grids: {}, dumbbellConvention: 'per_dumbbell', gymChanged: false },
    units: { weight: 'kg', perEntry: {} },
    bodyweight: { kg: null, source: null, date: null },
    preferences: { loved: [], disliked: [], mustInclude: [], mustExclude: [], notes },
    warmupSets: false,
    supersets: 'no',
    optOuts: [],
    excludedMuscles: [],
    knownLifts: [],
    lifestyle: { sleepStress: null, physicalJob: null, cardio: null },
    anythingElse,
    acceptedDecisions: [],
    overrides: { ban: [], pin: [], setsDelta: [], forcePair: [], forbidPair: [] },
    consents: { customExercises: [] },
  };
}

function germanPhrasebook(phrases) {
  return { schema: 'phrasebook/1', lang: 'de', phrases };
}
// A German phrasebook that translates any phrase carries the label of every reported region (10.7, 8.1 change 131):
// the toy draft reports the knee.
const labelledGerman = (phrases) => germanPhrasebook({ 'region.knee': 'Knie', ...phrases });

const tokensOf = (marker) => marker.tokens.join(' ');
const names = (words, needle) => words.some((w) => String(w).toLowerCase().includes(needle));

// ---------------------------------------------------------------------------------------------------------------

describe('engine/notes exports (DESIGN.md 4.18)', () => {
  test('personalMarkers, findPersonal, phrasesNeeded and validatePhrasebook are exported functions', () => {
    for (const name of ['personalMarkers', 'findPersonal', 'phrasesNeeded', 'validatePhrasebook']) {
      assert.equal(typeof api[name], 'function', `${name} missing${loadErrors.length > 0 ? `: ${loadErrors.join('; ')}` : ''}`);
    }
  });

  test('data/notes/en.json lists English stop words (7.3)', () => {
    assert.ok(Array.isArray(EN().stopWords), 'en.json has a stopWords array');
    assert.ok(EN().stopWords.length > 0);
    assert.ok(EN().stopWords.every((w) => typeof w === 'string' && w === w.toLowerCase()));
  });
});

describe('personalMarkers (DESIGN.md 10.7)', () => {
  const lowerBack = makeProfile({
    injuries: [{ region: 'lower_back', aggravatingTags: ['hinge'], restrictionTags: ['axial_load'], description: 'Twinges after long drives, my L4 disc', professionalAdvice: 'Physio: avoid heavy deadlifts' }],
    notes: 'Prefer cables',
    anythingElse: 'Training for a marathon',
  });

  test('marker phrases: the region label read with "_" as a space, also with a final "s", and the labels of its aggravating and restriction tags', () => {
    const markers = personalMarkers(lowerBack, TAXONOMY);
    assert.ok(Array.isArray(markers.phrases));
    const phrases = markers.phrases.map(tokensOf);
    for (const expected of ['lower back', 'lower backs', 'hip hinge', 'axial loading']) {
      assert.ok(phrases.includes(expected), `missing marker phrase ${expected}: ${JSON.stringify(phrases)}`);
    }
    assert.ok(markers.phrases.filter((p) => ['lower back', 'lower backs'].includes(tokensOf(p))).every((p) => p.region === 'lower_back'));
    for (const marker of markers.phrases) {
      assert.ok(marker.tokens.every((t) => typeof t === 'string' && t === t.toLowerCase() && /^[\p{L}\p{N}]+$/u.test(t)), JSON.stringify(marker));
    }
  });

  test('a profile without injuries has no marker phrases', () => {
    assert.deepEqual(personalMarkers(makeProfile({ anythingElse: 'Training for a marathon' }), TAXONOMY).phrases, []);
  });

  test('free-text tokens: words of at least 4 letters from the injury description, professional advice, preferences.notes and anythingElse, case-folded', () => {
    const markers = personalMarkers(lowerBack, TAXONOMY);
    assert.ok(markers.freeTokens instanceof Set);
    for (const word of ['twinges', 'drives', 'physio', 'deadlifts', 'cables', 'marathon']) {
      assert.ok(markers.freeTokens.has(word), `missing free token ${word}`);
    }
    for (const word of ['my', 'l4', 'for', 'a', 'Twinges', 'TWINGES']) assert.ok(!markers.freeTokens.has(word), `unexpected free token ${word}`);
  });

  test('free text is kept as token runs for the copied-run check', () => {
    const markers = personalMarkers(lowerBack, TAXONOMY);
    assert.ok(Array.isArray(markers.freeText));
    const runs = markers.freeText.map((tokens) => tokens.join(' '));
    assert.ok(runs.includes('twinges after long drives my l4 disc'), JSON.stringify(runs));
  });

  test('stop words of data/notes/en.json and words of its templates are never free tokens', () => {
    const stop = EN().stopWords.filter((w) => w.length >= 4);
    const profile = makeProfile({ anythingElse: `${stop.join(' ')} calibration recalculate marathon` });
    const markers = personalMarkers(profile, TAXONOMY);
    for (const word of stop) assert.ok(!markers.freeTokens.has(word), `stop word ${word} became a free token`);
    for (const word of ['calibration', 'recalculate']) assert.ok(!markers.freeTokens.has(word), `the template word ${word} is allow-listed`);
    assert.ok(markers.freeTokens.has('marathon'));
  });

  test('the phrasebook\'s region label is a marker phrase too; its other words are allow-listed, its region labels are not', () => {
    const profile = makeProfile({ language: 'de', injuries: [{ region: 'knee', description: 'Knie schmerzt langsam beim Treppensteigen' }] });
    const pb = germanPhrasebook({ 'region.knee': 'Knie', 'toy.cue.1': 'Langsam absenken' });
    const markers = personalMarkers(profile, TAXONOMY, pb);
    const phrases = markers.phrases.map(tokensOf);
    for (const expected of ['knee', 'knees', 'knie']) assert.ok(phrases.includes(expected), `missing marker phrase ${expected}: ${JSON.stringify(phrases)}`);
    assert.ok(markers.freeTokens.has('treppensteigen'));
    assert.ok(markers.freeTokens.has('schmerzt'));
    assert.ok(markers.freeTokens.has('knie'), 'a region label is not allow-listed');
    assert.ok(!markers.freeTokens.has('langsam'), 'a word of the validated phrasebook is allow-listed');
  });

  test('reads its arguments only and is deterministic', () => {
    const before = structuredClone(lowerBack);
    const a = personalMarkers(lowerBack, TAXONOMY);
    const b = personalMarkers(lowerBack, TAXONOMY);
    assert.deepEqual(lowerBack, before);
    assert.deepEqual(a.phrases, b.phrases);
    assert.deepEqual([...a.freeTokens].sort(), [...b.freeTokens].sort());
    assert.deepEqual(a.freeText, b.freeText);
  });
});

describe('personalMarkers: the allow-list of the database\'s English text, data/notes/en.json and the taxonomy (DESIGN.md 4.18, 10.7)', () => {
  // "Keep", "the", "and" and "for" are stop words; blades, pinched, feet and planted are words of the toy bench's setup
  // ("Feet planted, shoulder blades pinched") and of no template or taxonomy label.
  const profile = () => makeProfile({ anythingElse: 'Keep the blades pinched and the feet planted for the marathon' });

  test('the database\'s text joins the allow-list only when the database is given: without it its words are free tokens, which only makes the check stricter', () => {
    const without = personalMarkers(profile(), TAXONOMY);
    for (const word of ['blades', 'pinched', 'feet', 'planted', 'marathon']) assert.ok(without.freeTokens.has(word), `without the database, ${word} is a free token`);
    const withDb = personalMarkers(profile(), TAXONOMY, null, toyDb());
    for (const word of ['blades', 'pinched', 'feet', 'planted']) assert.ok(!withDb.freeTokens.has(word), `${word} is database text`);
    assert.ok(withDb.freeTokens.has('marathon'), 'a word the database does not use stays a free token');
  });

  test('a plan name of database words passes with the database and is personal without it; a free-text word is refused either way', () => {
    assert.ok(names(findPersonal('Pinched Blades 3x', personalMarkers(profile(), TAXONOMY), { name: true }), 'pinched'));
    assert.deepEqual(findPersonal('Pinched Blades 3x', personalMarkers(profile(), TAXONOMY, null, toyDb()), { name: true }), []);
    assert.ok(names(findPersonal('Marathon Prep', personalMarkers(profile(), TAXONOMY, null, toyDb()), { name: true }), 'marathon'));
  });

  test('allow-listed words never exempt a marker phrase: with a shoulder report "Shoulder Blades Day" is refused although the database says "shoulder blades"', () => {
    const shoulder = makeProfile({ injuries: [{ region: 'shoulder', aggravatingTags: ['horizontal_press'], description: 'Tight between the shoulder blades after rows' }] });
    const markers = personalMarkers(shoulder, TAXONOMY, null, toyDb());
    assert.ok(names(findPersonal('Shoulder Blades Day', markers, { name: true }), 'shoulder'));
    assert.deepEqual(findPersonal('Pinched Blades 3x', markers, { name: true }), []);
  });

  test('every word of the taxonomy is allow-listed: "Overhead Lunge 3x" passes a profile that wrote "Overhead lunge practice", "Practice Plan" does not', () => {
    const markers = personalMarkers(makeProfile({ anythingElse: 'Overhead lunge practice' }), TAXONOMY);
    assert.ok(!markers.freeTokens.has('overhead') && !markers.freeTokens.has('lunge'), JSON.stringify([...markers.freeTokens]));
    assert.ok(markers.freeTokens.has('practice'));
    assert.deepEqual(findPersonal('Overhead Lunge 3x', markers, { name: true }), []);
    assert.ok(names(findPersonal('Practice Plan', markers, { name: true }), 'practice'));
  });
});

describe('findPersonal: plan names (DESIGN.md 10.7, PLAN_NAME_PERSONAL)', () => {
  const knee = makeProfile({ injuries: [{ region: 'knee', aggravatingTags: ['deep_knee_flexion'], description: 'Twinges on stairs' }] });
  const lowerBack = makeProfile({ injuries: [{ region: 'lower_back', aggravatingTags: ['hinge'], restrictionTags: ['axial_load'], description: 'Aches after long drives' }] });
  const shoulder = makeProfile({ injuries: [{ region: 'shoulder', aggravatingTags: ['horizontal_press'], description: 'Clicks when pressing' }] });
  const asName = { name: true };

  test('"Knee rehab plan" names a reported region: refused with the offending word', () => {
    const words = findPersonal('Knee rehab plan', personalMarkers(knee, TAXONOMY), asName);
    assert.ok(words.length > 0);
    assert.ok(names(words, 'knee'), JSON.stringify(words));
  });

  test('a region label is refused although database text uses it, in any case and also with a final "s"', () => {
    const markers = personalMarkers(knee, TAXONOMY);
    for (const name of ['Knee Strength', 'KNEE day', 'Knees and Hips']) {
      assert.ok(findPersonal(name, markers, asName).length > 0, name);
    }
  });

  test('marker phrases match whole tokens only: "Kneecap Crusher" is not the knee', () => {
    assert.deepEqual(findPersonal('Kneecap Crusher', personalMarkers(knee, TAXONOMY), asName), []);
  });

  test('"Upper Lower 4x" and "Back to basics" are accepted with a lower-back injury; "Lower Back Day" is not', () => {
    const markers = personalMarkers(lowerBack, TAXONOMY);
    assert.deepEqual(findPersonal('Upper Lower 4x', markers, asName), []);
    assert.deepEqual(findPersonal('Back to basics', markers, asName), []);
    assert.ok(findPersonal('Lower Back Day', markers, asName).length > 0);
    assert.ok(findPersonal('Hip Hinge Heaven', markers, asName).length > 0, 'an aggravating tag\'s label');
    assert.ok(findPersonal('No Axial Loading', markers, asName).length > 0, 'a restriction tag\'s label');
  });

  test('"Bench Press Focus" is accepted with a shoulder injury aggravated by horizontal pressing; "Horizontal Press Day" is not', () => {
    const markers = personalMarkers(shoulder, TAXONOMY);
    assert.deepEqual(findPersonal('Bench Press Focus', markers, asName), []);
    assert.ok(findPersonal('Horizontal Press Day', markers, asName).length > 0);
    assert.ok(findPersonal('Shoulder Saver', markers, asName).length > 0);
  });

  test('a free-text token of the profile in a name is refused, a short or unrelated word is not', () => {
    const markers = personalMarkers(lowerBack, TAXONOMY);
    const words = findPersonal('Drives Begone', markers, asName);
    assert.ok(names(words, 'drives'), JSON.stringify(words));
    assert.deepEqual(findPersonal('Full Body 3x', markers, asName), []);
  });

  test('a profile without injuries or free text accepts every name', () => {
    const markers = personalMarkers(makeProfile(), TAXONOMY);
    for (const name of ['Knee rehab plan', 'Lower Back Day', 'Full Body 3x']) assert.deepEqual(findPersonal(name, markers, asName), [], name);
  });
});

describe('findPersonal: translated phrases, the German profile of DESIGN.md 10.7', () => {
  const profile = makeProfile({ language: 'de', injuries: [{ region: 'knee', aggravatingTags: ['deep_knee_flexion'], description: 'Knie schmerzt beim Treppensteigen' }] });
  const pb = germanPhrasebook({ 'region.knee': 'Knie' });
  const markers = () => personalMarkers(profile, TAXONOMY, pb);
  const SQUAT_REGIONS = ['lower_back', 'hip', 'knee', 'ankle'];
  const BENCH_REGIONS = ['shoulder', 'elbow', 'wrist'];

  test('the translated knee caution passes: its source concerns the knee', () => {
    assert.deepEqual(findPersonal('Knie über den Zehen, langsam absenken.', markers(), { phraseKey: 'caution.squat.knee', concerns: ['knee'] }), []);
  });

  test('a squat cue that names the knee passes: the squat loads the knee', () => {
    assert.deepEqual(findPersonal('Knie folgen den Zehen', markers(), { phraseKey: 'entry.squat.cue.2', concerns: SQUAT_REGIONS }), []);
  });

  test('a bench-press cue that names the knee is refused: its source does not concern the knee', () => {
    const words = findPersonal('Knie ruhig, Füße fest', markers(), { phraseKey: 'entry.bench.cue.1', concerns: BENCH_REGIONS });
    assert.ok(words.length > 0);
    assert.ok(names(words, 'knie'), JSON.stringify(words));
  });

  test('a template phrase concerns no region: naming the knee there is refused', () => {
    assert.ok(findPersonal('Pause, wenn das Knie zwickt.', markers(), { phraseKey: 'template.pause', concerns: [] }).length > 0);
  });

  test('a phrase that copies three consecutive words of the user\'s text ("Knie schmerzt beim") is refused, even where the knee is concerned', () => {
    assert.ok(findPersonal('Stopp, wenn das Knie schmerzt beim Beugen.', markers(), { phraseKey: 'entry.squat.cue.3', concerns: SQUAT_REGIONS }).length > 0);
    assert.ok(findPersonal('knie SCHMERZT beim', markers(), { phraseKey: 'entry.squat.cue.3', concerns: SQUAT_REGIONS }).length > 0, 'case-folded');
  });

  test('two copied words and single free-text words are not checked in phrases', () => {
    assert.deepEqual(findPersonal('Knie schmerzt? Leichter wählen.', markers(), { phraseKey: 'entry.squat.cue.3', concerns: SQUAT_REGIONS }), []);
    assert.deepEqual(findPersonal('Treppensteigen vermeiden', markers(), { phraseKey: 'entry.bench.cue.2', concerns: BENCH_REGIONS }), []);
  });

  test('the English region label is a marker in a translated phrase as well', () => {
    assert.ok(findPersonal('Knees soft, feet planted', markers(), { phraseKey: 'entry.bench.setup', concerns: BENCH_REGIONS }).length > 0);
  });
});

describe('findPersonal: database text with "shoulder blades" (DESIGN.md 4.18 tests, 10.7)', () => {
  const profile = makeProfile({ injuries: [{ region: 'shoulder', aggravatingTags: ['horizontal_press'], description: 'Tight between the shoulder blades after rows' }] });
  const markers = () => personalMarkers(profile, TAXONOMY);

  test('a bench cue with "shoulder blades" passes: the bench loads the shoulder', () => {
    assert.deepEqual(findPersonal('Feet planted, shoulder blades pinched', markers(), { phraseKey: 'entry.bench.setup', concerns: ['shoulder', 'elbow', 'wrist'] }), []);
  });

  test('the same words from a source that does not load the shoulder name the reported region and are refused', () => {
    assert.ok(findPersonal('Feet planted, shoulder blades pinched', markers(), { phraseKey: 'entry.squat.setup', concerns: ['lower_back', 'hip', 'knee', 'ankle'] }).length > 0);
  });

  test('a copied run of the user\'s own words is refused wherever it comes from', () => {
    assert.ok(findPersonal('Stay tight between the shoulder blades', markers(), { phraseKey: 'entry.bench.cue.1', concerns: ['shoulder', 'elbow', 'wrist'] }).length > 0);
  });

  test('a plan name with the region is refused (PLAN_NAME_PERSONAL)', () => {
    assert.ok(findPersonal('Shoulder Blades Day', markers(), { name: true }).length > 0);
  });
});

// ---------------------------------------------------------------------------------------------------------------
// phrasesNeeded and validatePhrasebook.

const NO_STRESS = { shoulder: 0, elbow: 0, wrist: 0, neck: 0, lower_back: 0, hip: 0, knee: 0, ankle: 0 };

function makeEntry({ id, title, setup, cues, cautions = [], joints = {} }) {
  return {
    id,
    name: title,
    status: 'active',
    hevy: { status: 'resolved', templateId: `T${id.replaceAll('_', '').slice(0, 7).toUpperCase()}`, title, type: 'weight_reps', verifiedAt: '2026-11-20', snapshot: { equipment: 'barbell', primary: 'chest', secondary: [] }, aliases: [], reviewOk: [] },
    muscles: { primary: ['chest'], secondary: [], emphasis: [] },
    movementPattern: 'push_horizontal',
    unilateral: false,
    liftFamily: null,
    role: 'main',
    assistance: [],
    equipment: { class: 'barbell', requires: [['barbell']], loadClass: null },
    implements: 1,
    bodyweightFraction: null,
    loadModel: 'standard',
    durationKind: null,
    setup: 'medium',
    skill: 'moderate',
    stability: 'medium',
    fatigue: 'medium',
    smallestStep: { kg: 2.5, lb: 5, basis: 'toy entry' },
    failure: { lowRisk: false, note: 'Toy entry.' },
    portable: false,
    station: null,
    repsCap: 15,
    durationCapSec: null,
    distanceCapM: null,
    adjustments: [],
    joints: { ...NO_STRESS, ...joints },
    tags: [],
    cautions: cautions.map((c) => ({ complaint: 'toy', modify: 'toy', avoid: 'toy', why: 'toy', confidence: 'low', sources: ['SRC-toy-2026#1'], attributions: [], basis: 'general_practice', dissent: null, ...c })),
    swaps: [{ entryId: 'toy_swap_target', reasons: ['same_stimulus_other_equipment'] }],
    proxies: [],
    coaching: {
      setup: 'Toy coaching setup.',
      cues: ['Toy cue one.', 'Toy cue two.'],
      rom: 'Full range.',
      commonError: 'Toy error.',
      progression: 'double',
      defaults: { hypertrophy: { repRange: [8, 12], rir: [1, 2], restSec: 120 }, strength: { repRange: [3, 5], rir: [1, 2], restSec: 180 } },
      rangeAlternatives: [],
    },
    note: { setup, cues },
  };
}

const BENCH = makeEntry({
  id: 'bench_press_barbell',
  title: 'Bench Press (Barbell)',
  setup: 'Feet planted, shoulder blades pinched',
  cues: ['Lower to mid-chest', 'Press up and slightly back'],
  cautions: [{ id: 'moderate_grip_controlled_lowering', region: 'shoulder', noteText: 'Moderate grip, slow lowering.' }],
  joints: { shoulder: 2, elbow: 1, wrist: 1 },
});
const SQUAT = makeEntry({
  id: 'squat_barbell',
  title: 'Squat (Barbell)',
  setup: 'Bar on the upper back, brace',
  cues: ['Sit between the hips', 'Knees track over the toes', 'Drive up through mid-foot'],
  cautions: [{ id: 'box_depth_slow_descent', region: 'knee', noteText: 'Box depth, slow descent.' }],
  joints: { lower_back: 2, hip: 1, knee: 2, ankle: 1 },
});
const UNUSED = makeEntry({
  id: 'leg_extension_machine',
  title: 'Leg Extension (Machine)',
  setup: 'Knee in line with the machine axis',
  cues: ['Pause at the top', 'Lower slowly'],
  joints: { knee: 2 },
  cautions: [{ id: 'partial_range', region: 'knee', noteText: 'Partial range, light load.' }],
});

function toyDb() {
  const entries = [BENCH, SQUAT, UNUSED];
  return {
    version: '1.0.0',
    hash: 'sha256:toy',
    taxonomyVersion: '1.0.0',
    entries: new Map(entries.map((e) => [e.id, e])),
    byTemplate: new Map(entries.map((e) => [e.hevy.templateId, e.id])),
    slices: ['push-horizontal', 'knee'],
  };
}

function toySlot(key, entry, cautionIds = []) {
  return {
    key,
    entryId: entry.id,
    templateId: entry.hevy.templateId,
    templateType: 'weight_reps',
    trackId: `tr-${entry.hevy.templateId}-1`,
    managed: true,
    noteMode: 'generated',
    origin: { slotType: 'anchor', anchor: 'push' },
    scheme: 'double',
    warmups: [],
    restSeconds: 120,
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

function toyDraft() {
  const profile = makeProfile({ planName: 'Ganzkörper 2x', language: 'de', injuries: [{ region: 'knee', aggravatingTags: ['deep_knee_flexion'], description: 'Knie schmerzt beim Treppensteigen' }] });
  return {
    schema: 'plan/1',
    planId: 'ganzkoerper-2x',
    name: profile.planName,
    profile,
    prescription: {
      sessions: [
        { key: 'A', title: 'A - Full Body', kind: 'FB', status: 'active', agreedCount: 2, userRoutineLines: [], slots: [toySlot('A0', SQUAT, ['box_depth_slow_descent']), toySlot('A1', BENCH)] },
      ],
      tracks: {},
      overlays: {},
      planState: { state: 'ACTIVE', lastEasyWeekEnd: null, lastVolumeChange: null, overlayHistory: [] },
    },
    draft: { loads: [], findings: [] },
  };
}

// The same plan over a database whose bench and squat have swap targets in it: Push Up (loads the shoulder, elbow and
// wrist) and Leg Extension (Machine) (loads the knee), so their display names are requested too (10.4).
const PUSH_UP = makeEntry({
  id: 'push_up',
  title: 'Push Up',
  setup: 'Hands under the shoulders',
  cues: ['Body in one straight line', 'Chest to the floor'],
  joints: { shoulder: 1, elbow: 1, wrist: 2 },
});

function swapDb() {
  const bench = { ...BENCH, swaps: [{ entryId: PUSH_UP.id, reasons: ['same_stimulus_other_equipment'] }] };
  const squat = { ...SQUAT, swaps: [{ entryId: UNUSED.id, reasons: ['joint_friendlier'] }] };
  const entries = [bench, squat, UNUSED, PUSH_UP];
  return { ...toyDb(), entries: new Map(entries.map((e) => [e.id, e])), byTemplate: new Map(entries.map((e) => [e.hevy.templateId, e.id])) };
}

const placeholdersIn = (text) => [...new Set([...text.matchAll(/\{([^{}]+)\}/g)].map((m) => m[1]))].sort();
const placeholderNames = (list) => [...new Set(list.map((p) => String(p).replace(/^\{|\}$/g, '')))].sort();
const keyOf = (requests, en) => {
  const request = requests.find((r) => r.en === en);
  assert.ok(request, `phrasesNeeded lists no phrase for ${JSON.stringify(en)}`);
  return request.key;
};
const identity = (requests) => germanPhrasebook(Object.fromEntries(requests.map((r) => [r.key, r.en])));

describe('phrasesNeeded (DESIGN.md 10.4)', () => {
  test('lists the used entries\' setup and cues, the slot\'s caution text and each reported region\'s label', () => {
    const requests = phrasesNeeded(toyDraft(), toyDb(), EN());
    const english = requests.map((r) => r.en);
    for (const text of [BENCH.note.setup, ...BENCH.note.cues, SQUAT.note.setup, ...SQUAT.note.cues, 'Box depth, slow descent.']) {
      assert.ok(english.includes(text), `missing ${text}`);
    }
    const region = requests.find((r) => r.key === 'region.knee');
    assert.ok(region, 'a request with key region.knee');
    assert.equal(region.en.toLowerCase(), 'knee');
  });

  test('leaves out the text of an entry the plan does not use', () => {
    const english = phrasesNeeded(toyDraft(), toyDb(), EN()).map((r) => r.en);
    for (const text of [UNUSED.note.setup, ...UNUSED.note.cues, 'Partial range, light load.']) assert.ok(!english.includes(text), `unexpected ${text}`);
  });

  test('lists the translatable labels and the templates with their placeholders', () => {
    const requests = phrasesNeeded(toyDraft(), toyDb(), EN());
    for (const label of ['DO:', 'HOW:', 'PROGRESS:', 'SWAP:', 'STOP:']) assert.ok(requests.some((r) => r.en === label), `missing label ${label}`);
    assert.ok(requests.some((r) => r.placeholders.length > 0), 'at least one template phrase has placeholders');
  });

  test('every request is {key, en, placeholders, maxLength}: unique keys, the placeholders of its English text, a limit at least as long as the English', () => {
    const requests = phrasesNeeded(toyDraft(), toyDb(), EN());
    assert.ok(requests.length > 0);
    const keys = requests.map((r) => r.key);
    assert.equal(new Set(keys).size, keys.length, 'keys are unique');
    for (const r of requests) {
      assert.equal(typeof r.key, 'string');
      assert.equal(typeof r.en, 'string');
      assert.ok(Array.isArray(r.placeholders), `${r.key}: placeholders`);
      assert.deepEqual(placeholderNames(r.placeholders), placeholdersIn(r.en), `${r.key}: placeholders of ${r.en}`);
      assert.ok(Number.isInteger(r.maxLength) && r.maxLength >= r.en.length, `${r.key}: maxLength ${r.maxLength} for ${r.en.length} characters`);
    }
  });

  test('is deterministic and reads its arguments only', () => {
    const draft = toyDraft();
    const before = structuredClone(draft);
    const first = phrasesNeeded(draft, toyDb(), EN());
    const second = phrasesNeeded(draft, toyDb(), EN());
    assert.deepEqual(first, second);
    assert.deepEqual(draft, before);
  });
});

describe('validatePhrasebook (DESIGN.md 10.4)', () => {
  const requests = () => phrasesNeeded(toyDraft(), toyDb(), EN());

  test('a phrasebook that keeps every phrase valid passes', () => {
    assert.deepEqual(validatePhrasebook(identity(requests()), requests()), []);
  });

  test('a partial phrasebook passes: missing phrases fall back to English', () => {
    const reqs = requests();
    const pb = labelledGerman({ [keyOf(reqs, BENCH.note.setup)]: 'Füße fest, Schulterblätter zusammen' });
    assert.deepEqual(validatePhrasebook(pb, reqs), []);
  });

  test('a German translation of entry text passes when it keeps the limits (each no longer than its English)', () => {
    const reqs = requests();
    const pb = labelledGerman({
      [keyOf(reqs, BENCH.note.setup)]: 'Füße fest, Schulterblätter zusammen',
      [keyOf(reqs, BENCH.note.cues[0])]: 'Zur Brustmitte',
      [keyOf(reqs, 'Box depth, slow descent.')]: 'Boxtiefe, langsam ab.',
    });
    assert.deepEqual(validatePhrasebook(pb, reqs), []);
  });

  test('a template phrase that loses a placeholder, or gains one its English text lacks, is PHRASE_PLACEHOLDER for its key', () => {
    const reqs = requests();
    const template = reqs.find((r) => r.placeholders.length > 0);
    assert.ok(template, 'a template phrase with a placeholder');
    const name = placeholderNames(template.placeholders)[0];
    const dropped = template.en.replaceAll(`{${name}}`, '');
    assert.notEqual(dropped, template.en);
    const pb = { ...identity(reqs), phrases: { ...identity(reqs).phrases, [template.key]: dropped } };
    assert.deepEqual(problemList(validatePhrasebook(pb, reqs)), [['PHRASE_PLACEHOLDER', template.key]]);
    const gained = labelledGerman({ [template.key]: `${template.en} {foo}` });
    const gainedProblems = problemList(validatePhrasebook(gained, reqs));
    assert.ok(gainedProblems.some(([code, key]) => code === 'PHRASE_PLACEHOLDER' && key === template.key), JSON.stringify(gainedProblems));
    assert.ok(gainedProblems.every(([, key]) => key === template.key), JSON.stringify(gainedProblems));
  });

  test('a phrase with "@" (notes.forbiddenChars) is PHRASE_FORBIDDEN_CHAR for its key', () => {
    const reqs = requests();
    const key = keyOf(reqs, BENCH.note.cues[0]);
    const pb = labelledGerman({ [key]: 'Brust @ RPE 8' });
    assert.deepEqual(problemList(validatePhrasebook(pb, reqs)), [['PHRASE_FORBIDDEN_CHAR', key]]);
  });

  test('a phrase with a Markdown marker (notes.markupMarkers) is PHRASE_MARKUP for its key', () => {
    const reqs = requests();
    const key = keyOf(reqs, BENCH.note.cues[0]);
    for (const marker of ['**', '__', '#', '`']) {
      const pb = labelledGerman({ [key]: `${marker}Brust${marker}` });
      assert.deepEqual(problemList(validatePhrasebook(pb, reqs)), [['PHRASE_MARKUP', key]], marker);
    }
  });

  test('a phrase longer than its maxLength is PHRASE_TOO_LONG for its key; exactly maxLength passes', () => {
    const reqs = requests();
    const request = reqs.find((r) => r.en === BENCH.note.cues[1]);
    assert.ok(request);
    const atLimit = 'x'.repeat(request.maxLength);
    assert.deepEqual(validatePhrasebook(labelledGerman({ [request.key]: atLimit }), reqs), []);
    assert.deepEqual(problemList(validatePhrasebook(labelledGerman({ [request.key]: `${atLimit}x` }), reqs)), [['PHRASE_TOO_LONG', request.key]]);
  });

  test('labels must end in ":" and stay unique, a translated label also against an English one left as it is (PHRASE_LABEL)', () => {
    const reqs = requests();
    const doKey = keyOf(reqs, 'DO:');
    const howKey = keyOf(reqs, 'HOW:');
    const noColon = labelledGerman({ [doKey]: 'TU' });
    assert.deepEqual(problemList(validatePhrasebook(noColon, reqs)), [['PHRASE_LABEL', doKey]], 'a label without its colon');
    for (const pb of [labelledGerman({ [doKey]: 'TU:', [howKey]: 'TU:' }), labelledGerman({ [doKey]: 'HOW:' })]) {
      const problems = problemList(validatePhrasebook(pb, reqs));
      assert.equal(problems.length, 1, JSON.stringify(problems));
      assert.equal(problems[0][0], 'PHRASE_LABEL');
      assert.ok([doKey, howKey].includes(problems[0][1]), JSON.stringify(problems));
    }
    assert.deepEqual(validatePhrasebook(labelledGerman({ [doKey]: 'TU:', [howKey]: 'WIE:' }), reqs), []);
  });

  test('a label ends in its only ":" (10.4, PHRASE_LABEL): "TU:N:", "T:UN:" and ":TUN:" are refused, "TUN:" passes', () => {
    const reqs = requests();
    const doKey = keyOf(reqs, 'DO:');
    for (const label of ['TU:N:', 'T:UN:', ':TUN:']) {
      assert.deepEqual(problemList(validatePhrasebook(labelledGerman({ [doKey]: label }), reqs)), [['PHRASE_LABEL', doKey]], label);
    }
    assert.deepEqual(validatePhrasebook(labelledGerman({ [doKey]: 'TUN:' }), reqs), []);
  });

  test('a phrasebook that is not the 5.4 inbox shape {schema: "phrasebook/1", lang, phrases} is PHRASEBOOK_INVALID with no key', () => {
    const reqs = requests();
    const invalid = [
      null,
      'phrases',
      [],
      { schema: 'phrasebook/2', lang: 'de', phrases: {} },
      { lang: 'de', phrases: {} },
      { schema: 'phrasebook/1', phrases: {} },
      { schema: 'phrasebook/1', lang: 'German', phrases: {} },
      { schema: 'phrasebook/1', lang: 'de' },
      { schema: 'phrasebook/1', lang: 'de', phrases: [] },
    ];
    for (const pb of invalid) {
      const problems = validatePhrasebook(pb, reqs);
      assert.deepEqual(problemList(problems), [['PHRASEBOOK_INVALID', null]], JSON.stringify(pb));
      assert.ok(problems.every((p) => typeof p.message === 'string' && p.message.length > 0), 'a plain-language message');
    }
    assert.deepEqual(validatePhrasebook({ schema: 'phrasebook/1', lang: 'de', phrases: {} }, reqs), []);
    assert.deepEqual(validatePhrasebook({ schema: 'phrasebook/1', lang: 'pt-BR', phrases: {} }, reqs), []);
  });

  test('a key the plan does not ask for is PHRASE_UNKNOWN: an entry the plan does not use, a region nobody reported', () => {
    const reqs = requests();
    for (const key of ['entry.no_such_entry.setup', `entry.${UNUSED.id}.setup`, 'region.shoulder']) {
      assert.deepEqual(problemList(validatePhrasebook(labelledGerman({ [key]: 'Irgendwas' }), reqs)), [['PHRASE_UNKNOWN', key]], key);
    }
  });

  test('a phrase that is not text is PHRASE_INVALID, an empty one PHRASE_EMPTY (leaving the key out keeps the English)', () => {
    const reqs = requests();
    const key = keyOf(reqs, BENCH.note.cues[0]);
    for (const value of [42, null, ['Zur Brustmitte'], { de: 'Zur Brustmitte' }]) {
      assert.deepEqual(problemList(validatePhrasebook(labelledGerman({ [key]: value }), reqs)), [['PHRASE_INVALID', key]], JSON.stringify(value));
    }
    for (const value of ['', '   ']) {
      assert.deepEqual(problemList(validatePhrasebook(labelledGerman({ [key]: value }), reqs)), [['PHRASE_EMPTY', key]], JSON.stringify(value));
    }
  });

  test('a phrase with a line break is PHRASE_LINE_BREAK: notes are line-based (10.5)', () => {
    const reqs = requests();
    const key = keyOf(reqs, BENCH.note.cues[0]);
    for (const value of ['Zur\nBrustmitte', 'Zur\r\nBrustmitte', 'Zur\rBrustmitte']) {
      assert.deepEqual(problemList(validatePhrasebook(labelledGerman({ [key]: value }), reqs)), [['PHRASE_LINE_BREAK', key]], JSON.stringify(value));
    }
  });

  test('reads its arguments only', () => {
    const reqs = requests();
    const pb = identity(reqs);
    const before = structuredClone({ pb, reqs });
    validatePhrasebook(pb, reqs);
    assert.deepEqual({ pb, reqs }, before);
  });
});

describe('phrasesNeeded: each request\'s limit and the regions its source concerns (DESIGN.md 6a, 10.2, 10.4, 10.7)', () => {
  const SQUAT_REGIONS = ['lower_back', 'hip', 'knee', 'ankle'];
  const BENCH_REGIONS = ['shoulder', 'elbow', 'wrist'];
  const sorted = (list) => [...list].sort();

  test('entry setup 38, cue 28, caution text 36 and a swap target\'s name 41, the limits V8\'s worst case rests on', () => {
    const reqs = phrasesNeeded(toyDraft(), swapDb(), EN());
    const cases = [
      [SQUAT.note.setup, 38],
      ...SQUAT.note.cues.map((cue) => [cue, 28]),
      ['Box depth, slow descent.', 36],
      [BENCH.note.setup, 38],
      ...BENCH.note.cues.map((cue) => [cue, 28]),
      [PUSH_UP.hevy.title, 41],
      [UNUSED.hevy.title, 41],
    ];
    for (const [en, maxLength] of cases) {
      const request = reqs.find((r) => r.en === en);
      assert.ok(request, `phrasesNeeded lists no phrase for ${JSON.stringify(en)}`);
      assert.equal(request.maxLength, maxLength, `${request.key} (${en.length} characters in English)`);
    }
  });

  test('a caution concerns its region, setup and cues every region the entry loads, a swap target\'s name the regions the target loads, a template none, a region label its region', () => {
    const reqs = phrasesNeeded(toyDraft(), swapDb(), EN());
    const cases = [
      [SQUAT.note.setup, SQUAT_REGIONS],
      ...SQUAT.note.cues.map((cue) => [cue, SQUAT_REGIONS]),
      ['Box depth, slow descent.', ['knee']],
      [BENCH.note.setup, BENCH_REGIONS],
      ...BENCH.note.cues.map((cue) => [cue, BENCH_REGIONS]),
      [PUSH_UP.hevy.title, ['shoulder', 'elbow', 'wrist']],
      [UNUSED.hevy.title, ['knee']],
    ];
    for (const [en, concerns] of cases) {
      const request = reqs.find((r) => r.en === en);
      assert.ok(request, `phrasesNeeded lists no phrase for ${JSON.stringify(en)}`);
      assert.ok(Array.isArray(request.concerns), `${request.key} carries the regions it concerns`);
      assert.deepEqual(sorted(request.concerns), sorted(concerns), request.key);
    }
    const templates = new Set(Object.values(EN().phrases));
    const templateRequests = reqs.filter((r) => templates.has(r.en));
    assert.ok(templateRequests.length > 0);
    for (const request of templateRequests) assert.deepEqual(request.concerns, [], request.key);
    const region = reqs.find((r) => r.key === 'region.knee');
    assert.ok(region, 'a request with key region.knee');
    assert.deepEqual(region.concerns, ['knee']);
  });

  test('a template\'s limit is max(ceil(1.25 x its English length), English + 6) and a region label\'s 40 (10.4)', () => {
    const reqs = phrasesNeeded(toyDraft(), swapDb(), EN());
    const templateRequests = reqs.filter((r) => Object.hasOwn(EN().phrases, r.key));
    for (const label of ['DO:', 'HOW:', 'PROGRESS:', 'SWAP:', 'STOP:']) assert.ok(templateRequests.some((r) => r.en === label), `the label ${label} is a template request`);
    for (const request of templateRequests) {
      assert.equal(request.en, EN().phrases[request.key], `${request.key}: the English text of data/notes/en.json`);
      const expected = Math.max(Math.ceil(1.25 * request.en.length), request.en.length + 6);
      assert.equal(request.maxLength, expected, `${request.key} (${request.en.length} characters in English)`);
    }
    const doLabel = templateRequests.find((r) => r.en === 'DO:');
    assert.equal(doLabel.maxLength, 9, 'a 3-character label gets 3 + 6');
    assert.equal(reqs.find((r) => r.key === 'region.knee').maxLength, 40);
  });

  test('the retired routine\'s note ([PRO 2.18]) is requested as the template routine.retired: no placeholders, no concerns, maxLength max(ceil(1.25 x 65), 65 + 6) = 82; a translation of it validates', () => {
    const reqs = phrasesNeeded(toyDraft(), swapDb(), EN());
    const request = reqs.find((r) => r.key === 'routine.retired');
    assert.ok(request, 'phrasesNeeded lists routine.retired');
    assert.equal(request.en, 'Retired by recalculate-plan. Delete this routine in the Hevy app.');
    assert.deepEqual(request.placeholders, []);
    assert.deepEqual(request.concerns, []);
    assert.equal(request.maxLength, 82);
    assert.deepEqual(validatePhrasebook(labelledGerman({ 'routine.retired': 'Von recalculate-plan stillgelegt. Lösche diese Routine in der Hevy-App.' }), reqs), []);
  });
});

describe('validatePhrasebook: the personal-text check of DESIGN.md 10.7 on the German profile (PHRASE_PERSONAL)', () => {
  // The run's profile: a knee injury described in German, "Knie schmerzt beim Treppensteigen".
  const requests = () => phrasesNeeded(toyDraft(), swapDb(), EN());
  const keys = (reqs) => ({
    squatSetup: keyOf(reqs, SQUAT.note.setup),
    squatKneeCue: keyOf(reqs, 'Knees track over the toes'),
    squatCaution: keyOf(reqs, 'Box depth, slow descent.'),
    benchSetup: keyOf(reqs, BENCH.note.setup),
    benchCue1: keyOf(reqs, 'Lower to mid-chest'),
    benchCue2: keyOf(reqs, 'Press up and slightly back'),
    pushUpName: keyOf(reqs, PUSH_UP.hevy.title),
    legExtensionName: keyOf(reqs, UNUSED.hevy.title),
    stopLine: keyOf(reqs, 'sharp, rising or lingering pain -> stop; take the gentler swap or skip it today.'),
  });
  function passingPhrases(k) {
    return {
      'region.knee': 'Knie',
      [k.squatCaution]: 'Kastentiefe, Knie langsam beugen.',
      [k.squatSetup]: 'Stange auf dem Rücken, Knie stabil',
      [k.squatKneeCue]: 'Knie über den Zehen',
      [k.legExtensionName]: 'Knie-Strecker (Maschine)',
      [k.benchCue2]: 'Ausatmen beim Drücken',
    };
  }
  const check = (reqs, phrases) => {
    const pb = germanPhrasebook(phrases);
    return validatePhrasebook(pb, reqs, personalMarkers(toyDraft().profile, TAXONOMY, pb));
  };

  test('the translated knee caution, the squat\'s setup and cue and the leg extension\'s name that name the knee pass; so do the region label and a single word of the user\'s text ("beim")', () => {
    const reqs = requests();
    assert.deepEqual(check(reqs, passingPhrases(keys(reqs))), []);
  });

  test('a bench-press cue that names the knee is PHRASE_PERSONAL: the bench does not load the knee', () => {
    const reqs = requests();
    const k = keys(reqs);
    assert.deepEqual(problemList(check(reqs, { ...passingPhrases(k), [k.benchCue1]: 'Knie ruhig, zur Brustmitte' })), [['PHRASE_PERSONAL', k.benchCue1]]);
  });

  test('a phrase that copies "Knie schmerzt beim" is PHRASE_PERSONAL, even in the squat\'s setup, which concerns the knee', () => {
    const reqs = requests();
    const k = keys(reqs);
    const copied = 'Halt, wenn Knie schmerzt beim Beugen';
    assert.ok(copied.length <= 38);
    assert.deepEqual(problemList(check(reqs, { ...passingPhrases(k), [k.squatSetup]: copied })), [['PHRASE_PERSONAL', k.squatSetup]]);
  });

  test('the English region label is a marker in a translated phrase too: "Knees" in the bench setup is PHRASE_PERSONAL', () => {
    const reqs = requests();
    const k = keys(reqs);
    assert.deepEqual(problemList(check(reqs, { ...passingPhrases(k), [k.benchSetup]: 'Knees soft, feet planted' })), [['PHRASE_PERSONAL', k.benchSetup]]);
  });

  test('a template concerns no region: a STOP line that names the knee is PHRASE_PERSONAL', () => {
    const reqs = requests();
    const k = keys(reqs);
    assert.deepEqual(problemList(check(reqs, { ...passingPhrases(k), [k.stopLine]: 'Knie zwickt -> stoppen und tauschen.' })), [['PHRASE_PERSONAL', k.stopLine]]);
  });

  test('a swap target\'s name concerns the regions the target loads: "Knie-Liegestütz" for Push Up is PHRASE_PERSONAL', () => {
    const reqs = requests();
    const k = keys(reqs);
    assert.deepEqual(problemList(check(reqs, { ...passingPhrases(k), [k.pushUpName]: 'Knie-Liegestütz' })), [['PHRASE_PERSONAL', k.pushUpName]]);
  });

  test('every refused phrase is reported with its own key, the passing ones are not', () => {
    const reqs = requests();
    const k = keys(reqs);
    const phrases = {
      ...passingPhrases(k),
      [k.benchCue1]: 'Knie ruhig, zur Brustmitte',
      [k.squatSetup]: 'Halt, wenn Knie schmerzt beim Beugen',
      [k.benchSetup]: 'Knees soft, feet planted',
      [k.stopLine]: 'Knie zwickt -> stoppen und tauschen.',
      [k.pushUpName]: 'Knie-Liegestütz',
    };
    const expected = [k.benchCue1, k.squatSetup, k.benchSetup, k.stopLine, k.pushUpName].map((key) => ['PHRASE_PERSONAL', key]);
    const byKey = (a, b) => (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0);
    assert.deepEqual(problemList(check(reqs, phrases)).sort(byKey), expected.sort(byKey));
  });

  test('on a first build the markers come from the profile alone: the phrasebook under validation brings its own region label, so a bench cue naming "Knie" is still PHRASE_PERSONAL', () => {
    const reqs = requests();
    const k = keys(reqs);
    const markers = personalMarkers(toyDraft().profile, TAXONOMY);
    assert.ok(!markers.phrases.some((phrase) => tokensOf(phrase) === 'knie'), 'markers built without a phrasebook hold no German label');
    const minimal = germanPhrasebook({ 'region.knee': 'Knie', [k.benchCue1]: 'Knie ruhig halten' });
    assert.deepEqual(problemList(validatePhrasebook(minimal, reqs, markers)), [['PHRASE_PERSONAL', k.benchCue1]]);
    const full = germanPhrasebook({ ...passingPhrases(k), [k.benchCue1]: 'Knie ruhig halten' });
    assert.deepEqual(problemList(validatePhrasebook(full, reqs, markers)), [['PHRASE_PERSONAL', k.benchCue1]]);
    assert.deepEqual(validatePhrasebook(germanPhrasebook(passingPhrases(k)), reqs, markers), [], 'the phrases whose sources concern the knee still pass');
  });

  test('markers that lack a region the requests list (region.knee) still get its translated label: a bench cue naming "Knie" is PHRASE_PERSONAL (10.4, 10.7)', () => {
    const reqs = requests();
    const k = keys(reqs);
    assert.ok(reqs.some((request) => request.key === 'region.knee'), 'the requests list the reported knee');
    const stale = personalMarkers(makeProfile({ language: 'de' }), TAXONOMY);
    assert.deepEqual(stale.phrases, [], 'markers of a profile without the knee report');
    const pb = germanPhrasebook({ 'region.knee': 'Knie', [k.benchCue1]: 'Knie ruhig halten' });
    assert.deepEqual(problemList(validatePhrasebook(pb, reqs, stale)), [['PHRASE_PERSONAL', k.benchCue1]]);
  });

  test('the context may carry the run\'s profile and taxonomy in place of its markers ({R, profile, taxonomy}, 4.18): the same findings', () => {
    const reqs = requests();
    const k = keys(reqs);
    const ctx = { R, profile: toyDraft().profile, taxonomy: TAXONOMY };
    const refused = germanPhrasebook({ ...passingPhrases(k), [k.benchCue1]: 'Knie ruhig, zur Brustmitte' });
    assert.deepEqual(problemList(exported('validatePhrasebook')(refused, reqs, ctx)), [['PHRASE_PERSONAL', k.benchCue1]]);
    assert.deepEqual(exported('validatePhrasebook')(germanPhrasebook(passingPhrases(k)), reqs, ctx), []);
  });

  test('a context that also carries the database ({R, profile, taxonomy, db}) gives the same findings: a phrase is checked against marker phrases and copied runs only, which the database\'s words never exempt, so "Knees" in the bench setup is refused although the squat\'s cue reads "Knees track over the toes" (10.7)', () => {
    const reqs = requests();
    const k = keys(reqs);
    const profile = toyDraft().profile;
    const phrases = { ...passingPhrases(k), [k.benchCue1]: 'Knie ruhig, zur Brustmitte', [k.benchSetup]: 'Knees soft, feet planted', [k.squatSetup]: 'Halt, wenn Knie schmerzt beim Beugen' };
    const byKey = (a, b) => (a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0);
    const expected = [k.benchCue1, k.benchSetup, k.squatSetup].map((key) => ['PHRASE_PERSONAL', key]).sort(byKey);
    for (const ctx of [{ R, profile, taxonomy: TAXONOMY, db: swapDb() }, { R, profile, taxonomy: TAXONOMY }]) {
      assert.deepEqual(problemList(exported('validatePhrasebook')(germanPhrasebook(phrases), reqs, ctx)).sort(byKey), expected, ctx.db ? 'with the database' : 'without it');
      assert.deepEqual(exported('validatePhrasebook')(germanPhrasebook(passingPhrases(k)), reqs, ctx), []);
    }
  });

  test('without the rules or the profile\'s markers (or its profile and taxonomy) the call is refused with a TypeError, never run with a check skipped (4.18, D-012)', () => {
    const reqs = requests();
    const k = keys(reqs);
    const pb = germanPhrasebook({ ...passingPhrases(k), [k.benchCue1]: 'Knie ruhig, zur Brustmitte' });
    const profile = toyDraft().profile;
    const markers = personalMarkers(profile, TAXONOMY, pb);
    const contexts = [undefined, null, R, { R }, { R, profile }, { R, taxonomy: TAXONOMY }, { markers }, { profile, taxonomy: TAXONOMY }];
    for (const context of contexts) {
      assert.throws(() => exported('validatePhrasebook')(pb, reqs, context), TypeError, `context with ${context === null || context === undefined ? String(context) : Object.keys(context).join(', ')}`);
    }
  });
});

describe('input the personal-text check cannot work on is refused (the module\'s documented TypeError)', () => {
  test('personalMarkers without a profile object', () => {
    for (const profile of [undefined, null, 'profile', []]) {
      assert.throws(() => personalMarkers(profile, TAXONOMY), TypeError, JSON.stringify(profile));
    }
  });

  test('findPersonal without personalMarkers\' markers, or with an `as` that is neither {name: true} nor {phraseKey, concerns}', () => {
    const markers = personalMarkers(makeProfile({ injuries: [{ region: 'knee', description: 'Twinges on stairs' }] }), TAXONOMY);
    for (const bad of [undefined, null, {}, { phrases: 'knee' }]) {
      assert.throws(() => findPersonal('Knee Day', bad, { name: true }), TypeError, JSON.stringify(bad));
    }
    for (const as of [undefined, null, {}, { name: false }, { concerns: ['knee'] }]) {
      assert.throws(() => findPersonal('Knee Day', markers, as), TypeError, JSON.stringify(as));
    }
  });

  test('validatePhrasebook without the rules, or without the requests of phrasesNeeded', () => {
    const reqs = phrasesNeeded(toyDraft(), toyDb(), EN());
    const pb = germanPhrasebook({ [keyOf(reqs, BENCH.note.cues[0])]: 'Zur Brustmitte' });
    const markers = draftMarkers(pb);
    assert.throws(() => exported('validatePhrasebook')(pb, reqs), TypeError);
    assert.throws(() => exported('validatePhrasebook')(pb, reqs, { markers }), TypeError);
    for (const requests of [undefined, null, 'requests', {}]) {
      assert.throws(() => exported('validatePhrasebook')(pb, requests, { R, markers }), TypeError, JSON.stringify(requests));
    }
  });
});

describe('the routine note after a later report (DESIGN.md 10.3, 10.7, 16.4 #16)', () => {
  function session() {
    return { key: 'A', title: 'A - Upper', kind: 'U', status: 'active', agreedCount: 1, userRoutineLines: [], slots: [toySlot('A0', BENCH)] };
  }
  // The warm-up line names the lift the ramp sets go before (review findings P5R-07 and Stage 6 P1L-01): the session's
  // only lift, the bench press, at the profile's 60-minute cap.
  // D-093: the range line follows the warm-up line on every routine note.
  const tail = [
    'Warm-up: 5 min easy, then 2 light ramp sets before Bench Press (Barbell).',
    'Range: full, but only as far as you control without pain.',
    'Missed a day? Do the next session in order.',
    'Pain: mild and steady is OK; sharp, rising or lingering means stop and swap.',
    'General guidance, not medical advice.',
  ];

  test('"Upper Lower 4x" that then gets a lower-back injury at check-in keeps its routine note unchanged', () => {
    const before = makeProfile({ planName: 'Upper Lower 4x' });
    const after = makeProfile({ planName: 'Upper Lower 4x', injuries: [{ region: 'lower_back', aggravatingTags: ['hinge'], description: 'Aches after long drives' }] });
    const markersAfter = personalMarkers(after, TAXONOMY);
    assert.deepEqual(findPersonal('Upper Lower 4x', markersAfter, { name: true }), []);
    const ctx = { planName: 'Upper Lower 4x', noteVersion: 5, fullBodyPlan: false, warmupSets: false, taxonomy: TAXONOMY };
    const noteBefore = renderRoutineNote(session(), { ...ctx, profile: before, markers: personalMarkers(before, TAXONOMY) });
    const noteAfter = renderRoutineNote(session(), { ...ctx, profile: after, markers: markersAfter });
    assert.deepEqual(noteAfter.lines, ['Upper Lower 4x v5.', ...tail]);
    assert.deepEqual(noteAfter, noteBefore);
  });

  test('"Knee Strength" built before a knee report: its routine notes then read "Plan v5."', () => {
    const after = makeProfile({ planName: 'Knee Strength', injuries: [{ region: 'knee', aggravatingTags: ['deep_knee_flexion'], description: 'Twinges on stairs' }] });
    const markers = personalMarkers(after, TAXONOMY);
    assert.ok(findPersonal('Knee Strength', markers, { name: true }).length > 0);
    const note = renderRoutineNote(session(), { planName: 'Knee Strength', noteVersion: 5, fullBodyPlan: false, warmupSets: false, profile: after, taxonomy: TAXONOMY, markers });
    assert.deepEqual(note.lines, ['Plan v5.', ...tail]);
    assert.ok(!/knee/i.test(note.text), 'no line of the routine note names the region');
    assert.equal(note.length, ['Plan v5.', ...tail].join('\n').length);
  });

  test('"Knee Strength" with the current profile and taxonomy in place of the markers (4.18) reads "Plan v5." as well', () => {
    const after = makeProfile({ planName: 'Knee Strength', injuries: [{ region: 'knee', aggravatingTags: ['deep_knee_flexion'], description: 'Twinges on stairs' }] });
    const note = renderRoutineNote(session(), { planName: 'Knee Strength', noteVersion: 5, fullBodyPlan: false, warmupSets: false, profile: after, taxonomy: TAXONOMY });
    assert.deepEqual(note.lines, ['Plan v5.', ...tail]);
    const before = makeProfile({ planName: 'Knee Strength' });
    const named = renderRoutineNote(session(), { planName: 'Knee Strength', noteVersion: 5, fullBodyPlan: false, warmupSets: false, profile: before, taxonomy: TAXONOMY });
    assert.deepEqual(named.lines, ['Knee Strength v5.', ...tail]);
  });

  test('the markers built with the database allow-list its words: "Pinched Blades 3x" keeps its name with them and reads "Plan v5." with markers built without it (4.18)', () => {
    const profile = makeProfile({ planName: 'Pinched Blades 3x', anythingElse: 'Keep the blades pinched and the feet planted' });
    const ctx = { planName: 'Pinched Blades 3x', noteVersion: 5, fullBodyPlan: false, warmupSets: false };
    assert.deepEqual(renderRoutineNote(session(), { ...ctx, markers: personalMarkers(profile, TAXONOMY, null, toyDb()) }).lines, ['Pinched Blades 3x v5.', ...tail]);
    assert.deepEqual(renderRoutineNote(session(), { ...ctx, markers: personalMarkers(profile, TAXONOMY) }).lines, ['Plan v5.', ...tail]);
  });

  test('the current profile and taxonomy with the database in place of the markers (4.18: every caller that renders a routine note passes it): "Pinched Blades 3x" keeps its name with the database, as with markers built with it, and reads "Plan v5." without it', () => {
    const profile = makeProfile({ planName: 'Pinched Blades 3x', anythingElse: 'Keep the blades pinched and the feet planted' });
    const ctx = { planName: 'Pinched Blades 3x', noteVersion: 5, fullBodyPlan: false, warmupSets: false, profile, taxonomy: TAXONOMY };
    const withDb = renderRoutineNote(session(), { ...ctx, db: toyDb() });
    assert.deepEqual(withDb.lines, ['Pinched Blades 3x v5.', ...tail]);
    assert.deepEqual(withDb, renderRoutineNote(session(), { ...ctx, markers: personalMarkers(profile, TAXONOMY, null, toyDb()) }));
    // Without the database the warm-up line cannot name its lifts (Stage 6 P1L-01), so the call without it writes ramp
    // sets into the routine, whose line needs no database; the name check is the same either way.
    assert.equal(renderRoutineNote(session(), { ...ctx, warmupSets: true, db: undefined }).lines[0], 'Plan v5.');
    assert.throws(() => renderRoutineNote(session(), { ...ctx, db: undefined }), TypeError, 'described ramp sets need the database');
  });
});

// ---------------------------------------------------------------------------------------------------------------
// Stage 4d: phrasesNeeded's input (8.1 change 132), the region labels of a translation and the drop after a later
// report (8.1 change 131). Readings: a phrasebook "translates any phrase" when it holds a key other than a
// `region.<id>` label; a label that is empty or has no letter does not count as carried; the problems come one per
// missing region in region order, after the other problems; the dropped set (`withDroppedPhrases`, this module's
// export for 4.18's `dropped`) maps each newly dropped key to the text it had.

describe('phrasesNeeded takes {prescription, profile} (DESIGN.md 4.18, 8.1 change 132; S4-12-RR-04)', () => {
  test('{prescription, profile} lists what the plan with its profile lists; base null or left out is data/notes/en.json', () => {
    const plan = toyDraft();
    const x = { prescription: plan.prescription, profile: plan.profile };
    const expected = phrasesNeeded(plan, swapDb(), EN());
    assert.deepEqual(phrasesNeeded(x, swapDb(), EN()), expected);
    assert.deepEqual(phrasesNeeded(x, swapDb(), null), expected);
    assert.deepEqual(phrasesNeeded(x, swapDb()), expected);
    assert.ok(expected.some((r) => r.key === 'region.knee'));
  });

  test('a DraftPlan of 4.11 ({schema, name, prescription, draft, validation}: no profile) is a TypeError, never read as "no reported region"', () => {
    const plan = toyDraft();
    const draftPlan = { schema: 'draft-plan/1', name: plan.name, prescription: plan.prescription, draft: { loads: [], findings: [] }, validation: null };
    assert.throws(() => phrasesNeeded(draftPlan, swapDb(), null), TypeError);
  });

  test('a profile that is missing or whose injuries is not an array is a TypeError; an empty injuries array lists no region label', () => {
    const { prescription, profile } = toyDraft();
    for (const bad of [undefined, null, 'plan', { prescription }, { prescription, profile: null }, { prescription, profile: { ...profile, injuries: undefined } }, { prescription, profile: { ...profile, injuries: { knee: true } } }]) {
      assert.throws(() => phrasesNeeded(bad, swapDb(), null), TypeError, JSON.stringify(bad)?.slice(0, 60));
    }
    const none = phrasesNeeded({ prescription, profile: { ...profile, injuries: [] } }, swapDb(), null);
    assert.ok(!none.some((r) => r.key.startsWith('region.')));
    assert.ok(none.some((r) => r.key === 'entry.bench_press_barbell.setup'));
  });
});


// The German stored phrasebook of 10.7's case: supplied before the knee report, so it carries no region label. Its
// bench cue names the knee ("Knie ruhig, zur Brustmitte"), which no check could see then.
const STORED_PHRASES = Object.freeze({
  'label.HOW': 'WIE:',
  'label.SWAP': 'TAUSCH:',
  'entry.bench_press_barbell.setup': 'Füße fest, Schulterblätter zusammen',
  'entry.bench_press_barbell.cue.1': 'Knie ruhig, zur Brustmitte',
  'entry.bench_press_barbell.cue.2': 'Ausatmen beim Drücken',
  'entry.squat_barbell.setup': 'Stange auf dem Rücken, Knie stabil',
  'entry.squat_barbell.cue.2': 'Knie über den Zehen',
  'name.leg_extension_machine': 'Knie-Strecker (Maschine)',
  'name.push_up': 'Liegestütz',
  'stop.line': 'stechender Schmerz -> stoppen und tauschen.',
});
const storedGerman = (extra = {}) => germanPhrasebook({ ...STORED_PHRASES, ...extra });
const kneeProfile = () => toyDraft().profile;
const requestsFor = (profile) => phrasesNeeded({ prescription: toyDraft().prescription, profile }, swapDb(), null);

describe('validatePhrasebook: the label of every reported region in a translation (PHRASE_REGION_MISSING; DESIGN.md 10.4, 10.7, 8.1 change 131; S4-12-RR-03)', () => {
  const check = (pb, profile = kneeProfile()) => exported('validatePhrasebook')(pb, requestsFor(profile), { R, profile, taxonomy: TAXONOMY });

  test('10.7\'s German case: without region.knee the phrasebook is refused with PHRASE_REGION_MISSING for that key, where its bench cue naming "Knie" passed unseen before', () => {
    const problems = check(storedGerman());
    assert.deepEqual(problemList(problems), [['PHRASE_REGION_MISSING', 'region.knee']]);
    assert.ok(typeof problems[0].message === 'string' && problems[0].message.includes('region.knee'));
    assert.ok(!/schmerzt|treppen/i.test(problems[0].message), 'the message repeats nothing of the profile');
  });

  test('with the label the same phrasebook gets the bench cue\'s PHRASE_PERSONAL instead, and the phrases that concern the knee pass', () => {
    assert.deepEqual(problemList(check(storedGerman({ 'region.knee': 'Knie' }))), [['PHRASE_PERSONAL', 'entry.bench_press_barbell.cue.1']]);
    assert.deepEqual(check(storedGerman({ 'region.knee': 'Knie', 'entry.bench_press_barbell.cue.1': 'Zur Brustmitte' })), []);
  });

  test('the same with the markers in the context ({R, markers}, built with the phrasebook)', () => {
    const pb = storedGerman();
    const markers = personalMarkers(kneeProfile(), TAXONOMY, pb);
    assert.deepEqual(problemList(exported('validatePhrasebook')(pb, requestsFor(kneeProfile()), { R, markers })), [['PHRASE_REGION_MISSING', 'region.knee']]);
  });

  test('one problem per missing region, in region order: shoulder and knee reported, then only the shoulder once the knee is labelled', () => {
    const profile = makeProfile({ language: 'de', injuries: [{ region: 'knee', description: '' }, { region: 'shoulder', description: '' }] });
    const pb = germanPhrasebook({ 'entry.bench_press_barbell.setup': 'Füße fest, Schulterblätter zusammen' });
    assert.deepEqual(problemList(check(pb, profile)), [['PHRASE_REGION_MISSING', 'region.shoulder'], ['PHRASE_REGION_MISSING', 'region.knee']]);
    const knee = germanPhrasebook({ ...pb.phrases, 'region.knee': 'Knie' });
    assert.deepEqual(problemList(check(knee, profile)), [['PHRASE_REGION_MISSING', 'region.shoulder']]);
    assert.deepEqual(check(germanPhrasebook({ ...knee.phrases, 'region.shoulder': 'Schulter' }), profile), []);
  });

  test('no label is needed in English (lang "en" or "en-GB": the English label is a marker already), with no reported region, or in a phrasebook that holds region labels only', () => {
    const english = (lang) => ({ schema: 'phrasebook/1', lang, phrases: { 'stop.line': 'sharp, rising or lingering pain -> stop, then swap.' } });
    assert.deepEqual(check(english('en')), []);
    assert.deepEqual(check(english('en-GB')), []);
    assert.deepEqual(check(storedGerman(), makeProfile({ language: 'de' })), []);
    assert.deepEqual(check(germanPhrasebook({ 'region.knee': 'Knie' })), []);
    assert.deepEqual(check(germanPhrasebook({})), []);
  });

  test('an empty label is not a label: PHRASE_EMPTY and PHRASE_REGION_MISSING', () => {
    assert.deepEqual(problemList(check(storedGerman({ 'region.knee': ' ' }))), [['PHRASE_EMPTY', 'region.knee'], ['PHRASE_REGION_MISSING', 'region.knee']]);
  });

  test('a label without a letter names no region and is not carried: "...", "—" and "12" are PHRASE_REGION_MISSING, so the bench cue naming "Knie" is never passed unseen (S4-12-RR-03-a)', () => {
    for (const label of ['...', '—', '12', '- / -']) {
      const problems = check(storedGerman({ 'region.knee': label }));
      assert.deepEqual(problemList(problems), [['PHRASE_REGION_MISSING', 'region.knee']], label);
      assert.ok(problems[0].message.includes('region.knee'), label);
    }
    assert.deepEqual(problemList(check(storedGerman({ 'region.knee': '(Knie)' }))), [['PHRASE_PERSONAL', 'entry.bench_press_barbell.cue.1']]);
  });
});

describe('withDroppedPhrases: the stored phrases a later report withdraws (DESIGN.md 4.18 dropped, 10.4, 10.7, 8.1 change 131; S4-12-RR-03)', () => {
  const dropFor = (pb, profile = kneeProfile()) => exported('withDroppedPhrases')(pb, requestsFor(profile), { profile, taxonomy: TAXONOMY });
  // Every stored phrase whose request does not concern the knee: the bench's setup and cues (shoulder, elbow, wrist),
  // Push Up's name (shoulder, elbow, wrist) and the templates (none). The squat's setup and cue and the leg
  // extension's name concern the knee and stay.
  const WITHDRAWN = ['entry.bench_press_barbell.cue.1', 'entry.bench_press_barbell.cue.2', 'entry.bench_press_barbell.setup', 'label.HOW', 'label.SWAP', 'name.push_up', 'stop.line'];

  test('is exported', () => {
    assert.equal(typeof api.withDroppedPhrases, 'function', `withDroppedPhrases missing${loadErrors.length > 0 ? `: ${loadErrors.join('; ')}` : ''}`);
  });

  test('before the report nothing is dropped: the phrasebook comes back as it is', () => {
    const pb = storedGerman();
    assert.equal(dropFor(pb, makeProfile({ language: 'de' })), pb);
  });

  test('after a knee report, without region.knee, every stored phrase whose request does not concern the knee is dropped with its text, the bench cue included', () => {
    const pb = storedGerman();
    const before = structuredClone(pb);
    const out = dropFor(pb);
    assert.deepEqual(Object.keys(out.dropped).sort(), WITHDRAWN);
    for (const key of WITHDRAWN) assert.equal(out.dropped[key], STORED_PHRASES[key], key);
    assert.deepEqual(out.phrases, pb.phrases, 'the phrases themselves stay stored');
    assert.deepEqual(pb, before, 'the input is not changed');
  });

  test('the notes then read in English wherever a phrase was dropped, and in German where its source concerns the knee (10.7\'s German case)', () => {
    const phrasebook = dropFor(storedGerman());
    const render = exported('renderExerciseNote');
    const rx = { load: 6000, sets: 3, repRange: [8, 12], target: 8, effort: { rirMin: 1, rirMax: 2 }, topSet: null, backoff: null, durationSec: null, distanceM: null, next: { allSetsAt: 12, load: 6250, restartAt: 8 }, grid: { kind: 'linear', unit: 'kg', base: 2000, step: 250, max: null } };
    const base = { unit: 'kg', instruction: null, stressByRegion: {}, safetyLine: false, carried: {}, phrasebook, R };
    const bench = render(toySlot('A1', BENCH), { ...base, entry: BENCH, rx, swaps: [{ entryId: PUSH_UP.id, title: PUSH_UP.hevy.title }], cautionIds: [] });
    assert.equal(bench.lines.HOW, 'HOW: Feet planted, shoulder blades pinched. Lower to mid-chest. Press up and slightly back.');
    assert.equal(bench.lines.SWAP, 'SWAP: Push Up');
    const squat = render(toySlot('A0', SQUAT, ['box_depth_slow_descent']), { ...base, entry: SQUAT, rx, swaps: [{ entryId: UNUSED.id, title: UNUSED.hevy.title }], cautionIds: ['box_depth_slow_descent'], stressByRegion: { knee: 2 } });
    assert.equal(squat.lines.HOW, 'HOW: Box depth, slow descent. Stange auf dem Rücken, Knie stabil. Sit between the hips. Knie über den Zehen. Drive up through mid-foot.');
    assert.equal(squat.lines.SWAP, 'SWAP: Knie-Strecker (Maschine)');
  });

  test('once the skill supplies the label, only a phrase that names the knee from a source that does not concern it is dropped', () => {
    const out = dropFor(storedGerman({ 'region.knee': 'Knie' }));
    assert.deepEqual(out.dropped, { 'entry.bench_press_barbell.cue.1': 'Knie ruhig, zur Brustmitte' });
    const clean = storedGerman({ 'region.knee': 'Knie', 'entry.bench_press_barbell.cue.1': 'Zur Brustmitte' });
    assert.equal(dropFor(clean), clean);
  });

  test('a stored label without a letter ("..." or "—") is no label: every stored phrase whose request does not concern the knee is dropped, as without it (S4-12-RR-03-a)', () => {
    for (const label of ['...', '—']) {
      const out = dropFor(storedGerman({ 'region.knee': label }));
      assert.deepEqual(Object.keys(out.dropped).sort(), WITHDRAWN, label);
      assert.equal(out.dropped['entry.bench_press_barbell.cue.1'], 'Knie ruhig, zur Brustmitte', label);
    }
  });

  test('an English stored phrasebook needs no label: only a phrase naming the knee from a source that does not concern it is dropped', () => {
    const english = (phrases) => ({ schema: 'phrasebook/1', lang: 'en', phrases });
    const kept = english({ 'stop.line': 'sharp pain -> stop and swap.' });
    assert.equal(dropFor(kept), kept);
    assert.deepEqual(dropFor(english({ 'stop.line': 'knee pain -> stop and swap.' })).dropped, { 'stop.line': 'knee pain -> stop and swap.' });
  });

  test('keys dropped before stay dropped as given; the markers may come in the context instead of the profile', () => {
    const pb = { ...storedGerman(), dropped: ['name.push_up'] };
    const out = dropFor(pb);
    assert.equal(out.dropped['name.push_up'], null);
    assert.deepEqual(Object.keys(out.dropped).sort(), WITHDRAWN);
    const markers = personalMarkers(kneeProfile(), TAXONOMY, storedGerman());
    assert.deepEqual(exported('withDroppedPhrases')(storedGerman(), requestsFor(kneeProfile()), { markers }).dropped, dropFor(storedGerman()).dropped);
  });

  test('a phrasebook without phrases comes back as it is; without the requests or the current profile the call is refused (TypeError), never skipped', () => {
    const fn = exported('withDroppedPhrases');
    const reqs = requestsFor(kneeProfile());
    const ctx = { profile: kneeProfile(), taxonomy: TAXONOMY };
    assert.equal(fn(null, reqs, ctx), null);
    const empty = { schema: 'phrasebook/1', lang: 'de' };
    assert.equal(fn(empty, reqs, ctx), empty);
    for (const requests of [undefined, null, {}]) assert.throws(() => fn(storedGerman(), requests, ctx), TypeError);
    for (const context of [undefined, null, {}, { profile: kneeProfile() }, { taxonomy: TAXONOMY }]) assert.throws(() => fn(storedGerman(), reqs, context), TypeError);
  });
});
