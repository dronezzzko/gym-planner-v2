/**
 * Profiles for the persona harness (docs/DESIGN.md 6c, 13.3): a complete profile/1 the way build-plan writes
 * plans/_inbox/profile.json after the summary confirmation. The derived fields (conservative, health.flag,
 * health.clearance) are computed here from DESIGN.md 8.12's rules, independently of the engine, because the skill
 * writes them and plan-new refuses a mismatch (CONSERVATIVE_MISMATCH). Synthetic data only.
 */

const SCREEN_KEYS = ['heartCondition', 'chestPainOrDizziness', 'advisedToLimit', 'pregnancy', 'recentSurgery'];

/**
 * DESIGN.md 8.12: the conservative reasons, health.flag and health.clearance derived from the other answers.
 * @param {object} p a profile/1
 * @returns {{conservative: {value: boolean, reasons: string[]}, flag: boolean, clearance: string}}
 */
export function deriveFlags(p) {
  const screen = p.health.screen;
  const answers = SCREEN_KEYS.map((key) => screen[key]);
  const injuryFlag = p.injuries.some((i) => i.severity === 'severe' || i.severity === 'excluded' || i.adviceUnmapped);
  const flag = answers.some((value) => value === true) || injuryFlag;
  const { ageRange, ageYears } = p.population;
  const minor = ageRange === 'under_18' || (Number.isInteger(ageYears) && ageYears < 18);
  const older = Number.isInteger(ageYears) ? ageYears >= 65 : ageRange === '65_plus';
  const olderBeginner = older && (p.experience.confirmed === 'beginner' || p.experience.returning === true);
  const reasons = [];
  if (p.experience.returning) reasons.push('returning');
  if (flag) reasons.push('health_flag');
  if (screen.pregnancy === true) reasons.push('pregnancy');
  if (screen.recentSurgery === true) reasons.push('recent_surgery');
  if (minor) reasons.push('minor');
  if (olderBeginner) reasons.push('older_beginner');
  if (p.lifestyle.physicalJob === true) reasons.push('physical_job');
  if (p.lifestyle.sleepStress === 'poor') reasons.push('poor_recovery');
  if (answers.some((value) => value === null)) reasons.push('screen_declined');
  const needsClearance = flag || minor || olderBeginner;
  const clearance = needsClearance ? (p.health.clearance === 'obtained' ? 'obtained' : 'recommended') : 'not_needed';
  return { conservative: { value: reasons.length > 0, reasons }, flag, clearance };
}

function injury(spec) {
  return {
    region: spec.region,
    severity: spec.severity ?? 'moderate',
    aggravatingTags: [...(spec.aggravatingTags ?? [])],
    restrictionTags: [...(spec.restrictionTags ?? [])],
    adviceUnmapped: spec.adviceUnmapped === true,
    description: spec.description ?? '',
    professionalAdvice: spec.professionalAdvice ?? null,
  };
}

/**
 * A complete profile/1 from a persona's answers. Every field the interview leaves unasked takes the value the skill
 * records for "not asked" (null or an empty list), and the derived fields follow `deriveFlags`.
 * @param {object} a the persona's answers (see the e2e-personas-*.json fixtures)
 * @param {string} confirmedAt YYYY-MM-DD
 */
export function buildProfile(a, confirmedAt) {
  const equipment = a.equipment ?? {};
  const p = {
    schema: 'profile/1',
    planName: a.planName,
    language: a.language ?? 'en',
    confirmedAt,
    experience: {
      stated: a.experience.stated ?? null,
      confirmed: a.experience.confirmed,
      returning: a.experience.returning === true,
    },
    goals: [...a.goals],
    schedule: { days: a.schedule.days, reliable: a.schedule.reliable !== false },
    sessionCapMin: a.sessionCapMin,
    exercisesPerSession: a.exercisesPerSession ?? 'auto',
    focus: a.focus ?? null,
    injuries: (a.injuries ?? []).map(injury),
    health: {
      screen: Object.fromEntries(SCREEN_KEYS.map((key) => [key, a.screen?.[key] ?? false])),
      flag: false,
      clearance: a.clearance ?? 'not_needed',
    },
    population: { ageRange: a.population?.ageRange ?? null, ageYears: a.population?.ageYears ?? null },
    conservative: { value: false, reasons: [] },
    planType: a.planType,
    customSessions: a.customSessions ?? null,
    equipment: {
      location: equipment.location ?? 'commercial_gym',
      items: [...(equipment.items ?? [])],
      confirmed: [...(equipment.confirmed ?? [])],
      exclude: [...(equipment.exclude ?? [])],
      grids: structuredClone(equipment.grids ?? {}),
      dumbbellConvention: equipment.dumbbellConvention ?? 'per_dumbbell',
      gymChanged: equipment.gymChanged === true,
    },
    units: { weight: a.unit ?? 'kg', perEntry: structuredClone(a.perEntryUnits ?? {}) },
    bodyweight: structuredClone(a.bodyweight ?? { kg: null, source: null, date: null }),
    preferences: {
      loved: [...(a.preferences?.loved ?? [])],
      disliked: [...(a.preferences?.disliked ?? [])],
      mustInclude: [...(a.preferences?.mustInclude ?? [])],
      mustExclude: [...(a.preferences?.mustExclude ?? [])],
      notes: a.preferences?.notes ?? '',
    },
    warmupSets: a.warmupSets === true,
    supersets: a.supersets ?? 'if_needed',
    optOuts: [...(a.optOuts ?? [])],
    excludedMuscles: [...(a.excludedMuscles ?? [])],
    knownLifts: structuredClone(a.knownLifts ?? []),
    lifestyle: {
      sleepStress: a.lifestyle?.sleepStress ?? null,
      physicalJob: a.lifestyle?.physicalJob ?? null,
      cardio: a.lifestyle?.cardio ?? null,
    },
    anythingElse: a.anythingElse ?? '',
    acceptedDecisions: [],
    overrides: { ban: [], pin: [], setsDelta: [], forcePair: [], forbidPair: [], ...structuredClone(a.overrides ?? {}) },
    consents: { customExercises: [...(a.consents?.customExercises ?? [])] },
  };
  return withDerivedFlags(p);
}

/** The profile with conservative, health.flag and health.clearance recomputed (DESIGN.md 8.12). */
export function withDerivedFlags(p) {
  const derived = deriveFlags(p);
  p.conservative = derived.conservative;
  p.health.flag = derived.flag;
  p.health.clearance = derived.clearance;
  return p;
}

/** Every free-text value of a profile, for the D-012 checks (DESIGN.md 10.7, 13.3 `privacy`). */
export function freeTexts(p) {
  return [
    ...p.injuries.flatMap((i) => [i.description, i.professionalAdvice]),
    p.preferences.notes,
    p.anythingElse,
  ].filter((text) => typeof text === 'string' && text.trim() !== '');
}
