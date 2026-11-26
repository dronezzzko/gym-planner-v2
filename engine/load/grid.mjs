import { fail } from '../util/errors.mjs';

/**
 * Loads are integers in C, hundredths of the exercise's own unit (62.5 kg = 6250, 135 lb = 13500); see DESIGN.md 4.7
 * and 8.4, [PRO 2.2] and [STR 2.11].
 * @typedef {{kind: 'linear', unit: 'kg' | 'lb', base: number, step: number, max?: number | null}
 *   | {kind: 'list', unit: 'kg' | 'lb', loads: number[]}} Grid
 */

/**
 * One interview answer (`profile.equipment.grids.<loadClass>`), in the display unit, not C. Either the list form
 * `{unit, values}`, or the linear form: a lowest load (`bar` for barbell and ez_bar, or `min`; plate_loaded,
 * added_load and assistance default to 0) and a step (`step`, or `smallestPlate` for barbell, ez_bar and plate_loaded,
 * where one step is a plate per side, and for added_load, where it is one plate), with an optional `max`. The
 * added_load and assistance grids always start at 0 [STR J3]: their list gains 0, and their `min` must be 0.
 * @typedef {{unit: 'kg' | 'lb', bar?: number, smallestPlate?: number, values?: number[], min?: number, step?: number,
 *   max?: number}} GridAnswer
 * @typedef {Record<string, GridAnswer | null | undefined>} ProfileGrids
 */

/**
 * What a `bodyweight_weighted` entry's added load is made of for this user (DESIGN.md 4.16 `addedLoadKit`).
 * @typedef {'plates' | 'dumbbells' | 'kettlebells' | 'bodyweight'} AddedLoadKit
 */

/**
 * @typedef {object} LoadContext
 * @property {string} type read-side template type (D-015); the create-side names `bodyweight_reps` and
 *   `bodyweight_assisted_reps` read as `bodyweight_weighted` and `bodyweight_assisted`
 * @property {number | null} [bodyweightC] the body-weight part of the effective load, in C of the grid's unit; null or
 *   absent when unknown
 * @property {Grid | null} [grid] the track's grid; null for load class none
 */

/** @typedef {import('../rules/load.mjs').Rules} Rules */

const C_PER_UNIT = 100;
const BP_ONE = 10000;
// [STR J4] rounds against x ± 1e-9 in the display unit, which is 1e-7 in C.
const TOLERANCE_C = 1e-7;
const HUNDREDTHS_TOLERANCE = 1e-6;
const UNITS = new Set(['kg', 'lb']);
const NO_GRID_CLASS = 'none';
const DEFAULT_GRIDS_KEY = 'startingLoad.defaultGrids';
const LB_PER_KG_KEY = 'startingLoad.lbPerKg';
const MODES = new Set(['easier', 'nearest']);

const LOAD_KIND = new Map([
  ['weight_reps', 'external'],
  ['short_distance_weight', 'external'],
  ['weight_duration', 'external'],
  ['bodyweight_weighted', 'added'],
  ['bodyweight_reps', 'added'],
  ['bodyweight_assisted', 'assistance'],
  ['bodyweight_assisted_reps', 'assistance'],
]);

const FIELD_SUFFIX = new Map([
  ['load', ''],
  ['per_dumbbell', ' per dumbbell'],
  ['added', ' added'],
  ['assistance', ' assistance'],
]);

const PLATES_PER_STEP = new Map([
  ['barbell', 2],
  ['ez_bar', 2],
  ['plate_loaded', 2],
  ['added_load', 1],
]);
const BAR_CLASSES = new Set(['barbell', 'ez_bar']);
const ZERO_BASE_CLASSES = new Set(['plate_loaded', 'added_load', 'assistance']);
// [STR J1, J3]: body weight alone (0 added) and no assistance are always possible, so these grids always hold 0.
const ALWAYS_ZERO_CLASSES = new Map([
  ['added_load', 'body weight alone'],
  ['assistance', 'no assistance'],
]);
const LINEAR_ANSWER_FIELDS = ['bar', 'min', 'smallestPlate', 'step', 'max'];
const ADDED_LOAD_CLASS = 'added_load';
// DESIGN.md 4.7 and 8.1 change 125: the load class whose implements a held added load is, by the entry's kit.
const HELD_KIT_CLASS = new Map([
  ['dumbbells', 'dumbbell'],
  ['kettlebells', 'kettlebell'],
]);
const PLATES_KIT = 'plates';
const BODYWEIGHT_KIT = 'bodyweight';
const KITS = new Set([PLATES_KIT, ...HELD_KIT_CLASS.keys(), BODYWEIGHT_KIT]);
// [PRO 2.2] defines tol by the gap between grid loads, which a grid of one load lacks. Half a unit still absorbs the
// pound read-back noise of DESIGN 8.4 (about 1 C) and keeps any other implement a different load.
const ONE_LOAD_TOL_C = 50;

