import { fail } from '../util/errors.mjs';
import { indexTaxonomy, inventoryOf, isAvailable, loadClassFor, normType } from '../db/load.mjs';

/**
 * The candidate pool and the selection key of the plan generator (docs/design/generator.md 2.2 and 2.5, DESIGN.md
 * 4.11, 8.10 to 8.12): the profile's derived conservative reasons and health flag, the safety-first pool with the
 * first failing reason per removed entry, the cautions and extra reserve of kept entries at a reported region, and
 * the lexicographic key that orders candidates for a slot. Pure: no clock, no I/O, every list in id order.
 *
 * @typedef {import('../rules/load.mjs').Rules} Rules
 */

/** DESIGN.md 8.12: 65 or over, by `ageYears` or the range `65_plus`, makes a beginner or returning lifter cautious. */
const OLDER_ADULT_AGE = 65;
const MINOR_AGE = 18;
const SCREEN_KEYS = ['heartCondition', 'chestPainOrDizziness', 'advisedToLimit', 'pregnancy', 'recentSurgery'];
const MEDICAL_REASONS = new Set(['health_flag', 'pregnancy', 'recent_surgery', 'minor', 'older_beginner']);
const SIDES = ['push', 'pull', 'knee', 'hip'];
const INJURY_REASONS = new Set(['injury_pattern', 'injury_stress']);
const SAME_STIMULUS = 'same_stimulus_other_equipment';
const JOINT_FRIENDLIER = 'joint_friendlier';
const HARDER = 'harder';
const EASIER = 'easier';
const AVAILABLE = new Set(['available', 'available_unverified']);

/**
 * The template id a slot of a consented custom exercise holds until `apply` creates its template (DESIGN.md 4.11
 * `buildPool`, 4.14): `custom:<entryId>`, the placeholder `engine/store/writeplan.mjs` replaces.
 */
export const CUSTOM_TEMPLATE_PREFIX = 'custom:';

/** Words of the database (DESIGN.md 8.1 change 9) mapped to 1, 2, 3. */
export const LEVEL = Object.freeze({ low: 1, medium: 2, high: 3 });
export const SKILL = Object.freeze({ low: 1, moderate: 2, high: 3 });
export const TIER = Object.freeze({ top: 0, upper: 1, middle: 2, lower: 3 });

/**
 * Names of the selection-key components (generator.md 2.5, in key order); `because` names the first component in
 * which a choice beat its runner-up.
 */
export const KEY_NAMES = Object.freeze([
  'lock',
  'injury',
  'adjustable',
  'disliked',
  'trainsMajor',
  'variety',
  'loved',
  'pattern',
  'beginnerSkill',
  'beginnerStability',
  'cautiousFamiliarity',
  'tier',
  'familiarity',
  'setup',
  'jointStress',
  'fatigue',
  'skill',
  'stability',
  'loadStep',
  'adjustments',
  'id',
]);

/**
 * The conservative reasons, the health flag and the clearance of DESIGN.md 8.12, derived from the profile's answers
 * and never from its stored derived fields: the one derivation shared by `plan-new`, the generator, recalculation and
 * validator C27. Reads the profile only.
 * @param {object} profile profile/1 (DESIGN.md 6c)
 * @returns {{conservative: {value: boolean, reasons: string[]}, health: {flag: boolean, clearance: 'not_needed' |
 *   'recommended' | 'obtained'}}}
 */
export function deriveProfileFlags(profile) {
  const screen = isObject(profile?.health?.screen) ? profile.health.screen : {};
  const answers = SCREEN_KEYS.map((key) => screen[key]);
  const injuries = listOf(profile?.injuries);
  const injuryFlag = injuries.some((i) => i?.severity === 'severe' || i?.severity === 'excluded' || i?.adviceUnmapped === true);
  const flag = answers.some((v) => v === true) || injuryFlag;
  const ageRange = profile?.population?.ageRange ?? null;
  const ageYears = Number.isFinite(profile?.population?.ageYears) ? profile.population.ageYears : null;
  const minor = ageRange === 'under_18' || (ageYears !== null && ageYears < MINOR_AGE);
  const olderAdult = ageYears !== null ? ageYears >= OLDER_ADULT_AGE : ageRange === '65_plus';
  const returning = profile?.experience?.returning === true;
  const olderBeginner = olderAdult && (profile?.experience?.confirmed === 'beginner' || returning);
  const reasons = [];
  if (returning) reasons.push('returning');
  if (flag) reasons.push('health_flag');
  if (screen.pregnancy === true) reasons.push('pregnancy');
  if (screen.recentSurgery === true) reasons.push('recent_surgery');
  if (minor) reasons.push('minor');
  if (olderBeginner) reasons.push('older_beginner');
  if (profile?.lifestyle?.physicalJob === true) reasons.push('physical_job');
  if (profile?.lifestyle?.sleepStress === 'poor') reasons.push('poor_recovery');
  if (answers.some((v) => v === null)) reasons.push('screen_declined');
  const needsClearance = flag || minor || olderBeginner;
  const clearance = needsClearance ? (profile?.health?.clearance === 'obtained' ? 'obtained' : 'recommended') : 'not_needed';
  return { conservative: { value: reasons.length > 0, reasons }, health: { flag, clearance } };
}

/**
 * Whether a set of conservative reasons holds a medical one (DESIGN.md 8.12: health flag, pregnancy, recent surgery,
 * minor, older beginner).
 * @param {string[]} reasons
 * @returns {boolean}
 */
export function isMedical(reasons) {
  return listOf(reasons).some((r) => MEDICAL_REASONS.has(r));
}

