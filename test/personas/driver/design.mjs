/**
 * The persona harness's own reading of the design (docs/DESIGN.md 6c, 7.4, 8.5, 8.8, 8.10, 8.12, 10.1 to 10.3;
 * progression-and-versions.md 2.2, 2.14; strength-and-starting-load.md J4 to J6). Nothing here imports the engine:
 * the expectations are rebuilt from the plan file, the data files (database, taxonomy, rules, English note phrases) and
 * the design's rules, so a persona run checks the engine against the design rather than against itself.
 */

import fs from 'node:fs';
import path from 'node:path';
import { REPO_ROOT } from '../../helpers/temp-state.mjs';

const DATA = path.join(REPO_ROOT, 'data');
const readJson = (...parts) => JSON.parse(fs.readFileSync(path.join(DATA, ...parts), 'utf8'));

let cached = null;

/** The shipped data files, read once: entries by id and by template id, taxonomy indexes, rules values, phrases. */
export function designData() {
  if (cached) return cached;
  const manifest = readJson('exercises', 'manifest.json');
  const entries = manifest.slices.flatMap((slice) => {
    const file = readJson('exercises', `${slice}.json`);
    return Array.isArray(file) ? file : file.entries;
  });
  const taxonomy = readJson('taxonomy.json');
  const rules = readJson('rules.json').parameters;
  const phrases = readJson('notes', 'en.json').phrases;
  const value = (key) => {
    if (!Object.hasOwn(rules, key)) throw new Error(`data/rules.json has no ${key}`);
    return rules[key].value;
  };
  cached = Object.freeze({
    entries: new Map(entries.map((e) => [e.id, e])),
    byTemplate: new Map(entries.filter((e) => e.hevy?.templateId).map((e) => [e.hevy.templateId, e])),
    byTitle: new Map(entries.filter((e) => e.hevy?.title).map((e) => [e.hevy.title, e])),
    taxonomy,
    patterns: new Map(taxonomy.patterns.map((p) => [p.id, p])),
    muscles: new Map(taxonomy.muscles.map((m) => [m.id, m])),
    items: new Map(taxonomy.items.map((i) => [i.id, i])),
    tagLabels: new Map(taxonomy.movementTags.map((t) => [t.id, t.label])),
    phrases,
    value,
    lbPerKg: value('startingLoad.lbPerKg'),
  });
  return cached;
}

// ---------------------------------------------------------------------------------------------------------------
// Units and grids (DESIGN.md 4.7 cToKg, [STR] J4 to J6, [PRO 2.2])

/** `cToKg` (DESIGN.md 4.7): kg c / 100; lb (c / 100) / lbPerKg, unrounded. */
export function cToKg(c, unit) {
  return unit === 'lb' ? c / 100 / designData().lbPerKg : c / 100;
}

/** The loads of a grid in C, ascending (a linear grid listed up to `upTo` when it has no max). */
export function gridLoads(grid, upTo) {
  if (!grid) return [];
  if (grid.kind === 'list') return [...grid.loads].sort((a, b) => a - b);
  const top = grid.max ?? Math.max(upTo ?? grid.base, grid.base);
  const out = [];
  for (let c = grid.base; c <= top; c += grid.step) out.push(c);
  return out;
}

export function onGrid(grid, c) {
  if (!grid) return false;
  if (grid.kind === 'list') return grid.loads.includes(c);
  return Number.isInteger(c) && c >= grid.base && (grid.max == null || c <= grid.max) && (c - grid.base) % grid.step === 0;
}

/** floor on the grid: the largest grid load at or below x, or null below the lowest. */
export function floorGrid(grid, x) {
  const loads = gridLoads(grid, Math.ceil(x));
  let best = null;
  for (const c of loads) if (c <= x + 1e-9) best = c;
  return best;
}

/** [PRO 2.2] nearestNotAbove(x, cap): floor(x) or the next load above it when at most cap, nearer x, ties lighter. */
export function nearestNotAbove(grid, x, cap) {
  const loads = gridLoads(grid, cap);
  const below = floorGrid(grid, x);
  const above = loads.find((c) => c > x + 1e-9 && c <= cap);
  if (below === null) return above ?? null;
  if (above === undefined) return below;
  return above - x < x - below ? above : below;
}

// ---------------------------------------------------------------------------------------------------------------
// Rendering a track as the routine shows it ([PRO 2.14], DESIGN.md 7.4, 8.5)

/**
 * [PRO 2.14] The overlays in force on a track: those naming the track, and plan-scope ones but for the tracks their
 * reason spares (`reason.params.spared`: a plan easy week leaves out a track whose own easy week is in force or ended
 * within `easyWeek.minGapDays`, which keeps or returns to its base; Stage 6 finding p2-intermediate N1).
 */
export function overlaysOn(plan, trackId) {
  return Object.values(plan.prescription.overlays ?? {}).filter((o) => {
    if (o.scope === 'plan') {
      const spared = o.reason?.params?.spared;
      return !(Array.isArray(spared) && spared.includes(trackId));
    }
    return Array.isArray(o.scope?.tracks) && o.scope.tracks.includes(trackId);
  });
}

/**
 * The rendered prescription of a track ([PRO 2.14]): sets max(1, ceil(sets x setsBp / 10000)), effort + rirAdd capped
 * at effort.rirCap, and for a weight_reps load the scaled load on the grid (pain reduction: floor; otherwise
 * nearestNotAbove). `loadKnown` is false where the design's scaling needs the body weight (bodyweight types under an
 * overlay), so the caller checks direction only.
 */