/**
 * The load grid of a load class in a unit: the interview's answer for that class when the profile has one, else the
 * rules file's `startingLoad.defaultGrids` ([STR 3.1] plus `plate_held`). Always a fresh object; `max` is null when
 * the grid has no top and is otherwise the highest load the grid reaches. The added_load and assistance grids always
 * hold 0, body weight alone and no assistance [STR J1, J3]: a list of theirs gains 0 when it lacks it.
 *
 * An added load with no `added_load` answer is gridded by the entry's kit (DESIGN.md 4.7, 8.1 change 125): `plates`
 * or no kit gives the default step grid; `dumbbells` and `kettlebells` the list of that class's implements with 0
 * first, from its answer when the answer is in `unit` (a linear answer listed up to its `max`, else up to the top of
 * the class's default list) and otherwise from the default list in `unit`; `bodyweight` the list `[0]`.
 * @param {string} loadClass a load class of [TAX 2.3], or `none`
 * @param {'kg' | 'lb'} unit the exercise's unit [STR J2]; an answer for the class must be in this unit
 * @param {ProfileGrids | null | undefined} answers `profile.equipment.grids`
 * @param {Rules} R
 * @param {AddedLoadKit | null} [kit] the entry's `addedLoadKit` (DESIGN.md 4.16); read only for `added_load`
 *   without an answer, and null or absent for an exercise outside the database
 * @returns {Grid | null} null for load class `none`
 * @throws {import('../util/errors.mjs').EngineError} GRID_INVALID for an unknown load class or unit, an answer in
 *   another unit, an answer without the fields its form needs, mixed forms, a load that is not a whole hundredth of
 *   the unit, an added_load or assistance grid whose lowest load is not 0, or a malformed default grid, including a
 *   held kit's implements that have no top to list them up to
 * @throws {RangeError} for a kit that is not one of `addedLoadKit`'s values
 */
export function gridFor(loadClass, unit, answers, R, kit = null) {
  const u = checkedUnit(unit);
  const k = checkedKit(kit);
  if (loadClass === NO_GRID_CLASS) return null;
  const defaults = R.get(DEFAULT_GRIDS_KEY);
  if (typeof loadClass !== 'string' || !isPlainObject(defaults) || !Object.hasOwn(defaults, loadClass)) {
    const known = isPlainObject(defaults) ? [...Object.keys(defaults), NO_GRID_CLASS].join(', ') : NO_GRID_CLASS;
    fail('GRID_INVALID', `${JSON.stringify(loadClass)} is not a load class; the load classes are ${known}.`, {
      loadClass: typeof loadClass === 'string' ? loadClass : null,
    });
  }
  const answer = answerFor(answers, loadClass);
  if (answer !== null) return gridFromAnswer(loadClass, u, answer);
  if (loadClass === ADDED_LOAD_CLASS && k !== null && k !== PLATES_KIT) return kitGrid(k, u, answers, defaults);
  return gridFromDefault(loadClass, u, defaults[loadClass]);
}

/**
 * @param {number | null} value a load in the display unit
 * @returns {number | null} `Math.round(value × 100)`; null stays null
 */
export function toC(value) {
  if (value === null || value === undefined) return null;
  return wholeC(finite(value, 'value') * C_PER_UNIT);
}

/**
 * @param {number | null} c a load in C
 * @returns {number | null} `c / 100`; null stays null
 */
export function fromC(c) {
  if (c === null || c === undefined) return null;
  return plusZero(finite(c, 'c') / C_PER_UNIT);
}

/**
 * Reads a stored `weight_kg` back into C of the exercise's unit: kg `Math.round(kg × 100)`, lb
 * `Math.round(kg × lbPerKg × 100)` [PRO E14].
 * @param {number | null} kg
 * @param {'kg' | 'lb'} unit
 * @param {Rules} R
 * @returns {number | null} null stays null
 * @throws {import('../util/errors.mjs').EngineError} GRID_INVALID for a unit other than kg or lb
 */
