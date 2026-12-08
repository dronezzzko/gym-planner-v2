// Shared harness for the build-plan end-to-end tests (docs/DESIGN.md 13.3): it drives the real CLI against the local
// fake Hevy API, and builds the request bodies a build must send from the design alone (7.4 body builder, 6c plan
// file, 8.5 warm-ups, 10.1 to 10.3 notes, progression 2.2 top of the range). The expected bodies are computed from the
// staged plan's prescription and the database entries; no engine module is imported, so the engine is never checked
// against itself. Run directly, this file tests its own oracle against the design's worked examples.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createFakeClock, startFakeHevy } from '../fake-hevy/server.mjs';
import { runCli } from '../helpers/run-cli.mjs';
import { makeTempState, REPO_ROOT } from '../helpers/temp-state.mjs';

export const readRepoJson = (relPath) => JSON.parse(readFileSync(path.join(REPO_ROOT, relPath), 'utf8'));

export const EXPECTED = readRepoJson('test/fixtures/engine/e2e-build-expected.json');
export const PROFILES = readRepoJson('test/fixtures/engine/e2e-build-profiles.json');
export const BUILD_START = '2026-11-26T09:00:00Z';
export const HOUR_MS = 3_600_000;

const NOTE = EXPECTED.exerciseNote;
const SUPPORTED_TYPES = new Set([
  'weight_reps', 'reps_only', 'bodyweight_weighted', 'bodyweight_assisted', 'duration', 'weight_duration',
  'short_distance_weight',
]);
const LOADED_TYPES = new Set(['weight_reps', 'bodyweight_weighted', 'bodyweight_assisted', 'weight_duration', 'short_distance_weight']);
const LEVELS = [0, 1, 2, 3];

class OracleUnsupported extends Error {}

function unsupported(what) {
  throw new OracleUnsupported(`the test oracle does not model ${what}; choose a profile without it`);
}