export function renderTrack(plan, track) {
  const overlays = overlaysOn(plan, track.trackId);
  const rx = track.rx;
  if (overlays.length === 0) {
    return { sets: rx.sets, load: rx.load, effort: rx.effort, overlay: null, loadKnown: true };
  }
  const setsBp = Math.min(...overlays.map((o) => o.effects.setsBp));
  const loadBp = Math.min(...overlays.map((o) => o.effects.loadBp));
  const rirAdd = Math.max(...overlays.map((o) => o.effects.rirAdd));
  const cap = designData().value('effort.rirCap');
  const pain = overlays.some((o) => o.kind === 'PAIN_REDUCTION');
  let load = rx.load;
  let loadKnown = true;
  if (rx.load !== null && rx.load !== undefined) {
    if (track.templateType === 'weight_reps' && track.grid) {
      const scaled = (rx.load * loadBp) / 10000;
      load = pain ? (floorGrid(track.grid, scaled) ?? gridLoads(track.grid)[0]) : nearestNotAbove(track.grid, scaled, rx.load);
    } else {
      loadKnown = false;
    }
  }
  return {
    sets: Math.max(1, Math.ceil((rx.sets * setsBp) / 10000)),
    load,
    effort: { rirMin: Math.min(cap, rx.effort.rirMin + rirAdd), rirMax: Math.min(cap, rx.effort.rirMax + rirAdd) },
    overlay: { setsBp, loadBp, rirAdd, pain, kinds: [...new Set(overlays.map((o) => o.kind))].sort() },
    loadKnown,
  };
}

/** [STR] J5: the routine value of a load, the pair total for a two-implement entry under pair_total logging. */
export function routineKg(c, track, profile) {
  if (c === null || c === undefined) return null;
  const entry = designData().entries.get(track.entryId);
  const pair = profile.equipment.dumbbellConvention === 'pair_total' && entry?.implements === 2;
  return cToKg(pair ? 2 * c : c, track.unit);
}

/** DESIGN.md 8.5: ramp loads on the working set's grid from the slot's warm-up scheme, merged and capped. */
export function rampLoads(slot, track, workingC) {
  const out = [];
  for (const w of slot.warmups ?? []) {
    if (workingC === null || workingC === undefined) {
      out.push({ reps: w.reps, c: null });
      continue;
    }
    const loads = gridLoads(track.grid, workingC);
    let c = floorGrid(track.grid, (w.loadPct / 100) * workingC);
    if (c === null) c = loads[0] ?? null;
    if (c !== null && c > workingC) c = workingC;
    if (c === workingC) continue;
    if (out.length > 0 && out.at(-1).c === c) continue;
    out.push({ reps: w.reps, c });
  }
  return out;
}

const set = (type, weightKg, extra) => ({
  type, weight_kg: weightKg, reps: null, distance_meters: null, duration_seconds: null, custom_metric: null, ...extra,
});

/**
 * The working and warm-up sets DESIGN.md 7.4 writes for one managed slot, or null where the design leaves the
 * rendered values to the engine (a top-set track or a bodyweight type under an overlay).
 */
export function expectedSets(plan, slot) {
  const track = plan.prescription.tracks[slot.trackId];
  const r = renderTrack(plan, track);
  const profile = plan.profile;
  if (!r.loadKnown) return null;
  if (track.method === 'top_backoff' && r.overlay) return null;
  const rx = track.rx;
  const sets = [];
  const range = (lo, hi) => ({ rep_range: { start: lo, end: hi } });
  for (const w of rampLoads(slot, track, r.load)) {
    sets.push(set('warmup', routineKg(w.c, track, profile), range(w.reps, w.reps)));
  }
  if (track.method === 'top_backoff') {
    sets.push(set('normal', routineKg(r.load, track, profile), range(rx.topSet.repRange[0], rx.topSet.repRange[1])));
    for (let i = 0; i < rx.backoff.sets; i += 1) {
      sets.push(set('normal', routineKg(rx.backoff.load, track, profile), range(rx.backoff.repRange[0], rx.backoff.repRange[1])));
    }
    return sets;
  }
  if (track.method === 'duration') {
    for (let i = 0; i < r.sets; i += 1) {
      sets.push(set('normal', routineKg(r.load, track, profile), { duration_seconds: rx.durationSec }));
    }
    return sets;
  }
  if (track.method === 'carry') return null;
  for (let i = 0; i < r.sets; i += 1) {
    sets.push(set('normal', track.templateType === 'reps_only' ? null : routineKg(r.load, track, profile),
      range(rx.repRange[0], rx.repRange[1])));
  }
  return sets;
}

// ---------------------------------------------------------------------------------------------------------------
// Notes (DESIGN.md 10.1 to 10.3)

// DESIGN.md 10.3's fixed lines. The warm-up line without written ramp sets depends on the session (`warmupLine`); its
// "5 min" is the shipped time.generalWarmupSec (300 s, D-097), which `warmupLine` checks. The range line is on every
// note, after the warm-up line and the breathing line (D-093).
const ROUTINE_NOTE_LINES = Object.freeze({
  warmupSets: 'Warm-up: 5 min easy; ramp sets are in the routine.',
  range: 'Range: full, but only as far as you control without pain.',
  missedFullBody: 'Missed a day? Just do the next session.',
  missedSplit: 'Missed a day? Do the next session in order.',
  pain: 'Pain: mild and steady is OK; sharp, rising or lingering means stop and swap.',
  breathing: 'Breathe out as you lift; never hold your breath.',
  cooldown: 'Cool-down: 5 min easy.',
  disclaimer: 'General guidance, not medical advice.',
});
// 10.1 and D-088: the STOP line points pain to the SWAP line's gentler option 2, or to skipping the exercise.
export const STOP_LINE = 'STOP: sharp, rising or lingering pain -> stop; take the gentler swap or skip it today.';
/** 10.1 under the breathing rule (Stage 6 P6F-01): the STOP line also says never to hold the breath. */
export const STOP_LINE_BREATHING = 'STOP: sharp, rising or lingering pain -> stop; take the gentler swap or skip it today. Never hold your breath.';
const BREATHE_ON_DO = /Breathe out as you lift\./;
const BRACING = /\bbrac(?:e|ed|es|ing)\b/i;
// DESIGN.md 8.12 (D-052): the medical conservative reasons.
const MEDICAL_REASONS = new Set(['health_flag', 'pregnancy', 'recent_surgery', 'minor', 'older_beginner']);