export function kgToC(kg, unit, R) {
  if (kg === null || kg === undefined) return null;
  const value = finite(kg, 'kg');
  if (checkedUnit(unit) === 'lb') return wholeC(value * lbPerKg(R) * C_PER_UNIT);
  return wholeC(value * C_PER_UNIT);
}

/**
 * The `weight_kg` to send for a load in C: kg `c / 100`; lb `(c / 100) / lbPerKg`, unrounded (H-LM-2), so Hevy
 * shows the exact pound value.
 * @param {number | null} c
 * @param {'kg' | 'lb'} unit
 * @param {Rules} R
 * @returns {number | null} null stays null
 * @throws {import('../util/errors.mjs').EngineError} GRID_INVALID for a unit other than kg or lb
 */
export function cToKg(c, unit, R) {
  if (c === null || c === undefined) return null;
  const value = finite(c, 'c') / C_PER_UNIT;
  return plusZero(checkedUnit(unit) === 'lb' ? value / lbPerKg(R) : value);
}

/**
 * The largest grid load at or below `xC` (rounding down [STR J4]).
 * @param {Grid} g
 * @param {number} xC
 * @returns {number | null} null below the lowest load
 * @throws {import('../util/errors.mjs').EngineError} GRID_INVALID for a malformed grid
 */
export function floorG(g, xC) {
  const v = gridView(g);
  return loadAt(v, floorIndex(v, finite(xC, 'xC')));
}

/**
 * The smallest grid load at or above `xC` (rounding up, for assistance [STR J4]).
 * @param {Grid} g
 * @param {number} xC
 * @returns {number | null} null above the highest load
 * @throws {import('../util/errors.mjs').EngineError} GRID_INVALID for a malformed grid
 */
export function ceilG(g, xC) {
  const v = gridView(g);
  return loadAt(v, ceilIndex(v, finite(xC, 'xC')));
}

/**
 * `up(L, k)` [PRO 2.2]: the load k grid loads above `floor(L)`; below the lowest load, the k-th load from the bottom.
 * @param {Grid} g
 * @param {number} L
 * @param {number} k a whole number of loads, 0 or more
 * @returns {number | null} null past the highest load
 * @throws {import('../util/errors.mjs').EngineError} GRID_INVALID for a malformed grid
 * @throws {RangeError} when k is not a whole number of 0 or more
 */
export function upG(g, L, k) {
  const v = gridView(g);
  const load = finite(L, 'L');
  if (!Number.isInteger(k) || k < 0) throw new RangeError(`upG: k must be a whole number of 0 or more, not ${k}`);
  return loadAt(v, floorIndex(v, load) + k);
}

/**
 * The nearest grid load strictly below `L`.
 * @param {Grid} g
 * @param {number} L
 * @returns {number | null}
 * @throws {import('../util/errors.mjs').EngineError} GRID_INVALID for a malformed grid
 */
export function belowG(g, L) {
  const v = gridView(g);
  return loadAt(v, ceilIndex(v, finite(L, 'L')) - 1);
}

/**
 * The nearest grid load strictly above `L`.
 * @param {Grid} g
 * @param {number} L
 * @returns {number | null}
 * @throws {import('../util/errors.mjs').EngineError} GRID_INVALID for a malformed grid
 */
export function aboveG(g, L) {
  const v = gridView(g);
  return loadAt(v, floorIndex(v, finite(L, 'L')) + 1);
}

/**
 * The grid load nearest `xC` among the loads at or below `capC`, ties to the lighter [PRO 2.2]: `floor(x)` or
 * `above(x)` when that is at most the cap; `floor(cap)` when x is at or above the cap.
 * @param {Grid} g
 * @param {number} xC
 * @param {number} capC
 * @returns {number | null} null when no grid load is at or below the cap
 * @throws {import('../util/errors.mjs').EngineError} GRID_INVALID for a malformed grid
 */
export function nearestNotAbove(g, xC, capC) {
  const v = gridView(g);
  return nearestNotAboveIn(v, finite(xC, 'xC'), finite(capC, 'capC'));
}

/**
 * `tol` [PRO 2.2]: half the smallest gap between grid loads; for a grid of one load, which has no gap, 50 C (half a
 * kg or lb), so a logged load further off still reads as another load and pound read-back noise does not.
 * @param {Grid} g
 * @returns {number} finite, above 0
 * @throws {import('../util/errors.mjs').EngineError} GRID_INVALID for a malformed grid
 */