/**
 * The candidate pool G1 (generator.md 2.2): entries in id order, each removed by the first failing test (unsupported
 * type, template unavailable, must-exclude or ban, equipment, aggravating or restricted movement tag, joint stress
 * above the limit for the reported severity, high skill or fatigue under a health flag or for a minor, high skill for
 * a beginner unless it is a must-include). Nothing downstream can re-admit a removed entry. Health and minor status
 * are derived from the profile (`deriveProfileFlags`), never read from its stored fields. An unresolved entry the
 * profile lists in `consents.customExercises` whose resolution is `unavailable` with reason `not_found` passes the
 * template test (DESIGN.md 4.11): `apply` creates its template, and its slot holds `custom:<entryId>` until then. Only
 * `not_found` is covered, and local-only mode never gives it (`no_catalog`), so nothing is created there.
 * @param {{profile: object, db: object, rules: Rules, taxonomy: object, resolution: object}} ctx the validator's
 *   context (or the generator's)
 * @returns {{pool: object[], removed: {entryId: string, reason: string}[], restrictedSides: string[],
 *   emptySides: string[], excused: string[]}} `restrictedSides`: balance sides of entries the injury handling
 *   removed; `emptySides`: sides with no pool entry; `excused`: major muscles (and muscles a muscle focus names) that
 *   no pool entry lists as primary, a control drill (`hardSets: false`) crediting none (DESIGN.md 8.2); every list
 *   sorted
 * @throws {import('../util/errors.mjs').EngineError} INPUT_INVALID for an unknown equipment item, injury region,
 *   movement tag or injury severity
 */
export function buildPool(ctx) {
  const out = analysePool(ctx);
  return {
    pool: out.pool,
    removed: out.removed,
    restrictedSides: out.restrictedSides,
    emptySides: out.emptySides,
    excused: out.excused,
  };
}

/**
 * `buildPool` plus what the generator reads from it: the kept entries by id, the restricted patterns (an entry of the
 * pattern removed by the injury handling), the caution ids and extra reserve of each kept entry at the reported
 * regions, the normalised injuries and inventory, and `custom`, the kept entries admitted by the user's consent to
 * create their custom template (their slots take `slotTemplateId`'s placeholder).
 * @param {{profile: object, db: object, rules: Rules, taxonomy: object, resolution: object}} ctx
 */
export function analysePool(ctx) {
  const { profile, rules: R, taxonomy } = ctx;
  const ix = indexTaxonomy(taxonomy);
  const flags = deriveProfileFlags(profile);
  const injuries = injuriesOf(profile, R, ix);
  const inventory = inventoryOf(profile, ix);
  const level = profile?.experience?.confirmed;
  const mustInclude = new Set(listOf(profile?.preferences?.mustInclude));
  const excludedIds = new Set([...listOf(profile?.preferences?.mustExclude), ...listOf(profile?.overrides?.ban)]);
  const healthLimited = flags.health.flag || flags.conservative.reasons.includes('minor');
  const healthRule = R.get('health.exclude');
  const beginnerMax = SKILL[R.get('beginner.maxSkill')] ?? SKILL.moderate;
  const maxStress = R.get('injury.maxStress');
  const resolutionEntries = isObject(ctx.resolution?.entries) ? ctx.resolution.entries : {};
  const consented = new Set(listOf(profile?.consents?.customExercises));

  const pool = [];
  const removed = [];
  const highSkillKept = [];
  const custom = new Set();
  for (const entry of sortedEntries(ctx.db)) {
    const reason = firstFailing(entry);
    if (reason === null) pool.push(entry);
    else removed.push({ entryId: entry.id, reason });
  }
  for (const entry of pool) if (!AVAILABLE.has(resolutionEntries[entry.id]?.status)) custom.add(entry.id);

  function firstFailing(entry) {
    const type = normType(entry?.hevy?.type, ix);
    if (!ix.plannableTypes.has(type)) return 'type_unsupported';
    if (!templateUsable(entry, resolutionEntries[entry.id], consented)) return 'template_unavailable';
    if (excludedIds.has(entry.id)) return 'must_exclude';
    if (!isAvailable(entry, inventory)) return 'equipment';
    const tags = listOf(entry.tags);
    if (injuries.some((i) => tags.some((t) => i.tags.has(t)))) return 'injury_pattern';
    if (injuries.some((i) => stressAt(entry, i.region) > maxStress[i.severity])) return 'injury_stress';
    if (healthLimited && (entry.skill === healthRule.skill || entry.fatigue === healthRule.fatigue)) return 'health';
    if (level === 'beginner' && (SKILL[entry.skill] ?? 0) > beginnerMax) {
      if (mustInclude.has(entry.id)) {
        highSkillKept.push(entry.id);
        return null;
      }
      return 'beginner_skill';
    }
    return null;
  }

  const byId = new Map(pool.map((e) => [e.id, e]));
  const restrictedPatterns = new Set();
  const restricted = new Set();
  for (const r of removed) {
    if (!INJURY_REASONS.has(r.reason)) continue;
    const e = ctx.db.entries instanceof Map ? ctx.db.entries.get(r.entryId) : null;
    const pattern = ix.patterns.get(e?.movementPattern);
    if (pattern === undefined) continue;
    restrictedPatterns.add(pattern.id);
    if (SIDES.includes(pattern.side)) restricted.add(pattern.side);
  }
  const present = new Set(pool.map((e) => ix.patterns.get(e.movementPattern)?.side).filter((s) => SIDES.includes(s)));
  const emptySides = SIDES.filter((s) => !present.has(s)).sort(byCodeUnits);
  const planned = plannedMuscleIds(profile, ix);
  const primaries = new Set(pool.flatMap((e) => creditedPrimaries(e)));
  const excused = planned.filter((m) => !primaries.has(m)).sort(byCodeUnits);

  const mods = new Map();
  for (const e of pool) mods.set(e.id, injuryModification(e, injuries, R, ix));

  return {
    pool,
    removed,
    restrictedSides: [...restricted].sort(byCodeUnits),
    emptySides,
    excused,
    byId,
    restrictedPatterns,
    highSkillKept: highSkillKept.sort(byCodeUnits),
    mods,
    injuries,
    inventory,
    flags,
    custom,
  };
}

