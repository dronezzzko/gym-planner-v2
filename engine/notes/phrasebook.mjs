import { createRequire } from 'node:module';

/**
 * The phrase side of DESIGN.md section 10: the keys translations are stored under, the personal-text check of 10.7
 * (D-012), the list of phrases a plan needs (10.4), the validation of a phrasebook the skill supplies and the stored
 * phrases a later report withdraws (10.7 `dropped`).
 *
 * @typedef {import('../rules/load.mjs').Rules} Rules
 * @typedef {{schema?: string, lang?: string, phrases?: Record<string, string>,
 *   dropped?: string[] | Record<string, string>}} Phrasebook a phrasebook (`schemas/phrasebook.schema.json`); `dropped`
 *   exists only in memory: the keys of stored phrases withdrawn after a later report (10.7), optionally with the text
 *   they had, so the notes that used them are rendered again
 * @typedef {{key: string, en: string, placeholders: string[], maxLength: number, concerns: string[]}} PhraseRequest
 *   `placeholders` are written with their braces (`"{sets}"`); `concerns` are the joint regions the phrase's source
 *   concerns (10.7): none for a template, the caution's region, every region an entry or a swap target loads, or the
 *   region a region label names
 * @typedef {{region?: string, tokens: string[]}} MarkerPhrase
 * @typedef {{phrases: MarkerPhrase[], freeTokens: Set<string>, freeText: string[][]}} Markers
 * @typedef {{code: string, key: string | null, message: string, details?: object}} PhraseProblem
 */

const require = createRequire(import.meta.url);
const EN = deepFreeze(require('../../data/notes/en.json'));

const PERSONAL_TOKEN_MIN_LETTERS = 4;
const PERSONAL_RUN_TOKENS = 3;
const SCHEMA_ID = 'phrasebook/1';
const LANGUAGE_TAG = /^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/;
const PLACEHOLDER = /\{([A-Za-z][A-Za-z0-9]*)\}/g;
const NON_WORD = /[^\p{L}\p{M}\p{N}]+/u;
const LETTER = /\p{L}/u;
const LINE_BREAK = /[\r\n\p{Zl}\p{Zp}]/u;
const LABEL_PREFIX = 'label.';
const REGION_PREFIX = 'region.';
const ENGLISH = 'en';
const LABEL_END = ':';
const REGION_ORDER = ['shoulder', 'elbow', 'wrist', 'neck', 'lower_back', 'hip', 'knee', 'ankle'];
// DESIGN.md 6a: the database limits V8's worst-case proof rests on (setup 38, cue 28, caution text 36) and the
// longest built-in Hevy title (41) on each side of a SWAP line (10.2).
const ENTRY_TEXT_LIMITS = Object.freeze({ setup: 38, cue: 28, caution: 36, name: 41, region: 40 });
// Room a translated template gets over its English text; the budget itself is enforced on the rendered note (10.4).
const TEMPLATE_SLACK = 1.25;
const TEMPLATE_MIN_EXTRA = 6;
const STOP_WORDS = new Set(Array.isArray(EN.stopWords) ? EN.stopWords.map((word) => normWord(word)) : []);
const EN_WORDS = wordSet(EN.phrases, EN.stopWords);
const taxonomyWords = new WeakMap();
const databaseWords = new WeakMap();

/**
 * The phrase keys translations are stored under (DESIGN.md 10.4); template keys are those of `data/notes/en.json`.
 */
export const phraseKey = Object.freeze({
  /** @param {string} label DO, HOW, PROGRESS, SWAP or STOP */
  label: (label) => `${LABEL_PREFIX}${label}`,
  /** @param {string} entryId */
  setup: (entryId) => `entry.${entryId}.setup`,
  /** @param {string} entryId @param {number} index 0-based cue index */
  cue: (entryId, index) => `entry.${entryId}.cue.${index + 1}`,
  /** @param {string} entryId @param {string} cautionId */
  caution: (entryId, cautionId) => `caution.${entryId}.${cautionId}`,
  /** @param {string} entryId a swap target */
  name: (entryId) => `name.${entryId}`,
  /** @param {string} regionId */
  region: (regionId) => `${REGION_PREFIX}${regionId}`,
});