export function tolG(g) {
  const v = gridView(g);
  if (v.count === 1) return ONE_LOAD_TOL_C;
  if (v.loads === null) return v.step / 2;
  let gap = Infinity;
  for (let i = 1; i < v.loads.length; i += 1) gap = Math.min(gap, v.loads[i] - v.loads[i - 1]);
  return gap / 2;
}

/**
 * The effective load E(L) [PRO 2.2]: L for external loads (weight_reps and carries), body weight plus L for
 * bodyweight_weighted, body weight minus L for bodyweight_assisted.
 * @param {number | null} L
 * @param {LoadContext} ctx
 * @returns {number | null} null for an empty load, a type without a load, or a body-weight type with the body weight
 *   unknown
 */
export function effectiveC(L, ctx) {
  const kind = loadKindOf(ctx);
  if (L === null || L === undefined || kind === null) return null;
  const load = finite(L, 'L');
  if (kind === 'external') return load;
  const bodyweight = bodyweightOf(ctx);
  if (bodyweight === null) return null;
  return kind === 'added' ? bodyweight + load : bodyweight - load;
}

/**
 * The next harder grid load [PRO 2.2, 2.10]: `up(L, 1)` for loads and added loads (no body weight needed), `below(L)`
 * for assistance.
 * @param {number | null} L
 * @param {LoadContext} ctx
 * @returns {number | null} null at the hardest load, for an empty load, a type without a load, or no grid
 * @throws {import('../util/errors.mjs').EngineError} GRID_INVALID for a malformed grid
 */
export function harderG(L, ctx) {
  const kind = loadKindOf(ctx);
  if (L === null || L === undefined || kind === null || ctx.grid === null || ctx.grid === undefined) return null;
  const v = gridView(ctx.grid);
  const load = finite(L, 'L');
  return kind === 'assistance' ? loadAt(v, ceilIndex(v, load) - 1) : loadAt(v, floorIndex(v, load) + 1);
}

/**
 * The next easier grid load: `below(L)` for loads and added loads, `above(L)` for assistance.
 * @param {number | null} L
 * @param {LoadContext} ctx
 * @returns {number | null} null at the easiest load, for an empty load, a type without a load, or no grid
 * @throws {import('../util/errors.mjs').EngineError} GRID_INVALID for a malformed grid
 */
export function easierG(L, ctx) {
  const kind = loadKindOf(ctx);
  if (L === null || L === undefined || kind === null || ctx.grid === null || ctx.grid === undefined) return null;
  const v = gridView(ctx.grid);
  return easierIn(v, kind, finite(L, 'L'));
}

/**
 * Scales a load by `bp` basis points [PRO 2.2]: the effective load is scaled and converted back (`L × f`; added
 * `E × f − bodyweight`, at least 0; assistance `bodyweight − E × f`, never less than L). Mode `easier` rounds in the
 * easier direction (down for loads and added loads, up for assistance [STR J4]); mode `nearest` takes the grid load
 * nearest the scaled value that is not harder than L, ties to the easier. With the body weight unknown, a body-weight
 * type moves one grid step easier instead [PRO edge case 27]; where no easier grid load exists it gives what every
 * known body weight gives: L's own grid load in mode `nearest`, and in mode `easier` 0 added on a grid that starts at
 * 0, otherwise null. At 10000 bp the target is L whatever the body weight.
 * @param {number | null} L
 * @param {number} bp from 0 to 10000, not necessarily whole: re-entry passes `(1 − d) × 10000` unrounded [PRO 2.15]
 * @param {'easier' | 'nearest'} mode
 * @param {LoadContext} ctx
 * @returns {number | null} null for an empty load, a type without a load, no grid, or no grid load in the easier
 *   direction (below the lowest load; assistance above the highest)
 * @throws {import('../util/errors.mjs').EngineError} GRID_INVALID for a malformed grid
 * @throws {RangeError} for a bp that is not a number from 0 to 10000, or an unknown mode
 */