/** 10.1, 10.3: the breathing rule holds under the health flag or a medical reason of 8.12 (Stage 6 P6F-01). */
export function breathingRule(profile) {
  return profile?.health?.flag === true || (profile?.conservative?.reasons ?? []).some((r) => MEDICAL_REASONS.has(r));
}

/** The STOP line of the plan's notes (10.1). */
export function stopLineOf(plan) {
  return breathingRule(plan.profile) ? STOP_LINE_BREATHING : STOP_LINE;
}

/** DESIGN.md 8.8: every active session has kind FB. */
export function isFullBodyPlan(plan) {
  return activeSessions(plan).every((s) => s.kind === 'FB');
}

export function activeSessions(plan) {
  return plan.prescription.sessions.filter((s) => s.status !== 'retired' && plan.hevy?.bindings?.[s.key]?.status !== 'retired');
}

// DESIGN.md 8.5 and 10.3 (D-062 as amended by D-074; Stage 6 P1L-01, P1F-04, P4L-01): the regions' sides, the types
// that take ramp sets, and the short cap at which the note describes 1 ramp set per region instead of 2.
const UPPER_SIDES = new Set(['push', 'pull']);
const LOWER_SIDES = new Set(['knee', 'hip']);
const RAMP_TYPES = new Set(['weight_reps', 'bodyweight_weighted']);
const SHORT_CAP_MAX_MIN = 30;
const SHORT_CAP_RAMP_SETS = 1;
const WARMUP_PHRASES = new Map([[1, 'routine.warmupOne'], [2, 'routine.warmup']]);

const fill = (template, values) => template.replace(/\{([A-Za-z][A-Za-z0-9]*)\}/g, (all, key) => (Object.hasOwn(values, key) ? String(values[key]) : all));
const emptyScope = (scope) => scope === undefined || scope === null || (typeof scope === 'object' && !Array.isArray(scope) && Object.keys(scope).length === 0);

/**
 * The plan's session cap (DESIGN.md 8.5, C5): the value of the first accepted `CAP_OVERRIDE` with scope `{}` and a
 * positive value, else `sessionCapMin`; null when the profile gives neither.
 */
export function planCap(profile) {
  const override = (profile?.acceptedDecisions ?? []).find((d) => d?.code === 'CAP_OVERRIDE' && emptyScope(d.scope) && Number.isFinite(d.value) && d.value > 0);
  if (override) return override.value;
  return Number.isFinite(profile?.sessionCapMin) && profile.sessionCapMin > 0 ? profile.sessionCapMin : null;
}

/**
 * DESIGN.md 8.5: the ramp sets per region the routine note describes, `warmup.ramp.default`'s length (2), or 1 at a
 * session cap of 30 minutes or less (D-074); a plan without a cap takes the full count.
 */
export function describedRampCount(profile) {
  const ramp = designData().value('warmup.ramp').default;
  const cap = planCap(profile);
  return cap !== null && cap <= SHORT_CAP_MAX_MIN ? Math.min(SHORT_CAP_RAMP_SETS, ramp.length) : ramp.length;
}

/**
 * DESIGN.md 8.5 and 10.3: the lifts the described ramp sets go before, in the session's Hevy order (its slot order,
 * the user's own exercises included): the first loaded compound of each region (upper: a push or pull side pattern;
 * lower: a knee or hip side pattern; loaded: a `weight_reps` or `bodyweight_weighted` entry, read-side through the
 * taxonomy's `hevy.typeAliases`), so an isolation lift or an unloaded compound before it takes none and leaves the
 * region open; an exercise outside the database is no compound. Returns the database entries, at most one per region.
 */
export function rampLifts(session) {
  const { entries, patterns, taxonomy } = designData();
  const aliases = taxonomy.hevy?.typeAliases ?? {};
  const done = new Set();
  const out = [];
  for (const slot of session.slots) {
    const entry = entries.get(slot.entryId);
    const pattern = patterns.get(entry?.movementPattern);
    if (pattern?.kind !== 'compound') continue;
    const region = UPPER_SIDES.has(pattern.side) ? 'upper' : LOWER_SIDES.has(pattern.side) ? 'lower' : null;
    if (region === null || done.has(region)) continue;
    const type = Object.hasOwn(aliases, entry.hevy?.type) ? aliases[entry.hevy.type] : entry.hevy?.type;
    if (!RAMP_TYPES.has(type)) continue;
    done.add(region);
    out.push(entry);
  }
  return out;
}

/**
 * 10.1's name of an exercise for the user, as the SWAP line gives it: the phrasebook's `name.<entryId>` when it has
 * one, else the resolved Hevy title, else the custom title, else the entry's name. (Hevy's live title after a rename,
 * `titleDrift.live`, comes first in the design; the fake Hevy of the persona runs lists the database's titles.)
 */
