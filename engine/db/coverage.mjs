import { entryList, indexTaxonomy, isAvailable, itemClosure } from './load.mjs';

/**
 * @typedef {object} CoverageUnit
 * @property {string} unit `muscle:<id>` or `pattern:<id>`
 * @property {'muscle' | 'pattern'} kind
 * @property {string} id
 * @property {string[]} options ids of the active resolved entries that count for the unit, sorted
 * @property {number} count `options.length`
 * @property {string[]} classes the options' equipment classes, sorted
 * @property {string | null} lowSkillJointFriendly the first C3 witness by id
 * @property {string | null} minimal the first C4 witness by id
 * @property {string | null} noWeights the first option available with the advisory kit (never fails)
 * @property {boolean} pass
 * @property {('C1' | 'C2' | 'C3' | 'C4')[]} failures the conditions the unit misses
 */

/**
 * @typedef {object} CoverageReport
 * @property {boolean} pass every unit and both scope checks pass
 * @property {CoverageUnit[]} units every fine muscle, then every pattern, in taxonomy order (46 in version 1)
 * @property {{classes: Record<string, number>, skills: Record<string, number>, pass: boolean, failures: string[]}} scope
 *   active resolved entries per equipment class and per skill level; failures `S1:<class>` and `S2:<level>`
 * @property {string[]} failing the failing units
 */

/**
 * The §5 coverage rule [TAX T11]: 46 units (every fine muscle and every pattern), each needing C1 at least
 * `coverage.minOptions` active resolved entries, C2 in at least `coverage.minClasses` classes, C3 a low-skill
 * joint-friendly option and C4 an option available with the minimal kit; scope S1 an entry in each brief class and
 * S2 one at each skill level. Unresolved and retired entries never count.
 * @param {object} db a Database (entries as a Map or an array)
 * @param {object} taxonomy
 * @returns {CoverageReport}
 */
export function coverageReport(db, taxonomy) {
  const ix = indexTaxonomy(taxonomy);
  const rule = ix.coverage;
  const complete =
    ix.muscles.size > 0 &&
    ix.patterns.size > 0 &&
    Number.isInteger(rule.minOptions) &&
    Number.isInteger(rule.minClasses) &&
    Array.isArray(ix.kits[rule.kit]) &&
    Array.isArray(ix.kits[rule.advisoryKit]) &&
    Number.isInteger(rule.jointFriendly?.maxLevel) &&
    Number.isInteger(rule.jointFriendly?.maxRegionsAtMax);
  if (!complete) throw new TypeError('coverageReport needs a taxonomy with muscles, patterns, kits and the coverage constants');
  const counted = entryList(db).filter((e) => e.status === 'active' && e.hevy?.status === 'resolved');
  const kit = itemClosure(ix.kits[rule.kit] ?? [], ix);
  const advisoryKit = itemClosure(ix.kits[rule.advisoryKit] ?? [], ix);
  const jointFriendly = (entry) => isJointFriendly(entry, ix.jointRegions, rule.jointFriendly);
  const unit = (kind, id, options) => {
    const classes = [...new Set(options.map((e) => e.equipment?.class).filter((c) => typeof c === 'string'))].sort();
    const c3 = options.find((e) => e.skill === rule.lowSkill && jointFriendly(e));
    const c4 = options.find((e) => isAvailable(e, kit));
    const advisory = options.find((e) => isAvailable(e, advisoryKit));
    const failures = [];
    if (options.length < rule.minOptions) failures.push('C1');
    if (classes.length < rule.minClasses) failures.push('C2');
    if (c3 === undefined) failures.push('C3');
    if (c4 === undefined) failures.push('C4');
    return {
      unit: `${kind}:${id}`,
      kind,
      id,
      options: options.map((e) => e.id),
      count: options.length,
      classes,
      lowSkillJointFriendly: c3?.id ?? null,
      minimal: c4?.id ?? null,
      noWeights: advisory?.id ?? null,
      pass: failures.length === 0,
      failures,
    };
  };
  const units = [
    ...[...ix.muscles.keys()].map((id) => unit('muscle', id, counted.filter((e) => includes(e.muscles?.primary, id)))),
    ...[...ix.patterns.keys()].map((id) => unit('pattern', id, counted.filter((e) => e.movementPattern === id))),
  ];
  const scope = scopeReport(counted, ix, rule);
  const failing = units.filter((u) => !u.pass).map((u) => u.unit);
  return { pass: failing.length === 0 && scope.pass, units, scope, failing };
}

function scopeReport(counted, ix, rule) {
  const classes = Object.fromEntries([...ix.classes.keys()].map((id) => [id, 0]));
  const skillLevels = Array.isArray(rule.skillLevels) ? rule.skillLevels : [];
  const skills = Object.fromEntries(skillLevels.map((level) => [level, 0]));
  for (const entry of counted) {
    const cls = entry.equipment?.class;
    if (typeof cls === 'string') classes[cls] = (classes[cls] ?? 0) + 1;
    if (Object.hasOwn(skills, entry.skill)) skills[entry.skill] += 1;
  }
  const failures = [
    ...(Array.isArray(rule.briefClasses) ? rule.briefClasses : []).filter((id) => !(classes[id] > 0)).map((id) => `S1:${id}`),
    ...skillLevels.filter((level) => skills[level] === 0).map((level) => `S2:${level}`),
  ];
  return { classes, skills, pass: failures.length === 0, failures };
}

function isJointFriendly(entry, regions, limits) {
  const levels = regions.map((region) => entry.joints?.[region]);
  if (regions.length === 0 || !levels.every(Number.isInteger)) return false;
  const top = limits?.maxLevel;
  return Math.max(...levels) <= top && levels.filter((level) => level === top).length <= limits?.maxRegionsAtMax;
}

function includes(list, id) {
  return Array.isArray(list) && list.includes(id);
}