export function scaleLoad(L, bp, mode, ctx) {
  if (!Number.isFinite(bp) || bp < 0 || bp > BP_ONE) {
    throw new RangeError(`scaleLoad: bp must be a number from 0 to ${BP_ONE}, not ${bp}`);
  }
  if (!MODES.has(mode)) throw new RangeError(`scaleLoad: mode must be "easier" or "nearest", not ${JSON.stringify(mode)}`);
  const kind = loadKindOf(ctx);
  if (L === null || L === undefined || kind === null || ctx.grid === null || ctx.grid === undefined) return null;
  const v = gridView(ctx.grid);
  const load = finite(L, 'L');
  const bodyweight = kind === 'external' ? null : bodyweightOf(ctx);
  if (kind !== 'external' && bodyweight === null && bp !== BP_ONE) return easierWithoutBodyweight(v, kind, load, mode);
  const x = scaledTarget(kind, load, bp, bodyweight);
  if (kind === 'assistance') return mode === 'easier' ? loadAt(v, ceilIndex(v, x)) : nearestNotBelowIn(v, x, load);
  return mode === 'easier' ? loadAt(v, floorIndex(v, x)) : nearestNotAboveIn(v, x, load);
}

/**
 * @param {Grid} g
 * @param {number} c
 * @returns {boolean} whether c is exactly one of the grid's loads
 * @throws {import('../util/errors.mjs').EngineError} GRID_INVALID for a malformed grid
 */
export function isOnGrid(g, c) {
  const v = gridView(g);
  if (!Number.isInteger(c)) return false;
  if (v.loads !== null) return v.loads.includes(c);
  const offset = c - v.base;
  return offset >= 0 && offset % v.step === 0 && offset / v.step < v.count;
}

/**
 * A load in the exercise's unit for previews and the readable plan ("62.5 kg", "55 lb per dumbbell", "6.25 kg
 * added", "30 kg assistance"); never a converted value.
 * @param {number} c a whole number of C
 * @param {'kg' | 'lb'} unit
 * @param {'load' | 'per_dumbbell' | 'added' | 'assistance'} field
 * @returns {string}
 * @throws {import('../util/errors.mjs').EngineError} GRID_INVALID for a unit other than kg or lb
 * @throws {RangeError} for a c that is not a whole number or an unknown field
 */
export function displayLoad(c, unit, field) {
  const u = checkedUnit(unit);
  if (!FIELD_SUFFIX.has(field)) {
    throw new RangeError(`displayLoad: field must be load, per_dumbbell, added or assistance, not ${JSON.stringify(field)}`);
  }
  if (!Number.isInteger(c)) throw new RangeError(`displayLoad: c must be a whole number of C, not ${c}`);
  return `${formatC(c)} ${u}${FIELD_SUFFIX.get(field)}`;
}

/**
 * What Hevy displays for a stored `weight_kg`: `round2(weightKg × lbPerKg)` for lb (the same rounding as `kgToC`),
 * else `weightKg`.
 * @param {number | null} weightKg
 * @param {'kg' | 'lb'} unit
 * @param {Rules} R
 * @returns {number | null} null stays null (Hevy shows no weight)
 * @throws {import('../util/errors.mjs').EngineError} GRID_INVALID for a unit other than kg or lb
 */
export function hevyShows(weightKg, unit, R) {
  if (weightKg === null || weightKg === undefined) return null;
  const value = finite(weightKg, 'weightKg');
  return checkedUnit(unit) === 'lb' ? fromC(kgToC(value, 'lb', R)) : value;
}

function scaledTarget(kind, L, bp, bodyweight) {
  if (bp === BP_ONE) return L;
  if (kind === 'external') return (L * bp) / BP_ONE;
  if (kind === 'added') return Math.max(0, (bodyweight + L) * bp - bodyweight * BP_ONE) / BP_ONE;
  return Math.max(L * BP_ONE, bodyweight * BP_ONE - (bodyweight - L) * bp) / BP_ONE;
}

function easierIn(v, kind, load) {
  return kind === 'assistance' ? loadAt(v, floorIndex(v, load) + 1) : loadAt(v, ceilIndex(v, load) - 1);
}

// Where no easier grid load exists, every body weight rounds alike: an added load scales below L, which leaves only
// floor(0) (0 kg added, or none), and an assistance past the grid's top, which leaves none; mode nearest keeps L's own
// grid load in both cases.
function easierWithoutBodyweight(v, kind, load, mode) {
  const easier = easierIn(v, kind, load);
  if (easier !== null) return easier;
  if (mode === 'nearest') return loadAt(v, kind === 'assistance' ? ceilIndex(v, load) : floorIndex(v, load));
  return kind === 'added' ? loadAt(v, floorIndex(v, 0)) : null;
}