export function liftName(entry) {
  const named = (v) => typeof v === 'string' && v.trim() !== '';
  const phrase = designData().phrases[`name.${entry.id}`];
  if (named(phrase)) return phrase;
  if (entry.hevy?.status === 'resolved' && named(entry.hevy.title)) return entry.hevy.title;
  if (named(entry.hevy?.customTitle)) return entry.hevy.customTitle;
  return named(entry.name) ? entry.name : entry.id;
}

/**
 * DESIGN.md 10.3: the warm-up line of a session's routine note. With ramp sets written into the routine
 * (`profile.warmupSets` true) it says so; otherwise it names the lifts the described ramp sets go before (`rampLifts`),
 * one, or two joined by `routine.warmupLifts`, with the number `describedRampCount` gives (`routine.warmupOne` for 1,
 * `routine.warmup` for 2; no phrase states another number, so the design refuses one), and a session with no loaded
 * compound gets `routine.warmupEasy`.
 */
export function warmupLine(plan, session) {
  const { phrases, value } = designData();
  // D-097: the easy minutes are time.generalWarmupSec; the fixed lines above hold the shipped 5 minutes.
  const minutes = value('time.generalWarmupSec') / 60;
  if (minutes !== 5) throw new RangeError(`design: the fixed warm-up lines state 5 minutes, the rules give ${minutes} (10.3, D-097)`);
  if (plan.profile.warmupSets === true) return ROUTINE_NOTE_LINES.warmupSets;
  const lifts = rampLifts(session).map(liftName);
  if (lifts.length === 0) return fill(phrases['routine.warmupEasy'], { minutes });
  const sets = describedRampCount(plan.profile);
  const key = WARMUP_PHRASES.get(sets);
  if (key === undefined) throw new RangeError(`design: no phrase states ${sets} described ramp sets per region (10.3)`);
  const named = lifts.length === 1 ? lifts[0] : fill(phrases['routine.warmupLifts'], { first: lifts[0], second: lifts[1] });
  return fill(phrases[key], { lifts: named, minutes });
}

/**
 * DESIGN.md 10.3: the routine-level note for a plan at a note version (the name line as the plan name), with the
 * session's warm-up line (`warmupLine`). Under the breathing rule (the health flag or a medical reason, 8.12) the note
 * also says to breathe out on the lift, after the warm-up line, and under a health flag to cool down, after the pain
 * line (review findings P6-03, P6F-01; SRC-izquierdo-2025#3). The range line comes next after the warm-up and breathing
 * lines on every note (D-093).
 */
export function routineNote(plan, session, noteVersion) {
  const healthFlag = plan.profile.health?.flag === true;
  const lines = [
    `${plan.name} v${noteVersion}.`,
    warmupLine(plan, session),
    ...(breathingRule(plan.profile) ? [ROUTINE_NOTE_LINES.breathing] : []),
    ROUTINE_NOTE_LINES.range,
    isFullBodyPlan(plan) ? ROUTINE_NOTE_LINES.missedFullBody : ROUTINE_NOTE_LINES.missedSplit,
    ROUTINE_NOTE_LINES.pain,
    ...(healthFlag ? [ROUTINE_NOTE_LINES.cooldown] : []),
    ROUTINE_NOTE_LINES.disclaimer,
    ...(session.userRoutineLines ?? []),
  ];
  return lines.join('\n');
}

/** The rest text of 10.1 (`rest.seconds`, `rest.minutes`, `rest.minutesSeconds`). */
export function restText(sec) {
  if (sec < 60) return `${sec} s`;
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  return rem === 0 ? `${min} min` : `${min} min ${rem} s`;
}

const noteLength = (text) => text.normalize('NFC').length;

// 10.1's load kinds by read-side type: what an overlay can lower (an external or added load, or assistance raised).
const LOAD_KINDS = new Map([
  ['weight_reps', 'external'], ['short_distance_weight', 'external'], ['weight_duration', 'external'],
  ['bodyweight_weighted', 'added'], ['bodyweight_assisted', 'assistance'],
]);

/** Whether a grid holds one load (one implement, a linear grid whose max is its base, a kit of body weight alone). */
export function oneLoadGrid(grid) {
  if (!grid) return false;
  if (grid.kind === 'list') return new Set(grid.loads).size === 1;
  return grid.max !== null && grid.max !== undefined && grid.max === grid.base;
}

/**
 * 10.1 (review finding p3-advanced N9): whether an overlay lowered the load a track shows, against the base's load
 * (`rx.load`): never for an exercise without a weight (`reps_only`, `duration`), an empty load or a grid of one load;
 * for a `weight_reps` double or linear track the rendered load of `renderTrack`; otherwise (a top set, a bodyweight or
 * carry type, whose rendering the design leaves to the engine) the first working set row of the routine body, lower
 * for an external or added load and higher for assistance. Null when neither tells (no set rows given).
 */
export function overlayLowered(plan, track, r, sets) {
  const { taxonomy } = designData();
  const aliases = taxonomy.hevy?.typeAliases ?? {};
  const type = Object.hasOwn(aliases, track.templateType) ? aliases[track.templateType] : track.templateType;
  const kind = LOAD_KINDS.get(type) ?? null;
  const base = track.rx.load;
  if (kind === null || base === null || base === undefined || oneLoadGrid(track.grid)) return false;
  if (r.loadKnown && type === 'weight_reps' && track.grid && track.method !== 'top_backoff') {
    return r.load !== null && r.load < base;
  }
  const row = (sets ?? []).find((s) => s.type !== 'warmup' && Number.isFinite(s.weight_kg));
  if (!row) return Array.isArray(sets) && sets.length > 0 ? false : null;
  const baseKg = routineKg(base, track, plan.profile);
  return kind === 'assistance' ? row.weight_kg > baseKg + 1e-9 : row.weight_kg < baseKg - 1e-9;
}