/**
 * The markers of the personal-text check (DESIGN.md 10.7, D-012) for the current profile: marker phrases (each
 * reported region's English label, also with a final "s", the phrasebook's label for it under `region.<id>`, and the
 * English labels of its aggravating and restriction tags, which carry no region and count for plan names only),
 * free-text tokens (words of at least 4 letters from the profile's free text that are neither stop words nor
 * allow-listed) and the free text itself as token runs. The allow-list is every word of `data/notes/en.json`, of the
 * taxonomy, of the database's text when `db` is given, and of the phrasebook other than its region labels.
 * @param {object} profile the Profile (6c)
 * @param {object} taxonomy the taxonomy (loaded or raw); its `movementTags` give the tag labels
 * @param {Phrasebook | null} [phrasebook] the plan's validated phrasebook, when its language is not English
 * @param {object | null} [db] the Database; its English text joins the allow-list (without it, more words of the
 *   user's free text count as personal, which only makes the plan-name check stricter)
 * @returns {Markers}
 * @throws {TypeError} when the profile is not an object
 */
export function personalMarkers(profile, taxonomy, phrasebook = null, db = null) {
  if (!isObject(profile)) throw new TypeError('personalMarkers needs the profile object.');
  const dropped = droppedKeys(phrasebook);
  const tags = movementTagIndex(taxonomy);
  const phrases = [];
  const addPhrase = phraseCollector(phrases);
  for (const injury of listOf(profile.injuries).filter(isObject)) {
    if (typeof injury.region === 'string' && injury.region !== '') addRegionPhrases(addPhrase, injury.region, phrasebook, dropped);
    for (const tagId of [...listOf(injury.aggravatingTags), ...listOf(injury.restrictionTags)]) {
      const label = tags.get(tagId);
      if (typeof label === 'string') addPhrase(tokenize(label), undefined);
    }
  }
  const allowed = [EN_WORDS, wordsOfTaxonomy(taxonomy), wordsOfDatabase(db), phrasebookWords(phrasebook, dropped)];
  const freeText = [];
  const freeTokens = new Set();
  for (const text of freeTexts(profile)) {
    const tokens = tokenize(text);
    if (tokens.length === 0) continue;
    freeText.push(tokens);
    for (const token of tokens) {
      if (letterCount(token) < PERSONAL_TOKEN_MIN_LETTERS || STOP_WORDS.has(token)) continue;
      if (!allowed.some((words) => words.has(token))) freeTokens.add(token);
    }
  }
  return { phrases, freeTokens, freeText };
}

/**
 * The markers of the current profile that a personal-text check (DESIGN.md 10.7) runs with, read from a context: its
 * `markers` (from `personalMarkers`), else built from its `profile` and `taxonomy`, with its `db` when given (4.18:
 * the database's English text joins the allow-list). The phrasebook's own label of each reported region
 * (`region.<id>`, also the English label of each region in `regions`) is added, so the check never misses a region
 * label that the given markers were built without (a phrasebook supplied in this run, for one).
 * @param {{markers?: Markers, profile?: object, taxonomy?: object, db?: object} | null | undefined} context
 * @param {Phrasebook | null} phrasebook
 * @param {Iterable<string>} [regions] further reported regions, such as the `region.<id>` requests of `phrasesNeeded`
 * @returns {Markers | null} null when the context carries neither markers nor a profile and a taxonomy: the caller
 *   cannot run the check and must refuse (fail closed)
 */
export function contextMarkers(context, phrasebook, regions = []) {
  if (!isObject(context)) return null;
  let base = null;
  if (isObject(context.markers) && Array.isArray(context.markers.phrases)) base = context.markers;
  else if (isObject(context.profile) && isObject(context.taxonomy)) base = personalMarkers(context.profile, context.taxonomy, phrasebook, isObject(context.db) ? context.db : null);
  if (base === null) return null;
  const phrases = base.phrases.filter((phrase) => isObject(phrase) && Array.isArray(phrase.tokens));
  const addPhrase = phraseCollector(phrases);
  const reported = new Set([...phrases.map((phrase) => phrase.region), ...regions].filter((region) => typeof region === 'string' && region !== ''));
  const dropped = droppedKeys(phrasebook);
  for (const region of [...reported].sort(byRegionOrder)) addRegionPhrases(addPhrase, region, phrasebook, dropped);
  return { phrases, freeTokens: base.freeTokens instanceof Set ? base.freeTokens : new Set(listOf(base.freeTokens)), freeText: listOf(base.freeText) };
}