function nearestNotAboveIn(v, x, cap) {
  if (x >= cap) return loadAt(v, floorIndex(v, cap));
  const below = floorIndex(v, x);
  const lighter = loadAt(v, below);
  let heavier = loadAt(v, below + 1);
  if (heavier !== null && heavier > cap + TOLERANCE_C) heavier = null;
  if (heavier === null) return lighter;
  if (lighter === null) return heavier;
  return heavier - x < x - lighter - TOLERANCE_C ? heavier : lighter;
}

function nearestNotBelowIn(v, x, floor) {
  if (x <= floor) return loadAt(v, ceilIndex(v, floor));
  const above = ceilIndex(v, x);
  const heavier = loadAt(v, above);
  let lighter = loadAt(v, above - 1);
  if (lighter !== null && lighter < floor - TOLERANCE_C) lighter = null;
  if (lighter === null) return heavier;
  if (heavier === null) return lighter;
  return x - lighter < heavier - x - TOLERANCE_C ? lighter : heavier;
}

function gridView(g) {
  if (g === null || typeof g !== 'object') invalidGrid('it is not an object');
  if (g.kind === 'linear') {
    const { base, step } = g;
    const max = g.max ?? null;
    if (!Number.isInteger(base) || base < 0) invalidGrid(`a linear grid needs a whole-number base of 0 or more, not ${base}`);
    if (!Number.isInteger(step) || step < 1) invalidGrid(`a linear grid needs a whole-number step of 1 or more, not ${step}`);
    if (max !== null && (!Number.isInteger(max) || max < base)) {
      invalidGrid(`a linear grid's max must be null or a whole number not below its base (${base}), not ${max}`);
    }
    return { loads: null, base, step, count: max === null ? Infinity : Math.floor((max - base) / step) + 1 };
  }
  if (g.kind === 'list') {
    const { loads } = g;
    if (!Array.isArray(loads) || loads.length === 0) invalidGrid('a list grid needs at least one load');
    for (let i = 0; i < loads.length; i += 1) {
      if (!Number.isInteger(loads[i]) || loads[i] < 0) invalidGrid(`load ${i} of a list grid is ${loads[i]}, not a whole number of 0 or more`);
      if (i > 0 && loads[i] <= loads[i - 1]) invalidGrid(`a list grid's loads must rise; load ${i} (${loads[i]}) does not`);
    }
    return { loads, base: null, step: null, count: loads.length };
  }
  return invalidGrid(`its kind is ${JSON.stringify(g.kind)}, not "linear" or "list"`);
}

function invalidGrid(problem) {
  return fail('GRID_INVALID', `A load grid is malformed: ${problem}. Loads are whole hundredths of the unit (C).`);
}

function at(v, i) {
  return v.loads === null ? v.base + i * v.step : v.loads[i];
}

function loadAt(v, i) {
  return i >= 0 && i < v.count ? at(v, i) : null;
}

function floorIndex(v, x) {
  if (v.loads === null) {
    const k = Math.floor((x - v.base + TOLERANCE_C) / v.step);
    return k < 0 ? -1 : Math.min(k, v.count - 1);
  }
  let i = v.loads.length - 1;
  while (i >= 0 && v.loads[i] > x + TOLERANCE_C) i -= 1;
  return i;
}

function ceilIndex(v, x) {
  if (v.loads === null) return Math.min(Math.max(0, Math.ceil((x - v.base - TOLERANCE_C) / v.step)), v.count);
  let i = 0;
  while (i < v.loads.length && v.loads[i] < x - TOLERANCE_C) i += 1;
  return i;
}

function answerFor(answers, loadClass) {
  if (answers === null || answers === undefined) return null;
  if (!isPlainObject(answers)) fail('GRID_INVALID', 'The equipment answers (profile equipment.grids) must be an object keyed by load class.');
  if (!Object.hasOwn(answers, loadClass)) return null;
  const answer = answers[loadClass];
  if (answer === null || answer === undefined) return null;
  if (!isPlainObject(answer)) fail('GRID_INVALID', `The ${loadClass} equipment answer must be an object.`, { loadClass });
  return answer;
}