/**
 * The template test of G1 (generator.md 2.2, DESIGN.md 4.11 `buildPool`): the entry's template is in the catalog
 * resolution (`available`, or `available_unverified` in local-only mode), or the entry is an unresolved one whose
 * custom title no template has (`unavailable`, `not_found`) and the user consented to creating it. Consent covers
 * only `not_found`: an entry unavailable for a changed type, an ambiguous title or a duplicate is never created, and a
 * resolved built-in has no custom title to create.
 * @param {object} entry
 * @param {object | undefined} res the entry's resolution record
 * @param {Set<string>} consented `profile.consents.customExercises`
 * @returns {boolean}
 */
function templateUsable(entry, res, consented) {
  if (!isObject(res)) return false;
  if (AVAILABLE.has(res.status)) return true;
  return consented.has(entry.id) && entry.hevy?.status === 'unresolved' && res.status === 'unavailable' && res.reason === 'not_found';
}

/**
 * The template id of a pool entry's slot: `custom:<entryId>` for an entry the pool admitted by consent (`analysePool`
 * `custom`), else the resolution's template, else the database's.
 * @param {object} entry
 * @param {{custom: Set<string>}} pool `analysePool` result
 * @param {Record<string, object>} resolutionEntries
 * @returns {string | null}
 */
export function slotTemplateId(entry, pool, resolutionEntries) {
  if (pool?.custom instanceof Set && pool.custom.has(entry.id)) return `${CUSTOM_TEMPLATE_PREFIX}${entry.id}`;
  return resolutionEntries?.[entry.id]?.templateId ?? entry.hevy?.templateId ?? null;
}

/**
 * The caution ids and extra reserve of an entry at the reported regions (generator.md 2.2, DESIGN.md 8.10 step 4,
 * validator C2): the region's first caution at stress 2 or more (where the database must have one) and at stress 1
 * when the entry has one, regions in the taxonomy's order; `effort.injuryExtraRir.add` reps in reserve when any
 * reported region is at `effort.injuryExtraRir.atStress` or more.
 * @param {object} entry
 * @param {{region: string}[]} injuries normalised injuries
 * @param {Rules} R
 * @param {object} ix `indexTaxonomy` result
 * @returns {{modifications: string[], extraRir: number, stressByRegion: Record<string, number>}}
 */
export function injuryModification(entry, injuries, R, ix) {
  const regions = [...new Set(injuries.map((i) => i.region))];
  const order = ix.jointRegions.length > 0 ? ix.jointRegions : regions;
  const ordered = order.filter((r) => regions.includes(r));
  const extra = R.get('effort.injuryExtraRir');
  const modifications = [];
  const stressByRegion = {};
  let extraRir = 0;
  for (const region of ordered) {
    const stress = stressAt(entry, region);
    stressByRegion[region] = stress;
    if (stress >= 1) {
      const caution = listOf(entry.cautions).find((c) => c?.region === region);
      if (caution && !modifications.includes(caution.id)) modifications.push(caution.id);
    }
    if (stress >= extra.atStress) extraRir = extra.add;
  }
  return { modifications, extraRir, stressByRegion };
}

/**
 * The selection key of generator.md 2.5 for one candidate in one slot, compared element by element (numbers as
 * numbers, the id by code units): lock, injury stress, adjustability where a reported injury needs it
 * (`injuryAdjustability`), disliked, trains a major muscle (anchors only, `trainsMajorRank`), variety, loved, pattern
 * preference, beginner or cautious fit (skill, stability), familiarity when conservative, tier, familiarity, setup,
 * total joint stress, fatigue, skill, stability, load-step coarseness, adjustability, id. Safety precedes preference,
 * which precedes coaching quality, as BRIEF §1 orders them.
 * @param {object} entry
 * @param {{family: string, groups: (string | string[])[], lock?: {kind: string, entryId: string, family: string |
 *   null} | null, strengthTier?: boolean, sessionIndex?: number, anchor?: boolean}} slot `groups` are the accepted
 *   pattern groups (an anchor) or the muscle's preference list (`isolation` stands for every isolation pattern);
 *   `family` is the anchor name or the target muscle (variety); `strengthTier` ranks by the strength tier; `anchor`
 *   marks a full-body anchor slot (`trainsMajorRank`)
 * @param {{rules: Rules, taxonomy: object, injuries: {region: string, severity: string}[], loved: Set<string>,
 *   disliked: Set<string>, fit: boolean, conservative: boolean, history: Map<string, number>, usage: Map<string,
 *   Map<string, Set<number>>>, beginner: boolean, banded?: Set<string>}} ctx `fit`: the beginner or cautious fit
 *   components apply; `usage`: per family, the sessions each entry is used in; `banded`: the plan's banded muscles
 * @returns {(number | string)[]}
 */