/**
 * The personal-text check of DESIGN.md 10.7. A plan name (`{name: true}`) is checked against every marker phrase and
 * every free-text token; a translated phrase is checked against the region phrases of regions its source does not
 * concern and against runs of 3 or more consecutive tokens copied from the profile's free text (single words are not
 * checked in phrases). Text is tokenised as everywhere: NFC, case-folded, split on anything not a letter or digit.
 * @param {string} text
 * @param {Markers} markers from `personalMarkers`
 * @param {{name: true} | {phraseKey: string, concerns: string[]}} as
 * @returns {string[]} the offending words or runs (case-folded, in order of appearance); empty when the text passes
 * @throws {TypeError} for markers that are not `personalMarkers`' shape, or an `as` that is neither form
 */
export function findPersonal(text, markers, as) {
  if (!isObject(markers) || !Array.isArray(markers.phrases)) throw new TypeError('findPersonal needs the markers of personalMarkers.');
  const forName = isObject(as) && as.name === true;
  if (!forName && !(isObject(as) && typeof as.phraseKey === 'string')) {
    throw new TypeError('findPersonal needs {name: true} or {phraseKey, concerns}.');
  }
  if (typeof text !== 'string') return [];
  const tokens = tokenize(text);
  const found = [];
  const add = (word) => {
    if (!found.includes(word)) found.push(word);
  };
  if (forName) {
    for (const phrase of markers.phrases) if (containsRun(tokens, listOf(phrase?.tokens))) add(phrase.tokens.join(' '));
    const free = markers.freeTokens instanceof Set ? markers.freeTokens : new Set(listOf(markers.freeTokens));
    for (const token of tokens) if (free.has(token)) add(token);
    return found;
  }
  const concerns = new Set(listOf(as.concerns));
  for (const phrase of markers.phrases) {
    if (typeof phrase?.region !== 'string' || concerns.has(phrase.region)) continue;
    if (containsRun(tokens, listOf(phrase.tokens))) add(phrase.tokens.join(' '));
  }
  for (const run of copiedRuns(tokens, listOf(markers.freeText))) add(run);
  return found;
}

/**
 * The phrases a translation of this plan needs (DESIGN.md 10.4): every template of the English phrasebook, then, for
 * each managed slot in plan order, its entry's `note.setup` and `note.cues`, the text of the slot's cautions and a
 * display name for each swap target and alternative, and last the label of each reported region (read only by the
 * personal-text check). Keys are unique; the first request of a key wins.
 * @param {{prescription: object, profile: object}} x the plan's prescription (`sessions`) and the profile the phrases
 *   are checked against (the build's profile; at recalculation the candidate's), whose `injuries` give the
 *   `region.<id>` requests (4.18, 8.1 change 132: a DraftPlan carries no profile, so its caller passes
 *   `{prescription: draft.prescription, profile}`)
 * @param {object} db the Database (`entries` as a Map or an array)
 * @param {Phrasebook | null} [base] the English phrasebook whose templates are listed; null or without `phrases`, the
 *   engine's own `data/notes/en.json`
 * @returns {PhraseRequest[]}
 * @throws {TypeError} when `x.profile` is missing or its `injuries` is not an array: never read as "no reported region",
 *   which would leave the region labels the personal-text check needs unrequested (D-012)
 */