function fill(template, values) {
  return template.replace(/\{(\w+)\}/g, (_, name) => {
    if (!Object.hasOwn(values, name)) throw new Error(`oracle: no value for {${name}} in "${template}"`);
    return String(values[name]);
  });
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function mergePatch(target, patch) {
  for (const [key, value] of Object.entries(patch)) {
    target[key] = isPlainObject(value) && isPlainObject(target[key]) ? mergePatch(target[key], value) : structuredClone(value);
  }
  return target;
}

/** A complete profile/1: the fixture's base with a variant and an extra patch merged in. */
export function makeProfile(variant, patch = {}) {
  if (!Object.hasOwn(PROFILES.variants, variant)) throw new TypeError(`unknown profile variant ${variant}`);
  return mergePatch(mergePatch(structuredClone(PROFILES.base), PROFILES.variants[variant]), patch);
}

/** Note length as DESIGN 10.2 measures it: the UTF-16 length of the NFC text with LF line breaks. */
export function noteLength(text) {
  return text.normalize('NFC').length;
}

/** Hevy's `weight_kg` for a load in hundredths of the display unit (DESIGN 8.4, STR J6). */
export function cToKg(c, unit) {
  if (c === null) return null;
  if (unit === 'kg') return c / 100;
  if (unit === 'lb') return c / 100 / EXPECTED.lbPerKg.value;
  throw new TypeError(`unknown unit ${unit}`);
}

/**
 * Rest as 10.1 writes it: "2 min", "1 min 30 s", "45 s"; a superset member's 0 s says where the 0 s goes below level 2
 * ("0 s, go straight to the superset partner", review finding P5R-07).
 */
export function formatRest(sec, { superset = false, level = 0 } = {}) {
  if (superset && sec === 0 && level < 2) return NOTE.restSuperset;
  if (sec < 60) return fill(NOTE.restSeconds, { sec });
  const min = Math.floor(sec / 60);
  const rest = sec % 60;
  return rest === 0 ? fill(NOTE.restMinutes, { min }) : fill(NOTE.restMinutesSeconds, { min, sec: rest });
}

/** The DO line's effort phrase from the RIR target (10.1; level 2 uses the short form). */
export function effortPhrase(effort, short = false) {
  const { rirMin, rirMax } = effort;
  if (rirMin === 0) return NOTE.effortFailure;
  if (rirMin === 1 && rirMax === 1) return short ? NOTE.effortOneShort : NOTE.effortOne;
  const rir = rirMin === rirMax ? `${rirMin}` : `${rirMin}-${rirMax}`;
  return fill(short ? NOTE.effortRangeShort : NOTE.effortRange, { rir });
}

/**
 * The routine-level note of DESIGN 10.3. `warmup` is the session's described warm-up line (`warmupLine`), which the
 * note gives when the ramp sets are not written into the routine (`warmupSets` false). The range line follows the
 * warm-up line on every note (D-093).
 */
export function routineNoteText({ planName, noteVersion, fullBody, warmupSets, warmup }) {
  const n = EXPECTED.routineNote;
  if (!warmupSets && typeof warmup !== 'string') throw new TypeError('oracle: the routine note needs the session\'s warm-up line');
  return [
    fill(n.title, { planName, noteVersion }),
    warmupSets ? n.warmupSets : warmup,
    n.range,
    fullBody ? n.missedFullBody : n.missedSplit,
    n.pain,
    n.disclaimer,
  ].join('\n');
}

const ROUTINE_PHRASES = readRepoJson('data/notes/en.json').phrases;
const RULE_VALUES = readRepoJson('data/rules.json').parameters;
const RAMP = RULE_VALUES['warmup.ramp'].value.default;
const WARMUP_MINUTES = RULE_VALUES['time.generalWarmupSec'].value / 60;
const LOAD_UP_STEPS = RULE_VALUES['progression.loadUpSteps'].value;
const LINEAR_RULES = RULE_VALUES['progression.linear'].value;
const DOWN_RULES = { belowToReduce: RULE_VALUES['progression.belowToReduce'].value, loadDownBp: RULE_VALUES['progression.loadDownBp'].value };
const SHORT_CAP_MIN = 30;
const UPPER_SIDES = new Set(['push', 'pull']);
const LOWER_SIDES = new Set(['knee', 'hip']);
const RAMP_TYPES = new Set(['weight_reps', 'bodyweight_weighted']);

/**
 * The warm-up line of a session's routine note when its ramp sets are described, not written (DESIGN 8.5, 10.3; D-062,
 * D-074; Stage 6 P1L-01, P1F-04, P4L-01): the ramp sets go before the first loaded compound of each region (upper: a
 * push or pull side pattern; lower: a knee or hip side pattern; loaded: a `weight_reps` or `bodyweight_weighted`
 * entry, so an unloaded compound before it takes none), read over the session's slots in their Hevy order, each named
 * by its Hevy title, in that order; 2 ramp sets (`warmup.ramp.default`'s length), or 1 at a session cap of 30 minutes or
 * less; a session with no loaded compound gets the easy warm-up alone. The easy minutes are `time.generalWarmupSec`
 * in minutes (D-097), read from data/rules.json; this oracle covers the shipped value only (5 minutes, not 0).
 * @param {object} session the plan session
 * @param {object} plan the plan (its profile gives the cap)
 * @param {object} ctx `oracleContext`
 */
export function warmupLine(session, plan, ctx) {
  const patterns = new Map(ctx.taxonomy.patterns.map((p) => [p.id, p]));
  const done = new Set();
  const names = [];
  for (const slot of session.slots) {
    const entry = ctx.entries.get(slot.entryId);
    const pattern = patterns.get(entry?.movementPattern);
    if (pattern?.kind !== 'compound') continue;
    const region = UPPER_SIDES.has(pattern.side) ? 'upper' : LOWER_SIDES.has(pattern.side) ? 'lower' : null;
    if (region === null || done.has(region) || !RAMP_TYPES.has(entry.hevy.type)) continue;
    done.add(region);
    names.push(resolvedTemplate(entry, ctx)?.title ?? entry.hevy.title);
  }
  if (!Number.isInteger(WARMUP_MINUTES) || WARMUP_MINUTES < 1) unsupported(`a general warm-up of ${WARMUP_MINUTES} minutes`);
  if (names.length === 0) return fill(ROUTINE_PHRASES['routine.warmupEasy'], { minutes: WARMUP_MINUTES });
  const override = plan.profile.acceptedDecisions.find((d) => d.code === 'CAP_OVERRIDE' && Number.isFinite(d.value));
  const cap = override ? override.value : plan.profile.sessionCapMin;
  const sets = cap <= SHORT_CAP_MIN ? Math.min(1, RAMP.length) : RAMP.length;
  if (sets !== 1 && sets !== 2) unsupported(`a described warm-up of ${sets} ramp sets`);
  const lifts = names.length === 1 ? names[0] : fill(ROUTINE_PHRASES['routine.warmupLifts'], { first: names[0], second: names[1] });
  return fill(ROUTINE_PHRASES[sets === 1 ? 'routine.warmupOne' : 'routine.warmup'], { lifts, minutes: WARMUP_MINUTES });
}

function gridValues(grid) {
  if (grid.kind === 'list') return [...grid.loads].sort((a, b) => a - b);
  return null;
}

/** The next grid load strictly above `loadC` (progression 2.2 `up(L, 1)`), or null past the top. */
export function gridAbove(grid, loadC) {
  const list = gridValues(grid);
  if (list !== null) return list.find((v) => v > loadC) ?? null;
  const next = loadC < grid.base ? grid.base : grid.base + (Math.floor((loadC - grid.base) / grid.step) + 1) * grid.step;
  return grid.max !== null && grid.max !== undefined && next > grid.max ? null : next;
}

/** The next grid load strictly below `loadC` (progression 2.2 `below(L)`), or null at or below the lowest. */
export function gridBelow(grid, loadC) {
  const list = gridValues(grid);
  if (list !== null) return [...list].reverse().find((v) => v < loadC) ?? null;
  if (loadC <= grid.base) return null;
  const at = grid.base + Math.ceil((loadC - grid.base) / grid.step - 1e-9) * grid.step;
  const below = at < loadC ? at : at - grid.step;
  return grid.max !== null && grid.max !== undefined ? Math.min(below, grid.max) : below;
}

/** The largest grid load at or below `x` (8.5 `floorG`), or null below the lowest. */
export function gridFloor(grid, x) {
  const list = gridValues(grid);
  if (list !== null) return [...list].reverse().find((v) => v <= x + 1e-9) ?? null;
  if (x < grid.base - 1e-9) return null;
  const value = grid.base + Math.floor((x - grid.base) / grid.step + 1e-9) * grid.step;
  return grid.max !== null && grid.max !== undefined ? Math.min(value, grid.max) : value;
}

function gridMin(grid) {
  const list = gridValues(grid);
  return list !== null ? list[0] : grid.base;
}

/**
 * The top of a double track's shown range (progression 2.2 and 2.10; DESIGN 8.1 change 134): an empty load shows
 * `hi`, a `reps_only` track `[lo, cap]`, a load without a harder grid load the cap, else max(hi, need) capped, with
 * `need` read on effective loads: the load itself, or for a `bodyweight_assisted` track the body weight less the
 * assistance, whose harder load is one grid step less assistance (D-015); with the body weight unknown, `hi`.
 */
export function topOfRange({ lo, hi, rirMin, loadC, grid, cap, type = 'weight_reps', bodyweightC = null }) {
  if (type === 'reps_only') return cap;
  if (loadC === null) return hi;
  if (type !== 'weight_reps' && type !== 'bodyweight_assisted') unsupported(`the top of the range of a ${type} track with a load`);
  const assisted = type === 'bodyweight_assisted';
  const harder = assisted ? gridBelow(grid, loadC) : gridAbove(grid, loadC);
  if (harder === null) return cap;
  if (assisted && bodyweightC === null) return hi;
  const effective = (c) => (assisted ? bodyweightC - c : c);
  const need = Math.ceil((effective(harder) * (30 + lo + rirMin) - effective(loadC) * (30 + rirMin)) / effective(loadC));
  return need > cap ? cap : Math.max(hi, need);
}

/** The database, taxonomy and rules values the oracle reads (data files, never engine code). */
export function designData() {
  const manifest = readRepoJson('data/exercises/manifest.json');
  const entries = new Map();
  for (const slice of manifest.slices) {
    for (const entry of readRepoJson(`data/exercises/${slice}.json`).entries) entries.set(entry.id, entry);
  }
  return { entries, taxonomy: readRepoJson('data/taxonomy.json') };
}

/** [TAX T5] inventory: always and household items, the standard and confirmed items at a commercial gym or the listed ones, closed under `implies`, less the excluded ones. */
export function inventoryOf(profile, taxonomy) {
  const items = new Map(taxonomy.items.map((item) => [item.id, item]));
  const eq = profile.equipment;
  const start = taxonomy.items.filter((i) => i.status === 'always' || i.status === 'household').map((i) => i.id);
  if (eq.location === 'commercial_gym') start.push(...taxonomy.items.filter((i) => i.status === 'standard').map((i) => i.id), ...eq.confirmed);
  else start.push(...eq.items);
  const inventory = new Set();
  const queue = [...start];
  while (queue.length > 0) {
    const id = queue.pop();
    if (!items.has(id)) throw new TypeError(`unknown taxonomy item ${id}`);
    if (inventory.has(id)) continue;
    inventory.add(id);
    queue.push(...items.get(id).implies);
  }
  for (const id of eq.exclude) inventory.delete(id);
  return inventory;
}

/**
 * The oracle's view of one build: the database, the user's inventory and, in Hevy mode, the account's catalog
 * (`catalog` null in local-only mode, where resolved entries are `available_unverified`, TAX T4).
 * @param {{profile: object, catalog: object[] | null, design?: ReturnType<typeof designData>}} x
 */
export function oracleContext({ profile, catalog, design = designData() }) {
  if (profile.injuries.length > 0) unsupported('injury cautions and filters');
  return { ...design, profile, catalog, inventory: inventoryOf(profile, design.taxonomy) };
}

/** The template an entry resolves to in the account (by id, then by exact title), or null when it is unavailable. */
export function resolvedTemplate(entry, ctx) {
  if (entry.status !== 'active' || entry.hevy?.status !== 'resolved') return null;
  if (ctx.catalog === null) return { id: entry.hevy.templateId, title: entry.hevy.title };
  const byId = ctx.catalog.find((t) => t.id === entry.hevy.templateId);
  if (byId) return { id: byId.id, title: byId.title };
  const byTitle = ctx.catalog.filter((t) => t.title === entry.hevy.title);
  return byTitle.length === 1 ? { id: byTitle[0].id, title: byTitle[0].title } : null;
}

/** [GEN 2.2] pool tests 1 to 8 for a profile without injuries. */
export function inPool(entry, ctx) {
  const p = ctx.profile;
  if (!SUPPORTED_TYPES.has(entry.hevy?.type)) return false;
  if (resolvedTemplate(entry, ctx) === null) return false;
  if (p.preferences.mustExclude.includes(entry.id) || p.overrides.ban.includes(entry.id)) return false;
  if (!entry.equipment.requires.every((clause) => clause.some((item) => ctx.inventory.has(item)))) return false;
  const healthLimited = p.health.flag === true || p.conservative.reasons.includes('minor');
  if (healthLimited && (entry.skill === 'high' || entry.fatigue === 'high')) return false;
  if (p.experience.confirmed === 'beginner' && entry.skill === 'high' && !p.preferences.mustInclude.includes(entry.id)) return false;
  return true;
}

/** 6a "Swap reasons": a shared primary muscle and no joint region above the entry's. */
export function noHarsher(target, entry) {
  if (!target.muscles.primary.some((m) => entry.muscles.primary.includes(m))) return false;
  const regions = new Set([...Object.keys(entry.joints), ...Object.keys(target.joints)]);
  return [...regions].every((r) => (target.joints[r] ?? 0) <= (entry.joints[r] ?? 0));
}

/**
 * The SWAP line of 10.1 for one slot of one session, by D-088 (BRIEF §8 "SWAP: <option 1> / <joint-friendly option
 * 2>"): available = in the pool, not already in the session and never a swap the entry lists only as harder (D-071).
 * Option 2, the only swap for pain, is no harsher than the entry: the first such joint_friendlier swap, else the first
 * such swap, else the slot's first such alternative. Option 1, for a busy or missing station, is any other available
 * swap: the first same_stimulus_other_equipment one, else the first, else the slot's first other alternative. The line
 * reads "A / B" when option 1 is no harsher too, "A / gentler: B" when it is not, "A / none gentler; ..." without an
 * option 2, "B" without an option 1, and the none line only when nothing is available.
 */
export function swapLine(slot, session, ctx) {
  const entry = ctx.entries.get(slot.entryId);
  const inSession = new Set(session.slots.map((s) => s.entryId));
  const harderOnly = new Set(entry.swaps.filter((s) => s.reasons.length > 0 && s.reasons.every((r) => r === 'harder')).map((s) => s.entryId));
  const available = (id) => {
    const target = ctx.entries.get(id);
    return target !== undefined && id !== entry.id && !inSession.has(id) && !harderOnly.has(id) && inPool(target, ctx);
  };
  const gentle = (id) => available(id) && noHarsher(ctx.entries.get(id), entry);
  const swaps = entry.swaps.filter((s) => available(s.entryId));
  const gentleSwaps = swaps.filter((s) => gentle(s.entryId));
  const alternatives = slot.alternatives ?? [];
  const second = (gentleSwaps.find((s) => s.reasons.includes('joint_friendlier')) ?? gentleSwaps[0])?.entryId ?? alternatives.find(gentle) ?? null;
  const others = swaps.filter((s) => s.entryId !== second);
  const first = (others.find((s) => s.reasons.includes('same_stimulus_other_equipment')) ?? others[0])?.entryId
    ?? alternatives.find((id) => available(id) && id !== second) ?? null;
  const title = (id) => resolvedTemplate(ctx.entries.get(id), ctx).title;
  if (first === null && second === null) return NOTE.swapNone;
  if (first === null) return fill(NOTE.swap, { names: title(second) });
  const firstGentle = noHarsher(ctx.entries.get(first), entry);
  if (second === null) return fill(NOTE.swap, { names: firstGentle ? title(first) : `${title(first)} / ${NOTE.swapNoneGentler}` });
  return fill(NOTE.swap, { names: `${title(first)} / ${firstGentle ? title(second) : fill(NOTE.swapGentler, { name: title(second) })}` });
}

function perDumbbell(entry) {
  return entry.implements === 2 && entry.equipment.class === 'dumbbell' ? NOTE.perDumbbell : '';
}

function stepText(stepC, unit, entry) {
  return `${stepC / 100} ${unit}${perDumbbell(entry)}`;
}

/** A step stated as the range of its sizes (10.1: "add 2-4 kg" on an uneven list). */
function stepRangeText({ min, max }, unit, entry) {
  return min === max ? stepText(min, unit, entry) : `${min / 100}-${max / 100} ${unit}${perDumbbell(entry)}`;
}

/** The grid loads a step up moves over ([PRO 2.2, 4.8]): a linear track's own `linearSteps`, else `progression.loadUpSteps`. */
function stepsUp(track) {
  if (track.method !== 'linear') return LOAD_UP_STEPS;
  if (!Number.isInteger(track.linearSteps)) unsupported('a linear track without linearSteps');
  return track.linearSteps;
}

/**
 * The step a PROGRESS line names while the load is empty (10.1; R-08-012, R-08-013; [PRO 4.8] `next.step`): there is
 * no next load, but the grid tells what a step up adds from any grid load, over as many grid loads as a step with a
 * load (`stepsUp`; the whole grid when it holds fewer), `{min, max}` in C: one size on an evenly spaced grid, the
 * smallest and largest on an uneven list. Null without a grid, the one case where nothing tells the step. The same
 * size either way, more load or less assistance.
 */
export function emptyLoadStep(grid, steps) {
  if (grid === null || grid === undefined) return null;
  const list = gridValues(grid);
  if (list === null) {
    const count = grid.max === null || grid.max === undefined ? Infinity : Math.floor((grid.max - grid.base) / grid.step) + 1;
    const span = Math.min(steps, count - 1);
    if (span < 1) unsupported('an empty load on a grid of one load');
    return { min: span * grid.step, max: span * grid.step };
  }
  const loads = [...new Set(list)];
  const span = Math.min(steps, loads.length - 1);
  if (span < 1) unsupported('an empty load on a grid of one load');
  const sizes = loads.slice(span).map((v, i) => v - loads[i]);
  return { min: Math.min(...sizes), max: Math.max(...sizes) };
}

/** The body weight a bodyweight track's effective load reads, in C of the track's unit (the profile's, 6c). */
function bodyweightOf(plan, track) {
  const kg = plan.profile.bodyweight?.kg;
  if (!Number.isFinite(kg)) return null;
  if (track.unit !== 'kg') unsupported(`a ${track.unit} body weight`);
  return Math.round(kg * 100);
}

function repsText([lo, hi]) {
  return lo === hi ? `${lo}` : `${lo}-${hi}`;
}

/**
 * The week-one note instruction of STR K3 for a slot: `find_working_weight` whenever the weight is empty, `calibrate`
 * when confidence is below high; at high confidence the strength module's fit and flags decide, so the draft's
 * recorded kind is taken there (`draftKind`).
 */
function instructionFor(track, entry, draftKind) {
  if (track.method === 'duration' || entry.hevy.type === 'reps_only') return { kind: draftKind ?? null };
  if (track.rx.load === null) return { kind: 'find_working_weight' };
  if (track.confidence !== 'high') return { kind: 'calibrate' };
  return { kind: draftKind ?? null };
}

function doLine(slot, track, entry, level, instruction) {
  const side = entry.unilateral ? NOTE.perSide : '';
  const rest = formatRest(slot.restSeconds, { superset: slot.supersetGroup !== null, level });
  const [lo, hi] = track.base.repRange ?? [null, null];
  let extra = '';
  if (slot.extraRir > 0 && (track.method === 'duration' || track.method === 'carry')) unsupported('the injury reserve phrase');
  if (instruction.kind === 'find_working_weight' && LOADED_TYPES.has(entry.hevy.type) && track.method !== 'duration') {
    const values = { mid: Math.floor((lo + hi) / 2), rir: Math.max(1, track.rx.effort.rirMax) };
    extra = fill(level >= 2 ? NOTE.extraFindWeightShort : NOTE.extraFindWeight, values);
  }
  if (track.method === 'duration') return fill(NOTE.doSeconds, { sets: track.rx.sets, seconds: track.rx.durationSec, perSide: side, rest, extra });
  if (track.method === 'top_backoff' || track.method === 'carry') unsupported(`the ${track.method} DO line`);
  return fill(NOTE.do, {
    sets: track.rx.sets,
    reps: repsText(track.rx.repRange),
    perSide: side,
    effort: effortPhrase(track.rx.effort, level >= 2),
    rest,
    extra,
  });
}

function howLine(slot, entry, level) {
  if (slot.cautionIds.length > 0) unsupported('HOW cautions');
  const cues = level >= 1 ? entry.note.cues.slice(0, 2) : entry.note.cues;
  return fill(NOTE.how, { setup: entry.note.setup, cues: cues.join('. ') });
}

/**
 * The load step a PROGRESS line names (10.1): one grid step the harder way, added load or less assistance (D-015);
 * null at the hardest load. A calibration names that step both ways.
 */
function harderStep(track, entry, load) {
  const assisted = entry.hevy.type === 'bodyweight_assisted';
  const harder = assisted ? gridBelow(track.grid, load) : gridAbove(track.grid, load);
  return harder === null ? null : Math.abs(harder - load);
}

/**
 * The step-back clause a line carries in a local-only plan (DESIGN 5.2 "Local-only mode"; docs/skills/local-only.md):
 * recalculate-plan never sees such a plan's sets, so it never takes the load back itself ([PRO 2.8]'s `LINEAR_RESET`
 * on a linear track, final coach finding P7-S7-01; [PRO 2.7]'s down rule on a double track, P7-S7-04), and the line
 * says when the lifter takes it: under the reps `rule.times` sessions in a row ("once", "twice in a row", "3 times in a
 * row"; from level 2 without "in a row") -> the load back to `rule.bp` of itself, at least one step. The drop is a
 * whole percent ("drop about 10%", from level 2 "drop 10%"); an added load counts the body weight it rides on ("...,
 * counting body weight"); assisted work takes more assistance ("use more assistance, about 10% easier"); a share that
 * rounds to no whole percent is the one step ("drop one weight step", "use one step more assistance"); with the load
 * in force at the easiest load of its grid there is none to drop to, so the lifter asks for an easier exercise
 * (`change.easier`). Only a loaded type has a load to take back (null otherwise); a grid of one load never gets here,
 * since its line is at its ceiling.
 * @param {{times: number, bp: number, keys: [string, string]}} rule the count and the share from data/rules.json
 *   (`progression.linear`'s `failsToReset` and `resetBp`, or `progression.belowToReduce` and
 *   `progression.loadDownBp`), `keys` their names for the oracle's own errors
 * @returns {{count: string, reset: string, easiest: boolean} | null}
 */
function stepBack(track, entry, short, rule) {
  if (!LOADED_TYPES.has(entry.hevy.type)) return null;
  const { times, bp, keys } = rule;
  if (!Number.isInteger(times) || times < 1) throw new TypeError(`oracle: ${keys[0]} ${times} is not a whole number of sessions`);
  if (!Number.isInteger(bp) || bp < 0 || bp > 10000) throw new TypeError(`oracle: ${keys[1]} ${bp} is not a share in basis points`);
  let count;
  if (times === 1) count = NOTE.countOnce;
  else if (times === 2) count = short ? NOTE.countTwiceShort : NOTE.countTwice;
  else count = fill(short ? NOTE.countTimesShort : NOTE.countTimes, { n: times });
  const assisted = entry.hevy.type === 'bodyweight_assisted';
  const load = track.rx.load;
  const easiest = load !== null && track.grid !== null && track.grid !== undefined
    && (assisted ? gridAbove(track.grid, load) : gridBelow(track.grid, load)) === null;
  const pct = Math.round((10000 - bp) / 100);
  let reset;
  if (easiest) reset = short ? NOTE.changeEasierShort : NOTE.changeEasier;
  else if (pct === 0) reset = assisted ? NOTE.resetStepAssistance : NOTE.resetStep;
  else if (assisted) reset = fill(short ? NOTE.resetMoreAssistanceShort : NOTE.resetMoreAssistance, { pct });
  else if (entry.hevy.type === 'bodyweight_weighted') reset = fill(short ? NOTE.resetDropCountingShort : NOTE.resetDropCounting, { pct });
  else reset = fill(short ? NOTE.resetDropShort : NOTE.resetDrop, { pct });
  return { count, reset, easiest };
}

/**
 * The forms of a local-only double line (DESIGN 10.2; final coach finding P7-S7-04), in the order a level tries them:
 * `full`, with the step-back clause and its widening; `down`, the clause without the widening; `plain`, the connected
 * line. Levels 0 and 1 take the full form; from level 2 each level tries all three before the next level
 * (`sessionNotes`).
 */
const DOUBLE_FITS = ['full', 'down', 'plain'];

function fitsAt(level) {
  return level >= 2 ? DOUBLE_FITS : DOUBLE_FITS.slice(0, 1);
}

/**
 * The PROGRESS line of 10.1. `localOnly`: the plan is saved locally only (DESIGN 5.2 "Local-only mode"), where a line
 * with a load to take back says when to step back (`stepBack`): a linear line by `linear`, the rules'
 * `progression.linear` (P7-S7-01), and a double line below its ceiling by `down`, the rules'
 * `progression.belowToReduce` and `progression.loadDownBp` (P7-S7-04), which also says, while the top of its range is
 * below the entry's `repsCap`, to work up to that cap at the lighter weight before the next step (short form from
 * level 2); at the easiest load of the grid, or with the top at the cap, the double line gives the drop alone. `fit`
 * is a double line's form (`DOUBLE_FITS`). Both rule sets default to data/rules.json as shipped.
 */
function progressLine(track, entry, level, instruction, { localOnly = false, linear = LINEAR_RULES, down = DOWN_RULES, fit = 'full' } = {}) {
  const load = track.rx.load;
  const short = level >= 2;
  const assisted = entry.hevy.type === 'bodyweight_assisted';
  if (track.method === 'duration') {
    if (instruction.kind === 'calibrate') return fill(short ? NOTE.progressCalibrateHoldShort : NOTE.progressCalibrateHold, { step: NOTE.holdStepSec });
    if (entry.durationCapSec !== null && track.rx.durationSec >= entry.durationCapSec) unsupported('a hold at its cap');
    return fill(NOTE.progressSeconds, { seconds: track.rx.durationSec });
  }
  if (instruction.kind === 'calibrate' && entry.hevy.type === 'reps_only') {
    const [lo, hi] = track.base.repRange;
    return fill(short ? NOTE.progressCalibrateNoStepShort : NOTE.progressCalibrateNoStep, { hi, lo });
  }
  if (instruction.kind === 'calibrate') {
    const step = harderStep(track, entry, load);
    if (step === null) unsupported('a calibration line at the hardest load');
    if ((assisted ? gridAbove(track.grid, load) : gridBelow(track.grid, load)) === null) unsupported('a calibration line at the easiest load');
    const text = stepText(step, track.unit, entry);
    const [up, down] = assisted
      ? [short ? NOTE.changeLessShort : NOTE.changeLess, short ? NOTE.changeMoreShort : NOTE.changeMore]
      : [short ? NOTE.changeAddShort : NOTE.changeAdd, short ? NOTE.changeDropShort : NOTE.changeDrop];
    const [lo, hi] = track.base.repRange;
    return fill(short ? NOTE.progressCalibrateShort : NOTE.progressCalibrate, { hi, lo, up: fill(up, { step: text }), down: fill(down, { step: text }) });
  }
  const step = load === null ? null : harderStep(track, entry, load);
  const emptyStep = load === null && entry.hevy.type !== 'reps_only' ? emptyLoadStep(track.grid, stepsUp(track)) : null;
  let change;
  if (entry.hevy.type === 'reps_only') change = short ? NOTE.changeCeilingShort : NOTE.changeCeiling;
  else if (emptyStep !== null) change = fill(assisted ? NOTE.changeLess : NOTE.changeAdd, { step: stepRangeText(emptyStep, track.unit, entry) });
  else if (load === null) change = assisted ? NOTE.changeLessSmallest : NOTE.changeSmallest;
  else if (step === null && assisted) change = short ? NOTE.changeLeastAssistanceShort : NOTE.changeLeastAssistance;
  else if (step === null) change = short ? NOTE.changeHeaviestShort : NOTE.changeHeaviest;
  else change = fill(assisted ? NOTE.changeLess : NOTE.changeAdd, { step: stepText(step, track.unit, entry) });
  const atCeiling = entry.hevy.type === 'reps_only' || (load !== null && step === null);
  if (track.method === 'linear') {
    if (atCeiling) unsupported('a linear track without a heavier load');
    const reps = track.rx.repRange[0];
    const back = localOnly ? stepBack(track, entry, short, { times: linear.failsToReset, bp: linear.resetBp, keys: ['progression.linear.failsToReset', 'progression.linear.resetBp'] }) : null;
    if (back === null) return fill(NOTE.progressLinear, { reps, change });
    return fill(short ? NOTE.progressLinearLocalShort : NOTE.progressLinearLocal, { reps, change, count: back.count, reset: back.reset });
  }
  if (track.method !== 'double') unsupported(`the ${track.method} PROGRESS line`);
  const [lo, top] = track.rx.repRange;
  if (atCeiling) return fill(NOTE.progressAtTop, { top, change });
  const back = localOnly && fit !== 'plain' ? stepBack(track, entry, short, { times: down.belowToReduce, bp: down.loadDownBp, keys: ['progression.belowToReduce', 'progression.loadDownBp'] }) : null;
  if (back === null) return fill(NOTE.progressDouble, { top, change, lo });
  const values = { top, change, lo, count: back.count, reset: back.reset };
  const cap = Number.isInteger(entry.repsCap) && entry.repsCap > top ? entry.repsCap : null;
  if (fit === 'down' || cap === null || back.easiest) return fill(NOTE.progressDoubleLocalDown, values);
  return fill(short ? NOTE.progressDoubleLocalShort : NOTE.progressDoubleLocal, { ...values, cap });
}

/**
 * Every managed note of one session as 10.1 and 10.2 render it at a build: the lowest compaction level at which the
 * note fits the budget, and the STOP line on the first generated note that fits with it (else outside the budget on
 * the first generated note, at level 3). From level 2 a level tries each form of a local-only double line in turn
 * (`fitsAt`) before the next level; a note that fits nowhere takes the full form at level 3. `asHeld` names the notes
 * whose merge passes `notes.hardCapChars` on a rebuild (10.2): each is sent as Hevy holds it and takes the STOP line
 * only when it already carries our intact copy (`hasStop`).
 * `localOnly` renders the notes of a plan saved locally only (DESIGN 5.2 "Local-only mode"), by default when the plan's
 * `hevy.mode` is `local-only`; the first Hevy save of such a plan renders the connected notes (false).
 * @param {Record<string, {text: string, hasStop: boolean}>} [asHeld] slot key to Hevy's current note
 * @param {boolean} [localOnly]
 * @returns {Map<string, string>} slot key to note text
 */
export function sessionNotes(plan, session, ctx, draftLoads = [], asHeld = {}, localOnly = plan.hevy?.mode === 'local-only') {
  const budget = EXPECTED.noteBudgetChars.value;
  const draftKind = new Map(draftLoads.map((l) => [l.slot, l.instruction?.kind ?? null]));
  const managed = session.slots.filter((s) => s.managed);
  const render = new Map();
  for (const slot of managed) {
    if (slot.noteMode !== 'generated') unsupported('a user-mode note at a build');
    const track = plan.prescription.tracks[slot.trackId];
    const entry = ctx.entries.get(slot.entryId);
    const instruction = instructionFor(track, entry, draftKind.get(slot.key));
    const swap = swapLine(slot, session, ctx);
    render.set(slot.key, (level, fit = 'full') => [doLine(slot, track, entry, level, instruction), howLine(slot, entry, level), progressLine(track, entry, level, instruction, { localOnly, fit }), swap]);
  }
  const fitting = (key, withStop, levels = LEVELS) => {
    for (const level of levels) {
      for (const fit of fitsAt(level)) {
        const lines = [...render.get(key)(level, fit), ...(withStop ? [NOTE.stop] : [])];
        if (noteLength(lines.join('\n')) <= budget) return lines.join('\n');
      }
    }
    return null;
  };
  const held = (key) => Object.hasOwn(asHeld, key);
  const stopKey = managed.find((s) => (held(s.key) ? asHeld[s.key].hasStop : fitting(s.key, true) !== null))?.key ?? null;
  const notes = new Map();
  for (const slot of managed) {
    if (held(slot.key)) notes.set(slot.key, asHeld[slot.key].text);
    else if (slot.key === stopKey) notes.set(slot.key, fitting(slot.key, true));
    else if (stopKey === null && slot === managed[0]) notes.set(slot.key, [fitting(slot.key, false, [3]) ?? render.get(slot.key)(3).join('\n'), NOTE.stop].join('\n'));
    else notes.set(slot.key, fitting(slot.key, false) ?? render.get(slot.key)(3).join('\n'));
  }
  return notes;
}

function setRow(type, weightKg, range, durationSec = null) {
  const row = { type, weight_kg: weightKg, reps: null, distance_meters: null, duration_seconds: durationSec, custom_metric: null };
  if (range !== null) row.rep_range = { start: range[0], end: range[1] };
  return row;
}

/** The set rows of one slot (7.4, 8.5, GEN 2.7): ramp sets typed `warmup` with `{n, n}`, then the working sets. */
export function expectedSets(slot, track, entry, profile) {
  const load = track.rx.load;
  const factor = profile.equipment.dumbbellConvention === 'pair_total' && entry.implements === 2 ? 2 : 1;
  const kg = (c) => (c === null ? null : cToKg(c * factor, track.unit));
  const rows = [];
  let last;
  for (const ramp of slot.warmups) {
    let rampLoad = null;
    if (load !== null) {
      rampLoad = Math.min(gridFloor(track.grid, (load * ramp.loadPct) / 100) ?? gridMin(track.grid), load);
      if (rampLoad === load || rampLoad === last) continue;
      last = rampLoad;
    }
    rows.push(setRow('warmup', kg(rampLoad), [ramp.reps, ramp.reps]));
  }
  if (track.method === 'duration') {
    for (let i = 0; i < track.rx.sets; i += 1) rows.push(setRow('normal', kg(load), null, track.rx.durationSec));
    return rows;
  }
  if (track.method !== 'double' && track.method !== 'linear') unsupported(`${track.method} set rows`);
  for (let i = 0; i < track.rx.sets; i += 1) rows.push(setRow('normal', kg(load), track.rx.repRange));
  return rows;
}

/**
 * The routine body DESIGN 7.4 sends for one session of a build, from the plan file (6c).
 * @param {object} plan the staged or committed plan/1
 * @param {string} sessionKey
 * @param {object} ctx `oracleContext`
 * @param {{folderId: number | null, draftLoads?: object[], asHeld?: Record<string, {text: string, hasStop: boolean}>, localOnly?: boolean}} x
 *   `localOnly` as `sessionNotes` takes it (default: the plan's `hevy.mode` is `local-only`)
 */
export function expectedRoutineBody(plan, sessionKey, ctx, { folderId, draftLoads = [], asHeld = {}, localOnly = plan.hevy?.mode === 'local-only' }) {
  const session = plan.prescription.sessions.find((s) => s.key === sessionKey);
  const notes = sessionNotes(plan, session, ctx, draftLoads, asHeld, localOnly);
  const groups = new Map();
  const fullBody = plan.prescription.sessions.filter((s) => s.status === 'active').every((s) => s.kind === 'FB');
  const routineNote = [
    routineNoteText({ planName: plan.name, noteVersion: plan.header.noteVersion, fullBody, warmupSets: plan.profile.warmupSets, warmup: plan.profile.warmupSets ? undefined : warmupLine(session, plan, ctx) }),
    ...session.userRoutineLines,
  ].join('\n');
  return {
    routine: {
      title: session.title,
      folder_id: folderId,
      notes: routineNote,
      exercises: session.slots.filter((s) => s.managed).map((slot) => {
        const entry = ctx.entries.get(slot.entryId);
        const track = plan.prescription.tracks[slot.trackId];
        if (slot.supersetGroup !== null && !groups.has(slot.supersetGroup)) groups.set(slot.supersetGroup, groups.size);
        return {
          exercise_template_id: resolvedTemplate(entry, ctx).id,
          superset_id: slot.supersetGroup === null ? null : groups.get(slot.supersetGroup),
          rest_seconds: slot.restSeconds,
          notes: notes.get(slot.key),
          sets: expectedSets(slot, track, entry, plan.profile),
        };
      }),
    },
  };
}

/** `buildFolderBody` (7.4). */
export function expectedFolderBody(title) {
  return { routine_folder: { title } };
}

/**
 * The independent checks of the stored prescription that the expected bodies rely on (progression 2.2 and 2.3,
 * GEN 2.7 and 2.10): each double track's shown range is [lo, top(load)], every rest is on Hevy's picker grid, superset
 * members are adjacent with the first at 0 s, and the slot's template is the one its entry resolves to.
 * @returns {string[]} the problems found
 */
export function prescriptionProblems(plan, ctx) {
  const problems = [];
  const restGrid = (s) => s === 0 || (s >= 5 && s <= 120 && s % 5 === 0) || (s >= 135 && s <= 300 && s % 15 === 0);
  for (const [trackId, track] of Object.entries(plan.prescription.tracks)) {
    const entry = ctx.entries.get(track.entryId);
    if (track.method === 'double') {
      const [lo, hi] = track.base.repRange;
      const bodyweightC = entry.hevy.type === 'bodyweight_assisted' && track.rx.load !== null ? bodyweightOf(plan, track) : null;
      const top = topOfRange({ lo, hi, rirMin: track.rx.effort.rirMin, loadC: track.rx.load, grid: track.grid, cap: entry.repsCap, type: entry.hevy.type, bodyweightC });
      if (track.rx.repRange[0] !== lo || track.rx.repRange[1] !== top) {
        problems.push(`${trackId}: shown range ${track.rx.repRange.join('-')}, the design gives ${lo}-${top}`);
      }
    }
    if (track.method === 'linear' && track.rx.repRange[0] !== track.rx.repRange[1]) problems.push(`${trackId}: a linear range must be [R, R]`);
    if (track.rx.load !== null && gridFloor(track.grid, track.rx.load) !== track.rx.load) problems.push(`${trackId}: load ${track.rx.load} is off its grid`);
  }
  for (const session of plan.prescription.sessions) {
    const expectedTitle = `${session.key} - ${EXPECTED.sessionKindLabels[session.kind]}`;
    if (session.title !== expectedTitle) problems.push(`${session.key}: title "${session.title}", 8.15 gives "${expectedTitle}"`);
    session.slots.forEach((slot, i) => {
      if (slot.key !== `${session.key}${i}`) problems.push(`${slot.key}: a build numbers slots by position`);
      if (!restGrid(slot.restSeconds)) problems.push(`${slot.key}: rest ${slot.restSeconds} s is off Hevy's picker grid`);
      const resolved = resolvedTemplate(ctx.entries.get(slot.entryId), ctx);
      if (resolved === null || resolved.id !== slot.templateId) problems.push(`${slot.key}: template ${slot.templateId} is not the resolved template of ${slot.entryId}`);
      if (slot.supersetGroup !== null) {
        const members = session.slots.filter((s) => s.supersetGroup === slot.supersetGroup);
        const first = session.slots.indexOf(members[0]);
        if (members.length !== 2 || session.slots[first + 1] !== members[1]) problems.push(`${slot.key}: superset members must be two adjacent slots`);
        if (members[0] === slot && slot.restSeconds !== 0) problems.push(`${slot.key}: the first superset member rests 0 s`);
      }
    });
  }
  return problems;
}

/**
 * The requests a build's `apply --confirm` sends, in order (7.5 step 7: the folder, then one routine POST per active
 * session in session order), as `writeplan.json` lists them (`folderId` null, each routine POST with its fill, 5.3) or
 * as Hevy receives them (`folderId` the id the folder POST returned, no fills).
 */
export function expectedBuildRequests(plan, ctx, { folderId = null, draftLoads = [], withFills = folderId === null } = {}) {
  const sessions = plan.prescription.sessions.filter((s) => s.status === 'active');
  return [
    { method: 'POST', path: '/v1/routine_folders', body: expectedFolderBody(plan.name) },
    ...sessions.map((s) => ({
      method: 'POST',
      path: '/v1/routines',
      body: expectedRoutineBody(plan, s.key, ctx, { folderId, draftLoads }),
      ...(withFills ? { fills: [EXPECTED.writePlanFill.folderId] } : {}),
    })),
  ];
}

/** Every POST and PUT the fake received, in order, as `{method, path, body}`. */
export function writesOf(requests) {
  return requests.filter((r) => r.method !== 'GET').map((r) => ({ method: r.method, path: r.path, body: r.body }));
}

/** The requests the fake received after `mark` (an index into `fake.requests`). */
export function requestsSince(fake, mark) {
  return fake.requests.slice(mark);
}

/** The fake's folder ids and routine ids by title, read from its snapshot (the account as Hevy holds it). */
export function accountObjects(fake) {
  const snap = fake.control.snapshot();
  return { folders: snap.folders, routines: snap.routines };
}

/** DESIGN 4.1 `canonicalJson`: keys sorted recursively by code units, no whitespace. */
export function canonicalJson(value) {
  if (Array.isArray(value)) return `[${value.map((v) => (v === undefined ? 'null' : canonicalJson(v))).join(',')}]`;
  if (value !== null && typeof value === 'object') {
    const keys = Object.keys(value).filter((k) => value[k] !== undefined).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(Object.is(value, -0) ? 0 : value);
}

/** DESIGN 4.1 `contentHash`. */
export function contentHash(value) {
  return `sha256:${createHash('sha256').update(canonicalJson(value), 'utf8').digest('hex')}`;
}

/** The stdout of every run and every file of the state folder, for the key check of 7.7. */
export function leaksOf(runs, state, key) {
  const found = runs.filter((r) => r.stdout.includes(key) || r.stderr.includes(key)).map((r) => r.args.join(' '));
  for (const file of state.listFiles()) {
    if (file.startsWith('.secrets/')) continue;
    if (readFileSync(state.resolve(file)).toString('utf8').includes(key)) found.push(file);
  }
  return found;
}

/**
 * A build harness: a fresh fake (synthetic seed, manual clock), a temporary state folder, and `cli(args)` running the
 * CLI the way the skill does, with the engine's clock set to the fake's (DESIGN 4.19 `GYM_PLANNER_NOW`).
 * `extraTemplates` lists more built-in templates besides the seed's 41 (test/fake-hevy/README.md, "Seeds").
 * @param {{seed?: string, start?: string, label?: string, withKey?: boolean, variants?: object, extraTemplates?: object[]}} [opts]
 */
export async function openBuild(opts = {}) {
  const fake = await startFakeHevy({
    seed: opts.seed ?? 'empty',
    clock: createFakeClock(opts.start ?? BUILD_START),
    variants: opts.variants,
    ...(opts.extraTemplates === undefined ? {} : { extraTemplates: opts.extraTemplates }),
  });
  const state = makeTempState({ label: opts.label ?? 'e2e-build' });
  const withKey = opts.withKey ?? true;
  const runs = [];
  const cli = async (args, extra = {}) => {
    const run = await runCli(args, {
      state,
      fake,
      key: withKey ? fake.key : undefined,
      env: { GYM_PLANNER_NOW: fake.control.clock.now(), ...(extra.env ?? {}) },
    });
    runs.push(run);
    return run;
  };
  return {
    fake,
    state,
    cli,
    runs,
    async close() {
      state.cleanup();
      await fake.close();
    },
  };
}

/** Asserts a CLI run's exit code and `ok`, and returns its `data`; the message carries the document on failure. */
export function expectOk(run, code = 0) {
  assert.equal(run.code, code, `${run.args.join(' ')} exited ${run.code}: ${run.stdout.slice(0, 1500)} ${run.stderr.slice(0, 500)}`);
  assert.equal(run.json?.ok, true, `${run.args.join(' ')}: ${run.stdout.slice(0, 1500)}`);
  return run.json.data;
}

/** Asserts a refused CLI run's exit code and error code, and returns the error. */
export function expectError(run, code, errorCode) {
  assert.equal(run.json?.ok, false, `${run.args.join(' ')} should fail with ${errorCode}: ${run.stdout.slice(0, 1500)}`);
  assert.equal(run.json.error.code, errorCode, `${run.args.join(' ')}: ${run.stdout.slice(0, 1500)}`);
  assert.equal(run.code, code, `${run.args.join(' ')} exited ${run.code}, expected ${code}`);
  return run.json.error;
}

/**
 * The read-first steps of 11.3 (connect, catalog-sync, history-sync, history-summary, each repeated while `continue`
 * is true), then plan-new and plan-generate with the profile, as the skill runs them.
 */
export async function readAndGenerate(h, profile, { localOnly = false } = {}) {
  const steps = {};
  steps.doctor = expectOk(await h.cli(['doctor']));
  if (!localOnly) {
    steps.connect = expectOk(await h.cli(['connect']));
    for (const sub of ['catalog-sync', 'history-sync']) {
      let data;
      do data = expectOk(await h.cli([sub]));
      while (data.continue === true);
      steps[sub] = data;
    }
  }
  steps.summary = expectOk(await h.cli(['history-summary']));
  h.state.writeInbox('profile.json', profile);
  steps.planNew = expectOk(await h.cli(['plan-new', '--profile', 'plans/_inbox/profile.json']));
  steps.generate = expectOk(await h.cli(['plan-generate', '--plan', steps.planNew.planId]));
  return steps;
}

/** `plan-preview`, then the run folder it staged (`preview.json`, DESIGN 4.17 `RunFolder`). */
export async function preview(h, planId, flags = []) {
  const run = await h.cli(['plan-preview', '--plan', planId, ...flags]);
  const data = expectOk(run);
  const folder = data.runId ? h.state.readJson(`plans/${planId}/runs/${data.runId}/preview.json`) : null;
  return { data, folder, staged: folder?.staged ?? null };
}

/** The command the preview prints for the confirmed write (5.3), split into CLI arguments. */
export function applyArgs(planId, runId, token, ...flags) {
  return ['apply', '--plan', planId, '--run', runId, '--token', token, ...flags];
}

/**
 * The build up to a token: read first, plan-new, plan-generate (status `ok` required), plan-preview. `catalog` is
 * the seed's template list the oracle resolves against (null in local-only mode).
 */
export async function stageBuild(h, profile, { catalog, previewFlags = [], localOnly = false } = {}) {
  const steps = await readAndGenerate(h, profile, { localOnly });
  assert.equal(steps.generate.status, 'ok', JSON.stringify(steps.generate.validation));
  const planId = steps.planNew.planId;
  const p = await preview(h, planId, previewFlags);
  assert.ok(p.data.token, `plan-preview gave no token: ${JSON.stringify(p.data).slice(0, 800)}`);
  const ctx = oracleContext({ profile: p.staged.profile, catalog });
  return { steps, planId, runId: p.data.runId, token: p.data.token, previewData: p.data, runFolder: p.folder, staged: p.staged, ctx };
}

/**
 * Where the plan summary the skill explains (5.3, 11.3 step 7) differs from the plan that is saved: each exercise's
 * working sets, rep range (the track's shown range, 8.16 step 2, which `rep_range` carries), rest and superset group.
 * @returns {string[]}
 */
export function summaryMismatches(summary, plan) {
  const out = [];
  for (const s of summary.sessions) {
    const session = plan.prescription.sessions.find((x) => x.key === s.key);
    for (const e of s.exercises) {
      const slot = session.slots.find((x) => x.key === e.slot);
      const track = plan.prescription.tracks[slot.trackId];
      const saved = {
        sets: track.rx.sets,
        reps: track.method === 'duration' ? `${track.rx.durationSec} s` : repsText(track.rx.repRange),
        restSec: slot.restSeconds,
        superset: slot.supersetGroup ?? undefined,
      };
      for (const [field, value] of Object.entries(saved)) {
        if (e[field] !== value) out.push(`${e.slot} ${e.name}: ${field} ${JSON.stringify(e[field])} in the summary, ${JSON.stringify(value)} saved`);
      }
    }
  }
  return out;
}

/** The full-body rule of §6 on the plan file: each full-body session holds a knee, hip, push and pull anchor. */
export function missingAnchors(plan) {
  const out = [];
  for (const s of plan.prescription.sessions.filter((x) => x.kind === 'FB')) {
    const anchors = new Set(s.slots.filter((slot) => slot.origin.slotType === 'anchor').map((slot) => slot.origin.anchor));
    for (const a of ['knee', 'hip', 'push', 'pull']) if (!anchors.has(a)) out.push(`${s.key}:${a}`);
  }
  return out;
}

const isMain = process.argv[1] !== undefined && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isMain) {
  const ex = EXPECTED.designExamples;

  test(`oracle: the 10.1 example note measures 254 characters, ${ex.exerciseNoteLengthWithStop} with the STOP line`, () => {
    const text = ex.exerciseNoteLines.join('\n');
    assert.equal(noteLength(text), ex.exerciseNoteLength);
    assert.equal(noteLength(`${text}\n${NOTE.stop}`), ex.exerciseNoteLengthWithStop);
    assert.equal(ex.exerciseNoteLines[0], fill(NOTE.do, { sets: 3, reps: '8-12', perSide: '', effort: effortPhrase({ rirMin: 1, rirMax: 2 }), rest: formatRest(120), extra: '' }));
    assert.equal(ex.exerciseNoteLines[2], fill(NOTE.progressDouble, { top: 12, change: fill(NOTE.changeAdd, { step: '2.5 kg' }), lo: 8 }));
  });

  test(`oracle: the 10.3 routine note for "Full Body 3x" at version 2 measures ${ex.routineNoteLength} characters`, () => {
    const text = routineNoteText({ planName: ex.routineNotePlanName, noteVersion: ex.routineNoteVersion, fullBody: true, warmupSets: false, warmup: EXPECTED.routineNote.warmup });
    assert.equal(noteLength(text), ex.routineNoteLength);
    assert.equal(text.split('\n')[0], 'Full Body 3x v2.');
  });

  test('oracle: rests and effort phrases read as 10.1 writes them', () => {
    assert.ok(ex.topSetDo.endsWith(` Rest ${formatRest(180)}.`));
    assert.equal(`Rest ${formatRest(60)}.`, ex.durationDoRest);
    assert.equal(`Rest ${formatRest(90)}.`, ex.carryDoRest);
    assert.equal(formatRest(45), '45 s');
    assert.equal(`Rest ${formatRest(0, { superset: true })}.`, 'Rest 0 s, go straight to the superset partner.', '10.1: a superset member\'s 0 s');
    assert.equal(`Rest ${formatRest(0, { superset: true, level: 2 })}.`, 'Rest 0 s.', '10.2: from level 2');
    assert.equal(`Rest ${formatRest(0)}.`, 'Rest 0 s.', '10.1: 0 s outside a superset');
    assert.equal(effortPhrase({ rirMin: 2, rirMax: 3 }), 'stop 2-3 reps before failure');
    assert.equal(effortPhrase({ rirMin: 1, rirMax: 2 }, true), '1-2 reps short');
    assert.equal(effortPhrase({ rirMin: 0, rirMax: 2 }), 'last set to failure');
  });

  test('oracle: top of the range follows progression 2.2 on its worked examples', () => {
    for (const c of EXPECTED.topOfRangeExamples.cases) {
      assert.equal(topOfRange({ ...c, type: 'weight_reps' }), c.top, JSON.stringify(c));
    }
    for (const c of EXPECTED.topOfRangeExamples.assisted) {
      assert.equal(topOfRange({ ...c, type: 'bodyweight_assisted' }), c.top, JSON.stringify(c));
    }
    assert.equal(topOfRange({ ...EXPECTED.topOfRangeExamples.assisted[0], bodyweightC: null, type: 'bodyweight_assisted' }), 10, 'body weight unknown: hi');
    assert.equal(topOfRange({ lo: 12, hi: 15, rirMin: 2, loadC: null, grid: null, cap: 30, type: 'reps_only' }), 30);
    assert.equal(topOfRange({ lo: 8, hi: 12, rirMin: 2, loadC: null, grid: null, cap: 15 }), 12);
  });

  test('oracle: pound storage is the unrounded quotient by 2.20462 (fixture README: 225 lb)', () => {
    assert.equal(cToKg(22500, 'lb'), 102.05840462301894);
    assert.equal(cToKg(6250, 'kg'), 62.5);
    assert.equal(Math.round(cToKg(17500, 'lb') * EXPECTED.lbPerKg.value * 100) / 100, 175);
  });

  test('oracle: grids step and floor as progression 2.2 and 8.5 define them', () => {
    const bar = { kind: 'linear', base: 2000, step: 250, max: null };
    assert.equal(gridAbove(bar, 6000), 6250);
    assert.equal(gridAbove(bar, 1000), 2000);
    assert.equal(gridFloor(bar, 3125), 3000);
    assert.equal(gridFloor(bar, 1500), null);
    const dumbbells = { kind: 'list', loads: [500, 1000, 1500] };
    assert.equal(gridAbove(dumbbells, 1500), null);
    assert.equal(gridFloor(dumbbells, 1200), 1000);
    assert.equal(gridBelow(bar, 6000), 5750);
    assert.equal(gridBelow(bar, 2000), null);
    assert.equal(gridBelow({ kind: 'linear', base: 0, step: 500, max: null }, 2500), 2000, 'one step less assistance');
    assert.equal(gridBelow(dumbbells, 1200), 1000);
  });

  test('oracle: an empty load names the step its grid gives, as the 10.1 PROGRESS examples do (R-08-012, R-08-013)', () => {
    const findWeight = { kind: 'find_working_weight' };
    const track = (method, grid, unit = 'kg', range = [5, 8]) => ({ method, unit, grid, linearSteps: 1, rx: { load: null, repRange: range }, base: { repRange: range } });
    const kind = (type, cls, implements_ = 1) => ({ hevy: { type }, implements: implements_, equipment: { class: cls } });
    const bar = { kind: 'linear', base: 2000, step: 250, max: null };
    assert.equal(progressLine(track('double', bar), kind('weight_reps', 'barbell'), 0, findWeight), 'PROGRESS: all sets at 8 -> add 2.5 kg, restart at 5.');
    assert.equal(progressLine(track('linear', bar, 'kg', [5, 5]), kind('weight_reps', 'barbell'), 0, findWeight), 'PROGRESS: all sets at 5 -> add 2.5 kg next time.');
    const poundDumbbells = { kind: 'list', loads: [1500, 500, 1000, 2000, 2500] };
    assert.equal(progressLine(track('double', poundDumbbells, 'lb', [8, 12]), kind('weight_reps', 'dumbbell', 2), 2, findWeight), 'PROGRESS: all sets at 12 -> add 5 lb per dumbbell, restart at 8.');
    const assistance = { kind: 'linear', base: 0, step: 500, max: 4000 };
    assert.equal(progressLine(track('double', assistance), kind('bodyweight_assisted', 'machine'), 0, findWeight), 'PROGRESS: all sets at 8 -> use 5 kg less assistance, restart at 5.');
    const kettlebells = { kind: 'list', loads: [400, 600, 800, 1200, 1600, 2000, 2400, 2800, 3200] };
    assert.equal(progressLine(track('double', kettlebells), kind('weight_reps', 'kettlebell'), 0, findWeight), 'PROGRESS: all sets at 8 -> add 2-4 kg, restart at 5.');
    assert.deepEqual(emptyLoadStep(kettlebells, 2), { min: 400, max: 800 }, 'a step of two grid loads: 4 to 8 kg');
    assert.deepEqual(emptyLoadStep({ kind: 'linear', base: 0, step: 250, max: 250 }, 3), { min: 250, max: 250 }, 'a grid with fewer loads than the step spans the whole grid');
    assert.equal(progressLine(track('double', null), kind('weight_reps', 'machine'), 0, findWeight), 'PROGRESS: all sets at 8 -> add one weight step, restart at 5.', 'no grid: nothing tells the step');
    assert.throws(() => progressLine(track('double', { kind: 'list', loads: [0] }), kind('bodyweight_weighted', 'none'), 0, findWeight), OracleUnsupported, 'a grid of one load is at its ceiling, not modelled here');
  });

  test('oracle: a local-only linear line says when to step back, as docs/skills/local-only.md shows (P7-S7-01)', () => {
    const findWeight = { kind: 'find_working_weight' };
    const linear = (grid, load = null) => ({ method: 'linear', unit: 'kg', grid, linearSteps: 1, rx: { load, repRange: [8, 8] }, base: { repRange: [8, 8] } });
    const kind = (type, cls, implements_ = 1) => ({ hevy: { type }, implements: implements_, equipment: { class: cls } });
    const shipped = { failsToReset: 2, resetBp: 9000 };
    const local = { localOnly: true, linear: shipped };
    const dumbbells = { kind: 'list', loads: [250, 500, 750, 1000, 1250] };
    const pair = kind('weight_reps', 'dumbbell', 2);
    assert.equal(progressLine(linear(dumbbells), pair, 0, findWeight, local), ex.linearLocalLine);
    assert.equal(progressLine(linear(dumbbells), pair, 1, findWeight, local), ex.linearLocalLine, 'levels 0 and 1 keep the long form');
    assert.equal(progressLine(linear(dumbbells), pair, 2, findWeight, local), ex.linearLocalLineShort, 'from level 2 the short form');
    assert.equal(progressLine(linear(dumbbells), pair, 0, findWeight), 'PROGRESS: all sets at 8 -> add 2.5 kg per dumbbell next time.', 'a connected plan: recalculate-plan takes the reset');
    const belt = { kind: 'linear', base: 0, step: 250, max: null };
    assert.equal(progressLine(linear(belt), kind('bodyweight_weighted', 'none'), 0, findWeight, local), 'PROGRESS: all sets at 8 -> add 2.5 kg next time; under 8 twice in a row -> drop about 10%, counting body weight.');
    const assistance = { kind: 'linear', base: 0, step: 500, max: 4000 };
    assert.equal(progressLine(linear(assistance, 2000), kind('bodyweight_assisted', 'machine'), 2, {}, local), 'PROGRESS: all sets at 8 -> use 5 kg less assistance; under 8 twice -> more assistance, 10% easier.');
    assert.equal(progressLine(linear(assistance, 4000), kind('bodyweight_assisted', 'machine'), 0, {}, local), 'PROGRESS: all sets at 8 -> use 5 kg less assistance next time; under 8 twice in a row -> ask for an easier one.', 'the most assistance: nothing easier to reset to');
    const bar = { kind: 'linear', base: 2000, step: 250, max: null };
    assert.equal(progressLine(linear(bar, 2000), kind('weight_reps', 'barbell'), 2, {}, local), 'PROGRESS: all sets at 8 -> add 2.5 kg; under 8 twice -> easier variation.', 'the empty bar: nothing lighter');
    assert.equal(progressLine(linear(bar, 6000), kind('weight_reps', 'barbell'), 0, {}, { localOnly: true, linear: { failsToReset: 1, resetBp: 9960 } }), 'PROGRESS: all sets at 8 -> add 2.5 kg next time; under 8 once -> drop one weight step.', 'no whole percent: the one step');
    assert.equal(progressLine(linear(bar, 6000), kind('weight_reps', 'barbell'), 2, {}, { localOnly: true, linear: { failsToReset: 3, resetBp: 8500 } }), 'PROGRESS: all sets at 8 -> add 2.5 kg; under 8 3 times -> drop 15%.');
  });

  test('oracle: a local-only double line says when to step back and to widen first, as docs/skills/local-only.md shows (P7-S7-04)', () => {
    const findWeight = { kind: 'find_working_weight' };
    const double = (grid, load = null, range = [12, 20]) => ({ method: 'double', unit: 'kg', grid, rx: { load, repRange: range }, base: { repRange: range } });
    const kind = (type, cls, implements_ = 1, repsCap = 30) => ({ hevy: { type }, implements: implements_, equipment: { class: cls }, repsCap });
    const dumbbells = { kind: 'list', loads: [250, 500, 750, 1000, 1250] };
    const pair = kind('weight_reps', 'dumbbell', 2);
    const local = { localOnly: true };
    assert.equal(progressLine(double(dumbbells), pair, 0, findWeight, local), ex.doubleLocalLine);
    assert.equal(progressLine(double(dumbbells), pair, 1, findWeight, local), ex.doubleLocalLine, 'levels 0 and 1 keep the long form');
    assert.equal(progressLine(double(dumbbells), pair, 2, findWeight, local), ex.doubleLocalLineShort, 'from level 2 the short form');
    assert.equal(progressLine(double(dumbbells), pair, 0, findWeight, { ...local, fit: 'down' }), ex.doubleLocalLineDown, 'without the widening');
    assert.equal(progressLine(double(dumbbells), pair, 2, findWeight, { ...local, fit: 'down' }), 'PROGRESS: all sets at 20 -> add 2.5 kg per dumbbell, restart at 12; under 12 twice -> drop 10%.', 'the clause alone takes its short words from level 2');
    assert.equal(progressLine(double(dumbbells), pair, 2, findWeight, { ...local, fit: 'plain' }), 'PROGRESS: all sets at 20 -> add 2.5 kg per dumbbell, restart at 12.', 'without the clause: the connected line');
    assert.equal(progressLine(double(dumbbells), pair, 0, findWeight), 'PROGRESS: all sets at 20 -> add 2.5 kg per dumbbell, restart at 12.', 'a connected plan: recalculate-plan applies the down rule');
    assert.deepEqual(fitsAt(1), ['full'], 'levels 0 and 1 try the full form only');
    assert.deepEqual(fitsAt(2), ['full', 'down', 'plain'], 'from level 2 each form in turn');
    assert.equal(progressLine(double(dumbbells, null, [15, 30]), pair, 0, findWeight, local), 'PROGRESS: all sets at 30 -> add 2.5 kg per dumbbell, restart at 15; under 15 twice in a row -> drop about 10%.', 'the top at the cap: no widening');
    assert.equal(progressLine(double(dumbbells), kind('weight_reps', 'dumbbell', 2, null), 0, findWeight, local), ex.doubleLocalLineDown, 'no cap to read: no widening');
    assert.equal(progressLine(double(dumbbells, 250), pair, 0, findWeight, local), 'PROGRESS: all sets at 20 -> add 2.5 kg per dumbbell, restart at 12; under 12 twice in a row -> ask for an easier one.', 'the lightest dumbbells: nothing lighter, so no widening');
    const belt = { kind: 'linear', base: 0, step: 250, max: null };
    assert.equal(progressLine(double(belt, null, [6, 10]), kind('bodyweight_weighted', 'none', 1, 15), 2, findWeight, local), 'PROGRESS: all sets at 10 -> add 2.5 kg, restart at 6; under 6 twice -> drop 10%, counting body weight, up to 15 reps first.');
    const assistance = { kind: 'linear', base: 0, step: 500, max: 4000 };
    assert.equal(progressLine(double(assistance, 2000, [5, 8]), kind('bodyweight_assisted', 'machine', 1, 15), 0, {}, local), 'PROGRESS: all sets at 8 -> use 5 kg less assistance, restart at 5; under 5 twice in a row -> use more assistance, about 10% easier, then work up to 15 reps before the next step.');
    assert.equal(progressLine(double(dumbbells), pair, 0, findWeight, { localOnly: true, down: { belowToReduce: 3, loadDownBp: 9960 } }), 'PROGRESS: all sets at 20 -> add 2.5 kg per dumbbell, restart at 12; under 12 3 times in a row -> drop one weight step, then work up to 30 reps before the next step.', 'the rules give the count and the drop');
    assert.equal(progressLine(double(null), kind('reps_only', 'none'), 0, findWeight, local), 'PROGRESS: all sets at 20 -> stay there; recalculate-plan looks for a next step.', 'no weight: the ceiling, no clause');
  });

  test('oracle: the commercial-gym inventory holds the standard items closed under implies', () => {
    const design = designData();
    const inventory = inventoryOf(makeProfile('beginnerFullBodyKg'), design.taxonomy);
    assert.ok(inventory.has('barbell') && inventory.has('weight_plates') && inventory.has('floor'));
    assert.ok(!inventory.has('trap_bar'), 'a varies item needs a confirmation');
    const home = inventoryOf(makeProfile('beginnerFullBodyKg', { equipment: { location: 'home_gym', items: ['dumbbells'] } }), design.taxonomy);
    assert.ok(home.has('dumbbells') && !home.has('barbell'));
  });

  test('oracle: an injury profile is outside the modelled domain', () => {
    const profile = makeProfile('beginnerFullBodyKg', {
      injuries: [{ region: 'knee', severity: 'moderate', aggravatingTags: [], restrictionTags: [], adviceUnmapped: false, description: 'x', professionalAdvice: null }],
    });
    assert.throws(() => oracleContext({ profile, catalog: null }), OracleUnsupported);
  });
}