export function selectionKey(entry, slot, ctx) {
  const R = ctx.rules;
  const ix = ctx.ix ?? indexTaxonomy(ctx.taxonomy);
  const injury = injuryRank(entry, ctx.injuries, R);
  const adjustments = listOf(entry.adjustments).length;
  const skill = SKILL[entry.skill] ?? 2;
  const stability = LEVEL[entry.stability] ?? 2;
  const familiar = ctx.history?.get(entry.id) ?? 0;
  const tierOf = slot.strengthTier ? entry.tiers?.strength?.tier : entry.tiers?.hypertrophy?.tier;
  const loadClass = loadClassFor(entry, ix) ?? 'none';
  const stepRank = R.get('generator.loadStepRank')[loadClass] ?? R.get('generator.loadStepRank').none ?? 0;
  return [
    lockRank(entry, slot.lock),
    injury,
    injuryAdjustability(entry, ctx.injuries),
    ctx.disliked?.has(entry.id) ? 1 : 0,
    trainsMajorRank(entry, slot, ctx),
    varietyRank(entry, slot, ctx),
    ctx.loved?.has(entry.id) ? 0 : 1,
    preferenceIndex(entry.movementPattern, slot.groups, ix),
    ctx.fit ? skill : 0,
    ctx.fit ? -stability : 0,
    ctx.conservative ? -familiar : 0,
    TIER[tierOf] ?? TIER.lower,
    ctx.conservative ? 0 : -familiar,
    (LEVEL[entry.setup] ?? 2) - 1,
    totalJointStress(entry),
    (LEVEL[entry.fatigue] ?? 2) - 1,
    skill,
    -stability,
    stepRank,
    -adjustments,
    entry.id,
  ];
}

/**
 * Key component 2 of generator.md 2.5, the injury stress of an entry: the sum over the reported injuries of
 * `injury.severityFactor[severity]` times its stress at the region above 1 (`max(0, stress - 1)`).
 * @param {object} entry
 * @param {{region: string, severity: string}[] | undefined} injuries the normalised injuries
 * @param {Rules} R
 * @returns {number}
 */
export function injuryRank(entry, injuries, R) {
  const factor = R.get('injury.severityFactor');
  let injury = 0;
  for (const i of listOf(injuries)) injury += factor[i.severity] * Math.max(0, stressAt(entry, i.region) - 1);
  return injury;
}

/**
 * Lock kinds whose slot ranks its candidates safety first (generator.md 2.5, R-06-102): a strength main-lift lock is
 * the engine's choice for a strength goal, so it honours a reported injury like every other slot: its candidates are
 * ordered by the injury stress (key 2) before the key itself, and the lock decides only among the best-tolerated ones.
 * A performance-focus lock names the lift the user asked for and keeps the key's order (the pool's injury filter and
 * the slot's cautions and extra reserve still apply to it).
 */
export const SAFETY_FIRST_LOCKS = Object.freeze(new Set(['strengthMain']));

/** The adjustments an entry may list (exercise.schema.json `adjustments`; BRIEF §5: grip, stance, range, handle). */
const ADJUSTMENT_KINDS = Object.freeze(['grip', 'stance', 'range', 'handle']);

/**
 * Key component 2b of generator.md 2.5, adjustability where a reported injury needs it (BRIEF §5 "can be adjusted to
 * stay pain-free", R-05-057): 0 without a reported injury; an entry that loads a reported region (stress 1 or more)
 * ranks by minus its number of `adjustments`, so the more adjustable of two presses under a shoulder report ranks
 * first (R-05-057's test); an entry that loads none of the reported regions needs no adjustment to stay pain-free there
 * and ranks with the most adjustable one (minus the number of adjustment kinds). So a knee report never lets a more
 * adjustable chest press outrank the lifter's familiar barbell bench, which the knee does not feel either, on
 * adjustments alone, ahead of tier, familiarity and pattern preference (Stage 6 P3-09: a machine chest press, push-ups
 * and a hanging leg raise chosen that way), and an exercise the complaint does not touch is never ranked below one
 * that loads the sore region for being less adjustable. Component 12f still ranks adjustments for every lifter as a
 * late tie-breaker.
 * @param {object} entry
 * @param {{region: string}[] | undefined} injuries the normalised injuries
 * @returns {number}
 */
export function injuryAdjustability(entry, injuries) {
  const list = listOf(injuries);
  if (list.length === 0) return 0;
  return list.some((i) => stressAt(entry, i.region) >= 1) ? -listOf(entry.adjustments).length : -ADJUSTMENT_KINDS.length;
}

/**
 * Lexicographic comparison of two selection keys: numbers numerically, strings by code units.
 * @param {(number | string)[]} a
 * @param {(number | string)[]} b
 * @returns {number}
 */
export function compareKeys(a, b) {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i += 1) {
    if (a[i] === b[i]) continue;
    if (typeof a[i] === 'number' && typeof b[i] === 'number') return a[i] < b[i] ? -1 : 1;
    return String(a[i]) < String(b[i]) ? -1 : 1;
  }
  return a.length - b.length;
}

/**
 * The name of the first key component in which `winner` beat `runnerUp` (`only` without a runner-up). In a slot whose
 * lock ranks safety first (`SAFETY_FIRST_LOCKS`), a lower injury stress is named before the lock.
 * @param {(number | string)[]} winner
 * @param {(number | string)[] | null} runnerUp
 * @param {{lock?: {kind: string} | null} | null} [slot]
 * @returns {string}
 */
export function becauseOf(winner, runnerUp, slot = null) {
  if (!Array.isArray(runnerUp)) return 'only';
  const injuryAt = KEY_NAMES.indexOf('injury');
  if (safetyFirst(slot) && winner[injuryAt] !== runnerUp[injuryAt]) return 'injury';
  for (let i = 0; i < winner.length; i += 1) if (winner[i] !== runnerUp[i]) return KEY_NAMES[i] ?? 'id';
  return 'id';
}