export function phrasesNeeded(x, db, base = null) {
  if (!isObject(x) || !isObject(x.profile) || !Array.isArray(x.profile.injuries)) {
    throw new TypeError('phrasesNeeded needs {prescription, profile} with the profile\'s injuries array: the region labels of the personal-text check (10.7) come from it.');
  }
  const out = [];
  const seen = new Set();
  const add = (key, en, maxLength, concerns) => {
    if (seen.has(key) || typeof en !== 'string' || en.trim() === '') return;
    seen.add(key);
    const text = en.normalize('NFC').trim();
    out.push({ key, en: text, placeholders: placeholdersOf(text), maxLength: Math.max(maxLength, text.length), concerns });
  };
  const templates = isObject(base?.phrases) ? base.phrases : EN.phrases;
  for (const [key, en] of Object.entries(templates)) {
    if (typeof en === 'string') add(key, en, Math.max(Math.ceil(en.length * TEMPLATE_SLACK), en.length + TEMPLATE_MIN_EXTRA), []);
  }
  const lookup = entryLookup(db);
  const named = [];
  for (const session of listOf(x.prescription?.sessions).filter(isObject)) {
    for (const slot of listOf(session.slots).filter(isObject)) {
      if (slot.managed !== true) continue;
      const entry = lookup(slot.entryId);
      if (entry === null) continue;
      const regions = loadedRegions(entry);
      add(phraseKey.setup(entry.id), entry.note?.setup, ENTRY_TEXT_LIMITS.setup, regions);
      listOf(entry.note?.cues).forEach((cue, i) => add(phraseKey.cue(entry.id, i), cue, ENTRY_TEXT_LIMITS.cue, regions));
      for (const cautionId of listOf(slot.cautionIds)) {
        const caution = listOf(entry.cautions).find((c) => c?.id === cautionId);
        if (caution) add(phraseKey.caution(entry.id, caution.id), caution.noteText, ENTRY_TEXT_LIMITS.caution, [caution.region]);
      }
      for (const targetId of [...listOf(entry.swaps).map((swap) => swap?.entryId), ...listOf(slot.alternatives)]) named.push(targetId);
    }
  }
  for (const targetId of named) {
    const target = lookup(targetId);
    if (target !== null) add(phraseKey.name(target.id), hevyTitle(target), ENTRY_TEXT_LIMITS.name, loadedRegions(target));
  }
  for (const region of reportedRegions(x.profile)) {
    add(phraseKey.region(region), region.replaceAll('_', ' '), ENTRY_TEXT_LIMITS.region, [region]);
  }
  return out;
}

/**
 * Validates a phrasebook the skill supplies (DESIGN.md 10.4): every phrase answers a request, keeps exactly the
 * request's placeholders, holds no line break, no character of `notes.forbiddenChars` and no marker of
 * `notes.markupMarkers`, fits the request's `maxLength` (UTF-16 length of the NFC text); labels end in their only ":"
 * and stay unique (a translated label against the others as written, English where untranslated); and no phrase fails
 * the personal-text check of 10.7 against the current profile (`PHRASE_PERSONAL`), whose region labels include this
 * phrasebook's own `region.<id>` labels; and a phrasebook whose language is not English and that translates any
 * phrase carries the label of every reported region, the check's only view of the region's name in that language
 * (`PHRASE_REGION_MISSING`, one per region with its key, 10.7, 8.1 change 131; a label without a letter names no
 * region and is not carried). Other missing phrases are allowed: they fall back to English.
 * @param {Phrasebook} pb
 * @param {PhraseRequest[]} requests from `phrasesNeeded`
 * @param {{R: Rules, markers: Markers} | {R: Rules, profile: object, taxonomy: object, db?: object}} ctx the rules
 *   (the character rules live in the rules file; `rules` is accepted for `R`) and the current profile, as its
 *   `markers` (`personalMarkers`) or as the profile and the taxonomy (and optionally the database) to build them from;
 *   neither check can run without them, so the call is refused rather than skipping a check (4.18)
 * @returns {PhraseProblem[]} empty when the phrasebook passes; codes PHRASEBOOK_INVALID, PHRASE_UNKNOWN,
 *   PHRASE_INVALID, PHRASE_EMPTY, PHRASE_LINE_BREAK, PHRASE_PLACEHOLDER, PHRASE_FORBIDDEN_CHAR, PHRASE_MARKUP,
 *   PHRASE_TOO_LONG, PHRASE_LABEL, PHRASE_PERSONAL and PHRASE_REGION_MISSING
 * @throws {TypeError} without the Rules object or the current profile's markers (or its profile and taxonomy), or when
 *   `requests` is not an array
 */