function gridFromAnswer(loadClass, unit, answer) {
  const where = `The ${loadClass} equipment answer`;
  const problem = (text) => fail('GRID_INVALID', `${where} ${text}`, { loadClass, unit });
  if (answer.unit !== unit) {
    if (!UNITS.has(answer.unit)) problem('needs a unit of kg or lb.');
    problem(`is in ${answer.unit}, but this exercise's loads are in ${unit}; an equipment answer sets the exercise's unit [STR J2].`);
  }
  const has = (field) => answer[field] !== null && answer[field] !== undefined;
  if (has('values')) {
    const mixed = LINEAR_ANSWER_FIELDS.filter(has);
    if (mixed.length > 0) problem(`gives values together with ${mixed.join(', ')}; give either the list of loads or a lowest load and a step.`);
    return withZero(loadClass, listGrid(unit, answer.values, where), where);
  }
  if (has('bar') && !BAR_CLASSES.has(loadClass)) problem('gives a bar weight, which only barbell and ez_bar answers have; use min.');
  if (has('smallestPlate') && !PLATES_PER_STEP.has(loadClass)) {
    problem('gives a smallest plate, which only barbell, ez_bar, plate_loaded and added_load answers have; use step.');
  }
  if (has('bar') && has('min')) problem('gives both bar and min; give one lowest load.');
  if (has('smallestPlate') && has('step')) problem('gives both smallestPlate and step; give one.');
  const base = has('bar') ? answer.bar : has('min') ? answer.min : ZERO_BASE_CLASSES.has(loadClass) ? 0 : null;
  if (base === null) {
    problem(BAR_CLASSES.has(loadClass)
      ? 'needs the bar weight (bar) and the smallest plate (smallestPlate), or min and step.'
      : `needs ${loadClass === 'machine' ? 'the lowest load (min) and the step (step)' : 'the list of loads (values), or min and step'}.`);
  }
  let step = null;
  if (has('step')) {
    step = answer.step;
  } else if (has('smallestPlate')) {
    if (typeof answer.smallestPlate !== 'number' || !(answer.smallestPlate > 0) || !Number.isFinite(answer.smallestPlate)) {
      problem(`gives a smallest plate of ${JSON.stringify(answer.smallestPlate)}; it must be a number above 0.`);
    }
    step = answer.smallestPlate * PLATES_PER_STEP.get(loadClass);
  } else {
    problem(PLATES_PER_STEP.has(loadClass) ? 'needs the smallest plate (smallestPlate) or the step (step).' : 'needs the step (step).');
  }
  return withZero(loadClass, linearGrid(unit, base, step, has('max') ? answer.max : null, where), where);
}

function gridFromDefault(loadClass, unit, byUnit) {
  const where = `The rules file's default ${loadClass} grid in ${unit} (${DEFAULT_GRIDS_KEY})`;
  const spec = isPlainObject(byUnit) && Object.hasOwn(byUnit, unit) ? byUnit[unit] : undefined;
  if (Array.isArray(spec)) return withZero(loadClass, listGrid(unit, spec, where), where);
  if (isPlainObject(spec)) return withZero(loadClass, linearGrid(unit, spec.min, spec.step, spec.max ?? null, where), where);
  return fail('GRID_INVALID', `${where} is missing or is neither a list of loads nor {min, step, max?}.`, { loadClass, unit });
}

function kitGrid(kit, unit, answers, defaults) {
  if (kit === BODYWEIGHT_KIT) return { kind: 'list', unit, loads: [0] };
  const heldClass = HELD_KIT_CLASS.get(kit);
  const fallback = () => gridFromDefault(heldClass, unit, defaults[heldClass]);
  const own = answerFor(answers, heldClass);
  // An answer in the other unit sets that unit for exercises of its own class [STR J2]; this unit lists the defaults.
  const inOtherUnit = own !== null && UNITS.has(own.unit) && own.unit !== unit;
  const held = own !== null && !inOtherUnit ? gridFromAnswer(heldClass, unit, own) : fallback();
  const loads = held.kind === 'list' ? held.loads : linearLoads(held, held.max ?? topOf(fallback(), heldClass, unit));
  return { kind: 'list', unit, loads: loads[0] === 0 ? [...loads] : [0, ...loads] };
}

function topOf(grid, heldClass, unit) {
  if (grid.kind === 'list') return grid.loads[grid.loads.length - 1];
  if (grid.max !== null) return grid.max;
  return fail('GRID_INVALID', `The rules file's default ${heldClass} grid in ${unit} (${DEFAULT_GRIDS_KEY}) has no highest `
    + `load, so the ${heldClass}s held as an added load cannot be listed; give it a max or a list of loads.`, { loadClass: heldClass, unit });
}

function linearLoads(grid, top) {
  const loads = [];
  for (let load = grid.base; load <= top; load += grid.step) loads.push(load);
  return loads;
}