/**
 * Candidates ranked by the selection key, best first. In a slot whose lock ranks safety first (`SAFETY_FIRST_LOCKS`, a
 * strength main lift; R-06-102) the candidates that take an external load (`STRENGTH_LOADED_TYPES`: a strength main
 * lift is loaded heavily, so a bodyweight squat never stands in for one while a loaded variation remains) come first,
 * each group ordered by its injury stress (key 2) first and by the key after it, so the lock decides only among the
 * best-tolerated candidates: the lift itself, then another entry of its family, then any other, each at the lowest
 * injury stress the slot offers.
 * @param {object[]} entries
 * @param {object} slot as `selectionKey`
 * @param {object} ctx as `selectionKey`
 * @returns {{entry: object, key: (number | string)[]}[]}
 */
export function rankCandidates(entries, slot, ctx) {
  const ranked = entries.map((entry) => ({ entry, key: selectionKey(entry, slot, ctx) })).sort((a, b) => compareKeys(a.key, b.key));
  if (!safetyFirst(slot)) return ranked;
  const ix = ctx.ix ?? indexTaxonomy(ctx.taxonomy);
  const injuryAt = KEY_NAMES.indexOf('injury');
  const unloaded = (e) => (STRENGTH_LOADED_TYPES.has(normType(e.hevy?.type, ix)) ? 0 : 1);
  // Array.prototype.sort is stable, so equal load and injury stress keep the key's order.
  return ranked.sort((a, b) => unloaded(a.entry) - unloaded(b.entry) || a.key[injuryAt] - b.key[injuryAt]);
}

/** Read-side template types that take an external load a strength main lift can progress (D-015; `methodFor`). */
const STRENGTH_LOADED_TYPES = new Set(['weight_reps', 'bodyweight_weighted']);

function safetyFirst(slot) {
  return isObject(slot?.lock) && SAFETY_FIRST_LOCKS.has(slot.lock.kind);
}

/**
 * Index of the group holding a pattern in an accepted list or a muscle's preference list; `isolation` stands for
 * every pattern of kind isolation; a pattern in no group ranks after every group.
 * @param {string} pattern
 * @param {(string | string[])[]} groups
 * @param {object} ix
 * @returns {number}
 */
export function preferenceIndex(pattern, groups, ix) {
  const list = listOf(groups);
  for (let i = 0; i < list.length; i += 1) if (groupHolds(list[i], pattern, ix)) return i;
  return list.length;
}

/**
 * Whether a preference group (a pattern id, `isolation`, or a list of them) holds a pattern.
 * @param {string | string[]} group
 * @param {string} pattern
 * @param {object} ix
 * @returns {boolean}
 */
export function groupHolds(group, pattern, ix) {
  const members = Array.isArray(group) ? group : [group];
  return members.some((g) => g === pattern || (g === 'isolation' && ix.patterns.get(pattern)?.kind === 'isolation'));
}

/**
 * The reported injuries with their severity (`injury.defaultSeverity` when none is given) and the union of their
 * aggravating and restriction tags. Every tag must be a movement tag of the taxonomy and every given severity a key of
 * `injury.maxStress` (profile.schema.json leaves the first check to code, and a profile may skip the schema): an
 * unknown tag would match no entry and silently skip the injury filter, and an unknown severity would plan a severe
 * injury at the default's looser stress limit, so both fail closed.
 * @param {object} profile
 * @param {Rules} R
 * @param {object} ix
 * @returns {{region: string, severity: string, tags: Set<string>}[]}
 * @throws {import('../util/errors.mjs').EngineError} INPUT_INVALID for an unknown region, movement tag or severity
 */
export function injuriesOf(profile, R, ix) {
  const regions = new Set(ix.jointRegions);
  const fallback = R.get('injury.defaultSeverity');
  const maxStress = R.get('injury.maxStress');
  return listOf(profile?.injuries).map((i, index) => {
    if (!regions.has(i?.region)) fail('INPUT_INVALID', `The injury region ${JSON.stringify(i?.region)} is not a joint region of the taxonomy.`, { region: i?.region ?? null });
    for (const list of ['aggravatingTags', 'restrictionTags']) {
      for (const tag of listOf(i[list])) {
        if (typeof tag !== 'string' || !ix.movementTags.has(tag)) {
          fail('INPUT_INVALID', `The injury at ${i.region} names the movement tag ${JSON.stringify(tag)}, which is not a movement tag of the taxonomy.`, { field: `injuries[${index}].${list}`, tag: tag ?? null });
        }
      }
    }
    const given = i.severity ?? null;
    if (given !== null && !(typeof given === 'string' && Object.hasOwn(maxStress, given))) {
      fail('INPUT_INVALID', `The injury at ${i.region} has the severity ${JSON.stringify(given)}, which is not a severity of the rules file's injury.maxStress.`, { field: `injuries[${index}].severity`, severity: given });
    }
    return { region: i.region, severity: given ?? fallback, tags: new Set([...listOf(i.aggravatingTags), ...listOf(i.restrictionTags)]) };
  });
}

/**
 * Whether an entry's sets are hard sets (DESIGN.md 6a `hardSets`, default true). A control drill marked false
 * credits no muscle (8.2) and is never a muscle slot's candidate [GEN 2.5].
 * @param {object} entry
 * @returns {boolean}
 */
export function hardSetsOf(entry) {
  return entry?.hardSets !== false;
}