export function validatePhrasebook(pb, requests, ctx) {
  const R = rulesOf(ctx);
  if (!Array.isArray(requests)) throw new TypeError('validatePhrasebook needs the requests of phrasesNeeded.');
  const markers = contextMarkers(ctx, isObject(pb) ? pb : null, regionRequests(requests));
  if (markers === null) {
    throw new TypeError('validatePhrasebook needs the current profile for the personal-text check of 10.7: pass {R, markers} (personalMarkers) or {R, profile, taxonomy} as its third argument.');
  }
  const forbidden = listOf(R.get('notes.forbiddenChars')).filter((c) => typeof c === 'string' && c !== '');
  const markups = listOf(R.get('notes.markupMarkers')).filter((m) => typeof m === 'string' && m !== '');
  const problems = [];
  const problem = (code, key, message, details) => problems.push(details === undefined ? { code, key, message } : { code, key, message, details });
  if (!isObject(pb)) {
    problem('PHRASEBOOK_INVALID', null, 'The phrasebook must be an object {schema: "phrasebook/1", lang, phrases}.');
    return problems;
  }
  if (pb.schema !== SCHEMA_ID) problem('PHRASEBOOK_INVALID', null, `The phrasebook's schema must be "${SCHEMA_ID}".`);
  if (typeof pb.lang !== 'string' || !LANGUAGE_TAG.test(pb.lang)) problem('PHRASEBOOK_INVALID', null, 'The phrasebook needs a BCP 47 language tag in lang, for example "de" or "pt-BR".');
  if (!isObject(pb.phrases)) {
    problem('PHRASEBOOK_INVALID', null, 'The phrasebook needs a phrases object mapping each key to its translation.');
    return problems;
  }
  const byKey = new Map(requests.filter((r) => isObject(r) && typeof r.key === 'string').map((r) => [r.key, r]));
  const accepted = new Map();
  for (const [key, value] of Object.entries(pb.phrases)) {
    const request = byKey.get(key);
    if (request === undefined) {
      problem('PHRASE_UNKNOWN', key, `${key} is not a phrase this plan asks for; translate only the keys the phrases command lists.`);
      continue;
    }
    if (typeof value !== 'string') {
      problem('PHRASE_INVALID', key, `${key} must be a string.`);
      continue;
    }
    const text = value.normalize('NFC').trim();
    if (text === '') {
      problem('PHRASE_EMPTY', key, `${key} is empty; leave the key out to keep the English text.`);
      continue;
    }
    const before = problems.length;
    if (LINE_BREAK.test(value)) problem('PHRASE_LINE_BREAK', key, `${key} contains a line break; every phrase must stay on one line.`);
    const wanted = placeholdersOf(request.en);
    const given = placeholdersOf(text);
    const missing = wanted.filter((p) => !given.includes(p));
    const unknown = given.filter((p) => !wanted.includes(p));
    if (missing.length > 0 || unknown.length > 0) {
      const parts = [];
      if (missing.length > 0) parts.push(`keep ${missing.join(', ')}`);
      if (unknown.length > 0) parts.push(`remove ${unknown.join(', ')}`);
      problem('PHRASE_PLACEHOLDER', key, `${key} must keep exactly the placeholders of its English text: ${parts.join(' and ')}.`, { missing, unknown });
    }
    for (const ch of forbidden) if (text.includes(ch)) problem('PHRASE_FORBIDDEN_CHAR', key, `${key} contains ${JSON.stringify(ch)}, which notes never contain.`);
    for (const marker of markups) if (text.includes(marker)) problem('PHRASE_MARKUP', key, `${key} contains the Markdown marker ${JSON.stringify(marker)}; notes are plain text.`);
    const maxLength = Number.isInteger(request.maxLength) ? request.maxLength : request.en.length;
    if (text.length > maxLength) problem('PHRASE_TOO_LONG', key, `${key} has ${text.length} characters; shorten it to at most ${maxLength}.`, { length: text.length, maxLength });
    if (key.startsWith(LABEL_PREFIX) && !isLabelText(text)) {
      problem('PHRASE_LABEL', key, `${key} is a label: it must end in ":" and contain no other ":", for example "${request.en}".`);
    }
    const words = findPersonal(text, markers, { phraseKey: key, concerns: listOf(request.concerns) });
    if (words.length > 0) {
      problem('PHRASE_PERSONAL', key, `${key} repeats something personal from the profile (${words.join(', ')}); reword it in general terms.`, { words });
    }
    if (problems.length === before) accepted.set(key, text);
  }
  const labels = new Map();
  for (const request of byKey.values()) {
    if (!request.key.startsWith(LABEL_PREFIX)) continue;
    const text = accepted.get(request.key) ?? request.en;
    if (labels.has(text)) {
      problem('PHRASE_LABEL', request.key, `${request.key} reads "${text}", like ${labels.get(text)}; every label must be different.`, { same: labels.get(text) });
    } else {
      labels.set(text, request.key);
    }
  }
  for (const region of unlabelledRegions(pb, markers)) {
    const key = phraseKey.region(region);
    const state = phraseOf(pb, key, droppedKeys(pb)) === null ? 'is missing' : 'has no letter, so it names no region';
    problem('PHRASE_REGION_MISSING', key, `${key} ${state}: a phrasebook in ${pb.lang} that translates any phrase must carry the label of every reported region, which the personal-text check reads (10.7); translate ${key} as the phrases command lists it.`);
  }
  return problems;
}