/**
 * 10.1's overlay phrases on DO and the held PROGRESS line (review finding p3-advanced N9): under an overlay DO says
 * " Lighter this week." when the load went down and every covering overlay is an easy week, " Lighter for now." when
 * a pain hold (any overlay other than an easy week) covers the track, and " Easier this week." or " Easier for now."
 * when the load did not go down; PROGRESS holds, "while lighter" or "while easier" as DO reads. Without an overlay
 * neither appears. `sets` are the exercise's set rows in the routine body, when known.
 */
function checkOverlayPhrases(plan, slot, track, r, doLine, progressLine, sets) {
  const { phrases } = designData();
  const where = `${slot.key} (${slot.entryId})`;
  const keys = ['extra.lighter', 'extra.easier', 'extra.lighterForNow', 'extra.easierForNow'];
  const said = keys.filter((key) => doLine.includes(` ${phrases[key]}`));
  const held = { lighter: `PROGRESS: ${phrases['progress.paused']}`, easier: `PROGRESS: ${phrases['progress.pausedEasier']}` };
  if (!r.overlay) {
    const problems = said.map((key) => `${where}: DO line says "${phrases[key]}" without an overlay (10.1)`);
    if (Object.values(held).includes(progressLine)) problems.push(`${where}: PROGRESS holds (${JSON.stringify(progressLine)}) without an overlay (10.1)`);
    return problems;
  }
  const forNow = r.overlay.kinds.some((kind) => kind !== 'EASY_WEEK');
  const lowered = overlayLowered(plan, track, r, sets);
  const words = lowered === null ? ['lighter', 'easier'] : [lowered ? 'lighter' : 'easier'];
  const allowed = words.map((word) => `extra.${word}${forNow ? 'ForNow' : ''}`);
  if (said.length !== 1 || !allowed.includes(said[0])) {
    const want = allowed.map((key) => `"${phrases[key]}"`).join(' or ');
    return [`${where}: DO line under an overlay (${r.overlay.kinds.join(', ')}; load ${lowered === null ? 'unknown' : lowered ? 'lowered' : 'not lowered'}) should say ${want} (10.1, N9), got ${JSON.stringify(doLine)}`];
  }
  const word = said[0].startsWith('extra.lighter') ? 'lighter' : 'easier';
  if (progressLine !== held[word]) {
    return [`${where}: PROGRESS under an overlay whose DO reads "${word}" should be ${JSON.stringify(held[word])} (10.1, N9), got ${JSON.stringify(progressLine)}`];
  }
  return [];
}

/**
 * The layout and content checks of DESIGN.md 10.1 and 10.2 on one generated exercise note. `userLines` are lines
 * the scenario put into the note in the app (they survive and are not counted); `sets` are the exercise's set rows in
 * the routine body, which tell whether an overlay lowered a load the design leaves to the engine. Returns a list of
 * problems.
 */
export function checkExerciseNote(plan, slot, note, { userLines = [], sets = null } = {}) {
  const problems = [];
  const where = `${slot.key} (${slot.entryId})`;
  if (typeof note !== 'string') return [`${where}: note is not a string`];
  if (note.includes('@')) problems.push(`${where}: note contains "@" (H-LM-5)`);
  if (slot.noteMode !== 'generated') return problems;
  const lines = note.split('\n');
  const ours = lines.filter((line) => !userLines.some((u) => line === u || line.includes(u)));
  const labels = ['DO: ', 'HOW: ', 'PROGRESS: ', 'SWAP: '];
  labels.forEach((label, i) => {
    if (!ours[i]?.startsWith(label)) problems.push(`${where}: line ${i + 1} should start with "${label}", got ${JSON.stringify(ours[i])}`);
  });
  const extra = ours.slice(4);
  const stopLine = stopLineOf(plan);
  if (extra.length > 1 || (extra.length === 1 && extra[0] !== stopLine)) {
    problems.push(`${where}: only the STOP line may follow SWAP, got ${JSON.stringify(extra)}`);
  }
  const track = plan.prescription.tracks[slot.trackId];
  const r = renderTrack(plan, track);
  const doLine = ours[0] ?? '';
  const reps = (lo, hi) => (lo === hi ? `${lo}` : `${lo}-${hi}`);
  let prefix = null;
  if (track.method === 'top_backoff') prefix = `DO: 1 x ${reps(...track.rx.topSet.repRange)}`;
  else if (track.method === 'duration') prefix = `DO: ${r.sets} x `;
  else if (track.method !== 'carry') prefix = `DO: ${r.sets} x ${reps(...track.rx.repRange)}`;
  if (prefix && !doLine.startsWith(prefix)) problems.push(`${where}: DO line should start with "${prefix}", got ${JSON.stringify(doLine)}`);
  // 10.1: a superset member resting 0 s says where the 0 s goes (review finding P5R-07); from level 2 (10.2) it reads
  // "Rest 0 s." alone, as a rest of 0 s outside a superset does.
  const rests = slot.supersetGroup !== null && slot.restSeconds === 0
    ? [`Rest ${restText(0)}, go straight to the superset partner.`, `Rest ${restText(0)}.`]
    : [`Rest ${restText(slot.restSeconds)}.`];
  if (!rests.some((rest) => doLine.includes(rest))) {
    problems.push(`${where}: DO line should state ${rests.map((rest) => `"${rest}"`).join(' or ')} (R-08-009), got ${JSON.stringify(doLine)}`);
  }
  // 10.1 (Stage 6 P6F-01): under the breathing rule a note whose HOW line coaches bracing says on DO to breathe out.
  const how = ours[1] ?? '';
  if (breathingRule(plan.profile) && BRACING.test(how) && !BREATHE_ON_DO.test(doLine)) {
    problems.push(`${where}: HOW cues bracing under the breathing rule, but DO does not say to breathe out as you lift, got ${JSON.stringify(doLine)}`);
  }
  if (!breathingRule(plan.profile) && BREATHE_ON_DO.test(doLine)) problems.push(`${where}: DO line has the breathing phrase without the breathing rule`);
  problems.push(...checkOverlayPhrases(plan, slot, track, r, doLine, ours[2] ?? '', sets));
  const budget = designData().value('notes.exerciseBudgetChars');
  const generated = ours.slice(0, 4).join('\n');
  const withStop = extra.length === 1 ? `${generated}\n${stopLine}` : generated;
  if (noteLength(withStop) > budget && noteLength(generated) > budget) {
    problems.push(`${where}: generated note is ${noteLength(withStop)} characters, over the ${budget} budget (10.2)`);
  }
  problems.push(...checkSwapLine(plan, slot, ours[3] ?? ''));
  return problems;
}