/**
 * The primary muscles an entry's sets credit (DESIGN.md 8.2): none for an entry whose sets are not hard sets.
 * @param {object} entry
 * @returns {string[]}
 */
export function creditedPrimaries(entry) {
  return hardSetsOf(entry) ? listOf(entry?.muscles?.primary) : [];
}

/**
 * The secondary muscles an entry's sets credit (DESIGN.md 8.2): none for an entry whose sets are not hard sets.
 * @param {object} entry
 * @returns {string[]}
 */
export function creditedSecondaries(entry) {
  return hardSetsOf(entry) ? listOf(entry?.muscles?.secondary) : [];
}

/**
 * DESIGN.md 6a "Swap reasons": `target` is no harsher than `entry` when it shares a primary muscle with it (one of its
 * primaries is one of the entry's, and its sets are hard sets whenever the entry's are) and no joint region of the
 * target is above the entry's (a region an entry does not list is at 0).
 * @param {object | null | undefined} target
 * @param {object} entry
 * @returns {boolean}
 */
export function isNoHarsher(target, entry) {
  if (!isObject(target) || !isObject(entry)) return false;
  const own = new Set(listOf(entry.muscles?.primary));
  if (!listOf(target.muscles?.primary).some((m) => own.has(m))) return false;
  if (hardSetsOf(entry) && !hardSetsOf(target)) return false;
  const regions = new Set([...Object.keys(isObject(target.joints) ? target.joints : {}), ...Object.keys(isObject(entry.joints) ? entry.joints : {})]);
  for (const region of regions) if (stressAt(target, region) > stressAt(entry, region)) return false;
  return true;
}

/**
 * D-071 (DESIGN.md 10.1, 8.1 change 149; Stage 7 P7-S7-05): whether the exercise `id` is one the database ranks only as
 * harder than `entry`, which no SWAP line names in either role (`noteSwapIds`, `noteSwapOptions`) and validate.mjs
 * `carriedSwapSafe` renders again. The entry's own swap list governs the exercises it lists: harder when every reason
 * of its record is `harder`, so one listed as harder and for another reason (the same stimulus on other equipment,
 * the minimal home kit) stays an option. An exercise the entry does not list, such as a slot's alternative, is harder
 * when a chain of such rankings leads to it from the entry, each step from an exercise X to an exercise Y either X
 * listing Y only as harder, or, where X does not list Y, Y listing X as `easier` with no reason but `joint_friendlier`
 * besides: read from X's side, Y is then only harder (perhaps harsher too), and the record names no tie by equipment
 * that would make Y a swap for a busy or missing station (D-088's option 1). So the chin-up, which lists the negative
 * pull-up as joint friendlier and easier and hangs from the same bar, and the weighted pull-up, harder than the pull-up
 * the negative lists as harder, are never named for the negative. Skill alone ranks nothing. An unlisted `id` the
 * database lacks cannot be shown no harder, so it counts as harder.
 * @param {string} id the candidate's entry id
 * @param {object} entry the slot's database entry
 * @param {Map<string, object>} entries the database's entries by id
 * @returns {boolean}
 */
export function isHarderSwap(id, entry, entries) {
  return harderTest(entry, entries)(id);
}

// `isHarderSwap` for one entry, the chain of rankings followed once, on the first id the entry does not list.
function harderTest(entry, entries) {
  let chained = null;
  return (id) => {
    const listed = listOf(entry?.swaps).filter((w) => isObject(w) && w.entryId === id);
    if (listed.length > 0) return listed.some((w) => onlyHarder(w.reasons));
    if (!(entries instanceof Map) || !isObject(entries.get(id))) return true;
    chained ??= harderChain(entry, entries);
    return chained.has(id);
  };
}

// Every id a chain of `isHarderSwap`'s steps leads to from `entry`.
function harderChain(entry, entries) {
  const listedBy = new Map();
  for (const e of entries.values()) {
    if (!isObject(e)) continue;
    for (const w of listOf(e.swaps)) {
      if (!isObject(w) || typeof w.entryId !== 'string') continue;
      if (!listedBy.has(w.entryId)) listedBy.set(w.entryId, []);
      listedBy.get(w.entryId).push({ from: e.id, reasons: w.reasons });
    }
  }
  const reached = new Set();
  const queue = isObject(entry) ? [entry] : [];
  while (queue.length > 0) {
    const x = queue.shift();
    const own = listOf(x.swaps).filter(isObject);
    const lists = new Set(own.map((w) => w.entryId));
    const next = [
      ...own.filter((w) => onlyHarder(w.reasons)).map((w) => w.entryId),
      ...(listedBy.get(x.id) ?? []).filter((r) => !lists.has(r.from) && ranksEasier(r.reasons)).map((r) => r.from),
    ];
    for (const id of next) {
      if (typeof id !== 'string' || id === entry?.id || reached.has(id)) continue;
      reached.add(id);
      if (isObject(entries.get(id))) queue.push(entries.get(id));
    }
  }
  return reached;
}

// D-071's "listed only as harder": a swap record whose every reason is `harder`.
function onlyHarder(reasons) {
  return listOf(reasons).length > 0 && listOf(reasons).every((r) => r === HARDER);
}

// A swap record of Y listing X that, read from X's side, ranks Y only as harder: X is `easier`, and its only other
// reason is `joint_friendlier`, so the record ties the two by no equipment (neither the same stimulus on other
// equipment nor the minimal home kit) and Y is the harder, perhaps harsher, exercise of the two.
function ranksEasier(reasons) {
  const r = listOf(reasons);
  return r.includes(EASIER) && r.every((x) => x === EASIER || x === JOINT_FRIENDLIER);
}