/**
 * The phrasebook the notes are rendered with after a later report (DESIGN.md 10.7, 4.18 `dropped`): `pb` with its
 * in-memory `dropped` set extended by every stored phrase the current profile withdraws, so the notes that used one
 * are rendered again in English and the phrase is listed as missing (10.4). A phrase other than a `region.<id>` label
 * is dropped when it names a reported region (a region marker phrase of the current profile, this phrasebook's own
 * labels included) that its request's `concerns` do not include, or when the phrasebook's language is not English, it
 * lacks the label of a reported region (reported after it was supplied; a label without a letter is none) and its
 * request's `concerns` do not include that region: the check cannot see that region's name in the user's language
 * until the skill supplies the label (8.1 change 131). A key no request lists concerns no region. Free-text runs are not checked again (10.7).
 * @param {Phrasebook | null} pb the plan's stored phrasebook
 * @param {PhraseRequest[]} requests from `phrasesNeeded` for the current prescription and profile
 * @param {{markers: Markers} | {profile: object, taxonomy: object, db?: object}} ctx the current profile, as its
 *   `markers` (`personalMarkers`, built with this phrasebook) or as the profile and the taxonomy to build them from
 * @returns {Phrasebook | null} `pb` itself when no further phrase is dropped (or it holds no phrases); else a copy whose
 *   `dropped` maps each dropped key to the text it had (a key given before without its text keeps null)
 * @throws {TypeError} when `requests` is not an array, or without the current profile's markers (or its profile and
 *   taxonomy): the drop is never skipped (D-012)
 */
export function withDroppedPhrases(pb, requests, ctx) {
  if (!Array.isArray(requests)) throw new TypeError('withDroppedPhrases needs the requests of phrasesNeeded.');
  const markers = contextMarkers(ctx, isObject(pb) ? pb : null, regionRequests(requests));
  if (markers === null) {
    throw new TypeError('withDroppedPhrases needs the current profile for the drop of 10.7: pass {markers} (personalMarkers) or {profile, taxonomy} as its third argument.');
  }
  if (!isObject(pb) || !isObject(pb.phrases)) return pb;
  const regionMarkers = { phrases: markers.phrases.filter((phrase) => typeof phrase.region === 'string'), freeTokens: new Set(), freeText: [] };
  const unlabelled = unlabelledRegions(pb, markers);
  const concernsOf = new Map(requests.filter((r) => isObject(r) && typeof r.key === 'string').map((r) => [r.key, listOf(r.concerns)]));
  const dropped = {};
  if (Array.isArray(pb.dropped)) for (const key of pb.dropped) if (typeof key === 'string') dropped[key] = null;
  if (isObject(pb.dropped)) Object.assign(dropped, pb.dropped);
  let added = false;
  for (const key of Object.keys(pb.phrases).sort()) {
    const text = pb.phrases[key];
    if (key.startsWith(REGION_PREFIX) || typeof text !== 'string' || Object.hasOwn(dropped, key)) continue;
    const concerns = concernsOf.get(key) ?? [];
    const unseen = unlabelled.some((region) => !concerns.includes(region));
    if (unseen || findPersonal(text, regionMarkers, { phraseKey: key, concerns }).length > 0) {
      dropped[key] = text;
      added = true;
    }
  }
  return added ? { ...pb, dropped } : pb;
}

/**
 * Case-folded, NFC tokens: the text split on anything that is not a letter, a mark or a digit (10.7).
 * @param {string} text
 * @returns {string[]}
 */
function tokenize(text) {
  if (typeof text !== 'string') return [];
  return normWord(text).split(NON_WORD).filter((token) => token !== '');
}

function normWord(text) {
  return String(text).normalize('NFC').toUpperCase().toLowerCase().normalize('NFC');
}

function letterCount(token) {
  let count = 0;
  for (const ch of token) if (LETTER.test(ch)) count += 1;
  return count;
}

function containsRun(tokens, run) {
  if (run.length === 0 || run.length > tokens.length) return false;
  for (let i = 0; i + run.length <= tokens.length; i += 1) {
    let same = true;
    for (let j = 0; j < run.length && same; j += 1) same = tokens[i + j] === run[j];
    if (same) return true;
  }
  return false;
}