const NO_SWAP = 'SWAP: none as gentle here; if pain says stop, skip it today.';
const NONE_GENTLER = ' / none gentler; if pain says stop, skip it today.';
const GENTLER = ' / gentler: ';

/**
 * 10.1 SWAP by D-088 ("SWAP: <option 1> / <joint-friendly option 2>"): every name an exact Hevy title of a database
 * entry; every name the line offers for pain shares a primary muscle with the entry and is no harsher (R-08-014): the
 * name after "gentler: " when the line marks option 2, none when it ends "none gentler; ..." (option 1 alone, which
 * pain skips), and otherwise every name (an option 1 no harsher than the entry, "A / B", or option 2 alone).
 */
export function checkSwapLine(plan, slot, line) {
  if (line === NO_SWAP) return [];
  const { entries, byTitle } = designData();
  const entry = entries.get(slot.entryId);
  const body = line.replace(/^SWAP: /, '');
  let names;
  let painRoutes;
  if (body.endsWith(NONE_GENTLER)) {
    names = [body.slice(0, -NONE_GENTLER.length)];
    painRoutes = [];
  } else if (body.includes(GENTLER)) {
    names = body.split(GENTLER);
    painRoutes = names.slice(1);
  } else {
    names = body.split(' / ');
    painRoutes = names;
  }
  const problems = [];
  if (names.length > 2) problems.push(`${slot.key}: SWAP names more than two options`);
  for (const name of names) {
    const other = byTitle.get(name);
    if (!other) {
      problems.push(`${slot.key}: SWAP option ${JSON.stringify(name)} is not a database entry's exact Hevy title`);
      continue;
    }
    if (!entry || !painRoutes.includes(name)) continue;
    const harsher = Object.entries(other.joints ?? {}).filter(([region, s]) => s > (entry.joints?.[region] ?? 0));
    if (harsher.length > 0) problems.push(`${slot.key}: SWAP option ${name}, a pain route, is harsher than ${entry.id} at ${harsher.map(([r]) => r).join(', ')} (R-08-014, D-088)`);
    const shared = other.muscles.primary.some((m) => entry.muscles.primary.includes(m));
    if (!shared) problems.push(`${slot.key}: SWAP option ${name}, a pain route, shares no primary muscle with ${entry.id}`);
  }
  return problems;
}

// ---------------------------------------------------------------------------------------------------------------
// Routine bodies (DESIGN.md 7.4)

const ROUTINE_KEYS = ['title', 'folder_id', 'notes', 'exercises'];
const EXERCISE_KEYS = ['exercise_template_id', 'superset_id', 'rest_seconds', 'notes', 'sets'];
const SET_KEYS = ['type', 'weight_kg', 'reps', 'distance_meters', 'duration_seconds', 'custom_metric'];
const sameKeys = (obj, keys, optional = []) => {
  const got = Object.keys(obj).sort();
  const allowed = new Set([...keys, ...optional]);
  return keys.every((k) => got.includes(k)) && got.every((k) => allowed.has(k));
};
const close = (a, b) => (a === null || b === null ? a === b : Math.abs(a - b) <= 1e-9);

/**
 * Checks one routine body (POST or PUT) against the plan file it was rendered from (DESIGN.md 7.4, 8.5, 10.1, 10.3):
 * the allow-listed keys, title, folder, routine note, every managed slot's template, superset id, rest and sets, and
 * each generated note's layout. Unmanaged exercises (copied from Hevy) are only checked for the allow-list.
 * @returns {string[]} problems
 */