/**
 * The swaps a SWAP line names (DESIGN.md 10.1, R-08-014, 8.1 change 122, 16.4 #30), at most two, each available and
 * no harsher than the entry (`isNoHarsher`, read on the candidate's database entry), since the STOP line's "stop and
 * swap" cannot tell a lifter in pain which option to take: first the entry's first such swap with reason
 * `same_stimulus_other_equipment`, else its first such swap; then its first such `joint_friendlier` swap other than
 * the first, else its first other such swap; the slot's alternatives that are no harsher fill the places left. An
 * exercise the database ranks only as harder than the entry (`isHarderSwap`: the entry lists it only as `harder`, or,
 * one it does not list, a chain of such rankings leads to it) is never named, neither from the swaps nor from the
 * alternatives (D-071; Stage 6 P7-04: the Negative Pull Up's line offered a lifter stopping for pain the full pull-up).
 * A line may name one option or none. Available means passing the pool and not already in the session (the slot's own
 * entry included). A slot outside the database (entry null) has no joint profile to compare, so its alternatives are
 * taken as they come (8.11). Every id it returns is safe to name on a line that does not say which option a lifter in
 * pain may take; `noteSwapOptions` gives D-088's two options with their roles (option 1 for a busy or missing station,
 * which may be harsher, and the joint-friendly option 2) for a line that does.
 * @param {object | null} entry the slot's database entry (null names only alternatives)
 * @param {{selfId: string | null, alternatives: string[], sessionEntryIds: Iterable<string>, inPool: (id: string)
 *   => boolean, db?: {entries: Map<string, object>}}} x `db` is required for a database entry
 * @returns {string[]} entry ids, in SWAP order
 * @throws {TypeError} for a database entry without `x.db`: the no-harsher test is never skipped
 */
export function noteSwapIds(entry, x) {
  const inSession = new Set([...(x.sessionEntryIds ?? [])].filter((id) => typeof id === 'string'));
  const usable = (id) => typeof id === 'string' && id !== x.selfId && x.inPool(id) && !inSession.has(id);
  const chosen = [];
  let eligible = usable;
  if (isObject(entry)) {
    const entries = x.db?.entries;
    if (!(entries instanceof Map)) {
      throw new TypeError(`noteSwapIds needs the database (x.db) to test each candidate of ${entry.id} for being no harsher (DESIGN.md 10.1).`);
    }
    const harder = harderTest(entry, entries);
    eligible = (id) => usable(id) && !harder(id) && isNoHarsher(entries.get(id), entry);
    const swaps = listOf(entry.swaps).filter((w) => isObject(w) && eligible(w.entryId));
    const first = swaps.find((w) => listOf(w.reasons).includes(SAME_STIMULUS)) ?? swaps[0];
    if (first) chosen.push(first.entryId);
    const others = swaps.filter((w) => w !== first && w.entryId !== first?.entryId);
    const second = others.find((w) => listOf(w.reasons).includes(JOINT_FRIENDLIER)) ?? others[0];
    if (second) chosen.push(second.entryId);
  }
  for (const id of listOf(x.alternatives)) {
    if (chosen.length >= 2) break;
    if (eligible(id) && !chosen.includes(id)) chosen.push(id);
  }
  return chosen;
}

/**
 * The two options of BRIEF §8's "SWAP: <option 1> / <joint-friendly option 2>" by D-088 (amending D-038), each with
 * its role, so a SWAP line can name a swap for a busy or missing station whenever one is available while a lifter
 * stopping for pain is only ever pointed at a gentle one:
 * - `second`, the joint-friendly option 2, keeps D-038's rule: available and no harsher than the entry (`isNoHarsher`);
 *   the entry's first such `joint_friendlier` swap, else its first such swap, else the first such alternative of the
 *   slot. It is the only option a pain route may take; null when none is no harsher.
 * - `first`, option 1, is any other available swap: the entry's first `same_stimulus_other_equipment` swap other than
 *   `second`, else its first other swap, else the slot's first other alternative; it may load a joint more than the
 *   entry, so it is never a pain swap. Null when nothing else is available, and then a named `second` serves both
 *   purposes alone.
 * Available means passing the pool, not already in the session (the slot's own entry included) and not one the
 * database ranks only as harder than the entry (`isHarderSwap`: the entry lists it only as `harder`, or, one it does
 * not list, a chain of such rankings leads to it), from the swaps or the alternatives alike, so neither option is a
 * harder progression of the exercise (D-071; Stage 7 P7-S7-05: a beginner's Negative Pull Up named the Chin Up, a slot
 * alternative that lists the negative as joint friendlier and easier, as option 1). With both null the entry has no
 * available swap at all.
 * A slot outside the database (entry null) has no joint profile: its alternatives are taken as they come (8.11), the
 * first two as `first` and `second`, a single one as `second`.
 * @param {object | null} entry the slot's database entry
 * @param {{selfId: string | null, alternatives: string[], sessionEntryIds: Iterable<string>, inPool: (id: string)
 *   => boolean, db?: {entries: Map<string, object>}}} x as `noteSwapIds`; `db` is required for a database entry
 * @returns {{first: string | null, second: string | null}}
 * @throws {TypeError} for a database entry without `x.db`: the no-harsher test of option 2 is never skipped
 */