function copiedRuns(tokens, freeText) {
  const windows = new Set();
  for (const run of freeText) {
    const list = listOf(run);
    for (let i = 0; i + PERSONAL_RUN_TOKENS <= list.length; i += 1) windows.add(list.slice(i, i + PERSONAL_RUN_TOKENS).join('\u0000'));
  }
  const out = [];
  let i = 0;
  while (i + PERSONAL_RUN_TOKENS <= tokens.length) {
    if (!windows.has(tokens.slice(i, i + PERSONAL_RUN_TOKENS).join('\u0000'))) {
      i += 1;
      continue;
    }
    let end = i + PERSONAL_RUN_TOKENS;
    while (end < tokens.length && windows.has(tokens.slice(end - PERSONAL_RUN_TOKENS + 1, end + 1).join('\u0000'))) end += 1;
    out.push(tokens.slice(i, end).join(' '));
    i = end;
  }
  return out;
}

function freeTexts(profile) {
  const texts = [];
  for (const injury of listOf(profile.injuries).filter(isObject)) {
    texts.push(injury.description, injury.professionalAdvice);
  }
  texts.push(profile.preferences?.notes, profile.anythingElse);
  return texts.filter((text) => typeof text === 'string' && text.trim() !== '');
}

function movementTagIndex(taxonomy) {
  const index = new Map();
  for (const tag of listOf(taxonomy?.movementTags)) {
    if (isObject(tag) && typeof tag.id === 'string') index.set(tag.id, tag.label);
  }
  return index;
}

function wordsOfTaxonomy(taxonomy) {
  if (!isObject(taxonomy)) return new Set();
  if (!taxonomyWords.has(taxonomy)) taxonomyWords.set(taxonomy, wordSet(taxonomy));
  return taxonomyWords.get(taxonomy);
}

function wordsOfDatabase(db) {
  if (!isObject(db)) return new Set();
  if (!databaseWords.has(db)) {
    const entries = db.entries instanceof Map ? [...db.entries.values()] : listOf(db.entries);
    databaseWords.set(db, wordSet(entries));
  }
  return databaseWords.get(db);
}

function phrasebookWords(phrasebook, dropped) {
  if (!isObject(phrasebook?.phrases)) return new Set();
  const texts = Object.entries(phrasebook.phrases)
    .filter(([key, text]) => typeof text === 'string' && !key.startsWith(REGION_PREFIX) && !dropped.has(key))
    .map(([, text]) => text);
  return wordSet(texts);
}

function wordSet(...values) {
  const words = new Set();
  const visit = (value, depth) => {
    if (depth > 64 || value === null || value === undefined) return;
    if (typeof value === 'string') {
      for (const token of tokenize(value)) words.add(token);
    } else if (value instanceof Map) {
      for (const item of value.values()) visit(item, depth + 1);
    } else if (Array.isArray(value)) {
      for (const item of value) visit(item, depth + 1);
    } else if (typeof value === 'object') {
      for (const item of Object.values(value)) visit(item, depth + 1);
    }
  };
  for (const value of values) visit(value, 0);
  return words;
}

function phraseCollector(phrases) {
  const idOf = (region, tokens) => `${region ?? ''}\u0000${tokens.join(' ')}`;
  const seen = new Set(phrases.map((phrase) => idOf(phrase.region, phrase.tokens)));
  return (tokens, region) => {
    if (tokens.length === 0) return;
    const id = idOf(region, tokens);
    if (seen.has(id)) return;
    seen.add(id);
    phrases.push(region === undefined ? { tokens } : { region, tokens });
  };
}

// A reported region's labels (10.7): the English label (the id read with "_" as a space), also with a final "s", and
// the phrasebook's label under `region.<id>`.
function addRegionPhrases(addPhrase, region, phrasebook, dropped) {
  const english = tokenize(region.replaceAll('_', ' '));
  addPhrase(english, region);
  if (english.length > 0) addPhrase([...english.slice(0, -1), `${english.at(-1)}s`], region);
  const own = phraseOf(phrasebook, phraseKey.region(region), dropped);
  if (own !== null) addPhrase(tokenize(own), region);
}

function reportedRegions(profile) {
  const regions = new Set(listOf(profile?.injuries).map((injury) => injury?.region).filter((r) => typeof r === 'string' && r !== ''));
  return [...regions].sort(byRegionOrder);
}