export function checkRoutineBody(plan, sessionKey, body, { folderId, noteVersion, userNoteLines = {} } = {}) {
  const problems = [];
  const session = plan.prescription.sessions.find((s) => s.key === sessionKey);
  if (!session) return [`no session ${sessionKey} in the plan`];
  if (!body || typeof body !== 'object' || Object.keys(body).join() !== 'routine') return [`${sessionKey}: body must be {routine}`];
  const r = body.routine;
  if (!sameKeys(r, ROUTINE_KEYS)) problems.push(`${sessionKey}: routine keys ${Object.keys(r)} are not 7.4's allow-list`);
  if (r.title !== session.title) problems.push(`${sessionKey}: title ${JSON.stringify(r.title)}, expected ${JSON.stringify(session.title)}`);
  if (folderId !== undefined && r.folder_id !== folderId) problems.push(`${sessionKey}: folder_id ${r.folder_id}, expected ${folderId}`);
  const expectedNote = routineNote(plan, session, noteVersion ?? plan.header.noteVersion);
  if (r.notes !== expectedNote) problems.push(`${sessionKey}: routine note ${JSON.stringify(r.notes)} differs from 10.3's ${JSON.stringify(expectedNote)}`);
  const managed = session.slots.filter((s) => s.managed);
  const byTemplate = r.exercises.map((e) => e.exercise_template_id);
  let cursor = 0;
  const supersetMap = new Map();
  let stops = 0;
  for (const exercise of r.exercises) {
    if (!sameKeys(exercise, EXERCISE_KEYS)) problems.push(`${sessionKey}: exercise keys ${Object.keys(exercise)} are not 7.4's allow-list`);
    for (const s of exercise.sets ?? []) {
      if (!sameKeys(s, SET_KEYS, ['rep_range'])) problems.push(`${sessionKey}: set keys ${Object.keys(s)} are not 7.4's allow-list`);
      if ('rep_range' in s && (s.rep_range === null || s.reps !== null)) problems.push(`${sessionKey}: a ranged set must carry rep_range with reps null`);
      if (!['warmup', 'normal', 'failure', 'dropset'].includes(s.type)) problems.push(`${sessionKey}: set type ${s.type}`);
    }
    const ranged = (exercise.sets ?? []).map((s) => 'rep_range' in s);
    if (ranged.some(Boolean) && !ranged.every(Boolean)) problems.push(`${sessionKey}: ${exercise.exercise_template_id} mixes ranged and unranged sets (C18)`);
    if (typeof exercise.notes === 'string' && exercise.notes.split('\n').includes(stopLineOf(plan))) stops += 1;
  }
  if (stops !== 1) problems.push(`${sessionKey}: ${stops} exercise notes carry the STOP line; exactly one must (10.1, D-016)`);
  const totalSets = r.exercises.reduce((n, e) => n + (e.sets?.length ?? 0), 0);
  if (totalSets > 150) problems.push(`${sessionKey}: ${totalSets} sets, over Hevy's 150 (C21)`);
  for (const slot of managed) {
    const at = byTemplate.indexOf(slot.templateId, cursor);
    if (at === -1) {
      problems.push(`${sessionKey}: managed slot ${slot.key} (${slot.templateId}) is missing or out of order`);
      continue;
    }
    cursor = at + 1;
    const exercise = r.exercises[at];
    if (exercise.rest_seconds !== slot.restSeconds) problems.push(`${slot.key}: rest_seconds ${exercise.rest_seconds}, plan ${slot.restSeconds}`);
    if (slot.supersetGroup === null) {
      if (exercise.superset_id !== null) problems.push(`${slot.key}: superset_id ${exercise.superset_id} on a slot outside a pair`);
    } else {
      if (!supersetMap.has(slot.supersetGroup)) supersetMap.set(slot.supersetGroup, supersetMap.size);
      if (exercise.superset_id !== supersetMap.get(slot.supersetGroup)) {
        problems.push(`${slot.key}: superset_id ${exercise.superset_id}, expected ${supersetMap.get(slot.supersetGroup)} (numbered from 0 by first appearance)`);
      }
    }
    const want = expectedSets(plan, slot);
    if (want) {
      const got = exercise.sets;
      if (got.length !== want.length) {
        problems.push(`${slot.key}: ${got.length} sets, expected ${want.length} (${JSON.stringify(want.map((s) => s.type))})`);
      } else {
        want.forEach((w, i) => {
          const g = got[i];
          const diff = Object.keys(w).filter((k) => (k === 'weight_kg' ? !close(g[k], w[k]) : JSON.stringify(g[k]) !== JSON.stringify(w[k])));
          if (diff.length > 0) problems.push(`${slot.key} set ${i}: ${diff.map((k) => `${k} ${JSON.stringify(g[k])} != ${JSON.stringify(w[k])}`).join(', ')}`);
        });
      }
    } else {
      problems.push(...checkSetDirection(plan, slot, exercise.sets));
    }
    problems.push(...checkExerciseNote(plan, slot, exercise.notes, { userLines: userNoteLines[slot.key] ?? [], sets: exercise.sets }));
  }
  return problems;
}

/** For a rendering the design leaves to the engine (bodyweight types or top sets under an overlay): never harder. */
function checkSetDirection(plan, slot, sets) {
  const track = plan.prescription.tracks[slot.trackId];
  const base = routineKg(track.rx.load, track, plan.profile);
  if (base === null) return [];
  const problems = [];
  for (const s of sets.filter((x) => x.type !== 'warmup')) {
    if (s.weight_kg === null) continue;
    const harder = track.templateType === 'bodyweight_assisted' ? s.weight_kg < base - 1e-9 : s.weight_kg > base + 1e-9;
    if (harder && track.method !== 'top_backoff') problems.push(`${slot.key}: an overlay rendered ${s.weight_kg} kg, harder than the base ${base} kg ([PRO 2.14])`);
  }
  return problems;
}

// ---------------------------------------------------------------------------------------------------------------
// Plan-level checks (DESIGN.md 8.8, 8.10, 8.12, section 9)