export function noteSwapOptions(entry, x) {
  const inSession = new Set([...(x.sessionEntryIds ?? [])].filter((id) => typeof id === 'string'));
  const usable = (id) => typeof id === 'string' && id !== x.selfId && x.inPool(id) && !inSession.has(id);
  const alternatives = [...new Set(listOf(x.alternatives).filter(usable))];
  if (!isObject(entry)) {
    if (alternatives.length >= 2) return { first: alternatives[0], second: alternatives[1] };
    return { first: null, second: alternatives[0] ?? null };
  }
  const entries = x.db?.entries;
  if (!(entries instanceof Map)) {
    throw new TypeError(`noteSwapOptions needs the database (x.db) to test the joint-friendly option of ${entry.id} for being no harsher (D-088, DESIGN.md 10.1).`);
  }
  const harder = harderTest(entry, entries);
  const available = (id) => usable(id) && !harder(id);
  const gentle = (id) => available(id) && isNoHarsher(entries.get(id), entry);
  const swaps = listOf(entry.swaps).filter((w) => isObject(w) && available(w.entryId));
  const gentleSwaps = swaps.filter((w) => gentle(w.entryId));
  const second = (gentleSwaps.find((w) => listOf(w.reasons).includes(JOINT_FRIENDLIER)) ?? gentleSwaps[0])?.entryId ?? alternatives.find(gentle) ?? null;
  const others = swaps.filter((w) => w.entryId !== second);
  const first = (others.find((w) => listOf(w.reasons).includes(SAME_STIMULUS)) ?? others[0])?.entryId ?? alternatives.find((id) => available(id) && id !== second) ?? null;
  return { first, second };
}

/**
 * The muscles the plan bands (generator.md 2.1 step 4): the major muscles plus any muscle a muscle focus names, in
 * the taxonomy's order.
 * @param {object} profile
 * @param {object} ix
 * @returns {string[]}
 */
export function plannedMuscleIds(profile, ix) {
  const focus = profile?.focus?.kind === 'muscle' ? new Set(listOf(profile.focus.muscles)) : new Set();
  return [...ix.muscles.values()].filter((m) => m.role === 'major' || focus.has(m.id)).map((m) => m.id);
}

/**
 * Joint stress of an entry at a region (0 when the region is not listed).
 * @param {object} entry
 * @param {string} region
 * @returns {number}
 */
export function stressAt(entry, region) {
  const v = entry?.joints?.[region];
  return Number.isFinite(v) ? v : 0;
}

/**
 * The sum of an entry's joint stress over every region (generator.md 2.5 component 12a).
 * @param {object} entry
 * @returns {number}
 */
export function totalJointStress(entry) {
  let total = 0;
  for (const v of Object.values(isObject(entry?.joints) ? entry.joints : {})) if (Number.isFinite(v)) total += v;
  return total;
}

/**
 * The entries of a database in id order (Map or array).
 * @param {object} db
 * @returns {object[]}
 */
export function sortedEntries(db) {
  const source = db?.entries instanceof Map ? [...db.entries.values()] : Array.isArray(db?.entries) ? db.entries : [];
  return source.filter((e) => isObject(e) && typeof e.id === 'string').sort((a, b) => byCodeUnits(a.id, b.id));
}

function lockRank(entry, lock) {
  if (!isObject(lock)) return 0;
  const family = lock.family ?? null;
  const sameFamily = family !== null && entry.liftFamily === family;
  if (lock.kind === 'perfVariant') {
    if (entry.id !== lock.entryId && sameFamily) return 0;
    return entry.id === lock.entryId ? 1 : 2;
  }
  if (entry.id === lock.entryId) return 0;
  return sameFamily ? 1 : 2;
}

/**
 * Key component 3b of generator.md 2.5 (Stage 6 FR-01): in an anchor slot, 0 for an entry whose credited primary
 * muscles include a muscle the plan bands (`ctx.banded`, the checked major muscles and any a muscle focus promotes),
 * 1 for one whose primary muscles are all outside them (a superman or a back extension, whose only primary muscle is the
 * erectors, in the hip-dominant slot; an overhead press, front delts only, ties with every other press of its group).
 * An anchor is the session's lift for its pattern's big muscles (BRIEF §6 full body: "a hip-dominant lower-body
 * lift"), so a hinge that trains the hamstrings and glutes fills it before one that trains neither as a primary, ahead
 * of variety and the beginner fit that otherwise put a bodyweight superman in two of three full-body sessions and left
 * hamstrings at a third of their floor, trained once a week. It follows safety (lock, injury stress, adjustability) and
 * the user's dislike; muscle slots rank 0 (their target is a primary muscle by construction); without `banded` it ranks
 * 0, so a caller that does not give the plan's bands keeps the earlier key.
 * @param {object} entry
 * @param {{anchor?: boolean}} slot
 * @param {{banded?: Set<string>}} ctx
 * @returns {0 | 1}
 */
export function trainsMajorRank(entry, slot, ctx) {
  if (slot.anchor !== true || !(ctx.banded instanceof Set)) return 0;
  return creditedPrimaries(entry).some((m) => ctx.banded.has(m)) ? 0 : 1;
}

function varietyRank(entry, slot, ctx) {
  const used = ctx.usage?.get(slot.family);
  if (!(used instanceof Map)) return 0;
  const sessions = used.get(entry.id) ?? new Set();
  if (ctx.beginner) {
    const distinct = [...used.values()].filter((s) => s.size > 0).length;
    if (distinct >= ctx.rules.get('beginner.variantsPerSlot')) return sessions.size > 0 ? 0 : 1;
  }
  let others = 0;
  for (const s of sessions) if (s !== slot.sessionIndex) others += 1;
  return others;
}

function listOf(value) {
  return Array.isArray(value) ? value : [];
}

function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function byCodeUnits(a, b) {
  if (a < b) return -1;
  return a > b ? 1 : 0;
}

export { byCodeUnits, inventoryOf, isObject, listOf };