function regionRequests(requests) {
  return requests
    .filter((request) => isObject(request) && typeof request.key === 'string' && request.key.startsWith(REGION_PREFIX))
    .map((request) => request.key.slice(REGION_PREFIX.length));
}

// 10.7 region labels: a phrasebook whose language is not English and that holds any phrase other than a region label
// must carry `region.<id>` for every reported region (the regions of the markers' region phrases), in region order. A
// label without a letter ("...", "—") names no region in any language, so it gives the check no marker and counts as
// not carried (S4-12-RR-03-a).
function unlabelledRegions(pb, markers) {
  if (!isObject(pb) || !isObject(pb.phrases) || isEnglish(pb.lang)) return [];
  if (!Object.keys(pb.phrases).some((key) => !key.startsWith(REGION_PREFIX))) return [];
  const dropped = droppedKeys(pb);
  const reported = new Set(markers.phrases.map((phrase) => phrase?.region).filter((region) => typeof region === 'string' && region !== ''));
  return [...reported].sort(byRegionOrder).filter((region) => !LETTER.test(phraseOf(pb, phraseKey.region(region), dropped) ?? ''));
}

function isEnglish(lang) {
  return typeof lang === 'string' && lang.split('-')[0].toLowerCase() === ENGLISH;
}

function droppedKeys(phrasebook) {
  const dropped = phrasebook?.dropped;
  if (Array.isArray(dropped)) return new Set(dropped.filter((key) => typeof key === 'string'));
  if (isObject(dropped)) return new Set(Object.keys(dropped));
  return new Set();
}

function phraseOf(phrasebook, key, dropped) {
  const text = phrasebook?.phrases?.[key];
  if (typeof text !== 'string' || dropped.has(key)) return null;
  const trimmed = text.normalize('NFC').trim();
  return trimmed === '' ? null : trimmed;
}

function placeholdersOf(text) {
  const out = [];
  for (const match of String(text).matchAll(PLACEHOLDER)) {
    const placeholder = `{${match[1]}}`;
    if (!out.includes(placeholder)) out.push(placeholder);
  }
  return out;
}

function isLabelText(text) {
  return text.length > LABEL_END.length && text.endsWith(LABEL_END) && text.indexOf(LABEL_END) === text.length - LABEL_END.length;
}

function entryLookup(db) {
  const entries = db?.entries;
  if (entries instanceof Map) return (id) => (typeof id === 'string' && isObject(entries.get(id)) ? entries.get(id) : null);
  if (Array.isArray(entries)) {
    const byId = new Map(entries.filter((e) => isObject(e) && typeof e.id === 'string').map((e) => [e.id, e]));
    return (id) => byId.get(id) ?? null;
  }
  if (isObject(entries)) return (id) => (typeof id === 'string' && isObject(entries[id]) ? entries[id] : null);
  return () => null;
}

function loadedRegions(entry) {
  const joints = isObject(entry?.joints) ? entry.joints : {};
  return Object.keys(joints)
    .filter((region) => Number(joints[region]) >= 1)
    .sort(byRegionOrder);
}

function hevyTitle(entry) {
  const hevy = entry?.hevy;
  if (hevy?.status === 'resolved' && typeof hevy.title === 'string') return hevy.title;
  if (typeof hevy?.customTitle === 'string') return hevy.customTitle;
  return typeof entry?.name === 'string' ? entry.name : null;
}

function byRegionOrder(a, b) {
  const ia = REGION_ORDER.indexOf(a);
  const ib = REGION_ORDER.indexOf(b);
  if (ia !== ib) return (ia === -1 ? REGION_ORDER.length : ia) - (ib === -1 ? REGION_ORDER.length : ib);
  return a < b ? -1 : a > b ? 1 : 0;
}

function rulesOf(ctx) {
  for (const candidate of [ctx?.R, ctx?.rules, ctx]) if (isObject(candidate) && typeof candidate.get === 'function') return candidate;
  throw new TypeError('validatePhrasebook needs the Rules object (notes.forbiddenChars, notes.markupMarkers) in its third argument, {R, markers}.');
}

function listOf(value) {
  return Array.isArray(value) ? value : [];
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function deepFreeze(value) {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const item of Object.values(value)) deepFreeze(item);
    Object.freeze(value);
  }
  return value;
}