/** [TAX T5]: the closed inventory of a profile. */
export function inventory(profile) {
  const { taxonomy, items } = designData();
  const statuses = taxonomy.presets[profile.equipment.location].statuses;
  const base = taxonomy.items.filter((i) => statuses.includes(i.status)).map((i) => i.id);
  const plus = profile.equipment.location === 'commercial_gym' ? profile.equipment.confirmed : profile.equipment.items;
  const out = new Set([...base, ...plus]);
  let grew = true;
  while (grew) {
    grew = false;
    for (const id of [...out]) {
      for (const implied of items.get(id)?.implies ?? []) {
        if (!out.has(implied)) {
          out.add(implied);
          grew = true;
        }
      }
    }
  }
  for (const id of profile.equipment.exclude) out.delete(id);
  return out;
}

/**
 * The pool rules every saved plan must keep (8.10, 8.12, [TAX T5], C2, C3, C19): equipment available, no aggravating
 * or restricted tag, joint stress within injury.maxStress, the region's caution on HOW and the extra reserve at
 * stress 2 or more, must-exclude and ban honoured, and under a health flag (or the reason minor) no high-skill or
 * high-fatigue entry and RIR at least 2.
 * @returns {string[]} problems
 */
export function checkPoolSafety(plan, { notes = {} } = {}) {
  const { entries, value } = designData();
  const profile = plan.profile;
  const inv = inventory(profile);
  const maxStress = value('injury.maxStress');
  const extra = value('effort.injuryExtraRir');
  const healthMin = value('effort.healthMinRir');
  const restricted = profile.health.flag || profile.conservative.reasons.includes('minor');
  const problems = [];
  for (const session of activeSessions(plan)) {
    for (const slot of session.slots.filter((s) => s.managed)) {
      const entry = entries.get(slot.entryId);
      const track = plan.prescription.tracks[slot.trackId];
      if (!entry) continue;
      const where = `${slot.key} ${entry.id}`;
      const missing = entry.equipment.requires.filter((clause) => !clause.some((item) => inv.has(item)));
      if (missing.length > 0) problems.push(`${where}: needs ${JSON.stringify(missing)}, not in the inventory`);
      if (profile.preferences.mustExclude.includes(entry.id)) problems.push(`${where}: must-exclude entry in the plan`);
      if (profile.overrides.ban.includes(entry.id)) problems.push(`${where}: banned entry in the plan`);
      for (const inj of profile.injuries) {
        const tags = [...inj.aggravatingTags, ...inj.restrictionTags].filter((t) => entry.tags.includes(t));
        if (tags.length > 0) problems.push(`${where}: carries ${tags} aggravating the ${inj.region}`);
        const stress = entry.joints[inj.region] ?? 0;
        if (stress > maxStress[inj.severity]) problems.push(`${where}: ${inj.region} stress ${stress} above ${inj.severity}'s ${maxStress[inj.severity]}`);
        const caution = entry.cautions.find((c) => c.region === inj.region);
        if (stress >= extra.atStress && slot.extraRir < extra.add) problems.push(`${where}: ${inj.region} stress ${stress} without the extra reserve (8.10 step 4)`);
        if (caution && stress >= 1 && slot.noteMode === 'generated' && !slot.cautionIds.includes(caution.id)) {
          problems.push(`${where}: loads the ${inj.region} without its caution ${caution.id} (8.10 step 4)`);
        }
        const note = notes[session.key]?.[slot.key];
        if (caution && stress >= 2 && typeof note === 'string' && slot.noteMode === 'generated') {
          const how = note.split('\n').find((l) => l.startsWith('HOW: ')) ?? '';
          if (!how.includes(caution.noteText)) problems.push(`${where}: HOW line lacks the ${inj.region} caution "${caution.noteText}"`);
        }
      }
      if (restricted) {
        if (entry.skill === 'high' || entry.fatigue === 'high') problems.push(`${where}: skill ${entry.skill}, fatigue ${entry.fatigue} under a health flag (8.12)`);
        const efforts = [track.rx.effort, track.rx.backoff?.effort].filter(Boolean);
        if (efforts.some((e) => e.rirMin < healthMin)) problems.push(`${where}: RIR below ${healthMin} under a health flag (C3)`);
      }
    }
  }
  return problems;
}

/** DESIGN.md 8.8: every session of a full-body plan holds the four anchor slots. */
export function checkFullBody(plan) {
  const { entries, taxonomy } = designData();
  const problems = [];
  for (const session of activeSessions(plan)) {
    const held = new Set(session.slots.filter((s) => s.managed).map((s) => entries.get(s.entryId)?.movementPattern).filter(Boolean));
    for (const [need, patternIds] of Object.entries(taxonomy.fullBodySlots)) {
      if (!patternIds.some((id) => held.has(id))) problems.push(`${session.key}: no ${need} exercise in a full-body session (8.8)`);
    }
  }
  return problems;
}

/** Loads round in the user's unit: every prescribed load is a grid load (C24, [PRO 2.2]). */
export function checkLoadsOnGrid(plan) {
  const problems = [];
  for (const track of Object.values(plan.prescription.tracks)) {
    if (track.state === 'RETIRED') continue;
    for (const [what, c] of [['load', track.rx.load], ['backoff', track.rx.backoff?.load]]) {
      if (c === null || c === undefined) continue;
      if (!Number.isInteger(c)) problems.push(`${track.trackId}: ${what} ${c} is not an integer in C`);
      else if (track.grid && !onGrid(track.grid, c)) problems.push(`${track.trackId}: ${what} ${c} is not on its grid ${JSON.stringify(track.grid)}`);
    }
  }
  return problems;
}

/** A Hevy weight shown in pounds: round2(kg x lbPerKg) ([STR] J6). */
export function shownLb(kg) {
  return Math.round(kg * designData().lbPerKg * 100) / 100;
}
