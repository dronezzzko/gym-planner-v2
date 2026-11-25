// The invariants of generator.md 6.16 (test list items 36, 38 and 39) over the inputs the 1,344-profile matrix holds
// fixed: reported injuries (pattern tags, stress limits, a severe injury's health flag), muscle and performance focus
// (a minor muscle promoted by a focus included), equipment (commercial, home dumbbells and a bench, bodyweight only,
// a commercial gym without a barbell), preferences (loved, disliked, must-include, must-exclude), returning lifters,
// health answers, minors, older beginners, lifestyle answers, opt-outs, agreed counts and preferred supersets. 300
// profiles drawn by a fixed seed, so the sample is the same on every run.

import { GYM_ITEMS, registerProfiles } from './generator-harness.test.mjs';

function prng(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const INJURIES = [
  [{ region: 'shoulder', severity: 'moderate', tags: ['overhead_press'] }],
  [{ region: 'knee', severity: 'moderate', tags: ['deep_knee_flexion'] }],
  [{ region: 'lower_back', severity: 'mild', tags: [] }],
  [{ region: 'elbow', severity: 'moderate', tags: [] }],
  [{ region: 'knee', severity: 'severe', tags: ['lunge'] }],
  [{ region: 'wrist', severity: 'moderate', tags: [] }],
  [{ region: 'shoulder', severity: 'moderate', tags: [] }, { region: 'knee', severity: 'mild', tags: [] }],
];
const FOCUS = [
  { kind: 'muscle', muscles: ['biceps'], preferEmphasis: [] },
  { kind: 'muscle', muscles: ['glutes', 'chest'], preferEmphasis: [] },
  { kind: 'muscle', muscles: ['traps'], preferEmphasis: [] },
  { kind: 'muscle', muscles: ['rear_delts', 'side_delts'], preferEmphasis: [] },
  { kind: 'performance', entryId: 'bench_bb' },
  { kind: 'performance', entryId: 'squat_bb' },
  { kind: 'performance', entryId: 'deadlift_bb' },
  { kind: 'performance', entryId: 'ohp_bb' },
];
const EQUIPMENT = [
  { location: 'home_gym', items: ['dumbbells', 'flat_bench'] },
  { location: 'home_gym', items: [] },
  { location: 'commercial_gym', items: [...GYM_ITEMS], confirmed: ['hack_squat_machine'], exclude: ['barbell'] },
];

function extendedProfiles(count, seed) {
  const r = prng(seed);
  const pick = (list) => list[Math.floor(r() * list.length)];
  const chance = (p) => r() < p;
  const out = [];
  for (let i = 0; i < count; i += 1) {
    const o = {
      level: pick(['beginner', 'intermediate', 'advanced']),
      goals: pick([['mass'], ['strength'], ['lean'], ['mass', 'strength'], ['lean', 'strength'], ['lean', 'mass']]),
      planType: pick(['balanced', 'full_body', 'upper_lower', 'push_pull_legs']),
      days: 1 + Math.floor(r() * 7),
      reliable: chance(0.8),
      cap: pick([30, 40, 45, 60, 75, 90, 120]),
      supersets: pick(['no', 'if_needed', 'preferred']),
      count: chance(0.6) ? 'auto' : pick([4, 6, 8]),
      warmupSets: chance(0.3),
    };
    if (chance(0.15)) o.returning = true;
    if (chance(0.5)) o.injuries = pick(INJURIES);
    if (chance(0.45)) o.focus = pick(FOCUS);
    if (chance(0.4)) o.equipment = pick(EQUIPMENT);
    if (chance(0.25)) o.loved = pick([['goblet_squat'], ['bench_bb'], ['face_pull', 'curl_db']]);
    if (chance(0.25)) o.disliked = pick([['hack_squat', 'leg_press'], ['lat_pulldown'], ['plank']]);
    if (chance(0.25)) o.mustInclude = pick([['plank'], ['deadlift_bb'], ['ohp_bb', 'curl_db'], ['hip_thrust_bb']]);
    if (chance(0.2)) o.mustExclude = pick([['rdl_bb', 'bench_db'], ['cable_crunch'], ['squat_bb']]);
    if (chance(0.25)) o.lifestyle = pick([{ cardio: 'high_lower_body' }, { physicalJob: true }, { sleepStress: 'poor' }]);
    if (chance(0.06)) o.screen = { advisedToLimit: true };
    if (chance(0.05)) o.ageRange = 'under_18';
    if (chance(0.05)) o.ageYears = 70;
    if (chance(0.15)) o.optOuts = pick([['calves'], ['trunk'], ['rear_delts', 'calves']]);
    out.push(o);
  }
  return out;
}

registerProfiles('generator.md 6.16 invariants over injuries, focus, equipment and preferences', extendedProfiles(300, 20261124));