function withZero(loadClass, grid, where) {
  if (!ALWAYS_ZERO_CLASSES.has(loadClass)) return grid;
  if (grid.kind === 'list') return grid.loads[0] === 0 ? grid : { ...grid, loads: [0, ...grid.loads] };
  if (grid.base !== 0) {
    fail('GRID_INVALID', `${where} starts at ${formatC(grid.base)} ${grid.unit}, but a ${loadClass} grid starts at 0 `
      + `(${ALWAYS_ZERO_CLASSES.get(loadClass)}) [STR J3]; its lowest load (min) must be 0.`, { loadClass, unit: grid.unit });
  }
  return grid;
}

function linearGrid(unit, base, step, max, where) {
  const baseC = cOf(base, 'lowest load', unit, where);
  const stepC = cOf(step, 'step', unit, where);
  if (stepC < 1) fail('GRID_INVALID', `${where} has a step of ${step} ${unit}; it must be above 0.`, { unit });
  if (max === null) return { kind: 'linear', unit, base: baseC, step: stepC, max: null };
  const maxC = cOf(max, 'highest load', unit, where);
  if (maxC < baseC) fail('GRID_INVALID', `${where} has a highest load (${max} ${unit}) below its lowest load (${base} ${unit}).`, { unit });
  return { kind: 'linear', unit, base: baseC, step: stepC, max: baseC + Math.floor((maxC - baseC) / stepC) * stepC };
}

function listGrid(unit, values, where) {
  if (!Array.isArray(values) || values.length === 0) fail('GRID_INVALID', `${where} needs at least one load in its list.`, { unit });
  const loads = [...new Set(values.map((value) => cOf(value, 'load', unit, where)))].sort((a, b) => a - b);
  return { kind: 'list', unit, loads };
}

function cOf(value, what, unit, where) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    fail('GRID_INVALID', `${where} has a ${what} of ${JSON.stringify(value)}; it must be a number of 0 ${unit} or more.`, { unit });
  }
  const hundredths = value * C_PER_UNIT;
  const c = Math.round(hundredths);
  if (Math.abs(hundredths - c) >= HUNDREDTHS_TOLERANCE) {
    fail('GRID_INVALID', `${where} has a ${what} of ${value} ${unit}, which is not a whole hundredth of a ${unit}.`, { unit });
  }
  return plusZero(c);
}

function loadKindOf(ctx) {
  if (ctx === null || typeof ctx !== 'object') throw new TypeError('the load context must be an object {type, bodyweightC?, grid}');
  return LOAD_KIND.get(ctx.type) ?? null;
}

function bodyweightOf(ctx) {
  const bodyweight = ctx.bodyweightC;
  if (bodyweight === null || bodyweight === undefined) return null;
  if (typeof bodyweight !== 'number' || !Number.isFinite(bodyweight) || bodyweight <= 0) {
    throw new RangeError(`bodyweightC must be a number of C above 0, or null when unknown, not ${bodyweight}`);
  }
  return bodyweight;
}

function checkedUnit(unit) {
  if (!UNITS.has(unit)) {
    fail('GRID_INVALID', `A load unit must be kg or lb, not ${JSON.stringify(unit) ?? String(unit)}.`, {
      unit: typeof unit === 'string' ? unit : null,
    });
  }
  return unit;
}

function checkedKit(kit) {
  if (kit === null || kit === undefined) return null;
  if (!KITS.has(kit)) {
    throw new RangeError(`gridFor: kit must be one of ${[...KITS].join(', ')}, or null, not ${JSON.stringify(kit) ?? String(kit)}`);
  }
  return kit;
}

function lbPerKg(R) {
  return R.get(LB_PER_KG_KEY);
}

function finite(value, name) {
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new RangeError(`${name} must be a finite number, not ${value}`);
  return value;
}

function wholeC(hundredths) {
  return plusZero(Math.round(hundredths));
}

function plusZero(value) {
  return value === 0 ? 0 : value;
}

function formatC(c) {
  const magnitude = Math.abs(c);
  const whole = Math.floor(magnitude / C_PER_UNIT);
  const hundredths = magnitude % C_PER_UNIT;
  const sign = c < 0 ? '-' : '';
  if (hundredths === 0) return `${sign}${whole}`;
  return `${sign}${whole}.${String(hundredths).padStart(2, '0').replace(/0$/, '')}`;
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
